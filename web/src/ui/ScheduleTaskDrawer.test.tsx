// 定时任务抽屉（ui/ScheduleTaskDrawer.tsx）——本组件此前零测试（债单 ① 第 1 名，26 个 testid）。
//
// 抽屉有两副形态（SCHEDULE_MODE 的注释）：页体供候选（新建/编辑，页体拉名单）与
// lockedSubject（行内入口，主体类型与对象定死、候选自拉单份）。本文件钉的是抽屉
// 自己的契约，与页级 schedules.test.tsx 分工：页级钉「页体供候选」路径，这里钉
// lockedSubject 形态 + 保存 body 契约 + cron 预览 + 422 原话回显 + 渠道 403 降级 + 权限门。
//
// 手法照 schedules.test.tsx / CaseList.d671.test.tsx：global.fetch 全 mock，
// calls 记录已解析 body（别 JSON.parse）；matchMedia 桩照 ui/adb/DeviceSelect.test.tsx。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { message } from "antd";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import ScheduleTaskDrawer, { type ScheduleTaskDrawerProps } from "./ScheduleTaskDrawer";
import type { TaskRow } from "./ScheduleTaskDrawer";
import { useAuth } from "../auth/store";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

function task(id: string, over: Partial<TaskRow> = {}): TaskRow {
  return {
    id, project_id: "p1", name: "任务" + id, subject_type: "scenario", subject_id: "s1",
    cron: "0 2 * * *", env_id: null, enabled: 1, notify_channel_ids: [],
    last_run: null, consecutive_failures: 0, created_at: null, updated_at: null, ...over,
  };
}

const RESP = {
  // 候选名单（lockedSubject 形态抽屉自拉）
  perfCases: { items: [{ id: "c1", name: "压测首页" }], next_cursor: null },
  envs: { items: [{ id: "e1", name: "测试环境" }], next_cursor: null },
  channels: { items: [{ id: "ch1", name: "邮件组" }], next_cursor: null },
  NEXT5: { cron: "30 9 * * *", times: ["2026-12-19T02:00:00+08:00", "2026-12-20T02:00:00+08:00",
    "2026-12-21T02:00:00+08:00", "2026-12-22T02:00:00+08:00", "2026-12-23T02:00:00+08:00"] },
  // crontab 原话（后端 _check_cron 的 422 message 形状）——前端只回显不重写
  CRON422: { code: "validation_failed", message: "cron 非法：Bug in crontab: 6 is not in range (0 - 59)!",
    details: { cron: "60 2 * * *" } },
};

interface BackendOpts {
  /** 渠道候选 403（降级只读提示腿）。 */
  channelsStatus?: number;
  /** 新建 POST 直接 422（原话回显腿）。 */
  createStatus?: number;
  /** 预览（next-5）返 422（预览失败腿）。 */
  previewStatus?: number;
}

const calls: { url: string; method: string; body: unknown }[] = [];

function mockBackend(over: BackendOpts = {}) {
  calls.length = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    const resp = (status: number, json: unknown) => ({
      ok: status < 400, status,
      // 每次调用现拷一份：真 fetch 每次解析出全新对象图，同引用交两次会被 React
      // 按同一性 bail-out 吃成假绿（schedules.test.tsx 文件头同款）。
      json: async () => JSON.parse(JSON.stringify(json)) as unknown,
    }) as unknown as Response;
    if (url.includes("/performance-cases?") && method === "GET") return resp(200, RESP.perfCases);
    if (url.includes("/envs?") && method === "GET") return resp(200, RESP.envs);
    if (url.includes("/notify-channels?") && method === "GET") {
      if (over.channelsStatus === 403) return resp(403, { code: "forbidden", message: "无权查看通知渠道", details: {} });
      return resp(200, RESP.channels);
    }
    if (url.includes("/schedule-tasks/next-5") && method === "POST") {
      if (over.previewStatus === 422) return resp(422, RESP.CRON422);
      return resp(200, RESP.NEXT5);
    }
    if (url.endsWith("/schedule-tasks") && method === "POST") {
      if (over.createStatus === 422) return resp(422, RESP.CRON422);
      return resp(201, { ...task("st9"), ...body, created_at: null, updated_at: null });
    }
    const m = url.match(/\/schedule-tasks\/([^/?]+)$/);
    if (m && method === "PATCH") return resp(200, { ...task(m[1]), ...body });
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
}

/** 渲染 lockedSubject 形态抽屉（行内入口形态：压测用例/计划行内「定时任务」）。 */
function renderLocked(over: Partial<ScheduleTaskDrawerProps> = {}) {
  return render(
    <ScheduleTaskDrawer open editing={null} projectId="p1"
      lockedSubject={{ type: "perf_case", subjectId: "c1" }}
      onClose={() => {}} onSaved={() => {}} {...over} />,
  );
}

beforeEach(() => {
  cleanup();
  localStorage.clear(); // 没 token 时 api() 不会去走 401→refresh 那条岔路
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  message.destroy(); // 失败路径会弹 message.error，定时器得在 jsdom 拆掉前关掉
});

describe("定时任务抽屉 · lockedSubject 形态（行内入口）", () => {
  it("主体类型与对象只读定死：渲染锁定标签，不渲染可改的 Select，候选由抽屉自拉", async () => {
    mockBackend();
    renderLocked();
    // 锁定标签：类型 = 性能
    await waitFor(() => expect(screen.getByTestId("schedule-field-subject_type-locked")).toBeTruthy());
    expect(screen.getByTestId("schedule-field-subject_type-locked").textContent).toContain("性能");
    // 对象 = 压测首页（自拉候选落地后显示名字；名单外才截断 id）
    await waitFor(() => expect(screen.getByTestId("schedule-field-subject_id-locked").textContent).toContain("压测首页"));
    // 锁定形态下主体类型/对象都不是可改的 Select
    expect(screen.queryByTestId("schedule-field-subject_type")).toBeNull();
    expect(screen.queryByTestId("schedule-field-subject_id")).toBeNull();
    // 候选自拉：lockedSubject 形态抽屉自己打 /performance-cases?（页体供候选的六份名单没有）
    await waitFor(() => expect(calls.some((c) => c.method === "GET" && c.url.includes("/performance-cases?"))).toBe(true));
  });

  it("保存发 POST /schedule-tasks：subject_type=perf_case、subject_id 锁定值、cron 默认 0 2 * * *", async () => {
    mockBackend();
    renderLocked();
    await waitFor(() => expect(screen.getByTestId("schedule-save")).toBeTruthy());
    fireEvent.change(screen.getByTestId("schedule-field-name"), { target: { value: "每日压测" } });
    fireEvent.click(screen.getByTestId("schedule-save"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/schedule-tasks"))).toBe(true));
    const post = calls.find((c) => c.method === "POST" && c.url.endsWith("/schedule-tasks"))!;
    expect(post.body).toMatchObject({
      project_id: "p1",
      name: "每日压测",
      subject_type: "perf_case",
      subject_id: "c1", // 锁定形态：subject_id 就是行内入口带进来的那个对象
      cron: "0 2 * * *",
    });
  });

  it("后端 422 的 crontab 原话逐字节进 Alert（原话回显不翻译），抽屉留着可改可重试", async () => {
    mockBackend({ createStatus: 422 });
    renderLocked();
    await waitFor(() => expect(screen.getByTestId("schedule-save")).toBeTruthy());
    fireEvent.change(screen.getByTestId("schedule-field-name"), { target: { value: "每日压测" } });
    fireEvent.click(screen.getByTestId("schedule-save"));
    await waitFor(() => expect(screen.getByTestId("schedule-save-error-text")).toBeTruthy());
    expect(screen.getByTestId("schedule-save-error-text").textContent)
      .toContain("Bug in crontab: 6 is not in range (0 - 59)!");
    // 抽屉不关：错误回显在抽屉里，用户可改 cron 再试
    expect(screen.getByTestId("schedule-save")).toBeTruthy();
  });

  it("[预览未来 5 次] 打 /schedule-tasks/next-5 且带的是当前草稿 cron，时刻逐条上屏", async () => {
    mockBackend();
    renderLocked();
    await waitFor(() => expect(screen.getByTestId("schedule-preview-btn")).toBeTruthy());
    // 缺省态 = 每天 02:00：预览带的是当前草稿 cron（0 2 * * *），不是初始空串
    fireEvent.click(screen.getByTestId("schedule-preview-btn"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.includes("/schedule-tasks/next-5"))).toBe(true));
    const preview = calls.find((c) => c.method === "POST" && c.url.includes("/schedule-tasks/next-5"))!;
    expect((preview.body as { cron?: string }).cron).toBe("0 2 * * *");
    // 未来 5 次时刻逐条上屏（fmtTime 带 +08:00 的 Shanghai 日历：02:00:00 原样）
    await waitFor(() => expect(screen.getAllByTestId("schedule-preview-time")).toHaveLength(5));
    expect(screen.getAllByTestId("schedule-preview-time")[0].textContent).toContain("2026-12-19");
  });

  it("渠道候选 403：降级成只读提示（喊权限），已挂 id 原样留形，绝不编造渠道名", async () => {
    mockBackend({ channelsStatus: 403 });
    renderLocked();
    await waitFor(() => expect(screen.getByTestId("schedule-channels-fallback")).toBeTruthy());
    // 降级提示在：403 才许喊「权限」
    expect(screen.getByTestId("schedule-channels-fallback").textContent).toContain("无渠道读取权限");
    // 可编辑的多选 Select 不渲染（降级成只读提示）
    expect(screen.queryByTestId("schedule-field-channels")).toBeNull();
    // 已挂渠道 ID 原样留形（新建无已挂 id → 画（无）），绝不编造渠道名
    expect(screen.getByTestId("schedule-channels-fallback").textContent).toContain("（无）");
  });
});

describe("定时任务抽屉 · cron 三选与将写入串", () => {
  it("计划三选缺省=每天；将写入串逐字同屏（将写入：0 2 * * *）", async () => {
    mockBackend();
    renderLocked();
    await waitFor(() => expect(screen.getByTestId("schedule-plan-mode")).toBeTruthy());
    expect(screen.getByTestId("schedule-plan-derived").textContent).toBe("将写入：0 2 * * *");
  });

  it("切到每周并勾星期二：将写入串跟着变（将写入：0 2 * * 2）", async () => {
    mockBackend();
    renderLocked();
    await waitFor(() => expect(screen.getByTestId("schedule-plan-mode")).toBeTruthy());
    // 切到每周
    const group = screen.getByTestId("schedule-plan-mode");
    const weeklyInput = [...group.querySelectorAll("label")].find(
      (l) => l.querySelector(".ant-radio-label")?.textContent === "每周",
    )!;
    fireEvent.click(weeklyInput.querySelector("input") as HTMLElement);
    await waitFor(() => expect(screen.getByTestId("schedule-plan-days")).toBeTruthy());
    // 勾周二（DOW_NAMES 用「周二」不是「星期二」；antd Checkbox 的文本在 span.ant-checkbox-label 里）
    const days = screen.getByTestId("schedule-plan-days");
    const tueInput = [...days.querySelectorAll("label")].find(
      (l) => l.querySelector(".ant-checkbox-label")?.textContent === "周二",
    )!;
    fireEvent.click(tueInput.querySelector("input") as HTMLElement);
    await waitFor(() => expect(screen.getByTestId("schedule-plan-derived").textContent).toBe("将写入：0 2 * * 2"));
  });

  it("切到自定义：raw 串原样进输入框，将写入串跟着变；预览 422 原话回显", async () => {
    mockBackend({ previewStatus: 422 });
    renderLocked();
    await waitFor(() => expect(screen.getByTestId("schedule-plan-mode")).toBeTruthy());
    // 切到自定义
    const group = screen.getByTestId("schedule-plan-mode");
    const customInput = [...group.querySelectorAll("label")].find(
      (l) => l.querySelector(".ant-radio-label")?.textContent === "自定义 cron",
    )!;
    fireEvent.click(customInput.querySelector("input") as HTMLElement);
    await waitFor(() => expect(screen.getByTestId("schedule-field-cron")).toBeTruthy());
    // 填一个必被后端拒的串，预览：422 原话回显在预览区，不翻译
    fireEvent.change(screen.getByTestId("schedule-field-cron"), { target: { value: "60 2 * * *" } });
    expect(screen.getByTestId("schedule-plan-derived").textContent).toBe("将写入：60 2 * * *");
    fireEvent.click(screen.getByTestId("schedule-preview-btn"));
    await waitFor(() => expect(screen.getByTestId("schedule-preview-error")).toBeTruthy());
    expect(screen.getByTestId("schedule-preview-error").textContent)
      .toContain("Bug in crontab: 6 is not in range (0 - 59)!");
  });
});

// ── 编辑形态（页体供候选）──────────────────────────────────────────────────
describe("定时任务抽屉 · 编辑形态（页体供候选）", () => {
  it("编辑既有任务：字段预填，保存发 PATCH 到 /schedule-tasks/{id}", async () => {
    mockBackend();
    const editing = task("t1", { name: "夜间回归", subject_type: "plan", subject_id: "p9", cron: "30 9 * * *" });
    render(
      <ScheduleTaskDrawer open editing={editing} projectId="p1"
        plans={{ options: [{ value: "p9", label: "夜间回归计划" }], error: null }}
        onClose={() => {}} onSaved={() => {}} />,
    );
    await waitFor(() => expect(screen.getByTestId("schedule-save")).toBeTruthy());
    // 字段预填：名字、cron（30 9 * * * 反解落每周态，raw 串在自定义槽可见）
    expect((screen.getByTestId("schedule-field-name") as HTMLInputElement).value).toBe("夜间回归");
    // 编辑既有任务：候选不自拉（页体供候选形态不进自拉分支）
    await waitFor(() => expect(screen.getByTestId("schedule-plan-derived").textContent).toBe("将写入：30 9 * * *"));
    fireEvent.click(screen.getByTestId("schedule-save"));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH" && /\/schedule-tasks\/t1$/.test(c.url))).toBe(true));
    const patch = calls.find((c) => c.method === "PATCH" && /\/schedule-tasks\/t1$/.test(c.url))!;
    expect(patch.body).toMatchObject({
      project_id: "p1", name: "夜间回归", subject_type: "plan", subject_id: "p9", cron: "30 9 * * *",
    });
  });

  it("无 schedule:task:create/update 权限：保存钮不渲染（不是置灰）", async () => {
    mockBackend();
    useAuth.setState({ project: { ...PROJECT, my_perms: ["*:read"] }, ready: true });
    render(
      <ScheduleTaskDrawer open editing={null} projectId="p1"
        lockedSubject={{ type: "perf_case", subjectId: "c1" }}
        onClose={() => {}} onSaved={() => {}} />,
    );
    await waitFor(() => expect(screen.getByTestId("schedule-field-name")).toBeTruthy());
    expect(screen.queryByTestId("schedule-save")).toBeNull();
  });
});