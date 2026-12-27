// ADB 用例详情页 = §7.3 步骤编辑器 + 调试面板（1D T9，§11.4.12/§11.5.5）。
// uiCaseDetail.tsx 的近亲孪生：列表骨架走共用件 shared/StepListEditor（「共用一个组件」
// 是蓝图原话），参数面板 adb/StepParams（CFG_SCHEMA 生成控件，shell→懒载 Monaco）。
// 路由级懒加载：本页经 StepParams 静态链到懒载 Monaco——与 uiCaseDetail 同族规矩
// （app.tsx：monaco chunk 不随首屏出货）。
// 调试语义与 UI 孪生同规（后端 AdbCaseDebugIn 只有 {project_id, case_id}，跑库里已保存
// 的序列）：有未保存修改时调试先代存草稿，并在面板与 toast 说出口，绝不静默代存。
// ADB 侧的三处独有语义（都在界面上说清，不藏）：
// ① 设备策略 = default_device：serial（指定设备）或 null（任一空闲，执行时锁一台）。
//    存期不校验存在性（设备还没登记是正常顺序，§4.5 与 env 同款），跑的时候才解析。
// ② 调试 vs 执行（D17 的两副面孔）：调试绝不排队——人在等一句答复；「执行」走 enqueue
//    （后台 run），**只有指定设备**抢不到锁才 FIFO 排队，任一空闲是每轮抢占失败即退队
//    重轮询，不入队也没有位次（D136，debug_services.py:382-384/:401-404）。
//    排队位次只认后端的真实读数（device_queued 事件），本页一个估算数字都不出现；
//    位次载荷只进运行事件/场景步 detail，全仓没有任何界面渲染它——文案必须照实说
//    「记在运行事件里，当前界面未展示」，不许假称「在运行记录里看」（D136）。
// ③ 场景引用 Tab：adb_case 已是可拖上画布的 kind（T8），删除保护归后端，这里给只读
//    事实——被哪些场景引用、命中哪些步骤 key。
// 只读成员（无 adb:case:update）：保存/调试/执行/新建/行操作一个都不渲染（隐藏不是禁用）。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  Alert, Button, Input, Segmented, Select, Space, Switch, Tag, Tooltip, Typography, message,
} from "antd";
import ProjectGate from "../layout/ProjectGate";
import DetailPage from "../ui/DetailPage";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr } from "../api/client";
import PermEmpty from "../components/PermEmpty";
import { adbApi } from "../api/adb";
import { adbCaseApi, type AdbCaseReferencesOut } from "../api/adbCase";
import StepListEditor, { type StepDescriptor, type StepIssue } from "../shared/StepListEditor";
import { STATUSES } from "../shared/runVocab";
import { fmtTime } from "../shared/timefmt";
import { flatten, toModNode } from "../shared/moduleTree";
import StepParams from "../adb/StepParams";
import DeviceSelect from "../adb/DeviceSelect";
import AdbDebugPanel from "../adb/AdbDebugPanel";
import {
  LABELS, INSERTABLE_ADB, newStep, summary, validateSteps, type AdbStep,
} from "../adb/commands";
import type { AdbDebugResult } from "../api/adbCase";
import { SkeletonDetail } from "../ui/Skeleton";
import { ArrowLeftOutlined } from "../ui/icons";
import LeaveGuard from "../ui/LeaveGuard";

const PRIO_OPTIONS = ["P0", "P1", "P2", "P3"].map((p) => ({ value: p, label: p }));

/** 设备策略的两态：null = 任一空闲；serial = 指定设备（default_device 的线上传输形状）。 */
type DevPolicy = "any" | "pinned";

function Editor({ caseId }: { caseId: string | "new" }) {
  const { project, user } = useAuth();
  const nav = useNavigate();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canUpdate = can(perms, "adb:case:update");
  // 调试与执行共用 adb:case:run 位（后端 debug/run 两个端点都 require 它）
  const canRun = can(perms, "adb:case:run");

  const isNew = caseId === "new";
  // D305：与 uiCaseDetail 同规——列表左树点「新建」带的 ?module=<id> 直接落到该模块。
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
  const [steps, setSteps] = useState<AdbStep[]>([]);
  // 设备策略草稿：policy + 指定时的 serial（两段式：切到「指定设备」但还没选，
  // 与「任一空闲」在线上不可分辨都是 default_device=null——靠 policy 草稿位区分）
  const [policy, setPolicy] = useState<DevPolicy>("any");
  const [deviceSerial, setDeviceSerial] = useState<string | null>(null);
  const [devices, setDevices] = useState<{ serial: string; name: string; online: boolean }[]>([]);
  // D1088（UX §13.49 :2849/:2851）：设备清单的加载状态。只有「拉到了、且一台在线的都没有」
  // 才说「没有在线设备」；没拉到是另一句话（不能把加载失败说成项目里没设备）。
  const [devicesLoaded, setDevicesLoaded] = useState(false);
  const [devicesLoadFailed, setDevicesLoadFailed] = useState(false);
  const [savedJson, setSavedJson] = useState("");
  const [saveIssues, setSaveIssues] = useState<StepIssue[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [refs, setRefs] = useState<AdbCaseReferencesOut | null>(null);

  // 调试（同步等结果：AdbDebugOut 一把给全，无 SSE）
  const [dbgOpen, setDbgOpen] = useState(false);
  const [dbgRunning, setDbgRunning] = useState(false);
  const [dbgResult, setDbgResult] = useState<AdbDebugResult | null>(null);
  const [dbgError, setDbgError] = useState<string | null>(null);
  const [dbgNote, setDbgNote] = useState<string | null>(null);
  const [debugBusy, setDebugBusy] = useState(false);
  const [enqueuing, setEnqueuing] = useState(false);

  // D302：可见性（project_public）与只读档案。可见性真被 shared/visibility.py 读
  // （非管理员只看公开或自己 owner 的行），此前新建写死 true、之后无入口。
  const [projectPublic, setProjectPublic] = useState(true);
  // D308：启用/停用（同 uiCaseDetail）。停用 = 拒绝入列 + 拒绝正式执行，调试不拦。
  const [enabled, setEnabled] = useState(true);
  const [meta, setMeta] = useState<Awaited<ReturnType<typeof adbCaseApi.getCase>> | null>(null);
  // D305：所属模块（同 uiCaseDetail）。null = 未分类；后端 create/update 早有
  // module_id + module_set 声明位（schemas.py:294-295），列表页也按它筛。
  const [moduleId, setModuleId] = useState<string | null>(null);
  const [moduleOpts, setModuleOpts] = useState<{ value: string; label: string }[]>([]);

  const dirty = useMemo(
    () => savedJson !== JSON.stringify({ name, priority, policy, deviceSerial, steps, projectPublic,
      moduleId, enabled }),
    [savedJson, name, priority, policy, deviceSerial, steps, projectPublic, moduleId, enabled],
  );
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  // 页面自己发起的跳转（新建保存后 replace）不算「离开」，设这一位让 useBlocker 放行。
  const allowNavRef = useRef(false);
  // 新建保存后 caseId 变 → 收回放行位（同上，Editor 不卸载）。
  useEffect(() => { allowNavRef.current = false; }, [caseId]);

  // D1088：设备下拉**只列在线设备**（onlineDevices）。devices 仍留全量——「设备未登记」
  // 要区分「没登记」与「登记了但离线」，后者不是未登记，不能因为过滤掉就错贴橙标。
  const onlineDevices = useMemo(() => devices.filter((d) => d.online), [devices]);
  const offlineDeviceSelected = policy === "pinned" && deviceSerial !== null
    && devices.some((d) => d.serial === deviceSerial && !d.online);
  // 无在线设备 → 执行禁用并写原因（UX 原话：没有在线设备，执行前先在设备页连接）。
  // 加载中不禁用（避免首帧闪禁）；清单没拉到 ≠ 没有在线设备，给「没取到」的独立说法。
  const runBlockedReason = devicesLoaded && onlineDevices.length === 0
    ? (devicesLoadFailed
      ? "设备清单没取到，没法确认在线设备——刷新重试，或到设备页看看"
      : "没有在线设备，执行前先在设备页连接")
    : null;
  // D1088：过滤后候选为空时，不能再借 DeviceSelect 的默认「项目里还没有设备 / 先添加」
  // （有设备但全离线，说「还没有」就是反向撒谎）——按加载三态换更贴切的空态话术。
  const devicePlaceholder = !devicesLoaded ? "设备加载中…"
    : devicesLoadFailed ? "设备清单没取到"
      : devices.length > 0 && onlineDevices.length === 0 ? "没有在线设备" : undefined;
  const deviceEmptyText = !devicesLoaded ? "正在加载设备清单…"
    : devicesLoadFailed ? "设备清单没取到——刷新重试，或到设备页看看"
      : devices.length > 0 && onlineDevices.length === 0 ? "项目里的设备都不在线——到设备页连接后再选"
        : undefined;

  useEffect(() => {
    if (isNew) {
      setModuleId(presetModule);
      setSavedJson(JSON.stringify({ name: "", priority: "P2", policy: "any", deviceSerial: null,
        steps: [], projectPublic: true, moduleId: presetModule, enabled: true }));
      return;
    }
    setLoading(true); setMissing(false); setLoadFailed(false); setForbidden(null);
    void (async () => {
      try {
        const c = await adbCaseApi.getCase(pid, caseId);
        setName(c.name); setPriority(c.priority);
        setPolicy(c.default_device ? "pinned" : "any");
        setDeviceSerial(c.default_device);
        setSteps((c.steps ?? []) as AdbStep[]);
        setProjectPublic(c.project_public);
        setModuleId(c.module_id ?? null);
        setEnabled(c.enabled);
        setMeta(c);
        setSavedJson(JSON.stringify({ name: c.name, priority: c.priority,
          policy: c.default_device ? "pinned" : "any", deviceSerial: c.default_device,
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

  // D305：所属模块候选（只拉正常树——回收站模块不是合法落点；缩进走 flatten 共用件）。
  // 失败只剩「未分类」可选项：模块是整理手段，不阻塞保存。
  useEffect(() => {
    void (async () => {
      try {
        const t = await adbCaseApi.moduleTree(pid, false);
        setModuleOpts(flatten(t.tree.map(toModNode)));
      } catch { /* 选项为空：下拉仍可清成未分类 */ }
    })();
  }, [pid]);

  // 设备候选（D1088，UX §13.49 :2849/:2851）：下拉只列在线设备；全量留在 devices 里
  // 供「设备未登记」判定（登记了但离线 ≠ 未登记）。加载结果三态：取到 / 没取到 /
  // 取到但空或全离线——后两者禁执行，但原因分开说；拉不到不假装有设备。
  useEffect(() => {
    let alive = true;
    setDevices([]);
    setDevicesLoaded(false);
    setDevicesLoadFailed(false);
    void (async () => {
      try {
        const r = await adbApi.listDevices({ project_id: pid, size: 200 });
        if (!alive) return;
        setDevices(r.items.map((d) => ({
          serial: d.serial, name: d.name, online: d.last_state?.online === true,
        })));
      } catch {
        if (!alive) return;
        setDevices([]);
        setDevicesLoadFailed(true);
      } finally {
        if (alive) setDevicesLoaded(true);
      }
    })();
    return () => { alive = false; };
  }, [pid]);

  // 场景引用（详情面板的只读事实；拉不到不装「没有引用」，显示重试入口）
  const [refsError, setRefsError] = useState(false);
  const loadRefs = useCallback(async () => {
    if (isNew) return;
    setRefsError(false);
    try { setRefs(await adbCaseApi.references(pid, caseId)); }
    catch { setRefsError(true); }
  }, [pid, caseId, isNew]);
  useEffect(() => { void loadRefs(); }, [loadRefs]);

  // 共用件的差异全部走这张 descriptor（§11.4.12）：ADB 侧的词表、id 前缀 a、
  // 参数面板 = StepParams（CFG_SCHEMA 生成控件；无元素库，ElementPicker 分支天然缺席）。
  const descriptor = useMemo<StepDescriptor<AdbStep>>(() => ({
    labels: LABELS,
    insertable: INSERTABLE_ADB,
    defaultAppendType: "connect",
    makeRow: newStep,
    idPrefix: "a",
    summary,
    validate: validateSteps,
    renderParams: (s, { testIdPrefix, onChange }) => (
      <StepParams step={s} testIdPrefix={testIdPrefix} onChange={onChange} />
    ),
  }), []);

  /** 保存草稿；成功返回真（并处理 new→详情路由切换），失败把 422 details.issues 摆出来。 */
  const persist = useCallback(async (): Promise<boolean> => {
    setSaving(true);
    setSaveIssues(null);
    const dev = policy === "pinned" ? deviceSerial : null;
    try {
      if (isNew) {
        if (!name.trim()) { message.warning("用例名必填"); setSaving(false); return false; }
        const c = await adbCaseApi.createCase({
          project_id: pid, name: name.trim(), priority, enabled,
          steps: steps as unknown as Record<string, unknown>[],
          default_device: dev, project_public: projectPublic, module_id: moduleId,
        });
        setSavedJson(JSON.stringify({ name: name.trim(), priority, policy, deviceSerial: dev,
          steps, projectPublic, moduleId, enabled }));
        message.success("用例已创建");
        allowNavRef.current = true;
        nav("/adb/cases/" + c.id, { replace: true });
        return true;
      }
      const c = await adbCaseApi.updateCase(caseId, {
        project_id: pid, name: name.trim(), priority, enabled,
        steps: steps as unknown as Record<string, unknown>[], steps_set: true,
        default_device: dev, default_device_set: true,
        // module_set 显式声明写模块归属（null = 未分类 与「不改」同形，没有这个位永远清不掉）
        module_id: moduleId, module_set: true,
        project_public: projectPublic,
      });
      setProjectPublic(c.project_public);
      setModuleId(c.module_id ?? null);
      setEnabled(c.enabled);
      setMeta(c);
      setSavedJson(JSON.stringify({ name: c.name, priority: c.priority,
        policy: c.default_device ? "pinned" : "any", deviceSerial: c.default_device,
        steps: c.steps ?? [], projectPublic: c.project_public, moduleId: c.module_id ?? null,
        // D1087：dirty 的比对面含 enabled（:105-108），这里漏了它 → 保存成功后
        // 脏标记永远清不掉，之后每次点执行都会被当成「有未保存修改」拦下。
        // 与加载 :132-135 / create :208-209 同形。
        enabled: c.enabled }));
      message.success("已保存");
      return true;
    } catch (e) {
      if (e instanceof ApiErr && Array.isArray((e.details as { issues?: unknown })?.issues)) {
        setSaveIssues((e.details as { issues: StepIssue[] }).issues);
      } // 其余错误 client 已 toast；保存失败就是没保存，dirty 保持
      return false;
    } finally { setSaving(false); }
  }, [isNew, pid, name, priority, deviceSerial, policy, steps, caseId, nav, projectPublic, moduleId, enabled]);

  /** 调试（见文件头：有未保存修改先代存草稿，并在界面上说出口；占用 422 原话直出）。 */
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
    let note = "调试跑的是已保存的步骤序列（必选空闲设备，占用当场拒绝、绝不排队）。";
    if (dirtyRef.current) {
      const ok = await persist();
      if (!ok) return;
      note += "本次发起前已代为保存屏幕上的修改（已保存的步骤序列）。";
    } else {
      note += "草稿与库一致，未做任何改动。";
    }
    setDbgOpen(true); setDbgRunning(true); setDbgResult(null); setDbgError(null);
    setDbgNote(note); setDebugBusy(true);
    try {
      const r = await adbCaseApi.debugCase(pid, caseId);
      setDbgResult(r);
    } catch (e) {
      setDbgError(e instanceof ApiErr ? e.message : "调试发起失败");
    } finally {
      setDbgRunning(false); setDebugBusy(false);
    }
  }, [isNew, name, persist, pid, caseId]);

  /** 执行（enqueue 投 worker）：立即返回 queued 的 run_id。排队语义按策略分叉（D136）：
   *  指定设备抢不到锁才 FIFO 排队；任一空闲全部占用时轮询等待，不排队也没有位次。
   *  位次载荷（device_queued）全仓没有任何界面渲染它，文案只说它记在运行事件里。 */
  const enqueueRun = useCallback(async () => {
    if (isNew) { message.warning("用例需先保存入库才能执行"); return; }
    // D308：库里的 enabled 才是判据（草稿上的开关还没保存，后端跑的是库里那份）。
    // 后端 run 入口同样 409，这里只是不让用户白跑一次并看清「先启用再保存」。
    if (meta !== null && !meta.enabled) {
      message.warning("用例已停用：先启用并保存，才能正式执行（调试可以跑，但不产生结论）");
      return;
    }
    // D1087（2026-12-12-ux-polish-plan :2849）：正式执行跑的是**库里已保存**的步骤，
    // 屏幕上有未保存修改时直接入队＝让人以为跑的是眼前这份草稿。这里不代存也不静默
    // 吞掉：按 UX 原话提示「先保存再执行」并停住，用户保存后再点一次即可。
    if (dirtyRef.current) {
      message.warning("有未保存修改：先保存再执行（正式执行跑的是库里已保存的步骤）");
      return;
    }
    // D1088：按钮已按「无在线设备」禁用；这里再兜一道（禁用态万一被绕过/键盘触发），
    // 不把请求发给后端去换一句「默认设备不在可用设备里」。
    if (runBlockedReason !== null) { message.warning(runBlockedReason); return; }
    setEnqueuing(true);
    try {
      const r = await adbCaseApi.runCase(pid, caseId);
      message.success(policy === "pinned"
        ? "已投执行队列（run " + r.run_id.slice(0, 8) + "）——指定设备占用时会按 FIFO 排队；真实位次记在运行事件里（当前界面未展示）"
        : "已投执行队列（run " + r.run_id.slice(0, 8) + "）——设备占用时会自动挑空闲设备；全部占用时轮询等待，不排队");
      nav("/runs?run=" + r.run_id);
    } catch { /* 503 broker 不可达等：client 已 toast 原话 */ }
    finally { setEnqueuing(false); }
  }, [isNew, pid, caseId, nav, policy, meta, runBlockedReason]);

  if (loading) return <SkeletonDetail rows={4} />;
  if (forbidden) {
    // D38：403 = 权限空页（含直接敲 URL 与列表点进来两条路）
    return <PermEmpty error={forbidden} projectName={project?.name ?? ""} context="查看该 ADB 用例" />;
  }
  if (missing) {
    return (
      <Alert type="warning" showIcon data-testid="adb-case-detail-missing"
        message="用例加载失败"
        description="这条 ADB 用例不存在，可能已被删除。" />
    );
  }
  if (loadFailed) {
    return (
      <Alert type="warning" showIcon data-testid="adb-case-detail-failed"
        message="用例加载失败"
        description="这条用例没取到（后端没回「不存在」，也还没到没权限那步）——与用例本身无关，重试或看后端日志。" />
    );
  }

  return (
    // 满高写法与 uiCaseDetail 统一：.tp-fill 从 metrics 反解遮挡，不再手写视口减法
    <div className="tp-fill">
      {/* D838：MS 场景编辑页头部有可见的场景名；uiCaseDetail 在 D726 已补，ADB 这半边漏了——
          只读/无权限时原先只能在输入框里看到名字，看不出在看哪一条。只补一行只读标题，
          adb-case-meta 内部的顺序/间距/testid 一字不动。 */}
      <Typography.Title level={4} data-testid="adb-case-title" style={{ marginTop: 0, marginBottom: 8 }}>
        {isNew ? "新建 ADB 用例" : (name || "未命名 ADB 用例")}
      </Typography.Title>
      <Space wrap size={8} style={{ marginBottom: 8 }} data-testid="adb-case-meta">
        <Input data-testid="case-name" style={{ width: 256 }} maxLength={200} value={name}
          disabled={!canUpdate} placeholder="用例名（项目内唯一）" onChange={(e) => setName(e.target.value)} />
        <Select data-testid="case-priority" style={{ width: 96 }} value={priority}
          disabled={!canUpdate} options={PRIO_OPTIONS} onChange={setPriority} />
        {/* D305：所属模块（未分类 = null）。列表页左树按这个字段筛，详情页不给入口
            就等于「用例归到哪个模块」之后再也改不了。 */}
        <Select data-testid="adb-case-module" style={{ width: 168 }} allowClear
          disabled={!canUpdate} placeholder="未分类"
          value={moduleId ?? undefined} options={moduleOpts}
          onChange={(v) => setModuleId((v as string | undefined) ?? null)} />
        {/* 设备策略（§11.5.5 原话：指定设备 / 任一空闲）。存期不校验设备存在性——
            「先存草稿、设备还没登记」是正常顺序，跑的时候才解析并如实报错。 */}
        <Segmented data-testid="case-device-policy" disabled={!canUpdate}
          options={[{ value: "any", label: "任一空闲设备" }, { value: "pinned", label: "指定设备" }]}
          value={policy}
          onChange={(v) => {
            const p = v as DevPolicy;
            setPolicy(p);
            if (p === "any") setDeviceSerial(null);
            // D1088：自动预选也只能选在线的那一台（离线的不在候选里）
            else if (deviceSerial === null && onlineDevices.length > 0) setDeviceSerial(onlineDevices[0].serial);
          }} />
        {policy === "pinned" && (
          <DeviceSelect devices={onlineDevices} value={deviceSerial} disabled={!canUpdate}
            placeholder={devicePlaceholder} notFoundContent={deviceEmptyText}
            onChange={setDeviceSerial} />
        )}
        {policy === "pinned" && deviceSerial !== null
          && !devices.some((d) => d.serial === deviceSerial) && (
          <Tooltip title="库里存的 serial 在当前设备清单里没有——能存（存期不校验），但执行时会如实报「默认设备不在可用设备里」">
            <Tag color="orange" data-testid="adb-case-device-unbound">设备未登记</Tag>
          </Tooltip>
        )}
        {/* D1088：库里锁的这台已登记但当前离线——下拉里没有它（只列在线），得说清楚值为何
            只剩 raw serial，不是被吞了；执行前先在设备页把它连上，或换一台在线设备。 */}
        {offlineDeviceSelected && (
          <Tooltip title="这台设备已登记但当前离线：设备下拉只列在线设备，所以候选里没有它。执行前先在设备页把它连上，或换一台在线设备。">
            <Tag color="orange" data-testid="adb-case-device-offline">设备离线</Tag>
          </Tooltip>
        )}
        {/* D302：可见性（后端真按它拦行，见 shared/visibility.py） */}
        <Select data-testid="adb-case-visibility" style={{ width: 132 }}
          value={projectPublic ? "public" : "private"} disabled={!canUpdate}
          onChange={(v) => setProjectPublic(String(v) === "public")}
          options={[
            { value: "public", label: "项目公开" },
            { value: "private", label: "仅自己可见" },
          ]} />
        {/* D308：启用/停用（同 uiCaseDetail）——D306「停用拒绝入列」的操作面 */}
        <Space size={4}>
          <Typography.Text type="secondary" className="tp-text-sm">启用</Typography.Text>
          <Switch data-testid="adb-case-enabled" size="small" checked={enabled}
            disabled={!canUpdate} onChange={setEnabled} />
        </Space>
        <span style={{ flex: 1 }} />
        {canUpdate && (
          <Button type="primary" data-testid="adb-case-save" autoInsertSpace={false} loading={saving} onClick={() => void persist()}>
            保存{dirty ? "（有未保存修改）" : ""}
          </Button>
        )}
        {canRun && (
          <Tooltip title={isNew ? "新建用例需先保存入库，再点调试"
            : "空闲设备真跑一遍，同步等结果（调试跑默认不在报告中心——那边右上角开「含调试」就能看到；设备占用时不排队）"}>
            <Button data-testid="adb-case-debug" autoInsertSpace={false} loading={debugBusy} onClick={() => void debug()}>调试</Button>
          </Tooltip>
        )}
        {canRun && (
          <Tooltip title={runBlockedReason ?? ((policy === "pinned"
            ? "正式执行（投后台 run；这台设备占用会 FIFO 排队，位次记在运行事件里——当前界面未展示）"
            : "正式执行（投后台 run；任一空闲不排队：占用时自动换空闲设备，全忙则轮询等待）")
            + "；跑的是已保存的步骤，有未保存修改先保存再执行")}>
            {/* D1088：无在线设备禁用执行；disabled 的 antd Button 不触发 hover，包一层 span
                让 tooltip 仍可读（同 shared/SavePlanAction 既定写法）。 */}
            <span style={{ display: "inline-block" }}>
              <Button data-testid="adb-case-run" autoInsertSpace={false} disabled={runBlockedReason !== null}
                loading={enqueuing} onClick={() => void enqueueRun()}>执行</Button>
            </span>
          </Tooltip>
        )}
        {canRun && runBlockedReason !== null && (
          <Typography.Text type="danger" data-testid="adb-case-run-blocked">{runBlockedReason}</Typography.Text>
        )}
      </Space>

      {/* D302：只读档案（上次执行 + 最后更新）。UiCaseOut/AdbCaseOut 里一直有这两个字段、
          列表也在用，详情页此前不提——「上次跑成什么样」在编辑页是必答问题。 */}
      {!isNew && meta && (
        <Space size={12} wrap data-testid="adb-case-history" style={{ marginBottom: 8 }}>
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

      <StepListEditor descriptor={descriptor} steps={steps} onChange={setSteps}
        canUpdate={canUpdate} saveIssues={saveIssues} dirty={dirty} />

      {/* D838：与 uiCaseDetail 同款（MS 顶部「步骤总数: N」）。数草稿、不读 step_count。 */}
      <div data-testid="adb-case-step-count" className="tp-card tp-cardfoot-strip"
        style={{ marginTop: 8 }}>
        <Typography.Text type="secondary" className="tp-text-sm">步骤总数：{steps.length}</Typography.Text>
      </div>

      {/* 场景引用（只读事实；adb_case 上画布后「这条用例被谁用了」必须看得见）
          ——同一套卡壳（.tp-card）：这一段此前是裸灰字漂在页面底色上，与上方带边框的步骤区不成一套。 */}
      {!isNew && (
        <div className="tp-card tp-cardfoot-strip" style={{ marginTop: 10 }} data-testid="adb-case-refs">
          <Typography.Text className="tp-text-sm" strong>场景引用</Typography.Text>
          {refsError ? (
            <Space size={6}>
              <Typography.Text className="tp-text-sm" type="secondary">引用清单没拉到</Typography.Text>
              <Button size="small" type="link" onClick={() => void loadRefs()}>重试</Button>
            </Space>
          ) : refs === null ? (
            <Typography.Text className="tp-text-sm" type="secondary"> 加载中…</Typography.Text>
          ) : refs.items.length === 0 ? (
            <Typography.Text className="tp-text-sm" type="secondary">
              {refs.details_hidden ? "被场景引用中（你没有场景读取权限，明细隐瞒）" : "还没有场景引用这条用例"}
            </Typography.Text>
          ) : (
            <ul className="tp-text-sm" style={{ margin: "2px 0 0", paddingLeft: 18 }}>
              {refs.items.map((it) => (
                <li key={it.scenario_id} data-testid="adb-case-ref">
                  <Typography.Link href={"#/scene/" + it.scenario_id}>{it.scenario_name}</Typography.Link>
                  {it.step_keys.length > 0 && (
                    <Typography.Text type="secondary">（步骤 {it.step_keys.join("、")}）</Typography.Text>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {dbgOpen && (
        <AdbDebugPanel projectId={pid} result={dbgResult} running={dbgRunning}
          error={dbgError} note={dbgNote} onClose={() => setDbgOpen(false)} />
      )}

      {/* D1240：未保存修改离开确认（返回列表 / 浏览器后退 / 关页签）。 */}
      <LeaveGuard dirty={dirty} tabPath={"/adb/cases/" + caseId} prefix="adb-case"
        allowNavRef={allowNavRef} />
    </div>
  );
}

export default function AdbCaseDetailPage() {
  const { project } = useAuth();
  const { id } = useParams();
  const nav = useNavigate();
  return (
    <DetailPage testId="page-adb-case-detail" title="ADB 用例详情" className=""
      actions={<Button data-testid="adb-case-back" icon={<ArrowLeftOutlined />}
        onClick={() => nav("/adb/cases")}>返回列表</Button>}>
      <ProjectGate>{project ? <Editor caseId={id ?? "new"} /> : null}</ProjectGate>
    </DetailPage>
  );
}
