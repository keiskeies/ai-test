// F-12：场景列表批量菜单「创建压测用例」（scenes.tsx 的 batchPerfCase）。
//
// 单独一个文件而不塞进 scenes.test.tsx：那条文件 2500+ 行且别人在读（简报明令）。
// 手法照 scenes.test.tsx 的 mockBatch + uiCases.test.tsx 的桩纪律：fetch 全 mock 到
// client 的 fetch 层、useAuth.setState 注项目/权限。请求侧事实（发几条、body 里有哪些键）
// 一律从桩记录的 **wire body** 上断，而不是 spy perfApi —— 要钉的正是「上线的那一发
// 请求里一个档位数字都没有」，spy 停在封装层，量不到 JSON.stringify 之后的形状。
//
// 钉五件事（简报的四条判定 + 选择收尾）：
// ① 门：performance:case:create 在 ⇒ scene-batch-perf 在；不在 ⇒ 整项不渲染
//    （toBeNull，不是 toBeDisabled——无权限的入口点不画是全站口径）；
// ② 发起形状：勾 2 条 → 恰好两条 from-scenario，scenario_id 各自对得上（防串号），
//    body 的键恰好是 ["project_id","scenario_id"]（判定 2：档位参数一个都不填）；
//    并钉确认文案说出「几条 + 名字怎么取 + 撞名怎么办」（判定 1）；
// ③ 部分失败：收尾那句话必须报出成功数与失败数（判定 4 的「不假装整批成功」），
//    且失败的那几条留在选择里、成功的那几条退出；
// ④ 丢弃项：任一条带回 discarded 时收尾必须提到「丢弃」且不复述逐条明细（判定 3）；
//    没有丢弃项时不多嘴那一句。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Modal, message } from "antd";
import { MemoryRouter } from "react-router-dom";

// antd 的响应式观察器要用 matchMedia，jsdom 没有（每个测试文件自己补）
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import ScenesPage from "./scenes";
import { useAuth } from "../auth/store";
import { resetVersionOptions } from "../shared/versionOptions";
import type { ScenarioListRow } from "../api/scene";

type Row = ScenarioListRow;

function scene(id: string, name: string, over: Partial<Row> = {}): Row {
  return {
    id, project_id: "p1", name, status: "normal", priority: "P2",
    variables: {}, fail_fast: true, project_public: true, version: 1, step_count: 2,
    issues: [], produced: [], ...over,
  };
}

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };
// F-12 负向腿的权限：只把性能域的位摘掉，其余一位不动 —— 于是这条红只可能由
// 新加的那一项引起。对照组是同批的「添加到测试计划」（testplan:link:create 不受
// "-performance:*" 影响 ⇒ scene-batch-plan 照旧在），它证明菜单真打开了，
// 负向断言不是「菜单压根没展开」的假绿反面。
const NO_PERF_CREATE = { ...PROJECT, my_perms: ["*", "-performance:*"] };

/** from-scenario 回执里的丢弃项（后端 from_scenario 固定回 steps / extractors 两条，
 *  见 app/modules/performance/services.py 的 discarded 构造），桩按真形状给。 */
type Discard = { field: string; reason: string };
const discard = (field: string): Discard => ({ field, reason: "压测形态不读这一项" });
const convertOut = (id: string, name: string, discarded: Discard[]) => ({
  perf_case: { id: "pc-" + id, project_id: "p1", name },
  source: { kind: "scenario", id, name },
  discarded,
});

/** 桩记录的 wire 请求（body 是 JSON.parse 后的上线形状）。 */
interface WireCall { method: string; url: string; body: Record<string, unknown> | null }

interface StubOpts {
  rows: Row[];
  /** 这些 id 的创建请求回 409（后端「无可压请求」的真形状）；造「第二条失败」用。 */
  failIds?: string[];
  /** 该 id 成功时的 discarded（缺省 = 后端固定那两条里的一条）；空数组 = 无丢弃项。 */
  discardedBy?: Record<string, Discard[]>;
}

function mockBackend(o: StubOpts): WireCall[] {
  const calls: WireCall[] = [];
  // 每次现拷一份响应体（scenes.test.tsx 的桩纪律：桩不许比真接口更好说话）。
  const resp = (json: unknown, status = 200) =>
    ({ ok: status < 400, status,
      json: async () => JSON.parse(JSON.stringify(json)) }) as unknown as Response;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
    calls.push({ method, url, body });
    if (method === "POST" && url.includes("/performance-cases/from-scenario")) {
      const sid = String(body?.scenario_id ?? "");
      const row = o.rows.find((r) => r.id === sid);
      if (o.failIds?.includes(sid)) {
        return resp({ code: "conflict", message: "场景里没有可直接压测的 HTTP 请求步骤",
          details: { scenario_id: sid } }, 409);
      }
      return resp(convertOut(sid, row?.name ?? sid, o.discardedBy?.[sid] ?? [discard("steps")]));
    }
    const json = url.includes("/scenario-modules") ? { tree: [], recycled: [] }
      : url.includes("/members") ? { items: [], next_cursor: null }
        // 其余 GET（列表 / filter-meta / saved-views / 版本候选）按 scenes.test.tsx 的
        // mockBatch 同款兜底给 {items}：形状不合时消费侧自己降级，本页用例不读它们。
        : { items: o.rows, next_cursor: null };
    return resp(json);
  }) as unknown as typeof fetch;
  return calls;
}

const perfCalls = (calls: WireCall[]) =>
  calls.filter((c) => c.url.includes("/performance-cases/from-scenario"));

/** 行勾选框（按表序）。tbody 限定：表头那枚是范围全选，索引会错一位。 */
const rowBoxes = () => Array.from(document.querySelectorAll<HTMLInputElement>(
  '.ant-table-tbody tr.ant-table-row input[type="checkbox"]'));

/** 展开行首那枚竖排 ⋮（批量入口，2026-12-11 业主口径）。 */
async function openBatchMenu(): Promise<void> {
  await waitFor(() => expect(document.querySelector('[data-testid="batch-menu-trigger"]'))
    .toBeTruthy());
  fireEvent.click(document.querySelector('[data-testid="batch-menu-trigger"]') as HTMLElement);
  await screen.findByTestId("scene-batch-bar");
}

/** 勾前 count 行 → 展开批量菜单 → 点「创建压测用例」→ 点确认框的「创建」。 */
async function runBatchPerf(count = 2): Promise<void> {
  const boxes = rowBoxes();
  for (let i = 0; i < count; i++) fireEvent.click(boxes[i]);
  await openBatchMenu();
  fireEvent.click(screen.getByTestId("scene-batch-perf"));
  fireEvent.click(await screen.findByTestId("scene-batch-perf-ok"));
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Modal.destroyAll();
  // 静态 Modal.confirm 挂在 body 的独立 root 上，cleanup 管不到：上一条没关掉的确认框
  // 会带着 scene-batch-perf-ok 混进下一条（实测 Found multiple，uiCases.test.tsx 同款注释）。
  document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
  document.querySelectorAll(".ant-dropdown").forEach((n) => n.remove());
  // 版本候选是模块级 store + 在途 promise，跨用例不自动清（shared/versionOptions 自带复位口）
  resetVersionOptions();
  localStorage.setItem("tp.listCols.scenario", JSON.stringify({ hidden: [] }));
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

afterEach(() => {
  Modal.destroyAll();
  message.destroy();
  cleanup();
});

describe("F-12 批量「创建压测用例」的权限门（隐藏不是禁用）", () => {
  it("有 performance:case:create：批量菜单里有 scene-batch-perf", async () => {
    mockBackend({ rows: [scene("s1", "履约回归"), scene("s2", "下单主链")] });
    render(<MemoryRouter><ScenesPage /></MemoryRouter>);
    await screen.findAllByTestId("scene-row-name");
    fireEvent.click(rowBoxes()[0]);
    await openBatchMenu();
    expect(screen.getByTestId("scene-batch-perf")).not.toBeNull();
  });

  it("缺 performance:case:create：整项不在 DOM（同批的「添加到测试计划」是菜单真打开的对照）", async () => {
    useAuth.setState({ project: NO_PERF_CREATE });
    mockBackend({ rows: [scene("s1", "履约回归"), scene("s2", "下单主链")] });
    render(<MemoryRouter><ScenesPage /></MemoryRouter>);
    await screen.findAllByTestId("scene-row-name");
    fireEvent.click(rowBoxes()[0]);
    await openBatchMenu();
    // 对照组先立住：菜单确实展开了，下面那条负向不是「没点开」
    expect(screen.getByTestId("scene-batch-plan")).not.toBeNull();
    expect(screen.queryByTestId("scene-batch-perf")).toBeNull();
  });
});

describe("F-12 发起形状（串行 + 一个档位参数都不填）", () => {
  it("确认文案说清几条与撞名规则；确认后恰好两条 from-scenario，id 各自对上，body 只有两键", async () => {
    const calls = mockBackend({ rows: [scene("s1", "履约回归"), scene("s2", "下单主链")] });
    const okSpy = vi.spyOn(message, "success").mockImplementation(() => ({}) as never);
    render(<MemoryRouter><ScenesPage /></MemoryRouter>);
    await screen.findAllByTestId("scene-row-name");
    const boxes = rowBoxes();
    fireEvent.click(boxes[0]);
    fireEvent.click(boxes[1]);
    await openBatchMenu();
    fireEvent.click(screen.getByTestId("scene-batch-perf"));
    const okBtn = await screen.findByTestId("scene-batch-perf-ok");
    // 判定 1：确认文案必须说清「建几条 + 名字怎么来 + 撞名怎么办」——这是用户唯一能
    // 看到命名真相的地方。断的逐字与 scenes.tsx 的 content 对齐，而那句 content 对齐的
    // 是后端 perf_case_from_scenario 的实测行为（缺省名 = 场景名 +「（压测）」；撞上
    // 未回收的同名用例补「 - 副本」）——简报说的「重名不合并」在盘上不成立（见报告），
    // 这里钉的是实测行为。不写 services.py 行号：那条车道正在动那个文件，行号是流沙。
    const confirmText = document.querySelector(".ant-modal-confirm")?.textContent ?? "";
    expect(confirmText).toContain("2 个场景");
    expect(confirmText).toContain("各建一条压测用例");
    expect(confirmText).toContain("场景名（压测）");
    expect(confirmText).toContain(" - 副本");
    // 不许出现「跳过」那半句谎（库层无唯一约束，挡不住任何事）
    expect(confirmText).not.toContain("跳过");
    fireEvent.click(okBtn);

    await waitFor(() => expect(okSpy).toHaveBeenCalled());
    const fired = perfCalls(calls);
    // 两条、按勾选顺序、各带自己的 scenario_id（串号 = 给 A 建了 B 的用例，全绿也看不出来）
    expect(fired).toHaveLength(2);
    expect(fired.map((c) => c.body?.scenario_id)).toEqual(["s1", "s2"]);
    for (const c of fired) {
      // 判定 2 的形状钉子：wire 上只有这两键。多一个 threads / duration_seconds /
      // ramp_seconds / think_time_seconds / timeout_ms / on_sample_error 都会在这里红。
      expect(Object.keys(c.body ?? {})).toEqual(["project_id", "scenario_id"]);
      expect(c.body?.project_id).toBe("p1");
    }
    // 全成的收尾：announceBatch 的 success 句
    expect(okSpy.mock.calls.some((a) => String(a[0]).includes("已创建压测用例 2 条"))).toBe(true);
  });
});

describe("F-12 部分失败不假装整批成功 + 失败项留在选择里", () => {
  it("第二条 409：收尾说出「成功 1 条 / 失败 1 条」，不报整批成功，失败那条仍被勾选", async () => {
    const calls = mockBackend({
      rows: [scene("s1", "履约回归"), scene("s2", "下单主链")],
      failIds: ["s2"],
    });
    const okSpy = vi.spyOn(message, "success").mockImplementation(() => ({}) as never);
    const warnSpy = vi.spyOn(message, "warning").mockImplementation(() => ({}) as never);
    render(<MemoryRouter><ScenesPage /></MemoryRouter>);
    await screen.findAllByTestId("scene-row-name");
    const listCallsBefore = calls.filter((c) => c.url.includes("/scenarios?")).length;
    await runBatchPerf(2);

    await waitFor(() => expect(warnSpy).toHaveBeenCalled());
    const said = warnSpy.mock.calls.map((a) => String(a[0])).join("\n");
    // 只断「含成功数与失败数」两个数：第一条原因是后端原话，不归本页口径管
    expect(said).toContain("成功 1 条");
    expect(said).toContain("失败 1 条");
    // 反向半句：不许同时演一句「已创建压测用例 2 条」
    expect(okSpy.mock.calls.some((a) => String(a[0]).includes("已创建压测用例 2 条"))).toBe(false);

    // 两条请求都发出去了（一条失败不停下整批，shared/batchRun 的语义）
    expect(perfCalls(calls).map((c) => c.body?.scenario_id)).toEqual(["s1", "s2"]);

    // 收尾：成功那条退出选择、失败那条留着改名单重试，并且重取了一次列表
    await waitFor(() => {
      const boxes = rowBoxes();
      expect(boxes[0].checked).toBe(false);
      expect(boxes[1].checked).toBe(true);
    });
    expect(calls.filter((c) => c.url.includes("/scenarios?")).length).toBeGreaterThan(listCallsBefore);
  });
});

describe("F-12 丢弃项要回显（判定 3）", () => {
  it("任一条带回 discarded：收尾提到「丢弃」，但不复述逐条明细", async () => {
    mockBackend({
      rows: [scene("s1", "履约回归"), scene("s2", "下单主链")],
      discardedBy: { s1: [discard("steps")], s2: [discard("extractors")] },
    });
    const okSpy = vi.spyOn(message, "success").mockImplementation(() => ({}) as never);
    const infoSpy = vi.spyOn(message, "info").mockImplementation(() => ({}) as never);
    render(<MemoryRouter><ScenesPage /></MemoryRouter>);
    await screen.findAllByTestId("scene-row-name");
    await runBatchPerf(2);
    await waitFor(() => expect(infoSpy).toHaveBeenCalled());
    const said = infoSpy.mock.calls.map((a) => String(a[0])).join("\n");
    expect(said).toContain("丢弃");
    // 不 N 条明细复述进 toast：那句里不许出现逐条的 field 原码
    expect(said).not.toContain("extractors");
    // 全成那条播报仍在（丢弃项是补充说明，不是把成功改判成失败）
    expect(okSpy.mock.calls.some((a) => String(a[0]).includes("已创建压测用例 2 条"))).toBe(true);
  });

  it("没有丢弃项时不多嘴那一句", async () => {
    mockBackend({
      rows: [scene("s1", "履约回归")],
      discardedBy: { s1: [] },
    });
    const infoSpy = vi.spyOn(message, "info").mockImplementation(() => ({}) as never);
    render(<MemoryRouter><ScenesPage /></MemoryRouter>);
    await screen.findAllByTestId("scene-row-name");
    await runBatchPerf(1);
    // 收尾信号：成功路径清完选择（reload 落地后勾选框归零）
    await waitFor(() => expect(rowBoxes()[0].checked).toBe(false));
    expect(infoSpy.mock.calls.map((a) => String(a[0])).join("\n")).not.toContain("丢弃");
  });
});
