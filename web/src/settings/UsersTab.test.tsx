// 用户管理 Tab（§11.4.27 Tab2）此前全仓库对它唯一的引用断言是 e2e 的「Tab 挂出来了」，
// 四个写动作零断言——1G 台账 D63 同类的「有实现、无测试」面：删掉 post(...) 门禁仍全绿。
// 钉十条契约（字段名/约束/状态词表以后端 schemas.py 为准，不照前端猜）：
// ① 列表列画法 + 状态徽标语义（active=绿「启用」/其它=红「停用」，null 邮箱画「—」，类型列逐行绑定，空表画「还没有用户」）；
// ② 新建 → POST /system/users，body 字段逐字 = UserCreateIn（schemas.py:36）；成功 toast+关窗+重拉；
// ③ 校验不过不发请求（字段级红字 + POST 数=0；min 8 / pattern 镜像后端，不自创规则）；
// ④ D171：编辑弹窗预填本人 name/email，PATCH body 送 UserUpdateIn 认的字段
//    （改密码带 password；只改资料不带 password 键——留空是「不改」不是「重置」）；成功关窗；
// ⑤ 启停 → POST /system/users/{id}/status body {user_id,status}（词表 active|disabled=UserStatusIn），
//    Popconfirm 取消 = 什么都不发；
// ⑥ 错误面：后端中文 message 原样上屏、原始 code 不上屏、失败不关窗可重试、启停失败也重拉（徽标不乐观翻转）；
// ⑦ 门把手门禁（can* 全关时入口消失）+ next_cursor 的 [加载更多] 翻页接线；
// ⑧ 列表失败面（silent GET 不弹 toast）：Alert「用户列表没取到」+ 失败清空旧行（reset 口径）+ 重试成功恢复；
// ⑨ 批量导入向导导入成功 → 列表重拉：父子接线（UsersTab 的 onImported={refresh}）由真向导驱动；
// ⑩ 第二十三轮：启停把手按后端三种结局分句（自己的行不给钮 / 管理员行预告「最后一个」拦截 /
//    失败态的空表说「没取到」而不是「还没有用户」）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConfigProvider, Modal, message } from "antd";
import UsersTab from "./UsersTab";
import { useAuth, type ProjectOut, type UserOut } from "../auth/store";
import type { UserRow } from "../api/api";
import type { UserImportCommitOut, UserImportPreviewOut } from "../api/userImport";

// antd 的响应式观察器要用 matchMedia，jsdom 没有（每个测试文件自己补）
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

// D171：后端 UserOut 已吐 created_at，UserRow（api.ts）与生成的 schema.d.ts（D149）未跟上——
// 本地镜像同 UsersTab.tsx 的 UserRowOut，不动生成物。
type Row = UserRow & { created_at?: string | null };

const ADMIN: Row = { id: "u1", account: "admin", name: "管理员", email: null,
  is_system_admin: true, status: "active", created_at: "2026-01-02T03:04:05+00:00" };
const LI: Row = { id: "u2", account: "lisi", name: "李四", email: "li@x.com",
  is_system_admin: false, status: "disabled", created_at: "2025-12-31T16:00:00+00:00" };
// 分句测试要一条「普通用户 + active」的行：ADMIN 是管理员行、LI 是停用方向，
// 「管理员那句不加」只有在 active 的普通用户行上才断言得了。
const ZHANG: Row = { id: "u3", account: "wangwu", name: "王五", email: null,
  is_system_admin: false, status: "active" };

// ⑨ 接线测试用的向导回执，只取「导入成功一条」这一条腿；向导状态机本身的账在
// UserImportWizard.test.tsx，这里不重验，只验它和 UsersTab 之间的线没断。
const IMPORT_PREVIEW: UserImportPreviewOut = {
  new_count: 1, conflict_count: 0,
  items: [{ line: 2, account: "zhaoliu", name: "赵六", email: null, exists: false }],
  errors: [],
};
const IMPORT_COMMIT: UserImportCommitOut = {
  ok: true, created: 1, skipped: 0, failed: 0, failures: [], skipped_detail: [],
};

function res(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

// D244：高级搜索三件套的依赖。字段与后端 USER_LIST_FILTER 同名同 kind。
const FILTER_META = {
  view_type: "user", view_label: "平台用户",
  supported_view_types: ["user"],
  fields: [
    { field: "account", label: "账号", kind: "text",
      ops: ["CONTAINS", "NOT_CONTAINS", "EQUALS", "NOT_EQUALS"] },
    { field: "status", label: "状态", kind: "enum",
      ops: ["EQUALS", "NOT_EQUALS", "IN", "NOT_IN"] },
    { field: "is_system_admin", label: "平台管理员", kind: "bool",
      ops: ["EQUALS", "NOT_EQUALS"] },
  ],
  unavailable: {},
};

interface Call { url: string; method: string; body?: string }
type Resp = { status: number; body: unknown };

/** createResp/pwResp/toggleResp/listResp 是「该端点第 1/2/… 次请求的回执」序列：
 * 数组耗尽后回 2xx——「失败不关窗 → 就地重试能成」这条契约要求桩能按次序变脸。
 * listResp 是后补的：列表 GET 此前恒 2xx，UsersTab 的 catch→failed 分支在测试里根本不可达。
 * F-24 新增 projectPutResp / orgSetResp / wsSetResp 三条同族序列：批量加入的「部分成功」
 * 与「后端原话进失败清单」都要求第 1 条与第 2 条能长得不一样。 */
function mockBackend(rows: UserRow[], over: {
  firstCursor?: string | null; moreRows?: UserRow[];
  createResp?: Resp[]; pwResp?: Resp[]; toggleResp?: Resp[]; listResp?: Resp[];
  projectPutResp?: Resp[]; orgSetResp?: Resp[]; wsSetResp?: Resp[];
  /** 第一次 GET /projects 回 500、之后回 200：钉「目标清单没取到」≠「没有可加入的项目」，
   *  以及点重试要真能取到（不是「刷新页面才行」那种死路）。 */
  failFirstProjectList?: boolean;
} = {}): Call[] {
  const calls: Call[] = [];
  const take = (seq: Resp[] | undefined, i: number, okBody: Resp): Resp =>
    seq && i < seq.length ? seq[i] : okBody;
  let nCreate = 0;
  let nPw = 0;
  let nToggle = 0;
  let nList = 0;
  let nProjectPut = 0;
  let nOrgSet = 0;
  let nWsSet = 0;
  let nProjectList = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url, method, body: init?.body ? String(init.body) : undefined });
    // D244：ListToolbar 挂载即拉元数据与个人视图（未 mock 会 throw，整页红成取数失败）
    if (url.includes("/filter-meta?")) return res(200, FILTER_META);
    if (url.includes("/saved-views?")) return res(200, []);
    if (method === "GET" && url.startsWith("/api/v1/system/users?")) {
      const page = url.includes("cursor=")
        ? { items: over.moreRows ?? [], next_cursor: null }
        : { items: rows, next_cursor: over.firstCursor ?? null };
      const r = take(over.listResp, nList++, { status: 200, body: page });
      return res(r.status, r.body);
    }
    if (method === "POST" && url === "/api/v1/system/users") {
      const r = take(over.createResp, nCreate++, { status: 201, body: rows[0] });
      return res(r.status, r.body);
    }
    if (method === "PATCH" && url.startsWith("/api/v1/system/users/")) {
      const r = take(over.pwResp, nPw++, { status: 200, body: rows[0] });
      return res(r.status, r.body);
    }
    if (method === "POST" && /\/system\/users\/[^/]+\/status$/.test(url)) {
      const r = take(over.toggleResp, nToggle++, { status: 200, body: rows[0] });
      return res(r.status, r.body);
    }
    // 0130：编辑弹窗打开会取「用户当前组归属」与「用户组候选清单」两路（只读）。
    // 这里回空，既有「改资料/改密码」断言与 0130 前逐字同形（未改勾选 = 不发 groups 写请求）。
    if (method === "GET" && /^\/api\/v1\/system\/users\/[^/]+\/groups$/.test(url)) {
      return res(200, { user_id: url.split("/")[5], group_ids: [], items: [] });
    }
    if (method === "GET" && url.startsWith("/api/v1/system/user-groups")) {
      return res(200, { items: [] });
    }
    // ── F-24 批量「加入」：三条宿主端点（逐条回执可变脸）+ 四条候选清单 ──────────
    if (method === "PUT" && /^\/api\/v1\/projects\/[^/]+\/members\/[^/]+$/.test(url)) {
      const r = take(over.projectPutResp, nProjectPut++, { status: 200, body: { id: "m1" } });
      return res(r.status, r.body);
    }
    if (method === "POST" && url === "/api/v1/system/orgs/members/set") {
      const r = take(over.orgSetResp, nOrgSet++, { status: 200, body: { id: "om1" } });
      return res(r.status, r.body);
    }
    if (method === "POST" && url === "/api/v1/system/workspaces/members/set") {
      const r = take(over.wsSetResp, nWsSet++, { status: 200, body: { id: "wm1" } });
      return res(r.status, r.body);
    }
    if (method === "GET" && url.startsWith("/api/v1/projects")) {
      if (over.failFirstProjectList && nProjectList++ === 0) {
        return res(500, { code: "http_500", message: "项目清单服务开小差了" });
      }
      return res(200, { items: [PROJECT_ROW], next_cursor: null });
    }
    if (method === "GET" && url.startsWith("/api/v1/roles")) {
      return res(200, { items: PROJECT_ROLES });
    }
    if (method === "POST" && url === "/api/v1/system/orgs/query") {
      return res(200, { items: [ORG_ROW] });
    }
    if (method === "POST" && url === "/api/v1/system/workspaces/query") {
      return res(200, { items: [WS_ROW] });
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
  return calls;
}

const createPosts = (c: Call[]) => c.filter((x) => x.method === "POST" && x.url === "/api/v1/system/users");
const statusPosts = (c: Call[]) => c.filter((x) => x.method === "POST" && x.url.endsWith("/status"));
const pwPatches = (c: Call[]) => c.filter((x) => x.method === "PATCH" && x.url.startsWith("/api/v1/system/users/"));
const listGets = (c: Call[]) => c.filter((x) => x.method === "GET" && x.url.startsWith("/api/v1/system/users?"));
const projectPuts = (c: Call[]) => c.filter((x) => x.method === "PUT"
  && /^\/api\/v1\/projects\/[^/]+\/members\/[^/]+$/.test(x.url));
const orgSets = (c: Call[]) => c.filter((x) => x.method === "POST" && x.url === "/api/v1/system/orgs/members/set");
const wsSets = (c: Call[]) => c.filter((x) => x.method === "POST" && x.url === "/api/v1/system/workspaces/members/set");

// ── F-24 夹具：三种目标的候选行。字段逐字照各 api 层的出参镜像（api/projects.ts 的
// ProjectRow / api/org.ts 的 OrgItem / api/workspaces.ts 的 WorkspaceItem），不由测试现编。
const PROJECT_ROW = {
  id: "pA", name: "履约项目", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"], archived: false,
  member_count: 3, created_by: null, created_by_name: null, deleted_at: null,
};
const PROJECT_ROLES = [
  { code: "PROJECT_ADMIN", name: "项目管理员", perms: ["*"] },
  { code: "MEMBER", name: "测试工程师", perms: ["*"] },
  { code: "READONLY", name: "只读", perms: ["*:read"] },
];
const ORG_ROW = {
  id: "oA", name: "研发中心", code: "rd", description: null, status: "active",
  member_count: 4, project_count: 1, my_role: "ORG_ADMIN",
  my_perms: ["system:org:member:manage"], created_at: null,
};
const WS_ROW = {
  id: "wA", org_id: "oA", org_name: "研发中心", name: "默认空间",
  member_count: 4, project_count: 1, my_role: "WORKSPACE_ADMIN", created_at: null,
};

/** F-24：三枚「加入」门是**当前项目生效模式串**的函数（UsersTab 现取 useAuth），
 *  所以测试按用例喂快照。auth/store 是模块级 zustand 单例，不重置就会把上一条用例的
 *  位集漏进下一条（同 agent/pilot.test.tsx:152 的 setState 口径）。 */
function seedAuth(over: { perms?: string[]; role?: string; isSystemAdmin?: boolean } = {}) {
  useAuth.setState({
    user: { id: "self-1", account: "self", name: "本人", email: null,
      is_system_admin: over.isSystemAdmin ?? false, status: "active" } as UserOut,
    project: { id: "p1", name: "当前项目", description: null, status: "normal",
      my_role: over.role ?? "", my_perms: over.perms ?? [] } as unknown as ProjectOut,
  });
}

/** motion:false 同 shell.test.tsx:40-45：rc-motion 的 leave 动画在 jsdom 里不完成，
 * destroyOnClose 的弹窗关掉后节点永远留在 DOM，「成功/失败后窗关不关」就断言不了。 */
function renderTab(over: {
  canCreate?: boolean; canUpdate?: boolean; canDisable?: boolean; selfId?: string;
} = {}) {
  return render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <UsersTab projectId="p1" canCreate={over.canCreate ?? true} canUpdate={over.canUpdate ?? true}
        canDisable={over.canDisable ?? true} selfId={over.selfId ?? ""} />
    </ConfigProvider>,
  );
}

function toastText(): string {
  return Array.from(document.querySelectorAll(".ant-message")).map((n) => n.textContent).join("|");
}

/** D1640：列设置默认集改成 MS 首屏后，类型/创建时间这类「还是要现」的列要先从列设置里勾出。
 *  这条只负责勾：恢复默认不在这里——beforeEach 已删掉 tp.listCols.user，每条用例都从默认集起。 */
async function showColumns(...labels: string[]) {
  fireEvent.click(await screen.findByTestId("lt-cols"));
  const panel = await screen.findByTestId("lt-col-panel");
  const boxes = within(panel).getAllByRole("checkbox") as HTMLInputElement[];
  for (const label of labels) {
    const box = boxes.find((b) => (b.closest("label")?.textContent ?? "").trim() === label);
    if (!box) throw new Error("列设置里没有「" + label + "」");
    if (!box.checked) fireEvent.click(box);
  }
  fireEvent.click(screen.getByTestId("lt-cols")); // 收起浮层，别让后续断言撞上列设置里的同名文本
}

/** 行操作合并为「编辑 + ⋯」（2026-12-03 §3）：启停收进菜单，浮层挂在 body 上而不是 tr 里，
 *  所以按账号认行 → 点那一行的 ⋯ → 取展开中的那一份浮层（关掉的要么标 -hidden 要么已卸载）。 */
function moreOf(account: string): HTMLElement | null {
  const cell = screen.getAllByTestId("user-account").find((n) => n.textContent === account);
  if (!cell) throw new Error("行没画出来: " + account);
  return (cell.closest("tr") as HTMLElement)
    .querySelector('[data-testid="users-row-actions-more"]');
}
function openMenu(): HTMLElement | null {
  const all = Array.from(document.querySelectorAll<HTMLElement>(".ant-dropdown"))
    .filter((n) => !n.classList.contains("ant-dropdown-hidden")
      && n.querySelector("[data-testid='user-toggle']"));
  return all.length ? all[all.length - 1] : null;
}
async function openRowMenu(account: string): Promise<HTMLElement> {
  const more = moreOf(account);
  if (!more) throw new Error("该行没有 ⋯: " + account);
  fireEvent.click(more);
  await waitFor(() => expect(openMenu()).not.toBeNull(), { timeout: 2000 });
  return openMenu() as HTMLElement;
}

/** 校验不过时必须「就地返回」，不许把 validateFields 的 rejection 抛给 `void create()`。
 * 这里**不是**吞掉 rejection 让测试变绿，而是把它收集起来断言为空：一旦有人把
 * UsersTab.create/resetPassword 里的 try-catch 删掉（改回 `await form.validateFields()`），
 * 这条就会红。仓库里的正确写法参照 ChangePasswordModal.tsx:24-29。
 * 为什么用 process 监听而不是 window：vitest 的 node 环境里未处理 rejection 落在 process 上，
 * 且 vitest 自带一个 unhandledRejection 监听器会直接把测试判失败——它只看「有没有别的监听器」
 * （同事件监听器 >1 即不上报），所以这里加一个自己的监听器既是收集也是不让位给默认报错路径。 */
async function expectNoUnhandledRejection(fn: () => Promise<void> | void): Promise<void> {
  const seen: unknown[] = [];
  const collect = (e: unknown) => seen.push(e);
  process.on("unhandledRejection", collect);
  try {
    await fn();
    await new Promise((r) => setTimeout(r, 0)); // 给 rejection 到达 process 的时间
  } finally {
    process.off("unhandledRejection", collect);
  }
  if (seen.length > 0) {
    throw new Error("校验失败路径漏出了未处理 rejection（validateFields 的 reject 没就地吞掉）："
      + seen.map((e) => String(e)).join("; "));
  }
}

beforeEach(() => {
  cleanup();
  message.destroy();
  // D1640：列设置默认集一改，前面用例里勾掉的列会经 localStorage 漏进后面用例——每条都从「没设过」起。
  localStorage.removeItem("tp.listCols.user");
  // F-24：三枚「加入」门读 useAuth（模块级 zustand 单例）——不重置会把上一条的位集漏进来。
  useAuth.setState({ user: null, project: null });
  // 启停确认走 Modal.confirm（静态方法挂在 body 的独立 root 上，cleanup 拆不掉，
  // 同 notifyChannels.test.tsx 的账）：不清就会把上一条用例残留的确认框撞进本条的
  // findByText / body.textContent 断言里。
  Modal.destroyAll();
  document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
});

afterEach(() => cleanup());

describe("① 列表渲染", () => {
  it("账号/类型/状态列画法：平台管理员金标、active 绿「启用」、非 active 红「停用」、null 邮箱画 —", async () => {
    const calls = mockBackend([ADMIN, LI]);
    renderTab();
    await screen.findAllByTestId("user-account");
    // 请求口径：GET /system/users?size=50（PAGE=50 是后端 UserListIn 的默认页）。
    // D244：ListToolbar 也往 calls 记账，取「列表请求」要按端点族收窄，不能取 calls[0]。
    expect(listGets(calls)[0].url).toBe("/api/v1/system/users?size=50");
    expect(listGets(calls)[0].method).toBe("GET");

    const accounts = screen.getAllByTestId("user-account").map((n) => n.textContent);
    expect(accounts).toEqual(["admin", "lisi"]);
    // 「姓名/邮箱」列没有 testid——按列值断言，删列就红
    expect(screen.getByText("李四")).not.toBeNull();
    expect(screen.getByText("li@x.com")).not.toBeNull();
    // D1640：用户组列默认显示后，没有组的行也画「—」，所以这里要按行认邮箱格而不是全页 getByText。
    const adminRowCell = screen.getAllByTestId("user-account").find((n) => n.textContent === "admin")!;
    expect(within(adminRowCell.closest("tr") as HTMLElement).getAllByText("—").length).toBeGreaterThanOrEqual(1); // ADMIN 的 null 邮箱

    // D1640：类型列默认收起（MS 首屏无此列），从列设置里勾出再断言逐行绑定。
    await showColumns("类型");
    // 类型列必须逐行绑定：is_system_admin 是带权限语义的列，此前「getByTestId + getByText」
    // 各查各的存在性，把 gold/普通两个 Tag 分支整体互换仍全绿——行内断言才钉得住。
    const rowOf = (account: string) => {
      const cell = screen.getAllByTestId("user-account").find((n) => n.textContent === account);
      if (!cell) throw new Error("行没画出来: " + account);
      return within(cell.closest("tr") as HTMLElement);
    };
    const adminTag = rowOf("admin").getByTestId("user-admin");
    expect(adminTag.textContent).toBe("平台管理员");
    expect(adminTag.className).toContain("ant-tag-gold");
    const normalTag = rowOf("lisi").getByText("普通用户");
    expect(normalTag.className).not.toContain("ant-tag-gold");
    expect(rowOf("lisi").queryByTestId("user-admin")).toBeNull(); // 金标不许挂到普通用户行

    const tags = screen.getAllByTestId("user-status");
    expect(tags.map((t) => t.textContent)).toEqual(["启用", "停用"]);
    expect(tags[0].className).toContain("ant-tag-green");
    expect(tags[1].className).toContain("ant-tag-red");
  });

  it("D171 创建时间列：行内渲染 created_at（UTC→展示时区），缺字段的行画「—」不画假时刻", async () => {
    mockBackend([ADMIN, LI, ZHANG]);
    renderTab();
    await screen.findAllByTestId("user-account");
    // D1640：创建时间列默认收起，列设置里勾出后再验行内绑定。
    await showColumns("创建时间");
    const created = await screen.findAllByTestId("user-created");
    // 逐行绑定（同类型/状态列的教训）：按账号找到那一行，断言那一格的文本。
    // 2026-01-02T03:04:05+00:00 → Asia/Shanghai = 11:04:05（shared/timefmt 口径）。
    const rowOf = (account: string) => {
      const cell = screen.getAllByTestId("user-account").find((n) => n.textContent === account);
      if (!cell) throw new Error("行没画出来: " + account);
      return within(cell.closest("tr") as HTMLElement);
    };
    expect(rowOf("admin").getByTestId("user-created").textContent).toBe("2026-01-02 11:04:05");
    expect(rowOf("lisi").getByTestId("user-created").textContent).toBe("2026-01-01 00:00:00");
    // ZHANG 桩里没有 created_at：缺 = 画「—」，不许渲染成 1970 或 undefined
    expect(rowOf("wangwu").getByTestId("user-created").textContent).toBe("—");
    expect(created).toHaveLength(3);
  });

  it("空表：emptyText「还没有用户」上屏（此前所有桩位都塞了行，空态零覆盖）", async () => {
    mockBackend([]);
    renderTab();
    expect(await screen.findByText("还没有用户", {}, { timeout: 2000 })).not.toBeNull();
    expect(screen.queryByTestId("user-account")).toBeNull(); // 没行也没幽灵 testid
  });
});

describe("② 新建用户", () => {
  it("填表 → POST /system/users，body 逐字=UserCreateIn；成功 toast + 关窗 + 列表重拉", async () => {
    const calls = mockBackend([ADMIN, LI]);
    renderTab();
    await screen.findAllByTestId("user-account");
    fireEvent.click(screen.getByTestId("user-create"));
    await screen.findByTestId("user-form");
    fireEvent.change(screen.getByTestId("user-field-account"), { target: { value: "zhangsan" } });
    fireEvent.change(screen.getByTestId("user-field-name"), { target: { value: "张三" } });
    fireEvent.change(screen.getByTestId("user-field-email"), { target: { value: "z@x.com" } });
    fireEvent.change(screen.getByTestId("user-field-password"), { target: { value: "Passw0rd!" } });
    fireEvent.click(screen.getByTestId("user-field-admin"));
    const getsBefore = listGets(calls).length;
    fireEvent.click(await screen.findByTestId("user-create-ok"));

    await waitFor(() => expect(createPosts(calls).length).toBe(1));
    // 字段名与 UserCreateIn（schemas.py:36-41）逐字对齐，多余的确认位不许混进来
    expect(JSON.parse(createPosts(calls)[0].body!)).toEqual({
      account: "zhangsan", name: "张三", email: "z@x.com",
      password: "Passw0rd!", is_system_admin: true,
    });
    await waitFor(() => expect(toastText()).toContain("用户已创建，请把密码转告本人"));
    await waitFor(() => expect(screen.queryByTestId("user-modal")).toBeNull());
    await waitFor(() => expect(listGets(calls).length).toBe(getsBefore + 1)); // 成功后必重拉
  });
});

describe("③ 校验不过不发请求", () => {
  it("密码 7 位 / 账号带非法字符 / 姓名留空 → 三条字段级红字，POST /system/users 一条不发", async () => {
    const calls = mockBackend([ADMIN]);
    renderTab();
    await screen.findAllByTestId("user-account");
    fireEvent.click(screen.getByTestId("user-create"));
    await screen.findByTestId("user-form");
    fireEvent.change(screen.getByTestId("user-field-account"), { target: { value: "bad account!" } });
    fireEvent.change(screen.getByTestId("user-field-password"), { target: { value: "short" } });
    await expectNoUnhandledRejection(async () => {
      fireEvent.click(await screen.findByTestId("user-create-ok"));
    });
    // 三条红字逐字对照 UsersTab 的 rules（min 8 镜像 UserCreateIn.password min_length=8，
    // pattern 镜像其 pattern——前端规则只能是后端规则的镜像，不许自创）
    expect(await screen.findByText("至少 8 位", {}, { timeout: 2000 })).not.toBeNull();
    expect(await screen.findByText("只能有字母数字 _ . -", {}, { timeout: 2000 })).not.toBeNull();
    expect(await screen.findByText("请输入姓名", {}, { timeout: 2000 })).not.toBeNull();
    expect(createPosts(calls)).toHaveLength(0);
    expect(screen.queryByTestId("user-modal")).not.toBeNull(); // 红字留在原地改，窗不许关
  });

  it("重置密码弹窗同样：7 位新密码只出红字，PATCH 一条不发（对齐 UserUpdateIn.password min_length=8）", async () => {
    const calls = mockBackend([ADMIN, LI]);
    renderTab();
    await screen.findAllByTestId("user-pw");
    fireEvent.click(screen.getAllByTestId("user-pw")[0]);
    await screen.findByTestId("pw-field");
    fireEvent.change(screen.getByTestId("pw-field"), { target: { value: "short" } });
    await expectNoUnhandledRejection(async () => {
      fireEvent.click(await screen.findByTestId("pw-ok"));
    });
    expect(await screen.findByText("至少 8 位", {}, { timeout: 2000 })).not.toBeNull();
    expect(pwPatches(calls)).toHaveLength(0);
    expect(screen.queryByTestId("pw-modal")).not.toBeNull();
  });
});

describe("④ 编辑用户（D171：name + email + password 三项，对齐 UserUpdateIn）", () => {
  it("user-pw → 弹窗带本人姓名并预填其 name/email → 改密码后 PATCH body = {name,email,password} → toast + 关窗", async () => {
    const calls = mockBackend([ADMIN, LI]);
    renderTab();
    await screen.findAllByTestId("user-pw");
    // 第二行是李四（disabled 态也要能编辑）
    fireEvent.click(screen.getAllByTestId("user-pw")[1]);
    const modal = await screen.findByTestId("pw-modal");
    expect(modal.textContent).toContain("编辑用户 · 李四");
    // 预填 = 本人当前值：删掉 initialValues 这两条先红（不是空串、不是 undefined）
    expect((screen.getByTestId("pw-field-name") as HTMLInputElement).value).toBe("李四");
    expect((screen.getByTestId("pw-field-email") as HTMLInputElement).value).toBe("li@x.com");
    fireEvent.change(screen.getByTestId("pw-field-name"), { target: { value: "李四改" } });
    fireEvent.change(screen.getByTestId("pw-field-email"), { target: { value: "li-new@x.com" } });
    fireEvent.change(screen.getByTestId("pw-field"), { target: { value: "FreshPass@9" } });
    fireEvent.click(await screen.findByTestId("pw-ok"));
    await waitFor(() => expect(pwPatches(calls).length).toBe(1));
    expect(pwPatches(calls)[0].url).toBe("/api/v1/system/users/u2");
    // body 逐字 {name,email,password}：user_id 是路由投影从 path 注入的（service.py:352-360），不许混进 body；
    // 只 PATCH password 的旧画法（body 只有 {password}）在这条必须红。
    expect(JSON.parse(pwPatches(calls)[0].body!)).toEqual({
      name: "李四改", email: "li-new@x.com", password: "FreshPass@9",
    });
    await waitFor(() => expect(toastText()).toContain("密码已重置，请转告本人尽快修改"));
    await waitFor(() => expect(screen.queryByTestId("pw-modal")).toBeNull());
    // 表单 reset 在两处各做了一次（成功路径 + 打开弹窗的按钮，且 Modal 是 destroyOnHidden），
    // 本条测不出删掉哪一处才致命——reset 双重覆盖，别让这条冒充它可变异杀死。
  });

  it("密码留空 = 只改资料：PATCH body 没有 password 键（后端 None 分支不触哈希）", async () => {
    const calls = mockBackend([ADMIN, LI]);
    renderTab();
    await screen.findAllByTestId("user-pw");
    fireEvent.click(screen.getAllByTestId("user-pw")[1]);
    await screen.findByTestId("pw-field");
    fireEvent.change(screen.getByTestId("pw-field-name"), { target: { value: "只改名" } });
    fireEvent.click(await screen.findByTestId("pw-ok"));
    await waitFor(() => expect(pwPatches(calls).length).toBe(1));
    const body = JSON.parse(pwPatches(calls)[0].body!);
    expect(body).toEqual({ name: "只改名", email: "li@x.com" });
    expect("password" in body).toBe(false); // password:"" 会被 UserUpdateIn 的 min_length=8 打 422
    await waitFor(() => expect(toastText()).toContain("用户资料已更新"));
  });

  it("姓名清空 → 字段级红字「请输入姓名」，PATCH 一条不发（name 在后端可选、在这里必填：PATCH 语义是「不带=不改」，前端送空串=绕过 min_length=1）", async () => {
    const calls = mockBackend([ADMIN, LI]);
    renderTab();
    await screen.findAllByTestId("user-pw");
    fireEvent.click(screen.getAllByTestId("user-pw")[1]);
    await screen.findByTestId("pw-field");
    fireEvent.change(screen.getByTestId("pw-field-name"), { target: { value: "" } });
    await expectNoUnhandledRejection(async () => {
      fireEvent.click(await screen.findByTestId("pw-ok"));
    });
    expect(await screen.findByText("请输入姓名", {}, { timeout: 2000 })).not.toBeNull();
    expect(pwPatches(calls)).toHaveLength(0);
  });
});

describe("⑤ 启用/停用（⋯ 菜单 + 二确 + 词表对齐 UserStatusIn）", () => {
  /** antd 两字按钮自动空格成「确 定」（CaseList.test.tsx:91 同款正则容忍）。 */
  async function popButton(re: RegExp) {
    return screen.findByRole("button", { name: re }, { timeout: 2000 });
  }

  it("取消 = 什么都不发：确认框里点[取消]，status 请求一条不增", async () => {
    const calls = mockBackend([ADMIN, LI]);
    renderTab();
    await screen.findAllByTestId("users-row-actions");
    fireEvent.click(within(await openRowMenu("admin")).getByTestId("user-toggle"));
    // 二次确认文案先钉住：停用方向必须说清后果。第一行是平台管理员，所以带那句
    // 「最后一个可用管理员」预告（分句本身的正/反对照在下面第二十三轮那一组）。
    expect(await screen.findByText(
      "停用后该账号无法登录；若这是最后一个可用的平台管理员，后端会拦下这一步",
      // antd 5 的 Modal.confirm 把同一标题画两处（.ant-modal-title + .ant-modal-confirm-title），
      // 不锁 selector 就是「Found multiple」——EnvPanel.test.tsx:529 同款。
      { selector: ".ant-modal-confirm-title" }, { timeout: 2000 },
    )).not.toBeNull();
    fireEvent.click(await popButton(/^取\s*消$/));
    await new Promise((r) => setTimeout(r, 50));
    expect(statusPosts(calls)).toHaveLength(0);
    expect(listGets(calls)).toHaveLength(1); // 也不许偷偷重拉
  });

  it("active 行：确定 → POST /users/u1/status body {user_id,status:'disabled'} + toast「已停用」+ 重拉", async () => {
    const calls = mockBackend([ADMIN, LI]);
    renderTab();
    await screen.findAllByTestId("users-row-actions");
    // 钮向跟着当前状态走：停用中的那行是「启用」，先认它（展开下一行的菜单会把这一份收掉）
    expect(within(await openRowMenu("lisi")).getByTestId("user-toggle").textContent).toBe("启用");
    const adminToggle = within(await openRowMenu("admin")).getByTestId("user-toggle");
    expect(adminToggle.textContent).toBe("停用");
    fireEvent.click(adminToggle);
    fireEvent.click(await popButton(/^确\s*定$/));
    await waitFor(() => expect(statusPosts(calls).length).toBe(1));
    expect(statusPosts(calls)[0].url).toBe("/api/v1/system/users/u1/status");
    // body 逐字 {user_id,status}：词表 active|disabled（UserStatusIn.pattern），status 放 body 不放 query
    expect(JSON.parse(statusPosts(calls)[0].body!)).toEqual({ user_id: "u1", status: "disabled" });
    await waitFor(() => expect(toastText()).toContain("已停用"));
    expect(listGets(calls).length).toBe(2); // 落库后必重拉，徽标不乐观翻转
  });

  it("disabled 行：确定 → status='active' + toast「已启用」（同一钮反向）", async () => {
    const calls = mockBackend([ADMIN, LI]);
    renderTab();
    await screen.findAllByTestId("users-row-actions");
    fireEvent.click(within(await openRowMenu("lisi")).getByTestId("user-toggle"));
    expect(await screen.findByText("恢复该账号登录",
      { selector: ".ant-modal-confirm-title" }, { timeout: 2000 })).not.toBeNull();
    fireEvent.click(await popButton(/^确\s*定$/));
    await waitFor(() => expect(statusPosts(calls).length).toBe(1));
    expect(statusPosts(calls)[0].url).toBe("/api/v1/system/users/u2/status");
    expect(JSON.parse(statusPosts(calls)[0].body!)).toEqual({ user_id: "u2", status: "active" });
    await waitFor(() => expect(toastText()).toContain("已启用"));
  });
});

describe("第二十三轮：启停把手按后端三种结局分句（user_services.py:89-98）", () => {
  /** 行内定位：启停已收进 ⋯（2026-12-03 §3），按账号展开那一行的菜单再取把手。 */
  async function toggleOf(account: string): Promise<HTMLElement> {
    return within(await openRowMenu(account)).getByTestId("user-toggle");
  }

  it("自己那一行不给启停把手：后端 user_id == ctx.user_id 必 400，确认框是注定被拒的点击", async () => {
    mockBackend([ADMIN, LI]);
    renderTab({ selfId: "u1" });
    await screen.findAllByTestId("user-account");
    // 自己的行：重置密码还在（PATCH 不禁自己），只有启停把手收掉
    expect(screen.getAllByTestId("user-pw").length).toBe(2);
    // 菜单里没有第二项 ⇒ RowActions 连 ⋯ 都不画（不给一个点开是空的按钮）
    expect(moreOf("admin")).toBeNull();
    expect(screen.getAllByTestId("users-row-actions-more")).toHaveLength(1);
    const items = (await openRowMenu("lisi"))
      .querySelectorAll(".ant-dropdown-menu-item");
    expect(Array.from(items).map((n) => n.textContent)).toEqual(["启用"]);
  });

  it("selfId 为空串（拿不到本人 id 的旧快照）：把手照常给，不因为「空 == 空」把整列收掉", async () => {
    mockBackend([LI]);
    renderTab({ selfId: "" });
    await screen.findAllByTestId("user-account");
    expect(within(await openRowMenu("lisi")).getAllByTestId("user-toggle")).toHaveLength(1);
  });

  it("管理员行的停用确认带「最后一个可用管理员会被拦下」；普通用户行不加这句", async () => {
    mockBackend([ADMIN, ZHANG]);
    renderTab();
    await screen.findAllByTestId("users-row-actions");
    fireEvent.click(await toggleOf("admin"));
    // 逐字：整串标题 = 通用后果 + 管理员那一句预告。列表这一行看不出是不是最后一个，
    // 所以只能是「若…会拦下」，不许写成「这个账号删不掉」那种肯定句。
    expect(await screen.findByText(
      "停用后该账号无法登录；若这是最后一个可用的平台管理员，后端会拦下这一步",
      { selector: ".ant-modal-confirm-title" }, { timeout: 2000 },
    )).not.toBeNull();
    expect(screen.queryByText(/^停用后该账号无法登录$/,
      { selector: ".ant-modal-confirm-title" })).toBeNull();
  });

  it("普通用户的 active 行：确认只有通用那句，不带管理员预告", async () => {
    mockBackend([ADMIN, ZHANG]);
    renderTab();
    await screen.findAllByTestId("users-row-actions");
    fireEvent.click(await toggleOf("wangwu"));
    expect(await screen.findByText("停用后该账号无法登录",
      { selector: ".ant-modal-confirm-title" }, { timeout: 2000 })).not.toBeNull();
    expect(document.body.textContent).not.toContain("最后一个可用的平台管理员");
  });
});

describe("⑥ 错误面（client.ts 信封口径：中文 message 上屏，code 不上屏）", () => {
  it("403 建用户：后端中文 message 原样 toast，原始 code 不上屏，弹窗不关且可重试成", async () => {
    const calls = mockBackend([ADMIN], { createResp: [
      { status: 403, body: { code: "forbidden", message: "没有权限执行该操作", details: {} } },
      { status: 201, body: ADMIN },
    ] });
    renderTab();
    await screen.findAllByTestId("user-account");
    fireEvent.click(screen.getByTestId("user-create"));
    await screen.findByTestId("user-form");
    fireEvent.change(screen.getByTestId("user-field-account"), { target: { value: "zhangsan" } });
    fireEvent.change(screen.getByTestId("user-field-name"), { target: { value: "张三" } });
    fireEvent.change(screen.getByTestId("user-field-password"), { target: { value: "Passw0rd!" } });
    fireEvent.click(await screen.findByTestId("user-create-ok"));
    await waitFor(() => expect(toastText()).toContain("没有权限执行该操作"));
    expect(toastText()).not.toContain("forbidden");
    expect(screen.queryByTestId("user-modal")).not.toBeNull(); // 失败不关窗：改完就地重试

    fireEvent.click(screen.getByTestId("user-create-ok"));
    await waitFor(() => expect(createPosts(calls).length).toBe(2));
    await waitFor(() => expect(toastText()).toContain("用户已创建"));
    await waitFor(() => expect(screen.queryByTestId("user-modal")).toBeNull());
  });

  it("400 重置密码（最后一个管理员）：中文 message 上屏、code 不上屏、窗不关", async () => {
    const calls = mockBackend([ADMIN], { pwResp: [
      { status: 400, body: { code: "invalid_input", message: "这是最后一个可用的系统管理员", details: {} } },
    ] });
    renderTab();
    await screen.findAllByTestId("user-pw");
    fireEvent.click(screen.getByTestId("user-pw"));
    await screen.findByTestId("pw-field");
    fireEvent.change(screen.getByTestId("pw-field"), { target: { value: "FreshPass@9" } });
    fireEvent.click(await screen.findByTestId("pw-ok"));
    await waitFor(() => expect(toastText()).toContain("这是最后一个可用的系统管理员"));
    expect(toastText()).not.toContain("invalid_input");
    expect(pwPatches(calls)).toHaveLength(1);
    expect(screen.queryByTestId("pw-modal")).not.toBeNull();
  });

  it("400 启停「不能禁用自己的账号」：中文 message 上屏、code 不上屏，且失败后仍重拉（徽标不乐观翻转）", async () => {
    // selfId 留空 = 本页拿不到本人 id（旧快照），把手照给，于是这句 400 仍在。
    // 第⑩组把自己的行的把手收掉后，正常会话已点不出这条——留它是因为服务端错误面
    // 不因为前端藏了把手就改画法（后端仍是唯一门禁）。
    const calls = mockBackend([ADMIN], { toggleResp: [
      { status: 400, body: { code: "invalid_input", message: "不能禁用自己的账号", details: {} } },
    ] });
    renderTab();
    await screen.findAllByTestId("users-row-actions");
    fireEvent.click(within(await openRowMenu("admin")).getByTestId("user-toggle"));
    fireEvent.click(await screen.findByRole("button", { name: /^确\s*定$/ }, { timeout: 2000 }));
    await waitFor(() => expect(toastText()).toContain("不能禁用自己的账号"));
    expect(toastText()).not.toContain("invalid_input");
    // catch 分支也要 load(true)：POST 之后必须再来一次 GET，否则「失败不重拉、徽标乐观翻转」
    // 与「失败重拉以服务端为准」在测试里长一个样——成功侧的重拉第⑤组已钉，失败侧此前没人头账。
    await waitFor(() => expect(statusPosts(calls).length).toBe(1));
    expect(listGets(calls).length).toBe(2);
    // 重拉拿回的还是 active：行徽标/钮向没被那次失败的 POST 带跑（钮向在 ⋯ 里，重开才看得到）
    expect(screen.getByTestId("user-status").textContent).toBe("启用");
    expect(within(await openRowMenu("admin")).getByTestId("user-toggle").textContent).toBe("停用");
  });
});

describe("⑦ 门把手门禁 + 加载更多", () => {
  it("can* 全 false：新建/批量导入/重置密码/启停全不给（门禁在后端，前端只是不给把手）", async () => {
    mockBackend([ADMIN, LI]);
    renderTab({ canCreate: false, canUpdate: false, canDisable: false });
    await screen.findAllByTestId("user-account");
    expect(screen.queryByTestId("user-create")).toBeNull();
    expect(screen.queryByTestId("user-batch-import")).toBeNull();
    expect(screen.queryByTestId("user-pw")).toBeNull();
    expect(screen.queryByTestId("user-toggle")).toBeNull();
  });

  it("next_cursor 有值 → [加载更多] 出现；点击后带 cursor 请求并把下页拼进列表", async () => {
    const calls = mockBackend([ADMIN], { firstCursor: "u1", moreRows: [LI] });
    renderTab();
    const more = await screen.findByTestId("users-more");
    fireEvent.click(more);
    await waitFor(() => expect(
      calls.some((c) => c.method === "GET" && c.url.includes("cursor=u1")),
    ).toBe(true));
    await waitFor(() => expect(screen.getAllByTestId("user-account").length).toBe(2));
    await waitFor(() => expect(screen.queryByTestId("users-more")).toBeNull()); // 下页无 cursor，钮收掉
  });
});

describe("⑧ 列表失败面（silent GET 失败：只有 Alert，不许冒 toast）", () => {
  it("首拉成功 → [刷新] 失败：Alert「用户列表没取到」上屏且旧行清空 → 再 [刷新] 成功：行回来、Alert 消失", async () => {
    const ok = { status: 200, body: { items: [ADMIN, LI], next_cursor: null } };
    const calls = mockBackend([ADMIN, LI], { listResp: [
      ok,
      { status: 500, body: { code: "http_500", message: "服务开小差了", details: {} } },
      ok,
    ] });
    renderTab();
    await screen.findAllByTestId("user-account");
    // 前缀不锚 ^：ReloadOutlined 图标的 aria-label（reload）会并进按钮的可及名
    const refresh = () => screen.getByRole("button", { name: /刷\s*新$/ });
    // 首拉的 setState 还没收尾时 antd 的 `loading` 会把按钮置灰，此刻 click 是**空操作**
    // （全量并行跑时正好撞上这个窗口，表现为「3 秒内只等到 1 次 GET」）。
    // 等控件真的可交互再点——这不是把超时调大，是不对着一个 disabled 按钮点。
    await waitFor(() => expect((refresh() as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(refresh());
    // 显式 timeout：dtl 默认只等 1s，实测全量 pytest 与 ⑥ 同跑时这条在 1s 内等不到第 2 次 GET
    // （报「expected 1 to be 2」，单跑同文件 21/21 绿）——取证环境的负载，不是产品缺陷。
    await waitFor(() => expect(listGets(calls).length).toBe(2), { timeout: 3000 });

    expect(await screen.findByText("用户列表没取到", {}, { timeout: 2000 })).not.toBeNull();
    expect(screen.getByText("可能是网络不通，点「刷新」重试")).not.toBeNull();
    // catch 里的 reset 分支：失败必须清空旧行——留着上一批旧数据装新快照，比报错更坏
    await waitFor(() => expect(screen.queryByTestId("user-account")).toBeNull(), { timeout: 3000 });
    // load 是 silent:true：列表失败只画 Alert，不许再弹一条 toast（⑥ 的口径只管非 silent 端点）
    expect(toastText()).not.toContain("服务开小差了");

    fireEvent.click(refresh()); // 第 3 次 GET 回 2xx（序列耗尽前恰好排回 ok）
    await waitFor(() => expect(listGets(calls).length).toBe(3));
    await waitFor(() => expect(screen.getAllByTestId("user-account").length).toBe(2));
    expect(screen.queryByText("用户列表没取到")).toBeNull();
  });

  it("首拉就失败：空表那一格说「没取到」而不是「还没有用户」——失败不许摊成空", async () => {
    mockBackend([], { listResp: [
      { status: 500, body: { code: "http_500", message: "服务开小差了", details: {} } },
    ] });
    renderTab();
    expect(await screen.findByText("用户列表没取到，以上方的加载失败提示为准", {}, { timeout: 2000 })).not.toBeNull();
    // 「还没有用户」= 平台真没人，这句在失败态是一句肯定句假话；上面那条 2xx 空表就是它的正对照
    expect(screen.queryByText("还没有用户")).toBeNull();
  });
});

describe("⑨ 批量导入 → 列表重拉（UsersTab 182 行 onImported={refresh} 的父子接线）", () => {
  it("走真向导导入成功 → 列表真多一次 GET：把 onImported 改成 () => undefined 这条必须红", async () => {
    const calls = mockBackend([ADMIN, LI]);
    // 补桩向导的两条导入端点（URL 口径同 UserImportWizard.test.tsx:51-58）。不 vi.mock 子组件：
    // 真向导在 UsersTab 的渲染树里跑完三步，才能证明「子调用回调 → 父真的重拉」这根线在，
    // 而不是各自文件里各证半截（uiw-* 在这条之前于本文件零出现）。
    const base = global.fetch;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const jsonBody = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
      if (method === "POST" && url.endsWith("/system/users/import-preview")) return jsonBody(IMPORT_PREVIEW);
      if (method === "POST" && url.endsWith("/system/users/import-commit")) return jsonBody(IMPORT_COMMIT);
      return base(input, init); // 列表 GET 仍走本页 mockBackend 的账本
    }) as unknown as typeof fetch;

    renderTab();
    await screen.findAllByTestId("user-account");
    fireEvent.click(screen.getByTestId("user-batch-import"));
    fireEvent.change(await screen.findByTestId("uiw-text"), { target: { value: "账号,姓名\nzhaoliu,赵六\n" } });
    fireEvent.click(screen.getByTestId("uiw-parse"));
    await screen.findByTestId("uiw-counts");
    fireEvent.change(screen.getByTestId("uiw-password"), { target: { value: "Import@123" } });
    const getsBefore = listGets(calls).length;
    fireEvent.click(screen.getByTestId("uiw-commit"));

    // 先钉「导入真的做成了」再钉重拉：否则任何一条 POST 失败都可能让下面的 GET 断言假绿/假红
    expect((await screen.findByTestId("uiw-receipt")).textContent).toContain("成功 1 · 跳过 0 · 失败 0");
    await waitFor(() => expect(listGets(calls).length).toBe(getsBefore + 1));
  });
});

// ── D244：高级搜索 + 列设置（三件套铺到平台用户）────────────────────────────
describe("D244 高级搜索 + 列设置（三件套铺到平台用户）", () => {
  const thead = () => document.querySelector(".ant-table-thead")?.textContent ?? "";

  it("空条件不拼 filter；应用「账号包含 admin」后重查且请求带条件 JSON", async () => {
    // 变异靶：load 不接 advFilter（重查请求无 filter）· 空条件也拼 filter=
    const calls = mockBackend([ADMIN, LI, ZHANG]);
    renderTab();
    await waitFor(() => expect(screen.getAllByTestId("user-account").length).toBe(3));
    expect(listGets(calls)[0].url).not.toContain("filter=");
    const before = listGets(calls).length;
    fireEvent.click(await screen.findByTestId("lt-search"));
    const panel = await screen.findByTestId("lt-panel");
    fireEvent.click(within(panel).getByTestId("lt-add-cond"));
    const cond = await within(panel).findByTestId("lt-cond-row");
    // 字段名来自后端 meta 的第一项（account），前端不自列字段
    fireEvent.change(within(cond).getByTestId("lt-val-text"), { target: { value: "admin" } });
    fireEvent.click(within(panel).getByTestId("lt-apply"));
    await waitFor(() => expect(listGets(calls).length).toBe(before + 1));
    const last = listGets(calls)[listGets(calls).length - 1];
    const q = new URL(last.url, "http://t.test").searchParams;
    expect(JSON.parse(q.get("filter")!)).toEqual({
      search_mode: "AND",
      conditions: [{ field: "account", operator: "CONTAINS", value: "admin" }],
    });
  });

  it("列设置勾掉「邮箱」只藏那一列（其余表头原样）", async () => {
    // 变异靶：columns 不包 applyColumnPrefs（勾了没反应）· key 与 CHOICES 漂移（藏错列）
    const calls = mockBackend([ADMIN, LI, ZHANG]);
    renderTab();
    await waitFor(() => expect(screen.getAllByTestId("user-account").length).toBe(3));
    expect(calls.some((c) => c.url.includes("/filter-meta?"))).toBe(true);
    expect(thead()).toContain("邮箱");
    fireEvent.click(await screen.findByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    const boxes = within(panel).getAllByRole("checkbox") as HTMLInputElement[];
    const labels = boxes.map((b) => (b.closest("label")?.textContent ?? "").trim());
    // D691：来源列加入候选（默认收起，但列设置面板仍列出全部候选供勾选）。
    // 0130：手机号与 ID 两列同样默认收起、可选。
    // MS 表头词表（「名称」「用户来源」）+ 新增的「用户组」占位列（默认收起）。
    // D1640：列序与表头词表都按 MS 实测：ID（账号）/ 名称（姓名）/ 用户组 / 邮箱 / 状态 / 创建时间；
    // 本地内部 uuid 列改名「记录 ID」，免得与 MS 的 ID（登录账号）同名。
    expect(labels).toEqual(["ID", "名称", "用户组", "邮箱", "状态", "创建时间", "用户来源", "手机号", "类型", "记录 ID"]);
    fireEvent.click(boxes[labels.indexOf("邮箱")]);
    await waitFor(() => expect(thead()).not.toContain("邮箱"));
    expect(thead()).toContain("创建时间");
  });
});

// ── F-24：批量「加入项目 / 组织 / 工作空间」──────────────────────────────────
// 钉四件事，不铺量：
// ① 三项 testid 的显隐各自跟自己的位（缺位 = **不在 DOM**，不是 disabled 假门）；
// ② 加入项目 = 勾几条发几条 PUT，带 role_code，成功后清勾选 + 重取；
// ③ 部分成功说成「成功 N 条，失败 M 条」，不许出现「已加入 N 条」那种把失败算进成功的话；
// ④ set/upsert 的破坏性那半句（「会被改角色」）必须在提交前的弹窗里，且已在目标里的行照发。
// 跑法口径照同页 batchStatus（runEach → announceBatch → sel.clear() → load(true)）；
// 「部分成功不是失败」的写法参照 pages/adbDiscover.test.tsx:322。
describe("F-24 批量加入项目 / 组织 / 工作空间", () => {
  /** 行首竖排 ⋮ 只在勾了之后出现（batchMenu 的形状，见 ui/batchMenu.tsx）。 */
  async function openBatchMenu(): Promise<void> {
    const boxes = () => Array.from(document.querySelectorAll(
      ".ant-table-tbody input[type=checkbox]")) as HTMLInputElement[];
    await waitFor(() => expect(boxes().length).toBeGreaterThan(0));
    fireEvent.click(boxes()[0]);
    fireEvent.click(boxes()[1]);
    fireEvent.click(document.querySelector<HTMLElement>('[data-testid="batch-menu-trigger"]')!);
    await waitFor(() => expect(screen.getByTestId("user-batch-bar")).toBeTruthy());
  }

  /** antd Select 靠 mousedown 展开（MembersTab.test.tsx:186 同款）。 */
  function openDropdown(testid: string): void {
    fireEvent.mouseDown(screen.getByTestId(testid).querySelector(".ant-select-selector")!);
  }
  const visibleOptions = () => Array.from(document.querySelectorAll(
    ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option")) as HTMLElement[];
  async function clickOption(label: string): Promise<void> {
    await waitFor(() => expect(
      visibleOptions().some((o) => (o.textContent ?? "").includes(label)),
    ).toBe(true));
    fireEvent.click(visibleOptions().find((o) => (o.textContent ?? "").includes(label))!);
  }

  it("三枚位各管一项：全给时三项都在，逐枚抽掉时那一项**不在 DOM**（不是 disabled）", async () => {
    // 一枚位钉一项：drop 谁就该只有那一项从 DOM 消失，另外两项照在。
    // 拿 canDisable（或任何一个别的位）当门的话，这里「抽掉一枚三项全没」会红。
    const ITEMS: Array<{ perm: string; testid: "user-batch-project" | "user-batch-org" | "user-batch-workspace" }> = [
      { perm: "project:member:manage", testid: "user-batch-project" },
      { perm: "system:org:member:manage", testid: "user-batch-org" },
      { perm: "system:workspace:member:manage", testid: "user-batch-workspace" },
    ];
    const ALL = ITEMS.map((x) => x.perm);
    const openWith = async (perms: string[]) => {
      cleanup();
      message.destroy();
      document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
      seedAuth({ perms });
      mockBackend([LI, ZHANG]);
      renderTab();
      await screen.findAllByTestId("user-account");
      await openBatchMenu();
    };
    await openWith(ALL);
    for (const it of ITEMS) expect(screen.queryByTestId(it.testid)).not.toBeNull();
    for (const drop of ITEMS) {
      await openWith(ALL.filter((p) => p !== drop.perm));
      expect(screen.queryByTestId(drop.testid)).toBeNull();
      for (const keep of ITEMS.filter((x) => x.testid !== drop.testid)) {
        expect(screen.queryByTestId(keep.testid)).not.toBeNull();
      }
    }
  });

  it("位集只影响这三项：canDisable 为假时三项照在，且菜单里同时留着「导出所选」", async () => {
    seedAuth({ perms: ["project:member:manage", "system:org:member:manage",
      "system:workspace:member:manage"] });
    mockBackend([LI, ZHANG]);
    renderTab({ canDisable: false });
    await screen.findAllByTestId("user-account");
    await openBatchMenu();
    expect(screen.queryByTestId("user-batch-project")).not.toBeNull();
    expect(screen.queryByTestId("user-batch-org")).not.toBeNull();
    expect(screen.queryByTestId("user-batch-workspace")).not.toBeNull();
    expect(screen.queryByTestId("user-batch-export")).not.toBeNull();
    expect(screen.queryByTestId("user-batch-disable")).toBeNull();
  });

  it("加入项目：勾两条 → 选目标 + 角色 → 两条 PUT 带 role_code → 清勾选并重取列表", async () => {
    seedAuth({ perms: ["project:member:manage"] });
    const calls = mockBackend([LI, ZHANG]);
    renderTab();
    await screen.findAllByTestId("user-account");
    await openBatchMenu();
    fireEvent.click(screen.getByTestId("user-batch-project"));
    // 弹窗内取项目候选与角色候选（都不许在前端抄一份清单）
    await waitFor(() => expect(
      calls.some((c) => c.method === "GET" && c.url.startsWith("/api/v1/projects"))).toBe(true));
    await waitFor(() => expect(
      calls.some((c) => c.method === "GET" && c.url.startsWith("/api/v1/roles"))).toBe(true));
    // 破坏性那半句必须在提交之前：已在项目里 = 改角色，不是报错也不是新增
    expect((await screen.findByTestId("user-add-modal-note")).textContent).toContain("会被改角色");
    openDropdown("user-add-modal-target");
    await clickOption("履约项目");
    openDropdown("user-add-modal-role");
    await clickOption("只读");
    const getsBefore = listGets(calls).length;
    fireEvent.click(await screen.findByTestId("user-add-modal-submit"));
    await waitFor(() => expect(projectPuts(calls).length).toBe(2));
    // 逐条各发一次，键在 URL 上（user_id）、角色在 body 里
    expect(projectPuts(calls).map((x) => x.url)).toEqual([
      "/api/v1/projects/pA/members/u2", "/api/v1/projects/pA/members/u3",
    ]);
    expect(JSON.parse(projectPuts(calls)[0].body!)).toEqual({ role_code: "READONLY" });
    expect(JSON.parse(projectPuts(calls)[1].body!)).toEqual({ role_code: "READONLY" });
    await waitFor(() => expect(toastText()).toContain("已加入项目「履约项目」 2 条"));
    // 收尾照 batchStatus：清勾选（竖排 ⋮ 随之消失）+ 重取列表
    await waitFor(() => expect(listGets(calls).length).toBe(getsBefore + 1));
    await waitFor(() => expect(screen.queryByTestId("batch-menu-trigger")).toBeNull());
  });

  it("部分成功不是全成：第一条 403、第二条成功 → 播「成功 1 条，失败 1 条」，且**不**说「2 条」", async () => {
    seedAuth({ perms: ["project:member:manage"] });
    const calls = mockBackend([LI, ZHANG], { projectPutResp: [
      { status: 403, body: { code: "insufficient_permission", message: "缺少权限：project:member:manage", details: {} } },
    ] });
    // 播报走 spy，不查 `.ant-message` DOM：antd 的浮层容器在 message.destroy() 之后
    // 节点还在（test.setup.ts 只在会话末尾清），本页前面那些用例的 toast 文字会漏进
    // 本条的负向断言里 —— 表现为「not.toContain('2 条') 红在一句与本条无关的旧 toast 上」。
    // 同口径先例：pages/files.test.tsx F-23(a) 部分成功那条。
    const warnSpy = vi.spyOn(message, "warning").mockImplementation(() => ({}) as never);
    const okSpy = vi.spyOn(message, "success").mockImplementation(() => ({}) as never);
    try {
      renderTab();
      await screen.findAllByTestId("user-account");
      await openBatchMenu();
      fireEvent.click(screen.getByTestId("user-batch-project"));
      openDropdown("user-add-modal-target");
      await clickOption("履约项目");
      fireEvent.click(await screen.findByTestId("user-add-modal-submit"));
      // 第一条被拒之后**必须继续跑完剩下的**（runEach 的语义），所以第二条 PUT 也要发出去
      await waitFor(() => expect(projectPuts(calls).length).toBe(2));
      await waitFor(() => expect(warnSpy.mock.calls.length).toBeGreaterThan(0));
      const said = warnSpy.mock.calls.map((c) => String(c[0])).join("|");
      expect(said).toContain("成功 1 条，失败 1 条");
      expect(said).toContain("缺少权限：project:member:manage"); // 后端原话带上
      // 部分成功一条都不许走 success 通道（shared/batchRun.ts：全成才 success）
      expect(okSpy.mock.calls.map((c) => String(c[0])).join("|")).toBe("");
    } finally {
      warnSpy.mockRestore(); okSpy.mockRestore();
    }
  });

  it("在任项目管理员被降级会被后端拒（last_project_admin）：逐条失败原话上屏，不预过滤、不报成成功", async () => {
    seedAuth({ perms: ["project:member:manage"] });
    const calls = mockBackend([LI, ZHANG], { projectPutResp: [
      { status: 409, body: { code: "last_project_admin",
        message: "项目至少需要保留一名项目管理员：先把另一位成员提为项目管理员，再改这一步", details: {} } },
    ] });
    // 播报口径同上一条：走 spy，不查 `.ant-message`（旧用例的 toast 会漏进负向断言）。
    const warnSpy = vi.spyOn(message, "warning").mockImplementation(() => ({}) as never);
    const okSpy = vi.spyOn(message, "success").mockImplementation(() => ({}) as never);
    try {
      renderTab();
      await screen.findAllByTestId("user-account");
      await openBatchMenu();
      fireEvent.click(screen.getByTestId("user-batch-project"));
      openDropdown("user-add-modal-target");
      await clickOption("履约项目");
      openDropdown("user-add-modal-role");
      await clickOption("只读");
      fireEvent.click(await screen.findByTestId("user-add-modal-submit"));
      // 这一条钉的是：批量动作**不预先挑掉**在任管理员（前端看不出是不是最后一个），
      // 也不假装降职成功 —— 两条都要发出去，第一条的 409 原话要上屏。
      await waitFor(() => expect(projectPuts(calls).length).toBe(2));
      await waitFor(() => expect(warnSpy.mock.calls.length).toBeGreaterThan(0));
      const said = warnSpy.mock.calls.map((c) => String(c[0])).join("|");
      expect(said).toContain("成功 1 条，失败 1 条");
      expect(said).toContain("项目至少需要保留一名项目管理员");
      // 全成那句话一次都不许出现（success 通道整条为空 = 它不可能被播出去）
      expect(okSpy.mock.calls.map((c) => String(c[0])).join("|")).toBe("");
    } finally {
      warnSpy.mockRestore(); okSpy.mockRestore();
    }
  });

  it("已在目标里不是错误：组织那一路按 account 逐条发 set，body 带 org_id/account/role_code", async () => {
    seedAuth({ perms: ["system:org:member:manage"] });
    const calls = mockBackend([LI, ZHANG]);
    renderTab();
    await screen.findAllByTestId("user-account");
    await openBatchMenu();
    fireEvent.click(screen.getByTestId("user-batch-org"));
    expect((await screen.findByTestId("user-add-modal-note")).textContent).toContain("会被改角色");
    openDropdown("user-add-modal-target");
    await clickOption("研发中心");
    fireEvent.click(await screen.findByTestId("user-add-modal-submit"));
    await waitFor(() => expect(orgSets(calls).length).toBe(2));
    // 组织/空间按账号定位（后端 OrgMemberSetIn：平台级操作回显 id 对界面没意义），默认落成员档
    expect(JSON.parse(orgSets(calls)[0].body!)).toEqual({ org_id: "oA", account: "lisi", role_code: "ORG_MEMBER" });
    expect(JSON.parse(orgSets(calls)[1].body!)).toEqual({ org_id: "oA", account: "wangwu", role_code: "ORG_MEMBER" });
    await waitFor(() => expect(toastText()).toContain("已加入组织「研发中心」 2 条"));
  });

  it("工作空间那一路走 workspaceApi.setMember，角色用 api/workspaces 那份词表（不在本页抄一份）", async () => {
    seedAuth({ perms: ["system:workspace:member:manage"] });
    const calls = mockBackend([LI]);
    renderTab();
    await screen.findAllByTestId("user-account");
    const boxes = () => Array.from(document.querySelectorAll(
      ".ant-table-tbody input[type=checkbox]")) as HTMLInputElement[];
    await waitFor(() => expect(boxes().length).toBe(1));
    fireEvent.click(boxes()[0]);
    fireEvent.click(document.querySelector<HTMLElement>('[data-testid="batch-menu-trigger"]')!);
    fireEvent.click(screen.getByTestId("user-batch-workspace"));
    openDropdown("user-add-modal-target");
    await clickOption("默认空间");
    openDropdown("user-add-modal-role");
    await clickOption("空间管理员");
    fireEvent.click(await screen.findByTestId("user-add-modal-submit"));
    await waitFor(() => expect(wsSets(calls).length).toBe(1));
    expect(JSON.parse(wsSets(calls)[0].body!))
      .toEqual({ workspace_id: "wA", account: "lisi", role_code: "WORKSPACE_ADMIN" });
  });

  it("目标清单没取到 ≠ 没有目标：错误态说「没取到」并给重试，重试成功换掉那句假话", async () => {
    seedAuth({ perms: ["project:member:manage"] });
    // 只有 1 个账号：本条不点勾选列（走下面的单行开法），免得依赖两条数据。
    const calls = mockBackend([LI], { failFirstProjectList: true });
    renderTab();
    await screen.findAllByTestId("user-account");
    // 一条数据就够：勾一行 → 开 ⋮ → 点「加入项目」，不共用 openBatchMenu（那条固定勾两行）。
    const boxes = () => Array.from(document.querySelectorAll(
      ".ant-table-tbody input[type=checkbox]")) as HTMLInputElement[];
    await waitFor(() => expect(boxes().length).toBe(1));
    fireEvent.click(boxes()[0]);
    fireEvent.click(document.querySelector<HTMLElement>('[data-testid="batch-menu-trigger"]')!);
    fireEvent.click(screen.getByTestId("user-batch-project"));
    expect((await screen.findByTestId("user-add-modal-list-error")).textContent).toContain("目标清单没取到");
    // 「没有可加入的项目」这一句在失败态是假话：不许画出来
    expect(screen.queryByTestId("user-add-modal-none")).toBeNull();
    fireEvent.click(screen.getByTestId("user-add-modal-list-retry"));
    await waitFor(() => expect(screen.queryByTestId("user-add-modal-list-error")).toBeNull());
    // 重试走的是同一次取数（不是「刷新页面才行」那种死路）：项目清单要真的取到过两次
    await waitFor(() => expect(
      calls.filter((c) => c.method === "GET" && c.url.startsWith("/api/v1/projects")).length)
      .toBeGreaterThanOrEqual(2));
  });
});
