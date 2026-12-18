// JmxImport（pages/performance/JmxImport.tsx）——本组件此前零测试（债单 ① 第 2 名，22 个 testid）。
//
// 它测的是「诚实口径」的三层阻断，与 PerfCreateTabs.test.tsx 的容器级三用例互补，
// 这里直接 render 组件本体，钉的是组件自己的判据：
//  ① rejected 节点逐条列出 + 阻断提交（按钮禁用 + 点不出请求 + 阻断提示在屏）；
//  ② 提交体把预览响应**整体**回传，load_overrides 只进真正覆盖过的键（全空组不进数组）；
//  ③ 上限口径：名称 maxLength=JMX_LIMITS.nameMaxLen、超时 InputNumber max=JMX_LIMITS.timeoutMsMax、
//     CSV 按钮 ≤JMX_LIMITS.csvFilesMax 件——数字全部引 api/performance.ts 的同一份常量，
//     测试断言的是「组件读的是那份常量」而不是某个编出来的数。
//
// fetch 全 mock 到 client 层（照 PerfCreateTabs.test.tsx 的 mockBackend 手法）；不跑后端。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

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

import JmxImport from "./JmxImport";
import { JMX_LIMITS, type JmxPreview } from "../../api/performance";

type Call = { url: string; method: string; body?: Record<string, unknown>; form?: FormData };
let calls: Call[] = [];
/** 让下一次预览返回带 rejected 节点的夹具（模拟「这份 JMX 有不支持节点」）。 */
let nextPreviewRejected = false;

/**
 * 预览夹具 = 后端 parse_jmx 对一份真实形状 JMX 的响应（形状照抄 PerfCreateTabs.test.tsx 的
 * cleanPreview/rejectedPreview：verdict/reason 必须是后端给的口径，界面才照着诚实摆）。
 * threads=500 是故意的——超过 THREADS_MAX=200，预览原样显示、提交前必须覆盖到限内。
 */
function cleanPreview(): JmxPreview {
  return {
    source_file: "plan.jmx",
    thread_groups: [{
      name: "TG-A", threads: 500, ramp_seconds: 0, loops: -1, duration_seconds: 30,
      on_sample_error: "stopthread",
      samplers: [{ name: "A", method: "GET", url: "http://x/a", headers: [],
        body: { type: "none", content: null }, think_ms: 0, assertions: [], variables: [] }],
    }],
    csv_datasets: [],
    nodes: [
      { tag: "TestPlan", name: "计划", verdict: "ignored", reason: "测试计划根节点：结构容器，子节点直接参与解析" },
      { tag: "ThreadGroup", name: "TG-A", verdict: "supported", reason: "500 并发 × 30s（爬坡 0.0s）→ 并发池压测窗口", maps_to: "thread_groups[]" },
      { tag: "HTTPSamplerProxy", name: "A", verdict: "supported", reason: "映射为线程组内的压测请求（method/url/headers/body/断言）", maps_to: "samplers[]" },
      { tag: "CookieManager", name: "cookie", verdict: "ignored", reason: "Cookie 管理器：JMeter 会话内自动带 Cookie；本引擎每请求独立、不跨请求共享 Cookie（语义偏移，无态压测通常等价）" },
    ],
    counts: { supported: 2, ignored: 2, rejected: 0 },
    has_rejects: false,
  };
}

/** 带一个 rejected 节点（新版 CSV Data Source 是白名单外元素，拒绝理由照抄后端口径）。 */
function rejectedPreview(): JmxPreview {
  const p = cleanPreview();
  p.nodes.push({ tag: "CSVDataSource", name: "acct", verdict: "rejected",
    reason: "新版 CSV Data Source 暂未支持（旧版 CSVDataSet 支持），请在 JMeter 里换回旧元素" });
  p.counts = { supported: 2, ignored: 2, rejected: 1 };
  p.has_rejects = true;
  return p;
}

function mockBackend(): void {
  calls = [];
  nextPreviewRejected = false;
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
      return resp(nextPreviewRejected ? rejectedPreview() : cleanPreview());
    }
    if (url.endsWith("/performance-cases/import-jmx") && method === "POST") {
      return resp({ id: "c2", project_id: "p1", name: "下单链路压测（导入）" }, 201);
    }
    if (url.includes("/envs?") && method === "GET") {
      return resp({ items: [{ id: "e1", project_id: "p1", name: "测试环境", position: 1, config: null }], next_cursor: null });
    }
    return resp({ items: [], next_cursor: null });
  }) as unknown as typeof fetch;
}

function renderJmx(onCreated = vi.fn()): ReturnType<typeof render> {
  return render(<JmxImport projectId="p1" permsCan={() => true}
    versionOpts={[]} onCreated={onCreated} />);
}

function pickFile(testId: string, file: File): void {
  fireEvent.change(screen.getByTestId(testId), { target: { files: [file] } });
}

/** 上传 JMX 并等预览出现（三步曲的第一、二步）。 */
async function toPreview(fileName = "plan.jmx"): Promise<void> {
  renderJmx();
  await waitFor(() => expect(screen.getByTestId("jmx-import")).not.toBeNull());
  pickFile("jmx-file-input", new File(["<jmeterTestPlan/>"], fileName, { type: "application/xml" }));
  await waitFor(() => expect(screen.getByTestId("jmx-counts")).not.toBeNull());
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  mockBackend();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("JmxImport · 上传 → 预览 → 提交", () => {
  it("上传走 /files/upload，预览请求体带 project_id + file_id；文件名/三计数上屏", async () => {
    await toPreview();
    // 上传件名即后端 file_id 的前缀（mock 约定 f-<name>）
    expect(calls.some((c) => c.url.includes("/files/upload"))).toBe(true);
    expect(screen.getByTestId("jmx-file-name").textContent).toContain("plan.jmx");
    expect(screen.getByTestId("jmx-file-name").textContent).toContain("已上传文件库");
    const pv = calls.find((c) => c.url.endsWith("/performance-cases/import-jmx/preview"));
    expect(pv?.body).toEqual({ project_id: "p1", file_id: "f-plan.jmx" });
    // 三计数直读后端 counts（2 映射 / 2 忽略 / 0 不支持）
    expect(screen.getByTestId("jmx-counts").textContent).toContain("已映射 2");
    expect(screen.getByTestId("jmx-counts").textContent).toContain("已忽略 2");
    expect(screen.getByTestId("jmx-counts").textContent).toContain("不支持 0");
    // 名称从文件名预填（去 .jmx 后缀）
    expect((screen.getByTestId("jmx-form-name") as HTMLInputElement).value).toBe("plan");
    expect((screen.getByTestId("jmx-commit") as HTMLButtonElement).disabled).toBe(false);
  });

  it("超限行原样显示不被夹取：原值 500 并发直出（上限口径在提交侧，不在预览侧）", async () => {
    await toPreview();
    expect(screen.getByTestId("jmx-group-0").textContent).toContain("500 并发");
    // 并发覆盖框的 max 引 JMX_LIMITS.threadsMax（200），不是编出来的数
    const threadsInput = screen.getByTestId("jmx-ov-threads-0") as HTMLInputElement;
    expect(threadsInput.getAttribute("aria-valuemax")).toBe(String(JMX_LIMITS.threadsMax));
  });

  it("提交体：预览响应整体回传，load_overrides 只进真正覆盖过的键", async () => {
    await toPreview();
    fireEvent.change(screen.getByTestId("jmx-ov-threads-0"), { target: { value: "50" } });
    fireEvent.change(screen.getByTestId("jmx-form-tags"), { target: { value: " 冒烟 , 核心 " } });
    fireEvent.click(screen.getByTestId("jmx-commit"));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/performance-cases/import-jmx"))).toBe(true));
    const commit = calls.find((c) => c.url.endsWith("/performance-cases/import-jmx"));
    expect(commit?.body?.name).toBe("plan");
    expect(commit?.body?.jmx_file_id).toBe("f-plan.jmx");
    // 只覆盖 threads：ramp/duration 整键不进数组 → 后端保持 JMX 原值
    expect(commit?.body?.load_overrides).toEqual([{ name: "TG-A", threads: 50 }]);
    // 标签 trim + 去空：" 冒烟 , 核心 " → ["冒烟","核心"]
    expect(commit?.body?.tags).toEqual(["冒烟", "核心"]);
    // 预览响应整体回传（同一份解析结果，不是前端重拼的第二份）
    const sent = commit?.body?.preview as JmxPreview;
    expect(sent.thread_groups[0].name).toBe("TG-A");
    expect(sent.thread_groups[0].threads).toBe(500); // 回传的是预览原值，覆盖在 commit 内合并
    expect(sent.has_rejects).toBe(false);
  });

  it("上限口径全部引 JMX_LIMITS：名称 maxLength / 超时 max / CSV 按钮件数", async () => {
    await toPreview();
    const nameInput = screen.getByTestId("jmx-form-name") as HTMLInputElement;
    expect(nameInput.getAttribute("maxlength")).toBe(String(JMX_LIMITS.nameMaxLen));
    const timeoutInput = screen.getByTestId("jmx-form-timeout") as HTMLInputElement;
    expect(timeoutInput.getAttribute("aria-valuemax")).toBe(String(JMX_LIMITS.timeoutMsMax));
    // CSV 按钮文案里的件数上限 = JMX_LIMITS.csvFilesMax（50）
    expect(screen.getByTestId("jmx-csv-pick").textContent).toContain("≤" + JMX_LIMITS.csvFilesMax);
  });
});

describe("JmxImport · rejected 阻断（诚实口径）", () => {
  it("rejected 节点逐条列 reason、明确阻断：按钮禁用 + 点不出请求 + 阻断提示在屏", async () => {
    renderJmx();
    await waitFor(() => expect(screen.getByTestId("jmx-import")).not.toBeNull());
    nextPreviewRejected = true;
    pickFile("jmx-file-input", new File(["<jmeterTestPlan/>"], "bad.jmx", { type: "application/xml" }));
    await waitFor(() => expect(screen.getByTestId("jmx-rejected")).not.toBeNull());
    // 拒绝节点逐条列出（tag + 后端原句 reason）
    expect(screen.getByTestId("jmx-node-rejected-0").textContent).toContain("CSVDataSource");
    expect(screen.getByTestId("jmx-node-rejected-0").textContent).toContain("新版 CSV Data Source 暂未支持");
    // 阻断提示在屏
    expect(screen.getByTestId("jmx-blocked-hint")).not.toBeNull();
    expect(screen.getByTestId("jmx-blocked-hint").textContent).toContain("提交按钮已禁用");
    // 提交按钮禁用；即便被点，也不发请求
    const btn = screen.getByTestId("jmx-commit") as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    fireEvent.click(btn);
    expect(calls.some((c) => c.url.endsWith("/performance-cases/import-jmx"))).toBe(false);
  });
});