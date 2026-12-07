// D424②③ runs.tsx 判据补账（前一路 agent 把生产代码落了盘、测试块没写就断了，这里补齐）。
// 腿清单（计划 D424 原文 ③ 表 + ② 第 3 条 + 卡表）：
// ③a runDeepLink / canRerunFailedRow 两个纯函数的字面量与真值表（生产 docstring 点名
//    「runs.test.tsx 直接钉真值表」，但 runs.test.tsx 只 import 没钉——这里补上，含阳性对照）；
// ③b 行 ⋯「重跑失败步骤」三合取门：场景 + 非 queued/running + 持 scenario:run 才出现；
//    缺任一项不给（假门禁令）；点击 POST /api/v1/runs/{id}/rerun-failed，body 只有 project_id。
// ③c 「复制链接」：成功 = writeClipboard 收到 origin + /#/runs?run=<id>（hash 段是正确性）；
//    writeText reject 与 clipboard 整体缺失（内网 HTTP 部署形态）两态各摊出 runs-copy-fallback
//    Modal，正文与失败那一次要写的链接**逐字相同**、可选中——话术两句是生产源码里的原文。
// ②  「当前筛选 M 项」：M=0 时 span 整块不在 DOM（页码仍在＝脚注块确实渲染了，不是空跑）；
//    快捷 1 轴 + 高级搜索条件组 1 条 ⇒ M=2，span 是 ListPager 的兄弟节点（不改 ListPager 本体）。
// ④  run-detail 仍是 RowActions 改造后每行的常驻主操作（不在浮层里），点击走 GET /runs/{id}。
// 脚手架照抄 runs.test.tsx（fetch 桩、matchMedia 桩、下拉/浮层作用域查询）；runs.test.tsx 只读未动。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Modal } from "antd";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import RunsPage, { canRerunFailedRow, runDeepLink } from "./runs";
import type { RunRow } from "../api/api";
import { useAuth } from "../auth/store";

function run(id: string, over: Partial<RunRow> = {}): RunRow {
  return {
    id, subject_type: "api_case", subject_id: "c1", subject_name: "下单用例",
    env_name: "测试环境", trigger: "debug", status: "passed", status_code: 200,
    elapsed_ms: 123, error: null, created_at: "2026-11-15T03:24:05+00:00",
    created_by_name: "张三", ...over,
  };
}

// 三行各挡 canRerunFailedRow 的一个合取项：r_ok 是唯一的阳性对照（场景+终态），
// r_queued 挡「没跑完不知道有没有失败步」，r_api 挡「非场景后端必 422」。
const ROWS: RunRow[] = [
  run("r_ok", { subject_type: "scenario", subject_name: "下单场景", status: "failed" }),
  run("r_queued", { subject_type: "scenario", subject_name: "还在排队的场景", status: "queued" }),
  run("r_api", { subject_type: "api_case", subject_name: "下单用例", status: "failed" }),
];

const DETAIL = {
  ...run("r_ok", { status: "passed" }),
  request_snapshot: null,
  request_snapshot_grade: null, // 等级为空的卡不渲染（D368），本文件不关心快照卡
  response_snapshot: { headers: {}, body_text: '{"a":1}', truncated: false, body_size: 7 },
  assertions: [],
};

// sceneApi.rerunFailed 的 RerunFailedOut 形状（api/scene.ts:73）：s2 没出生（run_id 空）。
const RERUN_OUT = {
  rerun_of: "r_ok", status: "failed",
  runs: [
    { step_key: "s1", run_id: "n1", status: "passed" },
    { step_key: "s2", run_id: null, status: "snapshot_missing" },
  ],
  not_rerun_skipped: 0,
};

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

// 高级搜索三件套的依赖（同 runs.test.tsx:80）：表单按 meta 渲染，前端不自列字段名。
const FILTER_META = {
  view_type: "run", view_label: "运行记录",
  supported_view_types: ["run"],
  fields: [
    { field: "subject_name", label: "对象名称", kind: "text",
      ops: ["CONTAINS", "NOT_CONTAINS", "EQUALS", "NOT_EQUALS"] },
    { field: "status", label: "状态", kind: "enum",
      ops: ["EQUALS", "NOT_EQUALS", "IN", "NOT_IN"] },
    { field: "trigger", label: "触发方式", kind: "enum",
      ops: ["EQUALS", "NOT_EQUALS", "IN", "NOT_IN"] },
    { field: "created_at", label: "创建时间", kind: "time", ops: ["BETWEEN", "GT", "LT"] },
  ],
  unavailable: {},
};

const calls: { url: string; method: string; body: unknown }[] = [];

type ListPage = { items: RunRow[]; next_cursor: string | null; total?: number | null };

function mockBackend(over: { pages?: ListPage[]; detail?: unknown } = {}): void {
  calls.length = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const resp = (status: number, json: unknown) =>
      ({ ok: status < 400, status,
        json: async () => JSON.parse(JSON.stringify(json)) as unknown }) as unknown as Response;
    if (url.includes("/filter-meta?")) return resp(200, FILTER_META);
    if (url.includes("/saved-views?")) return resp(200, []);
    // 重跑写端点先判（POST /runs/{id}/rerun-failed）：排在做完 GET 详情之前，
    // 免得详情正则把带 rerun 段的 URL 认成 /runs/{id}
    if (/\/runs\/[^/?]+\/rerun-failed$/.test(url) && method === "POST") return resp(200, RERUN_OUT);
    if (/\/runs\/[^/?]+\?/.test(url) && method === "GET") return resp(200, over.detail ?? DETAIL);
    if (url.includes("/runs?")) {
      const pages = over.pages ?? [{ items: ROWS, next_cursor: null, total: 42 }];
      const cur = new URLSearchParams(url.slice(url.indexOf("?") + 1)).get("current");
      return resp(200, !cur || cur === "1" ? pages[0] : (pages[1] ?? pages[0]));
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});
// 复制链接失败态走 Modal.info（静态方法挂在组件树外），cleanup() 收不掉，必须显式 destroy，
// 否则上一条的兜底 Modal 会串进下一条的「queryByTestId 为 null」断言（CaseList.d332 同款）。
// destroyAll 之后还要手动摘残留 Modal 节点：jsdom 里 CSS 动画永不完成，antd 的 CSSMotion 等不到
// transitionend，离场 Modal 的话术残体会一直挂在 body 上（实测把「两句不许串台」腿带红过一次）。
// 注意只摘 Modal、不动 .ant-message——message 的全局容器是 antd 静态方法缓存复用的，
// 摘掉它之后的 message.success 会渲染进游离节点，成功 toast 永远等不到（实测踩过）。
afterEach(() => {
  cleanup();
  Modal.destroyAll();
  document.querySelectorAll(".ant-modal-root, .ant-modal-wrap").forEach((n) => n.remove());
});

/** 展开第 index 行的 ⋯（行序 = ROWS 序）。等 runs-copy-link 落地＝浮层真挂出来了，
 *  「项不在 DOM」的缺席断言才不是「菜单压根没展开」的恒真（plans.test.tsx 注释②同款坑）。 */
async function openRowMenu(index: number): Promise<void> {
  const handles = await screen.findAllByTestId("runs-row-actions-more");
  fireEvent.click(handles[index]);
  await waitFor(() => expect(visibleMenu("runs-copy-link")).toBeTruthy());
}
/** 只认**当前展开**浮层里的项（收起的旧浮层可能还留在 DOM）。 */
function visibleMenu(testid: string): HTMLElement | null {
  return document.querySelector(
    `.ant-dropdown:not(.ant-dropdown-hidden) [data-testid='${testid}']`,
  ) as HTMLElement | null;
}

/** 展开指定 testid 的 antd 下拉 / 点其中选项（照抄 runs.test.tsx:147-170）。 */
async function openSelectOptions(testid: string): Promise<void> {
  if (!screen.queryByTestId("lt-filter-shelf")) {
    fireEvent.click(await screen.findByTestId("lt-search"));
    await screen.findByTestId("lt-filter-shelf");
  }
  const sel = screen.getByTestId(testid).querySelector(".ant-select-selector")!;
  fireEvent.mouseDown(sel);
  await waitFor(() => {
    expect(document.querySelectorAll(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option")
      .length).toBeGreaterThan(0);
  });
}
async function clickOption(text: string): Promise<void> {
  const opt = await screen.findByText(text, {
    selector: ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content",
  });
  fireEvent.click(opt);
}
const listCalls = () => calls.filter((c) => c.url.includes("/runs?"));

describe("D424③ 纯函数半边：runDeepLink 字面量 × canRerunFailedRow 真值表", () => {
  it("深链 = origin + /#/runs?run=<id>（createHashRouter 的 # 段是正确性不是样式）", () => {
    expect(runDeepLink("https://tp.example.com:8443", "abc123"))
      .toBe("https://tp.example.com:8443/#/runs?run=abc123");
    // 少一个 # 的变异（origin + "/runs?run="）在这条字面量上当场红
    expect(runDeepLink("http://x", "1")).not.toBe("http://x/runs?run=1");
  });

  it("三合取项逐项有假例，且阳性对照在场（allowed+scenario+终态 = true）", () => {
    const scn = run("s", { subject_type: "scenario", status: "failed" });
    expect(canRerunFailedRow(scn, true)).toBe(true); // 阳性对照：下面所有 false 不是整函数恒假
    expect(canRerunFailedRow(run("s", { subject_type: "scenario", status: "queued" }), true)).toBe(false);
    expect(canRerunFailedRow(run("s", { subject_type: "scenario", status: "running" }), true)).toBe(false);
    expect(canRerunFailedRow(run("s", { subject_type: "api_case", status: "failed" }), true)).toBe(false);
    expect(canRerunFailedRow(run("s", { subject_type: "ui_case", status: "failed" }), true)).toBe(false);
    expect(canRerunFailedRow(scn, false)).toBe(false); // 无 scenario:run 权限位
  });
});

describe("D424③ 行 ⋯「重跑失败步骤」：三合取门 × 点击的 URL/method/body", () => {
  it("场景+终态行：菜单里有该项，点击 POST /api/v1/runs/r_ok/rerun-failed（body 只有 project_id），列表回刷", async () => {
    mockBackend();
    render(<MemoryRouter><RunsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("run-row").length).toBe(3));
    await openRowMenu(0); // r_ok：场景 + failed
    const item = visibleMenu("runs-rerun-failed");
    expect(item).not.toBeNull();
    expect(item!.textContent).toBe("重跑失败步骤"); // 诚实名字（每失败步各出一份新报告），不是光「重跑」
    const before = listCalls().length;
    fireEvent.click(item!);
    await waitFor(() => expect(calls.some(
      (c) => c.method === "POST" && c.url === "/api/v1/runs/r_ok/rerun-failed")).toBe(true));
    const req = calls.find((c) => c.url === "/api/v1/runs/r_ok/rerun-failed")!;
    expect(req.body).toEqual({ project_id: "p1" }); // RerunFailedBody 就这一位，多传即漂移
    // 成功回执后回刷列表（新 run 各是一条记录，不刷用户看不到——读动作，幂等）
    await waitFor(() => expect(listCalls().length).toBe(before + 1));
  });

  it("queued 的场景行不给该项（复制仍在——缺席是门控不是整块 ⋯ 没了）", async () => {
    mockBackend();
    render(<MemoryRouter><RunsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("run-row").length).toBe(3));
    await openRowMenu(1); // r_queued：场景但没跑完
    expect(visibleMenu("runs-rerun-failed")).toBeNull();
    expect(visibleMenu("runs-copy-link")).not.toBeNull(); // 阳性对照：菜单展开了、只是没这一项
  });

  it("非场景行（api_case）不给该项——后端对非场景必 422 rerun_unsupported，摆了就是假门", async () => {
    mockBackend();
    render(<MemoryRouter><RunsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("run-row").length).toBe(3));
    await openRowMenu(2); // r_api：终态但不是场景
    expect(visibleMenu("runs-rerun-failed")).toBeNull();
    expect(visibleMenu("runs-copy-link")).not.toBeNull();
  });

  it("没有 scenario:run 权限位：场景+终态行也不给该项（写端点收这一位，按了必 403）", async () => {
    useAuth.setState({ project: { ...PROJECT, my_perms: ["run:read"] } });
    mockBackend();
    render(<MemoryRouter><RunsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("run-row").length).toBe(3));
    await openRowMenu(0); // 与第一条腿同一行 r_ok，只差权限位——变量隔离干净
    expect(visibleMenu("runs-rerun-failed")).toBeNull();
    expect(visibleMenu("runs-copy-link")).not.toBeNull();
  });
});

describe("D424③ 复制链接：成功进剪贴板，失败摊链接（writeClipboard 三态的页面侧）", () => {
  // 深链的期望值手写字面量 + window.location.origin（site_url 未配置时 siteOrigin 回退当前
  // origin，bootstrap 不在本页挂载路径上、store 初值 siteUrl=""）——不 import runDeepLink
  // 现算，免得被测件与预期值同谋（runs.test.tsx R68 同款口径）。
  const expectedLink = window.location.origin + "/#/runs?run=r_ok";

  async function clickCopy(): Promise<void> {
    await openRowMenu(0);
    fireEvent.click(visibleMenu("runs-copy-link")!);
  }

  it("成功：writeClipboard 收到 origin + /#/runs?run=r_ok；只 toast，不摊兜底", async () => {
    const writeText = vi.fn(async (_t: string): Promise<void> => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    mockBackend();
    render(<MemoryRouter><RunsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("run-row").length).toBe(3));
    await clickCopy();
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    // 写入内容逐字 = 深链（含 run id 与 #/ 段）
    expect(writeText.mock.calls[0][0]).toBe(expectedLink);
    await waitFor(() => expect(document.body.textContent)
      .toContain("链接已复制，发给别人可直接打开这条运行"));
    expect(screen.queryByTestId("runs-copy-fallback")).toBeNull(); // 成功不常驻多一块 UI
  });

  it("writeText reject：runs-copy-fallback 摊出的正文与被拒那一次要写的链接逐字相同，话术是「复制失败」句", async () => {
    const writeText = vi.fn(async (_t: string): Promise<void> => { throw new Error("NotAllowedError"); });
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    mockBackend();
    render(<MemoryRouter><RunsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("run-row").length).toBe(3));
    await clickCopy();
    const fb = await screen.findByTestId("runs-copy-fallback");
    // 「同一链接」两向都钉：与被拒调用收到的串相同（同一份 link 变量），且与手写期望值相同
    expect(fb.textContent).toBe(writeText.mock.calls[0][0]);
    expect(fb.textContent).toBe(expectedLink);
    // 作用域同「不支持」腿：话术只在本 Modal 内判在场，不赌全局 DOM 里没有别人的残体
    const modal = (fb.closest(".ant-modal") ?? fb) as HTMLElement;
    expect(within(modal).getByText("复制失败，链接已在下方，可全选后自行复制")).toBeTruthy();
    // 「可手工选中」的正证：正文自己带 userSelect:text，不是 button/title 这类选不中的载体
    expect((fb as HTMLElement).style.userSelect).toBe("text");
    expect(fb.closest("button")).toBeNull();
  });

  it("clipboard 整体缺失（内网 HTTP 部署形态，不是边角路径）：话术换成「不支持」句，正文还是同一条链接", async () => {
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    mockBackend();
    render(<MemoryRouter><RunsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("run-row").length).toBe(3));
    await clickCopy();
    const fb = await screen.findByTestId("runs-copy-fallback");
    expect(fb.textContent).toBe(expectedLink);
    // 话术互斥断言只认**承载这条兜底正文的那个 Modal** 自己的 DOM：静态 Modal.destroyAll()
    // 的离场动画在 jsdom 里不会走完，上一条（rejected 态）的话术残体可能还挂在旧 holder 里，
    // 全局 queryByText 会把「残体在场」误判成「两句串台」。
    const modal = (fb.closest(".ant-modal") ?? fb) as HTMLElement;
    expect(within(modal).getByText("当前浏览器不支持剪贴板，链接已在下方，可全选后自行复制")).toBeTruthy();
    // 两句失败话术不许互相串台（rejected 那句不该出现在这个 Modal 里）
    expect(within(modal).queryByText("复制失败，链接已在下方，可全选后自行复制")).toBeNull();
  });
});

describe("D424② 脚注「当前筛选 M 项」：M=0 整块消失，快捷+条件组混数 M=2", () => {
  it("M=0：span 不在 DOM，页码在场（阳性对照——脚注块渲染了，span 的缺席是 M 门控）", async () => {
    mockBackend(); // total=42 → ListPager 在场
    render(<MemoryRouter><RunsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("run-row").length).toBe(3));
    expect(screen.getByTestId("list-pager")).not.toBeNull();
    expect(screen.queryByTestId("runs-filter-count")).toBeNull(); // 没筛就不演「当前筛选 0 项」
    expect(document.body.textContent).not.toContain("当前筛选");
  });

  it("快捷选「◷ 定时」+ 条件组「对象名称包含 登录」⇒「当前筛选 2 项」，span 是页码的兄弟节点", async () => {
    // 两条轴各计 1：只钉快捷 1 条数不出「两处各数一遍早晚分叉」的病，M 必须=2
    mockBackend();
    render(<MemoryRouter><RunsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("run-row").length).toBe(3));
    await openSelectOptions("runs-filter-trigger");
    await clickOption("◷ 定时");
    const panel = await screen.findByTestId("lt-panel");
    fireEvent.click(within(panel).getByTestId("lt-add-cond"));
    const cond = await within(panel).findByTestId("lt-cond-row");
    fireEvent.change(within(cond).getByTestId("lt-val-text"), { target: { value: "登录" } });
    fireEvent.click(within(panel).getByTestId("lt-apply"));
    const span = await screen.findByTestId("runs-filter-count");
    expect((span.textContent ?? "").trim()).toBe("当前筛选 2 项");
    // 两条轴都真落到了线上（span 不是对着空 state 空喊数字）
    const last = listCalls()[listCalls().length - 1].url;
    expect(last).toContain("trigger=schedule");
    expect(last).toContain("filter=");
    // ListPager **旁边**的独立 span：同住在 tp-cardfoot 里，「共 N 条」算术不挪窝
    const foot = span.closest(".tp-cardfoot");
    expect(foot).not.toBeNull();
    expect(foot!.contains(screen.getByTestId("list-pager"))).toBe(true);
  });
});

describe("D424③ run-detail 主操作没被 ⋯ 改造挤掉（防 RowActions 回归）", () => {
  it("每行的 run-detail 是常驻主按钮（tp-rowactions-main、不在任何浮层里）；点击 GET /api/v1/runs/r_ok?project_id=p1 开抽屉", async () => {
    mockBackend();
    render(<MemoryRouter><RunsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("run-detail").length).toBe(3));
    for (const btn of screen.getAllByTestId("run-detail")) {
      expect(btn.tagName).toBe("BUTTON"); // 点得动的钮，不是 title/菜单里的文字
      expect(btn.className).toContain("tp-rowactions-main"); // RowActions 的主操作槽位
      expect(btn.closest(".ant-dropdown")).toBeNull(); // 主操作不许被折叠进 ⋯ 浮层
      expect(btn.closest("[data-testid='runs-row-actions']")).not.toBeNull(); // 住在行操作容器里
    }
    fireEvent.click(screen.getAllByTestId("run-detail")[0]);
    await waitFor(() => expect(calls.some((c) =>
      c.method === "GET" && c.url === "/api/v1/runs/r_ok?project_id=p1")).toBe(true));
    await screen.findByTestId("debug-panel"); // 抽屉真开：现场与档案同一套渲染
  });
});

describe("D424 双击行（计划 L288 矩阵首格「无（双击打开）」）", () => {
  // 补这条的原因：`runs.tsx:492` 的 onDoubleClick 早就是产码，但全仓（vitest + e2e）0 断言，
  // 删掉那一行测试照样全绿——正是 D422 栽过的「后端/纯函数齐备、页面接线没人钉」孤儿形状。
  // 两行都取 **index 1（r_queued）**而不是 index 0：若 handler 取错行或把 id 写死成首行，
  // 下面那条 URL 逐字断言当场红（全用首行的话，"接对"与"写死首行"这两种实现分不出来）。
  const detailUrl = (id: string) => "/api/v1/runs/" + id + "?project_id=p1";
  // 详情 GET 的判定域从 ROWS 派生，不写死行 id；也**不用** `/runs/[^/]+?` 这种宽正则——
  // 它会连 /runs/filter-meta? 与 /runs/saved-views? 一起认成详情请求，「双击前 0 次」就恒假了。
  const detailGets = () => calls.filter((c) =>
    c.method === "GET" && ROWS.some((r) => c.url === detailUrl(r.id)));

  it("双击第二行 ⇒ 只发该行的详情 GET，抽屉真开", async () => {
    mockBackend();
    render(<MemoryRouter><RunsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("run-row").length).toBe(3));
    expect(detailGets()).toEqual([]); // 双击前一次详情都没拉（这是前提，不是结论）
    expect(screen.queryByTestId("debug-panel")).toBeNull();
    fireEvent.doubleClick(screen.getAllByTestId("run-row")[1]);
    await waitFor(() => expect(detailGets().map((c) => c.url))
      .toEqual([detailUrl(ROWS[1].id)])); // 恰好一次、且是 r_queued 那行
    await screen.findByTestId("debug-panel"); // 与主操作共用同一个 openDetail（同一套渲染）
  });

  // 反方向的阳性对照：**单击不得**开抽屉。若日后有人把 onDoubleClick 改成 onClick
  // （或给 tr 补 onClick），上面那条照样绿——只有这条能判出「键绑在 dblclick 上」。
  // 商用口径下单击误触是真缺陷：在行里选文字、点空白都会被强行拽进详情。
  it("单击行不开抽屉、不发详情请求（钉住绑的是 dblclick 而非 click）", async () => {
    mockBackend();
    render(<MemoryRouter><RunsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("run-row").length).toBe(3));
    fireEvent.click(screen.getAllByTestId("run-row")[1]);
    // 断连点：单击后详情请求数为 0、抽屉未渲染。若 onDoubleClick 被改成 onClick，这条红。
    expect(detailGets()).toEqual([]);
    expect(screen.queryByTestId("debug-panel")).toBeNull();
    // 阳性对照（同一次点击的替代实现会不会响）：上面的谓词对「双击」那条是绿的，
    // 对「单击」这条必须是红的——两条共用 detailGets，唯一变量就是触发的事件类型。
    fireEvent.doubleClick(screen.getAllByTestId("run-row")[1]);
    await waitFor(() => expect(detailGets().length).toBe(1));
  });
});
