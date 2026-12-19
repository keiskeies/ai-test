// P0-6「UI 场景」管理页（0110 / §4.7；MS 的「场景」在 UI 域 = 多步骤合一执行的资产）。
// 形状逐字镜像 uiSuites.tsx：单表页（左树是元素库/用例页的事，场景一期不挂树）、
// 工具栏刷新/回收站/新建 + 关键词搜索、行操作 1 主 + ⋯、批量收进行首竖排 ⋮。
//
// 与套件的三处不同，都有后端依据（scenario_services.py 文件头 + schemas.py:254-265）：
// ① 没有 description / sort / 拖拽排序——0110 没给这些列，不发明列、不拿相邻列冒充；
// ② steps 用 JSON 文本域编辑（uiCases 的 StepListEditor 要整份命令描述符，W1 不搬），
//    保存前用 ui/commands.validateCommands 做本地预检，与后端同一把尺（后端是最终真相）；
// ③ 「彻底删除」没有陪葬语义——没有任何表指回场景（PLAN_LINK_SUBJECT_TYPES 缺位），
//    物理删除就是删这一行，回执也没有 detached 计数可报，文案不许编一个数。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert, Button, Input, Modal, Select, Space, Switch, Tooltip, Typography, message,
} from "antd";
import { PlusOutlined, ReloadOutlined } from "../ui/icons";
import EmptyState from "../ui/EmptyState";
import RowActions from "../ui/RowActions";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import AdminTable from "../ui/AdminTable";
import ListPanel from "../ui/ListPanel";
import { FilterBar } from "../ui/Toolbar";
import ModalShell from "../ui/ModalShell";
import StatusDot, { toneOfTagColor } from "../ui/StatusDot";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr, get } from "../api/client";
import { uiScenarioApi, type UiScenarioRow } from "../api/uiScenario";
import { fmtTime } from "../shared/timefmt";
import { STATUSES } from "../shared/runVocab";
import { rowSelBatch } from "../ui/batchMenu";
import { useRowSelect } from "../ui/useRowSelect";
import { announceBatch, exportRowsCsv, runEach } from "../shared/batchRun";
import { validateCommands } from "../ui/commands";
import { ownerLabel, MEMBERS_FAILED, MEMBERS_LOADING, membersReady, type MemberLookup } from "../shared/ownerName";
import { assetPriorityColumn, assetUpdatedColumn } from "../ui/assetColumns";
import { useColumnPrefs, ColumnSettingsPopover } from "../shared/listToolbar/ListToolbar";
import { applyColumnPrefs, type ColumnChoice } from "../shared/listFilters";
import type { ColumnsType } from "antd/es/table";
import type { Page } from "../api/api";

type Row = UiScenarioRow;
type MemberRow = { user_id: string; account: string | null; name: string | null };

// 列设置候选（D690 验收修）：键与列数组 key 逐字一致（applyColumnPrefs 按 key 匹配）。
// 负责人/更新时间是 P2 元信息，默认收起 → 首屏 7 列（AGENTS §6 ≤8）。
// 回收站两列（delby/delat）hideInSetting 不入候选；行操作列无 key 不入候选。
const UI_SCENARIO_COL_CHOICES: ColumnChoice[] = [
  { key: "name", label: "名称" },
  { key: "priority", label: "优先级" },
  { key: "enabled", label: "启用" },
  { key: "step_count", label: "步骤数" },
  { key: "owner", label: "负责人", defaultHidden: true },
  { key: "last", label: "最近结果" },
  { key: "upd", label: "更新时间", defaultHidden: true },
];

/** 新建 / 编辑弹窗的两种打开态共用一个 state：new 无初值，edit 带整行。 */
type FormOpen = { mode: "new" } | { mode: "edit"; row: Row } | null;

/** steps JSON 文本域的编辑态：文本 + 本地预检问题（与后端 validateCommands 同源规则）。 */
type StepsDraft = { text: string; issues: ReturnType<typeof validateCommands> };

function ScenariosWorkbench() {
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canCreate = can(perms, "ui:scenario:create");
  const canUpdate = can(perms, "ui:scenario:update");
  const canDelete = can(perms, "ui:scenario:delete");
  // 执行位与后端 ui_scenario_run 的 ctx.require 同位（suite_services.py:384/404）。
  const canRun = can(perms, "ui:scenario:run");

  const [items, setItems] = useState<Row[]>([]);
  const [recycled, setRecycled] = useState<Row[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [inRecycled, setInRecycled] = useState(false);
  // D180：视图模板读 shownRecycled——只在取数成功那一刻跟行一起翻，失败不翻。
  const [shownRecycled, setShownRecycled] = useState(false);
  const inRecycledRef = useRef(false);
  // 场景是本地小表（一次全量、无服务端分页），关键词就地过滤即可；
  // 「共 N 个」报的是**当前这一摞**的全量，筛后行不配报「共」。
  const [kw, setKw] = useState("");

  // 负责人列要名字不是 id：成员表拉一次。失败如实标 failed（ownerLabel 会说「名字未取到」），
  // 不静默把 uuid 当名字摊出去——同 uiCases.tsx:437 的口径。
  const [members, setMembers] = useState<MemberLookup>(MEMBERS_LOADING);
  // 列偏好（D690 验收修）：defaultHidden 声明了就要接 applyColumnPrefs 才生效，
  // 否则负责人/更新时间照画、首屏 9 列超 ≤8。与 uiCases/scenes 同一套 useColumnPrefs。
  const [colPref, setColPref] = useColumnPrefs("ui_scenario", UI_SCENARIO_COL_CHOICES.map((c) => c.key));

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setLoadError(null);
    try {
      // include_recycled 恒取 true：回收站与正常列表一次拿齐（与套件页同形）。
      const r = await uiScenarioApi.list(pid, true);
      setItems(r.items ?? []);
      setRecycled(r.recycled ?? []);
      setShownRecycled(inRecycledRef.current);
    } catch (e) {
      setItems([]); setRecycled([]);
      setLoadError(e instanceof ApiErr ? e.message : "场景列表没取到（网络或后端故障）");
    } finally { setLoading(false); }
  }, [pid]);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    setMembers(MEMBERS_LOADING);
    void (async () => {
      try {
        const m = await get<Page<MemberRow>>("/projects/" + encodeURIComponent(pid) + "/members", { silent: true });
        const map: Record<string, string> = {};
        for (const x of m.items) map[x.user_id] = x.name ?? x.account ?? x.user_id;
        setMembers(membersReady(map));
      } catch { setMembers(MEMBERS_FAILED); }
    })();
  }, [pid]);

  function toggleRecycled(v: boolean): void {
    inRecycledRef.current = v;
    setInRecycled(v);
    void load();
  }

  const isFiltered = kw.trim() !== "";
  const rows = useMemo(() => {
    const src = shownRecycled ? recycled : items;
    const q = kw.trim().toLowerCase();
    if (!q) return src;
    return src.filter((r) => r.name.toLowerCase().includes(q));
  }, [shownRecycled, items, recycled, kw]);

  // 勾选列全站统一（ui/useRowSelect.tsx）。场景有「执行 / 放入回收站 / 恢复」三个真动作，
  // 回收站视图与正常视图各给自己的那个；无权限位的人退化为导出所选。
  const sel = useRowSelect<Row>({
    rows, getId: (r) => r.id, testIdPrefix: "ui-scenario",
    resetKey: pid + "|" + shownRecycled + "|" + kw,
  });
  const [batchBusy, setBatchBusy] = useState(false);
  // 只读用户导出用的列（与表同源的字段；表格自己的列是内联的，不为此搬动整段 JSX）。
  const exportCols: ColumnsType<Row> = [
    { title: "名称", dataIndex: "name" },
    { title: "优先级", dataIndex: "priority" },
    { title: "步骤数", dataIndex: "step_count" },
    { title: "更新时间", dataIndex: "updated_at" },
  ];

  // —— 新建 / 编辑（一个弹窗两种用途；PATCH 只带改过的字段）——
  const [form, setForm] = useState<FormOpen>(null);
  const [fName, setFName] = useState("");
  const [fPriority, setFPriority] = useState("P2");
  const [fEnabled, setFEnabled] = useState(true);
  const [steps, setSteps] = useState<StepsDraft>({ text: "[]", issues: [] });
  const [busy, setBusy] = useState(false);

  /** steps 文本 → 预检。解析失败也算一条 issue（后端 422 的前置，本地先说人话）。 */
  function revalidate(text: string): StepsDraft {
    try {
      const parsed = JSON.parse(text);
      return { text, issues: validateCommands(parsed) };
    } catch (e) {
      return { text, issues: [{ index: -1, code: "bad_json",
        message: "命令序列必须是合法 JSON 数组（§7.2）：" + (e instanceof Error ? e.message : String(e)) }] };
    }
  }

  function openNew(): void {
    setFName(""); setFPriority("P2"); setFEnabled(true);
    setSteps({ text: "[]", issues: [] });
    setForm({ mode: "new" });
  }
  function openEdit(r: Row): void {
    setFName(r.name); setFPriority(r.priority); setFEnabled(r.enabled);
    // 列表侧 steps 可能为空数组（列表省逐行校验），但编辑要真值——打开时现拉一次详情。
    void (async () => {
      try {
        const full = await uiScenarioApi.get(pid, r.id);
        setSteps(revalidate(JSON.stringify(full.steps ?? [], null, 2)));
      } catch {
        // 详情拉不到就退回行内 steps（可能不准，但弹窗不该因一次取数失败打不开）。
        setSteps(revalidate(JSON.stringify(r.steps ?? [], null, 2)));
      }
    })();
    setForm({ mode: "edit", row: r });
  }

  async function submitForm(): Promise<void> {
    if (!form) return;
    const v = fName.trim();
    if (!v) { message.warning("场景名必填"); return; }
    let parsedSteps: Array<Record<string, unknown>>;
    try {
      parsedSteps = JSON.parse(steps.text);
    } catch { message.warning("命令序列不是合法 JSON，先修好再保存"); return; }
    // 本地预检：与后端同一把尺。有 issue 就拦下来（后端是最终真相，但本地先说人话）。
    const issues = validateCommands(parsedSteps);
    if (issues.length > 0) {
      message.warning("命令序列有问题：" + (issues[0]?.message ?? "见预检提示"));
      setSteps((s) => ({ ...s, issues }));
      return;
    }
    setBusy(true);
    try {
      if (form.mode === "new") {
        await uiScenarioApi.create({
          project_id: pid, name: v, priority: fPriority, enabled: fEnabled,
          steps: parsedSteps,
        });
        message.success("场景已创建");
      } else {
        const r = form.row;
        // PATCH 缺省 = 不改：只带真改过的键。清空 steps 必须走 steps_set=true（声明位语义）。
        const body: Parameters<typeof uiScenarioApi.update>[1] = { project_id: pid };
        if (v !== r.name) body.name = v;
        if (fPriority !== r.priority) body.priority = fPriority;
        if (fEnabled !== r.enabled) body.enabled = fEnabled;
        const newSteps = JSON.stringify(parsedSteps);
        if (newSteps !== JSON.stringify(r.steps ?? [])) {
          body.steps = parsedSteps;
          body.steps_set = true;
        }
        // 一个字段都没改就不发这个 PATCH：空 body 的请求「收了、什么都没做」。
        if (Object.keys(body).length === 1) { setForm(null); return; }
        await uiScenarioApi.update(r.id, body);
        message.success("场景已保存");
      }
      setForm(null);
      await load();
    } catch { /* 409 重名（含回收站墓碑）/422 命令序列：client 已 toast，弹窗留着改名重试 */ }
    finally { setBusy(false); }
  }

  // D308：列表直切启用/停用（与 uiCases 同口径）。乐观改那一格 + 失败整页重拉——
  // 失败时留在屏上的「已停用」是假的，宁可重拉一次（与批量回收失败后 load 同口径）。
  async function toggleEnabled(r: Row, next: boolean): Promise<void> {
    setItems((prev) => prev.map((x) => (x.id === r.id ? { ...x, enabled: next } : x)));
    try {
      await uiScenarioApi.update(r.id, { project_id: pid, enabled: next });
      message.success(next ? "已启用" : "已停用：不再允许正式执行");
    } catch {
      await load();
    }
  }

  // —— 回收：软删，可恢复。场景没有「被引用」拦截轴（没有表指回它），回收不牵连别的资产。——
  async function removeOne(r: Row): Promise<void> {
    try {
      await uiScenarioApi.remove(pid, r.id);
      message.success("场景已放入回收站");
      await load();
    } catch { /* toast */ }
  }

  async function restoreOne(r: Row): Promise<void> {
    try {
      await uiScenarioApi.restore(pid, r.id);
      message.success("已恢复");
      await load();
    } catch { /* 同名被占 409：不静默改名，toast 说人话 */ }
  }

  /** 批量回收 / 恢复：后端只有单行接口，逐条串行并逐条记账（shared/batchRun.ts）。 */
  function batchRecycle(): void {
    const targets = rows.filter((r) => sel.selected.includes(r.id) && r.status !== "recycled");
    if (!targets.length) return;
    Modal.confirm({
      centered: true, title: "把选中的 " + targets.length + " 个场景放入回收站？",
      content: "软删，可恢复；场景没有「被引用」拦截轴，回收不牵连别的资产。", okText: "放入回收站",
      cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        setBatchBusy(true);
        try {
          const res = await runEach(targets, (r) => uiScenarioApi.remove(pid, r.id).then(() => undefined),
            (r) => r.id, (r) => r.name);
          announceBatch(res, "已放入回收站");
          sel.clear();
          await load();
        } finally { setBatchBusy(false); }
      },
    });
  }

  function batchRestore(): void {
    const targets = rows.filter((r) => sel.selected.includes(r.id));
    if (!targets.length) return;
    Modal.confirm({
      centered: true, title: "恢复选中的 " + targets.length + " 个场景？",
      content: "恢复后它们回到正常列表；同名被占的那几个会逐条报错，不会静默改名。",
      okText: "恢复", cancelText: "取消",
      onOk: async () => {
        setBatchBusy(true);
        try {
          const res = await runEach(targets, (r) => uiScenarioApi.restore(pid, r.id).then(() => undefined),
            (r) => r.id, (r) => r.name);
          announceBatch(res, "已恢复");
          sel.clear();
          await load();
        } finally { setBatchBusy(false); }
      },
    });
  }

  // —— 执行：一个场景一条 run（执行入口住在 suite_services，G08 批）。
  // 这里不做环境覆盖：缺省 env_id = 场景自己保存的环境；要覆盖去执行编排页。
  async function runScenario(r: Row): Promise<void> {
    try {
      const out = await uiScenarioApi.run(r.id, { project_id: pid, scenario_id: r.id });
      message.success(`「${r.name}」已入队执行（执行号 ${out.run_id.slice(0, 8)}…），逐条结果到 UI 报告页按时间看`);
    } catch { /* 整批没跑成（场景被回收 409 / 执行器不可用 503 等），client 已 toast */ }
  }

  function confirmRun(r: Row): void {
    Modal.confirm({
      title: `执行场景「${r.name}」`,
      content: (
        <div data-testid="ui-scenario-run-confirm">
          启 <strong>1</strong> 条执行记录跑完整个场景的 <strong>{r.step_count}</strong> 步；
          用场景自己保存的环境跑。
        </div>
      ),
      okText: "入队执行", cancelText: "取消",
      onOk: async () => { await runScenario(r); },
    });
  }

  // —— 彻底删除：逐字输名（同套件/元素库口径）；没有陪葬动作，回执也没有 detached 计数。——
  const [purge, setPurge] = useState<Row | null>(null);
  const [purgeName, setPurgeName] = useState("");
  const [purging, setPurging] = useState(false);

  async function submitPurge(): Promise<void> {
    if (!purge) return;
    setPurging(true);
    try {
      await uiScenarioApi.purge(pid, purge.id, purgeName);
      message.success("已彻底删除，场景名可以重新使用");
      setPurge(null); setPurgeName("");
      await load();
    } catch { /* name_mismatch 等保持弹窗打开，改名重试或取消 */ }
    finally { setPurging(false); }
  }

  // 列定义（D690 验收修：提取为 allCols 供 applyColumnPrefs 消费，首屏默认收起负责人/更新时间）。
  // 显式 ColumnsType<Row> 标注让 render 回调参数获得上下文类型（内联进 applyColumnPrefs 会丢推断）。
  const allCols: Array<ColumnsType<Row>[number] & { hideInSetting?: boolean; defaultHidden?: boolean }> = [
            { title: "名称", key: "name", dataIndex: "name", width: 220, render: (v: string) => (
              <span data-testid="ui-scenario-row-name">{v}</span>) },
            assetPriorityColumn<Row>({ key: "priority", testId: (r) => "ui-scenario-prio-" + r.priority }),
            { title: "启用", key: "enabled", dataIndex: "enabled", width: 78, render: (_: unknown, r: Row) => (
              canUpdate ? (
                <Switch size="small" checked={r.enabled} data-testid={"ui-scenario-enabled-" + r.id}
                  onChange={(next) => void toggleEnabled(r, next)} />
              ) : (
                <StatusDot tone={r.enabled ? "ok" : "muted"}>{r.enabled ? "启用" : "停用"}</StatusDot>
              )) },
            { title: "步骤数", key: "step_count", dataIndex: "step_count", width: 90, render: (v: number, r: Row) => (
              // 口径：steps 数组长度（后端 step_count 同值）。0 步的场景跑起来是假绿，
              // 保存期就被 §7.2 门拦（validateCommands empty_steps），这里只是如实回显。
              <span data-testid={"ui-scenario-steps-" + r.id}>{v}</span>
            ) },
            { title: "负责人", key: "owner", width: 110, defaultHidden: true, render: (_, r) => (
              <span>{ownerLabel(r.owner_id, members)}</span>) },
            { title: "最近结果", key: "last", width: 110, render: (_, r) => {
              if (!r.last_run_status) return <Typography.Text type="secondary">未运行</Typography.Text>;
              const m = STATUSES[r.last_run_status] ?? null;
              return <StatusDot tone={toneOfTagColor(m?.color)}>
                {m?.label ?? r.last_run_status}</StatusDot>;
            } },
            // §11.4.18 回收站「删除人/删除时间」两列 —— 模板整组读 shownRecycled
            // （D180：跟数据走），单元格再按 r.status 逐行兜底；口径逐字同 uiSuites.tsx:460-474。
            ...(shownRecycled ? [
              { title: "删除人", key: "delby", width: 96, hideInSetting: true, render: (_: unknown, r: Row) => (
                // 非回收行不画（混合/陈旧数据里画了就是说谎）；查不到人落「—」，
                // 绝不退化成渲染 r.updated_by（那是 UUID，冒充人名的假列）。
                r.status === "recycled"
                  ? <span data-testid="ui-scenario-recycled-by">{r.updated_by_name ?? "—"}</span>
                  : <span>—</span>) },
              { title: "删除时间", key: "delat", width: 132, hideInSetting: true, render: (_: unknown, r: Row) => (
                // 宽度推导同套件页 D423；换算走 shared/timefmt（§3.4-6），不画秒。
                r.status === "recycled" ? (
                  <Typography.Text type="secondary" className="tp-text-sm" data-testid="ui-scenario-recycled-at">
                    {fmtTime(r.updated_at, { seconds: false }) ?? "—"}
                  </Typography.Text>) : <span>—</span>) },
            ] : []),
            // 正常视图的「最后编辑时间」：回收站视图由上面的「删除时间」承担（同源同格式）。
            ...(shownRecycled ? [] : [assetUpdatedColumn<Row>({ get: (r) => r.updated_at, width: 132 })]),
            // 行操作（规范 §3.1）：1 主 + ⋯、危险置底；行身份按 r.status 逐行判（D180），
            // 恢复/彻底删除绝不落到正常行，正常行也不给回收入口；无权限位不渲染（隐藏不是禁用）。
            { title: "", key: "ops", width: 96, fixed: "right", render: (_: unknown, r) => (
              r.status === "recycled"
                ? (canUpdate || canDelete ? (
                  <RowActions testId="ui-scenario-row-actions"
                    primary={canUpdate ? { label: "恢复", testId: "ui-scenario-restore",
                      onClick: () => void restoreOne(r) } : undefined}
                    items={canDelete ? [{ key: "purge", label: "彻底删除", danger: true,
                      separatorBefore: canUpdate, testId: "ui-scenario-purge",
                      onClick: () => { setPurge(r); setPurgeName(""); } }] : []} />
                ) : null)
                : (canUpdate || canDelete || canRun ? (
                  <RowActions testId="ui-scenario-row-actions"
                    primary={canUpdate ? { label: "编辑", testId: "ui-scenario-edit",
                      onClick: () => openEdit(r) } : undefined}
                    items={[
                      ...(canRun ? [{ key: "run", label: "执行",
                        testId: "ui-scenario-row-run-" + r.id,
                        onClick: () => confirmRun(r) }] : []),
                      ...(canDelete ? [{ key: "del", label: "放入回收站", danger: true,
                        separatorBefore: canUpdate || canRun, testId: "ui-scenario-delete",
                        onClick: () => void removeOne(r) }] : []),
                    ]} />
                ) : null)
            ) },
          ];

  return (
    <>
      <ListPanel toolbar={(
        <FilterBar
          actions={(<>
            <Tooltip title="刷新"><Button icon={<ReloadOutlined />} data-testid="ui-scenario-reload"
              aria-label="刷新" onClick={() => void load()} /></Tooltip>
            <ColumnSettingsPopover allColumns={UI_SCENARIO_COL_CHOICES} pref={colPref}
              onChange={setColPref} />
            {/* 回收站是这一页唯一的视图轴（附加数组同一次取数，与套件页同形）。 */}
            <Button data-testid="ui-scenario-recycled" type={inRecycled ? "primary" : "default"}
              onClick={() => toggleRecycled(!inRecycled)}>
              {inRecycled ? "退出回收站" : "♻ 回收站"}
            </Button>
            {canCreate && !inRecycled && (
              <Button type="primary" icon={<PlusOutlined />} data-testid="ui-scenario-new"
                onClick={openNew}>新建场景</Button>
            )}
          </>)}>
          <Input.Search data-testid="ui-scenario-search" allowClear style={{ width: 220 }}
            placeholder="搜场景名" value={kw} onChange={(e) => setKw(e.target.value)} />
        </FilterBar>
      )}>
        {/* 刻意不给 ×：空态与脚注都读 loadError，关掉这条会把「场景没取到」
            擦成「还没有场景」——能消证的错误提示比没有更会骗人（uiCases 同口径）。 */}
        {loadError && (
          <Alert type="error" showIcon style={{ margin: "0 12px 8px" }} data-testid="ui-scenario-load-error"
            message="场景列表加载失败" description={loadError} />
        )}
        {/* 批量入口已收进行首竖排 ⋮ 的菜单（2026-12-11）：见 AdminTable 的 batchMenu。 */}
        <AdminTable<Row> rowKey="id" loading={loading} dataSource={rows}
          batchMenu={rowSelBatch(sel.bulk, shownRecycled
            ? (canUpdate
              ? [{ key: "restore", label: "批量恢复", testId: "ui-scenario-batch-restore", onClick: batchRestore }]
              : [{
                key: "export", label: "导出所选", testId: "ui-scenario-batch-export",
                onClick: () => exportRowsCsv(rows.filter((r) => sel.selected.includes(r.id)), exportCols, "UI 场景"),
              }])
            : (canDelete
              ? [{ key: "recycle", label: "批量放入回收站", danger: true, testId: "ui-scenario-batch-recycle", onClick: batchRecycle }]
              : [{
                key: "export", label: "导出所选", testId: "ui-scenario-batch-export",
                onClick: () => exportRowsCsv(rows.filter((r) => sel.selected.includes(r.id)), exportCols, "UI 场景"),
              }]), "ui-scenario-batch-bar", batchBusy)}
          rowSelection={sel.rowSelection}
          locale={{ emptyText: loadError ? (
            <EmptyState variant="error" title="场景列表没取到，以上方的加载失败提示为准"
              primary={<Button size="small" onClick={() => void load()}>重试</Button>} />
          ) : (
            // D417：变体与把手读同一条 isFiltered；回收站不是筛选（uiCases 裁定 B 同口径），
            // 空回收站不塞 CTA；无新建权限那句直说，不指路右上角。
            <EmptyState
              variant={shownRecycled ? "first" : isFiltered ? "filtered" : "first"}
              title={shownRecycled ? "回收站是空的"
                : isFiltered ? "当前筛选下没有场景"
                : canCreate ? "还没有场景" : "还没有场景（你没有新建权限）"}
              desc={shownRecycled
                ? "场景放入回收站后可恢复或彻底删除；这里没有别的动作。" : undefined}
              primary={shownRecycled ? undefined : isFiltered ? (
                <Button size="small" data-testid="ui-scenario-empty-clear" onClick={() => setKw("")}>清除筛选</Button>
              ) : canCreate ? (
                <Button type="primary" icon={<PlusOutlined />} data-testid="ui-scenario-new-empty"
                  onClick={openNew}>新建场景</Button>
              ) : undefined} />
          ) }}
          columns={applyColumnPrefs(allCols, colPref)}
        />
        <div className="tp-panel-foot">
          <Typography.Text type="secondary" className="tp-text-sm">
            {loadError ? "计数不作数（列表没取到）"
              : shownRecycled ? `回收站共 ${recycled.length} 个`
              : isFiltered ? `筛出 ${rows.length} 个（未回收共 ${items.length} 个）`
              : `未回收共 ${items.length} 个`}
            {" · 步骤数是命令序列长度；回收站里的行不再可执行"}
          </Typography.Text>
        </div>
      </ListPanel>

      {/* 新建 / 编辑场景共用一扇窗：字段一样，只是初值与提交的请求不同。
          同名撞 409（含回收站墓碑）由 client toast 说人话，弹窗留在原地改名重试。 */}
      <ModalShell centered open={form !== null} size="sm"
        title={form?.mode === "edit" ? "编辑场景" : "新建场景"}
        data-testid="ui-scenario-form-modal"
        okText="保存" cancelText="取消" confirmLoading={busy}
        okButtonProps={{ "data-testid": "ui-scenario-form-ok" }}
        onOk={() => void submitForm()} onCancel={() => setForm(null)}>
        <Space direction="vertical" style={{ width: "100%" }}>
          <Input data-testid="ui-scenario-form-name" maxLength={200} value={fName} autoFocus
            placeholder="场景名，如「登录冒烟场景」（项目内唯一）" onChange={(e) => setFName(e.target.value)} />
          <Space size={6}>
            <Typography.Text type="secondary" className="tp-text-sm">优先级</Typography.Text>
            <Select data-testid="ui-scenario-form-priority" style={{ width: 90 }} value={fPriority}
              onChange={setFPriority}
              options={[{ value: "P0" }, { value: "P1" }, { value: "P2" }, { value: "P3" }]} />
            <Typography.Text type="secondary" className="tp-text-sm">启用</Typography.Text>
            <Switch size="small" checked={fEnabled} data-testid="ui-scenario-form-enabled"
              onChange={setFEnabled} />
          </Space>
          <div>
            <Typography.Text type="secondary" className="tp-text-sm">
              {"命令序列（§7.2 JSON 数组，逐条 {cmd, target/locator, value…}）"}
            </Typography.Text>
            <Input.TextArea data-testid="ui-scenario-form-steps" rows={8} value={steps.text}
              spellCheck={false} className="tp-text-sm"
              placeholder={"[\n  { \"cmd\": \"goto\", \"target\": { \"type\": \"url\", \"value\": \"https://…\" } }\n]"}
              onChange={(e) => setSteps(revalidate(e.target.value))} />
            {steps.issues.length > 0 && (
              <Alert type="warning" showIcon style={{ marginTop: 6 }} data-testid="ui-scenario-form-issues"
                message={"命令序列有 " + steps.issues.length + " 处问题（保存前会被后端再拦一次）"}
                description={<ul style={{ margin: 0, paddingLeft: 18 }}>
                  {steps.issues.slice(0, 5).map((it, i) => (
                    <li key={i} className="tp-text-sm">第 {it.index < 0 ? "整体" : it.index + 1} 条：{it.message}</li>
                  ))}
                  {steps.issues.length > 5 && <li className="tp-text-sm">…还有 {steps.issues.length - 5} 处</li>}</ul>} />
            )}
          </div>
        </Space>
      </ModalShell>

      {/* 彻底删除（回收站出口）：逐字输名二确（同套件/元素库口径）。
          后果文案说的是实测语义：没有陪葬动作——没有任何表指回场景，删了就是删了。 */}
      <ModalShell centered open={purge !== null} size="sm" title="彻底删除场景"
        data-testid="ui-scenario-purge-modal"
        okText="彻底删除" cancelText="取消" confirmLoading={purging}
        okButtonProps={{ danger: true, disabled: purgeName !== (purge?.name ?? "\u0000"),
          "data-testid": "ui-scenario-purge-ok" }}
        onOk={() => void submitPurge()} onCancel={() => { setPurge(null); setPurgeName(""); }}>
        <Space direction="vertical" style={{ width: "100%" }}>
          <Typography.Paragraph>
            彻底删除「{purge?.name}」后不可恢复，场景名会空出来。
            场景没有「被引用」拦截轴——没有任何资产指回它，删除不牵连别的对象。
          </Typography.Paragraph>
          <Input data-testid="ui-scenario-purge-name" value={purgeName} autoFocus
            placeholder={"逐字输入场景名：" + (purge?.name ?? "")}
            onChange={(e) => setPurgeName(e.target.value)}
            onPressEnter={() => { if (purgeName === (purge?.name ?? "\u0000")) void submitPurge(); }} />
        </Space>
      </ModalShell>
    </>
  );
}

export default function UiScenariosPage() {
  const { project } = useAuth();
  return (
    <div data-testid="page-ui-scenarios" className="tp-fill-stack">
      <PageHead title="UI 测试场景"
        desc="把多步 UI 操作编成一个可重复执行的场景：一步跑完出一份报告，回收/彻底删除只动场景本身。" />
      <ProjectGate>
        {project ? <ScenariosWorkbench /> : null}
      </ProjectGate>
    </div>
  );
}
