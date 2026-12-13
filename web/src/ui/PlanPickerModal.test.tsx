// F-11 选计划弹窗（ui/PlanPickerModal.tsx）的行为门。
//
// 后端 batch-create 端点由另一条车道同时在写，本测试**桩 global.fetch**（照 api/client.test.ts
// 的 load() 桩法）——这正好让「前端不依赖后端已落盘」可验证：端点存在性未验证，但送出去的
// URL/body 形状与三句 toast 的分叉在这里钉死。
//
// 本仓没装 @testing-library/jest-dom，只有 expect(el.textContent).toContain(...) 可用
// （toBeInTheDocument/toHaveTextContent 一律 Invalid Chai property）。afterEach 必须
// Modal.destroyAll()——antd 门户的定时器会把进程冻死（见 src/test.setup.ts 文件头）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { message } from "antd";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import PlanPickerModal, { groupSkipped, plannedRange } from "./PlanPickerModal";
import type { PlanRow } from "../api/plan";

// 深拷响应体：每次调用现拷一份全新对象图（真 fetch 每次解析出新对象——同引用交两次会把
// React 的 bail-out 吃成假绿。api.test.tsx / scenes.test.tsx 为这个付过学费）。
function deepResp(body: unknown) {
  return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(body)) } as unknown as Response;
}
function errResp(status: number, code: string, msg: string) {
  return { ok: false, status, json: async () => ({ code, message: msg, details: {} }) } as unknown as Response;
}

function plan(over: Partial<PlanRow> = {}): PlanRow {
  return { id: "pl1", project_id: "p1", name: "双十一回归", description: null, archived: false,
    created_by: null, updated_by: null, created_at: null, updated_at: null, ...over };
}

const ADMIN = ["*"];

// 计划清单/环境清单的 fetch 桩路由（URL 前缀匹配，按调用记录）。
type Stub = {
  plans?: PlanRow[];
  plansTotal?: number | null;
  plansFail?: boolean;
  envs?: Array<{ id: string; name: string }>;
  envsFail?: boolean;
  onBatchCreate?: (body: Record<string, unknown>) => unknown;
  batchStatus?: number;
  batchCode?: string;
  batchMsg?: string;
};
function stubFetch(opts: Stub) {
  const posts: Array<{ url: string; body: Record<string, unknown> }> = [];
  const gets: string[] = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "POST" && url.includes("/case-links/batch-create")) {
      posts.push({ url, body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
      if (opts.batchStatus && opts.batchStatus >= 400) {
        return errResp(opts.batchStatus, opts.batchCode ?? "err", opts.batchMsg ?? "后端拒绝");
      }
      const out = opts.onBatchCreate
        ? opts.onBatchCreate(posts[posts.length - 1].body)
        : { created: posts[posts.length - 1].body.subject_ids ? (posts[posts.length - 1].body.subject_ids as string[]).length : 0, skipped: [] };
      return deepResp(out);
    }
    if (url.includes("/plans?")) {
      gets.push(url);
      if (opts.plansFail) return errResp(500, "boom", "列表炸了");
      const items = opts.plans ?? [plan()];
      return deepResp({ items, next_cursor: null, total: opts.plansTotal ?? items.length });
    }
    if (url.includes("/envs?")) {
      gets.push(url);
      if (opts.envsFail) return errResp(500, "boom", "env 炸了");
      return deepResp({ items: opts.envs ?? [{ id: "e1", project_id: "p1", name: "预发", position: 0, config: null }],
        next_cursor: null });
    }
    return deepResp({ items: [] });
  }) as unknown as typeof fetch;
  return { posts, gets };
}

function openProps(over: Record<string, unknown> = {}) {
  return { open: true, projectId: "p1", perms: ADMIN, subjectType: "ui_case",
    subjectIds: ["c1", "c2"], onClose: () => {}, onDone: () => {}, testId: "pick", ...over };
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  // antd message 的 3s 自动关定时器属于 rc-notification 的内部 state，不随组件卸载消失；
  // jsdom 拆掉后它才触发 → "window is not defined" → 退出码 1（test.setup.ts 同款，本地再关一次保险）。
  message.destroy();
});

describe("打开时的取数与门", () => {
  it("admin：开窗拉计划清单一次", async () => {
    const { gets } = stubFetch({ plans: [plan({ id: "pl1" }), plan({ id: "pl2", name: "日常巡检" })] });
    render(<PlanPickerModal {...openProps()} />);
    await screen.findByTestId("pick-plan-name-pl1");
    expect(gets.filter((u) => u.includes("/plans?"))).toHaveLength(1);
    expect(document.body.textContent).toContain("双十一回归");
    expect(document.body.textContent).toContain("日常巡检");
  });

  it('「共 N 条」全屏只出现一次（句子归 ListPager 画，本组件不重复印）', async () => {
    // 为什么钉这条：真浏览器实测（.tmp/p41-f11.mjs）640 与 1024 两档都印了**两遍**
    // 「共 2 条」—— ListPager 自己经 antd `showTotal` 印一份（shared/listPagination.tsx），
    // 本组件底部又手写了一份。别的门都抓不到：它不是版式（jsdom 无量）、不是词表
    // （句子本身是对的）、testid 全站零引用（删了也不会有人红）。
    // 数的是整棵 DOM 里这句的出现次数，不是「有没有某个 testid」—— 那样只会钉住实现，
    // 换个组件再写一遍照样绿。
    stubFetch({ plans: [plan({ id: "pl1" }), plan({ id: "pl2", name: "日常巡检" })] });
    render(<PlanPickerModal {...openProps()} />);
    await screen.findByTestId("pick-plan-name-pl1");
    const hits = (document.body.textContent || "").match(/共 2 条/g) ?? [];
    expect(hits, '「共 2 条」重复出现 = 本组件又自己印了一遍').toHaveLength(1);
  });

  it("缺 testplan:plan:read：一条 /plans? 都不发（不画假下拉，也不请求）", async () => {
    const { gets } = stubFetch({});
    render(<PlanPickerModal {...openProps({ perms: ["*:read", "-testplan:*"] })} />);
    await new Promise((r) => setTimeout(r, 30));
    expect(gets.filter((u) => u.includes("/plans?"))).toHaveLength(0);
    expect(screen.getByTestId("pick-empty").textContent).toContain("看不到这个项目的测试计划");
  });

  it("空清单：说「这个项目还没有测试计划」并说明怎么创建（无把手空态：查完的答案，建计划不在弹窗职责里）", async () => {
    stubFetch({ plans: [], plansTotal: 0 });
    render(<PlanPickerModal {...openProps()} />);
    await screen.findByTestId("pick-none");
    expect(screen.getByTestId("pick-none").textContent).toContain("还没有测试计划");
  });

  it("清单没取到：说「没取到」并给重试；点重试再发一条", async () => {
    const { gets } = stubFetch({ plansFail: true });
    render(<PlanPickerModal {...openProps()} />);
    await screen.findByTestId("pick-list-error");
    expect(screen.getByTestId("pick-list-error").textContent).toContain("计划清单没取到");
    fireEvent.click(screen.getByTestId("pick-list-retry"));
    await new Promise((r) => setTimeout(r, 30));
    expect(gets.filter((u) => u.includes("/plans?")).length).toBeGreaterThanOrEqual(2);
  });
});

describe("列集与归档不可选", () => {
  it("四列齐全：名称/状态/责任人/计划起止", async () => {
    stubFetch({ plans: [plan({ owner_name: "张三", planned_start: "2026-11-01T00:00:00Z",
      planned_end: "2026-11-05T00:00:00Z" })] });
    render(<PlanPickerModal {...openProps()} />);
    await screen.findByTestId("pick-plan-name-pl1");
    expect(document.body.textContent).toContain("名称");
    expect(document.body.textContent).toContain("状态");
    expect(document.body.textContent).toContain("责任人");
    expect(document.body.textContent).toContain("计划起止");
    expect(screen.getByTestId("pick-owner-pl1").textContent).toBe("张三");
    expect(screen.getByTestId("pick-planned-pl1").textContent).toContain("~");
  });

  it("行级锚点带行 id：两行 = 两个互不相同的锚点（不是同名重复 DOM id）", async () => {
    // 这条是「锚点必须逐行可寻址」的门：列定义层算锚点（不带 row.id）时渲染 N 行就有
    // N 个同名 testid，getByTestId 直接抛 "Found multiple elements"，e2e 也只能钉住
    // 「表里随便有一行」。先例见 ui/reportColumns.tsx 的 cellId(key, row)。
    stubFetch({ plans: [plan({ id: "pl1" }), plan({ id: "pl2", name: "计划二" })] });
    render(<PlanPickerModal {...openProps()} />);
    expect((await screen.findByTestId("pick-plan-name-pl1")).textContent).toContain("双十一回归");
    expect(screen.getByTestId("pick-plan-name-pl2").textContent).toContain("计划二");
    expect(screen.getAllByTestId(/^pick-plan-name-/)).toHaveLength(2);
  });

  it("归档行：画「已归档」、radio 不可选、点行不选中、原因写在行上", async () => {
    stubFetch({ plans: [plan({ id: "plA", archived: true })] });
    render(<PlanPickerModal {...openProps()} />);
    await screen.findByTestId("pick-archived-plA");
    expect(screen.getByTestId("pick-archived-plA").textContent).toContain("已归档");
    const radios = Array.from(document.querySelectorAll<HTMLInputElement>(".ant-table-tbody input[type=radio]"));
    expect(radios.length).toBe(1);
    expect(radios[0].disabled).toBe(true);
    // 点整行也不该选中（归档行不接 onClick）→ 提交按钮保持禁用
    fireEvent.click(document.querySelector(".ant-table-tbody tr.ant-table-row")!);
    expect((screen.getByTestId("pick-submit") as HTMLButtonElement).disabled).toBe(true);
  });

  it("未归档：状态列不画展示态只画一句为什么", async () => {
    stubFetch({ plans: [plan({ archived: false })] });
    render(<PlanPickerModal {...openProps()} />);
    await screen.findByTestId("pick-archived-pl1");
    // 「未开始/进行中/已完成」绝不能出现在这一格（列表端点没给过那数）
    expect(screen.getByTestId("pick-archived-pl1").textContent).toBe("—");
  });
});

describe("单选计划 + 环境省略语义", () => {
  it("单选：点第二行，选中从第一行换过来（radio 不是 checkbox）", async () => {
    stubFetch({ plans: [plan({ id: "pl1" }), plan({ id: "pl2", name: "计划二" })] });
    render(<PlanPickerModal {...openProps()} />);
    await screen.findByTestId("pick-plan-name-pl1");
    const radios = Array.from(document.querySelectorAll<HTMLInputElement>(".ant-table-tbody input[type=radio]"));
    expect(radios.length).toBe(2);
    // 表格里必须是 radio（不是 checkbox）——本仓第一处单选表
    expect(radios.every((r) => r.type === "radio")).toBe(true);
    fireEvent.click(radios[0]);
    await waitFor(() => expect((screen.getByTestId("pick-submit") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(document.querySelectorAll(".ant-table-tbody tr.ant-table-row")[1]);
    // 换选后第一行的 radio 不再 checked（单选的物理表现）
    await waitFor(() => {
      const rs = Array.from(document.querySelectorAll<HTMLInputElement>(".ant-table-tbody input[type=radio]"));
      expect(rs[1].checked).toBe(true);
      expect(rs[0].checked).toBe(false);
    });
  });

  it("没选环境 → body 里整个没有 env_id 这个键（不是 null）", async () => {
    const { posts } = stubFetch({
      plans: [plan({ id: "pl1" })],
      onBatchCreate: () => ({ created: 2, skipped: [] }),
    });
    render(<PlanPickerModal {...openProps({ subjectIds: ["c1", "c2"] })} />);
    await screen.findByTestId("pick-plan-name-pl1");
    fireEvent.click(document.querySelector(".ant-table-tbody tr.ant-table-row")!);
    fireEvent.click(screen.getByTestId("pick-submit"));
    await waitFor(() => expect(posts).toHaveLength(1));
    const body = posts[0].body;
    expect("env_id" in body).toBe(false);
    expect(body.project_id).toBe("p1");
    expect(body.plan_id).toBe("pl1");
    expect(body.subject_type).toBe("ui_case");
    expect(body.subject_ids).toEqual(["c1", "c2"]);
  });

  it("选了环境 → body 带 env_id", async () => {
    const { posts } = stubFetch({
      plans: [plan({ id: "pl1" })],
      envs: [{ id: "e7", name: "预发" }],
      onBatchCreate: () => ({ created: 2, skipped: [] }),
    });
    render(<PlanPickerModal {...openProps()} />);
    await screen.findByTestId("pick-plan-name-pl1");
    fireEvent.click(document.querySelector(".ant-table-tbody tr.ant-table-row")!);
    fireEvent.mouseDown(document.querySelector(".ant-select .ant-select-selector")!);
    fireEvent.click(await screen.findByText("预发", { selector: ".ant-select-item-option-content" }));
    fireEvent.click(screen.getByTestId("pick-submit"));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].body.env_id).toBe("e7");
  });

  it("缺 env:config:read：不摆假下拉，发一句「不提供环境覆盖」的说明", async () => {
    stubFetch({});
    // perms 有计划读、无 env 读
    render(<PlanPickerModal {...openProps({ perms: ["testplan:*"] })} />);
    await screen.findByTestId("pick-plan-name-pl1");
    expect(screen.queryByTestId("pick-env")).toBeNull();
    expect(screen.getByTestId("pick-env-note").textContent).toContain("没有 env:config:read 权限");
  });

  it("环境清单没取到 → placeholder 说「环境清单没取到」而不是「还没有环境」", async () => {
    stubFetch({ envsFail: true });
    render(<PlanPickerModal {...openProps()} />);
    await screen.findByTestId("pick-plan-name-pl1");
    const sel = screen.getByTestId("pick-env");
    await waitFor(() => expect(sel.closest(".ant-select")?.textContent).toContain("环境清单没取到"));
  });
});

describe("三句 toast 的分叉（互斥不叠句）", () => {
  it("全成功：已把 N 条挂入计划「<计划名>」", async () => {
    const ok = vi.spyOn(message, "success");
    const warn = vi.spyOn(message, "warning");
    stubFetch({ plans: [plan({ id: "pl1", name: "双十一回归" })],
      onBatchCreate: () => ({ created: 2, skipped: [] }) });
    const onDone = vi.fn();
    render(<PlanPickerModal {...openProps({ subjectIds: ["c1", "c2"], onDone })} />);
    await screen.findByTestId("pick-plan-name-pl1");
    fireEvent.click(document.querySelector(".ant-table-tbody tr.ant-table-row")!);
    fireEvent.click(screen.getByTestId("pick-submit"));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(2, "双十一回归"));
    expect(ok).toHaveBeenCalledWith("已把 2 条挂入计划「双十一回归」");
    expect(warn).not.toHaveBeenCalled();
  });

  it("部分成功：已挂入 N 条，M 条没挂上：<按 reason 分组>", async () => {
    const warn = vi.spyOn(message, "warning");
    stubFetch({ plans: [plan({ id: "pl1", name: "双十一回归" })],
      onBatchCreate: () => ({ created: 3, skipped: [
        // detail 的真形状 = 后端 PlanLinkSkip.detail（dict | None），already_linked 那支后端给 null；
        // 这里不塞字符串假形状 —— 类型收紧成 Record|null 后，桩也得说实话（虽然 toast 不读它）。
        { subject_id: "x1", reason: "already_linked", detail: null },
        { subject_id: "x2", reason: "already_linked", detail: null },
      ] }) });
    const onDone = vi.fn();
    render(<PlanPickerModal {...openProps({ subjectIds: ["c1", "c2", "c3", "c4", "c5"], onDone })} />);
    await screen.findByTestId("pick-plan-name-pl1");
    fireEvent.click(document.querySelector(".ant-table-tbody tr.ant-table-row")!);
    fireEvent.click(screen.getByTestId("pick-submit"));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(warn).toHaveBeenCalledWith("已挂入 3 条，2 条没挂上：2 条已在计划中");
  });

  it("一条都没挂上：一句「一条都没挂上：<分组>」，且弹窗不关（onDone 不调）", async () => {
    const warn = vi.spyOn(message, "warning");
    stubFetch({ plans: [plan({ id: "pl1", name: "双十一回归" })],
      onBatchCreate: () => ({ created: 0, skipped: [
        { subject_id: "x1", reason: "already_linked", detail: null },
        { subject_id: "x2", reason: "subject_missing", detail: null },
      ] }) });
    const onDone = vi.fn();
    render(<PlanPickerModal {...openProps({ subjectIds: ["c1", "c2"], onDone })} />);
    await screen.findByTestId("pick-plan-name-pl1");
    fireEvent.click(document.querySelector(".ant-table-tbody tr.ant-table-row")!);
    fireEvent.click(screen.getByTestId("pick-submit"));
    await waitFor(() => expect(warn).toHaveBeenCalledWith("一条都没挂上：1 条已在计划中、1 条对象不存在或不属于本项目"));
    // 弹窗不关：提交按钮还在 DOM 里
    expect(screen.getByTestId("pick-submit")).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
  });

  it("全 0（既没建也没跳过）→ 不许静默成功：原地留一句「后端没有回应结果」，onDone 不调", async () => {
    stubFetch({ plans: [plan({ id: "pl1" })], onBatchCreate: () => ({ created: 0, skipped: [] }) });
    const onDone = vi.fn();
    render(<PlanPickerModal {...openProps({ onDone })} />);
    await screen.findByTestId("pick-plan-name-pl1");
    fireEvent.click(document.querySelector(".ant-table-tbody tr.ant-table-row")!);
    fireEvent.click(screen.getByTestId("pick-submit"));
    await screen.findByTestId("pick-submit-error");
    expect(screen.getByTestId("pick-submit-error").textContent).toContain("后端没有回应结果");
    expect(onDone).not.toHaveBeenCalled();
  });

  it("后端整批拒绝（409 归档）→ 原话回显在原地，不关窗、不调 onDone", async () => {
    stubFetch({ plans: [plan({ id: "pl1" })], batchStatus: 409, batchCode: "already_archived",
      batchMsg: "计划已归档，不能再挂入用例" });
    const onDone = vi.fn();
    render(<PlanPickerModal {...openProps({ onDone })} />);
    await screen.findByTestId("pick-plan-name-pl1");
    fireEvent.click(document.querySelector(".ant-table-tbody tr.ant-table-row")!);
    fireEvent.click(screen.getByTestId("pick-submit"));
    await screen.findByTestId("pick-submit-error");
    expect(screen.getByTestId("pick-submit-error").textContent).toContain("计划已归档，不能再挂入用例");
    expect(onDone).not.toHaveBeenCalled();
  });

  it("提交中：onSubmittingChange 上报 true→false（页面据此置起批量菜单 busy）", async () => {
    const seq: boolean[] = [];
    stubFetch({ plans: [plan({ id: "pl1" })], onBatchCreate: () => ({ created: 1, skipped: [] }) });
    render(<PlanPickerModal {...openProps({ subjectIds: ["c1"],
      onSubmittingChange: (b: boolean) => seq.push(b) })} />);
    await screen.findByTestId("pick-plan-name-pl1");
    fireEvent.click(document.querySelector(".ant-table-tbody tr.ant-table-row")!);
    fireEvent.click(screen.getByTestId("pick-submit"));
    await waitFor(() => expect(seq).toContain(false));
    expect(seq[0]).toBe(true);
  });
});

describe("词表与格式化的纯函数", () => {
  it("groupSkipped：按 reason 分组，未知码原样输出（不编中文）", () => {
    expect(groupSkipped([{ reason: "already_linked" }, { reason: "already_linked" },
      { reason: "duplicate_in_request" }]))
      .toBe("2 条已在计划中、1 条本次提交里重复");
    expect(groupSkipped([{ reason: "brand_new_code" }])).toBe("1 条brand_new_code");
  });

  it("groupSkipped：第四支 subject_disabled 出中文而不是生码（后端 reason 是四值，不是三值）", () => {
    // 后端 PLAN_LINK_SKIP_REASONS 有四支（第四支按盘补的：单条版对停用用例说的是独立的一句话，
    // 并进 subject_missing 就是把「还能启用」报成「数据没了」）。词表漏这一支时这里会渲染成
    // `1 条subject_disabled` —— 生码上屏，正是 `?? reason` 兜底要避免的形状。
    expect(groupSkipped([{ reason: "subject_disabled" }])).toBe("1 条已停用，先在用例里启用");
    // 与既有三支同框时照常按 reason 分组计数
    expect(groupSkipped([{ reason: "subject_disabled" }, { reason: "subject_disabled" },
      { reason: "already_linked" }]))
      .toBe("2 条已停用，先在用例里启用、1 条已在计划中");
  });

  it("plannedRange：都缺画「—」，只缺一端说缺的那端，都在画 A ~ B", () => {
    expect(plannedRange({ planned_start: null, planned_end: null } as PlanRow)).toBe("—");
    expect(plannedRange({ planned_start: "2026-11-01T00:00:00Z", planned_end: "2026-11-05T00:00:00Z" } as PlanRow))
      .toBe("2026-11-01 ~ 2026-11-05");
    expect(plannedRange({ planned_start: null, planned_end: "2026-11-05T00:00:00Z" } as PlanRow))
      .toContain("结束 2026-11-05");
    expect(plannedRange({ planned_start: "2026-11-01T00:00:00Z", planned_end: null } as PlanRow))
      .toContain("结束未填");
  });
});
