// D356 用例侧接线：提取器的「读 → 画 → 存 → 跑后回显」四段各钉一条。
// 手法照 CaseList.test.tsx / CaseList.d332.test.tsx：global.fetch 全 mock + fetch 调用序列
// 断言（不看 UI 猜 payload）。
//
// 四段各自成门的理由：
// ① 列表列：`(r.extractors ?? []).length` 的 `?? []` 不能少——写回执与老 fixture 没这个键，
//    少了 `??` 整个列表渲染炸在 render 里（比少画一个徽标严重得多）。
// ② 打开编辑要把行**复制一份**再交编辑器：直接把行对象自己的数组交出去，点「取消」也会改掉
//    列表里那一行的显示值（无保存的写操作）。
// ③ POST 与 PATCH 两条写路径都带 extractors：只补一条会得到「新建能存、改了不存」。
// ④ 「运行」的 toast 要分得开「提取器取不到」与「断言未通过」——前者 passed 也是 false，
//    只报后者会把人引去查断言，而真正的原因是取变量那一步。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConfigProvider, message, Modal } from "antd";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import CaseList from "./CaseList";
import type { ApiDef, CaseRow } from "./api";

const DEF: ApiDef = {
  id: "d1", project_id: "p1", module_id: null, name: "查询订单", method: "GET",
  path: "/order/{id}", request: null, status: "complete", version: 1,
  owner_id: null, project_public: true,
};

function caseRow(over: Partial<CaseRow> = {}): CaseRow {
  return {
    id: "c1", project_id: "p1", definition_id: "d1", name: "已支付订单", priority: "P0",
    request: null, assertions: [], dataset_id: null, sort: 1, status: "normal",
    effective_request: { method: "GET", url: "https://x.test/order/1" } as never, ...over,
  };
}

/** runResult 传了才认 /run；否则一律回空列表/空写回执。 */
function mockBackend(rows: CaseRow[], runResult?: unknown) {
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "POST" && url.includes("/api-cases/c1/run")) {
      return { ok: true, status: 200, json: async () => runResult } as unknown as Response;
    }
    if (method === "POST" && url.endsWith("/api-cases")) {
      return { ok: true, status: 200, json: async () => caseRow({ id: "c9" }) } as unknown as Response;
    }
    if (method === "PATCH" && url.includes("/api-cases/c1")) {
      return { ok: true, status: 200, json: async () => caseRow() } as unknown as Response;
    }
    return { ok: true, status: 200,
      json: async () => (url.includes("/api-cases?")
        ? { items: rows, next_cursor: null } : { items: [], next_cursor: null }) } as unknown as Response;
  }) as unknown as typeof fetch;
}

/** 渲染：行数据由 mockBackend 那条 GET 返回，这里不再重复交一遍（重复交的那份没人读）。 */
function renderList() {
  // D508 后「提取器」列默认收起，而本文件钉的就是这一列的单元格 → 显式全显，
  // 测的是列内容口径，不是默认显隐（默认显隐归 CaseList.d508.test.tsx）。
  localStorage.setItem("tp.listCols.api_case", JSON.stringify({ hidden: [] }));
  render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <CaseList def={DEF} envId={"env-1"} perms={["*"]} />
    </ConfigProvider>,
  );
}

function bodiesOf(sub: string, method: string): Record<string, unknown>[] {
  return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
    .filter((c) => String(c[0]).includes(sub)
      && ((c[1]?.method ?? "GET").toUpperCase() === method))
    .map((c) => JSON.parse(String(c[1]?.body)) as Record<string, unknown>);
}

/** 行操作合并为「运行 + ⋯」（2026-12-03 交互规范 §3）：编辑在 ⋯ 里，先展开菜单再点。 */
async function openEditor(): Promise<HTMLElement> {
  const more = (await screen.findAllByTestId("case-row-actions-more"))[0];
  fireEvent.click(more);
  fireEvent.click(await screen.findByTestId("case-edit"));
  return screen.findByTestId("case-modal");
}

async function clickOk(): Promise<void> {
  const btn = await screen.findByRole("button", { name: /^保\s*存$/ });
  fireEvent.click(btn);
}

/** 在提取器页签里加一行并填变量名 + 表达式（来源保持默认 last_response）。 */
async function addExtractorRow(varName: string, expr: string): Promise<void> {
  fireEvent.click(await screen.findByRole("tab", { name: /^提取器/ }));
  fireEvent.click(screen.getByTestId("case-extract-add"));
  const idx = (screen.getAllByTestId(/^case-extract-var-\d+$/) as HTMLElement[])
    .map((e) => e.getAttribute("data-testid")!.slice("case-extract-var-".length))
    .sort((a, b) => Number(b) - Number(a))[0];
  fireEvent.change(screen.getByTestId("case-extract-var-" + idx), { target: { value: varName } });
  fireEvent.change(screen.getByTestId("case-extract-expr-" + idx), { target: { value: expr } });
}

beforeEach(() => { cleanup(); localStorage.clear(); message.destroy(); });
afterEach(() => {
  cleanup();
  Modal.destroyAll();
  document.querySelectorAll(".ant-message-notice-wrapper").forEach((n) => n.remove());
  document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
  vi.restoreAllMocks();
});

describe("D356 用例列表的提取器列", () => {
  it("行带 extractors → 「N 条」；没有这个键 → 画「—」且整页不炸", async () => {
    const rows = [
      caseRow(),
      caseRow({ id: "c2", name: "带提取器", extractors: [{ var: "tk", expr: "$.data.token", from: "last_response" }] }),
    ];
    mockBackend(rows);
    renderList();
    await screen.findAllByTestId("case-row");
    // 老数据/写回执没有 extractors 键：`?? []` 在，一个都不炸；不在，列表直接空白
    expect(screen.getAllByTestId("case-extractor-none").length).toBe(1);
    const tag = screen.getByTestId("case-extractor-tag");
    expect(tag.textContent).toContain("1");
    expect(tag.textContent).toContain("条");
  });

  it("正对照：2 条提取器就写「2 条」（不是恒显示 1）", async () => {
    const rows = [caseRow({ id: "c2", extractors: [
      { var: "a", expr: "$.a" }, { var: "b", expr: "$.b" },
    ] })];
    mockBackend(rows);
    renderList();
    await screen.findByTestId("case-extractor-tag");
    expect(screen.getByTestId("case-extractor-tag").textContent).toContain("2");
  });
});

describe("D356 新建/保存：extractors 走用例顶层字段", () => {
  it("新建态提取器是空表（定义上没有这一列，新建就是空），保存 POST body 带清洗后的 extractors", async () => {
    mockBackend([caseRow()]);
    renderList();
    fireEvent.click(await screen.findByTestId("case-new"));
    await screen.findByTestId("case-modal");
    expect(screen.getByRole("tab", { name: /^提取器\(0\)/ })).not.toBeNull();
    fireEvent.change(screen.getByTestId("case-name"), { target: { value: "新建带提取器" } });
    // 定义没有请求对象 ⇒ 用例必须自己填 URL（否则 save 拦在「URL 为空」，根本不发请求）
    fireEvent.change(screen.getByTestId("case-url"), { target: { value: "https://x.test/order/1" } });
    await addExtractorRow("tk", "$.data.token");
    // 顺手加一条空行：提交时必须被洗掉，否则后端回一句「变量名只能是…」
    fireEvent.click(screen.getByTestId("case-extract-add"));
    const ok = await screen.findByRole("button", { name: /^创\s*建$/ });
    fireEvent.click(ok);
    await waitFor(() => expect(bodiesOf("/api-cases", "POST").length).toBe(1));
    expect(bodiesOf("/api-cases", "POST")[0].extractors)
      .toEqual([{ var: "tk", from: "last_response", expr: "$.data.token" }]);
  });

  it("编辑既有用例：预填已有提取器；加一行后 PATCH body 同时含旧行与新行", async () => {
    const rows = [caseRow({ extractors: [{ var: "tid", expr: "X-Trace-Id", from: "header" }] })];
    mockBackend(rows);
    renderList();
    await openEditor();
    fireEvent.click(await screen.findByRole("tab", { name: /^提取器\(1\)/ }));
    // 预填要看得出真实来源：老行 from=header，选择器不能显示缺省值
    expect(screen.getByTestId("case-extract-from-0").textContent).toContain("响应头");
    expect((screen.getByTestId("case-extract-var-0") as HTMLInputElement).value).toBe("tid");
    await addExtractorRow("tk", "$.data.token");
    await clickOk();
    await waitFor(() => expect(bodiesOf("/api-cases/c1", "PATCH").length).toBe(1));
    expect(bodiesOf("/api-cases/c1", "PATCH")[0].extractors).toEqual([
      { var: "tid", from: "header", expr: "X-Trace-Id" },
      { var: "tk", from: "last_response", expr: "$.data.token" },
    ]);
  });

  it("点「取消」不改列表里那一行的提取器（编辑器拿到的必须是副本）", async () => {
    const rows = [caseRow({ extractors: [{ var: "tid", expr: "$.old" }] })];
    mockBackend(rows);
    renderList();
    await openEditor();
    fireEvent.click(await screen.findByRole("tab", { name: /^提取器\(1\)/ }));
    fireEvent.change(screen.getByTestId("case-extract-var-0"), { target: { value: "改了名" } });
    fireEvent.click(screen.getByRole("button", { name: /^取\s*消$/ }));
    // P0-6 之后这一条必须多走一步：本例**确实改了**提取器，取消钮被离开确认拦一道
    // （CaseList.tsx 的 caseDirty）。点「放弃修改」才放行 —— 顺手也证明了副本那条
    // 结论不是在「弹窗根本没关」的状态下蒙对的。确认框在 document 门户里，用 getByTestId。
    fireEvent.click(await screen.findByTestId("shell-leave-confirm-discard"));
    await waitFor(() => expect(screen.queryByTestId("case-modal")).toBeNull());
    // 列表那行的 extractors 必须还是 tid：把行内数组直接交出去时，这里会变成「改了名」
    expect(rows[0].extractors).toEqual([{ var: "tid", expr: "$.old" }]);
    expect(document.body.textContent).toContain("1 条");
  });
});

describe("D356 「运行」结论话术：提取器取不到 ≠ 断言未通过", () => {
  /** 返回本次 run 打出的全部 toast 文案（success + warning 都算：两者都可能是结论话术）。 */
  async function runWith(result: Record<string, unknown>): Promise<string> {
    const ok = vi.spyOn(message, "success");
    const warn = vi.spyOn(message, "warning");
    // 同一个测试里连跑两次时：第二次之前把计数清空，否则上一次的话术会混进这一次的断言里
    ok.mockClear(); warn.mockClear();
    mockBackend([caseRow()], result);
    renderList();
    fireEvent.click(await screen.findByTestId("case-run"));
    await waitFor(() => expect(ok.mock.calls.length + warn.mock.calls.length).toBeGreaterThan(0));
    return [...ok.mock.calls, ...warn.mock.calls].map((c) => String(c[0])).join(" | ");
  }

  it("extracted={} → 说「提取器有取不到的项」，不说「断言未通过」", async () => {
    const t = await runWith({ run_id: "r1", ok: true, passed: false, status: 200, extracted: {} });
    expect(t).toContain("提取器有取不到的项");
    expect(t).toContain("一条变量都没写回");
    expect(t, "同一次失败不该再指人去查断言").not.toContain("断言未通过");
  });

  it("正对照三态：有键 → 「执行通过」；extracted 缺席且未通过 → 仍是「断言未通过」", async () => {
    expect(await runWith({ run_id: "r1", ok: true, passed: true, status: 200,
      extracted: { tk: "abc" } })).toContain("执行通过");
    const t = await runWith({ run_id: "r1", ok: true, passed: false, status: 500 });
    expect(t).toContain("断言未通过");
    expect(t).not.toContain("提取器");
  });

  it("extracted=null（这条用例没配提取器）→ 不误报「一条都没写回」", async () => {
    const t = await runWith({ run_id: "r1", ok: true, passed: true, status: 200, extracted: null });
    expect(t).toContain("执行通过");
    expect(t).not.toContain("提取器");
  });
});

describe("D356 接口定义不许有提取器页签（同屏反向钉）", () => {
  it("用例抽屉有提取器页签；定义编辑器的源码里一个 extractors prop 都不传", async () => {
    const rows = [caseRow({ extractors: [{ var: "tid", expr: "$.x" }] })];
    mockBackend(rows);
    renderList();
    await openEditor();
    expect(await screen.findByRole("tab", { name: /^提取器/ })).not.toBeNull();
    // 静态同源钉：pages/api.tsx 两处 <RequestEditor> 都不传 extractors
    //（不传 ⇒ 组件一个页签都不画，见 ExtractorListEditor.test.tsx 的门）。
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../pages/api.tsx"), "utf8");
    const jsx = src.match(/<RequestEditor[\s\S]{0,400}?\/>/g) ?? [];
    expect(jsx.length, "定义编辑器的两处 <RequestEditor> 数量变了要跟进").toBe(2);
    for (const block of jsx) {
      expect(block).not.toContain("extractors");
    }
    // 正对照：同一套正则在用例抽屉的调用点上必须命中并**含** extractors
    //（否则上面那个 not.toContain 是恒绿的——正则吃不到 JSX 时它永远通过）。
    const caseSrc = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "./CaseList.tsx"), "utf8");
    const caseJsx = caseSrc.match(/<RequestEditor[\s\S]{0,400}?\/>/g) ?? [];
    expect(caseJsx.length).toBe(1);
    expect(caseJsx[0]).toContain("extractors");
  });
});
