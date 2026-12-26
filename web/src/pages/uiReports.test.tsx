// L-1（UI 报告页）的行为钉。这一页在 L-1 之前**零测试**（`npx vitest run src/pages/uiReports`
// 报 No test files found），而 L-1 给它接了新东西：从 UI 套件页「去看这批结果」接过来的
// 时间水位线（URL `?since=`）。没测试的页面被改过一次，下一位就只能靠读源码猜它守什么。
//
// 【URL 是唯一主人，所以用例从 URL 起步】本仓 tab 壳（layout/TabPanes.tsx:26）把每个 pane 的
// LocationContext 冻结在它自己出生那条地址上，pane 的 key 又不含查询串
// （shellTabsStore.ts:108 rememberPane）：换 query 既不重挂也不新开页签。所以「进页时读一次 URL
// 存进 state」的写法在真界面里会和地址栏分家（理由写在 uiReports.tsx 的 batchSince 上方）。
// 下面的用例因此都用 MemoryRouter 的 initialEntries 进入，而不是渲染完再推地址。
//
// 【时间轴不钉死数值】带水位线时 since 由后端算（客户端只回显），「近 7 天」那档才由
// daysAgoIso 现算。断言只看「有没有把水位线原样发出去 / 有没有把档位换算出去」，
// 不拿 new Date() 造期望值 —— 把时钟写进测试，一跨秒就红。
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App as AntApp } from "antd";
import UiReportsPage from "./uiReports";
import { useAuth } from "../auth/store";
import { NO_DATA } from "../shared/numfmt";

// jsdom 没有 matchMedia / ResizeObserver，antd 的响应式栅格与表格会在渲染期抛
// （现场记录见 src/pages/adbReports.test.tsx 文件头）。本页经 RowActions 内部的 Breakpoint
// 吃 matchMedia，表体滚动量具吃 ResizeObserver。
if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}
if (!(globalThis as { ResizeObserver?: unknown }).ResizeObserver) {
  (globalThis as Record<string, unknown>).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

type Call = { url: string; q: URLSearchParams };
let calls: Call[] = [];
/** P1-5 写面记账：PATCH /reports/<id> 的 url 与解析后的 body（断言恰好哪几个键）。 */
type PatchCall = { url: string; body: Record<string, unknown> };
let patchCalls: PatchCall[] = [];
type PostCall = { url: string; body: Record<string, unknown> };
let postCalls: PostCall[] = [];

/**
 * 假后端：记录每次 GET /ui-reports 的查询串；带 since 就当「只看这批」返回另一行，
 * 这样「水位线到底有没有传给服务端」是可钉的事实，而不是只看界面话说得漂亮。
 * 详情端点的 subject_id 可注入 null —— 老行（subject 被删/迁移前写入）就是那个形状。
 */
/** 每次现拷响应体（uiSuites.test.tsx 的桩纪律：桩不许比真接口更好说话 ——
 *  真 fetch 的 json() 是一次性流，共用一个对象会喂养无限回路）。 */
const deepResp = (json: unknown, status = 200) =>
  ({ ok: status < 400, status,
     json: async () => JSON.parse(JSON.stringify(json)) as unknown }) as unknown as Response;

function mockBackend(opts: {
  detailSubjectId?: string | null;
  detail?: Record<string, unknown>;
  items?: Array<Record<string, unknown>>;
} = {}) {
  calls = [];
  patchCalls = [];
  postCalls = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(String(input), "http://test");
    const method = (init?.method ?? "GET").toUpperCase();
    const parsed = (): Record<string, unknown> => JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    // 2026-12：报告总结（PATCH /ui-reports/{run_id}/summary）与批量移除 / 停止执行。
    if (method === "PATCH" && /^\/api\/v1\/ui-reports\/[^/]+\/summary$/.test(u.pathname)) {
      patchCalls.push({ url: u.pathname, body: parsed() });
      return deepResp({ ok: true, run_id: u.pathname.split("/")[4],
        summary: (parsed().summary ?? null) });
    }
    if (method === "POST" && u.pathname === "/api/v1/ui-reports/batch-hide") {
      postCalls.push({ url: u.pathname, body: parsed() });
      const ids = (parsed().run_ids as unknown[] | undefined) ?? [];
      return deepResp({ ok: true, hidden: ids.length });
    }
    if (method === "POST" && /^\/api\/v1\/runs\/[^/]+\/cancel$/.test(u.pathname)) {
      postCalls.push({ url: u.pathname, body: parsed() });
      return deepResp({ ok: true, status: "running" });
    }
    if (method === "PATCH") {
      patchCalls.push({ url: u.pathname, body: parsed() });
      return deepResp({ id: u.pathname.split("/").pop(), title: null, hidden: 0 });
    }
    if (u.pathname === "/api/v1/ui-reports") {
      calls.push({ url: u.pathname + u.search, q: new URLSearchParams(u.search) });
      // 行内容不按 since 分叉：这一层能钉的事实是「水位线有没有原样上线」，
      // 列表换没换是服务端的事（拿 fixture 演一遍「换了」是把断言写在假数据上）。
      return deepResp({
        items: opts.items ?? [{
          id: "r-1",
          subject_id: "c-1",
          subject_name: "登录后下单成功",
          trigger: "manual",
          env_name: "本地",
          created_by_name: "张三",
          status: "failed",
          stats: { total: 3, pass: 1, fail: 2, skip: 0 },
          pass_rate: 1 / 3,
          elapsed_ms: 4200,
          started_at: "2026-12-13T02:00:00",
        }],
        next_cursor: null,
        total: (opts.items ?? [null]).length,
      });
    }
    // 详情：按前缀认（列表只有一行 r-1），写死全路径的话改 fixture 就会静默落进
    // 下面那句 throw，看起来像「页面没发详情请求」。
    if (u.pathname.startsWith("/api/v1/ui-reports/")) {
      return deepResp({
        id: u.pathname.split("/").pop(),
        subject_id: opts.detailSubjectId === undefined ? "c-1" : opts.detailSubjectId,
        subject_name: "登录后下单成功",
        trigger: "manual",
        env_id: "e1",
        env_name: "本地",
        created_by_name: "张三",
        status: "failed",
        error: null,
        failure_kind: "assertion_failed",
        started_at: "2026-12-13T02:00:00",
        finished_at: "2026-12-13T02:00:04",
        elapsed_ms: 4200,
        stats: { total: 3, pass: 1, fail: 2, skip: 0 },
        pass_rate: 1 / 3,
        summary_graph: null,
        steps: [{ step_key: "s1", kind: "assert_text", status: "failed", elapsed_ms: 12,
          message: "期望「已登录」", assertions: [{ ok: false }] }],
        artifacts: [],
        ...(opts.detail ?? {}),
      });
    }
    throw new Error(`unmocked request: ${u.pathname}`);
  }));
}

function permsSetup(perms: string[]) {
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: { id: "p1", name: "演示项目", status: "normal", my_role: "PROJECT_ADMIN", my_perms: perms },
    ready: true,
  } as never);
}

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="loc">{`${loc.pathname}|${loc.search}`}</div>;
}

function renderPage({ search = "", perms = ["*"] }: { search?: string; perms?: string[] } = {}) {
  permsSetup(perms);
  return render(
    <AntApp>
      <MemoryRouter initialEntries={[{ pathname: "/ui/reports", search }]}>
        <Routes>
          {/* LocationProbe 与页面同处一条 Route：它读的就是页面所在那份 location。
              「state 清干净了」和「地址栏干净」是两件事，这里钉后者。 */}
          <Route
            path="/ui/reports"
            element={(
              <>
                <UiReportsPage />
                <LocationProbe />
              </>
            )}
          />
        </Routes>
      </MemoryRouter>
    </AntApp>,
  );
}

/** 打开首行的详情抽屉：行操作是单动作「详情」，没有 ⋯ 菜单，直接点。 */
async function openDrawer() {
  fireEvent.click(await screen.findByTestId("ui-report-open"));
  return screen.findByTestId("ui-report-drawer");
}

beforeEach(() => {
  // 必须显式 cleanup：本文件不 import vitest 的 globals，RTL 的自动清理（依赖 afterEach
  // 全局注册）不会生效，不清就是上一次渲染还挂在 body 上 → 「Found multiple elements」。
  // uiSuites.test.tsx:112 同手，连同把 antd 浮层从 body 上摘掉（抽屉/消息挂 document.body，
  // RTL 的 container 清理管不到它们）。
  cleanup();
  document.querySelectorAll(".ant-drawer-open, .ant-modal-root, .ant-message, .ant-dropdown")
    .forEach((n) => n.remove());
  calls = [];
  permsSetup(["*"]);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("时间水位线：URL 是它的主人", () => {
  it("带 ?since= 进来：原样发给服务端，并挂出口径条", async () => {
    // 水位线可能带 `+00:00`，在 URL 里是 %2B。这一条同时钉「URL 编解码往返无损」：
    // 裸 `+` 会被 URLSearchParams 按字面解成空格，服务端就报「时间筛选格式应为 ISO 8601」。
    mockBackend();
    renderPage({ search: "?since=2026-12-13T01%3A58%3A00%2B00%3A00" });
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    expect(calls[0].q.get("since")).toBe("2026-12-13T01:58:00+00:00");
    expect(await screen.findByTestId("ui-reports-batch-window")).toBeDefined();
    expect(await screen.findByText("登录后下单成功")).toBeDefined();
  });

  it("口径句说的是这列真在筛的东西（开始或排队），不是「只含这批」", async () => {
    mockBackend();
    renderPage({ search: "?since=2026-12-13T01%3A58%3A00" });
    const band = await screen.findByTestId("ui-reports-batch-window");
    expect(band.textContent).toContain("之后开始或排队的执行");
    // 计划原文「只含这批结果」是过度承诺：since 筛 COALESCE(started_at, created_at)，
    // 且 run_record 没有批次列（G04 裁定 ledger §L31），此后别人的执行也会进来。话术不许撒谎。
    expect(band.textContent).toContain("此后别人的执行也会一起显示");
  });

  it("点「清除」：水位线从 URL 消失，并回到默认档位重取", async () => {
    mockBackend();
    renderPage({ search: "?since=2026-12-13T01%3A58%3A00" });
    await screen.findByTestId("ui-reports-batch-window");
    expect(calls[0].q.has("since")).toBe(true);
    fireEvent.click(screen.getByTestId("ui-reports-batch-window-clear"));
    await waitFor(() => expect(screen.queryByTestId("ui-reports-batch-window")).toBeNull());
    // 地址栏也要干净：pane 按 pathname 归并页签，只清 state 而留着 ?since= 的话，
    // 刷新或重开这个页签就会「自己又筛回去了」。
    await waitFor(() => expect(screen.getByTestId("loc").textContent).toBe("/ui/reports|"));
    // 档位 7 不上线为字面参数 `days=7`，而是换算成一把现算的 since（daysAgoIso），
    // 所以这里钉的是「换了一把尺」：不再是那条水位线，而是一个 ISO 时间戳。
    const last = calls[calls.length - 1];
    expect(last.q.get("since")).not.toBe("2026-12-13T01:58:00");
    expect(last.q.get("since")).toMatch(/^20\d\d-\d\d-\d\dT/);
  });

  it("时间轴控件不能替筛选说谎：水位线在时档位显示「这批结果」", async () => {
    mockBackend();
    renderPage({ search: "?since=2026-12-13T01%3A58%3A00" });
    await screen.findByTestId("ui-reports-batch-window");
    // antd Select 的当前值渲染在 .ant-select-selection-item 里
    const sel = screen.getByTestId("ui-reports-filter-days");
    expect(sel.textContent).toContain("这批结果");
  });

  it("解析不了的 ?since= 当作没有：不发脏值给服务端，也不挂口径条", async () => {
    mockBackend();
    renderPage({ search: "?since=昨天下午" });
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    // 脏值没上线：这一格要么是默认档位换算出来的时间戳，要么干脆没有。
    // （默认 days=7 本来就会带一把 daysAgoIso 的 since，所以不能钉「没有 since」。）
    const sent = calls[0].q.get("since");
    expect(sent).not.toBe("昨天下午");
    if (sent !== null) expect(sent).toMatch(/^20\d\d-\d\d-\d\dT/);
    expect(screen.queryByTestId("ui-reports-batch-window")).toBeNull();
  });

  it("不带水位线进来：按默认近 7 天取数，没有口径条", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    expect(calls[0].q.get("since")).toMatch(/^20\d\d-\d\d-\d\dT/); // days=7 换算成 since
    expect(screen.queryByTestId("ui-reports-batch-window")).toBeNull();
    expect(await screen.findByText("登录后下单成功")).toBeDefined();
  });
});

describe("详情抽屉：失败类型话术与用例链接", () => {
  it("失败类型走词表：词表内键出中文，不在词表里的原样输出原码", async () => {
    mockBackend();
    renderPage();
    await openDrawer();
    // 命令 kind 走 ui/commands.ts 的 LABELS（assert_text → 断言文本），failure_kind 走
    // shared/failureVocab（assertion_failed → 断言未通过）—— 两张表都是「查得到就中文」。
    expect(screen.getByTestId("run-failure-kind").textContent).toBe("断言未通过");
    expect(screen.getByTestId("ui-report-drawer").textContent).toContain("断言文本");
  });

  it("有 ui:case:read 才渲染用例链接，且 href 带哈希前缀", async () => {
    mockBackend();
    renderPage({ perms: ["ui:report:read", "ui:case:read"] });
    await openDrawer();
    const link = await screen.findByTestId("ui-report-case-link");
    expect(link.getAttribute("href")).toBe("#/ui/cases/c-1");
    // 路由是 createHashRouter（src/app.tsx:4）：少了 `#` 就是整页重载 + 404。
    // 这条断言钉的就是这个字符，不是装饰。
    expect(link.getAttribute("href")).not.toBe("/ui/cases/c-1");
  });

  it("没有 ui:case:read：链接整条不渲染，退回纯文本（不是置灰）", async () => {
    mockBackend();
    renderPage({ perms: ["ui:report:read"] });
    const drawer = await openDrawer();
    expect(screen.queryByTestId("ui-report-case-link")).toBeNull();
    // 用例名本身还在 —— 不渲染入口不等于藏掉数据。
    expect(drawer.textContent).toContain("登录后下单成功");
  });

  it("老行没有 subject_id：不编一个 id 出来链", async () => {
    mockBackend({ detailSubjectId: null });
    renderPage();
    await openDrawer();
    expect(screen.queryByTestId("ui-report-case-link")).toBeNull();
  });
});

// 【为什么没有「时间轴不会反复重取」的用例】useServerList 只按 query 的**引用**变化取数
// （src/shared/useServerList.ts 文件头），所以把 daysAgoIso() 算进 render 的改法表现为
// 「请求数无限涨」。本文件每条用例取数后只断言一次 calls，无限重取会把它自己拖到
// testTimeout（20s）而红 —— 判定在那一层的自带钉里，这里补一条只会重复，故写明不补。

// ── P1-5 裁定 D：重命名 / 移除（隐藏投影）写面 ─────────────────────────────────
// 与报告中心（reports.test.tsx 的 P1-5 套件）同一份语义、同一个端点，但这一页钉的是
// **它自己的锚点与借道**：
//  · 2026-12-20 对位 MeterSphere：详情与移除是行内常驻圆形（primary / danger），
//    重命名与停止执行仍在 ⋯ 菜单里；
//  · 写面借 reportApi.update 走跨域端点 PATCH /reports/<id>（execution 域），不是本页
//    自开端点——所以桩在 /api/v1/reports/<id> 上认 PATCH，而不是 /api/v1/ui-reports；
//  · 「移除」是 hidden=1 的隐藏投影，**没有 DELETE**（run_record 永不物理删，§14 审计）。
describe("P1-5 UI 报告重命名 / 移除（写面）", () => {
  /** 开某一行的 ⋯ 并等菜单项出现（仅用于仍住在菜单里的项：重命名 / 停止执行）。 */
  async function openRowAction(itemTestId: string): Promise<void> {
    await waitFor(() => expect(screen.getByTestId("ui-reports-row-actions-more")).toBeTruthy());
    fireEvent.click(screen.getByTestId("ui-reports-row-actions-more"));
    await waitFor(() => expect(screen.getByTestId(itemTestId)).toBeTruthy());
  }

  function confirmModal(keyword: string): HTMLElement {
    const m = Array.from(document.querySelectorAll(".ant-modal-confirm"))
      .find((el) => el.textContent?.includes(keyword));
    if (!m) throw new Error("没找到确认框：" + keyword);
    return m as HTMLElement;
  }

  it("重命名：确认后 PATCH /reports/r-1 恰好 {project_id, title}（trim 后）", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getAllByTestId("ui-report-open").length).toBe(1));
    await openRowAction("ui-report-rename-r-1");
    fireEvent.click(screen.getByTestId("ui-report-rename-r-1"));
    const modal = await waitFor(() => {
      const m = confirmModal("重命名报告");
      expect(m).toBeTruthy();
      return m;
    });
    // 首尾空白不是名字的一部分：后端 title.strip() or None 同尺，前端先 trim 一道。
    fireEvent.change(within(modal).getByTestId("ui-report-rename-input"), {
      target: { value: "  新标题  " },
    });
    fireEvent.click(modal.querySelector(".ant-btn-primary") as Element);
    await waitFor(() => {
      const c = patchCalls.find((p) => p.url.includes("/reports/r-1"));
      expect(c).toBeTruthy();
      // 恰好这两键：不带 hidden（没给就不改），也不带 run_id（它住在路径上）。
      expect(c!.body).toEqual({ project_id: "p1", title: "新标题" });
    });
  });

  it("移除：确认后 PATCH /reports/r-1 带 {project_id, hidden:1}，且全程没有 DELETE", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getAllByTestId("ui-report-open").length).toBe(1));
    // 移除已对位成常驻 danger 圆钮：直接点，不必先开 ⋯。
    expect(screen.getByTestId("ui-report-hide-r-1")).toBeTruthy();
    fireEvent.click(screen.getByTestId("ui-report-hide-r-1"));
    const modal = await waitFor(() => {
      const m = confirmModal("从报告列表移除");
      expect(m).toBeTruthy();
      return m;
    });
    // 确认框的话必须是「移除 + 记录仍保留」，不是「彻底删除」——裁定 D 的诚实口径。
    expect(modal.textContent).toContain("执行记录本身仍保留");
    fireEvent.click(modal.querySelector(".ant-btn-primary") as Element);
    await waitFor(() => {
      const c = patchCalls.find((p) => p.url.includes("/reports/r-1"));
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({ project_id: "p1", hidden: 1 });
    });
    // 本页读面走 /ui-reports，写面走跨域 /reports/<id>：借道是刻意的（动作是全体 run
    // 记录的统一动作，不是 UI 专属），所以这里钉「写没写到那个跨域地址上」。
    expect(patchCalls.some((p) => p.url.startsWith("/api/v1/reports/"))).toBe(true);
    expect(calls.some((c) => c.url.startsWith("/api/v1/reports/"))).toBe(false);
  });

  it("没有 api:run:update：移除圆钮与 ⋯ 里的重命名都不渲染（无权限不摆禁用按钮）", async () => {
    mockBackend();
    // 只给读位：can(perms,"api:run:update") 为假。
    renderPage({ perms: ["ui:report:read", "ui:case:read"] });
    await waitFor(() => expect(screen.getAllByTestId("ui-report-open").length).toBe(1));
    // 详情圆钮照旧在——读得到的行仍开得了抽屉；但 ⋯、重命名与移除圆钮都不该出现。
    expect(screen.getAllByTestId("ui-report-open")).toHaveLength(1);
    expect(screen.queryByTestId("ui-reports-row-actions-more")).toBeNull();
    expect(screen.queryByTestId(/^ui-report-rename-/)).toBeNull();
    expect(screen.queryByTestId(/^ui-report-hide-/)).toBeNull();
  });
});


// ── 2026-12 报告闭环：步骤级明细 / 报告总结 / 截图下载 / 导出 / 批量移除 / 场景报告 ──
describe("2026-12 报告闭环", () => {
  function confirmModal(keyword: string): HTMLElement {
    const m = Array.from(document.querySelectorAll(".ant-modal-confirm"))
      .find((el) => el.textContent?.includes(keyword));
    if (!m) throw new Error("没找到确认框：" + keyword);
    return m as HTMLElement;
  }

  it("步骤展开：命令参数快照 / 日志 / 断言明细三块都在（R108 断言行按结构渲染）", async () => {
    mockBackend({
      detail: {
        steps: [{
          step_key: "u1", kind: "assert_text", status: "failed", elapsed_ms: 12,
          message: "期望「已登录」",
          command: { id: "u1", type: "assert_text", input: "已登录" },
          logs: ["等待元素 #login 出现"],
          assertions: [{ type: "assert_text", passed: false, expected: "已登录", actual: "请登录", error: null, path: null }],
        }],
      },
    });
    renderPage();
    const drawer = await openDrawer();
    const icon = drawer.querySelector(".ant-table-row-expand-icon") as HTMLElement;
    expect(icon).toBeTruthy();
    fireEvent.click(icon);
    const cmd = await screen.findByTestId("ui-report-step-command-u1");
    expect(cmd.textContent).toContain("assert_text");
    expect(screen.getByTestId("ui-report-step-logs-u1").textContent).toContain("等待元素 #login 出现");
    const asrt = screen.getByTestId("ui-report-step-assertions-u1").textContent;
    expect(asrt).toContain("assert_text");
    expect(asrt).toContain("未通过");
    expect(asrt).toContain("已登录");
    expect(asrt).toContain("请登录");
  });

  it("报告总结：默认空态；编辑保存走 PATCH /ui-reports/{id}/summary 并回显", async () => {
    mockBackend();
    renderPage();
    await openDrawer();
    expect(screen.getByTestId("ui-report-summary-empty")).toBeTruthy();
    fireEvent.click(screen.getByTestId("ui-report-summary-edit"));
    const input = await screen.findByTestId("ui-report-summary-input");
    fireEvent.change(input, { target: { value: "这次失败是断言文案变更导致" } });
    fireEvent.click(screen.getByTestId("ui-report-summary-save"));
    await waitFor(() => {
      const c = patchCalls.find((p) => p.url === "/api/v1/ui-reports/r-1/summary");
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({ project_id: "p1", summary: "这次失败是断言文案变更导致" });
    });
    await waitFor(() => expect(screen.getByTestId("ui-report-summary").textContent)
      .toContain("这次失败是断言文案变更导致"));
  });

  it("截图下载与导出入口：有 api:run:read 才给下载钮；导出按钮常驻抽屉页脚", async () => {
    mockBackend({
      detail: {
        artifacts: [{ step_key: "s1", kind: "SCREENSHOT", ref: "r-1/shot.png", bytes: 10, created_at: null }],
      },
    });
    renderPage();
    await openDrawer();
    expect(await screen.findByTestId("ui-report-artifact-download-shot.png")).toBeTruthy();
    expect(screen.getByTestId("ui-report-export")).toBeTruthy();
    expect(screen.getByTestId("ui-report-artifact-download-shot.png").textContent).toContain("下载截图");
  });

  it("无 api:run:read：制品下载钮不渲染（无权限不摆按钮），导出仍可用", async () => {
    mockBackend({
      detail: {
        artifacts: [{ step_key: "s1", kind: "SCREENSHOT", ref: "r-1/shot.png", bytes: 10, created_at: null }],
      },
    });
    renderPage({ perms: ["ui:report:read"] });
    await openDrawer();
    expect(screen.queryByTestId("ui-report-artifact-download-shot.png")).toBeNull();
    expect(screen.getByTestId("ui-report-export")).toBeTruthy();
  });

  it("批量移除：勾选后走 POST /ui-reports/batch-hide（hidden 投影，不物理删）", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getAllByTestId("ui-report-open").length).toBe(1));
    const box = document.querySelector<HTMLInputElement>(
      '.ant-table-tbody tr.ant-table-row input[type="checkbox"]');
    expect(box).toBeTruthy();
    fireEvent.click(box as HTMLElement);
    await waitFor(() => expect(screen.getAllByTestId("batch-menu-trigger").length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByTestId("batch-menu-trigger")[0] as HTMLElement);
    await screen.findByTestId("ui-report-batch-bar");
    fireEvent.click(await screen.findByTestId("ui-report-batch-hide"));
    const modal = await waitFor(() => {
      const m = confirmModal("移除选中的 1 篇报告");
      expect(m).toBeTruthy();
      return m;
    });
    expect(modal.textContent).toContain("不物理删除");
    fireEvent.click(modal.querySelector(".ant-btn-primary") as Element);
    await waitFor(() => {
      const c = postCalls.find((p) => p.url === "/api/v1/ui-reports/batch-hide");
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({ project_id: "p1", run_ids: ["r-1"] });
    });
  });

  it("ui_scenario 报告：详情如实标「场景」且不编用例链接；queued 行给停止入口（按 ui:scenario:run 判权）", async () => {
    mockBackend({
      items: [{
        id: "r-s1", subject_id: "sc-1", subject_name: "登录场景", trigger: "schedule",
        subject_type: "ui_scenario", env_name: "本地", created_by_name: "张三",
        status: "queued", stats: null, pass_rate: null, elapsed_ms: null,
        started_at: "2026-12-13T02:00:00",
      }],
      detail: { subject_type: "ui_scenario", status: "queued" },
    });
    renderPage({ perms: ["ui:report:read", "ui:scenario:run", "ui:case:read"] });
    await waitFor(() => expect(screen.getAllByTestId("ui-reports-row-actions-more").length).toBe(1));
    fireEvent.click(screen.getByTestId("ui-reports-row-actions-more"));
    fireEvent.click(await screen.findByTestId("ui-report-stop-r-s1"));
    const modal = await waitFor(() => {
      const m = confirmModal("停止执行中");
      expect(m).toBeTruthy();
      return m;
    });
    fireEvent.click(modal.querySelector(".ant-btn-primary") as Element);
    await waitFor(() => {
      const c = postCalls.find((p) => p.url === "/api/v1/runs/r-s1/cancel");
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({ project_id: "p1" });
    });
    fireEvent.click(screen.getAllByTestId("ui-report-open")[0] as HTMLElement);
    const drawer = await screen.findByTestId("ui-report-drawer");
    await waitFor(() => expect(drawer.textContent).toContain("场景"));
    expect(screen.queryByTestId("ui-report-case-link")).toBeNull();
  });
});

// D834：后端 report_list 本轮补出的 created_at / finished_at 必须真上屏 —— 列头名不能再
// 用「创建时间」谎称那一格是 started_at（模板 time 槽 = 「开始时间」），真的创建/结束时间
// 是默认收起的两个新列，勾回后画 fmtTime 的东八区时刻，null 走 NO_DATA。
// D1081：列序与默认可见集对齐 MS UI 报告表头 —— 报告类型回默认可见，开始时间改默认收起；
// 表头序 = 名称 / 报告类型 / 创建人 / 创建时间 / 结束时间 / 触发方式 / 状态 / 通过率 / 操作。
describe("D834 UI 报告列表补创建时间/结束时间列", () => {
  it("默认显示报告类型、收起开始时间；勾回创建时间/结束时间后画东八区时刻，finished_at null 画「-」", async () => {
    localStorage.clear();
    mockBackend({
      items: [
        {
          id: "r-done", subject_id: "c-1", subject_name: "登录后下单成功", trigger: "manual",
          env_name: "本地", created_by_name: "张三", status: "failed",
          stats: { total: 3, pass: 1, fail: 2, skip: 0 }, pass_rate: 1 / 3, elapsed_ms: 4200,
          started_at: "2026-11-16T02:00:00", created_at: "2026-11-16T01:58:00",
          finished_at: "2026-11-16T02:01:40",
        },
        {
          id: "r-run", subject_id: "c-1", subject_name: "仍在跑的那条", trigger: "manual",
          env_name: "本地", created_by_name: "张三", status: "running",
          stats: null, pass_rate: null, elapsed_ms: null,
          started_at: "2026-11-16T02:00:00", created_at: "2026-11-16T01:59:00",
          finished_at: null,
        },
      ],
    });
    renderPage();
    await waitFor(() => expect(screen.getAllByTestId("ui-reports-row").length).toBe(2));
    const thead = () => document.querySelector(".ant-table-thead")?.textContent ?? "";
    // D1081：默认可见 6 根数据列 = 名称 / 报告类型 / 创建人 / 触发方式 / 状态 / 通过率。
    expect(thead()).toContain("报告类型");
    expect(thead()).not.toContain("开始时间");
    expect(thead()).not.toContain("创建时间");
    expect(thead()).not.toContain("结束时间");
    // D1081：表头序 = MS UI 报告列序（词表只认「名称/报告类型/创建人/…/操作」，去掉勾选空头）。
    const heads = screen.getAllByRole("columnheader").map((n) => (n.textContent ?? "").trim()).filter(Boolean);
    expect(heads).toEqual(["名称", "报告类型", "创建人", "触发方式", "状态", "通过率", "操作"]);
    fireEvent.click(await screen.findByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    const boxes = within(panel).getAllByRole("checkbox") as HTMLInputElement[];
    const labels = boxes.map((b) => (b.closest("label")?.textContent ?? "").trim());
    // D1081：列设置面板与表头同一份 MS 列序（含 ops 之前的全部可勾列）。
    expect(labels).toEqual([
      "名称", "报告类型", "创建人", "创建时间", "结束时间", "触发方式", "状态", "通过率",
      "耗时", "环境", "开始时间",
    ]);
    fireEvent.click(boxes[labels.indexOf("创建时间")]);
    await waitFor(() => expect(thead()).toContain("创建时间"));
    const boxes2 = within(panel).getAllByRole("checkbox") as HTMLInputElement[];
    const labels2 = boxes2.map((b) => (b.closest("label")?.textContent ?? "").trim());
    fireEvent.click(boxes2[labels2.indexOf("结束时间")]);
    await waitFor(() => expect(thead()).toContain("结束时间"));
    const rows = screen.getAllByTestId("ui-reports-row");
    expect(within(rows[0]).getByTestId("ui-report-col-created").textContent).toBe("2026-11-16 09:58:00");
    expect(within(rows[0]).getByTestId("ui-report-col-finish").textContent).toBe("2026-11-16 10:01:40");
    expect(within(rows[1]).getByTestId("ui-report-col-finish").textContent).toBe(NO_DATA);
    expect(within(rows[1]).getByTestId("ui-report-col-created").textContent).toBe("2026-11-16 09:59:00");
  });
});

// D1056：同 D1054 口径——uiReports 详情抽屉标题与分享弹窗标题也读 title（重命名）。
// 之前列表已读 title ?? subject_name，点开抽屉标题却仍是 subject_name 快照，改完名像没改。
describe("D1056 UI 报告抽屉标题跟随重命名（title ?? subject_name）", () => {
  /** 分享按钮打开会拉 /share-links?...；在 mockBackend 外套一层只答这一条。 */
  function allowShareList(): void {
    const inner = global.fetch as unknown as (i: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/share-links?")) return deepResp({ items: [] });
      return inner(input, init);
    }));
  }

  it("有 title：抽屉标题显示重命名名，不是 subject_name 快照", async () => {
    mockBackend({ detail: { title: "支付回归·重命名" } });
    renderPage();
    await openDrawer();
    await waitFor(() => expect(document.querySelector(".tp-shell-title")?.textContent)
      .toBe("支付回归·重命名"));
    expect(document.querySelector(".tp-shell-title")?.textContent).not.toBe("登录后下单成功");
    // 对象名快照在数据里没被改写：变的是展示叠加层，不是 run_record。
    expect(screen.getByTestId("ui-report-drawer").textContent).toContain("登录后下单成功");
  });

  it("title 为 null / 缺省 / 纯空白都回落 subject_name 快照名", async () => {
    for (const title of [null, undefined, "   "]) {
      cleanup();
      mockBackend({ detail: { title } });
      renderPage();
      await openDrawer();
      await waitFor(() => expect(document.querySelector(".tp-shell-title")?.textContent)
        .toBe("登录后下单成功"));
    }
  });

  it("分享弹窗标题跟随重命名名，不再是快照名", async () => {
    mockBackend({ detail: { title: "支付回归·重命名" } });
    allowShareList();
    renderPage();
    await openDrawer();
    fireEvent.click(await screen.findByTestId("share-open"));
    await waitFor(() => expect(document.querySelector(".ant-modal-title")?.textContent)
      .toBe("分享：支付回归·重命名"));
    expect(screen.queryByText("分享：登录后下单成功")).toBeNull();
  });
});
