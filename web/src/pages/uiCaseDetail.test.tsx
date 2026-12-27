// UI 用例详情页的角色门控测试（一期 DoD 第 3 条 UI 面补洞）。
// 门在 uiCaseDetail.tsx:39-40（ui:case:update / ui:case:debug）与 :208（env:config:* 透传）：
// 文件头 :13 写明口径「无 ui:case:update → 保存/调试/新建/行操作一个都不渲染（隐藏不是禁用）」。
// 三条钉：READONLY 下 [保存]/[调试]/[+ 添加命令] 都不在 DOM、名称框 disabled；
// PROJECT_ADMIN 下都在；换显式 my_perms（update 有 debug 无）只让保存回来——跟位走不跟 role 走。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { message } from "antd";
import { MemoryRouter, Route, Routes, RouterProvider, createMemoryRouter, useLocation }
  from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import UiCaseDetailPage from "./uiCaseDetail";
import { resetShellTabs, tabHasUnsaved } from "../layout/shellTabsStore";
import { useAuth } from "../auth/store";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

const READONLY_PROJECT = { ...PROJECT, my_role: "READONLY", my_perms: ["*:read", "-system:*"] };

const CASE = {
  id: "c1", project_id: "p1", module_id: null, name: "登录用例", priority: "P1",
  enabled: true, steps: [{ id: "u1", type: "open", input: "https://a.example.com" }],
  env_id: null, owner_id: null, project_public: true, status: "normal",
  step_count: 1, last_run_at: null, last_run_status: null, updated_by: null,
  created_at: null, updated_at: null, issues: [],
};

// D305：模块候选（缩进下拉来自这棵树）
const MODULES = [{
  id: "m1", parent_id: null, name: "登录模块", sort: 0, status: "normal", count: 0,
  children: [{ id: "m2", parent_id: "m1", name: "子模块A", sort: 0, status: "normal", count: 0, children: [] }],
}];

function mockBackend(opts: { envs?: Array<Record<string, unknown>>; caseStatus?: number;
  caseOver?: Record<string, unknown>;
  suites?: Array<{ id: string; name: string; recycled?: boolean }>;
  refs?: { items: Array<{ scenario_id: string; scenario_name: string; step_keys: string[] }>;
           details_hidden: boolean };
  refsFail?: boolean; runStatus?: number } = {}) {
  const envs = opts.envs ?? [{ id: "e1", project_id: "p1", name: "测试环境", position: 0,
    config: null }];
  // G04：套件候选（面板自拉 GET /ui-suites）。默认两枚正常套件；recycled:true 进回收摞。
  const suites = opts.suites ?? [{ id: "s1", name: "冒烟集" }, { id: "s2", name: "回归集" }];
  const state = { patched: [] as Record<string, unknown>[],
    // P0-5：执行入队的 POST 记账（body 与次数都要能断言）；seq 记 PATCH/POST-run 的全局
    // 先后——「先保存再入队」必须是这个顺序，只断言两者都存在证明不了顺序。
    runs: [] as Record<string, unknown>[], seq: [] as string[] };
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const resp = (json: unknown, status = 200) =>
      ({ ok: status < 400, status, json: async () => json }) as unknown as Response;
    if (url.startsWith("/api/v1/ui-cases/c1?") && method === "GET") {
      if (opts.caseStatus) {
        const s = opts.caseStatus;
        return resp({ code: s === 404 ? "not_found" : "boom", message: "演示 " + s,
          details: s === 403 ? { perm: "ui:case:read", project_id: "p1" } : null }, s);
      }
      return resp({ ...CASE, ...(opts.caseOver ?? {}) });
    }
    if (url.includes("/ui-case-references") && method === "GET") {
      if (opts.refsFail) return resp({ code: "boom", message: "引用清单拉挂" }, 500);
      const r = opts.refs ?? {
        items: [{ scenario_id: "s1", scenario_name: "登录混合场景", step_keys: ["u3", "u5"] }],
        details_hidden: false };
      return resp(r);
    }
    // P0-5：执行入队端点（POST /ui-cases/c1/run）——回执形状与后端 UiRunEnqueueOut 一致。
    if (url === "/api/v1/ui-cases/c1/run" && method === "POST") {
      state.seq.push("run");
      state.runs.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (opts.runStatus) return resp({ code: "unavailable", message: "执行队列不可达" }, opts.runStatus);
      return resp({ run_id: "r9", status: "queued" });
    }
    if (url === "/api/v1/ui-cases/c1" && method === "PATCH") {
      state.seq.push("patch");
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      state.patched.push(body);
      const over = opts.caseOver ?? {};
      // G04：场景四字段的回显按**声明位**取值（browser_set/variables_set/suite_set
      // 在 body 里才写，缺省 = 不改）——与后端 case_services.py 同一套语义。
      // 主保存的 body 不带这些位，走 over 原样回显；面板的 body 只带改过的位。
      const has = (k: string) => Object.prototype.hasOwnProperty.call(body, k);
      const backSuiteId = has("suite_set") ? (body.suite_id ?? null) : (over.suite_id ?? null);
      const backSuite = backSuiteId ? suites.find((s) => s.id === backSuiteId) : null;
      // 像后端一样回显库里改后的值（priority/env_id/steps 都取 body）：
      // 保存后 dirty 收回走的就是这份回包（:142 用它重建 savedJson）
      return resp({ ...CASE, priority: body.priority, env_id: body.env_id ?? null,
        steps: body.steps ?? CASE.steps,
        // D308：启停同样像后端一样回显（不回显的话保存后基线里 enabled 是 undefined，
        // 页面会永远挂着「未保存修改」——一个假 dirty）
        enabled: body.enabled ?? CASE.enabled,
        // D302：可见性像后端一样回显（前端保存后拿回包重建基线，不然会一直挂着脏）
        project_public: body.project_public ?? CASE.project_public,
        // G04 场景字段回显（null 与 {} 两态分开走，不许 ?? 把 {} 吞成默认值）
        browser: has("browser_set") ? (body.browser ?? null) : (over.browser ?? null),
        performance_mode: has("performance_mode")
          ? body.performance_mode : (over.performance_mode ?? false),
        variables: has("variables_set")
          ? (body.variables === undefined ? null : body.variables)
          : (over.variables ?? null),
        suite_id: backSuiteId,
        suite_name: backSuite ? backSuite.name : null });
    }
    // G04：套件候选（uiSuiteApi.list → GET /ui-suites?project_id=p1&include_recycled=true）
    if (url.startsWith("/api/v1/ui-suites?") && method === "GET") {
      const all = suites
        .map((s) => ({ id: s.id, project_id: "p1", name: s.name, description: null,
          sort: 0, status: s.recycled ? "recycled" : "normal", case_count: 0 }));
      return resp({ items: all.filter((s) => s.status === "normal"),
        recycled: all.filter((s) => s.status === "recycled") });
    }
    if (url.includes("/ui-elements?") && method === "GET") {
      return resp({ items: [], next_cursor: null });
    }
    // D305：所属模块候选（详情页打开就拉一次正常树）
    if (url.includes("/ui-modules?") && method === "GET") {
      return resp({ tree: MODULES, recycled: [] });
    }
    if (url.includes("/envs?") && method === "GET") {
      return resp({ items: envs, next_cursor: null });
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
  return state;
}

function renderPage(entry = "/ui/cases/c1") {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/ui/cases/:id" element={<UiCaseDetailPage />} />
        {/* P0-5：执行入队跳 /runs?run=<id>（runs.tsx 的 runTarget 深链靠它认行）——
            落点把 search 原样摊出来，钉「run_id 真带在查询串上」，与 adbCaseDetail 同法。 */}
        <Route path="/runs" element={<RunsLand />} />
      </Routes>
    </MemoryRouter>,
  );
}

// D1240：data router（createMemoryRouter）导航时 new Request(url, {signal}) 会撞
// undici 的 AbortSignal instanceof 校验；路由表零 loader，换成不校验 signal 的桩即可
// （同 functionalCaseDetail.test.tsx:29-34 的先例）。
class ShimRequest { url: string; constructor(url: string) { this.url = url; } }
vi.stubGlobal("Request", ShimRequest);

function RunsLand() {
  const loc = useLocation();
  return <div data-testid="landed-runs" data-search={loc.search} />;
}

beforeEach(() => {
  cleanup();
  resetShellTabs();
  localStorage.clear();
  // antd message 是树外 portal，cleanup 收不到；残留 toast 会污染「屏上不许出现 X」的负断言。
  message.destroy();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});
afterEach(() => { resetShellTabs(); });

describe("uiCaseDetail 权限门（update/debug 隐藏不是禁用）", () => {
  it("READONLY：保存/调试/执行/添加命令都不在 DOM，名称框 disabled，环境成只读文案", async () => {
    useAuth.setState({ project: READONLY_PROJECT });
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("case-name")).not.toBeNull());
    expect(screen.queryByTestId("ui-case-save")).toBeNull();
    expect(screen.queryByTestId("ui-case-debug")).toBeNull();
    // P0-5：执行位（ui:case:run）不在 `*:read` 后缀通配的射程里——无权限不渲染，不是禁用。
    expect(screen.queryByTestId("ui-case-run")).toBeNull();
    expect(screen.queryByTestId("cmd-add")).toBeNull();
    expect((screen.getByTestId("case-name") as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText("环境只读")).not.toBeNull();
  });

  it("PROJECT_ADMIN：保存/调试/执行/添加命令都在，名称框可用", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("ui-case-save")).not.toBeNull());
    expect(screen.getByTestId("ui-case-debug")).not.toBeNull();
    expect(screen.getByTestId("ui-case-run")).not.toBeNull();
    expect(screen.getByTestId("cmd-add")).not.toBeNull();
    expect((screen.getByTestId("case-name") as HTMLInputElement).disabled).toBe(false);
  });

  it("换显式 my_perms（ui:case:update 有、debug 无）：保存回来、调试仍不在——跟位走不跟 role 走", async () => {
    useAuth.setState({ project: { ...PROJECT, my_role: "READONLY",
      my_perms: ["ui:case:read", "ui:case:update", "-system:*"] } });
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("ui-case-save")).not.toBeNull());
    expect(screen.queryByTestId("ui-case-debug")).toBeNull();
    // P0-5 的跟位腿：这组 perms 有 update 没 run —— 执行钮必须仍不在；
    // 补上 ui:case:run 后它回来（下一条）。
    expect(screen.queryByTestId("ui-case-run")).toBeNull();
    fireEvent.change(screen.getByTestId("case-name"), { target: { value: "登录用例改" } });
    expect((screen.getByTestId("case-name") as HTMLInputElement).value).toBe("登录用例改");
  });

  it("P0-5 跟位补腿：只补 ui:case:run（无 update/debug）→ 执行在、保存与调试仍不在", async () => {
    useAuth.setState({ project: { ...PROJECT, my_role: "READONLY",
      my_perms: ["ui:case:read", "ui:case:run", "-system:*"] } });
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("ui-case-run")).not.toBeNull());
    expect(screen.queryByTestId("ui-case-save")).toBeNull();
    expect(screen.queryByTestId("ui-case-debug")).toBeNull();
  });

  it("详情失败分三类：403 走权限空页、404 说「已被回收或从未存在」、500 只说没取到", async () => {
    // 旧实现把三种并成一句「不存在、已被回收，或没有读取权限」，而 403 根本走不到那句
    // （上面 :187 的 forbidden 分支先早退）——等于每次 5xx 都替用户喊一遍「你没权限」。
    mockBackend({ caseStatus: 500 });
    renderPage();
    const fail = await screen.findByTestId("ui-case-detail-failed");
    expect(fail.textContent).toContain("这条用例没取到（后端没回「不存在」，也还没到没权限那步）");
    expect(screen.queryByTestId("ui-case-detail-missing")).toBeNull();
    cleanup();
    mockBackend({ caseStatus: 404 });
    renderPage();
    expect((await screen.findByTestId("ui-case-detail-missing")).textContent)
      .toContain("这条 UI 用例不存在，可能已被删除。");
    expect(screen.queryByTestId("ui-case-detail-failed")).toBeNull();
    cleanup();
    mockBackend({ caseStatus: 403 });
    renderPage();
    expect(await screen.findByTestId("perm-empty")).not.toBeNull();
    expect(screen.queryByTestId("ui-case-detail-missing")).toBeNull();
    expect(screen.queryByTestId("ui-case-detail-failed")).toBeNull();
  });
});

// ── 第二十轮：ui-case-meta / case-priority 把手行为补测（审计轴③）──────────────
// meta 行钉「这一排是什么」：容器形状（Space/wrap/8px 间距/10px 底距）、三件控件的
// 在场与源码序、无 update 权时整排禁编辑而不是摘控件。priority 钉受控回环与 PATCH body。
describe("ui-case-meta / case-priority 把手行为", () => {
  function clickOption(label: string): void {
    const dds = document.querySelectorAll(".ant-select-dropdown:not(.ant-select-dropdown-hidden)");
    const dd = dds[dds.length - 1] as HTMLElement;
    const el = Array.from(dd.querySelectorAll(".ant-select-item-option-content"))
      .find((n) => n.textContent === label) as HTMLElement;
    fireEvent.click(el);
  }

  it("case-priority：库里 P1 画 P1（不是 P2 兜底）；改 P0 → PATCH body.priority=P0；保存成功钮文案收回", async () => {
    // 杀什么：:204 摘 value={priority}（受控失联）→ 选择框回落 useState 初值 P2，首断言红；
    // 摘 onChange={setPriority} → 点 P0 后选中值不动，waitFor P0 超时红；
    // :139 body 的 priority 换成写死 → PATCH body 断言红。
    const state = mockBackend();
    renderPage();
    await waitFor(() => expect(
      (screen.getByTestId("case-name") as HTMLInputElement).value).toBe("登录用例"));
    const sel = screen.getByTestId("case-priority");
    expect(sel.tagName).toBe("DIV"); // testid 挂在 rc-select 根（与 adb 侧同款把手）
    // :204 的内联宽逐字钉在这枚节点自己的 style 上（style={{ width: 96 }}）
    expect(sel.style.width).toBe("96px");
    // value={priority} ← :80 setPriority(c.priority)：fixture 是 P1；P2 是 :48 的 useState
    // 兜底值——若回填链断了画的就是 P2。P0/P3 此刻只在收起的下拉里，textContent 判据成立。
    expect(sel.textContent).toContain("P1");
    expect(sel.textContent).not.toContain("P2");
    // 点开：:32 PRIO_OPTIONS 四档原样出，顺序即选项序
    fireEvent.mouseDown(sel.querySelector(".ant-select-selector")!);
    const optionTexts = () => Array.from(document.querySelectorAll(
      ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option"))
      .map((n) => n.textContent);
    await waitFor(() => expect(optionTexts()).toEqual(["P0", "P1", "P2", "P3"]));
    clickOption("P0");
    // 选中回填 = onChange={setPriority} 写进受控 value（不是「点了个寂寞」）
    await waitFor(() => expect(sel.textContent).toContain("P0"));
    // 改档即脏（dirty :64-67 把 priority 算进去了）：保存钮文案跟手
    expect(screen.getByTestId("ui-case-save").textContent).toContain("有未保存修改");
    fireEvent.click(screen.getByTestId("ui-case-save"));
    await waitFor(() => expect(state.patched.length).toBe(1));
    // :138-141 PATCH /ui-cases/c1 的 body：priority 是改后的 P0，其余字段没被带歪
    expect(state.patched[0]).toMatchObject({
      project_id: "p1", name: "登录用例", priority: "P0", steps_set: true, env_set: true,
    });
    // 双侧之「保存成功后收回」：回包 priority=P0 写回 savedJson（:142）→ dirty 归 false，
    // 文案从「保存（有未保存修改）」收回「保存」——改档/保存两条腿各钉一侧
    await waitFor(() =>
      expect(screen.getByTestId("ui-case-save").textContent).not.toContain("有未保存修改"));
  });

  it("ui-case-meta：名字→优先级→环境三件按源码序同排（Space/wrap/8px 间距/10px 底距）；无 update 权整排禁编辑不是摘控件", async () => {
    // 杀什么：:201 摘 wrap → flexWrap 断言红；size={8} 改成别的数 → rowGap 红；
    // 摘 marginBottom:8 → 底距红；把 EnvSelect 挪出 Space → 源码序红；
    // :206 的 canUpdate 三元换成恒真 → 环境成可编辑下拉（「环境只读」缺席）红。
    mockBackend();
    const { unmount } = renderPage();
    const meta = await waitFor(() => {
      const n = screen.getByTestId("ui-case-meta");
      expect(n.querySelector('[data-testid="case-name"]')).not.toBeNull();
      return n;
    });
    expect(document.querySelectorAll('[data-testid="ui-case-meta"]')).toHaveLength(1);
    expect(meta.tagName).toBe("DIV");
    expect(meta.className).toContain("ant-space");
    // :201 的容器属性：wrap→内联 flexWrap:wrap；size={8}→行列 gap 都是 8px；marginBottom:8
    expect(meta.style.flexWrap).toBe("wrap");
    expect(meta.style.columnGap).toBe("8px");
    expect(meta.style.rowGap).toBe("8px");
    expect(meta.style.marginBottom).toBe("8px");
    // 三件按源码序 name(:202)→priority(:204)→env(:207)，且都在这一排内（挪出/换位即红）
    const kids = ["case-name", "case-priority", "env-select"]
      .map((id) => meta.querySelector(`[data-testid="${id}"]`) as HTMLElement);
    for (const k of kids) expect(k).not.toBeNull();
    for (let i = 1; i < kids.length; i++) {
      expect(kids[i - 1].compareDocumentPosition(kids[i])
        & Node.DOCUMENT_POSITION_FOLLOWING).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    }
    // 环境那件不是幽灵：默认选中的就是 /envs 回包里的第一个（EnvPanel 的 position 排序默认位）
    // /envs 是独立于 case 详情的一只 GET：上面的门只等到 case-name，EnvPanel 要等 envs 落地
    // 才会自动选第一位，在飞时画的是占位符「还没有环境」（EnvPanel.tsx:74-81 vs :91）。
    // 同 scenes.test.tsx:1037-1039 对同一窗口的处理。
    await waitFor(() =>
      expect(meta.querySelector('[data-testid="env-select"]')!.textContent).toContain("测试环境"));
    // 同排右侧的写入口在场（对照腿在下面：无 update 权时它们整块消失）
    expect(meta.querySelector('[data-testid="ui-case-save"]')).not.toBeNull();
    expect(meta.querySelector('[data-testid="ui-case-debug"]')).not.toBeNull();
    // 对照腿（D47「隐藏不是禁用」在 meta 这一排的另一半，与上一条只差 my_perms 一位）：
    // 三件控件照在场但整排禁编辑；环境那件换成「环境只读」文案（三元 :206-211）
    unmount();
    useAuth.setState({ project: READONLY_PROJECT });
    renderPage();
    const roMeta = await waitFor(() => {
      const n = screen.getByTestId("ui-case-meta");
      expect(n.querySelector('[data-testid="case-name"]')).not.toBeNull();
      return n;
    });
    expect((roMeta.querySelector('[data-testid="case-name"]') as HTMLInputElement).disabled).toBe(true);
    expect(roMeta.querySelector('[data-testid="case-priority"]')!.className).toContain("ant-select-disabled");
    expect(roMeta.querySelector('[data-testid="env-select"]')).toBeNull();
    expect(roMeta.textContent).toContain("环境只读");
    expect(roMeta.querySelector('[data-testid="ui-case-save"]')).toBeNull();
    expect(roMeta.querySelector('[data-testid="ui-case-debug"]')).toBeNull();
  });
});

describe("环境下拉在 UI 用例页改口（headersApply={false} 的宿主接线）", () => {
  it("Tooltip 说「UI 运行只取这里的变量」，不承诺公共请求头——摘掉 :209 的 headersApply={false} 这条即红", async () => {
    // EnvPanel.test.tsx 的 ①b 只钉组件两分支本身；本页传不传 headersApply 是另一件事：
    // 摘掉这个 prop，组件仍绿（默认 true 分支有测试），但 UI 页重新对零效果的配置做承诺。
    mockBackend();
    renderPage();
    await screen.findByTestId("env-select");
    const node = screen.getByTestId("env-select");
    fireEvent.mouseOver(node);
    fireEvent.mouseEnter(node);
    const tips = () => Array.from(
      document.querySelectorAll(".ant-tooltip:not(.ant-tooltip-hidden) .ant-tooltip-inner"),
    ).map((n) => n.textContent).join("|");
    await waitFor(() => {
      expect(tips()).toContain(
        "UI 运行只取这里的变量（没有 base_url 时用默认域名兜底）：UI 执行核没有请求头/脚本概念");
    }, { timeout: 4000 });
    expect(tips()).not.toContain("公共请求头来自这里");
  });
});

describe("D302 可见性与只读档案（后端早就有、界面此前没有入口）", () => {
  it("可见性默认跟库；切「仅自己可见」→ PATCH 带 project_public=false，回包回来脏标记收回", async () => {
    const be = mockBackend();
    renderPage();
    const vis = await waitFor(() => screen.getByTestId("ui-case-visibility"));
    // 库里 project_public=true → 画「项目公开」（不是写死一个常量）
    expect(vis.textContent).toContain("项目公开");

    fireEvent.mouseDown(vis.querySelector(".ant-select-selector") ?? vis);
    fireEvent.click(await screen.findByText("仅自己可见"));
    // 改完立刻是脏的：可见性是保存体的一部分，不能改了不提示
    await waitFor(() => expect(screen.getByTestId("ui-case-save").textContent)
      .toContain("有未保存修改"));

    fireEvent.click(screen.getByTestId("ui-case-save"));
    await waitFor(() => expect(be.patched.length).toBe(1));
    expect(be.patched[0].project_public).toBe(false);
    // 回包是新的真相：基线重建后「有未保存修改」应消失
    await waitFor(() => expect(screen.getByTestId("ui-case-save").textContent)
      .not.toContain("有未保存修改"));
  });

  it("库里就是私有 → 下拉画「仅自己可见」（只读成员看得见但改不了）", async () => {
    mockBackend({ caseOver: { project_public: false } });
    renderPage();
    const vis = await waitFor(() => screen.getByTestId("ui-case-visibility"));
    expect(vis.textContent).toContain("仅自己可见");

    cleanup();
    useAuth.setState({ project: READONLY_PROJECT });
    mockBackend({ caseOver: { project_public: false } });
    renderPage();
    const ro = await waitFor(() => screen.getByTestId("ui-case-visibility"));
    expect(ro.className).toContain("ant-select-disabled");
    expect(ro.textContent).toContain("仅自己可见");
  });

  it("档案：跑过就画时间＋结论；没跑过说「尚未正式执行」而不是编一个空结论", async () => {
    mockBackend({ caseOver: { last_run_at: "2026-11-24T09:30:00+08:00", last_run_status: "passed",
      updated_at: "2026-11-24T09:31:00+08:00" } });
    renderPage();
    const hist = await waitFor(() => screen.getByTestId("ui-case-history"));
    expect(hist.textContent).toContain("通过");
    expect(hist.textContent).toContain("上次执行");
    expect(hist.textContent).toContain("最后更新");

    cleanup();
    mockBackend(); // 默认 CASE：last_run_at/status 都是 null
    renderPage();
    const none = await waitFor(() => screen.getByTestId("ui-case-history"));
    // 调试不回写结论（列表同口径），所以「从没正式执行」必须与「跑过但失败」区分开
    expect(none.textContent).toContain("尚未正式执行");
  });
});

// ── D305：所属模块 ──────────────────────────────────────────────────────────
// 后端 create/update 早有 module_id + module_set（schemas.py:253-254），列表页也按它筛；
// 详情页此前一个字不提——「用例归到哪个模块」只能靠新建时点左树猜，之后再也改不了。
// 这组钉三件事：① 下拉画库里的模块（层级缩进）；② 选中后保存 body 带 module_id + module_set；
// ③ 清成未分类时发送 null（PATCH 里 null 与「不改」同形，靠 module_set 位才清得掉）。
describe("D305 所属模块", () => {
  it("库里有模块 → 下拉画出模块名；选中后保存：PATCH 带 module_id + module_set=true", async () => {
    const be = mockBackend({ caseOver: { module_id: "m1" } });
    renderPage();
    const sel = await waitFor(() => screen.getByTestId("ui-case-module"));
    expect(sel.textContent).toContain("登录模块");

    // 打开下拉，选「子模块A」（层级缩进由 flatten 给全角空格）
    fireEvent.mouseDown(sel.querySelector(".ant-select-selector") as Element);
    const opt = await waitFor(() => {
      const o = Array.from(document.querySelectorAll(".ant-select-item-option"))
        .find((e) => (e.textContent ?? "").includes("子模块A"));
      if (!o) throw new Error("下拉里没有子模块A");
      return o as HTMLElement;
    });
    fireEvent.click(opt);

    fireEvent.click(screen.getByTestId("ui-case-save"));
    await waitFor(() => expect(be.patched.length).toBe(1));
    expect(be.patched[0].module_id).toBe("m2");
    expect(be.patched[0].module_set).toBe(true);
  });

  it("清空模块 → 保存发 module_id=null 且 module_set=true（没有声明位就永远清不掉）", async () => {
    const be = mockBackend({ caseOver: { module_id: "m1" } });
    renderPage();
    const sel = await waitFor(() => screen.getByTestId("ui-case-module"));
    // allowClear 的清空钮（hover 才画，但 DOM 里有 .ant-select-clear）
    fireEvent.mouseDown(sel.querySelector(".ant-select-selector") as Element);
    const clear = await waitFor(() => {
      const c = document.querySelector(".ant-select-clear");
      if (!c) throw new Error("清空钮不在");
      return c as HTMLElement;
    });
    fireEvent.mouseDown(clear);
    fireEvent.click(clear);

    fireEvent.click(screen.getByTestId("ui-case-save"));
    await waitFor(() => expect(be.patched.length).toBe(1));
    expect(be.patched[0].module_id).toBeNull();
    expect(be.patched[0].module_set).toBe(true);
  });
});

// ── D305（续）：新建落点带上左树选中的模块 ──────────────────────────────────
// 列表左树点「新建」时带 ?module=<id>。点着模块新建却落到「未分类」，用户建完还得
// 回列表拖一次——列表页那半（uiCases.tsx 的 nav）与详情页这半（读 ?module=）必须成对，
// 这条钉详情页这半：地址上带 m2，下拉直接画「子模块A」，保存时 module_id 就是 m2。
describe("D305 新建：?module= 预设落点", () => {
  it("地址带 ?module=m2 → 下拉画出子模块A；保存 POST body 的 module_id 是 m2", async () => {
    const state = mockBackend();
    renderPage("/ui/cases/new?module=m2");
    // 新建态不发详情 GET；名称框出现即页面就绪
    await waitFor(() => expect(screen.getByTestId("case-name")).not.toBeNull());
    const sel = await waitFor(() => screen.getByTestId("ui-case-module"));
    expect(sel.textContent).toContain("子模块A");

    fireEvent.change(screen.getByTestId("case-name"), { target: { value: "落在子模块的新用例" } });
    fireEvent.click(screen.getByTestId("ui-case-save"));
    // 新建走 POST /ui-cases（不是 PATCH）——桩只记 PATCH，这里改看 fetch 调用
    const post = (global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .find((c) => String(c[0]).endsWith("/ui-cases") && (c[1] as RequestInit | undefined)?.method === "POST");
    expect(post).toBeTruthy();
    expect((JSON.parse(String((post![1] as RequestInit).body)) as { module_id: string }).module_id).toBe("m2");
    expect(state.patched).toHaveLength(0);
  });
});

// ── D308：详情页「启用」开关 ─────────────────────────────────────────────────
// 列表能直切，详情页也要能看见现状并改（两个入口读写的同一个 PATCH 字段）。
// 钉三件：① 开关画库里的值；② 切一下进 dirty；③ 保存 PATCH 带 enabled=false，
// 且回包回显后不再挂着「未保存修改」。
describe("D308 启用开关", () => {
  it("库里有 enabled=true → 开关打开；切成停用 → 保存 PATCH 带 enabled=false 且 dirty 收回", async () => {
    const state = mockBackend();
    renderPage();
    const sw = await waitFor(() => screen.getByTestId("ui-case-enabled"));
    expect(sw.getAttribute("aria-checked")).toBe("true");

    fireEvent.click(sw);
    await waitFor(() => expect(screen.getByTestId("ui-case-save").textContent)
      .toContain("未保存"));
    fireEvent.click(screen.getByTestId("ui-case-save"));

    await waitFor(() => expect(state.patched).toHaveLength(1));
    expect(state.patched[0].enabled).toBe(false);
    // 回包回显 false → Switch 保持关，且保存钮上的「未保存」消失
    await waitFor(() => expect(screen.getByTestId("ui-case-enabled")
      .getAttribute("aria-checked")).toBe("false"));
    await waitFor(() => expect(screen.getByTestId("ui-case-save").textContent)
      .not.toContain("未保存"));
  });

  it("READONLY：开关在但禁用（字段口径——与名称框一致；动作才隐藏）", async () => {
    useAuth.setState({
      user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
      project: READONLY_PROJECT, ready: true,
    });
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("case-name")).not.toBeNull());
    // 名称框是 disabled 而非消失（字段口径）；启用开关同款。动作（保存/调试）才是隐藏。
    const sw = screen.getByTestId("ui-case-enabled") as HTMLButtonElement;
    expect(sw.disabled).toBe(true);
  });
});

// ── D335③：详情「场景引用」块（能力被派发的消费链）────────────────────────
// 后端 ui_case_references（GET /ui-case-references）一直有端点，但 uiCaseDetail 此前一个字
// 不读它——「这条用例被谁用了」在 UI 侧没有落点（ADB 侧有同名块）。这组把消费链钉死：
// ① items 渲染成 scenario 行 + 命中步骤 key 顿号拼接；② details_hidden 翻转 → 隐瞒话术
// （同一 items=[]，只翻一个位文案必须不同，防「空=一种文案」的错误因果）；③ 拉挂 → 错误
// 分支，绝不画成「没有人引用」（「没拉到」≠「没引用」）。
describe("D335③ 场景引用块（ui-case-references 消费链）", () => {
  it("有引用：场景名 + 命中步骤 key 顿号拼接渲染成行", async () => {
    mockBackend({ refs: {
      items: [
        { scenario_id: "s1", scenario_name: "登录混合场景", step_keys: ["u3", "u5"] },
        { scenario_id: "s2", scenario_name: "下单冒烟", step_keys: [] },
      ],
      details_hidden: false } });
    renderPage();
    const box = await screen.findByTestId("ui-case-refs");
    expect(box.textContent).toContain("场景引用");
    const rows = Array.from(box.querySelectorAll('[data-testid="ui-case-ref"]'));
    expect(rows).toHaveLength(2);
    // s1 两条命中 key 顿号拼接；s2 无 key 不画括号
    expect(rows[0].textContent).toContain("登录混合场景");
    expect(rows[0].textContent).toContain("u3、u5");
    expect(rows[1].textContent).toContain("下单冒烟");
    expect(rows[1].textContent).not.toContain("（步骤");
  });

  it("空引用可见 vs 空引用被隐藏：同一 items=[]，翻 details_hidden 位文案必须不同", async () => {
    mockBackend({ refs: { items: [], details_hidden: false } });
    renderPage();
    let n = await screen.findByTestId("ui-case-refs");
    expect(n.textContent).toContain("还没有场景引用这条用例");
    expect(n.querySelector('[data-testid="ui-case-ref"]')).toBeNull();
    cleanup();
    mockBackend({ refs: { items: [], details_hidden: true } });
    renderPage();
    n = await screen.findByTestId("ui-case-refs");
    expect(n.textContent).toContain("被场景引用中（你没有场景读取权限，明细隐瞒）");
    expect(n.textContent).not.toContain("还没有场景引用");
  });

  it("拉挂 → 走错误分支（不是空态）：显示「引用清单没拉到」+ 重试，且不冒出任何引用行", async () => {
    mockBackend({ refsFail: true });
    renderPage();
    const n = await screen.findByTestId("ui-case-refs");
    expect(n.textContent).toContain("引用清单没拉到");
    expect(n.querySelector('[data-testid="ui-case-ref"]')).toBeNull();
    expect(n.textContent).not.toContain("还没有场景引用");
    // 重试入口在场（点了会真重发；这里只钉「失败不是空态、有可点重试」，不追重发成功——
    // 那半与 mock 是否仍 500 耦合，ADB 侧同款口径也只钉到错误分支的互斥文案）
    expect(Array.from(n.querySelectorAll("button")).some((b) => b.textContent === "重试")).toBe(true);
  });
});

// ── G04：执行场景面板（ScenePanel 经详情页挂载的消费链）────────────────────
// 钉的东西按状态机走：① 干净面板 scene-save 禁用且一次请求都不发（diff===null
// 不发是硬约束，空 PATCH 会写出「请求收了、字段没动」的静默谎话）；② 只改浏览器 ⇒
// body 恰好 {project_id, case_id, browser, browser_set:true}，别的键一个不带；
// ③ null（从未配置）与 {}（配置过又清空）两条保存写法在 body 上可分辨——
// variables:null+set 与 variables:{}+set 是两份不同的配置史（产品裁定 3）；
// ④ 非法变量名当场点名行号且零请求；⑤ 无 ui:case:update ⇒ 保存入口不在 DOM；
// ⑥ 浏览器词表只有 Chromium 内核三家 + 跟随默认，firefox/safari 永远不许长出来；
// ⑦ 主保存（steps 半边）永不带场景声明位——两个编辑器各写各的字段。
describe("G04 执行场景面板（null vs {} / 声明位 / 词表）", () => {
  async function pickOption(testId: string, label: string) {
    const sel = screen.getByTestId(testId);
    fireEvent.mouseDown(sel.querySelector(".ant-select-selector") ?? sel);
    const opt = await waitFor(() => {
      const dds = document.querySelectorAll(".ant-select-dropdown:not(.ant-select-dropdown-hidden)");
      const dd = dds[dds.length - 1] as HTMLElement;
      const el = Array.from(dd.querySelectorAll(".ant-select-item-option-content"))
        .find((n) => n.textContent === label);
      if (!el) throw new Error(testId + " 的下拉里还没有「" + label + "」");
      return el as HTMLElement;
    });
    fireEvent.click(opt);
  }
  /** 等面板挂上并等到套件候选落地（suite 下拉的 name 来自自拉的 GET /ui-suites）。 */
  async function panelReady() {
    const panel = await screen.findByTestId("ui-case-scene");
    await screen.findByTestId("case-name");
    return panel;
  }

  it("干净面板：scene-save 禁用；改回原值重新禁用——全程零 PATCH", async () => {
    const state = mockBackend();
    renderPage();
    await panelReady();
    const save = screen.getByTestId("scene-save") as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    // 改浏览器 → 脏；再改回「跟随系统默认」→ diff 归零 → 重新禁用。
    // 反向腿：diffScenePatch 若把「改回原值」也算脏，这里红。
    await pickOption("scene-browser", "Chrome");
    await waitFor(() => expect((screen.getByTestId("scene-save") as HTMLButtonElement).disabled).toBe(false));
    await pickOption("scene-browser", "跟随系统默认");
    await waitFor(() => expect((screen.getByTestId("scene-save") as HTMLButtonElement).disabled).toBe(true));
    // 禁用的钮点了也不许漏发（disabled 是闸，不是化妆）
    fireEvent.click(save);
    expect(state.patched).toHaveLength(0);
  });

  it("只改浏览器：body 恰好 project_id/case_id/browser/browser_set 四键；保存后收回禁用", async () => {
    const state = mockBackend();
    renderPage();
    await panelReady();
    await pickOption("scene-browser", "Chrome");
    fireEvent.click(screen.getByTestId("scene-save"));
    await waitFor(() => expect(state.patched.length).toBe(1));
    expect(Object.keys(state.patched[0]).sort())
      .toEqual(["browser", "browser_set", "case_id", "project_id"]);
    expect(state.patched[0]).toEqual({
      project_id: "p1", case_id: "c1", browser: "chrome", browser_set: true });
    // 基线追平草稿：保存钮收回禁用（服务端回执不参与基线）
    await waitFor(() => expect((screen.getByTestId("scene-save") as HTMLButtonElement).disabled).toBe(true));
  });

  it("浏览器词表：跟随默认 + Chromium 内核三家；firefox/safari 永远不许出现", async () => {
    mockBackend();
    renderPage();
    await panelReady();
    const sel = screen.getByTestId("scene-browser");
    fireEvent.mouseDown(sel.querySelector(".ant-select-selector") ?? sel);
    await waitFor(() => {
      const dds = document.querySelectorAll(".ant-select-dropdown:not(.ant-select-dropdown-hidden)");
      const dd = dds[dds.length - 1] as HTMLElement;
      const texts = Array.from(dd.querySelectorAll(".ant-select-item-option"))
        .map((n) => n.textContent);
      expect(texts).toEqual(["跟随系统默认", "Chromium（内置）", "Chrome", "Microsoft Edge"]);
    });
    const ddText = Array.from(document.querySelectorAll(".ant-select-dropdown"))
      .map((n) => n.textContent?.toLowerCase() ?? "").join("|");
    expect(ddText).not.toContain("firefox");
    expect(ddText).not.toContain("safari");
  });

  it("性能模式句子逐字（L15 裁定 A）；切开关 ⇒ body 只带 performance_mode", async () => {
    const state = mockBackend();
    renderPage();
    const panel = await panelReady();
    // 逐字钉：不许「提速/更快」这类性能承诺溜回来
    expect(panel.querySelector('[data-testid="scene-performance-note"]')!.textContent)
      .toBe("跳过自动截图/DOM 取证（你自己写的 screenshot 命令不受影响）");
    fireEvent.click(screen.getByTestId("scene-performance"));
    fireEvent.click(screen.getByTestId("scene-save"));
    await waitFor(() => expect(state.patched.length).toBe(1));
    expect(state.patched[0]).toEqual({
      project_id: "p1", case_id: "c1", performance_mode: true });
  });

  it("null→{}：配置过又清空 = variables:{} + variables_set:true（不是省略键）", async () => {
    const state = mockBackend(); // 库里 variables=null（CASE fixture 不带场景键）
    renderPage();
    const panel = await panelReady();
    // 未配置态的自述句在场，{} 态句子缺席（两句话互斥）
    expect(panel.querySelector('[data-testid="scene-vars-never"]')!.textContent)
      .toContain("尚未配置变量");
    fireEvent.click(screen.getByTestId("scene-vars-configure"));
    // 配置动作本身带出一行空行；删掉它 = 「配置过、当前没有变量」
    fireEvent.click(screen.getByTestId("scene-var-remove-0"));
    expect(panel.querySelector('[data-testid="scene-vars-empty"]')!.textContent)
      .toContain("这与「尚未配置」是两种保存写法");
    fireEvent.click(screen.getByTestId("scene-save"));
    await waitFor(() => expect(state.patched.length).toBe(1));
    // {} 与 null 的差就在键必须在、值是 {}：摘键或写成 null 都算篡改配置史
    expect(Object.keys(state.patched[0]).sort())
      .toEqual(["case_id", "project_id", "variables", "variables_set"]);
    expect(state.patched[0].variables).toEqual({});
    expect(state.patched[0].variables_set).toBe(true);
  });

  it("{}→null：「清回从未配置」= variables:null + variables_set:true（键必须在）", async () => {
    const state = mockBackend({ caseOver: { variables: { token: "abc" } } });
    renderPage();
    const panel = await panelReady();
    // 库里已有配置 → 行铺出来，读的是库值不是空表
    await waitFor(() =>
      expect((screen.getByTestId("scene-var-key-0") as HTMLInputElement).value).toBe("token"));
    fireEvent.click(screen.getByTestId("scene-vars-clear-all"));
    expect(panel.querySelector('[data-testid="scene-vars-never"]')).not.toBeNull();
    fireEvent.click(screen.getByTestId("scene-save"));
    await waitFor(() => expect(state.patched.length).toBe(1));
    const body = state.patched[0];
    expect(Object.keys(body).sort()).toEqual(["case_id", "project_id", "variables", "variables_set"]);
    // 「清回从未配置」必须发 null；发 {} 是把用户刚抹掉的配置史又坐实成空档
    expect("variables" in body).toBe(true);
    expect(body.variables).toBeNull();
    expect(body.variables_set).toBe(true);
  });

  it("非法变量名当场点名行号，保存被闸死：零请求", async () => {
    const state = mockBackend();
    renderPage();
    const panel = await panelReady();
    fireEvent.click(screen.getByTestId("scene-vars-configure"));
    fireEvent.change(screen.getByTestId("scene-var-key-0"), { target: { value: "1bad" } });
    const err = panel.querySelector('[data-testid="scene-vars-error"]');
    expect(err).not.toBeNull();
    expect(err!.textContent).toContain("第 1 行的变量名「1bad」不合法");
    fireEvent.click(screen.getByTestId("scene-save"));
    // 三道闸的第一道：脏数据不出前端，一条请求都不许发
    expect(state.patched).toHaveLength(0);
    // 改合法后放行（证明刚才的零请求是闸拦的，不是钮永远坏）
    fireEvent.change(screen.getByTestId("scene-var-key-0"), { target: { value: "ok_1" } });
    expect(panel.querySelector('[data-testid="scene-vars-error"]')).toBeNull();
    fireEvent.click(screen.getByTestId("scene-save"));
    await waitFor(() => expect(state.patched.length).toBe(1));
    expect(state.patched[0].variables).toEqual({ ok_1: "" });
  });

  it("套件编组：s1→未编组发 suite_id:null+suite_set:true；再选回归集发 s2", async () => {
    const state = mockBackend({ caseOver: { suite_id: "s1" } });
    renderPage();
    await panelReady();
    // 当前值 s1 显示的是套件名（来自面板自拉的 /ui-suites），不是裸 id
    await waitFor(() =>
      expect(screen.getByTestId("scene-suite").textContent).toContain("冒烟集"));
    await pickOption("scene-suite", "未编组");
    fireEvent.click(screen.getByTestId("scene-save"));
    await waitFor(() => expect(state.patched.length).toBe(1));
    expect(Object.keys(state.patched[0]).sort())
      .toEqual(["case_id", "project_id", "suite_id", "suite_set"]);
    expect("suite_id" in state.patched[0]).toBe(true);
    expect(state.patched[0].suite_id).toBeNull();
    expect(state.patched[0].suite_set).toBe(true);
    // 反向腿：摘掉 null 分支（把未编组发成省略键）上一条红；这里是「指到具体套件」的腿
    await pickOption("scene-suite", "回归集");
    fireEvent.click(screen.getByTestId("scene-save"));
    await waitFor(() => expect(state.patched.length).toBe(2));
    expect(state.patched[1].suite_id).toBe("s2");
    expect(state.patched[1].suite_set).toBe(true);
  });

  it("主保存（steps 半边）永不带场景声明位：两个编辑器各写各的", async () => {
    const state = mockBackend();
    renderPage();
    await panelReady();
    fireEvent.change(screen.getByTestId("case-name"), { target: { value: "改了名字" } });
    fireEvent.click(screen.getByTestId("ui-case-save"));
    await waitFor(() => expect(state.patched.length).toBe(1));
    for (const k of ["browser", "browser_set", "performance_mode",
      "variables", "variables_set", "suite_id", "suite_set"]) {
      expect(k in state.patched[0]).toBe(false);
    }
  });

  it("READONLY：场景面板字段在场但禁编辑，保存入口不在 DOM（隐藏不是禁用）", async () => {
    useAuth.setState({ project: READONLY_PROJECT });
    mockBackend({ caseOver: { variables: { token: "abc" }, suite_id: "s1" } });
    renderPage();
    const panel = await panelReady();
    expect(screen.queryByTestId("scene-save")).toBeNull();
    expect(screen.queryByTestId("scene-reset")).toBeNull();
    expect(screen.queryByTestId("scene-vars-configure")).toBeNull();
    expect(screen.queryByTestId("scene-vars-clear-all")).toBeNull();
    expect(screen.getByTestId("scene-browser").className).toContain("ant-select-disabled");
    expect(screen.getByTestId("scene-suite").className).toContain("ant-select-disabled");
    expect((screen.getByTestId("scene-var-key-0") as HTMLInputElement).disabled).toBe(true);
    expect(panel.querySelector('[data-testid="scene-var-remove-0"]')).toBeNull();
    expect((screen.getByTestId("scene-performance") as HTMLButtonElement).disabled).toBe(true);
  });
});

// ── P0-5：执行入口（POST /ui-cases/{id}/run 投 worker 队列）──────────────────
// 执行与调试是两条真不同的路：调试在进程内当场跑、不落报告；执行投 worker 排队，
// 回执只有 run_id，结果去运行记录看。这组钉四件事：
// ① 干净草稿点执行 = 只发一条 run POST（不带代存 PATCH）、跳 /runs?run=<id>；
// ② 有未保存修改 = 先 PATCH 再 run（顺序用请求账本钉，两个都在证明不了先后）；
// ③ 库里停用 → 前端先拦，一条 run 都不发（后端同 409，别让人白点）；
// ④ 入队失败（503）→ 不跳运行记录（没投成功就没有 run 可看）。
describe("P0-5 执行入队", () => {
  const toasts = () => Array.from(document.querySelectorAll(".ant-message-notice-content"))
    .map((n) => n.textContent ?? "");

  it("干净草稿：执行只发 POST run（零 PATCH），toast「已入队」，跳 /runs?run=r9", async () => {
    // envs 给空表：这条要钉的是「一份一进来就真干净」的路径（不掺环境自动选中的时序）。
    // D1572 已把自动选首位的基线对齐补上——库里 env_id=null 也不再因此变脏。
    const state = mockBackend({ envs: [] });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("ui-case-run")).not.toBeNull());
    fireEvent.click(screen.getByTestId("ui-case-run"));
    await waitFor(() => expect(screen.getByTestId("landed-runs")).not.toBeNull());
    expect(state.runs).toEqual([{ project_id: "p1" }]);
    // 草稿与库一致时不许多发一条 PATCH（代存只属于"真脏了"的路径）
    expect(state.patched).toHaveLength(0);
    // run_id 真带在查询串上（runs.tsx:204 的 runTarget 靠它认行，裸跳等于丢参数）
    expect(screen.getByTestId("landed-runs").getAttribute("data-search")).toBe("?run=r9");
    // toast 是 antd message 异步渲染的：fetch 完成 ≠ notice 已进 DOM，并行负载下会慢一拍。
    // 等「已入队」这条真出现再断言，免得偶发取到空数组。
    await waitFor(() => expect(toasts().some((t) => t.includes("已入队，结果在运行记录"))).toBe(true));
  });

  it("有未保存修改：先 PATCH 再 run（账本顺序），且 toast 说出「已代为保存」", async () => {
    const state = mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("ui-case-run")).not.toBeNull());
    fireEvent.change(screen.getByTestId("case-name"), { target: { value: "登录用例改" } });
    fireEvent.click(screen.getByTestId("ui-case-run"));
    await waitFor(() => expect(screen.getByTestId("landed-runs")).not.toBeNull());
    // 顺序即口径：worker 跑库里那份，脏草稿必须先落库——run 排在 patch 前面就是撒谎。
    expect(state.seq).toEqual(["patch", "run"]);
    expect(state.patched[0]).toMatchObject({ name: "登录用例改", steps_set: true });
    // toast 是 antd message 异步渲染的：等「已代为保存」这条真出现再断言（同 P0-5 上一条）。
    await waitFor(() => expect(toasts().some((t) => t.includes("本次发起前已代为保存屏幕上的修改"))).toBe(true));
  });

  it("保存失败就不入队：PATCH 挂了 → 零 run、不跳转", async () => {
    // 复用主保存门：PATCH 无 mock 匹配时 stub 抛错（throw 版最接近 5xx 的失败形态）。
    const state = mockBackend();
    // 让 PATCH 真失败：在 render 前把 PATCH 路由改成 500（复用 runStatus 之外最省事的方式——
    // 直接包一层 fetch，命中 PATCH 先吞掉）。
    const inner = global.fetch as ReturnType<typeof vi.fn>;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/v1/ui-cases/c1" && (init?.method ?? "").toUpperCase() === "PATCH") {
        return { ok: false, status: 500, json: async () => ({ code: "boom", message: "库炸了" }) } as unknown as Response;
      }
      return inner(input, init);
    }) as unknown as typeof fetch;
    renderPage();
    await waitFor(() => expect(screen.getByTestId("ui-case-run")).not.toBeNull());
    fireEvent.change(screen.getByTestId("case-name"), { target: { value: "登录用例改" } });
    fireEvent.click(screen.getByTestId("ui-case-run"));
    // 等 PATCH 的 500 toast 落屏再验账本——那一刻 persist 已定案，链要么已入队要么已停住。
    await waitFor(() => expect(toasts().some((t) => t.includes("库炸了"))).toBe(true));
    expect(state.runs).toHaveLength(0);
    expect(screen.queryByTestId("landed-runs")).toBeNull();
  });

  it("库里停用：点执行先拦下（一条 run 都不发），话术给出路（启用并保存）", async () => {
    const state = mockBackend({ caseOver: { enabled: false } });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("ui-case-run")).not.toBeNull());
    fireEvent.click(screen.getByTestId("ui-case-run"));
    // 让所有在飞请求落定后再验零请求（有副作用的点击后不用 waitFor 等 DOM，这里等的是账本）。
    await waitFor(() => expect(toasts().some((t) => t.includes("用例已停用"))).toBe(true));
    expect(state.runs).toHaveLength(0);
    expect(state.patched).toHaveLength(0);
    expect(screen.queryByTestId("landed-runs")).toBeNull();
    expect(toasts().some((t) => t.includes("先启用并保存"))).toBe(true);
  });

  it("入队失败（503 broker 不可达）：不跳运行记录（没投成功就没有 run 可看）", async () => {
    mockBackend({ runStatus: 503 });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("ui-case-run")).not.toBeNull());
    fireEvent.click(screen.getByTestId("ui-case-run"));
    await waitFor(() => expect(toasts().some((t) => t.includes("执行队列不可达"))).toBe(true));
    expect(screen.queryByTestId("landed-runs")).toBeNull();
  });

  it("新建态：执行先拦住说「需先保存入库」，不发任何 run 请求", async () => {
    const state = mockBackend();
    renderPage("/ui/cases/new");
    await waitFor(() => expect(screen.getByTestId("ui-case-run")).not.toBeNull());
    fireEvent.click(screen.getByTestId("ui-case-run"));
    await waitFor(() => expect(toasts().some((t) => t.includes("用例需先保存入库才能执行"))).toBe(true));
    expect(state.runs).toHaveLength(0);
    expect(screen.queryByTestId("landed-runs")).toBeNull();
  });
});

describe("D838 详情页头与步骤总数（对齐 MS 场景编辑页统计条）", () => {
  it("ui-case-title：详情态显示用例名，新建态显示固定文案，不再只剩输入框", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("ui-case-title")).not.toBeNull());
    expect(screen.getByTestId("ui-case-title").textContent).toBe("登录用例");
    cleanup();
    mockBackend();
    renderPage("/ui/cases/new");
    await waitFor(() => expect(screen.getByTestId("ui-case-title")).not.toBeNull());
    expect(screen.getByTestId("ui-case-title").textContent).toBe("新建 UI 用例");
  });

  it("ui-case-step-count：数字跟着草稿 steps.length 走，末尾加一条即 1→2", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("ui-case-step-count")).not.toBeNull());
    expect(screen.getByTestId("ui-case-step-count").textContent).toBe("步骤总数：1");
    fireEvent.click(screen.getByTestId("cmd-add-end"));
    await waitFor(() => expect(screen.getByTestId("ui-case-step-count").textContent)
      .toBe("步骤总数：2"));
  });
});

describe("D900 场景变量计数条（对齐 MS 场景编辑页顶部「步骤总数 | 场景变量」）", () => {
  it("库里未配置变量（null）→ 场景变量：0；与步骤总数同在一条统计条", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("ui-case-vars-count")).not.toBeNull());
    expect(screen.getByTestId("ui-case-vars-count").textContent).toBe("场景变量：0");
    const bar = screen.getByTestId("ui-case-stat-bar");
    expect(bar.contains(screen.getByTestId("ui-case-step-count"))).toBe(true);
    expect(bar.contains(screen.getByTestId("ui-case-vars-count"))).toBe(true);
  });

  it("库里 variables 有 N 个键 → 条数 N（含密钥不影响计数，只报数量）", async () => {
    mockBackend({ caseOver: { variables: { token: "abc", env: "prod" } } });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("ui-case-vars-count").textContent)
      .toBe("场景变量：2"));
  });

  it("改草稿即时变：配置→加一行→2、删一行→1、清回从未配置→0（不用先保存）", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("scene-vars-configure")).not.toBeNull());
    fireEvent.click(screen.getByTestId("scene-vars-configure"));
    await waitFor(() => expect(screen.getByTestId("ui-case-vars-count").textContent)
      .toBe("场景变量：1"));
    fireEvent.click(screen.getByTestId("scene-var-add"));
    await waitFor(() => expect(screen.getByTestId("ui-case-vars-count").textContent)
      .toBe("场景变量：2"));
    fireEvent.click(screen.getByTestId("scene-var-remove-0"));
    await waitFor(() => expect(screen.getByTestId("ui-case-vars-count").textContent)
      .toBe("场景变量：1"));
    fireEvent.click(screen.getByTestId("scene-vars-clear-all"));
    await waitFor(() => expect(screen.getByTestId("ui-case-vars-count").textContent)
      .toBe("场景变量：0"));
  });

  it("配置过但为空（{}）也报 0：两种写法都数 0 个变量", async () => {
    mockBackend({ caseOver: { variables: {} } });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("ui-case-vars-count").textContent)
      .toBe("场景变量：0"));
    expect(screen.queryByTestId("scene-vars-never")).toBeNull();
  });
});

describe("D902 右侧 7 类指令面板（对齐 MS 场景编辑页指令库）", () => {
  it("canUpdate：面板在右栏，7 个分类头按 COMMAND_CATEGORIES 顺序与条数，空分类照实「暂无命令」", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("cmd-panel")).not.toBeNull());
    const panel = screen.getByTestId("cmd-panel");
    expect(panel.getAttribute("aria-label")).toBe("指令面板");
    expect(panel.textContent).toContain("点击一条命令，追加到步骤末尾");
    expect(panel.querySelectorAll("[data-testid^='cmd-panel-cat-']").length).toBe(7);
    expect(screen.getByTestId("cmd-panel-cat-browser").textContent).toContain("浏览器操作（8）");
    expect(screen.getByTestId("cmd-panel-cat-element").textContent).toContain("元素操作（19）");
    expect(screen.getByTestId("cmd-panel-cat-list_import").textContent).toContain("UI 列表导入（0）");
    expect(screen.getByTestId("cmd-panel-cat-list_import").textContent).toContain("暂无命令");
    expect(screen.getByTestId("ui-case-step-area").contains(panel)).toBe(true);
  });

  it("点面板里的类型 → 步骤末尾追加一条该类型新命令，id 走 nextId（u2），计数一起变", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("cmd-panel-cmd-click")).not.toBeNull());
    expect(screen.getAllByTestId("cmd-row").length).toBe(1);
    fireEvent.click(screen.getByTestId("cmd-panel-cmd-click"));
    await waitFor(() => expect(screen.getAllByTestId("cmd-row").length).toBe(2));
    const rows = screen.getAllByTestId("cmd-row");
    expect(rows[1].getAttribute("data-type")).toBe("click");
    expect(rows[1].getAttribute("data-id")).toBe("u2");
    expect(screen.getByTestId("ui-case-step-count").textContent).toBe("步骤总数：2");
    expect(screen.getByTestId("ui-case-vars-count").textContent).toBe("场景变量：0");
  });

  it("面板复用同一张 COMMAND_CATEGORIES/LABELS 真值：每条 label 与 prompt 都来自同一份词表", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("cmd-panel")).not.toBeNull());
    // 抽查两类：input 的「输入」、flow 的「如果」；中文名不在面板里自己写死。
    expect(screen.getByTestId("cmd-panel-cmd-input").textContent).toContain("输入");
    expect(screen.getByTestId("cmd-panel-cmd-if").textContent).toContain("如果");
    expect(screen.getByTestId("cmd-panel-cmd-click").getAttribute("title")).toContain("单击元素");
  });

  it("READONLY（无 ui:case:update）：指令面板不渲染（隐藏不是禁用），步骤区仍在", async () => {
    useAuth.setState({ project: READONLY_PROJECT });
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("case-name")).not.toBeNull());
    expect(screen.queryByTestId("cmd-panel")).toBeNull();
    expect(screen.getByTestId("ui-case-step-area")).not.toBeNull();
    expect(screen.getAllByTestId("cmd-row").length).toBe(1);
  });
});

describe("D901 步骤展开区的高级设置四页签 + 追加页面（缺失能力如实在位说明）", () => {
  it("点开 open 步骤行：高级设置四页签（前置操作/后置操作/错误处理/其他设置）与禁用的「追加页面」都在", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getAllByTestId("cmd-row").length).toBe(1));
    expect(screen.queryByTestId("ui-case-adv")).toBeNull();
    fireEvent.click(screen.getAllByTestId("cmd-row")[0]);
    const adv = await screen.findByTestId("ui-case-adv");
    expect(adv.textContent).toContain("高级设置");
    const tabs = screen.getByTestId("ui-case-adv-tabs");
    const labels = Array.from(tabs.querySelectorAll(".ant-tabs-tab-btn")).map((n) => n.textContent);
    expect(labels).toEqual(["前置操作", "后置操作", "错误处理", "其他设置"]);
    const chk = screen.getByTestId("ui-case-adv-append-page") as HTMLInputElement;
    expect(chk.disabled).toBe(true);
    expect(adv.querySelector("[data-testid=ui-case-adv-pre]")!.textContent).toContain("尚未接入");
  });

  it("切到「错误处理」页签：说明指向已有的「失败继续」开关（optional），不造第二套策略控件", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getAllByTestId("cmd-row").length).toBe(1));
    fireEvent.click(screen.getAllByTestId("cmd-row")[0]);
    await screen.findByTestId("ui-case-adv");
    const errTab = Array.from(document.querySelectorAll(".ant-tabs-tab-btn"))
      .find((n) => n.textContent === "错误处理") as HTMLElement;
    fireEvent.click(errTab);
    await waitFor(() => expect(screen.getByTestId("ui-case-adv-err").textContent)
      .toContain("失败继续"));
    expect(screen.getByTestId("ui-case-adv-err").textContent).toContain("optional");
  });

  it("「追加页面」只挂在 open 行；click 行的展开区有高级设置但没有它", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("cmd-panel-cmd-click")).not.toBeNull());
    fireEvent.click(screen.getByTestId("cmd-panel-cmd-click"));
    await waitFor(() => expect(screen.getAllByTestId("cmd-row").length).toBe(2));
    fireEvent.click(screen.getAllByTestId("cmd-row")[1]);
    await screen.findByTestId("ui-case-adv");
    expect(screen.queryByTestId("ui-case-adv-append-page")).toBeNull();
    expect(screen.getByTestId("ui-case-adv-tabs")).not.toBeNull();
  });
});

// ── D1240：UI 用例详情补「返回列表」与未保存离开确认 ───────────────────────
function renderDataRouter(entry = "/ui/cases/c1") {
  const router = createMemoryRouter([
    { path: "/ui/cases", element: <div data-testid="ui-list-stub" /> },
    { path: "/ui/cases/:id", element: <UiCaseDetailPage /> },
    { path: "/runs", element: <RunsLand /> },
  ], { initialEntries: [entry] });
  return render(<RouterProvider router={router} />);
}

describe("D1240 返回列表 + 未保存离开确认", () => {
  it("干净时点「返回列表」直接回列表页", async () => {
    mockBackend();
    renderDataRouter();
    await waitFor(() => expect(screen.getByTestId("case-name")).not.toBeNull());
    const back = screen.getByTestId("ui-case-back");
    expect(back.textContent).toContain("返回列表");
    fireEvent.click(back);
    await waitFor(() => expect(screen.getByTestId("ui-list-stub")).not.toBeNull());
    expect(screen.queryByTestId("ui-case-leave-guard-modal")).toBeNull();
  });

  it("脏态点返回被拦：留下=原页且改动还在；再点返回→放弃→真离开", async () => {
    mockBackend();
    renderDataRouter();
    await waitFor(() => expect(screen.getByTestId("case-name")).not.toBeNull());
    fireEvent.change(screen.getByTestId("case-name"), { target: { value: "要丢的 UI 改动" } });
    await waitFor(() => expect(screen.getByTestId("ui-case-save").textContent).toContain("有未保存修改"));
    expect(tabHasUnsaved("/ui/cases/c1")).toBe(true);
    fireEvent.click(screen.getByTestId("ui-case-back"));
    await screen.findByTestId("ui-case-leave-guard-modal");
    expect((screen.getByTestId("case-name") as HTMLInputElement).value).toBe("要丢的 UI 改动");
    fireEvent.click(screen.getByTestId("ui-case-leave-stay"));
    await waitFor(() => expect(screen.getByTestId("ui-case-save").textContent).toContain("有未保存修改"));
    expect(screen.queryByTestId("ui-list-stub")).toBeNull();
    fireEvent.click(screen.getByTestId("ui-case-back"));
    await screen.findByTestId("ui-case-leave-guard-modal");
    fireEvent.click(screen.getByTestId("ui-case-leave-go"));
    await waitFor(() => expect(screen.getByTestId("ui-list-stub")).not.toBeNull());
    expect(screen.queryByTestId("case-name")).toBeNull();
  });

  it("保存后脏态清掉：再点返回不再弹确认", async () => {
    mockBackend();
    renderDataRouter();
    const sw = await waitFor(() => screen.getByTestId("ui-case-enabled"));
    fireEvent.click(sw);
    await waitFor(() => expect(screen.getByTestId("ui-case-save").textContent).toContain("有未保存修改"));
    fireEvent.click(screen.getByTestId("ui-case-save"));
    await waitFor(() => expect(screen.getByTestId("ui-case-save").textContent).not.toContain("有未保存修改"));
    expect(tabHasUnsaved("/ui/cases/c1")).toBe(false);
    fireEvent.click(screen.getByTestId("ui-case-back"));
    await waitFor(() => expect(screen.getByTestId("ui-list-stub")).not.toBeNull());
    expect(screen.queryByTestId("ui-case-leave-guard-modal")).toBeNull();
  });
});

// D1571：两字中文按钮 antd 默认会拆字插空格（「调 试」「执 行」）；MS 的场景编辑页按钮是紧排的。
// 冻结 testid、不改文案，只关掉拆字：textContent 必须逐字等于原词。
describe("D1571 操作按钮不拆字（autoInsertSpace=false）", () => {
  it("保存 / 调试 / 执行三钮 textContent 紧排无插字空格", async () => {
    mockBackend();
    renderPage();
    const dbg = await screen.findByTestId("ui-case-debug");
    expect(dbg.textContent).toBe("调试");
    expect(screen.getByTestId("ui-case-run").textContent).toBe("执行");
    // 保存钮此刻可能带「（有未保存修改）」后缀（dirty 视测试夹具）；拆字点只在前两个字
    expect(screen.getByTestId("ui-case-save").textContent).toMatch(/^保存/);
  });
});

// D1572：新建态一打开，EnvSelect 自动选首个环境（EnvPanel 既有口径）——那是默认值，
// 不是用户改的。此前新建页约 3 秒后保存钮自己挂上「（有未保存修改）」，点返回弹离开
// 确认，等于把自动填充算成脏。基线必须对上自动选出的首个环境；用户真动手改字段时
// 仍要变脏（不能顺手把 dirty 洗成永远干净）。
describe("D1572 新建 UI 用例不因环境自动选中而变脏", () => {
  it("默认环境表：环境自动选「测试环境」后保存钮仍是无后缀的「保存」，返回列表不弹确认", async () => {
    mockBackend();
    renderDataRouter("/ui/cases/new");
    await waitFor(() => expect(screen.getByTestId("env-select").textContent).toContain("测试环境"));
    await waitFor(() => expect(screen.getByTestId("ui-case-save").textContent)
      .not.toContain("有未保存修改"));
    expect(tabHasUnsaved("/ui/cases/new")).toBe(false);
    fireEvent.click(screen.getByTestId("ui-case-back"));
    await waitFor(() => expect(screen.getByTestId("ui-list-stub")).not.toBeNull());
    expect(screen.queryByTestId("ui-case-leave-guard-modal")).toBeNull();
  });

  it("环境自动选中之后改名称：仍然算脏（对齐基线不洗掉用户真改动）", async () => {
    mockBackend();
    renderDataRouter("/ui/cases/new");
    await waitFor(() => expect(screen.getByTestId("env-select").textContent).toContain("测试环境"));
    await waitFor(() => expect(screen.getByTestId("ui-case-save").textContent)
      .not.toContain("有未保存修改"));
    fireEvent.change(screen.getByTestId("case-name"), { target: { value: "新建后改成脏" } });
    await waitFor(() => expect(screen.getByTestId("ui-case-save").textContent)
      .toContain("有未保存修改"));
    expect(tabHasUnsaved("/ui/cases/new")).toBe(true);
  });

  it("详情态 env_id=null 的旧用例也被 EnvSelect 自动选 e1：不因此变脏，点返回直接回列表", async () => {
    mockBackend(); // CASE.env_id = null，默认环境表一条 e1
    renderDataRouter("/ui/cases/c1");
    await waitFor(() => expect(screen.getByTestId("env-select").textContent).toContain("测试环境"));
    await waitFor(() => expect(screen.getByTestId("ui-case-save").textContent)
      .not.toContain("有未保存修改"));
    expect(tabHasUnsaved("/ui/cases/c1")).toBe(false);
    fireEvent.click(screen.getByTestId("ui-case-back"));
    await waitFor(() => expect(screen.getByTestId("ui-list-stub")).not.toBeNull());
    expect(screen.queryByTestId("ui-case-leave-guard-modal")).toBeNull();
  });
});
