// 任务中心（D196）：概览/列表/停止/重跑/只读门。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
window.scrollTo = (() => undefined) as unknown as typeof window.scrollTo;

import TaskCenterPage from "./taskCenter";
import { useAuth } from "../auth/store";
import type { TaskRow } from "../api/taskcenter";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };
const READONLY = { ...PROJECT, my_role: "READONLY", my_perms: ["*:read", "-system:*"] };

function row(id: string, over: Partial<TaskRow> = {}): TaskRow {
  return {
    id, project_id: "p1", subject_type: "scenario", subject_id: "s1",
    subject_name: "场景" + id, env_name: "默认", trigger: "manual", status: "queued",
    elapsed_ms: null, error: null, created_by: "u1", created_by_name: "张三",
    created_at: "2026-11-23T10:00:00+08:00", started_at: null, finished_at: null,
    cancel_requested: false, queue_position: 1, can_stop: true, can_rerun: false, ...over,
  };
}

const calls: { url: string; method: string; body: unknown }[] = [];

// D420：按用例改判通过率/平均耗时的回执（默认路由在**调用时**读这份覆写，
// beforeEach 里重置）。用于「分母 0」「avg null」这类默认 mock 演不出的三态分支。
const SUMMARY_DEFAULT = { total: 2, queued: 1, running: 0, passed: 1, failed: 0,
  error: 0, cancelled: 0, active: 1, executed: 1, pass_rate: 100, avg_elapsed_ms: 1200 };
let summaryOverride: Record<string, unknown> | null = null;

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

beforeEach(() => {
  calls.length = 0;
  summaryOverride = null;
  localStorage.clear();
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    let body: unknown = init?.body;
    if (typeof body === "string") body = JSON.parse(body);
    calls.push({ url, method, body });
    if (url.includes("/task-center/summary")) {
      return resp(200, { ...SUMMARY_DEFAULT, ...(summaryOverride ?? {}) });
    }
    // D239：高级搜索三件套的依赖（元数据 / 个人视图 / 触发人候选）
    if (url.includes("/filter-meta?")) {
      return resp(200, {
        view_type: "task_center", view_label: "任务中心",
        supported_view_types: ["task_center"],
        fields: [
          { field: "subject_name", label: "任务名称", kind: "text",
            ops: ["CONTAINS", "NOT_CONTAINS", "EQUALS", "NOT_EQUALS"] },
          { field: "status", label: "状态", kind: "enum",
            ops: ["EQUALS", "NOT_EQUALS", "IN", "NOT_IN"] },
          { field: "subject_type", label: "任务类型", kind: "enum",
            ops: ["EQUALS", "NOT_EQUALS", "IN", "NOT_IN"] },
          { field: "trigger", label: "触发方式", kind: "enum",
            ops: ["EQUALS", "NOT_EQUALS", "IN", "NOT_IN"] },
          { field: "elapsed_ms", label: "耗时（ms）", kind: "number",
            ops: ["EQUALS", "GT", "LT", "BETWEEN", "EMPTY", "NOT_EMPTY"] },
          { field: "created_by", label: "触发人", kind: "id", ops: ["EQUALS", "IN"] },
          { field: "created_at", label: "创建时间", kind: "time",
            ops: ["BETWEEN", "GT", "LT"] },
        ],
        unavailable: {},
      });
    }
    if (url.includes("/saved-views?")) {
      return resp(200, []);
    }
    if (/\/projects\/p1\/members/.test(url)) {
      return resp(200, { items: [{ user_id: "u1", account: "zhangsan", name: "张三" }] });
    }
    if (url.includes("/task-center/queue")) {
      return resp(200, { available: true, queue_length: 1, items: [row("r1")] });
    }
    // D381 首刀：保留期 dry-run 预览（读「将清理多少」，不删除）。
    // D420：回显**请求里带的** retention_days（真实后端的窗口解析语义），
    // 这样「输入框改成 30 → 清理确认按 30」这条链路测的是真接线而不是 mock 硬编码。
    if (url.includes("/task-center/retention-preview")) {
      const asked = new URL(url, "http://x").searchParams.get("retention_days");
      return resp(200, {
        retention_days: asked !== null ? Number(asked) : 90,
        cutoff: "2026-08-31T03:00:00",
        terminal_total: 3, would_archive: 1, would_archive_steps: 4,
        would_archive_artifacts: 2, note: "dry-run：仅预览将清理数量",
      });
    }
    // D389 第二刀：真清理（删某项目过期终态 run 的明细/制品/字节）＋全局保留期设置
    if (url.includes("/task-center/retention-cleanup")) {
      return resp(200, {
        retention_days: 90, cutoff: "2026-08-31T03:00:00",
        archived_runs: 1, archived_steps: 4, archived_artifacts: 2,
        archived_artifact_files: 1, skipped_bad_ref: 0,
        note: "已按保留期归档 1 run，删热表明细/制品/字节；越界 ref 已跳过",
      });
    }
    if (url.includes("/task-center/retention")) {
      return resp(200, { retention_days: 90, source: "kv_setting", note: "全局保留期已写入" });
    }
    if (/\/task-center\/tasks\?/.test(url) && method === "GET") {
      return resp(200, { items: [row("r1"), row("r2", { status: "passed", can_stop: false,
        can_rerun: true, queue_position: null, elapsed_ms: 500 })], next_cursor: null, total: 2 });
    }
    if (/\/task-center\/tasks\/batch-stop$/.test(url) && method === "POST") {
      // D237：回执分账三桶；这里只回一条停掉，前端按 stopped/skipped/failed 拼文案。
      return resp(200, { ok: true, stopped: 1, skipped: 0, stopped_ids: ["r1"],
        skipped_ids: [], failed: [] });
    }
    if (/\/task-center\/tasks\/r1\/stop$/.test(url) && method === "POST") {
      return resp(200, { ok: true, status: "queued" });
    }
    if (/\/task-center\/tasks\/r2\/rerun$/.test(url) && method === "POST") {
      return resp(200, { run_id: "r9", status: "queued" });
    }
    if (/\/task-center\/tasks\/r1\?/.test(url) && method === "GET") {
      return resp(200, { ...row("r1"), stats: { total: 2 }, step_counts: { pass: 1 } });
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});
afterEach(cleanup);

function renderPage(): void {
  render(<MemoryRouter><TaskCenterPage /></MemoryRouter>);
}

/** 等 summary 与列表**同批到货**后再断言（`setSummary`/`setRows` 在同一次 commit，
 *  taskCenter.tsx:208）。首帧 summary=null 时 KPI 全画 `NO_DATA`，与「回执说没取到」
 *  长得一模一样——不等就断言，测的是加载骨架而不是那条回执（avg 那两条腿原本全靠
 *  微任务恰好先 flush 才没变假绿）。 */
async function renderAndWaitData(): Promise<void> {
  renderPage();
  await waitFor(() => expect(screen.getByText("场景r1")).toBeTruthy());
}

/** 行操作合并为「详情 + ⋯」（§3.1）：次要动作要点开这一行的菜单才进 DOM。
 *  find* 而不是 get*：⋯ 随列表行到货，行没到就点等于测了个空。 */
async function openRowMenu(index: number, want: string): Promise<void> {
  const more = await screen.findAllByTestId("task-row-actions-more");
  fireEvent.click(more[index]);
  await waitFor(() => expect(screen.getByTestId(want)).toBeTruthy());
}

/** 批量入口 2026-12-11：行首勾选列右侧的竖排 ⋮（行尾横向 ⋯ 只管本行）。 */
async function openBatchMenu(): Promise<HTMLElement> {
  const trig = await screen.findAllByTestId("batch-menu-trigger");
  fireEvent.click(trig[0]);
  return screen.findByTestId("task-batch-bar");
}

describe("任务中心", () => {
  it("渲染概览与任务行", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("场景r1")).toBeTruthy());
    expect(screen.getByTestId("task-summary").textContent).toContain("100");
    expect(screen.getByText("#1")).toBeTruthy();
    // r1 可停、r2 可重跑：两枚都收在各自那一行的 ⋯ 里（§3.1 每行只有主操作 + ⋯ 两个目标）
    await openRowMenu(0, "task-stop");
    expect(screen.getByTestId("task-stop")).toBeTruthy();
    await openRowMenu(1, "task-rerun");
    expect(screen.getByTestId("task-rerun")).toBeTruthy();
  });

  it("状态徽标用 runVocab 的词：fake_error 叫「误报」，不把生码甩给读的人", async () => {
    // 这一条钉的是本轮把 TASK_STATUS_META 并进 runVocab 的**动机**，不是顺手加的样式断言：
    // 那份本地词表只有六态，没有 fake_error，于是同一条 run 在运行记录页叫「误报」、
    // 在任务中心直接渲染成 `fake_error`；failed 也叫「失败」而非「断言失败」。
    // 少了这条，把词表换回本地六态表照样全绿——生码漏回界面上没人拦。
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const resp = (json: unknown) =>
        ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(json)) }) as unknown as Response;
      if (url.includes("/task-center/queue")) return resp({ available: true, queue_length: 0, items: [] });
      if (/\/task-center\/tasks\?/.test(url) && method === "GET") {
        return resp({ items: [
          row("rf", { status: "fake_error", can_stop: false, can_rerun: true, queue_position: null }),
          row("rx", { status: "failed", can_stop: false, can_rerun: true, queue_position: null }),
        ], next_cursor: null, total: 2 });
      }
      if (url.includes("/task-center/summary")) {
        return resp({ total: 2, queued: 0, running: 0, passed: 0, failed: 1, error: 0,
          cancelled: 0, active: 0, executed: 2, pass_rate: 0, avg_elapsed_ms: null });
      }
      throw new Error("未 mock 的请求: " + method + " " + url);
    }) as unknown as typeof fetch;

    renderPage();
    await waitFor(() => expect(screen.getByText("场景rf")).toBeTruthy());
    // 逐字比 Tag 的 textContent，不用 toContain：toContain("误报") 会被 `fake_error`
    // 这个生码满足（它就含「error」），用子串断言等于把这条门自己写空。
    const tags = Array.from(document.querySelectorAll(".ant-table-tbody .ant-tag")).map((t) => t.textContent);
    expect(tags).toContain("误报");
    expect(tags).toContain("断言失败");
    expect(tags.some((t) => /fake_error|^failed$/.test(t ?? ""))).toBe(false);
  });

  it("停止：POST 后重拉", async () => {
    renderPage();
    await openRowMenu(0, "task-stop");
    fireEvent.click(screen.getByTestId("task-stop"));
    await waitFor(() => expect(document.querySelector(".ant-modal-confirm-btns .ant-btn-primary")).toBeTruthy());
    fireEvent.click(document.querySelector(".ant-modal-confirm-btns .ant-btn-primary") as HTMLElement);
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && /\/task-center\/tasks\/r1\/stop$/.test(x.url));
      expect(c).toBeTruthy();
    });
  });

  it("READONLY：停止/重跑都不在 DOM", async () => {
    useAuth.setState({ project: READONLY });
    renderPage();
    await waitFor(() => expect(screen.getByText("场景r1")).toBeTruthy());
    expect(screen.queryByTestId("task-stop")).toBeNull();
    expect(screen.queryByTestId("task-rerun")).toBeNull();
    // 合并后这两枚住在 ⋯ 里，所以「不在 DOM」必须补一句 ⋯ 自己也不在：
    // 没有写位时菜单项为空、RowActions 不画展开钮，行上只剩「详情」。
    expect(screen.queryAllByTestId("task-row-actions-more")).toHaveLength(0);
    // 两行各有自己的主操作（详情对读权限开放），主操作是每行唯一常驻钮
    expect(screen.getAllByTestId("task-row-open")).toHaveLength(2);
    expect(screen.queryByTestId("task-batch-stop")).toBeNull(); // D237：批量入口同样受写位管
    expect(document.querySelector(".ant-table-tbody .ant-checkbox-input")).toBeNull();
  });

  // ── D237：批量停止（2026-12 版式统一后住批量条：选中才出现，不再常驻工具栏右段）
  it("勾选可停任务后批量条出现；确认发一条 batch-stop 带 run_ids", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("场景r1")).toBeTruthy());
    // 没勾选 = 批量条根本不画（此前是常驻 disabled 按钮，宽度随勾选抖动）
    expect(screen.queryByTestId("task-batch-bar")).toBeNull();

    const boxes = document.querySelectorAll(".ant-table-tbody .ant-checkbox-input");
    expect(boxes.length).toBe(2);
    expect((boxes[1] as HTMLInputElement).disabled).toBe(true); // r2 已结束，不可勾
    fireEvent.click(boxes[0]);

    const bar = await openBatchMenu();
    expect(bar.textContent).toContain("1");
    expect(screen.getByTestId("task-batch-stop")).toBeTruthy();

    fireEvent.click(screen.getByTestId("task-batch-stop"));
    // Modal.confirm 是静态弹层：上一条用例留下的运行中弹层也在 body 里，必须按标题收窄，
    // 否则会点到上一条的「停止」并把它再发一次（实测踩过）。
    const titles = await screen.findAllByText("停止选中的 1 个任务？");
    const modal = titles[0].closest(".ant-modal") as HTMLElement;
    fireEvent.click(within(modal).getByRole("button", { name: /批量停止/ }));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && /\/task-center\/tasks\/batch-stop$/.test(x.url));
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({ project_id: "p1", run_ids: ["r1"] });
    });
    // 成功之后重拉列表（selection 清空 ⇒ 行首竖排 ⋮ 与批量菜单一起收起）
    await waitFor(() => expect(screen.queryByTestId("batch-menu-trigger")).toBeNull());
    expect(screen.queryByTestId("task-batch-bar")).toBeNull();
  });

  // ── D398：表头「选择所有数据」——205 条 = 两页（200+5），批量停止带全部 run id
  it("选择所有数据：按 200/页翻页拉全量，批量停止带全部 205 个 id", async () => {
    const all = Array.from({ length: 205 }, (_, i) => row("r" + (i + 1)));
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const resp = (json: unknown) =>
        ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(json)) }) as unknown as Response;
      if (/\/task-center\/summary/.test(url)) {
        return resp({ total: 205, queued: 0, running: 0, passed: 0, failed: 0, stopped: 0,
          success_rate: null, avg_duration_ms: null, p95_duration_ms: null });
      }
      if (/\/task-center\/queue/.test(url)) return resp({ queue_length: 0, available: true });
      if (/\/task-center\/tasks\/batch-stop$/.test(url) && method === "POST") {
        const ids = ((init?.body ? JSON.parse(String(init.body)) : {}) as { run_ids: string[] }).run_ids;
        return resp({ ok: true, stopped: ids.length, skipped: 0, stopped_ids: ids,
          skipped_ids: [], failed: [] });
      }
      if (/\/task-center\/tasks\?/.test(url) && method === "GET") {
        const q = new URL(url, "http://x").searchParams;
        const cur = Number(q.get("current") ?? 1);
        const size = Number(q.get("size") ?? 20);
        return resp({ items: all.slice((cur - 1) * size, cur * size), next_cursor: null, total: all.length });
      }
      throw new Error("未 mock 的请求: " + method + " " + url);
    }) as unknown as typeof fetch;

    renderPage();
    await waitFor(() => expect(screen.getByTestId("list-pager").textContent).toContain("共 205 条"));

    fireEvent.click(screen.getAllByTestId("task-sel-scope")[0]);
    await waitFor(() => expect(screen.getAllByTestId("task-sel-menu").length).toBeGreaterThan(0));
    fireEvent.click(within(screen.getAllByTestId("task-sel-menu")[0])
      .getByText("选择所有数据（共 205 条）"));
    // 全选要先按 200/页把 205 条拉回来（异步）：等行复选框落成勾上再展开菜单。
    await waitFor(() => {
      const bx = Array.from(document.querySelectorAll<HTMLInputElement>(".ant-table-tbody input[type=checkbox]"));
      expect(bx.length > 0 && bx.every((b) => b.checked || b.disabled)).toBe(true);
    });
    expect((await openBatchMenu()).textContent).toContain("批量处理（选中 205 项）");
    const size200 = calls.filter((x) => x.method === "GET" && /\/task-center\/tasks\?/.test(x.url)
      && new URL(x.url, "http://x").searchParams.get("size") === "200");
    expect(size200.length).toBe(2); // 200 + 5 两页

    fireEvent.click(screen.getByTestId("task-batch-stop"));
    const titles = await screen.findAllByText("停止选中的 205 个任务？");
    fireEvent.click(within(titles.at(-1)!.closest(".ant-modal") as HTMLElement)
      .getByRole("button", { name: /批量停止/ }));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && /\/task-center\/tasks\/batch-stop$/.test(x.url));
      expect(c).toBeTruthy();
      expect((c!.body as { run_ids: string[] }).run_ids.length).toBe(205);
    });
  });

  // ── D239：高级搜索 + 列设置 ───────────────────────────────────────────────
  const taskReqs = () => calls.filter((x) => x.method === "GET" && /\/task-center\/tasks\?/.test(x.url));

  it("D239 空条件不拼 filter；应用「任务名称包含 登录」后列表请求带条件 JSON", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("场景r1")).toBeTruthy());
    expect(taskReqs()[0].url).not.toContain("filter="); // 空条件整个参数不上线（不是 filter=）
    fireEvent.click(await screen.findByTestId("lt-search"));
    const panel = await screen.findByTestId("lt-panel");
    fireEvent.click(within(panel).getByTestId("lt-add-cond"));
    const cond = await within(panel).findByTestId("lt-cond-row");
    fireEvent.change(within(cond).getByTestId("lt-val-text"), { target: { value: "登录" } });
    fireEvent.click(within(panel).getByTestId("lt-apply"));
    await waitFor(() => expect(taskReqs().length).toBe(2));
    // 字段名来自后端 meta 的第一项（subject_name），前端不自列字段
    const raw = new URL(taskReqs()[1].url, "http://x").searchParams.get("filter");
    expect(JSON.parse(raw!)).toEqual({
      search_mode: "AND",
      conditions: [{ field: "subject_name", operator: "CONTAINS", value: "登录" }],
    });
  });

  it("D239 列设置勾掉「触发人」只藏那一列（其余表头原样）", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("场景r1")).toBeTruthy());
    const thead = () => document.querySelector(".ant-table-thead")?.textContent ?? "";
    expect(thead()).toContain("触发人");
    fireEvent.click(await screen.findByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    const boxes = within(panel).getAllByRole("checkbox") as HTMLInputElement[];
    const labels = boxes.map((b) => (b.closest("label")?.textContent ?? "").trim());
    expect(labels).toEqual(["任务", "类型", "触发", "状态", "排队位次", "耗时", "触发人", "创建时间"]);
    fireEvent.click(boxes[labels.indexOf("触发人")]);
    await waitFor(() => expect(thead()).not.toContain("触发人"));
    expect(thead()).toContain("创建时间");
  });

  // ── D381 首刀：报告保留期 dry-run 预览（能力被派发的腿）──────────────────
  it("点「保留期预览」拉取 dry-run 回执并展示将清理数量", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("场景r1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("retention-preview-btn"));
    const out = await screen.findByTestId("retention-preview");
    expect(out.textContent).toContain("将清理 1");
    expect(out.textContent).toContain("dry-run，不删除");
    await waitFor(() => {
      const c = calls.find((x) => x.method === "GET" && /\/task-center\/retention-preview/.test(x.url));
      expect(c).toBeTruthy();
      expect(c!.url).toContain("project_id=p1");
    });
  });

  // ── D389 第二刀＋D420 修正：真清理＋全局保留期设置（能力被派发的腿，防孤儿端点）──
  it("执行清理：预览后点执行→二次确认→发 POST 带 project_id＋confirm＝输入值（同窗预览已载）", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("场景r1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("retention-preview-btn"));
    await screen.findByTestId("retention-preview"); // 90 天窗口的预览已落，与输入框一致
    fireEvent.click(screen.getByTestId("retention-cleanup-btn"));
    // Modal.confirm 是静态弹层：按标题收窄（与 D237 同法），避免点到别家按钮
    const titles = await screen.findAllByText("按保留 90 天清理本项目的终态报告？");
    const modal = titles[titles.length - 1].closest(".ant-modal") as HTMLElement;
    // D420：确认文案必须报出「将清理多少」（数字来自 dry-run 预览回执）
    expect(modal.textContent).toContain("将清理 1 run");
    fireEvent.click(within(modal).getByRole("button", { name: /执行清理/ }));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && /\/task-center\/retention-cleanup$/.test(x.url));
      expect(c).toBeTruthy();
      // D420：confirm 与 retention_days 都发**输入框当下**的 90——显式窗口在场，
      // 后端解析窗口必然等于用户所见（旧版只发 confirm、窗口靠 kv 全局值，两者能脱节）
      expect(c!.body).toEqual({ project_id: "p1", confirm_retention_days: 90, retention_days: 90 });
    });
    const out = await screen.findByTestId("retention-cleanup");
    expect(out.textContent).toContain("归档 1 run");
  });

  // D420：确认框里的 N ＝ 用户当下填的天数，不是上一次预览回填的旧窗口。
  // 这条是旧 bug 的反案：输入框改 30、预览停在 90 时，旧版照 90 删。
  it("执行清理按输入框当下的 30 天：先现取 30 天预览，确认与请求体都是 30", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("场景r1")).toBeTruthy());
    // 不做任何预览，直接把默认 90 改成 30 —— 没有任何「旧窗口」可回填
    fireEvent.change(screen.getByTestId("retention-set-input"), { target: { value: "30" } });
    fireEvent.click(screen.getByTestId("retention-cleanup-btn"));
    // 页面必须先按 30 天窗口现取一份预览（确认框的「将清理 N」只能来自真实 dry-run）
    await waitFor(() => {
      const p = calls.find((x) => x.method === "GET" && /\/task-center\/retention-preview/.test(x.url));
      expect(p).toBeTruthy();
      expect(p!.url).toContain("retention_days=30");
    });
    const titles = await screen.findAllByText("按保留 30 天清理本项目的终态报告？");
    const modal = titles[titles.length - 1].closest(".ant-modal") as HTMLElement;
    expect(modal.textContent).toContain("将清理 1 run");
    fireEvent.click(within(modal).getByRole("button", { name: /执行清理/ }));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && /\/task-center\/retention-cleanup$/.test(x.url));
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({ project_id: "p1", confirm_retention_days: 30, retention_days: 30 });
    });
  });

  it("取消执行清理＝不发删除请求（二次确认门防无差别删）", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("场景r1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("retention-preview-btn"));
    await screen.findByTestId("retention-preview");
    fireEvent.click(screen.getByTestId("retention-cleanup-btn"));
    const titles = await screen.findAllByText("按保留 90 天清理本项目的终态报告？");
    // Modal.confirm 是静态弹层：上一条「执行清理」用例 onOk 成功后，那个弹层仍以 aria-hidden
    // 残留在 body（antd 静态确认 jsdom 不真销毁，D237 同形）。同名标题此刻有两份，必须取
    // 最新一份（末位），否则会点进 stale 弹层找不到「取消」按钮。
    const modal = titles[titles.length - 1].closest(".ant-modal") as HTMLElement;
    // antd 给两个中文字符的按钮自动塞空格（「取消」的 accessible name 是「取 消」），
    // 正则须容空格。
    fireEvent.click(within(modal).getByRole("button", { name: /取\s*消/ }));
    await new Promise((r) => setTimeout(r, 0));
    expect(calls.find((x) => /\/task-center\/retention-cleanup$/.test(x.url))).toBeUndefined();
  });

  it("设置保留期：点设置→发 PUT /task-center/retention 带全局值（无 project_id）", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("场景r1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("retention-set-btn"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "PUT" && /\/task-center\/retention$/.test(x.url));
      expect(c).toBeTruthy();
      // 全局写：body 只有 retention_days，无 project_id；输入缺省 90
      expect(c!.body).toEqual({ retention_days: 90 });
      expect(JSON.stringify(c!.body)).not.toContain("project_id");
    });
    const out = await screen.findByTestId("retention-set-out");
    expect(out.textContent).toContain("全局保留期 90 天");
  });

  // ── D420：数字呈现三态 + 通过率可见分母 + 保留期区 ─────────────────────────
  // 口径：这些是 jsdom 的 DOM 断言（内容/存在性），**不宣称验证布局**——列宽、
  // 横滚、危险按钮位置的实际排版要在真浏览器里量（AGENTS.md §6）。

  it("D420 通过率带可见分母：62.5%（20/32），数字与 % 之间无空格", async () => {
    summaryOverride = { passed: 20, failed: 10, error: 2, cancelled: 5, executed: 32, pass_rate: 62.5 };
    await renderAndWaitData();
    const stat = screen.getByTestId("task-pass-stat");
    expect(stat.textContent).toContain("62.5%");
    expect(stat.textContent).not.toContain("62.5 %");
    // 分母用后端回执的 passed/executed 摆出（cancelled 不进分母：executed=32≠20+10+2+5）
    expect(screen.getByTestId("task-pass-denom").textContent).toContain("20/32");
  });

  it("D420 executed=0 → 通过率无数据样式，hover 说明「已执行 0 条，无分母」", async () => {
    summaryOverride = { passed: 0, failed: 0, error: 0, cancelled: 0, executed: 0, pass_rate: 0 };
    await renderAndWaitData();
    // getByTestId 而不是 findBy：数据已到货，此刻的节点就是最终那份，hover 才有意义。
    const stat = screen.getByTestId("task-pass-stat");
    // 不是「0%」——无分母的率没有读数（§7.3：哨兵只表示没取到，这里是没有分母可算）
    expect(stat.textContent).not.toContain("0%");
    expect(stat.querySelector(".ant-statistic-content")?.textContent).toBe("-");
    expect(screen.queryByTestId("task-pass-denom")).toBeNull();
    // Tooltip 恒在（taskCenter.tsx 里 title 只在 executed===0 时给）。hover 三件套：
    // React 的合成 mouseenter 由原生 mouseover 派生，fireEvent.mouseEnter 只发
    // mouseenter 不认（StepListEditor 同法）。
    fireEvent.pointerOver(stat);
    fireEvent.mouseOver(stat);
    fireEvent.mouseEnter(stat);
    expect(await screen.findByText("已执行 0 条，无分母")).toBeTruthy();
  });

  it("D420 avg_elapsed_ms=null → 平均耗时画哨兵，不演 0 ms；0 → 画真 0", async () => {
    summaryOverride = { avg_elapsed_ms: null };
    await renderAndWaitData();
    const stat = screen.getByTestId("task-avg-stat");
    expect(stat.querySelector(".ant-statistic-content")?.textContent).toBe("-");
  });

  it("D420 avg_elapsed_ms=0 → 平均耗时「0 ms」（真 0 不画哨兵）", async () => {
    summaryOverride = { avg_elapsed_ms: 0 };
    await renderAndWaitData();
    // 不等到货就拿哨兵帧比 "0 ms" 是巧合：首帧 summary=null 也画 "-"，而 "0 ms" 只有
    // 回执到货才可能出现——反过来 null 那条则会在骨架帧上**假绿**（两条都靠运气）。
    const stat = screen.getByTestId("task-avg-stat");
    expect(stat.querySelector(".ant-statistic-content")?.textContent).toBe("0 ms");
  });

  it("D420 保留期独立成区：清理钮不在 KPI 卡内；越界输入只报界值提示且不发请求", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("场景r1")).toBeTruthy());
    const section = await screen.findByTestId("task-retention");
    // 三个既有 testid 原样在区里；KPI 卡里不再混动作
    expect(within(section).getByTestId("retention-preview-btn")).toBeTruthy();
    expect(within(section).getByTestId("retention-set")).toBeTruthy();
    expect(within(section).getByTestId("retention-cleanup-btn")).toBeTruthy();
    expect(screen.getByTestId("task-summary").querySelector('[data-testid^="retention-"]')).toBeNull();

    // 越界（>36500）：预览与设置各自报界值句（数字来自 numfmt 真源），且一条请求都不发
    fireEvent.change(screen.getByTestId("retention-set-input"), { target: { value: "99999" } });
    fireEvent.click(screen.getByTestId("retention-preview-btn"));
    expect(await screen.findByText("保留期须为 1..36500 天")).toBeTruthy();
    fireEvent.click(screen.getByTestId("retention-set-btn"));
    await waitFor(() => {
      expect(calls.some((x) => /\/task-center\/retention/.test(x.url))).toBe(false);
    });
  });
});
