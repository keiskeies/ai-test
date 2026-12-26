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
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
  /** 「执行这组」的回执（不给就是 500：默认没有这个端点，测试必须显式摆出回执）。 */
  runResp?: unknown; runFail?: boolean;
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
      if (url.endsWith("/run")) {
        if (pages.runFail) return deepResp({ code: "executor_unavailable", message: "执行器现在不可用" }, 503);
        if (pages.runResp === undefined) {
          throw new Error("测试没摆 run 回执（桩不许替测试编答案）");
        }
        return deepResp(pages.runResp);
      }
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

/**
 * RowActions 的 ⋯ 菜单：点开第 index 行，直到 expectId 出现在屏上。
 *
 * 为什么不是 waitFor（uiCases 同款写法）：正向对照 F1（把「执行这组」整项删掉）实测
 * 把整个 vitest 进程**冻死** 420s 连一行汇总都没吐——waitFor 每次重试都再点一次 ⋯、
 * 每点一次挂一个 antd Dropdown 门户，DOM 不停变化让 React 的 act 队列永远排不空，
 * 测试的 promise 既不 resolve 也不 reject，连 vitest 的 testTimeout 都送不走它。
 * 入口没了必须**红**，不能挂：改成有界轮询——最多 10 次 × 200ms（比那三个等 fetch 的
 * waitFor 实测 1.3~1.5s 宽裕），到点没货就抛，并把缺的 testid 写进失败信息里。
 */
async function openRowMenu(index: number, expectId: string): Promise<void> {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    if (screen.queryByTestId(expectId)) return;
    const more = screen.queryAllByTestId("ui-suite-row-actions-more");
    if (more.length > index) fireEvent.click(more[index] as HTMLElement);
    await new Promise((r) => setTimeout(r, 200));
  }
  const seen = screen.queryAllByTestId("ui-suite-row-actions").length;
  throw new Error(`第 ${index} 行的 ⋯ 菜单里始终没有 ${expectId}（屏上有 ${seen} 组行操作）`);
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
    // 回收行两枚常驻圆形图标（恢复/彻底删除），没有 ⋯ 菜单
    await screen.findByTestId("ui-suite-purge");
    expect(document.querySelector('[data-testid="ui-suite-row-actions-more"]')).toBeNull();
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
    // 「查看用例」留在 ⋯ 菜单；放入回收站提升为行内常驻圆形图标（操作列对位 MS）
    const casesLi = screen.getByTestId("ui-suite-row-cases-s1").closest("li") as HTMLElement;
    expect(casesLi).not.toBeNull();
    expect(screen.getAllByTestId("ui-suite-delete")[0].getAttribute("aria-label")).toBe("放入回收站");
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

// ── G04 ③：「执行这组」（裁定 ledger §L31）────────────────────────────────────
// 钉四件容易说谎的事：
// ① 端点存在而界面没入口 = G04 要治的病本身，所以第一腿钉"入口在、点得动、请求形状对"；
// ② 数字口径：确认框说的是"按当下名单启 N 条独立执行、每条一份记录"，
//    绝不承诺聚合视图（run_record 没有 batch 列，聚合就是假话）；
// ③ 回执有几条没投进去，就不许说"成功"——逐条列后端原话，一条不藏；
// ④ 空套件的按钮是禁用 + 同一句解释（点了必然 enqueued=0 的死按钮不该让人试），
//    执行位认的是 ui:case:run（跑的是用例，不是套件），READONLY 拿不到。
describe("G04 ③ 执行这组", () => {
  const RUN_OK = { ok: true, enqueued: 2, run_ids: ["r1", "r2"], failed: [],
    suite_id: "s1", suite_name: "登录冒烟s1" };

  /** 点行菜单里的「执行这组」并停在确认框。 */
  async function openRunConfirm(id = "s1"): Promise<void> {
    await openRowMenu(0, "ui-suite-row-run-" + id);
    fireEvent.click(screen.getByTestId("ui-suite-row-run-" + id));
    await screen.findByTestId("ui-suite-run-confirm");
  }

  // 它在拦什么谎：后端有端点、页面没按钮（G04 立项要治的病）；或按钮接错行——
  // 点 A 组跑的却是 B 组的名单，回执 suite_name 看着还是真的。
  it("菜单里有「执行这组」：确认框 → POST /ui-suites/{id}/run 带 project_id 与 suite_id", async () => {
    mockBackend({ normal: [suiteRow("s1"), suiteRow("s2", { case_count: 5 })],
      recycled: [], runResp: RUN_OK });
    renderPage();
    await screen.findAllByTestId("ui-suite-row-name");
    await openRowMenu(1, "ui-suite-row-run-s2");
    fireEvent.click(screen.getByTestId("ui-suite-row-run-s2"));
    await screen.findByTestId("ui-suite-run-confirm");
    fireEvent.click(screen.getByText("入队执行"));
    await waitFor(() => expect(posts.some((p) =>
      p.url === "/api/v1/ui-suites/s2/run"
      && p.body.project_id === "p1" && p.body.suite_id === "s2")).toBe(true));
  });

  // 它在拦什么谎：确认框把"N 条独立执行"写成"1 次套件执行"——用户以为报告中心
  // 会有一条聚合记录，实际那里躺着 N 条各说各话的记录。数字也得是当下这个数。
  it("确认框口径：说「启 5 条独立执行、每条一份执行记录」，不说一次跑完", async () => {
    mockBackend({ normal: [suiteRow("s1", { case_count: 5 })], recycled: [], runResp: RUN_OK });
    renderPage();
    await screen.findByTestId("ui-suite-row-name");
    await openRunConfirm();
    const t = screen.getByTestId("ui-suite-run-confirm").textContent ?? "";
    expect(t).toContain("5");
    expect(t).toContain("独立执行");
    expect(t).toContain("每条一份执行记录");
    expect(t).not.toMatch(/一次跑完|聚合/);
    // 缺省不发 env_id：每条用例各用自己保存的环境（套件是编组单位不是配置单位）。
    fireEvent.click(screen.getByText("入队执行"));
    await waitFor(() => expect(posts.some((p) => p.url.endsWith("/run"))).toBe(true));
    const body = posts.find((p) => p.url.endsWith("/run"))!.body;
    expect("env_id" in body).toBe(false);
  });

  // 它在拦什么谎：回执 failed 非空却弹"已入队"——停用用例、投递失败的用例根本没跑，
  // 用户按"全跑了"去等结果。后端原话必须逐条出现（一条不概括）。
  it("回执 failed 非空：不报成功，逐条列后端原话", async () => {
    mockBackend({ normal: [suiteRow("s1")], recycled: [], runResp: {
      ok: true, enqueued: 1, run_ids: ["r1"], suite_id: "s1", suite_name: "登录冒烟s1",
      failed: [{ case_id: "c9", code: "subject_disabled",
        message: "UI 用例已停用，不能执行（先启用再跑）" }],
    } });
    renderPage();
    await screen.findByTestId("ui-suite-row-name");
    await openRunConfirm();
    fireEvent.click(screen.getByText("入队执行"));
    const box = await screen.findByTestId("ui-suite-run-failed");
    expect(box.textContent).toContain("UI 用例已停用，不能执行（先启用再跑）");
    expect(box.textContent).toContain("1 条照常执行");
    expect(document.body.textContent).toContain("1 条没投进去");
  });

  // 它在拦什么谎：enqueued=0 也报"已入队 0 条执行"——把"什么都没跑"演成一个动作结果。
  it("回执 enqueued=0：说「没有可跑的用例，一条都没入队」，不报成功", async () => {
    mockBackend({ normal: [suiteRow("s1")], recycled: [], runResp: {
      ok: true, enqueued: 0, run_ids: [], failed: [], suite_id: "s1", suite_name: "登录冒烟s1" } });
    renderPage();
    await screen.findByTestId("ui-suite-row-name");
    const spy = vi.spyOn(message, "success").mockImplementation(() => ({}) as never);
    const warn = vi.spyOn(message, "warning").mockImplementation(() => ({}) as never);
    await openRunConfirm();
    fireEvent.click(screen.getByText("入队执行"));
    await waitFor(() => expect(spy.mock.calls.length).toBeGreaterThan(0));
    const said = spy.mock.calls.map((c) => String(c[0])).join("|");
    expect(said).toContain("一条都没入队");
    // 正则不是字符串：字符串参数是子串匹配，"已入队 0 条"这种写法永远不会命中，
    // 整条断言会静默失效（绿得毫无意义）。这里要拦的是「已入队 <数> 条」这个句式本身。
    expect(said).not.toMatch(/已入队\s*0\s*条/);
    spy.mockRestore(); warn.mockRestore();
  });

  // 它在拦什么谎：case_count=0 的套件摆一枚点了必然空跑的按钮（与「查看用例」同尺：
  // 内容空要说实话，不告而别和死按钮都不诚实）。
  it("case_count=0：「执行这组」禁用且点了不发请求", async () => {
    mockBackend({ normal: [suiteRow("s0", { case_count: 0 })], recycled: [], runResp: RUN_OK });
    renderPage();
    await screen.findByTestId("ui-suite-row-name");
    const runBtn = screen.getByTestId("ui-suite-row-run-s0") as HTMLButtonElement;
    expect(runBtn.disabled).toBe(true);
    fireEvent.click(runBtn);
    await new Promise((r) => setTimeout(r, 50));
    expect(posts.some((p) => p.url.endsWith("/run"))).toBe(false);
  });

  // 它在拦什么谎：执行位认成套件的写位——"只许跑、不许改套件"的角色连按扭的地方都
  // 没有；反过来给 READONLY 开 ⋯ 是越权。两个方向各钉一条。
  it("执行位独立：只给 ui:case:run（无套件写位）也有 ⋯ 与执行；READONLY 整体不在", async () => {
    useAuth.setState({ project: { ...PROJECT, my_role: "CUSTOM",
      my_perms: ["ui:case:run", "ui:case:read"] } });
    mockBackend({ normal: [suiteRow("s1")], recycled: [], runResp: RUN_OK });
    renderPage();
    await screen.findByTestId("ui-suite-row-name");
    await openRowMenu(0, "ui-suite-row-run-s1");
    expect(screen.queryByTestId("ui-suite-edit")).toBeNull();
    expect(screen.queryByTestId("ui-suite-delete")).toBeNull();
    cleanup();

    useAuth.setState({ project: READONLY_PROJECT });
    mockBackend({ normal: [suiteRow("s1")], recycled: [] });
    renderPage();
    await screen.findByTestId("ui-suite-row-name");
    expect(screen.queryByTestId("ui-suite-row-actions")).toBeNull();
    expect(screen.queryByTestId("ui-suite-row-run-s1")).toBeNull();
  });

  // 它在拦什么谎：整批没跑成（503 执行器不可用 / 409 套件在回收站）却弹"已入队 0 条"
  // ——一个 run 都没建，界面得让后端的原话说话，不许自造一句安慰话。
  it("整批失败（503）：不自造口径，client 的 toast 是唯一说法，确认框不假装成功", async () => {
    mockBackend({ normal: [suiteRow("s1")], recycled: [], runFail: true });
    renderPage();
    await screen.findByTestId("ui-suite-row-name");
    const spy = vi.spyOn(message, "success").mockImplementation(() => ({}) as never);
    await openRunConfirm();
    fireEvent.click(screen.getByText("入队执行"));
    await waitFor(() => expect(posts.some((p) => p.url.endsWith("/run"))).toBe(true));
    await new Promise((r) => setTimeout(r, 50));
    expect(spy).not.toHaveBeenCalled();
    expect(screen.queryByTestId("ui-suite-run-failed")).toBeNull();
    spy.mockRestore();
  });
});

// ── L-1：回执把「按时间自己去找」换成「已经到了那个时间窗」──────────────────────
// 钉三件容易说谎的事：
// ① 只有「有水位线 + 真入队了 + 有 ui:case:read」三者齐了才跳，且跳的是
//    /ui/reports?since=<原值>。编码往返也算在内：水位线带 `+00:00`，不编码就会被
//    按字面加号解析，落地那页报「时间筛选格式应为 ISO 8601」。
// ② 拿不到水位线就退回原话、不跳。客户端不许自己取当下时刻冒充 —— 两端时钟一偏，
//    落地那张列表里根本没有刚跑的这批（比不跳更坏）。键**缺失**（运行时 undefined）
//    也算拿不到：这一条钉的是 `!== null` 写错成 `!= null` 的那类疏忽。
// ③ 失败对话框里那个把手是同一条腿的另一半：句子仍在（「照常执行」没被按钮替掉），
//    点了跳同一个时间窗。
describe("L-1 执行回执 → 这批结果的时间窗", () => {
  const RUN_WM = { ok: true, enqueued: 2, run_ids: ["r1", "r2"], failed: [],
    suite_id: "s1", suite_name: "登录冒烟s1", enqueued_from: "2026-12-13T01:58:00+00:00" };

  function LandedReports() {
    const loc = useLocation();
    const [sp] = useSearchParams();
    return <div data-testid="landed-reports">{`${loc.pathname}|${sp.get("since")}`}</div>;
  }
  function renderToReports() {
    return render(
      <MemoryRouter initialEntries={["/"]}>
        <Routes>
          <Route path="/" element={<UiSuitesPage />} />
          <Route path="/ui/reports" element={<LandedReports />} />
        </Routes>
      </MemoryRouter>,
    );
  }

  /** 点行菜单里的「执行这组」并停在确认框。
   *  G04 ③ 那个 describe 里有一份同名的（就地定义、跨 describe 读不到），
   *  这里再写一份而不是上提：上提要动那七条已冻结用例的上下文，收益只有去重。 */
  async function openRunConfirm(id = "s1"): Promise<void> {
    await openRowMenu(0, "ui-suite-row-run-" + id);
    fireEvent.click(screen.getByTestId("ui-suite-row-run-" + id));
    await screen.findByTestId("ui-suite-run-confirm");
  }

  it("带水位线的回执：toast 说「正在打开这批的结果」，并跳 /ui/reports?since=<原值>", async () => {
    mockBackend({ normal: [suiteRow("s1")], recycled: [], runResp: RUN_WM });
    const spy = vi.spyOn(message, "success").mockImplementation(() => ({}) as never);
    renderToReports();
    await screen.findByTestId("ui-suite-row-name");
    await openRunConfirm();
    fireEvent.click(screen.getByText("入队执行"));
    await screen.findByTestId("landed-reports");
    // sp.get 念的是解出来的值：== 后端原值即证明编码往返无损
    expect(screen.getByTestId("landed-reports").textContent)
      .toBe("/ui/reports|2026-12-13T01:58:00+00:00");
    const said = spy.mock.calls.map((c) => String(c[0])).join("|");
    expect(said).toContain("已入队 2 条独立执行");
    expect(said).toContain("正在打开这批的结果");
    spy.mockRestore();
  });

  // 它在拦什么谎：后端没回这一格（旧服务端、或键根本没写），前端拿 Date.now() 补一个
  // 「看着像」的水位线 —— 时钟偏几分钟，用户落在一张不含自己刚跑那批的列表上，
  // 而界面还写着「只列 … 之后开始或排队的执行」。
  it("回执没有 enqueued_from：不跳，退回「逐条结果到 UI 报告页按时间看」", async () => {
    mockBackend({ normal: [suiteRow("s1")], recycled: [],
      runResp: { ok: true, enqueued: 2, run_ids: ["r1", "r2"], failed: [],
        suite_id: "s1", suite_name: "登录冒烟s1" } });
    const spy = vi.spyOn(message, "success").mockImplementation(() => ({}) as never);
    renderToReports();
    await screen.findByTestId("ui-suite-row-name");
    await openRunConfirm();
    fireEvent.click(screen.getByText("入队执行"));
    await waitFor(() => expect(spy.mock.calls.length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 50)); // 留一拍：真跳了 landed-reports 会挂出来
    expect(screen.queryByTestId("landed-reports")).toBeNull();
    const said = spy.mock.calls.map((c) => String(c[0])).join("|");
    expect(said).toContain("逐条结果到 UI 报告页按时间看");
    spy.mockRestore();
  });

  // 它在拦什么谎：把跳转当读轴的免检通行证 —— 没有 ui:case:read 的人点了把手，
  // 落在报告页只有一句「缺少权限」。无权限的入口不渲染/不给，是全站口径。
  it("没有 ui:case:read：有水位线也不跳，话术退回原样", async () => {
    useAuth.setState({ project: { ...PROJECT, my_role: "CUSTOM",
      my_perms: ["ui:case:run", "ui:suite:read"] } });
    mockBackend({ normal: [suiteRow("s1")], recycled: [], runResp: RUN_WM });
    const spy = vi.spyOn(message, "success").mockImplementation(() => ({}) as never);
    renderToReports();
    await screen.findByTestId("ui-suite-row-name");
    await openRunConfirm();
    fireEvent.click(screen.getByText("入队执行"));
    await waitFor(() => expect(spy.mock.calls.length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId("landed-reports")).toBeNull();
    expect(spy.mock.calls.map((c) => String(c[0])).join("|"))
      .toContain("逐条结果到 UI 报告页按时间看");
    spy.mockRestore();
  });

  it("部分没投进去也带把手：点「去看这批结果」跳同一个时间窗，且「照常执行」还在句子里", async () => {
    mockBackend({ normal: [suiteRow("s1")], recycled: [], runResp: {
      ...RUN_WM, enqueued: 1, run_ids: ["r1"],
      failed: [{ case_id: "c9", code: "subject_disabled", message: "UI 用例已停用，不能执行（先启用再跑）" }],
    } });
    renderToReports();
    await screen.findByTestId("ui-suite-row-name");
    await openRunConfirm();
    fireEvent.click(screen.getByText("入队执行"));
    const box = await screen.findByTestId("ui-suite-run-failed");
    expect(box.textContent).toContain("已入队的 1 条照常执行");
    fireEvent.click(screen.getByTestId("ui-suite-run-goto"));
    await screen.findByTestId("landed-reports");
    expect(screen.getByTestId("landed-reports").textContent)
      .toBe("/ui/reports|2026-12-13T01:58:00+00:00");
  });
});

// 2026-12-11：列表拖拽排序（六点把手）。JSON 端口的形状与「拖完重取」一起钉。
describe("拖拽排序（2026-12-11）", () => {
  it("把第三行拖到第一行上 → POST /ui-suites/sort，ids = 拖后的顺序，随后重取列表", async () => {
    mockBackend({ normal: [
      suiteRow("s1", { name: "A" }), suiteRow("s2", { name: "B" }), suiteRow("s3", { name: "C" }),
    ], recycled: [] });
    renderPage();
    await screen.findByTestId("ui-suite-drag-s3");
    const before = listUrls.length;
    const rows = document.querySelectorAll("tr.ant-table-row");
    expect(rows.length).toBe(3);
    fireEvent.dragStart(screen.getByTestId("ui-suite-drag-s3"));
    fireEvent.dragOver(rows[0] as HTMLElement);
    fireEvent.drop(rows[0] as HTMLElement);
    await waitFor(() => expect(posts.some((p) => p.url.endsWith("/sort"))).toBe(true));
    const sortPost = posts.find((p) => p.url.endsWith("/sort"))!;
    expect(sortPost.body).toEqual({ project_id: "p1", ids: ["s3", "s1", "s2"] });
    // 重取列表：手里的旧序不许留在屏上冒充新序
    await waitFor(() => expect(listUrls.length).toBeGreaterThan(before));
  });

  it("READONLY（无 ui:suite:update）不画把手——不是画一个点了 403 的死把手", async () => {
    useAuth.setState({ project: { ...PROJECT, my_role: "CUSTOM",
      my_perms: ["ui:case:read", "ui:suite:create", "ui:suite:delete"] } });
    mockBackend({ normal: [suiteRow("s1"), suiteRow("s2")], recycled: [] });
    renderPage();
    await screen.findAllByTestId("ui-suite-row-name");
    expect(screen.queryByTestId("ui-suite-drag-s1")).toBeNull();
  });
});

// D1080：套件页同样挂上「场景 / 用例 / 套件」页签，当前项是套件。
describe("D1080 UI 自动化三页签在套件页也挂在页头", () => {
  it("渲染同一组页签，当前项是套件，另两项可切到场景/用例", async () => {
    mockBackend({ normal: [suiteRow("s1")], recycled: [] });
    renderPage();
    await screen.findByTestId("ui-suite-row-name");
    expect(screen.getByTestId("ui-automation-tab-scenario").getAttribute("href")).toBe("/ui/scenarios");
    expect(screen.getByTestId("ui-automation-tab-case").getAttribute("href")).toBe("/ui/cases");
    expect(screen.getByTestId("ui-automation-tab-suite").getAttribute("href")).toBe("/ui/suites");
    expect(screen.getByTestId("ui-automation-tab-suite").getAttribute("aria-current")).toBe("page");
    expect(screen.getByTestId("ui-automation-tab-scenario").getAttribute("aria-current")).toBeNull();
    expect(screen.getByTestId("ui-automation-tab-case").getAttribute("aria-current")).toBeNull();
  });
});

// D1085：套件页补列设置入口（同 uiScenarios/uiCases 的 useColumnPrefs + ColumnSettingsPopover）。
// 默认列集不动仍 7 格（勾选 + 名称/描述/用例数/排序/更新时间 + 操作）；偏好落盘键 tp.listCols.ui_suite。
describe("D1085 套件列表列设置（dp 落盘 ui_suite）", () => {
  it("工具条有列设置入口；候选 = 5 个正常数据列（操作/回收站两列不入册），默认 5 个数据列全勾", async () => {
    mockBackend({ normal: [suiteRow("s1")], recycled: [] });
    renderPage();
    await screen.findByTestId("ui-suite-row-name");
    const thead = () => document.querySelector(".ant-table-thead")?.textContent ?? "";
    for (const t of ["名称", "描述", "用例数", "排序", "更新时间", "操作"]) {
      expect(thead()).toContain(t);
    }
    // 默认列集不动（仍 6 格可见表头 + 勾选列 = 7 格）
    fireEvent.click(await screen.findByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    const boxes = within(panel).getAllByRole("checkbox") as HTMLInputElement[];
    const labels = boxes.map((b) => (b.closest("label")?.textContent ?? "").trim());
    expect(labels).toEqual(["名称", "描述", "用例数", "排序", "更新时间"]);
    expect(boxes.every((b) => b.checked)).toBe(true);
    expect(within(panel).queryByText("操作")).toBeNull();
  });

  it("勾掉「排序」→ 该列表头即消失，偏落盘 tp.listCols.ui_suite；重挂载仍记得，恢复默认删键", async () => {
    mockBackend({ normal: [suiteRow("s1")], recycled: [] });
    const first = renderPage();
    await screen.findByTestId("ui-suite-row-name");
    const thead = () => document.querySelector(".ant-table-thead")?.textContent ?? "";
    expect(thead()).toContain("排序");
    fireEvent.click(await screen.findByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    const boxes = within(panel).getAllByRole("checkbox") as HTMLInputElement[];
    const labels = boxes.map((b) => (b.closest("label")?.textContent ?? "").trim());
    fireEvent.click(boxes[labels.indexOf("排序")]);
    await waitFor(() => expect(thead()).not.toContain("排序"));
    // 只藏点名那一列：其余表头（含操作列）原样不动
    for (const t of ["名称", "描述", "用例数", "更新时间", "操作"]) expect(thead()).toContain(t);
    const saved = JSON.parse(localStorage.getItem("tp.listCols.ui_suite") ?? "{}") as { hidden?: string[] };
    expect(saved.hidden).toContain("sort");
    expect(saved.hidden).not.toContain("name");
    // 落盘偏好跨挂载生效（「设置被记住」不是内存态）：重挂载后排序列仍隐藏
    first.unmount();
    renderPage();
    await screen.findByTestId("ui-suite-row-name");
    expect(thead()).not.toContain("排序");
    expect(thead()).toContain("名称");
    // 恢复默认：删键 + 排序列回来
    fireEvent.click(await screen.findByTestId("lt-cols"));
    fireEvent.click(await screen.findByTestId("lt-col-reset"));
    await waitFor(() => expect(thead()).toContain("排序"));
    expect(localStorage.getItem("tp.listCols.ui_suite")).toBeNull();
  });
});


// D1241：1024 展开时描述列此前被压到 38px（真浏览器实测），给柔性列一个 160 地板，
// 表宽改走 AdminTable 的 --tp-table-min（定宽 720 + 勾选 72 + 描述地板 160 = 952）。
describe("D1241 描述列地板（1024 展开不再把描述压成竖排）", () => {
  it("默认列集：表根写出 --tp-table-min: 952px（不靠 AdminTable 自动 ≥800 的保底）", async () => {
    mockBackend({ normal: [suiteRow("s1", { description: "这是一段会被压扁的描述" })], recycled: [] });
    const { container } = renderPage();
    await screen.findByTestId("ui-suite-row-name");
    const styles = [...container.querySelectorAll<HTMLElement>("[style]")]
      .map((n) => n.getAttribute("style") ?? "").join(" | ");
    expect(styles).toContain("--tp-table-min: 952px");
    // 描述列表头仍在（没被收列），且带 ellipsis 的列没写死 width（柔性列）
    expect(screen.getByText("描述")).toBeTruthy();
  });
});