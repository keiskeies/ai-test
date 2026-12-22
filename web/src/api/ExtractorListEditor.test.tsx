// D356 前端腿：提取器行编辑器 + 「提取器页签只在该给的时候给」+ 词表唯一实现点。
// 手法照 extractSources.contract.test.ts（读后端/兄弟源码做同源钉）与
// RequestEditor.test.tsx（jsdom + testId 定位，antd Select 用 mouseDown 展开）。
//
// 为什么这四组值得各自成门：
// ① 行编辑器是**两只手共用的唯一实现点**（场景 extract 步骤 + 用例提取器页签）。抄第二份
//    不会让任何现有测试变红，症状是下次加一类来源只改到一处（本仓在断言行上栽过两次）。
// ② 页签缺席必须是「传了才画」：接口定义编辑器没有 extractors 这一列，画一个改了存不进去
//    的页签就是假门。这条用同屏正/反两渲染钉死（只断缺席 = 覆盖面 0）。
// ③ cleanRequest 不许带上 extractors：那是请求对象的字段污染，后端 RequestIn 没这键会整条 422。
// ④ cleanExtractors 的清洗口径（丢空行 / expr 落字符串 / from 兜底）——空行发给后端会得到
//    一句「变量名只能是非数字开头的…」，那是人还没写完，不是写错了。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import ExtractorListEditor, { cleanExtractors, emptyExtractorRow } from "./ExtractorListEditor";
import RequestEditor, { fromDraft, toDraft } from "./RequestEditor";
import { cleanRequest } from "./req";
import type { ExtractorRow, RequestObject } from "./req";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCENE_PANEL = join(HERE, "../scene/PropsPanel.tsx");
const SHARED_EDITOR = join(HERE, "./ExtractorListEditor.tsx");
const REQ = join(HERE, "./req.ts");

function readSrc(path: string, why: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    throw new Error("读不到 " + path + "：" + why + "（本门不许跳过）");
  }
}

/** 展开某行的来源下拉并按 label 点选项。 */
function pickFrom(rowTestId: string, label: string): void {
  const sel = screen.getByTestId(rowTestId).closest(".ant-select")!
    .querySelector(".ant-select-selector")!;
  fireEvent.mouseDown(sel);
  const opt = (Array.from(document.querySelectorAll(".ant-select-item-option")) as HTMLElement[])
    .find((o) => (o.textContent ?? "").trim() === label);
  if (!opt) throw new Error("下拉里没有来源「" + label + "」：词表变了本门要跟进");
  fireEvent.click(opt);
}

/** 展开某行的表达式类型下拉并按 label 点选项（D540）。 */
function pickExprType(rowTestId: string, label: string): void {
  const sel = screen.getByTestId(rowTestId).closest(".ant-select")!
    .querySelector(".ant-select-selector")!;
  fireEvent.mouseDown(sel);
  const opt = (Array.from(document.querySelectorAll(".ant-select-item-option")) as HTMLElement[])
    .find((o) => (o.textContent ?? "").trim() === label);
  if (!opt) throw new Error("下拉里没有表达式类型「" + label + "」：词表变了本门要跟进");
  fireEvent.click(opt);
}

/** 受控包装：真实调用点（PropsPanel / RequestEditor）都是外层 state 驱动。 */
function Harness({ initial, prefix = "x", ro = false, sink }: {
  initial: ExtractorRow[]; prefix?: string; ro?: boolean; sink?: (rows: ExtractorRow[]) => void;
}) {
  const [rows, setRows] = useState<ExtractorRow[]>(initial);
  return <ExtractorListEditor rows={rows} prefix={prefix} ro={ro}
    onChange={(r) => { setRows(r); sink?.(r); }} />;
}

beforeEach(() => cleanup());

describe("cleanExtractors / emptyExtractorRow：提交前的清洗口径", () => {
  it("空行钮新增的行是显式三键：from 不留 undefined（下拉显示空白＝让人以为没选所以不生效）", () => {
    expect(emptyExtractorRow()).toEqual({ var: "", from: "last_response", expr: "" });
  });

  it("丢掉没填变量名的行；expr 一律落成字符串；from 缺失兜底 last_response", () => {
    expect(cleanExtractors([
      { var: "  ", expr: "$.a" },                       // 空格名＝还没写完，不是写错
      {},                                                // 整行空
      { var: "tk", expr: 3 },                           // 数字 expr：后端 stringify 前不想再猜
      { var: "st", from: "status", expr: null },        // status 不吃表达式
      { var: "h", from: "header", expr: "X-T" },
    ])).toEqual([
      { var: "tk", from: "last_response", expr: "3" },
      { var: "st", from: "status", expr: "" },
      { var: "h", from: "header", expr: "X-T" },
    ]);
  });

  it("正对照：全空数组清洗后仍是空数组（不许凭空调出一行）", () => {
    expect(cleanExtractors([])).toEqual([]);
    expect(cleanExtractors([{ var: "" }])).toEqual([]);
  });
});

describe("D540 表达式类型：默认 JSONPath，选别的才写 expr_type", () => {
  it("选正则 → 行上多 expr_type=regex、占位符换成正则样例；选回 JSONPath 把键删掉", () => {
    let last: ExtractorRow[] = [];
    render(<Harness initial={[{ var: "tk", from: "last_response", expr: "$.a" }]}
      prefix="e" sink={(r) => { last = r; }} />);
    expect(screen.getByTestId("e-expr-type-0").textContent).toContain("JSONPath");
    pickExprType("e-expr-type-0", "正则");
    expect(last).toEqual([{ var: "tk", from: "last_response", expr: "$.a", expr_type: "regex" }]);
    expect(screen.queryByPlaceholderText("JSONPath，如 $.data.id")).toBeNull();
    expect(screen.getByPlaceholderText("正则，如 token=(\\w+)")).not.toBeNull();
    pickExprType("e-expr-type-0", "JSONPath");
    expect(last).toEqual([{ var: "tk", from: "last_response", expr: "$.a" }]);
    expect(Object.keys(last[0]).sort()).toEqual(["expr", "from", "var"]);
  });

  it("响应头来源不画表达式类型选择；切回响应体时按旧数据默认 JSONPath 显示", () => {
    render(<Harness initial={[{ var: "h", from: "header", expr: "X-T" }]} />);
    expect(screen.queryByTestId("x-expr-type-0")).toBeNull();
    pickFrom("x-from-0", "响应体（JSONPath）");
    expect(screen.getByTestId("x-expr-type-0").textContent).toContain("JSONPath");
  });

  it("cleanExtractors 保留非默认 expr_type；jsonpath/header/status 不写这个键（老行逐字同形）", () => {
    expect(cleanExtractors([
      { var: "a", expr: "token=(\\w+)", expr_type: "regex" },
      { var: "b", expr: "$.x", expr_type: "jsonpath" },
      { var: "c", expr: "//id", expr_type: "xpath" },
      { var: "d", from: "header", expr: "X-T", expr_type: "regex" },
    ])).toEqual([
      { var: "a", from: "last_response", expr: "token=(\\w+)", expr_type: "regex" },
      { var: "b", from: "last_response", expr: "$.x" },
      { var: "c", from: "last_response", expr: "//id", expr_type: "xpath" },
      { var: "d", from: "header", expr: "X-T" },
    ]);
  });

  it("只读门管住表达式类型选择（disabled）", () => {
    render(<Harness initial={[{ var: "tk", from: "last_response", expr: "$.a", expr_type: "regex" }]} ro />);
    const sel = screen.getByTestId("x-expr-type-0").closest(".ant-select")!;
    expect(sel.className).toContain("ant-select-disabled");
  });

  it("老数据有 expr_type 时显示对应类型（regex 的老行不回显成 JSONPath）", () => {
    render(<Harness initial={[{ var: "tk", expr: "token=(\\w+)", expr_type: "regex" }]} />);
    expect(screen.getByTestId("x-expr-type-0").textContent).toContain("正则");
    expect(screen.getByPlaceholderText("正则，如 token=(\\w+)")).not.toBeNull();
  });
});

describe("ExtractorListEditor：行形状与联动", () => {
  // onChange 拿到的数组必须**不多出别的键**：场景侧既有测试按逐字对象相等断言 config.rules。
  it("改变量名/表达式：只在原行上打补丁，不多塞 id/enabled 之类的键", () => {
    let last: ExtractorRow[] = [];
    render(<ExtractorListEditor rows={[{ var: "tk", from: "last_response", expr: "$.a" }]}
      onChange={(r) => { last = r; }} prefix="e" />);
    fireEvent.change(screen.getByTestId("e-var-0"), { target: { value: "token" } });
    expect(last).toEqual([{ var: "token", from: "last_response", expr: "$.a" }]);
    fireEvent.change(screen.getByTestId("e-expr-0"), { target: { value: "$.b" } });
    expect(last).toEqual([{ var: "tk", from: "last_response", expr: "$.b" }]);
    expect(Object.keys(last[0]).sort()).toEqual(["expr", "from", "var"]);
  });

  it("老数据没有 from → 界面显出生效值「响应体」，切到响应头换占位符并落 from", () => {
    const seen: ExtractorRow[][] = [];
    render(<Harness initial={[{ var: "tid", expr: "$.x" }]} sink={(r) => seen.push(r)} />);
    // 缺省=响应体：生效值要写出来，留空白会让人以为「没选所以不生效」
    expect(screen.getByTestId("x-from-0").textContent).toContain("响应体");
    expect(screen.getByPlaceholderText("JSONPath，如 $.data.id")).not.toBeNull();
    pickFrom("x-from-0", "响应头");
    expect(seen.length, "受控链路必须真把改动交回外层").toBeGreaterThan(0);
    expect(seen.at(-1)).toEqual([{ var: "tid", expr: "$.x", from: "header" }]);
    // 换来源要同时换掉提示：响应头的 expr 是头名，再留 JSONPath 样例就是骗人
    // （这一句同时是上面 pickFrom 的正对照：画面没跟着换，占位符就不会变）
    expect(screen.queryByPlaceholderText("JSONPath，如 $.data.id")).toBeNull();
    expect(screen.getByPlaceholderText("响应头名，如 X-Trace-Id")).not.toBeNull();
  });

  it("状态码来源不吃表达式：expr 输入框 disabled（能填但被忽略＝假输入框）", () => {
    render(<Harness initial={[{ var: "code", expr: "$.x" }]} />);
    pickFrom("x-from-0", "状态码");
    expect((screen.getByPlaceholderText("状态码来源不需要表达式") as HTMLInputElement).disabled).toBe(true);
  });

  it("删行只删那一行；加行钮追加一条显式空行", () => {
    let last: ExtractorRow[] = [];
    render(<ExtractorListEditor
      rows={[{ var: "a", from: "last_response", expr: "$.a" }, { var: "b", from: "status", expr: "" }]}
      onChange={(r) => { last = r; }} prefix="e" />);
    fireEvent.click(screen.getByLabelText("删提取规则0"));
    expect(last).toEqual([{ var: "b", from: "status", expr: "" }]);
    fireEvent.click(screen.getByTestId("e-add"));
    expect(last.at(-1)).toEqual(emptyExtractorRow());
  });

  it("只读门一处判定：三个输入全 disabled，删行钮与加行钮都不画", () => {
    render(<Harness initial={[{ var: "tk", from: "header", expr: "X-T" }]} ro />);
    for (const id of ["x-var-0", "x-expr-0"]) {
      expect((screen.getByTestId(id) as HTMLInputElement).disabled, id + " 只读时必须禁用").toBe(true);
    }
    const sel = screen.getByTestId("x-from-0").closest(".ant-select")!;
    expect(sel.className).toContain("ant-select-disabled");
    // 缺席断言要有正对照，否则「钮本来就不画」与「门生效」分不开：同屏换个可写渲染必须数得出这两样
    expect(screen.queryByLabelText("删提取规则0")).toBeNull();
    expect(screen.queryByTestId("x-add")).toBeNull();
    cleanup();
    render(<Harness initial={[{ var: "tk", from: "header", expr: "X-T" }]} />);
    expect(screen.queryByLabelText("删提取规则0")).not.toBeNull();
    expect(screen.queryByTestId("x-add")).not.toBeNull();
  });
});

describe("提取器页签：只在调用方给了 extractors 时才画（接口定义不许有假页签）", () => {
  function EditorHarness({ initial }: { initial?: ExtractorRow[] }) {
    const [d, setD] = useState(toDraft({ method: "GET", url: "/x" } as RequestObject));
    const [xs, setXs] = useState<ExtractorRow[]>(initial ?? []);
    // undefined 与 [] 必须是两种渲染：undefined = 调用方没有提取器这回事（接口定义），
    // [] = 有但还没配（用例新建态）——两者都画页签的话，接口定义就多了个存不进去的假门。
    return (
      <RequestEditor value={d} onChange={setD} testIdPrefix="h"
        extractors={initial === undefined ? undefined : xs} onExtractorsChange={setXs} />
    );
  }

  it("传了 extractors → 页签存在；没传 → 一个页签都不画", () => {
    const { unmount } = render(<EditorHarness />);
    expect(screen.queryByRole("tab", { name: /^提取器/ })).toBeNull();
    unmount();
    render(<EditorHarness initial={[{ var: "tk", from: "last_response", expr: "$.a" }]} />);
    expect(screen.getByRole("tab", { name: /^提取器\(1\)/ })).not.toBeNull();
  });

  it("标题里的条数只算填了变量名的行（空行不算一条提取器）", () => {
    render(<EditorHarness initial={[
      { var: "tk", from: "last_response", expr: "$.a" }, { var: "  " }, {},
    ]} />);
    expect(screen.getByRole("tab", { name: /^提取器\(1\)/ })).not.toBeNull();
  });

  it("页签里真能加行改行：加出来的空行不算条数，填了变量名才算", () => {
    render(<EditorHarness initial={[]} />);
    expect(screen.getByRole("tab", { name: /^提取器\(0\)/ })).not.toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: /^提取器/ }));
    fireEvent.click(screen.getByTestId("h-extract-add"));
    expect(screen.getByTestId("h-extract-0")).not.toBeNull();
    // 编辑器不提前洗空行：洗是提交时的事（cleanExtractors），画面上要保留用户刚点的那一行
    expect(screen.getByRole("tab", { name: /^提取器\(0\)/ })).not.toBeNull();
    fireEvent.change(screen.getByTestId("h-extract-var-0"), { target: { value: "uid" } });
    expect(screen.getByRole("tab", { name: /^提取器\(1\)/ })).not.toBeNull();
  });

  it("正对照：断言页签始终在场（提取器页签的缺席不是整个 Tabs 少渲染）", () => {
    render(<EditorHarness />);
    expect(screen.getByRole("tab", { name: /^断言/ })).not.toBeNull();
  });
});

describe("提取器不进请求对象（cleanRequest 口径）", () => {
  it("cleanRequest 洗掉 extractors：它不是请求对象的字段，后端 RequestIn 没这键", () => {
    const dirty = { method: "GET", url: "/a",
      assertions: [{ type: "status_code", expected: 200 }] } as unknown as RequestObject;
    (dirty as unknown as Record<string, unknown>).extractors = [{ var: "tk", expr: "$.a" }];
    const clean = cleanRequest(dirty);
    expect("extractors" in clean).toBe(false);
    expect(JSON.stringify(clean)).not.toContain("tk");
    // 同一次清洗必须保住 assertions：只在 extractors 上做文章，别把断言一起洗掉
    expect(clean.assertions).toEqual([{ type: "status_code", expected: 200 }]);
  });

  it("正对照：断言在清洗后仍在（证明缺席断言有覆盖面，不是整键被吞）", () => {
    const c = cleanRequest({ method: "POST", url: "/b",
      assertions: [{ type: "body_contains", expected: "ok" }] });
    expect(c.assertions).toHaveLength(1);
  });
});

describe("唯一实现点：场景面板与用例页签共用同一个编辑器", () => {
  const sceneSrc = readSrc(SCENE_PANEL, "场景侧的行编辑器归属要能取证");
  const sharedSrc = readSrc(SHARED_EDITOR, "唯一实现点本体要能取证");

  it("PropsPanel 不自己抄行形状：import 共享编辑器，且不再自带词表/占位符表", () => {
    expect(sceneSrc).toContain("./api/ExtractorListEditor");
    expect(sceneSrc).not.toMatch(/EXTRACT_SOURCES/);
    expect(sceneSrc).not.toMatch(/EXPR_HINT\s*[:=]/);
    // 正对照：同一套正则在共享编辑器本体上必须命中——否则上面那两句是恒绿的
    expect(sharedSrc).toMatch(/EXTRACT_SOURCES/);
    expect(sharedSrc).toMatch(/EXPR_HINT\s*[:=]/);
  });

  it("词表只在 req.ts 一处定义：编辑器的下拉只吃那份 import，不写字面选项", () => {
    expect(sharedSrc).toMatch(/import \{[^}]*EXTRACT_SOURCES[^}]*\} from "\.\/req"/);
    // 生效的 options 表达式必须**就是**那个 import 来的标识符：写成 options={[{value:…}]}
    // 才是这条洞的真实形状（上一版只查 `const X = [...]`，行内字面量整个漏掉）。
    expect(sharedSrc).toContain("options={EXTRACT_SOURCES}");
    expect(sharedSrc).not.toContain('value: "last_response"');
    // 正对照：字面选项确实在 req.ts 里。不在的话上面那句 not.toContain 是恒绿的。
    expect(readSrc(REQ, "词表本体要能取证")).toContain('value: "last_response"');
  });

  it("场景的 api_case 步骤要说清「用例提取器已经并进变量表」，否则用户会再补一条提取步骤", () => {
    // D356 新增的那段话：用例提取器取到的变量直接进 ctx.vars，不需要再造一个 extract 步骤。
    // 钉源码而不是挂载渲染：这段是 api_case 断言页签里的静态说明，挂载它要造整条用例链路。
    expect(sceneSrc).toContain("提取器同样跟着用例走");
    expect(sceneSrc).toContain("用例的「提取器」页签");
    // 既有话术不许被改掉（PropsPanel.test.tsx:357 按这四个字认）
    expect(sceneSrc).toContain("断言跟着用例走");
  });

  it("fromDraft 不会凭空造出 extractors 键（请求对象往返不夹带提取器）", () => {
    const round = fromDraft(toDraft({ method: "GET", url: "/x" } as RequestObject));
    expect("extractors" in round).toBe(false);
  });
});
