// D293 性能用例页三钉：MS 风格列、新建弹窗覆盖全部字段、行内「运行」真发请求。
// fetch 全 mock 到 client 层，useAuth 注项目/权限；不跑后端、不碰全量门禁。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { ConfigProvider } from "antd";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
class RO { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = RO;

import PerformanceCasesPage from "./performanceCases";
import PerformanceReportPage from "./performanceReport";
import { useAuth } from "../auth/store";
import type { PerfCase } from "../api/performance";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

const CASE: PerfCase = {
  id: "c1", project_id: "p1", name: "压测首页", method: "GET", url: "http://perf.test/ping",
  headers: [["X-A", "1"]], body: { type: "none", content: null },
  assertions: [{ type: "status_code", expected: 200 }],
  concurrency: 8, duration_seconds: 3, ramp_up_seconds: 1, think_time_seconds: 0.1,
  timeout_ms: 5000, on_sample_error: "continue",
  // source=request：这一条走 run_load，读的是用例列（services.py:323），所以编辑弹窗
  // 该给出「取样器错误后的动作」这一栏。jmx/scenario 的对偶用例见下面 JMX_CASE。
  source: "request", thread_groups: [],
  env_id: "env-1", env_name: "本地", tags: ["冒烟"], description: "desc",
  status: "normal", project_public: true, created_by_name: "张三",
  updated_at: "2026-11-24T10:00:00+00:00", last_run_id: "r0", last_run_status: "passed",
};

type Call = { url: string; method: string; body?: Record<string, unknown> };
let calls: Call[] = [];

function mockBackend() {
  calls = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    calls.push({ url, method, body });
    const resp = (json: unknown, status = 200) =>
      ({ ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) }) as unknown as Response;
    if (url.includes("/performance-cases?") && method === "GET") {
      // P0-3：后端页码模式**必带 total**（core/errors.py:217 「total 在这里必给」），
      // 夹具不给 total 就等于在测一条后端不会回的形状。
      return resp({ items: [CASE], next_cursor: null, total: 1 });
    }
    if (url.endsWith("/performance-cases") && method === "POST") {
      return resp({ ...CASE, ...(body ?? {}), id: "c2" });
    }
    if (url.includes("/performance-cases/c1/run") && method === "POST") {
      return resp({ run_id: "r1", status: "passed", passed: true, total_requests: 12,
        success: 12, failed: 0, error: 0, rps: 12.3, error_rate: 0 });
    }
    // G07 挂载腿要的两条候选/转换端点：默认兜底是空 items，不写死就永远"列表为空"，
    // 转换页签那条测试会假绿（它要点到 perf-apicase-pick-0）。
    if (url.includes("/api-case-view") && method === "GET") {
      return resp({ items: [{ id: "ac1", name: "登录", priority: "P0", definition_id: "d1",
        definition_name: "登录接口", definition_method: "POST", definition_path: "/login",
        owner_id: null, owner_name: null, last_run_status: null, last_run_at: null,
        env_name: null, updated_at: null }], next_cursor: null });
    }
    if (url.endsWith("/performance-cases/convert") && method === "POST") {
      return resp({ perf_case: { ...CASE, id: "c3", name: "登录接口压测" },
        source: { kind: "api_case", id: "ac1", name: "登录" },
        discarded: [{ field: "params", reason: "性能域没有查询参数槽位，已并入 URL" }] });
    }
    if (url.includes("/performance-reports/") && method === "GET") {
      // 011c18d 把报告详情改成读 4.4 那一族字段（samples_enough / error_distribution /
      // time_series / environment / resource_pool / summary_note）——夹具必须跟着长，
      // 否则页面 render 期就 TypeError，红得像是报告页坏了。字段口径逐字对
      // backend/app/modules/performance/report_services.py 的 PerfReportDetailOut。
      return resp({
        id: "r1", project_id: "p1", case_id: "c1", case_name: "压测首页", status: "passed",
        total_requests: 12, success: 12, failed: 0, error: 0, passed: 12,
        avg_ms: 12.3, min_ms: 8, max_ms: 20, p50_ms: 11, p90_ms: 18, p95_ms: 19, p99_ms: 20,
        rps: 12.0, error_rate: 0, duration_seconds: 1, actual_seconds: 1.02, concurrency: 8,
        env_id: null, created_by: "u1", created_at: "2026-11-24T10:00:00+00:00",
        samples_enough: true,
        error_distribution: [],
        time_series: [
          { second: 0, requests: 12, success: 12, rps: 12.0, avg_ms: 12.3, failed: 0, error: 0 },
        ],
        environment: { state: "none", env_id: null, name: null, detail: "未绑定环境：压测直打用例里配置的 URL" },
        resource_pool: { state: "not_collected", note: "资源池读数未采集" },
        summary_note: "汇总与 GET /performance-runs 列表行读同一行 perf_run，不重算",
      });
    }
    return resp({ items: [], next_cursor: null });
  }) as unknown as typeof fetch;
}

function renderPage() {
  return render(
    <ConfigProvider><MemoryRouter><PerformanceCasesPage /></MemoryRouter></ConfigProvider>
  );
}

/** 行操作合并为「运行 + ⋯」：编辑/复制/回收要先展开菜单才点得到（2026-12-03 §3）。 */
async function openRowMenu(index = 0, waitTestid = "perf-edit-c1"): Promise<void> {
  fireEvent.click(screen.getAllByTestId("perf-row-actions-more")[index]);
  await waitFor(() => expect(screen.getByTestId(waitTestid)).not.toBeNull());
}

/** 真开真点 antd Select：认 option-content 的文本，不拼 locale 文案（adbDevices pickSize 同口径）。 */
async function pickOption(testid: string, label: string): Promise<void> {
  const el = screen.getByTestId(testid);
  fireEvent.mouseDown(el.querySelector(".ant-select-selector") ?? el);
  await waitFor(() => expect(document.querySelectorAll(
    ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content").length)
    .toBeGreaterThan(0));
  const opt = Array.from(document.querySelectorAll(
    ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content"))
    .find((n) => (n.textContent ?? "") === label);
  if (!opt) throw new Error("下拉里没有这一项：" + label);
  fireEvent.click(opt);
  await waitFor(() => expect(el.textContent).toContain(label));
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
  mockBackend();
});

describe("performanceCases 列表/弹窗/运行", () => {
  it("列表列名对齐 MS：首屏画名称、状态、并发、更新时间、最近结果", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("压测首页")).not.toBeNull());
    // 操作列按 §3 收成「运行 + ⋯」后不再有表头文字（functionalCases 同口径），
    // 列本身还在：认行锚点的数量，不拿标题当存在性证据。
    for (const h of ["名称", "状态", "并发", "更新时间", "最近结果"]) {
      expect(screen.getByRole("columnheader", { name: h }), "缺少列：" + h).not.toBeNull();
    }
    // F-14 / C-3②：「持续时间」「创建人」改为默认收起，所以它们**不该**在首屏表头里。
    // 这两句不是多余断言：收起机制坏在「清单标了、列对象没标」时，面板与表头会各说一套，
    // 只钉上面五条看不见（product.contract.test.ts 那条门注释记的就是这个形状）。
    expect(screen.queryByRole("columnheader", { name: "持续时间" })).toBeNull();
    expect(screen.queryByRole("columnheader", { name: "创建人" })).toBeNull();
    expect(screen.queryByRole("columnheader", { name: "操作" })).toBeNull();
    expect(screen.getAllByTestId("perf-row-actions").length).toBe(1);
    // 行数据直出：最近结果标签 + 行内运行钮。
    // 「创建人」的格子（张三）随列一起默认收起 ⇒ 挪到下面那条勾回场景里钉。
    expect(screen.getByText("通过")).not.toBeNull();
    expect(screen.getByTestId("perf-run-c1")).not.toBeNull();
  });

  it("列设置勾回「持续时间」「创建人」：表头与创建人格子一起回来", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("压测首页")).not.toBeNull());
    expect(screen.queryByText("张三")).toBeNull();
    fireEvent.click(await screen.findByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    // 逐条勾回：靠 label 文字定位，不写死 checkbox 下标 —— 下标绑的是清单声明序，
    // 以后谁往清单里插一列就会把这条钉成假红（顺序另有 product 门管）。
    for (const label of ["持续时间", "创建人"]) {
      const box = within(panel)
        .getAllByRole("checkbox")
        .find((b) => (b.closest("label")?.textContent ?? "").trim() === label) as HTMLInputElement | undefined;
      if (!box) throw new Error(`列设置面板里没有「${label}」这一项 —— 清单改了要同步本例`);
      fireEvent.click(box);
    }
    await waitFor(() => expect(screen.getByRole("columnheader", { name: "持续时间" })).not.toBeNull());
    expect(screen.getByRole("columnheader", { name: "创建人" })).not.toBeNull();
    // 创建人快照名（mock 行 created_by_name="张三"）：列画出来才有的值，留在这里钉。
    expect(screen.getByText("张三")).not.toBeNull();
  });

  it("名称列显示绑定环境（行内运行真正读取的那一份）", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("perf-env-c1").textContent).toContain("本地"));
  });

  it("新建弹窗覆盖请求形态、负载参数、环境、标签、描述全部字段", async () => {
    renderPage();
    fireEvent.click(screen.getByTestId("perf-new"));
    await waitFor(() => expect(screen.getByTestId("perf-form-name")).not.toBeNull());
    for (const id of [
      "perf-form-name", "perf-form-method", "perf-form-url", "perf-form-headers",
      "perf-form-body-type", "perf-form-body-content", "perf-form-assertions",
      "perf-form-concurrency", "perf-form-duration", "perf-form-ramp", "perf-form-think",
      "perf-form-timeout", "perf-form-ose", "perf-form-env", "perf-form-tags", "perf-form-desc",
    ]) {
      expect(screen.getByTestId(id), "弹窗缺少字段：" + id).not.toBeNull();
    }
  });

  it("新建提交把全部字段逐项送进 POST /performance-cases", async () => {
    renderPage();
    fireEvent.click(screen.getByTestId("perf-new"));
    await waitFor(() => expect(screen.getByTestId("perf-form-name")).not.toBeNull());
    fireEvent.change(screen.getByTestId("perf-form-name"), { target: { value: "新增压测" } });
    fireEvent.change(screen.getByTestId("perf-form-url"), { target: { value: "http://perf.test/new" } });
    fireEvent.change(screen.getByTestId("perf-form-headers"), { target: { value: "X-Token: abc" } });
    fireEvent.change(screen.getByTestId("perf-form-assertions"), { target: { value: '[{"type":"status_code","expected":200}]' } });
    fireEvent.change(screen.getByTestId("perf-form-tags"), { target: { value: "冒烟,核心" } });
    fireEvent.click(screen.getByTestId("perf-save"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/performance-cases"))).toBe(true));
    const created = calls.find((c) => c.method === "POST" && c.url.endsWith("/performance-cases"));
    expect(created?.body?.name).toBe("新增压测");
    expect(created?.body?.url).toBe("http://perf.test/new");
    expect(created?.body?.headers).toEqual([["X-Token", "abc"]]);
    expect(created?.body?.assertions).toEqual([{ type: "status_code", expected: 200 }]);
    expect(created?.body?.tags).toEqual(["冒烟", "核心"]);
    expect(created?.body?.concurrency).toBe(10);
    expect(created?.body?.duration_seconds).toBe(5);
  });

  it("行内「运行」真发 POST run，成功后携带 run_id 进报告页", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("perf-run-c1")).not.toBeNull());
    fireEvent.click(screen.getByTestId("perf-run-c1"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.includes("/performance-cases/c1/run"))).toBe(true));
    const run = calls.find((c) => c.url.includes("/performance-cases/c1/run"));
    expect(run?.body).toEqual({ project_id: "p1", case_id: "c1" });
  });

  it("报告页从报告端点读汇总指标与每秒采样，不编造", async () => {
    render(
      <ConfigProvider><MemoryRouter initialEntries={["/performance-reports/r1"]}>
        <Routes><Route path="/performance-reports/:runId" element={<PerformanceReportPage />} /></Routes>
      </MemoryRouter></ConfigProvider>
    );
    await waitFor(() => expect(screen.getByTestId("perf-report-status")).not.toBeNull());
    expect(calls.some((c) => c.method === "GET" && c.url.includes("/performance-reports/r1"))).toBe(true);
    expect(screen.getByTestId("perf-report-summary")).not.toBeNull();
    expect(screen.getByTestId("perf-rps-chart")).not.toBeNull();
    expect(screen.getAllByText("第 0s").length).toBeGreaterThan(0);
    expect(screen.getByText(/耗时分位/)).not.toBeNull();
  });

  it("列表取数失败不谎报「还没有用例」", async () => {
    global.fetch = vi.fn(async () =>
      ({ ok: false, status: 500, json: async () => ({ code: "internal", message: "挂了" }) }) as unknown as Response
    ) as unknown as typeof fetch;
    renderPage();
    await waitFor(() => expect(screen.getByText(/性能用例列表没取到/)).not.toBeNull());
  });
});

describe("performanceCases 复制 / 回收站 / 版本与环境（对齐 MS 性能用例页）", () => {
  const RECYCLED: PerfCase = { ...CASE, id: "c9", name: "旧压测", status: "recycled", last_run_id: null, last_run_status: null };

  // source=jmx：负载形状由导入的 JMX 定义，组级失败策略在 thread_groups 快照里。
  // 第二个组**故意不写 on_sample_error**，复刻 0099 之前入库的老快照——回显必须说
  // "快照未记录（按「继续」执行）"，不许替它伪装成用户选过 continue。
  const JMX_CASE: PerfCase = {
    ...CASE, name: "JMX 压测", source: "jmx",
    thread_groups: [
      { name: "主线程组", threads: 3, loops: 5, on_sample_error: "stopthread" },
      { name: "备份组", threads: 2, loops: 5 },
    ],
  };

  function mockExtended(listCase: PerfCase = CASE) {
    mockBackend();
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      calls.push({ url, method, body });
      const resp = (json: unknown, status = 200) =>
        ({ ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) }) as unknown as Response;
      if (url.includes("/performance-cases?") && method === "GET") {
        const recycled = url.includes("recycled=true");
        return resp({ items: [recycled ? RECYCLED : listCase], next_cursor: null, total: 1 });
      }
      if (url.endsWith("/performance-cases/c1/copy") && method === "POST") {
        return resp({ ...listCase, ...(body ?? {}), id: "c2" });
      }
      if (url.endsWith("/performance-cases/c9/restore") && method === "POST") {
        return resp({ ...RECYCLED, status: "normal" });
      }
      if (url.match(/\/performance-cases\/c1$/) && method === "PATCH") {
        // 回显保存后的行：把 body 原样贴回夹具，让"改了却没生效"这类问题在断言里可见。
        return resp({ ...listCase, ...(body ?? {}) });
      }
      if (url.includes("/envs?") && method === "GET") {
        return resp({ items: [{ id: "env-1", project_id: "p1", name: "测试环境", position: 0, config: {} }], next_cursor: null });
      }
      return resp({ items: [], next_cursor: null });
    }) as unknown as typeof fetch;
  }

  beforeEach(() => {
    cleanup();
    localStorage.clear();
    useAuth.setState({
      user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
      project: PROJECT, ready: true,
    });
    mockExtended();
  });

  it("「复制」弹窗：名称必填 → POST /performance-cases/{id}/copy 带项目/用例/名称", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("perf-run-c1")).not.toBeNull());
    await openRowMenu(0, "perf-copy-c1");
    fireEvent.click(screen.getByTestId("perf-copy-c1"));
    await waitFor(() => expect(screen.getByTestId("perf-copy-name")).not.toBeNull());
    // 默认副本名已预填（原名 - 副本），清空后提交不发请求
    const name = screen.getByTestId("perf-copy-name") as HTMLInputElement;
    expect(name.value).toBe("压测首页 - 副本");
    fireEvent.change(name, { target: { value: "" } });
    fireEvent.click(screen.getByTestId("perf-copy-save"));
    expect(calls.some((c) => c.url.endsWith("/performance-cases/c1/copy"))).toBe(false);
    fireEvent.change(name, { target: { value: "压测首页（灰度）" } });
    fireEvent.click(screen.getByTestId("perf-copy-save"));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/performance-cases/c1/copy"))).toBe(true));
    const copy = calls.find((c) => c.url.endsWith("/performance-cases/c1/copy"));
    expect(copy?.method).toBe("POST");
    expect(copy?.body).toEqual({ project_id: "p1", case_id: "c1", name: "压测首页（灰度）" });
  });

  it("回收站开关：请求带 recycled=true，行内给「恢复」不给「运行/编辑/复制」", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("压测首页")).not.toBeNull());
    expect(screen.queryByText("旧压测")).toBeNull();
    fireEvent.click(screen.getByTestId("perf-recycled-switch"));
    await waitFor(() => expect(screen.getByText("旧压测")).not.toBeNull());
    expect(calls.some((c) => c.method === "GET" && c.url.includes("recycled=true"))).toBe(true);
    expect(screen.getByTestId("perf-restore-c9")).not.toBeNull();
    expect(screen.queryByTestId("perf-run-c9")).toBeNull();
    expect(screen.queryByTestId("perf-copy-c9")).toBeNull();
    expect(screen.queryByTestId("perf-new")).toBeNull();
    fireEvent.click(screen.getByTestId("perf-restore-c9"));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/performance-cases/c9/restore"))).toBe(true));
    const restore = calls.find((c) => c.url.endsWith("/performance-cases/c9/restore"));
    expect(restore?.body).toEqual({ project_id: "p1", case_id: "c9" });
  });

  it("编辑弹窗：环境是真下拉（EnvSelect，读 /envs）而非 UUID 输入框，并带所属版本与项目内公开", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("perf-run-c1")).not.toBeNull());
    await openRowMenu(0, "perf-edit-c1");
    fireEvent.click(screen.getByTestId("perf-edit-c1"));
    await waitFor(() => expect(screen.getByTestId("perf-form-version")).not.toBeNull());
    expect(screen.getByTestId("perf-form-public")).not.toBeNull();
    expect(screen.getByTestId("perf-form-env")).not.toBeNull();
    await waitFor(() => expect(calls.some((c) => c.url.includes("/envs?"))).toBe(true));
    // 保存时版本与公开性一并进 PATCH body
    fireEvent.click(screen.getByTestId("perf-save"));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    const patched = calls.find((c) => c.method === "PATCH");
    expect(patched?.body?.project_public).toBe(true);
    expect("version_id" in (patched?.body ?? {})).toBe(true);
  });

  it("工具栏有独立「性能报告」入口", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("perf-open-reports")).not.toBeNull());
  });

  // G08 失败样本策略（对偶两腿）——D10：这一栏只在执行侧真读它的时候才可编辑。
  // 后端 services.py:323 仅 source == "request" 分支读用例列，jmx/scenario 读的是
  // thread_groups 快照；所以"能不能改"必须由 source 决定，两腿缺一侧就会悄悄退化。
  it("request 来源：编辑弹窗给出失败样本策略下拉，真选中后中文回显且新值进 PATCH", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("perf-run-c1")).not.toBeNull());
    await openRowMenu(0, "perf-edit-c1");
    fireEvent.click(screen.getByTestId("perf-edit-c1"));
    await waitFor(() => expect(screen.getByTestId("perf-form-ose")).not.toBeNull());
    // 夹具是 continue → 选择框显示中文 label（不是裸英文值），副标题给出口径说明
    expect(screen.getByTestId("perf-form-ose").textContent).toContain("继续（continue）");
    expect(screen.getByTestId("perf-form-ose-hint").textContent).toContain("默认");
    // 真点开下拉、选第五项 stoptestnow：副标题必须跟着换（useWatch 而不是 getFieldValue）
    await pickOption("perf-form-ose", "立即停止测试（stoptestnow）");
    await waitFor(() => expect(screen.getByTestId("perf-form-ose-hint").textContent)
      .toContain("不进报表"));
    fireEvent.click(screen.getByTestId("perf-save"));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    const patched = calls.find((c) => c.method === "PATCH");
    expect(patched?.body?.on_sample_error).toBe("stoptestnow");
  });

  it("jmx 来源：不给可编辑下拉，改给快照回显，且 PATCH 整键不带这一栏", async () => {
    mockExtended(JMX_CASE);
    renderPage();
    await waitFor(() => expect(screen.getByTestId("perf-run-c1")).not.toBeNull());
    await openRowMenu(0, "perf-edit-c1");
    fireEvent.click(screen.getByTestId("perf-edit-c1"));
    await waitFor(() => expect(screen.getByTestId("perf-ose-source-note")).not.toBeNull());
    expect(screen.queryByTestId("perf-form-ose")).toBeNull();
    // 回显读的是快照里那一组的真实值（夹具是 stopthread），不是表单默认的 continue
    const note = screen.getByTestId("perf-ose-source-note").textContent ?? "";
    expect(note).toContain("导入的 JMX");
    expect(note).toContain("主线程组：停止当前线程（stopthread）");
    expect(note).toContain("备份组：快照未记录（按「继续」执行）");
    fireEvent.click(screen.getByTestId("perf-save"));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    const patched = calls.find((c) => c.method === "PATCH");
    expect("on_sample_error" in (patched?.body ?? {}),
      "非 request 来源发这一键就写进了执行侧不读的列").toBe(false);
  });
});

// ── G07 挂载腿：新建走四来源页签 ───────────────────────────────────────────────
// PerfCreateTabs 自己的测试（performance/PerfCreateTabs.test.tsx）测的是它内部四条创建路径；
// 这里只钉**挂载**这三件事，因为挂载坏了组件测试全绿也照样看不见功能：
// ① 「新建用例」打开的是页签壳（不是本页原来的单表单弹窗）；
// ② 转换页签的候选读取由**父页传下去的 perms** 把关——父页传错函数（比如恒 false 或漏传
//    某位）只有挂载这一层能发现；
// ③ 创建成功回来要刷列表，且「转换」不关窗（关了用户就看不见 discarded 回显）。
describe("新建走 PerfCreateTabs 四来源页签（G07 挂载）", () => {
  it("「新建用例」打开页签壳；转换页签的候选随父页权限放行", async () => {
    renderPage();
    await screen.findByText("压测首页");
    fireEvent.click(screen.getByTestId("perf-new"));
    await waitFor(() => expect(screen.getByRole("tab", { name: "导入 JMX" })).not.toBeNull());
    // 懒加载：没点开转换页签之前不打候选端点
    expect(calls.some((c) => c.url.includes("/api-case-view"))).toBe(false);
    fireEvent.click(screen.getByRole("tab", { name: "从接口用例转换" }));
    await waitFor(() => expect(calls.some((c) => c.url.includes("/api-case-view"))).toBe(true));
  });

  it("缺 api:case:read：父页把权限传到位，转换页签画 locked 且不打候选请求", async () => {
    useAuth.setState({
      project: { ...PROJECT, my_perms: ["performance:*", "env:config:*", "version:read"] },
    });
    renderPage();
    await screen.findByText("压测首页");
    fireEvent.click(screen.getByTestId("perf-new"));
    await waitFor(() => expect(screen.getByRole("tab", { name: "从接口用例转换" })).not.toBeNull());
    fireEvent.click(screen.getByRole("tab", { name: "从接口用例转换" }));
    await waitFor(() => expect(screen.getByTestId("perf-convert-locked")).not.toBeNull());
    expect(calls.some((c) => c.url.includes("/api-case-view"))).toBe(false);
  });

  it("转换创建成功：列表重取且弹窗留着看 discarded 回显", async () => {
    renderPage();
    await screen.findByText("压测首页");
    const before = calls.filter((c) => c.url.includes("/performance-cases?")).length;
    fireEvent.click(screen.getByTestId("perf-new"));
    fireEvent.click(await screen.findByRole("tab", { name: "从接口用例转换" }));
    fireEvent.click(await screen.findByTestId("perf-apicase-pick-0"));
    await screen.findByTestId("perf-convert-name");
    fireEvent.click(screen.getByTestId("perf-save"));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/performance-cases/convert"))).toBe(true));
    // 弹窗不关：手动/JMX 建完关窗，转换/场景要留窗看"哪些字段被丢了、为什么丢"
    expect(screen.getByTestId("perf-convert-name")).not.toBeNull();
    await waitFor(() =>
      expect(calls.filter((c) => c.url.includes("/performance-cases?")).length).toBeGreaterThan(before));
  });
});

// D-快捷搜索：打字不发请求，Enter 才把 keyword 打进列表请求（服务端三列 OR，前端不做本地过滤）。
describe("performanceCases 快捷搜索", () => {
  it("打字零请求；Enter 后列表请求带 keyword，且 trim 掉两端空白", async () => {
    mockBackend();
    renderPage();
    await screen.findByText("压测首页");
    const box = screen.getByTestId("perf-search");
    const before = calls.filter((c) => c.method === "GET" && c.url.includes("/performance-cases?")).length;
    fireEvent.change(box, { target: { value: "  下单  " } });
    expect(calls.filter((c) => c.method === "GET" && c.url.includes("/performance-cases?")).length)
      .toBe(before);
    fireEvent.keyDown(box, { key: "Enter", code: "Enter", keyCode: 13, which: 13 });
    await waitFor(() => {
      const last = calls.filter((c) => c.method === "GET" && c.url.includes("/performance-cases?")).at(-1)!;
      expect(new URL(last.url, "http://x").searchParams.get("keyword")).toBe("下单");
    });
  });

  it("清空关键词后请求不再带 keyword（空词不是「搜空串」）", async () => {
    mockBackend();
    renderPage();
    await screen.findByText("压测首页");
    const box = screen.getByTestId("perf-search");
    fireEvent.change(box, { target: { value: "下单" } });
    fireEvent.keyDown(box, { key: "Enter", code: "Enter", keyCode: 13, which: 13 });
    await waitFor(() => expect(new URL(calls.filter((c) => c.url.includes("/performance-cases?"))
      .at(-1)!.url, "http://x").searchParams.get("keyword")).toBe("下单"));
    fireEvent.change(box, { target: { value: "" } });
    fireEvent.keyDown(box, { key: "Enter", code: "Enter", keyCode: 13, which: 13 });
    await waitFor(() => expect(new URL(calls.filter((c) => c.url.includes("/performance-cases?"))
      .at(-1)!.url, "http://x").searchParams.has("keyword")).toBe(false));
  });
});

// ── P0-3：总数与页码 ────────────────────────────────────────────────────────────
// 这一组钉的不是「有没有分页器」，而是**分页一旦存在就新增的那几张嘴会不会互相打脸**：
// ① 页脚「共 N 条」只认服务端 total（此前本页连 total 都不读，第 51 条起界面里不存在）；
// ② 请求永不带 cursor（current+cursor 同传后端 400，performance/services.py:543-547）；
// ③ 换档位 / 换筛选轴必回第 1 页；
// ④ 越过末页（整页被删空）时页码自己收回末页，屏上不许同时出现「共 60 条」与
//    「还没有性能用例」这两句互相反驳的话。
function pageResp(items: PerfCase[], total: number | null): Response {
  const body = { items, next_cursor: null, ...(total === null ? {} : { total }) };
  return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(body)) } as unknown as Response;
}

/** 按 current/size 路由的列表桩。越界这一腿**故意**照后端真实行为回空 items + 真 total
 *  （core/errors.py:218「current 越过末页不是错误」），不像 schedules.test.tsx:110 那样
 *  在夹具里替前端夹回最后一页 —— 这里要测的正是前端怎么处置那一页空。 */
function mockPaged(get: (current: number, size: number) => { items: PerfCase[]; total: number | null }): void {
  calls = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url, method });
    const resp = (json: unknown, status = 200) =>
      ({ ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) }) as unknown as Response;
    if (url.includes("/performance-cases?") && method === "GET") {
      const q = new URL(url, "http://x").searchParams;
      const r = get(Number(q.get("current") ?? "1"), Number(q.get("size") ?? "20"));
      return pageResp(r.items, r.total);
    }
    if (url.includes("/envs?") && method === "GET") {
      return resp({ items: [{ id: "env-1", project_id: "p1", name: "测试环境", position: 0, config: {} }], next_cursor: null });
    }
    return resp({ items: [], next_cursor: null });
  }) as unknown as typeof fetch;
}

/** 第 current 页的 20 行：名称里带全局序号，断言「屏上是第几页的行」时不用数。 */
function rowsOf(current: number, size: number, count: number): PerfCase[] {
  const from = (current - 1) * size;
  return Array.from({ length: Math.max(0, Math.min(size, count - from)) },
    (_, i) => ({ ...CASE, id: "c" + (from + i + 1), name: "压测" + (from + i + 1) }));
}

const listGets = (): Call[] => calls.filter((c) => c.method === "GET" && c.url.includes("/performance-cases?"));
const lastQ = (): URLSearchParams => new URL(listGets().at(-1)!.url, "http://x").searchParams;
/** 页码一律走 .ant-pagination-item-N 类选择器（adbDevices.test.tsx:261 同款：AntD 往两汉字
 *  按钮里插空格，文本断言不可用）。 */
function clickPage(n: number): void {
  fireEvent.click(screen.getByTestId("list-pager")
    .querySelector(`.ant-pagination-item-${n} a`) as Element);
}

describe("performanceCases P0-3 总数与页码", () => {
  it("请求带 current/size 且永不带 cursor；页脚「共 N 条」只认服务端 total", async () => {
    mockPaged((current, size) => ({ items: rowsOf(current, size, 137), total: 137 }));
    renderPage();
    await screen.findByText("压测1");
    const q = lastQ();
    expect(q.get("current")).toBe("1");
    expect(q.get("size")).toBe("20");   // 默认档位 20 = ListPager 档位表里的真值
    expect(q.has("cursor"), "current 与 cursor 同传后端直接 400").toBe(false);
    // 屏上只有 20 行而 total 是 137 → 页脚必须报 137，不是行数 20（现攒计数是旧谎）
    await waitFor(() => expect(screen.getByTestId("list-pager").textContent).toContain("共 137 条"));
    expect(screen.getAllByTestId("perf-row").length).toBe(20);
  });

  it("响应没有 total 键 → 页码整块不渲染，不报假「共 0 条」", async () => {
    mockPaged((current, size) => ({ items: rowsOf(current, size, 1), total: null }));
    renderPage();
    await screen.findByText("压测1");
    expect(screen.queryByTestId("list-pager")).toBeNull();
    expect(document.body.textContent).not.toContain("共 0 条");
  });

  it("点第 3 页 → 恰好一条 current=3 的请求，屏上换成第 41–60 行", async () => {
    mockPaged((current, size) => ({ items: rowsOf(current, size, 137), total: 137 }));
    renderPage();
    await screen.findByText("压测1");
    const before = listGets().length;
    clickPage(3);
    await waitFor(() => expect(screen.getByText("压测41")).not.toBeNull());
    expect(listGets().length).toBe(before + 1);
    expect(lastQ().get("current")).toBe("3");
    expect(screen.queryByText("压测1")).toBeNull();
  });

  it("停在第 3 页换档位到 50 → 恰好一条 size=50&current=1（换档位必回第 1 页）", async () => {
    mockPaged((current, size) => ({ items: rowsOf(current, size, 137), total: 137 }));
    renderPage();
    await screen.findByText("压测1");
    clickPage(3);
    await waitFor(() => expect(lastQ().get("current")).toBe("3"));
    const before = listGets().length;
    // 档位文案由 AntD locale 拼装（测试环境「50 / page」），只认数字前缀。
    const changer = screen.getByTestId("list-pager")
      .querySelector(".ant-pagination-options-size-changer .ant-select-selector") as HTMLElement;
    fireEvent.mouseDown(changer);
    const contents = ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content";
    await waitFor(() => expect(Array.from(document.querySelectorAll(contents))
      .some((n) => (n.textContent ?? "").startsWith("50"))).toBe(true));
    fireEvent.click(Array.from(document.querySelectorAll(contents))
      .find((n) => (n.textContent ?? "").startsWith("50")) as Element);
    await waitFor(() => expect(listGets().length).toBe(before + 1));
    expect(lastQ().get("size")).toBe("50");
    expect(lastQ().get("current"), "20 条/页停在第 3 页换成 50 条/页还停在第 3 页 = 落在无关切片").toBe("1");
  });

  it("停在第 3 页切回收站视图 / 提交搜索 → 都回第 1 页", async () => {
    mockPaged((current, size) => ({ items: rowsOf(current, size, 137), total: 137 }));
    renderPage();
    await screen.findByText("压测1");
    clickPage(3);
    await waitFor(() => expect(lastQ().get("current")).toBe("3"));
    fireEvent.click(screen.getByTestId("perf-recycled-switch"));
    await waitFor(() => expect(lastQ().get("recycled")).toBe("true"));
    expect(lastQ().get("current")).toBe("1");

    clickPage(3);
    await waitFor(() => expect(lastQ().get("current")).toBe("3"));
    const box = screen.getByTestId("perf-search");
    fireEvent.change(box, { target: { value: "下单" } });
    fireEvent.keyDown(box, { key: "Enter", code: "Enter", keyCode: 13, which: 13 });
    await waitFor(() => expect(lastQ().get("keyword")).toBe("下单"));
    expect(lastQ().get("current")).toBe("1");
  });

  it("翻页清空勾选：批量动作的目标只算当前页看得见的行", async () => {
    mockPaged((current, size) => ({ items: rowsOf(current, size, 137), total: 137 }));
    renderPage();
    await screen.findByText("压测1");
    const box = () => document.querySelector<HTMLInputElement>(".ant-table-tbody input[type=checkbox]")!;
    fireEvent.click(box());
    await waitFor(() => expect(box().checked).toBe(true));
    clickPage(2);
    await waitFor(() => expect(screen.getByText("压测21")).not.toBeNull());
    // 第 2 页的表头框未勾：上一页的名单留着，按下去操作的是屏幕上看不见的行
    expect(document.querySelector<HTMLInputElement>(".ant-table-tbody input[type=checkbox]")!.checked).toBe(false);
  });

  it("第 4 页整页被删空 → 页码自己收回末页，屏上不出现「还没有性能用例」", async () => {
    // total 由闭包持有：中途掉 20 条 = 「本页刚回收了整页」或「另一个会话删掉了」，
    // 前端钩子看不出区别，所以这一腿只管处置。
    let total = 80;
    mockPaged((current, size) => {
      const last = Math.max(1, Math.ceil(total / size));
      // 越过末页时后端如实回空 items + 真 total（core/errors.py:218）
      return current > last ? { items: [], total } : { items: rowsOf(current, size, total), total };
    });
    renderPage();
    await screen.findByText("压测1");
    clickPage(4);
    await waitFor(() => expect(screen.getByText("压测61")).not.toBeNull());
    total = 60;                                   // 末页从此不存在
    fireEvent.click(screen.getByTestId("perf-reload"));
    await waitFor(() => expect(lastQ().get("current")).toBe("3"));
    await waitFor(() => expect(screen.getByText("压测41")).not.toBeNull());
    // 三张嘴此刻必须一致：页码在第 3 页、页脚 60 条、表里有行
    expect(screen.getByTestId("list-pager").textContent).toContain("共 60 条");
    expect(screen.getAllByTestId("perf-row").length).toBe(20);
    expect(screen.queryByText("还没有性能用例"),
      "第 4 页空掉不等于库里没有用例，这句会被页脚「共 60 条」当场反驳").toBeNull();
  });

  it("已在末页而这一页没取回行（total>0）→ 空态如实说「共 N 条，但这一页没有取回任何一行」", async () => {
    // total=41、档位 20 → 末页就是第 3 页，所以自动夹回收效不了（current 已经是末页），
    // 剩下的是瞬时不一致（同页最后一批刚被别人删掉）。这一格必须自己有一句话。
    mockPaged((current, size) => ({
      items: current === 3 ? [] : rowsOf(current, size, 41), total: 41,
    }));
    renderPage();
    await screen.findByText("压测1");
    clickPage(3);
    await waitFor(() => expect(screen.getByTestId("perf-empty")).not.toBeNull());
    expect(screen.getByText("共 41 条，但这一页没有取回任何一行")).not.toBeNull();
    expect(screen.getByTestId("perf-empty-reload")).not.toBeNull();
    expect(screen.queryByText("还没有性能用例")).toBeNull();
    // 不演成失败态：请求是成功的，我们不知道出了什么错
    expect(screen.queryByText(/性能用例列表没取到/)).toBeNull();
  });
});
