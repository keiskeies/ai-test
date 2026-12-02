// UI 用例详情页的角色门控测试（一期 DoD 第 3 条 UI 面补洞）。
// 门在 uiCaseDetail.tsx:39-40（ui:case:update / ui:case:debug）与 :208（env:config:* 透传）：
// 文件头 :13 写明口径「无 ui:case:update → 保存/调试/新建/行操作一个都不渲染（隐藏不是禁用）」。
// 三条钉：READONLY 下 [保存]/[调试]/[+ 添加命令] 都不在 DOM、名称框 disabled；
// PROJECT_ADMIN 下都在；换显式 my_perms（update 有 debug 无）只让保存回来——跟位走不跟 role 走。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import UiCaseDetailPage from "./uiCaseDetail";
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
  refs?: { items: Array<{ scenario_id: string; scenario_name: string; step_keys: string[] }>;
           details_hidden: boolean };
  refsFail?: boolean } = {}) {
  const envs = opts.envs ?? [{ id: "e1", project_id: "p1", name: "测试环境", position: 0,
    config: null }];
  const state = { patched: [] as Record<string, unknown>[] };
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
    if (url === "/api/v1/ui-cases/c1" && method === "PATCH") {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      state.patched.push(body);
      // 像后端一样回显库里改后的值（priority/env_id/steps 都取 body）：
      // 保存后 dirty 收回走的就是这份回包（:142 用它重建 savedJson）
      return resp({ ...CASE, priority: body.priority, env_id: body.env_id ?? null,
        steps: body.steps ?? CASE.steps,
        // D308：启停同样像后端一样回显（不回显的话保存后基线里 enabled 是 undefined，
        // 页面会永远挂着「未保存修改」——一个假 dirty）
        enabled: body.enabled ?? CASE.enabled,
        // D302：可见性像后端一样回显（前端保存后拿回包重建基线，不然会一直挂着脏）
        project_public: body.project_public ?? CASE.project_public });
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
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

describe("uiCaseDetail 权限门（update/debug 隐藏不是禁用）", () => {
  it("READONLY：保存/调试/添加命令都不在 DOM，名称框 disabled，环境成只读文案", async () => {
    useAuth.setState({ project: READONLY_PROJECT });
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("case-name")).not.toBeNull());
    expect(screen.queryByTestId("ui-case-save")).toBeNull();
    expect(screen.queryByTestId("ui-case-debug")).toBeNull();
    expect(screen.queryByTestId("cmd-add")).toBeNull();
    expect((screen.getByTestId("case-name") as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText("环境只读")).not.toBeNull();
  });

  it("PROJECT_ADMIN：保存/调试/添加命令都在，名称框可用", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("ui-case-save")).not.toBeNull());
    expect(screen.getByTestId("ui-case-debug")).not.toBeNull();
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
    fireEvent.change(screen.getByTestId("case-name"), { target: { value: "登录用例改" } });
    expect((screen.getByTestId("case-name") as HTMLInputElement).value).toBe("登录用例改");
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
      .toContain("后端回「不存在」：这条 UI 用例已被回收或从未存在");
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
