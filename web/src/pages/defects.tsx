// 缺陷管理列表（D191，补 MeterSphere 测试跟踪主链路里我们一直缺的那一格）。
//
// 后端契约：app/modules/defect/services.py（24 个 @service）+ D190 对账文档。
// 口径三条，写错就是假门：
// ① 写入口按权限**隐藏不是禁用**（settings.spec 钉的手感）：无 create 不渲染「新建缺陷」，
//    无 delete 不渲染删除/回收站彻底删除，无 update 不渲染恢复与关注。
// ② 回收站是同一张列表的 recycled 谓词（后端把 MS 的 /bug/page 与 /bug/trash/page 折叠成
//    一个 defect_list），删除人/删除时间两列只在回收站视图渲染——正常行标「删除人」就是说谎。
// ③ ID 列是项目内人读编号 `num`（D192 起由 project_num_next 取号，非 id 前缀）；
//    状态词表与转移边以项目状态图为准（D267），拉不到图才退回内置五态。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { registerCommandActions } from "../shared/commandActions";
import { Alert, Button, Checkbox, Dropdown, Input, Popover, Select, Space, Tag, Tooltip, Typography, message, Modal } from "antd";
import ReactMarkdown from "react-markdown";
import {
  CopyOutlined, DeleteOutlined, EditOutlined, MoreOutlined, PlusOutlined, ReloadOutlined, StarOutlined,
  UndoOutlined,
} from "../ui/icons";
import { tpv } from "../theme";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import DrawerShell from "../ui/DrawerShell";
import AdminTable from "../ui/AdminTable";
import CellMain from "../ui/CellMain";
import RowActions from "../ui/RowActions";
import type { RowOperatorItem } from "../ui/RowActions";
import RowDetailDrawer from "../ui/RowDetailDrawer";
import SelectScopeTitle from "../ui/SelectScopeTitle";
import { SELECT_COL_WIDTH_SCOPE } from "../ui/useRowSelect";
import { MAX_SELECT_ALL, fetchAllIds } from "../shared/selectAll";
import ListPanel from "../ui/ListPanel";
import EditorField from "../ui/EditorField";
import StateView from "../ui/StateView";
import EmptyState from "../ui/EmptyState";
import type { BatchMenuSpec } from "../ui/batchMenu";
import { useNarrowColumns } from "../shared/useNarrowColumns";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr, get } from "../api/client";
import { downloadBlob } from "../api/ImportWizard";
import { toneOfTagColor, default as StatusDot } from "../ui/StatusDot";
import { defectApi, defectFlowApi, flowAllowed, flowLabel, isDefectFlow, nextCopyTitle, severityMeta, statusMeta,
  DEFECT_STATUSES, SEVERITY_OPTIONS,
  type DefectFlow, type DefectLink, type DefectRow,
  type DefectPlatformOut } from "../api/defect";
import { projectMetaApi, type TemplateDetail, type TemplateField, type TemplateItem } from "../api/projectMeta";
import CustomFieldForm from "../ui/CustomFields";
import { fmtTime } from "../shared/timefmt";
import { ListPager } from "../shared/listPagination";
import { useServerList } from "../shared/useServerList";
import { ListToolbar, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import type { Option } from "../shared/listToolbar/ListToolbar";
import { applyColumnPrefs, emptyFilter, isFilterEmpty } from "../shared/listFilters";
import type { ColumnChoice, FilterDoc } from "../shared/listFilters";
import ModalShell from "../ui/ModalShell";
// D682 ③：报告页「提缺陷」带过来的现场草稿（键与读取三态住在 shared/defectDraft.ts）。
import { clearDefectDraft, readDefectDraft, reportHashUrl,
  type DefectDraft, type DefectDraftRead } from "../shared/defectDraft";

type MemberRow = { user_id: string; account: string | null; name: string | null };
const PRIO_COLOR: Record<string, string> = { P0: "red", P1: "volcano", P2: "blue", P3: "default" };
// 默认词表兜底（D267）：拿到项目状态图后由组件内 statusOptions 覆盖；
// 拉图失败也不许把下拉变成空的——退回内置五态，写路径仍由后端把关。
const DEFAULT_STATUS_OPTIONS = DEFECT_STATUSES.map((v) => ({ value: v, label: statusMeta(v).label }));

// D216：列设置面板要露的列（key 与 columns 的 key 逐字一致）。回收站视图独有的
// 「删除人/删除时间」不在清单里——它们在正常视图不存在，跟着视图走比跟着偏好走更诚实。
// D712：列名/列序对位 MeterSphere 缺陷列表 14 列（docs/ms-3.2.9-live-evidence/AUDIT-DOM.md:63：
// 缺陷ID / 缺陷标题 / 缺陷平台 / 创建人 / 缺陷来源 / 缺陷描述 / 用例数 / 创建时间 / 更新时间 /
// 严重程度 / 处理人 / 状态 / 操作，外加全选列）。MS 14 列之外的 TP 扩展列（优先级 / 平台状态 /
// 标签 / 自定义字段 / 评论 / 关注 / 更新人）保留能力、排清单尾部并默认收起。
const DEFECT_COL_CHOICES: ColumnChoice[] = [
  // R2 D832：线上 MS 缺陷列表默认 13 数据列（缺陷ID / 缺陷标题 / 缺陷平台 / 创建人 /
  // 缺陷来源 / 缺陷描述 / 用例数 / 创建时间 / 更新时间 / 严重程度 / 处理人 / 状态 / 操作），
  // 加勾选 = 14 格，与本站「首屏可见列（含勾选列与操作列）≤ 8」硬门（AGENTS.md §6）冲突。
  // 取 MS 的列集与相对列序，按本站硬门：首屏 = 缺陷ID / 缺陷标题 / 创建人 / 严重程度 /
  // 处理人 / 状态 6 数据列 + 勾选 + 操作 = 8 格（1440 实测）。相对 D712 的默认集只换了两格：
  // 「创建人」进默认（MS 默认可见）、「优先级」（TP 扩展、MS 没有）退回默认收起；
  // 其余收起列（缺陷平台/缺陷来源/缺陷描述/用例数/创建时间/更新时间等）仍在列设置里可勾回。
  { key: "num", label: "缺陷ID" },
  { key: "title", label: "缺陷标题" },
  { key: "platform", label: "缺陷平台", defaultHidden: true },
  { key: "creator", label: "创建人" },
  { key: "source", label: "缺陷来源", defaultHidden: true },
  { key: "desc", label: "缺陷描述", defaultHidden: true },
  { key: "links", label: "用例数", defaultHidden: true },
  { key: "created", label: "创建时间", defaultHidden: true },
  { key: "updat", label: "更新时间", defaultHidden: true },
  { key: "severity", label: "严重程度" },
  { key: "handle", label: "处理人" },
  { key: "status", label: "状态" },
  // 以下为 MS IssueList 之外 TP 已有的扩展列（D712：保留能力，排后 + 默认收起）。
  { key: "priority", label: "优先级", defaultHidden: true },
  { key: "platform_status", label: "平台状态", defaultHidden: true },
  { key: "tags", label: "标签", defaultHidden: true },
  { key: "custom", label: "自定义字段", defaultHidden: true },
  { key: "comments", label: "评论", defaultHidden: true },
  { key: "follow", label: "关注", defaultHidden: true },
  { key: "updby", label: "更新人", defaultHidden: true },
];

/** D1074：缺陷描述列按 MS IssueDescriptionTableItem —— 行内「预览」链接，hover 出 500 宽只读 Markdown 浮层。 */
function DefectDescPreview({ text }: { text: string }) {
  return (
    <Popover placement="right" trigger="hover" overlayClassName="defect-desc-popover"
      content={(
        <div className="tp-md tp-text-sm" data-testid="defect-row-desc-popover"
          style={{ width: 500, maxWidth: "60vw" }}>
          <ReactMarkdown>{text}</ReactMarkdown>
        </div>
      )}>
      <Typography.Link className="tp-text-sm" data-testid="defect-row-desc-preview">预览</Typography.Link>
    </Popover>
  );
}

function DefectFormDrawer({ open, editing, copyFrom, draftRead, projectId, members, flow,
  statusOptions, onClose, onSaved, onCopied, onDraftUsed }: {
  open: boolean;
  editing: DefectRow | null;
  /** F-9「复制」：按这条缺陷的字段建**新**缺陷。与 editing 互斥，见 copyTitle。 */
  copyFrom: DefectRow | null;
  /** D682 ③：报告页「提缺陷」带过来的现场草稿（三态照 shared/defectDraft.ts 的读取结果原样
   *  传下来 —— 「没带草稿」与「带坏了」要说的话不同，压成一个 null 就把第二种情况咽掉了）。
   *  **只在 mode === "create" 生效**：编辑/复制态拿它回填等于改掉原单或抄错内容。 */
  draftRead: DefectDraftRead;
  projectId: string;
  members: MemberRow[];
  flow: DefectFlow | null;
  statusOptions: { value: string; label: string }[];
  onClose: () => void;
  onSaved: () => void;
  /** 复制态保存成功：把新建出来的行交回列表去带关联（普通新建不走这里）。 */
  onCopied: (created: DefectRow) => void;
  /** D682 ③：**建单成功且这次带了现场**才调（清 sessionStorage 里那份草稿 + 列表的 state）。
   *  为什么不在抽屉 unmount 时清、也不在关闭时清：保存失败（重名、指针 404、必填没填）时
   *  那份现场是人唯一的副本，清了就等于「按了一下保存，现场没了」；
   *  而取消时不清是留给「关掉再点新建接着写」的人 —— 键跟标签页同生共死，不赖着不走。 */
  onDraftUsed: () => void;
}) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState("P2");
  // D280：来源（自由文本，空串 = 未填）与严重程度（null = 未评估）
  const [source, setSource] = useState("");
  const [severity, setSeverity] = useState<string | null>(null);
  // D289：MS v2 新建表单就带状态下拉；编辑时只给状态图允许的去向（同态放行）。
  const [status, setStatus] = useState("new");
  const [handle, setHandle] = useState<string | null>(null);
  const [tags, setTags] = useState<string[]>([]);
  const [templates, setTemplates] = useState<TemplateItem[]>([]);
  const [templateId, setTemplateId] = useState("");
  const [tpl, setTpl] = useState<TemplateDetail | null>(null);
  const [custom, setCustom] = useState<Record<string, unknown>>({});
  const [tplLoading, setTplLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const flowStart = flow?.start_key ?? "new";
  // F-9 三态的唯一判据。`editing` 这个 prop 同时承担「是哪一条」与「是不是编辑」，
  // 所以复制态**绝不**把源缺陷塞进 editing —— 那会让 submit() 走 update 分支，
  // 把原缺陷就地改掉（这条任务唯一不可逆的错法）。mode 是显式的第三个值，
  // 不给「editing 有值 + 另加 flag」那种隐式组合留活口。
  const mode: "create" | "edit" | "copy" = editing ? "edit" : copyFrom ? "copy" : "create";
  // 回填的唯一数据源：编辑取本体，复制取源，新建没有。写成三元而不是两个分支，
  // 是为了让下面的 effect 依赖数组能诚实列 `prefill`（漏一个字段就是漏抄一项）。
  // 变量名不叫 source：它会被下面那个「缺陷来源」的 source state 撞掉。
  const prefill = mode === "edit" ? editing : copyFrom;
  // D682 ③：现场草稿只在「新建」这一支生效（见 prop 注释）。取出来放一处，
  // 让回填 effect、正文提示与 submit 三处读的是同一个值 —— 三处各判一次 kind
  // 就是三次漏一处的机会，而漏的那次表现是「提示说来自执行现场，POST 里却没有指针」。
  const draft: DefectDraft | null = mode === "create" && draftRead.kind === "ok"
    ? draftRead.draft : null;

  // 复制态的标题：后缀与截断规则住在 api/defect.ts 的 nextCopyTitle（那里有它的口径注释）。
  // 库里 `Defect.title = String(255)`（backend/app/modules/defect/models.py:128）、
  // 入参 `Field(min_length=1, max_length=255)`（schemas.py:83）、输入框 maxLength=255 同口径。
  const copyTitle = copyFrom ? nextCopyTitle(copyFrom.title) : "";

  const loadTemplate = useCallback(async (id: string, base: Record<string, unknown>): Promise<void> => {
    if (!id) { setTpl(null); return; }
    setTplLoading(true);
    try {
      const d = await projectMetaApi.template(projectId, id);
      setTpl(d);
      const next: Record<string, unknown> = { ...base };
      for (const f of d.fields) {
        if (next[f.field_id] === undefined && f.default_value !== null && f.default_value !== undefined) {
          next[f.field_id] = f.default_value;
        }
      }
      setCustom(next);
    } catch {
      setTpl(null);
    } finally { setTplLoading(false); }
  }, [projectId]);

  useEffect(() => {
    if (!open) return;
    // F-9：复制态与新建态走同一支「非编辑」逻辑，只有初值不同 —— 抄哪儿、哪儿留空。
    // 抄：标题（加后缀）、描述、优先级、严重程度、来源、标签、模板与自定义字段。
    // 留空：处理人（复制出来是要有人接着办的，不是把锅原样搬一份）；
    // 重置：状态回状态图起始态（同上——一份新的待办，不是一条已办完的历史）。
    // 评论 / 附件 / 流转记录 / 关注人在库里本来就没有可复制的入口，这里也不去凑。
    setTitle(mode === "copy" ? copyTitle : (draft?.title ?? prefill?.title ?? ""));
    setDescription(draft?.description ?? prefill?.description ?? "");
    setPriority(prefill?.priority ?? "P2");
    setSource(prefill?.source ?? "");
    setSeverity(prefill?.severity ?? null);
    setStatus(mode === "copy" ? flowStart : prefill?.status ?? flowStart);
    setHandle(mode === "copy" ? null : prefill?.handle_user_id ?? null);
    setTags(prefill?.tags ?? []);
    setErr(null);
    setTemplates([]);
    setTpl(null);
    setCustom({});
    void (async () => {
      try {
        const r = await projectMetaApi.templates(projectId, "bug");
        setTemplates(r.items);
        const chosen = prefill?.template_id
          ?? r.items.find((t) => t.is_default)?.id
          ?? r.items[0]?.id
          ?? "";
        setTemplateId(chosen);
        await loadTemplate(chosen, prefill?.custom_fields ?? {});
      } catch (e) {
        setErr(e instanceof ApiErr ? e.message : "模板加载失败");
      }
    })();
    // mode/copyTitle 随 copyFrom 变，显式列出来：漏了会让第二次复制沿用上一次打开的标题。
    // draft 同理：它是「这一次打开抽屉带的是哪份现场」的判据，漏了会沿用上一次带来的草稿
    // （从两份不同报告各点一次提缺陷，第二次弹出第一份的正文 —— 那比没带草稿更糟）。
  }, [open, prefill, mode, copyTitle, draft, projectId, loadTemplate, flowStart]);

  // 编辑时只列「当前态 + 允许的去向」：状态图的非法边不给点，免得选完吃 409。
  // 复制态**不看源缺陷的状态边**——它落的是起始态，那是新建而不是流转。
  const allowedKeys = mode === "edit" ? flowAllowed(flow, editing!.status) : null;
  const statusChoices = allowedKeys
    ? statusOptions.filter((o) => allowedKeys.includes(o.value))
    : statusOptions;

  async function submit(): Promise<void> {
    if (!title.trim()) { message.warning("缺陷标题必填"); return; }
    if (!templateId) { message.warning("还没有可用模板（刷新项目设置）"); return; }
    if (!status) { message.warning("缺陷状态必填"); return; }
    setBusy(true);
    setErr(null);
    try {
      if (mode === "edit") {
        await defectApi.update(editing!.id, {
          project_id: projectId, title: title.trim(), description,
          description_set: true, priority, status,
          handle_user_id: handle, handle_user_set: true, tags,
          // D280：两个可清空位都带哨兵——清空来源/把严重程度退回未评估必须发得出去
          source: source.trim() || null, source_set: true,
          severity, severity_set: true,
          template_id: templateId, custom_fields: custom,
        });
        message.success("已保存");
        onSaved();
      } else {
        // 新建与复制共用这一支：走的都是 POST /defects，差别只在初值从哪儿来。
        // 复制态**不许**走上面的 update —— 那等于把原缺陷改掉。
        const created = await defectApi.create({
          project_id: projectId, title: title.trim(), description, priority, status,
          source: source.trim() || null, severity,
          handle_user_id: handle, tags, template_id: templateId, custom_fields: custom,
          // D682 ③：现场指针。三列**一起给或一起不给**（后端 services.py:395-405 把
          // step_key 与 row_no 当一个原子引用校验：只给 step_key 是 422 invalid_pointer，
          // 给了 step_key 却没 run 也是 422），所以这里读的是同一个 `draft` 而不是散着判。
          ...(draft ? {
            source_run_id: draft.source_run_id,
            source_step_key: draft.source_step_key,
            source_row_no: draft.source_row_no,
          } : {}),
        });
        if (mode === "copy") {
          // 文案交给 onCopied（列表那边）统一写：它才知道关联带没带过来，
          // 这里先弹一句「缺陷已创建」只会变成两条 toast，其中一条还说漏了事实。
          onCopied(created);
        } else {
          message.success("缺陷已创建");
          // 单子建成了、指针也写进去了（后端写入时校验过，能返回就是落地了）——
          // 这一刻才是「草稿用完了」，见 onDraftUsed 的注释。
          if (draft) onDraftUsed();
          onSaved();
        }
      }
      onClose();
    } catch (e) {
      if (e instanceof ApiErr) setErr(e.message);
    } finally { setBusy(false); }
  }

  return (
    <DrawerShell open={open} onClose={onClose} destroyOnHidden
      className="tp-record-drawer"
      // 复制态要说「复制缺陷：<源标题>」而不是「新建缺陷」：人得知道自己在建新的、
      // 以及内容是从哪一条抄来的。说成「编辑缺陷：…」会让人以为改的是原单。
      title={mode === "edit" ? "编辑缺陷：" + editing!.title
        : mode === "copy" ? "复制缺陷：" + copyFrom!.title : "创建缺陷"}
      styles={{ body: { padding: 0, overflow: "hidden" } }}
      footer={
        <div className="tp-record-editor__footer">
          <Button onClick={onClose}>取消</Button>
          <Button type="primary" loading={busy} data-testid="defect-save" onClick={() => void submit()}>
            保存
          </Button>
        </div>
      }>
      <div className="tp-record-editor tp-record-editor--side-right">
        <main className="tp-record-editor__main">
          <section className="tp-record-editor__pane tp-record-editor__pane--fill">
            <header className="tp-record-editor__pane-head">
              <div className="tp-record-editor__pane-title">缺陷内容</div>
              <span className="tp-record-editor__pane-sub">复现步骤、期望 / 实际结果</span>
            </header>
            <div className="tp-case-form">
              <EditorField label="标题" required>
                <Input data-testid="defect-field-title" maxLength={255} value={title} autoFocus
                  placeholder="如「登录后偶发 500」" onChange={(e) => setTitle(e.target.value)} />
              </EditorField>
              {draft && (
                // D682 ③：说清「这两栏不是你写的」。预填不解释，人要么以为表单自己动了、
                // 要么整段删掉重敲（现场就白带了）；这句是给预填内容签的名。
                // 放在标题与正文之间而不是抽屉标题里：抽屉标题已有「新建缺陷」这个
                // 更重要的事实，别把两件事挤成一句。
                // href={"#/…"} 是全站站内链写法（CaseList.tsx:1079 同形）：不 import 路由器
                // 之外的东西也能跳，且 navTargets 契约量得到 /reports/:id。
                <Alert type="info" showIcon data-testid="defect-draft-note"
                  message={
                    <span>现场草稿已填入
                      <Typography.Link style={{ marginLeft: 8 }}
                        href={"#" + reportHashUrl(draft.source_run_id)}>打开现场报告</Typography.Link>
                    </span>
                  }
                  description={"标题与内容按那一步（" + draft.source_step_key
                    + "）的失败现场预填，可以照常改；保存后这条缺陷会记住它来自这次执行。"} />
              )}
              {mode === "create" && draftRead.kind === "corrupt" && (
                // 「没带草稿」与「带坏了」是两句不同的话（口径同三态空态：三态不混用）。
                // 只说「表单是空的」会让人以为是自己的按钮点错了，而真实原因是暂存内容坏了。
                <Alert type="warning" showIcon data-testid="defect-draft-corrupt"
                  message="带来的执行现场草稿读不出来"
                  description="表单已按空白新建打开；要再试一次请回到执行报告页重新点「提缺陷」。" />
              )}
              <div className="tp-field tp-field--grow">
                <div className="tp-field-label">
                  <span>缺陷内容（Markdown）</span>
                  <span className="tp-field-hint-inline">用空行分段；代码块用 ```</span>
                </div>
                <Input.TextArea className="tp-defect-content" data-testid="defect-field-description"
                  value={description} placeholder={"## 复现步骤\n1. ...\n\n## 期望结果\n...\n\n## 实际结果\n..."}
                  onChange={(e) => setDescription(e.target.value)} />
              </div>
              {err && <Alert type="error" showIcon data-testid="defect-save-error" message={err} />}
            </div>
          </section>
        </main>
        <aside className="tp-record-editor__side" data-testid="defect-form-side">
          <div className="tp-record-editor__side-head">
            <div className="tp-record-editor__pane-title">缺陷属性</div>
            <div className="tp-record-editor__pane-sub">状态、严重程度与处理人</div>
          </div>
          <div className="tp-record-editor__side-body">
            <EditorField label="模板" hint="编辑时不可换模板（字段定义会变）">
              <Select data-testid="defect-field-template" style={{ width: "100%" }} value={templateId || undefined}
                loading={tplLoading} disabled={mode === "edit"}
                placeholder="选择模板"
                onChange={(v) => { setTemplateId(String(v)); void loadTemplate(String(v), {}); }}
                options={templates.map((t) => ({ value: t.id, label: t.name + (t.is_default ? "（默认）" : "") }))} />
            </EditorField>
            <EditorField label="严重程度" hint="可留空 = 未评估（不伪造 P0）">
              <Select data-testid="defect-field-severity" style={{ width: "100%" }} allowClear
                value={severity ?? undefined} placeholder="未评估"
                onChange={(v) => setSeverity(v ?? null)} options={SEVERITY_OPTIONS} />
            </EditorField>
            <EditorField label="处理人">
              <Select data-testid="defect-field-handle" allowClear style={{ width: "100%" }}
                value={handle ?? undefined} placeholder="未指派" onChange={(v) => setHandle(v ?? null)}
                options={members.map((m) => ({ value: m.user_id, label: m.name ?? m.account ?? m.user_id }))} />
            </EditorField>
            <EditorField label="状态" required hint={mode === "edit"
              ? "只列当前状态与状态图允许的去向" : "默认落项目状态图的起始态"}>
              <Select data-testid="defect-field-status" style={{ width: "100%" }}
                value={status || undefined} onChange={setStatus} options={statusChoices} />
            </EditorField>
            <EditorField label="优先级">
              <Select data-testid="defect-field-priority" value={priority} style={{ width: "100%" }}
                onChange={setPriority}
                options={["P0", "P1", "P2", "P3"].map((v) => ({ value: v, label: v }))} />
            </EditorField>
            <EditorField label="缺陷来源">
              <Input data-testid="defect-field-source" maxLength={64}
                value={source} placeholder="如「客户反馈」" onChange={(e) => setSource(e.target.value)} />
            </EditorField>
            <EditorField label="标签">
              <Select data-testid="defect-field-tags" mode="tags" style={{ width: "100%" }}
                value={tags} onChange={setTags} maxCount={20} tokenSeparators={[",", "，"]}
                placeholder="回车创建标签，最多 20 个" />
            </EditorField>
            <EditorField label="自定义字段">
              {tpl ? (
                <CustomFieldForm fields={tpl.fields} values={custom} onChange={setCustom}
                  members={members} disabled={tplLoading} />
              ) : (
                <Typography.Text type="secondary" className="tp-text-sm">
                  {tplLoading ? "模板字段加载中…" : "请选择模板"}
                </Typography.Text>
              )}
            </EditorField>
          </div>
          <div className="tp-record-editor__side-foot">
            关联用例 / 附件 / 评论在缺陷详情页维护；这里只改缺陷本体。
          </div>
        </aside>
      </div>
    </DrawerShell>
  );
}

function DefectsList() {
  const { project, user } = useAuth();
  const nav = useNavigate();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canCreate = can(perms, "defect:defect:create");
  const canUpdate = can(perms, "defect:defect:update");
  const canDelete = can(perms, "defect:defect:delete");
  // F-9：「复制」这件事要两枚位才做得完整——建单要 create，带关联要 link:update
  // （`backend/app/modules/defect/services.py:930` 的 defect_link_add 认的是后者）。
  // create **不蕴含** link:update，所以这是独立一枚，缺它时复制照常、只是不带关联。
  const canLink = can(perms, "defect:link:update");

  const [members, setMembers] = useState<MemberRow[]>([]);
  const [fieldMeta, setFieldMeta] = useState<Record<string, TemplateField>>({});
  const [inRecycled, setInRecycled] = useState(false);
  // 0135：首页卡片下钻参数（?status= / ?unclosed=1 / ?platform= / ?platform_status= / ?created_by=）。
  // 只在首次挂载读一次（与 defectDraft 的「认一次」同款）；后续筛选用本地 state。
  const [sp, setSp] = useSearchParams();
  // 缺口⑧：第三方平台同步弹窗（平台目录 + 配置表单 + 同步触发）。一期 stub：
  // 同步按钮点了会调后端，后端 stub 返回 synced=0 —— 弹窗里要说实话（「一期为占位」）。
  const [platformOpen, setPlatformOpen] = useState(false);
  const [platforms, setPlatforms] = useState<DefectPlatformOut[]>([]);
  const [platformBusy, setPlatformBusy] = useState(false);
  const [platformErr, setPlatformErr] = useState<string | null>(null);
  const [platformSel, setPlatformSel] = useState("jira");
  const [platformUrl, setPlatformUrl] = useState("");
  const [platformToken, setPlatformToken] = useState("");
  const [platformKey, setPlatformKey] = useState("");
  const [platformSince, setPlatformSince] = useState("");
  const [platformResult, setPlatformResult] = useState<{
    platform: string; synced: number; stub: boolean;
    scanned?: number; created?: number; updated?: number; skipped?: number;
  } | null>(null);
  // 0126：导入模式（create 原口径重新取号 / update 按编号覆盖更新）
  const importModeRef = useRef<"create" | "update">("create");
  // 0126：导出字段选择弹窗
  const [exportFieldsOpen, setExportFieldsOpen] = useState(false);
  const [exportCols, setExportCols] = useState<{ key: string; label: string }[]>([]);
  const [exportColKeys, setExportColKeys] = useState<string[]>([]);
  const [exportColsLoading, setExportColsLoading] = useState(false);
  const [exportColsErr, setExportColsErr] = useState<string | null>(null);
  // 0126：平台/平台状态筛选（对齐 MS 缺陷列表筛选）；0135 初始值可来自下钻 query 参数
  const [platformFilter, setPlatformFilter] = useState<string | undefined>(
    () => sp.get("platform") ?? undefined);
  const [platformStatusFilter, setPlatformStatusFilter] = useState(
    () => sp.get("platform_status") ?? "");
  const [creatorFilter, setCreatorFilter] = useState<string | undefined>(
    () => sp.get("created_by") ?? undefined);
  const [unclosedFilter, setUnclosedFilter] = useState<boolean>(
    () => sp.get("unclosed") === "1" || sp.get("unclosed") === "true");
  /** B7：批量回收 8 秒撤销（真实 batch-restore）。 */
  async function undoBatchDelete(ids: string[]): Promise<void> {
    try {
      await defectApi.batchRestore(pid, ids);
      message.success("已撤销回收");
      await reload();
    } catch { /* client 已 toast */ }
  }

  useEffect(() => registerCommandActions([
    ...(canCreate && !inRecycled ? [{ id: "defect-new", label: "创建缺陷", run: () => openCreate() }] : []),
    { id: "defect-refresh", label: "刷新缺陷列表", run: () => void reload() },
    { id: "defect-export", label: "导出 CSV", run: () => void exportCsv() },
  ]), [canCreate, inRecycled]);
  const [shownRecycled, setShownRecycled] = useState(false);
  const [current, setCurrent] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  // 输入草稿与已应用筛选分开：load 只依赖已应用值，否则每敲一个字都发一条列表请求。
  const [kwDraft, setKwDraft] = useState("");
  const [keyword, setKeyword] = useState("");
  const [status, setStatus] = useState<string | undefined>(() => sp.get("status") ?? undefined);
  const [priority, setPriority] = useState<string | undefined>(
    () => sp.get("priority") ?? undefined);
  const [tagDraft, setTagDraft] = useState("");
  const [tag, setTag] = useState("");
  const [followedOnly, setFollowedOnly] = useState(false);
  // D267：项目状态图（读位 defect:defect:read，四枚内置角色都盖得住；拉不到就退回默认词表）。
  const [flow, setFlow] = useState<DefectFlow | null>(null);
  const statusOptions = flow
    ? flow.statuses.map((s) => ({ value: s.key, label: s.name }))
    : DEFAULT_STATUS_OPTIONS;
  // D216：高级搜索条件 + 列偏好。列偏好键 defect，与 filter-meta 的 view_type 同源。
  const [advFilter, setAdvFilter] = useState<FilterDoc>(emptyFilter());
  const [colPref, setColPref] = useColumnPrefs("defect", DEFECT_COL_CHOICES.map((c) => c.key));
  // 模板下拉候选（高级搜索的 template_id 值控件要用；它和「自定义字段列」共用同一次
  // templates 拉取，不为一个筛选再拉第二遍）。
  const [templateOpts, setTemplateOpts] = useState<Option[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  // D395：表头「选择所有数据 / 选择可见数据」（与场景页 D291 同口径）。
  // 筛选指纹判定是否换了筛选——变了就退出全选模式，绝不拿旧条件的 id 批量改新结果集。
  const [selAll, setSelAll] = useState(false);
  const [selAllBusy, setSelAllBusy] = useState(false);
  const selAllRef = useRef(false);
  const selAllSigRef = useRef("");

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<DefectRow | null>(null);
  // F-9「复制」的源。与 editing 互斥——三处打开抽屉的入口各自把对方置空，
  // 抽屉里再由 mode 判一次；两个都非空时抽屉按编辑走（不会误发 UPDATE）。
  const [copyFrom, setCopyFrom] = useState<DefectRow | null>(null);
  // D682 ③：从报告页「提缺陷」带来的现场。URL 上的 ?draft=<run_id> 只用来**认一次门**
  // （认完就从地址栏摘掉，见下面那条 effect），认下来之后状态住在这里：
  // 草稿正文按这把键从 sessionStorage 取（理由见 shared/defectDraft.ts 文件头）。
  // 为什么要有一份 state 而不是每次去读 URL：后退 / 切页签回到本页时那份意图已经消费过了，
  // 再弹一次抽屉等于替人做了他没要求的动作；而保存失败时它必须还在（现场只有这一份副本）。
  const [draftRunId, setDraftRunId] = useState<string | null>(null);
  // 读它本身不判权限（readDefectDraft 只管「存的东西能不能用」）；带坏了也照样往下传，
  // 由抽屉自己说「带坏了」那句（见 DefectFormDrawer 里 corrupt 分支）。
  const draftRead: DefectDraftRead = useMemo(() => readDefectDraft(draftRunId), [draftRunId]);

  const [preview, setPreview] = useState<DefectRow | null>(null);
  const narrowCols = useNarrowColumns();
  const openPreview = (r: DefectRow) => {
    setPreview(r);
    setSp((prev) => { const n = new URLSearchParams(prev); n.set("detail", r.id); return n; }, { replace: true });
  };
  const closePreview = () => {
    setPreview(null);
    setSp((prev) => { const n = new URLSearchParams(prev); n.delete("detail"); return n; }, { replace: true });
  };
  const [purge, setPurge] = useState<DefectRow | null>(null);
  const [purgeTitle, setPurgeTitle] = useState("");
  const [purging, setPurging] = useState(false);
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchTags, setBatchTags] = useState<string[]>([]);
  const [batchAction, setBatchAction] = useState<"add_tags" | "replace_tags">("add_tags");
  const [batchBusy, setBatchBusy] = useState(false);
  // D327（审计 A8）：Excel 模板/导入/xlsx 导出。导入错误按后端 details.errors 原样列行号，
  // 不在前端重算规则——两套口径的后果是「导入能过、页面报错」互相甩锅。
  const [importing, setImporting] = useState(false);
  const [importErrs, setImportErrs] = useState<{ message: string; rows: { row: number; message: string }[] } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  type DefectQuery = {
    pid: string; inRecycled: boolean; status: string | undefined; priority: string | undefined;
    keyword: string; tag: string; followedOnly: boolean; filter: FilterDoc;
    platform: string | undefined; platformStatus: string;
    creator: string | undefined; unclosed: boolean;
    current: number; pageSize: number;
  };
  const query = useMemo<DefectQuery>(() => ({
    pid, inRecycled, status, priority, keyword, tag, followedOnly, filter: advFilter,
    platform: platformFilter, platformStatus: platformStatusFilter,
    creator: creatorFilter, unclosed: unclosedFilter,
    current, pageSize,
  }), [pid, inRecycled, status, priority, keyword, tag, followedOnly, advFilter,
    platformFilter, platformStatusFilter, creatorFilter, unclosedFilter, current, pageSize]);

  /** D395：列表条件的唯一组装点——load 与「选择所有数据」的翻页拉取共用。 */
  const buildListQuery = useCallback((sizeArg: number, currentArg: number, q: DefectQuery) => ({
    project_id: q.pid, current: currentArg, size: sizeArg, recycled: q.inRecycled,
    status: q.status, priority: q.priority,
    keyword: q.keyword.trim() || undefined, tag: q.tag.trim() || undefined,
    followed_by_me: q.followedOnly || undefined,
    platform: q.platform || undefined,
    platform_status: q.platformStatus.trim() || undefined,
    created_by: q.creator || undefined,
    unclosed: q.unclosed || undefined,
    // D216：空条件不上线（不是 filter=），非空才拼条件组 JSON
    filter: isFilterEmpty(q.filter) ? undefined : JSON.stringify(q.filter),
  }), []);
  /** 筛选指纹：全选模式只对「按下全选时的那套条件」负责；任何筛选变化都退出。 */
  const filterSig = JSON.stringify([pid, inRecycled, status, priority, keyword, tag, followedOnly,
    platformFilter, platformStatusFilter, creatorFilter, unclosedFilter,
    isFilterEmpty(advFilter) ? null : advFilter]);

  const fetchPage = useCallback(async (q: DefectQuery) => {
    const r = await defectApi.list(buildListQuery(q.pageSize, q.current, q));
    return { items: r.items, total: r.total };
  }, [buildListQuery]);

  const { rows, total, loading, error: loadError, reload } = useServerList({
    query,
    load: fetchPage,
    errorText: (e) => (e instanceof ApiErr ? e.message : "缺陷列表加载失败"),
    onLoaded: (q) => {
      // D180：视图模板随成功路径追平（失败路径不碰）。
      setShownRecycled(q.inRecycled);
      // 普通勾选：每次列表重取都清空（只对眼前这批行负责）；全选模式是显式例外。
      if (!selAllRef.current) setSelected([]);
    },
  });

  // ── 拖拽排序（2026-12-11）：把 fromId 挪到 toId 的位置，整批提交（只传本次可见的行）──
  async function moveTo(fromId: string, toId: string): Promise<void> {
    const ids = rows.map((r) => r.id);
    const from = ids.indexOf(fromId);
    const to = ids.indexOf(toId);
    if (from < 0 || to < 0 || from === to) return;
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    try {
      await defectApi.sort({ project_id: pid, ids });
      await reload(); // 以服务端返回的权威序重画
      message.success("顺序已保存");
    } catch { /* toast 已在 client 弹 */ }
  }

  // D395：换筛选 = 换集合，退出全选模式并清空；同筛选下翻页保留跨页全量。
  useEffect(() => {
    if (selAllRef.current && selAllSigRef.current !== filterSig) {
      selAllRef.current = false;
      setSelAll(false);
    }
  }, [filterSig]);

  // 深链 ?detail=<id>：行到货后再认。
  useEffect(() => {
    const id = sp.get("detail");
    if (!id) return;
    const hit = rows.find((r) => r.id === id);
    if (hit) setPreview(hit);
  }, [rows, sp]);

  // D682 ③：报告页「提缺陷」跳过来的 ?draft=<run_id>。认一次就把这个参数从地址栏摘掉：
  // 它是**一次性导航意图**（现场内容在 sessionStorage 里按同一把键取，见 defectDraftKey），
  // 留在 URL 上会让每次后退 / 刷新都重放一遍「弹抽屉」，而那时人并没有要求建新单。
  // 无 defect:defect:create 就不弹（同新建钮的口径：无权限的写入口不渲染、也不递一个
  // 必然保存失败的表单）；参数照样摘掉 —— 留着只会让下一次进门再撞一次。
  useEffect(() => {
    const runId = sp.get("draft");
    if (!runId) return;
    setSp((prev) => { const n = new URLSearchParams(prev); n.delete("draft"); return n; }, { replace: true });
    if (!canCreate) return;
    // 与另两个入口一样成对清掉对方（见 openCreate 的注释）：带现场进来的是**新建**。
    setEditing(null); setCopyFrom(null);
    setDraftRunId(runId);
    setFormOpen(true);
  }, [sp, setSp, canCreate]);

  // D267：状态图只随项目变；拉失败静默回落默认词表（列表/表单照常可用）。
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const f = await defectFlowApi.get(pid);
        if (alive) setFlow(isDefectFlow(f) ? f : null);
      } catch {
        if (alive) setFlow(null);
      }
    })();
    return () => { alive = false; };
  }, [pid]);

  useEffect(() => {
    void (async () => {
      try {
        const r = await get<{ items: MemberRow[] }>("/projects/" + encodeURIComponent(pid) + "/members",
          { silent: true });
        setMembers(r.items);
      } catch { setMembers([]); }
    })();
  }, [pid]);

  // 列表的「自定义字段」列要字段名，不是 field id：一次拉齐本场景所有模板的字段。
  useEffect(() => {
    void (async () => {
      try {
        const r = await projectMetaApi.templates(pid, "bug");
        setTemplateOpts(r.items.map((t) => ({ value: t.id, label: t.name })));
        const details = await Promise.all(r.items.map((t) =>
          projectMetaApi.template(pid, t.id).catch(() => null)));
        const map: Record<string, TemplateField> = {};
        for (const d of details) {
          if (!d) continue;
          for (const f of d.fields) map[f.field_id] = f;
        }
        setFieldMeta(map);
      } catch { setFieldMeta({}); }
    })();
  }, [pid]);

  const customText = (r: DefectRow): string => {
    const entries = Object.entries(r.custom_fields ?? {});
    if (entries.length === 0) return "—";
    return entries.map(([fid, val]) => {
      const f = fieldMeta[fid];
      const label = f?.name ?? fid.slice(0, 8);
      let shown: string;
      if (Array.isArray(val)) shown = val.join("、");
      else if (f?.options?.length && typeof val === "string") {
        shown = f.options.find((o) => o.value === val)?.label ?? val;
      } else shown = String(val ?? "");
      return label + "：" + shown;
    }).join("；");
  };

  const resetPage = (fn: () => void): void => { fn(); setCurrent(1); };
  const toggleRecycled = (): void => { setInRecycled((v) => !v); setCurrent(1); };
  // 快捷筛选（关键词/状态/优先级/标签/我关注的）收进「筛选」弹层：5 个件平铺时合计约 660px，
  // 与三件套同一个 flex 行必然折成两行。按钮上显示生效条数，重置只清快捷筛选——
  // 高级搜索有它自己的「清空条件」，两套条件各自有把手，不互相越权。
  const quickActive = [!!keyword, !!status, !!priority, !!tag, followedOnly,
    !!platformFilter, !!platformStatusFilter.trim(), !!creatorFilter, unclosedFilter]
    .filter(Boolean).length;
  const resetQuick = (): void => resetPage(() => {
    setKwDraft(""); setKeyword("");
    setStatus(undefined); setPriority(undefined);
    setTagDraft(""); setTag(""); setFollowedOnly(false);
    setPlatformFilter(undefined); setPlatformStatusFilter("");
    setCreatorFilter(undefined); setUnclosedFilter(false);
  });
  /** D417：空态要说「是被筛空的还是真没有」，判据只能有一套——轴与 `buildListQuery`
   *  逐条对齐，读**已提交**值（kwDraft/tagDraft 是草稿，不参与归因）。 */
  const isFiltered = Boolean(keyword.trim()) || Boolean(status) || Boolean(priority)
    || Boolean(tag.trim()) || followedOnly || Boolean(platformFilter)
    || Boolean(platformStatusFilter.trim()) || Boolean(creatorFilter) || unclosedFilter
    || !isFilterEmpty(advFilter);
  /** 「清除筛选」摘掉 `isFiltered` 看过的一切，含高级搜索——只清快捷那半会让按钮
   *  按下去表格还是空。快捷层自带 resetPage（回第 1 页），高级层这里补一次。 */
  const clearAllFilters = (): void => {
    resetQuick();
    setAdvFilter(emptyFilter());
    setCurrent(1);
  };
  // D216：高级搜索是第八类筛选，与快捷筛选同一条「改条件必回第 1 页」纪律
  const patchAdv = (next: FilterDoc): void => { setAdvFilter(next); setCurrent(1); };

  // 高级搜索的候选值全部复用页面已在手的数据（成员/状态词表/优先级/模板），
  // 不为一个下拉再拉第二遍。未知候选（如已删模板 id）仍可真值精确匹配。
  const filterValueOptions: Record<string, Option[]> = {
    status: statusOptions,
    priority: ["P0", "P1", "P2", "P3"].map((v) => ({ value: v, label: v })),
    // D280：严重程度枚举（中文标签），来源是自由文本不需要候选
    severity: SEVERITY_OPTIONS,
    handle_user_id: members.map((m) => ({ value: m.user_id, label: m.name ?? m.account ?? m.user_id })),
    template_id: templateOpts,
  };

  // ── F-9「复制」：建新单 + 把源单已关联的用例带过来 ─────────────────────────
  /** 三个开抽屉的入口都成对清另一个源。mode 是由 editing/copyFrom 推出来的，
   *  少清一个就会「点新建却弹出上一次的复制」——所以做成函数而不是在各处手写两行。
   *  D682 ③：新建这一支还要清 draftRunId ——「新建缺陷」是一颗普通的新建钮，
   *  不许在背后偷偷预填上一次从报告页带来的现场（那种"表单自己动了"最难查）。
   *  但**不删** sessionStorage 里那份：误点一下不该销毁人家带来的现场，
   *  键本来就跟标签页同生共死；真要重来回报告页再点一次提缺陷，草稿是同一份。 */
  function openCreate(): void {
    setEditing(null); setCopyFrom(null); setDraftRunId(null); setFormOpen(true);
  }
  function openEdit(r: DefectRow): void {
    setEditing(r); setCopyFrom(null); setFormOpen(true);
  }
  /** 打开复制抽屉。置空 editing 是这条唯一的不可逆防线：抽屉一旦把源缺陷当 editing，
   *  保存就变成 PATCH /defects/{源 id}，即**改掉原缺陷**。 */
  function openCopy(r: DefectRow): void {
    setEditing(null); setCopyFrom(r); setFormOpen(true);
  }

  /** 复制成功后搬关联。口径全在 toast 里，逐条对着后端行为写（后端是 services.py 的
   *  defect_link_add，:930 起）：
   *  ① 源单没关联 → 一条请求都不发（不拿空数组去问后端）；
   *  ② 没有 defect:link:update → 也不问后端，直接说没权限（`canCreate` 不蕴含它）；
   *  ③ 按 case_type 分组逐组提交 —— `POST /defect-links` 的 `case_type` 是单值白名单
   *    （`backend/app/modules/defect/schemas.py:230` 的 `DefectLinkAddIn`），
   *    一次调用只吃一类，混着传是 422；
   *  ④ `case_exists === false` 的行（源用例已被删）**不发给后端**，但**也不是静默丢掉**：
   *    单独计数并进「没能带过来」那句一起说。为什么不发：后端对「有 id 不存在」是
   *    **整组 422**（services.py:942 `missing` 非空即 `raise`），发过去会把同组里那些
   *    **还活着的**用例一起带崩，一条已删的用例毁掉一整组能带过来的关联。
   *    为什么不算「第二份真相」：`case_exists` 是后端自己在 `defect_link_list`
   *    （services.py:923）随关联行发给我们的答案，读它 = 认第一份真相，
   *    不是前端另判一次「这条不重要」。（简报 §4 设想「后端会 skipped 掉已删用例」
   *    —— 实测不成立：skipped 只覆盖「已关联/请求内重复」，已删一律 422。）
   *  ⑤ 缺陷此时**已经建出来了**，所以关联这一段的任何失败都只说「没带过来」，
   *    绝不出现「复制失败」——那是让人以为要重来一遍的谎。 */
  async function copyLinksAcross(sourceDefect: DefectRow, created: DefectRow): Promise<void> {
    let links: DefectLink[];
    try {
      const r = await defectApi.links(pid, sourceDefect.id);
      links = r.items;
    } catch {
      message.warning("缺陷已复制，但关联用例没读到，去新缺陷里手动关联");
      return;
    }
    if (links.length === 0) { message.success("缺陷已复制"); return; }
    if (!canLink) {
      message.warning("缺陷已复制，但关联用例没带过来（你没有关联用例的权限）");
      return;
    }
    // 已删用例（case_exists=false）在这一刀摘出来：它们注定让所在组 422（见注释④），
    // 摘掉才能把同组的活用例救下来；摘掉的条数并进下面的「没能带过来」。
    let droppedMissing = 0;
    const byType = new Map<string, string[]>();
    for (const l of links) {
      if (!l.case_exists) { droppedMissing += 1; continue; }
      const ids = byType.get(l.case_type) ?? [];
      ids.push(l.case_id);
      byType.set(l.case_type, ids);
    }
    let carried = 0;
    let skipped = droppedMissing;
    let anyFailed = false;
    for (const [caseType, caseIds] of byType) {
      try {
        const r = await defectApi.addLinks(pid, created.id, caseType, caseIds);
        carried += r.created;
        // skipped 用后端给的整数，不在前端自己数 created 的反面（两套口径早晚分叉）。
        skipped += r.skipped;
      } catch {
        anyFailed = true;
      }
    }
    // 整组 422（后端说「有 N 个用例不存在」）时后端一个都没建，这一组的量无法逐条核对，
    // 只能说「没带过来」这句确定的话——不去猜具体几条，那是把不确定的事说成确定。
    if (anyFailed) { message.warning("缺陷已复制，但关联用例没带过来"); return; }
    if (skipped > 0) {
      message.success("缺陷已复制，" + carried + " 条关联用例一并带过来，"
        + skipped + " 条没能带过来");
      return;
    }
    message.success("缺陷已复制，" + carried + " 条关联用例一并带过来");
  }

  /** 抽屉里复制态点「保存」之后：刷新列表，再搬关联。刷新先发——新单要立刻看得见。 */
  function handleCopied(created: DefectRow): void {
    const src = copyFrom;
    setCopyFrom(null);
    void reload();
    if (src) void copyLinksAcross(src, created);
  }

  async function toggleFollow(r: DefectRow): Promise<void> {
    try {
      if (r.followed) await defectApi.unfollow(pid, r.id);
      else await defectApi.follow(pid, r.id);
      await reload();
    } catch { /* client 已 toast */ }
  }

  async function removeOne(r: DefectRow): Promise<void> {
    try {
      await defectApi.remove(pid, r.id);
      message.success("已放入回收站");
      await reload();
    } catch { /* client 已 toast */ }
  }

  async function restoreOne(r: DefectRow): Promise<void> {
    try {
      await defectApi.restore(pid, r.id);
      message.success("已恢复");
      await reload();
    } catch { /* client 已 toast */ }
  }

  async function submitPurge(): Promise<void> {
    if (!purge) return;
    setPurging(true);
    try {
      await defectApi.purge(pid, purge.id, purgeTitle);
      message.success("已彻底删除");
      setPurge(null); setPurgeTitle("");
      await reload();
    } catch { /* title_mismatch 等保持弹窗重试 */ }
    finally { setPurging(false); }
  }

  // ── D395：表头全选范围（复刻 MS「选择所有数据 / 选择可见数据」）───────────────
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
          const page = await defectApi.list(buildListQuery(200, cur, query));
          return { items: page.items, total: page.total ?? null };
        },
        (r) => r.id,
      );
      selAllRef.current = true;
      selAllSigRef.current = filterSig;
      setSelAll(true);
      setSelected(ids);
      if (truncated) message.warning("一次最多全选 " + MAX_SELECT_ALL + " 条，请先用筛选缩小范围");
      else message.success("已选择当前筛选下的 " + ids.length + " 个缺陷");
    } catch {
      // client 已统一提示；保持原选择不动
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

  async function submitBatch(): Promise<void> {
    setBatchBusy(true);
    try {
      await defectApi.batchUpdateTags(pid, selected, batchAction, batchTags);
      message.success("已更新 " + selected.length + " 个缺陷的标签");
      setBatchOpen(false);
      clearSel();
      await reload();
    } catch { /* client 已 toast */ }
    finally { setBatchBusy(false); }
  }

  async function exportCsv(columns?: string[]): Promise<void> {
    try {
      // 回收站视图没有导出入口语义：后端只导非回收缺陷，带 selected 只会得到 0 条 + 一条
      // 「未导出」提示；这里回到「全量非回收」，把按钮的真实能力说清楚。
      const out = await defectApi.exportCsv(
        pid, !inRecycled && selected.length ? selected : undefined, columns);
      const blob = new Blob([out.content], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = out.filename;
      document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
      message.success("已导出 " + out.exported + " 条" + (out.notes.length ? "（有未导出项，见提示）" : ""));
      if (out.notes.length) message.warning(out.notes.join("；"));
    } catch { /* client 已 toast */ }
  }

  /** D327：模板下载。词表（状态/严重程度）由后端按本项目状态图现算，前端不复制一份。 */
  async function downloadTemplate(): Promise<void> {
    try {
      downloadBlob(await defectApi.importTemplate(pid), "缺陷导入模板.xlsx");
    } catch { /* client 已 toast */ }
  }
  /** D327：xlsx 导出。与「导出 CSV」并存——那一份钉着导出列配置，换格式会让老链接变味。 */
  async function exportXlsx(): Promise<void> {
    try {
      downloadBlob(await defectApi.exportXlsx(pid,
        !inRecycled && selected.length ? { ids: selected.join(",") } : undefined), "缺陷.xlsx");
    } catch { /* client 已 toast */ }
  }

  /** 0126：打开导出字段选择（取可导出列 → 勾选 → 带 columns 调 CSV 导出）。 */
  async function openExportFields(): Promise<void> {
    setExportFieldsOpen(true);
    setExportColsErr(null);
    setExportColsLoading(true);
    try {
      const out = await defectApi.exportColumns(pid);
      setExportCols(out.columns);
      setExportColKeys(out.columns.map((c) => c.key));
    } catch (e) {
      setExportCols([]); setExportColKeys([]);
      setExportColsErr(e instanceof ApiErr ? e.message : "导出字段清单没取到");
    } finally { setExportColsLoading(false); }
  }

  // ── 缺口⑧：第三方平台同步 ──────────────────────────────────────────────
  /** 打开平台弹窗：拉平台目录（含本项目 configured 状态），回填已配置平台的连接信息。 */
  async function openPlatform(): Promise<void> {
    setPlatformOpen(true);
    setPlatformErr(null);
    setPlatformResult(null);
    try {
      const out = await defectApi.platforms(pid);
      setPlatforms(out.items);
      const hit = out.items.find((p) => p.configured);
      if (hit) setPlatformSel(hit.name);
    } catch (e) {
      setPlatformErr(e instanceof ApiErr ? e.message : String(e));
    }
  }
  /** 保存配置（token 只进不出；保存成功后刷新目录的 configured 状态）。 */
  async function savePlatformConfig(): Promise<void> {
    setPlatformBusy(true);
    setPlatformErr(null);
    try {
      await defectApi.platformConfig({
        project_id: pid, platform: platformSel,
        platform_url: platformUrl, token: platformToken, project_key: platformKey,
      });
      message.success("平台配置已保存");
      const out = await defectApi.platforms(pid);
      setPlatforms(out.items);
    } catch (e) {
      setPlatformErr(e instanceof ApiErr ? e.message : String(e));
    } finally {
      setPlatformBusy(false);
    }
  }
  /** 触发同步（结果按后端真实返回的 scanned/created/updated/skipped 展示；适配器未接入时如实说 0）。 */
  async function runPlatformSync(): Promise<void> {
    setPlatformBusy(true);
    setPlatformErr(null);
    try {
      const out = await defectApi.platformSync({
        project_id: pid, platform: platformSel,
        ...(platformSince.trim() ? { since: platformSince.trim() } : {}),
      });
      setPlatformResult(out);
      message.success(out.stub
        ? `同步完成：当前平台适配器未接入真实接口，本次拉取 ${out.scanned ?? 0} 条`
        : `同步完成：新增 ${out.created ?? 0}，更新 ${out.updated ?? 0}`);
    } catch (e) {
      setPlatformErr(e instanceof ApiErr ? e.message : String(e));
    } finally {
      setPlatformBusy(false);
    }
  }
  async function pickImport(e: ChangeEvent<HTMLInputElement>): Promise<void> {
    const f = e.target.files?.[0];
    e.target.value = ""; // 同一文件连选两次也要触发 change
    if (!f) return;
    setImporting(true);
    setImportErrs(null);
    try {
      const fd = new FormData();
      fd.append("project_id", pid);
      if (importModeRef.current === "update") fd.append("mode", "update");
      fd.append("file", f);
      const r = await defectApi.importDefects(fd);
      message.success(importModeRef.current === "update"
        ? `导入成功：新增 ${r.created} 条，更新 ${r.updated ?? 0} 条`
        : `导入成功：${r.created} 条`);
      await reload();
    } catch (err: unknown) {
      if (err instanceof ApiErr) {
        const det = err.details as { errors?: { row: number; message: string }[] } | undefined;
        setImportErrs({ message: err.message, rows: det?.errors ?? [] });
      } else {
        setImportErrs({ message: "导入没成功", rows: [] });
      }
    } finally {
      setImporting(false);
    }
  }

  const memberName = (id: string | null): string => {
    if (!id) return "—";
    return members.find((m) => m.user_id === id)?.name ?? "—";
  };

  // 批量入口（2026-12-11 业主口径）：不再插一条横条，收进行首竖排 ⋮ 的小弹窗。
  // 回收站没有批量动作（与原来「批量条只在正常视图出现」同口径），这里返回 null。
  const defectBatchMenu: BatchMenuSpec | null = selected.length === 0 || inRecycled ? null : {
    count: selected.length,
    scope: selAll ? "all" : "page",
    onClear: clearSel,
    testId: "defect-batchbar",
    actions: [
      {
        key: "tags", label: "批量编辑标签", testId: "defect-batch-tags",
        onClick: () => { setBatchTags([]); setBatchAction("add_tags"); setBatchOpen(true); },
      },
      ...(canDelete ? [{
        key: "del", label: "批量删除", danger: true as const, testId: "defect-batch-delete",
        onClick: () => {
          Modal.confirm({
            centered: true, title: "把选中的 " + selected.length + " 个缺陷放入回收站？",
            content: "软删，可随时恢复。", okText: "放入回收站", cancelText: "取消",
            okButtonProps: { danger: true },
            onOk: async () => {
              const ids = selected.slice();
              await defectApi.batchDelete(pid, ids);
              message.open({
                type: "success", duration: 8,
                content: (<span>已放入回收站
                  <Button type="link" size="small" data-testid="defect-undo-delete"
                    onClick={() => void undoBatchDelete(ids)}>撤销</Button>
                </span>),
              });
              clearSel();
              await reload();
            },
          });
        },
      }] : []),
    ],
  };

  return (
    <div className="tp-fill tp-fill-body">
      <ListPanel toolbar={(<>
        {/* D216：D47-a 三件套铺到缺陷页 + 本页快捷筛选**同一条线**（2026-11-26 统一）：
            高级搜索管任意组合（含编号区间/时间区间），快捷筛选管常用一刀，两者并行不替代。
            此前是上下两行、按钮夹在两行中间，看着像两套工具。 */}
        <ListToolbar
          projectId={pid} viewType="defect"
          filter={advFilter} onFilterChange={patchAdv}
          valueOptions={filterValueOptions}
          allColumns={DEFECT_COL_CHOICES} columnPref={colPref} onColumnPrefChange={setColPref}
          canSaveView={can(perms, "search:view:create")}
          canDeleteView={can(perms, "search:view:delete")}
          filtersCollapsible activeFilterCount={quickActive} onResetFilters={resetQuick}
          /* 关键词常驻可见（不放 filters 槽）：它是最常用的一刀，藏进「筛选」弹层等于没有。 */
          lead={(
            /* D1700：占位对齐线上 MS 缺陷列表（1440 实测「通过ID或名称搜索」）；
               keyword 已由后端补上 num 字符串匹配，这句承诺不是空话。 */
            <Input.Search data-testid="defect-filter-keyword" allowClear placeholder="通过ID或名称搜索"
              style={{ width: 200 }} value={kwDraft}
              onChange={(e) => setKwDraft(e.target.value)}
              onSearch={() => resetPage(() => setKeyword(kwDraft.trim()))} />
          )}
          filters={(<>
            <Select data-testid="defect-filter-status" allowClear placeholder="状态" style={{ width: 120 }}
              value={status} options={statusOptions}
              onChange={(v) => resetPage(() => setStatus(v))} />
            <Select data-testid="defect-filter-priority" allowClear placeholder="优先级" style={{ width: 100 }}
              value={priority}
              options={["P0", "P1", "P2", "P3"].map((v) => ({ value: v, label: v }))}
              onChange={(v) => resetPage(() => setPriority(v))} />
            <Input.Search data-testid="defect-filter-tag" allowClear placeholder="标签" style={{ width: 160 }}
              value={tagDraft} onChange={(e) => setTagDraft(e.target.value)}
              onSearch={() => resetPage(() => setTag(tagDraft.trim()))} />
            <Input data-testid="defect-filter-platform" allowClear placeholder="平台" style={{ width: 110 }}
              value={platformFilter ?? ""}
              onChange={(e) => resetPage(() => setPlatformFilter(e.target.value || undefined))} />
            <Input data-testid="defect-filter-platform-status" allowClear placeholder="平台状态" style={{ width: 130 }}
              value={platformStatusFilter}
              onChange={(e) => resetPage(() => setPlatformStatusFilter(e.target.value))} />
            <Select data-testid="defect-filter-creator" allowClear placeholder="创建人" style={{ width: 130 }}
              value={creatorFilter}
              options={members.map((m) => ({ value: m.user_id, label: m.name ?? m.account ?? m.user_id }))}
              onChange={(v) => resetPage(() => setCreatorFilter(v))} />
            <Checkbox data-testid="defect-filter-unclosed" checked={unclosedFilter}
              onChange={(e) => resetPage(() => setUnclosedFilter(e.target.checked))}>
              仅未结
            </Checkbox>
            <Checkbox data-testid="defect-filter-followed" checked={followedOnly}
              onChange={(e) => resetPage(() => setFollowedOnly(e.target.checked))}>
              我关注的
            </Checkbox>
          </>)}
          extra={(<>
            {/* 动作在右（接口页口径）：次要动作只留图标 + Tooltip + aria-label，
                主按钮「新建缺陷」恒在最右。回收站保留文字——它是当前视图的声明，
                点开之后必须读得出「进/出」。 */}
            <Tooltip title="刷新"><Button icon={<ReloadOutlined />} aria-label="刷新"
              data-testid="defect-refresh" onClick={() => void reload()} /></Tooltip>
            {/* 2026-12-03：导出/模板/导入收进「更多」，工具栏可见控件 ≤8。 */}
            <Dropdown trigger={["click"]} menu={{
              items: [
                { key: "csv", label: <span data-testid="defect-export">导出 CSV</span> },
                { key: "xlsx", label: <span data-testid="defect-export-xlsx">导出 Excel</span> },
                { key: "template", label: <span data-testid="defect-template">下载导入模板</span> },
                ...(!inRecycled && canCreate
                  ? [{ key: "import", label: <span data-testid="defect-import">按模板导入</span> }]
                  : []),
                // 缺口⑧：平台同步收进「更多」（工具栏可见控件 ≤8）；写位与「新建缺陷」同门。
                ...(canUpdate && !inRecycled
                  ? [{ key: "platform", label: <span data-testid="defect-platform-sync">平台同步</span> }]
                  : []),
              ],
              onClick: ({ key }) => {
                if (key === "csv") void exportCsv();
                if (key === "xlsx") void exportXlsx();
                if (key === "template") void downloadTemplate();
                if (key === "import") fileRef.current?.click();
                if (key === "platform") void openPlatform();
              },
            }}>
              <Tooltip title="更多"><Button icon={<MoreOutlined />} aria-label="更多"
                data-testid="defect-more" loading={importing} /></Tooltip>
            </Dropdown>
            <input ref={fileRef} type="file" accept=".xlsx" style={{ display: "none" }}
              data-testid="defect-import-input" onChange={(e) => void pickImport(e)} />
            <Button data-testid="defect-recycled" type={inRecycled ? "primary" : "default"}
              onClick={toggleRecycled}>
              {inRecycled ? "退出回收站" : "♻ 回收站"}
            </Button>
            {!inRecycled && canCreate && (
              <Button type="primary" icon={<PlusOutlined />} data-testid="defect-new"
                onClick={openCreate}>
                创建缺陷
              </Button>
            )}
          </>)} />
        {loadError && (
          <Alert type="error" showIcon style={{ marginBottom: 12 }} data-testid="defect-load-error"
            message="缺陷列表加载失败" description={loadError} />
        )}
      </>)}>
      <AdminTable<DefectRow> rowKey="id" loading={loading} dataSource={rows} pagination={false}
        dragSort={canUpdate && !inRecycled && rows.length > 1
          ? { rowId: (r) => r.id, onReorder: moveTo, testIdPrefix: "defect" } : undefined}
        batchMenu={defectBatchMenu}
        rowSelection={{
          selectedRowKeys: selected,
          // D395：手动勾/取消 = 退出「所有数据」模式
          onChange: (keys) => { selAllRef.current = false; setSelAll(false); setSelected(keys.map(String)); },
          columnWidth: SELECT_COL_WIDTH_SCOPE,
          // 回收站没有批量动作（批量条只在正常视图出现），表头不提供「选择所有数据」，
          // 避免选中却无路可走；正常视图才是全选范围控件的用武之地。
          columnTitle: !inRecycled ? (
            <SelectScopeTitle testIdPrefix="defect"
              allSelected={selAll}
              pageAll={rows.length > 0 && rows.every((r) => selected.includes(r.id))}
              pageSome={rows.some((r) => selected.includes(r.id))}
              visibleCount={rows.length} totalCount={total} busy={selAllBusy}
              onToggle={(on) => pickVisible(on)}
              onPickVisible={(on) => pickVisible(on)}
              onSelectAll={() => void selectAllData()} />
          ) : undefined,
        }}
        locale={{ emptyText: loadError ? (
          <EmptyState variant="error" title="缺陷列表没取到" desc="以上方的加载失败提示为准。"
            primary={<Button size="small" onClick={() => void reload()}>重试</Button>} />
        ) : (
          // D417（规范 §8）：空态自带主行动，「被筛空」与「真没有」分两句话。
          // 「清除筛选」不看新建权限——看的人也会把自己筛空，摘条件是读动作；
          // 「新建缺陷」才要 canCreate（无权限的人那里工具栏那枚本就不在 DOM，指路＝假门）。
          <EmptyState
            variant={!shownRecycled && isFiltered ? "filtered" : "first"}
            title={shownRecycled ? "回收站是空的"
              : isFiltered ? "当前筛选下没有缺陷，换个条件或清掉筛选看看"
                : canCreate ? "还没有缺陷" : "还没有缺陷（你没有新建权限）"}
            primary={shownRecycled ? undefined
              : isFiltered ? (
                <Button size="small" data-testid="defect-empty-clear"
                  onClick={clearAllFilters}>清除筛选</Button>
              ) : canCreate ? (
                <Button type="primary" icon={<PlusOutlined />} data-testid="defect-new-empty"
                  onClick={openCreate}>创建缺陷</Button>
              ) : undefined} />
        ) }}
        columns={applyColumnPrefs([
          // D712：列序对位 AUDIT-DOM.md:63 的 14 列（缺陷ID → … → 状态 → 操作）；
          // TP 扩展列（优先级 / 平台状态 / 标签 / 自定义字段 / 评论 / 关注 / 更新人）排在其后。
          // 2026-12-25 实测：title 列带 fixed:"left"、num 不带，AntD 会把固定列提到表首，
          // 表头真实顺序变成「缺陷标题 → 缺陷ID」，和 D712 对齐 MS 的列序不符。
          // 两列同 fixed 左（MS IssueList 同样把 ID 与标题钉在左侧），声明序才等于渲染序。
          { title: "缺陷ID", key: "num", width: 80, fixed: "left", render: (_, r) => (
            <Typography.Text type="secondary" className="tp-text-sm" data-testid="defect-row-id">
              {r.num}
            </Typography.Text>) },
          { title: "缺陷标题", dataIndex: "title", key: "title", width: 320, fixed: "left", render: (v: string, r) => (
            // 回收站行不是链接：defect_get 对已回收缺陷回 404（detail 只服务正常行）。
            // 按**行自己**的 recycled 判，而不是视图标记——在途/失败窗口里两者可能不同步。
            <CellMain title={v} sub={fmtTime(r.updated_at, { seconds: false }) ?? undefined}
              main={r.recycled
                ? <span data-testid="defect-row-title">{v}</span>
                : (
                  <Typography.Link data-testid="defect-row-open" onClick={() => openPreview(r)}>
                    <span data-testid="defect-row-title">{v}</span>
                  </Typography.Link>)} />
          ) },
          // 0135：对齐 MS IssueList 的描述/创建人/平台/平台状态列（全部默认收起，首屏不变）。
          { title: "缺陷平台", dataIndex: "platform", key: "platform", width: 100, defaultHidden: true, render: (
            (v: string | null | undefined) => (
              <span data-testid="defect-row-platform">{v ?? "—"}</span>
            )) },
          // R2 D832：MS 默认可见的「创建人」进首屏（守 ≤8 硬门六根数据列之一）。
          { title: "创建人", key: "creator", width: 100, render: (_: unknown, r: DefectRow) => (
            <span data-testid="defect-row-creator">{r.created_by_name ?? "—"}</span>) },
          { title: "缺陷来源", dataIndex: "source", key: "source", width: 130, defaultHidden: true, ellipsis: true,
            render: (v: string | null) => (
              <span data-testid="defect-row-source">{v ?? "—"}</span>) },
          { title: "缺陷描述", dataIndex: "description", key: "desc", width: 200, defaultHidden: true, ellipsis: true,
            render: (v: string | null) => (
              <span data-testid="defect-row-desc" className="tp-text-sm">
                {v?.trim() ? (<>
                  {/* 原文留作可读文本（旧断言读 textContent 含描述）；版面上只显示「预览」链接。 */}
                  <span style={{ position: "absolute", width: 1, height: 1, overflow: "hidden",
                    clip: "rect(0 0 0 0)", whiteSpace: "nowrap" }}>{v}</span>
                  <DefectDescPreview text={v} />
                </>) : "—"}
              </span>) },
          // F-9：「用例数」= defect_case_link 的实时计数（后端 _counts() 的 group by，
          // services.py:214-224），0 就是真 0，画 0 不画 —。宽 80 取窄数字档实测：
          // 与 ID 列同档（列头 3 个汉字 ≈ 42px + 排序/内边距，数字两位内足够），
          // 90 那档留给带图标的列，这里没有图标。key 沿用 links（列偏好按 key 存，
          // 换 key 会让老用户的列设置对不上号）。
          { title: "用例数", dataIndex: "link_count", key: "links", width: 80, align: "center", defaultHidden: true },
          // D712：MS 第 8 列「创建时间」，此前 TP 没有这一列。与「更新时间」同为到分钟的时间、同宽 150。
          { title: "创建时间", key: "created", width: 150, defaultHidden: true, render: (_: unknown, r: DefectRow) => (
            <Typography.Text type="secondary" className="tp-text-sm" data-testid="defect-row-created">
              {fmtTime(r.created_at, { seconds: false }) ?? "—"}
            </Typography.Text>) },
          // D712：MS 第 9 列「更新时间」；回收站视图不画它（那两个位置换删除人/删除时间）。
          ...(shownRecycled ? [] : [{ title: "更新时间", key: "updat", width: 150, defaultHidden: true,
            render: (_: unknown, r: DefectRow) => (
              <Typography.Text type="secondary" className="tp-text-sm">
                {fmtTime(r.updated_at, { seconds: false }) ?? "—"}
              </Typography.Text>) }]),
          // D280：严重程度（null = 未评估画「—」，不冒充「一般」）。
          ...(narrowCols ? [] : [{ title: "严重程度", dataIndex: "severity", key: "severity", width: 88,
            render: (v: string | null) => (v
              ? <Tag color={severityMeta(v).color}
                  data-testid="defect-row-severity">{severityMeta(v).label}</Tag>
              : <span data-testid="defect-row-severity">—</span>) }]),
          ...(narrowCols ? [] : [{ title: "处理人", key: "handle", width: 96, render: (_: unknown, r: DefectRow) => (
            <span>{r.handle_user_name ?? memberName(r.handle_user_id)}</span>) }]),
          { title: "状态", dataIndex: "status", key: "status", width: 96, render: (v: string) => {
            const m = statusMeta(v);
            // 状态用点：缺陷流程是自定义图，"这一条到了哪一步"要一眼看出，不该先认色块
            return <StatusDot testId="defect-row-status" tone={toneOfTagColor(m.color)}>{flowLabel(flow, v)}</StatusDot>;
          } },
          { title: "优先级", dataIndex: "priority", key: "priority", width: 72, defaultHidden: true, render: (v: string) => (
            <span className={"tp-prio tp-prio--" + String(v).toLowerCase()}>{v}</span>) },
          // 以下为 MS IssueList 之外 TP 已有的扩展列（D712 保留能力，排后 + 默认收起）。
          { title: "平台状态", dataIndex: "platform_status", key: "platform_status", width: 110, defaultHidden: true,
            render: ((v: string | null | undefined) => (
              <span data-testid="defect-row-platform-status">{v ?? "—"}</span>
            )) },
          { title: "标签", dataIndex: "tags", key: "tags", width: 160, defaultHidden: true, render: (v: string[]) => (
            v.length ? v.map((t) => <Tag key={t}>{t}</Tag>) : <span>—</span>) },
          { title: "自定义字段", key: "custom", width: 200, defaultHidden: true, render: (_, r) => (
            <Typography.Text className="tp-text-sm" data-testid="defect-row-custom">
              {customText(r)}
            </Typography.Text>) },
          { title: "评论", dataIndex: "comment_count", key: "comments", width: 70, align: "center", defaultHidden: true },
          { title: "关注", key: "follow", width: 90, defaultHidden: true, render: (_, r) => (
            canUpdate ? (
              <Tooltip title={r.followed ? "取消关注" : "关注"}>
                <Button type="text" size="small" data-testid="defect-row-follow"
                  icon={<StarOutlined />}
                  style={r.followed ? { color: tpv.primary[600] } : undefined}
                  onClick={() => void toggleFollow(r)}>
                  {r.follower_count}
                </Button>
              </Tooltip>
            ) : <span>{r.follower_count}</span>) },
          // 回收站视图换两列（正常行没有「删除人」这个事实，画了就是说谎）
          ...(shownRecycled ? [
            { title: "删除人", key: "delby", width: 110, render: (_: unknown, r: DefectRow) => (
              r.recycled ? (r.delete_user_name ?? "—") : "—") },
            { title: "删除时间", key: "delat", width: 150, render: (_: unknown, r: DefectRow) => (
              r.recycled
                ? <Typography.Text type="secondary" className="tp-text-sm">
                    {fmtTime(r.delete_time, { seconds: false }) ?? "—"}
                  </Typography.Text>
                : <span>—</span>) },
          ] : [
            { title: "更新人", key: "updby", width: 100, defaultHidden: true, render: (_: unknown, r: DefectRow) => (
              r.updated_by_name ?? "—") },
          ]),
          // 对位 MeterSphere IssueList：默认列宽 150px，3 枚圆形图标按「编辑(primary) →
          // 复制(success) → 删除(danger)」排序；回收站行换恢复(primary)/彻底删除(danger)。
          // 原主操作「详情」改为标题链接（defect-row-open），不再占操作列。
          { title: "操作", key: "ops", width: 150, fixed: "right", render: (_, r) => {
            if (r.recycled) {
              const ops: RowOperatorItem[] = [
                ...(canUpdate ? [{
                  key: "restore", label: "恢复", icon: <UndoOutlined />, tone: "primary" as const,
                  testId: "defect-restore", onClick: () => void restoreOne(r),
                }] : []),
                ...(canDelete ? [{
                  key: "purge", label: "彻底删除", icon: <DeleteOutlined />, tone: "danger" as const,
                  testId: "defect-purge", onClick: () => { setPurge(r); setPurgeTitle(""); },
                }] : []),
              ];
              return <RowActions testId="defect-row-actions" operators={ops} />;
            }
            const ops: RowOperatorItem[] = [
              ...(canUpdate ? [{
                key: "edit", label: "编辑", icon: <EditOutlined />, tone: "primary" as const,
                testId: "defect-edit", onClick: () => openEdit(r),
              }] : []),
              // F-9：复制 = 用这一条的字段建一条**新**缺陷，所以它要的是 create 位而不是 update 位
              // （只持 create 没有 update 的人，看不见「编辑」但应该能复制）。回收站那半边没有这一项：
              // 已回收的单不是复制源，`defect_get` 对它回 404，详情抽屉都进不去。
              ...(canCreate ? [{
                key: "copy", label: "复制", icon: <CopyOutlined />, tone: "success" as const,
                testId: "defect-copy", onClick: () => openCopy(r),
              }] : []),
              ...(canDelete ? [{
                key: "del", label: "删除", icon: <DeleteOutlined />, tone: "danger" as const,
                testId: "defect-del",
                onClick: () => {
                  Modal.confirm({
                    centered: true, title: "把「" + r.title + "」放入回收站？",
                    content: "软删，可随时恢复；彻底删除需逐字确认标题。",
                    okText: "放入回收站", cancelText: "取消", okButtonProps: { danger: true },
                    onOk: async () => { await removeOne(r); },
                  });
                },
              }] : []),
            ];
            return <RowActions testId="defect-row-actions" operators={ops} />;
          } },
        ], colPref)}
        // 列宽合计（D712 新增「创建时间」150 后）：正常视图全列 2542，回收站视图 2552
        // （换入 删除人 110 / 删除时间 150，换出 更新人 100 / 更新时间 150）；改前为 2392 / 2402。
        // 两套视图列宽并集 2802（含 delby/delat，不属于任何单一视图）。
        // 默认首屏 7 个数据列 902 + 勾选列 88 = 990 ≤ 1440 下 .ant-table-content clientWidth 1188（真机量宽零溢出）。
        // 显式宽让表在卡内横向滚动。
        // 不给宽时 table-layout:fixed 会把「标题」压成一列竖排单字（2026-11-24 真机）。
        cardFooter={(
          <div className="tp-cardfoot">
            <Typography.Text type="secondary" className="tp-cardfoot-note tp-text-sm">
              {loadError ? "本次列表加载失败，本行计数不作数" : ""}
              {shownRecycled ? " · 回收站视图" : ""}
              「用例数」「评论」是实时计数
            </Typography.Text>
            <ListPager current={current} pageSize={pageSize} total={total}
              onPage={setCurrent} onPageSize={(s) => { setPageSize(s); setCurrent(1); }} />
          </div>
        )}
      />
      </ListPanel>

      <RowDetailDrawer
        open={preview !== null}
        onClose={closePreview}
        testId="defect-row-detail"
        title={preview?.title ?? ""}
        meta={preview ? `#${preview.num} · ${flowLabel(flow, preview.status)}` : undefined}
        fields={preview ? [
          { label: "状态", value: flowLabel(flow, preview.status) },
          { label: "优先级", value: preview.priority },
          { label: "严重程度", value: preview.severity ? severityMeta(preview.severity).label : "未评估" },
          { label: "处理人", value: preview.handle_user_name ?? memberName(preview.handle_user_id) },
          { label: "缺陷来源", value: preview.source ?? "—" },
          { label: "标签", value: preview.tags?.length ? preview.tags.join("、") : "—" },
          { label: "更新时间", value: fmtTime(preview.updated_at, { seconds: false }) ?? "—" },
        ] : []}
        onOpenFull={preview ? () => nav("/defects/" + preview.id) : undefined}
      />

      <DefectFormDrawer open={formOpen} editing={editing} copyFrom={copyFrom}
        draftRead={draftRead}
        projectId={pid} members={members}
        flow={flow} statusOptions={statusOptions}
        onClose={() => setFormOpen(false)} onSaved={() => void reload()} onCopied={handleCopied}
        // 建单成功 = 这份现场已经进了库（草稿正文也在缺陷正文里了），暂存的那一份可以销掉。
        // 只销键 + state，不动 ?draft（那一刻地址栏里早已没有它，见上面认参数的 effect）。
        onDraftUsed={() => { clearDefectDraft(draftRunId); setDraftRunId(null); }} />

      <ModalShell centered open={purge !== null} onCancel={() => { setPurge(null); setPurgeTitle(""); }}
        size="sm" title="彻底删除缺陷？" okText="我已确认，彻底删除" cancelText="取消"
        okButtonProps={{ danger: true, disabled: purgeTitle !== (purge?.title ?? ""), loading: purging }}
        onOk={() => void submitPurge()}>
        <Typography.Paragraph>
          「{purge?.title}」将被物理删除，<Typography.Text strong>无法恢复</Typography.Text>；
          它的评论、关注与关联用例记录会一并清掉。
        </Typography.Paragraph>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
          输入缺陷标题 <Typography.Text code>{purge?.title}</Typography.Text> 以确认。
        </Typography.Paragraph>
        <Input data-testid="defect-purge-confirm" value={purgeTitle} autoFocus
          placeholder={purge?.title} onChange={(e) => setPurgeTitle(e.target.value)} />
      </ModalShell>

      <ModalShell centered open={batchOpen} onCancel={() => setBatchOpen(false)} size="sm"
        title={"批量编辑标签（已选 " + selected.length + " 个）"}
        okText="应用" cancelText="取消" okButtonProps={{ loading: batchBusy }} onOk={() => void submitBatch()}>
        <Space direction="vertical" size={12} style={{ width: "100%" }}>
          <Select data-testid="defect-batch-action" value={batchAction} style={{ width: 200 }}
            onChange={(v) => setBatchAction(v as "add_tags" | "replace_tags")}
            options={[{ value: "add_tags", label: "追加标签" }, { value: "replace_tags", label: "覆盖标签" }]} />
          <Select mode="tags" style={{ width: "100%" }} value={batchTags} onChange={setBatchTags}
            maxCount={20} tokenSeparators={[",", "，"]} placeholder="回车创建标签" />
        </Space>
      </ModalShell>

      {/* D327：后端全有或全无，所以标题说的是事实而不是一句安慰话。 */}
      <ModalShell centered open={importErrs !== null} onCancel={() => setImportErrs(null)}
        footer={<Button type="primary" onClick={() => setImportErrs(null)}>知道了</Button>}
        size="md" data-testid="defect-import-errors" title="导入未通过（一行都没写入）">
        <Alert type="error" showIcon message={importErrs?.message ?? "导入失败"} />
        {importErrs && importErrs.rows.length > 0 && (
          <ul style={{ margin: "12px 0 0", paddingLeft: 18 }}>
            {importErrs.rows.slice(0, 12).map((e, i) => (
              <li key={i}><Typography.Text>第 {e.row} 行：{e.message}</Typography.Text></li>
            ))}
            {importErrs.rows.length > 12 && (
              <li><Typography.Text type="secondary">
                还有 {importErrs.rows.length - 12} 行错误未列出
              </Typography.Text></li>
            )}
          </ul>
        )}
      </ModalShell>

      {/* 缺口⑧：第三方平台同步。一期是占位实现——同步按钮会调后端，后端 stub 恒返回
          synced=0；弹窗里必须说实话（「一期为占位，同步不会真的拉取外部缺陷」），
          不许让人以为已经能连 Jira/Tapd。token 只进不出：表单里输完保存，界面永不回显。 */}
      <ModalShell centered open={platformOpen} onCancel={() => setPlatformOpen(false)}
        size="md" title="第三方平台同步" data-testid="defect-platform-modal"
        footer={<Space>
          <Button onClick={() => setPlatformOpen(false)}>关闭</Button>
          <Button data-testid="defect-platform-save" loading={platformBusy}
            onClick={() => void savePlatformConfig()}>保存配置</Button>
          <Button type="primary" data-testid="defect-platform-run" loading={platformBusy}
            disabled={!platforms.find((p) => p.name === platformSel)?.configured}
            onClick={() => void runPlatformSync()}>立即同步</Button>
        </Space>}>
        <Space direction="vertical" size={12} style={{ width: "100%" }}>
          <Alert type="info" showIcon
            message="一期为占位实现：平台适配器未接入真实接口，同步不会真的拉取外部缺陷，本次拉取条数会如实提示，不会伪造写入数据。" />
          {platformErr && <Alert type="error" showIcon message={platformErr} />}
          <div>
            <Typography.Text type="secondary">平台</Typography.Text>
            <Select data-testid="defect-platform-select" value={platformSel} style={{ width: "100%" }}
              onChange={setPlatformSel}
              options={platforms.map((p) => ({ value: p.name, label: p.label + (p.configured ? "（已配置）" : "") }))} />
          </div>
          <div>
            <Typography.Text type="secondary">平台地址</Typography.Text>
            <Input data-testid="defect-platform-url" value={platformUrl} style={{ width: "100%" }}
              placeholder="https://your-platform.example.com" onChange={(e) => setPlatformUrl(e.target.value)} />
          </div>
          <div>
            <Typography.Text type="secondary">令牌（保存后不再回显）</Typography.Text>
            <Input.Password data-testid="defect-platform-token" value={platformToken} style={{ width: "100%" }}
              placeholder="API Token / 私人令牌" onChange={(e) => setPlatformToken(e.target.value)} />
          </div>
          <div>
            <Typography.Text type="secondary">项目键</Typography.Text>
            <Input data-testid="defect-platform-key" value={platformKey} style={{ width: "100%" }}
              placeholder="如 PROJ / 项目 ID" onChange={(e) => setPlatformKey(e.target.value)} />
          </div>
          {platformResult && (
            <Alert type="success" showIcon
              message={platformResult.stub
                ? `同步完成：当前平台适配器未接入真实接口，本次拉取 ${platformResult.scanned ?? 0} 条`
                : `同步完成：新增 ${platformResult.created ?? 0}，更新 ${platformResult.updated ?? 0}`} />
          )}
        </Space>
      </ModalShell>
    </div>
  );
}

export default function DefectsPage() {
  const { project } = useAuth();
  return (
    <div data-testid="page-defects" className="tp-fill-stack">
      <PageHead title="缺陷管理"
        desc="测试跟踪的缺陷记录：工作流状态按状态图真校验，回收站独立于工作流状态。" />
      <ProjectGate>{project ? <DefectsList /> : null}</ProjectGate>
    </div>
  );
}
