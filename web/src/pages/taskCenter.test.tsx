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

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    let body: unknown = init?.body;
    if (typeof body === "string") body = JSON.parse(body);
    calls.push({ url, method, body });
    if (url.includes("/task-center/summary")) {
      return resp(200, { total: 2, queued: 1, running: 0, passed: 1, failed: 0,
        error: 0, cancelled: 0, active: 1, pass_rate: 100, avg_elapsed_ms: 1200 });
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
    // D381 首刀：保留期 dry-run 预览（读「将清理多少」，不删除）
    if (url.includes("/task-center/retention-preview")) {
      return resp(200, {
        retention_days: 90, cutoff: "2026-08-31T03:00:00",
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

/** 行操作合并为「详情 + ⋯」（§3.1）：次要动作要点开这一行的菜单才进 DOM。
 *  find* 而不是 get*：⋯ 随列表行到货，行没到就点等于测了个空。 */
async function openRowMenu(index: number, want: string): Promise<void> {
  const more = await screen.findAllByTestId("task-row-actions-more");
  fireEvent.click(more[index]);
  await waitFor(() => expect(screen.getByTestId(want)).toBeTruthy());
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

    const bar = await screen.findByTestId("task-batch-bar");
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
    // 成功之后重拉列表（selection 清空，批量条整条收起）
    await waitFor(() => expect(screen.queryByTestId("task-batch-bar")).toBeNull());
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
    await waitFor(() => expect(screen.getByTestId("task-batch-bar").textContent)
      .toContain("已全选当前筛选下 205 项"));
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

  // ── D389 第二刀：真清理＋全局保留期设置（能力被派发的腿，防孤儿端点）──────
  it("执行清理：预览后点执行→二次确认→发 POST 带 project_id＋confirm＝预览值", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("场景r1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("retention-preview-btn"));
    await screen.findByTestId("retention-preview"); // retention.retention_days=90 已落
    fireEvent.click(screen.getByTestId("retention-cleanup-btn"));
    // Modal.confirm 是静态弹层：按标题收窄（与 D237 同法），避免点到别家按钮
    const titles = await screen.findAllByText("按保留 90 天清理本项目的终态报告？");
    const modal = titles[0].closest(".ant-modal") as HTMLElement;
    fireEvent.click(within(modal).getByRole("button", { name: /执行清理/ }));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && /\/task-center\/retention-cleanup$/.test(x.url));
      expect(c).toBeTruthy();
      // confirm_retention_days＝预览的 90；retention_days 缺省不上线（undefined 被 JSON 剥掉）
      expect(c!.body).toEqual({ project_id: "p1", confirm_retention_days: 90 });
    });
    const out = await screen.findByTestId("retention-cleanup");
    expect(out.textContent).toContain("归档 1 run");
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
});
