// 计划执行配置弹窗（R-6 Task 5）组件测试。
//
// 这个弹窗是**纯展示件**：不读全局身份（`perms` 由父级算好传进来，同 ui/PlanPickerModal），
// 不读路由参数（projectId 由父级传）。测试钉 **29 条腿**（尺子：`grep -c "^  it(" = 29`；
// **下面的编号列表与它逐条一一对应，加腿必须两边一起改** —— 这份列表是本文件的目录，
// 编号对不上时下一个读者会以为有条腿没写，或者反过来去找一条不存在的腿）：
//   ①    有 resource:pool:read → 选择器渲染且预选 = plan.resource_pool_id（并带 enabled_only=true）；
//   ②    无该位 → 选择器**不渲染**（不是 disabled），并点名缺的那枚位
//        （I-5：位名字面量 + `resource:pool:read`，同 PlanPickerModal env 门先例）；
//   ③    池列表空 + **有**新建位 → EmptyState 带「去资源池新建」把手（design §5.6 正向半）；
//   ③b   池列表空 + **无**新建位 → 把手不渲染（不是置灰）且话术改口不支使人去建；
//        I-4：已绑池的空池态 desc 不许出现「不带资源池」（后端是 400 拦截）；
//   ④    池列表取失败 → variant="error" + 重试钮，**与「没有池」是两句不同的话**；
//   ⑤    清空后保存 → planApi.update body 含 resource_pool_set:true, resource_pool_id:null，
//        且 onRun 收到 null（清空是合法值，类型 string | null）；
//   5b.  **池没动就保存 → planApi.update 调用次数为 0**（初值比较，不 PATCH 就不用去撞
//        services.py 的 `plan_update` 里 `if payload.resource_pool_set:` 之内的
//        `ctx.require("resource:pool:read")` 那道条件性读位；无读位的人选择器不渲染，
//        值恒等于初值）。
//   ⑥    换池后保存 → update 收到的 body **恰好**是那两个键（project_id + 池 + 哨兵）和
//        新 id（断内容，不只手次数 —— api/plan.ts 只有一个 update，断方法名抓不到
//        「把池写到别的键上」），且 onRun 收到刚存的池 id（页面靠它 merge 进本地 plan）；
//   ⑥b   PATCH 被拒 → 弹窗留一句后端原话可重试，onRun 不被回调（配置没存上就不交回父级）；
//   ⑦    绑着的池不在列表里（已被删/已停用）→ 一句可观察事实 + 可改绑（不猜是哪一种原因）；
//   ⑧    「执行模式」一格是**只读文本**「串行」，DOM 里不存在 mode 的 radio/select。
//   ⑧b   执行模式 tooltip 上屏的是人话（单进程、一次只跑一条、并行未落地），
//        `worker` / `--pool=solo` 不上屏（M-7：pageCopyVocab 扫不到 tooltip title，
//        只能靠这条腿钉）；
//   R-6-C-1   首帧（池请求未回）不画「还没有可用资源池」，且 boundPoolMissing 也被 loading 挡；
//   R-6-C-1b  重试到请求回来之间仍是 loading 而不是空态；
//   R-6-C-2   用户取消后飞行中的 PATCH 不得再回调 onRun（aliveRef）；
//   R-6-C-3   弹窗开着、父级换新 plan 引用（同 resource_pool_id）：用户刚选的池不被冲回；
//   R-6-I2    绑的池不在列表里但列表非空：那一格仍清得掉，清空真发哨兵 body；
//   R-6-I2b   清空后重开下拉，合成项也跟着撤（同 I-3 的第二面：候选集也要读要提交的值）；
//   R-6-I3    改绑到列表里的池之后「不在可用池列表」要撤掉（钉要提交的值）；
//   R-6-C-4   空池 + 已绑陈旧池：空态交代「这一跑会被拦」，不支使登记这条走不通的路；
//   I-3.   空池 + 已绑陈旧池：空态上有「清除资源池绑定」把手，点它发清空 PATCH 且**零执行**；
//   I-3b.  无 resource:pool:create 时上面那枚把手**仍渲染**（解绑只要读位，不要新建位）；
//   F-1.   清除绑定成功 → onPoolStored(null)（页面靠它把本地 plan 改口；只保存不执行）；
//   F-1b.  清除的 PATCH 被拒 → 错误条留屏，**不**通知父级（没存上的事不许报成功）；
//   F-1c.  清除的 PATCH 飞行中用户关窗 → 窗关之后**仍**通知父级（库里真解开了；刻意与
//        C-2 对 onRun 的约束相反 —— onRun 之后有真投递要拦，这条没有副作用可拦）；
//   F-1d.  清除之后再点「保存并执行」⇒ 基准已跟着改到 null，不把 null 往库里写第二遍；
//   F-1e.  池没动就保存 ⇒ 连 onPoolStored 也不回调（这条通道只报真写进库的那一趟）；
//   F-1f.  改池的 PATCH 飞行中用户取消 ⇒ onRun 被 C-2 拦掉，onPoolStored 仍通知（两半各一）；
//   M-3.   无 resource:pool:read：`plan-run-config-bound` 这一格**存在**、里面有标题没选择器
//        （「这一格对你不开放」与「这一格不存在」是两句话，M-3 裁定补腿而不是摘 testid）。
//
// POST（planApi.execute）不在本弹窗里发：Task 6 的接线（planDetail.tsx）在 onRun()
// 之后自己去 POST（planDetail.tsx:141）。所以这里 `execute` 恒为零调用没有意义，
// 「点保存成功的那条」断言的是 onRun 被回调而不是 execute 被调用 —— 顺序：
// PATCH 存进计划 → 成功 → 交回父级（父级才 POST）。
//
// 断言一律走 `.textContent` 而不是 jest-dom 的 toHaveTextContent（本仓没装那套匹配器，
// 那样写是 TS 报错 + 运行时 undefined，同 reportDetail.test.tsx:425）。
//
// tooltip 只能**全局**查（`.ant-tooltip:not(.ant-tooltip-hidden)`），别照着「只在本弹窗范围内查」写：
// antd 的 Tooltip 默认把浮层挂到 document.body（ConfigProvider 与 ModalShell 都没给
// `getPopupContainer`），弹窗那棵子树里根本没有 `.ant-tooltip` 可查 —— 作用域限定查不到东西，
// 只会得到一条恒红的腿。全局查在这里安全：vitest 每个测试文件一套独立 jsdom document，
// 且 ⑧b 那条一测只 hover 一枚把手。这条由 ⑧b 里的 `closest(...modal) === null` 断言钉住，
// 不再是「听说如此」。（本仓另有 11 个测试文件同样全局查 tooltip，同 EnvPanel.test.tsx:306；
//  且全仓 `grep -rn getPopupContainer src` 只命中本文件这段注释 ⇒ 没有任何地方改过默认容器。）
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ApiErr } from "../../api/client";
import type { PlanDetail } from "../../api/plan";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

const update = vi.fn();
const pools = vi.fn();

vi.mock("../../api/plan", async (importOriginal) => {
  const orig = await importOriginal<typeof import("../../api/plan")>();
  return {
    ...orig,
    planApi: { ...orig.planApi, update: (...a: unknown[]) => update(...a) },
  };
});

vi.mock("../../api/platformOps", async (importOriginal) => {
  const orig = await importOriginal<typeof import("../../api/platformOps")>();
  return {
    ...orig,
    platformOpsApi: { ...orig.platformOpsApi, pools: (...a: unknown[]) => pools(...a) },
  };
});

import { RunConfigModal } from "./runConfigModal";

/** Pool 夹具（web/src/api/platformOps.ts Pool 镜像；id 是 string）。 */
function pool(over: Partial<{ id: string; name: string; kind: string; enabled: boolean }> = {}) {
  return { id: "pool-1", project_id: "p1", name: "本地池", kind: "local",
    description: null, capacity: 4, enabled: true,
    created_by: "u1", created_at: null, updated_at: null, ...over };
}

function plan(over: Partial<PlanDetail> = {}): PlanDetail {
  return { id: "plan-1", project_id: "p1", name: "结算回归", description: null, archived: false,
    created_by: null, updated_by: null, created_at: null, updated_at: null, ...over };
}

/** 打开池下拉并点选某个池（按选项文本子串匹配）。antd 的选项要点
 *  `.ant-select-item-option-content` 那层（`fireEvent.click`），不是 mouseDown 选项本身
 *   —— 同 PlanPickerModal.test.tsx:248-249 的既有写法；选项文本是「名字（类型）」，所以
 *   按名字子串找，命中即点。下拉是门户渲染，等它出现用有次数上限的轮询（not waitFor）。 */
async function pickPoolOption(name: string): Promise<void> {
  const selectNode = screen.getByTestId("plan-run-config-pool");
  fireEvent.mouseDown(selectNode.querySelector(".ant-select-selector") as Element);
  const opt = await waitForText(name);
  fireEvent.click(opt);
}

function renderModal(over: Partial<React.ComponentProps<typeof RunConfigModal>> = {}): void {
  render(
    <MemoryRouter>
      <RunConfigModal open plan={plan()} projectId="p1" perms={["resource:pool:read"]}
        onClose={() => {}} onRun={() => {}} {...over} />
    </MemoryRouter>,
  );
}

// M-1：统一用 getByTestId —— 若一枚 testid 被渲染出两份，getAllByTestId 会把两句拼起来
// 放行（假绿）；getByTestId 直接抛「multiple elements」，让重复渲染这件事自己红。
const textOf = (testId: string): string =>
  screen.getByTestId(testId).textContent ?? "";

/** antd `message` 的门户文本（`.ant-message` 挂在 body 上，不在弹窗子树里）。
 *  只读这一层，不读 `document.body`：body 里连弹窗自身都在，任何「屏上有某三个字」的断言
 *  拿 body 量都会恒真。手法同 api/EnvPanel.test.tsx:209。 */
const toastText = (): string =>
  Array.from(document.querySelectorAll(".ant-message")).map((n) => n.textContent).join("|");

/** 本次动作**新增**的那几声 toast（多重集差集：按出现次数抵掉快照里已有的）。
 *  为什么需要它，而不是直接用上面的 `toastText()`：antd v5 的 message 门户由自己那棵 root 挂在
 *  `document.body` 上，RTL 的 `cleanup()` 卸载不到它，而 `src/test.setup.ts` 又把 antd 的
 *  message 定时器关掉了（否则全绿也退出码 1）⇒ 一声 `已清除` 会留在 DOM 里直到整个文件跑完。
 *  实测形状：F-1 排在 I-3 之后，I-3 已经喊过一声「已清除该计划的资源池绑定」，
 *  直接 `waitForCondition(toastText().includes("已清除"))` 会**立刻**因为上一腿那声而放行
 *  （假绿），而反向断言 `not.toContain("已清除")` 会因为同一声而**恒红**。
 *  所以：正着等要用差集（`waitForCondition(newToasts(snap).includes…)`），反着钉也要用差集。
 *  用法固定两拍：动作**之前** `const snap = toastSnap()`，动作之后比差集。 */
const toastSnap = (): string[] =>
  Array.from(document.querySelectorAll(".ant-message-notice-content"))
    .map((n) => n.textContent ?? "");
const newToasts = (before: string[]): string[] => {
  const out = toastSnap();
  for (const b of before) {
    const i = out.indexOf(b);
    if (i >= 0) out.splice(i, 1);
  }
  return out;
};

/** 当前**可见**下拉里的候选项文本，按渲染顺序。
 *  必须排掉 `.ant-select-dropdown-hidden`：antd 关掉下拉只是把它隐藏，门户节点连同上一次的
 *  选项仍留在 DOM 里 —— 直接全局扫 `.ant-select-item-option-content` 会把上一次那枚已经不该
 *  存在的合成项也算进来，于是「清空后这一项没了」这条断言会红在不该红的地方。 */
const optionTexts = (): string[] =>
  Array.from(document.querySelectorAll(
    ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content",
  )).map((e) => e.textContent ?? "");

beforeEach(() => {
  cleanup();
  update.mockReset();
  pools.mockReset();
});

afterEach(cleanup);

describe("R-6 执行配置弹窗", () => {
  it("① 有 resource:pool:read：选择器渲染，预选值 = plan.resource_pool_id，且池请求带 enabled_only=true", async () => {
    pools.mockResolvedValue({ items: [pool()] });
    renderModal({ plan: plan({ resource_pool_id: "pool-1" }) });
    await waitForSelector("plan-run-config-pool");
    expect(screen.getByTestId("plan-run-config-pool")).not.toBeNull();
    expect(pools).toHaveBeenCalledWith("p1", undefined, true);
    // 预选值呈现为「名字（类型）」而不是空占位
    expect(textOf("plan-run-config-pool").includes("本地池")).toBe(true);
  });

  it("② 无 resource:pool:read：选择器不渲染（不是 disabled），并说明为什么", () => {
    renderModal({ perms: ["testplan:plan:read"] });
    expect(screen.queryByTestId("plan-run-config-pool")).toBeNull();
    const note = screen.getByTestId("plan-run-config-pool-note");
    // I-5：缺失位必须点名字面量（用户拿去找管理员的那枚位），同
    // ui/PlanPickerModal.tsx:354 / pages/planDetail/linkPicker.tsx:259 的 env 门先例
    expect(note.textContent).toContain("resource:pool:read");
    expect(pools).not.toHaveBeenCalled(); // 不渲染 = 那条请求也不该发
  });

  it("③ 池列表取到但为空 + 有新建位：EmptyState 带「去资源池新建」把手（design §5.6 的正向半）", async () => {
    pools.mockResolvedValue({ items: [] });
    renderModal({ perms: ["resource:pool:read", "resource:pool:create"],
                  plan: plan({ resource_pool_id: "pool-x" }) });
    await waitForSelector("plan-run-config-pool-empty");
    expect(textOf("plan-run-config-pool-empty")).toContain("还没有可用资源池");
    expect(screen.getByTestId("plan-run-config-pool-create").textContent).toContain("去资源池新建");
  });

  it("③b 池列表取到但为空 + 无新建位：把手**不渲染**（不是置灰），空态话术改口不支使人去建", async () => {
    // design §5.6「有 resource:pool:create 才渲染这一句」+ 本仓口径「无权限的按钮不渲染」。
    // 反例形状：给没有新建位的人摆一枚点得开、进去又建不了的钮 = 假门；
    // 以及对着他讲「先到资源池页登记一个」= 把他支使到一扇打不开的门。
    pools.mockResolvedValue({ items: [] });
    // I-4：计划**已绑池**（池在列表里找不到）= 硬 400 之前那屏。desc 不许出现
    // 「不带资源池」那句假话（后端此刻会拿 plan_record.resource_pool_id 去 _verify_pool 并
    // 400，不是「不带」；同一屏的 boundPoolMissing 警告已经说了「不在列表里」）。
    renderModal({ perms: ["resource:pool:read"], plan: plan({ resource_pool_id: "pool-x" }) });
    await waitForSelector("plan-run-config-pool-empty");
    expect(screen.queryByTestId("plan-run-config-pool-create")).toBeNull();
    // 空态本身照样在（三态不混用：这确实是「取到但为空」，不是错误也不是无权限整块消失）
    expect(textOf("plan-run-config-pool-empty")).toContain("还没有可用资源池");
    // 只留正向「可请管理员先登记一个」一条：原来那条负向
    // not.toContain("先到资源池页登记") 与它钉的是**同一味**（把「先到资源池页登记」
    // 写进这一分支，正向负向会同时红两次）。M-4 裁定去冗余 —— 负向断言只留给真正会被
    // 合并的两态（腿 ④⑦ 那两条是真的，没动）。
    expect(textOf("plan-run-config-pool-empty")).toContain("可请管理员先登记一个");
    // I-4：空池 + 已绑池这屏**不许**出现「不带资源池」（后端是 400 拦截，这句说反了）
    expect(textOf("plan-run-config-pool-empty")).not.toContain("不带资源池");
  });

  it("④ 池列表取失败：variant=error + 重试钮，说的是「没取到」不是「没有池」，重试真重发", async () => {
    pools.mockRejectedValueOnce(new ApiErr("boom", "资源池服务暂不可用", 503))
      .mockResolvedValueOnce({ items: [pool()] });
    renderModal();
    await waitForSelector("plan-run-config-pool-error");
    expect(textOf("plan-run-config-pool-error")).toContain("资源池清单没取到");
    expect(textOf("plan-run-config-pool-error")).not.toContain("还没有");
    // M-2：钉 variant="error" 本身 —— StateView 对外把 error 落在 `.tp-empty-icon` 上
    // 的 `color: var(--tp-func-error)`（StateView.tsx:41，仅 kind==="error" 才给）。
    // 用组件自己的契约面，不造 `.anticon-*` 那种风一吹就断的选择器。
    const errorIcon = document.querySelector(
      '[data-testid="plan-run-config-pool-error"] .tp-empty-icon') as HTMLElement | null;
    expect(errorIcon).not.toBeNull();
    expect(errorIcon!.style.color).toBe("var(--tp-func-error)");
    fireEvent.click(screen.getByTestId("plan-run-config-pool-retry"));
    // 重试会把同一句话换成一个能选的下拉
    await waitForSelector("plan-run-config-pool");
    expect(pools).toHaveBeenCalledTimes(2);
  });

  it("⑤ 清空（点 clear）后保存：planApi.update body 含 resource_pool_set:true, resource_pool_id:null，成功后才 onRun", async () => {
    update.mockResolvedValue(plan());
    const onRun = vi.fn();
    pools.mockResolvedValue({ items: [pool({ id: "pool-1" }), pool({ id: "pool-2", name: "压测池", kind: "api" })] });
    const p = plan({ resource_pool_id: "pool-1" });
    renderModal({ plan: p, onRun });
    await waitForSelector("plan-run-config-pool");
    // 清空：选中的池有值 → .ant-select-clear 出现（allowClear）
    const selectNode = screen.getByTestId("plan-run-config-pool");
    fireEvent.mouseDown(selectNode.querySelector(".ant-select-clear") as Element);
    fireEvent.click(screen.getByTestId("plan-run-config-ok"));
    await waitForCondition(() => update.mock.calls.length === 1);
    const body = update.mock.calls[0][1] as Record<string, unknown>;
    expect(body).toEqual({
      project_id: "p1",
      resource_pool_set: true, resource_pool_id: null,
    });
    expect(onRun).toHaveBeenCalledTimes(1);
    // onRun 收到的是「这一刻要交出去的池 id」：清空 ⇒ null（不带池跑是合法值，类型是
    // string | null 而不是 string —— 页面 runFromConfig 靠它 merge 进本地 plan）。
    expect(onRun).toHaveBeenCalledWith(null);
    // POST 不是这枚弹窗发（Task 6 接线在 onRun 之后自己做），见文件头。
  });

  it("5b 池没动就保存：planApi.update 调用次数为 0（初值比较，别拿 dirty 标志）", async () => {
    pools.mockResolvedValue({ items: [pool({ id: "pool-1" })] });
    const onRun = vi.fn();
    renderModal({ plan: plan({ resource_pool_id: "pool-1" }), onRun });
    await waitForSelector("plan-run-config-pool");
    // 打开弹窗 → 什么都不改 → 直接保存：池那一格等于初值，不该 PATCH
    fireEvent.click(screen.getByTestId("plan-run-config-ok"));
    await waitForCondition(() => onRun.mock.calls.length === 1);
    expect(update).not.toHaveBeenCalled();
  });

  it("⑥ 换池后保存：update 收到的 body 恰好 {project_id, resource_pool_set:true, resource_pool_id:新池}（断内容不只手次数）", async () => {
    // 把已绑的池（pool-1）换成另一个（pool-2）再保存 —— 断 update 收到的 body **内容**，
    // 而不是断调用次数：api/plan.ts 只有一个 update，断方法名抓不到「把池写到别的键上」。
    update.mockResolvedValue(plan());
    const onRun = vi.fn();
    pools.mockResolvedValue({ items: [pool({ id: "pool-1" }), pool({ id: "pool-2", name: "压测池", kind: "api" })] });
    renderModal({ plan: plan({ resource_pool_id: "pool-1" }), onRun });
    await waitForSelector("plan-run-config-pool");
    await pickPoolOption("压测池");
    fireEvent.click(screen.getByTestId("plan-run-config-ok"));
    await waitForCondition(() => update.mock.calls.length === 1);
    // 内容断言：body 恰好是那两个键（project_id + 池 + 哨兵），池写对了地方、键没多没少
    const body = update.mock.calls[0][1] as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["project_id", "resource_pool_id", "resource_pool_set"]);
    expect(body.project_id).toBe("p1");
    expect(body.resource_pool_set).toBe(true);
    expect(body.resource_pool_id).toBe("pool-2");
    expect(onRun).toHaveBeenCalledTimes(1);
    // onRun 收到的是刚存的那个池 id（pool-2）—— 页面靠它把刚存的值 merge 进本地 plan，
    // 重开弹窗的预选才不会撒谎（planDetail.test.tsx ⑳i 钉的就是这半）。
    expect(onRun).toHaveBeenCalledWith("pool-2");
  });

  it("⑥b PATCH 被拒：弹窗留一句原话可重试，且 onRun 不被回调（配置没存上就不交回父级）", async () => {
    // 换池才可能触发 PATCH；PATCH 失败 → save-error 出现，POST 没发起（parent 没接到 onRun）。
    update.mockRejectedValue(new ApiErr("bad_pool", "绑定的资源池已被停用，请重新选择", 400));
    const onRun = vi.fn();
    pools.mockResolvedValue({ items: [pool({ id: "pool-1" }), pool({ id: "pool-2", name: "压测池", kind: "api" })] });
    renderModal({ plan: plan({ resource_pool_id: "pool-1" }), onRun });
    await waitForSelector("plan-run-config-pool");
    await pickPoolOption("压测池");
    fireEvent.click(screen.getByTestId("plan-run-config-ok"));
    await waitForSelector("plan-run-config-save-error");
    // 后端原话回显
    expect((screen.getByTestId("plan-run-config-save-error").textContent ?? ""))
      .toContain("绑定的资源池已被停用");
    // 配置没存上 → 不允许开跑
    expect(onRun).not.toHaveBeenCalled();
  });

  it("⑦ 绑着的池在可用列表里找不到：说可观察事实 + 能改绑，不猜是被删还是被停用", async () => {
    pools.mockResolvedValue({ items: [pool({ id: "pool-2", name: "压测池", kind: "api" })] });
    renderModal({ plan: plan({ resource_pool_id: "pool-1" }) });
    await waitForSelector("plan-run-config-pool-missing");
    const words = textOf("plan-run-config-pool-missing");
    expect(words).toContain("计划绑定的资源池不在可用池列表里");
    expect(words).not.toContain("已删除");
    expect(words).not.toContain("已停用");
    // 仍能改绑：警告上方就是选择器，点开能选 pool-2（异步渲染，等它出来）
    await waitForSelector("plan-run-config-pool");
    await pickPoolOption("压测池");
  });

  it("⑧ 执行模式是只读文本「串行」：DOM 里没有 mode 的 radio/select 把手", async () => {
    pools.mockResolvedValue({ items: [] });
    renderModal();
    await waitForSelector("plan-run-config-mode-value");
    expect(textOf("plan-run-config-mode").includes("串行")).toBe(true);
    // 模式单元里没有任何下拉/单选把手（antd Select 渲染 .ant-select，不是原生 <select>）
    const modeNode = screen.getByTestId("plan-run-config-mode");
    expect(modeNode.querySelector(".ant-select")).toBeNull();
    expect(modeNode.querySelector('input[type="radio"]')).toBeNull();
    // 整个弹窗里唯一的下拉就是资源池那一个（空池态连它都没有——加一个 mode 选择器就会在这红）
    expect(document.querySelectorAll('[data-testid="plan-run-config-modal"] .ant-select').length).toBe(0);
  });

  it("⑧b 执行模式 tooltip 上屏的是人话（单进程、一次只跑一条、并行未落地），worker/--pool=solo 不上屏", async () => {
    // M-7：tooltip 不许删（design §5.6 要带依据 tooltip），但界面文案得是人话——
    // `worker` 与 `--pool=solo` 属「只泄漏、不交流」的内部实现名（pageCopyVocab 表头判据），
    // 只留在紧邻注释里当依据。pageCopyVocab 扫不到 tooltip title（不在五个 desc 槽），
    // 所以这句只能靠测试钉。手法同 EnvPanel.test.tsx:396-413：hover 后查
    // `.ant-tooltip:not(.ant-tooltip-hidden)`，非 waitFor（本文件助手 waitForCondition）。
    pools.mockResolvedValue({ items: [] });
    renderModal();
    await waitForSelector("plan-run-config-mode-value");
    const node = screen.getByTestId("plan-run-config-mode-value");
    fireEvent.mouseOver(node);
    fireEvent.mouseEnter(node);
    const visibleTips = () => Array.from(
      document.querySelectorAll(".ant-tooltip:not(.ant-tooltip-hidden) .ant-tooltip-inner"),
    ).map((n) => n.textContent ?? "").join("|");
    await waitForCondition(() => visibleTips().includes("当前执行器单进程运行"), "执行模式 tooltip 上屏");
    // 把「为什么只能全局查」这件事钉成事实，而不是留在表头当一句没人验过的规矩：
    // antd 的 Tooltip 默认门户挂在 document.body 上（ConfigProvider 没给 getPopupContainer，
    // ModalShell 也没给），**不在**弹窗那棵 DOM 里 ⇒ 想「只在本弹窗范围内查」物理上查不到东西。
    // 全局查在这里是安全的：vitest 每个测试文件一套独立 jsdom document，本文件这一测里
    // hover 过的只有模式那一格，可见的 tooltip 就这一枚（下面两条 not.toContain 顺带兜住串味）。
    const tipNode = document.querySelector(".ant-tooltip:not(.ant-tooltip-hidden)") as HTMLElement;
    expect(tipNode.closest('[data-testid="plan-run-config-modal"]')).toBeNull();
    expect(visibleTips()).toContain("并行能力尚未落地");
    expect(visibleTips()).toContain("一次只跑一条");
    expect(visibleTips()).not.toContain("worker");
    expect(visibleTips()).not.toContain("--pool=solo");
  });

  it("R-6-C-1 首帧（池请求未回）不画「还没有可用资源池」，也不闪「绑定池不在列表」；重试途中同样", async () => {
    // 复现 C-1：pools 初值 []，渲染门 options.length===0 ⇒ 同步首帧即画空态，而请求还在路上。
    pools.mockImplementation(() => new Promise(() => {})); // 永不 resolve
    renderModal({ plan: plan({ resource_pool_id: "pool-1" }) });
    // 永远飞行的首帧：空态不该出现
    expect(screen.queryByTestId("plan-run-config-pool-empty")).toBeNull();
    // 已绑池 + 请求没回来 ⇒「不在可用池列表」这句也不是这时候该说的（boundPoolMissing 也被 loading 挡）
    expect(screen.queryByTestId("plan-run-config-pool-missing")).toBeNull();
    // 得有个「正在取」的位（仿 PlanPickerModal 的 Spin，testId 按本文件新建）
    expect(screen.getByTestId("plan-run-config-pool-loading")).not.toBeNull();
  });

  it("R-6-C-1b 点「重试」到请求回来之间，画面仍是 loading 而不是空态", async () => {
    // 第二个触发点：重试路径同步把 poolsError 置 false，而 pools 仍是 [] ⇒ 也会闪空态。
    pools.mockRejectedValueOnce(new ApiErr("boom", "资源池服务暂不可用", 503))
      .mockImplementation(() => new Promise(() => {}));
    renderModal();
    await waitForSelector("plan-run-config-pool-error");
    fireEvent.click(screen.getByTestId("plan-run-config-pool-retry"));
    // 重试把错误清零、请求重新起飞：此时应回到「正在取」而不是空态
    expect(screen.queryByTestId("plan-run-config-pool-empty")).toBeNull();
    expect(screen.getByTestId("plan-run-config-pool-loading")).not.toBeNull();
  });

  it("R-6-C-2 用户取消后，飞行中的 PATCH 不得再回调 onRun（取消了一次执行不能还执行了）", async () => {
    let release!: () => void;
    update.mockImplementation(() => new Promise<void>((res) => { release = res; }));
    const onRun = vi.fn();
    const onClose = vi.fn();
    pools.mockResolvedValue({ items: [pool({ id: "pool-1" }), pool({ id: "pool-2", name: "压测池", kind: "api" })] });
    const { rerender } = render(
      <MemoryRouter>
        <RunConfigModal open plan={plan({ resource_pool_id: "pool-1" })} projectId="p1"
          perms={["resource:pool:read"]} onClose={onClose} onRun={onRun} />
      </MemoryRouter>,
    );
    await waitForSelector("plan-run-config-pool");
    await pickPoolOption("压测池");
    fireEvent.click(screen.getByTestId("plan-run-config-ok"));     // PATCH 挂起
    fireEvent.click(screen.getByTestId("plan-run-config-cancel")); // 用户取消
    expect(onClose).toHaveBeenCalled();
    // 真实接线里父级接到 onClose 会把 open 置 false；这里用 rerender 模拟（onClose stub
    // 自己不会动 props.open，单单断言 onClose 被点不会翻 aliveRef）
    act(() => {
      rerender(
        <MemoryRouter>
          <RunConfigModal open={false} plan={plan({ resource_pool_id: "pool-1" })} projectId="p1"
            perms={["resource:pool:read"]} onClose={onClose} onRun={onRun} />
        </MemoryRouter>,
      );
    });
    release();                                                      // 挂起的 PATCH 这时才回来
    await waitForCondition(() => update.mock.calls.length === 1);
    // PATCH 确实发出去且成功了，但弹窗已关 ⇒ onRun 不许再被回调
    expect(onRun).not.toHaveBeenCalled();
  });

  it("R-6-C-3 弹窗开着、父级换新 plan 引用（同 resource_pool_id）：用户刚选的池不被冲回，保存仍带改后的 id", async () => {
    update.mockResolvedValue(plan());
    const onRun = vi.fn();
    pools.mockResolvedValue({ items: [pool({ id: "pool-1" }), pool({ id: "pool-2", name: "压测池", kind: "api" })] });
    const { rerender } = render(
      <MemoryRouter>
        <RunConfigModal open plan={plan({ resource_pool_id: "pool-1" })} projectId="p1"
          perms={["resource:pool:read"]} onClose={() => {}} onRun={onRun} />
      </MemoryRouter>,
    );
    await waitForSelector("plan-run-config-pool");
    await pickPoolOption("压测池"); // 用户改绑 pool-2
    // 父级 setPlan({...plan, ...})：resource_pool_id 一字未变，但引用换了（Task 6 的自然写法）
    act(() => {
      rerender(
        <MemoryRouter>
          <RunConfigModal open plan={plan({ resource_pool_id: "pool-1" })} projectId="p1"
            perms={["resource:pool:read"]} onClose={() => {}} onRun={onRun} />
        </MemoryRouter>,
      );
    });
    // 改绑的池还显示着（选择器 value 仍是「压测池」）
    expect(textOf("plan-run-config-pool").includes("压测池")).toBe(true);
    fireEvent.click(screen.getByTestId("plan-run-config-ok"));
    await waitForCondition(() => update.mock.calls.length === 1);
    const body = update.mock.calls[0][1] as Record<string, unknown>;
    expect(body.resource_pool_id).toBe("pool-2"); // 存的是用户改后的池，不是被冲回的计划现值
  });

  it("R-6-I2 绑的池不在列表里、但列表非空：那一格仍要清得掉 —— 清空真发出哨兵 body", async () => {
    // 失效形状（I-2）：pool-x 不在 items 里 ⇒ options 里没有这一项，而 value 又被强制成
    // undefined（「列表里没有就不显示」），于是那一格显示成空的、✕ 也不出现（antd 的 clear
    // 只在**有值**时渲染）—— 警告说「请重新选择」，指的把手恰恰清不掉。列表为空时走的是另一
    // 个分支（只有 EmptyState、根本没有下拉），所以这条必须给一个**非空**列表才量得到。
    //
    // 判据落在**发出的请求 body**，不落「✕ 渲染了没有」：把手在不在是实现细节，用户要的结果
    // 是「这条绑定真的被清掉」（同 design 勘误：钉结果不钉手势）。
    update.mockResolvedValue(plan());
    const onRun = vi.fn();
    pools.mockResolvedValue({ items: [pool({ id: "pool-a", name: "本地池" })] });
    renderModal({ plan: plan({ resource_pool_id: "pool-x" }), onRun });
    await waitForSelector("plan-run-config-pool-missing");
    await waitForSelector("plan-run-config-pool");
    const clear = screen.getByTestId("plan-run-config-pool").querySelector(".ant-select-clear");
    if (!clear) throw new Error("已绑的池不在列表里时那一格没有 clear 把手 ⇒ 用户清不掉（I-2）");
    // 那一格显示的话也要钉住：合成选项的 label 是**上屏文案**，而 `pageCopyVocab` 只扫五处
    // `desc` 槽、扫不到 Select 的 label（同 M-7 对 tooltip title 的结论：门不管的文案只能测试钉）。
    // 钉的是「不许把这一格编成『已删除/已停用』」——可用清单是 enabled_only 取的，这两种原因
    // 在界面上分不出来，挑一个就是撒谎（design §5.3 把分辨这两种原因交给后端 _verify_pool）。
    const shown = textOf("plan-run-config-pool");
    expect(shown).toContain("不在可用列表");
    expect(shown).not.toContain("已删除");
    expect(shown).not.toContain("已停用");
    fireEvent.mouseDown(clear);
    // 清空之后「不在可用池列表」这句也该撤掉（它钉的是要提交的值，见 R-6-I3）
    expect(screen.queryByTestId("plan-run-config-pool-missing")).toBeNull();
    fireEvent.click(screen.getByTestId("plan-run-config-ok"));
    await waitForCondition(() => update.mock.calls.length === 1);
    expect(update.mock.calls[0][1]).toEqual({
      project_id: "p1",
      resource_pool_set: true, resource_pool_id: null,
    });
    expect(onRun).toHaveBeenCalledTimes(1);
  });

  it("R-6-I2b 清空之后再打开下拉：那枚合成项要跟着走（不许留下「点了就把幽灵池绑回去」的一项）", async () => {
    // 这条钉的是**同一件事的第二面**：I-3 说警告要跟着 `selected` 撤掉，这里说下拉里的合成项
    // 也要跟着撤。清空之后如果那一枚还留着，用户看到的是一句已经不成立的「不在可用列表」
    // 还挂在候选里，点一下就又把那个不可用的池绑回去了 —— 与他刚刚做的「清空」正相反。
    // 先正向证明它**在**（否则下面的「不在」是恒真的空话，这是本仓 M-4 说的那件事）。
    update.mockResolvedValue(plan());
    pools.mockResolvedValue({ items: [pool({ id: "pool-a", name: "本地池" })] });
    renderModal({ plan: plan({ resource_pool_id: "pool-x" }) });
    await waitForSelector("plan-run-config-pool");
    const selNode = screen.getByTestId("plan-run-config-pool");
    fireEvent.mouseDown(selNode.querySelector(".ant-select-selector") as Element);
    await waitForText("不在可用列表");
    expect(optionTexts()).toEqual([expect.stringContaining("不在可用列表"), "本地池（本地）"]);
    // 清空（顺序要紧：先让下拉开着证明有这一项，再清 —— 清完再开一次，量的是重开后的候选集）。
    // 前提：本腿依赖 antd 的 clear **不关**下面板 —— 若哪天 clear 把面板关了，下面这枚
    // mouseDown 会变成开面板而不是「保持开着再量一遍」，optionTexts() 量的候选集时机就变了，
    // 这条的重量就落到「重开后面板里还有没有合成项」上，前提要跟着改。钉法：断言集本身是
    // 活的（清空后合成项从候选集撤掉），面板开闭细节不改变它的真值 —— 但前提变了要点醒。
    fireEvent.mouseDown(selNode.querySelector(".ant-select-clear") as Element);
    fireEvent.mouseDown(screen.getByTestId("plan-run-config-pool").querySelector(".ant-select-selector") as Element);
    await waitForCondition(() => optionTexts().length > 0, "清空后下拉重新有候选项");
    expect(optionTexts()).toEqual(["本地池（本地）"]);
    // 清空后这一格是空的（placeholder），不是「已清掉的那个池的名字」
    expect(textOf("plan-run-config-pool")).not.toContain("不在可用列表");
  });

  it("R-6-I3 改绑到列表里的池之后，「不在可用池列表」这句要撤掉（钉的是要提交的值，不是计划初值）", async () => {
    // 失效形状（I-3）：boundPoolMissing 读的是 openPlan.resource_pool_id（计划**初值**），
    // 于是用户已经改绑到一个正经存在的池、警告还挂在上面，说一个当下已经不成立的事实。
    pools.mockResolvedValue({ items: [pool({ id: "pool-2", name: "压测池", kind: "api" })] });
    renderModal({ plan: plan({ resource_pool_id: "pool-1" }) });
    await waitForSelector("plan-run-config-pool-missing");
    await pickPoolOption("压测池");
    expect(screen.queryByTestId("plan-run-config-pool-missing")).toBeNull();
  });

  it("R-6-C-4 空池 + 已绑陈旧池：空态要交代「这一跑会被拦」，不说「登记好再回来选」（登记≠解开这一跑）", async () => {
    // 这条腿的成因：C 段把 boundPoolMissing 改读 selected 之后，「清单为空 + 计划还绑着
    // 一个不可用的池」这一屏同时亮着警告（会被拦）和空态那句「登记一个再回来选」——后半句
    // 是条走不通的路：登记一个新池**不会**解开计划上那个陈旧绑定，直接点执行仍吃后端的 400
    // （design §5.3：陈旧绑定硬拦，不「照跑但报告里说一句」）。
    // 判据是屏上的话，不是新增把手：这一屏能给出的两条真出路是「登记/请管理员登记」与
    // 「改绑」（下一跑解开），两条都要在；「把这一跑放过去」的清空把手**没有**，
    // 所以文案也不许承诺它（承诺一个屏上没有的把手是另一种假话）。
    pools.mockResolvedValue({ items: [] });
    renderModal({ perms: ["resource:pool:read"], plan: plan({ resource_pool_id: "pool-x" }) });
    await waitForSelector("plan-run-config-pool-empty");
    const words = textOf("plan-run-config-pool-empty");
    expect(words).toContain("还没有可用资源池");          // 空态本身还在（三态不混用）
    expect(words).toContain("可请管理员先登记一个");        // 这条路对没有新建位的人是真的
    expect(words).toContain("会被拦");                     // 会被拦 = design §5.3 的事实
    expect(words).not.toContain("再回来选");               // 登记 ≠ 解开这一跑，别支使死路
    expect(words).not.toContain("不带资源池");             // I-4 那条禁令在这屏同样成立
  });

  // ── I-3：空清单 + 已绑不可用的池 = 死路，必须有解绑把手 ──────────────────────
  // 这一族的成因（终审 I-3）：合成选项被 `pools.length > 0` 闸掉，而清单为空走的是**另一个
  // 分支**（只有 EmptyState、压根没有下拉）⇒ 那一屏既清不掉也改绑不了，下一次投递照样被后端
  // 硬 400。裁定是**补把手**：在空态上加 `secondary=`「清除资源池绑定」，走**已有的**那条
  // PATCH 通道（哨兵 `resource_pool_set: true` + `null`），点完**只保存并给一句已清除的反馈，
  // 不触发执行** —— 用户点的是「清除」，不是「执行」；这一屏那颗主按钮的语义是「保存并执行」，
  // 把清除塞进它就是给一个「我要解绑」的动作配一次真投递。
  it("I-3 空清单 + 已绑不可用的池：空态上有「清除资源池绑定」把手，点它发清空 PATCH 且零执行", async () => {
    // 判据落在**发出去的请求**上，不落「按钮渲染了没有」：把手在不在是实现细节，用户要的结果
    // 是「这条绑定真的被清掉了」（同 R-6-I2 的钉法——钉结果不钉手势）。
    // 反例形状有两个，这条一起挡：① 那一屏根本没有把手（= 修复前的死路）；
    // ② 把手顺手把执行也触发了（清除 ≠ 执行，会多投一批 run）。
    update.mockResolvedValue(plan());
    const onRun = vi.fn();
    pools.mockResolvedValue({ items: [] });   // 清单为空
    renderModal({ perms: ["resource:pool:read", "resource:pool:create"],
                  plan: plan({ resource_pool_id: "pool-x" }), onRun });
    await waitForSelector("plan-run-config-pool-empty");
    // 把手在场（且与「去资源池新建」并存——两把把手各答一问：怎么建一个能用的 / 怎么解开这一格）
    const clear = screen.getByTestId("plan-run-config-pool-unbind");
    expect(clear.textContent).toContain("清除资源池绑定");
    fireEvent.click(clear);
    await waitForCondition(() => update.mock.calls.length === 1, "清除绑定发出 PATCH");
    // body 恰好三键：走的就是弹窗已有的那条窄 PATCH（哨兵 + null），不新造通道
    expect(update.mock.calls[0][1]).toEqual({
      project_id: "p1",
      resource_pool_set: true, resource_pool_id: null,
    });
    // **零执行**：清除不触发 onRun（父级接到 onRun 才 POST ⇒ onRun 零调用就等价于零 POST）
    expect(onRun).not.toHaveBeenCalled();
    // 给一句「已清除」的反馈：点完什么都不说，用户只知道按钮被按过、不知道绑定解了没有。
    // 只读 antd 的 message 门户（`.ant-message`），不读 document.body —— body 里连弹窗文案
    // 都在，任何「屏上某三个字」式的断言都会变成恒真（手法同 api/EnvPanel.test.tsx:209 的 toastText）。
    await waitForCondition(() => toastText().includes("已清除"), "清除成功的反馈上屏");
  });

  it("I-3b 没有池新建位（无 resource:pool:create）时清除把手**仍要渲染**：解绑只要读位，不要新建位", async () => {
    // 两个权限位是两把不同的门，别合成一把：`resource:pool:create` 管「能不能建一个新池」，
    // 而**清除自己计划的绑定**只需要读位（后端 `plan_update` 里那道条件性 `ctx.require`
    // 要的就是 `resource:pool:read`）。内置 READONLY 正是「有读位、无新建位」那一档 ——
    // 它连解绑都点不动的话，I-3 那条死路对内置角色里最常见的一档仍然成立。
    update.mockResolvedValue(plan());
    const onRun = vi.fn();
    pools.mockResolvedValue({ items: [] });
    renderModal({ perms: ["resource:pool:read"],
                  plan: plan({ resource_pool_id: "pool-x" }), onRun });
    await waitForSelector("plan-run-config-pool-empty");
    expect(screen.getByTestId("plan-run-config-pool-unbind")).not.toBeNull();
    // 正对照：同一屏「去资源池新建」仍然**不**渲染（腿 ③b 钉的那半没被我这次改动带崩）
    expect(screen.queryByTestId("plan-run-config-pool-create")).toBeNull();
    fireEvent.click(screen.getByTestId("plan-run-config-pool-unbind"));
    await waitForCondition(() => update.mock.calls.length === 1, "无新建位也能发出清除 PATCH");
    expect(update.mock.calls[0][1]).toEqual({
      project_id: "p1",
      resource_pool_set: true, resource_pool_id: null,
    });
    expect(onRun).not.toHaveBeenCalled();
  });

  // ── F-1：清除绑定要**通知父级**（挂账 F-1，业主指定在这里修） ──────────────────
  // 挂账时的那条链：clearBinding 只改自己的 selected，既不动 initialPool 也不告诉父级，
  // 而页面刻意不 loadPlan()（保存成功之后一发 503 的 GET 会把整页翻成「加载失败」）⇒
  // 库里解开了、屏幕上第二遍仍指着那条绑定。修法就是把「刚写进库的那一格」交回父级，
  // 语义与 onRun 交回池 id 完全同形，只是**不带走一次执行**。
  it("F-1 清除绑定成功：onPoolStored(null) 被回调（页面靠它改口），但仍零执行", async () => {
    // 通知与执行是两件事，这条腿把两侧都钉住：少一侧都放行过一版错的
    // （只通知不执行 = 现在的修法；只执行不通知 = 挂账的 F-1；只通知顺手投一批 = 把「解绑」
    //  做成了「跑一次」，那是 I-3 裁定明确不要的形状）。
    update.mockResolvedValue(plan());
    const onRun = vi.fn();
    const onPoolStored = vi.fn();
    pools.mockResolvedValue({ items: [] });
    renderModal({ perms: ["resource:pool:read"],
                  plan: plan({ resource_pool_id: "pool-x" }), onRun, onPoolStored });
    await waitForSelector("plan-run-config-pool-empty");
    const snap = toastSnap();                 // 抵掉上一腿残留的那声「已清除」（见 newToasts 注释）
    fireEvent.click(screen.getByTestId("plan-run-config-pool-unbind"));
    await waitForCondition(() => update.mock.calls.length === 1, "清除绑定发出 PATCH");
    await waitForCondition(() => newToasts(snap).some((t) => t.includes("已清除")), "清除成功的反馈上屏");
    expect(onPoolStored).toHaveBeenCalledTimes(1);
    expect(onPoolStored).toHaveBeenCalledWith(null);   // 清空是合法值 ⇒ 类型是 string | null
    expect(onRun).not.toHaveBeenCalled();
  });

  it("F-1b 清除的 PATCH 被拒：后端原话留屏可重试，且**不**通知父级", async () => {
    // 反面形状：PATCH 没成功就通知 ⇒ 页面把没解开的绑定改成「没绑」，界面从此与库不一致，
    // 而且这一句「已清除」的谎还要靠用户自己重进页面才发现。与 ⑥b 对 onRun 的约束同一条。
    update.mockRejectedValue(new ApiErr("pool_unavailable", "资源池不存在或已停用（跨项目同码）", 400));
    const onPoolStored = vi.fn();
    pools.mockResolvedValue({ items: [] });
    renderModal({ perms: ["resource:pool:read"],
                  plan: plan({ resource_pool_id: "pool-x" }), onPoolStored });
    await waitForSelector("plan-run-config-pool-empty");
    const snap = toastSnap();
    fireEvent.click(screen.getByTestId("plan-run-config-pool-unbind"));
    await waitForSelector("plan-run-config-save-error");
    expect(textOf("plan-run-config-save-error")).toContain("资源池不存在或已停用");
    expect(onPoolStored).not.toHaveBeenCalled();
    expect(newToasts(snap).some((t) => t.includes("已清除"))).toBe(false);
  });

  it("F-1c 清除的 PATCH 飞行中用户关窗：回来之后**仍**通知父级（库里真解开了）", async () => {
    // 与 R-6-C-2 对 onRun 的约束**相反**，而且这是有意的，别照着 C-2 把这里也拦掉：
    // onRun 之后紧跟一次真投递，用户取消了就不能替他投；onPoolStored 之后只是把本地那一格
    // 改成库里已有的真值，没有任何动作被替他做。这里若学 C-2 用 aliveRef 拦住，
    // 结果是库里解开了、页面上还指着那条绑定，直到刷新为止 —— F-1 那个谎的另一个入口。
    let release!: () => void;
    update.mockImplementation(() => new Promise<void>((res) => { release = res; }));
    const onPoolStored = vi.fn();
    const onClose = vi.fn();
    pools.mockResolvedValue({ items: [] });
    const modal = (open: boolean) => (
      <MemoryRouter>
        <RunConfigModal open={open} plan={plan({ resource_pool_id: "pool-x" })} projectId="p1"
          perms={["resource:pool:read"]} onClose={onClose} onRun={() => {}}
          onPoolStored={onPoolStored} />
      </MemoryRouter>
    );
    const { rerender } = render(modal(true));
    await waitForSelector("plan-run-config-pool-empty");
    fireEvent.click(screen.getByTestId("plan-run-config-pool-unbind"));
    await waitForCondition(() => update.mock.calls.length === 1, "清除绑定发出 PATCH");
    act(() => { rerender(modal(false)); });     // 用户关窗（真实接线里父级把 open 置 false）
    await act(async () => {
      release();                                 // 挂起的 PATCH 这时才成功回来
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(onPoolStored).toHaveBeenCalledWith(null);
  });

  it("F-1d 清除之后再点「保存并执行」：基准跟着改到 null ⇒ 不把 null 往库里写第二遍", async () => {
    // 这条钉 clearBinding 里 `setInitialPool(null)` 那一行（不是钉 onPoolStored —— 那一行
    // 修的是另一处，见 runConfigModal.tsx 里那两条分得很清的注释）。
    // 为什么可达：这一支没有下拉（`options.length === 0` 分支里只有 EmptyState），所以
    // 「再选回原值」那种形状在这里根本做不到；能点的只有页脚那枚「保存并执行」。基准若
    // 仍留在旧池 id，selected(null) ≠ 基准 ⇒ submit 判定「改过」⇒ 再发一发把 null 写第二遍
    // 的 PATCH，顺带又去撞后端那道条件性 `resource_pool_set` 读位。
    // 判别式是**请求条数**：修 = 1 发（清除那一发），不修 = 2 发。
    update.mockResolvedValue(plan());
    const onRun = vi.fn();
    pools.mockResolvedValue({ items: [] });
    renderModal({ perms: ["resource:pool:read"],
                  plan: plan({ resource_pool_id: "pool-x" }), onRun });
    await waitForSelector("plan-run-config-pool-empty");
    const snap = toastSnap();
    fireEvent.click(screen.getByTestId("plan-run-config-pool-unbind"));
    // 等**清除真的落地**（那声「已清除」在 await 之后才喊），不是只等请求发出去：
    // 请求在飞的时候按钮仍是 loading，antd 的 Button 在 loading 下直接吞掉点击
    // （实测：只等 `update.mock.calls.length === 1` 就点页脚，onClick 根本没跑到）。
    await waitForCondition(() => newToasts(snap).some((t) => t.includes("已清除")), "清除落地");
    fireEvent.click(screen.getByTestId("plan-run-config-ok"));
    await waitForCondition(() => onRun.mock.calls.length === 1, "清除后仍能把执行交回父级");
    expect(update).toHaveBeenCalledTimes(1);          // ★ 不修就是 2
    expect(onRun).toHaveBeenCalledWith(null);
  });

  it("F-1e 池没动就保存：连 onPoolStored 也不回调（这条通道只报真写进库的那一趟）", async () => {
    // 5b 已经把「池没动 ⇒ 零 PATCH」钉住了；这条把同一条初值比较延伸到**新通道**上：
    // onPoolStored 的字面意思是「这一格刚被写进库里了」，没写就报一声，等于让父级去 merge
    // 一个根本没发生过的变化（今天看不出坏处，改天父级在这条回调里多做一件事就是事故）。
    // 判别式：去掉 submit 里 `if (stored)` 的守卫 ⇒ 这里被回调一次 ⇒ 红。
    pools.mockResolvedValue({ items: [pool({ id: "pool-1" })] });
    const onPoolStored = vi.fn();
    renderModal({ plan: plan({ resource_pool_id: "pool-1" }), onPoolStored });
    await waitForSelector("plan-run-config-pool");
    fireEvent.click(screen.getByTestId("plan-run-config-ok"));
    expect(update).not.toHaveBeenCalled();
    expect(onPoolStored).not.toHaveBeenCalled();
  });

  it("F-1f 改池的 PATCH 飞行中用户取消：onRun 被 C-2 拦掉，但 onPoolStored 照样通知", async () => {
    // 这条与 R-6-C-2 用同一副吊架（挂起的 PATCH + rerender 到 open=false），差别只在
    // 断的是**第二条通道**：C-2 说「取消过一次执行 ⇒ 不许替他投」，这条说「可是池已经写进
    // 库里了，这一句实话还是要交回去」。少了它，「改池 → 点保存 → 立刻取消」这条路会把
    // 旧池留在本地 plan 上：重开弹窗预选显示旧池，库里跑的却是新池 —— 正是 F-1 那一族，
    // 只是走的是「保存并执行」那一扇门而不是空态那把解绑把手。
    let release!: () => void;
    update.mockImplementation(() => new Promise<void>((res) => { release = res; }));
    const onRun = vi.fn();
    const onPoolStored = vi.fn();
    const onClose = vi.fn();
    pools.mockResolvedValue({ items: [pool({ id: "pool-1" }), pool({ id: "pool-2", name: "压测池", kind: "api" })] });
    const modal = (open: boolean) => (
      <MemoryRouter>
        <RunConfigModal open={open} plan={plan({ resource_pool_id: "pool-1" })} projectId="p1"
          perms={["resource:pool:read"]} onClose={onClose} onRun={onRun}
          onPoolStored={onPoolStored} />
      </MemoryRouter>
    );
    const { rerender } = render(modal(true));
    await waitForSelector("plan-run-config-pool");
    await pickPoolOption("压测池");
    fireEvent.click(screen.getByTestId("plan-run-config-ok"));   // PATCH 挂起
    act(() => { rerender(modal(false)); });                      // 用户取消
    await act(async () => {
      release();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(update).toHaveBeenCalledTimes(1);
    expect(onRun).not.toHaveBeenCalled();                        // C-2 那半没被我改坏
    expect(onPoolStored).toHaveBeenCalledWith("pool-2");          // 真值仍然如实交回去
  });

  it("M-3 无 resource:pool:read：这一格**存在**但里面没有选择器（「对你不开放」≠「这一格不存在」）", async () => {
    // 补这条的独立产品价值：`plan-run-config-bound` 那层 div 包住读/不读两条分支，
    // 它一直在场却没有一条腿钉着（全仓零消费者）。这一格存在 = 用户知道「这里本该有池这一项，
    // 只是我不被允许看」；整块消失 = 用户不知道这个计划有没有配过池。两句话，值得一条腿。
    renderModal({ perms: ["testplan:plan:read"] });
    const box = screen.getByTestId("plan-run-config-bound");
    expect(box.textContent).toContain("执行资源池");          // 标题在场（不是一句权限拒绝）
    expect(box.querySelector(".ant-select")).toBeNull();      // 选择器不渲染（不是置灰）
    expect(box.querySelector('button:not([type="hidden"])')).toBeNull(); // 也不给点不动的假钮
    expect(screen.getByTestId("plan-run-config-pool-note")).not.toBeNull(); // 并说清缺哪一位
    expect(pools).not.toHaveBeenCalled();
  });
});

// 本仓 RTL 别用 waitFor 重试有副作用的点击（antd 门户会把进程冻死），改有次数上限的轮询。
// 三个助手的 50 × 20ms = 1s：antd 下拉挂载 + 一轮 mock 微任务的最差实测余量（CLAUDE.md
// 口径纪律：魔数旁写依据）。别改成 waitFor —— 本仓禁 RTL 里 waitFor 重试有副作用的点击。
function waitForSelector(testid: string): Promise<HTMLElement> {
  return new Promise((resolve, reject) => {
    let n = 0;
    const step = () => {
      const el = document.querySelector(`[data-testid="${testid}"]`);
      if (el) { resolve(el as HTMLElement); return; }
      n += 1;
      if (n > 50) reject(new Error("等不到 " + testid));
      else setTimeout(step, 20);
    };
    step();
  });
}

function waitForText(text: string): Promise<HTMLElement> {
  return new Promise((resolve, reject) => {
    let n = 0;
    const step = () => {
      const el = Array.from(document.querySelectorAll(".ant-select-item-option-content"))
        .find((e) => (e.textContent ?? "").includes(text)) as HTMLElement | undefined;
      if (el) { resolve(el); return; }
      n += 1;
      if (n > 50) reject(new Error("等不到选项 " + text));
      else setTimeout(step, 20);
    };
    step();
  });
}

function waitForCondition(cond: () => boolean, what = "条件成立"): Promise<void> {
  return new Promise((resolve, reject) => {
    let n = 0;
    const step = () => {
      if (cond()) { resolve(); return; }
      n += 1;
      if (n > 50) reject(new Error("等不到 " + what));
      else setTimeout(step, 20);
    };
    step();
  });
}
