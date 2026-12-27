// 属性面板（§11.4.9 右栏 360）：Tabs 配置/断言/高级（label 上置）。
// 一切编辑经 store（graphOps 不可变更新）；本文件只做表单转换。
// 没选中步骤时显示**场景级面板**（T20，§11.5.6）：基本信息 | 场景变量 | 失败策略 |
// 执行超时 | 定时绑定（1E 已交付，真入口）| 公共断言 | 引用提示。变量/策略/超时都是
// 草稿态——改了置 dirty、保存才落库，与画布编辑同一口径。
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { Alert, Button, Input, InputNumber, Segmented, Select, Space, Spin, Switch, Tabs, Typography, message } from "antd";
import { ArrowDownOutlined, ArrowUpOutlined, DeleteOutlined, PlusOutlined } from "../ui/icons";
import EmptyState from "../ui/EmptyState";
import { useNarrowColumns } from "../shared/useNarrowColumns";
import { useNavigate } from "react-router-dom";
import { ASSERT_COMPARATORS, ASSERT_TYPES } from "../api/req";
import type { ExtractorRow, SceneAssertion } from "../api/req";
import ExtractorListEditor from "../api/ExtractorListEditor";
import { METHODS } from "../api/req";
import { PairTable } from "../api/RequestEditor";
import type { Pair } from "../api/req";
import { findByKey, walk } from "./graphOps";
import { ELSE_COND, kindMeta, labelOf, LOOP_MODES, type StepNode } from "./stepTypes";
import { parseEnvDatabases, type EnvDatabase } from "../api/envConfig";
import {
  SQL_MAX_ROWS_DEFAULT, SQL_TIMEOUT_MS_DEFAULT, sqlConfigProblems,
  TCP_ENCODINGS, TCP_MAX_BYTES_DEFAULT, TCP_READ_MODES, TCP_TIMEOUT_MS_DEFAULT, tcpConfigProblems,
  WS_RECEIVE_MODES, wsConfigProblems, sshConfigProblems,
  MQTT_OPERATIONS, AMQP_OPERATIONS, AMQP_EXCHANGE_TYPES, mqttConfigProblems, amqpConfigProblems,
  DUBBO_SERIALIZATIONS, dubboConfigProblems,
} from "./dataStepConfig";
import { useSceneApi, useSceneStore, type ListFailure } from "./store";
import SceneBasicInfoModal from "./SceneBasicInfoModal";
import SceneVariablesModal from "./SceneVariablesModal";
import { listTasks, rebindTask } from "../api/schedule";
import { adbApi } from "../api/adb";
import { projectAssetsApi, type ScriptRow } from "../api/projectAssets";
import DeviceSelect, { type DeviceOption } from "../adb/DeviceSelect";
import { ApiErr } from "../api/client";
import { useAuth } from "../auth/store";
import { usePersistedUiState } from "../ui/usePersistedUiState";
import { can, patternsForProject } from "../auth/perms";
import type { components } from "../api/schema";

type TaskOut = components["schemas"]["TaskOut"];

// CodeEditor 静态引着 monaco（4.5MB chunk）：懒加载，选到脚本/JSON 字段才拉。
const CodeEditor = lazy(() => import("../components/CodeEditor"));
const editorFallback = <Spin style={{ display: "block", padding: 24 }} />;

// D352 参数化类型（本刀认 list + counter + random + counter_global；constant＝无类型默认）。
// list：值按逗号切成 k_1…k_n（MS ElementUtil 同口径，无游标）；
// counter：值层存 4 格打包串 start:end:increment:format（D391，场景内 foreach 每轮推进、随 run 消亡）；
// random：值层存 3 格打包串 min:max:format（D393，无状态变量轴——装配点 seed-once 抽一次、
// run 内恒定、跨 run 不同；不绑 foreach、无游标，比 counter 少一格 increment）；
// counter_global：同 counter 的 4 格打包串，但活值游标跨 run 持久（D394，比 MS 宽的自研扩展——
// MS 的 COUNTER 是纯 per-run 内存；本仓存 scenario.ctr_state、resume-once 续跑不重启）。
const VAR_TYPE_OPTIONS = [
  { value: "", label: "常量" },
  { value: "list", label: "列表" },
  { value: "counter", label: "计数器" },
  { value: "counter_global", label: "全局计数器" },
  { value: "random", label: "随机" },
];

// D391：COUNTER 值层 4 格打包串（与后端 shared/vars.unpack_ctr 同尺：只切前 3 个分隔符，
// 前 3 格数值、第 4 格 format 可含 ':'）。前端只管拆框/拼串，不判合法性（后端写门负责）。
// JS 的 split(sep, N) 会截断成 N 段丢掉尾余，必须手动按「前 3 个冒号」切，第 4 格取整个尾余。
function ctrCells(v: string): string[] {
  const s = v ?? "";
  const parts: string[] = [];
  let rest = s;
  for (let c = 0; c < 3; c++) {
    const idx = rest.indexOf(":");
    if (idx < 0) { parts.push(rest); rest = ""; break; }
    parts.push(rest.slice(0, idx));
    rest = rest.slice(idx + 1);
  }
  parts.push(rest); // 第 4 格＝format，可能仍含 ':'（照搬后端 maxsplit 尾余语义）
  while (parts.length < 4) parts.push("");
  return [parts[0] ?? "", parts[1] ?? "", parts[2] ?? "", parts[3] ?? ""];
}
function packCtr(cells: string[]): string {
  const [s, e, i, f] = cells;
  return `${s ?? ""}:${e ?? ""}:${i ?? ""}:${f ?? ""}`;
}

// D393：RANDOM 值层 3 格打包串（与后端 shared/vars.unpack_random 同尺：只切前 2 个分隔符，
// 前 2 格 min/max 数值、第 3 格 format 可含 ':'）。镜像 ctrCells 减一格，pad 到 3。
function randCells(v: string): string[] {
  const s = v ?? "";
  const parts: string[] = [];
  let rest = s;
  for (let c = 0; c < 2; c++) {
    const idx = rest.indexOf(":");
    if (idx < 0) { parts.push(rest); rest = ""; break; }
    parts.push(rest.slice(0, idx));
    rest = rest.slice(idx + 1);
  }
  parts.push(rest); // 第 3 格＝format，可能仍含 ':'（照搬后端 maxsplit=2 尾余语义）
  while (parts.length < 3) parts.push("");
  return [parts[0] ?? "", parts[1] ?? "", parts[2] ?? ""];
}
function packRandom(cells: string[]): string {
  const [mn, mx, f] = cells;
  return `${mn ?? ""}:${mx ?? ""}:${f ?? ""}`;
}

interface Branch { cond?: string; children?: StepNode[] }

function branchesOf(n: StepNode): Branch[] {
  const b = n.config?.branches;
  return Array.isArray(b) ? (b as Branch[]) : [];
}

/** 执行超时默认口径 30min（计划 T20；后端 max_runtime_default_ms 同量级）。 */
const DEFAULT_MAX_RUNTIME_MS = 1_800_000;

/**
 * 定时绑定区（1E 已交付：backend/app/modules/schedule/service.py 服务面 + 定时任务页）。
 * 真数据真写入，两件事都通到后端：
 * ① 展示：GET /schedule-tasks 列项目内定时任务，前端按 subject_id === 当前场景过滤
 *    （后端列表没有 subject_id 参数，这一刀只能在前端切——但切的是真列表不是编的；
 *    size=200 单页封顶，超过 200 条的极端项目这里只对照第一页，深翻页归定时任务页）。
 * ② 改绑：PATCH /schedule-tasks/{id} 单传 subject_id——后端逐字段 `is not None` 落值
 *    （service.py schedule_task_update），把「已存在但绑着别的场景」的定时改绑到本场景
 *    是后端白纸黑字支持的语义。**不在这里新建**：新建要过 cron 校验 + 渠道选择整套表单，
 *    唯一实现点在 pages/schedules.tsx 的抽屉（预览 next-5、422 原话回显），这里不抄第二份，
 *    按钮跳 /schedules 是真跳转。
 * 权限位与后端同尺：列表跟 schedule:task:read 走，改绑跟 schedule:task:update 走。
 */
function CronBindSection() {
  // D1132：≤1439 时属性栏被 Splitter 的 22% 默认比例压窄（1280 展开 228、1024 展开 172），
  // 这个 210px 的定宽按钮在 1280 就顶出右边界（sw 210 / cw 204）。窄档才放开换行。
  const narrow = useNarrowColumns();
  const scenarioId = useSceneStore((s) => s.scenarioId);
  const projectId = useSceneStore((s) => s.projectId);
  const { project, user } = useAuth();
  const nav = useNavigate();
  const perms = patternsForProject(project, user?.is_system_admin);
  const mayRead = can(perms, "schedule:task:read");
  const mayUpdate = can(perms, "schedule:task:update");

  const [tasks, setTasks] = useState<TaskOut[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // 只取了第一页（size=200）。有游标就没看全，此时「没有」只是「前 200 条里没有」。
  const [partial, setPartial] = useState(false);
  const [pick, setPick] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    if (!projectId) return;
    setLoadError(null);
    try {
      const page = await listTasks({ project_id: projectId, size: 200 });
      setTasks(page.items);
      setPartial(page.next_cursor != null);
    } catch (e) {
      setTasks(null);
      setLoadError(e instanceof ApiErr ? e.message : "定时任务列表加载失败");
    }
  }, [projectId]);
  useEffect(() => { if (mayRead) void reload(); }, [mayRead, reload]);

  async function rebind(taskId: string): Promise<void> {
    setBusy(true);
    try {
      const out = await rebindTask(taskId, { project_id: projectId, subject_id: scenarioId });
      message.success(`「${out.name}」已改绑到本场景`);
      setPick(null);
      await reload();
    } catch (e) {
      if (e instanceof ApiErr) message.error(e.message);
    } finally { setBusy(false); }
  }

  const bound = (tasks ?? []).filter((t) => t.subject_id === scenarioId);
  const others = (tasks ?? []).filter((t) => t.subject_id !== scenarioId);

  return (
    <div data-testid="scene-cron-bind" style={{ margin: "8px 0 12px" }}>
      {!mayRead ? (
        <Typography.Text className="tp-text-sm" type="secondary" data-testid="cron-bind-noperm">
          当前项目没有 schedule:task:read 权限，看不到这个场景的定时绑定。
        </Typography.Text>
      ) : loadError ? (
        <Typography.Text className="tp-text-sm" type="secondary" data-testid="cron-bind-error">
          定时任务加载失败：{loadError}
        </Typography.Text>
      ) : tasks === null ? (
        <Typography.Text className="tp-text-sm" type="secondary">定时任务加载中…</Typography.Text>
      ) : (
        <Space direction="vertical" size={8} style={{ width: "100%" }}>
          {bound.length === 0 ? (
            <Typography.Text className="tp-text-sm" type="secondary" data-testid="cron-bind-empty">
              {partial ? "前 200 条定时任务里没有跑这个场景的。" : "还没有定时任务跑这个场景。"}
            </Typography.Text>
          ) : bound.map((t) => (
            <div className="tp-text-sm" key={t.id} data-testid={"cron-bind-task-" + t.id}>
              <Typography.Text className="tp-text-sm" strong>{t.name}</Typography.Text>
              <Typography.Text className="tp-text-sm" code style={{ marginLeft: 8 }}>{t.cron}</Typography.Text>
              <Typography.Text className="tp-text-sm" type="secondary" style={{ marginLeft: 8 }}>
                {t.enabled === 1 ? "启用中" : "已停用"}
              </Typography.Text>
            </div>
          ))}
          <Button size="small" data-testid="cron-bind-goto" onClick={() => nav("/schedules")}
            style={narrow ? { maxWidth: "100%", whiteSpace: "normal", height: "auto", lineHeight: 1.4 } : undefined}>
            去定时任务页新建/编辑
          </Button>
          {mayUpdate && others.length > 0 && (
            <Space size={8} wrap>
              <Select showSearch optionFilterProp="label" size="small" style={{ width: 180 }}
                data-testid="cron-bind-rebind-select" value={pick} placeholder="选一个已有定时任务"
                options={others.map((t) => ({ value: t.id, label: t.name + "（" + t.cron + "）" }))}
                onChange={(v) => setPick(v)} />
              <Button size="small" data-testid="cron-bind-rebind" loading={busy}
                disabled={!pick} onClick={() => pick && void rebind(pick)}>
                改绑到本场景
              </Button>
            </Space>
          )}
          {mayUpdate && others.length === 0 && bound.length === 0 && (
            <Typography.Text className="tp-text-sm" type="secondary">
              {partial
                ? "前 200 条定时任务里没有可改绑的——去定时任务页看看后面的页或新建一个。"
                : "项目里还没有别的定时任务可改绑——先去定时任务页建一个。"}
            </Typography.Text>
          )}
        </Space>
      )}
    </div>
  );
}

/** 加变量的 key：行数派生在删过行之后必撞现存 key（撞了就是 no-op 或覆盖别人的值），顺移到第一个空位。 */
function freeVarKey(cur: Record<string, string>): string {
  const keys = Object.keys(cur);
  let n = keys.length + 1;
  while (keys.includes("var" + n)) n += 1;
  return "var" + n;
}

/** 用例下拉的空占位分三种真事：没权限看 / 这次没取到 / 项目真没有。
 *  合成一句「还没有用例」把前两种说成第三种——让人去新建一条本来就存在的用例。 */
function refPlaceholder(failed: ListFailure, noun: string, ok: string): string {
  if (failed === "denied") return "无权限看" + noun;
  if (failed === "error") return noun + "没取到";
  return ok;
}

/** 画布 adb 步骤的「指定设备」（1g/D168：与 ADB 用例详情页共用 DeviceSelect）。
 *  候选由本宿主拉（adbCaseDetail :117-126 同款：拉不到就空列表，不假装有设备）；
 *  serial 只给登记过的设备——执行链只认清单内 serial（DeviceSelect.tsx 头注）。 */
function AdbDeviceField(props: { nodeKey: string; value: string; readOnly: boolean }) {
  const api = useSceneApi();
  const projectId = useSceneStore((s) => s.projectId);
  const [devices, setDevices] = useState<DeviceOption[]>([]);
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const r = await adbApi.listDevices({ project_id: projectId, size: 200 });
        if (alive) setDevices(r.items.map((d) => ({
          serial: d.serial, name: d.name, online: d.last_state?.online === true,
        })));
      } catch { /* 空下拉 + DeviceSelect 空态，client 已 toast */ }
    })();
    return () => { alive = false; };
  }, [projectId]);
  return (
    <DeviceSelect testId="prop-adb-device-serial" devices={devices} disabled={props.readOnly}
      value={props.value || null}
      onChange={(serial) => api.getState().updateConfig(props.nodeKey, { device_serial: serial })} />
  );
}

/** D351：script 步骤的公共脚本引用位（AdbDeviceField 同款：宿主自拉、拉不到就空列表）。
 *  选一条公共脚本写 config.script_id；执行链经 REGISTRY 的 public_script_resolve 取正文，
 *  与下方内联 code 二选一（引用优先，保存期 graph._required_config 同尺校验）。 */
function ScriptRefField(props: { nodeKey: string; value: string; readOnly: boolean }) {
  const api = useSceneApi();
  const projectId = useSceneStore((s) => s.projectId);
  const [scripts, setScripts] = useState<ScriptRow[]>([]);
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const r = await projectAssetsApi.scripts(projectId);
        if (alive) setScripts(r.items.filter((s) => s.enabled));
      } catch { /* 空下拉，client 已 toast */ }
    })();
    return () => { alive = false; };
  }, [projectId]);
  return (
    <Select data-testid="prop-script-ref" style={{ width: "100%" }} showSearch optionFilterProp="label"
      disabled={props.readOnly} value={props.value || undefined} allowClear
      placeholder={scripts.length ? "选一条公共脚本（优先于内联）" : "还没有启用的公共脚本"}
      options={scripts.map((s) => ({ value: s.id, label: s.name + "（" + s.language + "）" }))}
      onChange={(v) => api.getState().updateConfig(props.nodeKey, { script_id: v || undefined })} />
  );
}

/** 场景级面板（未选中步骤时的右栏）。 */
function ScenarioPanel() {
  const api = useSceneApi();
  const scenario = useSceneStore((s) => s.scenario);
  const projectId = useSceneStore((s) => s.projectId);
  // W5：场景级 8 段渐进披露。默认全开（保持原语义），开合按项目+场景记忆；
  // 手风琴式锚点条让 360px 右栏里不必滚很久找某一段。
  const SECTIONS = [
    ["basic", "基本信息"], ["vars", "场景变量"], ["csv", "数据驱动"],
    ["fail", "失败策略"], ["timeout", "执行超时"], ["assert", "公共断言"],
    ["cron", "定时绑定"], ["refs", "引用提示"],
  ] as const;
  const [openSections, setOpenSections] = usePersistedUiState<string[]>(
    "scene.scenarioSections." + (scenario?.id ?? "_none"), SECTIONS.map(([k]) => k), { projectId },
  );
  // D1132：≤1439 窄档下只对三处定宽元素放行收缩/换行（1024 展开实测属性栏 172px：
  // 变量管理钮 210、定时跳转钮 161、执行超时输入 160 + 说明 70 都会顶出右边界 222px 滚动；
  // 1280 展开属性栏 228px、变量管理钮所在 Space 只有 204，也超 6px）。
  // 宽档（≥1440）style 一律 undefined，原样不动。
  const narrow = useNarrowColumns();
  const sectionOpen = (k: string) => openSections.includes(k);
  const toggleSection = (k: string) => setOpenSections((prev) =>
    prev.includes(k) ? prev.filter((x) => x !== k) : [...prev, k]);
  const sectionHead = (k: string, title: string) => (
    <div style={{ display: "flex", alignItems: "center", gap: 6, margin: "8px 0 4px" }}>
      <Typography.Text className="tp-text-md" strong>{title}</Typography.Text>
      <span style={{ flex: 1 }} />
      <Button size="small" type="link" data-testid={"scene-section-toggle-" + k}
        onClick={() => toggleSection(k)}>{sectionOpen(k) ? "收起" : "展开"}</Button>
    </div>
  );
  const nodes = useSceneStore((s) => s.nodes);
  const variables = useSceneStore((s) => s.variables);
  const setVariables = useSceneStore((s) => s.setVariables);
  const varTypes = useSceneStore((s) => s.varTypes);
  const setVarTypes = useSceneStore((s) => s.setVarTypes);
  // D392：场景级数据驱动（CSV N 行循环）——整块 columns/rows 一套 setter，不做逐格合并。
  const treeDataset = useSceneStore((s) => s.treeDataset);
  const setTreeDataset = useSceneStore((s) => s.setTreeDataset);
  const failFast = useSceneStore((s) => s.failFast);
  const setFailFast = useSceneStore((s) => s.setFailFast);
  const maxRuntimeMs = useSceneStore((s) => s.maxRuntimeMs);
  const setMaxRuntimeMs = useSceneStore((s) => s.setMaxRuntimeMs);
  const commonAssertions = useSceneStore((s) => s.commonAssertions);
  const setCommonAssertions = useSceneStore((s) => s.setCommonAssertions);
  const cases = useSceneStore((s) => s.cases);
  const subScenarios = useSceneStore((s) => s.subScenarios);
  const readOnly = useSceneStore((s) => s.readOnly); // D146：场景级草稿也是写，只读全禁
  // 0133：基础信息弹窗 / 变量管理弹窗（对齐 MS 左侧基础信息表单与 VariableList 弹窗）
  const [basicOpen, setBasicOpen] = useState(false);
  const [varsOpen, setVarsOpen] = useState(false);
  const draftName = useSceneStore((s) => s.name);
  const draftPriority = useSceneStore((s) => s.priority);
  const draftTags = useSceneStore((s) => s.tags);
  const draftDesc = useSceneStore((s) => s.description);
  const draftHeaders = useSceneStore((s) => s.headers);

  const varRows = Object.entries(variables);
  const writeVar = (i: number, nextKey: string, nextVal: string) => {
    const st0 = api.getState();
    const oldKey = st0.variables[Object.keys(st0.variables)[i]] ?? "";
    const entries = Object.entries(st0.variables);
    entries[i] = [nextKey, nextVal];
    // 编辑途中的空 key 保留在草稿里（清掉会让正在敲的那一行原地消失、焦点丢失）；
    // 保存时 saveBody 把空 key 行滤掉，空名变量不进库。同名 key 由 fromEntries 后者覆盖。
    setVariables(Object.fromEntries(entries));
    // D352：类型层键＝变量名。改名要把旧键的类型搬到新键；空键没有渲染语义，其类型一并丢弃。
    const st = { ...st0.varTypes };
    if (st[oldKey] !== undefined) {
      delete st[oldKey];
      if (nextKey !== "") st[nextKey] = st0.varTypes[oldKey];
    }
    setVarTypes(st);
  };
  const writeVarType = (i: number, type: string) => {
    const st0 = api.getState();
    const key = Object.keys(st0.variables)[i] ?? "";
    const st = { ...st0.varTypes };
    // 选回常量＝删掉该键（类型层只记「非常量」），别留一个空串类型进库。
    if (type === "" || type === "constant") delete st[key]; else st[key] = type;
    setVarTypes(st);
  };
  // D391：counter 行选「计数器」时展开的 4 格参数区写值层（拆框→拼 start:end:increment:format 串）。
  // 与 writeVar 同路走 setVariables（键＝变量名、值＝打包串），类型层保持 "counter" 不动。
  const writeCtrCells = (i: number, cells: string[]) => {
    const st0 = api.getState();
    const key = Object.keys(st0.variables)[i] ?? "";
    const entries = Object.entries(st0.variables);
    entries[i] = [key, packCtr(cells)];
    setVariables(Object.fromEntries(entries));
  };
  // D393：random 行选「随机」时展开的 3 格参数区写值层（拆框→拼 min:max:format 串）。
  // 与 writeCtrCells 同路走 setVariables（键＝变量名、值＝打包串），类型层保持 "random" 不动。
  const writeRandCells = (i: number, cells: string[]) => {
    const st0 = api.getState();
    const key = Object.keys(st0.variables)[i] ?? "";
    const entries = Object.entries(st0.variables);
    entries[i] = [key, packRandom(cells)];
    setVariables(Object.fromEntries(entries));
  };
  const removeVar = (i: number) => {
    const st0 = api.getState();
    const oldKey = Object.keys(st0.variables)[i] ?? "";
    const entries = Object.entries(st0.variables);
    entries.splice(i, 1);
    setVariables(Object.fromEntries(entries));
    // D352：删行连类型一起删（键没了，孤立的类型值是死数据，同 saveBody 空键口径）。
    const st = { ...st0.varTypes };
    delete st[oldKey];
    setVarTypes(st);
  };

  // 引用提示：这一节只列本地数得出的两类引用（api_case 的 ref + D338 的 scenario 的 ref）。
  // 反过来「谁引用了我」不在这里——那要后端跨项目扫（GET /scenario-references），面板没有全库图。
  const refCaseIds = useMemo(() => {
    const ids = new Set<string>();
    for (const [n] of walk(nodes)) if (n.kind === "api_case" && n.ref) ids.add(n.ref);
    return ids;
  }, [nodes]);
  // D338：子场景引用单独一句。混进上面那句会变成「引用 N 个接口用例」底下跟着一串场景名。
  const refSubIds = useMemo(() => {
    const ids = new Set<string>();
    for (const [n] of walk(nodes)) if (n.kind === "scenario" && n.ref) ids.add(n.ref);
    return ids;
  }, [nodes]);

  // D392：场景级数据驱动（CSV N 行循环）。整块 columns/rows，null＝未启用；
  // 每行＝一趟，列名占 `${列名}` 逐趟注入变量。派生两个只读视图，编辑经 setTreeDataset 整包写回。
  const tdCols = treeDataset?.columns ?? [];
  const tdRows = treeDataset?.rows ?? [];
  const tdSetColumns = (cols: string[]) => setTreeDataset({ columns: cols, rows: tdRows.map((r) => r.slice(0, cols.length)) });
  const tdSetRows = (rows: string[][]) => setTreeDataset({ columns: tdCols, rows });

  return (
    <div className="tp-scene-props-body" data-testid="scene-props-scenario" style={{ height: "100%", overflow: "auto", padding: 12 }}>
      {/* D417 判定：主从式占位，正当无把手。这枚空态只是「当前展示的是场景级设置而非
          步骤属性」的说明条——它下面场景级设置整块照常渲染（锚点钮、基本信息、变量……），
          不存在「空着的容器等一个动作把它填满」的语义缺口，所以既没有新建也没有清筛选可挂。
          要造步骤的入口在左侧步骤列表（ListMode 的「+ 添加步骤」/画布），不在此面板。 */}
      <div style={{ margin: "0 0 8px" }}><EmptyState compact variant="filtered" title="没选中步骤：这里是场景级设置" /></div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginBottom: 8 }}>
        {SECTIONS.map(([k, label]) => (
          <Button key={k} size="small" type="link" data-testid={"scene-section-anchor-" + k}
            onClick={() => {
              const el = document.querySelector('[data-testid="scene-section-toggle-' + k + '"]');
              (el as HTMLElement | null)?.scrollIntoView?.({ block: "start" });
            }}>{label}</Button>
        ))}
        <Button size="small" type="link" data-testid="scene-sections-collapse-all"
          onClick={() => setOpenSections([])}>全部折叠</Button>
        <Button size="small" type="link" data-testid="scene-sections-expand-all"
          onClick={() => setOpenSections(SECTIONS.map(([k]) => k))}>全部展开</Button>
      </div>
      {sectionHead("basic", "基本信息")}
      <div style={{ display: sectionOpen("basic") ? undefined : "none" }}>
      <Typography.Paragraph className="tp-text-sm" type="secondary" style={{ margin: "8px 0 8px" }} data-testid="scene-basic-summary">
        {draftName || scenario?.name}（v{scenario?.version}，{draftPriority || scenario?.priority}）
        {draftTags.length > 0 ? " · 标签：" + draftTags.join("、") : ""}
      </Typography.Paragraph>
      {draftDesc && (
        <Typography.Paragraph className="tp-text-sm" style={{ margin: "0 0 8px", whiteSpace: "pre-wrap" }}
          data-testid="scene-basic-desc">{draftDesc}</Typography.Paragraph>
      )}
      <Button size="small" data-testid="scene-basic-edit" onClick={() => setBasicOpen(true)}>
        {readOnly ? "查看基础信息" : "编辑基础信息"}
      </Button>
      <SceneBasicInfoModal open={basicOpen} onClose={() => setBasicOpen(false)} />

      </div>
      {sectionHead("vars", "场景变量")}
      <div style={{ display: sectionOpen("vars") ? undefined : "none" }}>
      <Space size={6} style={{ marginBottom: 6, flexWrap: "wrap" }}>
        <Button size="small" data-testid="scene-vars-manage" onClick={() => setVarsOpen(true)}
          style={narrow ? { maxWidth: "100%", whiteSpace: "normal", height: "auto", lineHeight: 1.4 } : undefined}>
          变量管理（变量/请求头/CSV）
        </Button>
        {Object.keys(draftHeaders).length > 0 && (
          <Typography.Text className="tp-text-xs" type="secondary" data-testid="scene-headers-count">
            公共请求头 {Object.keys(draftHeaders).length} 条
          </Typography.Text>
        )}
      </Space>
      <SceneVariablesModal open={varsOpen} onClose={() => setVarsOpen(false)} />
      <div data-testid="scene-var-table" style={{ margin: "8px 0 12px", display: "flex", flexDirection: "column", gap: 8 }}>
        {varRows.map(([k, v], i) => {
          const isCtr = varTypes[k] === "counter" || varTypes[k] === "counter_global";
          const isRand = varTypes[k] === "random";
          const cells = isCtr ? ctrCells(v) : [];
          const setCell = (idx: number, val: string) => {
            const next = [...cells];
            next[idx] = val;
            writeCtrCells(i, next);
          };
          // D393：random 行 3 格（min/max/format），比 counter 少一格 increment；无 foreach、无游标。
          const rcells = isRand ? randCells(v) : [];
          const setRCell = (idx: number, val: string) => {
            const next = [...rcells];
            next[idx] = val;
            writeRandCells(i, next);
          };
          return (
          <Space key={i} data-testid={"var-row-" + i} style={{ display: "flex", width: "100%" }} align="start" wrap>
            <Input data-testid={"var-key-" + i} size="small" style={{ flex: "1 1 0", minWidth: 0 }} placeholder="变量名"
              disabled={readOnly} value={k} onChange={(e) => writeVar(i, e.target.value, v)} />
            {isCtr ? (
              <Space size={4} data-testid={"var-ctr-" + i}>
                <Input data-testid={"var-ctr-start-" + i} size="small" style={{ width: 56 }} placeholder="起始"
                  disabled={readOnly} value={cells[0]} onChange={(e) => setCell(0, e.target.value)} />
                <Input data-testid={"var-ctr-end-" + i} size="small" style={{ width: 56 }} placeholder="终止"
                  disabled={readOnly} value={cells[1]} onChange={(e) => setCell(1, e.target.value)} />
                <Input data-testid={"var-ctr-inc-" + i} size="small" style={{ width: 56 }} placeholder="步长"
                  disabled={readOnly} value={cells[2]} onChange={(e) => setCell(2, e.target.value)} />
                {/* 第 4 格＝格式：与后端 Ctr.format 同尺（4 格整包进值层串）。本刀只存不渲染——
                    推进核 ctr_next 只用 起始/终止/步长，format 落库但不参与求值，故标「暂不渲染」
                    说清现状，别给用户一个画得出却不生效的假格式框。 */}
                <Input data-testid={"var-ctr-fmt-" + i} size="small" style={{ width: 72 }} placeholder="格式(暂不渲染)"
                  disabled={readOnly} value={cells[3]} onChange={(e) => setCell(3, e.target.value)} />
              </Space>
            ) : isRand ? (
              <Space size={4} data-testid={"var-rand-" + i}>
                <Input data-testid={"var-rand-min-" + i} size="small" style={{ width: 56 }} placeholder="最小"
                  disabled={readOnly} value={rcells[0]} onChange={(e) => setRCell(0, e.target.value)} />
                <Input data-testid={"var-rand-max-" + i} size="small" style={{ width: 56 }} placeholder="最大"
                  disabled={readOnly} value={rcells[1]} onChange={(e) => setRCell(1, e.target.value)} />
                {/* 第 3 格＝格式：与后端 Rnd.format 同尺。同 counter 的 format——本刀只存不渲染，
                    随机核 expand_random_vars 只用 min/max，format 落库暂不参与求值。 */}
                <Input data-testid={"var-rand-fmt-" + i} size="small" style={{ width: 72 }} placeholder="格式(暂不渲染)"
                  disabled={readOnly} value={rcells[2]} onChange={(e) => setRCell(2, e.target.value)} />
              </Space>
            ) : (
              <Input data-testid={"var-val-" + i} size="small" style={{ flex: "1 1 0", minWidth: 0 }} placeholder="值"
                disabled={readOnly} value={v} onChange={(e) => writeVar(i, k, e.target.value)} />
            )}
            <Select data-testid={"var-type-" + i} size="small" style={{ width: 76 }} placeholder="类型"
              disabled={readOnly} value={varTypes[k] ?? ""}
              options={VAR_TYPE_OPTIONS} onChange={(t) => writeVarType(i, t)} />
            {!readOnly && (
            <Button size="small" type="text" danger icon={<DeleteOutlined />}
              data-testid={"var-del-" + i} onClick={() => removeVar(i)} />
            )}
          </Space>
          );
        })}
        {!readOnly && (
        <Button size="small" icon={<PlusOutlined />} data-testid="var-add"
          onClick={() => {
            // 追加在末尾：Record 键序=插入序，前插会让现有变量行整体挪位
            setVariables({ ...api.getState().variables, [freeVarKey(api.getState().variables)]: "" });
          }}>
          加变量
        </Button>
        )}
      </div>

      {/* D392：场景级数据驱动（CSV N 行循环）。整块 columns/rows，null=未启用；
          每行=一趟，列名占 `${列名}` 逐趟注入变量。整包写回经 setTreeDataset，不做逐格合并。 */}
      </div>
      {sectionHead("csv", "数据驱动")}
      <div style={{ display: sectionOpen("csv") ? undefined : "none" }}>
      <div data-testid="scene-tree-dataset" style={{ margin: "8px 0 12px", display: "flex", flexDirection: "column", gap: 6 }}>
        <Typography.Paragraph className="tp-text-sm" type="secondary" style={{ margin: 0 }}>
          {treeDataset ? `${tdCols.length} 列 / ${tdRows.length} 行` : "未启用：留空即按单趟执行"}
        </Typography.Paragraph>
        {treeDataset && (
          <>
            <Space data-testid="td-cols" style={{ display: "flex", width: "100%", flexWrap: "wrap" }} size={4}>
              <Typography.Text className="tp-text-sm" style={{ width: 32 }}>列</Typography.Text>
              {tdCols.map((c, i) => (
                <Input key={i} data-testid={"td-col-" + i} size="small" style={{ width: 96 }} placeholder={"列" + (i + 1)}
                  disabled={readOnly} value={c}
                  onChange={(e) => tdSetColumns(tdCols.map((x, j) => (j === i ? e.target.value : x)))} />
              ))}
              {!readOnly && (
                <>
                  <Button size="small" type="text" icon={<PlusOutlined />} data-testid="td-col-add"
                    onClick={() => { const cols = [...tdCols, ""]; tdSetColumns(cols); tdSetRows(tdRows.map((r) => [...r, ""])); }} />
                  <Button size="small" type="text" danger icon={<DeleteOutlined />} data-testid="td-col-del"
                    onClick={() => { const cols = tdCols.slice(0, -1); tdSetColumns(cols); tdSetRows(tdRows.map((r) => r.slice(0, -1))); }} />
                </>
              )}
            </Space>
            {tdRows.map((row, r) => (
              <Space key={r} data-testid={"td-row-" + r} style={{ display: "flex", width: "100%", flexWrap: "wrap" }} size={4}>
                <Typography.Text className="tp-text-sm" style={{ width: 32 }}>{r + 1}</Typography.Text>
                {row.map((cell, c) => (
                  <Input key={c} data-testid={"td-cell-" + r + "-" + c} size="small" style={{ width: 96 }}
                    disabled={readOnly} value={cell}
                    onChange={(e) => tdSetRows(tdRows.map((rr, ri) => ri === r ? rr.map((cc, ci) => ci === c ? e.target.value : cc) : rr))} />
                ))}
                {!readOnly && (
                  <Button size="small" type="text" danger icon={<DeleteOutlined />} data-testid={"td-row-del-" + r}
                    onClick={() => tdSetRows(tdRows.filter((_, ri) => ri !== r))} />
                )}
              </Space>
            ))}
            {!readOnly && (
              <Space size={4}>
                <Button size="small" type="text" icon={<PlusOutlined />} data-testid="td-row-add"
                  onClick={() => tdSetRows([...tdRows, new Array(tdCols.length).fill("")])} />
                <Button size="small" type="text" danger data-testid="td-clear"
                  onClick={() => setTreeDataset(null)} />
              </Space>
            )}
          </>
        )}
        {!readOnly && !treeDataset && (
          <Button size="small" icon={<PlusOutlined />} data-testid="td-enable"
            onClick={() => setTreeDataset({ columns: ["col1"], rows: [[""]], })} />
        )}
      </div>

      </div>
      {sectionHead("fail", "失败策略")}
      <div style={{ display: sectionOpen("fail") ? undefined : "none" }}>
      <div style={{ margin: "8px 0 12px", display: "flex", alignItems: "center", gap: 8 }}>
        <Switch data-testid="scene-fail-continue" checked={!failFast} disabled={readOnly}
          onChange={(v) => setFailFast(!v)} />
        <Typography.Text className="tp-text-sm">
          {failFast ? "遇错停止（后续步骤 skip）" : "忽略继续（失败行不阻断后续）"}
        </Typography.Text>
      </div>

      </div>
      {sectionHead("timeout", "执行超时（ms）")}
      <div style={{ display: sectionOpen("timeout") ? undefined : "none" }}>
      <div style={{ margin: "8px 0 12px" }}>
        <Input data-testid="scene-max-runtime" size="small"
          style={narrow ? { width: 160, maxWidth: "100%" } : { width: 160 }} disabled={readOnly}
          placeholder={String(DEFAULT_MAX_RUNTIME_MS)}
          value={maxRuntimeMs === null ? "" : String(maxRuntimeMs)}
          onChange={(e) => {
            const t = e.target.value.trim();
            setMaxRuntimeMs(t === "" ? null : Math.max(1000, Number(t) || 0));
          }} />
        <Typography.Text className="tp-text-sm" type="secondary" style={{ marginLeft: 8 }}>
          默认 {DEFAULT_MAX_RUNTIME_MS / 60000} 分钟
        </Typography.Text>
      </div>

      </div>
      {sectionHead("assert", "公共断言")}
      <div style={{ display: sectionOpen("assert") ? undefined : "none" }}>
      <Typography.Paragraph className="tp-text-sm" type="secondary" style={{ margin: "8px 0 8px" }}>
        对每一个发出请求的步骤逐条求值；任一步不过，整次运行判「断言失败」。
      </Typography.Paragraph>
      <div data-testid="scene-common-assertions" style={{ margin: "0 0 12px" }}>
        <AssertionListEditor
          items={commonAssertions}
          prefix="scene-cassert"
          addLabel="加公共断言"
          emptyHint="未启用公共断言——各步骤只按自己的断言判定。"
          ro={readOnly}
          onChange={(xs) => setCommonAssertions(xs)}
        />
      </div>

      </div>
      {sectionHead("cron", "定时绑定")}
      <div style={{ display: sectionOpen("cron") ? undefined : "none" }}>
      <CronBindSection />

      </div>
      {sectionHead("refs", "引用提示")}
      <div style={{ display: sectionOpen("refs") ? undefined : "none" }}>
      <div data-testid="scene-refs-hint" style={{ margin: "8px 0 12px" }}>
        {refCaseIds.size === 0 ? (
          <Typography.Text className="tp-text-sm" type="secondary">
            这个场景没有引用任何接口用例。
          </Typography.Text>
        ) : (
          <Typography.Text className="tp-text-sm">
            引用 {refCaseIds.size} 个接口用例：
            {[...refCaseIds].map((id) => cases.find((c) => c.id === id)?.name ?? id.slice(0, 8)).join("、")}
          </Typography.Text>
        )}
        <div data-testid="scene-sub-refs-hint">
          {refSubIds.size === 0 ? (
            <Typography.Text className="tp-text-sm" type="secondary">
              也没有引用子场景。
            </Typography.Text>
          ) : (
            <Typography.Text className="tp-text-sm">
              引用 {refSubIds.size} 个子场景：
              {[...refSubIds].map((id) => subScenarios.find((c) => c.id === id)?.name ?? id.slice(0, 8)).join("、")}
            </Typography.Text>
          )}
        </div>
      </div>
      </div>
    </div>
  );
}

export default function PropsPanel() {
  const api = useSceneApi();
  const nodes = useSceneStore((s) => s.nodes);
  const selectedKey = useSceneStore((s) => s.selectedKey);
  const renameKey = useSceneStore((s) => s.renameKey);
  const updateConfig = useSceneStore((s) => s.updateConfig);
  const removeKey = useSceneStore((s) => s.removeKey);
  const toggleDisableKey = useSceneStore((s) => s.toggleDisableKey);
  const cases = useSceneStore((s) => s.cases);
  const uiCases = useSceneStore((s) => s.uiCases);
  const adbCases = useSceneStore((s) => s.adbCases);
  const subScenarios = useSceneStore((s) => s.subScenarios); // D338：scenario 步骤的下拉候选
  const assetsFailed = useSceneStore((s) => s.assetsFailed);
  const readOnly = useSceneStore((s) => s.readOnly); // D146：步骤配置/名称/key/禁用/删除全是写
  // D391：foreach「计数器绑定」候选＝本场景变量层里类型为 counter 的键（值层键＝变量名）。
  // D394：刻意**不**含 counter_global——全局持久游标跨 run 续跑、不绑 foreach（§210.61.41：
  // 值层 4 格编辑器放宽认它，但 foreach 绑定候选保持窄，把「持久游标」与「循环内推进」分开）。
  const variables = useSceneStore((s) => s.variables);
  const varTypes = useSceneStore((s) => s.varTypes);
  const ctrKeyOptions = useMemo(
    () => Object.keys(variables).filter((k) => k !== "" && varTypes[k] === "counter"),
    [variables, varTypes],
  );
  // D397：SQL 步骤的数据源下拉 = 当前运行环境的 databases[]（切换环境即换一整套候选）。
  // 环境的 config 是 GET 脱敏后的公开形态，只含 id/name/type 等，不含明文密码。
  const envs = useSceneStore((s) => s.envs);
  const envId = useSceneStore((s) => s.envId);
  const databases = useMemo(
    () => parseEnvDatabases(envs.find((e) => e.id === envId)?.config),
    [envs, envId],
  );

  const found = selectedKey ? findByKey(nodes, selectedKey) : null;
  const node = found ? found[0] : null;

  // 名称受控但要「提交式」写 undo：本地草稿 + Enter/blur 落库，逐键不进 undo 栈。
  const [nameDraft, setNameDraft] = useState("");
  useEffect(() => { setNameDraft(node?.name ?? ""); }, [selectedKey, node?.name]);

  if (!node) {
    return <ScenarioPanel />;
  }

  const meta = kindMeta(node.kind);
  const commitName = () => {
    if (nameDraft.trim() && nameDraft.trim() !== (node.name ?? "")) renameKey(node.key, nameDraft);
  };

  const configTab = (() => {
    switch (node.kind) {
      case "api_case":
        return (
          <Labeled label="引用用例">
            <Select data-testid="prop-ref" style={{ width: "100%" }} showSearch optionFilterProp="label" disabled={readOnly}
              value={node.ref || undefined}
              placeholder={refPlaceholder(assetsFailed.cases, "接口用例", cases.length ? "选择 API 用例" : "还没有用例")}
              options={cases.map((c) => ({ value: c.id, label: c.name }))}
              onChange={(v) => api.getState().patchNode(node.key, (n) => ({ ...n, ref: v }))}
            />
          </Labeled>
        );
      case "adb_case": {
        // 1D：设备策略（§11.4.12「任一空闲 / 指定设备」）。这两个键真生效：保存期由
        // graphOps.requiredConfig 与后端 graph._required_config 同尺校验，执行期经
        // h_adb_case → adb_case_engine_run 覆盖用例自己的默认设备（R145）。
        // 占用语义两条分支不同（D136，debug_services.py:382-384/:401-404）：指定设备
        // 抢不到锁才 FIFO 排队（device_queued 真位次，§8.7）；任一空闲每轮抢占失败即
        // 退队重轮询，不排队、没有位次。位次载荷没有任何界面渲染（D136 复核），
        // 面板与下方文案都绝不显示编造的排队位次或预计时长。
        const policy = node.config?.device_policy === "specified" ? "specified" : "any_idle";
        return (
          <Space direction="vertical" style={{ width: "100%" }} size={8}>
            <Labeled label="引用用例">
              <Select data-testid="prop-ref" style={{ width: "100%" }} showSearch optionFilterProp="label" disabled={readOnly}
                value={node.ref || undefined}
                placeholder={refPlaceholder(assetsFailed.adbCases, "ADB 用例", adbCases.length ? "选择 ADB 用例" : "还没有用例")}
                options={adbCases.map((c) => ({ value: c.id, label: c.name }))}
                onChange={(v) => api.getState().patchNode(node.key, (n) => ({ ...n, ref: v }))}
              />
            </Labeled>
            <Labeled label="设备策略（§11.4.12）">
              <Segmented data-testid="prop-adb-device-policy" disabled={readOnly}
                options={[{ value: "any_idle", label: "任一空闲设备" }, { value: "specified", label: "指定设备" }]}
                value={policy}
                onChange={(v) => updateConfig(node.key, {
                  device_policy: String(v),
                  // 切回「任一空闲」把 serial 一并清空，不留半套配置
                  ...(String(v) === "any_idle" ? { device_serial: "" } : {}),
                })} />
            </Labeled>
            {policy === "specified" && (
              <Labeled label="指定设备（serial；占用时后台执行排队，调试不排队）">
                <AdbDeviceField nodeKey={node.key} readOnly={readOnly}
                  value={String(node.config?.device_serial ?? "")} />
              </Labeled>
            )}
            <Typography.Text className="tp-text-sm" type="secondary" data-testid="prop-adb-queue-note">
              {/* D136：占用语义按策略分叉，绝不无条件承诺排队/位次——
                  任一空闲真实现是轮询等待（不排队、无位次可看）。 */}
              {policy === "specified"
                ? "设备占用时：后台执行对这台设备按 FIFO 排队（真实位次记在运行事件里——当前界面未渲染）；调试不排队，占用当场报错。"
                : "设备占用时：自动换空闲设备；全部占用时后台执行轮询等待——该策略不排队，也就没有位次。"}
              预计时长没有估算公式，界面不编数字（D17）。
            </Typography.Text>
          </Space>
        );
      }
      case "ui_case":
        // R111：UI 步骤的 config 口径 = 只要 ref（后端 graph.py _required_config 无
        // ui_case 分支）；面板复用 api_case 的「用例下拉」形态，候选来自 /ui-cases。
        return (
          <Labeled label="引用用例">
            <Select data-testid="prop-ref" style={{ width: "100%" }} showSearch optionFilterProp="label" disabled={readOnly}
              value={node.ref || undefined}
              placeholder={refPlaceholder(assetsFailed.uiCases, "UI 用例", uiCases.length ? "选择 UI 用例" : "还没有用例")}
              options={uiCases.map((c) => ({ value: c.id, label: c.name }))}
              onChange={(v) => api.getState().patchNode(node.key, (n) => ({ ...n, ref: v }))}
            />
          </Labeled>
        );
      case "scenario":
        // D338：子场景步骤。候选来自 store 装载的第 5 份清单（已剔掉自己），
        // testid 刻意不叫 prop-ref：那条断言（PropsPanel.test 的 kind 全集表 + 占位分因）
        // 问的是「用例下拉」，复用同名会让「四类 ref 各自拿自己那份清单」这条契约糊成一团。
        // 下方那句限制不是装饰：env / 运行时限 / 取消信号都是整场 run 的范围，
        // 子场景自己的这三样在执行期根本不参与（handlers.h_scenario 头注口径）。
        return (
          <Space direction="vertical" style={{ width: "100%" }} size={8}>
            <Labeled label="引用子场景">
              <Select data-testid="prop-sub-scenario" style={{ width: "100%" }} showSearch optionFilterProp="label" disabled={readOnly}
                value={node.ref || undefined}
                placeholder={refPlaceholder(assetsFailed.subScenarios, "子场景",
                  subScenarios.length ? "选择要调用的场景" : "没有可引用的其它场景")}
                options={subScenarios.map((c) => ({ value: c.id, label: c.name }))}
                onChange={(v) => api.getState().patchNode(node.key, (n) => ({ ...n, ref: v }))}
              />
            </Labeled>
            <Typography.Text className="tp-text-sm" type="secondary" data-testid="prop-sub-scenario-note">
              子场景的步骤作为本步骤的子树执行，用它自己的变量（父变量可见，子场景写出的变量不回灌父层）。
              环境、运行时限、取消信号是整场运行的范围：子场景自己设的这三样在这里不生效。
              环与超过 3 层嵌套在保存时就被拦下（这一层看不见的 A→B→A 也算环）。
            </Typography.Text>
          </Space>
        );
      case "sleep":
        return (
          <Labeled label="等待毫秒（ms）">
            <InputNumber data-testid="prop-ms" min={1} style={{ width: "100%" }} disabled={readOnly}
              value={typeof node.config?.ms === "number" ? (node.config.ms as number) : null}
              onChange={(v) => typeof v === "number" && updateConfig(node.key, { ms: v })} />
          </Labeled>
        );
      case "loop":
        return (
          <Space direction="vertical" style={{ width: "100%" }} size={8}>
            <Labeled label="循环模式">
              <Segmented data-testid="prop-loop-mode" disabled={readOnly} options={LOOP_MODES.map((m) => ({
                value: m, label: m === "count" ? "固定次数" : "while 条件",
              }))}
                value={String(node.config?.mode ?? "count") === "while" ? "while" : "count"}
                onChange={(v) => updateConfig(node.key, { mode: String(v) })} />
            </Labeled>
            <Labeled label="最大轮数 max_iter（硬上限，防死循环）">
              <InputNumber data-testid="prop-max-iter" min={1} style={{ width: "100%" }} disabled={readOnly}
                value={typeof node.config?.max_iter === "number" ? (node.config.max_iter as number) : null}
                onChange={(v) => typeof v === "number" && updateConfig(node.key, { max_iter: v })} />
            </Labeled>
            {(String(node.config?.mode ?? "count") === "while") && (
              <Labeled label="条件表达式（沙箱求值，真值继续循环）">
                <Input data-testid="prop-cond" disabled={readOnly} value={String(node.config?.cond ?? "")}
                  placeholder="ctx.vars.get('state') == 'Pending'"
                  onChange={(e) => updateConfig(node.key, { cond: e.target.value })} />
              </Labeled>
            )}
          </Space>
        );
      case "foreach":
        return (
          <Space direction="vertical" style={{ width: "100%" }} size={8}>
            <Labeled label="列表变量 list_var">
              <Input data-testid="prop-list-var" disabled={readOnly} value={String(node.config?.list_var ?? "")}
                onChange={(e) => updateConfig(node.key, { list_var: e.target.value })} />
            </Labeled>
            <Labeled label="行变量 item_var">
              <Input data-testid="prop-item-var" disabled={readOnly} value={String(node.config?.item_var ?? "")}
                onChange={(e) => updateConfig(node.key, { item_var: e.target.value })} />
            </Labeled>
            {/* D391：把本场景里「计数器」类型的变量绑到这段 foreach，每轮子树执行完推进一步。
                不绑＝这段循环不推进任何计数器（嵌套循环各推各的，游标不共享）。候选＝counter 类型键。 */}
            <Labeled label="计数器绑定 counters（每轮推进一步）">
              <Select data-testid="prop-foreach-counters" mode="multiple" disabled={readOnly}
                placeholder={ctrKeyOptions.length ? "选计数器变量（可选）" : "场景里没有计数器变量"}
                value={(node.config?.counters as string[] | undefined) ?? []}
                options={ctrKeyOptions.map((k) => ({ value: k, label: k }))}
                onChange={(v) => updateConfig(node.key, { counters: (v as string[]).length ? (v as string[]) : undefined })} />
            </Labeled>
          </Space>
        );
      case "if":
        return <BranchEditor node={node} />;
      case "script":
        return (
          <Space direction="vertical" style={{ width: "100%" }} size={8}>
            <Labeled label="引用公共脚本（优先于下方内联正文；执行链经 public_script_resolve 取）">
              <ScriptRefField nodeKey={node.key}
                value={String(node.config?.script_id ?? "")} readOnly={readOnly} />
            </Labeled>
            <Labeled label="脚本（受限沙箱，§8.5）">
              <Suspense fallback={editorFallback}>
                <CodeEditor language="javascript" height={224} readOnly={readOnly}
                  value={String(node.config?.code ?? "")}
                  onChange={(v) => updateConfig(node.key, { code: v })} />
              </Suspense>
            </Labeled>
          </Space>
        );
      case "http_direct":
        return (
          <Labeled label="URL">
            <Input data-testid="prop-url" disabled={readOnly} value={String(node.config?.url ?? "")}
              placeholder="https://…"
              onChange={(e) => updateConfig(node.key, { url: e.target.value })} />
          </Labeled>
        );
      case "sql_request":
        return <SqlRequestEditor node={node} databases={databases} readOnly={readOnly} />;
      case "tcp_request":
        return <TcpRequestEditor node={node} readOnly={readOnly} />;
      case "ws_request":
        return <WsRequestEditor node={node} readOnly={readOnly} />;
      case "ssh_request":
        return <SshRequestEditor node={node} readOnly={readOnly} />;
      case "mqtt_request":
        return <MqttRequestEditor node={node} readOnly={readOnly} />;
      case "amqp_request":
        return <AmqpRequestEditor node={node} readOnly={readOnly} />;
      case "dubbo_request":
        return <DubboRequestEditor node={node} readOnly={readOnly} />;
      // W1：JDBC 前后置与 sql_request 同一套 config 形状，直接复用 SqlRequestEditor。
      case "jdbc_pre":
      case "jdbc_post":
        return <SqlRequestEditor node={node} databases={databases} readOnly={readOnly} />;
      // W1：JSR223 前后置与 script 同款正文（内联 code / 公共脚本 script_id 二选一）。
      case "jsr223_pre":
      case "jsr223_post":
        return (
          <Space direction="vertical" style={{ width: "100%" }} size={8}>
            <Labeled label="引用公共脚本（优先于下方内联正文；执行链经 public_script_resolve 取）">
              <ScriptRefField nodeKey={node.key}
                value={String(node.config?.script_id ?? "")} readOnly={readOnly} />
            </Labeled>
            <Labeled label="脚本（受限沙箱，§8.5）">
              <Suspense fallback={editorFallback}>
                <CodeEditor language="javascript" height={224} readOnly={readOnly}
                  value={String(node.config?.code ?? "")}
                  onChange={(v) => updateConfig(node.key, { code: v })} />
              </Suspense>
            </Labeled>
          </Space>
        );
      // W1：自定义请求——一段请求描述（method/url/headers/body）。
      case "customize":
        return <CustomizeRequestEditor node={node} readOnly={readOnly} />;
      case "break":
      case "continue":
        return (
          <Alert type="info" showIcon
            message={labelOf(node.kind) + " 只能待在 loop / foreach 内部"}
            description="拖到循环外会立刻出红角标，保存会被拒绝——这是执行语义，不是渲染问题。" />
        );
      case "extract":
        return <ExtractEditor node={node} />;
      case "assert":
        return <AssertEditor node={node} />;
      case "set_var":
        return (
          <Labeled label="变量（JSON 对象）">
            <JsonBox text={JSON.stringify(node.config?.vars ?? {}, null, 2)} ro={readOnly}
              onCommit={(obj) => updateConfig(node.key, { vars: obj })} />
          </Labeled>
        );
      case "group":
        return (
          <Typography.Text className="tp-text-sm" type="secondary">
            分组是串行容器：子节点按顺序执行。并发分组（parallel）是二期。
          </Typography.Text>
        );
      default:
        return null;
    }
  })();

  const tabs = [
    { key: "config", label: "配置", children: (
      <Space direction="vertical" style={{ width: "100%" }} size={12}>
        <Labeled label="名称">
          <Input data-testid="prop-name" value={nameDraft} maxLength={200} disabled={readOnly}
            onChange={(e) => setNameDraft(e.target.value)}
            onPressEnter={commitName} onBlur={commitName} />
        </Labeled>
        {configTab}
      </Space>
    ) },
  ];
  if (node.kind === "api_case") {
    tabs.push({ key: "assert", label: "断言", children: (
      <Typography.Text className="tp-text-sm" type="secondary">
        API 用例步骤的断言跟着用例走（接口管理里编辑）；要对整条场景收尾断言，
        加一个独立的「断言」步骤。
        {/* D356：用例现在也带提取器，而执行后变量确实会写进 ctx.vars——这一格不写，
            人就以为场景里的变量只来自「提取变量」步骤，然后去画一条重复的提取步骤。 */}
        <br />
        提取器同样跟着用例走（用例的「提取器」页签）：这一步跑完，取到的变量就并进场景变量表，
        后续步骤直接读 {"${变量}"}；这里不需要再补一条「提取变量」步骤。
      </Typography.Text>
    ) });
  }
  if (node.kind === "ui_case" || node.kind === "adb_case") {
    // 诚实说明（计划 T18/T9）：UI/ADB 用例的断言长在用例自己的命令里（assert_text /
    // assert 步型等，在各自用例详情页编辑），不在场景这一步上——所以这里不放假断言编辑器。
    const where = node.kind === "ui_case" ? "UI 用例" : "ADB 用例";
    tabs.push({ key: "assert", label: "断言", children: (
      <Typography.Text className="tp-text-sm" type="secondary" data-testid="prop-ui-assert-note">
        {where}步骤的断言跟着用例走（在 {where} 的命令里编辑，如「断言文本」）；
        要对整条场景收尾断言，加一个独立的「断言」步骤。
      </Typography.Text>
    ) });
  }
  // http_direct 的断言引擎侧一直都判（handlers._build_request 把 config.assertions
  // 原样交给 run_api，test_engine_handlers 两条专测钉着），缺的只是这个页签——
  // 没页签就等于「这一步永远不许有断言」，而 500 也算通过，那是假绿（1A §5.3 同源口径）。
  // D397：SQL/TCP 与 http_direct 同属「发出请求并拿到响应」的步骤，断言页签/求值口一致；
  // 环境级全局断言对三类步骤都生效（handlers._finalize_result 的唯一判定口）。
  if (node.kind === "http_direct" || node.kind === "sql_request" || node.kind === "tcp_request"
      || node.kind === "ws_request" || node.kind === "ssh_request"
      || node.kind === "mqtt_request" || node.kind === "amqp_request"
      || node.kind === "dubbo_request") {
    const emptyHint = node.kind === "sql_request"
      ? "无断言：SQL 执行成功（含 0 行）就算通过。建议至少断言状态码或返回行内容。"
      : node.kind === "tcp_request"
        ? "无断言：收到任意非空字节就算通过。建议断言响应内容，否则对端回什么都算绿。"
        : node.kind === "ws_request"
          ? "无断言：收到任意一帧就算通过。建议断言帧内容（body_contains）或 x-ws-close-code。"
          : node.kind === "ssh_request"
            ? "无断言：命令跑完（哪怕退出码非 0）就算通过。建议断言 stdout 内容，或用 script 判 x-ssh-exit-code。"
            : node.kind === "mqtt_request" || node.kind === "amqp_request"
              ? "无断言：消息发出/收到就算通过。建议断言消息内容（body_contains）或 x-mqtt-topic / x-amqp-queue。"
              : node.kind === "dubbo_request"
                ? "无断言：调用发出去就算通过，provider 抛业务异常也是绿的（status 仍是 200）。建议断言 body_contains，或断言 x-dubbo-exception 不存在。"
                : "无断言：这一步只要请求发得出去就算通过——目标系统回 500 也是绿的。至少加一条状态码断言。";
    tabs.push({ key: "assert", label: "断言", children: (
      <Space direction="vertical" style={{ width: "100%" }} size={8}>
        <AssertionListEditor
          items={(Array.isArray(node.config?.assertions) ? node.config.assertions : []) as Asrt[]}
          prefix="prop-direct-assert" addLabel="加断言" emptyHint={emptyHint}
          ro={readOnly}
          onChange={(xs) => updateConfig(node.key, { assertions: xs })} />
        <Typography.Text className="tp-text-sm" type="secondary">
          与场景公共断言同一套控件、同一份求值（shared/assertions.py）；报告里这一步的
          断言行会同时含「自己的」与带「场景级 / 环境级」标的。
        </Typography.Text>
      </Space>
    ) });
  }
  tabs.push({ key: "adv", label: "高级", children: (
    <Space direction="vertical" style={{ width: "100%" }} size={12}>
      <Labeled label="步骤 key（报告的步骤主键，改名会影响历史对照）">
        <KeyEditor node={node} />
      </Labeled>
      <Labeled label="禁用（跳过执行，不删除）">
        <Switch data-testid="prop-disable" checked={!!node.disable} disabled={readOnly}
          onChange={() => toggleDisableKey(node.key)} />
      </Labeled>
      {!readOnly && (
      <Button danger icon={<DeleteOutlined />} onClick={() => removeKey(node.key)}>
        删除这个步骤
      </Button>
      )}
    </Space>
  ) });

  return (
    <div data-testid="scene-props" style={{ height: "100%", overflow: "auto" }}>
      <div style={{ padding: "8px 12px 0", display: "flex", alignItems: "center", gap: 8 }}>
        <span className="tp-text-sm" data-testid="prop-kind" style={{ background: meta.color, color: "#fff", borderRadius: 4, padding: "1px 8px" }}>{meta.label}</span>
        <Typography.Text className="tp-text-sm" type="secondary">{node.key}</Typography.Text>
      </div>
      <Tabs items={tabs} size="small" tabBarStyle={{ paddingLeft: 12, marginBottom: 0 }} />
    </div>
  );
}

function Labeled(props: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="tp-text-sm" style={{ color: "var(--tp-text-2)", marginBottom: 8 }}>{props.label}</div>
      {props.children}
    </div>
  );
}

function KeyEditor({ node }: { node: StepNode }) {
  const api = useSceneApi();
  const readOnly = useSceneStore((s) => s.readOnly);
  const [draft, setDraft] = useState(node.key);
  useEffect(() => { setDraft(node.key); }, [node.key]);
  return (
    <Input data-testid="prop-key" value={draft} disabled={readOnly} onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        const v = draft.trim();
        if (v && v !== node.key) {
          // key 改动牵动 layout/issue 索引；重复 key 交给预检报 dup_key（红角标即时可见）
          api.getState().patchNode(node.key, (n) => ({ ...n, key: v }));
        }
      }} />
  );
}

function BranchEditor({ node }: { node: StepNode }) {
  const updateConfig = useSceneStore((s) => s.updateConfig);
  const readOnly = useSceneStore((s) => s.readOnly);
  const branches = branchesOf(node);
  const write = (nb: Branch[]) => updateConfig(node.key, { branches: nb });
  return (
    <Space direction="vertical" style={{ width: "100%" }} size={8}>
      {branches.map((b, i) => (
        <div key={i} data-testid={"prop-branch-" + i} style={{
          border: "1px solid var(--tp-border)", borderRadius: 6, padding: 8, display: "flex", gap: 8, alignItems: "center",
        }}>
          <Segmented data-testid={"prop-branch-type-" + i} disabled={readOnly}
            options={[{ value: "cond", label: "条件" }, { value: "else", label: "否则" }]}
            value={b.cond === ELSE_COND ? "else" : "cond"}
            onChange={(v) => {
              const nb = branches.slice();
              nb[i] = { ...nb[i], cond: v === "else" ? ELSE_COND : (nb[i].cond === ELSE_COND ? "" : nb[i].cond) };
              write(nb);
            }} />
          {b.cond !== ELSE_COND && (
            <Input data-testid={"prop-branch-cond-" + i} placeholder="ctx.vars['code'] == '0'" disabled={readOnly}
              value={b.cond ?? ""}
              onChange={(e) => { const nb = branches.slice(); nb[i] = { ...nb[i], cond: e.target.value }; write(nb); }} />
          )}
          <Typography.Text className="tp-text-sm" type="secondary">
            {b.children?.length ?? 0} 步
          </Typography.Text>
          {branches.length > 1 && !readOnly && (
            <Button size="small" danger type="text" icon={<DeleteOutlined />}
              data-testid={"prop-branch-del-" + i}
              onClick={() => write(branches.filter((_, x) => x !== i))} />
          )}
        </div>
      ))}
      {!readOnly && (
      <Button size="small" icon={<PlusOutlined />} data-testid="prop-branch-add"
        onClick={() => write([...branches, { cond: "", children: [] }])}>
        加条件分支
      </Button>
      )}
      {!readOnly && !branches.some((b) => b.cond === ELSE_COND) && (
        <Button size="small" data-testid="prop-branch-else"
          onClick={() => write([...branches, { cond: ELSE_COND, children: [] }])}>
          加否则(else)
        </Button>
      )}
      <Typography.Text className="tp-text-sm" type="secondary">
        分支按顺序求值，「否则」兜底；未命中分支的子步骤在执行期标 skip。
      </Typography.Text>
    </Space>
  );
}

/** 场景 extract 步骤的规则行 = 用例提取器同一份形状（api/req.ts 的 Extractor）。 */
type Rule = ExtractorRow;

function ExtractEditor({ node }: { node: StepNode }) {
  const updateConfig = useSceneStore((s) => s.updateConfig);
  const readOnly = useSceneStore((s) => s.readOnly);
  const rules = (Array.isArray(node.config?.rules) ? node.config.rules : []) as Rule[];
  return (
    <ExtractorListEditor rows={rules} ro={readOnly} prefix="prop-rule"
      onChange={(rs) => updateConfig(node.key, { rules: rs })} />
  );
}

// 断言行形状唯一实现点是 api/req.ts 的 Assertion（后端 shared/assertions.py 的 evaluate
// 吃同一套字典）。这里曾经自己抄过一份行形状 + 一份类型表——同形状的三处手工同步必长歪：
// 上一轮给类型表加「脚本断言」时，本文件的行形状没有 code，用户选了却无处填正文。
type Asrt = SceneAssertion;
// 断言类型表唯一实现点在 api/req.ts 的 ASSERT_TYPES（与后端 schemas.py 的 ASSERTION_TYPES
// 由 assertionTypes.contract.test.ts 钉死同源）。这里曾自己抄过一份五类表——
// 三处手工同步必长歪，现改为 import，重复消灭在源头。

/**
 * 断言行编辑（步骤断言与场景公共断言**共用**这一套，R85：两套会长歪）。
 * 受控组件：items 在外层状态里（步骤=config.assertions，场景=store.commonAssertions）。
 * prefix 给行 testid 加前缀（prop-assert / scene-cassert），两套互不撞。
 * export 给组件测试（PropsPanel.assert.test.tsx）：整板渲染要拖 store/auth/router/定时接口，
 * 断言行这套控件的形状值得单独钉，不借整板的光。
 */
export function AssertionListEditor({ items, onChange, prefix, addLabel, emptyHint, ro = false }: {
  items: Asrt[];
  onChange: (xs: Asrt[]) => void;
  prefix: string;
  addLabel: string;
  emptyHint?: string;
  /** D146：只读透传（步骤断言与场景公共断言共用这一套，门也只写一份）。 */
  ro?: boolean;
}) {
  const write = (xs: Asrt[]) => onChange(xs);
  const setAt = (i: number, p: Partial<Asrt>) => {
    const xs = items.slice();
    xs[i] = { ...xs[i], ...p };
    write(xs);
  };
  // D78 排序：上移/下移改数组顺序；后端 evaluate 按数组顺序求值，顺序即语义（不引拖拽库）
  const move = (i: number, j: number) => {
    if (j < 0 || j >= items.length) return;
    const xs = items.slice();
    const t = xs[i];
    xs[i] = xs[j];
    xs[j] = t;
    write(xs);
  };
  return (
    <Space direction="vertical" style={{ width: "100%" }} size={8}>
      {items.length === 0 && emptyHint && (
        <Typography.Text className="tp-text-sm" type="secondary" data-testid={prefix + "-empty"}>
          {emptyHint}
        </Typography.Text>
      )}
      {items.map((a, i) => (
        <Space key={i} data-testid={prefix + "-" + i} wrap>
          <Select value={a.type} style={{ width: 140 }} options={ASSERT_TYPES} disabled={ro}
            // 切类型 = 换语义：上一类型的载荷键归零，否则旧 code 会跟着 status_code 存进
            // 断言数组，执行人看得见却永不执行（与 RequestEditor 的 D75 同一口径）。
            // enabled 是行级属性不是类型载荷，切类型不动它。
            onChange={(v) => setAt(i, { type: v, path: undefined, expected: undefined, timeout_ms: null, code: null, comparator: undefined })} />
          {a.type === "json_path_equals" && (
            <Select data-testid={prefix + "-comparator-" + i} style={{ width: 110 }}
              value={a.comparator ?? "equals"} disabled={ro} options={ASSERT_COMPARATORS}
              // 选回等于 = 缺省值：写 undefined，pruneNull 后与老数据同形
              onChange={(c) => setAt(i, { comparator: c === "equals" ? undefined : c })} />
          )}
          {(a.type === "json_path_equals" || a.type === "regex" || a.type === "xpath") && (
            <Input data-testid={prefix + "-path-" + i} disabled={ro}
              placeholder={a.type === "xpath" ? "XPath，如 //order/@id"
                : a.type === "regex" ? "JSONPath（可选）" : "$.status"} value={String(a.path ?? "")} style={{ width: 120 }}
              onChange={(e) => setAt(i, { path: e.target.value })} />
          )}
          {a.type === "script" ? (
            // 表里给了「脚本断言」就得给输入框：沙箱读的是 code 正文（shared/assertions.py
            // 的 script 分支），缺它后端回「script 断言缺少 code 正文」——没有输入框的
            // 选项就是让用户选一个永远填不上的类型。
            // R49/D174：升级 CodeEditor（本文件已有懒加载 CodeEditor，script 步骤同款）。
            // testid 落外层 div：CodeEditor 不转发 testid，现有测试经 wrapper 定位不变。
            <div data-testid={prefix + "-code-" + i} style={{ width: "100%" }}>
              <Suspense fallback={editorFallback}>
                <CodeEditor height={160} language="python" readOnly={ro}
                  value={a.code ?? ""} onChange={(v) => setAt(i, { code: v })} />
              </Suspense>
            </div>
          ) : (
            <Input placeholder={a.type === "regex" ? "正则，如 ^tk$" : "预期值"} value={String(a.expected ?? "")} style={{ width: 120 }} disabled={ro}
              onChange={(e) => setAt(i, { expected: e.target.value })} />
          )}
          {(a.type === "response_time_lt" || a.type === "script") && (
            <InputNumber data-testid={prefix + "-timeout-" + i} style={{ width: 120 }} min={1} disabled={ro}
              placeholder="毫秒" value={a.timeout_ms ?? null} addonAfter="ms"
              onChange={(v) => setAt(i, { timeout_ms: v == null ? null : Number(v) })} />
          )}
          {/* D78 启用开关：缺省=启用；关掉的行后端不执行、不产结果行（shared/assertions.py） */}
          <Switch size="small" data-testid={prefix + "-enabled-" + i} checked={a.enabled !== false} disabled={ro}
            checkedChildren="启用" unCheckedChildren="停用" onChange={(v) => setAt(i, { enabled: v })} />
          <Button size="small" type="text" icon={<ArrowUpOutlined />} data-testid={prefix + "-up-" + i}
            aria-label={"上移断言" + i} disabled={i === 0 || ro} onClick={() => move(i, i - 1)} />
          <Button size="small" type="text" icon={<ArrowDownOutlined />} data-testid={prefix + "-down-" + i}
            aria-label={"下移断言" + i} disabled={i === items.length - 1 || ro} onClick={() => move(i, i + 1)} />
          {!ro && (
          <Button size="small" danger type="text" icon={<DeleteOutlined />}
            data-testid={prefix + "-del-" + i}
            onClick={() => write(items.filter((_, x) => x !== i))} />
          )}
        </Space>
      ))}
      {!ro && (
      <Button size="small" icon={<PlusOutlined />} data-testid={prefix + "-add"}
        onClick={() => write([...items, { type: "status_code", expected: 200 }])}>
        {addLabel}
      </Button>
      )}
    </Space>
  );
}

function AssertEditor({ node }: { node: StepNode }) {
  const updateConfig = useSceneStore((s) => s.updateConfig);
  const readOnly = useSceneStore((s) => s.readOnly);
  const items = (Array.isArray(node.config?.assertions) ? node.config.assertions : []) as Asrt[];
  return (
    <Space direction="vertical" style={{ width: "100%" }} size={8}>
      <AssertionListEditor items={items} prefix="prop-assert" addLabel="加断言" ro={readOnly}
        onChange={(xs) => updateConfig(node.key, { assertions: xs })} />
      <Typography.Text className="tp-text-sm" type="secondary">
        脚本断言走沙箱（T5 已开放）；类型表与请求编辑器同源（api/req.ts ASSERT_TYPES）。
      </Typography.Text>
    </Space>
  );
}

function ConfigProblems({ problems }: { problems: string[] }) {
  if (problems.length === 0) return null;
  return (
    <Alert type="warning" showIcon data-testid="prop-data-problems"
      message="保存前检查未通过" description={problems.join("；")} />
  );
}

/** D397 SQL 步骤：数据源只能从当前环境的 databases[] 选（执行期按 id 解析、无明文可见）。
 *  面板不复制后端校验逻辑——形状问题由 dataStepConfig 与 graphOps 同源给出。 */
function SqlRequestEditor({ node, databases, readOnly }: {
  node: StepNode;
  databases: EnvDatabase[];
  readOnly: boolean;
}) {
  const updateConfig = useSceneStore((s) => s.updateConfig);
  const cfg = (node.config ?? {}) as Record<string, unknown>;
  const params = cfg.params && typeof cfg.params === "object" && !Array.isArray(cfg.params)
    ? cfg.params as Record<string, unknown> : {};
  return (
    <Space direction="vertical" style={{ width: "100%" }} size={8}>
      <Labeled label="数据源（来自当前运行环境「数据库配置」）">
        <Select data-testid="prop-sql-datasource" style={{ width: "100%" }} showSearch
          optionFilterProp="label" disabled={readOnly}
          value={typeof cfg.data_source === "string" && cfg.data_source ? cfg.data_source : undefined}
          placeholder={databases.length ? "选择数据源" : "当前环境没有数据库配置：请先在环境面板添加"}
          options={databases.map((d) => ({ value: d.id, label: (d.name || d.id) + "（" + d.type + "）" }))}
          onChange={(v) => updateConfig(node.key, { data_source: v })} />
      </Labeled>
      <Labeled label={"SQL（命名参数 :name；支持 ${变量} 渲染）"}>
        <Input.TextArea data-testid="prop-sql-text" rows={4} disabled={readOnly}
          value={String(cfg.sql ?? "")}
          placeholder="select id, name from orders where id = :id"
          onChange={(e) => updateConfig(node.key, { sql: e.target.value })} />
      </Labeled>
      <Labeled label={"参数（JSON 对象，值支持 ${变量}）"}>
        <JsonBox text={JSON.stringify(params, null, 2)} ro={readOnly}
          onCommit={(obj) => updateConfig(node.key, { params: obj })} />
      </Labeled>
      <Space wrap size={16}>
        <Labeled label="最大返回行">
          <InputNumber data-testid="prop-sql-max-rows" min={1} max={100000} disabled={readOnly}
            value={typeof cfg.max_rows === "number" ? cfg.max_rows as number : SQL_MAX_ROWS_DEFAULT}
            onChange={(v) => updateConfig(node.key, { max_rows: v == null ? SQL_MAX_ROWS_DEFAULT : Number(v) })} />
        </Labeled>
        <Labeled label="执行超时（ms）">
          <InputNumber data-testid="prop-sql-timeout" min={1} max={600000} disabled={readOnly}
            value={typeof cfg.timeout_ms === "number" ? cfg.timeout_ms as number : SQL_TIMEOUT_MS_DEFAULT}
            onChange={(v) => updateConfig(node.key, { timeout_ms: v == null ? SQL_TIMEOUT_MS_DEFAULT : Number(v) })} />
        </Labeled>
        <Labeled label="执行后提交事务">
          <Switch data-testid="prop-sql-commit" checked={cfg.commit !== false} disabled={readOnly}
            onChange={(v) => updateConfig(node.key, { commit: v })} />
        </Labeled>
      </Space>
      <Typography.Text type="secondary" className="tp-text-sm">
        密码来自环境配置（这里不可见也不可填）；执行走参数化 SQL，后端不拼接用户输入。
      </Typography.Text>
      <ConfigProblems problems={sqlConfigProblems(cfg)} />
    </Space>
  );
}

/** W1 自定义请求：config.request 是一段请求描述（method/url/headers/body），与
 *  http_direct 同形，但整段嵌在 request 对象里（后端 h_customize 经 _build_request 装配）。
 *  这里只做「能填能存」的表单；请求形状的形状问题由后端兜底，面板不复制一套校验。 */
function CustomizeRequestEditor({ node, readOnly }: { node: StepNode; readOnly: boolean }) {
  const updateConfig = useSceneStore((s) => s.updateConfig);
  const cfg = (node.config ?? {}) as Record<string, unknown>;
  const req = (cfg.request && typeof cfg.request === "object" && !Array.isArray(cfg.request)
    ? cfg.request : {}) as Record<string, unknown>;
  const patchReq = (patch: Record<string, unknown>) => updateConfig(node.key, { request: { ...req, ...patch } });
  return (
    <Space direction="vertical" style={{ width: "100%" }} size={8}>
      <Labeled label="方法">
        <Select data-testid="prop-customize-method" style={{ width: "100%" }} disabled={readOnly}
          value={String(req.method ?? "GET")} options={METHODS.map((m) => ({ value: m, label: m }))}
          onChange={(v) => patchReq({ method: String(v) })} />
      </Labeled>
      <Labeled label="URL（支持 ${变量} 渲染）">
        <Input data-testid="prop-customize-url" disabled={readOnly} value={String(req.url ?? "")}
          placeholder="https://…" onChange={(e) => patchReq({ url: e.target.value })} />
      </Labeled>
      <Labeled label="请求体（JSON 对象，可选）">
        <JsonBox text={JSON.stringify(req.body ?? {}, null, 2)} ro={readOnly}
          onCommit={(obj) => patchReq({ body: obj })} />
      </Labeled>
      <Typography.Text type="secondary" className="tp-text-sm">
        自定义请求与「HTTP 直连」同为发请求的步骤，但请求描述整段挂在 config.request 下，
        便于在同一容器里再挂子步骤（事务/自定义请求是容器）。
      </Typography.Text>
    </Space>
  );
}

/** D397 TCP 步骤：地址/报文在步骤里，连接选项（复用/NODELAY/关闭）在环境统一配。 */
function TcpRequestEditor({ node, readOnly }: { node: StepNode; readOnly: boolean }) {
  const updateConfig = useSceneStore((s) => s.updateConfig);
  const cfg = (node.config ?? {}) as Record<string, unknown>;
  const readMode = typeof cfg.read_mode === "string" ? cfg.read_mode : "one";
  return (
    <Space direction="vertical" style={{ width: "100%" }} size={8}>
      <Labeled label="Host">
        <Input data-testid="prop-tcp-host" disabled={readOnly} value={String(cfg.host ?? "")}
          placeholder="127.0.0.1 或 ${host}"
          onChange={(e) => updateConfig(node.key, { host: e.target.value })} />
      </Labeled>
      <Space wrap size={16}>
        <Labeled label="端口">
          <InputNumber data-testid="prop-tcp-port" min={1} max={65535} disabled={readOnly}
            value={typeof cfg.port === "number" ? cfg.port as number : null}
            onChange={(v) => updateConfig(node.key, { port: v == null ? null : Number(v) })} />
        </Labeled>
        <Labeled label="编码">
          <Select data-testid="prop-tcp-encoding" style={{ width: 160 }} disabled={readOnly}
            value={typeof cfg.encoding === "string" ? cfg.encoding : "utf-8"}
            options={TCP_ENCODINGS.map((e) => ({ value: e.value, label: e.label }))}
            onChange={(v) => updateConfig(node.key, { encoding: v })} />
        </Labeled>
        <Labeled label="读取方式">
          <Select data-testid="prop-tcp-read-mode" style={{ width: 190 }} disabled={readOnly}
            value={readMode}
            options={TCP_READ_MODES.map((m) => ({ value: m.value, label: m.label }))}
            onChange={(v) => updateConfig(node.key, { read_mode: v })} />
        </Labeled>
        {readMode === "bytes" && (
          <Labeled label="读取字节数">
            <InputNumber data-testid="prop-tcp-read-bytes" min={1} max={10485760} disabled={readOnly}
              value={typeof cfg.read_bytes === "number" ? cfg.read_bytes as number : null}
              onChange={(v) => updateConfig(node.key, { read_bytes: v == null ? null : Number(v) })} />
          </Labeled>
        )}
      </Space>
      <Labeled label={"发送内容（支持 ${变量}）"}>
        <Input.TextArea data-testid="prop-tcp-payload" rows={4} disabled={readOnly}
          value={String(cfg.payload ?? "")}
          placeholder="PING"
          onChange={(e) => updateConfig(node.key, { payload: e.target.value })} />
      </Labeled>
      <Space wrap size={16}>
        <Labeled label="最大读取字节">
          <InputNumber data-testid="prop-tcp-max-bytes" min={1} max={10485760} disabled={readOnly}
            value={typeof cfg.max_bytes === "number" ? cfg.max_bytes as number : TCP_MAX_BYTES_DEFAULT}
            onChange={(v) => updateConfig(node.key, { max_bytes: v == null ? TCP_MAX_BYTES_DEFAULT : Number(v) })} />
        </Labeled>
        <Labeled label="连接超时（ms）">
          <InputNumber data-testid="prop-tcp-connect-timeout" min={1} max={600000} disabled={readOnly}
            value={typeof cfg.connect_timeout_ms === "number" ? cfg.connect_timeout_ms as number : TCP_TIMEOUT_MS_DEFAULT}
            onChange={(v) => updateConfig(node.key, { connect_timeout_ms: v == null ? TCP_TIMEOUT_MS_DEFAULT : Number(v) })} />
        </Labeled>
        <Labeled label="读取超时（ms）">
          <InputNumber data-testid="prop-tcp-read-timeout" min={1} max={600000} disabled={readOnly}
            value={typeof cfg.read_timeout_ms === "number" ? cfg.read_timeout_ms as number : TCP_TIMEOUT_MS_DEFAULT}
            onChange={(v) => updateConfig(node.key, { read_timeout_ms: v == null ? TCP_TIMEOUT_MS_DEFAULT : Number(v) })} />
        </Labeled>
      </Space>
      <Typography.Text type="secondary" className="tp-text-sm">
        连接复用 / TCP_NODELAY / 请求后关闭在环境面板「TCP 配置」统一设置；运行结束统一关闭连接。
      </Typography.Text>
      <ConfigProblems problems={tcpConfigProblems(cfg)} />
    </Space>
  );
}

function JsonBox({ text, onCommit, ro = false }: { text: string; onCommit: (obj: Record<string, unknown>) => void; ro?: boolean }) {
  const [draft, setDraft] = useState(text);
  useEffect(() => { setDraft(text); }, [text]);
  const [bad, setBad] = useState(false);
  return (
    <div>
      <Suspense fallback={editorFallback}>
        <CodeEditor language="json" height={200} value={draft} onChange={setDraft} readOnly={ro} />
      </Suspense>
      {!ro && (
      <Button size="small" style={{ marginTop: 8 }} onClick={() => {
        try { onCommit(JSON.parse(draft) as Record<string, unknown>); setBad(false); }
        catch { setBad(true); }
      }}>应用 JSON</Button>
      )}
      {bad && <Typography.Text className="tp-text-sm" type="danger">JSON 解析失败，先改对再应用</Typography.Text>}
    </div>
  );
}

/** 数组版 JSON 盒：antd 没有数组编辑器，上面的 JsonBox 又固定收对象；Dubbo 的
 *  parameter_types / args 必须是数组，才在这里加这一层薄封装，交互照抄 JsonBox。 */
function JsonArrayBox({ text, onCommit, ro = false }: {
  text: string; onCommit: (xs: unknown[]) => void; ro?: boolean;
}) {
  const [draft, setDraft] = useState(text);
  useEffect(() => { setDraft(text); }, [text]);
  const [bad, setBad] = useState(false);
  return (
    <div>
      <Suspense fallback={editorFallback}>
        <CodeEditor language="json" height={140} value={draft} onChange={setDraft} readOnly={ro} />
      </Suspense>
      {!ro && (
        <Button size="small" style={{ marginTop: 8 }} onClick={() => {
          try {
            const parsed = JSON.parse(draft);
            if (!Array.isArray(parsed)) { setBad(true); return; }
            onCommit(parsed);
            setBad(false);
          } catch { setBad(true); }
        }}>应用 JSON 数组</Button>
      )}
      {bad && <Typography.Text className="tp-text-sm" type="danger">
        必须是合法 JSON 数组（例：["java.lang.String", 42]）
      </Typography.Text>}
    </div>
  );
}

/** D400：WebSocket 步骤配置。字段与后端 WsRequest 逐字一致（receive 是嵌套对象）。 */
function WsRequestEditor({ node, readOnly }: { node: StepNode; readOnly: boolean }) {
  const updateConfig = useSceneStore((s) => s.updateConfig);
  const cfg = (node.config ?? {}) as Record<string, unknown>;
  const receive = (cfg.receive && typeof cfg.receive === "object" && !Array.isArray(cfg.receive)
    ? cfg.receive : {}) as Record<string, unknown>;
  const mode = typeof receive.mode === "string" ? receive.mode : "first";
  const headers = Array.isArray(cfg.headers) ? (cfg.headers as Pair[]) : [];
  const subprotocols = Array.isArray(cfg.subprotocols)
    ? (cfg.subprotocols as unknown[]).map((x) => String(x)) : [];
  const patchReceive = (patch: Record<string, unknown>) =>
    updateConfig(node.key, { receive: { ...receive, ...patch } });
  return (
    <Space direction="vertical" style={{ width: "100%" }} size={8}>
      <Labeled label="地址">
        <Input data-testid="prop-ws-url" disabled={readOnly} value={String(cfg.url ?? "")}
          placeholder="ws://127.0.0.1:9000/ws 或 ${ws_url}"
          onChange={(e) => updateConfig(node.key, { url: e.target.value })} />
      </Labeled>
      <Space wrap size={16}>
        <Labeled label="收帧方式">
          <Select data-testid="prop-ws-receive-mode" style={{ width: 180 }} disabled={readOnly}
            value={mode}
            options={WS_RECEIVE_MODES.map((m) => ({ value: m.value, label: m.label }))}
            onChange={(v) => patchReceive({ mode: v })} />
        </Labeled>
        {mode === "count" && (
          <Labeled label="收帧数">
            <InputNumber data-testid="prop-ws-receive-count" min={1} max={1000} disabled={readOnly}
              value={typeof receive.count === "number" ? receive.count as number : null}
              onChange={(v) => patchReceive({ count: v == null ? null : Number(v) })} />
          </Labeled>
        )}
        <Labeled label="收帧超时（ms）">
          <InputNumber data-testid="prop-ws-receive-timeout" min={1} max={600000} disabled={readOnly}
            value={typeof receive.timeout_ms === "number" ? receive.timeout_ms as number : 5000}
            onChange={(v) => patchReceive({ timeout_ms: v == null ? 5000 : Number(v) })} />
        </Labeled>
        <Labeled label="收完关闭连接">
          <Switch data-testid="prop-ws-close-after" disabled={readOnly}
            checked={cfg.close_after !== false}
            onChange={(v) => updateConfig(node.key, { close_after: v })} />
        </Labeled>
      </Space>
      <Labeled label="发送内容（文本帧，支持 ${变量}）">
        <Input.TextArea data-testid="prop-ws-send" rows={4} disabled={readOnly}
          value={String(cfg.send ?? "")} placeholder="PING"
          onChange={(e) => updateConfig(node.key, { send: e.target.value })} />
      </Labeled>
      <Labeled label={"握手请求头"}>
        <PairTable rows={headers} ro={readOnly} idPrefix="prop-ws-header"
          kPh="头名" vPh="头值" kHint="如 Authorization" vHint="如 Bearer ${token}"
          onChange={(next) => updateConfig(node.key, { headers: next })} />
      </Labeled>
      <Labeled label="子协议（逗号分隔）">
        <Input data-testid="prop-ws-subprotocols" disabled={readOnly}
          value={subprotocols.join(", ")} placeholder="chat, log"
          onChange={(e) => updateConfig(node.key, {
            subprotocols: e.target.value.split(",").map((x) => x.trim()).filter((x) => x !== ""),
          })} />
      </Labeled>
      <Typography.Text type="secondary" className="tp-text-sm">
        证书校验与建连超时在环境面板「WebSocket 配置」统一设置。零帧响应判 error（没有响应就没有
        可断言的东西），对端 close code 写进响应头 x-ws-close-code。
      </Typography.Text>
      <ConfigProblems problems={wsConfigProblems(cfg)} />
    </Space>
  );
}

/** D402：SSH 步骤配置。只填环境连接 id——凭据不在请求里（报告/导出都吃这份 JSON）。 */
function SshRequestEditor({ node, readOnly }: { node: StepNode; readOnly: boolean }) {
  const updateConfig = useSceneStore((s) => s.updateConfig);
  const cfg = (node.config ?? {}) as Record<string, unknown>;
  const pty = (cfg.pty && typeof cfg.pty === "object" && !Array.isArray(cfg.pty)
    ? cfg.pty : {}) as Record<string, unknown>;
  const ptyOn = pty.enabled === true;
  const patchPty = (patch: Record<string, unknown>) =>
    updateConfig(node.key, { pty: { ...pty, ...patch } });
  return (
    <Space direction="vertical" style={{ width: "100%" }} size={8}>
      <Space wrap size={16}>
        <Labeled label="连接（环境里的 id）">
          <Input data-testid="prop-ssh-connection" style={{ width: 180 }} disabled={readOnly}
            value={String(cfg.connection ?? "")} placeholder="prod-web"
            onChange={(e) => updateConfig(node.key, { connection: e.target.value })} />
        </Labeled>
        <Labeled label="命令超时（ms）">
          <InputNumber data-testid="prop-ssh-timeout" min={1} max={600000} disabled={readOnly}
            value={typeof cfg.timeout_ms === "number" ? cfg.timeout_ms as number : 30000}
            onChange={(v) => updateConfig(node.key, { timeout_ms: v == null ? 30000 : Number(v) })} />
        </Labeled>
        <Labeled label="分配 PTY">
          <Switch data-testid="prop-ssh-pty-enabled" disabled={readOnly} checked={ptyOn}
            onChange={(v) => patchPty({ enabled: v })} />
        </Labeled>
      </Space>
      {ptyOn && (
        <Space wrap size={16}>
          <Labeled label="终端类型">
            <Input data-testid="prop-ssh-pty-term" style={{ width: 120 }} disabled={readOnly}
              value={String(pty.term ?? "xterm")}
              onChange={(e) => patchPty({ term: e.target.value })} />
          </Labeled>
          <Labeled label="列数">
            <InputNumber data-testid="prop-ssh-pty-cols" min={1} max={1000} disabled={readOnly}
              value={typeof pty.cols === "number" ? pty.cols as number : 80}
              onChange={(v) => patchPty({ cols: v == null ? 80 : Number(v) })} />
          </Labeled>
          <Labeled label="行数">
            <InputNumber data-testid="prop-ssh-pty-rows" min={1} max={1000} disabled={readOnly}
              value={typeof pty.rows === "number" ? pty.rows as number : 24}
              onChange={(v) => patchPty({ rows: v == null ? 24 : Number(v) })} />
          </Labeled>
        </Space>
      )}
      <Labeled label="命令（支持 ${变量}；stdout 即响应体）">
        <Input.TextArea data-testid="prop-ssh-command" rows={5} disabled={readOnly}
          className="tp-mono" value={String(cfg.command ?? "")} placeholder="uptime"
          onChange={(e) => updateConfig(node.key, { command: e.target.value })} />
      </Labeled>
      <Labeled label="读到该串即停（可选）">
        <Input data-testid="prop-ssh-read-until" disabled={readOnly}
          value={String(cfg.read_until ?? "")} placeholder="Password:"
          onChange={(e) => updateConfig(node.key, { read_until: e.target.value || null })} />
      </Labeled>
      <Typography.Text type="secondary" className="tp-text-sm">
        主机/口令/私钥在环境面板「SSH 连接」里配。远端退出码放响应头 x-ssh-exit-code，
        known_hosts=ignore 时 x-ssh-host-key-verified=false。
      </Typography.Text>
      <ConfigProblems problems={sshConfigProblems(cfg)} />
    </Space>
  );
}

/** D404：MQTT 步骤配置。只填环境连接 id——broker 地址与口令都在环境段。 */
function MqttRequestEditor({ node, readOnly }: { node: StepNode; readOnly: boolean }) {
  const updateConfig = useSceneStore((s) => s.updateConfig);
  const cfg = (node.config ?? {}) as Record<string, unknown>;
  const wait = (cfg.wait && typeof cfg.wait === "object" && !Array.isArray(cfg.wait)
    ? cfg.wait : {}) as Record<string, unknown>;
  const operation = typeof cfg.operation === "string" ? cfg.operation : "publish";
  const patchWait = (patch: Record<string, unknown>) =>
    updateConfig(node.key, { wait: { ...wait, ...patch } });
  return (
    <Space direction="vertical" style={{ width: "100%" }} size={8}>
      <Space wrap size={16}>
        <Labeled label="连接（环境里的 id）">
          <Input data-testid="prop-mqtt-connection" style={{ width: 160 }} disabled={readOnly}
            value={String(cfg.connection ?? "")} placeholder="prod-broker"
            onChange={(e) => updateConfig(node.key, { connection: e.target.value })} />
        </Labeled>
        <Labeled label="操作">
          <Select data-testid="prop-mqtt-operation" style={{ width: 200 }} disabled={readOnly}
            value={operation}
            options={MQTT_OPERATIONS.map((o) => ({ value: o.value, label: o.label }))}
            onChange={(v) => updateConfig(node.key, { operation: v })} />
        </Labeled>
        <Labeled label="QoS">
          <InputNumber data-testid="prop-mqtt-qos" min={0} max={2} disabled={readOnly}
            value={typeof cfg.qos === "number" ? cfg.qos as number : 0}
            onChange={(v) => updateConfig(node.key, { qos: v == null ? 0 : Number(v) })} />
        </Labeled>
        <Labeled label="保留消息">
          <Switch data-testid="prop-mqtt-retain" disabled={readOnly} checked={cfg.retain === true}
            onChange={(v) => updateConfig(node.key, { retain: v })} />
        </Labeled>
      </Space>
      <Labeled label={operation === "publish" ? "主题（发布，不能带通配符）" : "主题（订阅，可用 + / #）"}>
        <Input data-testid="prop-mqtt-topic" disabled={readOnly} value={String(cfg.topic ?? "")}
          placeholder={operation === "publish" ? "sensors/lab/temp" : "sensors/+/temp"}
          onChange={(e) => updateConfig(node.key, { topic: e.target.value })} />
      </Labeled>
      <Space wrap size={16}>
        <Labeled label="载荷编码">
          <Select data-testid="prop-mqtt-payload-encoding" style={{ width: 130 }}
            disabled={readOnly} value={String(cfg.payload_encoding ?? "utf-8")}
            options={[{ value: "utf-8" }, { value: "hex" }, { value: "base64" }]}
            onChange={(v) => updateConfig(node.key, { payload_encoding: v })} />
        </Labeled>
        <Labeled label="等消息超时（ms）">
          <InputNumber data-testid="prop-mqtt-wait-timeout" min={1} max={600000}
            disabled={readOnly}
            value={typeof wait.timeout_ms === "number" ? wait.timeout_ms as number : 5000}
            onChange={(v) => patchWait({ timeout_ms: v == null ? 5000 : Number(v) })} />
        </Labeled>
      </Space>
      <Labeled label="载荷（支持 ${变量}）">
        <Input.TextArea data-testid="prop-mqtt-payload" rows={4} disabled={readOnly}
          className="tp-mono" value={String(cfg.payload ?? "")} placeholder="hello"
          onChange={(e) => updateConfig(node.key, { payload: e.target.value })} />
      </Labeled>
      <Typography.Text type="secondary" className="tp-text-sm">
        地址与口令在环境面板「MQTT 连接」里配。订阅只收一条，零消息判 error（没有响应就没有可断言
        的东西）；消息不会补发——先发后订会丢，除非发布时勾了「保留消息」。
      </Typography.Text>
      <ConfigProblems problems={mqttConfigProblems(cfg)} />
    </Space>
  );
}

/** D405：AMQP 步骤配置。headers 是对象（不是键值对数组），用 JSON 文本编辑。 */
function AmqpRequestEditor({ node, readOnly }: { node: StepNode; readOnly: boolean }) {
  const updateConfig = useSceneStore((s) => s.updateConfig);
  const cfg = (node.config ?? {}) as Record<string, unknown>;
  const declare = (cfg.declare && typeof cfg.declare === "object" && !Array.isArray(cfg.declare)
    ? cfg.declare : {}) as Record<string, unknown>;
  const props = (cfg.properties && typeof cfg.properties === "object"
    && !Array.isArray(cfg.properties) ? cfg.properties : {}) as Record<string, unknown>;
  const wait = (cfg.wait && typeof cfg.wait === "object" && !Array.isArray(cfg.wait)
    ? cfg.wait : {}) as Record<string, unknown>;
  const operation = typeof cfg.operation === "string" ? cfg.operation : "publish";
  const declareOn = declare.enabled === true;
  const patchDeclare = (patch: Record<string, unknown>) =>
    updateConfig(node.key, { declare: { ...declare, ...patch } });
  const patchProps = (patch: Record<string, unknown>) =>
    updateConfig(node.key, { properties: { ...props, ...patch } });
  return (
    <Space direction="vertical" style={{ width: "100%" }} size={8}>
      <Space wrap size={16}>
        <Labeled label="连接（环境里的 id）">
          <Input data-testid="prop-amqp-connection" style={{ width: 160 }} disabled={readOnly}
            value={String(cfg.connection ?? "")} placeholder="mq-prod"
            onChange={(e) => updateConfig(node.key, { connection: e.target.value })} />
        </Labeled>
        <Labeled label="操作">
          <Select data-testid="prop-amqp-operation" style={{ width: 170 }} disabled={readOnly}
            value={operation}
            options={AMQP_OPERATIONS.map((o) => ({ value: o.value, label: o.label }))}
            onChange={(v) => updateConfig(node.key, { operation: v })} />
        </Labeled>
        <Labeled label="声明拓扑">
          <Switch data-testid="prop-amqp-declare-enabled" disabled={readOnly} checked={declareOn}
            onChange={(v) => patchDeclare({ enabled: v })} />
        </Labeled>
      </Space>
      <Space wrap size={16}>
        <Labeled label="交换机（留空 = 默认交换机）">
          <Input data-testid="prop-amqp-exchange" style={{ width: 200 }} disabled={readOnly}
            value={String(cfg.exchange ?? "")} placeholder="orders.ex"
            onChange={(e) => updateConfig(node.key, { exchange: e.target.value })} />
        </Labeled>
        <Labeled label="路由键">
          <Input data-testid="prop-amqp-routing-key" style={{ width: 200 }} disabled={readOnly}
            value={String(cfg.routing_key ?? "")} placeholder="orders.created"
            onChange={(e) => updateConfig(node.key, { routing_key: e.target.value })} />
        </Labeled>
        <Labeled label="队列">
          <Input data-testid="prop-amqp-queue" style={{ width: 180 }} disabled={readOnly}
            value={String(cfg.queue ?? "")} placeholder="orders"
            onChange={(e) => updateConfig(node.key, { queue: e.target.value })} />
        </Labeled>
      </Space>
      {declareOn && (
        <Space wrap size={16}>
          <Labeled label="交换机类型">
            <Select data-testid="prop-amqp-declare-type" style={{ width: 130 }}
              disabled={readOnly} value={String(declare.exchange_type ?? "direct")}
              options={AMQP_EXCHANGE_TYPES.map((t) => ({ value: t }))}
              onChange={(v) => patchDeclare({ exchange_type: v })} />
          </Labeled>
          <Labeled label="队列持久化">
            <Switch data-testid="prop-amqp-queue-durable" disabled={readOnly}
              checked={declare.queue_durable !== false}
              onChange={(v) => patchDeclare({ queue_durable: v })} />
          </Labeled>
          <Labeled label="绑定队列到交换机">
            <Switch data-testid="prop-amqp-declare-bind" disabled={readOnly}
              checked={declare.bind !== false}
              onChange={(v) => patchDeclare({ bind: v })} />
          </Labeled>
        </Space>
      )}
      <Space wrap size={16}>
        <Labeled label="内容类型">
          <Input data-testid="prop-amqp-content-type" style={{ width: 150 }} disabled={readOnly}
            value={String(props.content_type ?? "text/plain")} placeholder="text/plain"
            onChange={(e) => patchProps({ content_type: e.target.value })} />
        </Labeled>
        <Labeled label="关联 id">
          <Input data-testid="prop-amqp-correlation-id" style={{ width: 150 }} disabled={readOnly}
            value={String(props.correlation_id ?? "")} placeholder="req-1"
            onChange={(e) => patchProps({ correlation_id: e.target.value || null })} />
        </Labeled>
        <Labeled label="等消息超时（ms）">
          <InputNumber data-testid="prop-amqp-wait-timeout" min={1} max={600000}
            disabled={readOnly}
            value={typeof wait.timeout_ms === "number" ? wait.timeout_ms as number : 5000}
            onChange={(v) => updateConfig(node.key, {
              wait: { ...wait, timeout_ms: v == null ? 5000 : Number(v) },
            })} />
        </Labeled>
      </Space>
      <Labeled label="消息体（支持 ${变量}，本批只发 UTF-8 文本）">
        <Input.TextArea data-testid="prop-amqp-payload" rows={4} disabled={readOnly}
          className="tp-mono" value={String(cfg.payload ?? "")} placeholder="hello"
          onChange={(e) => updateConfig(node.key, { payload: e.target.value })} />
      </Labeled>
      <Typography.Text type="secondary" className="tp-text-sm">
        地址、vhost 与口令在环境面板「AMQP 连接」里配。默认不动 broker 拓扑——要建交换机/队列
        才打开「声明拓扑」。取不到消息判 error，文案会区分「队列空」与「连不上」。
      </Typography.Text>
      <ConfigProblems problems={amqpConfigProblems(cfg)} />
    </Space>
  );
}

/** D406：Dubbo 步骤配置。registry 是「直连地址 / 环境连接 id」，凭据只进环境段；
 *  parameter_types 与 args 必须一一对应，形状问题交给 dubboConfigProblems 统一报。 */
function DubboRequestEditor({ node, readOnly }: { node: StepNode; readOnly: boolean }) {
  const updateConfig = useSceneStore((s) => s.updateConfig);
  const cfg = (node.config ?? {}) as Record<string, unknown>;
  const att = (cfg.attachments && typeof cfg.attachments === "object"
    && !Array.isArray(cfg.attachments) ? cfg.attachments : {}) as Record<string, unknown>;
  const rows = Object.entries(att).map(([k, v]) => [k, String(v)] as Pair);
  return (
    <Space direction="vertical" style={{ width: "100%" }} size={8}>
      <Labeled label="直连地址 / 环境「Dubbo 连接」的 id">
        <Input data-testid="prop-dubbo-registry" disabled={readOnly}
          value={String(cfg.registry ?? "")} placeholder="dubbo://127.0.0.1:20880 或 prod-dubbo"
          onChange={(e) => updateConfig(node.key, { registry: e.target.value })} />
      </Labeled>
      <Space wrap size={16}>
        <Labeled label="Java 接口全名">
          <Input data-testid="prop-dubbo-interface" style={{ width: 240 }} disabled={readOnly}
            value={String(cfg.interface ?? "")} placeholder="com.example.DemoService"
            onChange={(e) => updateConfig(node.key, { interface: e.target.value })} />
        </Labeled>
        <Labeled label="方法">
          <Input data-testid="prop-dubbo-method" style={{ width: 160 }} disabled={readOnly}
            value={String(cfg.method ?? "")} placeholder="sayHello"
            onChange={(e) => updateConfig(node.key, { method: e.target.value })} />
        </Labeled>
        <Labeled label="分组">
          <Input data-testid="prop-dubbo-group" style={{ width: 120 }} disabled={readOnly}
            value={String(cfg.group ?? "")} placeholder="可留空（随连接）"
            onChange={(e) => updateConfig(node.key, { group: e.target.value })} />
        </Labeled>
        <Labeled label="服务版本">
          <Input data-testid="prop-dubbo-version" style={{ width: 140 }} disabled={readOnly}
            value={String(cfg.service_version ?? "")} placeholder="可留空（随连接）"
            onChange={(e) => updateConfig(node.key, { service_version: e.target.value })} />
        </Labeled>
        <Labeled label="超时（ms）">
          <InputNumber data-testid="prop-dubbo-timeout" min={1} max={600000} disabled={readOnly}
            value={typeof cfg.timeout_ms === "number" ? cfg.timeout_ms as number : 5000}
            onChange={(v) => updateConfig(node.key, { timeout_ms: v == null ? 5000 : Number(v) })} />
        </Labeled>
        <Labeled label="序列化">
          <Select data-testid="prop-dubbo-serialization" style={{ width: 170 }} disabled={readOnly}
            value={String(cfg.serialization ?? "hessian2")}
            options={DUBBO_SERIALIZATIONS.map((s) => ({ value: s.value, label: s.label }))}
            onChange={(v) => updateConfig(node.key, { serialization: v })} />
        </Labeled>
      </Space>
      <Labeled label="参数类型（JSON 数组，Java 类型名；与参数一一对应）">
        <JsonArrayBox text={JSON.stringify(cfg.parameter_types ?? [], null, 2)} ro={readOnly}
          onCommit={(xs) => updateConfig(node.key, { parameter_types: xs })} />
      </Labeled>
      <Labeled label="参数（JSON 数组，支持 ${变量}）">
        <JsonArrayBox text={JSON.stringify(cfg.args ?? [], null, 2)} ro={readOnly}
          onCommit={(xs) => updateConfig(node.key, { args: xs })} />
      </Labeled>
      <Labeled label="附加信息（字符串键值）">
        <PairTable rows={rows} ro={readOnly} idPrefix="prop-dubbo-attachment"
          kPh="键" vPh="值" kHint="如 interface" vHint="如 com.example.DemoService"
          onChange={(next) => updateConfig(node.key, {
            attachments: Object.fromEntries(next.map(([k, v]) => [k, String(v)])),
          })} />
      </Labeled>
      <Typography.Text type="secondary" className="tp-text-sm">
        本批只做直连 + hessian2 泛化调用，不接 zookeeper / nacos。group / version 留空时沿用
        连接上的默认值；业务异常仍是 status 200，类名与消息写进 x-dubbo-exception 响应头。
      </Typography.Text>
      <ConfigProblems problems={dubboConfigProblems(cfg)} />
    </Space>
  );
}
