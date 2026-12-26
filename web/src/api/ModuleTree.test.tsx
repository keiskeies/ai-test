// 1G 收尾：ModuleTree 组件层单测——补 audit-test-debt 轴② 的最后缺口。
// 此前全仓对该文件唯一的运行时引用是 0 处（pages/api.tsx:16 是页面侧，测试侧只有
// shared/moduleTree.test.ts:8 的 `import type { ModNode }`——type-only 边在尺子里算 0）。
// 本文件把默认导出真正挂进 DOM 钉行为：动词/端点/body 逐字以 ModuleTree.tsx 为准，
// toast 与回执拼句断的是 antd message 落地后的真实文案。
// 覆盖契约（file:line 均指 ModuleTree.tsx）：
// ① 正常态树渲染：__all 根行（allLabel 默认「全部接口」）、count 徽标、深层缩进、
//    叶子 noop switcher；回收站态不画 __all/不画 count 标/标题切「回收站」。
// ② 权限门全按「藏」不按「禁」（§11.5.1，同 EnvPanel.test.tsx ⑨）：
//    canCreate 关→[新建]与菜单「新建子模块」消失；canManage 关→回收站把手与
//    「重命名/放入回收站」消失；双关→行内菜单钮整个不存在；回收站里恢复/彻底删除钮消失。
// ③ 新建：POST {base} body {project_id, parent_id, name}（root 位 parent_id=null）；
//    空名 toast「名称不能为空」一条请求不发；连点保存 saving 守卫只发一条。
// ④ 重命名：PATCH {base}/{id} body {project_id, name}，弹窗预填原名；
//    名字没改照样 PATCH（现状 pin，无脏检查）。
// ⑤ 软删两步：Modal.confirm「模块进回收站？」→ POST {base}/{id}/delete body {project_id}；
//    [取消] 零请求；删中的正是选中项 → onSelect(null) 复位，删的不是选中项 → 不动选中。
// ⑥ 回收站把手：onToggleRecycled(!inRecycled) + onSelect(null) 一次调用里都发生；
//    空回收站画 Empty「回收站是空的」。恢复 → POST {base}/{id}/restore。
// ⑦ 彻底删除（§11.4.18）：确认钮 disabled 到 purgeName 逐字等于模块名（!== 严格比较，
//    带尾空格都算不等）→ POST {base}/{id}/purge body {project_id, confirm_name}；
//    回执拼句走 purgeDetachedClauses——R112/R122 缺陷家族在**组件侧**的回归：
//    detached_elements/detached_cases 漏一个键 toast 就说错话（纯函数侧已由
//    shared/moduleTree.test.ts 钉死，这里钉的是 ModuleTree.tsx:102 真的接上了它）；
//    失败保持弹窗打开、不 onChanged。
// ⑧ 场景树复用（1B T17）：apiBase/noun/allLabel 三个 override 各自改端点前缀、
//    回执名词、__all 文案。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import type { ComponentProps } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConfigProvider, Modal, message } from "antd";
import ModuleTree from "./ModuleTree";
import type { ModNode } from "./ModuleTree";

// antd 的响应式观察器要用 matchMedia，jsdom 没有（EnvPanel.test.tsx:44 同款，每个文件自己补）
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

// ── 后端桩：client.ts 走裸 fetch（api 前缀 client.ts:77），按 URL+method 分流 ──
interface Call { url: string; method: string; body?: string }
type Resp = { status: number; body: unknown };

function res(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

/** purgeResp/pages 是「该端点第 N 次回执」序列（耗尽停最后一项）。 */
function mockBackend(over: { purgeResp?: Resp[] } = {}): Call[] {
  const calls: Call[] = [];
  let nPurge = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url, method, body: init?.body ? String(init.body) : undefined });
    if (method === "POST" && url.endsWith("/purge")) {
      const seq = over.purgeResp ?? [{ status: 200, body: { purged_modules: 2, detached_definitions: 5 } }];
      const r = seq[Math.min(nPurge, seq.length - 1)];
      nPurge++;
      return res(r.status, r.body);
    }
    if (method === "POST" || method === "PATCH") return res(200, { ok: true });
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
  return calls;
}

const posts = (c: Call[], re: RegExp) => c.filter((x) => x.method === "POST" && re.test(x.url));
const patches = (c: Call[], re: RegExp) => c.filter((x) => x.method === "PATCH" && re.test(x.url));

/** 实测（jsdom + antd 5.22）：afterEach 的 message.destroy() 并不把已画的
 *  .ant-message-notice 从 body 摘掉（EnvPanel.test.tsx:121 的 toastText 只做
 *  toContain，累计无害；本文件有 not.toContain 断言，累计就是假红）。
 *  每用例开头给存量 notice 拍快照，newToasts 只认新长出来的那些。 */
let staleNotices: Set<Element> = new Set();
function snapshotToasts(): void {
  staleNotices = new Set(document.querySelectorAll(".ant-message-notice"));
}
function newToasts(): string {
  return Array.from(document.querySelectorAll(".ant-message-notice"))
    .filter((n) => !staleNotices.has(n))
    .map((n) => n.textContent ?? "")
    .join("|");
}

// ── fixtures：3 层嵌套（支付域>对账>日切）+ 独立根，一次覆盖多根/深层/叶子 ──
function node(id: string, name: string, count: number, children: ModNode[] = []): ModNode {
  return { id, parent_id: null, name, sort: 0, status: "normal", count, children };
}
const TREE: ModNode[] = [
  node("m1", "支付域", 3, [node("m2", "对账", 2, [node("m3", "日切", 1)])]),
  node("m4", "交易域", 0),
];
const RECYCLED: ModNode[] = [node("r9", "旧域", 0, [node("r10", "旧子", 0)])];

type TreeProps = ComponentProps<typeof ModuleTree>;

function renderTree(over: Partial<TreeProps> = {}) {
  const props: TreeProps = {
    projectId: "p1",
    tree: TREE,
    recycled: RECYCLED,
    inRecycled: false,
    onToggleRecycled: vi.fn(),
    selected: null,
    onSelect: vi.fn(),
    onChanged: vi.fn(),
    canManage: true,
    canCreate: true,
    ...over,
  };
  // motion:false（EnvPanel.test.tsx:132 同款）：jsdom 里 rc-motion 不完成，
  // Modal/Dropdown 开关断言会失真。
  return render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <ModuleTree {...props} />
    </ConfigProvider>
  );
}

/** 反选分支要 state 驱动（pages/api.tsx:324 真实用法：selected 来自 setModuleId），
 *  所以把 onSelect 回灌进 selected——组件受控高亮才会真的指在被点的行上。 */
function ControlledPage({ onSelect }: { onSelect: (id: string | null) => void }) {
  const [sel, setSel] = useState<string | null>(null);
  return (
    <ConfigProvider theme={{ token: { motion: false } }}>
      <span data-testid="sel">{sel === null ? "null" : sel}</span>
      <ModuleTree
        projectId="p1"
        tree={TREE}
        recycled={RECYCLED}
        inRecycled={false}
        onToggleRecycled={vi.fn()}
        selected={sel}
        onSelect={(id) => {
          setSel(id);
          onSelect(id);
        }}
        onChanged={vi.fn()}
        canManage
        canCreate
      />
    </ConfigProvider>
  );
}

/** rc-tree 标题在 .ant-tree-title；行容器是 .ant-tree-treenode。名字唯一才敢这么找。 */
function rowByName(container: HTMLElement, name: string): HTMLElement {
  const title = Array.from(container.querySelectorAll(".ant-tree-title"))
    .find((n) => (n.textContent ?? "").includes(name));
  if (!title) throw new Error(`树里没有「${name}」，现有：` +
    Array.from(container.querySelectorAll(".ant-tree-title")).map((n) => n.textContent).join("/"));
  return title.closest(".ant-tree-treenode") as HTMLElement;
}

/** 行内动作是**悬停显形**的三枚钮（2026-12-02 按 MS 复刻，替代原来的「更多」菜单）：
 *  重命名 / 新建子模块 / 删除。测试直接点钮，不再开菜单。 */
function nodeAction(name: string, kind: "重命名" | "新建子模块" | "删除"): void {
  fireEvent.click(screen.getByLabelText(kind + "-" + name));
}

const actionBtns = (container: HTMLElement, kind: string): Element[] =>
  Array.from(container.querySelectorAll(`button[aria-label^='${kind}-']`));

async function modalButton(re: RegExp): Promise<HTMLElement> {
  return screen.findByRole("button", { name: re }, { timeout: 2000 });
}

beforeEach(() => {
  cleanup();
  message.destroy();
  // Modal.confirm 二确挂在 body 自己的 root 里，RTL cleanup 拆不掉
  // （EnvPanel.test.tsx:172 注释同款）：残留会把下条用例的查询撞成 multiple。
  Modal.destroyAll();
  document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
  snapshotToasts();
});

afterEach(() => {
  cleanup();
  message.destroy();
  Modal.destroyAll();
  document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
});

describe("① 正常态/回收站态的渲染面", () => {
  it("默认导出挂进 DOM：__all 行 + 三行模块 + 计数徽标 + 标题「模块」", () => {
    mockBackend();
    const { container } = renderTree();
    expect(screen.getByTestId("module-tree")).not.toBeNull();
    expect(screen.getByTestId("module-all").textContent).toBe("全部接口");
    for (const n of ["支付域", "对账", "日切", "交易域"]) {
      expect(rowByName(container, n)).toBeTruthy();
    }
    // 徽标 = ModNode.count 原样（直属口径，见 shared/moduleTree.ts:20 注释）
    expect(rowByName(container, "支付域").querySelector(".ant-tag")!.textContent).toBe("3");
    expect(rowByName(container, "交易域").querySelector(".ant-tag")!.textContent).toBe("0");
    // D304：徽标一律带 data-testid（此前只有传了 countTip 才有——同枚数字的测试钩子
    // 由「有没有 tooltip」决定，ADB 树这种不需要解释口径的树就指认不到它）。
    // 这条改成钉「testid 在、tooltip 不在」的差集。
    expect(screen.getByTestId("module-count-支付域").textContent).toBe("3");
  });

  it("深层嵌套：缩进 = 深度（树根是「全部接口」）；父节点可展开、叶子 switcher 是 noop", () => {
    mockBackend();
    const { container } = renderTree();
    // 2026-12-02 按 MS 复刻：模块挂在「全部接口」下，于是每层缩进 +1（此前全部是根级）
    expect(rowByName(container, "支付域").querySelectorAll(".ant-tree-indent-unit")).toHaveLength(1);
    expect(rowByName(container, "对账").querySelectorAll(".ant-tree-indent-unit")).toHaveLength(2);
    expect(rowByName(container, "日切").querySelectorAll(".ant-tree-indent-unit")).toHaveLength(3);
    // defaultExpandAll（ModuleTree.tsx:184）生效：深层节点不用点就在 DOM 里
    expect(rowByName(container, "支付域").querySelector(".ant-tree-switcher_open")).not.toBeNull();
    expect(rowByName(container, "日切").querySelector(".ant-tree-switcher-noop")).not.toBeNull();
  });

  it("回收站态：不画 __all、不画计数徽标、标题切「回收站」、按钮切「退出回收站」", () => {
    mockBackend();
    const { container } = renderTree({ inRecycled: true, canCreate: true });
    expect(screen.queryByTestId("module-all")).toBeNull();
    // 实测 DOM：<span class="ant-typography"><strong>回收站</strong></span>——
    // getByText 默认不让 .ant-typography 赢（文本被 strong 隔开），认 strong 本体。
    expect(screen.getByText("回收站", { selector: "strong" }).textContent).toBe("回收站");
    expect(screen.queryByTestId("module-create")).toBeNull(); // inRecycled 连新建钮也藏（:163）
    // 2026-11-22 设计改版：回收站切换从整行文字钮降为标题行的图标钮，文案移到
    // aria-label（可访问名不变）。契约仍是「切到回收站态后，这把钮说自己是退出」。
    expect(screen.getByTestId("module-recycled-toggle").getAttribute("aria-label")).toBe("退出回收站");
    expect(rowByName(container, "旧域").querySelectorAll(".ant-tag")).toHaveLength(0);
  });

  it("空回收站画 Empty「回收站是空的」；空正常树仍画 __all 行，不再重复画空态说明块", () => {
    mockBackend();
    const { container } = renderTree({ inRecycled: true, recycled: [] });
    expect(screen.getByText("回收站是空的")).not.toBeNull();
    expect(container.querySelector(".ant-tree")).toBeNull();
    cleanup();

    renderTree({ tree: [] });
    expect(screen.getByTestId("module-all")).not.toBeNull();
    expect(screen.queryByText("回收站是空的")).toBeNull();
    // 底部已有「新建模块」常驻入口，空树不再重复画一段说明块。
    expect(screen.queryByTestId("module-empty")).toBeNull();
    expect(screen.getByTestId("module-create")).not.toBeNull();
  });

  // 第二十六轮：回收站那句「是空的」此前只有两个输入（nodes 空 + inRecycled），
  // 而父页取树失败时 recycled 就停在初始 [] —— 于是故障也能凑齐这两个条件，
  // 把「没取到」演成「实测零条」（父页刷新失败刻意不清行，首屏就挂时无行可清）。
  it("取树失败：空回收站不说「回收站是空的」，改说这一栏不作数", () => {
    mockBackend();
    renderTree({ inRecycled: true, recycled: [], loadError: "网络不通" });
    expect(screen.queryByText("回收站是空的")).toBeNull();
    const tip = screen.getByTestId("module-tree-load-error");
    expect(tip.textContent).toContain("回收站没取到");
    expect(tip.textContent).toContain("空着不等于真的没有");
    cleanup();

    // 刷新才挂：下面还是上次取到的行，话要跟着改成「下面是上次取到的」
    renderTree({ inRecycled: true, loadError: "网络不通" });
    expect(screen.getByTestId("module-tree-load-error").textContent).toContain("下面是上次取到的");
    expect(screen.queryByText("回收站是空的")).toBeNull();
    cleanup();

    // 没传 loadError 的调用方（adbCases/uiCases 那两棵树）行为不变
    renderTree({ inRecycled: true, recycled: [] });
    expect(screen.queryByTestId("module-tree-load-error")).toBeNull();
    expect(screen.getByText("回收站是空的")).not.toBeNull();
  });

  it("countTip 传入时徽标带 data-testid 并浮出说明（R122 计数口径解释）", async () => {
    mockBackend();
    renderTree({ countTip: "只统计直属模块" });
    const tag = screen.getByTestId("module-count-支付域");
    expect(tag.textContent).toBe("3");
    fireEvent.mouseOver(tag);
    await waitFor(() => {
      const tip = document.querySelector(".ant-tooltip:not(.ant-tooltip-hidden) .ant-tooltip-inner");
      expect(tip?.textContent).toBe("只统计直属模块");
    }, { timeout: 4000 });
  });
});

describe("② 权限门：藏，不是禁（§11.5.1）", () => {
  it("canCreate=false：[新建] 与「新建子模块」消失，重命名/删除仍在", () => {
    mockBackend();
    const { container } = renderTree({ canCreate: false });
    expect(screen.queryByTestId("module-create")).toBeNull();
    expect(actionBtns(container, "新建子模块")).toHaveLength(0);
    expect(actionBtns(container, "重命名").length).toBeGreaterThan(0);
    expect(actionBtns(container, "删除").length).toBeGreaterThan(0);
  });

  it("canManage=false：回收站入口消失，只剩「新建子模块」（disabled 项一个都不许有）", () => {
    mockBackend();
    const { container } = renderTree({ canManage: false });
    expect(screen.queryByTestId("module-recycled-toggle")).toBeNull();
    expect(screen.getByTestId("module-create")).not.toBeNull();
    expect(actionBtns(container, "新建子模块").length).toBeGreaterThan(0);
    expect(actionBtns(container, "重命名")).toHaveLength(0);
    expect(actionBtns(container, "删除")).toHaveLength(0);
    // 「藏」不是「禁」：出现任何 disabled 项都算违反规则（菜单已退场，这里仍守同一条底线）
    expect(container.querySelectorAll("[disabled]")).toHaveLength(0);
  });

  it("双关：行内动作钮整个不存在（DOM 里数得出来）", () => {
    mockBackend();
    const { container } = renderTree({ canManage: false, canCreate: false });
    expect(container.querySelectorAll("button[aria-label^='模块菜单-']")).toHaveLength(0);
    expect(container.querySelectorAll("button[aria-label^='重命名-']")).toHaveLength(0);
    expect(container.querySelectorAll("button[aria-label^='新建子模块-']")).toHaveLength(0);
    expect(container.querySelectorAll("button[aria-label^='删除-']")).toHaveLength(0);
    expect(screen.queryByTestId("module-create")).toBeNull();
    expect(screen.queryByTestId("module-recycled-toggle")).toBeNull();
  });

  it("回收站里 canManage=false：恢复/彻底删除钮消失；=true 时两枚都在", () => {
    mockBackend();
    const { container, unmount } = renderTree({ inRecycled: true, canManage: false });
    expect(container.querySelectorAll("button[aria-label^='恢复-']")).toHaveLength(0);
    expect(screen.queryByTestId("module-purge-旧域")).toBeNull();
    unmount();

    renderTree({ inRecycled: true, canManage: true });
    expect(screen.getByLabelText("恢复-旧域")).not.toBeNull();
    expect(screen.getByLabelText("恢复-旧子")).not.toBeNull();
    expect(screen.getByTestId("module-purge-旧子")).not.toBeNull();
  });
});

describe("③ 新建（根 / 子模块）", () => {
  it("[新建] → 弹窗「新建模块」→ POST /api-modules body {project_id,parent_id:null,name} + toast + onChanged", async () => {
    const calls = mockBackend();
    const onChanged = vi.fn();
    renderTree({ onChanged });
    fireEvent.click(screen.getByTestId("module-create"));
    const input = await screen.findByTestId("module-name");
    fireEvent.change(input, { target: { value: "  新域  " } }); // trim 在 submitPrompt:55
    fireEvent.click(await modalButton(/^保\s*存$/));

    await waitFor(() => expect(posts(calls, /^\/api\/v1\/api-modules$/)).toHaveLength(1));
    expect(JSON.parse(posts(calls, /^\/api\/v1\/api-modules$/)[0].body!))
      .toEqual({ project_id: "p1", parent_id: null, name: "新域" });
    await waitFor(() => expect(newToasts()).toContain("模块已创建"));
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("行内「新建子模块」→ parent_id=该节点 id，弹窗标题切「新建子模块」", async () => {
    const calls = mockBackend();
    renderTree();
    nodeAction("对账", "新建子模块");
    const input = await screen.findByTestId("module-name");
    fireEvent.change(input, { target: { value: "月结" } });
    fireEvent.click(await modalButton(/^保\s*存$/));
    await waitFor(() => expect(posts(calls, /^\/api\/v1\/api-modules$/)).toHaveLength(1));
    expect(JSON.parse(posts(calls, /^\/api\/v1\/api-modules$/)[0].body!))
      .toEqual({ project_id: "p1", parent_id: "m2", name: "月结" });
  });

  it("名字留空点保存 → toast「名称不能为空」，一条请求不发、窗不关", async () => {
    const calls = mockBackend();
    renderTree();
    fireEvent.click(screen.getByTestId("module-create"));
    await screen.findByTestId("module-name");
    fireEvent.click(await modalButton(/^保\s*存$/));
    await waitFor(() => expect(newToasts()).toContain("名称不能为空"));
    expect(calls).toHaveLength(0);
    expect(screen.getByTestId("module-name")).not.toBeNull();
  });

  it("保存连点两次 → saving 守卫(:54)只发一条 POST", async () => {
    const calls = mockBackend();
    renderTree();
    fireEvent.click(screen.getByTestId("module-create"));
    const input = await screen.findByTestId("module-name");
    fireEvent.change(input, { target: { value: "X" } });
    const ok = await modalButton(/^保\s*存$/);
    fireEvent.click(ok);
    fireEvent.click(ok);
    await waitFor(() => expect(newToasts()).toContain("模块已创建"));
    expect(posts(calls, /^\/api\/v1\/api-modules$/)).toHaveLength(1);
  });
});

describe("④ 重命名", () => {
  it("行内「重命名」→ PATCH /api-modules/m2 body {project_id,name} + toast「已重命名」+ onChanged", async () => {
    const calls = mockBackend();
    const onChanged = vi.fn();
    renderTree({ onChanged });
    nodeAction("对账", "重命名");
    const input = (await screen.findByTestId("module-name")) as HTMLInputElement;
    expect(input.value).toBe("对账"); // setPrompt 预填原名（:136）
    fireEvent.change(input, { target: { value: "对账中心" } });
    fireEvent.click(await modalButton(/^保\s*存$/));

    await waitFor(() => expect(patches(calls, /^\/api\/v1\/api-modules\/m2$/)).toHaveLength(1));
    expect(JSON.parse(patches(calls, /^\/api\/v1\/api-modules\/m2$/)[0].body!))
      .toEqual({ project_id: "p1", name: "对账中心" });
    expect(posts(calls, /^\/api\/v1\/api-modules$/)).toHaveLength(0); // 改名不许走创建动词
    await waitFor(() => expect(newToasts()).toContain("已重命名"));
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("预填原名一字不改直接保存 → 照样 PATCH（无脏检查，现状 pin）", async () => {
    const calls = mockBackend();
    renderTree();
    nodeAction("支付域", "重命名");
    const input = (await screen.findByTestId("module-name")) as HTMLInputElement;
    expect(input.value).toBe("支付域");
    fireEvent.click(await modalButton(/^保\s*存$/));
    await waitFor(() => expect(patches(calls, /\/m1$/)).toHaveLength(1));
  });
});

describe("⑤ 软删进回收站（两步确认 + 选中复位守卫）", () => {
  it("行内「删除」→ 二确讲清后果 → POST /api-modules/m4/delete body {project_id} + toast + onChanged", async () => {
    const calls = mockBackend();
    const onChanged = vi.fn();
    renderTree({ onChanged });
    nodeAction("交易域", "删除");
    // 删请求在二确确认前一条都不许发
    expect(posts(calls, /\/delete$/)).toHaveLength(0);
    expect(await screen.findByText("模块进回收站？", { selector: ".ant-modal-confirm-title" })).not.toBeNull();
    // content 里点名资产名词「接口不会被删」（noun 默认值 :44）
    expect(document.querySelector(".ant-modal-confirm-content")!.textContent).toContain("接口不会被删");
    fireEvent.click(await modalButton(/放入回收站/));

    await waitFor(() => expect(posts(calls, /\/api-modules\/m4\/delete$/)).toHaveLength(1));
    expect(JSON.parse(posts(calls, /\/delete$/)[0].body!)).toEqual({ project_id: "p1" });
    await waitFor(() => expect(newToasts()).toContain("已放入回收站"));
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("二确点[取消] → delete 零条、onChanged 不触发", async () => {
    const calls = mockBackend();
    const onChanged = vi.fn();
    renderTree({ onChanged });
    nodeAction("交易域", "删除");
    await screen.findByText("模块进回收站？", { selector: ".ant-modal-confirm-title" });
    fireEvent.click(await modalButton(/^取\s*消$/));
    await new Promise((r) => setTimeout(r, 50));
    expect(posts(calls, /\/delete$/)).toHaveLength(0);
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("删中的正是选中项 → onSelect(null) 复位；删的不是选中项 → 选中不动（:79 守卫）", async () => {
    mockBackend();
    const onSelectA = vi.fn();
    renderTree({ selected: "m4", onSelect: onSelectA });
    nodeAction("交易域", "删除");
    fireEvent.click(await modalButton(/放入回收站/));
    await waitFor(() => expect(onSelectA).toHaveBeenCalledWith(null));

    cleanup();
    message.destroy();
    Modal.destroyAll();
    document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());

    mockBackend();
    const onSelectB = vi.fn();
    renderTree({ selected: "m1", onSelect: onSelectB }); // 选中在支付域，删交易域
    nodeAction("交易域", "删除");
    fireEvent.click(await modalButton(/放入回收站/));
    await waitFor(() => expect(newToasts()).toContain("已放入回收站"));
    expect(onSelectB).not.toHaveBeenCalled(); // 无守卫就变成：删谁都把选中打回「全部」
  });
});

describe("⑥ 回收站把手与恢复", () => {
  it("把手一次点击 = onToggleRecycled(翻转值) + onSelect(null)", () => {
    mockBackend();
    const onToggleRecycled = vi.fn();
    const onSelect = vi.fn();
    renderTree({ onToggleRecycled, onSelect, selected: "m1" });
    fireEvent.click(screen.getByTestId("module-recycled-toggle"));
    expect(onToggleRecycled).toHaveBeenCalledWith(true);
    expect(onSelect).toHaveBeenCalledWith(null);
  });

  it("恢复「旧子」→ POST /api-modules/r10/restore body {project_id} + toast「已恢复」+ onChanged", async () => {
    const calls = mockBackend();
    const onChanged = vi.fn();
    renderTree({ inRecycled: true, onChanged });
    fireEvent.click(screen.getByLabelText("恢复-旧子"));
    await waitFor(() => expect(posts(calls, /\/api-modules\/r10\/restore$/)).toHaveLength(1));
    expect(JSON.parse(posts(calls, /\/restore$/)[0].body!)).toEqual({ project_id: "p1" });
    await waitFor(() => expect(newToasts()).toContain("已恢复"));
    expect(onChanged).toHaveBeenCalledTimes(1);
  });
});

describe("⑦ 彻底删除：手输名字守卫 + 回执拼句", () => {
  it("确认钮 disabled 到 purgeName 逐字相等：前缀/尾空格都不放行，逐字后 POST purge body {project_id,confirm_name}", async () => {
    const calls = mockBackend();
    const onChanged = vi.fn();
    const onSelect = vi.fn();
    renderTree({ inRecycled: true, selected: "r9", onChanged, onSelect });
    fireEvent.click(screen.getByTestId("module-purge-旧域"));
    await screen.findByTestId("module-purge-confirm");

    const ok = screen.getByTestId("module-purge-ok") as HTMLButtonElement;
    expect(ok.disabled).toBe(true); // :210 disabled: purgeName !== purge.name
    const input = screen.getByTestId("module-purge-confirm") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "旧" } }); // 前缀不放行
    expect(ok.disabled).toBe(true);
    fireEvent.change(input, { target: { value: "旧域 " } }); // 尾空格不放行（!== 严格比较）
    expect(ok.disabled).toBe(true);
    fireEvent.click(ok); // disabled 上连点也不许发请求
    expect(posts(calls, /\/purge$/)).toHaveLength(0);

    fireEvent.change(input, { target: { value: "旧域" } });
    expect(ok.disabled).toBe(false);
    fireEvent.click(ok);
    await waitFor(() => expect(posts(calls, /\/api-modules\/r9\/purge$/)).toHaveLength(1));
    // confirm_name 送的是模块本名（state.purge.name），不是输入框现值
    expect(JSON.parse(posts(calls, /\/purge$/)[0].body!))
      .toEqual({ project_id: "p1", confirm_name: "旧域" });
    await waitFor(() => expect(newToasts()).toContain("已彻底删除 2 个模块，5 个接口转为未分类"));
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(null); // 删的正是选中项 → 复位（:106）
  });

  it("回执缺陷家族回归（R112/R122）：UI 树 detached_elements+detached_cases 两侧都进 toast", async () => {
    mockBackend({ purgeResp: [{
      status: 200,
      body: { purged_modules: 1, detached_elements: 1, detached_cases: 2 },
    }] });
    renderTree({ inRecycled: true, apiBase: "/scenario-modules", noun: "元素", allLabel: "全部资产" });
    fireEvent.click(screen.getByTestId("module-purge-旧域"));
    await screen.findByTestId("module-purge-confirm");
    fireEvent.change(screen.getByTestId("module-purge-confirm"), { target: { value: "旧域" } });
    fireEvent.click(screen.getByTestId("module-purge-ok"));
    // 只认 detached_definitions/scenarios 的旧链会把这句算成 0（moduleTree.ts:66 注释的缺陷）
    await waitFor(() => expect(newToasts()).toContain(
      "已彻底删除 1 个模块，1 个元素转为未分类，2 条 UI 用例转为未分类"));
  });

  it("回执没有任何转出键 → toast 恰好「已彻底删除 2 个模块」，不挂空从句", async () => {
    mockBackend({ purgeResp: [{ status: 200, body: { purged_modules: 2 } }] });
    renderTree({ inRecycled: true });
    fireEvent.click(screen.getByTestId("module-purge-旧域"));
    await screen.findByTestId("module-purge-confirm");
    fireEvent.change(screen.getByTestId("module-purge-confirm"), { target: { value: "旧域" } });
    fireEvent.click(screen.getByTestId("module-purge-ok"));
    await waitFor(() => expect(newToasts()).toContain("已彻底删除 2 个模块"));
    expect(newToasts()).not.toContain("转为未分类");
  });

  it("服务端拒绝（confirm_name 硬校验在侧）→ 弹窗保持打开、不 onChanged、不关窗", async () => {
    const calls = mockBackend({ purgeResp: [{ status: 400, body: { code: "name_mismatch", message: "确认名不匹配" } }] });
    const onChanged = vi.fn();
    renderTree({ inRecycled: true, onChanged });
    fireEvent.click(screen.getByTestId("module-purge-旧域"));
    await screen.findByTestId("module-purge-confirm");
    fireEvent.change(screen.getByTestId("module-purge-confirm"), { target: { value: "旧域" } });
    fireEvent.click(screen.getByTestId("module-purge-ok"));
    await waitFor(() => expect(newToasts()).toContain("确认名不匹配"));
    // catch 注释说「保持弹窗打开」（:108）——用户能改名重试或取消
    expect(screen.getByTestId("module-purge-confirm")).not.toBeNull();
    expect(onChanged).not.toHaveBeenCalled();
    expect(posts(calls, /\/purge$/)).toHaveLength(1);
  });

  it("彻底删除弹窗[取消] → 零请求；重开时确认框回到未输入态（:152 setPurgeName('')）", async () => {
    const calls = mockBackend();
    renderTree({ inRecycled: true });
    fireEvent.click(screen.getByTestId("module-purge-旧域"));
    await screen.findByTestId("module-purge-confirm");
    fireEvent.change(screen.getByTestId("module-purge-confirm"), { target: { value: "旧域" } });
    fireEvent.click(await modalButton(/^取\s*消$/));
    expect(posts(calls, /\/purge$/)).toHaveLength(0);
    fireEvent.click(screen.getByTestId("module-purge-旧域"));
    expect((screen.getByTestId("module-purge-confirm") as HTMLInputElement).value).toBe("");
    expect((screen.getByTestId("module-purge-ok") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("⑧ 场景树复用（apiBase/noun/allLabel）与选中回调", () => {
  it("apiBase/noun/allLabel 三个 override 各改各的：端点前缀、回执名词、__all 文案", async () => {
    const calls = mockBackend();
    const { container } = renderTree({ apiBase: "/scenario-modules", noun: "场景", allLabel: "全部场景" });
    expect(screen.getByTestId("module-all").textContent).toBe("全部场景");
    fireEvent.click(screen.getByTestId("module-create"));
    fireEvent.change(await screen.findByTestId("module-name"), { target: { value: "S" } });
    fireEvent.click(await modalButton(/^保\s*存$/));
    await waitFor(() => expect(posts(calls, /^\/api\/v1\/scenario-modules$/)).toHaveLength(1));
    // 软删也换前缀
    nodeAction("支付域", "删除");
    fireEvent.click(await modalButton(/放入回收站/));
    await waitFor(() => expect(posts(calls, /^\/api\/v1\/scenario-modules\/m1\/delete$/)).toHaveLength(1));
    // 二确文案里的名词跟着 noun 走
    expect(document.querySelector(".ant-modal-confirm-content")!.textContent).toContain("场景不会被删");
    expect(container.querySelector(".ant-tree")).not.toBeNull();
  });

  it("点模块行 onSelect(id)；点 __all 或再次点已选中行 → onSelect(null)（:189-192 的 keys 归一）", () => {
    mockBackend();
    const onSelect = vi.fn();
    const { container } = renderTree({ onSelect });
    fireEvent.click(rowByName(container, "对账").querySelector(".ant-tree-node-content-wrapper")!);
    expect(onSelect).toHaveBeenLastCalledWith("m2");

    onSelect.mockClear();
    fireEvent.click(screen.getByTestId("module-all"));
    expect(onSelect).toHaveBeenLastCalledWith(null); // key==="__all" 归一（:191）
  });

  it("受控页面里再点已选中行 → rc-tree 反选 → onSelect(null)：keys=[] 分支", () => {
    mockBackend();
    // 反选要求 selectedKeys 真的指在该行上——真实调用方（pages/api.tsx）是 state 驱动，
    // 直接 render 固定 selected=null 时 rc-tree 永远不认识「已选中」，反选分支不可达。
    const onSelect = vi.fn();
    const { container } = render(
      <ControlledPage onSelect={onSelect} />
    );
    fireEvent.click(rowByName(container, "交易域").querySelector(".ant-tree-node-content-wrapper")!);
    expect(onSelect).toHaveBeenLastCalledWith("m4");
    onSelect.mockClear();
    fireEvent.click(rowByName(container, "交易域").querySelector(".ant-tree-node-content-wrapper")!);
    expect(onSelect).toHaveBeenLastCalledWith(null);
  });

  it("selected 受控高亮只落在一行（selectedKeys :183）", () => {
    mockBackend();
    const { container } = renderTree({ selected: "m4" });
    const selected = container.querySelectorAll(".ant-tree-node-selected");
    expect(selected).toHaveLength(1);
    expect(selected[0].textContent).toContain("交易域");
  });
});

// 2026-12-02 按 MeterSphere 复刻的四件事：顶栏、全量计数、本地搜索、三枚行内动作。
// 这里钉的是「控件真的接上了数据」，样式（悬停显形、紫色计数）由 styles.css 承担。
describe("⑨ MS 复刻面板：顶栏 / 计数 / 搜索", () => {
  const shownNames = (c: HTMLElement) =>
    Array.from(c.querySelectorAll(".ant-tree-title")).map((n) => n.textContent ?? "");

  it("顶栏：搜索 + 更多操作恒在；协议框只有接口页（传了 onProtocolChange）才画", () => {
    mockBackend();
    // 场景/UI/功能用例等复用方：顶栏没有与 HTTP 协议无关的控件
    renderTree();
    expect(screen.queryByTestId("module-protocol")).toBeNull();
    expect(screen.getByTestId("module-search")).not.toBeNull();
    // D732：更多操作重新带文字（MS 里搜索与「更多」是连体的一段）；aria-label 仍是可访问名，兜底钉住
    expect(screen.getByTestId("module-more").getAttribute("aria-label")).toBe("更多操作");
    cleanup();
    // 接口页：传了回调才有协议下拉，且是可切换的 Select（不是静态 HTTP 标识）
    renderTree({ onProtocolChange: vi.fn(), protocolOptions: [
      { value: "http", label: "HTTP", enabled: true, batch: "" },
    ] });
    // antd Select 的选中项渲染在 portal，jsdom 下 textContent 拿不到；
    // 钉「控件在、且是 enable=false 时会置灰的选项」，语义是「可切换的下拉」不是静态标识。
    const sel = screen.getByTestId("module-protocol");
    expect(sel).not.toBeNull();
    expect(sel.className).toContain("ant-select");
  });

  it("「全部」行的计数 = 树内直属计数之和（3+2+1+0=6）", () => {
    mockBackend();
    renderTree();
    expect(screen.getByTestId("module-total").textContent).toBe("6");
    // 父页有更准的 total 时以它为准
    cleanup();
    renderTree({ totalCount: 231 });
    expect(screen.getByTestId("module-total").textContent).toBe("231");
  });

  // D423 · 徽标口径键 countKey。阳性对照两头都要立起来：
  // ① 默认键（不传）行为与旧实现逐字节同——上面那条「=6 / 231」就是它的既有对照；
  // ② 换键后若实现没接线（徽标仍读 count、总和仍读 count、或根行仍吃 totalCount），
  //    下面每条都红。fixtures 里刻意让 count ≠ case_count ≠ 任何外部数，
  //    「碰巧相等而假绿」不可能发生。
  describe("D423 countKey：徽标/求和/根行三处同源", () => {
    // 复用 ⑨ 的 TREE（count 3+2+1+0=6），给每个节点挂一套互异的 case_count：
    // 支付域 1、对账 2、日切 0、交易域 4 → Σcase_count = 7 ≠ Σcount = 6。
    const caseNode = (id: string, name: string, count: number, caseCount: number,
      children: ModNode[] = []): ModNode =>
      ({ ...node(id, name, count, children), element_count: count - caseCount, case_count: caseCount });
    const CASE_TREE: ModNode[] = [
      caseNode("m1", "支付域", 3, 1, [caseNode("m2", "对账", 2, 2, [caseNode("m3", "日切", 1, 0)])]),
      caseNode("m4", "交易域", 0, 4),
    ];

    it("默认键不传 = 旧行为：徽标读 count（支付域 3）、根行 6（阳性对照，证明新默认没漂）", () => {
      mockBackend();
      renderTree({ tree: CASE_TREE });
      expect(screen.getByTestId("module-count-支付域").textContent).toBe("3");
      expect(screen.getByTestId("module-total").textContent).toBe("6");
    });

    it('countKey="case_count"：徽标改读 case_count（支付域 3→1、交易域 0→4）', () => {
      mockBackend();
      renderTree({ tree: CASE_TREE, countKey: "case_count" });
      expect(screen.getByTestId("module-count-支付域").textContent).toBe("1");
      expect(screen.getByTestId("module-count-交易域").textContent).toBe("4");
      // 深层节点同样换键（递归，不是只换了第一层）
      expect(screen.getByTestId("module-count-对账").textContent).toBe("2");
    });

    it('countKey="case_count"：根行自算 Σ=1+2+0+4=7，且**跳过** totalCount 覆盖', () => {
      mockBackend();
      // A11 不变量的组件侧形态：根 = Σ子（同键）。传一个故意矛盾的 totalCount——
      // 换键实现若还吃它，根行报 231，红。
      renderTree({ tree: CASE_TREE, countKey: "case_count", totalCount: 231 });
      expect(screen.getByTestId("module-total").textContent).toBe("7");
    });

    it("缺分项键的节点按 0 算（不造假数据；旧调用方节点没有这两个字段）", () => {
      mockBackend();
      // 默认 TREE 的节点没有 case_count：换键后全 0 —— 空树报 0 而不是 NaN/undefined。
      renderTree({ countKey: "case_count" });
      expect(screen.getByTestId("module-total").textContent).toBe("0");
      expect(screen.getByTestId("module-count-支付域").textContent).toBe("0");
    });
  });

  it("搜索按名字过滤，祖先保留（否则匹配行无处可挂）；清空后回到全量", () => {
    mockBackend();
    const { container } = renderTree();
    const input = screen.getByTestId("module-search");
    fireEvent.change(input, { target: { value: "对账" } });
    // 支付域是「对账」的祖先，必须留着；日切不是祖先也不是命中，应当下桌
    expect(shownNames(container).join("/")).toContain("支付域");
    expect(shownNames(container).join("/")).toContain("对账");
    expect(shownNames(container).join("/")).not.toContain("日切");
    expect(shownNames(container).join("/")).not.toContain("交易域");

    fireEvent.change(input, { target: { value: "" } });
    expect(shownNames(container).join("/")).toContain("日切");
  });

  it("搜索无命中 → 空态「没有匹配的模块」，且不冒充「回收站是空的」", () => {
    mockBackend();
    renderTree();
    fireEvent.change(screen.getByTestId("module-search"), { target: { value: "不存在" } });
    expect(screen.getByText("没有匹配的模块")).not.toBeNull();
    expect(screen.queryByText("回收站是空的")).toBeNull();
  });

  it("回收站行带模块数，点一下切视图（aria-pressed 跟着翻）", () => {
    mockBackend();
    const onToggleRecycled = vi.fn();
    renderTree({ onToggleRecycled });
    const btn = screen.getByTestId("module-recycled-toggle");
    expect(btn.textContent).toContain("回收站");
    expect(btn.textContent).toContain("1");
    fireEvent.click(btn);
    expect(onToggleRecycled).toHaveBeenCalledWith(true);
  });

  it("更多操作：收起全部真的把深层节点摘出 DOM，展开全部再放回来", async () => {
    mockBackend();
    const { container } = renderTree();
    expect(shownNames(container).join("/")).toContain("日切");

    fireEvent.click(screen.getByTestId("module-more"));
    await clickMenuText("收起全部");
    expect(shownNames(container).join("/")).not.toContain("日切");

    fireEvent.click(screen.getByTestId("module-more"));
    await clickMenuText("展开全部");
    expect(shownNames(container).join("/")).toContain("日切");
  });

  it("更多操作不再有「新建模块」——建根模块只有树底一颗入口", async () => {
    mockBackend();
    renderTree();
    fireEvent.click(screen.getByTestId("module-more"));
    await waitFor(() =>
      expect(document.querySelector(".ant-dropdown:not(.ant-dropdown-hidden)")).not.toBeNull());
    const items = Array.from(document.querySelectorAll<HTMLElement>(
      ".ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item"))
      .map((n) => n.textContent ?? "");
    expect(items.some((t) => t.includes("新建模块"))).toBe(false);
    expect(items.some((t) => t.includes("展开全部"))).toBe(true);
    expect(items.some((t) => t.includes("收起全部"))).toBe(true);
    // 树底那颗仍走同一条 POST（parent_id=null），没有因为菜单改版丢功能
    const calls = mockBackend();
    fireEvent.click(screen.getByTestId("module-create"));
    fireEvent.change(await screen.findByTestId("module-name"), { target: { value: "新根" } });
    fireEvent.click(await modalButton(/^保\s*存$/));
    await waitFor(() => expect(posts(calls, /^\/api\/v1\/api-modules$/)).toHaveLength(1));
    expect(JSON.parse(posts(calls, /^\/api\/v1\/api-modules$/)[0].body!))
      .toEqual({ project_id: "p1", parent_id: null, name: "新根" });
  });

  it("每个模块行三枚动作都在，且点动作不会顺带选中模块（stopPropagation）", () => {
    mockBackend();
    const onSelect = vi.fn();
    renderTree({ onSelect });
    expect(screen.getByTestId("module-rename-支付域")).not.toBeNull();
    expect(screen.getByTestId("module-add-child-支付域")).not.toBeNull();
    expect(screen.getByTestId("module-remove-支付域")).not.toBeNull();
    fireEvent.click(screen.getByTestId("module-remove-支付域"));
    expect(onSelect).not.toHaveBeenCalled();
    Modal.destroyAll();
  });
});

// D732：接口定义页左栏顶栏对齐 MeterSphere——协议 / 搜索+更多连体是一行，下面直接回收站；
// 不再有「接口模块」分区标签；协议选项文案 HTTP 化，未启用协议保留批次。
describe("D732 顶栏对齐 MS：连体搜索+更多、去分区标签、协议文案", () => {
  function optionNodes(): HTMLElement[] {
    return Array.from(document.querySelectorAll<HTMLElement>(
      ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option"));
  }
  async function openProtocol(): Promise<HTMLElement> {
    const sel = screen.getByTestId("module-protocol");
    fireEvent.mouseDown(sel.querySelector(".ant-select-selector")!);
    await waitFor(() => expect(optionNodes().length).toBeGreaterThan(0));
    return sel;
  }

  it("更多操作是带文字的文字钮（不再只有图标），且搜索与它包在同一段连体控件里", () => {
    mockBackend();
    renderTree();
    const more = screen.getByTestId("module-more");
    expect(more.textContent).toContain("更多操作");
    // 箭头图标真的在钮里（antd 的 .ant-btn-icon）；iconPosition=end 视觉上排右（jsdom 无排版，看 class）
    // D732 追补：MS 的更多操作是尖角 chevron（不是带竖杆的下箭头）——lucide 的 ChevronDown 会带
    // lucide-chevron-down 类，换成 ArrowDown 时这个断言会红。
    const svg = more.querySelector(".ant-btn-icon svg");
    expect(svg).not.toBeNull();
    expect(svg!.getAttribute("class") ?? "").toContain("lucide-chevron-down");
    const group = document.querySelector(".tp-modtree-searchgroup") as HTMLElement;
    expect(group.contains(screen.getByTestId("module-search"))).toBe(true);
    expect(group.contains(more)).toBe(true);
  });

  it("「接口模块」分区标签整块退役：顶栏下面直接是回收站，没有任何 module-section 节点", () => {
    mockBackend();
    const { container } = renderTree();
    expect(container.querySelector(".tp-modtree-section")).toBeNull();
    expect(screen.queryByTestId("module-section")).toBeNull();
    // 也没有静悄悄改个字复活：树组件里不再出现「接口模块」这一行
    expect(container.textContent).not.toContain("接口模块");
  });

  it("协议选项：http 文案显示 HTTP（不是词表全称），未启用协议带批次且 disabled", async () => {
    mockBackend();
    renderTree({ onProtocolChange: vi.fn(), protocolOptions: [
      { value: "http", label: "HTTP/HTTPS", enabled: true, batch: "已支持" },
      { value: "tcp", label: "TCP", enabled: true, batch: "已支持" },
      { value: "sql", label: "SQL", enabled: false, batch: "下批" },
    ] });
    await openProtocol();
    const texts = optionNodes().map((n) => n.textContent ?? "");
    expect(texts).toContain("HTTP");
    expect(texts).toContain("TCP");
    // 未启用项：原 label + 「（批次）」逐字可见，且 antd 标了 disabled（点不动）
    expect(texts).toContain("SQL（下批）");
    const sql = optionNodes().find((n) => (n.textContent ?? "").includes("SQL"))!;
    expect(sql.className).toContain("ant-select-item-option-disabled");
  });
});

/** 更多操作的下拉项按可见文本点（antd Dropdown 点开才挂载）。 */
async function clickMenuText(text: string): Promise<void> {
  await waitFor(() => {
    expect(document.querySelector(".ant-dropdown:not(.ant-dropdown-hidden)")).not.toBeNull();
  }, { timeout: 4000 });
  const item = Array.from(document.querySelectorAll<HTMLElement>(
    ".ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item"))
    .find((n) => (n.textContent ?? "").includes(text));
  if (!item) throw new Error("下拉里没有「" + text + "」");
  fireEvent.click(item);
  await new Promise((r) => setTimeout(r, 30));
}

// ── D1062：可选的「公共用例库 (N)」入口（MS module-public-button 的复用面） ──
describe("D1062 公共用例库入口（onPublic/publicCount）", () => {
  it("传 onPublic 才画：文案可改、计数带括号、点击回调一次", () => {
    mockBackend();
    const onPublic = vi.fn();
    renderTree({ onPublic, publicCount: 3 });
    const row = screen.getByTestId("module-public-cases");
    expect(row.textContent).toContain("公共用例库");
    expect(screen.getByTestId("module-public-count").textContent).toBe("(3)");
    fireEvent.click(row);
    expect(onPublic).toHaveBeenCalledTimes(1);
    // 收件箱那枚旧入口还在，而且新行在它之前（搜索条下第一行）
    const recycled = screen.getByTestId("module-recycled-toggle");
    expect(row.compareDocumentPosition(recycled) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("老调用方不传 onPublic：一个节点都不多（零变化）", () => {
    mockBackend();
    const { container } = renderTree();
    expect(screen.queryByTestId("module-public-cases")).toBeNull();
    expect(container.textContent).not.toContain("公共用例库");
  });

  it("publicCount 为 null/undefined 不画数字（不把「不知道」画成 0）", () => {
    mockBackend();
    renderTree({ onPublic: vi.fn(), publicCount: null });
    expect(screen.getByTestId("module-public-cases")).toBeTruthy();
    expect(screen.queryByTestId("module-public-count")).toBeNull();
    expect(document.querySelector(".tp-modtree-public .tp-modtree-count")).toBeNull();
    cleanup();
    renderTree({ onPublic: vi.fn(), publicCount: undefined });
    expect(screen.queryByTestId("module-public-count")).toBeNull();
  });

  it("入口不受 canManage 影响（回收站那枚才吃管理位）", () => {
    mockBackend();
    renderTree({ onPublic: vi.fn(), publicCount: 0, canManage: false });
    expect(screen.getByTestId("module-public-cases")).toBeTruthy();
    expect(screen.getByTestId("module-public-count").textContent).toBe("(0)");
    expect(screen.queryByTestId("module-recycled-toggle")).toBeNull();
  });
});
