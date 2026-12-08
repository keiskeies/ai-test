// G07 新建性能用例四页签容器 + JMX 导入的组件测试。
// 钉的东西（按红线排）：
//  ① 默认页签是手动新建，perf-form-* 全套与 perf-save 的 POST body 不变——这是
//     performanceCases.test.tsx（leader 冻结）等价性的另一面：挂载补丁换壳不换字段；
//  ② rejected 节点逐条列出且提交被阻断（诚实口径，不允许静默丢）；
//  ③ commit 请求体把预览响应**整体**回传 + load_overrides 按组名匹配（与 jmx_schemas 契约一致）；
//  ④ convert / from-scenario 的 discarded 逐条回显。
// fetch 全 mock 到 client 层；不跑后端、不碰全量门禁。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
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

import PerfCreateTabs from "./PerfCreateTabs";
import { useAuth } from "../../auth/store";
import type { JmxPreview } from "../../api/performance";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

const CASE_OUT = {
  id: "c2", project_id: "p1", name: "下单链路压测（导入）", method: "GET", url: "http://x/a",
  headers: [], body: { type: "none", content: null }, assertions: [],
  concurrency: 500, duration_seconds: 30, ramp_up_seconds: 0, think_time_seconds: 0,
  timeout_ms: 10000, env_id: null, tags: [], description: null,
  status: "normal", project_public: true,
};

/**
 * 预览夹具 = `parse_jmx` 对一份真实形状 JMX 的响应**逐字段照抄**（源数据见
 * backend/tests/test_g07_jmx_audit.py 用的同一份形状；这份 dump 由
 * `JmxPreview.model_dump()` 打出后人工搬进来）。为什么必须照抄：这一页测的是
 * "界面怎么摆后端给的三判定清单"，夹具里的 verdict/reason 一旦是编的，
 * 界面就照着编的那套口径摆——前端绿着教用户一个后端给不出的结论。
 *
 * threads=500 是**故意的**——超过 THREADS_MAX=200，后端预览原样显示、
 * 由 commit 在覆盖合并后拦（jmx_schemas.JmxThreadGroup 头注），前端不许夹取。
 * counts 恒等于 nodes 按 verdict 数出来的结果（jmx.py parse_jmx 尾部就是这么算的），
 * 夹具自己也要满足这条，否则"清单和计数对不上"这种 bug 在夹具里就被养住了。
 */
function cleanPreview(csv: boolean): JmxPreview {
  const groups = [{
    name: "TG-A", threads: 500, ramp_seconds: 0, loops: -1, duration_seconds: 30,
    // 非默认策略是刻意的：JMX 原值那一行要把组级失败动作也露出来，夹具写 continue 就
    // 永远测不出"露的是不是 JMX 里那一个"。
    on_sample_error: "stopthread" as const,
    samplers: [{ name: "A", method: "GET", url: "http://x/a", headers: [],
      body: { type: "none", content: null }, think_ms: 0, assertions: [],
      variables: csv ? ["username"] : [] }],
  }];
  const nodes: JmxPreview["nodes"] = [
    { tag: "TestPlan", name: "计划", verdict: "ignored", reason: "测试计划根节点：结构容器，子节点直接参与解析" },
    { tag: "ThreadGroup", name: "TG-A", verdict: "supported", reason: "500 并发 × 30s（爬坡 0.0s）→ 并发池压测窗口", maps_to: "thread_groups[]" },
    { tag: "HTTPSamplerProxy", name: "A", verdict: "supported", reason: "映射为线程组内的压测请求（method/url/headers/body/断言）", maps_to: "samplers[]" },
    { tag: "CookieManager", name: "cookie", verdict: "ignored", reason: "Cookie 管理器：JMeter 会话内自动带 Cookie；本引擎每请求独立、不跨请求共享 Cookie（语义偏移，无态压测通常等价）" },
  ];
  if (csv) {
    nodes.push({ tag: "CSVDataSet", name: "acct", verdict: "supported", reason: "映射为执行期数据集（按线程轮次分派行）", maps_to: "csv_files[]" });
  }
  return {
    source_file: "plan.jmx",
    thread_groups: groups,
    csv_datasets: csv ? [{ name: "acct", filename: "data/users.csv", basename: "users.csv",
      has_header: true, recycle: true, columns: ["username"] }] : [],
    nodes,
    counts: csv ? { supported: 3, ignored: 2, rejected: 0 } : { supported: 2, ignored: 2, rejected: 0 },
    has_rejects: false,
  };
}

/** 新版 CSVDataSource 是白名单外元素（jmx.py _REJECT_REASONS），拒绝理由照抄后端原句。 */
function rejectedPreview(): JmxPreview {
  const p = cleanPreview(false);
  p.nodes.push({ tag: "CSVDataSource", name: "acct", verdict: "rejected", reason: "新版 CSV Data Source 暂未支持（旧版 CSVDataSet 支持），请在 JMeter 里换回旧元素" });
  p.counts = { supported: 2, ignored: 2, rejected: 1 };
  p.has_rejects = true;
  return p;
}

type Call = { url: string; method: string; body?: Record<string, unknown>; form?: FormData };
let calls: Call[] = [];
/** 让下一次预览返回 rejected 夹具（模拟"这份 JMX 有不支持节点"）。 */
let nextPreviewRejected = false;
/** 让预览夹具带 CSVDataSet 节点（JMX 里有没有数据集由夹具决定，不由请求决定）。 */
let previewHasCsv = false;

function mockBackend(): void {
  calls = [];
  nextPreviewRejected = false;
  previewHasCsv = false;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const isForm = init?.body instanceof FormData;
    const body = !isForm && init?.body
      ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    calls.push({ url, method, body, form: isForm ? init.body as FormData : undefined });
    const resp = (json: unknown, status = 200) =>
      ({ ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) }) as unknown as Response;
    if (url.includes("/files/upload") && method === "POST") {
      const name = (init?.body as FormData).get("name") as string;
      return resp({ id: "f-" + name, project_id: "p1", name, blob: { size: 10 } });
    }
    if (url.endsWith("/performance-cases/import-jmx/preview") && method === "POST") {
      if (nextPreviewRejected) return resp(rejectedPreview());
      if (Array.isArray(body?.csv_files) && (body?.csv_files as unknown[]).length > 0) {
        // 带 CSV 的预览：后端按 basename 读首行把列名回填进 csv_datasets。
        const p = cleanPreview(true);
        p.csv_datasets[0].columns = ["username"];
        return resp(p);
      }
      return resp(previewHasCsv ? cleanPreview(true) : cleanPreview(false));
    }
    if (url.endsWith("/performance-cases/import-jmx") && method === "POST") return resp(CASE_OUT, 201);
    if (url.endsWith("/performance-cases") && method === "POST") return resp({ ...CASE_OUT, ...body });
    if (url.endsWith("/performance-cases/convert") && method === "POST") {
      return resp({ perf_case: { ...CASE_OUT, name: "登录接口压测" },
        source: { kind: "api_case", id: "ac1", name: "登录" },
        discarded: [{ field: "params", reason: "性能域没有查询参数槽位，已并入 URL" },
          { field: "auth", reason: "性能域没有鉴权配置位" }] });
    }
    if (url.endsWith("/performance-cases/from-scenario") && method === "POST") {
      return resp({ perf_case: { ...CASE_OUT, name: "下单场景压测" },
        source: { kind: "scenario", id: "s1", name: "下单场景" },
        discarded: [{ field: "steps", reason: "非 HTTP 步骤不进压测流量" },
          { field: "extractors", reason: "性能域没有变量提取位" }] });
    }
    if (url.includes("/api-case-view") && method === "GET") {
      return resp({ items: [{ id: "ac1", name: "登录", priority: "P0", definition_id: "d1",
        definition_name: "登录接口", definition_method: "POST", definition_path: "/login",
        owner_id: null, owner_name: null, last_run_status: null, last_run_at: null,
        env_name: null, updated_at: null }], next_cursor: null });
    }
    if (url.includes("/scenarios?") && method === "GET") {
      return resp({ items: [{ id: "s1", name: "下单场景", project_id: "p1", status: "normal",
        step_count: 3 }], next_cursor: null });
    }
    return resp({ items: [], next_cursor: null });
  }) as unknown as typeof fetch;
}

function renderTabs(onCreated = vi.fn()): ReturnType<typeof render> {
  return render(
    <ConfigProvider><MemoryRouter>
      <PerfCreateTabs projectId="p1" permsCan={() => true} open
        onClose={() => {}} onCreated={onCreated} />
    </MemoryRouter></ConfigProvider>
  );
}

function pickFile(testId: string, file: File): void {
  fireEvent.change(screen.getByTestId(testId), { target: { files: [file] } });
}

/** 真开真点 antd Select：认 option-content 文本，不拼 locale 文案（adbDevices pickSize 同口径）。 */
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

describe("PerfCreateTabs 页签壳", () => {
  it("默认页签＝手动新建：perf-form-* 全套字段等价原弹窗", async () => {
    renderTabs();
    await waitFor(() => expect(screen.getByTestId("perf-form-name")).not.toBeNull());
    for (const id of [
      "perf-form-name", "perf-form-method", "perf-form-url", "perf-form-headers",
      "perf-form-body-type", "perf-form-body-content", "perf-form-assertions",
      "perf-form-concurrency", "perf-form-duration", "perf-form-ramp", "perf-form-think",
      "perf-form-timeout", "perf-form-ose", "perf-form-env", "perf-form-tags", "perf-form-desc",
    ]) {
      expect(screen.getByTestId(id), "弹窗缺少字段：" + id).not.toBeNull();
    }
    for (const label of ["从接口用例转换", "从场景创建", "导入 JMX"]) {
      expect(screen.getByRole("tab", { name: label }), "缺页签：" + label).not.toBeNull();
    }
  });

  it("手动新建：perf-save 提交的 POST body 与原 performanceCases 创建路径同字段", async () => {
    renderTabs();
    await waitFor(() => expect(screen.getByTestId("perf-form-name")).not.toBeNull());
    fireEvent.change(screen.getByTestId("perf-form-name"), { target: { value: "新增压测" } });
    fireEvent.change(screen.getByTestId("perf-form-url"), { target: { value: "http://perf.test/new" } });
    fireEvent.change(screen.getByTestId("perf-form-headers"), { target: { value: "X-Token: abc" } });
    fireEvent.change(screen.getByTestId("perf-form-tags"), { target: { value: "冒烟,核心" } });
    fireEvent.click(screen.getByTestId("perf-save"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/performance-cases"))).toBe(true));
    const created = calls.find((c) => c.method === "POST" && c.url.endsWith("/performance-cases"));
    expect(created?.body?.name).toBe("新增压测");
    expect(created?.body?.headers).toEqual([["X-Token", "abc"]]);
    expect(created?.body?.tags).toEqual(["冒烟", "核心"]);
    expect(created?.body?.concurrency).toBe(10);
    expect(created?.body?.duration_seconds).toBe(5);
    // G08：手动新建就是 source=request，执行侧真读这一列，所以这一键必须上送（默认 continue）。
    expect(created?.body?.on_sample_error).toBe("continue");
  });

  // G08 交互腿（不提交，避开"创建成功后弹窗关掉"）：五项全给得到 + 副标题随选择变。
  // 副标题那句是**口径说明**（单请求压测里 startnextloop 与 continue 等价、stoptestnow
  // 的在途请求不进报表），不是装饰；用 getFieldValue 而不是 useWatch 就会永远停在默认那句。
  it("失败样本策略下拉：五项齐全，副标题随选择切换", async () => {
    renderTabs();
    await waitFor(() => expect(screen.getByTestId("perf-form-ose")).not.toBeNull());
    expect(screen.getByTestId("perf-form-ose").textContent).toContain("继续（continue）");
    expect(screen.getByTestId("perf-form-ose-hint").textContent).toContain("默认");
    const el = screen.getByTestId("perf-form-ose");
    fireEvent.mouseDown(el.querySelector(".ant-select-selector") ?? el);
    await waitFor(() => expect(document.querySelectorAll(
      ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content").length)
      .toBe(5));
    const contents = Array.from(document.querySelectorAll(
      ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content"));
    expect(contents.map((n) => n.textContent)).toEqual([
      "继续（continue）", "开始下一轮循环（startnextloop）", "停止当前线程（stopthread）",
      "停止测试（stoptest）", "立即停止测试（stoptestnow）",
    ]);
    fireEvent.click(contents[4]);
    await waitFor(() => expect(screen.getByTestId("perf-form-ose-hint").textContent).toContain("不进报表"));
  });
});

describe("PerfCreateTabs 从接口用例转换", () => {
  it("选一条 → POST convert → discarded 逐条回显", async () => {
    renderTabs();
    fireEvent.click(screen.getByRole("tab", { name: "从接口用例转换" }));
    await waitFor(() => expect(screen.getByTestId("perf-apicase-row-0")).not.toBeNull());
    fireEvent.click(screen.getByTestId("perf-apicase-pick-0"));
    await waitFor(() => expect(screen.getByTestId("perf-convert-picked")).not.toBeNull());
    fireEvent.click(screen.getByTestId("perf-save"));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/performance-cases/convert"))).toBe(true));
    const req = calls.find((c) => c.url.endsWith("/performance-cases/convert"));
    expect(req?.body).toEqual({ project_id: "p1", source_type: "api_case", source_id: "ac1", name: undefined });
    await waitFor(() => expect(screen.getByTestId("perf-convert-result")).not.toBeNull());
    expect(screen.getByTestId("perf-convert-result-discard-0").textContent).toContain("params");
    expect(screen.getByTestId("perf-convert-result-discard-1").textContent).toContain("auth");
  });

  it("没有 api:case:read：locked 明说缺什么权限，而不是画空列表", async () => {
    render(
      <ConfigProvider><MemoryRouter>
        <PerfCreateTabs projectId="p1" permsCan={(p) => p !== "api:case:read"} open
          onClose={() => {}} onCreated={() => {}} />
      </MemoryRouter></ConfigProvider>
    );
    fireEvent.click(screen.getByRole("tab", { name: "从接口用例转换" }));
    await waitFor(() => expect(screen.getByTestId("perf-convert-locked")).not.toBeNull());
    expect(screen.getByTestId("perf-convert-locked").textContent).toContain("api:case:read");
    expect(calls.some((c) => c.url.includes("/api-case-view"))).toBe(false);
  });
});

describe("PerfCreateTabs 从场景创建", () => {
  it("选场景 → POST from-scenario 带默认负载 → discarded 恒含 steps/extractors 回显", async () => {
    renderTabs();
    fireEvent.click(screen.getByRole("tab", { name: "从场景创建" }));
    await waitFor(() => expect(screen.getByTestId("perf-scenario-row-0")).not.toBeNull());
    fireEvent.click(screen.getByTestId("perf-scenario-pickbtn-0"));
    await waitFor(() => expect(screen.getByTestId("perf-scenario-picked")).not.toBeNull());
    // G08：场景形态只有一个合成线程组，这一栏选的值必须落进那份快照。
    // 用非默认值是刻意的——默认就是后端的 continue，断默认值分不开"读了 payload"
    // 与"建组处硬编码 continue"（对偶腿在 backend tests/performance 里）。
    await pickOption("perf-scenario-ose", "停止当前线程（stopthread）");
    fireEvent.click(screen.getByTestId("perf-save"));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/performance-cases/from-scenario"))).toBe(true));
    const req = calls.find((c) => c.url.endsWith("/performance-cases/from-scenario"));
    // 默认值 = 后端 FromScenarioIn 字段默认（threads=10 / duration=5 / ramp=0 / think=0 / timeout=10000）
    expect(req?.body?.threads).toBe(10);
    expect(req?.body?.duration_seconds).toBe(5);
    expect(req?.body?.timeout_ms).toBe(10000);
    expect(req?.body?.on_sample_error).toBe("stopthread");
    await waitFor(() => expect(screen.getByTestId("perf-scenario-result")).not.toBeNull());
    expect(screen.getByTestId("perf-scenario-result-discard-0").textContent).toContain("steps");
    expect(screen.getByTestId("perf-scenario-result-discard-1").textContent).toContain("extractors");
  });
});

describe("JmxImport 三步曲", () => {
  async function toPreview(csv = false): Promise<void> {
    previewHasCsv = csv;
    renderTabs();
    fireEvent.click(screen.getByRole("tab", { name: "导入 JMX" }));
    await waitFor(() => expect(screen.getByTestId("jmx-import")).not.toBeNull());
    pickFile("jmx-file-input", new File(["<jmeterTestPlan/>"], "plan.jmx", { type: "application/xml" }));
    await waitFor(() => expect(screen.getByTestId("jmx-counts")).not.toBeNull());
  }

  it("上传 → 预览：三计数与三判定清单出现，超限行（threads=500）原样显示不被夹取", async () => {
    await toPreview();
    expect(screen.getByTestId("jmx-file-name").textContent).toContain("已上传文件库");
    expect(calls.some((c) => c.url.includes("/files/upload"))).toBe(true);
    const pv = calls.find((c) => c.url.endsWith("/performance-cases/import-jmx/preview"));
    expect(pv?.body).toEqual({ project_id: "p1", file_id: "f-plan.jmx" });
    expect(screen.getByTestId("jmx-counts").textContent).toContain("已映射 2");
    expect(screen.getByTestId("jmx-counts").textContent).toContain("不支持 0");
    // 预览原值直出（后端不许悄悄夹到 200，前端同样不许）
    expect(screen.getByTestId("jmx-group-0").textContent).toContain("500 并发");
    // 名称从文件名预填；commit 按钮可用
    expect((screen.getByTestId("jmx-form-name") as HTMLInputElement).value).toBe("plan");
    expect((screen.getByTestId("jmx-commit") as HTMLButtonElement).disabled).toBe(false);
  });

  it("rejected 节点：逐条列 reason、明确阻断，提交按钮禁用且点不出请求", async () => {
    renderTabs();
    fireEvent.click(screen.getByRole("tab", { name: "导入 JMX" }));
    await waitFor(() => expect(screen.getByTestId("jmx-import")).not.toBeNull());
    nextPreviewRejected = true;
    pickFile("jmx-file-input", new File(["<jmeterTestPlan/>"], "bad.jmx", { type: "application/xml" }));
    await waitFor(() => expect(screen.getByTestId("jmx-rejected")).not.toBeNull());
    expect(screen.getByTestId("jmx-node-rejected-0").textContent).toContain("CSVDataSource");
    expect(screen.getByTestId("jmx-node-rejected-0").textContent).toContain("新版 CSV Data Source 暂未支持");
    expect(screen.getByTestId("jmx-blocked-hint")).not.toBeNull();
    const btn = screen.getByTestId("jmx-commit") as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    fireEvent.click(btn);
    expect(calls.some((c) => c.url.endsWith("/performance-cases/import-jmx"))).toBe(false);
  });

  it("压力覆盖 + 整体回传：commit body 带完整 preview 与按组名匹配的 load_overrides", async () => {
    await toPreview();
    // G08：组级失败动作也在"原值"那一行露出来。夹具是 stopthread（非默认），露成
    // continue 就说明摆的是表单默认而不是 JMX 里真写的那一个。
    expect(screen.getByTestId("jmx-group-0").textContent).toContain("停止当前线程（stopthread）");
    fireEvent.change(screen.getByTestId("jmx-ov-threads-0"), { target: { value: "50" } });
    // 不覆盖的字段（ramp/duration）整键不进数组 → 后端保持 JMX 原值；这里只多覆盖策略一项。
    await pickOption("jmx-ov-ose-0", "立即停止测试（stoptestnow）");
    fireEvent.click(screen.getByTestId("jmx-commit"));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/performance-cases/import-jmx"))).toBe(true));
    const commit = calls.find((c) => c.url.endsWith("/performance-cases/import-jmx"));
    expect(commit?.body?.name).toBe("plan");
    expect(commit?.body?.jmx_file_id).toBe("f-plan.jmx");
    expect(commit?.body?.load_overrides)
      .toEqual([{ name: "TG-A", threads: 50, on_sample_error: "stoptestnow" }]);
    // 预览响应整体回传（同一份解析结果，不是前端重拼的第二份）
    const sent = commit?.body?.preview as JmxPreview;
    expect(sent.thread_groups[0].name).toBe("TG-A");
    expect(sent.thread_groups[0].threads).toBe(500); // 回传的是预览原值，覆盖在 commit 内合并
    expect(sent.has_rejects).toBe(false);
  });

  it("CSV 对账：数据集缺件时明示「缺 CSV」，上传同名件后转「已配套」并带 csv_files 提交", async () => {
    await toPreview(true);
    expect(screen.getByTestId("jmx-dataset-state-0").textContent).toContain("缺 CSV");
    pickFile("jmx-csv-input", new File(["username,pw\n"], "users.csv", { type: "text/csv" }));
    await waitFor(() => expect(screen.getByTestId("jmx-dataset-state-0").textContent).toContain("已配套"));
    // 带 CSV 重新预览把列名回填（预览响应含 csv_files 的第二次调用）
    fireEvent.click(screen.getByTestId("jmx-repreview"));
    await waitFor(() => expect(calls.filter((c) => c.url.endsWith("/performance-cases/import-jmx/preview")).length).toBe(2));
    fireEvent.click(screen.getByTestId("jmx-commit"));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/performance-cases/import-jmx"))).toBe(true));
    const commit = calls.find((c) => c.url.endsWith("/performance-cases/import-jmx"));
    expect(commit?.body?.csv_files).toEqual([{ name: "users.csv", file_id: "f-users.csv" }]);
  });
});
