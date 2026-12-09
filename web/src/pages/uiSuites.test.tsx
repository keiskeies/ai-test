// UI 测试套件页（G04）组件测试。fetch 全 mock 到 client 的 fetch 层、useAuth.setState
// 注项目/权限（uiCases.test.tsx 同款手法）。钉的是这套 API 形状里最容易坏的事：
// ① 回收站是**附加数组**：一次 GET 恒带 include_recycled=true，进/出回收站不换接口、
//    不丢正常行（切回来还是同一摞）；
// ② 「没改动不发请求」：编辑弹窗一行没改点保存，PATCH 请求计数必须为 0（不是「发了但
//    后端没改」，是根本不发）；改了名只带 name，清空描述必带 description_set=true；
// ③ 彻底删除逐字输名才放行，回执 detached_cases 要出现在提示里（用例没陪葬这件事得说出口）；
// ④ 回收站「删除人/删除时间」两列只在回收站出现（同字段在正常行上是最后编辑人/时间），
//    且删除人渲染的是 updated_by_name（人名），查不到落「—」——绝不渲染 updated_by 那个 UUID；
// ⑤ 取数失败 ≠ 空：画错误条 + error 空态，绝不画「还没有套件」。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Modal, message } from "antd";
import { MemoryRouter, Route, Routes, useLocation, useSearchParams } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import UiSuitesPage from "./uiSuites";
import { useAuth } from "../auth/store";
import type { UiSuiteRow } from "../api/uiSuite";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };
const READONLY_PROJECT = { ...PROJECT, my_role: "READONLY", my_perms: ["*:read", "-system:*"] };

function suiteRow(id: string, over: Partial<UiSuiteRow> = {}): UiSuiteRow {
  return { id, project_id: "p1", name: "登录冒烟" + id, description: null, sort: 0,
    status: "normal", case_count: 2, created_by: null, updated_by: null,
    updated_by_name: null, created_at: null, updated_at: null, ...over };
}

let posts: { url: string; body: Record<string, unknown> }[] = [];
let patches: { url: string; body: Record<string, unknown> }[] = [];
let listUrls: string[] = [];

/** 每次现拷响应体（D127 桩纪律：桩不许比真接口更好说话，共用对象会喂养无限回路）。 */
const deepResp = (json: unknown, status = 200) =>
  ({ ok: status < 400, status,
    json: async () => JSON.parse(JSON.stringify(json)) as unknown }) as unknown as Response;

function mockBackend(pages: {
  normal: UiSuiteRow[]; recycled: UiSuiteRow[]; listFail?: boolean;
}) {
  posts = []; patches = []; listUrls = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.startsWith("/api/v1/ui-suites?") && method === "GET") {
      listUrls.push(url);
      if (pages.listFail) return deepResp({ code: "boom", message: "演示 500" }, 500);
      return deepResp({ items: pages.normal, recycled: pages.recycled });
    }
    if (method === "POST" && url.startsWith("/api/v1/ui-suites")) {
      posts.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
      if (url.endsWith("/purge")) {
        return deepResp({ ok: true, purged_suites: 1, detached_cases: 3 });
      }
      if (url === "/api/v1/ui-suites") return deepResp(suiteRow("s-new"));
      return deepResp({ ok: true }); // delete / restore
    }
    if (method === "PATCH" && url.startsWith("/api/v1/ui-suites/")) {
      patches.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
      return deepResp(suiteRow(url.split("/").pop() ?? ""));
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
}

function renderPage() {
  return render(<MemoryRouter><UiSuitesPage /></MemoryRouter>);
}

/** RowActions 的 ⋯ 菜单：waitFor 展开到 expectId 出现（uiCases 同款，不 setTimeout 猜动画）。 */
async function openRowMenu(index: number, expectId: string): Promise<void> {
  await waitFor(() => {
    if (screen.queryByTestId(expectId)) return;
    const more = screen.getAllByTestId("ui-suite-row-actions-more");
    expect(more.length).toBeGreaterThan(index);
    fireEvent.click(more[index] as HTMLElement);
    expect(screen.getByTestId(expectId)).toBeTruthy();
  });
}

beforeEach(() => {
  cleanup();
  Modal.destroyAll();
  document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
  document.querySelectorAll(".ant-dropdown").forEach((n) => n.remove());
  document.querySelectorAll(".ant-message").forEach((n) => n.remove());
  localStorage.clear();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

describe("取数与回收站换摞（口径①：附加数组，一次 GET）", () => {
  it("挂载只发一次 GET，且恒带 project_id 与 include_recycled=true", async () => {
    mockBackend({ normal: [suiteRow("s1")], recycled: [suiteRow("s9", { status: "recycled" })] });
    renderPage();
    await screen.findByTestId("ui-suite-row-name");
    expect(listUrls.length).toBe(1);
    expect(listUrls[0]).toContain("project_id=p1");
    expect(listUrls[0]).toContain("include_recycled=true");
  });

  it("进/出回收站不换接口：还是那一条 GET，只换屏上那一摞；回收态收掉新建", async () => {
    mockBackend({ normal: [suiteRow("s1")], recycled: [suiteRow("s9", { status: "recycled" })] });
    renderPage();
    await screen.findByTestId("ui-suite-row-name");
    expect(screen.getByText("登录冒烟s1")).toBeTruthy();
    fireEvent.click(screen.getByTestId("ui-suite-recycled"));
    await waitFor(() => expect(screen.getByText("登录冒烟s9")).toBeTruthy());
    expect(screen.queryByText("登录冒烟s1")).toBeNull();
    expect(screen.queryByTestId("ui-suite-new")).toBeNull();
    expect(document.body.textContent).toContain("回收站共 1 个");
    // 按钮换成「退出回收站」，还是同一枚（testid 不变 = 同一视图轴，不是第二个入口）
    fireEvent.click(screen.getByTestId("ui-suite-recycled"));
    await waitFor(() => expect(screen.getByText("登录冒烟s1")).toBeTruthy());
    expect(screen.getByTestId("ui-suite-new")).toBeTruthy();
    expect(listUrls.length).toBe(3);
    for (const u of listUrls) {
      expect(u.startsWith("/api/v1/ui-suites?")).toBe(true);
      expect(u).toContain("include_recycled=true");
    }
  });

  it("取数失败 ≠ 空（口径⑤）：错误条复述后端原话 + error 空态，绝不画「还没有套件」", async () => {
    mockBackend({ normal: [], recycled: [], listFail: true });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("ui-suite-load-error")).toBeTruthy());
    expect(screen.getByTestId("ui-suite-load-error").textContent).toContain("演示 500");
    expect(document.body.textContent).toContain("套件列表没取到");
    expect(document.body.textContent).toContain("计数不作数（列表没取到）");
    expect(document.body.textContent).not.toContain("还没有套件");
    expect(document.body.textContent).not.toContain("未回收共 0 个");
  });

  it("回收站为空：first 变体不塞 CTA（新页按钮收掉、空态也不指路）", async () => {
    mockBackend({ normal: [suiteRow("s1")], recycled: [] });
    renderPage();
    await screen.findByTestId("ui-suite-row-name");
    fireEvent.click(screen.getByTestId("ui-suite-recycled"));
    await waitFor(() => expect(document.body.textContent).toContain("回收站是空的"));
    expect(screen.queryByTestId("ui-suite-new")).toBeNull();
    expect(screen.queryByTestId("ui-suite-new-empty")).toBeNull();
  });

  it("筛到空：filtered 变体给「清除筛选」把手；脚注报「筛出 0 个（未回收共 1 个）」两种口径", async () => {
    mockBackend({ normal: [suiteRow("s1")], recycled: [] });
    renderPage();
    await screen.findByTestId("ui-suite-row-name");
    fireEvent.change(screen.getByTestId("ui-suite-search"), { target: { value: "不存在的名字" } });
    await waitFor(() => expect(document.body.textContent).toContain("当前筛选下没有套件"));
    expect(document.body.textContent).toContain("筛出 0 个（未回收共 1 个）");
    fireEvent.click(screen.getByTestId("ui-suite-empty-clear"));
    await waitFor(() => expect(screen.getByTestId("ui-suite-row-name")).toBeTruthy());
  });
});

describe("新建/编辑（口径②：没改动连列表都不重拉，清空描述走声明位）", () => {
  async function openEdit(index: number): Promise<void> {
    await waitFor(() => expect(screen.getAllByTestId("ui-suite-edit").length).toBeGreaterThan(index));
    fireEvent.click(screen.getAllByTestId("ui-suite-edit")[index] as HTMLElement);
    await screen.findByTestId("ui-suite-form-ok");
  }

  it("一行没改点保存：PATCH 计数为 0 且列表也不重拉——是根本不发，不是「发了但没改」", async () => {
    mockBackend({ normal: [suiteRow("s1", { description: "旧描述", sort: 3 })], recycled: [] });
    renderPage();
    await openEdit(0);
    expect(patches.length).toBe(0);
    fireEvent.click(screen.getByTestId("ui-suite-form-ok"));
    // 守卫在任何 await 之前：真发了 PATCH，fetch mock 在点击那一刻就记上一笔；
    // 守卫若被删，提交尾巴还会多拉一次列表——两条绊线各抓一半的「假装保存」。
    expect(patches.length).toBe(0);
    await waitFor(() => expect(listUrls.length).toBe(1));
    expect(patches.length).toBe(0);
  });

  it("只改名：PATCH body 精确等于 {project_id, name}——描述/排序/声明位都不许顺带", async () => {
    mockBackend({ normal: [suiteRow("s1", { description: "旧描述", sort: 3 })], recycled: [] });
    renderPage();
    await openEdit(0);
    fireEvent.change(screen.getByTestId("ui-suite-form-name"), { target: { value: "改过名的套件" } });
    fireEvent.click(screen.getByTestId("ui-suite-form-ok"));
    await waitFor(() => expect(patches.length).toBe(1));
    expect(patches[0].url).toBe("/api/v1/ui-suites/s1");
    expect(patches[0].body).toEqual({ project_id: "p1", name: "改过名的套件" });
  });

  it("清空描述：必带 description + description_set=true（声明位不带就是「请求收了、没改」）", async () => {
    mockBackend({ normal: [suiteRow("s1", { description: "要清掉的描述" })], recycled: [] });
    renderPage();
    await openEdit(0);
    fireEvent.change(screen.getByTestId("ui-suite-form-desc"), { target: { value: "" } });
    fireEvent.click(screen.getByTestId("ui-suite-form-ok"));
    await waitFor(() => expect(patches.length).toBe(1));
    expect(patches[0].body).toEqual({ project_id: "p1", description: null, description_set: true });
  });

  it("新建：POST /ui-suites 带 project_id；描述空串落 null 而不是空字符串", async () => {
    mockBackend({ normal: [], recycled: [] });
    renderPage();
    // first 空态给新建把手（canCreate 在项目管理员下为真）
    fireEvent.click(await screen.findByTestId("ui-suite-new-empty"));
    await screen.findByTestId("ui-suite-form-ok");
    fireEvent.change(screen.getByTestId("ui-suite-form-name"), { target: { value: "新套件" } });
    fireEvent.click(screen.getByTestId("ui-suite-form-ok"));
    await waitFor(() => expect(posts.some((p) => p.url === "/api/v1/ui-suites")).toBe(true));
    const body = posts.find((p) => p.url === "/api/v1/ui-suites")!.body;
    expect(body).toEqual({ project_id: "p1", name: "新套件", description: null, sort: 0 });
  });
});

describe("回收 / 恢复 / 彻底删除（口径③：容器动，用例不动）", () => {
  it("放入回收站：POST /ui-suites/{id}/delete 带 project_id（组内用例一条都不动）", async () => {
    mockBackend({ normal: [suiteRow("s1", { case_count: 4 })], recycled: [] });
    renderPage();
    await screen.findByTestId("ui-suite-row-name");
    await openRowMenu(0, "ui-suite-delete");
    fireEvent.click(screen.getByTestId("ui-suite-delete"));
    await waitFor(() => expect(posts.some((p) =>
      p.url === "/api/v1/ui-suites/s1/delete" && p.body.project_id === "p1")).toBe(true));
  });

  it("正常行不给恢复/彻底删除（行身份按 r.status 逐行判，回收动作绝不落到正常行）", async () => {
    mockBackend({ normal: [suiteRow("s1")], recycled: [suiteRow("s9", { status: "recycled" })] });
    renderPage();
    await screen.findByTestId("ui-suite-row-name");
    await openRowMenu(0, "ui-suite-delete");
    expect(screen.queryByTestId("ui-suite-restore")).toBeNull();
    expect(screen.queryByTestId("ui-suite-purge")).toBeNull();
  });

  it("恢复走 update 位：回收行只给恢复/彻底删除，恢复 POST /ui-suites/{id}/restore 带 project_id", async () => {
    mockBackend({ normal: [suiteRow("s1")], recycled: [suiteRow("s9", { name: "回收中的套件", status: "recycled" })] });
    renderPage();
    fireEvent.click(await screen.findByTestId("ui-suite-recycled"));
    await waitFor(() => expect(screen.getByText("回收中的套件")).toBeTruthy());
    await screen.findByTestId("ui-suite-restore");
    expect(screen.queryByTestId("ui-suite-edit")).toBeNull();
    expect(screen.queryByTestId("ui-suite-delete")).toBeNull();
    fireEvent.click(screen.getByTestId("ui-suite-restore"));
    await waitFor(() => expect(posts.some((p) =>
      p.url === "/api/v1/ui-suites/s9/restore" && p.body.project_id === "p1")).toBe(true));
  });

  it("彻底删除（口径③）：逐字输名才放行；回执 detached_cases=3 要出现在提示里——用例没陪葬得说出口", async () => {
    mockBackend({ normal: [], recycled: [suiteRow("s9", { name: "旧套件", status: "recycled", case_count: 3 })] });
    renderPage();
    fireEvent.click(await screen.findByTestId("ui-suite-recycled"));
    await screen.findByTestId("ui-suite-row-actions-more");
    await openRowMenu(0, "ui-suite-purge");
    fireEvent.click(screen.getByTestId("ui-suite-purge"));
    await screen.findByTestId("ui-suite-purge-ok");
    const ok = () => screen.getByTestId("ui-suite-purge-ok") as HTMLButtonElement;
    expect(ok().disabled).toBe(true);
    // 前缀不算数：后端 confirm_name 逐字相等，前端放行必须同尺
    fireEvent.change(screen.getByTestId("ui-suite-purge-name"), { target: { value: "旧套" } });
    expect(ok().disabled).toBe(true);
    fireEvent.change(screen.getByTestId("ui-suite-purge-name"), { target: { value: "旧套件" } });
    await waitFor(() => expect(ok().disabled).toBe(false));
    const spy = vi.spyOn(message, "success").mockImplementation(() => ({}) as never);
    fireEvent.click(ok());
    await waitFor(() => expect(posts.some((p) =>
      p.url === "/api/v1/ui-suites/s9/purge"
      && p.body.project_id === "p1" && p.body.confirm_name === "旧套件")).toBe(true));
    // 桩回执 detached_cases=3：提示必须把「3 条用例回到未编组」说出来，不能只报「删除成功」
    await waitFor(() => expect(spy.mock.calls.some((c) =>
      String(c[0]).includes("3 条用例回到未编组"))).toBe(true));
    spy.mockRestore();
  });

  it("回收站视图：删除人画人名（不是 user id），删除时间走 Asia/Shanghai 换算", async () => {
    mockBackend({ normal: [], recycled: [suiteRow("s9", {
      status: "recycled", updated_by: "u2", updated_by_name: "王小回收",
      updated_at: "2026-11-01T02:34:56+00:00",
    })] });
    renderPage();
    fireEvent.click(await screen.findByTestId("ui-suite-recycled"));
    // waitFor 不是摆设：切换瞬间的首帧还是切换前那批行，findByTestId 会在这一帧放行，
    // 断言必须等回收站那次请求把行换掉（uiElements.test.tsx:309 同教训）。
    await waitFor(() =>
      expect(screen.getByTestId("ui-suite-recycled-by").textContent).toContain("王小回收"));
    // 02:34:56 UTC + 8h = 10:34 上海——谁退回 slice 就露出 UTC 钟点 02:34（R68 的坑）
    await waitFor(() =>
      expect(screen.getByTestId("ui-suite-recycled-at").textContent).toContain("2026-11-01 10:34"));
    // 回收站里不并排一个同源的「更新时间」列（同一 updated_at 两列一样会让人觉得有一个算错）
    expect(screen.queryByText("更新时间")).toBeNull();
  });

  it("删除人查不到 → 「—」，绝不把 updated_by 那个 UUID 冒充人名", async () => {
    mockBackend({ normal: [], recycled: [suiteRow("s9", {
      status: "recycled", updated_by: "7f0c1a9e-2b3d-4e5f-8a1b-2c3d4e5f6a7b", updated_by_name: null,
    })] });
    renderPage();
    fireEvent.click(await screen.findByTestId("ui-suite-recycled"));
    await waitFor(() =>
      expect(screen.getByTestId("ui-suite-recycled-by").textContent).toBe("—"));
    expect(document.body.textContent).not.toContain("7f0c1a9e");
  });

  it("正常列表不许出现这两列（同字段在正常行上是最后编辑人，标成删除人即说谎）", async () => {
    // 正常视图的行照带 updated_by_name/updated_at——钉的是列渲染守卫，不是数据缺席
    mockBackend({ normal: [suiteRow("s1", {
      updated_by: "u2", updated_by_name: "最后编辑的老李",
      updated_at: "2026-11-01T02:34:56+00:00",
    })], recycled: [] });
    renderPage();
    await screen.findByTestId("ui-suite-row-name");
    expect(screen.queryByTestId("ui-suite-recycled-by")).toBeNull();
    expect(screen.queryByTestId("ui-suite-recycled-at")).toBeNull();
    expect(screen.queryByText("删除人")).toBeNull();
    expect(screen.queryByText("删除时间")).toBeNull();
    // 正常视图照旧有「更新时间」（撤掉的是回收站里那份重复）
    expect(screen.getByText("更新时间")).toBeTruthy();
  });

  it("READONLY：新建/编辑/回收/恢复/彻底删除全部不在 DOM；行照渲染（读面不动）", async () => {
    useAuth.setState({ project: READONLY_PROJECT });
    mockBackend({ normal: [suiteRow("s1")], recycled: [suiteRow("s9", { status: "recycled" })] });
    renderPage();
    await screen.findByTestId("ui-suite-row-name");
    expect(screen.queryByTestId("ui-suite-new")).toBeNull();
    expect(screen.queryByTestId("ui-suite-edit")).toBeNull();
    expect(screen.queryByTestId("ui-suite-row-actions")).toBeNull();
    expect(screen.queryByTestId("ui-suite-new-empty")).toBeNull();
    fireEvent.click(screen.getByTestId("ui-suite-recycled"));
    await waitFor(() => expect(screen.getByText("登录冒烟s9")).toBeTruthy());
    expect(screen.queryByTestId("ui-suite-restore")).toBeNull();
    expect(screen.queryByTestId("ui-suite-purge")).toBeNull();
    expect(document.body.textContent).toContain("回收站共 1 个");
  });
});

// ── G04 ①-a：跳转取景器（/ui/cases?suite=<id>）─────────────────────────────────
// 套件页不内嵌第二张用例小表（第二份真相，文件头④），跳用例页是唯一取景方式。
// 钉三件容易说谎的事：
// ① 入口真的能到：>0 的行，数字与菜单项都落在 /ui/cases?suite=<id>（死链的跳转入口
//    比没有入口更坏——它许诺了一个不存在的取景器）；
// ② case_count=0 是「内容空」不是「无权限」：入口禁用 + Tooltip 说清为什么点不动，
//    点了不许偷偷跳（跳过去是空表 + 亮着的筛子 = 界面说谎）；
// ③ 回收行不给入口：用例页只把正常摞套件当合法落点，跳过去就是界面上选不中的筛子。
describe("G04 ①-a 跳转取景器", () => {
  /** 落地记录仪：/ui/cases 路由不再挂真页面，只把 pathname + ?suite= 念出来。
   *  跳转目标与查询参数就是这一腿的全部合同，真用例页的接手由 uiCases.test.tsx 钉。 */
  function Landing() {
    const loc = useLocation();
    const [sp] = useSearchParams();
    return <div data-testid="landed">{loc.pathname}|{sp.get("suite")}</div>;
  }
  function renderRouted() {
    return render(
      <MemoryRouter initialEntries={["/"]}>
        <Routes>
          <Route path="/" element={<UiSuitesPage />} />
          <Route path="/ui/cases" element={<Landing />} />
        </Routes>
      </MemoryRouter>,
    );
  }

  // 它在拦什么谎：跳转入口的 href 手滑写错（少 query、写死 id、去了别的页）——
  // 用户点了「查看用例」落在不带筛选的全量列表上，还以为套件里就这些。
  it("case_count>0：菜单「查看用例」跳 /ui/cases 且 ?suite= 带的是这一行的 id", async () => {
    mockBackend({ normal: [suiteRow("s1"), suiteRow("s2")], recycled: [] });
    renderRouted();
    // 两行都带同名锚点：等行到货用 findAll（findByTestId 遇 multiple 直接红）。
    await screen.findAllByTestId("ui-suite-row-name");
    await openRowMenu(0, "ui-suite-row-cases-s1");
    // 菜单序（规范 §3）：查看在危险之前——危险项永远压底，不许排到第一让人误点。
    const casesLi = screen.getByTestId("ui-suite-row-cases-s1").closest("li") as HTMLElement;
    const delLi = screen.getByTestId("ui-suite-delete").closest("li") as HTMLElement;
    expect(casesLi.compareDocumentPosition(delLi) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(screen.getByTestId("ui-suite-row-cases-s1"));
    await screen.findByTestId("landed");
    expect(screen.getByTestId("landed").textContent).toBe("/ui/cases|s1");
  });

  // 它在拦什么谎：数字渲染成链接却没接 onClick（或接错行）——点了跳的是别人的套件，
  // 比死链更阴：落地页带着筛选、看着像真的，看的却是隔壁组的数据。
  it("用例数本身就是取景器：点第 2 行的数字，?suite= 是第 2 行的 id", async () => {
    mockBackend({ normal: [suiteRow("s1"), suiteRow("s2")], recycled: [] });
    renderRouted();
    await screen.findAllByTestId("ui-suite-row-name");
    fireEvent.click(await screen.findByTestId("ui-suite-cases-s2"));
    await screen.findByTestId("landed");
    expect(screen.getByTestId("landed").textContent).toBe("/ui/cases|s2");
  });

  // 它在拦什么谎：0 用例的套件入口照跳——落地是「当前筛选下没有 UI 用例」配一个
  // 亮着的套件筛子，界面把「没有」演成「筛错了」；反过来整项收掉又是不告而别。
  // 诚实形态 = 禁用（点不动）+ Tooltip 说明为什么点不动。
  it("case_count=0：菜单项禁用且点了不跳；Tooltip 说「这个套件里现在没有可见的用例」", async () => {
    mockBackend({ normal: [suiteRow("s0", { case_count: 0 })], recycled: [] });
    renderRouted();
    await screen.findByTestId("ui-suite-row-name");
    // 列格：数字还在（冻结锚点），但没接成链接。
    expect(screen.queryByTestId("ui-suite-cases-s0")).toBeNull();
    const cell = screen.getByTestId("ui-suite-case-count");
    expect(cell.textContent).toBe("0");
    fireEvent.mouseEnter(cell);
    await screen.findByText("这个套件里现在没有可见的用例");
    // 菜单项：在（不告而别就是说谎）、禁用（点了不跳）、同一句 Tooltip。
    await openRowMenu(0, "ui-suite-row-cases-s0");
    const li = screen.getByTestId("ui-suite-row-cases-s0").closest("li") as HTMLElement;
    expect(li.className).toContain("ant-dropdown-menu-item-disabled");
    fireEvent.click(screen.getByTestId("ui-suite-row-cases-s0"));
    await new Promise((r) => setTimeout(r, 50)); // 留一拍：真跳了 landed 会挂出来
    expect(screen.queryByTestId("landed")).toBeNull();
  });

  // 它在拦什么谎：回收行也画跳转（用例页只认正常摞套件当筛选落点）——
  // 点过去带着一个 Select 里根本选不中的幽灵值，坦白都坦白不过来。
  it("回收行不给跳转：菜单无「查看用例」，用例数也不是链接", async () => {
    mockBackend({ normal: [suiteRow("s1")],
      recycled: [suiteRow("s9", { status: "recycled", case_count: 3 })] });
    renderRouted();
    await screen.findByTestId("ui-suite-row-name");
    fireEvent.click(screen.getByTestId("ui-suite-recycled"));
    await waitFor(() => expect(screen.getByText("登录冒烟s9")).toBeTruthy());
    expect(screen.queryByTestId("ui-suite-cases-s9")).toBeNull();
    await openRowMenu(0, "ui-suite-purge");
    expect(screen.queryByText("查看用例")).toBeNull();
    expect(screen.queryByTestId("landed")).toBeNull();
  });

  // 它在拦什么谎：把跳转整个藏进 (canUpdate||canDelete) 门里——只读成员连看用例的
  // 门都被顺带上锁（ui:case:read 是读轴，跳转本身只是读）。权限轴隐藏的是写动作，
  // 不是取景器；反过来 READONLY 冒出 ⋯ 也是越权。两个方向各钉一条。
  it("READONLY：数字仍是取景器（读轴放行），行操作依旧整体不在（写门不因跳转开缝）", async () => {
    useAuth.setState({ project: READONLY_PROJECT });
    mockBackend({ normal: [suiteRow("s1")], recycled: [] });
    renderRouted();
    await screen.findByTestId("ui-suite-row-name");
    expect(screen.queryByTestId("ui-suite-row-actions")).toBeNull();
    fireEvent.click(await screen.findByTestId("ui-suite-cases-s1"));
    await screen.findByTestId("landed");
    expect(screen.getByTestId("landed").textContent).toBe("/ui/cases|s1");
  });
});
