// UI 用例详情页 = 命令列表编辑器（T17，§11.4.12；1D T9 起列表骨架换成共用件
// shared/StepListEditor——「UI 用例 / ADB 用例共用一个组件」是蓝图原话，骨架只留一份）。
// 路由级懒加载：本页静态引 antd Dropdown/编辑器全套，chunk 不随首屏出货（app.tsx 的既有规矩）。
// 数据流：草稿（steps + 元信息）在本页 state；所有列表变更走 commands.ts 的纯 reducer；
// 保存走 PATCH（steps_set=true）。**调试语义的落地差异（计划 vs 现实，必须说出口）**：
// 蓝图要「跑屏幕那份草稿」（1B §5.5），但后端 UiCaseDebugIn 只有 {project_id, case_id}
// ——没有 ScenarioDebugIn 那样的 graph 入参，调试跑的是库里已保存的序列（backend 文件
// 本窗口不碰）。前端把这个语义如实兑现：调试时若有未保存修改，先保存再跑，
// 并在面板与 toast 写明「本次发起前已代为保存」。绝不静默代存，也不演「跑了没存的东西」。
// 复制/粘贴是**页内命令剪贴板**（§11.4.12 的「剪贴板: [粘贴(2)]」），不是 navigator.clipboard。
// 行「启用勾选」：2026-12 起执行核支持 per-command disable（enabled=false → skip 行），
// 共用件 descriptor.toggleable=true 打开步骤启停与批量步骤操作（批量启用/禁用/删除）。
// 只读成员（无 ui:case:update）：保存/调试/新建/行操作**一个都不渲染**（隐藏不是禁用）。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Alert, Button, Input, Select, Space, Switch, Tooltip, Typography, message } from "antd";
import ProjectGate from "../layout/ProjectGate";
import DetailPage from "../ui/DetailPage";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr } from "../api/client";
import PermEmpty from "../components/PermEmpty";
import EnvSelect from "../api/EnvPanel";
import { uiApi, type UiCaseReferencesOut } from "../api/ui";
import CommandParams from "../ui/CommandParams";
import UiDebugPanel from "../ui/UiDebugPanel";
import StepListEditor, { type StepDescriptor, type StepIssue } from "../shared/StepListEditor";
import CommandPalette from "../ui/CommandPalette";
import StepAdvanced from "../ui/StepAdvanced";
import {
  COMMAND_CATEGORIES, COMMAND_HINTS, LABELS, INSERTABLE_UI, newCommand, nextId, summary,
  validateCommands, type UiCommand,
} from "../ui/commands";
import type { UiDebugResult } from "../ui/debugRows";
import { STATUSES } from "../shared/runVocab";
import { fmtTime } from "../shared/timefmt";
import { flatten, toModNode } from "../shared/moduleTree";
import { SkeletonDetail } from "../ui/Skeleton";
import ScenePanel from "./ui/ScenePanel";
import { ArrowLeftOutlined } from "../ui/icons";
import LeaveGuard from "../ui/LeaveGuard";

const PRIO_OPTIONS = ["P0", "P1", "P2", "P3"].map((p) => ({ value: p, label: p }));

function Editor({ caseId }: { caseId: string | "new" }) {
  const { project, user } = useAuth();
  const nav = useNavigate();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canUpdate = can(perms, "ui:case:update");
  const canDebug = can(perms, "ui:case:debug");
  // P0-5：正式执行（投 worker 队列）与调试是两条权：ui:case:run。无权限不渲染（不是禁用）。
  const canRun = can(perms, "ui:case:run");

  const isNew = caseId === "new";
  // D305：从列表左树点「新建」时带的 ?module=<id>——点着某个模块新建，新用例就该落在那，
  // 不该建完再回列表拖一次。只认 new（编辑态改 URL 上的 module 不是改名，是改归属，
  // 那个入口在页内的下拉里）。
  const [sp] = useSearchParams();
  const presetModule = isNew ? sp.get("module") : null;
  const [loading, setLoading] = useState(!isNew);
  // 404/410（不存在/已回收）与「其它失败」分开记：403 另有 PermEmpty 兜（见下面的
  // forbidden 分支），把三种原因并成一句「不存在、已被回收，或没有读取权限」，
  // 等于每次后端故障都替用户下一次「你没权限」的结论。
  const [missing, setMissing] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  // D38 权限空页：详情被 403 拒时落地页讲清楚（而不是裸 Alert），位名只认后端原话
  const [forbidden, setForbidden] = useState<ApiErr | null>(null);
  const [name, setName] = useState("");
  const [priority, setPriority] = useState("P2");
  const [envId, setEnvId] = useState<string | null>(null);
  const [steps, setSteps] = useState<UiCommand[]>([]);
  const [savedJson, setSavedJson] = useState("");
  const [names, setNames] = useState<Record<string, string>>({});
  const [saveIssues, setSaveIssues] = useState<StepIssue[] | null>(null);
  const [saving, setSaving] = useState(false);

  // 调试（同步等结果：UiDebugOut 一把给全，无 SSE）
  const [dbgOpen, setDbgOpen] = useState(false);
  const [dbgRunning, setDbgRunning] = useState(false);
  const [dbgResult, setDbgResult] = useState<UiDebugResult | null>(null);
  const [dbgError, setDbgError] = useState<string | null>(null);
  const [dbgNote, setDbgNote] = useState<string | null>(null);
  const [debugBusy, setDebugBusy] = useState(false);
  // P0-5：执行入队是"发单"动作（秒回 run_id），但前面可能挂一次代存，按钮要有等待态。
  const [running, setRunning] = useState(false);
  // D302：可见性（project_public）与只读档案。可见性不是装饰——shared/visibility.py
  // 真按它拦行（非管理员只看 project_public 或自己 owner 的行），此前前端把新建写死 true、
  // 之后再无入口，等于「后端能设私有、界面设不了」。
  const [projectPublic, setProjectPublic] = useState(true);
  // D308：启用/停用。此前这一列只在列表上「显示」，详情页连字都不提，PATCH 也从不带
  // enabled——于是 enabled 只能靠新建时的默认 true 活着，停用/恢复都没有入口。
  const [enabled, setEnabled] = useState(true);
  const [meta, setMeta] = useState<Awaited<ReturnType<typeof uiApi.getCase>> | null>(null);
  // D305：所属模块。后端 create/update 早有 module_id（+ module_set 声明位，
  // schemas.py:253-254），列表页也按它筛——详情页此前一个字不提，等于「用例存进哪个
  // 模块」只能靠新建前点左树猜。null = 未分类（后端同一语义，不是「不改」）。
  const [moduleId, setModuleId] = useState<string | null>(null);
  const [moduleOpts, setModuleOpts] = useState<{ value: string; label: string }[]>([]);
  // D900：场景变量条数（MS 场景编辑页顶部统计条「场景变量: N」）。由 ScenePanel 的草稿
  // 上抛——不是读库里的 variables 的长度，改了草稿要立刻变。未配置与配置过为空都算 0。
  const [varCount, setVarCount] = useState(0);

  // 场景引用（详情面板的只读事实；拉不到不装「没有引用」，显示重试入口）。
  // 复用 adbCaseDetail 的引用区形状：ui_case 上画布（§11.4.12）后「这条用例被谁用了」
  // 必须看得见；无 scenario:read 时数量照报、明细隐瞒（details_hidden），与 ADB 侧同口径。
  const [refs, setRefs] = useState<UiCaseReferencesOut | null>(null);
  const [refsError, setRefsError] = useState(false);
  const loadRefs = useCallback(async () => {
    if (isNew) return;
    setRefsError(false);
    try { setRefs(await uiApi.references(pid, caseId)); }
    catch { setRefsError(true); }
  }, [pid, caseId, isNew]);
  useEffect(() => { void loadRefs(); }, [loadRefs]);

  const dirty = useMemo(
    () => savedJson !== JSON.stringify({ name, priority, envId, steps, projectPublic, moduleId, enabled }),
    [savedJson, name, priority, envId, steps, projectPublic, moduleId, enabled],
  );
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  // 页面自己发起的跳转（新建保存后 replace、执行后跳 /runs）不算「离开」：
  // 设上这一位让 useBlocker 放行，避免 dirty 还没从闭包里收回时被自己的跳转拦下。
  const allowNavRef = useRef(false);
  // 新建保存后 replace 到 /ui/cases/<新 id>，同一条路由下 Editor 不卸载：caseId 一变
  // 就把放行位收回，否则之后编辑再点返回列表会被自己的放行位跳过确认。
  useEffect(() => { allowNavRef.current = false; }, [caseId]);

  useEffect(() => {
    if (isNew) {
      setModuleId(presetModule);
      setSavedJson(JSON.stringify({ name: "", priority: "P2", envId: null, steps: [],
        projectPublic: true, moduleId: presetModule, enabled: true }));
      return;
    }
    setLoading(true); setMissing(false); setLoadFailed(false); setForbidden(null);
    void (async () => {
      try {
        const c = await uiApi.getCase(pid, caseId);
        setName(c.name); setPriority(c.priority); setEnvId(c.env_id ?? null);
        setSteps((c.steps ?? []) as UiCommand[]);
        setProjectPublic(c.project_public);
        setEnabled(c.enabled);
        setModuleId(c.module_id ?? null);
        setMeta(c);
        setSavedJson(JSON.stringify({ name: c.name, priority: c.priority, envId: c.env_id ?? null,
          steps: c.steps ?? [], projectPublic: c.project_public, moduleId: c.module_id ?? null,
          enabled: c.enabled }));
      } catch (e) {
        // toast 已在 client 里弹；这里补一个页面级真相，不让内容区空白
        // 只有 404/410 才敢讲「不存在/已被回收」；其余失败就是没取到，别替它下结论。
        if (e instanceof ApiErr && (e.status === 404 || e.status === 410)) setMissing(true);
        else setLoadFailed(true);
        if (e instanceof ApiErr && e.status === 403) setForbidden(e);
      } finally { setLoading(false); }
    })();
  }, [pid, caseId, isNew, presetModule]);

  // D1572：EnvSelect 拉到环境表后会默认选首个环境（EnvPanel.tsx:699 的既有口径），那不是
  // 用户改的——基线里的 envId 还是 null，新建页因此几秒后自己变成「有未保存修改」，点
  // 「返回列表」还弹离开确认；详情态 env_id=null 的旧用例同样会被这一下弄脏（D1240
  // 「干净时点返回」因此时绿时红）。只在「除 envId 外草稿仍逐字等于当前基线」时把基线
  // 的 envId 对齐到自动选出的首个环境；用户已经动过别的字段就不碰基线，免得把真脏
  // 洗掉（真脏之后保存钮照旧显示「（有未保存修改）」，手动再换环境也照旧变脏）。
  useEffect(() => {
    if (envId === null) return;
    setSavedJson((prev) => {
      let b: Record<string, unknown>;
      try { b = JSON.parse(prev) as Record<string, unknown>; } catch { return prev; }
      if (b.envId !== null) return prev;
      const cur = { name, priority, envId: null, steps, projectPublic, moduleId, enabled };
      if (JSON.stringify(cur) !== prev) return prev;
      return JSON.stringify({ ...cur, envId });
    });
  }, [isNew, envId, name, priority, steps, projectPublic, moduleId, enabled]);

  // 元素名表：行摘要显示名而不是 id（§11.4.12）；选择器新选/新建的即时回填走 onElementNames
  useEffect(() => {
    void (async () => {
      try {
        const r = await uiApi.listElements({ project_id: pid, size: 200 });
        const m: Record<string, string> = {};
        for (const e of r.items) m[e.id] = e.name;
        setNames(m);
      } catch { /* 名字回落成「元素 <id>」，summary 已处理 */ }
    })();
  }, [pid]);

  // D305：所属模块的候选（只拉正常树——回收站里的模块不能作为落点，后端 update 也
  // 只校验存在与项目归属，会在界面上给出一个「存进去就看不见」的选项）。缩进表层级
  // 走 shared/moduleTree.flatten（接口页/功能用例页同款）。失败就只剩「未分类」可选项，
  // 不阻塞保存——模块轴是整理手段，不是必填项。
  useEffect(() => {
    void (async () => {
      try {
        const t = await uiApi.moduleTree(pid, false);
        setModuleOpts(flatten(t.tree.map(toModNode)));
      } catch { /* 选项为空：下拉仍可清成未分类 */ }
    })();
  }, [pid]);

  // 共用件的差异全部走这张 descriptor（§11.4.12）：UI 侧的词表、id 前缀 u、
  // 参数面板 = CommandParams（元素选择器分支是 UI 专属，ADB 侧换一套控件 kinds）。
  const descriptor = useMemo<StepDescriptor<UiCommand>>(() => ({
    labels: LABELS,
    insertable: INSERTABLE_UI,
    // G05：7 分类表 + 一句话说明喂给共用件——行菜单插入面板与工具条下拉都从这里取
    // 分组（面板不许自带第二张映射，uiCommandsParity 门钉前后端表一致）。
    categories: COMMAND_CATEGORIES,
    descriptions: COMMAND_HINTS,
    defaultAppendType: "open",
    makeRow: newCommand,
    idPrefix: "u",
    summary: (s) => summary(s, names),
    validate: validateCommands,
    toggleable: true,
    renderParams: (s, { testIdPrefix, onChange }) => (
      <>
        <CommandParams cmd={s} testIdPrefix={testIdPrefix}
          onChange={onChange}
          onElementNames={(n, id) => setNames((m) => ({ ...m, [id]: n }))} />
        <StepAdvanced type={s.type} />
      </>
    ),
  }), [names]);

  /** 保存草稿；成功返回真（并处理 new→详情路由切换），失败把 422 details.issues 摆出来。 */
  const persist = useCallback(async (): Promise<boolean> => {
    setSaving(true);
    setSaveIssues(null);
    try {
      if (isNew) {
        if (!name.trim()) { message.warning("用例名必填"); setSaving(false); return false; }
        const c = await uiApi.createCase({
          project_id: pid, name: name.trim(), priority, enabled,
          steps: steps as unknown as Record<string, unknown>[], env_id: envId,
          module_id: moduleId, project_public: projectPublic,
        });
        setSavedJson(JSON.stringify({ name: name.trim(), priority, envId, steps, projectPublic, moduleId, enabled }));
        message.success("用例已创建");
        allowNavRef.current = true;
        nav("/ui/cases/" + c.id, { replace: true });
        return true;
      }
      const c = await uiApi.updateCase(caseId, {
        project_id: pid, name: name.trim(), priority, enabled,
        steps: steps as unknown as Record<string, unknown>[],
        steps_set: true, env_id: envId, env_set: true,
        // module_set 显式声明「这次保存要写模块归属」：null（未分类）与「不改」在 PATCH 里
        // 同一个字面量，没有这个位就永远清不掉模块（schemas.py:253-254 的声明位语义）。
        module_id: moduleId, module_set: true,
        project_public: projectPublic,
      });
      setProjectPublic(c.project_public);
      setModuleId(c.module_id ?? null);
      setMeta(c);
      setEnabled(c.enabled);
      setSavedJson(JSON.stringify({ name: c.name, priority: c.priority, envId: c.env_id ?? null,
        steps: c.steps ?? [], projectPublic: c.project_public, moduleId: c.module_id ?? null,
        enabled: c.enabled }));
      message.success("已保存");
      return true;
    } catch (e) {
      if (e instanceof ApiErr && Array.isArray((e.details as { issues?: unknown })?.issues)) {
        setSaveIssues((e.details as { issues: StepIssue[] }).issues);
      } // 其余错误 client 已 toast；保存失败就是没保存，dirty 保持
      return false;
    } finally { setSaving(false); }
  }, [isNew, pid, name, priority, envId, steps, caseId, nav, projectPublic, moduleId, enabled]);

  /** 调试（见文件头：有未保存修改先代存草稿，并在界面上说出口）。 */
  const debug = useCallback(async () => {
    if (isNew) {
      // 新建还没入库：没有 case 行可 debug，先把用例建出来——这步必须让用户知道
      if (!name.trim()) { message.warning("用例名必填"); return; }
      const okNew = await persist();
      if (!okNew) return;
      // persist 走 replace 导航，本组件会按新 id 重新挂载；这里直接返回，
      // 用户在新页面再点一次调试（不追导航后的异步，避免对旧 caseId 发起）
      message.info("用例已创建，再点一次「调试」即可运行");
      return;
    }
    let note = "调试跑的是已保存的命令序列。";
    if (dirtyRef.current) {
      const ok = await persist();
      if (!ok) return;
      note += "本次发起前已代为保存屏幕上的修改（已保存的命令序列）。";
    } else {
      note += "草稿与库一致，未做任何改动。";
    }
    setDbgOpen(true); setDbgRunning(true); setDbgResult(null); setDbgError(null);
    setDbgNote(note); setDebugBusy(true);
    try {
      const r = await uiApi.debugCase(pid, caseId);
      setDbgResult(r);
    } catch (e) {
      setDbgError(e instanceof ApiErr ? e.message : "调试发起失败");
    } finally {
      setDbgRunning(false); setDebugBusy(false);
    }
  }, [isNew, name, persist, pid, caseId]);

  /** 执行（P0-5）：POST /ui-cases/{id}/run 投 worker 队列，回执只有 run_id + queued，
   *  结果去运行记录看（/runs?run=<id> 深链已实现）。worker 跑的是**库里已保存**的序列
   *  （与调试同一条约束，见文件头），所以有未保存修改先代存并在 toast 里说出口——
   *  不静默代存，也不演「跑了没存的东西」。停用的用例后端 run 直接 409（D308），
   *  这里按库里的 meta.enabled 提前拦，别让人白点一次。 */
  const run = useCallback(async () => {
    if (isNew) { message.warning("用例需先保存入库才能执行"); return; }
    if (meta !== null && !meta.enabled) {
      message.warning("用例已停用：先启用并保存，才能正式执行（调试可以跑，但不产生结论）");
      return;
    }
    setRunning(true);
    try {
      if (dirtyRef.current) {
        const ok = await persist();
        if (!ok) return; // 保存失败就没必要入队（persist 已把 422 issues 摊开）
        message.info("本次发起前已代为保存屏幕上的修改");
      }
      const r = await uiApi.runCase(pid, caseId);
      message.success("已入队，结果在运行记录（run " + r.run_id.slice(0, 8) + "）");
      allowNavRef.current = true;
      nav("/runs?run=" + r.run_id);
    } catch { /* 503 broker 不可达 / 409 停用等：client 已 toast 后端原话 */ }
    finally { setRunning(false); }
  }, [isNew, meta, persist, pid, caseId, nav]);

  if (loading) return <SkeletonDetail rows={5} />;
  if (forbidden) {
    // D38：403 = 权限空页（含直接敲 URL 与列表点进来两条路）
    return <PermEmpty error={forbidden} projectName={project?.name ?? ""} context="查看该 UI 用例" />;
  }
  if (missing) {
    return (
      <Alert type="warning" showIcon data-testid="ui-case-detail-missing"
        message="用例加载失败"
        description="这条 UI 用例不存在，可能已被删除。" />
    );
  }
  if (loadFailed) {
    return (
      <Alert type="warning" showIcon data-testid="ui-case-detail-failed"
        message="用例加载失败"
        description="这条用例没取到（后端没回「不存在」，也还没到没权限那步）——与用例本身无关，重试或看后端日志。" />
    );
  }

  return (
    // 满高写法与 adbCaseDetail 统一：.tp-fill 从 metrics 反解遮挡（旧写法是各页抄一份视口减法）
    <div className="tp-fill">
      {/* D726：MS 详情页头部有可见的名称；本页此前只在输入框里能看名字（只读时看不出在看哪条）。
          这里只补一行只读标题，ui-case-meta 内部的顺序/间距/testid 一字不动。 */}
      <Typography.Title level={4} data-testid="ui-case-title" style={{ marginTop: 0, marginBottom: 8 }}>
        {isNew ? "新建 UI 用例" : (name || "未命名 UI 用例")}
      </Typography.Title>
      <Space wrap size={8} style={{ marginBottom: 8 }} data-testid="ui-case-meta">
        <Input data-testid="case-name" style={{ width: 256 }} maxLength={200} value={name}
          disabled={!canUpdate} placeholder="用例名（项目内唯一）" onChange={(e) => setName(e.target.value)} />
        <Select data-testid="case-priority" style={{ width: 96 }} value={priority}
          disabled={!canUpdate} options={PRIO_OPTIONS} onChange={setPriority} />
        {/* D305：所属模块（未分类 = null）。列表页左树按这个字段筛，详情页不给入口
            就等于「用例归到哪个模块」只能靠新建时点树猜；之后再也改不了。 */}
        <Select data-testid="ui-case-module" style={{ width: 168 }} allowClear
          disabled={!canUpdate} placeholder="未分类"
          value={moduleId ?? undefined} options={moduleOpts}
          onChange={(v) => setModuleId((v as string | undefined) ?? null)} />
        <Space size={4}>
          <Typography.Text type="secondary" className="tp-text-sm">环境</Typography.Text>
          {canUpdate ? (
            <EnvSelect projectId={pid} value={envId} onChange={setEnvId}
              canManage={can(perms, "env:config:update")} canCreate={can(perms, "env:config:create")}
              headersApply={false} />
          ) : (
            <Typography.Text type="secondary" className="tp-text-sm">环境只读</Typography.Text>
          )}
        </Space>
        {/* D302：可见性。后端真按它拦行（shared/visibility.py），此前前端写死「项目公开」
            且无入口——「能设私有、界面设不了」与 D296 的版本下拉同病。 */}
        <Select data-testid="ui-case-visibility" style={{ width: 132 }}
          value={projectPublic ? "public" : "private"} disabled={!canUpdate}
          onChange={(v) => setProjectPublic(String(v) === "public")}
          options={[
            { value: "public", label: "项目公开" },
            { value: "private", label: "仅自己可见" },
          ]} />
        {/* D308：启用/停用。停用 = 拒绝入列（计划关联 409）+ 拒绝正式执行（run 409），
            调试不拦（调试不产生正式结论）。这个开关是 D306 那条裁定的**操作面**——
            没有它，enabled 永远是新建时的 true，拦截永远不触发。 */}
        <Space size={4}>
          <Typography.Text type="secondary" className="tp-text-sm">启用</Typography.Text>
          <Switch data-testid="ui-case-enabled" size="small" checked={enabled}
            disabled={!canUpdate} onChange={setEnabled} />
        </Space>
        <span style={{ flex: 1 }} />
        {canUpdate && (
          <Button type="primary" data-testid="ui-case-save" autoInsertSpace={false} loading={saving} onClick={() => void persist()}>
            保存{dirty ? "（有未保存修改）" : ""}
          </Button>
        )}
        {canDebug && (
          <Tooltip title={isNew ? "新建用例需先保存入库，再点调试" : "用真浏览器跑一遍（调试跑默认不在报告中心——那边右上角开「含调试」就能看到）"}>
            <Button data-testid="ui-case-debug" autoInsertSpace={false} loading={debugBusy} onClick={() => void debug()}>调试</Button>
          </Tooltip>
        )}
        {/* P0-5：执行与调试并排但语义不同——执行投 worker、进报告中心；无 ui:case:run 不渲染。 */}
        {canRun && (
          <Tooltip title={isNew ? "新建用例需先保存入库，再点执行" : "投执行队列（跑库里已保存的序列；有未保存修改会先代存并说明），结果在运行记录"}>
            <Button data-testid="ui-case-run" autoInsertSpace={false} loading={running} onClick={() => void run()}>执行</Button>
          </Tooltip>
        )}
      </Space>

      {/* D302：只读档案（上次执行 + 谁最后改的）。这两个数一直在 UiCaseOut 里、列表也在用，
          详情页此前一个字不提——「这条用例上次跑成什么样」在编辑页是必答问题。 */}
      {!isNew && meta && (
        <Space size={12} wrap data-testid="ui-case-history" style={{ marginBottom: 8 }}>
          <Typography.Text type="secondary" className="tp-text-sm">
            上次执行：
            {meta.last_run_at
              ? (() => {
                const m = STATUSES[meta.last_run_status ?? ""] ?? null;
                return (fmtTime(meta.last_run_at) ?? "—") + " · " + (m?.label ?? meta.last_run_status ?? "—");
              })()
              : "尚未正式执行（调试不计入结论）"}
          </Typography.Text>
          <Typography.Text type="secondary" className="tp-text-sm">
            最后更新：{fmtTime(meta.updated_at) ?? "—"}
          </Typography.Text>
        </Space>
      )}

      {/* D902：右栏常驻 7 类指令面板（对齐 MS 场景编辑页右侧指令库）。与步骤编辑器并排；
          窄屏（<1200）折行到下面，不把步骤行压成竖排。只读成员无 update 权 → 面板不渲染
          （隐藏不是禁用：没有编辑权就不给「点了能加」的假入口）。点一条 → 末尾追加新命令，
          id 仍走 nextId 的 max+1 口径（不复用已删 id）。 */}
      <div data-testid="ui-case-step-area" style={{ display: "flex", gap: 12,
        alignItems: "flex-start", flexWrap: "wrap" }}>
        <div style={{ flex: "1 1 420px", minWidth: 0 }}>
          <StepListEditor descriptor={descriptor} steps={steps} onChange={setSteps}
            canUpdate={canUpdate} saveIssues={saveIssues} dirty={dirty} />
        </div>
        {canUpdate && (
          <CommandPalette categories={COMMAND_CATEGORIES} labels={LABELS}
            descriptions={COMMAND_HINTS} insertable={INSERTABLE_UI}
            onPick={(t) => setSteps((prev) => [...prev,
              { ...newCommand(t), id: nextId(prev) }])} />
        )}
      </div>

      {/* D838/D900：MS 场景编辑页顶部统计条「步骤总数: N | 场景变量: N」。数的是当前
          草稿（屏幕上的步骤/未保存的变量行），不是库里的 step_count——不然改一步后数字是假的。
          两个计数各自一枚 testid：D838 的 ui-case-step-count 文案逐字冻结（只含步骤数）。 */}
      <div data-testid="ui-case-stat-bar" className="tp-card tp-cardfoot-strip"
        style={{ marginTop: 8, display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
        <Typography.Text type="secondary" className="tp-text-sm" data-testid="ui-case-step-count">{"步骤总数：" + steps.length}</Typography.Text>
        <Typography.Text type="secondary" className="tp-text-sm" data-testid="ui-case-vars-count">{"场景变量：" + varCount}</Typography.Text>
      </div>

      {/* G04 执行场景面板（浏览器/性能模式/变量/套件编组）：独立组件、独立保存通道
          （diffScenePatch 最小 PATCH），新建态没有 case 行可 PATCH，不渲染。 */}
      {!isNew && meta && (
        <ScenePanel projectId={pid} caseId={caseId} initial={meta} canUpdate={canUpdate}
          onVariablesCount={setVarCount} />
      )}

      {/* 场景引用（只读事实；ui_case 上画布后「这条用例被谁用了」必须看得见）——
          同 adbCaseDetail 的引用区：同一套卡壳（.tp-card）；details_hidden 时数量照报、
          明细隐瞒，不并成一句「没有场景引用」。 */}
      {!isNew && (
        <div className="tp-card tp-cardfoot-strip" style={{ marginTop: 10 }} data-testid="ui-case-refs">
          <Typography.Text className="tp-text-sm" strong>场景引用</Typography.Text>
          {refsError ? (
            <Space size={6}>
              <Typography.Text className="tp-text-sm" type="secondary">引用清单没拉到</Typography.Text>
              <Button size="small" type="link" onClick={() => void loadRefs()}>重试</Button>
            </Space>
          ) : refs === null ? (
            <Typography.Text className="tp-text-sm" type="secondary"> 加载中…</Typography.Text>
          ) : (refs.items ?? []).length === 0 ? (
            <Typography.Text className="tp-text-sm" type="secondary">
              {refs.details_hidden ? "被场景引用中（你没有场景读取权限，明细隐瞒）" : "还没有场景引用这条用例"}
            </Typography.Text>
          ) : (
            <ul className="tp-text-sm" style={{ margin: "2px 0 0", paddingLeft: 18 }}>
              {(refs.items ?? []).map((it) => {
                const keys = it.step_keys ?? [];
                return (
                  <li key={it.scenario_id} data-testid="ui-case-ref">
                    <Typography.Link href={"#/scene/" + it.scenario_id}>{it.scenario_name}</Typography.Link>
                    {keys.length > 0 && (
                      <Typography.Text type="secondary">（步骤 {keys.join("、")}）</Typography.Text>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {dbgOpen && (
        <UiDebugPanel projectId={pid} result={dbgResult} running={dbgRunning}
          error={dbgError} note={dbgNote} onClose={() => setDbgOpen(false)} />
      )}

      {/* D1240：未保存修改离开确认（返回列表 / 浏览器后退 / 关页签）。 */}
      <LeaveGuard dirty={dirty} tabPath={"/ui/cases/" + caseId} prefix="ui-case"
        allowNavRef={allowNavRef} />
    </div>
  );
}

export default function UiCaseDetailPage() {
  const { project } = useAuth();
  const { id } = useParams();
  const nav = useNavigate();
  return (
    // 父级链路（page 容器 → ProjectGate 片段）带 true minHeight:0，让子级 flex:1 有高度可用
    <DetailPage testId="page-ui-case-detail" className="" title="UI 用例详情"
      /* 面包屑的父级（UI 测试 / UI 用例）由路由前缀推出来，页面只报自己的名字。 */
      desc="按顺序执行命令；保存写回 steps_set，调试跑的是已保存的序列（有未保存修改会先代存并说明）。"
      actions={<Button data-testid="ui-case-back" icon={<ArrowLeftOutlined />}
        onClick={() => nav("/ui/cases")}>返回列表</Button>}
      style={{ display: "flex", flexDirection: "column", minHeight: 0 }}>
      <ProjectGate>{project ? <Editor caseId={id ?? "new"} /> : null}</ProjectGate>
    </DetailPage>
  );
}
