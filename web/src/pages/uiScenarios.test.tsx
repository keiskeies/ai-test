// UI 场景页（P0-6 / D690 + 2026-12 场景实体升级）组件测试。手法逐字镜像 uiSuites.test.tsx：
// fetch 全 mock 到 client 的 fetch 层、useAuth.setState 注项目/权限。钉的是这套 API 形状里
// 最容易坏的三件，另加场景独有的几件：
// ① 回收站是**附加数组**：一次 GET 恒带 include_recycled=true，进/出回收站不换接口、
//    不丢正常行（切回来还是同一摞）；取数失败 ≠ 空（错误条 + error 空态，不画「还没有」）；
// ② 「没改动不发请求」：编辑弹窗一行没改点保存，PATCH 计数必须为 0；只改名只带 name；
//    改 steps 必带 steps_set=true（声明位不带就是「请求收了、没改」）；
// ③ 彻底删除逐字输名才放行；**场景没有陪葬**——回执没有 detached 计数，提示不许编一个数；
// ④ 步骤列画的是 step_count（命令序列长度），不是变量数；空序列在保存前被 validateCommands 拦；
// ⑤ 回收站「删除人/删除时间」两列只在回收站出现，删除人渲染 updated_by_name（人名），
//    查不到落「—」——绝不渲染 updated_by 那个 UUID；
// ⑥ 2026-12：步骤不再用 JSON 文本域——共用 StepListEditor（cmd-row 行/启停/批量），
//    场景级变量/模块/环境、复制、调试、批量移动、停止、导入 JSON 各有真请求可钉。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Modal, message } from "antd";
import { MemoryRouter } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import UiScenariosPage from "./uiScenarios";
import { useAuth } from "../auth/store";
import type { UiScenarioRow } from "../api/uiScenario";
import type { UiDebugResult } from "../ui/debugRows";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };
const READONLY_PROJECT = { ...PROJECT, my_role: "READONLY", my_perms: ["*:read", "-system:*"] };

/** 一条命令序列的最小合法形（validateCommands 只校验 id/type 结构：open 是页面级命令，
 *  不要求定位器；id 必须匹配 ID_RE，否则 bad_id）。 */
const ONE_STEP = [{ id: "u1", type: "open", input: "https://example.com" }];

function scenarioRow(id: string, over: Partial<UiScenarioRow> = {}): UiScenarioRow {
  return { id, project_id: "p1", module_id: null, name: "登录场景" + id, priority: "P2",
    enabled: true, steps: ONE_STEP, variables: null, environment_json: null, env_id: null,
    owner_id: null, project_public: true, status: "normal", step_count: 1, version: 3,
    last_run_at: null, last_run_status: null, updated_by: null, updated_by_name: null,
    created_at: null, updated_at: null, issues: [], ...over };
}

const DEBUG_RESULT: UiDebugResult = {
  run_id: "dbg-1", status: "passed", ok: true, passed: true, elapsed_ms: 12,
  error: null, env_name: null, vars: {}, commands: [], artifacts: [],
};

let posts: { url: string; body: Record<string, unknown> }[] = [];
let patches: { url: string; body: Record<string, unknown> }[] = [];
let listUrls: string[] = [];
let debugResp: UiDebugResult = DEBUG_RESULT;

/** 每次现拷响应体（D127 桩纪律：桩不许比真接口更好说话，共用对象会喂养无限回路）。 */
const deepResp = (json: unknown, status = 200) =>
  ({ ok: status < 400, status,
    json: async () => JSON.parse(JSON.stringify(json)) as unknown }) as unknown as Response;

function mockBackend(pages: {
  normal: UiScenarioRow[]; recycled: UiScenarioRow[]; listFail?: boolean;
  runResp?: unknown; runFail?: boolean; modules?: { value: string; label: string; id: string }[];
}) {
  posts = []; patches = []; listUrls = []; debugResp = DEBUG_RESULT;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.startsWith("/api/v1/ui-modules?") && method === "GET") {
      const mods = pages.modules ?? [];
      return deepResp({
        tree: mods.map((m) => ({
          id: m.id, parent_id: null, name: m.label, sort: 1, status: "normal",
          count: 0, element_count: 0, case_count: 0, children: [],
        })),
        recycled: [],
      });
    }
    if (url.startsWith("/api/v1/ui-elements?") && method === "GET") {
      return deepResp({ items: [], total: 0, next_cursor: null });
    }
    if (url.startsWith("/api/v1/envs?") && method === "GET") {
      return deepResp({ items: [], total: 0, next_cursor: null });
    }
    if (url.startsWith("/api/v1/projects/") && url.includes("/members")) {
      return deepResp({ items: [], total: 0, next_cursor: null });
    }
    if (url.startsWith("/api/v1/ui-scenarios?") && method === "GET") {
      listUrls.push(url);
      if (pages.listFail) return deepResp({ code: "boom", message: "演示 500" }, 500);
      return deepResp({ items: pages.normal, recycled: pages.recycled });
    }
    // GET 详情（打开编辑弹窗现拉一次，带 live issues）：?project_id= 且路径是单个 id。
    if (url.startsWith("/api/v1/ui-scenarios/") && method === "GET") {
      const id = url.split("/")[4];
      const row = [...pages.normal, ...pages.recycled].find((r) => r.id === id);
      return deepResp(row ?? scenarioRow(id));
    }
    if (method === "POST" && url === "/api/v1/ui-scenarios/batch-move") {
      const body = JSON.parse(String(init?.body ?? "{}")) as { scenario_ids?: string[] };
      posts.push({ url, body });
      return deepResp({ moved: body.scenario_ids?.length ?? 0 });
    }
    if (method === "POST" && url.startsWith("/api/v1/ui-scenarios")) {
      posts.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
      if (url.endsWith("/run")) {
        if (pages.runFail) return deepResp({ code: "executor_unavailable", message: "执行器现在不可用" }, 503);
        if (pages.runResp === undefined) {
          throw new Error("测试没摆 run 回执（桩不许替测试编答案）");
        }
        return deepResp(pages.runResp);
      }
      if (url.endsWith("/debug")) return deepResp(debugResp);
      if (url.endsWith("/copy")) return deepResp(scenarioRow("sc-copy"));
      if (url.endsWith("/purge")) return deepResp({ ok: true });
      if (url === "/api/v1/ui-scenarios") return deepResp(scenarioRow("sc-new"));
      return deepResp({ ok: true }); // delete / restore
    }
    if (method === "POST" && url.startsWith("/api/v1/runs/") && url.endsWith("/cancel")) {
      posts.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
      return deepResp({ ok: true, status: "running" });
    }
    if (method === "PATCH" && url.startsWith("/api/v1/ui-scenarios/")) {
      patches.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
      return deepResp(scenarioRow(url.split("/")[4] ?? ""));
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
}

function renderPage() {
  return render(<MemoryRouter><UiScenariosPage /></MemoryRouter>);
}

/** RowActions 的 ⋯ 菜单：点开第 index 行，直到 expectId 出现在屏上（有界轮询，不冻结进程）。 */
async function openRowMenu(index: number, expectId: string): Promise<void> {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    if (screen.queryByTestId(expectId)) return;
    const more = screen.queryAllByTestId("ui-scenario-row-actions-more");
    if (more.length > index) fireEvent.click(more[index] as HTMLElement);
    await new Promise((r) => setTimeout(r, 200));
  }
  const seen = screen.queryAllByTestId("ui-scenario-row-actions").length;
  throw new Error(`第 ${index} 行的 ⋯ 菜单里始终没有 ${expectId}（屏上有 ${seen} 组行操作）`);
}

/** antd Select 选项：点开下拉后点击匹配文字的 option（与全仓测试同款手法）。 */
async function pickOption(testId: string, text: string): Promise<void> {
  const host = screen.getByTestId(testId);
  const trigger = (host.querySelector(".ant-select-selector") ?? host) as HTMLElement;
  fireEvent.mouseDown(trigger);
  await waitFor(() => {
    const opts = Array.from(document.querySelectorAll<HTMLElement>(
      ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content"));
    expect(opts.some((o) => (o.textContent ?? "").includes(text))).toBe(true);
  });
  const opts = Array.from(document.querySelectorAll<HTMLElement>(
    ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content"));
  fireEvent.click(opts.find((o) => (o.textContent ?? "").includes(text)) as HTMLElement);
}

beforeEach(() => {
  cleanup();
  Modal.destroyAll();
  document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
  document.querySelectorAll(".ant-dropdown").forEach((n) => n.remove());
  document.querySelectorAll(".ant-message").forEach((n) => n.remove());
  document.querySelectorAll(".ant-select-dropdown").forEach((n) => n.remove());
  localStorage.clear();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

describe("取数与回收站换摞（口径①：附加数组，一次 GET）", () => {
  it("挂载只发一次 GET，且恒带 project_id 与 include_recycled=true", async () => {
    mockBackend({ normal: [scenarioRow("sc1")], recycled: [scenarioRow("sc9", { status: "recycled" })] });
    renderPage();
    await screen.findByTestId("ui-scenario-row-name");
    expect(listUrls.length).toBe(1);
    expect(listUrls[0]).toContain("project_id=p1");
    expect(listUrls[0]).toContain("include_recycled=true");
  });

  it("进/出回收站不换接口：还是那一条 GET，只换屏上那一摞；回收态收掉新建", async () => {
    mockBackend({ normal: [scenarioRow("sc1")], recycled: [scenarioRow("sc9", { status: "recycled" })] });
    renderPage();
    await screen.findByTestId("ui-scenario-row-name");
    expect(screen.getByText("登录场景sc1")).toBeTruthy();
    fireEvent.click(screen.getByTestId("ui-scenario-recycled"));
    await waitFor(() => expect(screen.getByText("登录场景sc9")).toBeTruthy());
    expect(screen.queryByText("登录场景sc1")).toBeNull();
    expect(screen.queryByTestId("ui-scenario-new")).toBeNull();
    expect(document.body.textContent).toContain("回收站共 1 个");
    fireEvent.click(screen.getByTestId("ui-scenario-recycled"));
    await waitFor(() => expect(screen.getByText("登录场景sc1")).toBeTruthy());
    expect(screen.getByTestId("ui-scenario-new")).toBeTruthy();
    expect(listUrls.length).toBe(3);
    for (const u of listUrls) {
      expect(u.startsWith("/api/v1/ui-scenarios?")).toBe(true);
      expect(u).toContain("include_recycled=true");
    }
  });

  it("取数失败 ≠ 空（口径①）：错误条复述后端原话 + error 空态，绝不画「还没有场景」", async () => {
    mockBackend({ normal: [], recycled: [], listFail: true });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("ui-scenario-load-error")).toBeTruthy());
    expect(screen.getByTestId("ui-scenario-load-error").textContent).toContain("演示 500");
    expect(document.body.textContent).toContain("场景列表没取到");
    expect(document.body.textContent).toContain("计数不作数（列表没取到）");
    expect(document.body.textContent).not.toContain("还没有场景");
    expect(document.body.textContent).not.toContain("未回收共 0 个");
  });

  it("回收站为空：first 变体不塞 CTA（新页按钮收掉、空态也不指路）", async () => {
    mockBackend({ normal: [scenarioRow("sc1")], recycled: [] });
    renderPage();
    await screen.findByTestId("ui-scenario-row-name");
    fireEvent.click(screen.getByTestId("ui-scenario-recycled"));
    await waitFor(() => expect(document.body.textContent).toContain("回收站是空的"));
    expect(screen.queryByTestId("ui-scenario-new")).toBeNull();
    expect(screen.queryByTestId("ui-scenario-new-empty")).toBeNull();
  });

  it("筛到空：filtered 变体给「清除筛选」把手；脚注报「筛出 0 个（未回收共 1 个）」两种口径", async () => {
    mockBackend({ normal: [scenarioRow("sc1")], recycled: [] });
    renderPage();
    await screen.findByTestId("ui-scenario-row-name");
    fireEvent.change(screen.getByTestId("ui-scenario-search"), { target: { value: "不存在的名字" } });
    await waitFor(() => expect(document.body.textContent).toContain("当前筛选下没有场景"));
    expect(document.body.textContent).toContain("筛出 0 个（未回收共 1 个）");
    fireEvent.click(screen.getByTestId("ui-scenario-empty-clear"));
    await waitFor(() => expect(screen.getByTestId("ui-scenario-row-name")).toBeTruthy());
  });
});

describe("新建/编辑（口径②：没改动连列表都不重拉，改 steps 走声明位）", () => {
  async function openEdit(index: number): Promise<void> {
    await waitFor(() => expect(screen.getAllByTestId("ui-scenario-edit").length).toBeGreaterThan(index));
    fireEvent.click(screen.getAllByTestId("ui-scenario-edit")[index] as HTMLElement);
    await screen.findByTestId("ui-scenario-form-ok");
    await screen.findByTestId("cmd-row");
  }

  it("步骤是结构化编辑器（StepListEditor），不再是 JSON 文本域", async () => {
    mockBackend({ normal: [scenarioRow("sc1")], recycled: [] });
    renderPage();
    await openEdit(0);
    expect(screen.queryByTestId("ui-scenario-form-steps")).toBeNull();
    expect(screen.getAllByTestId("cmd-row").length).toBe(1);
    expect(screen.getByTestId("ui-scenario-form-version").textContent).toContain("v3");
  });

  it("一行没改点保存：PATCH 计数为 0 且列表也不重拉——是根本不发，不是「发了但没改」", async () => {
    mockBackend({ normal: [scenarioRow("sc1")], recycled: [] });
    renderPage();
    await openEdit(0);
    expect(patches.length).toBe(0);
    fireEvent.click(screen.getByTestId("ui-scenario-form-ok"));
    expect(patches.length).toBe(0);
    await waitFor(() => expect(listUrls.length).toBe(1));
    expect(patches.length).toBe(0);
  });

  it("只改名：PATCH body 精确等于 {project_id, name}——优先级/启用/步骤都不许顺带", async () => {
    mockBackend({ normal: [scenarioRow("sc1", { priority: "P1" })], recycled: [] });
    renderPage();
    await openEdit(0);
    fireEvent.change(screen.getByTestId("ui-scenario-form-name"), { target: { value: "改过名的场景" } });
    fireEvent.click(screen.getByTestId("ui-scenario-form-ok"));
    await waitFor(() => expect(patches.length).toBe(1));
    expect(patches[0].url).toBe("/api/v1/ui-scenarios/sc1");
    expect(patches[0].body).toEqual({ project_id: "p1", name: "改过名的场景" });
  });

  it("改 steps：必带 steps + steps_set=true（声明位不带就是「请求收了、没改」）", async () => {
    mockBackend({ normal: [scenarioRow("sc1")], recycled: [] });
    renderPage();
    await openEdit(0);
    // 切第一行步骤启停（enabled=false）→ steps 数组真变了，触发 diff。
    fireEvent.click(screen.getByTestId("cmd-enabled-u1"));
    fireEvent.click(screen.getByTestId("ui-scenario-form-ok"));
    await waitFor(() => expect(patches.length).toBe(1));
    expect(patches[0].url).toBe("/api/v1/ui-scenarios/sc1");
    expect(patches[0].body.steps_set).toBe(true);
    expect(Array.isArray(patches[0].body.steps)).toBe(true);
    const list = patches[0].body.steps as Array<Record<string, unknown>>;
    expect(list.length).toBe(1);
    expect(list[0].enabled).toBe(false);
  });

  it("空 steps 本地拦下：validateCommands 报 empty_steps，不发 POST（后端是最终真相，本地先说人话）", async () => {
    mockBackend({ normal: [], recycled: [] });
    renderPage();
    fireEvent.click(await screen.findByTestId("ui-scenario-new-empty"));
    await screen.findByTestId("ui-scenario-form-ok");
    fireEvent.change(screen.getByTestId("ui-scenario-form-name"), { target: { value: "空场景" } });
    const warn = vi.spyOn(message, "warning").mockImplementation(() => ({}) as never);
    fireEvent.click(screen.getByTestId("ui-scenario-form-ok"));
    await waitFor(() => expect(warn.mock.calls.some((c) => String(c[0]).includes("命令序列"))).toBe(true));
    expect(posts.length).toBe(0);
    warn.mockRestore();
  });

  it("新建：POST /ui-scenarios 带 project_id + 一条结构化添加的合法 steps（默认 [] 会被 empty_steps 拦）", async () => {
    mockBackend({ normal: [], recycled: [] });
    renderPage();
    fireEvent.click(await screen.findByTestId("ui-scenario-new-empty"));
    await screen.findByTestId("ui-scenario-form-ok");
    fireEvent.change(screen.getByTestId("ui-scenario-form-name"), { target: { value: "新场景" } });
    await pickOption("cmd-add", "打开");
    await waitFor(() => expect(screen.getAllByTestId("cmd-row").length).toBe(1));
    fireEvent.click(screen.getByTestId("ui-scenario-form-ok"));
    await waitFor(() => expect(posts.some((p) => p.url === "/api/v1/ui-scenarios")).toBe(true));
    const body = posts.find((p) => p.url === "/api/v1/ui-scenarios")!.body;
    expect(body.project_id).toBe("p1");
    expect(body.name).toBe("新场景");
    expect(Array.isArray(body.steps)).toBe(true);
    expect((body.steps as unknown[]).length).toBe(1);
    expect(body.variables).toBeNull();
  });

  it("场景变量：新增一行合法键值 → PATCH 带 variables + variables_set=true", async () => {
    mockBackend({ normal: [scenarioRow("sc1")], recycled: [] });
    renderPage();
    await openEdit(0);
    fireEvent.click(screen.getByTestId("ui-scenario-var-add"));
    fireEvent.change(screen.getByTestId("ui-scenario-var-key-0"), { target: { value: "base_url" } });
    fireEvent.change(screen.getByTestId("ui-scenario-var-val-0"), { target: { value: "https://x.example" } });
    fireEvent.click(screen.getByTestId("ui-scenario-form-ok"));
    await waitFor(() => expect(patches.length).toBe(1));
    expect(patches[0].body.variables).toEqual({ base_url: "https://x.example" });
    expect(patches[0].body.variables_set).toBe(true);
  });

  it("场景变量键名不合法：本地警告并拦下，不发 PATCH", async () => {
    mockBackend({ normal: [scenarioRow("sc1")], recycled: [] });
    renderPage();
    await openEdit(0);
    fireEvent.click(screen.getByTestId("ui-scenario-var-add"));
    fireEvent.change(screen.getByTestId("ui-scenario-var-key-0"), { target: { value: "1bad" } });
    fireEvent.change(screen.getByTestId("ui-scenario-var-val-0"), { target: { value: "x" } });
    const warn = vi.spyOn(message, "warning").mockImplementation(() => ({}) as never);
    fireEvent.click(screen.getByTestId("ui-scenario-form-ok"));
    await waitFor(() => expect(warn.mock.calls.some((c) => String(c[0]).includes("不合法"))).toBe(true));
    expect(patches.length).toBe(0);
    warn.mockRestore();
  });

  it("场景模块：改选模块 → PATCH 带 module_id + module_set=true", async () => {
    mockBackend({ normal: [scenarioRow("sc1")], recycled: [],
      modules: [{ id: "m1", value: "m1", label: "登录模块" }] });
    renderPage();
    await openEdit(0);
    await waitFor(() => expect(screen.getByTestId("ui-scenario-form-module")).toBeTruthy());
    await pickOption("ui-scenario-form-module", "登录模块");
    fireEvent.click(screen.getByTestId("ui-scenario-form-ok"));
    await waitFor(() => expect(patches.length).toBe(1));
    expect(patches[0].body.module_id).toBe("m1");
    expect(patches[0].body.module_set).toBe(true);
  });
});

describe("回收 / 恢复 / 彻底删除（口径③：场景没有陪葬）", () => {
  it("放入回收站：POST /ui-scenarios/{id}/delete 带 project_id", async () => {
    mockBackend({ normal: [scenarioRow("sc1")], recycled: [] });
    renderPage();
    await screen.findByTestId("ui-scenario-row-name");
    await openRowMenu(0, "ui-scenario-delete");
    fireEvent.click(screen.getByTestId("ui-scenario-delete"));
    await waitFor(() => expect(posts.some((p) =>
      p.url === "/api/v1/ui-scenarios/sc1/delete" && p.body.project_id === "p1")).toBe(true));
  });

  it("正常行不给恢复/彻底删除（行身份按 r.status 逐行判，回收动作绝不落到正常行）", async () => {
    mockBackend({ normal: [scenarioRow("sc1")], recycled: [scenarioRow("sc9", { status: "recycled" })] });
    renderPage();
    await screen.findByTestId("ui-scenario-row-name");
    await openRowMenu(0, "ui-scenario-delete");
    expect(screen.queryByTestId("ui-scenario-restore")).toBeNull();
    expect(screen.queryByTestId("ui-scenario-purge")).toBeNull();
  });

  it("恢复走 update 位：回收行只给恢复/彻底删除，恢复 POST /ui-scenarios/{id}/restore 带 project_id", async () => {
    mockBackend({ normal: [scenarioRow("sc1")], recycled: [scenarioRow("sc9", { name: "回收中的场景", status: "recycled" })] });
    renderPage();
    fireEvent.click(await screen.findByTestId("ui-scenario-recycled"));
    await waitFor(() => expect(screen.getByText("回收中的场景")).toBeTruthy());
    await screen.findByTestId("ui-scenario-restore");
    expect(screen.queryByTestId("ui-scenario-edit")).toBeNull();
    expect(screen.queryByTestId("ui-scenario-delete")).toBeNull();
    fireEvent.click(screen.getByTestId("ui-scenario-restore"));
    await waitFor(() => expect(posts.some((p) =>
      p.url === "/api/v1/ui-scenarios/sc9/restore" && p.body.project_id === "p1")).toBe(true));
  });

  it("彻底删除（口径③）：逐字输名才放行；提示**不编 detached 计数**（场景没有陪葬动作）", async () => {
    mockBackend({ normal: [], recycled: [scenarioRow("sc9", { name: "旧场景", status: "recycled" })] });
    renderPage();
    fireEvent.click(await screen.findByTestId("ui-scenario-recycled"));
    // 回收行两枚常驻圆形图标（恢复/彻底删除），没有 ⋯ 菜单
    await screen.findByTestId("ui-scenario-purge");
    expect(document.querySelector('[data-testid="ui-scenario-row-actions-more"]')).toBeNull();
    fireEvent.click(screen.getByTestId("ui-scenario-purge"));
    await screen.findByTestId("ui-scenario-purge-ok");
    const ok = () => screen.getByTestId("ui-scenario-purge-ok") as HTMLButtonElement;
    expect(ok().disabled).toBe(true);
    // 前缀不算数：后端 confirm_name 逐字相等，前端放行必须同尺
    fireEvent.change(screen.getByTestId("ui-scenario-purge-name"), { target: { value: "旧场" } });
    expect(ok().disabled).toBe(true);
    fireEvent.change(screen.getByTestId("ui-scenario-purge-name"), { target: { value: "旧场景" } });
    await waitFor(() => expect(ok().disabled).toBe(false));
    const spy = vi.spyOn(message, "success").mockImplementation(() => ({}) as never);
    fireEvent.click(ok());
    await waitFor(() => expect(posts.some((p) =>
      p.url === "/api/v1/ui-scenarios/sc9/purge"
      && p.body.project_id === "p1" && p.body.confirm_name === "旧场景")).toBe(true));
    // 场景没有陪葬：提示只说「已彻底删除」，绝不冒出一个「N 条…回到未编组」的假数
    await waitFor(() => expect(spy.mock.calls.some((c) => String(c[0]).includes("已彻底删除"))).toBe(true));
    expect(spy.mock.calls.some((c) => String(c[0]).includes("回到未编组"))).toBe(false);
    spy.mockRestore();
  });

  it("回收站视图：删除人画人名（不是 user id），删除时间走 Asia/Shanghai 换算", async () => {
    mockBackend({ normal: [], recycled: [scenarioRow("sc9", {
      status: "recycled", updated_by: "u2", updated_by_name: "王小回收",
      updated_at: "2026-11-01T02:34:56+00:00",
    })] });
    renderPage();
    fireEvent.click(await screen.findByTestId("ui-scenario-recycled"));
    await waitFor(() =>
      expect(screen.getByTestId("ui-scenario-recycled-by").textContent).toContain("王小回收"));
    // 02:34:56 UTC + 8h = 10:34 上海——谁退回 slice 就露出 UTC 钟点 02:34
    await waitFor(() =>
      expect(screen.getByTestId("ui-scenario-recycled-at").textContent).toContain("2026-11-01 10:34"));
    expect(screen.queryByText("更新时间")).toBeNull();
  });

  it("删除人查不到 → 「—」，绝不把 updated_by 那个 UUID 冒充人名", async () => {
    mockBackend({ normal: [], recycled: [scenarioRow("sc9", {
      status: "recycled", updated_by: "7f0c1a9e-2b3d-4e5f-8a1b-2c3d4e5f6a7b", updated_by_name: null,
    })] });
    renderPage();
    fireEvent.click(await screen.findByTestId("ui-scenario-recycled"));
    await waitFor(() =>
      expect(screen.getByTestId("ui-scenario-recycled-by").textContent).toBe("—"));
    expect(document.body.textContent).not.toContain("7f0c1a9e");
  });

  it("正常列表不许出现删除人/删除时间两列（同字段在正常行上是最后编辑人，标成删除人即说谎）", async () => {
    mockBackend({ normal: [scenarioRow("sc1", {
      updated_by: "u2", updated_by_name: "最后编辑的老李",
      updated_at: "2026-11-01T02:34:56+00:00",
    })], recycled: [] });
    renderPage();
    await screen.findByTestId("ui-scenario-row-name");
    expect(screen.queryByTestId("ui-scenario-recycled-by")).toBeNull();
    expect(screen.queryByTestId("ui-scenario-recycled-at")).toBeNull();
    expect(screen.queryByText("删除人")).toBeNull();
    expect(screen.queryByText("删除时间")).toBeNull();
  });

  it("READONLY：新建/编辑/回收/恢复/彻底删除全部不在 DOM；只读行入口（查看引用/附件）照常", async () => {
    useAuth.setState({ project: READONLY_PROJECT });
    mockBackend({ normal: [scenarioRow("sc1")], recycled: [scenarioRow("sc9", { status: "recycled" })] });
    renderPage();
    await screen.findByTestId("ui-scenario-row-name");
    expect(screen.queryByTestId("ui-scenario-new")).toBeNull();
    expect(screen.queryByTestId("ui-scenario-edit")).toBeNull();
    expect(screen.queryByTestId("ui-scenario-delete")).toBeNull();
    expect(screen.queryByTestId("ui-scenario-new-empty")).toBeNull();
    fireEvent.click(screen.getByTestId("ui-scenario-recycled"));
    await waitFor(() => expect(screen.getByText("登录场景sc9")).toBeTruthy());
    expect(screen.queryByTestId("ui-scenario-restore")).toBeNull();
    expect(screen.queryByTestId("ui-scenario-purge")).toBeNull();
    expect(document.body.textContent).toContain("回收站共 1 个");
  });
});

describe("执行（单实体一条 run，口径与批量套件不同：没有 failed[]）", () => {
  it("执行走 confirm 弹窗，入队 POST /ui-scenarios/{id}/run 带 project_id + scenario_id", async () => {
    mockBackend({ normal: [scenarioRow("sc1")], recycled: [], runResp: { run_id: "run-abc123", status: "queued" } });
    renderPage();
    await screen.findByTestId("ui-scenario-row-name");
    await openRowMenu(0, "ui-scenario-row-run-sc1");
    fireEvent.click(screen.getByTestId("ui-scenario-row-run-sc1"));
    // confirm 弹窗的「入队执行」是真把手，点它才发 run
    const okBtn = await screen.findByText("入队执行");
    fireEvent.click(okBtn as HTMLElement);
    await waitFor(() => expect(posts.some((p) =>
      p.url === "/api/v1/ui-scenarios/sc1/run"
      && p.body.project_id === "p1" && p.body.scenario_id === "sc1")).toBe(true));
  });

  it("入队后行内出现「停止」：POST /runs/{run_id}/cancel 只带 project_id（run_id 在路径上）", async () => {
    mockBackend({ normal: [scenarioRow("sc1")], recycled: [], runResp: { run_id: "run-abc123", status: "queued" } });
    renderPage();
    await screen.findByTestId("ui-scenario-row-name");
    await openRowMenu(0, "ui-scenario-row-run-sc1");
    fireEvent.click(screen.getByTestId("ui-scenario-row-run-sc1"));
    fireEvent.click((await screen.findByText("入队执行")) as HTMLElement);
    await waitFor(() => expect(posts.some((p) => p.url.endsWith("/run"))).toBe(true));
    await openRowMenu(0, "ui-scenario-row-stop-sc1");
    fireEvent.click(screen.getByTestId("ui-scenario-row-stop-sc1"));
    await waitFor(() => expect(posts.some((p) =>
      p.url === "/api/v1/runs/run-abc123/cancel"
      && p.body.project_id === "p1" && p.body.run_id === undefined)).toBe(true));
  });
});

describe("2026-12 场景实体升级（复制 / 调试 / 批量移动 / 导入 JSON）", () => {
  it("复制：默认名「源名 - 副本」，POST /ui-scenarios/{id}/copy 带 project_id + name（不带 module_set = 跟随源）", async () => {
    mockBackend({ normal: [scenarioRow("sc1")], recycled: [] });
    renderPage();
    await screen.findByTestId("ui-scenario-row-name");
    await openRowMenu(0, "ui-scenario-row-copy-sc1");
    fireEvent.click(screen.getByTestId("ui-scenario-row-copy-sc1"));
    const nameInput = await screen.findByTestId("ui-scenario-copy-name") as HTMLInputElement;
    expect(nameInput.value).toBe("登录场景sc1 - 副本");
    fireEvent.click(screen.getByTestId("ui-scenario-copy-ok"));
    await waitFor(() => expect(posts.some((p) => p.url === "/api/v1/ui-scenarios/sc1/copy")).toBe(true));
    const body = posts.find((p) => p.url === "/api/v1/ui-scenarios/sc1/copy")!.body;
    expect(body.project_id).toBe("p1");
    expect(body.name).toBe("登录场景sc1 - 副本");
    expect(body.module_set).toBeUndefined();
  });

  it("调试：POST /ui-scenarios/{id}/debug 带 project_id + scenario_id，结果面板打开", async () => {
    mockBackend({ normal: [scenarioRow("sc1")], recycled: [] });
    renderPage();
    await screen.findByTestId("ui-scenario-row-name");
    await openRowMenu(0, "ui-scenario-row-debug-sc1");
    fireEvent.click(screen.getByTestId("ui-scenario-row-debug-sc1"));
    await waitFor(() => expect(posts.some((p) =>
      p.url === "/api/v1/ui-scenarios/sc1/debug"
      && p.body.project_id === "p1" && p.body.scenario_id === "sc1")).toBe(true));
    expect(await screen.findByTestId("ui-debug-panel")).toBeTruthy();
  });

  it("批量移动到模块：POST /ui-scenarios/batch-move 带 scenario_ids 与 module_id（未分类 = null）", async () => {
    mockBackend({ normal: [scenarioRow("sc1"), scenarioRow("sc2")], recycled: [] });
    renderPage();
    await screen.findAllByTestId("ui-scenario-row-name");
    const boxes = Array.from(document.querySelectorAll<HTMLInputElement>(
      '.ant-table-tbody tr.ant-table-row input[type="checkbox"]'));
    fireEvent.click(boxes[0] as HTMLElement);
    await waitFor(() => expect(screen.getAllByTestId("batch-menu-trigger").length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByTestId("batch-menu-trigger")[0] as HTMLElement);
    await screen.findByTestId("ui-scenario-batch-bar");
    fireEvent.click(await screen.findByTestId("ui-scenario-batch-move"));
    await screen.findByTestId("ui-scenario-move-modal");
    fireEvent.click(screen.getByTestId("ui-scenario-move-ok"));
    await waitFor(() => expect(posts.some((p) => p.url === "/api/v1/ui-scenarios/batch-move")).toBe(true));
    const body = posts.find((p) => p.url === "/api/v1/ui-scenarios/batch-move")!.body;
    expect(body.scenario_ids).toEqual(["sc1"]);
    expect(body.module_id).toBeNull();
    expect(body.project_id).toBe("p1");
  });

  it("导入 JSON：选文件后预填新建表单，保存走既有 POST /ui-scenarios", async () => {
    mockBackend({ normal: [], recycled: [] });
    renderPage();
    await screen.findByTestId("ui-scenario-new");
    const input = screen.getByTestId("ui-scenario-import-input") as HTMLInputElement;
    const file = new File([JSON.stringify({
      name: "导入场景", priority: "P1", enabled: true,
      steps: [{ id: "u1", type: "open", input: "https://imported.example" }],
      variables: { host: "imported.example" },
    })], "scenario.json", { type: "application/json" });
    Object.defineProperty(file, "text", { value: async () => JSON.stringify({
      name: "导入场景", priority: "P1", enabled: true,
      steps: [{ id: "u1", type: "open", input: "https://imported.example" }],
      variables: { host: "imported.example" },
    }) });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    fireEvent.change(input);
    await screen.findByTestId("ui-scenario-form-ok");
    expect((screen.getByTestId("ui-scenario-form-name") as HTMLInputElement).value).toBe("导入场景");
    expect(screen.getAllByTestId("cmd-row").length).toBe(1);
    expect((screen.getByTestId("ui-scenario-var-key-0") as HTMLInputElement).value).toBe("host");
    fireEvent.click(screen.getByTestId("ui-scenario-form-ok"));
    await waitFor(() => expect(posts.some((p) => p.url === "/api/v1/ui-scenarios")).toBe(true));
    const body = posts.find((p) => p.url === "/api/v1/ui-scenarios")!.body;
    expect(body.name).toBe("导入场景");
    expect(body.priority).toBe("P1");
    expect(body.variables).toEqual({ host: "imported.example" });
  });
});

describe("D716：UI 自动化视图切换与列集对齐（AUDIT-DOM.md UI 自动化段）", () => {
  it("顶部有 场景 / 用例 / 套件 三个整页链接，当前「场景」标 aria-current=page", async () => {
    mockBackend({ normal: [scenarioRow("sc1")], recycled: [] });
    renderPage();
    await screen.findByTestId("ui-scenario-row-name");
    const tabs = screen.getByTestId("ui-automation-tabs");
    expect(tabs).toBeTruthy();
    expect(screen.getByTestId("ui-automation-tab-scenario").getAttribute("href")).toBe("/ui/scenarios");
    expect(screen.getByTestId("ui-automation-tab-case").getAttribute("href")).toBe("/ui/cases");
    expect(screen.getByTestId("ui-automation-tab-suite").getAttribute("href")).toBe("/ui/suites");
    expect(screen.getByTestId("ui-automation-tab-scenario").getAttribute("aria-current")).toBe("page");
    expect(screen.getByTestId("ui-automation-tab-case").getAttribute("aria-current")).toBeNull();
    expect(screen.getByTestId("ui-automation-tab-suite").getAttribute("aria-current")).toBeNull();
  });

  it("「创建指令」只在有新建权限时出现；点开是说明窗，不发任何请求", async () => {
    mockBackend({ normal: [scenarioRow("sc1")], recycled: [] });
    renderPage();
    await screen.findByTestId("ui-scenario-row-name");
    expect(screen.getByTestId("ui-scenario-new").textContent).toContain("创建场景");
    fireEvent.click(screen.getByTestId("ui-scenario-create-command"));
    await screen.findByTestId("ui-scenario-command-modal");
    expect(posts.length).toBe(0);
    expect(screen.getByTestId("ui-scenario-command-modal").textContent).toContain("没有独立的「指令」库");
    fireEvent.click(screen.getByTestId("ui-scenario-command-close"));
  });

  it("READONLY：创建指令 / 创建场景都不渲染（无权限不渲染，不是置灰）", async () => {
    useAuth.setState({ project: READONLY_PROJECT });
    mockBackend({ normal: [scenarioRow("sc1")], recycled: [] });
    renderPage();
    await screen.findByTestId("ui-scenario-row-name");
    expect(screen.queryByTestId("ui-scenario-create-command")).toBeNull();
    expect(screen.queryByTestId("ui-scenario-new")).toBeNull();
  });

  it("D1084 列集向 MS 靠拢：首屏含 MS 第 1 列 ID（+ 场景名称/用例等级/状态/步骤数/执行结果/操作），新列默认收起", async () => {
    mockBackend({ normal: [scenarioRow("sc1")], recycled: [] });
    renderPage();
    await screen.findByTestId("ui-scenario-row-name");
    // D1084：MS 首屏第 2 列是 ID；宽档默认 6 个数据列 + 勾选 + 操作 = 8 格（≤8 硬尺）。
    expect(screen.getByText("ID")).toBeTruthy();
    expect(screen.getByTestId("ui-scenario-id-sc1").textContent).toBe("sc1");
    expect(screen.getByText("场景名称")).toBeTruthy();
    expect(screen.getByText("用例等级")).toBeTruthy();
    expect(screen.getByText("状态")).toBeTruthy();
    expect(screen.getByText("步骤数")).toBeTruthy();
    expect(screen.getByText("执行结果")).toBeTruthy();
    for (const hidden of ["创建人", "责任人", "运行环境", "最后更新时间", "通过率", "创建时间", "定时任务"]) {
      expect(screen.queryByText(hidden), hidden + " 默认不该在首屏").toBeNull();
    }
  });
});
