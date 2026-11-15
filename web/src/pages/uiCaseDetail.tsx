// UI 用例详情页 = 命令列表编辑器（T17，§11.4.12）。
// 路由级懒加载：本页静态引 antd Dropdown/编辑器全套，chunk 不随首屏出货（app.tsx 的既有规矩）。
// 数据流：草稿（steps + 元信息）在本页 state；所有列表变更走 commands.ts 的纯 reducer；
// 保存走 PATCH（steps_set=true）。**调试语义的落地差异（计划 vs 现实，必须说出口）**：
// 蓝图要「跑屏幕那份草稿」（1B §5.5），但后端 UiCaseDebugIn 只有 {project_id, case_id}
// ——没有 ScenarioDebugIn 那样的 graph 入参，调试跑的是库里已保存的序列（backend 文件
// 本窗口不碰）。前端把这个语义如实兑现：调试时若有未保存修改，先保存再跑，
// 并在面板与 toast 写明「本次发起前已代为保存」。绝不静默代存，也不演「跑了没存的东西」。
// 复制/粘贴是**页内命令剪贴板**（§11.4.12 的「剪贴板: [粘贴(2)]」），不是 navigator.clipboard。
// 行「启用勾选」不做：执行核没有 per-command disable 语义（ui_core 不读这类字段），
// 画一个勾了不生效的勾选框就是假控件（§13 纪律 1），差异记录上报。
// 只读成员（无 ui:case:update）：保存/调试/新建/行操作**一个都不渲染**（隐藏不是禁用）。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  Alert, Button, Dropdown, Input, Select, Space, Spin, Tooltip, Typography, message,
} from "antd";
import { DeleteOutlined, DownOutlined, PlusOutlined, RightOutlined } from "@ant-design/icons";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr } from "../api/client";
import EnvSelect from "../api/EnvPanel";
import { uiApi } from "../api/ui";
import CommandParams from "../ui/CommandParams";
import UiDebugPanel from "../ui/UiDebugPanel";
import {
  LABELS, duplicateAt, insertAfter, move, newCommand, nextId, removeAt, summary, updateAt,
  validateCommands, type UiCommand,
} from "../ui/commands";
import type { UiDebugResult } from "../ui/debugRows";

const PRIO_OPTIONS = ["P0", "P1", "P2", "P3"].map((p) => ({ value: p, label: p }));

/** 新建命令时可选的 type（BLOCKED_1C 的 5 种不进可插入清单——插进去就是一条存不了的命令；
 *  已在的老数据坏了由 CommandParams 的 disabled 下拉 + 保存期 422 兜住）。 */
const INSERTABLE = Object.keys(LABELS).filter((t) => !["upload", "download", "switch_frame",
  "switch_window", "dialog_accept"].includes(t));

function Editor({ caseId }: { caseId: string | "new" }) {
  const { project, user } = useAuth();
  const nav = useNavigate();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canUpdate = can(perms, "ui:case:update");
  const canDebug = can(perms, "ui:case:debug");

  const isNew = caseId === "new";
  const [loading, setLoading] = useState(!isNew);
  const [missing, setMissing] = useState(false);
  const [name, setName] = useState("");
  const [priority, setPriority] = useState("P2");
  const [envId, setEnvId] = useState<string | null>(null);
  const [steps, setSteps] = useState<UiCommand[]>([]);
  const [savedJson, setSavedJson] = useState("");
  const [names, setNames] = useState<Record<string, string>>({});
  const [expanded, setExpanded] = useState<number | null>(null);
  const [q, setQ] = useState("");
  const [clipboard, setClipboard] = useState<UiCommand[]>([]);
  const [saveIssues, setSaveIssues] = useState<{ code: string; message: string }[] | null>(null);
  const [saving, setSaving] = useState(false);

  // 调试（同步等结果：UiDebugOut 一把给全，无 SSE）
  const [dbgOpen, setDbgOpen] = useState(false);
  const [dbgRunning, setDbgRunning] = useState(false);
  const [dbgResult, setDbgResult] = useState<UiDebugResult | null>(null);
  const [dbgError, setDbgError] = useState<string | null>(null);
  const [dbgNote, setDbgNote] = useState<string | null>(null);
  const [debugBusy, setDebugBusy] = useState(false);

  const dirty = useMemo(
    () => savedJson !== JSON.stringify({ name, priority, envId, steps }),
    [savedJson, name, priority, envId, steps],
  );
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  useEffect(() => {
    if (isNew) {
      setSavedJson(JSON.stringify({ name: "", priority: "P2", envId: null, steps: [] }));
      return;
    }
    setLoading(true); setMissing(false);
    void (async () => {
      try {
        const c = await uiApi.getCase(pid, caseId);
        setName(c.name); setPriority(c.priority); setEnvId(c.env_id ?? null);
        setSteps((c.steps ?? []) as UiCommand[]);
        setSavedJson(JSON.stringify({ name: c.name, priority: c.priority, envId: c.env_id ?? null,
          steps: c.steps ?? [] }));
      } catch {
        // toast 已在 client 里弹；这里补一个页面级真相，不让内容区空白
        setMissing(true);
      } finally { setLoading(false); }
    })();
  }, [pid, caseId, isNew]);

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

  const filtered = useMemo(() => {
    const kw = q.trim().toLowerCase();
    if (!kw) return steps.map((s, i) => ({ s, i }));
    return steps.map((s, i) => ({ s, i })).filter(({ s }) =>
      (LABELS[s.type] ?? s.type).toLowerCase().includes(kw) || s.type.toLowerCase().includes(kw));
  }, [steps, q]);

  // —— 本地预检（与后端 commands.py 同源规则；保存被 422 拒时界面也能立刻指出问题）——
  const localIssues = useMemo(() => validateCommands(steps), [steps]);

  /** 保存草稿；成功返回真（并处理 new→详情路由切换），失败把 422 details.issues 摆出来。 */
  const persist = useCallback(async (): Promise<boolean> => {
    setSaving(true);
    setSaveIssues(null);
    try {
      if (isNew) {
        if (!name.trim()) { message.warning("用例名必填"); setSaving(false); return false; }
        const c = await uiApi.createCase({
          project_id: pid, name: name.trim(), priority, enabled: true,
          steps: steps as unknown as Record<string, unknown>[], env_id: envId,
          module_id: null, project_public: true,
        });
        setSavedJson(JSON.stringify({ name: name.trim(), priority, envId, steps }));
        message.success("用例已创建");
        nav("/ui/cases/" + c.id, { replace: true });
        return true;
      }
      const c = await uiApi.updateCase(caseId, {
        project_id: pid, name: name.trim(), priority, steps: steps as unknown as Record<string, unknown>[],
        steps_set: true, env_id: envId, env_set: true, module_set: false,
      });
      setSavedJson(JSON.stringify({ name: c.name, priority: c.priority, envId: c.env_id ?? null,
        steps: c.steps ?? [] }));
      message.success("已保存");
      return true;
    } catch (e) {
      if (e instanceof ApiErr && Array.isArray((e.details as { issues?: unknown })?.issues)) {
        setSaveIssues((e.details as { issues: { code: string; message: string }[] }).issues);
      } // 其余错误 client 已 toast；保存失败就是没保存，dirty 保持
      return false;
    } finally { setSaving(false); }
  }, [isNew, pid, name, priority, envId, steps, caseId, nav]);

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

  // —— 行操作（全部走 commands.ts 纯 reducer）——
  const insertCmd = (after: number, type: string) => {
    const cmd = { ...newCommand(type), id: nextId(steps) };
    setSteps((s) => insertAfter(s, after, cmd));
    setExpanded(after + 1);
  };
  const patchRow = (i: number, patch: Partial<UiCommand>) => setSteps((s) => updateAt(s, i, patch));

  function rowMenu(i: number) {
    const items = [
      { key: "insert", label: "在这一行后插入…", children: INSERTABLE.map((t) => ({
        key: "ins-" + t, label: LABELS[t], onClick: () => insertCmd(i, t),
      })) },
      { key: "dup", label: "复制（duplicate）", onClick: () => {
        const [next, copy] = duplicateAt(steps, i);
        setSteps(next);
        if (copy) message.success("已复制为 " + copy.id);
      } },
      { key: "clip", label: "复制到剪贴板", onClick: () => {
        // 页内剪贴板：入板的是快照（后续改动不回写剪贴板）
        setClipboard((c) => [...c, { ...steps[i] }]);
      } },
      { key: "paste", label: clipboard.length ? "粘贴到后面（" + clipboard.length + "）" : "粘贴到后面（剪贴板为空）",
        disabled: clipboard.length === 0,
        onClick: () => pasteAfter(i) },
      { key: "del", label: "删除该行", danger: true, onClick: () => {
        setSteps((s) => removeAt(s, i));
        setExpanded(null);
      } },
    ];
    return { items };
  }

  function pasteAfter(i: number) {
    if (clipboard.length === 0) return;
    setSteps((s) => {
      let list = s.slice();
      // 粘贴件换新 id：id 是历史步骤行的行键（R102），同一用例内不许复用
      clipboard.forEach((c, k) => {
        list = insertAfter(list, i + k, { ...c, id: nextId(list) });
      });
      return list;
    });
  }

  function pasteAtEnd() {
    if (clipboard.length === 0) return;
    pasteAfter(steps.length - 1);
  }

  // —— 原生 HTML5 拖拽（scene/ListMode.tsx 同款；筛选态禁用：过滤后行序不代表真实顺序）——
  const dragFrom = useRef<number | null>(null);
  const dragDisabled = q.trim() !== "";

  if (loading) return <Spin style={{ display: "block", margin: "12vh auto" }} />;
  if (missing) {
    return (
      <Alert type="warning" showIcon data-testid="ui-case-detail-missing"
        message="用例加载失败"
        description="该 UI 用例不存在、已被回收，或没有读取权限——以上皆以刚才的错误提示为准。" />
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", minHeight: "calc(100vh - 120px)" }}>
      <Space wrap size={8} style={{ marginBottom: 10 }} data-testid="ui-case-meta">
        <Input data-testid="case-name" style={{ width: 260 }} maxLength={200} value={name}
          disabled={!canUpdate} placeholder="用例名（项目内唯一）" onChange={(e) => setName(e.target.value)} />
        <Select data-testid="case-priority" style={{ width: 96 }} value={priority}
          disabled={!canUpdate} options={PRIO_OPTIONS} onChange={setPriority} />
        {canUpdate ? (
          <EnvSelect projectId={pid} value={envId} onChange={setEnvId}
            canManage={can(perms, "env:config:update")} canCreate={can(perms, "env:config:create")} />
        ) : (
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>环境只读</Typography.Text>
        )}
        <span style={{ flex: 1 }} />
        {canUpdate && (
          <Button type="primary" data-testid="ui-case-save" loading={saving} onClick={() => void persist()}>
            保存{dirty ? "（有未保存修改）" : ""}
          </Button>
        )}
        {canDebug && (
          <Tooltip title={isNew ? "新建用例需先保存入库，再点调试" : "用真浏览器跑一遍（调试不进报告中心）"}>
            <Button data-testid="ui-case-debug" loading={debugBusy} onClick={() => void debug()}>调试</Button>
          </Tooltip>
        )}
      </Space>

      <div data-testid="cmd-toolbar" style={{ display: "flex", gap: 8, alignItems: "center",
        flexWrap: "wrap", marginBottom: 8 }}>
        {canUpdate && (
          <Select data-testid="cmd-add" style={{ width: 220 }} showSearch optionFilterProp="searchText"
            placeholder="+ 添加命令" value={null}
            options={INSERTABLE.map((t) => ({ value: t, label: LABELS[t], searchText: LABELS[t] + " " + t }))}
            onChange={(t: string) => insertCmd(steps.length - 1, t)}
            suffixIcon={<PlusOutlined />}
          />
        )}
        <Input data-testid="cmd-search" allowClear style={{ width: 200 }} placeholder="按命令名筛选（筛选态禁拖）"
          value={q} onChange={(e) => setQ(e.target.value)} />
        {canUpdate && clipboard.length > 0 && (
          <Space size={4}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>剪贴板:</Typography.Text>
            <Button size="small" data-testid="cmd-paste" onClick={pasteAtEnd}>
              {"粘贴(" + clipboard.length + ")"}
            </Button>
            <Tooltip title="清空页内剪贴板（刷新页面也会清空，它不是系统剪贴板）">
              <Button size="small" type="text" danger icon={<DeleteOutlined />}
                onClick={() => setClipboard([])} />
            </Tooltip>
          </Space>
        )}
        <Typography.Text type="secondary" data-testid="cmd-dirty" style={{ fontSize: 12, marginLeft: "auto" }}>
          {dirty ? "有未保存修改" : "与库一致"}
        </Typography.Text>
      </div>

      {saveIssues && saveIssues.length > 0 && (
        <Alert type="error" showIcon data-testid="case-save-issues" style={{ marginBottom: 8 }}
          message={"保存被拒绝：共 " + saveIssues.length + " 个命令问题（库里没动）"}
          description={
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {saveIssues.map((it, i) => (
                <li key={i} data-testid="case-save-issue">
                  <Typography.Text code>{it.code}</Typography.Text> {it.message}
                </li>
              ))}
            </ul>
          } />
      )}
      {!saveIssues && localIssues.length > 0 && (
        <Alert type="warning" showIcon data-testid="case-local-issues" style={{ marginBottom: 8 }}
          message={"本地预检发现 " + localIssues.length + " 个问题（保存会被拒）"}
          description={
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {localIssues.slice(0, 6).map((it, i) => (
                <li key={i}>第 {it.index >= 0 ? it.index + 1 : "-"} 行 <Typography.Text code>{it.code}</Typography.Text> {it.message}</li>
              ))}
              {localIssues.length > 6 && <li>……共 {localIssues.length} 条</li>}
            </ul>
          } />
      )}

      <div style={{ flex: 1, border: "1px solid #EBEEF0", borderRadius: 6, background: "#fff" }}>
        {steps.length === 0 && (
          <Typography.Text type="secondary" style={{ display: "block", padding: 24 }}>
            还没有命令。{canUpdate ? "点「+ 添加命令」加第一条——空用例保存会被拒（零步全绿是假绿）。"
              : "这条用例还没有命令。"}
          </Typography.Text>
        )}
        {filtered.map(({ s, i }) => {
          const open = expanded === i;
          const rowIssue = localIssues.find((it) => it.index === i);
          return (
            <div key={s.id || "row" + i}>
              <div data-testid="cmd-row" data-id={s.id} data-type={s.type}
                draggable={!dragDisabled && canUpdate}
                onDragStart={(e) => { dragFrom.current = i; e.dataTransfer.effectAllowed = "move"; }}
                onDragOver={(e) => { if (dragFrom.current !== null) e.preventDefault(); }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (dragFrom.current === null || dragFrom.current === i) return;
                  // move 的 toIndex 语义（graphOps.reorder 同法）：先删后插
                  const from = dragFrom.current;
                  setSteps((l) => move(l, from, from < i ? i - 1 : i));
                  dragFrom.current = null;
                }}
                onDragEnd={() => { dragFrom.current = null; }}
                onClick={() => canUpdate && setExpanded(open ? null : i)}
                style={{ display: "flex", gap: 8, alignItems: "center", padding: "4px 10px",
                  borderBottom: "1px solid #F2F4F6", cursor: canUpdate ? "pointer" : "default",
                  background: open ? "#F6FBF9" : undefined,
                  opacity: rowIssue ? 0.85 : 1 }}>
                {canUpdate
                  ? (open ? <DownOutlined style={{ fontSize: 10, color: "#8A949E" }} />
                    : <RightOutlined style={{ fontSize: 10, color: "#8A949E" }} />)
                  : <span style={{ width: 10 }} />}
                <span style={{ width: 28, color: "#8A949E", fontSize: 12, fontVariantNumeric: "tabular-nums" }}>
                  {i + 1}
                </span>
                <Typography.Text style={{ fontSize: 12, width: 84, flexShrink: 0 }}>
                  {LABELS[s.type] ?? s.type}
                </Typography.Text>
                <Typography.Text style={{ fontSize: 12, flex: 1, minWidth: 0 }} ellipsis={{ tooltip: summary(s, names) }}>
                  {summary(s, names)}
                </Typography.Text>
                {rowIssue && (
                  <Tooltip title={rowIssue.message}>
                    <Typography.Text type="danger" style={{ fontSize: 12 }} data-testid="cmd-row-issue">
                      {rowIssue.code}
                    </Typography.Text>
                  </Tooltip>
                )}
                {canUpdate && (
                  <Dropdown menu={rowMenu(i)} trigger={["click"]}>
                    <Button size="small" type="text" data-testid={"cmd-more-" + i}
                      onClick={(e) => e.stopPropagation()}>···</Button>
                  </Dropdown>
                )}
              </div>
              {open && canUpdate && (
                <div style={{ padding: "8px 12px 12px 36px", borderBottom: "1px solid #F2F4F6", background: "#FAFCFB" }}>
                  <CommandParams cmd={s} testIdPrefix={"cmdp-" + i}
                    onChange={(next) => patchRow(i, next)}
                    onElementNames={(n, id) => setNames((m) => ({ ...m, [id]: n }))} />
                </div>
              )}
            </div>
          );
        })}
        {canUpdate && filtered.length > 0 && (
          <Button type="dashed" block icon={<PlusOutlined />} data-testid="cmd-add-end"
            style={{ margin: 6, width: "calc(100% - 12px)" }}
            onClick={() => insertCmd(steps.length - 1, "open")}>
            在末尾添加命令
          </Button>
        )}
      </div>

      {dbgOpen && (
        <UiDebugPanel projectId={pid} result={dbgResult} running={dbgRunning}
          error={dbgError} note={dbgNote} onClose={() => setDbgOpen(false)} />
      )}
    </div>
  );
}

export default function UiCaseDetailPage() {
  const { project } = useAuth();
  const { id } = useParams();
  return (
    <div data-testid="page-ui-case-detail">
      <PageHead title="UI 用例详情" />
      <ProjectGate>{project ? <Editor caseId={id ?? "new"} /> : null}</ProjectGate>
    </div>
  );
}
