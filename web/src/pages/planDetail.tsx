// 测试计划详情页（D183 步 6b，§11.1 任务中心「测试计划」下钻；后端 app/modules/testplan/ 为准）。
//
// 本页六条命门口径（写错就是假门/谎数，逐条对后端）：
// ① 数字只进不出：四态 / 两个率 / 六个计数**全部从 GET /plans/{id}/status 直读直画**——
//    页面一条除法都不做。_rates（services.py:548）是唯一算式；TS 里再写一份
//    passed÷total 正是后端 M5/P3 变异要杀的「第二算式」形状（判据 2/3，测试钉渲染值
//    == fixture 的 pass_rate/execute_rate，fixture 特意让 naive 除法得出不同的数）。
//    空计划 0.0 照画 0%，不是 1.0。百分号化（round(rate*100)）只是展示形状，不是重算。
// ② 分页关联行 join /status 现算结论的**唯一键是 link_id == PlanLinkOut.id**
//    （services.py:605-606 现核）。status.links 覆盖全部关联、本页只画一页——join 不上
//    是跨页常态，画「—」，绝不现算一个结论填上（没答过的问题不许编）。
// ③ 「执行中」不在 LINK_RESULTS 词表里：_link_result 对 executed==0 **恒回 none——
//    正在跑的那条也算 none**（services.py:520-526）。所以渲染顺序是 executing 优先：
//    {executed:false, executing:true} 画「执行中」，**不画「未执行」**；executed 与
//    executing 同真两个 Tag 并排——结论 Tag 永远不独自扛「跑没跑过」这句话（裁定口径）。
// ④ 权限位：读门 testplan:plan:read——无 :read **不发一条请求**（schedules.tsx:777-784
//    同款）；撞 403 走 PermEmpty（D38，只读后端原话）；404/410（不存在/别项目）把后端
//    原话逐字上屏（reportDetail.tsx:81 同码同处理）。关联/报告两节各按 link:read /
//    report:read 分流——缺位明说，不演空表；归档走 **:manage** 且只对未归档计划渲染
//    （终态无反归档）；写钮缺位一律不渲染。env 下拉要 env:config:read：缺位时关联行
//    的 env 列退化为只读（有 id 画短 id，没 id 明说「沿用对象默认」，不是「无环境」）。
// ⑤ 分页 = 页码制（current/size，两个子列表各一份 useState；不进 URL、不进 localStorage）。
//    请求永远不带 cursor——plan_link_list / plan_report_list 的裁决（schemas.py:111-117/241-246）。
//    load 读 current/pageSize 并把它们放进依赖、自己绝不写（D127 回路守卫）。
// ⑥ 「加关联」选择器：后端四个 subject 列表里**只有 /scenarios 支持服务端 keyword**
//    （api/ui/adb 的入参实测没有 keyword）——搜索框因此明说是「在本页已加载的 N 条里筛」，
//    绝不摆一个假装全库搜索的框（§13 纪律 1）；「按 ID 直接关联」输入框是长尾出口，
//    后端校验 id（不存在/跨项目/回收站 → 404 原话直出，不翻译）。缺对象读权限的类型
//    明说「读不到清单≠项目里没有」并保留 ID 通路，不渲染空列表冒充「没有用例」。
// 挂账（后端刀，本刀不做）：api/ui/adb 三个对象列表补服务端 keyword + 统一分页形状。
// 6c 已落地：报告名列是**真链接**——/plan-reports/:id 路由与 <a onClick=nav>、planDetail.test.tsx
// 第⑨条同批翻（6a ⑬ 的同款纪律：catch-all `{path:"*"}` 弹回工作台这把锁随路由消失，入口与测试
// 不许只翻一半）。报告页本体见 pages/planReportDetail.tsx。
// 契约（nav.spec 钉）：根节点 data-testid="page-plan-detail" + PageHead 标题「计划详情」。
//
// C1c（2026-12-03）：四个页签各自成组件、各自取数（./planDetail/linksTab|minderTab|bugsTab|
// reportsTab）。之前这一页 1717 行、18 个页签专属 state 全堆在页体，改一处口径要在 1200 行里
// 找。现在页体只剩「主读 + 状态 + 执行 + 关注 + 归档」——这些是**跨页签**的东西（状态卡的
// 分母、执行回执、关注计数），留下才是对的。页签与页体之间只有两个接口：
// refreshToken（页头刷新/执行计划后 +1）与 onStatusChanged（写动作改了分母 → 状态卡重取）。
import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Alert, Button, Modal, Select, Space, Table, Tabs, Tag, Typography, message } from "antd";
import { DownOutlined, ReloadOutlined, StarOutlined } from "../ui/icons";
import ProjectGate from "../layout/ProjectGate";
import DetailPage from "../ui/DetailPage";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr } from "../api/client";
import PermEmpty from "../components/PermEmpty";
import { planApi, type PlanDetail, type PlanStatusOut, type PlanExecuteResult, type PlanRow } from "../api/plan";
import { PLAN_SUBJECT_TYPES } from "../shared/runVocab";
import { planDisplayMeta } from "./plans";
import { tpv } from "../theme";

// 大件已拆到 ./planDetail/：结论单元（cells）、记录结论弹窗（execModal）、加关联选择器
// （linkPicker）、结论历史抽屉（historyDrawer）、状态卡（statusCard）、四个页签（*Tab）。
import PlanStatusCard from "./planDetail/statusCard";
import LinksTab from "./planDetail/linksTab";
import BugsTab from "./planDetail/bugsTab";
import ReportsTab from "./planDetail/reportsTab";
import CaseTypeTab, { API_SUBTABS, PLAN_TYPE_TABS } from "./planDetail/caseTabs";
import SummaryTab from "./planDetail/summaryTab";
// 缺口②（2026-12-17）：计划评论卡（ui/PlanComments.tsx，与功能用例评论卡同族）。
import PlanComments from "../ui/PlanComments";
// R-6：执行配置弹窗（执行钮的那一跳改到这里；execModal.tsx 里的 FuncExecModal 是**功能用例**
// 的执行弹窗，与本卡无关，别混用）。
import { RunConfigModal } from "./planDetail/runConfigModal";
import { EchoBlock } from "./planDetail/cells";
import ModalShell from "../ui/ModalShell";
import { SkeletonDetail } from "../ui/Skeleton";

// D1150：MS 计划详情顶栏只有这 5 个页签，默认第一个。
// D1230：对齐 MS——场景用例不再占顶级页签、也不在「更多」里，而是「接口测试用例」页签内
// 的分段器（接口用例 | 场景用例，词表 API_SUBTABS）。顶栏 4 类型 + 报告统计不变。
const TOP_TABS: { key: string; label: string }[] = [
  ...PLAN_TYPE_TABS.filter((t) => t.type !== "api_scenario").map((t) => ({ key: "case-" + t.type, label: t.label })),
  { key: "summary", label: "报告统计" },
];
const MORE_TABS: { key: string; label: string }[] = [
  { key: "links", label: "关联用例" },
  { key: "bugs", label: "计划缺陷" },
  { key: "reports", label: "计划报告" },
  { key: "comments", label: "评论" },
];

// ── 页体 ─────────────────────────────────────────────────────────────────────

function Detail() {
  const { id } = useParams();
  const nav = useNavigate();
  // D1070：计划列表「查看报告」入口带 ?tab=reports 进来。页签改受控：key 只认本页
  // 真实渲染的页签，非法/缺省一律回落 links（旧书签不把页面钉在空页签上）。
  const [sp, setSp] = useSearchParams();
  const { project, user } = useAuth();
  const projectId = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const mayRead = can(perms, "testplan:plan:read");
  // 归档权限位是 :manage——拿 :update 当归档门是 6a 文件头点过的那位最贵的错，这里同尺。
  const canManage = can(perms, "testplan:plan:manage");
  const canLinkRead = can(perms, "testplan:link:read");
  // D225：执行计划是独立权限位（不是 :update）——「改计划配置」与「把计划跑一遍」是两件事。
  const canExecute = can(perms, "testplan:plan:execute");
  // D231：关注是写副作用，门是 :update（后端 plan_follow/plan_unfollow 同一位）；缺位不摆钮。
  const canUpdate = can(perms, "testplan:plan:update");
  // 缺口②：评论写位 testplan:plan:comment（后端新开位，零迁移生效）。读位复用上面的
  // mayRead（testplan:plan:read）——评论列表与计划详情同一道读门。
  const canComment = can(perms, "testplan:plan:comment");
  // 主读（GET /plans/{id}）的四态：在读 / 读到了 / 403（PermEmpty）/ 404·410（原话）/ 其它失败。
  const [plan, setPlan] = useState<PlanDetail | null>(null);
  // D1076：顶栏计划切换下拉的候选清单与它自己的加载/失败态。异步来时可能还是空——
  // 当前计划另由 planOptions 兜底合入，不靠这份清单画当前值。
  const [planList, setPlanList] = useState<PlanRow[]>([]);
  const [planListLoading, setPlanListLoading] = useState(false);
  const [planListFailed, setPlanListFailed] = useState(false);
  // D231：关注钮的忙态（与归档/执行各自独立——互不相干的写动作不共用一个 busy）。
  const [followBusy, setFollowBusy] = useState(false);
  const [planDenied, setPlanDenied] = useState<ApiErr | null>(null);
  const [notFoundMsg, setNotFoundMsg] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [status, setStatus] = useState<PlanStatusOut | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);

  // D225：执行结果的逐条回执（null = 没执行过/已关掉）。投递不等于跑完，
  // 这里只报「投出去几条、几条没投出去及原因」，跑的结果去报告中心看。
  const [execResult, setExecResult] = useState<PlanExecuteResult | null>(null);
  const [execBusy, setExecBusy] = useState(false);
  // R-6：执行配置弹窗（./planDetail/runConfigModal）的开合。它是**执行前的配置入口**，
  // 不是确认框——见下面 executePlan 的注释。
  const [runCfgOpen, setRunCfgOpen] = useState(false);

  // 页签重取信号：页头「刷新」与「执行计划」都只 +1，不去调页签内部的 load*。
  // 这是页签与页体之间唯一的「请重取」通道——传函数就等于把页签的取数又搬回页体。
  const [refreshToken, setRefreshToken] = useState(0);
  const bumpRefresh = useCallback(() => setRefreshToken((n) => n + 1), []);
  // D1150：对齐 MS——顶部只摆 5 个页签（4 个用例类型 + 报告统计），默认「功能测试用例」；
  // 其余入口（关联用例 / 计划缺陷 / 计划报告 / 评论）收进「更多」下拉，一个都不删。
  // D1230：接口测试用例的「接口用例 / 场景用例」也在页内分段器里（同功能页的列表/脑图）。
  const tabKeys = ["links", ...PLAN_TYPE_TABS.map((t) => "case-" + t.type),
    "bugs", "reports", "summary", "comments"];
  const tabParam = sp.get("tab") ?? "";
  const activeTab = tabKeys.includes(tabParam) ? tabParam : "case-functional";
  // D1230：场景用例是「接口测试用例」这一页签里的第二档——顶栏高亮、分段条显隐都跟它走。
  const activeTopKey = activeTab === "case-api_scenario" ? "case-api" : activeTab;
  const [moreOpen, setMoreOpen] = useState(false);
  const switchTab = (k: string): void => {
    const next = new URLSearchParams(sp);
    if (k === "case-functional") next.delete("tab"); else next.set("tab", k);
    setSp(next, { replace: true });
    setMoreOpen(false);
  };

  const loadPlan = useCallback(async (): Promise<void> => {
    if (!id) return;
    try {
      const p = await planApi.get(projectId, id);
      setPlan(p); setPlanDenied(null); setNotFoundMsg(null); setLoadError(null);
    } catch (e: unknown) {
      if (e instanceof ApiErr && e.status === 403) setPlanDenied(e);
      else if (e instanceof ApiErr && (e.status === 404 || e.status === 410)) {
        // 跨项目与不存在同码同文案（services._plan），前端不分句、更不翻译。
        setNotFoundMsg(e.message);
      } else setLoadError(e instanceof ApiErr ? e.message : "计划详情加载失败");
    }
  }, [projectId, id]);
  useEffect(() => { if (mayRead) void loadPlan(); }, [mayRead, loadPlan]);

  // D1076：对齐 MS TestPlanView 的 testPlanListAll——只取第一页 200 条（本仓「下拉取全量」
  // 的既有口径就是 size: 200，见 functionalCases/PublicLibraryPicker）。超出的其余计划不在
  // 候选里；当前计划永远在（planOptions 会兜底合入，antd 对不在 options 里的 value 会
  // 原样显示 id，那就成了拿 id 冒充名字）。读门与主读同一条：无 read 连这条 GET 都不发。
  useEffect(() => {
    if (!mayRead) return;
    let dead = false;
    setPlanListLoading(true); setPlanListFailed(false);
    planApi.list({ project_id: projectId, current: 1, size: 200 })
      .then((r) => { if (!dead) setPlanList(r.items); })
      .catch(() => { if (!dead) { setPlanList([]); setPlanListFailed(true); } })
      .finally(() => { if (!dead) setPlanListLoading(false); });
    return () => { dead = true; };
  }, [mayRead, projectId]);

  const loadStatus = useCallback(async (): Promise<void> => {
    if (!id) return;
    try {
      const s = await planApi.status(projectId, id);
      setStatus(s); setStatusError(null);
    } catch (e: unknown) {
      setStatusError(e instanceof ApiErr ? e.message : "实时状态没取到");
    }
  }, [projectId, id]);
  useEffect(() => { if (mayRead) void loadStatus(); }, [mayRead, loadStatus]);

  // D225：执行计划。**这条路前面没有二次确认框**：动作可逆（最多是多跑了几个 run，重跑是
  // 常态），且回执会把「投了谁/没投谁」全列出来，确认框只会挡住真正的信息。
  // R-6 之后那颗钮开的是**执行配置弹窗**（./planDetail/runConfigModal）——它是改「这次绑哪个
  // 资源池」的**配置入口**，不是确认框：取消 = 一条请求都不发（runConfigModal 的 aliveRef
  // 只管「不再回调 onRun」，「不回调 ⇒ 不 POST」这件事住在下面这条接线上）。
  async function executePlan(): Promise<void> {
    if (!plan || execBusy) return;
    setExecBusy(true);
    try {
      const r = await planApi.execute(plan.id, { project_id: projectId, plan_id: plan.id });
      setExecResult(r);
      // 投递改变了「执行中」的态与逐条结论：状态卡与关联表都必须重取（6b 口径 ⑤）。
      void loadStatus();
      bumpRefresh();
    } catch { /* toast 已在 client 弹（403/404/409 都是后端原话） */ }
    finally { setExecBusy(false); }
  }

  // R-6：那颗钮只开窗，不投递。POST 只在弹窗里点「保存并执行」且池 PATCH 成功之后才发
  // —— 弹窗在 try/finally 之外才回调 onRun（PATCH 失败留原话在原窗可重试；用户在 PATCH
  // 飞行中取消则 aliveRef 拦掉回调），所以接线这一行不需要再判「配置存没存上」。
  //
  // poolId 是弹窗交回来的「刚存的那个池 id」（null = 用户清空 = 不带池跑）。收到后**必须
  // merge 进本地 plan、绝不整块替换**：PATCH 的 PlanOut 不回答关注两问（不带 followed /
  // follower_count），整块覆盖会把星标与「N 人关注」抹成未关注/0 人（⑳g2 钉的就是这条）。
  // 也不重取（loadPlan()）：那是在「保存已成功、执行已投出去」之后再打一发 GET —— 它一旦
  // 抖动（503）就把整页详情翻成「加载失败」空态，比「预选显示旧值」更坏；用 void 吞掉又
  // 只是把陈旧悄悄留着。刚存的值只有弹窗知道，直接传过来 merge 才是零请求且不撒谎。
  function runFromConfig(poolId: string | null): void {
    // 关窗必须排在 executePlan 之前、且中间不许 await / .then（⑳h 源码门 + Task 5 的 C-2
    // 生效前提）：弹窗的 aliveRef 认 props.open，open 还挂着就等于它永远觉得自己活着；
    // 先关窗再投递，回执层也不会被配置窗压在底下。
    //
    // 这条硬约束的**已知代价**（M-7 留案，刻意不修）：池校验失败时，「解释」在这条接线的
    // 错误提示里，而「改绑的把手」在已经被关掉的那扇弹窗里 —— 绑着坏池的用户要多开一次
    // 执行配置窗才能改绑。为什么不顺手改成「失败时把窗留着」：那要让 executePlan 的结果
    // 回到关窗之前（await / .then），而一旦中间有 await，「用户在 PATCH 回来前点了取消、
    // 执行还是发生了」这条 C-2 防线就拆了，⑳h 那条源码门也会红。两害相权：多开一次窗
    // 是一步操作的代价，投了一次用户已经取消的执行是一次事故。
    setRunCfgOpen(false);
    // merge 而非替换（见上）：只写这一格，别的一律沿用 prev。
    setPlan((prev) => (prev ? { ...prev, resource_pool_id: poolId } : prev));
    void executePlan();
  }

  // F-1：弹窗把「资源池」这一格**只写进库、不执行**之后（空态那屏的「清除资源池绑定」），
  // 用它交回来的真值改口本地 plan。merge 的写法与 runFromConfig 逐字同一套（只动这一格，
  // 关注两问不能被抹掉），也不 loadPlan()：这里同样是「写库已经成功」的时刻，补一发 GET
  // 一旦抖动就把整页翻成「加载失败」（上面那段代价分析原样适用）。
  // 与 runFromConfig 的唯一区别是不投递、也不关窗 —— 用户点的是「解开绑定」，窗留着让他
  // 看见那一屏当场改口（腿 F-1a 钉的就是关窗再重开之后的那一屏）。
  function poolStored(poolId: string | null): void {
    setPlan((prev) => (prev ? { ...prev, resource_pool_id: poolId } : prev));
  }

  // 0126：执行模式/环境类型/环境组写入成功后的本地改口（同 poolStored 的「只动这一格」）。
  function configStored(patch: {
    execution_mode: "serial" | "parallel";
    environment_type: "JSON" | "GROUP";
    environment_group_id: string | null;
  }): void {
    setPlan((prev) => (prev ? { ...prev, ...patch } : prev));
  }

  // D231：关注/取关。回执里两问都是后端现查的结果（幂等），页面照抄，不在本地 ±1
  // ——「别人也在关注」这件事只有后端答得准。
  async function toggleFollow(): Promise<void> {
    if (!plan || followBusy) return;
    setFollowBusy(true);
    try {
      const out = plan.followed
        ? await planApi.unfollow(plan.id, { project_id: projectId })
        : await planApi.follow(plan.id, { project_id: projectId });
      setPlan({ ...plan, followed: out.following, follower_count: out.follower_count });
      message.success(out.following ? "已关注" : "已取消关注");
    } catch { /* toast 已在 client 弹 */ } finally { setFollowBusy(false); }
  }

  function archiveOne(): void {
    if (!plan) return;
    Modal.confirm({
      title: `归档计划「${plan.name}」？`,
      content: "归档是终态：归档后计划不再参与执行编排，且**没有反归档入口**（重复归档后端会 409）。",
      okText: "归档", okButtonProps: { danger: true, "data-testid": "plan-detail-archive-ok" },
      cancelText: "取消", centered: true,
      onOk: async () => {
        try {
          const next = await planApi.archive(plan.id, { project_id: projectId });
          // 归档回执是 PlanOut（不回答关注两问）：合并保留已读到的 followed/count，
          // 不让归档顺手把星标抹成未关注（那不是后端答的）。
          setPlan((prev) => (prev ? { ...prev, ...next } : next));
          message.success("已归档");
          void loadStatus(); // 展示态是现算的，归档后 status 取 archived
        } catch { /* toast 已在 client 弹 */ }
      },
    });
  }

  // 无读权限：什么都渲染不了，也**一条请求都不发**（门在 effect 的 mayRead 上）。
  if (!mayRead) {
    return (
      <Alert type="warning" showIcon style={{ marginTop: 8 }} data-testid="plan-detail-no-read"
        message="当前项目没有 testplan:plan:read 权限"
        description="计划详情（含实时状态）需要读权限，权限位在后端把守。" />
    );
  }
  // D38：撞 403 走权限空页——位名只认后端原话。
  if (planDenied) {
    return <PermEmpty error={planDenied} projectName={project?.name ?? ""} context="查看该测试计划" />;
  }
  if (notFoundMsg) {
    // 「报告没取到」同款（reportDetail.tsx:400）：原话进 description，不 closable。
    return (
      <Alert type="error" showIcon style={{ margin: 24 }} data-testid="plan-detail-not-found"
        message="计划没取到——不存在，或它属于别的项目"
        description={<EchoBlock text={notFoundMsg} testid="plan-detail-not-found-text" />} />
    );
  }
  if (!plan) {
    if (loadError) {
      // 非 closable；重试只在「再试一次真的可能不同」的来路递（D142 口径）——transient 在这里。
      // 404/410 走上面的 notFound 分支，那里**不摆重试**：不存在不是暂时。
      return (
        <div style={{ margin: 24 }}>
          <Alert type="error" showIcon data-testid="plan-detail-load-error"
            message="计划详情加载失败" description={<EchoBlock text={loadError} />} />
          <Button style={{ marginTop: 12 }} data-testid="plan-detail-retry"
            onClick={() => { setLoadError(null); void loadPlan(); void loadStatus(); }}>重试</Button>
        </div>
      );
    }
    return <SkeletonDetail testId="plan-detail-loading" />;
  }

  // 展示态只有 /status 给过这一题的答案：status 没取到时**不画态**（用 archived 这个真实
  // 布尔顶上），不拿 plan 猜一个「未开始」——口径 ① 对态同样成立。
  const dm = status ? planDisplayMeta(status.status) : null;

  // D1076：切换计划 = 换路由（同 MS changePlan 的 $router.push），不是就地重拉。
  // /plans/:id 在路由表里没有 key，Detail 实例会被复用 → 先把上一个计划的读数清空，
  // 免得新 id 的 GET 回来之前还挂着旧计划的概览/状态/回执；?tab= 也不带过去（回默认页签）。
  const switchPlan = (next: string): void => {
    if (!plan || next === plan.id) return;
    setPlan(null); setStatus(null);
    setPlanDenied(null); setNotFoundMsg(null); setLoadError(null); setStatusError(null);
    setExecResult(null);
    nav("/plans/" + next);
  };
  // D1076：候选 = 清单按后端顺序 + 当前计划（清单没回/失败/当前计划不在清单里时合入）。
  // 同 id 只留一条，options 的 value 用 id；label 是计划名（当前值才画得出名字）。
  const inList = planList.some((p) => p.id === plan.id);
  const planOptions = (inList ? planList : [plan, ...planList])
    .map((p) => ({ value: p.id, label: p.name }));
  // 当前计划已合入 → 下拉永远至少有它一个选项，notFoundContent 平时不露脸；真正要说的
  // 「没取到/只有一份」由下拉尾部那一句说（不画假选项，也不用 antd 默认的 Empty）。
  const planSwitchHint = planListLoading ? null
    : planListFailed ? "计划清单没取到，只能看到当前计划"
      : planList.length === 0 ? "没有别的计划" : null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <Space style={{ width: "100%", justifyContent: "space-between" }} wrap>
        <Space>
          <Button data-testid="plan-detail-back" onClick={() => nav("/plans")}>返回计划列表</Button>
          {/* D1076：MS 计划详情顶栏左侧的 [计划] + SelectMenu（filterable，默认宽 214px）。
              只补这一个切换入口；右侧关注/刷新/执行/归档原样不动。 */}
          <Typography.Text type="secondary" className="tp-text-sm"
            data-testid="plan-detail-switch-label">[计划]</Typography.Text>
          <Select data-testid="plan-detail-switch" aria-label="切换计划"
            style={{ width: 214 }} showSearch optionFilterProp="label"
            value={plan.id} options={planOptions} loading={planListLoading}
            notFoundContent="没有匹配的计划"
            dropdownRender={(menu) => (
              <>
                {menu}
                {planSwitchHint && (
                  <Typography.Text type="secondary" className="tp-text-sm"
                    style={{ display: "block", padding: "4px 12px 8px" }}
                    data-testid="plan-detail-switch-hint">{planSwitchHint}</Typography.Text>
                )}
              </>
            )}
            onChange={switchPlan} />
        </Space>
        <Space>
          {/* D231：关注（写位 :update；缺位不渲染）。星标由 followed 现查结果驱动，
              计数是详情端点现查的 follower_count——读者没有写位也能看到「N 人关注」。 */}
          {canUpdate && (
            <Button loading={followBusy} data-testid="plan-detail-follow"
              data-followed={String(!!plan.followed)}
              icon={<StarOutlined fill={plan.followed ? "currentColor" : "none"}
                style={{ color: plan.followed ? tpv.func.warning : undefined }} />}
              onClick={() => void toggleFollow()}>
              {plan.followed ? "已关注" : "关注"}
            </Button>
          )}
          <Typography.Text className="tp-text-sm" type="secondary"
            data-testid="plan-detail-follower-count">
            {plan.follower_count ?? 0} 人关注
          </Typography.Text>
          <Button icon={<ReloadOutlined />} data-testid="plan-detail-reload"
            onClick={() => { void loadPlan(); void loadStatus(); bumpRefresh(); }}>刷新</Button>
          {/* D225：执行钮只对未归档计划渲染（后端对归档 409；摆一个点了必失败的钮是假门），
              且权限位是独立的 :execute 不是 :update。
              R-6：testid 与钮的排布**一字不动**（e2e 与 product.contract 认它）——变的只是
              点下去去哪：现在开配置弹窗，POST 在那扇窗里点「保存并执行」之后才发。 */}
          {canExecute && !plan.archived && (
            <Button type="primary" loading={execBusy} data-testid="plan-detail-execute"
              onClick={() => setRunCfgOpen(true)}>执行计划</Button>
          )}
          {/* 归档钮只对未归档计划渲染（终态无反归档——摆了把手就是引人点必失败的假门），
              且权限位是 :manage 不是 :update。 */}
          {canManage && !plan.archived && (
            <Button danger data-testid="plan-detail-archive" onClick={archiveOne}>归档</Button>
          )}
        </Space>
      </Space>

      {/* D726：MS 的计划详情把「计划名/状态/进度」摆成一屏的头部信息区；本仓有卡无区名。
          只补一行小节标题，卡内 testid 与断言一字不动。 */}
      <Typography.Title level={5} style={{ margin: 0 }} data-testid="plan-detail-overview-title">计划概览</Typography.Title>
      <PlanStatusCard plan={plan} status={status} statusError={statusError} displayMeta={dm} />

      {/* D1150：对齐 MS 的计划详情页签——顶栏只有 5 个（4 个用例类型 + 报告统计），
         默认「功能测试用例」；其余入口（关联用例 / 计划缺陷 / 计划报告 / 评论）
          收进「更多」下拉，一个都不删，原来的 data-testid 一个不动。
         D1230：场景用例不再占顶级页签——收进「接口测试用例」页内的分段器（接口用例 | 场景用例）。
          自绘 tab bar：rc-tabs 的默认 bar 会把 10 个页签排成一长条，把 MS 的主次丢掉。
          forceRender 仍留给进页就该在的三张原有卡（links/bugs/reports）——它们的数据本来就是
          进页就取，「切到报告」不该多一次白屏，也会把「没有权限」的说明条藏起来。
          类型页签仍故意**不加 forceRender**：只有激活的「功能测试用例」进页就取数，
          其余 4 个等用户点开才挂（进页不许扇出 5 份用户没要的旧快照）。 */}
      <Tabs
        data-testid="plan-detail-tabs"
        activeKey={activeTopKey}
        onChange={switchTab}
        renderTabBar={(p) => (
          <div className="ant-tabs-nav" role="tablist" aria-orientation="horizontal"
            style={{ position: "relative" }}>
            <div className="ant-tabs-nav-wrap">
              <div className="ant-tabs-nav-list">
                {TOP_TABS.map((t) => {
                  const active = t.key === activeTopKey;
                  return (
                    <div key={t.key} data-node-key={t.key}
                      className={"ant-tabs-tab" + (active ? " ant-tabs-tab-active" : "")}
                      onClick={() => switchTab(t.key)}>
                      <div role="tab" aria-selected={active}
                        id={p.id ? p.id + "-tab-" + t.key : undefined}
                        aria-controls={p.id ? p.id + "-panel-" + t.key : undefined}
                        tabIndex={active ? 0 : -1}
                        className="ant-tabs-tab-btn"
                        style={{ fontSize: "var(--tp-fs-base)",
                          color: active ? "var(--tp-primary-600)" : "var(--tp-text-2)" }}>
                        <span data-testid={"plan-tab-" + t.key}>{t.label}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="ant-tabs-extra-content" style={{ position: "relative", marginLeft: 8 }}>
              <button type="button" data-testid="plan-tab-more" aria-haspopup="menu"
                aria-expanded={moreOpen}
                onClick={() => setMoreOpen((v) => !v)}
                style={{ display: "inline-flex", alignItems: "center", gap: 4, height: 32,
                  padding: "0 10px", border: "1px solid var(--tp-border)",
                  borderRadius: "var(--tp-radius-md)", background: "var(--tp-bg-container)",
                  color: "var(--tp-text-2)", fontSize: "var(--tp-fs-base)", cursor: "pointer",
                  font: "inherit" }}>
                更多 <DownOutlined />
              </button>
              {/* 菜单常驻 DOM、收起只 display:none：快照/测试用 getByTestId 仍找得到每一项，
                  点击照常进页（不是靠 hover 的悬浮层）。 */}
              <div role="menu" data-testid="plan-tab-more-menu"
                style={{ display: moreOpen ? undefined : "none", position: "absolute",
                  top: "calc(100% + 4px)", right: 0, zIndex: "var(--tp-z-anchor-menu)",
                  minWidth: 120, padding: 4, background: "var(--tp-bg-container)",
                  border: "1px solid var(--tp-border)", borderRadius: "var(--tp-radius-md)",
                  boxShadow: "var(--tp-shadow-s1)", whiteSpace: "nowrap" }}>
                {MORE_TABS.map((t) => (
                  <button key={t.key} type="button" role="menuitem"
                    data-testid={"plan-tab-" + t.key}
                    onClick={() => switchTab(t.key)}
                    style={{ display: "block", width: "100%", textAlign: "left",
                      padding: "6px 12px", border: 0, background: "transparent",
                      color: activeTab === t.key ? "var(--tp-primary-600)" : "var(--tp-text-2)",
                      cursor: "pointer", font: "inherit" }}>{t.label}</button>
                ))}
              </div>
            </div>
          </div>
        )}
        items={[
          {
            key: "links",
            label: "关联用例",
            forceRender: true,
            children: (
              <LinksTab planId={plan.id} projectId={projectId} perms={perms} status={status}
                archived={!!plan.archived} refreshToken={refreshToken}
                onStatusChanged={() => void loadStatus()} />
            ),
          },
          /* G02（Phase 1.1）：MS 计划详情的五个类型页签。词表不在这里再写一遍——
             PLAN_TYPE_TABS 是后端 PLAN_CASE_TYPE_TABS（schemas.py）的镜像，配对与键序
             由 planDetail.test.tsx 的源码对表门钉住。故意**不加 forceRender**：
             老四页签进页就取数（D298 时只有四份），再叠六份按需懒挂的页签若也 forceRender，
             进页就是十条请求的扇出，且每份数据都有人按需看——没打开的页签先取数，
             取的就是「用户没要的旧快照」。adb_case 没有对应页签（后端映射表里就没有它，
             词表外 type 走 422），看处在「关联用例」的类型分段器。 */
          ...PLAN_TYPE_TABS.map((t) => ({
            key: "case-" + t.type,
            label: t.label,
            // D1230：接口测试用例是**一页两档**（接口用例 | 场景用例）。两档共用这同一个 pane：
            // 分段条在 CaseTypeTab 之外（无读位时也要点得到），按当前档只挂一个 CaseTypeTab
            // ——不是两份都挂再 display:none，那会多一条用户没要的请求。
            // 场景档的 URL（?tab=case-api_scenario）由 activeTopKey 归一，仍落在这一个 pane 上。
            children: t.type === "api" ? (
              <div>
                <div role="tablist" className="tp-view-seg" data-testid="plan-case-type-seg"
                  aria-label="接口用例类型" style={{ marginBottom: 12 }}>
                  {API_SUBTABS.map((s) => {
                    const subActive = activeTab === "case-" + s.type;
                    return (
                      <button key={s.type} type="button" role="tab" aria-selected={subActive}
                        data-testid={s.type === "api" ? "plan-case-sub-api" : "plan-tab-case-api_scenario"}
                        className={"tp-view-seg__btn" + (subActive ? " tp-view-seg__btn--active" : "")}
                        onClick={() => switchTab("case-" + s.type)}>{s.label}</button>
                    );
                  })}
                </div>
                <CaseTypeTab key={activeTab} tab={PLAN_TYPE_TABS.find((x) => x.type === (activeTab === "case-api_scenario" ? "api_scenario" : "api"))!}
                  planId={plan.id} projectId={projectId} perms={perms}
                  status={status} archived={!!plan.archived} refreshToken={refreshToken}
                  onStatusChanged={() => void loadStatus()} />
              </div>
            ) : t.type === "api_scenario" ? null : (
              <CaseTypeTab tab={t} planId={plan.id} projectId={projectId} perms={perms}
                status={status} archived={!!plan.archived} refreshToken={refreshToken}
                onStatusChanged={() => void loadStatus()} />
            ),
          })),
          {
            key: "bugs",
            label: "计划缺陷",
            forceRender: true,
            children: canLinkRead ? (
              <BugsTab planId={plan.id} projectId={projectId} refreshToken={refreshToken} />
            ) : null,
          },
          {
            key: "reports",
            label: "计划报告",
            forceRender: true,
            children: (
              <ReportsTab planId={plan.id} projectId={projectId} perms={perms}
                refreshToken={refreshToken} />
            ),
          },
          /* G03（Phase 1.2）：报告统计预览的页签壳。同样懒挂——预览的读门是
             report:read，没有这一位的用户连页签都不会点开；权限缺失的说明在组件内部
             （与 reportsTab 的 plan-detail-reports-noread 同款分流）。 */
          {
            key: "summary",
            label: "报告统计",
            children: (
              <SummaryTab planId={plan.id} projectId={projectId} perms={perms}
                refreshToken={refreshToken} />
            ),
          },
          /* 缺口②（2026-12-17）：计划评论页签。读门复用 mayRead（testplan:plan:read）——
             评论列表与计划详情同一道读门，没有这一位的用户连页签都不出（与 minder/bugs
             的缺位不出页签同款）。写位在卡内部按 canComment 分流（无写位只读不摆回复/
             编辑/删除/发表钮）。懒挂：评论不是进页就看的，按需取数。 */
          {
            key: "comments",
            label: "评论",
            children: mayRead ? (
              <div style={{ padding: 16 }}>
                <PlanComments projectId={projectId} planId={plan.id}
                  meId={user?.id ?? ""} canWrite={canComment} />
              </div>
            ) : null,
          },
        ]}
      />

      {/* R-6：执行配置弹窗（本体在 ./planDetail/runConfigModal，Task 5）。这里是**接线**：
          perms 直接传本页上面算好的那份（弹窗是纯展示件，不读全局身份、不读路由参数）；
          onClose 只关这一扇；onRun 见上面 runFromConfig()——PATCH 已成的前提下才走到这里；
          onPoolStored 见上面 poolStored()——只写库不执行的那一趟（清除绑定）也要改口本地 plan，
          否则界面上「还绑着那条绑定」这句话要一直谎到用户刷新为止（挂账 F-1）。
          testid 一枚都不新增：弹窗内部那 15 枚都是 Task 5 已有的。 */}
      <RunConfigModal open={runCfgOpen} plan={plan} projectId={projectId} perms={perms}
        onClose={() => setRunCfgOpen(false)} onRun={runFromConfig} onPoolStored={poolStored}
        onConfigStored={configStored} />

      {/* D225 执行回执：一条一行，成功与跳过同表（跳过带人话原因）。「投递 ≠ 跑完」
          写在弹层正文里，免得有人等这里出通过率。 */}
      <ModalShell open={execResult !== null} title="执行计划回执" size="lg" centered
        data-testid="plan-execute-modal"
        onCancel={() => setExecResult(null)}
        footer={<Button data-testid="plan-execute-close"
          onClick={() => setExecResult(null)}>知道了</Button>}>
        {execResult && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <Alert
              type={execResult.skipped ? "warning" : "success"} showIcon
              message={`已投递 ${execResult.submitted} 条`
                + (execResult.skipped ? `，${execResult.skipped} 条未投递` : "")}
              description="投递不等于跑完：执行结果去报告中心/任务中心看；未投递的每一条在下面都写了原因。" />
            <Table<PlanExecuteResult["items"][number]> size="small" rowKey="link_id"
              dataSource={execResult.items} pagination={false}
              locale={{ emptyText: "计划里还没有关联用例" }}
              columns={[
                { title: "对象", dataIndex: "subject_name" },
                { title: "类型", dataIndex: "subject_type",
                  render: (t: string) => PLAN_SUBJECT_TYPES[t]?.label ?? t },
                { title: "结果", key: "result",
                  render: (_: unknown, r) => (r.run_id
                    ? <Tag color="blue">已投递</Tag>
                    : <Typography.Text type="secondary">{r.reason ?? "未投递"}</Typography.Text>) },
              ]} />
          </div>
        )}
      </ModalShell>
    </div>
  );
}

export default function PlanDetailPage() {
  return (
    <DetailPage testId="page-plan-detail" title="计划详情" className="">
      <ProjectGate><Detail /></ProjectGate>
    </DetailPage>
  );
}
