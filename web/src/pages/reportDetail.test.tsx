// 报告详情页的角色门控测试（一期 DoD 第 3 条 UI 面补洞）。
// 钉的是：[失败步骤重跑] 打的是写端点 POST /runs/{id}/rerun-step（perm=scenario:run），
// 缺位的 READONLY 连按钮都不该看见（隐藏不是禁用，口径同 schedules.tsx:479 /
// notifyChannels.tsx:403）；且按钮跟权限位走、不跟 role 字符串走——给一条只有
// `*:read + scenario:run` 的显式 my_perms，钮就要回来（§10.1 前端渲染的唯一事实源是位）。
// Canvas 用 vi.mock 换桩：@xyflow 在 jsdom 跑不动（scenePreview.test.tsx 同款分工），
// 本页要钉的是权限门与重跑接线，画布真实渲染归 e2e。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

vi.mock("../scene/Canvas", () => ({
  __esModule: true,
  default: () => <div data-testid="canvas-stub" />,
}));

// Monaco 在 jsdom 里缺 ResizeObserver（adbCaseDetail.test.tsx 同款分工）：右栏只读
// JSON 编辑器钉的不是它自己，桩成 textarea 即可。
vi.mock("../components/CodeEditor", () => ({
  __esModule: true,
  default: ({ value }: { value: string }) => <textarea data-testid="mock-monaco" value={value} readOnly />,
}));

import ReportDetailPage from "./reportDetail";
import { defectDraftKey } from "../shared/defectDraft";
import type { ReportDetail } from "../api/report";
import {
  FAILURE_KIND_LABELS, FAILURE_UNKNOWN_LABEL, failureKindSuggestion,
} from "../shared/failureVocab";
import { useAuth } from "../auth/store";
import { resetPilot, usePilot } from "../agent/store";
import { useSceneStore } from "../scene/store";
import { tpv } from "../theme";

// jsdom 会把 rgba 规范化成 `rgba(31, 40, 51, 0.45)`：去空格 + 补零对齐后与 token 对表，
// 比的仍是 theme.ts 的原值而不是手抄字面量。

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

const READONLY_PROJECT = { ...PROJECT, my_role: "READONLY", my_perms: ["*:read", "-system:*"] };

// failed 报告 + 失败步 post：自动选中（row_no=0 的 fail）→ rerunnable 为真，
// 门控生效与否在 DOM 上直接可分辨（钮在不在，而不是永远 disabled 看不出门）。
const REPORT = {
  id: "r1", subject_name: "下单链路", subject_type: "scenario", trigger: "manual",
  env_id: null, env_name: null, created_by_name: "张三", status: "failed", error: null,
  started_at: null, finished_at: null, elapsed_ms: 1200,
  stats: { total: 2, pass: 1, fail: 1, skip: 0, error: 0 }, pass_rate: 0.5,
  summary_graph: { version: 1, nodes: [{ key: "post", kind: "http_direct", name: "下单",
    config: {}, children: [], result: { status: "fail" } }] },
  steps: [
    { step_key: "login", kind: "http_direct", status: "pass", parent_step_key: null,
      subject_name: null, elapsed_ms: 300, attempts: 1, row_no: 0, pass_rows: null, total_rows: null },
    { step_key: "post", kind: "http_direct", status: "fail", parent_step_key: null,
      subject_name: null, elapsed_ms: 900, attempts: 1, row_no: 0, pass_rows: null, total_rows: null },
  ],
  artifacts: [],
} as unknown as ReportDetail;

const STEP_DETAIL = {
  step_key: "post", kind: "http_direct", status: "fail", row_no: 0, parent_step_key: null,
  subject_name: null, elapsed_ms: 900, attempts: 1, vars_snapshot: {},
  detail: { request: {}, response: null, assertions: [], logs: [],
    error: "断言失败：期望 200，实际 500" },
};

// D422 §4.8.3 的 flaky 推断桩（字段逐字对齐后端 FlakyOut）。两档都是真形状：
// suspect=false 是「样本够但没既过又败」的常见档，suspect=true 才出徽标。
const FLAKY_NOT_SUSPECT = {
  run_id: "r1", subject_type: "scenario", subject_id: "s1", suspect: false, label: null,
  samples: 5, passes: 5, fails: 0, inconclusive: 0, window: 10, min_samples: 4,
};
const FLAKY_SUSPECT = {
  run_id: "r1", subject_type: "scenario", subject_id: "s1", suspect: true, label: "疑似不稳定",
  samples: 5, passes: 2, fails: 3, inconclusive: 0, window: 10, min_samples: 4,
};
/** mockBackend 的 flaky 档：给对象 = 200 回它；给 "fail" = 404（拉不到的真实形状）。 */
const FLAKY_404 = "fail";

const calls: { url: string; method: string; body: unknown }[] = [];

/** 报告可换 + 按 step_key 换步骤详情载荷（缺省回落 STEP_DETAIL）的 fetch 桩。 */
function mockBackend(report: ReportDetail = REPORT, stepOverrides: Record<string, unknown> = {},
  // D336 批处理腿的应答桩：默认「两步都出生、其中一步这次没过」——passed 计数与
  // runs 条数必须分开说，否则后端 status="failed" 那份在 UI 上会被读成「一步没跑」。
  rerunFailedResp: unknown = {
    rerun_of: "r1", status: "failed", not_rerun_skipped: 0,
    runs: [{ step_key: "post", run_id: "n1", status: "passed", message: null },
      { step_key: "login", run_id: "n2", status: "failed", message: null }],
  },
  // D422 §4.8.3：flaky 推断的默认档 = 「样本够但没既过又败」。桩必须答这一句，
  // 否则页面上那个一次性拉取的 catch 之外还会多一条「未 mock 的请求」炸腿。
  flaky: unknown | typeof FLAKY_404 = FLAKY_NOT_SUSPECT) {
  calls.length = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    const resp = (json: unknown) =>
      ({ ok: true, status: 200, json: async () => json }) as unknown as Response;
    if (url.includes("/reports/r1/steps?") && method === "GET") {
      const key = new URL("http://x" + url).searchParams.get("step_key") ?? "";
      return resp(stepOverrides[key] ?? STEP_DETAIL);
    }
    if (url.startsWith("/api/v1/reports/r1?") && method === "GET") return resp(report);
    if (url.startsWith("/api/v1/runs/r1/flaky?") && method === "GET") {
      if (flaky === FLAKY_404) {
        return { ok: false, status: 404,
          json: async () => ({ code: "not_found", message: "运行不存在" }) } as unknown as Response;
      }
      return resp(flaky);
    }
    // endsWith 而不是 includes：api 层把路径写成 `/rerun-failed-all` 时 includes 照样为真，
    // 桩还会照样回 200 —— FE1 那条变异因此是假绿（§130 复盘）。前缀相同的近似路径必须落到
    // 最后的 throw，让「前端与后端端点脱钩」在测试里现形。
    if (url.endsWith("/runs/r1/rerun-failed") && method === "POST") return resp(rerunFailedResp);
    if (url.endsWith("/runs/r1/rerun-step") && method === "POST") {
      return resp({ run_id: "r2", status: "passed", rerun_of: "r1" });
    }
    // D682 ⑤「标记为已知问题」两条写腿。撤销那条是**带体的 DELETE**：后端 project_id 就从
    // 这个体里读，所以桩连着 body 一起认（只认 URL 的桩会把「忘带体」这种写法照样放行，
    // 而它在真后端恒 422 —— 同 :124 那条 endsWith 的理由：桩太宽松等于替实现撒谎）。
    if (url.includes("/runs/r1/steps/") && url.endsWith("/known-issue")) {
      const marked = method === "POST";
      if (!marked && method !== "DELETE") throw new Error("已知问题端点不该有别的动词: " + method);
      if ((body as { project_id?: string } | undefined)?.project_id !== "p1") {
        throw new Error("已知问题写请求没把 project_id 带进 body: " + JSON.stringify(body));
      }
      return resp(marked
        ? { ok: true, step_key: "post", row_no: 0, marked: true,
            note: (body as { note?: string } | undefined)?.note ?? null,
            marked_by: "u1", marked_by_name: "张三", marked_at: "2026-12-15T04:00:00" }
        : { ok: true, step_key: "post", row_no: 0, marked: false, note: null,
            marked_by: null, marked_by_name: null, marked_at: null });
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
}

// ── 截图灯箱（蓝图 :1544「截图灯箱全屏遮罩,S3」）────────────────────────
// 带 SCREENSHOT 制品的报告：post 步自动选中 → 右栏制品区出缩略图。
// 制品字节经 fetchArtifactBlob → objectURL，这里把 createObjectURL 桩成可辨认的
// 固定串（api.test.tsx:69 同款分工），灯箱内 img 的 src 必须就是它。
const ARTIFACT_URL = "blob:shot-screenshot";
const REPORT_SHOT = {
  ...REPORT,
  artifacts: [{ kind: "SCREENSHOT", step_key: "post", ref: "r1/fail.png", bytes: 69 }],
} as unknown as ReportDetail;

// 制品桩的三种字节模式：ok（默认，立即 200）/ gate（挂到手动 release 才回，
// fail 档带 404 信封）/ artifact-500（制品请求直接 500，覆盖 toast 分支）。
type ArtifactMode =
  | { kind: "ok" }
  | { kind: "artifact-500" }
  | { kind: "gate"; gate: Promise<"ok" | "fail"> }
  | { kind: "gate-json"; gate: Promise<void> };

function mockArtifactBackend(mode: ArtifactMode = { kind: "ok" },
  report: ReportDetail = REPORT_SHOT) {
  calls.length = 0;
  (URL as { createObjectURL: unknown }).createObjectURL =
    vi.fn(() => ARTIFACT_URL);
  (URL as { revokeObjectURL: unknown }).revokeObjectURL = vi.fn();
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push({ url, method: "GET", body: undefined });
    if (url.includes("/api/v1/artifacts/")) {
      const json = (code: string, message: string) =>
        ({ ok: false, status: 404, json: async () => ({ code, message }) }) as unknown as Response;
      if (mode.kind === "artifact-500")
        return json("artifact_expired", "制品已过期");
      if (mode.kind === "gate") {
        const r = await mode.gate;
        if (r === "fail") return json("artifact_expired", "制品已过期");
      }
      if (mode.kind === "gate-json") await mode.gate;
      return { ok: true, status: 200,
        blob: async () => new Blob([new Uint8Array([1])], { type: "image/png" }) } as unknown as Response;
    }
    const resp = (json: unknown) =>
      ({ ok: true, status: 200, json: async () => json }) as unknown as Response;
    if (url.includes("/reports/r1/steps?")) return resp(STEP_DETAIL);
    if (url.startsWith("/api/v1/reports/r1?")) return resp(report);
    // 制品腿的桩也要答 flaky 那一句：不然这个 GET 会被 push 进 calls 再抛
    // 「未 mock」（错误被 catch 吞掉，但 :924 那条「重试只发一条请求」的分母被污染）。
    if (url.startsWith("/api/v1/runs/r1/flaky?")) return resp(FLAKY_NOT_SUSPECT);
    throw new Error("未 mock 的请求: GET " + url);
  }) as unknown as typeof fetch;
}

async function renderWithShot() {
  mockArtifactBackend();
  renderPage();
  await screen.findByTestId("report-artifact-img");
}

// 2026-12-04 悬浮窗改版：这里原来是「真导航到 /bench，用 BenchLand 桩页读 location.state」，
// 钉的是路由真把 pilotDraft 送到了目的地。/bench 路由已随改版删除，同一行为改钉可观察的落点：
// usePilot 的 draft（草稿到没到 Pilot 面前）+ open（窗开没开）+ 零 POST（预填没偷发）。
// 观测点换了，钉的东西没换：草稿内容一字不少，另外多了「人没被扔去另一个页面」这条。
//
// D682 ③ 又把这个手法请回来一次：「提缺陷」是真的把人送到缺陷页去填表单（那页要成员表、
// 状态图、字段模板，在本页再攒一份就是攒第二份会漂的表单），所以它的落点必须用桩页钉死，
// 而不是只验 sessionStorage 写了 —— 前者才证明「跳得过去」这半件事。
let defectsLandSearch: string | null = null;
function DefectsLand(): null {
  defectsLandSearch = useLocation().search;
  return null;
}

function renderPage() {
  defectsLandSearch = null;
  return render(
    <MemoryRouter initialEntries={["/reports/r1"]}>
      <Routes>
        {/* 静态段 /reports/r2 优先于 /reports/:id 匹配：重跑成功跳转的落点用桩页钉死 */}
        <Route path="/reports/r2" element={<div data-testid="landed-new-report" />} />
        {/* rerun_of 来源链接（r1 由 r0 重跑而来）的落点：同样静态段优先 */}
        <Route path="/reports/r0" element={<div data-testid="landed-origin-report" />} />
        <Route path="/reports/:id" element={<ReportDetailPage />} />
        {/* D682 ③：提缺陷的落点。桩页顺带记下地址栏的查询串（?draft=<run_id> 是两页之间的
            唯一约定），所以「跳到了」与「带对了参数」在同一条用例里各自钉得住。 */}
        <Route path="/defects" element={<DefectsLand />} />
      </Routes>
    </MemoryRouter>,
  );
}

/** 可见 Tooltip 的文本（reports.test.tsx:148 同款分工）。D421 起 disabled 钮被包在
 *  span 壳里（antd 5.29.3 不给 disabled 子件自动包可悬停壳），悬停要打在 span 上。 */
const visibleTips = () => Array.from(
  document.querySelectorAll(".ant-tooltip:not(.ant-tooltip-hidden) .ant-tooltip-inner"),
).map((n) => n.textContent).join("|");

function hoverTip(target: Element) {
  fireEvent.mouseOver(target);
  fireEvent.mouseEnter(target);
}

// ── 通过率环：概览卡**外壳**里确实存着第二份副本 ────────────────────────────
// report-overview-pass-rate 上的 data-percent 是 e2e 钉着的契约
// （web/e2e/reports.spec.mjs 在多个场景上断言它的值：50 / 100 / 0 与一个 expectedPct），
// 所以这份副本删不得 —— 与 planDetail 那种「外壳改挂原值 data-rate」的解法在这里不通用。
// 于是钉法换成**不变量**：同一张页上外壳那份与环那份必须逐字相等。
// 为什么这比各钉一个字面量强：两份各自都对时字面量断言全绿，只有「两处同源」这件事
// 被钉住，才有人改坏一处就红（6b V1 变异实测的正是各算各的、断言只钉住一份）。
describe("通过率环的两份 data-percent 必须同源（e2e 契约副本不可各算各的）", () => {
  async function ringsOf(report: ReportDetail) {
    mockBackend(report);
    renderPage();
    await waitFor(() => expect(screen.getByTestId("report-overview")).not.toBeNull());
    const shell = screen.getByTestId("report-overview-pass-rate");
    const ring = within(shell).getByTestId("report-pass-rate");
    return { shell: shell.getAttribute("data-percent"), ring: ring.getAttribute("data-percent") };
  }

  it("有跳步的报告：两处都跟后端 pass_rate 走，且彼此相等", async () => {
    // pass=2、total=4、skip=1 ⇒ 后端 `def _pass_rate` 给 2/(4−1)=0.666→**67**；
    // 谁要是拿 pass/total 现攒就得到 50。三个数互不相同，红了能直接读出是谁在算。
    const { shell, ring } = await ringsOf({
      ...REPORT,
      stats: { total: 4, pass: 2, fail: 1, skip: 1, error: 0 }, pass_rate: 2 / 3,
    } as unknown as ReportDetail);
    expect(ring).toBe("67"); // 环（唯一该算的那份）
    expect(shell).toBe("67"); // e2e 契约副本，不许自己算出第二个数
    expect(shell).toBe(ring); // 不变量本身
  });

  it("全跳步（分母 ≤0，后端给 null）：两处都画空值，不许画 0", async () => {
    const { shell, ring } = await ringsOf({
      ...REPORT, status: "skipped",
      stats: { total: 3, pass: 0, fail: 0, skip: 3, error: 0 }, pass_rate: null,
    } as unknown as ReportDetail);
    expect(ring).toBe(""); // 「0%」是结论（全挂），空值是没结论——混了就是撒谎
    expect(shell).toBe("");
    expect(within(screen.getByTestId("report-overview-pass-rate"))
      .getByTestId("report-pass-rate").textContent).toBe("-");
  });
});

beforeEach(() => {
  cleanup();
  localStorage.clear();
  // D682 ③：「提缺陷」把草稿写进 sessionStorage（键由 shared/defectDraft.ts 的
  // defectDraftKey 决定）。不每例清掉，上一条写的草稿会留在下一次 render 的读侧 ——
  // 「点了没跳」这种红就会被上一存的键顶成绿。
  sessionStorage.clear();
  // 场景 store 是模块级单例，而本页把「画布选中」当第二份选中态来源（reportDetail.tsx:404
  // 的 useEffect：selectedKey 一有值就覆盖自动装选）。上一条用例点过 step-row 就会把
  // selectedKey 留在 login 上，下一条 render 时它压过「自动选第一个失败步」，
  // 于是新用例拿到的选中步是上一例留下的那一行 —— D682 那组按状态分叉的断言最先撞上。
  // 只清选中态，不动 graph/run 那些更大的段（那些由各用例自己 load）。
  // select(key) 就是写这两个字段（scene/store.ts:832），所以 setState 与它等价。
  useSceneStore.setState({ selectedKey: null, selectedKeys: [] });
  // Pilot 是全局悬浮窗宿主：不每例清回初值，上一条的草稿会串进这一条的「draft 非空」断言。
  resetPilot();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

/** 点「让 Pilot 总结失败原因」后的落点：悬浮窗 store 里那份草稿（旧 landed-bench 的等价观测点）。 */
async function seededDraft(): Promise<string> {
  await waitFor(() => expect(usePilot.getState().draft).not.toBe(""));
  return usePilot.getState().draft;
}

/** 本例发出去的全部 POST——预填阶段必须一条都不发（建会话惰性到首条消息才建）。 */
const postCalls = () => calls.filter((c) => c.method === "POST").map((c) => c.url);

describe("reportDetail 权限门（重跑 = scenario:run 写端点）", () => {
  it("READONLY（*:read,-system:*）：重跑钮压根不在 DOM；列表钮照在（读面不动）", async () => {
    useAuth.setState({ project: READONLY_PROJECT });
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("report-overview")).not.toBeNull());
    expect(screen.queryByTestId("report-rerun")).toBeNull();
    expect(screen.getByText("返回列表")).not.toBeNull();
  });

  it("PROJECT_ADMIN（*）：钮在，且选中失败步后可点 → POST rerun-step 并跳新报告", async () => {
    mockBackend();
    renderPage();
    const btn = await screen.findByTestId("report-rerun");
    // 自动选中第一个失败步：rerunnable 成立，按钮不得是 disabled 假门
    await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(btn);
    await waitFor(() => expect(calls.some(
      (c) => c.method === "POST" && c.url.includes("/runs/r1/rerun-step"))).toBe(true));
    const c = calls.find((x) => x.url.includes("/rerun-step"))!;
    expect(c.body).toEqual({ project_id: "p1", step_key: "post" });
    await waitFor(() => expect(screen.getByTestId("landed-new-report")).not.toBeNull());
  });

  it("换显式 my_perms（*:read + scenario:run，role 串仍写 READONLY）：钮回来——跟位走不跟 role 走", async () => {
    useAuth.setState({ project: { ...PROJECT, my_role: "READONLY",
      my_perms: ["*:read", "-system:*", "scenario:run"] } });
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("report-rerun")).not.toBeNull());
  });

  it("无 scenario:run 的自定义位集（scenario:* 读写齐但剥掉 run）：钮同样不在 DOM", async () => {
    useAuth.setState({ project: { ...PROJECT, my_role: "MEMBER",
      my_perms: ["scenario:create", "scenario:update", "scenario:read"] } });
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("report-overview")).not.toBeNull());
    expect(screen.queryByTestId("report-rerun")).toBeNull();
  });

  it("可重跑口径不放宽：选中通过步 → 钮仍在（有权限）但 disabled，Tooltip 说出原因", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("report-rerun")).not.toBeNull());
    // 点通过步（树里 hint 序 post 在前，login 排第二）：选中它，rerunnable 掉 → 按钮 disabled
    const rows = screen.getAllByTestId("report-step-row");
    const loginRow = rows.find((r) => r.getAttribute("data-key") === "login")!;
    fireEvent.click(loginRow);
    const btn = screen.getByTestId("report-rerun");
    await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(true));
    // D421 缺陷 1：disabled 必须「说得出为什么」。disabled 的 <button> 不吃 mouseEnter
    // （antd 5.29.3 不自动包可悬停壳），Tooltip 挂在包上去的 span 壳上——悬 span 才弹得出。
    hoverTip(btn.parentElement!);
    await waitFor(() => expect(visibleTips()).toContain("选中失败/错误步骤后可重跑"));
  });

  // D421 缺陷 1 的病根：100% 通过的报告以前也顶着「选中失败/错误步骤后可重跑」，
  // 像「你选错了步」，其实整篇根本没有可重跑的料。裁定：disable + 说清，不隐藏。
  it("全部通过的报告：钮仍在（入口不藏）但 disabled，Tooltip 说「本条报告全部通过」专属句", async () => {
    mockBackend({
      ...REPORT, status: "passed", error: null, pass_rate: 1,
      stats: { total: 2, pass: 2, fail: 0, skip: 0, error: 0 },
      steps: REPORT.steps.map((s) => ({ ...s, status: "pass" })),
      summary_graph: { version: 1, nodes: [
        { key: "login", kind: "http_direct", name: "登录", config: {}, children: [], result: { status: "pass" } },
        { key: "post", kind: "http_direct", name: "下单", config: {}, children: [], result: { status: "pass" } }] },
    } as unknown as ReportDetail);
    renderPage();
    const btn = await screen.findByTestId("report-rerun");
    // 未选中任何步（全 pass 不触发自动选中）也照钉：禁而不说就是假门
    expect((btn as HTMLButtonElement).disabled).toBe(true);
    hoverTip(btn.parentElement!);
    await waitFor(() => expect(visibleTips()).toContain("本条报告全部通过，没有可重跑的失败步骤"));
    // 逐字句不许被泛化句替换（两句都弹出来也不行：说明分流判据没接上）
    expect(visibleTips()).not.toContain("选中失败/错误步骤后可重跑");
    // 选中通过步后仍是专属句（口径跟报告走，不跟「选了谁」较劲）
    fireEvent.click(screen.getAllByTestId("report-step-row")
      .find((r) => r.getAttribute("data-key") === "post")!);
    expect((screen.getByTestId("report-rerun") as HTMLButtonElement).disabled).toBe(true);
    // 展开中的 Tooltip 会随 mouseLeave 收起：重新悬一次拿最新文案
    hoverTip(screen.getByTestId("report-rerun").parentElement!);
    await waitFor(() => expect(visibleTips()).toContain("本条报告全部通过，没有可重跑的失败步骤"));
  });

  it("queued/running 的运行不冒充「全部通过」：落泛化句（替没发生的事打包票就是撒谎）", async () => {
    mockBackend({
      ...REPORT, status: "queued", error: null,
      steps: REPORT.steps.map((s) => ({ ...s, status: "pass" })),
    } as unknown as ReportDetail);
    renderPage();
    const btn = await screen.findByTestId("report-rerun");
    expect((btn as HTMLButtonElement).disabled).toBe(true);
    hoverTip(btn.parentElement!);
    await waitFor(() => expect(visibleTips()).toContain("选中失败/错误步骤后可重跑"));
    expect(visibleTips()).not.toContain("全部通过");
  });
});

// D336（审计 A7′）批处理腿：POST /runs/{id}/rerun-failed，一步一份新报告。
// 钉的是三件事：① 入口的分母与后端同源（顶层 fail/error 才数，命令行/容器子女不算）；
// ② 没有可重跑的东西时整钮不在（不是 disabled 假门）；③ toast 分三类报数——
// 出生了几步、其中几步这次真通过、几步因缺快照没出生。「重跑了 N 步」≠「N 步都过了」，
// 这正是后端 status="failed" 与 runs 条数不一致时唯一不撒谎的说法。
describe("报告详情「只重跑失败」批处理腿（D336）", () => {
  // antd 静态 toast 挂在 document.body、不随 cleanup 走（functionalCases.test.tsx:206 的教训）：
  // 不清就会拿上一条的 toast 当这一条的断言对象。
  const toasts = () => Array.from(document.querySelectorAll(".ant-message-notice-content"))
    .map((n) => n.textContent ?? "").join("|");

  beforeEach(() => {
    document.querySelectorAll(".ant-message-notice-wrapper").forEach((n) => n.remove());
  });

  it("场景报告有失败步：钮在且标出步数；点击只打 rerun-failed（不带 step_key）也不跳页", async () => {
    mockBackend();
    renderPage();
    const btn = await screen.findByTestId("report-rerun-failed");
    expect(btn.textContent).toContain("只重跑失败");
    expect(btn.textContent).toContain("1"); // REPORT 只有 post 一步是顶层 fail
    expect((btn as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(btn);
    await waitFor(() => expect(calls.some((c) =>
      c.method === "POST" && c.url.endsWith("/runs/r1/rerun-failed"))).toBe(true));
    const c = calls.find((x) => x.url.endsWith("/rerun-failed"))!;
    expect(c.body).toEqual({ project_id: "p1" });
    // 一步一份新报告 ⇒ 跳哪份都是撒谎；单步腿的落点页不许出现
    expect(calls.some((x) => x.url.includes("/rerun-step"))).toBe(false);
    await waitFor(() => expect(screen.getByTestId("report-overview")).not.toBeNull());
    expect(screen.queryByTestId("landed-new-report")).toBeNull();
  });

  it("toast 把「出生 / 这次通过 / 没出生 / 不随失败步重跑」四类分开说", async () => {
    // 报告的失败步与响应的 runs 一一对上（3 步）：钮上标 3、toast 说「重跑 2 + 没出生 1」，
    // 数字对得上表才说明按钮那份分母与后端那份是同一个（差一步就是两边各算各的）。
    const three = {
      ...REPORT,
      steps: [
        { ...REPORT.steps[0], step_key: "login", status: "error" },
        REPORT.steps[1],
        { ...REPORT.steps[1], step_key: "u1" },
      ],
    } as unknown as ReportDetail;
    mockBackend(three, {}, {
      rerun_of: "r1", status: "failed", not_rerun_skipped: 2,
      runs: [{ step_key: "post", run_id: "n1", status: "passed", message: null },
        { step_key: "login", run_id: "n2", status: "failed", message: null },
        { step_key: "u1", run_id: null, status: "snapshot_missing", message: "缺变量快照" }],
    });
    renderPage();
    const btn = await screen.findByTestId("report-rerun-failed");
    expect(btn.textContent).toContain("3");
    fireEvent.click(btn);
    await waitFor(() => expect(toasts()).toContain("已重跑 2 个失败步骤"));
    const t = toasts();
    expect(t).toContain("其中 1 步这次通过"); // ≠ 出生数：n2 出生了但没过
    expect(t).toContain("1 步缺快照没能重跑");
    expect(t).toContain("u1"); // 没出生的那一步要指名，不能只报个数
    expect(t).toContain("2 个未执行步骤不随失败步重跑");
    expect(screen.queryByTestId("landed-new-report")).toBeNull();
  });

  // 这条是「前端分母 ⊆ 后端白名单」的跨面门（记忆第十一形状：同一枚举两端手写）。
  // 前端自己那两条只证「我数 fail/error」；若有人往 failedTopKeys 里补 skip（看着像
  // 「skip 也该重跑」的合理修复），钮会标出步数、点下去后端回 409 nothing_to_rerun。
  // 所以断言对象不能是前端的字符串，必须是后端真话——故桩里塞一条带 message 的 409。
  it("分母不许含 skip：顶层 skip 步不进钮，后端真话（nothing_to_rerun）也不许被吞", async () => {
    const withSkip = {
      ...REPORT,
      steps: [
        REPORT.steps[0], // login pass
        { ...REPORT.steps[1], step_key: "post", status: "fail" },
        { ...REPORT.steps[1], step_key: "skipped", status: "skip" },
      ],
    } as unknown as ReportDetail;
    // 把 rerun-failed 换成「后端拒了」（409 nothing_to_rerun）：client 会 toast 信封 message。
    // 若前端把 skip 也算进分母，步数就会是 2 而不是 1 —— 那一步点下去什么也不会发生，
    // 因为后端 fold 出来的重跑集里根本没有它（skip 只报数，裁定③）。
    // 所以断言对象是「钮上的步数」＋「成功话术不许出现」，而不是前端的字符串自证。
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ url, method, body: undefined });
      const resp = (json: unknown, ok = true, status = 200) =>
        ({ ok, status, json: async () => json }) as unknown as Response;
      if (url.startsWith("/api/v1/reports/r1?") && method === "GET") return resp(withSkip);
      if (url.includes("/runs/r1/rerun-failed") && method === "POST") {
        return resp({ code: "nothing_to_rerun", message: "没有可重跑的步骤", details: {} },
          false, 409);
      }
      throw new Error("未 mock 的请求: " + method + " " + url);
    }) as unknown as typeof fetch;
    renderPage();
    const btn = await screen.findByTestId("report-rerun-failed");
    // 3 个顶层步里只有 post 该重跑：步数＝1 而不是 2
    expect(btn.textContent).toContain("只重跑失败（1）");
    fireEvent.click(btn);
    await waitFor(() => expect(toasts()).toContain("没有可重跑的步骤"));
    expect(toasts()).not.toContain("已重跑");
  });

  // 按钮那份分母（failedTopKeys）与 toast 那句「已重跑 N」是两处计算：
  // 「失败」合取项若从 passed 计数里掉出去，出生数与通过数会同声，UI 就把
  // 「跑了一遍」说成「都过了」。用 runs 里两种坏各一条的载荷把两者钉成不同数字。
  it("「出生」与「这次通过」两个数不许合流：passed 里混进 failed 时仍是 1 不是 2", async () => {
    mockBackend({
      ...REPORT,
      steps: [
        { ...REPORT.steps[0], step_key: "login", status: "error" },
        REPORT.steps[1],
      ],
    } as unknown as ReportDetail, {}, {
      rerun_of: "r1", status: "failed", not_rerun_skipped: 0,
      runs: [{ step_key: "post", run_id: "n1", status: "passed", message: null },
        // run_id 有值但 status 是 "failed"：只按 run_id 数就会得到 passed=2
        { step_key: "login", run_id: "n2", status: "failed", message: null }],
    });
    renderPage();
    const btn = await screen.findByTestId("report-rerun-failed");
    fireEvent.click(btn);
    await waitFor(() => expect(toasts()).toContain("已重跑 2 个失败步骤"));
    const t = toasts();
    expect(t).toContain("其中 1 步这次通过");
    expect(t).not.toContain("其中 2 步这次通过");
  });

  it("权限位缺位：批处理钮与单步钮一起消失（同一把钥匙 scenario:run）", async () => {
    useAuth.setState({ project: READONLY_PROJECT });
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("report-overview")).not.toBeNull());
    expect(screen.queryByTestId("report-rerun")).toBeNull();
    expect(screen.queryByTestId("report-rerun-failed")).toBeNull();
  });

  it("非场景报告（ui_case）：有失败步也不给这支出口——后端只会回 422", async () => {
    mockBackend({ ...REPORT, subject_type: "ui_case" } as unknown as ReportDetail);
    renderPage();
    await waitFor(() => expect(screen.getByTestId("report-overview")).not.toBeNull());
    expect(screen.queryByTestId("report-rerun-failed")).toBeNull();
  });

  it("零失败步的场景报告：整钮不渲染（没有可重跑的分母，disabled 是假门）", async () => {
    mockBackend({
      ...REPORT, status: "passed",
      steps: REPORT.steps.map((s) => ({ ...s, status: "pass" })),
      stats: { total: 2, pass: 2, fail: 0, skip: 0, error: 0 }, pass_rate: 1,
    } as unknown as ReportDetail);
    renderPage();
    await waitFor(() => expect(screen.getByTestId("report-overview")).not.toBeNull());
    expect(screen.queryByTestId("report-rerun-failed")).toBeNull();
  });

  it("分母只数顶层：失败步挂在容器子女上时不算（后端 fold 的是顶层节点）", async () => {
    mockBackend({
      ...REPORT,
      steps: [
        { ...REPORT.steps[0], step_key: "lp", status: "pass", kind: "loop" },
        { ...REPORT.steps[1], step_key: "post", parent_step_key: "lp" },
      ],
    } as unknown as ReportDetail);
    renderPage();
    await waitFor(() => expect(screen.getByTestId("report-overview")).not.toBeNull());
    expect(screen.queryByTestId("report-rerun-failed")).toBeNull();
  });

  it("可选步骤失败但运行 passed：入口照给——门看步状态，不看运行结论", async () => {
    mockBackend({
      ...REPORT, status: "passed",
      stats: { total: 2, pass: 1, fail: 0, skip: 0, error: 0, optional_fail: 1 },
    } as unknown as ReportDetail);
    renderPage();
    const btn = await screen.findByTestId("report-rerun-failed");
    expect((btn as HTMLButtonElement).disabled).toBe(false);
  });
});

// 报告详情 → Pilot 预填（D84 诚实切片）：点「让 Pilot 总结失败原因」只把草稿 seedDraft 进
// Pilot 悬浮窗的输入框（发送键在人手里），不发任何请求建会话、不把人扔去另一个页面。
// 钉四条：有失败步时钮在且可点；草稿带失败步名+其报错（逐子串断言，不整串对表）；
// 步骤全过但有运行级报错时草稿照常带上下文、不写失败步小节（D143 后「无失败步」这一
// 形状已经没有入口，见下面那条翻案注释）；超上限只列前 8 个并明说截断、总长不破 20000。
describe("报告详情 → Pilot 草稿预填（悬浮窗 store）", () => {
  // 无失败步的对照报告：全 pass、无运行级报错
  const REPORT_CLEAN = {
    ...REPORT,
    status: "passed", error: null, pass_rate: 1,
    stats: { total: 2, pass: 2, fail: 0, skip: 0, error: 0 },
    steps: REPORT.steps.map((s) => ({ ...s, status: "pass" })),
    summary_graph: { version: 1, nodes: [
      { key: "login", kind: "http_direct", name: "登录", config: {}, children: [], result: { status: "pass" } },
      { key: "post", kind: "http_direct", name: "下单", config: {}, children: [], result: { status: "pass" } }] },
  } as unknown as ReportDetail;

  // 10 个失败步（> 代码里声明的每份草稿 8 个上限）
  const REPORT_MANY = {
    ...REPORT,
    stats: { total: 10, pass: 0, fail: 10, skip: 0, error: 0 }, pass_rate: 0,
    steps: Array.from({ length: 10 }, (_, i) => ({
      step_key: "f" + (i + 1), kind: "http_direct", status: "fail", parent_step_key: null,
      subject_name: "步" + (i + 1), elapsed_ms: 10, attempts: 1, row_no: 0,
      pass_rows: null, total_rows: null,
    })),
    summary_graph: null,
  } as unknown as ReportDetail;

  /** 报告可换的 fetch 桩：步骤详情按 step_key 回各自的报错。 */
  function mockReport(report: ReportDetail, stepErrors: Record<string, string> = {}) {
    calls.length = 0;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ url, method, body: undefined });
      const resp = (json: unknown) =>
        ({ ok: true, status: 200, json: async () => json }) as unknown as Response;
      if (url.includes("/reports/r1/steps?") && method === "GET") {
        const key = new URL("http://x" + url).searchParams.get("step_key") ?? "";
        return resp({ step_key: key, kind: "http_direct", status: "fail", row_no: 0,
          parent_step_key: null, subject_name: null, elapsed_ms: 1, attempts: 1,
          vars_snapshot: {}, detail: { error: stepErrors[key] ?? null } });
      }
      if (url.startsWith("/api/v1/reports/r1?") && method === "GET") return resp(report);
      throw new Error("未 mock 的请求: " + method + " " + url);
    }) as unknown as typeof fetch;
  }

  it("有失败步的报告：按钮存在且可点（不挂权限门、不 disabled）", async () => {
    mockBackend();
    renderPage();
    const btn = await screen.findByTestId("report-ask-pilot");
    expect((btn as HTMLButtonElement).disabled).toBe(false);
  });

  it("点击 → 草稿进 Pilot 悬浮窗并开窗，带失败步名与其报错、报告名与运行状态，且零 POST", async () => {
    mockBackend(); // STEP_DETAIL.detail.error = 「断言失败：期望 200，实际 500」
    renderPage();
    fireEvent.click(await screen.findByTestId("report-ask-pilot"));
    const draft = await seededDraft();
    // 开窗 = 人看得见这支草稿；不跳页 = 人没被扔去另一个页面（/bench 路由已随改版删除）
    expect(usePilot.getState().open).toBe(true);
    expect(screen.getByTestId("report-overview")).toBeTruthy();
    // 失败步行：stepTreeLabel 取图上的节点名「下单」（subject_name 为 null 时的真名），
    // 行格式「序号. 名 · kind · 状态标签」是拼装的骨架，逐段钉死
    expect(draft).toContain("1. 下单 · http_direct · 断言失败");
    expect(draft).toContain("断言失败：期望 200，实际 500");
    // 报告级上下文：对象名 + 类型词表标签 + 状态词表标签
    expect(draft).toContain("下单链路（场景）");
    expect(draft).toContain("断言失败"); // STATUSES.failed
    expect(draft).toContain("失败步骤");
    // REPORT.error 为 null → 不许出现「运行级报错」行（缺字段就整行省略，不写 unknown）
    expect(draft).not.toContain("运行级报错");
    // 预填 ≠ 发送：零 POST、会话没建、状态没推进
    expect(postCalls()).toEqual([]);
    expect(usePilot.getState().sessionId).toBeNull();
  });

  // D143 翻案（本轮）：这里原本有一条「对照：没有失败步 → 仍然导航，但草稿不含失败步骤小节」，
  // 钉的是「通过报告也照导航」——那正是 D143 判死的形状（草稿第一句断言有失败，屏幕写着「通过」）。
  // 它的前半句（无失败步不许写失败小节）本身是对的，只是所附的入口没了：门落下后
  // 「无失败步还能点这支钮」在界面上不可达，所以钉它 = 钉一个画不出来的形状。
  // 下面那条把这条口径搬到门内仍可到达的形状上（步骤全过、只有运行级报错），断言一字不减。
  it("步骤全过、只有运行级报错：草稿照常带报告上下文，但不写任何失败步骤小节", async () => {
    mockReport({ ...REPORT_CLEAN, status: "error", error: "请求失败：连接被拒绝" } as unknown as ReportDetail);
    renderPage();
    fireEvent.click(await screen.findByTestId("report-ask-pilot"));
    const draft = await seededDraft();
    expect(draft).toContain("下单链路（场景）"); // 报告上下文照常带
    expect(draft).toContain("运行级报错：请求失败：连接被拒绝"); // 有的那条照写
    // 实测而非推理：没有失败步就不该有小节标题，也不该有编号行
    expect(draft).not.toContain("失败步骤");
    expect(draft).not.toMatch(/^\d+\. /m);
  });

  it("上限：10 个失败步只列前 8 个并明说截断；草稿长度 < 20000", async () => {
    const errs: Record<string, string> = {};
    for (let i = 1; i <= 10; i++) errs["f" + i] = "第 " + i + " 步断言挂了";
    mockReport(REPORT_MANY, errs);
    renderPage();
    fireEvent.click(await screen.findByTestId("report-ask-pilot"));
    const draft = await seededDraft();
    // 明说截断口径：总数 10、只列 8
    expect(draft).toContain("共 10 个，只列前 8 个");
    // 只列前 8：编号行恰好 8 条，第 8 在、第 9 不在（f8 列了、f9/f10 没列）
    expect(draft.match(/^\d+\. /gm)).toHaveLength(8);
    expect(draft).toContain("步8");
    expect(draft).not.toContain("步9");
    expect(draft).not.toContain("步10");
    expect(draft.length).toBeLessThan(20000);
  });
});

// D143：出口门——草稿第一句就是断言「这份报告有失败原因」，通过报告上按钮照挂、
// 草稿照写，屏幕与稿子自相矛盾（蓝图 :1428 把这支出口钉在「带失败步骤上下文」上）。
// 口径与草稿自身同源：row_no=0 的 fail/error 汇总行，或运行级 report.error；
// 都不满足就整支不渲染（隐藏不是禁用，同 api/DebugPanel.tsx:59 / adbCaseDetail.tsx:16）。
describe("报告详情 Pilot 出口的失败态门（D143）", () => {
  // 全通过 + 无运行级报错：门的两条腿都落空
  const ALL_PASS = {
    ...REPORT,
    status: "passed", error: null, pass_rate: 1,
    stats: { total: 2, pass: 2, fail: 0, skip: 0, error: 0 },
    steps: REPORT.steps.map((s) => ({ ...s, status: "pass" })),
  } as unknown as ReportDetail;

  // 步骤全过、只有运行级报错：report.error 那条腿必须单独撑得起门
  const RUN_ERROR_ONLY = {
    ...ALL_PASS, status: "error", error: "请求失败：连接被拒绝",
  } as unknown as ReportDetail;

  // 失败步挂在 row_no=1（明细行）而不是汇总行：门与草稿同源（row_no=0 口径），不是「任意行」
  const FAIL_ONLY_DETAIL_ROW = {
    ...REPORT,
    steps: [
      REPORT.steps[0],
      { ...REPORT.steps[1], row_no: 1 },
    ],
  } as unknown as ReportDetail;

  it("通过报告（全 pass 步 + 无运行级报错）：按钮压根不在 DOM——通过报告没有「失败原因」可总结", async () => {
    mockBackend(ALL_PASS);
    renderPage();
    await screen.findByTestId("report-overview");
    expect(screen.queryByTestId("report-ask-pilot")).toBeNull();
  });

  it("失败报告：按钮在且可点，点出的草稿第一句就是那句断言「请帮我总结这份运行报告的失败原因」", async () => {
    mockBackend(REPORT);
    renderPage();
    const btn = await screen.findByTestId("report-ask-pilot");
    expect((btn as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(btn);
    const draft = await seededDraft();
    // 首句即断言：门放行后草稿的开头必须还是蓝图钉死的那句原话（label 与草稿同源）
    expect(draft.startsWith("请帮我总结这份运行报告的失败原因。")).toBe(true);
  });

  it("步骤全过但有运行级报错：按钮照在——report.error 那条腿独立成立，门不是只看步骤", async () => {
    mockBackend(RUN_ERROR_ONLY);
    renderPage();
    expect(await screen.findByTestId("report-ask-pilot")).not.toBeNull();
  });

  it("败步只在 row_no=1 明细行（无汇总行败步、无运行级报错）：按钮不在——门按草稿的 row_no=0 口径判，不是「任意行有败」", async () => {
    mockBackend(FAIL_ONLY_DETAIL_ROW);
    renderPage();
    await screen.findByTestId("report-overview");
    expect(screen.queryByTestId("report-ask-pilot")).toBeNull();
  });
});

// ── D422 §4.8.3 + D425 §2：报告页作为归因/flaky 读模型的消费端 ──────────────
// 这三件事只有在本页才钉得住（纯函数面由 agent/runPilotContext.test.ts 钉，
// 词表镜像由 shared/failureVocab.test.ts 钉，这里不重复一份）：
// ① flaky 徽标的渲染门（只在 suspect=true 出现——画「稳定」就是把证据不足演成结论）；
// ② 详情投影的 failure_kind 真的走进了草稿（后端 ReportGetOut 同批补的字段，
//    缺它就是列表一套口径、详情另一套口径）；
// ③ 草稿的**称呼**仍是报告页那三句冻结口径（首句/报告对象/报告 ID）——
//    字段段与 runs.tsx 共用一份实现之后，最容易偷偷漂移的就是这个。
describe("报告详情的 flaky 徽标与 Pilot 草稿归因段（D422 §4.8.3 / D425 §2）", () => {
  it("suspect=true：徽标在场，文案用响应自带的 label 与样本数", async () => {
    mockBackend(REPORT, {}, undefined, FLAKY_SUSPECT);
    renderPage();
    const badge = await screen.findByTestId("report-flaky-badge");
    expect(badge.textContent).toContain("疑似不稳定");
    expect(badge.textContent).toContain("近 5 次里 通过 2 / 失败 3");
  });

  it("suspect=false：徽标压根不在——样本够但没既过又败，不是「稳定」的结论", async () => {
    // 正对照就是上一条：同一页、同一报告、同一字段面，只翻 suspect 一位。
    mockBackend(REPORT, {}, undefined, FLAKY_NOT_SUSPECT);
    renderPage();
    await screen.findByTestId("report-overview");
    expect(screen.queryByTestId("report-flaky-badge")).toBeNull();
  });

  it("flaky 拉不到（404）：无徽标且页面照常——宁缺不编，不打扰报告本体", async () => {
    mockBackend(REPORT, {}, undefined, FLAKY_404);
    renderPage();
    await screen.findByTestId("report-overview");
    expect(screen.queryByTestId("report-flaky-badge")).toBeNull();
  });

  it("flaky 在场 → 草稿写「稳定性推断」段，且是推断语气带样本数", async () => {
    mockBackend(REPORT, {}, undefined, FLAKY_SUSPECT);
    renderPage();
    // 先等徽标出现 = flaky 已落进 state，再点钮，时序才是确定的（否则草稿可能没这段）
    await screen.findByTestId("report-flaky-badge");
    fireEvent.click(screen.getByTestId("report-ask-pilot"));
    const draft = await seededDraft();
    expect(draft).toContain("稳定性推断：疑似不稳定（近 5 次里 通过 2 / 失败 3）");
  });

  it("详情投影带了归因键 → 草稿写「失败类型：<词表标签>」＋下一步建议", async () => {
    mockBackend({ ...REPORT, failure_kind: "timeout" } as unknown as ReportDetail);
    renderPage();
    fireEvent.click(await screen.findByTestId("report-ask-pilot"));
    const draft = await seededDraft();
    // 标签/建议从词表镜像读，不在测试里抄第二份中文（抄了就钉不住漂移）
    expect(draft).toContain("失败类型：" + FAILURE_KIND_LABELS.timeout);
    expect(draft).toContain("下一步建议：" + failureKindSuggestion("timeout"));
  });

  it("归因键为 null（存量未判定）→ 草稿说「未分类」，不许演成「没失败」也不许编键", async () => {
    mockBackend({ ...REPORT, failure_kind: null } as unknown as ReportDetail);
    renderPage();
    fireEvent.click(await screen.findByTestId("report-ask-pilot"));
    const draft = await seededDraft();
    expect(draft).toContain("失败类型：" + FAILURE_UNKNOWN_LABEL);
  });

  it("草稿的称呼仍是报告页那三句：首句＋「报告对象：」＋「报告 ID：」，不漂成运行页话术", async () => {
    mockBackend();
    renderPage();
    fireEvent.click(await screen.findByTestId("report-ask-pilot"));
    const draft = await seededDraft();
    expect(draft.split("\n")[0]).toBe("请帮我总结这份运行报告的失败原因。");
    expect(draft).toContain("报告对象：下单链路（场景）");
    expect(draft).toContain("报告 ID：r1");
    // 反向腿：字段段与 runs.tsx 共用一份实现，但运行页的称呼不许漏进报告页
    expect(draft).not.toContain("运行对象：");
    expect(draft).not.toContain("运行 ID：");
  });
});

// 蓝图 :1544「截图灯箱全屏遮罩,S3」：点缩略图必须开**页内灯箱**（role=dialog +
// tpv.mask 遮罩 + tpv.shadow.s3），不是 window.open 新标签页。断言全部在灯箱节点
// 内部查 img——只断「函数被调」的测试换不回这条蓝图。
describe("报告详情截图灯箱（:1544 全屏遮罩 + S3）", () => {
  it("点缩略图 → 页内灯箱打开：dialog 内包着 src=制品 objectURL 的 img；不开新标签页", async () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    await renderWithShot();
    // 未点击前灯箱不在 DOM
    expect(screen.queryByTestId("report-artifact-lightbox")).toBeNull();
    fireEvent.click(screen.getByTestId("report-artifact-img-open"));
    const lb = screen.getByTestId("report-artifact-lightbox");
    expect(lb.getAttribute("role")).toBe("dialog");
    expect(lb.getAttribute("aria-label")).toContain("fail.png");
    // 灯箱必须是全屏遮罩 + S3 阴影（值与 theme 对表，不是像但不是的近似值）
    expect(lb.style.position).toBe("fixed");
    // 对表 tpv.mask 而不是 tp.mask：遮罩画在 React 内联样式里，必须是 var(--tp-mask)，
    // 引具体浅色值会让深色主题下遮罩仍是浅灰纱（钉的是「跟主题走」，不只是「别写近似色」）。
    expect(lb.style.background).toBe(tpv.mask);
    // 遮罩色与阴影在同一节点树内：shadow 挂在灯箱内的图上。
    const shot = screen.getByTestId("report-artifact-lightbox-img");
    expect(shot.closest("[data-testid='report-artifact-lightbox']")).toBe(lb);
    // 蓝图要的是 S3：行内值必须引 s3 那个 var（写成 s1/s2 的 var 名不同，照样红）。
    // 「--tp-shadow-s3 真的是 12px/32px」不在这里证——那是 theme.drift.test.ts 对表
    // CSS var ↔ theme.ts 的职责；行内一旦改成 var()，jsdom 就只能看到 var 名，看不到几何。
    expect((shot.parentElement as HTMLElement).style.boxShadow).toBe(tpv.shadow.s3);
    expect(shot.getAttribute("src")).toBe(ARTIFACT_URL);
    expect(openSpy).not.toHaveBeenCalled();
    openSpy.mockRestore();
  });

  it("Escape → 灯箱消失（缩略图还在，页面没塌）", async () => {
    await renderWithShot();
    fireEvent.click(screen.getByTestId("report-artifact-img-open"));
    expect(screen.getByTestId("report-artifact-lightbox")).not.toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("report-artifact-lightbox")).toBeNull();
    expect(screen.getByTestId("report-artifact-img")).not.toBeNull();
  });

  it("遮罩空白处点击 → 关；灯箱内图片上点击 → 不关（否则看图即误关）", async () => {
    await renderWithShot();
    fireEvent.click(screen.getByTestId("report-artifact-img-open"));
    const lb = screen.getByTestId("report-artifact-lightbox");
    fireEvent.mouseDown(screen.getByTestId("report-artifact-lightbox-img"));
    expect(screen.queryByTestId("report-artifact-lightbox")).not.toBeNull();
    fireEvent.mouseDown(lb);
    expect(screen.queryByTestId("report-artifact-lightbox")).toBeNull();
  });

  it("显式关闭钮 → 灯箱消失，且可再次打开", async () => {
    await renderWithShot();
    fireEvent.click(screen.getByTestId("report-artifact-img-open"));
    fireEvent.click(screen.getByTestId("report-artifact-lightbox-close"));
    expect(screen.queryByTestId("report-artifact-lightbox")).toBeNull();
    fireEvent.click(screen.getByTestId("report-artifact-img-open"));
    expect(screen.getByTestId("report-artifact-lightbox")).not.toBeNull();
  });

  it("灯箱内「看原图」= 灯箱专属的 objectURL 出口：href 是 blob（裸 /api/v1 路径点开是 401），缩略图态零外漏", async () => {
    await renderWithShot();
    // 未开灯箱：这条「跳过灯箱直达原图」的第二条路必须不存在
    expect(screen.queryByTestId("report-artifact-lightbox-origin")).toBeNull();
    fireEvent.click(screen.getByTestId("report-artifact-img-open"));
    const lb = screen.getByTestId("report-artifact-lightbox");
    const origin = within(lb).getByTestId("report-artifact-lightbox-origin");
    // href 必须挂制品字节换出的 objectURL（fetchArtifactBlob 带 token 的那条路），
    // 换成裸 /api/v1/artifacts/... 就是「点开 401」的回归
    expect(origin.getAttribute("href")).toBe(ARTIFACT_URL);
    expect(origin.getAttribute("target")).toBe("_blank");
    expect(origin.getAttribute("rel")).toContain("noreferrer");
    // 整个文档里带 blob href 的锚点只此一个：原图出口不另立山头
    const blobLinks = Array.from(document.querySelectorAll("a"))
      .filter((a) => (a.getAttribute("href") ?? "").startsWith("blob:"));
    expect(blobLinks).toHaveLength(1);
  });
});

// ── 第十八轮补测：同一区域的三态不许互相冒充 ────────────────────────────
// 报告在取 / 报告带着运行级报错落地 / 干净的落地：同一块概览区给出三种可分辨的东西。
// report-loading（:349）与 report-overview-error（:515）都是这一判据的构件。
describe("报告详情三态（report-loading / report-overview-error）", () => {
  it("报告在取：页面上只有 report-loading 转圈，概览卡与步骤区不许提前出现；落地后转圈让位", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((res) => { release = res; });
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/v1/reports/r1?")) {
        await gate;
        return { ok: true, status: 200, json: async () => REPORT } as unknown as Response;
      }
      if (url.includes("/reports/r1/steps?")) {
        return { ok: true, status: 200, json: async () => STEP_DETAIL } as unknown as Response;
      }
      throw new Error("未 mock 的请求: " + url);
    }) as unknown as typeof fetch;
    renderPage();
    const loading = await screen.findByTestId("report-loading");
    // 2026-12-03 W5：首屏从「屏幕正中一个转圈」换成骨架屏（SkeletonDetail）。
    // 这条要钉的从来不是"用什么控件转圈"，而是「还没落地时只许画加载块、
    // 概览卡与步骤区一个都不许提前出现」——断言跟着改为骨架的类名。
    expect(loading.classList.contains("tp-skel")).toBe(true);
    expect(screen.queryByTestId("report-overview")).toBeNull();
    expect(screen.queryByTestId("report-step-row")).toBeNull();
    expect(screen.queryByTestId("report-overview-error")).toBeNull();
    release();
    await screen.findByTestId("report-overview");
    expect(screen.queryByTestId("report-loading")).toBeNull();
  });

  it("report.error：概览卡内出「运行结论」Alert，描述逐字=快照原文；干净报告同一位置零残留", async () => {
    // 特例映射先钉：这条快照的标题本身就是结论，不许再套「运行结论」的壳
    mockBackend({ ...REPORT, error: "执行进程中断" });
    renderPage();
    const interrupted = await screen.findByTestId("report-overview-error");
    expect(interrupted.textContent).toContain("执行进程中断");
    expect(interrupted.textContent).not.toContain("运行结论");
    cleanup();

    mockBackend({ ...REPORT, error: "runner 在 step=post 处超时" });
    renderPage();
    const alert = await screen.findByTestId("report-overview-error");
    // 卡必须长在概览卡里面（区域归属），而不是页面角落飘一张无主 Alert
    expect(screen.getByTestId("report-overview").contains(alert)).toBe(true);
    expect(alert.classList.contains("ant-alert-error")).toBe(true);
    expect(alert.textContent).toContain("运行结论");
    expect(alert.textContent).toContain("runner 在 step=post 处超时");
    cleanup();

    // 对照：REPORT.error === null → 成功壳不许自带一张空报错壳
    mockBackend();
    renderPage();
    await screen.findByTestId("report-overview");
    expect(screen.queryByTestId("report-overview-error")).toBeNull();
  });
});

// 步骤 detail.error（report-detail-error）：有 → 报错卡且描述逐字；无 → 整卡不渲染
// （空描述 Alert 就是装样子）；换选步骤 → 卡跟着步骤的数据走。
describe("步骤报错卡（report-detail-error）", () => {
  const LOGIN_DETAIL = {
    step_key: "login", kind: "http_direct", status: "pass", row_no: 0, parent_step_key: null,
    subject_name: null, elapsed_ms: 300, attempts: 1, vars_snapshot: {},
    detail: { request: {}, response: null, assertions: [], logs: [], error: null },
  };

  it("post（detail.error 有值）→ 卡内描述逐字；换选 login（error:null）→ 整卡消失而页不塌", async () => {
    mockBackend(REPORT, { login: LOGIN_DETAIL });
    renderPage();
    // 自动选中 post → 报错卡出现，描述就是快照里的报错原文
    const alert = await screen.findByTestId("report-detail-error");
    expect(alert.classList.contains("ant-alert-error")).toBe(true);
    expect(alert.textContent).toContain("步骤报错");
    expect(alert.textContent).toContain("断言失败：期望 200，实际 500");
    // login 步详情此刻一次都没取过：没选中的步骤不许把详情悄悄拉出来
    expect(calls.some((c) => c.url.includes("step_key=login"))).toBe(false);

    // 换选通过步：r2 静态段未注册，点击安全
    fireEvent.click(screen.getAllByTestId("report-step-row")
      .find((r) => r.getAttribute("data-key") === "login")!);
    await waitFor(() => expect(screen.queryByTestId("report-detail-error")).toBeNull());
    // 右栏仍是活的工作区（step_key 标题在），不是整块塌了才「没有报错」。
    // 必须等内容而不是等壳：`report-step-detail` 是个**常驻空壳**（reportDetail.tsx:548 无条件
    // 渲染），换步后先转 Spin；上面那个 waitFor 在「loading 期 error 也不在」时就已成立，
    // 于是同步 getByText 会在满载的全量 ⑥ 里读到空壳（实测 2026-11-18 红过一次）。
    await waitFor(() => expect(screen.getByTestId("report-step-detail").textContent).toContain("login"));
  });
});

// 截图制品的取字节三态（report-artifact-img-loading / -error）：pending → loading 文案、
// 失败 → Alert+重试、重试成功 → img。三态在制品区互斥，装绿（失败还留图）当场红。
describe("截图制品三态（report-artifact-img-loading / report-artifact-img-error）", () => {
  async function renderGatedShot() {
    let release: (v: "ok" | "fail") => void = () => {};
    const gate = new Promise<"ok" | "fail">((res) => { release = res; });
    mockArtifactBackend({ kind: "gate", gate });
    renderPage();
    const loading = await screen.findByTestId("report-artifact-img-loading");
    return { loading, release };
  }

  it("在取：制品区只有「截图加载中…」，img 不许提前出现；字节落地后 loading 让位给 img", async () => {
    const { loading, release } = await renderGatedShot();
    expect(loading.textContent).toContain("截图加载中…");
    expect(screen.queryByTestId("report-artifact-img")).toBeNull();
    expect(screen.queryByTestId("report-artifact-img-error")).toBeNull();
    release("ok");
    const img = await screen.findByTestId("report-artifact-img");
    expect(img.getAttribute("src")).toBe(ARTIFACT_URL);
    expect(screen.queryByTestId("report-artifact-img-loading")).toBeNull();
  });

  it("取失败：碎图标/空壳都不许留——Alert 说清后端 message；点重试只再取一次字节并回到 img", async () => {
    const { release } = await renderGatedShot();
    release("fail");
    const alert = await screen.findByTestId("report-artifact-img-error");
    expect(alert.textContent).toContain("截图取不到");
    expect(alert.textContent).toContain("制品已过期"); // 信封 message 逐字上屏
    expect(screen.queryByTestId("report-artifact-img")).toBeNull();
    expect(screen.queryByTestId("report-artifact-img-loading")).toBeNull();

    // gate 已 settle，重试点不能再吃同一个桩：换成 ok 模式再点（calls 随之清零，
    // 下一步才能钉「重试只重取制品字节」这一条最小请求集）
    mockArtifactBackend();
    // antd 给两汉字按钮名自动插空格（「重 试」）：name 用 /\s*/ 容忍
    fireEvent.click(within(alert).getByRole("button", { name: /重\s*试/ }));
    await screen.findByTestId("report-artifact-img");
    expect(calls.map((c) => c.url)).toEqual([
      "/api/v1/artifacts/r1/fail.png?project_id=p1",
    ]);
    expect(screen.queryByTestId("report-artifact-img-error")).toBeNull();
  });
});

// 非截图制品（report-artifact-link）：裸 href 点开是 401（R107 实测），所以锚点必须
// 没有 href，点击走带鉴权 fetch → objectURL → window.open；取不到则 toast + 不开窗。
describe("非截图制品链接（report-artifact-link：点击走带鉴权 fetch，不开裸 href）", () => {
  const REPORT_FILE = {
    ...REPORT,
    artifacts: [{ kind: "DOM", step_key: "post", ref: "r1/page.html", bytes: 123 }],
  } as unknown as ReportDetail;

  it("无 href、标签带 kind/名/字节数；点击先带 token 取字节再 open(objectURL)，取回前链接哑火", async () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    let release: () => void = () => {};
    const gate = new Promise<void>((res) => { release = res; });
    mockArtifactBackend({ kind: "gate-json", gate }, REPORT_FILE);
    renderPage();
    const link = await screen.findByTestId("report-artifact-link");
    expect(link.textContent).toBe("DOM · page.html（123B）");
    expect(link.getAttribute("href")).toBeNull(); // 裸 href 回归 = 点开 401

    fireEvent.click(link);
    expect(link.style.opacity).toBe("0.5"); // 在途哑火（pointerEvents:none），防双击二开
    expect(openSpy).not.toHaveBeenCalled();
    release();
    await waitFor(() => expect(openSpy).toHaveBeenCalledWith(ARTIFACT_URL, "_blank"));
    // 取字节那条请求就是带 project_id 的制品端点，不是拼出来的裸路径
    expect(calls.some((c) => c.url === "/api/v1/artifacts/r1/page.html?project_id=p1")).toBe(true);
    await waitFor(() => expect(link.style.opacity).toBe(""));
    openSpy.mockRestore();
  });

  it("取不到：后端 message 上 toast，window.open 一次都不调（不开 about:blank 假窗）", async () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    mockArtifactBackend({ kind: "artifact-500" }, REPORT_FILE);
    renderPage();
    const link = await screen.findByTestId("report-artifact-link");
    fireEvent.click(link);
    await waitFor(() => expect(calls.some((c) => c.url.includes("/artifacts/"))).toBe(true));
    await waitFor(() => expect(document.body.textContent).toContain("制品已过期"));
    expect(openSpy).not.toHaveBeenCalled();
    // toast 之后链接恢复可用（busy 收尾），不永久卡死
    await waitFor(() => expect(link.style.opacity).toBe(""));
    openSpy.mockRestore();
  });
});

// R22-修复5：制品区标题不许再承诺「超阈值」——64KB 阈值只在 offload_detail（step detail
// 内大字段外置，不产生本区条目），本区条目来自 save_artifact 的无条件入库：3KB 截图也在这。
describe("制品区标题（说的是入库机制，不是没发生的阈值）", () => {
  it("标题是「制品（截图/DOM 等外置的原始字节）」，「超阈值」三字不在制品区", async () => {
    mockArtifactBackend();
    renderPage();
    const img = await screen.findByTestId("report-artifact-img");
    const zone = img.closest("div")!.parentElement!;
    expect(zone.textContent).toContain("制品（截图/DOM 等外置的原始字节）");
    expect(zone.textContent).not.toContain("超阈值");
  });
});

// 中段分流（D421 缺陷 2）：≤1 步 = 横向摘要条（无画布、无 minimap），≥2 步 = 只读画布。
// 阈值推导住在 decideCanvasMode（reportDetailState.ts，迷你地图只在图大于一屏时有定位价值，
// 单节点图永远整颗入屏 ⇒ 装饰）。这里钉 DOM 上可分辨的事实：compact 时 canvas-stub **不在
// DOM**——这是可达性差异不是样式差异，jsdom 无排版引擎也测得出桩件缺席。
// ③ 无论哪支，store.loadReport 照灌（终态着色的数据源装载与中段形状无关）。
describe("中段分流：≥2 步画布 / ≤1 步摘要条（D421 缺陷 2）", () => {
  const TWO_NODE = {
    ...REPORT,
    summary_graph: { version: 1, nodes: [
      { key: "post", kind: "http_direct", name: "下单", config: {}, children: [], result: { status: "fail" } },
      { key: "check", kind: "http_direct", name: "查单", config: {}, children: [], result: { status: "pass" } }] },
  } as unknown as ReportDetail;

  it("2 节点报告：桩画布挂在 report-canvas 内，摘要条整个不在 DOM", async () => {
    mockBackend(TWO_NODE);
    renderPage();
    await screen.findByTestId("report-overview");
    const canvas = screen.getByTestId("report-canvas");
    expect(within(canvas).getByTestId("canvas-stub")).not.toBeNull();
    expect(screen.queryByTestId("report-canvas-compact")).toBeNull();
  });

  it("1 节点报告：摘要条把唯一的节点说全（名/键/类型/终态），report-canvas 与桩件双双缺席", async () => {
    mockBackend(); // REPORT：summary_graph 只有 post 一个节点
    renderPage();
    await screen.findByTestId("report-overview");
    const bar = screen.getByTestId("report-canvas-compact");
    expect(screen.queryByTestId("report-canvas")).toBeNull();
    expect(screen.queryByTestId("canvas-stub")).toBeNull();
    expect(within(bar).getAllByTestId("report-canvas-compact-node")).toHaveLength(1);
    expect(bar.textContent).toContain("下单");
    expect(bar.textContent).toContain("post");
    expect(bar.textContent).toContain("HTTP 直连"); // labelOf(kind)，与画布同一词表
    expect(bar.textContent).toContain("断言失败"); // 终态取快照 result.status=fail
  });

  it("compact 不旁落数据通路：store 仍灌本报告快照（readOnly/只 post 上色/login 不染色）", async () => {
    mockBackend();
    renderPage();
    await screen.findByTestId("report-canvas-compact");
    const s = useSceneStore.getState();
    expect(s.readOnly).toBe(true);
    expect(s.nodes.map((n) => n.key)).toEqual(["post"]); // 图上只有 post；steps 里有 login
    expect(s.run.stepStatus.post.status).toBe("fail"); // 终态色取 result.status
    expect(s.run.stepStatus.login).toBeUndefined(); // 图上没有的步不许被染上色
  });

  it("空快照（summary_graph=null）：摘要条如实说「没有步骤节点」，不摆空画布装样子", async () => {
    mockBackend({ ...REPORT, summary_graph: null } as unknown as ReportDetail);
    renderPage();
    const bar = await screen.findByTestId("report-canvas-compact");
    expect(bar.textContent).toContain("这份报告的快照里没有步骤节点。");
    expect(screen.queryByTestId("report-canvas")).toBeNull();
  });
});

// D421 缺陷 2（右半边）：未选中步骤时 420px「步骤详情」卡整列只有一句引导——空转的侧栏。
// 折叠成通栏引导条（句子与 testid 一字未动，只是从卡搬到条），选中那一刻展开成卡。
describe("右栏折叠：未选中 = 引导条，选中 = 420px 详情卡（D421 缺陷 2）", () => {
  it("全 pass 场景报（不触发自动选中）：引导条是通栏而非定宽卡；点步骤后展开且内容落地", async () => {
    mockBackend({
      ...REPORT, status: "passed",
      steps: REPORT.steps.map((s) => ({ ...s, status: "pass" })),
    } as unknown as ReportDetail, {
      // login 的详情桩：不给就会回落 STEP_DETAIL（step_key=post），右栏「login」就不是证据
      login: { ...STEP_DETAIL, step_key: "login", status: "pass",
        detail: { request: {}, response: null, assertions: [], logs: [], error: null } },
    });
    renderPage();
    const strip = await screen.findByTestId("report-step-detail");
    // 折叠形状：条 flex:1 通栏（jsdom 归一成 "1 1 0%"；不是 420px 定宽），
    // 「步骤详情」卡标题整块缺席
    expect(strip.style.flex).toBe("1 1 0%");
    expect(strip.style.width).toBe("");
    expect(screen.queryByText("步骤详情")).toBeNull();
    // 选中那一刻展开：卡标题回来，右栏内容等到 login（等内容不等壳，同文件既有教训）
    fireEvent.click(screen.getAllByTestId("report-step-row")
      .find((r) => r.getAttribute("data-key") === "login")!);
    expect(screen.getByText("步骤详情")).not.toBeNull();
    await waitFor(() => expect(screen.getByTestId("report-step-detail").textContent).toContain("login"));
    // 展开形状：guidance 条（裸 div）换成挂在 420px 卡里的工作区
    expect(screen.getByTestId("report-step-detail").closest(".ant-card")).not.toBeNull();
  });
});

// 单步重跑报告的来源链接（report-rerun-origin）：rerun_of 在场才出现，点击落到
// **原报告**的详情路由（/reports/{rerun_of}），而不是当前页或列表页。
describe("重跑来源链接（report-rerun-origin）", () => {
  const REPORT_RERUN = {
    ...REPORT,
    stats: { ...REPORT.stats, rerun_of: "r0", rerun_step: "post" },
  } as unknown as ReportDetail;

  it("普通报告零残留；rerun_of=r0 的报告给出来源链接，点击导航到 /reports/r0", async () => {
    mockBackend();
    renderPage();
    await screen.findByTestId("report-overview");
    expect(screen.queryByTestId("report-rerun-origin")).toBeNull();
    cleanup();

    mockBackend(REPORT_RERUN);
    renderPage();
    // 概览标题的紫色徽标与段落同源（stats.rerun_step）：先确认它说的就是重跑 post
    await screen.findByTestId("report-overview");
    expect(screen.getByTestId("report-overview").textContent).toContain("单步重跑 post");
    const link = await screen.findByTestId("report-rerun-origin");
    fireEvent.click(link);
    // 落点路由是 /reports/r0 的桩页：导航到 r1 自己或 /reports 列表都到不了这里
    await screen.findByTestId("landed-origin-report");
  });
});

// UI 步右栏分流（report-cmd-message / report-ui-commands / report-ui-vars）：
// 全部按**行/键**绑定断言（within），上一轮在这类表上抓到过「标签挂错行」的假绿。
// UI 载荷放在模块级：ADB 那组要用它当「反方向」对照（同一条判据不能只钉一支）。
const UI_REPORT = {
  ...REPORT,
  subject_type: "ui_case",
  steps: [{ step_key: "case", kind: "ui_case", status: "fail", parent_step_key: null,
    subject_name: "登录案", elapsed_ms: 800, attempts: 1, row_no: 0,
    pass_rows: null, total_rows: null }],
  summary_graph: { version: 1, nodes: [{ key: "case", kind: "ui_case", name: "UI 登录案",
    config: {}, children: [], result: { status: "fail" } }] },
} as unknown as ReportDetail;

const UI_DETAIL = {
  step_key: "case", kind: "ui_case", status: "fail", row_no: 0, parent_step_key: null,
  subject_name: "登录案", elapsed_ms: 800, attempts: 1,
  vars_snapshot: { token: "tk-9", uid: "7" },
  detail: {
    message: "命令 2/3 失败：点击超时",
    error: "命令 u2 失败",
    commands: [
      { id: "u1", type: "navigate", status: "pass", message: "已进入登录页", elapsed_ms: 120 },
      { id: "u2", type: "click", status: "fail", message: "点击超时", elapsed_ms: 3000,
        assertions: [{ type: "status", passed: false, expected: 200, actual: 500 }] },
    ],
  },
};

describe("UI 步右栏：命令时间线 / 回执 / 变量快照（行级绑定）", () => {
  const UI_DETAIL_NOVARS = { ...UI_DETAIL, vars_snapshot: {} };

  function uiRow(id: string) {
    const row = screen.getAllByTestId("report-cmd-row")
      .find((r) => r.getAttribute("data-id") === id)!;
    return within(row);
  }

  it("命令时间线：标题条数=行数；u1/u2 各说各话——状态标签/回执/耗时按行绑定不串台", async () => {
    mockBackend(UI_REPORT, { case: UI_DETAIL });
    renderPage();
    const box = await screen.findByTestId("report-ui-commands");
    expect(box.textContent).toContain("命令时间线（2）");
    const rows = within(box).getAllByTestId("report-cmd-row");
    expect(rows).toHaveLength(2);
    // u1：只许出现自己的回执与「通过」标签；u2 的失败话语一个都不许漏进这行
    const r1 = uiRow("u1");
    expect(r1.getByText("已进入登录页")).not.toBeNull();
    expect(r1.getByText("通过")).not.toBeNull();
    expect(r1.getByText("120ms")).not.toBeNull();
    expect(r1.queryByText("断言失败")).toBeNull();
    expect(r1.queryByText("点击超时")).toBeNull();
    // u2：STEP_STATUSES.fail 的标签是「断言失败」，回执是自己的那条
    const r2 = uiRow("u2");
    expect(r2.getByText("断言失败")).not.toBeNull();
    expect(r2.getByText("点击超时")).not.toBeNull();
    expect(r2.queryByText("已进入登录页")).toBeNull();
  });

  it("命令时间线空态：没有命令行时明说数据缺失，标题 0 且零行（不摆空表装跑过）", async () => {
    mockBackend(UI_REPORT, {
      case: { ...UI_DETAIL, detail: { ...UI_DETAIL.detail, commands: [], message: null } },
    });
    renderPage();
    const box = await screen.findByTestId("report-ui-commands");
    expect(box.textContent).toContain("命令时间线（0）");
    expect(within(box).queryAllByTestId("report-cmd-row")).toHaveLength(0);
    expect(box.textContent).toContain("这次运行没有留下命令行");
  });

  it("report-cmd-message：回执逐字=detail.message；HTTP 步带同样的 message 也不给回执位（hideHttp 分流）", async () => {
    mockBackend(UI_REPORT, { case: UI_DETAIL });
    renderPage();
    const msg = await screen.findByTestId("report-cmd-message");
    expect(msg.textContent).toBe("命令 2/3 失败：点击超时");
    cleanup();
    // 对照组：kind=http_direct 的步即便带 message，右栏也只出别的（回执是 UI 步的话）
    mockBackend(REPORT, {
      post: { ...STEP_DETAIL,
        detail: { ...STEP_DETAIL.detail, message: "HTTP 步不该说出口的回执" } },
    });
    renderPage();
    await screen.findByTestId("report-detail-error");
    expect(screen.queryByTestId("report-cmd-message")).toBeNull();
  });

  it("report-ui-vars：快照标题计数=键数，每个 ${键} 跟自己的值成对；空快照明说没存过", async () => {
    mockBackend(UI_REPORT, { case: UI_DETAIL });
    renderPage();
    const box = await screen.findByTestId("report-ui-vars");
    expect(box.textContent).toContain("变量快照（2）");
    // 键值成对钉在同一行文本里：${token} 挂了 uid 的值（tk-9/7 互换）当场红
    const lineToken = box.textContent!.match(/\$\{token\}\s*=\s*\S+/)?.[0] ?? "";
    expect(lineToken).toContain("${token} = tk-9");
    expect(box.textContent).toContain("${uid} = 7");
    cleanup();

    mockBackend(UI_REPORT, { case: UI_DETAIL_NOVARS });
    renderPage();
    const empty = await screen.findByTestId("report-ui-vars");
    expect(empty.textContent).toContain("变量快照（0）");
    expect(empty.textContent).toContain("（没有存过变量）");
    expect(empty.textContent).not.toContain("${token}");
  });

  // 未选中任何步时的引导句：UI 运行结构性没有 HTTP 请求/响应（hideHttp 分流），
  // 对 ui_case 报说「看请求 / 响应」就是承诺本页永远给不出的两样东西。
  // 用全 pass 的 UI 报告绕过「自动选中第一个失败步」，让右栏停在未选中态。
  it("未选中态的引导句按主体分句：ui_case 不再承诺「请求 / 响应」，HTTP 报原句不动", async () => {
    mockBackend({
      ...UI_REPORT,
      status: "passed",
      steps: [{ ...UI_REPORT.steps[0], status: "pass" }],
    } as unknown as ReportDetail);
    renderPage();
    const box = await screen.findByTestId("report-step-detail");
    expect(box.textContent).toContain("UI 运行不产生 HTTP 请求与响应");
    expect(box.textContent).not.toContain("看请求 / 响应");
    cleanup();

    mockBackend({
      ...REPORT,
      status: "passed",
      steps: REPORT.steps.map((s) => ({ ...s, status: "pass" })),
    } as unknown as ReportDetail);
    renderPage();
    const http = await screen.findByTestId("report-step-detail");
    expect(http.textContent).toContain("看请求 / 响应 / 断言 / 日志");
    expect(http.textContent).not.toContain("UI 运行不产生");
  });
});

// ADB 报告走同一套右栏分流（D154）：adb_case 的 detail 与 ui_case 同形
// （handlers.py h_adb_case / adb_test/debug_services.py 都落 commands + vars + assertions），
// 但判据原先只认 ui_case，后果三条都在这一块钉：①回执与时间线上不了屏 ②反而摆两个
// 永远空的 JSON 编辑器 ③引导句与画布提示替 ADB 报承诺 HTTP 请求/响应。
// 每条 adb 断言都配一条**反方向**（UI/HTTP 报必须保持原样），否则「一律渲染」也过。
describe("ADB 报告的右栏分流（D154：回执上屏、空编辑器消失、话不承诺 HTTP）", () => {
  const ADB_REPORT = {
    ...REPORT,
    subject_type: "adb_case",
    steps: [
      { step_key: "case", kind: "adb_case", status: "fail", parent_step_key: null,
        subject_name: "登录案", elapsed_ms: 900, attempts: 1, row_no: 0,
        pass_rows: null, total_rows: null },
      { step_key: "d2", kind: "click_by_text", status: "fail", parent_step_key: "case",
        subject_name: "登录案", elapsed_ms: 3000, attempts: 1, row_no: 0,
        pass_rows: null, total_rows: null },
    ],
    summary_graph: { version: 1, nodes: [{ key: "case", kind: "adb_case", name: "ADB 登录案",
      config: {}, children: [], result: { status: "fail" } }] },
  } as unknown as ReportDetail;

  const ADB_DETAIL = {
    step_key: "case", kind: "adb_case", status: "fail", row_no: 0, parent_step_key: null,
    subject_name: "登录案", elapsed_ms: 900, attempts: 1,
    vars_snapshot: { token: "tk-adb" },
    detail: {
      message: "命令 2/2 失败：没找到控件",
      error: "断言文本失败",
      mode: "dump", device: "emulator-5554",
      commands: [
        { id: "d1", type: "shell", status: "pass", message: "shell 0", elapsed_ms: 40 },
        { id: "d2", type: "click_by_text", status: "fail", message: "没找到控件", elapsed_ms: 3000,
          assertions: [{ type: "assert_text", passed: false, expected: "首页", actual: "" }] },
      ],
    },
  };
  const ADB_CMD_DETAIL = {
    step_key: "d2", kind: "click_by_text", status: "fail", row_no: 0, parent_step_key: "case",
    subject_name: "登录案", elapsed_ms: 3000, attempts: 1, vars_snapshot: {},
    detail: { message: "没找到控件", assertions: [], logs: [] },
  };

  it("汇总节点：回执 / 命令时间线 / 变量快照 / 断言卡一块不少（①）", async () => {
    mockBackend(ADB_REPORT, { case: ADB_DETAIL });
    renderPage();
    // 回执：修复前 hideHttp 为假，这块整块不渲染
    const msg = await screen.findByTestId("report-cmd-message");
    expect(msg.textContent).toBe("命令 2/2 失败：没找到控件");
    const box = await screen.findByTestId("report-ui-commands");
    expect(box.textContent).toContain("命令时间线（2）");
    const rows = within(box).getAllByTestId("report-cmd-row");
    expect(rows).toHaveLength(2);
    // 逐行绑定：d1 的说不出现在 d2 行上（同 UI 腿的尺子）
    const r1 = within(rows[0]);
    expect(r1.getByText("shell 0")).not.toBeNull();
    expect(r1.queryByText("没找到控件")).toBeNull();
    expect((await screen.findByTestId("report-ui-vars")).textContent).toContain("${token} = tk-adb");
    // 断言卡（DebugPanel 原样渲染的 R108 行）：修复前 ADB 拿不到这块，
    // 它掉进的是下面那张通用断言表（mixedScene e2e 原来钉的就是这个错形状）。
    const panel = screen.getByTestId("report-step-detail");
    const cards = within(panel).getAllByTestId("assertion-card");
    expect(cards).toHaveLength(1);
    // C-2：断言卡的 type 出本域中文（本页按 stepData.kind 交命令词表）。assert_text 是
    // 两张命令表**逐字相同**的三个键之一，所以 adb 域这里也叫「断言文本」；
    // 真正会分叉的是 assert_element（见 AdbDebugPanel.test.tsx 那条腿）。
    expect(cards[0].textContent).toContain("断言文本");
    expect(cards[0].textContent).not.toContain("assert_text");
    expect(cards[0].textContent).toContain("首页"); // 该断言自己的「期望」，不是别行的
  });

  it("设备与降级模式当场说出（T6 同一支笔），UI 汇总行不冒充（反方向）", async () => {
    // 这块整块按数据分流（生产侧只有 adb 写 detail.mode/device，见 reportDetail.tsx 渲染处注释），
    // 所以「UI 不冒充」钉的是数据面：UI 的 detail 里没有这两样，徽标行就整块不存在。
    mockBackend(ADB_REPORT, { case: ADB_DETAIL });
    renderPage();
    const tags = await screen.findByTestId("report-adb-device");
    expect(tags.textContent).toContain("设备 emulator-5554");
    expect(tags.textContent).toContain("降级：dump 轮询（慢但判定同一份）");
    cleanup();
    mockBackend(UI_REPORT, { case: UI_DETAIL });
    renderPage();
    await screen.findByTestId("report-ui-commands");
    expect(screen.queryByTestId("report-adb-device")).toBeNull();
  });

  it("设备没连上（mode/device 都是 null）就不摆空徽标行；只有设备无模式时只出设备", async () => {
    // 真实形状：adb_test/debug_services.py 对没跑起来的运行写 "mode": None, "device": None。
    // 上面那条已证「有就出」，这条补「没有就不」——否则「无条件渲染」也只是渲染一个空壳。
    mockBackend(ADB_REPORT, {
      case: { ...ADB_DETAIL, detail: { ...ADB_DETAIL.detail, mode: null, device: null } },
    });
    renderPage();
    await screen.findByTestId("report-ui-commands"); // 右栏已落地，不是还没渲染出来
    expect(screen.queryByTestId("report-adb-device")).toBeNull();
    cleanup();
    mockBackend(ADB_REPORT, {
      case: { ...ADB_DETAIL, detail: { ...ADB_DETAIL.detail, mode: null } },
    });
    renderPage();
    const tags = await screen.findByTestId("report-adb-device");
    expect(tags.textContent).toContain("设备 emulator-5554");
    expect(tags.textContent).not.toContain("降级");
  });

  it("ADB 步零个空 JSON 编辑器，HTTP 步照常两个（② + 正对照）", async () => {
    mockBackend(ADB_REPORT, { case: ADB_DETAIL });
    renderPage();
    await screen.findByTestId("report-ui-commands"); // 等右栏落地再数
    // 修复前是 2 个：请求={} 与 响应=null 的假编辑器（纪律 1 禁止的形状）
    expect(screen.queryAllByTestId("mock-monaco")).toHaveLength(0);
    cleanup();
    mockBackend(REPORT);
    renderPage();
    await screen.findByTestId("report-detail-error");
    expect(screen.queryAllByTestId("mock-monaco")).toHaveLength(2);
  });

  it("未选中态引导句对 adb 也不承诺「请求 / 响应」，场景报原句不动（③ + 正对照）", async () => {
    mockBackend({
      ...ADB_REPORT, status: "passed",
      steps: ADB_REPORT.steps.map((s) => ({ ...s, status: "pass" })),
    } as unknown as ReportDetail, { case: { ...ADB_DETAIL, status: "pass" } });
    renderPage();
    const box = await screen.findByTestId("report-step-detail");
    expect(box.textContent).toContain("ADB 运行不产生 HTTP 请求与响应");
    expect(box.textContent).not.toContain("看请求 / 响应");
    cleanup();
    mockBackend({ ...REPORT, status: "passed",
      steps: REPORT.steps.map((s) => ({ ...s, status: "pass" })) } as unknown as ReportDetail);
    renderPage();
    const http = await screen.findByTestId("report-step-detail");
    expect(http.textContent).toContain("看请求 / 响应 / 断言 / 日志");
    expect(http.textContent).not.toContain("ADB 运行不产生");
  });

  it("画布提示按主体措辞：adb 说 ADB 用例、ui 仍说 UI 用例（④ 两支各自钉）", async () => {
    mockBackend(ADB_REPORT, { case: ADB_DETAIL });
    renderPage();
    const note = await screen.findByTestId("report-ui-note");
    expect(note.textContent).toContain("1 条 ADB 用例");
    expect(note.textContent).not.toContain("1 条 UI 用例");
    cleanup();
    mockBackend(UI_REPORT, { case: UI_DETAIL });
    renderPage();
    const uiNote = await screen.findByTestId("report-ui-note");
    expect(uiNote.textContent).toContain("1 条 UI 用例");
  });

  it("命令行钮 disabled 且指引说清选哪个节点（409 那堵墙），汇总节点仍可点（UI 同口径）", async () => {
    mockBackend(ADB_REPORT, { case: ADB_DETAIL, d2: ADB_CMD_DETAIL });
    renderPage();
    // 自动选中的是失败的汇总行 → 钮可点（能力口径没被本修动坏）
    await screen.findByTestId("report-cmd-message");
    const btn = screen.getByTestId("report-rerun");
    await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
    // 点到命令行（parent=adb_case）：钮留在原地震 disabled，Tooltip 说出该选「用例」节点
    fireEvent.click(screen.getAllByTestId("report-step-row").find((r) => r.getAttribute("data-key") === "d2")!);
    await waitFor(() => expect((screen.getByTestId("report-rerun") as HTMLButtonElement).disabled).toBe(true));
  });

  // D1053：ADB 汇总行与命令行都没有 HTTP 真数据 → 页签整组不出（含正对照，防「一律隐藏」）
  it("D1053 汇总行与命令行都不渲染 report-step-tabs", async () => {
    mockBackend(ADB_REPORT, { case: ADB_DETAIL, d2: ADB_CMD_DETAIL });
    renderPage();
    await screen.findByTestId("report-cmd-message");
    expect(screen.queryByTestId("report-step-tabs")).toBeNull();
    fireEvent.click(screen.getAllByTestId("report-step-row").find((r) => r.getAttribute("data-key") === "d2")!);
    await waitFor(() => expect((screen.getByTestId("report-rerun") as HTMLButtonElement).disabled).toBe(true));
    expect(screen.queryByTestId("report-step-tabs")).toBeNull();
    cleanup();
    mockBackend(REPORT);
    renderPage();
    await screen.findByTestId("report-step-tabs");
  });
});

// HTTP 断言表（report-assert-mark）与日志区（report-detail-logs）：
// 逐行 within 绑定（上一轮实测过「断言全绿但标记挂在别的行」的假绿）。
describe("HTTP 步断言标记与日志（report-assert-mark / report-detail-logs 行级绑定）", () => {
  const ASSERT_STEP = {
    ...STEP_DETAIL,
    detail: {
      ...STEP_DETAIL.detail,
      logs: ["step post start", "断言 status：期望 200，实际 500"],
      assertions: [
        { type: "status", passed: true, expected: 200, actual: 200 },
        { type: "json_path", passed: false, expected: "OK", actual: "FAIL" },
      ],
    },
  };
  const LOGIN_STEP = {
    ...STEP_DETAIL, step_key: "login", status: "pass",
    detail: { request: {}, response: null, assertions: [], logs: ["login ok"], error: null },
  };

  function assertRow(term: string) {
    const row = screen.getAllByTestId("report-assert-row")
      .find((r) => (r.textContent ?? "").includes(term))!;
    return within(row);
  }

  it("两行断言各挂各的 ✓/✗：绿勾只出现在 passed:true 的那行，预期/实际也不串台", async () => {
    mockBackend(REPORT, { post: ASSERT_STEP, login: LOGIN_STEP });
    renderPage();
    // 两行一起等（findAll：findBy 对「恰好两行」的期望本身就该红）
    await screen.findAllByTestId("report-assert-row");
    const rows = screen.getAllByTestId("report-assert-row");
    expect(rows).toHaveLength(2);
    const passRow = assertRow("status");
    expect(passRow.getByTestId("report-assert-mark").textContent).toBe("✓");
    // 预期/实际都渲染 JSON.stringify(200)="200"：两格都在本行、一格都不越到下行
    expect(passRow.getAllByText("200")).toHaveLength(2);
    expect(passRow.queryByText("\"OK\"")).toBeNull();
    const failRow = assertRow("json_path");
    expect(failRow.getByTestId("report-assert-mark").textContent).toBe("✗");
    expect(failRow.getByText("\"OK\"")).not.toBeNull(); // JSON.stringify 逐字
    expect(failRow.getByText("\"FAIL\"")).not.toBeNull();
    expect(failRow.queryByText("200")).toBeNull();
  });

  it("日志按步骤绑定：post 两行逐字 join，换选 login 只留 login 自己的日志", async () => {
    mockBackend(REPORT, { post: ASSERT_STEP, login: LOGIN_STEP });
    renderPage();
    const logs = await screen.findByTestId("report-detail-logs");
    expect(logs.textContent).toBe("step post start\n断言 status：期望 200，实际 500");
    fireEvent.click(screen.getAllByTestId("report-step-row")
      .find((r) => r.getAttribute("data-key") === "login")!);
    await waitFor(() =>
      expect(screen.getByTestId("report-detail-logs").textContent).toBe("login ok"));
    // 上一步的日志不许残留在换选后的右栏
    expect(screen.getByTestId("report-detail-logs").textContent).not.toContain("step post start");
  });

  it("对照：logs 为空 → 日志区整块不存在（成功壳不摆空 pre）", async () => {
    mockBackend(); // STEP_DETAIL.logs = []
    renderPage();
    await screen.findByTestId("report-detail-error");
    expect(screen.queryByTestId("report-detail-logs")).toBeNull();
  });
});

// ── 差集补测：前端 fixture ↔ 后端 *Out 的「有值侧」────────────────────────
// 后端 Out 里这些字段是真填的（report_services.py:282-294 / 步骤详情端点），生产渲染
// 代码也在，但本文件 fixture 一律写 null，于是那条有值分支在门禁里从没执行过。
// 每条都在自己的 it() 里用 mockBackend 传新载荷：默认 REPORT 一字不动，零污染既有测试。
describe("reportDetail 有值分支（fixture ↔ 后端 Out 差集）", () => {
  it("开始/结束有值：UTC 串按 Asia/Shanghai +8 换算，钉完整时刻而不是「不是 —」", async () => {
    // ⚠ 更正此前这句「后端 iso_dt 落库带 +00:00（execution/timefmt.py:293-294）」——**两处都错**：
    //   ① 那个行号根本不存在（timefmt.py 只有 18 行）；② iso_dt 就是 `dt.isoformat()`
    //     （execution/timefmt.py `def iso_dt`），而 started_at 是**朴素** DateTime（models.py
    //     列定义无 timezone=True，写入侧 `datetime.now(UTC).replace(tzinfo=None)`）
    //     → **线上串不带任何偏移**。原 fixture 手写 `+00:00` 恰好把这点遮住，而这个
    //     describe 的标题正是「fixture ↔ 后端 Out 差集」——它该抓的没抓。
    // 现在喂真形状（裸串）。显示仍 +8：parseUtc 对无偏移串补 `Z`（timefmt.ts），
    // 所以期望串不变 —— 变的是「我们声称后端发的是什么」。
    // 钉含年月日时分秒的完整串：换算错 8 小时或退化成裸截断，这一条当场红。
    mockBackend({ ...REPORT,
      started_at: "2026-11-15T03:24:05", finished_at: "2026-11-15T03:26:07" });
    renderPage();
    await screen.findByTestId("report-overview");
    // 标签↔值同行绑定：从「开始」label 拿到所在 Descriptions cell，期望串必须长在同一个 cell 里
    const pairs = [["开始时间", "2026-11-15 11:24:05"], ["结束时间", "2026-11-15 11:26:07"]] as const;
    for (const [label, expected] of pairs) {
      const cell = screen.getByText(label).closest(".ant-descriptions-item") as HTMLElement;
      expect(within(cell).getByText(expected)).not.toBeNull();
      expect(cell.textContent).not.toContain("—"); // 空值壳不许和有值壳同屏
    }
  });

  it("env_name 有值：概要标题出环境 Tag，Pilot 草稿带上「环境：…」行", async () => {
    mockBackend({ ...REPORT, env_name: "prod-hz" });
    renderPage();
    const overview = await screen.findByTestId("report-overview");
    // reportDetail.tsx:460 的 {report.env_name && <Tag>}：Tag 就长在概览卡标题里
    expect(within(overview).getByText("prod-hz")).not.toBeNull();
    // :405 的草稿行同字段同源：点了「让 Pilot 总结」，悬浮窗里那份草稿必须带环境
    fireEvent.click(screen.getByTestId("report-ask-pilot"));
    expect(await seededDraft()).toContain("环境：prod-hz");
  });

  it("数据集步行数徽标：3/10 上树；pass_rows=null 走 ?? 0 出 0/10；total_rows=0 整段不出现", async () => {
    const mk = (key: string, pass: number | null, total: number) => ({
      step_key: key, kind: "http_direct", status: "pass", parent_step_key: null,
      subject_name: null, elapsed_ms: 10, attempts: 1, row_no: 0,
      pass_rows: pass, total_rows: total,
    });
    mockBackend({ ...REPORT, steps: [
      ...REPORT.steps,
      mk("ds-full", 3, 10), mk("ds-null", null, 10), mk("ds-zero", null, 0),
    ] } as unknown as ReportDetail);
    renderPage();
    await screen.findByTestId("report-overview");
    const rowOf = (key: string) => within(screen.getAllByTestId("report-step-row")
      .find((r) => r.getAttribute("data-key") === key)!);
    // reportDetail.tsx:131-134：徽标就在该步行内（within 绑定，不许挂到别的行）
    expect(rowOf("ds-full").getByText("3/10")).not.toBeNull();
    // ?? 0 那一支必须钉住：没回 pass_rows 也要读成 0/10，否则 ?? 0 是死代码
    expect(rowOf("ds-null").getByText("0/10")).not.toBeNull();
    // > 0 守卫：total_rows=0 时整段不渲染（步名/键里都没有「/」，出现即假徽标）
    expect(rowOf("ds-zero").queryByText("0/0")).toBeNull();
    expect(rowOf("ds-zero").queryByText(/\d+\//)).toBeNull();
  });

  it("attempts>1：步骤详情回 attempts=3 → 右栏出现「尝试 3 次」（attempts:1 侧由既有各条守着）", async () => {
    mockBackend(REPORT, { post: { ...STEP_DETAIL, attempts: 3 } });
    renderPage();
    // 等**内容**而不是等壳：`report-step-detail`（reportDetail.tsx:548）是常驻 div，详情请求在
    // 飞的时候它是空的——findByTestId 只保证壳在，满载全量 ⑥ 下同步 getByText 读到空壳即红
    // （2026-11-18 实测：单跑 37/37 绿，全量 1346 里这条红）。
    const box = await screen.findByText("尝试 3 次");
    expect(within(screen.getByTestId("report-step-detail")).getByText("尝试 3 次")).not.toBeNull();
    expect(box.textContent).toBe("尝试 3 次");
  });

  it("子步归组缩进：parent_step_key=login 的行 paddingLeft 22px（8+14）、紧跟父步之后，顶层仍是 8px", async () => {
    mockBackend({ ...REPORT, steps: [...REPORT.steps, {
      step_key: "login.c1", kind: "http_direct", status: "pass", parent_step_key: "login",
      subject_name: null, elapsed_ms: 50, attempts: 1, row_no: 0,
      pass_rows: null, total_rows: null,
    }] } as unknown as ReportDetail);
    renderPage();
    await screen.findByTestId("report-overview");
    const rows = screen.getAllByTestId("report-step-row");
    // login 不在 summary_graph 节点里 → orderKeysByHints 保持后端原序排在 post 之后；
    // rec() 把子步紧排在父步的下一行（depth+1）——这是观察到的实际序，语义=执行序
    expect(rows.map((r) => r.getAttribute("data-key"))).toEqual(["post", "login", "login.c1"]);
    const rowOf = (key: string) => rows.find((r) => r.getAttribute("data-key") === key)!;
    // reportDetail.tsx:120 的 padding: 4px 8px 4px (8 + depth*14)px
    expect(rowOf("post").style.paddingLeft).toBe("8px");
    expect(rowOf("login.c1").style.paddingLeft).toBe("22px");
    // 子步 status=pass：不许抢走「自动选中第一个 fail 步」（post 仍是右栏第一眼对象）。
    // 等内容不等内容壳（同上一条的理由）：右栏的 step_key 标题就是「选中的是哪一步」的证据。
    await waitFor(() => expect(screen.getByTestId("report-step-detail").textContent).toContain("post"));
  });
});

// ── D142：单步详情的「取不到」分四种来路，不再一律喊「暂时…点重试」 ──
// 病根：后端这个调用点上有两条 404（明细行缺 / 报告本体没了）和一个 403，
// 全被同一个 catch 抹成「暂时取不到…点重试再看」。而 `report_services.py:250` 明写
// runner 可能只落展开行不落 base 行——列表页 :250-254 会归并出状态、明细端点
// :322-331 却要求精确匹配 (step_key,row_no) ⇒ 这一步**永远**读不到，重试一万次也是同一句话。
// 「重试」这个动作本身就是话：递给人按了不变的重试，等于把死路包装成希望（§13 纪律 1）。
describe("reportDetail 单步详情的四种「取不到」（D142）", () => {
  /** 错误信封桩：只让 steps 端点回错误，报告本体照常 200（页面还在，才分得清是谁没了）。 */
  function mockStepErr(status: number, code: string, details: unknown): void {
    calls.length = 0;
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/reports/r1/steps?")) {
        return { ok: false, status, json: async () => ({ code, message: "后端原话", details }) } as unknown as Response;
      }
      if (url.startsWith("/api/v1/reports/r1?")) {
        return { ok: true, status: 200, json: async () => REPORT } as unknown as Response;
      }
      throw new Error("未 mock 的请求: GET " + url);
    }) as unknown as typeof fetch;
  }
  const box = async () => screen.findByTestId("report-step-error");

  it("404 带 details.step_key（只有展开行没有 base 行）：说「本来就没有」，且**不给重试钮**", async () => {
    mockStepErr(404, "not_found", { run_id: "r1", step_key: "post", row_no: 0 });
    renderPage();
    const el = await box();
    expect(el.textContent).toContain("明细行本来就没有");
    expect(el.getAttribute("data-failure")).toBe("gone");
    // 这三句都是「暂时」口径的残留：留在屏上就等于还在承诺「再试一次会不同」
    expect(el.textContent).not.toContain("暂时");
    expect(el.textContent).not.toContain("网络抖动");
    expect(el.textContent).not.toContain("点重试");
    expect(screen.queryByTestId("report-step-retry")).toBeNull();
    // 出路得给一句真话：状态在左栏那一行上，这句话本页兑现得了
    expect(el.textContent).toContain("看左栏那一行");
    // 选中态不丢（这条是旧契约的一部分，别在改文案时顺手改掉）
    expect(el.textContent).toContain("post");
  });

  it("404 只带 run_id（报告本体被回收）：说的是报告没了，不许赖给这一步", async () => {
    mockStepErr(404, "not_found", { run_id: "r1" });
    renderPage();
    const el = await box();
    expect(el.getAttribute("data-failure")).toBe("run_gone");
    expect(el.textContent).toContain("这份报告已经不在了");
    // 同一步的 404 与这一步的 404 必须是两句话：把「报告没了」说成「这步没落库」
    // 会让人去查 runner，而该查的是回收站
    expect(el.textContent).not.toContain("明细行本来就没有");
    expect(el.textContent).not.toContain("暂时");
    expect(screen.queryByTestId("report-step-retry")).toBeNull();
  });

  it("410 与 404 同判（Gone 也是后端当面说「不在」）：不许因为码位不同就归给「暂时」", async () => {
    mockStepErr(410, "not_found", { run_id: "r1", step_key: "post", row_no: 0 });
    renderPage();
    const el = await box();
    expect(el.getAttribute("data-failure")).toBe("gone");
    expect(el.textContent).toContain("明细行本来就没有");
    expect(screen.queryByTestId("report-step-retry")).toBeNull();
  });

  it("403：说「读不了了」并**保留**重试——权限是可能被补回来的，那才是重试该出现的场合", async () => {
    mockStepErr(403, "insufficient_permission", { perm: "api:run:read" });
    renderPage();
    const el = await box();
    expect(el.getAttribute("data-failure")).toBe("denied");
    expect(el.textContent).toContain("读不了了");
    expect(el.textContent).not.toContain("暂时取不到");
    expect(el.textContent).not.toContain("网络抖动");
    expect(screen.getByTestId("report-step-retry")).not.toBeNull();
  });

  it("500 仍是「暂时取不到…点重试再看」：分句不许把唯一该喊暂时的腿改松（正对照）", async () => {
    mockStepErr(500, "internal_error", null);
    renderPage();
    const el = await box();
    expect(el.getAttribute("data-failure")).toBe("transient");
    expect(el.textContent).toContain("暂时取不到");
    expect(el.textContent).toContain("点重试再看");
    expect(screen.getByTestId("report-step-retry")).not.toBeNull();
    // 反面对手：故障不许被说成数据本来就没有（那会让人去回收站捞一条好端端的报告）
    expect(el.textContent).not.toContain("本来就没有");
    expect(el.textContent).not.toContain("读不了了");
  });

  it("断网（fetch 直接抛，没有状态码可依）按 transient：无情报就不下结论", async () => {
    calls.length = 0;
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/reports/r1/steps?")) throw new TypeError("Failed to fetch");
      return { ok: true, status: 200, json: async () => REPORT } as unknown as Response;
    }) as unknown as typeof fetch;
    renderPage();
    const el = await box();
    expect(el.getAttribute("data-failure")).toBe("transient");
    expect(el.textContent).toContain("暂时取不到");
    expect(screen.getByTestId("report-step-retry")).not.toBeNull();
  });

  it("重试钮真的重发请求，且故障转好后同一步出真详情（重试不许是个空钮）", async () => {
    let fail = true;
    calls.length = 0;
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push({ url, method: "GET", body: undefined }); // 不 push 的话下面那个计数永远是 0，断言就成了必然红（或换个写法就必然绿）
      if (url.includes("/reports/r1/steps?")) {
        if (fail) return { ok: false, status: 500, json: async () => ({ code: "internal_error", message: "错" }) } as unknown as Response;
        return { ok: true, status: 200, json: async () => STEP_DETAIL } as unknown as Response;
      }
      return { ok: true, status: 200, json: async () => REPORT } as unknown as Response;
    }) as unknown as typeof fetch;
    renderPage();
    await box();
    const before = calls.filter((c) => c.url.includes("/steps?")).length;
    fail = false;
    fireEvent.click(screen.getByTestId("report-step-retry"));
    await waitFor(() => expect(calls.filter((c) => c.url.includes("/steps?")).length).toBe(before + 1));
    await waitFor(() => expect(screen.queryByTestId("report-step-error")).toBeNull());
    // 出的是**真详情**而不是壳：STEP_DETAIL 里的报错原文只可能来自那次成功的响应
    await waitFor(() => expect(screen.getByTestId("report-detail-error").textContent)
      .toContain("断言失败：期望 200，实际 500"));
  });
});

// ── D138：「步骤」统计行的计数尺子必须与 stats 同源 ──
// stats 的 pass/fail/skip/error 按主体类型是两把尺：场景按顶层节点计
// （scenario/engine/runner.py:506-510 汇总 top 节点，total=len(top)）；UI/ADB 用例按
// 命令计（ui_test / adb_test 的 debug_services：for r in result.commands 逐命令累计，
// total=len(commands)）。后端不许动（stats.total 是通过率分母），所以标签跟着尺子走：
// 用例类报写「N 命令」，「N 顶层」只属于按节点计的报。断言一律圈在 report-stats-row
// 里——「顶层」一词在画布提示与缩进测试的语境里合法存在，整页 contains 会误伤。
describe("「步骤」统计行的计量尺子（D138：节点尺 vs 命令尺不许混在同一行）", () => {
  // UI 报的真实现场形状：1 个顶层节点、stats 按命令计（total=3，败 1）——
  // 修复前这一行是「1 顶层 过 1 败 1」，节点尺和命令尺并排（缺陷复现）。
  const UI_STATS_REPORT = {
    ...UI_REPORT,
    stats: { total: 3, pass: 1, fail: 1, skip: 0, error: 1 },
  } as unknown as ReportDetail;
  // ADB 报同形（D154 已确立 adb_case 与 ui_case 的 stats 同尺：adb_test/debug_services.py:547
  // total=len(result.commands)），措辞必须同一条腿，不能只修 UI。
  const ADB_STATS_REPORT = {
    ...REPORT,
    subject_type: "adb_case",
    steps: [{ step_key: "case", kind: "adb_case", status: "fail", parent_step_key: null,
      subject_name: "登录案", elapsed_ms: 900, attempts: 1, row_no: 0,
      pass_rows: null, total_rows: null }],
    stats: { total: 2, pass: 1, fail: 1, skip: 0, error: 0 },
    summary_graph: { version: 1, nodes: [{ key: "case", kind: "adb_case", name: "ADB 登录案",
      config: {}, children: [], result: { status: "fail" } }] },
  } as unknown as ReportDetail;

  async function statsRow(report: ReportDetail) {
    mockBackend(report);
    renderPage();
    await screen.findByTestId("report-overview");
    return screen.getByTestId("report-stats-row");
  }

  it("场景报（按顶层节点计）：行首仍是「2 顶层」，一个「命令」都不许出现", async () => {
    const row = await statsRow(REPORT); // 2 个顶层步 + stats {total:2,pass:1,fail:1}
    expect(within(row).getByText("2 顶层")).not.toBeNull();
    expect(within(row).getByText("过 1")).not.toBeNull();
    expect(within(row).getByText("败 1")).not.toBeNull();
    expect(row.textContent).not.toContain("命令");
  });

  it("UI 用例报（按命令计）：行首是「3 命令」（=stats.total），「顶层」不许上这行", async () => {
    const row = await statsRow(UI_STATS_REPORT);
    // 3 = stats.total（命令数），不是 steps 里的顶层节点数 1——取错源这一条即红
    expect(within(row).getByText("3 命令")).not.toBeNull();
    expect(within(row).getByText("过 1")).not.toBeNull();
    expect(within(row).getByText("错 1")).not.toBeNull();
    expect(row.textContent).not.toContain("顶层");
  });

  it("ADB 用例报同尺（D154 口径）：行首「2 命令」，「顶层」不许上这行", async () => {
    const row = await statsRow(ADB_STATS_REPORT);
    expect(within(row).getByText("2 命令")).not.toBeNull();
    expect(within(row).getByText("败 1")).not.toBeNull();
    expect(row.textContent).not.toContain("顶层");
  });

  it("两把尺不许反向串门：场景报拿不到「命令」措辞、用例报拿不到「顶层」措辞（交叉对照）", async () => {
    const scen = await statsRow(REPORT);
    expect(within(scen).queryByText(/命令/)).toBeNull();
    cleanup();
    const ui = await statsRow(UI_STATS_REPORT);
    expect(within(ui).queryByText(/顶层/)).toBeNull();
  });
});

describe("概览状态徽标的词表外 status（R112：不回落友好标签）", () => {
  it("后端从没发过的 status 渲染原文；同屏词表内步骤照常画友好标签（正对照）", async () => {
    // reportDetail.tsx:406 的 `STATUSES[report.status] ?? …`（现为 vocabMeta(STATUSES, …)）
    // 此前**没人钉过**：把兜底改成 `?? STATUSES.failed`（未知一律画「断言失败」），
    // 本文件其余各例照全绿。形状同 planReportDetail.test.tsx ⑥b（LINK_RESULTS 侧的实测洞）。
    // "blocked" 不在 STATUSES 六态里。REPORT 本体一字不动，只在载荷上换 status。
    mockBackend({ ...REPORT, status: "blocked" } as unknown as ReportDetail);
    renderPage();
    await screen.findByTestId("report-overview");
    const badge = screen.getByTestId("report-overview-status");
    expect(badge.textContent).toBe("blocked"); // 生码原样上屏
    // 负断言 scope 在徽标本身：同屏步骤树里 post 步合法画着「断言失败」，
    // 整页 not.toContain 会被它误红；整页 contains 也会喂错对象（通过率列 6b 同款教训）。
    expect(badge.textContent).not.toContain("断言失败"); // 绝不回落成认识的话
    // 正对照：同一屏的步骤树行走 STEP_STATUSES，词表内值照常画友好标签——
    // 兜底只发生在「查不到」那一条腿上，不是整页退化成了原文。
    const rows = screen.getAllByTestId("report-step-row");
    const rowOf = (k: string) => within(rows.find((n) => n.getAttribute("data-key") === k)!);
    expect(rowOf("login").getByText("通过")).not.toBeNull(); // pass → 通过
    expect(rowOf("post").getByText("断言失败")).not.toBeNull(); // fail → 断言失败
  });
});

// ── L-1：概览卡标题里的对象名 = 回对象详情的去处 ────────────────────────────────
// 钉三件容易说谎的事：
// ① 画链接的前提是「有真详情路由」+「这一类有读位」+「人真有这一位」三者齐；少任何一条
//    都退成纯文本，**不是置灰**（无权限的入口不渲染是全站口径）。
// ② href 必须带 `#`：路由是 createHashRouter（app.tsx:4），少了它浏览器会去请求一个
//    服务端根本没有的绝对路径 = 整页重载 + 404。
// ③ 权限按**对象类型**取位（shared/subjectRoute.ts 的 subjectReadPerm 与路由表同表登记），
//    不是拿报告自己的读位蒙 —— 一个人完全可能读得动报告却读不动那条用例。
describe("L-1 概览卡对象名链接", () => {
  const WITH_ID = { ...REPORT, subject_id: "s9" } as unknown as ReportDetail;

  it("scenario + scenario:read：画链接，href 是 #/scene/<id>", async () => {
    mockBackend(WITH_ID);
    renderPage();
    await screen.findByTestId("report-overview");
    const link = screen.getByTestId("report-subject-link");
    expect(link.getAttribute("href")).toBe("#/scene/s9");
    expect(link.getAttribute("href")).not.toBe("/scene/s9");
    expect(link.textContent).toBe("下单链路");
  });

  // 它在拦什么谎：拿「报告能读」当「对象能读」——点了必吃 403 的链接是假门。
  it("读得动报告、读不动场景：整条链不渲染，对象名仍是纯文本", async () => {
    useAuth.setState({ project: { ...PROJECT, my_role: "CUSTOM", my_perms: ["api:run:read"] } });
    mockBackend(WITH_ID);
    renderPage();
    await screen.findByTestId("report-overview");
    expect(screen.queryByTestId("report-subject-link")).toBeNull();
    // 名字本身还在 —— 不渲染入口不等于藏掉数据。
    expect(screen.getByTestId("report-overview").textContent).toContain("下单链路");
  });

  // 它在拦什么谎：给没有详情路由的类型编一个 href（api_case 的深链参数不存在，
  // 依据写在 shared/subjectRoute.ts 的 ROUTE_BY_SUBJECT 上方）——白点一下再吃 404。
  it("api_case 没有详情路由：即使权限齐也不画链接", async () => {
    mockBackend({ ...WITH_ID, subject_type: "api_case" } as unknown as ReportDetail);
    renderPage();
    await screen.findByTestId("report-overview");
    expect(screen.queryByTestId("report-subject-link")).toBeNull();
  });

  // 它在拦什么谎：老报告没有 subject_id（这一格是 L-1 才进 ReportGetOut 的），
  // 前端拿空串拼出一个 `/scene/` —— 落点是列表页却写着对象的形状。
  it("老载荷没有 subject_id：不编一个 id 出来链", async () => {
    mockBackend(REPORT); // fixture 本就不带 subject_id
    renderPage();
    await screen.findByTestId("report-overview");
    expect(screen.queryByTestId("report-subject-link")).toBeNull();
  });
});

// ══════════════ D682 ③：失败步骤的「提缺陷」入口 ══════════════
//
// 这一组钉的是**造草稿并交出去**的那一半（草稿怎么拼、截断额度、三态读法在
// shared/defectDraft.test.ts 逐字钉；缺陷页怎么消费、指针怎么进 POST body 在
// defects.test.tsx 钉）。这里只管四件事：
// ① 权限位缺位时那颗钮**不在 DOM**（不是禁用）——口径同本页的重跑钮；
// ② 点了以后真跳去缺陷页，并带上 ?draft=<run_id>（只验 sessionStorage 写了等于没验跳转）；
// ③ 草稿里的指针与步骤名与**屏幕上那一行**同源（row_no 逐字带、名字取左树那个名字）；
// ④ 「明细取不到」不挡提缺陷，但草稿要自己声明这一块是空的（不许画假空）。
// 可达性判据本身（哪些状态可点、为什么要等明细）在 reportDetailState.test.ts 钉成表。
describe("reportDetail 失败步骤「提缺陷」（D682 ③）", () => {
  /** 让 steps 端点回错误而报告本体照常 200（同 D142 那组的桩形）。flaky 那一发也答掉：
   *  本文件顶部的 fetch 桩对未登记路径直接 throw，页面上多一条未处理的 rejection 会脏腿。 */
  function mockStepErr(status: number, code: string, details: unknown): void {
    calls.length = 0;
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/reports/r1/steps?")) {
        return { ok: false, status, json: async () => ({ code, message: "后端原话", details }) } as unknown as Response;
      }
      if (url.startsWith("/api/v1/reports/r1?")) {
        return { ok: true, status: 200, json: async () => REPORT } as unknown as Response;
      }
      if (url.startsWith("/api/v1/runs/r1/flaky?")) {
        return { ok: false, status: 404,
          json: async () => ({ code: "not_found", message: "运行不存在" }) } as unknown as Response;
      }
      throw new Error("未 mock 的请求: GET " + url);
    }) as unknown as typeof fetch;
  }

  /** 自动选中失败步 post 后，点「提缺陷」并返回落进 sessionStorage 的那份草稿。 */
  async function clickAndReadDraft(): Promise<Record<string, unknown>> {
    const btn = await screen.findByTestId("report-step-file-defect");
    await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(btn);
    const raw = sessionStorage.getItem(defectDraftKey("r1"));
    expect(raw).not.toBeNull();
    return JSON.parse(raw as string) as Record<string, unknown>;
  }

  it("缺 defect:defect:create（READONLY 的 *:read）：钮压根不在 DOM，卡头只剩标题", async () => {
    useAuth.setState({ project: READONLY_PROJECT });
    mockBackend();
    renderPage();
    await screen.findByTestId("report-overview");
    expect(screen.queryByTestId("report-step-file-defect")).toBeNull();
    // 「步骤详情」这块本身不动：少的是写入口，不是把读的面板也收走
    expect(screen.getByText("步骤详情")).not.toBeNull();
    expect(screen.queryByText("提缺陷")).toBeNull();
  });

  it("给一条不含缺陷位的显式 my_perms：照样不在 DOM（跟位走，不跟 role 字符串走）", async () => {
    useAuth.setState({ project: { ...PROJECT, my_role: "MEMBER",
      my_perms: ["*", "-defect:*"] } });
    mockBackend();
    renderPage();
    await screen.findByTestId("report-overview");
    expect(screen.queryByTestId("report-step-file-defect")).toBeNull();
  });

  it("PROJECT_ADMIN（*）：选中失败步 → 钮可点 → 跳缺陷页并带 ?draft=r1", async () => {
    mockBackend();
    renderPage();
    await clickAndReadDraft();
    await waitFor(() => expect(defectsLandSearch).toBe("?draft=r1"));
  });

  it("草稿带的是指针三列 + 与左树同源的步骤名 + 屏幕上的那句报错", async () => {
    mockBackend();
    renderPage();
    const d = await clickAndReadDraft();
    // row_no 逐字取自选中的那一行。报告页拿到的永远是 0（后端 report_services.py:357-383
    // 把数据集步折成一个节点、合成的汇总行 row_no 恒 0），所以这里不是「未知」而是 0。
    expect(d).toMatchObject({ source_run_id: "r1", source_step_key: "post", source_row_no: 0 });
    // 步骤名 = 左树那一行显示的名字：steps 里 subject_name 是 null，树靠 summary_graph 的
    // 节点 name 显示「下单」。拿 subject_name 直接拼会得到「【某一步 …】」，
    // 屏幕写「下单」而草稿写「某一步」= 同一页两个名字。
    expect(d.title).toBe("【下单 断言失败】 断言失败：期望 200，实际 500");
    expect(d.title).toContain("下单");
    expect(d.title).not.toContain("某一步");
    // 断言差异按屏幕那张表的同一条话术进正文（STEP_DETAIL.detail.error 逐字上屏）
    expect(d.description).toContain("断言失败：期望 200，实际 500");
    expect(d.description).toContain("#/reports/r1");
    // 存进去的是这份草稿本身，不是套了壳的东西（消费端按 DefectDraft 逐字段读）
    expect(Object.keys(d).sort()).toEqual(
      ["description", "source_row_no", "source_run_id", "source_step_key", "title"]);
  });

  it("选中的是通过步：钮禁用，且悬停说清「为什么现在按不动」", async () => {
    mockBackend();
    renderPage();
    const btn = await screen.findByTestId("report-step-file-defect");
    await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getAllByTestId("report-step-row")
      .find((r) => r.getAttribute("data-key") === "login")!);
    await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(true));
    expect(screen.queryByText("提缺陷")).not.toBeNull(); // 不画假门：钮在，只是按不动
    hoverTip(btn.parentElement as Element);
    await waitFor(() => expect(visibleTips()).toContain("选中失败/错误步骤后可提缺陷"));
    // 没有草稿留下：按不动就是什么都没发生，不许先写键再置灰
    expect(sessionStorage.getItem(defectDraftKey("r1"))).toBeNull();
  });

  it("明细 404（这一步本来就没有明细行）：照样可提，草稿自己声明这一格是空的", async () => {
    mockStepErr(404, "not_found", { run_id: "r1", step_key: "post", row_no: 0 });
    renderPage();
    const btn = await screen.findByTestId("report-step-file-defect");
    // 「提缺陷」没有 run 终态门也没有明细门：它记录的是「这一步已经挂在这个 run 上」这个
    // 已经落地的事实，明细只是让草稿更厚（判据与理由写在 reportDetailState.ts）。
    await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(btn);
    await waitFor(() => expect(defectsLandSearch).toBe("?draft=r1"));
    const d = JSON.parse(sessionStorage.getItem(defectDraftKey("r1")) as string) as { description: string };
    // 指针带得出、现场取不到 → 草稿必须自报家门，否则读缺陷的人以为这一步没配断言
    expect(d.description).toContain("步骤明细已过保留期或未取到");
  });

  it("明细 200 但 detail=null（归档步，body 已被保留期抖掉）：同样自报家门", async () => {
    mockBackend(REPORT, {
      post: { ...STEP_DETAIL, detail: null, vars_snapshot: null },
    });
    renderPage();
    const d = await clickAndReadDraft();
    expect(d.description).toContain("步骤明细已过保留期或未取到");
    expect(d.description).toContain("#/reports/r1"); // 出路还在：全文去报告页看
  });

  it("sessionStorage 存不住（隐私模式 setItem 抛）：当场报错，不跳过去撞空白表单", async () => {
    mockBackend();
    renderPage();
    const btn = await screen.findByTestId("report-step-file-defect");
    await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
    const orig = Storage.prototype.setItem;
    try {
      Storage.prototype.setItem = () => { throw new Error("QuotaExceeded"); };
      fireEvent.click(btn);
      await waitFor(() => expect(document.body.textContent).toContain("没能暂存下来"));
    } finally {
      Storage.prototype.setItem = orig;
    }
    expect(defectsLandSearch).toBeNull(); // 没跳：跳过去人就只看见一张空白新建表单
  });

  it("重跑与提缺陷各走各的门：给缺陷位不给 scenario:run，重跑钮消失而提缺陷钮可点", async () => {
    useAuth.setState({ project: { ...PROJECT, my_role: "CUSTOM",
      my_perms: ["*:read", "defect:defect:create"] } });
    mockBackend();
    renderPage();
    await screen.findByTestId("report-overview");
    expect(screen.queryByTestId("report-rerun")).toBeNull();
    const btn = await screen.findByTestId("report-step-file-defect");
    await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
  });
});

// ── D682 ⑤「标记为已知问题」：走**真** api 层的接线 ──────────────────────────
// 为什么这一组要待在 reportDetail.test.tsx，而不是全交给 StepKnownIssue.test.tsx：
// 那边整模块 `vi.mock("../api/report")`，于是它钉的是「组件把什么交给 api 层」，
// 而 **URL 怎么拼、project_id 进体还是进路径、DELETE 带不带体、出参怎么并进宿主**
// 这四件事在它眼里全都不存在（桩把这一段整个吃掉了）。这一组不打桩 api 层，
// 请求从组件一路走到这里的 fetch 桩，中间是真 `api/report.ts` + 真 `api/client.ts`。
// 顺带钉住「标完不重拉报告」这条副作用判断（重拉会换掉 summary_graph 的引用 ⇒
// reportDetail.tsx 那条灌画布的守卫必然放行 ⇒ 选中步被清空 = 人刚标完右栏就换了）。
describe("D682 ⑤ 标记为已知问题：真 api 层的接线与宿主换态", () => {
  const knownCalls = () => calls.filter((c) => c.url.includes("/known-issue"));
  const reportGets = () => calls.filter((c) => c.url.startsWith("/api/v1/reports/r1?"));
  /** 坐标一致性：URL 里那一段与体里那个 `step_key` 必须是同一步。
   *  后端 `service.py:526` 是「路径参数覆盖 body（path 为准）」，所以两处不一致时**界面会
   *  静默地把标记打到另一步上** —— 不报错、看不出来。这个不变量比钉一个字面量值钱：
   *  谁把 URL 或体里的任一处换成别的变量，这条就红。 */
  const coordAgrees = (c: { url: string; body: unknown }) => {
    const inUrl = decodeURIComponent(/\/steps\/([^/]+)\/known-issue$/.exec(c.url)?.[1] ?? "");
    return inUrl !== "" && (c.body as { step_key?: string }).step_key === inUrl;
  };

  it("标上：POST 的 URL 带 step_key、体带 project_id / row_no / note，之后说明块出现", async () => {
    mockBackend();
    renderPage();
    // post 是 fail 且 row_no=0 ⇒ 页面自动选中它（:52 的既有前提），钮直接可点
    await screen.findByTestId("report-step-known-issue-open");
    fireEvent.click(screen.getByTestId("report-step-known-issue-open"));
    fireEvent.change(screen.getByTestId("report-step-known-issue-note-input"),
      { target: { value: "第三方网关偶发 500" } });
    fireEvent.click(screen.getByTestId("report-step-known-issue-ok"));
    await waitFor(() => expect(knownCalls()).toHaveLength(1));
    expect(knownCalls()[0].url).toBe("/api/v1/runs/r1/steps/post/known-issue");
    expect(knownCalls()[0].method).toBe("POST");
    // run_id 只进路径（体里那份被 api 层剥掉，见 report.ts 的 `const { run_id, ...body }`）；
    // step_key 两处都带 —— 体里那份是后端入参模型的字段，路径那份为准，故上一条断言两者一致。
    expect(knownCalls()[0].body).toEqual({
      project_id: "p1", step_key: "post", row_no: 0, note: "第三方网关偶发 500",
    });
    expect(coordAgrees(knownCalls()[0])).toBe(true);
    // 交回的出参并进宿主：右栏说明 + 左树徽标同一份事实，两处一起换态
    await waitFor(() => expect(screen.getByTestId("report-step-known-issue-text").textContent)
      .toContain("第三方网关偶发 500"));
    expect(screen.getByTestId("report-step-known-issue-by").textContent).toContain("张三");
    expect(screen.getByTestId("report-step-known-badge")).not.toBeNull();
  });

  it("标完不重拉报告：报告只 GET 过一次，选中步也还在（重拉 = 人刚标完右栏就换了）", async () => {
    mockBackend();
    renderPage();
    await screen.findByTestId("report-step-known-issue-open");
    expect(reportGets()).toHaveLength(1);
    fireEvent.click(screen.getByTestId("report-step-known-issue-open"));
    fireEvent.click(screen.getByTestId("report-step-known-issue-ok"));
    await waitFor(() => expect(screen.getByTestId("report-step-known-badge")).not.toBeNull());
    expect(reportGets()).toHaveLength(1); // 那一次是首屏，写之后一次都不许多
    // 选中步没被换掉：详情区还在，且说明块就挂在它里面
    expect(screen.getByTestId("report-step-detail")).not.toBeNull();
  });

  it("撤销：打的是带体的 DELETE（后端 project_id 从体里读，不带体恒 422）", async () => {
    mockBackend({ ...REPORT, known_issues: [{ step_key: "post", row_no: 0, note: "已认过",
      marked_by: "u1", marked_by_name: "张三", marked_at: "2026-12-15T03:00:07" }] } as unknown as ReportDetail);
    renderPage();
    await screen.findByTestId("report-step-known-issue-clear");
    fireEvent.click(screen.getByTestId("report-step-known-issue-clear"));
    await waitFor(() => expect(knownCalls()).toHaveLength(1));
    expect(knownCalls()[0].method).toBe("DELETE");
    expect(knownCalls()[0].url).toBe("/api/v1/runs/r1/steps/post/known-issue");
    expect(knownCalls()[0].body).toEqual({ project_id: "p1", step_key: "post", row_no: 0 });
    expect(coordAgrees(knownCalls()[0])).toBe(true);
    // 撤掉之后两处一起消失（说明块与树里那枚徽标读的是同一份 marks）
    await waitFor(() => expect(screen.queryByTestId("report-step-known-issue-note")).toBeNull());
    expect(screen.queryByTestId("report-step-known-badge")).toBeNull();
  });

  it("载荷带来的标记：首屏就在树里画徽标、右栏画说明（不必先点任何钮）", async () => {
    mockBackend({ ...REPORT, known_issues: [{ step_key: "post", row_no: 0, note: "网关抖动",
      marked_by: "u9", marked_by_name: "李四", marked_at: "2026-12-15T03:00:07" }] } as unknown as ReportDetail);
    renderPage();
    await screen.findByTestId("report-step-known-badge");
    expect(screen.getByTestId("report-step-known-issue-text").textContent).toContain("网关抖动");
    expect(screen.getByTestId("report-step-known-issue-by").textContent).toContain("李四");
    // 标记挂在被选中的那一步上才画右栏说明；另一棵树行不该有第二枚
    expect(screen.getAllByTestId("report-step-known-badge")).toHaveLength(1);
  });

  it("known_issues 为空数组：说明与徽标都不画，也不许报错（后端恒带这个键）", async () => {
    mockBackend({ ...REPORT, known_issues: [] } as unknown as ReportDetail);
    renderPage();
    await screen.findByTestId("report-step-known-issue-open");
    expect(screen.queryByTestId("report-step-known-badge")).toBeNull();
    expect(screen.queryByTestId("report-step-known-issue-note")).toBeNull();
  });

  it("READONLY（*:read）：钮不在 DOM，但载荷里那条说明照旧读得到、写入口一个不留", async () => {
    useAuth.setState({ project: READONLY_PROJECT });
    mockBackend({ ...REPORT, known_issues: [{ step_key: "post", row_no: 0, note: "别人认过的",
      marked_by: "u9", marked_by_name: "李四", marked_at: "2026-12-15T03:00:07" }] } as unknown as ReportDetail);
    renderPage();
    await screen.findByTestId("report-step-known-issue-note");
    expect(screen.getByTestId("report-step-known-issue-text").textContent).toContain("别人认过的");
    expect(screen.queryByTestId("report-step-known-issue-open")).toBeNull();
    expect(screen.queryByTestId("report-step-known-issue-edit")).toBeNull();
    expect(screen.queryByTestId("report-step-known-issue-clear")).toBeNull();
  });

  it("跟着权限位走，不跟 role 串走：MEMBER + 显式 api:run:update ⇒ 钮回来", async () => {
    useAuth.setState({ project: { ...PROJECT, my_role: "MEMBER",
      my_perms: ["api:run:read", "api:run:update"] } });
    mockBackend();
    renderPage();
    await screen.findByTestId("report-step-known-issue-open");
    expect(screen.getByTestId("report-step-known-issue-open").textContent).toContain("标记为已知问题");
  });
});

// ── P1⑨：报告概览露出「资源池」一格 ──────────────────────────────────────────
// ③ 把本次运行选的池（id+名）落进 request_snapshot，⑨ 由 report_services 从快照读出、
// 概览卡露出。钉的是诚实口径：有池名显名、没选池画「—」（存量报告没落池键同此，不编
// 「默认池」之类）；id 不显给用户（显名即可）。testid=report-detail-pool 钉在名字上。
describe("P1⑨ 资源池露出（概览卡）", () => {
  it("报告带池名 → 概览显池名（testid=report-detail-pool）", async () => {
    mockBackend({ ...REPORT, resource_pool_id: "pool-1",
      resource_pool_name: "压测池" } as unknown as ReportDetail);
    renderPage();
    await waitFor(() => expect(screen.getByTestId("report-overview")).not.toBeNull());
    const cell = screen.getByTestId("report-detail-pool");
    expect(cell.textContent).toBe("压测池");
    // id 不显给用户：页面上不出现 pool-1 这串裸 id
    expect(screen.queryByText("pool-1")).toBeNull();
  });

  it("报告没选池（name=null）→ 画「—」，不编池名", async () => {
    mockBackend({ ...REPORT, resource_pool_id: null,
      resource_pool_name: null } as unknown as ReportDetail);
    renderPage();
    await waitFor(() => expect(screen.getByTestId("report-overview")).not.toBeNull());
    expect(screen.getByTestId("report-detail-pool").textContent).toBe("—");
  });

  it("存量报告缺池键（后端没发）→ 同样画「—」（缺字段不画名字）", async () => {
    // 刻意不带 resource_pool_* 两键：模拟后端 diff 落地前的存量行 / 没选池的旧报告。
    const { resource_pool_id: _a, resource_pool_name: _b, ...rest } = REPORT as ReportDetail & {
      resource_pool_id?: string | null; resource_pool_name?: string | null; };
    mockBackend(rest as unknown as ReportDetail);
    renderPage();
    await waitFor(() => expect(screen.getByTestId("report-overview")).not.toBeNull());
    expect(screen.getByTestId("report-detail-pool").textContent).toBe("—");
  });
});

// ── D687：步骤树「Error / Pending」过滤（对齐 MS ApiReportDetail 的 v-if 腿）──────────
// 诚实口径：本仓步骤没有 error_code/un_execute 两个 MS 专有列，等价物就是步骤终态——
// 「Error」= status==="error"（请求失败），「Pending」= status==="skip"（跳过）。
// D1052：档名照 MS ApiReportDetail.vue:28-89 原文改为 All / Error / Pending（原 全部 / 错误报告 / 未执行）。
// 钉三件事：①条件显示（报告里没有那类步时整组不画）；②过滤只动左树、命中行连祖先链保留；
// ③筛出空集时给一句人话而不是裸空树。
describe("D687 步骤树 Error/Pending 过滤", () => {
  const STEP = (key: string, status: string, parent: string | null = null) =>
    ({ step_key: key, kind: "http_direct", status, parent_step_key: parent,
      subject_name: null, elapsed_ms: 100, attempts: 1, row_no: 0, pass_rows: null, total_rows: null });

  async function renderSteps(steps: ReportDetail["steps"]) {
    mockBackend({ ...REPORT, steps } as unknown as ReportDetail);
    renderPage();
    await waitFor(() => expect(screen.getByTestId("report-overview")).not.toBeNull());
  }

  it("报告里没有 error/skip 步：整组过滤钮不画（条件显示，不画永远筛出空集的死钮）", async () => {
    await renderSteps([STEP("login", "pass"), STEP("post", "fail")]);
    expect(screen.queryByTestId("report-step-filter")).toBeNull();
  });

  it("有 error 步：出「Error」钮；选它只剩 error 步（含祖先链）", async () => {
    await renderSteps([STEP("container", "pass"), STEP("child", "error", "container"), STEP("ok", "pass")]);
    const group = screen.getByTestId("report-step-filter");
    expect(within(group).queryByText("Error")).not.toBeNull();
    fireEvent.click(within(group).getByText("Error"));
    const rows = screen.getAllByTestId("report-step-row").map((n) => n.getAttribute("data-key"));
    expect(rows).toEqual(["container", "child"]);
  });

  it("有 skip 步：出「Pending」钮；选它只剩 skip 步", async () => {
    await renderSteps([STEP("a", "pass"), STEP("b", "skip"), STEP("c", "error")]);
    const group = screen.getByTestId("report-step-filter");
    expect(within(group).getByText("Pending")).not.toBeNull();
    expect(within(group).getByText("Error")).not.toBeNull();
    fireEvent.click(within(group).getByText("Pending"));
    const rows = screen.getAllByTestId("report-step-row").map((n) => n.getAttribute("data-key"));
    expect(rows).toEqual(["b"]);
  });

  it("只有 error 没有 skip：只出「Error」钮，不出「Pending」", async () => {
    await renderSteps([STEP("a", "pass"), STEP("b", "error")]);
    const group = screen.getByTestId("report-step-filter");
    expect(within(group).getByText("Error")).not.toBeNull();
    expect(within(group).queryByText("Pending")).toBeNull();
  });

  it("只有 skip 没有 error：只出「Pending」钮，不出「Error」", async () => {
    await renderSteps([STEP("a", "pass"), STEP("b", "skip")]);
    const group = screen.getByTestId("report-step-filter");
    expect(within(group).getByText("Pending")).not.toBeNull();
    expect(within(group).queryByText("Error")).toBeNull();
  });

  it("过滤只动左树：切回「All」后两步都在（序随 summary_graph，不钉数组序）", async () => {
    await renderSteps([STEP("login", "pass"), STEP("post", "error")]);
    const group = screen.getByTestId("report-step-filter");
    fireEvent.click(within(group).getByText("Error"));
    expect(screen.getAllByTestId("report-step-row").map((n) => n.getAttribute("data-key")).sort()).toEqual(["post"]);
    fireEvent.click(within(group).getByText("All"));
    expect(screen.getAllByTestId("report-step-row").map((n) => n.getAttribute("data-key")).sort()).toEqual(["login", "post"]);
  });
});

describe("D871 报告概览指标（照 MS MetricChart：成功断言 / 请求 / 请求失败率）", () => {
  const withMetrics = (over: Partial<ReportDetail>): ReportDetail =>
    ({ ...REPORT, ...over }) as unknown as ReportDetail;

  it("steps 带断言/请求字段时：成功断言 = Σ通过/Σ总数，请求 = 带方法/地址的步数；失败率照 MS error/total", async () => {
    mockBackend(withMetrics({
      stats: { total: 4, pass: 2, fail: 1, skip: 1, error: 1 },
      steps: [
        { step_key: "login", kind: "api_case", status: "pass", parent_step_key: null,
          subject_name: null, elapsed_ms: 300, attempts: 1, row_no: 0, pass_rows: null, total_rows: null,
          request_method: "POST", request_url: "http://x/login",
          assertions_total: 2, assertions_passed: 2 } as ReportDetail["steps"][number],
        { step_key: "poll", kind: "loop", status: "pass", parent_step_key: null,
          subject_name: null, elapsed_ms: 10, attempts: 1, row_no: 0, pass_rows: null, total_rows: null,
          request_method: null, request_url: null,
          assertions_total: 0, assertions_passed: 0 } as ReportDetail["steps"][number],
        { step_key: "q", kind: "api_case", status: "fail", parent_step_key: "poll",
          subject_name: null, elapsed_ms: 500, attempts: 1, row_no: 0, pass_rows: null, total_rows: null,
          request_method: "GET", request_url: "http://x/q",
          assertions_total: 5, assertions_passed: 3 } as ReportDetail["steps"][number],
      ],
    }));
    renderPage();
    await screen.findByTestId("report-overview");
    expect(screen.getByTestId("report-metric-assertions").textContent).toContain("5 / 7");
    expect(screen.getByTestId("report-metric-requests").textContent).toContain("2");
    // MS 公式：((error / total) * 100).toFixed(0) + '%' = (1/4)*100 = 25%
    expect(screen.getByTestId("report-metric-fail-rate").textContent).toContain("25%");
  });

  it("老载荷（steps 没有断言/请求字段）：两格画「—」，不画假 0；失败率仍按 stats 算", async () => {
    mockBackend(REPORT);
    renderPage();
    await screen.findByTestId("report-overview");
    expect(screen.getByTestId("report-metric-assertions").textContent).toContain("—");
    expect(screen.getByTestId("report-metric-requests").textContent).toContain("—");
    // REPORT.stats: total=2, error=0 → MS 公式 0%（data 在，才画数字）
    expect(screen.getByTestId("report-metric-fail-rate").textContent).toContain("0%");
  });

  it("steps=[] 或 stats.total=0：仍画「—」；有 total 但 error=0 才是 0%", async () => {
    mockBackend(withMetrics({ steps: [], stats: { total: 0, pass: 0, fail: 0, skip: 0, error: 0 } }));
    renderPage();
    await screen.findByTestId("report-overview");
    expect(screen.getByTestId("report-metric-assertions").textContent).toContain("—");
    expect(screen.getByTestId("report-metric-requests").textContent).toContain("—");
    expect(screen.getByTestId("report-metric-fail-rate").textContent).toContain("—");
    cleanup();
    mockBackend(withMetrics({ stats: { total: 3, pass: 3, fail: 0, skip: 0, error: 0 } }));
    renderPage();
    await screen.findByTestId("report-overview");
    expect(screen.getByTestId("report-metric-fail-rate").textContent).toContain("0%");
  });

  it("只有 assertions_total=0 的步骤（采到 0 条断言）：画 0 / 0，不是「—」；无请求字段也不编请求数", async () => {
    mockBackend(withMetrics({
      stats: { total: 1, pass: 1, fail: 0, skip: 0, error: 0 },
      steps: [
        { step_key: "loop", kind: "loop", status: "pass", parent_step_key: null,
          subject_name: null, elapsed_ms: 1, attempts: 1, row_no: 0, pass_rows: null, total_rows: null,
          request_method: null, request_url: null,
          assertions_total: 0, assertions_passed: 0 } as ReportDetail["steps"][number],
      ],
    }));
    renderPage();
    await screen.findByTestId("report-overview");
    expect(screen.getByTestId("report-metric-assertions").textContent).toContain("0 / 0");
    // 新载荷里 request_method/url 都在但为 null：采到了「无请求」→ 计 0
    expect(screen.getByTestId("report-metric-requests").textContent).toContain("0");
  });
});

// D1053：HTTP 步明细按 MS 报告页的页签顺序分块 —— 响应体 / 响应头 / 断言 / 提取 / 请求内容。
// 钉三件：①五页签逐字逐序，默认响应体；②断言行与提取行分家（同住 detail.assertions 的两种行
// 不许在「断言」页混着打 ✓）；③外置替身只展示 head 并明说「不是全文」，不拿 2KB 冒充整份响应。
describe("D1053 步骤详情页签（响应体 / 响应头 / 断言 / 提取 / 请求内容）", () => {
  const RESPONSE = {
    status: 500, headers: { "content-type": "application/json", "x-trace": "t-77" },
    elapsed_ms: 12, body_size: 20, truncated: false, body: "{\"detail\":\"boom\"}",
  };
  const EXTRACT_OK = {
    type: "extract", scope: "extract", var: "tok", from: "last_response",
    path: "$.token", expr: "token=(\\w+)", expr_type: "regex",
    expected: "从 last_response 取 tok", actual: "abc", value: "abc", passed: true, error: null,
  };
  const EXTRACT_FAIL = {
    type: "extract", scope: "extract", var: "uid", from: "last_response",
    path: "$.uid", expr: "$.uid", expected: "从 last_response 取 uid",
    actual: null, value: null, passed: false, error: "JSONPath 未命中：$.uid",
  };
  // handlers.py `_extract_step`：请求没收到响应时落的说明行 —— **没有 passed 键**。
  const EXTRACT_SKIP = {
    type: "extract", scope: "extract", var: "", from: "", path: "",
    expected: "按用例声明提取 N 个变量", actual: null, error: null,
  };
  const TABS_STEP = {
    ...STEP_DETAIL,
    detail: {
      request: { method: "GET", url: "https://x.test/u" },
      response: RESPONSE,
      assertions: [
        { type: "status_code", passed: true, expected: 200, actual: 500, scope: "common" },
        { type: "json_path_equals", passed: false, expected: "OK", actual: "FAIL", path: "$.msg" },
        EXTRACT_OK, EXTRACT_FAIL, EXTRACT_SKIP,
      ],
      logs: ["step post start"], error: null,
    },
  };

  function tabLabels(tabs: HTMLElement) {
    return within(tabs).getAllByRole("tab").map((t) => t.textContent);
  }
  function activeTabName(tabs: HTMLElement) {
    return tabs.querySelector(".ant-tabs-tab-active")?.textContent ?? null;
  }

  it("五个页签逐字逐序：响应体 / 响应头 / 断言 / 提取 / 请求内容；默认停在响应体，点页签切得动", async () => {
    mockBackend(REPORT, { post: TABS_STEP });
    renderPage();
    const tabs = await screen.findByTestId("report-step-tabs");
    expect(tabLabels(tabs)).toEqual(["响应体", "响应头", "断言", "提取", "请求内容"]);
    expect(activeTabName(tabs)).toBe("响应体");
    fireEvent.click(within(tabs).getByRole("tab", { name: "响应头" }));
    await waitFor(() => expect(activeTabName(tabs)).toBe("响应头"));
    fireEvent.click(within(tabs).getByRole("tab", { name: "请求内容" }));
    await waitFor(() => expect(activeTabName(tabs)).toBe("请求内容"));
    // 未切页签时内容也在（forceRender）：不事先点一遍也能读全
    expect(screen.getByTestId("report-response-headers").textContent).toContain("x-trace: t-77");
  });

  it("响应体只放正文、响应头单独一页：正文给全串，头逐行；请求内容在最后一页且仍是两份 JSON 编辑器", async () => {
    mockBackend(REPORT, { post: TABS_STEP });
    renderPage();
    await screen.findByTestId("report-step-tabs");
    const editors = screen.getAllByTestId("mock-monaco");
    expect(editors).toHaveLength(2); // 响应体 + 请求内容，没有第三份响应整包
    expect((editors[0] as HTMLTextAreaElement).value).toBe("{\"detail\":\"boom\"}");
    expect((editors[1] as HTMLTextAreaElement).value).toContain("\"method\": \"GET\"");
    // 响应整包（status/headers/elapsed...）不再塞进响应体编辑器
    expect((editors[0] as HTMLTextAreaElement).value).not.toContain("elapsed_ms");
    const headers = screen.getByTestId("report-response-headers").textContent ?? "";
    expect(headers).toContain("content-type: application/json");
    expect(headers).toContain("x-trace: t-77");
    expect(within(screen.getByTestId("report-step-tabs")).getByText("HTTP 500")).not.toBeNull();
  });

  it("断言页只剩断言行：场景级 Tag 与 ✓/✗ 仍挂在各自行；提取行（含缺 passed 的未执行行）整组搬到提取页", async () => {
    mockBackend(REPORT, { post: TABS_STEP });
    renderPage();
    await screen.findByTestId("report-step-tabs");
    const assertRows = screen.getAllByTestId("report-assert-row");
    expect(assertRows).toHaveLength(2); // 5 行 assertions 里 3 行 extract 不上断言表
    const statusRow = within(assertRows.find((r) => (r.textContent ?? "").includes("status_code"))!);
    expect(statusRow.getByTestId("report-assert-scope").textContent).toBe("场景级");
    expect(statusRow.getByTestId("report-assert-mark").textContent).toBe("✓");
    expect(assertRows.some((r) => (r.textContent ?? "").includes("extract"))).toBe(false);

    const extractRows = screen.getAllByTestId("report-extract-row");
    expect(extractRows).toHaveLength(3);
    const okRow = within(extractRows[0]);
    expect(okRow.getByText("${tok}")).not.toBeNull();
    expect(okRow.getByTestId("report-extract-mark").textContent).toBe("✓");
    expect(okRow.getByText("token=(\\w+)")).not.toBeNull();
    expect(okRow.getByText(/正则/)).not.toBeNull(); // expr_type=regex 走 EXTRACT_EXPR_TYPES 的中文
    expect(okRow.getByText("abc")).not.toBeNull();
    const failRow = within(extractRows[1]);
    expect(failRow.getByTestId("report-extract-mark").textContent).toBe("✗");
    expect(failRow.getByTestId("report-extract-error").textContent).toContain("JSONPath 未命中");
    // 没有 passed 键 = 没执行：不演成 ✓，也不打 ✗ 冒充提取器失败
    const skipRow = within(extractRows[2]);
    expect(skipRow.queryByText("✓")).toBeNull();
    expect(skipRow.queryByText("✗")).toBeNull();
    expect(skipRow.getByTestId("report-extract-mark").textContent).toBe("未执行");
    expect(skipRow.getByText("（无变量名）")).not.toBeNull();
  });

  it("空态诚实：没有响应/断言/提取时逐页说「本次没有…」，不摆空表", async () => {
    mockBackend(REPORT); // STEP_DETAIL: response=null, assertions=[]
    renderPage();
    const tabs = await screen.findByTestId("report-step-tabs");
    expect(tabs.textContent).toContain("本次没有响应体");
    expect(tabs.textContent).toContain("本次没有响应头");
    expect(tabs.textContent).toContain("本次没有断言");
    expect(tabs.textContent).toContain("本次没有提取变量");
    expect(screen.queryAllByTestId("report-assert-row")).toHaveLength(0);
    expect(screen.queryAllByTestId("report-extract-row")).toHaveLength(0);
  });

  it("外置响应：只展示 head +「已外置」+ 总字节 + 有鉴权下载入口，编辑器只剩请求一份", async () => {
    const offloaded = {
      ...STEP_DETAIL,
      detail: {
        ...STEP_DETAIL.detail,
        response: { status: 200, headers: { "content-type": "application/json" }, elapsed_ms: 5,
          body_size: 65432, truncated: true,
          body: { _ref: "r1/post-body.json", truncated: true, bytes: 65432, head: "{\"detail\":\"开" } },
      },
    };
    mockBackend(REPORT, { post: offloaded });
    renderPage();
    await screen.findByTestId("report-step-tabs");
    const tabs = screen.getByTestId("report-step-tabs");
    expect(tabs.textContent).toContain("已外置");
    expect(tabs.textContent).toContain("65432");
    const head = screen.getByTestId("report-response-offload-head");
    expect(head.textContent).toBe("{\"detail\":\"开");
    expect(tabs.textContent).toContain("不是全文");
    // 原整包 {"_ref":...} 不再走响应体 JSON 编辑器：只剩请求内容一份
    expect(screen.getAllByTestId("mock-monaco")).toHaveLength(1);
    const link = screen.getByTestId("report-artifact-link");
    expect(link.textContent).toBe("下载响应原文");
    expect(link.getAttribute("href")).toBeNull();
  });
});

// D1054：P1-5 裁定 A 的「重命名读 title，未重命名回落 subject_name 快照」在报告详情页也成立。
// 之前列表读 title 而详情顶部只读 subject_name：改完名点进报告还挂着旧名，像没改。
// 钉四件：①顶部对象名链接与纯文本分支都读 title；②title=null/缺省/纯空白回落快照名；
// ③分享弹窗标题（同一 title 槽）跟重命名名走；④只换报告名，步骤/对象快照名不被动。
describe("D1054 报告详情标题跟随重命名（title ?? subject_name）", () => {
  const RENAMED = { ...REPORT, title: "支付回归·重命名", subject_id: "s9" } as unknown as ReportDetail;

  /** 分享弹窗打开会拉 /share-links?...；在 mockBackend 外套一层只答这一条。 */
  function allowShareList(): void {
    const inner = global.fetch as unknown as (i: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/share-links?")) {
        return { ok: true, status: 200, json: async () => ({ items: [] }) } as unknown as Response;
      }
      return inner(input, init);
    }) as unknown as typeof fetch;
  }

  it("有 title：概览卡对象名链接显示重命名名，href/tooltip 仍指原对象", async () => {
    mockBackend(RENAMED);
    renderPage();
    await screen.findByTestId("report-overview");
    const link = screen.getByTestId("report-subject-link");
    expect(link.textContent).toBe("支付回归·重命名");
    expect(link.textContent).not.toBe("下单链路");
    expect(link.getAttribute("href")).toBe("#/scene/s9");
    expect(link.getAttribute("title")).toBe("打开场景详情");
    // 对象名快照在数据里没被改写：变的是展示叠加层，不是 run_record。
    expect(RENAMED.subject_name).toBe("下单链路");
  });

  it("无对象详情权限时是纯文本分支，同样读重命名名", async () => {
    useAuth.setState({ project: { ...PROJECT, my_role: "CUSTOM", my_perms: ["api:run:read"] } });
    mockBackend(RENAMED);
    renderPage();
    await screen.findByTestId("report-overview");
    expect(screen.queryByTestId("report-subject-link")).toBeNull();
    const text = screen.getByTestId("report-overview").textContent ?? "";
    expect(text).toContain("支付回归·重命名");
    expect(text).not.toContain("下单链路");
  });

  it("title 为 null / 缺省 / 纯空白都回落 subject_name 快照名", async () => {
    for (const title of [null, undefined, "   "]) {
      cleanup();
      mockBackend({ ...REPORT, title, subject_id: "s9" } as unknown as ReportDetail);
      renderPage();
      await screen.findByTestId("report-overview");
      expect(screen.getByTestId("report-subject-link").textContent).toBe("下单链路");
    }
  });

  it("分享弹窗标题跟随重命名名，不再是快照名", async () => {
    mockBackend(RENAMED);
    allowShareList();
    renderPage();
    await screen.findByTestId("report-overview");
    fireEvent.click(screen.getByTestId("share-open"));
    await waitFor(() => expect(document.querySelector(".ant-modal-title")?.textContent)
      .toBe("分享：支付回归·重命名"));
    expect(screen.queryByText("分享：下单链路")).toBeNull();
  });
});

// D1673：报告详情「步骤」列从 300px 定宽改为 px 可拖拽（同一把 useResizableSide 尺子：
// 默认 300 保原版式，200–480，落盘 tp.ui.<project>.report-detail.steps.width）。
describe("D1673 报告详情步骤列可拖拽（px 宽，持久化）", () => {
  it("默认 300 / aria 200–480；拖 +60 → 360 并落盘；双击回 300", async () => {
    mockBackend();
    renderPage();
    await screen.findByTestId("report-overview");
    const handle = screen.getByTestId("report-detail-steps-drag");
    expect(handle.getAttribute("role")).toBe("separator");
    expect(handle.getAttribute("aria-valuenow")).toBe("300");
    expect(handle.getAttribute("aria-valuemin")).toBe("200");
    expect(handle.getAttribute("aria-valuemax")).toBe("480");
    fireEvent.pointerDown(handle, { button: 0, clientX: 500, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 560 });
    fireEvent.pointerUp(handle, { clientX: 560 });
    const stepsCard = handle.parentElement!.querySelector(".ant-card") as HTMLElement;
    expect(stepsCard.style.width).toBe("360px");
    expect(localStorage.getItem("tp.ui.p1.report-detail.steps.width")).toContain("360");
    fireEvent.doubleClick(handle);
    expect((handle.parentElement!.querySelector(".ant-card") as HTMLElement).style.width).toBe("300px");
  });

  it("未选中步骤（右栏折叠成引导条）时把手仍在、步骤列仍可拖", async () => {
    mockBackend({ ...REPORT, status: "passed",
      steps: REPORT.steps.map((s) => ({ ...s, status: "pass" })) } as unknown as ReportDetail);
    renderPage();
    await screen.findByTestId("report-step-detail");
    const handle = screen.getByTestId("report-detail-steps-drag");
    expect(handle.getAttribute("aria-valuenow")).toBe("300");
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect((handle.parentElement!.querySelector(".ant-card") as HTMLElement).style.width).toBe("316px");
  });
});



describe("D1675 报告详情右栏「步骤详情」可拖拽（invert：往左变宽）", () => {
  it("选中步骤后出现把手 420/320–560；往左拖 +60 → 480 落盘；未选中不渲染", async () => {
    mockBackend({
      ...REPORT, status: "passed",
      steps: REPORT.steps.map((s) => ({ ...s, status: "pass" })),
    } as unknown as ReportDetail, {
      login: { ...STEP_DETAIL, step_key: "login", status: "pass",
        detail: { request: {}, response: null, assertions: [], logs: [], error: null } },
    });
    renderPage();
    await screen.findByTestId("report-step-detail");
    expect(screen.queryByTestId("report-detail-detail-drag")).toBeNull();
    fireEvent.click(screen.getAllByTestId("report-step-row")
      .find((r) => r.getAttribute("data-key") === "login")!);
    const handle = await screen.findByTestId("report-detail-detail-drag");
    expect(handle.getAttribute("aria-valuenow")).toBe("420");
    expect(handle.getAttribute("aria-valuemin")).toBe("320");
    expect(handle.getAttribute("aria-valuemax")).toBe("560");
    fireEvent.pointerDown(handle, { button: 0, clientX: 900, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 840 });
    fireEvent.pointerUp(handle, { clientX: 840 });
    const detailCard = screen.getByTestId("report-step-detail").closest(".ant-card") as HTMLElement;
    expect(detailCard.style.width).toBe("480px");
    expect(localStorage.getItem("tp.ui.p1.report-detail.detail.width")).toContain("480");
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(screen.getByTestId("report-step-detail").closest(".ant-card")!.getAttribute("style")).toContain("464px");
  });
});



// D1676：报告详情两栏窄档（≤1200）回落地板固定宽 300 / 420，且不渲染把手（同 D1670 口径）。
describe("D1676 报告详情窄档（≤1200）回退固定宽、不渲染把手", () => {
  it("narrow 时宽 300/420 且两个把手都不渲染；1440 宽档有把手", async () => {
    const wide = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q === "(max-width: 1200px)", media: q, onchange: null,
      addListener: () => {}, removeListener: () => {},
      addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as typeof window.matchMedia;
    try {
      localStorage.setItem("tp.ui.p1.report-detail.steps.width", JSON.stringify({ v: 1, value: 480 }));
      localStorage.setItem("tp.ui.p1.report-detail.detail.width", JSON.stringify({ v: 1, value: 560 }));
      mockBackend({
        ...REPORT, status: "passed",
        steps: REPORT.steps.map((s) => ({ ...s, status: "pass" })),
      } as unknown as ReportDetail, {
        login: { ...STEP_DETAIL, step_key: "login", status: "pass",
          detail: { request: {}, response: null, assertions: [], logs: [], error: null } },
      });
      renderPage();
      await screen.findByTestId("report-step-detail");
      expect(screen.queryByTestId("report-detail-steps-drag")).toBeNull();
      fireEvent.click(screen.getAllByTestId("report-step-row")
        .find((r) => r.getAttribute("data-key") === "login")!);
      await screen.findByText("步骤详情");
      expect(screen.queryByTestId("report-detail-detail-drag")).toBeNull();
      const cards = document.querySelectorAll(".ant-card");
      expect((cards[1] as HTMLElement).style.width).toBe("300px");
      const detailCard = screen.getByTestId("report-step-detail").closest(".ant-card") as HTMLElement;
      expect(detailCard.style.width).toBe("420px");
    } finally {
      window.matchMedia = wide;
    }
  });
});

