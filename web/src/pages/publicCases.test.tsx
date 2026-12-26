// 公共用例库页（D294）组件测试：列表 / 建库 / 加入条目 / 复制 / 越权提示。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ConfigProvider, Modal } from "antd";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
window.scrollTo = (() => undefined) as unknown as typeof window.scrollTo;

import PublicCasesPage from "./publicCases";
import { useAuth } from "../auth/store";

const PROJECT = {
  id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"],
};
const READONLY = { ...PROJECT, my_role: "READONLY", my_perms: ["*:read", "-system:*"] };

const LIBS = [
  {
    id: "lib1", project_id: "p1", name: "回归公共库", description: "复用",
    visibility: "public", item_count: 1, created_by: "u1", created_by_name: "张三",
    created_at: "2026-11-23T02:00:00Z", updated_at: "2026-11-23T02:00:00Z",
    can_write: true, can_grant: true,
  },
  {
    id: "lib2", project_id: "p9", name: "支付受限库", description: null,
    visibility: "restricted", item_count: 0, created_by: "u9", created_by_name: "李四",
    created_at: "2026-11-22T02:00:00Z", updated_at: "2026-11-22T02:00:00Z",
    can_write: false, can_grant: false,
  },
];
// 缺口④：public 库对「非归属项目」成员可读但不可写。详情接口按此标志改返回 can_write=false，
// 模拟「读得到别人的 public 库、却写不了」的读侧门（不新增列表行，列表冻结口径「共 2 条」不动）。
let detailCanWrite = true;
const ITEM = {
  id: "i1", library_id: "lib1", case_name: "登录成功", priority: "P0",
  description: "原始描述", precondition: null, steps: [], remark: null,
  case_status: "prepare", tags: ["回归"], source_project_id: "p1", source_case_id: "c1",
  added_by: "u1", added_by_name: "张三", created_at: "2026-11-23T02:00:00Z",
};
// D1064：只读查看弹窗的字段用例要用「有步骤 / 有前置条件」的快照。改整份 ITEM 会牵动
// 既有编辑用例的预填断言，所以只在这里按字段覆盖；beforeEach → mockBackend 里清空重置。
let itemOverride: {
  precondition?: string | null;
  steps?: { desc: string; expected: string }[];
  remark?: string | null;
} | null = null;

const calls: { url: string; method: string; body: unknown }[] = [];
let addStatus = 201;
const addMessage = "只有库所属项目成员可写/授权";
let granted: string[] = ["p2"];

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

function mockBackend(): void {
  calls.length = 0;
  addStatus = 201;
  granted = ["p2"];
  detailCanWrite = true;
  itemOverride = null;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace("/api/v1", "");
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });

    if (method === "GET" && /^\/public-libraries\/[^/?]+\/items/.test(url)) {
      return resp(200, { items: [{ ...ITEM, ...(itemOverride ?? {}) }], total: 1 });
    }
    // lib3 是他人 public 库：可读条目但 can_write=false（缺口④读侧门）。
    if (method === "GET" && /^\/public-libraries\/[^/?]+(\?|$)/.test(url)) {
      const id = url.split("?")[0].split("/")[2];
      const lib = LIBS.find((l) => l.id === id) ?? LIBS[0];
      return resp(200, { ...lib, can_write: detailCanWrite, granted_project_ids: granted });
    }
    if (method === "GET" && url.startsWith("/public-libraries")) {
      return resp(200, { items: LIBS, total: LIBS.length });
    }
    if (method === "POST" && /^\/public-libraries\/[^/?]+\/grant$/.test(url)) {
      granted = (body as { project_ids: string[] }).project_ids;
      return resp(200, { ok: true, library_id: "lib1", granted_project_ids: granted });
    }
    if (method === "POST" && /^\/public-libraries\/[^/?]+\/items$/.test(url)) {
      if (addStatus !== 201) {
        return resp(addStatus, { code: "forbidden", message: addMessage, details: {} });
      }
      return resp(201, { ...ITEM, added_by: "u1" });
    }
    if (method === "POST" && url.startsWith("/public-libraries")) {
      return resp(201, { ...LIBS[0], id: "lib3", name: (body as { name: string }).name });
    }
    if (method === "POST" && /^\/public-cases\/[^/?]+\/copy$/.test(url)) {
      return resp(201, { ok: true, case_id: "c9", num: 100001, name: "登录成功" });
    }
    if (method === "PATCH" && /^\/public-cases\/[^/?]+$/.test(url)) {
      const b = body as { case_name?: string; priority?: string; description?: string | null };
      return resp(200, { ...ITEM, case_name: b.case_name ?? ITEM.case_name, priority: b.priority ?? ITEM.priority,
        description: b.description === undefined ? ITEM.description : b.description });
    }
    if (method === "DELETE" && /^\/public-cases\/[^/?]+$/.test(url)) {
      return resp(200, { ok: true });
    }
    if (method === "DELETE" && /^\/public-libraries\/[^/?]+(\?|$)/.test(url)) {
      return resp(200, { ok: true });
    }
    if (method === "GET" && url.startsWith("/functional-cases")) {
      return resp(200, { items: [{ id: "c1", num: 100001, name: "登录成功", priority: "P0" }], total: 1 });
    }
    if (method === "GET" && url.startsWith("/projects")) {
      return resp(200, { items: [
        { id: "p1", name: "履约" }, { id: "p2", name: "支付" }, { id: "p3", name: "营销" },
      ] });
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
}

afterEach(() => { Modal.destroyAll(); cleanup(); });
beforeEach(() => {
  cleanup();
  localStorage.clear();
  mockBackend();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

function renderPage(): void {
  render(<MemoryRouter><PublicCasesPage /></MemoryRouter>);
}

/** AntD Select 认 mouseDown；点外层 wrapper 不会展开浮层（与 api.test.tsx 同款）。 */
async function pickOption(testid: string, text: string): Promise<void> {
  const sel = screen.getByTestId(testid).querySelector(".ant-select-selector") as HTMLElement;
  fireEvent.mouseDown(sel);
  await waitFor(() => {
    const opts = Array.from(document.querySelectorAll(
      ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content"));
    expect(opts.some((o) => o.textContent?.includes(text))).toBe(true);
  });
  const opt = Array.from(document.querySelectorAll(
    ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content"))
    .find((o) => o.textContent?.includes(text)) as HTMLElement;
  fireEvent.click(opt);
}

describe("公共用例库列表", () => {
  it("渲染库名 / 可见范围 / 条目数 / 创建人 / 更新时间 / 操作", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("回归公共库")).toBeTruthy());
    expect(screen.getByTestId("pc-vis-lib1").textContent).toBe("所有项目可见");
    expect(screen.getByTestId("pc-vis-lib2").textContent).toBe("仅授权项目可见");
    expect(screen.getByTestId("pc-count-lib1").textContent).toBe("1");
    // D858：创建人 / 更新时间默认收进列设置（首屏只留 4 个真列）；勾回后仍要能看到。
    expect(screen.queryByText("张三")).toBeNull();
    expect(screen.queryByText("2026-11-23 10:00")).toBeNull();
    fireEvent.click(screen.getByTestId("pc-cols"));
    await waitFor(() => expect(screen.getByTestId("pc-col-panel")).toBeTruthy());
    const panel = screen.getByTestId("pc-col-panel");
    for (const label of ["创建人", "更新时间"]) {
      const cb = within(panel).getByLabelText(label) as HTMLInputElement;
      expect(cb.checked).toBe(false);
      fireEvent.click(cb);
    }
    await waitFor(() => expect(screen.getByText("张三")).toBeTruthy());
    expect(screen.getByText("张三")).toBeTruthy();
    expect(screen.getByText("2026-11-23 10:00")).toBeTruthy();
    expect(screen.getByTestId("list-pager").textContent).toContain("共 2 条");
    expect(screen.getByTestId("pc-detail-lib1")).toBeTruthy();
    // 对位 MS 圆形操作列：详情/删除常驻行内；删除只给库归属方（lib2 非归属方无删除）。
    expect(screen.getAllByTestId("publicCases-row-actions")).toHaveLength(2);
    expect(screen.getByTestId("pc-delete-lib1")).toBeTruthy();
    expect(screen.queryByTestId("pc-delete-lib2")).toBeNull();
    expect(screen.queryAllByTestId("publicCases-row-actions-more")).toHaveLength(0);
  });

  it("删除圆形图标常驻行内：lib1 有，lib2 全程没有", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("pc-detail-lib2")).toBeTruthy());
    expect(screen.getByTestId("pc-delete-lib1")).toBeTruthy();
    expect(screen.queryByTestId("pc-delete-lib2")).toBeNull();
  });

  it("READONLY：新建按钮与写操作不画（前端只做显隐，后端仍是真门）", async () => {
    useAuth.setState({ project: READONLY });
    renderPage();
    await waitFor(() => expect(screen.getByText("回归公共库")).toBeTruthy());
    expect(screen.queryByTestId("pc-new")).toBeNull();
    expect(screen.queryByTestId("pc-delete-lib1")).toBeNull();
  });

  // ── P0-7：单行删除必须有确认，且与批量同一句话 ────────────────────────────
  const DEL_CONTENT = "库内快照条目与授权名单一并删除，不可恢复；已复制到各项目的用例不受影响。";
  const delCalls = () => calls.filter((c) => c.method === "DELETE" && c.url.startsWith("/public-libraries/lib1"));

  it("P0-7 点删除先弹确认：未确认前一条 DELETE 都不许发；取消后依然零请求", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("pc-detail-lib2")).toBeTruthy());
    fireEvent.click(screen.getByTestId("pc-delete-lib1"));
    await waitFor(() => expect(document.querySelector(".ant-modal-confirm")).not.toBeNull());
    // 口径钉子：确认窗已出现，但请求一条都没发（弹窗在≠没删除，只有 fetch 计数作数）。
    expect(delCalls()).toHaveLength(0);
    // 后果句与批量一字不差（同一个危险动作不许两处两种说法）。
    expect(document.querySelector(".ant-modal-confirm-content")!.textContent).toBe(DEL_CONTENT);
    expect(document.querySelector(".ant-modal-confirm-title")!.textContent).toContain("回归公共库");
    // 取消：判定标准还是"零 DELETE"，不是"弹窗消失了"。
    // 两 CJK 字被 antd 空格化成「取 消」，按正则认（与 datasets.test.tsx 同款）。
    const cancel = Array.from(document.querySelectorAll<HTMLButtonElement>(".ant-modal-confirm-btns button"))
      .find((b) => /^取\s*消$/.test((b.textContent ?? "").trim()))!;
    fireEvent.click(cancel);
    // 不在这里等弹窗离开（jsdom 的 antd 离开动画不保证走完，datasets.test.tsx 同注）；
    // fireEvent 走 act，取消回调同步冲刷，此时 DELETE 仍是 0 就是"取消没有触发删除"。
    expect(delCalls()).toHaveLength(0);
  });

  it("P0-7 确认删除：确认键是红色危险钮，点它才发 DELETE /public-libraries/lib1", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("pc-detail-lib2")).toBeTruthy());
    fireEvent.click(screen.getByTestId("pc-delete-lib1"));
    await waitFor(() => expect(document.querySelector(".ant-modal-confirm")).not.toBeNull());
    const ok = Array.from(document.querySelectorAll<HTMLButtonElement>(".ant-modal-confirm-btns button"))
      .find((b) => /^删\s*除$/.test((b.textContent ?? "").trim()))!;
    // 危险钮（红色由 danger 类给出）：不可逆动作的确认键不许长得像普通主按钮。
    expect(ok.className).toContain("ant-btn-dangerous");
    fireEvent.click(ok);
    await waitFor(() => expect(delCalls().length).toBe(1));
    expect(delCalls()[0].body).toEqual({ project_id: "p1" });
  });

  it("列设置勾掉「可见范围」只藏那一列", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("回归公共库")).toBeTruthy());
    expect(screen.getByTestId("pc-vis-lib1")).toBeTruthy();
    fireEvent.click(screen.getByTestId("pc-cols"));
    await waitFor(() => expect(screen.getByTestId("pc-col-panel")).toBeTruthy());
    const panel = screen.getByTestId("pc-col-panel");
    const cb = within(panel).getByLabelText("可见范围");
    fireEvent.click(cb);
    await waitFor(() => expect(screen.queryByTestId("pc-vis-lib1")).toBeNull());
    expect(screen.getByTestId("pc-count-lib1")).toBeTruthy();
  });
});

describe("建库", () => {
  it("新建公共库：POST body 带 project_id / name / visibility，成功后列出来", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("pc-new")).toBeTruthy());
    fireEvent.click(screen.getByTestId("pc-new"));
    await waitFor(() => expect(screen.getByTestId("pc-create-name")).toBeTruthy());
    fireEvent.change(screen.getByTestId("pc-create-name"), { target: { value: "新公共库" } });
    fireEvent.change(screen.getByTestId("pc-create-desc"), { target: { value: "描述" } });
    await pickOption("pc-create-vis", "仅授权项目可见");
    fireEvent.click(screen.getByTestId("pc-create-ok"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && /^\/public-libraries$/.test(x.url));
      expect(c).toBeTruthy();
    });
    const c = calls.find((x) => x.method === "POST" && /^\/public-libraries$/.test(x.url))!;
    expect(c.body).toMatchObject({ project_id: "p1", name: "新公共库", description: "描述",
      visibility: "restricted" });
    // AntD Modal 关闭后仍保留 DOM（display:none），不靠 queryByTestId 判开关；
    // 真成功看的是「POST 之后又拉了一次列表」且没有错误提示。
    await waitFor(() => expect(calls.filter(
      (x) => x.method === "GET" && x.url.startsWith("/public-libraries")).length).toBeGreaterThan(1));
    expect(screen.queryByTestId("pc-create-error")).toBeNull();
  });

  it("后端 403 时把真错误显示在弹层里，不假装成功", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("pc-new")).toBeTruthy());
    fireEvent.click(screen.getByTestId("pc-new"));
    await waitFor(() => expect(screen.getByTestId("pc-create-name")).toBeTruthy());
    fireEvent.change(screen.getByTestId("pc-create-name"), { target: { value: "越权库" } });
    // 把建库 POST 临时改成 403（与全局 fetch 桩同实例，改一次即生效）。
    const f = global.fetch as unknown as ReturnType<typeof vi.fn>;
    f.mockImplementationOnce(async () => resp(403,
      { code: "insufficient_permission", message: "缺少权限：publiccase:library:create", details: {} }));
    fireEvent.click(screen.getByTestId("pc-create-ok"));
    await waitFor(() => expect(screen.getByTestId("pc-create-error").textContent)
      .toContain("缺少权限：publiccase:library:create"));
  });
});

describe("库详情：加入 / 授权 / 复制", () => {
  it("抽屉显示快照条目，加入条目 POST 真写并刷新", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("pc-open-lib1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("pc-open-lib1"));
    await waitFor(() => expect(screen.getByTestId("pc-drawer")).toBeTruthy());
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    expect(screen.getByTestId("pc-drawer-vis").textContent).toBe("所有项目可见");
    expect(screen.getByTestId("pc-drawer-count").textContent).toContain("1 条快照");

    await pickOption("pc-source-select", "登录成功");
    fireEvent.click(screen.getByTestId("pc-add"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && /\/items$/.test(x.url));
      expect(c).toBeTruthy();
    });
    const c = calls.find((x) => x.method === "POST" && /\/items$/.test(x.url))!;
    expect(c.body).toMatchObject({ project_id: "p1", library_id: "lib1", case_id: "c1" });
  });

  it("授权项目多选：保存时全量提交 project_ids", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("pc-open-lib1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("pc-open-lib1"));
    await waitFor(() => expect(screen.getByTestId("pc-grant-select")).toBeTruthy());
    await pickOption("pc-grant-select", "营销");
    fireEvent.click(screen.getByTestId("pc-grant-save"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && /\/grant$/.test(x.url));
      expect(c).toBeTruthy();
    });
    const c = calls.find((x) => x.method === "POST" && /\/grant$/.test(x.url))!;
    expect((c.body as { project_ids: string[] }).project_ids).toContain("p3");
  });

  it("复制条目到当前项目：POST /public-cases/{id}/copy，body 带项目与条目 id", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("pc-open-lib1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("pc-open-lib1"));
    await waitFor(() => expect(screen.getByTestId("pc-copy-i1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("pc-copy-i1"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && /^\/public-cases\//.test(x.url));
      expect(c).toBeTruthy();
    });
    const c = calls.find((x) => x.method === "POST" && /^\/public-cases\//.test(x.url))!;
    expect(c.body).toEqual({ project_id: "p1", item_id: "i1" });
    await waitFor(() => expect(screen.getByText(/已复制到当前项目/)).toBeTruthy());
  });

  it("越权写：403 的中文原因如实展开在抽屉里，不假装成功", async () => {
    addStatus = 403;
    renderPage();
    await waitFor(() => expect(screen.getByTestId("pc-open-lib1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("pc-open-lib1"));
    await waitFor(() => expect(screen.getByTestId("pc-add")).toBeTruthy());
    await pickOption("pc-source-select", "登录成功");
    fireEvent.click(screen.getByTestId("pc-add"));
    await waitFor(() => expect(screen.getByTestId("pc-action-error").textContent)
      .toContain("只有库所属项目成员可写/授权"));
  });

  it("READONLY：抽屉能读条目，但没有加入 / 授权 / 复制写入口", async () => {
    useAuth.setState({ project: READONLY });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("pc-open-lib1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("pc-open-lib1"));
    await waitFor(() => expect(screen.getByTestId("pc-drawer")).toBeTruthy());
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    expect(screen.queryByTestId("pc-add")).toBeNull();
    expect(screen.queryByTestId("pc-grant-select")).toBeNull();
    expect(screen.queryByTestId("pc-copy-i1")).toBeNull();
    // 缺口④：只读用户对库快照也没有编辑 / 移除入口。
    expect(screen.queryByTestId("pc-edit-i1")).toBeNull();
    expect(screen.queryByTestId("pc-remove-i1")).toBeNull();
  });
});

// ── 缺口④：库快照就地编辑 / 从库移除 ─────────────────────────────────────────
describe("库快照就地编辑与移除（缺口④）", () => {
  const editCalls = () => calls.filter((c) => c.method === "PATCH" && /^\/public-cases\//.test(c.url));
  const removeCalls = () => calls.filter((c) => c.method === "DELETE" && /^\/public-cases\//.test(c.url));

  /** 打开 lib1 抽屉（条目表已渲染）。 */
  async function openLib1(): Promise<void> {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("pc-open-lib1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("pc-open-lib1"));
    await waitFor(() => expect(screen.getByTestId("pc-drawer")).toBeTruthy());
  }

  it("对位 MS：复制/编辑是行内文字按钮，移除收进 ⋯（危险项）", async () => {
    await openLib1();
    await waitFor(() => expect(screen.getByTestId("pc-copy-i1")).toBeTruthy());
    // 复制与编辑常驻行内文字按钮；移除仍在 ⋯ 里（未展开不在 DOM）。
    expect(screen.getByTestId("pc-edit-i1")).toBeTruthy();
    expect(screen.queryByTestId("pc-remove-i1")).toBeNull();
    fireEvent.click(screen.getByTestId("pc-item-ops-i1-more"));
    await waitFor(() => expect(screen.getByTestId("pc-remove-i1")).toBeTruthy());
  });

  it("点编辑打开弹窗并预填当前行；保存发 PATCH，body 带 item_id 与全部字段", async () => {
    await openLib1();
    await waitFor(() => expect(screen.getByTestId("pc-copy-i1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("pc-edit-i1"));
    await waitFor(() => expect(screen.getByTestId("pc-edit-name")).toBeTruthy());
    // 预填：名称来自被编辑行。
    expect((screen.getByTestId("pc-edit-name") as HTMLInputElement).value).toBe("登录成功");
    fireEvent.click(screen.getByTestId("pc-edit-save"));
    await waitFor(() => expect(editCalls()).toHaveLength(1));
    const c = editCalls()[0];
    const b = c.body as { project_id: string; item_id: string; case_name: string; description_set: boolean };
    expect(b.project_id).toBe("p1");
    expect(b.item_id).toBe("i1");
    expect(b.case_name).toBe("登录成功");
    expect(b.description_set).toBe(true);
  });

  it("从库移除：先弹确认（未确认零 DELETE），确认后发 DELETE /public-cases/i1", async () => {
    await openLib1();
    await waitFor(() => expect(screen.getByTestId("pc-copy-i1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("pc-item-ops-i1-more"));
    await waitFor(() => expect(screen.getByTestId("pc-remove-i1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("pc-remove-i1"));
    await waitFor(() => expect(document.querySelector(".ant-modal-confirm")).not.toBeNull());
    // 口径钉子：确认窗已出现，但请求一条都没发（弹窗在≠没删除，只有 fetch 计数作数）。
    expect(removeCalls()).toHaveLength(0);
    // 点确认键。
    const okBtn = Array.from(document.querySelectorAll(".ant-modal-confirm .ant-btn"))
      .find((b) => b.textContent?.includes("移")) as HTMLElement;
    fireEvent.click(okBtn);
    await waitFor(() => expect(removeCalls()).toHaveLength(1));
    const c = removeCalls()[0];
    expect((c.body as { project_id: string; item_id: string }).project_id).toBe("p1");
    expect((c.body as { project_id: string; item_id: string }).item_id).toBe("i1");
  });

  it("READONLY：抽屉里行操作只剩「—」，没有任何写入口", async () => {
    useAuth.setState({ project: READONLY });
    await openLib1();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    expect(screen.queryByTestId("pc-copy-i1")).toBeNull();
    expect(screen.queryByTestId("pc-item-ops-i1-more")).toBeNull();
  });

  it("缺口④：非归属项目成员（can_write=false）读得到条目，但没有编辑/移除入口", async () => {
    detailCanWrite = false;
    await openLib1();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    // 读得到（复制是读侧动作，仍画）；但编辑/移除（写侧）不画——归属门在。
    expect(screen.getByTestId("pc-copy-i1")).toBeTruthy();
    expect(screen.queryByTestId("pc-item-ops-i1-more")).toBeNull();
  });
});

// ── D1064：库快照只读查看弹窗 ───────────────────────────────────────────────
describe("D1064 公共用例库快照只读查看", () => {
  async function openLib1(): Promise<void> {
    // motion:false —— rc-motion 的 leave 动画在 jsdom 里不完成，destroyOnHidden 的弹窗
    // 关掉后节点会永远留在 DOM（同 CaseList.test.tsx:84 / ChangePasswordModal.test.tsx:46）。
    render(
      <ConfigProvider theme={{ token: { motion: false } }}>
        <MemoryRouter><PublicCasesPage /></MemoryRouter>
      </ConfigProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("pc-open-lib1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("pc-open-lib1"));
    await waitFor(() => expect(screen.getByTestId("pc-drawer")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("pc-view-i1")).toBeTruthy());
  }

  it("点用例名称打开只读弹窗：字段全在，且没有任何可编辑控件", async () => {
    itemOverride = {
      precondition: "已登录管理员账号",
      steps: [
        { desc: "打开登录页", expected: "看到账号密码输入框" },
        { desc: "输入正确凭据并提交", expected: "跳转到首页" },
      ],
      remark: "组内备注",
    };
    await openLib1();
    fireEvent.click(screen.getByTestId("pc-view-i1"));
    await waitFor(() => expect(screen.getByTestId("pc-view-body")).toBeTruthy());
    expect(screen.getByTestId("pc-view-name").textContent).toContain("登录成功");
    expect(screen.getByTestId("pc-view-priority").textContent).toContain("P0");
    expect(screen.getByTestId("pc-view-status").textContent).toContain("准备中");
    expect(screen.getByTestId("pc-view-tags").textContent).toContain("回归");
    expect(screen.getByTestId("pc-view-desc").textContent).toContain("原始描述");
    expect(screen.getByTestId("pc-view-pre").textContent).toContain("已登录管理员账号");
    expect(screen.getByTestId("pc-view-steps").textContent).toContain("打开登录页");
    expect(screen.getByTestId("pc-view-step-exp-0").textContent).toContain("看到账号密码输入框");
    expect(screen.getByTestId("pc-view-step-desc-1").textContent).toContain("输入正确凭据并提交");
    expect(screen.getByTestId("pc-view-remark").textContent).toContain("组内备注");
    expect(screen.getByTestId("pc-view-source").textContent).toContain("加入人 张三");
    // 只读：弹窗里没有 input / textarea / 可编辑下拉。
    const body = screen.getByTestId("pc-view-body");
    expect(body.querySelectorAll("input, textarea, .ant-select")).toHaveLength(0);
  });

  it("空字段画「—」、空步骤写明没有步骤；不出现无把手空态", async () => {
    await openLib1();
    fireEvent.click(screen.getByTestId("pc-view-i1"));
    await waitFor(() => expect(screen.getByTestId("pc-view-body")).toBeTruthy());
    expect(screen.getByTestId("pc-view-pre").textContent).toBe("—");
    expect(screen.getByTestId("pc-view-remark").textContent).toBe("—");
    expect(screen.getByTestId("pc-view-steps-empty").textContent).toContain("这条快照没有步骤");
    expect(document.querySelector(".ant-empty")).toBeNull();
  });

  it("关闭按钮关掉弹窗（内容卸载）；再点名称能重新打开", async () => {
    await openLib1();
    fireEvent.click(screen.getByTestId("pc-view-i1"));
    await waitFor(() => expect(screen.getByTestId("pc-view-body")).toBeTruthy());
    fireEvent.click(screen.getByTestId("pc-view-close"));
    await waitFor(() => expect(screen.queryByTestId("pc-view-body")).toBeNull());
    fireEvent.click(screen.getByTestId("pc-view-i1"));
    await waitFor(() => expect(screen.getByTestId("pc-view-body")).toBeTruthy());
  });

  it("READONLY 仍能打开只读查看；复制/编辑/⋯ 仍不画（查看是读侧动作）", async () => {
    useAuth.setState({ project: READONLY });
    await openLib1();
    expect(screen.queryByTestId("pc-copy-i1")).toBeNull();
    expect(screen.queryByTestId("pc-edit-i1")).toBeNull();
    expect(screen.queryByTestId("pc-item-ops-i1-more")).toBeNull();
    fireEvent.click(screen.getByTestId("pc-view-i1"));
    await waitFor(() => expect(screen.getByTestId("pc-view-body")).toBeTruthy());
    expect(screen.getByTestId("pc-view-name").textContent).toContain("登录成功");
  });

  it("只读查看不发任何写请求（打开与关闭都不打 PATCH/DELETE）", async () => {
    await openLib1();
    const before = calls.length;
    fireEvent.click(screen.getByTestId("pc-view-i1"));
    await waitFor(() => expect(screen.getByTestId("pc-view-body")).toBeTruthy());
    fireEvent.click(screen.getByTestId("pc-view-close"));
    await waitFor(() => expect(screen.queryByTestId("pc-view-body")).toBeNull());
    expect(calls.length).toBe(before);
  });
});
