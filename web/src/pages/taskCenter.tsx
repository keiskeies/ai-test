// 任务中心（D196）：运行概览 + 排队位次 + 停止/重跑 + 详情。
// 数据只来自后端读时聚合（run_record + Celery 队列），页面不编造后台任务。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Button, Input, Select, Space, Statistic, Tag, Tooltip, Typography, message, Modal } from "antd";
import { ReloadOutlined } from "../ui/icons";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import AdminTable from "../ui/AdminTable";
import type { AdminTableProps } from "../ui/AdminTable";
import SelectScopeTitle from "../ui/SelectScopeTitle";
import { SELECT_COL_WIDTH_SCOPE } from "../ui/useRowSelect";
import { MAX_SELECT_ALL, fetchAllIds } from "../shared/selectAll";
import { useServerList } from "../shared/useServerList";
import ListPanel from "../ui/ListPanel";

import EmptyState from "../ui/EmptyState";
import RowActions from "../ui/RowActions";
import SectionCard from "../ui/SectionCard";

import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr, get } from "../api/client";
import {
  SUBJECT_LABELS, taskCenterApi,
  type RetentionCleanupOut, type RetentionPreview, type RetentionSetOut,
  type TaskDetail, type TaskRow, type TaskSummary,
} from "../api/taskcenter";
import { SELECTABLE_TRIGGERS, STATUSES, TRIGGERS, vocabMeta } from "../shared/runVocab";
import { fmtTime } from "../shared/timefmt";
import {
  NO_DATA, RETENTION_DEFAULT_DAYS,
  fmtCount, fmtDuration, fmtPercent, parseRetentionDays, retentionRangeHint,
} from "../shared/numfmt";
import { ListPager } from "../shared/listPagination";
import { ListToolbar, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import type { Option } from "../shared/listToolbar/ListToolbar";
import { useNarrowColumns } from "../shared/useNarrowColumns";
import { useNarrowLayout } from "../ui/useNarrowLayout";
import {
  applyColumnPrefs, emptyFilter, isFilterEmpty,
  type ColumnChoice, type FilterDoc,
} from "../shared/listFilters";
import ModalShell from "../ui/ModalShell";

// D239：列设置面板要露的列（key 与 columns 的 key 逐字一致；ops 是操作钮，不可隐藏）。
// 2026-12-03 交互规范 §7：首屏含勾选框与操作列 ≤8，所以「触发 / 耗时」默认收起——
// 排队视角要答的是「谁在等、排第几、能不能停」，怎么起来的与跑了多久是事后指标。
// defaultHidden 必须两处都写（列 + 这里），否则列设置面板与表头各说一套。
const TASK_COL_CHOICES: ColumnChoice[] = [
  { key: "name", label: "任务" },
  { key: "subject_type", label: "类型" },
  { key: "trigger", label: "触发", defaultHidden: true },
  { key: "status", label: "状态" },
  { key: "pos", label: "排队位次" },
  { key: "elapsed", label: "耗时", defaultHidden: true },
  { key: "by", label: "触发人" },
  { key: "at", label: "创建时间" },
];

type MemberRow = { user_id: string; account: string | null; name: string | null };

// D420：页面私有的 fmtElapsed 已删——数字↔单位（分段阈值/精度/空格）收口 shared/numfmt.ts。

function Center() {
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canStop = can(perms, "task:center:stop");
  const canRerun = can(perms, "task:center:run");
  // D389 第二刀：真清理走项目写位 task:center:manage；全局保留期设置走系统参数位
  // system:info:update（无项目作用域，与 stop/rerun 的项目位各归各）。
  const canManage = can(perms, "task:center:manage");
  const canSysSet = can(perms, "system:info:update");

  const [summary, setSummary] = useState<TaskSummary | null>(null);
  const [state, setState] = useState<"active" | "finished">("active");
  const [current, setCurrent] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [kwDraft, setKwDraft] = useState("");
  const [keyword, setKeyword] = useState("");
  const [subjectType, setSubjectType] = useState<string | undefined>();
  const [queueLength, setQueueLength] = useState<number | null>(null);
  const [queueAvailable, setQueueAvailable] = useState(true);
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [detailErr, setDetailErr] = useState<string | null>(null);
  // D237：批量停止的勾选集。只放 can_stop 的行（勾了但任务已结束会变成假操作）；
  // 每次重拉后按新行集剪一次，防「翻页前勾的、页上已经没有了」的幽灵选中。
  const [selected, setSelected] = useState<string[]>([]);
  // D398：表头「选择所有数据 / 选择可见数据」（与场景页 D291 同口径）。
  // 筛选指纹判定是否换了筛选——变了就退出全选模式，不拿旧条件的 id 批量停新结果集。
  const [selAll, setSelAll] = useState(false);
  const [selAllBusy, setSelAllBusy] = useState(false);
  const selAllRef = useRef(false);
  const selAllSigRef = useRef("");
  // D239：高级搜索条件组 + 列设置偏好 + 触发人候选（枚举选项来自 runVocab 同源词表）。
  const [advFilter, setAdvFilter] = useState<FilterDoc>(emptyFilter());
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [colPref, setColPref] = useColumnPrefs("task_center", TASK_COL_CHOICES.map((c) => c.key));
  // D1611：1024 展开态实测表体 cw=830、固定列合计 748 ⇒ 「任务」列被压到 82px（r9wp-measure2.log）。
  // 与 projectVersions 同一条两级口径：≤1439 让出「触发人」110，≤1200 再让出「创建时间」150。
  // 只影响屏幕上画哪些列，不改 colPref（窄档回来列还在）。
  const narrowCols = useNarrowColumns();
  const narrowLayout = useNarrowLayout();
  // D381 首刀：报告保留期 dry-run 预览（读「将清理多少」，不删除）。独立一份状态，
  // 不混进 summary——它是一条按需查询的预览，不是常驻读数。
  const [retention, setRetention] = useState<RetentionPreview | null>(null);
  const [retentionErr, setRetentionErr] = useState<string | null>(null);
  const [retentionBusy, setRetentionBusy] = useState(false);
  // D389 第二刀：真清理回执（跑完展示「归档 N run / 删了 M 明细 / 清了 K 制品 / 跳了 S 越界 ref」）。
  const [cleanupOut, setCleanupOut] = useState<RetentionCleanupOut | null>(null);
  const [cleanupErr, setCleanupErr] = useState<string | null>(null);
  const [cleanupBusy, setCleanupBusy] = useState(false);
  // D389 第二刀：全局保留期设置（缺省 90，落 kv_setting，无项目作用域）。
  // D420：缺省值来自 numfmt 真源（与后端 _RETENTION_DEFAULT_DAYS 契约对表），不再手抄。
  const [setDays, setSetDays] = useState<string>(String(RETENTION_DEFAULT_DAYS));
  const [setBusy, setSetBusy] = useState(false);
  const [setOut, setSetOut] = useState<RetentionSetOut | null>(null);
  const [setErr, setSetErr] = useState<string | null>(null);

  // D420：预览吃**输入框当下**的天数（合法才发；不合法只报界值提示，不发半吊子请求）。
  const loadRetention = useCallback(async () => {
    const days = parseRetentionDays(setDays);
    if (days === null) { setRetentionErr(retentionRangeHint()); return; }
    setRetentionBusy(true); setRetentionErr(null);
    try {
      setRetention(await taskCenterApi.retentionPreview(pid, days));
    } catch (e) {
      setRetention(null);
      setRetentionErr(e instanceof ApiErr ? e.message : "保留期预览加载失败");
    } finally { setRetentionBusy(false); }
  }, [pid, setDays]);

  // D389 第二刀＋D420 修正：真清理。确认框里的 N ＝ **用户当下输入的天数**（旧版回填
  // preview.retention_days，输入框改成 30 也照 90 删——确认值与实际窗口脱节）；
  // 确认框必须报出「将清理多少」，且数字只能来自真实 dry-run 预览：
  // 输入窗口与已载入预览窗口不一致（或还没预览）时，先按输入窗口现取一份预览再弹确认，
  // 拿不到预览就不弹确认（宁可多点一次，不许拿旧窗口数字哄人删）。
  // 请求体 confirm_retention_days 与 retention_days 都发输入值：后者显式在场，
  // 后端解析窗口才必然等于用户所见（防 kv 全局值 ≠ 输入值时 confirm 门 409 兜圈子）。
  const runCleanup = useCallback(async () => {
    const days = parseRetentionDays(setDays);
    if (days === null) { setCleanupErr(retentionRangeHint()); return; }
    let preview: RetentionPreview | null =
      retention && retention.retention_days === days ? retention : null;
    if (!preview) {
      setCleanupBusy(true);
      try {
        preview = await taskCenterApi.retentionPreview(pid, days);
        setRetention(preview);
      } catch (e) {
        setCleanupErr(e instanceof ApiErr ? e.message : "清理前预览失败，未执行清理");
        return;
      } finally { setCleanupBusy(false); }
    }
    Modal.confirm({
      centered: true,
      title: "按保留 " + days + " 天清理本项目的终态报告？",
      content: "将清理 " + preview.would_archive + " run / " + preview.would_archive_steps
        + " 明细 / " + preview.would_archive_artifacts + " 制品（dry-run 预览口径，保留 "
        + preview.retention_days + " 天窗口）。"
        + "将归档过期终态 run 的步骤明细到冷表、删除其明细/制品行与磁盘字节；"
        + "run 行与报告列表/统计永久保留。越界 ref 会被跳过、不删。",
      okText: "执行清理", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        setCleanupBusy(true); setCleanupErr(null);
        try {
          setCleanupOut(await taskCenterApi.retentionCleanup(pid, days, days));
          setRetention(null);
          message.success("已按保留期清理");
        } catch (e) {
          setCleanupErr(e instanceof ApiErr ? e.message : "清理失败");
        } finally { setCleanupBusy(false); }
      },
    });
  }, [pid, retention, setDays]);

  const applySetDays = useCallback(async () => {
    const d = parseRetentionDays(setDays);
    if (d === null) {
      setSetErr(retentionRangeHint());
      return;
    }
    setSetBusy(true); setSetErr(null);
    try {
      setSetOut(await taskCenterApi.retentionSet(d));
      message.success("全局保留期已设为 " + d + " 天");
    } catch (e) {
      setSetErr(e instanceof ApiErr ? e.message : "设置失败");
    } finally { setSetBusy(false); }
  }, [setDays]);

  /** D398：列表条件的唯一组装点——load 与「选择所有数据」的翻页拉取共用。 */
  type TaskQuery = {
    pid: string; state: "active" | "finished"; subjectType: string | undefined;
    keyword: string; filter: FilterDoc; current: number; pageSize: number;
  };
  const query = useMemo<TaskQuery>(() => ({
    pid, state, subjectType, keyword, filter: advFilter, current, pageSize,
  }), [pid, state, subjectType, keyword, advFilter, current, pageSize]);

  const buildListQuery = useCallback((sizeArg: number, currentArg: number, q: TaskQuery) => ({
    project_id: q.pid, state: q.state, subject_type: q.subjectType,
    keyword: q.keyword || undefined, current: currentArg, size: sizeArg,
    // 空条件不拼参数（与列表页同一把尺：URL 里不出现骗人的 filter=）
    filter: isFilterEmpty(q.filter) ? undefined : JSON.stringify(q.filter),
  }), []);
  /** 筛选指纹：全选只对「按下全选时的那套条件」负责；一切筛选变化都退出。 */
  const filterSig = JSON.stringify([pid, state, subjectType, keyword,
    isFilterEmpty(advFilter) ? null : advFilter]);

  const fetchPage = useCallback(async (q: TaskQuery) => {
    const [s, r] = await Promise.all([
      taskCenterApi.summary(q.pid),
      taskCenterApi.list(buildListQuery(q.pageSize, q.current, q)),
    ]);
    const queue = q.state === "active"
      ? await taskCenterApi.queue(q.pid).catch(() => null)
      : null;
    return { items: r.items, total: r.total, side: { summary: s, queue } };
  }, [buildListQuery]);

  const { rows, total, loading, error: loadError, reload } = useServerList({
    query,
    load: fetchPage,
    errorText: (e) => (e instanceof ApiErr ? e.message : "任务列表加载失败"),
    onLoaded: (q, payload) => {
      setSummary(payload.side!.summary);
      // 普通勾选只保留本页仍可停的行；全选模式是显式例外（跨页保留，后端按条跳过）。
      if (!selAllRef.current) {
        setSelected((prev) => prev.filter((id) => payload.items.some((x) => x.id === id && x.can_stop)));
      }
      if (q.state === "active") {
        setQueueLength(payload.side!.queue?.queue_length ?? null);
        setQueueAvailable(payload.side!.queue?.available ?? false);
      }
    },
  });

  // D398：换筛选 = 换集合，退出全选模式并清空；同筛选下翻页保留跨页全量。
  useEffect(() => {
    if (selAllRef.current && selAllSigRef.current !== filterSig) {
      selAllRef.current = false;
      setSelAll(false);
      setSelected([]);
    }
  }, [filterSig]);

  // ── D398：表头全选范围（复刻 MS「选择所有数据 / 选择可见数据」）───────────────
  /** 只选当前页（MS 的「选择可见数据」） */
  function pickVisible(on: boolean): void {
    selAllRef.current = false;
    setSelAll(false);
    setSelected(on ? rows.map((r) => r.id) : []);
  }
  async function selectAllData(): Promise<void> {
    setSelAllBusy(true);
    try {
      const { ids, truncated } = await fetchAllIds(
        async (cur) => {
          const page = await taskCenterApi.list(buildListQuery(200, cur, query));
          return { items: page.items, total: page.total ?? null };
        },
        (r) => r.id,
      );
      selAllRef.current = true;
      selAllSigRef.current = filterSig;
      setSelAll(true);
      setSelected(ids);
      if (truncated) message.warning("一次最多全选 " + MAX_SELECT_ALL + " 条，请先用筛选缩小范围");
      else message.success("已选择当前筛选下的 " + ids.length + " 个任务");
    } catch {
      message.error("全选失败：没有取完当前筛选下的任务，请重试");
    } finally {
      setSelAllBusy(false);
    }
  }
  /** 批量动作成功后清空选择并退出全选模式 */
  function clearSel(): void {
    selAllRef.current = false;
    setSelAll(false);
    setSelected([]);
  }

  // 触发人候选：只用于高级搜索下拉（列表里的名字由后端 created_by_name 给，不靠这份）。
  // 拉不到就空着——筛选仍然可以按 id 走，不把「没取到成员」演成页面报错。
  useEffect(() => {
    void (async () => {
      try {
        const r = await get<{ items: MemberRow[] }>("/projects/" + encodeURIComponent(pid) + "/members",
          { silent: true });
        setMembers(r.items);
      } catch { setMembers([]); }
    })();
  }, [pid]);

  async function stop(row: TaskRow): Promise<void> {
    Modal.confirm({
      centered: true, title: "停止任务「" + row.subject_name + "」？",
      content: "取消旗在步骤边界生效；已完成的步骤与结果保留可读。",
      okText: "停止", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await taskCenterApi.stop(pid, row.id);
          message.success("已请求停止");
          await reload();
        } catch { /* toast */ }
      },
    });
  }

  async function batchStop(): Promise<void> {
    if (selected.length === 0) return;
    Modal.confirm({
      centered: true, title: "停止选中的 " + selected.length + " 个任务？",
      content: "取消旗在步骤边界生效；已结束或已在取消中的任务会被跳过，结果按条计数。",
      okText: "批量停止", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        try {
          const out = await taskCenterApi.batchStop(pid, selected);
          const extra = (out.skipped ? "，跳过 " + out.skipped : "")
            + (out.failed.length ? "，失败 " + out.failed.length : "");
          message.success("已停止 " + out.stopped + " 个任务" + extra);
          clearSel();
          await reload();
        } catch { /* toast */ }
      },
    });
  }

  async function rerun(row: TaskRow): Promise<void> {
    try {
      const out = await taskCenterApi.rerun(pid, row.id);
      message.success("已重新投递：" + out.run_id.slice(0, 8));
      setState("active");
      await reload();
    } catch { /* toast */ }
  }

  async function openDetail(row: TaskRow): Promise<void> {
    setDetailErr(null);
    try { setDetail(await taskCenterApi.detail(pid, row.id)); }
    catch (e) { setDetailErr(e instanceof ApiErr ? e.message : "详情加载失败"); }
  }

  // 高级搜索下拉候选：类型用本页的 SUBJECT_LABELS（见 taskcenter.ts 的注释，api_case 在
  // 这页必须叫「接口用例」，与 runVocab 的「用例」是有意的两套口径）；触发/状态直接用
  // runVocab——触发用 SELECTABLE_TRIGGERS（webhook 是 reserved，不作为候选，但库里真存了
  // webhook 的行仍在下方用全量 TRIGGERS 渲染，不会变成一个筛不出来的隐形值，与 runs.tsx 同法）。
  const filterValueOptions: Record<string, Option[]> = {
    subject_type: Object.entries(SUBJECT_LABELS).map(([value, label]) => ({ value, label })),
    trigger: Object.entries(SELECTABLE_TRIGGERS).map(([value, v]) => ({ value, label: v.label })),
    status: Object.entries(STATUSES).map(([value, v]) => ({ value, label: v.label })),
    created_by: members.map((m) => ({ value: m.user_id, label: m.name ?? m.account ?? m.user_id })),
  };

  // D420：通过率 = 「回执上的率 + 回执上的分母」。分子（passed）与分母（executed）
  // 都是后端 task_summary 的现成字段，前端只摆不加减（自拼桶求和错一次就是永久假账）。
  // 三态：executed>0 → 「62.5%（20/32）」；executed=0 → 无数据样式 + tooltip 说明
  // 无分母（0 是合法读数＝还没有已执行的终态，不是 0% 通过）；executed 缺字段
  // （旧后端回执）→ 同样按「没取到」处理，绝不把无分母的率演成 0%。
  const executed = summary ? summary.executed : null;
  const passHasDenom = typeof executed === "number" && executed > 0;
  // **Tooltip 恒在、只在 executed===0 时才给 title**（D420 修正）。原先写成
  // `executed === 0 ? <Tooltip>{passStat}</Tooltip> : passStat`，React 在
  // summary 到货那一次重渲染里换掉的是**元素类型**⇒ 整棵子树卸载重建。真实后果：
  // 首帧（summary=null，走 else）画的 Statistic 会被销毁，用户此刻正指着它就没有
  // tooltip；测试里则是拿到的节点变僵尸、hover 永远弹不出来。antd 对空 title
  // 不渲染浮层，所以「恒包一层」没有视觉代价。
  const passStat = (
    <Tooltip title={executed === 0 ? "已执行 0 条，无分母" : undefined}>
      <Statistic
        data-testid="task-pass-stat"
        title={passHasDenom
          ? <>通过率 <span data-testid="task-pass-denom">（{fmtCount(summary?.passed)}/{executed}）</span></>
          : "通过率"}
        value={passHasDenom ? fmtPercent(summary?.pass_rate) : NO_DATA}
      />
    </Tooltip>
  );

  return (
    <div className="tp-fill tp-fill-body">
      <div style={{ flex: "0 0 auto" }} data-testid="task-summary-strip">
        <div className="tp-card tp-card--pad-sm tp-card--gap" data-testid="task-summary">
          <Space size={32} wrap>
            <Statistic title="任务总数" value={fmtCount(summary?.total)} />
            <Statistic title="排队中" value={fmtCount(summary?.queued)} />
            <Statistic title="运行中" value={fmtCount(summary?.running)} />
            {passStat}
            <Statistic title="平均耗时" data-testid="task-avg-stat"
              value={fmtDuration(summary?.avg_elapsed_ms)} />
            {state === "active" && (
              <Statistic title="队列长度" value={queueAvailable ? fmtCount(queueLength) : NO_DATA} />
            )}
          </Space>
        </div>
      </div>
      {/* D420：保留期从 KPI 读数卡里搬出来，独立成区（SectionCard「保留期」）。
          原先预览/设置/清理三条工具挤在统计卡下沿，「执行清理」（删数据的危险动作）
          和只读读数同层混排，看不出它重。现在：读数归读数，动作归动作；区内顺序
          预览 → 设置 → **执行清理放最后**（危险项殿后，与 RowActions/BulkBar 同律）。
          界值提示语由 numfmt 常量生成（retentionRangeHint），不再手抄。 */}
      <div style={{ flex: "0 0 auto" }} className="mb-16">
        <SectionCard testId="task-retention" title="保留期"
          desc={"预览、设置与清理都按输入框当下的天数执行；" + retentionRangeHint()}>
          <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
            <Button size="small" data-testid="retention-preview-btn" loading={retentionBusy}
              onClick={() => void loadRetention()}>
              保留期预览
            </Button>
            {retentionErr && <Typography.Text type="danger" className="tp-text-sm">{retentionErr}</Typography.Text>}
            {retention && (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="retention-preview">
                保留 {retention.retention_days} 天 · 终态 {retention.terminal_total} 条 ·
                将清理 {retention.would_archive} run / {retention.would_archive_steps} 明细 /{" "}
                {retention.would_archive_artifacts} 制品（dry-run，不删除）
              </Typography.Text>
            )}
            {/* D389 第二刀：全局保留期设置（系统参数位 system:info:update，无项目作用域）。 */}
            {canSysSet && (
              <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }} data-testid="retention-set">
                <Input size="small" style={{ width: 64 }} value={setDays}
                  data-testid="retention-set-input"
                  onChange={(e) => setSetDays(e.target.value)} />
                <Button size="small" data-testid="retention-set-btn" loading={setBusy}
                  onClick={() => void applySetDays()}>
                  设置保留期
                </Button>
              </span>
            )}
            {setErr && <Typography.Text type="danger" className="tp-text-sm">{setErr}</Typography.Text>}
            {setOut && (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="retention-set-out">
                全局保留期 {setOut.retention_days} 天（{setOut.source}）
              </Typography.Text>
            )}
            {/* D389 第二刀：真清理（项目写位 task:center:manage），二次确认后才发删除请求。
                D420：危险动作排本区最后一位；确认框报「将清理多少」且天数取输入值。 */}
            {canManage && (
              <Button size="small" danger data-testid="retention-cleanup-btn" loading={cleanupBusy}
                onClick={() => void runCleanup()}>
                执行清理
              </Button>
            )}
            {cleanupErr && <Typography.Text type="danger" className="tp-text-sm">{cleanupErr}</Typography.Text>}
            {cleanupOut && (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="retention-cleanup">
                已按 {cleanupOut.retention_days} 天清理：归档 {cleanupOut.archived_runs} run ·
                删 {cleanupOut.archived_steps} 明细 / {cleanupOut.archived_artifacts} 制品 ·
                清 {cleanupOut.archived_artifact_files} 字节文件
                {cleanupOut.skipped_bad_ref > 0
                  ? ` · 跳过 ${cleanupOut.skipped_bad_ref} 越界 ref` : ""}
              </Typography.Text>
            )}
          </div>
        </SectionCard>
      </div>
      {/* D239：高级搜索 + 本页快捷筛选**同一条线**（2026-11-26 统一）：筛选在左、
          动作在右。统计条留在上方自己一张卡（它是读数，不是筛选件）。 */}
      <ListPanel toolbar={(<>
        <ListToolbar projectId={pid} viewType="task_center"
          filter={advFilter} onFilterChange={(f) => { setAdvFilter(f); setCurrent(1); }}
          /* 本页有自己的服务端 keyword（同时搜名称与 run id），所以用 lead 把它放在最前，
             不用通用快捷搜索——两个框搜的是同一片数据，只会让人不知道该用哪个。 */
          lead={(
            <Input.Search allowClear placeholder="名称 / run id" style={{ width: 220 }} value={kwDraft}
              onChange={(e) => setKwDraft(e.target.value)}
              onSearch={() => { setKeyword(kwDraft.trim()); setCurrent(1); }} />
          )}
          allColumns={TASK_COL_CHOICES} columnPref={colPref} onColumnPrefChange={setColPref}
          valueOptions={filterValueOptions}
          canSaveView={can(perms, "search:view:create")}
          canDeleteView={can(perms, "search:view:delete")}
          filters={(
          <>
            <Select value={state} style={{ width: 120 }}
              onChange={(v) => { setState(v as "active" | "finished"); setCurrent(1); }}
              options={[{ value: "active", label: "运行中" }, { value: "finished", label: "已结束" }]} />
            <Select allowClear placeholder="任务类型" style={{ width: 130 }} value={subjectType}
              onChange={(v) => { setSubjectType(v); setCurrent(1); }}
              options={Object.entries(SUBJECT_LABELS).map(([value, label]) => ({ value, label }))} />
          </>
          )}
          extra={(
          <>
            <Tooltip title="刷新"><Button icon={<ReloadOutlined />} aria-label="刷新"
              data-testid="task-reload" onClick={() => void reload()} /></Tooltip>
          </>
          )} />
        {/* 批量入口（2026-12-11 收进行首竖排 ⋮ 的菜单）：选中才出现——此前「批量停止（N）」
            常驻右段，工具栏宽度随勾选抖动，未选中时也占着一格位置。 */}
        {loadError && <Alert type="error" showIcon style={{ marginBottom: 12 }}
          message="任务列表加载失败" description={loadError} />}
      </>)}>
      <AdminTable<TaskRow> rowKey="id" loading={loading} dataSource={rows} pagination={false}
        batchMenu={canStop ? {
          count: selected.length,
          totalCount: total,
          scope: selAll ? "all" : "page",
          onSelectAll: selAll ? undefined : () => void selectAllData(),
          onClear: clearSel,
          testId: "task-batch-bar",
          actions: [{ key: "stop", label: "批量停止", danger: true, testId: "task-batch-stop", onClick: () => void batchStop() }],
        } : null}
        rowSelection={canStop ? {
          selectedRowKeys: selected,
          // D398：手动勾/取消 = 退出「所有数据」模式
          onChange: (keys) => { selAllRef.current = false; setSelAll(false); setSelected(keys.map(String)); },
          getCheckboxProps: (r) => ({ disabled: !r.can_stop }),
          columnWidth: SELECT_COL_WIDTH_SCOPE,
          columnTitle: (
            <SelectScopeTitle testIdPrefix="task"
              allSelected={selAll}
              pageAll={rows.length > 0 && rows.every((r) => selected.includes(r.id))}
              pageSome={rows.some((r) => selected.includes(r.id))}
              visibleCount={rows.length} totalCount={total} busy={selAllBusy}
              onToggle={(on) => pickVisible(on)}
              onPickVisible={(on) => pickVisible(on)}
              onSelectAll={() => void selectAllData()} />
          ),
        } : undefined}
        locale={{ emptyText: loadError ? (
          <EmptyState variant="error" title="任务列表没取到，以上方提示为准"
            primary={<Button size="small" onClick={() => void reload()}>重试</Button>} />
        ) : (
          /* 空态分「真的没有」与「被筛空的」两种语气（§6.5）：关键词/类型/高级条件
             任一在场时，这一屏的空是筛出来的，不能说成「这个项目没有任务」。 */
          <EmptyState
            variant={keyword || subjectType || !isFilterEmpty(advFilter) ? "filtered" : "first"}
            title={state === "active" ? "当前没有运行中或排队中的任务" : "还没有已结束的任务"} />
        ) }}
        columns={applyColumnPrefs<NonNullable<AdminTableProps<TaskRow>["columns"]>[number]>([
          { title: "任务", key: "name", render: (_, r) => (
            <Typography.Link onClick={() => void openDetail(r)} data-testid="task-row-name">
              {r.subject_name}
            </Typography.Link>) },
          { title: "类型", key: "subject_type", dataIndex: "subject_type", width: 100, render: (v: string) => (
            <Tag>{SUBJECT_LABELS[v] ?? v}</Tag>) },
          { title: "触发", key: "trigger", dataIndex: "trigger", width: 90, defaultHidden: true,
            render: (v: string) => (
            TRIGGERS[v]?.label ?? v) },
          { title: "状态", key: "status", dataIndex: "status", width: 100, render: (v: string, r) => {
            const m = vocabMeta(STATUSES, v);
            return (
              <Space size={4}>
                <Tag color={m.color}>{m.label}</Tag>
                {r.cancel_requested && <Tag color="warning">取消中</Tag>}
              </Space>
            );
          } },
          { title: "排队位次", key: "pos", width: 100, render: (_, r) => (
            r.queue_position != null ? "#" + r.queue_position : "—") },
          { title: "耗时", key: "elapsed", width: 100, defaultHidden: true,
            render: (_, r) => fmtDuration(r.elapsed_ms) },
          { title: "触发人", key: "by", width: 110, render: (_, r) => r.created_by_name ?? "—" },
          { title: "创建时间", key: "at", width: 150, render: (_, r) => (
            <Typography.Text type="secondary" className="tp-text-sm">
              {fmtTime(r.created_at, { seconds: false }) ?? "—"}
            </Typography.Text>) },
          // 行操作两目标（交互规范 §3）：详情常驻做主操作，停止/重跑收进 ⋯，
          // 危险项（停止）置底 + 分隔线；条件不成立的项不传（不摆禁用按钮）。
          { title: "", key: "ops", width: 96, fixed: "right", render: (_, r) => (
            <RowActions testId="task-row-actions"
              primary={{ label: "详情", testId: "task-row-open", onClick: () => void openDetail(r) }}
              items={[
                ...(canRerun && r.can_rerun ? [{
                  key: "rerun", label: "重跑", testId: "task-rerun", onClick: () => void rerun(r),
                }] : []),
                ...(canStop && r.can_stop ? [{
                  key: "stop", label: "停止", danger: true, separatorBefore: true, testId: "task-stop",
                  onClick: () => void stop(r),
                }] : []),
              ]} />
          ) },
        ], colPref).filter((c) => !((narrowCols && c.key === "by") || (narrowLayout && c.key === "at")))}
        cardFooter={(
          <div className="tp-cardfoot">
            <Typography.Text type="secondary" className="tp-cardfoot-note tp-text-sm">
              {queueAvailable ? "" : "队列位次暂不可用（Redis 未连上）· "}
              队列位次来自 Celery 实际队列，不是估算
            </Typography.Text>
            <ListPager current={current} pageSize={pageSize} total={total}
              onPage={setCurrent} onPageSize={(s) => { setPageSize(s); setCurrent(1); }} />
          </div>
        )}
      />
      </ListPanel>

      <ModalShell open={detail !== null || detailErr !== null} onCancel={() => { setDetail(null); setDetailErr(null); }}
        centered size="md" footer={null} title="任务详情">
        {detailErr && <Alert type="error" showIcon message={detailErr} />}
        {detail && (
          <Space direction="vertical" size={8} style={{ width: "100%" }}>
            <Typography.Title level={5} style={{ margin: 0 }}>{detail.subject_name}</Typography.Title>
            <Space size={8} wrap>
              <Tag>{SUBJECT_LABELS[detail.subject_type] ?? detail.subject_type}</Tag>
              {(() => { const m = vocabMeta(STATUSES, detail.status); return (
                <Tag color={m.color}>{m.label}</Tag>); })()}
              <Typography.Text type="secondary">{TRIGGERS[detail.trigger]?.label ?? detail.trigger}</Typography.Text>
            </Space>
            <Typography.Text>run id：{detail.id}</Typography.Text>
            <Typography.Text>耗时：{fmtDuration(detail.elapsed_ms)}</Typography.Text>
            <Typography.Text>创建：{fmtTime(detail.created_at) ?? "—"} · 开始：{fmtTime(detail.started_at) ?? "—"} · 结束：{fmtTime(detail.finished_at) ?? "—"}</Typography.Text>
            {detail.error && <Alert type="error" showIcon message={detail.error} />}
            <Typography.Text strong>步骤状态</Typography.Text>
            <Space size={8} wrap>
              {Object.entries(detail.step_counts).length === 0
                ? <Typography.Text type="secondary">没有步骤明细</Typography.Text>
                : Object.entries(detail.step_counts).map(([k, v]) => <Tag key={k}>{k}: {v}</Tag>)}
            </Space>
            {detail.stats && (
              <Typography.Paragraph type="secondary" style={{ whiteSpace: "pre-wrap", marginBottom: 0 }}>
                {JSON.stringify(detail.stats, null, 2)}
              </Typography.Paragraph>
            )}
          </Space>
        )}
      </ModalShell>
    </div>
  );
}

export default function TaskCenterPage() {
  const { project } = useAuth();
  return (
    <div data-testid="page-task-center" className="tp-fill-stack">
      <PageHead title="任务中心"
        desc="看谁在排队、谁在跑，可以停止和重跑；排队位次只在「运行中」这一档取，右上角刷新拿最新一次结果。" />
      <ProjectGate>{project ? <Center /> : null}</ProjectGate>
    </div>
  );
}
