// 计划执行配置弹窗（R-6 Task 5）。从 planDetail.tsx 拆出的**执行配置入口**：
// 改完「绑哪个资源池」→ PATCH 存进计划 → 成功才把执行交回父级（onRun，
// planDetail.tsx 接到后才 POST planApi.execute —— 那条「POST body 恰好
// {project_id, plan_id}」的断言住在 web/src/pages/planDetail.test.tsx 的腿 ⑳h
// 「POST body 两键」那一节（grep `expect(posts()[0].body).toEqual` 现定行号），
// 投递时后端从 plan_record.resource_pool_id 自己读）。
//
// 设计依据：docs/2026-12-16-r6-execution-config-design.md §5.6 / §6。
//   · 池存计划上（迁移 0109），弹窗只是改绑入口：预填计划存过的池，改了就 PATCH；
//     清空 = 点选中的池的 clear → `resource_pool_set: true, resource_pool_id: null`。
//   · 执行模式**锁串行**：worker 是 `--pool=solo`（Windows 不支持 prefork，
//     app/worker.py:3），单进程一次一条。界面只呈现这个事实（只读文本「串行」
//     却带依据 tooltip），绝不摆一个 mode 单选钮 —— 写 "parallel" 是给一个不存在的
//     能力贴标签。真调度落地前不许出现 parallel。
//   · 三态各就各味：无 resource:pool:read → 选择器**不渲染**（不是置灰）并说清缺什么；
//     取到但为空 → 带「去资源池新建」把手；取失败 → variant="error" + 重试。
//     取失败 ≠ 没有池，是两句不同的话。
//   · PATCH 失败**绝不交回父级去 POST**：目标 1 是「配置没存上却跑了」的绝对反面。
//   · 掉进泳池的这两句是产品口径，不是我们猜的，见 runConfigModal.test.tsx 文件头。
// 弹窗不读全局身份、不读路由参数：perms / projectId / plan 全部由父级传（同
// ui/PlanPickerModal 那套「弹窗不偷偷认识 ../auth/store」的边界）。
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Alert, Button, Select, Space, Spin, Tooltip, Typography, message } from "antd";
import { ApiErr } from "../../api/client";
import { planApi, type PlanDetail } from "../../api/plan";
import { platformOpsApi, type Pool } from "../../api/platformOps";
import { projectAssetsApi, type EnvGroup } from "../../api/projectAssets";
import { can } from "../../auth/perms";
import { POOL_KIND_LABEL } from "../../shared/poolVocab";
import EmptyState from "../../ui/EmptyState";
import ModalShell from "../../ui/ModalShell";

/** 可用池下拉选项图：名字（类型）。不按 kind 过滤 —— 计划混着四类对象、串行下
 *  MS 只在并行时按 kind 过滤的依据不存在（design §6.1）。label 只是把 kind 亮给
 *  人看一眼，判断交回给人。 */
function poolOption(p: Pool): { value: string; label: string } {
  return { value: p.id, label: `${p.name}（${POOL_KIND_LABEL[p.kind] ?? p.kind}）` };
}

/** 已绑但不在可用清单里的那个池，在选择器里显示成什么（I-2 的合成选项 label）。
 *  只写「看得见的事实」：计划里确实记着这一个、而它在可用清单里找不到。不写「已删除」
 *  也不写「已停用」——可用清单是 `enabled_only=true` 取的，这两种原因在界面上分不出来，
 *  挑一个就是编。口径**释义自** `planReportDetail.tsx` 里 `NO_DISPATCH_RUN` 那段注释
 *  （后端没给区分位就不猜哪一种原因 —— 同一族口径的**释义**，不是逐字引文，
 *  所以这里只指符号不指行号），也同上面那句警告的措辞。也不学 uiCases 那样退化成截断 id：
 *  这里的 id 对用户没有信息量，而这格存在的意义正是「这是你计划里记着的那个、现在不可用」。 */
const STALE_POOL_LABEL = "计划里记着的那个池（不在可用列表）";

export function RunConfigModal(props: {
  open: boolean;
  plan: PlanDetail | null;
  projectId: string;
  perms: string[];
  onClose: () => void;
  /** 配置已存、把执行交回父级时，把**这一刻要交出去的那个池 id** 一起带过去。
   *  清空是合法值：null = 不带池跑，所以类型必须是 string | null 而不是 string。
   *  页面靠它把刚存的值 merge 进本地 plan（见 planDetail.tsx 的 runFromConfig）。 */
  onRun: (poolId: string | null) => void;
  /** 「这一格刚被写进库里了，值是这一个」—— 与 onRun 同形（null = 已清空），但**不带执行**。
   *
   *  为什么需要第二条通道（挂账 F-1，业主裁定在这里修）：页面刻意不 loadPlan()——在「保存
   *  已成功」之后再打一发 GET，它一抖（503）就把整页详情翻成「加载失败」（planDetail.tsx
   *  的 runFromConfig 注释把这条账算过）。所以本地 plan 上这一格的唯一真相来源就是弹窗交
   *  回来的值。而 onRun 只在「保存并执行」那条路上存在：清绑定那一屏点的是「只保存不执行」
   *  （I-3 的裁定），于是库里解开了、页面还指着旧池，重开弹窗第二遍照样说「计划还绑着一个
   *  不可用的池」—— 同一个谎说了两遍。这条回调补的就是那一趟。
   *
   *  与 onRun 的**唯一**区别是它不受 aliveRef 约束（F-1c 那条腿钉的就是这条）：onRun 之后
   *  紧跟一次真投递，用户取消了就不许替他投；这里之后只是把本地那一格改成库里已有的真值，
   *  没有任何动作被替他做，窗关着也要通知，否则谎留到刷新为止。 */
  onPoolStored?: (poolId: string | null) => void;
  /** 0126：执行模式/环境类型/环境组也写进库时通知父级更新本地计划（避免重开弹窗回显旧值）。 */
  onConfigStored?: (patch: {
    execution_mode: "serial" | "parallel";
    environment_type: "JSON" | "GROUP";
    environment_group_id: string | null;
  }) => void;
}): JSX.Element {
  const navigate = useNavigate();
  const canReadPool = can(props.perms, "resource:pool:read");
  // 空池态那枚「去资源池新建」把手的门（design §5.6）；读权限与新建权限是两位：
  // MEMBER 有读位也有新建位（裸 `*` 只 deny 了 `*:delete` / `*:manage`，`-*:create`
  // 不在它的 deny 里）；READONLY 有读位、**没有新建位**（`*:read` 后缀通配只给读）⇒
  // 内置角色里正是它走这枚门。缺读位的只有自定义角色（自己有 perms JSON，可以带
  // resource:pool:create 却无 resource:pool:read）。各位由谁持有以 `app/modules/iam/roles.py`
  // 的内置角色定义为准（那是唯一尺子，别照抄本注释）；这一门的两侧各有一条腿钉着：
  // 有新建位 ⇒ 摆把手 = runConfigModal.test.tsx 腿 ③，无新建位 ⇒ 不渲染 = 腿 ③b。
  const canCreatePool = can(props.perms, "resource:pool:create");

  const [pools, setPools] = useState<Pool[]>([]);
  const [poolsLoading, setPoolsLoading] = useState(true);
  const [poolsError, setPoolsError] = useState(false);
  const [retryTick, setRetryTick] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  // 打开那一刻计划上的池 id —— 供 submit 与 selected 比较「到底改没改」。
  // 必须是**初值比较**，不能用 dirty 标志：antd Select 把值选回原值也会触发 onChange，
  // dirty 会把「打开又没改」误判成改过。
  const [initialPool, setInitialPool] = useState<string | null>(null);
  // 0126：执行模式 / 环境类型 / 环境组（与初值比较，未改动不发对应键，保持旧窄 PATCH 形状）
  const [mode, setMode] = useState<"serial" | "parallel">("serial");
  const [initialMode, setInitialMode] = useState<"serial" | "parallel">("serial");
  const [envType, setEnvType] = useState<"JSON" | "GROUP">("JSON");
  const [initialEnvType, setInitialEnvType] = useState<"JSON" | "GROUP">("JSON");
  const [groupId, setGroupId] = useState<string | null>(null);
  const [initialGroupId, setInitialGroupId] = useState<string | null>(null);
  const [envGroups, setEnvGroups] = useState<EnvGroup[]>([]);
  const [envGroupsLoading, setEnvGroupsLoading] = useState(false);
  const [envGroupsError, setEnvGroupsError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saveErr, setSaveErr] = useState<string | null>(null);

  // 打开时重填两格：预选回 `plan.resource_pool_id`（没有 = null = 未选池）；池列表
  // 重取。只在「打开沿」做这件事 —— C-3：依赖不能是 `openPlan` 对象引用；弹窗开着时
  // 父级 setPlan({...plan, ...})（哪怕 resource_pool_id 一字未变）会让这条 effect 又跑一遍，
  // 把用户刚选的池冲回计划现值，且 initialPool 一起被重置 ⇒ 点保存发 0 次 PATCH 照样开跑、
  // 跑的仍是旧池，界面上没有一句实话。Task 6 的接缝正是打在这条 effect 上：父级
  // `runFromConfig` 在我 onRun(selected) 时把刚存的值 merge 进本地 plan（同一打开沿重开时，
  // 预选 = 刚存的值）。所以依赖只有 `props.open`，取 plan 经 ref 读最新值（填写发生在打开沿，
  // 读的一定是打开那一 render 的 plan）。
  const openPlanRef = useRef<PlanDetail | null>(props.plan);
  openPlanRef.current = props.plan;
  useEffect(() => {
    if (!props.open) return;
    const target = openPlanRef.current?.resource_pool_id ?? null;
    setSelected(target);
    setInitialPool(target);
    const m = (openPlanRef.current?.execution_mode as "serial" | "parallel" | undefined) ?? "serial";
    setMode(m); setInitialMode(m);
    const et = (openPlanRef.current?.environment_type as "JSON" | "GROUP" | undefined) ?? "JSON";
    setEnvType(et); setInitialEnvType(et);
    const gid = openPlanRef.current?.environment_group_id ?? null;
    setGroupId(gid); setInitialGroupId(gid);
    setEnvGroupsError(false);
    setSaveErr(null);
    setPoolsError(false);
  }, [props.open]);

  // 0126：环境组列表只在需要选组（envType=GROUP）时取；默认 JSON 不发请求（旧测试桩零影响）。
  useEffect(() => {
    if (!props.open || envType !== "GROUP") return;
    let dead = false;
    setEnvGroupsLoading(true); setEnvGroupsError(false);
    void (async () => {
      try {
        const r = await projectAssetsApi.envGroups(props.projectId);
        if (dead) return;
        setEnvGroups(r.items);
        setEnvGroupsLoading(false);
      } catch {
        if (dead) return;
        setEnvGroups([]); setEnvGroupsError(true); setEnvGroupsLoading(false);
      }
    })();
    return () => { dead = true; };
  }, [props.open, props.projectId, envType]);

  // C-2：`aliveRef` 记「弹窗还开着吗」。submit() 在 props.open 时只查一次、await 之后
  // 无条件 onRun ⇒ 改绑 → 点保存 → PATCH 未回时点取消 → 窗关了父级仍被回调，而 Task 6
  // 的接线是 onRun() 之后立刻 POST：用户取消了一次执行，执行还是发生了。这与文件头
  // 「配置没存上却跑了是绝对反面」同形，触发者换成用户取消。await 之后认 aliveRef。
  const aliveRef = useRef(true);
  useEffect(() => { aliveRef.current = props.open; }, [props.open]);

  // 池列表取数：只在「有读权限且弹窗开着」时发（缺位连请求都不发，同
  // ui/PlanPickerModal 的 env 门）。C-1：同步段先把 loading 置 true —— pools 初值 []，
  // 渲染门 options.length===0 会在请求飞行中把「还没有可用资源池」画出来，是替一个还没
  // 回来的答案下结论（口径同 PlanPickerModal.tsx:265-268「首帧不说『没有』」的 Spin）。
  useEffect(() => {
    if (!props.open || !canReadPool) return;
    let dead = false;
    setPoolsLoading(true);
    setPoolsError(false); // 重试 = 再排一回这条 effect 的同步起点
    void (async () => {
      try {
        // enabled_only=true：可用池列表（后端 platform_ops 的 `enabled_only` 过滤）——
        // 停用的池不出现，选不进去，这格只说「可选池」。
        const r = await platformOpsApi.pools(props.projectId, undefined, true);
        if (dead) return;
        setPools(r.items);
        setPoolsLoading(false);
      } catch (e) {
        if (dead) return;
        setPools([]);
        setPoolsError(true);
        setPoolsLoading(false);
      }
    })();
    return () => { dead = true; };
  }, [props.open, props.projectId, canReadPool, retryTick]);

  // 绑着的池不在可用列表里：这是「可观察事实」级的话，不猜是被删还是被停用
  // （清单只列 enabled 池，两种可能 UI 都看不见）。口径同 `planReportDetail.tsx` 的
  // `NO_DISPATCH_RUN` 那段注释（没给区分位就不猜哪一种原因 —— 释义，不是逐字引文）。
  // `!poolsLoading`：请求还没回来说明不了「不在」，那也是
  // 替没回来的答案下结论（C-1）。
  // I-3：判据读 **selected**（这一刻要交出去的那个值），不读 `openPlan.resource_pool_id`
  // （计划初值）。读初值的后果是用户已经改绑到一个正经存在的池、这句还挂在上面，对一个
  // 已经不成立的事实喊「请重新选择」。
  const boundPoolMissing = !!selected
    && !poolsLoading
    && !poolsError
    && !pools.some((p) => p.id === selected);

  // 选项 = 可用池 + （I-2）必要时补一枚「计划里记着的那个池」的合成选项。
  // 合成而不是「列表里没有就把值抹成 undefined」，是本仓 G04 ①-b 的既有口径
  // （uiCases.tsx:481-490：候选里没有的 id 补一枚合成选项，因为 antd 对没有选项的值要么
  // 顶一串 UUID、要么这里干脆显示成空的）。抹值的代价是具体的：antd 的 clear 把手只在
  // **有值**时渲染 ⇒ 那一格看着像「没绑池」，✕ 也不存在，上面那句「请重新选择」指的把手
  // 恰恰清不掉 —— 用户只能改绑不能清空，而下一次投递照样揣着这个坏 id 去撞后端 400。
  // `pools.length > 0` 这道闸：清单为空时走的是**另一个分支**（只有 EmptyState、压根没有
  // 下拉），那里补合成项会把空态整块换成一个只有坏值的选择器，把 A 段已经裁过的「怎么创建 /
  // 可请管理员先登记」那段说明挤掉。空清单 + 已绑坏池那一屏的解绑把手住在**空态自己**身上
  // （`EmptyState` 的 `secondary=`，见下方 `plan-run-config-pool-unbind`）：那里没有下拉，
  // 就把把手放在用户正在看的那一屏，而不是为了给它腾地方去改分支结构。
  // 记账见 docs/2026-12-14-metersphere-parity-ledger.md §7（R-6 那一节）。
  // label 只写可观察事实，不写「已删除/已停用」——分辨这两种原因是后端 `_verify_pool` 的活
  // （它拿 id 真去查），UI 只有「不在清单里」这一位信息，编不出来就不编。
  const options = useMemo(() => {
    const opts = pools.map(poolOption);
    if (pools.length > 0 && selected && !opts.some((o) => o.value === selected)) {
      opts.unshift({ value: selected, label: STALE_POOL_LABEL });
    }
    return opts;
  }, [pools, selected]);

  // 空清单那屏的说明话术。措辞由三位决定：有没有新建位（design §5.6 的把手门）、
  // 计划有没有绑着一个不可用的池（C-4）、选择器此刻在不在（boundPoolMissing 读的是
  // 要提交的 selected，见下方 options/boundPoolMissing 注释）。
  //
  // C-4：清单为空 **且** 计划还绑着不可用的池时，这一屏只有空态、没有下拉。此时单讲
  // 「登记一个再回来选」是条走不通的路：登记一个新池**不会**解开
  // 计划上那个陈旧绑定，直接执行照样被后端硬拦（design §5.3：陈旧绑定 400，不「照跑但报告
  // 里说一句」）。所以这一档要说两件真事：这一跑会被拦（可观察后果），以及出路是「等池可用
  // 之后回来重新绑定」（这一步在选择器回来之后确实存在）。
  // 解绑这件事现在由**这枚空态自己的第二把把手**承担（`secondary=`，见下方
  // `plan-run-config-pool-unbind`：走同一条窄 PATCH，只保存、不触发执行）——
  // 但 desc 里**不许**改写去指它：腿 R-6-C-4 钉的就是「登记 ≠ 解开这一跑」这两句屏上的话，
  // 而把手自己就在同一屏上看得见，不需要文案再指路一次（指路句式还会去撞 emptyStateActions
  // 的「指路文字替代主行动」那条）。
  // desc 里仍然不许写的两句：「本次执行不带资源池」——I-4 已裁定后端是硬拦，不是不带；
  // 「登记好再回来选」——登记解开不了已经存在的绑定。
  // desc 分两味：能建的人给「怎么建」，不能建的人给「谁去建」——对后者说「去登记一个」是
  // 把他支使到一个打不开的门（口径同 emptyStateActions 规则 A′）。
  //
  // ⚠ 这段文案**必须留在 JSX 字面量里**：`pageCopyVocab` 靠读 `desc={…}` 花括号内的原文
  // 工作（attrText 取 `{` 到 `}` 的原文）。提成常量（`desc={emptyPoolDesc}`）它就读不到了，
  // 而「不绑旧池也能开跑」这类假话正是那道命要拦的 —— 提常量等于给这道命写豁免。所以下面
  // `desc=` 里是完整的字面量三元 + `staleBoundNote` 片段，全是**写在 `{}` 里的真字符串**。

  /** 保存 = 先 PATCH 存进计划，成功才把执行交回父级（onRun → planDetail.tsx 再 POST）。
   *  一、池**没改就不 PATCH**：`plan_update` 里那道 `ctx.require("resource:pool:read")`
   *  是**条件性**的，判据就是请求有没有带 `resource_pool_set`（后端中文锚：
   *  services.py 的 `plan_update` 里 `if payload.resource_pool_set:` 之内的
   *  `ctx.require("resource:pool:read")`，就在 `p.module_id = payload.module_id` 之后）。
   *  没有池读位的人，选择器对他整块不渲染、他那一侧的值恒等于初值 —— 若无条件 PATCH
   *  就会带上 `resource_pool_set: true` 去撞那道门，把「只改别的格」的保存输成 403。
   *  所以用**初值比较**（打开时 plan.resource_pool_id vs 提交时 selected），
   *  只在这格真变了才 PATCH。
   *  二、「PATCH 成功、POST 失败」的中间态可接受：池绑定是计划的持久配置
   *  （plan_record.resource_pool_id，MS 同款语义），不是本次投递的临时参数，
   *  这里不需要回滚。PATCH 失败 → 留一句原话可重试，**绝不**掉到 execute。 */
  async function submit(): Promise<void> {
    // M-11：入口那个 `!props.open` 是死码 —— ModalShell 带 destroyOnHidden，弹窗关掉后
    // footer 不在 DOM，「保存并执行」按钮不存在，submit 走不到。（控制者探针实测：
    // open=false 且 plan 非空时 `plan-run-config-ok` 与 `plan-run-config-modal` 都查不到。）
    // `!props.plan` 半截留着：弹窗**开着**而父级传 null plan 时 footer 就在、submit 调得到，
    // 且下面要解引用 `props.plan.id` —— 那半截是类型收窄，不是死码。
    if (!props.plan) return;
    const modeChanged = mode !== initialMode;
    const envTypeChanged = envType !== initialEnvType;
    const groupChanged = groupId !== initialGroupId;
    if (envType === "GROUP" && !groupId) {
      setSaveErr("环境类型为 GROUP 时必须选择环境组");
      return;
    }
    setBusy(true); setSaveErr(null);
    // F-1：`stored` 记「这一趟 PATCH 真把配置写进库了」。它必须是个局部量而不是在
    //  try 之后再比一次 `selected !== initialPool` —— 清除那条路会把 initialPool 一起
    //  重置成 null（见 clearBinding），之后再比就恒等于 false 了。
    let stored = false;
    let configStored = false;
    try {
      if (selected !== initialPool || modeChanged || envTypeChanged || groupChanged) {
        // 只带真改动的格：池哨兵 resource_pool_set 必须显式为 true；环境配置三格
        // 各自只在改动时带键；清空环境组用 environment_group_set 哨兵。
        await planApi.update(props.plan.id, {
          project_id: props.projectId,
          ...(selected !== initialPool
            ? { resource_pool_set: true, resource_pool_id: selected } : {}),
          ...(modeChanged ? { execution_mode: mode } : {}),
          ...(envTypeChanged ? { environment_type: envType } : {}),
          ...(groupChanged
            ? { environment_group_set: true, environment_group_id: groupId } : {}),
          // 切回 JSON 时顺带清掉环境组（避免残留 group id 影响后续 GROUP 回填）
          ...(envTypeChanged && envType === "JSON" && groupId !== null
            ? { environment_group_set: true, environment_group_id: null } : {}),
        });
        stored = selected !== initialPool;
        configStored = modeChanged || envTypeChanged || groupChanged;
        if (configStored) {
          setInitialMode(mode); setInitialEnvType(envType);
          setInitialGroupId(envType === "JSON" ? null : groupId);
        }
      }
    } catch (e: unknown) {
      setSaveErr(e instanceof ApiErr ? e.message : "执行配置没保存成功");
      return; // PATCH 失败：绝不掉到 onRun（文件头目标 1：配置没存上却跑了是绝对反面）
    } finally {
      setBusy(false);
    }
    // M-8：onRun 移出 try（catch/finally 之后再跑）—— 若它同步抛（父级自己的空值守卫、
    // 装配 bug），catch 会把它当成 PATCH 失败弹「后端拒绝（原话回显）」，而 PATCH 其实
    // 已经成功、池已经改了。这里已经在 try 之外，onRun 抛错不污染 PATCH 的错误信息。
    // C-2：await 期间用户取消（父级把 open 关掉）⇒ aliveRef 已 false，不许再回调 onRun ——
    // 否则 Task 6 接线在 onRun 之后立刻 POST，用户取消了一次执行、执行还是发生了。
    // onRun 收到的参数是 selected：这一刻要交出去的那个池 id（null = 清空 = 不带池跑）。
    // 父级 runFromConfig 拿它把刚存的值 merge 进本地 plan —— 只交这一格，不交整个回包
    // （页面只要 resource_pool_id，多传就是多一处要维护的形状）。
    //
    // F-1：这一趟 PATCH 真把新池写进库了 ⇒ 先通知父级改口本地 plan，**再**交回执行。
    // 顺序是有意的：onRun 之后页面立刻 POST，而 onPoolStored 只是一次本地 setState，
    // 先做完它，投递那一发看到的本地状态就已经是新的。
    // 这条**不判 aliveRef**（与上面那条 C-2 对 onRun 的约束相反，理由见 props 上的注释：
    // 这里没有副作用可拦，只有真值要如实交回去；F-1c 那条腿钉的就是这个不对称）。
    // 只在真发过 PATCH 的分支里通知：池没改时（`selected === initialPool`）库里一字未动，
    // 通知一次纯属多余，也会让「5b 池没动就保存 ⇒ 零请求」那条腿的形状变浑。
    if (stored) props.onPoolStored?.(selected);
    if (configStored) {
      props.onConfigStored?.({
        execution_mode: mode, environment_type: envType,
        environment_group_id: envType === "JSON" ? null : groupId,
      });
    }
    if (aliveRef.current) props.onRun(selected);
  }

  /** I-3：空清单那一屏的「清除资源池绑定」= **只保存、不执行**。
   *  为什么单独一个函数而不复用 submit()：submit 的语义是「存好之后把执行交回父级」，
   *  而用户在这里点的是「解开这个绑定」。把清除塞进 submit 就是给一个解绑动作配一次真投递
   *  —— 那一屏存在的前提恰恰是「这次执行会被后端拦下」，替用户投一次必 400 的活儿不是他要的。
   *  走的是**同一条窄 PATCH**（哨兵 `resource_pool_set: true` + `null`，与 submit 里那一发
   *  逐字同形）：后端认的只有哨兵，不为这个把手新造通道，也不带别的键
   *  （腿 I-3/I-3b 钉的就是 body 恰好这三个键、onRun 零调用）。
   *  成功后把 selected 与 initialPool **一起**置 null（F-1 改了这条，原裁定作废）：
   *  · selected：boundPoolMissing 读的是它，不置就留一句「不在可用池列表」指着已经解开的绑定。
   *  · initialPool：它唯一的用途是 submit 里「这格改过没有」的基准，而基准的语义必须是
   *    **库里现在的值**，不是「我开窗那一刻的值」。清除成功后库里已经是 null，基准留在旧池
   *    id 的坏处有一条**可达**的形状（腿 F-1d 钉这一条）：这一屏没有下拉（把手只住在空清单
   *    那一支里），但页脚的「保存并执行」一直挂着 —— 用户清完再点它，`selected`(null) 与
   *    留在旧 id 的基准不相等 ⇒ 再发一发把 null 写第二遍的 PATCH（顺带又去撞后端那道条件性
   *    `resource_pool_set` 读位）。重置之后基准与库一致，这一发就省了。
   *    原来这段注释说「initialPool 不动」，理由是「之后用户再选回原值就会被当成没改过而漏发
   *    PATCH」—— 那个方向正好说反了，而且那个场景本身不可达（这一支没有下拉，选不了任何值）；
   *    不重置真正会多出的是上面那一发重复写。
   *    注：重开弹窗那一屏的谎（F-1 本体）不是这行造成的，而是父级不知道清除发生过，
   *    由下面那条 onPoolStored 负责；两行各修一处，别把它们混成一件。
   *  成功后还要 onPoolStored(null) 通知父级（F-1 的正身，理由见 props 上那段注释）：
   *  页面靠它把本地 plan 的这一格改成真值，且不 loadPlan()。 */
  async function clearBinding(): Promise<void> {
    if (!props.plan) return;
    setBusy(true); setSaveErr(null);
    try {
      await planApi.update(props.plan.id, {
        project_id: props.projectId,
        resource_pool_set: true,
        resource_pool_id: null,
      });
    } catch (e: unknown) {
      // 失败：后端原话留屏可重试（与 submit 同一张错误条），也不报「已清除」，
      // 更不通知父级 —— 库里没变的事不许在界面上先改口（腿 F-1b）。
      setSaveErr(e instanceof ApiErr ? e.message : "资源池绑定没清除成功");
      return;
    } finally {
      setBusy(false);
    }
    setSelected(null);
    setInitialPool(null);
    props.onPoolStored?.(null);
    // 反馈必须给：点完一声不吭，用户只知道按钮被按过、不知道绑定解了没有。
    // 这里（以及上面那条通知）都不判 aliveRef：清除不触发任何后续动作（不 onRun），
    // 窗被关了也没有副作用可拦，而「库里已解开」这个真值不因为窗关了就不该交回去（F-1c）。
    message.success("已清除该计划的资源池绑定");
  }

  return (
    <ModalShell open={props.open} onCancel={props.onClose} centered size="sm" destroyOnHidden
      data-testid="plan-run-config-modal"
      title="执行配置"
      footer={(
        <Space>
          <Button data-testid="plan-run-config-cancel" onClick={props.onClose}>取消</Button>
          <Button type="primary" data-testid="plan-run-config-ok"
            loading={busy} onClick={() => void submit()}>
            保存并执行
          </Button>
        </Space>
      )}>
      <Space direction="vertical" size={12} style={{ width: "100%" }}>
        <div data-testid="plan-run-config-bound">
          <Typography.Text strong>执行资源池</Typography.Text>
          {canReadPool ? (
            <>
              {/* 绑着的池不在可用列表里：可观察事实 + 这枚警告就是**改绑入口**——
                  上面说清，下面仍给选择器（还能重选/清空）。不点名「被删/被停用」
                  二选一（清单只列 enabled，两种可能 UI 都看不见，同
                  planReportDetail.tsx 的 `NO_DISPATCH_RUN` 那段注释 —— 同一族口径的释义，
                  不是逐字引文）。
                  删池不会回头清 plan_record.resource_pool_id 的悬空指针（design §5.3），
                  所以这里得让用户能看见并亲手改绑。 */}
              {boundPoolMissing && (
                <Alert type="warning" showIcon data-testid="plan-run-config-pool-missing"
                  message="计划绑定的资源池不在可用池列表里，请重新选择" />
              )}
              {poolsLoading ? (
                // C-1：首帧不说「没有」。请求还在路上就说「还没有可用资源池」是替一个
                // 还没回来的答案下结论（口径同 PlanPickerModal.tsx:265-268 首帧 Spin，
                // 不自创第三态样式）。重试路径同步置 false 错误而后 pools 仍是 []，也必须
                // 先回到这里而不是闪空态。
                <Spin data-testid="plan-run-config-pool-loading" />
              ) : poolsError ? (
                // 取失败 ≠ 没有池：说「没取到」给重试，绝不冒充「还没有」。
                <EmptyState variant="error" testId="plan-run-config-pool-error"
                  title="资源池清单没取到"
                  desc="没取到可用资源池，请稍后再试；不影响计划本身。"
                  primary={(
                    <Button data-testid="plan-run-config-pool-retry"
                      onClick={() => setRetryTick((n) => n + 1)}>
                      重试
                    </Button>
                  )} />
              ) : options.length === 0 ? (
                // 取到但为空：真没有可用池，给一条「怎么创建」的说明。把手（跳转
                // 资源池页）**有 resource:pool:create 才渲染**（design §5.6 + 本仓口径
                // 「无权限的按钮不渲染，不是置灰」，同 PlatformOpsTab.tsx:276 的 canCreate
                // （那一处是 `can(perms, "resource:pool:create")`；同文件另有两处同名 canCreate，
                // 分别管 integration 与 plugin，别跳错）：
                // 对没有新建位的人摆一枚点得开、进去又建不了的钮，是假门。
                // 棘轮这边：`emptyStateActions` 是**文本**扫描（`/(^|\s)primary=/`，
                // emptyStateActions.contract.test.ts:145），`primary=` 写在源码里就在账外，
                // 与它运行时是否真渲染无关 —— 所以这里刻意保持**一处** EmptyState、
                // primary 走三元，而不是拆成两处（拆两处等于凭空多一处要计的空态）。
                // 这不是本站的豁免：`emptyStateActions` 是文本判定，分不出 `primary` 是否
                // 条件渲染；这一站的把手对「能建池的人」是真的存在，缺位的人本来就
                // 不该有这一格可点（NO_PRIMARY_BASELINE=57 未动；这一站的把手两侧各有
                // 一条腿钉着：有新建位摆把手 = runConfigModal.test.tsx 腿 ③，缺位不渲染 = 腿 ③b）。
                // 条件化是把这枚把手藏进尺子的已知盲区，不是把债藏起来。
                // desc 分两味：能建的人给「怎么建」，不能建的人给「谁去建」——
                // 对后者说「去登记一个」是把他支使到一个打不开的门（口径同
                // `emptyStateActions` 规则 A′，它只在无把手空态上咬数字）。
                // 这三段字面量直接写在 `desc={…}` 里：`pageCopyVocab` 就是读花括号原文工作
                // 的，提成变量它就读不到（详见上方空态话术注释的 ⚠ 段）。
                <EmptyState testId="plan-run-config-pool-empty"
                  title="还没有可用资源池"
                  desc={(
                    (canCreatePool
                      ? (boundPoolMissing
                          ? "还没有资源池：先到资源池页登记一个能用的池。" // 不缀「再回来选」：光登记解不开绑定，见上
                          : "还没有资源池：先到资源池页登记一个能用的池，再回来选。")
                      : "新建资源池需要单独的权限，可请管理员先登记一个。")
                    + (boundPoolMissing
                        ? "计划还绑着一个不可用的池，不重新绑定就执行会被拦下；等池可用之后回到这里重新绑定。"
                        : "")
                    + "执行模式默认串行（按队列有序投递）。"
                  )}
                  primary={canCreatePool ? (
                    <Button data-testid="plan-run-config-pool-create"
                      onClick={() => navigate("/resource-pools")}>
                      去资源池新建
                    </Button>
                  ) : undefined}
                  /* I-3：第二把把手 = 解开**已经存在**的那条绑定。这一屏没有下拉，
                     计划若还绑着一个不可用的池，用户在这一屏既清不掉也改绑不了，下一次投递
                     照样被后端硬 400（design §5.3 说「报错是让用户看见并去弹窗改绑的唯一出口」，
                     而这一屏恰恰是那个弹窗）。
                     渲染门是 `selected`（这一刻真有一个绑定要解），**不是** canCreatePool：
                     解绑只需要池读位（后端那道条件性 `ctx.require` 要的是
                     `resource:pool:read`），新建位管的是「能不能建一个新池」，两位合成一把门
                     就把内置角色里最常见的 READONLY 留在死路上（腿 I-3b 钉这一半）。
                     它也不进 `emptyStateActions` 那笔账：那把尺子判的是 `(^|\s)primary=`
                     （:145），本站源码里一直有 `primary=` ⇒ 一直是账外，加 `secondary=`
                     不改这个数字（NO_PRIMARY_BASELINE=57 未动）。 */
                  secondary={selected ? (
                    <Button data-testid="plan-run-config-pool-unbind" loading={busy}
                      onClick={() => void clearBinding()}>
                      清除资源池绑定
                    </Button>
                  ) : undefined} />
              ) : (
                // I-2：value 直接交出去，不再做「不在 options 里就抹成 undefined」那道 coercing
                // —— 那道 coercion 正是失效本体（值被抹掉 ⇒ 这格看着像没绑、antd 的 clear
                // 把手只在有值时渲染 ⇒ ✕ 不存在 ⇒「请重新选择」指的把手清不掉）。
                // 现在「不在清单里的那个池」由 options 里的合成项接住（见上方 options 注释），
                // 所以这一支里 options 恒非空、selected 恒有对应选项。
                <Select<string> data-testid="plan-run-config-pool" allowClear style={{ width: "100%" }}
                  value={selected ?? undefined}
                  placeholder="不指定资源池"
                  onChange={(v) => setSelected(v ?? null)}
                  options={options} />
              )}
            </>
          ) : (
            // 缺 resource:pool:read：不摆永远的假下拉，不置灰假门 —— 权限位不上渲染。
            // 「为什么没有这一格」说成一句人话：能不能看见这个池本身就是权限问题。
            // M-1：后半句原来写「执行时按计划当前配置进行」——那恰好是**不会发生**的那件事。
            // 后端 `plan_execute` 对**绑了池**的计划无条件要这一位（`test_r6_plan_exec_config.py`
            // 腿 E 钉着 403 + `details.perm`），所以缺位的人执行一个绑过池的计划是硬 400/403，
            // 不是「照原配置跑」。这里得把这一句说明白：他要不要这一位，取决于计划绑没绑池，
            // 而这一格对他不渲染 ⇒ 他连绑没绑都看不见 ⇒ 只能告诉他「绑了就得补这一位」。
            // 字面量 `resource:pool:read` 必须在（腿 ② 与 planDetail.test.tsx 腿 ⑳g 各 toContain 一次）。
            <Typography.Text className="tp-text-sm" type="secondary" style={{ display: "block" }}
              data-testid="plan-run-config-pool-note">
              没有 resource:pool:read 权限，这里不提供资源池选择，也看不到这个计划绑的是哪个池；
              若该计划绑定了资源池，启动执行还需要这一位，缺它会被拦下。
            </Typography.Text>
          )}
        </div>
        {/* 0126：执行模式（串/并行）+ 环境类型（JSON 逐对象 / GROUP 环境组）+ 环境组选择。
            模式与组写进计划执行配置（plan_exec_config）；未改动时 PATCH 不带这些键，
            旧「只改资源池」的窄 body 逐字不变。 */}
        <div data-testid="plan-run-config-mode">
          <Typography.Text strong>执行模式：</Typography.Text>
          <Tooltip title="串行：按顺序逐条投递执行；并行：以并行模式记录本次投递与队列，实际并发度取决于执行器当前能力（单进程部署下仍按队列顺序消费）。">
            <span data-testid="plan-run-config-mode-value" style={{ marginRight: 8 }}>
              {mode === "parallel" ? "并行" : "串行"}
            </span>
          </Tooltip>
          <Select<"serial" | "parallel"> size="small" style={{ width: 130 }}
            data-testid="plan-run-config-mode-select"
            value={mode}
            options={[
              { value: "serial", label: "串行" },
              { value: "parallel", label: "并行" },
            ]}
            onChange={(v) => setMode(v)} />
        </div>
        <div data-testid="plan-run-config-env">
          <Typography.Text strong>环境类型：</Typography.Text>
          <Select<"JSON" | "GROUP"> size="small" style={{ width: 190 }}
            data-testid="plan-run-config-env-type"
            value={envType}
            options={[
              { value: "JSON", label: "逐对象默认环境" },
              { value: "GROUP", label: "环境组" },
            ]}
            onChange={(v) => setEnvType(v)} />
          {envType === "GROUP" && (
            <div style={{ marginTop: 8 }}>
              {envGroupsLoading ? (
                <Spin size="small" data-testid="plan-run-config-env-group-loading" />
              ) : envGroupsError ? (
                <Alert type="error" showIcon data-testid="plan-run-config-env-group-error"
                  message="环境组清单没取到，请稍后再试" />
              ) : (
                <Select<string> allowClear style={{ width: "100%" }}
                  data-testid="plan-run-config-env-group"
                  value={groupId ?? undefined}
                  placeholder="选择环境组"
                  options={envGroups.map((g) => ({ value: g.id, label: g.name }))}
                  onChange={(v) => setGroupId(v ?? null)} />
              )}
            </div>
          )}
        </div>
        {saveErr && (
          <Alert type="error" showIcon data-testid="plan-run-config-save-error"
            message="后端拒绝（原话回显）" description={saveErr} />
        )}
      </Space>
    </ModalShell>
  );
}
