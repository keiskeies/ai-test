// §14 硬条款「序列化/反序列化必测往返」在 auth 上的落点 + Auth 页签行为钉。
// 手法同 ImportWizard.test.tsx：jsdom + testId 定位；antd Select 用 mouseDown 展开。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

// R49/D174：Body/脚本断言字段换懒加载 CodeEditor（monaco）。桩成 textarea 的写法与
// scene/PropsPanel.test.tsx:51、adb/StepParams.test.tsx:10 同源，这里多转发 readOnly→disabled，
// 让「只读不可改」那条断言仍打在桩上（monaco 本体渲染归 e2e/editor.spec.mjs）。
vi.mock("../components/CodeEditor", () => ({
  default: (props: { value?: string; onChange?: (v: string) => void; readOnly?: boolean }) => (
    <textarea data-testid="code-editor-stub" value={props.value ?? ""} disabled={props.readOnly}
      onChange={(e) => props.onChange?.(e.target.value)} />
  ),
}));

import RequestEditor, { draftTimeouts, fromDraft, toDraft } from "./RequestEditor";
import { clampStatus } from "./ResponseEditor";
import { cleanRequest, cleanTimeouts } from "./req";
import type { Pair, RequestObject } from "./req";
import { useState } from "react";

describe("toDraft / fromDraft auth 往返（§14）", () => {
  it("basic：存 → 载 → 存 逐字一致，凭据不丢", () => {
    const r: RequestObject = { method: "GET", url: "/x",
      auth: { type: "basic", config: { username: "u", password: "p" } } };
    const d = toDraft(r);
    expect(d.auth).toEqual({ type: "basic", username: "u", password: "p", token: "" });
    expect(fromDraft(d).auth).toEqual({ type: "basic", config: { username: "u", password: "p" } });
  });

  it("bearer：token 原样往返", () => {
    const r: RequestObject = { method: "POST", url: "/y",
      auth: { type: "bearer", config: { token: "tk-1" } } };
    expect(fromDraft(toDraft(r)).auth).toEqual({ type: "bearer", config: { token: "tk-1" } });
  });

  it("缺省与 none：无 auth 键的历史数据 → 显式 {type:none}，再往返仍一致", () => {
    const legacy: RequestObject = { method: "GET", url: "/z" };
    const once = fromDraft(toDraft(legacy));
    expect(once.auth).toEqual({ type: "none" });
    expect(fromDraft(toDraft(once)).auth).toEqual({ type: "none" });
  });

  it("cleanRequest 保留 auth：调试请求体不会把认证洗掉", () => {
    const c = cleanRequest({ method: "GET", url: "/a",
      auth: { type: "bearer", config: { token: "t" } } });
    expect(c.auth).toEqual({ type: "bearer", config: { token: "t" } });
  });
});

function openAuthSelect(): void {
  const sel = screen.getByTestId("req-auth-type").closest(".ant-select")!
    .querySelector(".ant-select-selector")!;
  fireEvent.mouseDown(sel);
}

/** 断言行的类型下拉展开：antd Select 靠 mousedown 在 selector 上触发。 */
function openAssertTypeSelect(i: number): void {
  const sel = screen.getByTestId("req-assert-type-" + i).closest(".ant-select")!
    .querySelector(".ant-select-selector")!;
  fireEvent.mouseDown(sel);
}

function clickAssertTab(): void {
  fireEvent.click(screen.getByRole("tab", { name: /^断言/ }));
}

/** R49/D174：字段 testid 现在包在外层 div 上，真正的编辑面是里面的 CodeEditor（桩）。
 *  从字段 wrapper 内部取编辑器——若哪天字段退回裸 TextArea（内层编辑器消失），
 *  这里 byTestId 找不到编辑器，测试必红，升级不会被静默回退。 */
async function editorIn(fieldTestId: string): Promise<HTMLElement> {
  const wrapper = screen.getByTestId(fieldTestId);
  return within(wrapper).findByTestId("code-editor-stub");
}

/** 在展开的下拉里按 label 点选项，返回选项节点供 disabled 断言。
 *  按 option 节点的 textContent 找：曾经 hint 分支会把 label 包进 Tooltip，
 *  两种 DOM 形状下本定位都要命中；现在只剩裸 label 一种形状，定位不改也能跑。 */
function pickAssertType(i: number, label: string): HTMLElement {
  openAssertTypeSelect(i);
  const opts = Array.from(document.querySelectorAll(".ant-select-item-option")) as HTMLElement[];
  const opt = opts.find((o) => (o.textContent ?? "").includes(label))!;
  fireEvent.click(opt);
  return opt;
}

/** 受控包装：真实页面（api.tsx/CaseList.tsx）都是 state 驱动，编辑器自己不改值。 */
function Harness({ initial, onChange, prefix }: {
  initial: RequestObject | null; onChange?: (v: unknown) => void; prefix?: string;
}) {
  const [d, setD] = useState(toDraft(initial));
  return <RequestEditor value={d} testIdPrefix={prefix}
    onChange={(nd) => { setD(nd); onChange?.(nd); }} />;
}

describe("Auth 页签交互", () => {
  beforeEach(() => cleanup());

  it("缺省 none：只有类型选择，没有凭据输入框", () => {
    render(<Harness initial={null} />);
    fireEvent.click(screen.getByRole("tab", { name: "认证配置" }));
    expect(screen.getByTestId("req-auth-type")).not.toBeNull();
    expect(screen.queryByTestId("req-auth-username")).toBeNull();
    expect(screen.queryByTestId("req-auth-token")).toBeNull();
  });

  it("选 basic：出现用户名 + 密码框；改值经 onChange 落进 value.auth", () => {
    const seen: unknown[] = [];
    render(<Harness initial={null} onChange={(v) => seen.push(v)} />);
    fireEvent.click(screen.getByRole("tab", { name: "认证配置" }));
    openAuthSelect();
    fireEvent.click(screen.getByText("basic", { selector: ".ant-select-item-option-content" }));
    fireEvent.change(screen.getByTestId("req-auth-username"), { target: { value: "u" } });
    fireEvent.change(screen.getByTestId("req-auth-password"), { target: { value: "p" } });
    const last = seen.at(-1) as { auth: { type: string; username: string; password: string } };
    expect(last.auth).toMatchObject({ type: "basic", username: "u", password: "p" });
  });

  it("bearer token 是密码框：DOM 里不以明文 type=text 渲染", () => {
    render(<Harness initial={{ method: "GET", url: "/x",
      auth: { type: "bearer", config: { token: "tk" } } }} />);
    fireEvent.click(screen.getByRole("tab", { name: "认证配置(bearer)" }));
    const el = screen.getByTestId("req-auth-token") as HTMLInputElement;
    // antd Input.Password 默认密文（type=password），且当前值确实进了受控输入
    expect(el.type).toBe("password");
    expect(el.value).toBe("tk");
  });

  it("testId 前缀隔离：两个编辑器并存时定位互不串（调试/用例共用同一组件）", () => {
    render(<div>
      <Harness initial={null} prefix="def" />
      <Harness initial={null} prefix="case" />
    </div>);
    // antd Tabs 懒渲染面板：各自点开 Auth 页签再断言
    for (const t of screen.getAllByRole("tab", { name: "认证配置" })) fireEvent.click(t);
    expect(screen.getByTestId("def-auth-type")).not.toBeNull();
    expect(screen.getByTestId("case-auth-type")).not.toBeNull();
  });
});

describe("脚本断言（执行核 1B 起真求值，UI 不许再挂假门）", () => {
  beforeEach(() => cleanup());

  it("「脚本断言」选项存在、未置灰、可点选", () => {
    render(<Harness initial={null} />);
    clickAssertTab();
    fireEvent.click(screen.getByTestId("req-assert-add"));
    const opt = pickAssertType(0, "脚本断言");
    expect(opt.className).not.toContain("ant-select-item-option-disabled");
    // 点选真的生效：切到 script 后代码输入框出现
    expect(screen.getByTestId("req-assert-code-0")).not.toBeNull();
  });

  it("选中 script 出现代码输入框；敲进去的正文经 onChange 落进 assertions[0].code", async () => {
    const seen: unknown[] = [];
    render(<Harness initial={null} onChange={(v) => seen.push(v)} />);
    clickAssertTab();
    fireEvent.click(screen.getByTestId("req-assert-add"));
    pickAssertType(0, "脚本断言");
    fireEvent.change(await editorIn("req-assert-code-0"), { target: { value: "assert ctx.last_response" } });
    const last = seen.at(-1) as { assertions: { type: string; code: string }[] };
    expect(last.assertions[0]).toMatchObject({ type: "script", code: "assert ctx.last_response" });
  });

  it("script 行的毫秒框绑 timeout_ms：单条脚本沙箱时限（§8.5）", () => {
    const seen: unknown[] = [];
    render(<Harness initial={{ method: "GET", url: "/x",
      assertions: [{ type: "script", code: "assert 1" }] }} onChange={(v) => seen.push(v)} />);
    clickAssertTab();
    // antd InputNumber 的 data-* 落点是版本实现细节：拿到的节点可能是 wrapper，自己就是 input 时直接用
    const node = screen.getByTestId("req-assert-timeout-0");
    const input = node.tagName === "INPUT" ? node : node.querySelector("input")!;
    fireEvent.change(input, { target: { value: "3000" } });
    const last = seen.at(-1) as { assertions: { timeout_ms: number }[] };
    expect(last.assertions[0].timeout_ms).toBe(3000);
  });

  it("script→status_code 切换：残留 code 归零，不随保存流向后端", () => {
    const seen: unknown[] = [];
    render(<Harness initial={{ method: "GET", url: "/x",
      assertions: [{ type: "script", code: "assert 1", timeout_ms: 3000 }] }} onChange={(v) => seen.push(v)} />);
    clickAssertTab();
    pickAssertType(0, "状态码");
    const last = seen.at(-1) as { assertions: Record<string, unknown>[] };
    expect(last.assertions[0]).toMatchObject({ type: "status_code" });
    expect(last.assertions[0].code).toBeNull();
    expect(last.assertions[0].timeout_ms).toBeNull();
    expect(screen.queryByTestId("req-assert-code-0")).toBeNull();
  });

  it("status_code→script 切换：expected 归零（脚本判定不看 expected）", () => {
    const seen: unknown[] = [];
    render(<Harness initial={{ method: "GET", url: "/x",
      assertions: [{ type: "status_code", expected: 200 }] }} onChange={(v) => seen.push(v)} />);
    clickAssertTab();
    pickAssertType(0, "脚本断言");
    const last = seen.at(-1) as { assertions: Record<string, unknown>[] };
    expect(last.assertions[0]).toMatchObject({ type: "script" });
    expect(last.assertions[0].expected).toBeNull();
  });

  it("code 进请求对象往返：toDraft→fromDraft 不洗掉脚本正文", () => {
    const r: RequestObject = { method: "POST", url: "/s",
      assertions: [{ type: "script", code: "assert ctx.vars['ok']", timeout_ms: 4000 }] };
    expect(fromDraft(toDraft(r)).assertions?.[0]).toMatchObject({ type: "script", code: "assert ctx.vars['ok']", timeout_ms: 4000 });
  });

  it("readOnly（详情/回放）：脚本文正文原样可读，不是空输入框", async () => {
    render(<RequestEditor readOnly value={toDraft({ method: "GET", url: "/x",
      assertions: [{ type: "script", code: "assert ctx.last_response['status'] == 200" }] })} />);
    clickAssertTab();
    const el = await editorIn("req-assert-code-0") as HTMLTextAreaElement;
    expect(el.value).toBe("assert ctx.last_response['status'] == 200");
    expect(el.disabled).toBe(true); // readOnly 透传到 CodeEditor（R49 升级后的门）
  });
});

describe("Body 页签（R49/D174：正文输入 = CodeEditor）", () => {
  beforeEach(() => cleanup());

  it("type=none 不给出正文编辑器；切 JSON 后出现 CodeEditor 且初值原样渲染", async () => {
    render(<Harness initial={null} />);
    fireEvent.click(screen.getByRole("tab", { name: "请求体" }));
    expect(screen.queryByTestId("req-body-content")).toBeNull();
    const sel = screen.getByTestId("req-body-type").closest(".ant-select")!
      .querySelector(".ant-select-selector")!;
    fireEvent.mouseDown(sel);
    // 下拉写的是档位名（JSON / XML / 纯文本…）而不是内部值：bodyTypes.contract.test.ts
    // 钉的是「值集同源」，标签由这条腿钉「界面说人话」。
    fireEvent.click(screen.getByText("JSON", { selector: ".ant-select-item-option-content" }));
    expect(screen.getByTestId("req-body-content")).not.toBeNull();
    const ed = await editorIn("req-body-content") as HTMLTextAreaElement;
    expect(ed.value).toBe("");
  });

  it("已有正文进编辑器（初始值渲染）；编辑经 onChange 落进 value.body.content", async () => {
    const seen: unknown[] = [];
    render(<Harness initial={{ method: "POST", url: "/x",
      body: { type: "json", content: "{\"a\": 1}" } }} onChange={(v) => seen.push(v)} />);
    fireEvent.click(screen.getByRole("tab", { name: "请求体" }));
    const ed = await editorIn("req-body-content") as HTMLTextAreaElement;
    expect(ed.value).toBe("{\"a\": 1}");
    fireEvent.change(ed, { target: { value: "{\"a\": 2}" } });
    const last = seen.at(-1) as { body: { type: string; content: string } };
    expect(last.body).toMatchObject({ type: "json", content: "{\"a\": 2}" });
  });

  it("readOnly：正文只读渲染进 CodeEditor（disabled 透传），不是空输入框", async () => {
    render(<RequestEditor readOnly value={toDraft({ method: "POST", url: "/x",
      body: { type: "text", content: "k=v&x=1" } })} />);
    fireEvent.click(screen.getByRole("tab", { name: "请求体" }));
    const ed = await editorIn("req-body-content") as HTMLTextAreaElement;
    expect(ed.value).toBe("k=v&x=1");
    expect(ed.disabled).toBe(true);
  });
});

describe("文案兑现：页签计数只算将执行的行；断言时限留空必须是 null", () => {
  beforeEach(() => cleanup());

  it("页签计数只算启用行：一条停用时报「断言(1 · 停用 1)」，不谎称 2 条参与执行", () => {
    // 后端 shared/assertions.py evaluate 只跳 enabled is False 且不产结果行：
    // 页签写总数就是虚报——同屏的开关 tooltip 明说停用行「报告里也不出现」。
    render(<Harness initial={{ method: "GET", url: "/x", assertions: [
      { type: "status_code", expected: 200 },
      { type: "body_contains", expected: "a", enabled: false },
    ] }} />);
    const tab = screen.getByRole("tab", { name: "断言(1 · 停用 1)" });
    expect(tab.textContent).not.toContain("断言(2)");
  });

  it("清空毫秒框：emit timeout_ms:null（留空可达），不再落 0 的假阈值", () => {
    // 0 对 response_time_lt 是恒假阈值（elapsed_ms < 0）、对 script 是回落到没要的默认。
    const seen: unknown[] = [];
    render(<Harness initial={{ method: "GET", url: "/x",
      assertions: [{ type: "script", code: "assert 1", timeout_ms: 3000 }] }} onChange={(v) => seen.push(v)} />);
    clickAssertTab();
    const node = screen.getByTestId("req-assert-timeout-0");
    const input = node.tagName === "INPUT" ? node : node.querySelector("input")!;
    fireEvent.change(input, { target: { value: "" } });
    const last = seen.at(-1) as { assertions: Record<string, unknown>[] };
    expect(last.assertions[0].timeout_ms).toBeNull();
  });
});

describe("正则断言 + 启用开关 + 排序（D78）", () => {
  beforeEach(() => cleanup());

  it("选「正则」：期望框挂正则占位，另有可选 JSONPath 框，两者经 onChange 落值", () => {
    const seen: unknown[] = [];
    render(<Harness initial={null} onChange={(v) => seen.push(v)} />);
    clickAssertTab();
    fireEvent.click(screen.getByTestId("req-assert-add"));
    pickAssertType(0, "正则");
    fireEvent.change(screen.getByTestId("req-assert-expected-0"), { target: { value: "^tk$" } });
    fireEvent.change(screen.getByTestId("req-assert-path-0"), { target: { value: "$.data.token" } });
    const last = seen.at(-1) as { assertions: Record<string, unknown>[] };
    expect(last.assertions[0]).toMatchObject({ type: "regex", expected: "^tk$", path: "$.data.token" });
  });

  it("选「XPath」：表达式框出现且占位是 XPath 不是 JSONPath（D355 第 6 条腿）", () => {
    // 这条钉的是「表里有这个类型 ⇒ 有地方填表达式」。契约测试只比两张表的值集，
    // 管不到输入框；少了它，加类型只改下拉就会出现「选得中、填不上」的假门。
    const seen: unknown[] = [];
    render(<Harness initial={null} onChange={(v) => seen.push(v)} />);
    clickAssertTab();
    fireEvent.click(screen.getByTestId("req-assert-add"));
    pickAssertType(0, "XPath");
    const input = screen.getByTestId("req-assert-path-0") as HTMLInputElement;
    expect(input.placeholder).toContain("XPath");
    expect(input.placeholder).not.toContain("JSONPath"); // 复用 JSONPath 占位会教人写错语法
    fireEvent.change(input, { target: { value: "//order/@id" } });
    const last = seen.at(-1) as { assertions: Record<string, unknown>[] };
    expect(last.assertions[0]).toMatchObject({ type: "xpath", path: "//order/@id" });
  });

  it("启用开关：缺省显示启用；关掉落 enabled:false，再开落 true", () => {
    const seen: unknown[] = [];
    render(<Harness initial={{ method: "GET", url: "/x",
      assertions: [{ type: "status_code", expected: 200 }] }} onChange={(v) => seen.push(v)} />);
    clickAssertTab();
    const sw = screen.getByTestId("req-assert-enabled-0").closest(".ant-switch")!;
    expect(sw.className).toContain("ant-switch-checked"); // 无 enabled 键 = 启用（老数据语义）
    fireEvent.click(sw);
    let last = seen.at(-1) as { assertions: Record<string, unknown>[] };
    expect(last.assertions[0].enabled).toBe(false);
    fireEvent.click(sw);
    last = seen.at(-1) as { assertions: Record<string, unknown>[] };
    expect(last.assertions[0].enabled).toBe(true);
  });

  it("enabled:false 进请求对象往返：toDraft→fromDraft 不洗掉停用标记", () => {
    const r: RequestObject = { method: "GET", url: "/x",
      assertions: [{ type: "body_contains", expected: "a", enabled: false }] };
    expect(fromDraft(toDraft(r)).assertions?.[0]).toMatchObject({ type: "body_contains", enabled: false });
  });

  it("上移/下移改数组顺序；首行上移、末行下移禁得住（不越界）", () => {
    const seen: unknown[] = [];
    render(<Harness initial={{ method: "GET", url: "/x", assertions: [
      { type: "status_code", expected: 200 },
      { type: "body_contains", expected: "a" },
      { type: "response_time_lt", timeout_ms: 100 },
    ] }} onChange={(v) => seen.push(v)} />);
    clickAssertTab();
    expect((screen.getByTestId("req-assert-up-0").closest("button") ?? screen.getByTestId("req-assert-up-0") as HTMLButtonElement).disabled).toBe(true);
    const down = (screen.getByTestId("req-assert-down-2").closest("button") ?? screen.getByTestId("req-assert-down-2") as HTMLButtonElement);
    expect(down.disabled).toBe(true);
    // 第 2 行（body_contains）上移 → 排到 status_code 前
    const up1 = (screen.getByTestId("req-assert-up-1").closest("button") ?? screen.getByTestId("req-assert-up-1") as HTMLButtonElement);
    fireEvent.click(up1);
    const last = seen.at(-1) as { assertions: { type: string }[] };
    expect(last.assertions.map((a) => a.type)).toEqual(["body_contains", "status_code", "response_time_lt"]);
  });
});

// ── D489 form-data（表单 multipart）字段表面板 ────────────────────────────────
// 这一档的存法不是文本正文而是字段表（body.content = 紧凑 JSON 的 pairs 列表），
// 要钉的都是「字段表面」独有的病：表画错 = 用户以为填了、存的是另一套东西。
function pickBodyType(label: string): void {
  const sel = screen.getByTestId("req-body-type").closest(".ant-select")!
    .querySelector(".ant-select-selector")!;
  fireEvent.mouseDown(sel);
  fireEvent.click(screen.getByText(label, { selector: ".ant-select-item-option-content" }));
}

describe("D489 Body 页签的 form-data 字段表", () => {
  beforeEach(() => cleanup());

  it("切到「表单 multipart」：出现字段表，正文编辑器不再画", () => {
    render(<Harness initial={{ method: "POST", url: "/x", body: { type: "form-data", content: "" } }} />);
    fireEvent.click(screen.getByRole("tab", { name: "请求体" }));
    pickBodyType("表单 multipart");
    expect(screen.getByTestId("req-body-formdata")).not.toBeNull();
    // 字段表和 CodeEditor 互斥：同时画会有两个"正文"，用户不知道哪一份会被发出去
    expect(screen.queryByTestId("req-body-content")).toBeNull();
  });

  it("紧凑 JSON 字段表回显成行；值里的 & 原样在（form 档栽在这里，这一档不受影响）", () => {
    render(<Harness initial={{ method: "POST", url: "/x",
      body: { type: "form-data", content: '[["note","a&b"],["kind","invoice"]]' } }} />);
    fireEvent.click(screen.getByRole("tab", { name: "请求体" }));
    expect((screen.getByTestId("req-body-fd-key-0") as HTMLInputElement).value).toBe("note");
    expect((screen.getByTestId("req-body-fd-val-0") as HTMLInputElement).value).toBe("a&b");
    expect((screen.getByTestId("req-body-fd-key-1") as HTMLInputElement).value).toBe("kind");
  });

  it("填一个字段就写紧凑 JSON pairs；空名行不落盘（与后端 _multipart_fields 同一口径）", () => {
    const seen: unknown[] = [];
    render(<Harness initial={{ method: "POST", url: "/x", body: { type: "form-data", content: "" } }}
      onChange={(v) => seen.push(v)} />);
    fireEvent.click(screen.getByRole("tab", { name: "请求体" }));
    fireEvent.click(screen.getByTestId("req-body-fd-add"));
    // 「添加一行」之后那行必须还在：内容按口径丢掉未命名的行，若表格直接画内容的清洗结果，
    // 用户点完添加立刻看到空表 = 根本没法填。
    expect(screen.getByTestId("req-body-fd-key-0")).not.toBeNull();
    expect((seen.at(-1) as { body: { content: string } }).body.content).toBe("");
    fireEvent.change(screen.getByTestId("req-body-fd-key-0"), { target: { value: "note" } });
    fireEvent.change(screen.getByTestId("req-body-fd-val-0"), { target: { value: "a&b" } });
    expect((seen.at(-1) as { body: { content: string } }).body)
      .toEqual({ type: "form-data", content: '[["note","a&b"]]' });
  });

  it("同名多值留得住两行；导入的 JSON 对象形状也认", () => {
    const pairs = render(<Harness initial={{ method: "POST", url: "/x",
      body: { type: "form-data", content: '[["tag","a"],["tag","b"]]' } }} />);
    fireEvent.click(screen.getByRole("tab", { name: "请求体" }));
    expect(pairs.container.querySelectorAll("[data-testid^='req-body-fd-key-']")).toHaveLength(2);
    cleanup();
    render(<Harness initial={{ method: "POST", url: "/x",
      body: { type: "form-data", content: '{"tag":"a"}' } }} />);
    fireEvent.click(screen.getByRole("tab", { name: "请求体" }));
    expect((screen.getByTestId("req-body-fd-key-0") as HTMLInputElement).value).toBe("tag");
  });

  it("正文解析不了：按空表画且不炸；切走再切回来原文还在（不静默清用户内容）", () => {
    const r: RequestObject = { method: "POST", url: "/x",
      body: { type: "form-data", content: "not-json-at-all" } };
    render(<Harness initial={r} />);
    fireEvent.click(screen.getByRole("tab", { name: "请求体" }));
    expect(screen.getByTestId("req-body-formdata")).not.toBeNull();
    expect(screen.queryByTestId("req-body-fd-key-0")).toBeNull();
    // 口径的另一半：content 本身没被清洗掉，切回 text 仍读得到那串原话
    expect(fromDraft(toDraft(r)).body).toEqual({ type: "form-data", content: "not-json-at-all" });
  });

  it("readOnly：字段表只读渲染，没有添加/删行入口", () => {
    render(<RequestEditor readOnly value={toDraft({ method: "POST", url: "/x",
      body: { type: "form-data", content: '[["note","x"]]' } })} />);
    fireEvent.click(screen.getByRole("tab", { name: "请求体" }));
    expect((screen.getByTestId("req-body-fd-key-0") as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByTestId("req-body-fd-add")).toBeNull();
  });
});

// ── D288：接口参数的「必填 / 描述」（四元键值对）──
// 后端 Pair 允许 ["名","值","1|0","描述"]；执行层只读前两位。前端必须做到：
// ① 四元载入后两列有值；② 改任何一位都不丢另外两位；③ 没填过元信息的行仍写两元，
// 旧数据/OpenAPI 导入/用例覆盖层的形状不变。
describe("D288 参数必填/描述", () => {
  beforeEach(() => cleanup());

  it("四元参数回显；取消必填后描述不丢", () => {
    render(<Harness initial={{ method: "GET", url: "/x",
      params: [["page", "1", "1", "页码，从 1 开始"]] as Pair[] }} />);
    const box = screen.getByTestId("req-param-required-0") as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect((screen.getByTestId("req-param-desc-0") as HTMLInputElement).value)
      .toBe("页码，从 1 开始");
    fireEvent.click(box);
    expect((screen.getByTestId("req-param-required-0") as HTMLInputElement).checked).toBe(false);
    expect((screen.getByTestId("req-param-desc-0") as HTMLInputElement).value)
      .toBe("页码，从 1 开始");
  });

  it("新增行写四元；保存形状只对填过元信息的行升四元", () => {
    let last: unknown;
    render(<Harness initial={null} onChange={(v) => { last = v; }} />);
    fireEvent.click(screen.getByTestId("req-param-add"));
    expect((last as { params: string[][] }).params[0]).toEqual(["", "", "0", ""]);

    // 填了必填/描述 → 四元；没填 → 两元（旧数据/导入不变）
    expect(cleanRequest({ method: "GET", url: "/x",
      params: [["page", "1", "1", "页码"]] as Pair[] }).params)
      .toEqual([["page", "1", "1", "页码"]]);
    expect(cleanRequest({ method: "GET", url: "/x",
      params: [["q", "hi", "0", "关键字"]] as Pair[] }).params)
      .toEqual([["q", "hi", "0", "关键字"]]);
    expect(cleanRequest({ method: "GET", url: "/x",
      params: [["size", "20"]] as Pair[] }).params).toEqual([["size", "20"]]);
  });
});

// ── D491 键值行的启用开关（第五位）────────────────────────────────────────────
// 后端 app/shared/pairs.py：只有第五位是 "0" 才算关，关掉的那行执行层直接跳过，
// 与删掉这一行等价（含请求头去重）。前端的口径只有 writePair 一处，所以这里钉的是：
// ① 载入认得第五位；② 关掉落 "0"、两元行先补齐三/四位再挂第五位（词表只认 2/4/5 元）；
// ③ 没画元信息列的表（请求头）不许把已有的描述抹掉；④ 页签计数不虚报。
describe("D491 参数/请求头/字段表的启用开关", () => {
  beforeEach(() => cleanup());

  it("参数表：五元停用行回显为未勾选；关掉写第五位，开回来收回两元", () => {
    let last: { params: string[][] };
    render(<Harness initial={{ method: "GET", url: "/x",
      params: [["a", "1", "0", "", "0"], ["b", "2"]] as Pair[] }}
      onChange={(v) => { last = v as { params: string[][] }; }} />);
    expect((screen.getByTestId("req-param-enabled-0") as HTMLInputElement).checked).toBe(false);
    expect((screen.getByTestId("req-param-enabled-1") as HTMLInputElement).checked).toBe(true);

    fireEvent.click(screen.getByTestId("req-param-enabled-1"));
    expect(last!.params[1]).toEqual(["b", "2", "0", "", "0"]);
    fireEvent.click(screen.getByTestId("req-param-enabled-1"));
    expect(last!.params[1]).toEqual(["b", "2"]);
  });

  it("四元行只关启用：元信息两位留着，第五位挂上去", () => {
    let last: { params: string[][] };
    render(<Harness initial={{ method: "GET", url: "/x",
      params: [["page", "1", "1", "页码"]] as Pair[] }}
      onChange={(v) => { last = v as { params: string[][] }; }} />);
    fireEvent.click(screen.getByTestId("req-param-enabled-0"));
    expect(last!.params[0]).toEqual(["page", "1", "1", "页码", "0"]);
  });

  it("请求头表：开关在第 0 行可点；关掉的头 cleanRequest 仍带第五位（执行层据此不发）", () => {
    let last: { headers: string[][] };
    render(<Harness initial={{ method: "GET", url: "/x", headers: [["X-A", "1"]] as Pair[] }}
      onChange={(v) => { last = v as { headers: string[][] }; }} />);
    fireEvent.click(screen.getByRole("tab", { name: /^请求头\(/ }));
    fireEvent.click(screen.getByTestId("req-header-enabled-0"));
    expect(last!.headers[0]).toEqual(["X-A", "1", "0", "", "0"]);
    expect(cleanRequest({ method: "GET", url: "/x", headers: last!.headers as Pair[] }).headers)
      .toEqual([["X-A", "1", "0", "", "0"]]);
  });

  it("请求头已有的必填/描述不许被抹（D378 那条「填了、被丢掉」）", () => {
    expect(cleanRequest({ method: "GET", url: "/x",
      headers: [["X-A", "1", "1", "只对分页生效"]] as Pair[] }).headers)
      .toEqual([["X-A", "1", "1", "只对分页生效"]]);
  });

  it("请求头画了元信息列：新增行四元、清空描述收回两元（与参数表同一条 writePair 口径）", () => {
    let last: { headers: string[][] };
    render(<Harness initial={{ method: "GET", url: "/x",
      headers: [["X-A", "1", "1", "租户号"], ["X-B", "2"]] as Pair[] }}
      onChange={(v) => { last = v as { headers: string[][] }; }} />);
    fireEvent.click(screen.getByRole("tab", { name: /^请求头\(/ }));
    // 四元行回显：必填勾上、描述有值
    expect((screen.getByTestId("req-header-required-0") as HTMLInputElement).checked).toBe(true);
    expect((screen.getByTestId("req-header-desc-0") as HTMLInputElement).value).toBe("租户号");
    // 新增行直接是四元（表上画着这两列）
    fireEvent.click(screen.getByTestId("req-header-add"));
    expect(last!.headers[2]).toEqual(["", "", "0", ""]);
    // 清空描述后取消必填 ⇒ 收回两元（画了列就是能改，改没了就是没了）
    fireEvent.change(screen.getByTestId("req-header-desc-0"), { target: { value: "" } });
    fireEvent.click(screen.getByTestId("req-header-required-0"));
    expect(last!.headers[0]).toEqual(["X-A", "1"]);
  });

  it("页签计数只算将发出的行：停用一条报「参数(1 · 停用 1)」，不谎称 2 条", () => {
    render(<Harness initial={{ method: "GET", url: "/x",
      params: [["a", "1"], ["b", "2", "0", "", "0"]] as Pair[] }} />);
    const tab = screen.getByRole("tab", { name: "QUERY参数(1 · 停用 1)" });
    expect(tab.textContent).not.toContain("QUERY参数(2)");
  });

  it("form-data 字段关掉：紧凑 JSON 里那一行长到五元（执行核按第五位决定发不发）", () => {
    let last: { body: { content: string } };
    render(<Harness initial={{ method: "POST", url: "/x",
      body: { type: "form-data", content: '[["note","a"]]' } }}
      onChange={(v) => { last = v as { body: { content: string } }; }} />);
    fireEvent.click(screen.getByRole("tab", { name: "请求体" }));
    fireEvent.click(screen.getByTestId("req-body-fd-enabled-0"));
    expect(JSON.parse(last!.body.content)).toEqual([["note", "a", "0", "", "0"]]);
  });

  it("readOnly：开关画出来但点不动", () => {
    render(<RequestEditor readOnly value={toDraft({ method: "GET", url: "/x",
      params: [["a", "1"]] as Pair[] })} />);
    expect((screen.getByTestId("req-param-enabled-0") as HTMLInputElement).disabled).toBe(true);
  });
});

// ── D400 三档：REST 参数 / 其他设置 / 响应内容 ────────────────────────────────
// 这三档全是「不填就不该落键」的形状。要钉的都是同一类病：静默落半个键 = 用户以为填了、
// 执行层按缺省跑、结果照报成功（本仓反复登记的那一条）。
describe("D400 REST 参数页签", () => {
  beforeEach(() => cleanup());

  it("URL 里的 {名称} 没在表里赋值 → 当场点名；填上就消失", () => {
    render(<Harness initial={{ method: "DELETE", url: "/api/scene/{scene}" }} />);
    fireEvent.click(screen.getByRole("tab", { name: /^REST参数/ }));
    expect(screen.getByTestId("req-rest-missing").textContent).toContain("{scene}");
    fireEvent.click(screen.getByTestId("req-rest-add"));
    fireEvent.change(screen.getByTestId("req-rest-key-0"), { target: { value: "scene" } });
    expect(screen.queryByTestId("req-rest-missing")).toBeNull();
  });

  it("path_params 往返：四元原样回来，空行被滤掉，不凭空造键", () => {
    const r: RequestObject = { method: "GET", url: "/order/{id}",
      path_params: [["id", "1001", "1", "订单号"], ["", ""]] };
    const d = toDraft(r);
    expect(d.path_params).toEqual([["id", "1001", "1", "订单号"], ["", ""]]);
    const back = cleanRequest(fromDraft(d));
    expect(back.path_params).toEqual([["id", "1001", "1", "订单号"]]);
    // 没填 REST 参数的历史请求：键都不该出现（每版请求快照凭白多一个 [] 是 diff 噪声）
    expect("path_params" in cleanRequest(fromDraft(toDraft({ method: "GET", url: "/x" })))).toBe(false);
  });
});

describe("D400 其他设置：双超时半填 + 跟随重定向三态", () => {
  beforeEach(() => cleanup());

  it("只填一半 → 整个 timeouts 不落键，且界面当场说「只填了一半」", () => {
    let last: unknown;
    render(<Harness initial={{ method: "GET", url: "/x", timeouts: { connect_ms: 3000, response_ms: 5000 } }}
      onChange={(v) => { last = v; }} />);
    fireEvent.click(screen.getByRole("tab", { name: "其他设置" }));
    expect(screen.queryByTestId("req-timeout-half")).toBeNull();
    // 清掉响应超时 ⇒ 半填
    fireEvent.change(screen.getByTestId("req-response-timeout"), { target: { value: "" } });
    expect(screen.getByTestId("req-timeout-half")).toBeTruthy();
    const d = last as Parameters<typeof fromDraft>[0];
    expect(draftTimeouts(d)).toBeNull();
    const out = cleanRequest(fromDraft(d));
    expect("timeouts" in out).toBe(false);
    expect(out.timeout_ms).toBe(10000);
  });

  it("半填的 timeouts 从别处来也照样不落键（调试请求体不经编辑器，直接吃客户端 JSON）", () => {
    // 变异探针：cleanTimeouts 里那个 `||` 改成 `&&`，只有上面那条 UI 腿会漏过去——
    // 因为 fromDraft 自己已经拒绝造半对了。这一条打的是写侧门本身，与 UI 无关。
    expect(cleanRequest({ method: "GET", url: "/x", timeouts: { connect_ms: 3000 } as never }).timeouts)
      .toBeUndefined();
    expect(cleanRequest({ method: "GET", url: "/x", timeouts: { response_ms: 5000 } as never }).timeouts)
      .toBeUndefined();
    expect(cleanTimeouts({ connect_ms: 3000, response_ms: 5000 }))
      .toEqual({ connect_ms: 3000, response_ms: 5000 });
  });

  it("两项都填才落键；往返逐字一致", () => {
    const r: RequestObject = { method: "GET", url: "/x",
      timeouts: { connect_ms: 3000, response_ms: 5000 } };
    const out = cleanRequest(fromDraft(toDraft(r)));
    expect(out.timeouts).toEqual({ connect_ms: 3000, response_ms: 5000 });
    expect("timeouts" in cleanRequest(fromDraft(toDraft({ method: "GET", url: "/x" })))).toBe(false);
  });

  it("跟随重定向：只有开启才落 true；关闭不落键（后端只认 is True，false 是反向开关）", () => {
    const on = cleanRequest(fromDraft(toDraft({ method: "GET", url: "/x", follow_redirects: true })));
    expect(on.follow_redirects).toBe(true);
    const off = cleanRequest(fromDraft(toDraft({ method: "GET", url: "/x", follow_redirects: false })));
    expect("follow_redirects" in off).toBe(false);
  });
});

describe("D400 响应内容页签：只在接口定义里画 + 存得下", () => {
  beforeEach(() => cleanup());

  it("默认不画；showResponse 才出现（用例覆盖层没这个键 = 假页签）", () => {
    render(<Harness initial={null} />);
    expect(screen.queryByRole("tab", { name: /^响应内容/ })).toBeNull();
    cleanup();
    render(<RequestEditor value={toDraft(null)} showResponse />);
    expect(screen.getByRole("tab", { name: /^响应内容/ })).toBeTruthy();
  });

  it("示例往返：状态码/描述/正文/原样回来；空表不落键", () => {
    const r: RequestObject = { method: "GET", url: "/x", response: {
      headers: [["Content-Type", "application/json"]],
      examples: [{ status: 404, headers: [["X-E", "1"]], body: '{"msg":"无"}', description: "订单不存在" }] } };
    const out = cleanRequest(fromDraft(toDraft(r)));
    expect(out.response).toEqual({
      headers: [["Content-Type", "application/json"]],
      examples: [{ status: 404, headers: [["X-E", "1"]], body: '{"msg":"无"}', description: "订单不存在" }] });
    expect("response" in cleanRequest(fromDraft(toDraft({ method: "GET", url: "/x" })))).toBe(false);
  });

  it("只读态没有「添加示例」钮；可写态点添加出一条 200 的空白示例", () => {
    render(<RequestEditor readOnly value={toDraft(null)} showResponse />);
    fireEvent.click(screen.getByRole("tab", { name: /^响应内容/ }));
    fireEvent.click(screen.getByRole("tab", { name: "状态码" }));
    expect(screen.queryByTestId("req-resp-add")).toBeNull();
    cleanup();
    let last: unknown;
    render(<HarnessWithResponse initial={null} onChange={(v) => { last = v; }} />);
    fireEvent.click(screen.getByRole("tab", { name: /^响应内容/ }));
    fireEvent.click(screen.getByRole("tab", { name: "状态码" }));
    fireEvent.click(screen.getByTestId("req-resp-add"));
    const d = (last as { response: { examples: Record<string, unknown>[] } }).response;
    expect(d.examples).toEqual([{ status: 200, headers: [], body: "", description: "" }]);
  });

  it("状态码夹回 100..599：非法值不进草稿（后端 ResponseExample.status 同区间，越界是 422）", () => {
    expect(clampStatus(999)).toBe(599);
    expect(clampStatus(7)).toBe(100);
    expect(clampStatus("201")).toBe(201);
    expect(clampStatus(null)).toBe(200); // 清空输入框 = 回到 200，而不是存 NaN 进状态码
  });
});

describe("D1301 页签顺序对齐 MS「请求参数」区", () => {
  it("请求头排在 QUERY参数 之前；默认仍停在 QUERY参数（不因换序改变首屏）", () => {
    render(<RequestEditor value={toDraft({ method: "GET", url: "/x" })} />);
    const names = screen.getAllByRole("tab").map((t) => t.textContent ?? "");
    const hi = names.findIndex((n) => n.startsWith("请求头("));
    const qi = names.findIndex((n) => n.startsWith("QUERY参数("));
    expect(hi).toBeGreaterThanOrEqual(0);
    expect(qi).toBeGreaterThan(hi);
    // 首屏默认显示的仍是 QUERY参数：用一张参数表锚点验证（未点 tab 就能看到）
    expect(screen.getByTestId("req-param-add")).toBeTruthy();
    expect(screen.queryByTestId("req-header-add")).toBeNull();
  });
});

/** 带「响应内容」页签的受控包装（上面那个 Harness 不传 showResponse，是默认形状）。 */
function HarnessWithResponse({ initial, onChange }: {
  initial: RequestObject | null; onChange?: (v: unknown) => void;
}) {
  const [d, setD] = useState(toDraft(initial));
  return <RequestEditor value={d} showResponse
    onChange={(nd) => { setD(nd); onChange?.(nd); }} />;
}
