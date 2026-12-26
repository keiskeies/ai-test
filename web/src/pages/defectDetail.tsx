// 缺陷详情（D191）：基本信息编辑 + 评论 + 关联用例 + 关注。
//
// 三个后端口径写在页面上：
// ① 状态下拉只列**当前状态允许的去向**（models.DEFECT_TRANSITIONS 的前端镜像）；真正的门禁
//    在后端（非法转移 409）。列表页的编辑弹窗不画状态——状态是详情页的事，避免两处各说一套。
// ② 评论只做两层：对顶层评论「回复」，回复下不再挂回复（后端 422 同尺）。
// ③ 关联用例的对象被删后**保留关联行并标缺失**（后端 case_exists=false），不悄悄消失。
import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Alert, Button, Divider, Input, Select, Space, Table, Tabs, Tag, Timeline, Tooltip, Typography, message, Modal } from "antd";
import ReactMarkdown from "react-markdown";
import { ArrowLeftOutlined, DeleteOutlined, ReloadOutlined, StarOutlined } from "../ui/icons";
import EmptyState from "../ui/EmptyState";
import { tpv } from "../theme";
import ProjectGate from "../layout/ProjectGate";
import DetailPage from "../ui/DetailPage";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr, get } from "../api/client";
import { fileApi } from "../api/filelib";
import { projectMetaApi, type TemplateDetail } from "../api/projectMeta";
import { objectChangeApi, type ObjectChangeRow } from "../api/objectChange";
import CustomFieldForm from "../ui/CustomFields";
import Attachments from "../ui/Attachments";
import {
  CASE_TYPE_LABELS, defectApi, defectFlowApi, flowAllowed, flowLabel, isDefectFlow, severityMeta,
  statusMeta, SEVERITY_OPTIONS,
  type DefectCaseOption, type DefectComment, type DefectFlow, type DefectLink, type DefectRow,
  type DefectPlatformTransitions,
} from "../api/defect";
import { fmtTime } from "../shared/timefmt";
import { useNarrowColumns } from "../shared/useNarrowColumns";
import ModalShell from "../ui/ModalShell";
import { SkeletonDetail } from "../ui/Skeleton";
import DefectSceneCard from "./defectSceneCard";

type MemberRow = { user_id: string; account: string | null; name: string | null };

/** 本域统一的富文本渲染（缺陷描述预览与评论共用；ReactMarkdown 渲染，不拼 HTML）。 */
function RichText({ text, testId }: { text: string; testId?: string }) {
  return (
    <div className="tp-md tp-text-sm" data-testid={testId}>
      <ReactMarkdown>{text}</ReactMarkdown>
    </div>
  );
}

function CommentNode({ c, canComment, meId, onReply, onChanged }: {
  c: DefectComment;
  canComment: boolean;
  meId: string;
  onReply: (c: DefectComment) => void;
  onChanged: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(c.content);
  const mine = c.created_by === meId;
  async function save(): Promise<void> {
    if (!text.trim()) { message.warning("评论不能为空"); return; }
    try {
      await defectApi.updateComment(c.defect_id, c.id, text.trim());
      setEditing(false);
      onChanged();
    } catch { /* client 已 toast */ }
  }
  async function remove(): Promise<void> {
    try {
      await defectApi.deleteComment(c.defect_id, c.id);
      message.success("评论已删除");
      onChanged();
    } catch { /* client 已 toast */ }
  }
  return (
    <div data-testid="defect-comment" style={{ padding: "8px 0", borderBottom: "1px solid " + tpv.bg.layout }}>
      <Space size={8} wrap>
        <Typography.Text strong data-testid="defect-comment-author">{c.created_by_name ?? c.created_by}</Typography.Text>
        {c.parent_id && c.reply_user_name && (
          <Typography.Text type="secondary" className="tp-text-sm">回复 @{c.reply_user_name}</Typography.Text>
        )}
        <Typography.Text type="secondary" className="tp-text-sm">
          {fmtTime(c.created_at) ?? "—"}
        </Typography.Text>
      </Space>
      {editing ? (
        <Space direction="vertical" size={6} style={{ width: "100%", marginTop: 6 }}>
          <Input.TextArea rows={3} value={text} onChange={(e) => setText(e.target.value)} />
          <Space>
            <Button size="small" type="primary" onClick={() => void save()}>保存</Button>
            <Button size="small" onClick={() => { setEditing(false); setText(c.content); }}>取消</Button>
          </Space>
        </Space>
      ) : (
        <>
          <div style={{ margin: "6px 0" }} data-testid="defect-comment-content">
            <RichText text={c.content} />
          </div>
          <Space size={4}>
            {canComment && !c.parent_id && (
              <Button size="small" type="link" onClick={() => onReply(c)}>回复</Button>
            )}
            {mine && canComment && (
              <>
                <Button size="small" type="link" onClick={() => setEditing(true)}>编辑</Button>
                <Button size="small" type="link" danger
                  onClick={() => {
                    Modal.confirm({
                      centered: true, title: "删除这条评论？",
                      content: c.children.length ? "它的回复会一并删除。" : "删除后无法恢复。",
                      okText: "删除", okButtonProps: { danger: true }, cancelText: "取消",
                      onOk: () => void remove(),
                    });
                  }}>
                  删除
                </Button>
              </>
            )}
          </Space>
        </>
      )}
      {c.children.length > 0 && (
        <div style={{ marginLeft: 24, marginTop: 4 }}>
          {c.children.map((child) => (
            <CommentNode key={child.id} c={child} canComment={canComment} meId={meId}
              onReply={onReply} onChanged={onChanged} />
          ))}
        </div>
      )}
    </div>
  );
}

function Detail({ id }: { id: string }) {
  const { project, user } = useAuth();
  const nav = useNavigate();
  const pid = project!.id;
  // D1077：窄档（≤1200）收掉本地自加的「挂入时间」列，保住 MS 的六列与名称可读宽度。
  // jsdom 的 matchMedia 桩 matches=false ⇒ 宽档，测试断的是含「挂入时间」的完整列集。
  const narrowLinkCols = useNarrowColumns("(max-width: 1200px)");
  const perms = patternsForProject(project, user?.is_system_admin);
  const canUpdate = can(perms, "defect:defect:update");
  const canComment = can(perms, "defect:defect:comment");
  const canLink = can(perms, "defect:link:update");

  const [row, setRow] = useState<DefectRow | null>(null);
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [comments, setComments] = useState<DefectComment[]>([]);
  const [links, setLinks] = useState<DefectLink[]>([]);
  const [tpl, setTpl] = useState<TemplateDetail | null>(null);
  const [custom, setCustom] = useState<Record<string, unknown>>({});
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState("P2");
  // D280：缺陷来源（自由文本）与严重程度（null = 未评估）
  const [source, setSource] = useState("");
  const [severity, setSeverity] = useState<string | null>(null);
  const [handle, setHandle] = useState<string | null>(null);
  const [status, setStatus] = useState("new");
  const [tags, setTags] = useState<string[]>([]);
  // D267：项目状态图（拉不到就按内置常量渲染去向下拉；保存时后端仍会校验）。
  const [flow, setFlow] = useState<DefectFlow | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveErr, setSaveErr] = useState<string | null>(null);

  const [commentText, setCommentText] = useState("");
  const [replyTo, setReplyTo] = useState<DefectComment | null>(null);
  const [commentBusy, setCommentBusy] = useState(false);

  const [linkOpen, setLinkOpen] = useState(false);
  const [linkType, setLinkType] = useState("scenario");
  const [linkKeyword, setLinkKeyword] = useState("");
  const [options, setOptions] = useState<DefectCaseOption[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [linkBusy, setLinkBusy] = useState(false);

  // 0135：附件关联已有文件（fileApi.linkAttachments；取消关联走现有附件卡「移除」= unlinkAttachment）。
  const canWriteAttach = can(perms, "file:attachment:create");
  const [attKey, setAttKey] = useState(0);
  const [relOpen, setRelOpen] = useState(false);
  const [relFiles, setRelFiles] = useState<{ id: string; name: string; blobId: string }[]>([]);
  const [relPicked, setRelPicked] = useState<string[]>([]);
  const [relBusy, setRelBusy] = useState(false);
  const [relErr, setRelErr] = useState<string | null>(null);
  // 0135：平台状态流转只读面（适配器 transitions；占位适配器为空表，只展示已同步平台状态）。
  const [pt, setPt] = useState<DefectPlatformTransitions | null>(null);

  // D344：对象变更时间线（谁在什么时候把什么从 A 改成 B）。只读，随详情页加载拉一次；
  // 保存后重拉一次（save 里调），让「刚才那次改了什么」当场可见。
  const [history, setHistory] = useState<ObjectChangeRow[]>([]);

  const loadHistory = useCallback(async () => {
    try {
      const r = await objectChangeApi.list(pid, "defect", id, 1, 100);
      setHistory(r.items);
    } catch { setHistory([]); }
  }, [pid, id]);
  useEffect(() => { void loadHistory(); }, [loadHistory]);


  const load = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const [d, cs, ls, ms] = await Promise.all([
        defectApi.get(pid, id),
        defectApi.comments(pid, id),
        defectApi.links(pid, id),
        get<{ items: MemberRow[] }>("/projects/" + encodeURIComponent(pid) + "/members", { silent: true })
          .catch(() => ({ items: [] as MemberRow[] })),
      ]);
      setRow(d);
      setComments(cs.items);
      setLinks(ls.items);
      setMembers(ms.items);
      setCustom(d.custom_fields ?? {});
      const t = await projectMetaApi.template(pid, d.template_id).catch(() => null);
      setTpl(t);
      setTitle(d.title);
      setDescription(d.description ?? "");
      setPriority(d.priority);
      setSource(d.source ?? "");
      setSeverity(d.severity ?? null);
      setHandle(d.handle_user_id);
      setStatus(d.status);
      setTags(d.tags);
    } catch (e) {
      setErr(e instanceof ApiErr ? e.message : "缺陷详情加载失败");
    } finally { setLoading(false); }
  }, [pid, id]);
  useEffect(() => { void load(); }, [load]);

  // 平台状态流转是附属信息：失败不拖垮详情（保持 null → 不渲染该卡）。
  useEffect(() => {
    let alive = true;
    defectApi.platformTransitions(pid, id)
      .then((out) => { if (alive) setPt(out); })
      .catch(() => { if (alive) setPt(null); });
    return () => { alive = false; };
  }, [pid, id]);

  async function openRelateFiles(): Promise<void> {
    setRelOpen(true); setRelPicked([]); setRelErr(null);
    try {
      const out = await fileApi.list({ project_id: pid, current: 1, size: 100 });
      setRelFiles((out.items ?? []).map((f) => ({
        id: f.id, name: f.name, blobId: f.blob?.id ?? "",
      })).filter((f) => f.blobId));
    } catch (e) {
      setRelFiles([]);
      setRelErr(e instanceof ApiErr ? e.message : "文件库列表没取到");
    }
  }

  async function submitRelateFiles(): Promise<void> {
    if (!row || relPicked.length === 0) return;
    setRelBusy(true);
    try {
      const out = await fileApi.linkAttachments(pid, "bug", row.id, relPicked);
      message.success("已关联 " + out.created + " 个文件" + (out.skipped ? "（跳过重复 " + out.skipped + "）" : ""));
      setRelOpen(false); setRelPicked([]);
      setAttKey((k) => k + 1); // 重挂附件卡重新拉取列表（不改共享组件接口）
    } catch { /* client 已 toast */ } finally { setRelBusy(false); }
  }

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

  async function save(): Promise<void> {
    if (!row) return;
    if (!title.trim()) { message.warning("标题必填"); return; }
    setSaving(true);
    setSaveErr(null);
    try {
      const out = await defectApi.update(row.id, {
        project_id: pid, title: title.trim(), description, description_set: true,
        priority, handle_user_id: handle, handle_user_set: true, status, tags,
        // D280：清空来源/退回未评估也要发得出去（哨兵三态）
        source: source.trim() || null, source_set: true,
        severity, severity_set: true,
        ...(tpl ? { custom_fields: custom } : {}),
      });
      setRow(out);
      setStatus(out.status);
      setSource(out.source ?? "");
      setSeverity(out.severity ?? null);
      void loadHistory();
      message.success("已保存");
    } catch (e) {
      if (e instanceof ApiErr) setSaveErr(e.message);
    } finally { setSaving(false); }
  }

  async function toggleFollow(): Promise<void> {
    if (!row) return;
    try {
      const out = row.followed
        ? await defectApi.unfollow(pid, row.id)
        : await defectApi.follow(pid, row.id);
      setRow({ ...row, followed: out.following, follower_count: out.follower_count });
    } catch { /* client 已 toast */ }
  }

  async function submitComment(): Promise<void> {
    if (!row) return;
    if (!commentText.trim()) { message.warning("评论不能为空"); return; }
    setCommentBusy(true);
    try {
      await defectApi.addComment(pid, row.id, commentText.trim(), replyTo?.id ?? null);
      setCommentText(""); setReplyTo(null);
      const cs = await defectApi.comments(pid, row.id);
      setComments(cs.items);
      setRow({ ...row, comment_count: row.comment_count + 1 });
    } catch { /* client 已 toast */ }
    finally { setCommentBusy(false); }
  }

  // type 显式入参：打开弹窗时 setLinkType 与本次请求发生在同一批事件里，读 state 会拿到
  // 上一次的旧值——「上次选了 UI 用例、这次重开显示场景」却请求了 UI 候选就是两套真相。
  async function searchOptions(kw?: string, type: string = linkType): Promise<void> {
    if (!row) return;
    try {
      const r = await defectApi.candidates(pid, row.id, type, kw || undefined, 1, 50);
      setOptions(r.items);
    } catch { setOptions([]); }
  }

  async function submitLinks(): Promise<void> {
    if (!row || picked.length === 0) return;
    setLinkBusy(true);
    try {
      const out = await defectApi.addLinks(pid, row.id, linkType, picked);
      message.success("已关联 " + out.created + " 条" + (out.skipped ? "（跳过 " + out.skipped + " 条重复）" : ""));
      setLinkOpen(false); setPicked([]); setLinkKeyword("");
      const ls = await defectApi.links(pid, row.id);
      setLinks(ls.items);
      setRow({ ...row, link_count: ls.total });
    } catch { /* client 已 toast */ }
    finally { setLinkBusy(false); }
  }

  async function removeLink(l: DefectLink): Promise<void> {
    if (!row) return;
    try {
      await defectApi.removeLink(pid, row.id, l.id);
      const ls = await defectApi.links(pid, row.id);
      setLinks(ls.items);
      setRow({ ...row, link_count: ls.total });
      message.success("已取消关联");
    } catch { /* client 已 toast */ }
  }

  if (loading) return <SkeletonDetail rows={4} />;
  if (err || !row) {
    return (
      <Alert type="error" showIcon data-testid="defect-detail-load-error"
        message="缺陷详情没取到" description={err ?? "缺陷不存在或已被删除"} />
    );
  }

  const statusChoices = flowAllowed(flow, row.status);
  return (
    /* 面包屑尾节点只报页面类型（实体名在正文卡里）。 */
    <DetailPage testId="page-defect-detail" title="缺陷详情" actions={<>
        <Button icon={<ArrowLeftOutlined />} onClick={() => nav("/defects")}>返回列表</Button>
        {/* D890：MS 缺陷详情是「右上 返回 / 保存」的编辑态；保存钮从表单底部搬到顶栏，
            data-testid 与 onClick 一字不动（只读成员仍然不渲染 —— 门在 canUpdate）。 */}
        {canUpdate && (
          <Button type="primary" data-testid="defect-detail-save" loading={saving}
            onClick={() => void save()}>
            保存
          </Button>
        )}
        <Button icon={<ReloadOutlined />} onClick={() => void load()}>刷新</Button>
        {canUpdate && (
          <Button data-testid="defect-detail-follow"
            icon={<StarOutlined />}
            type={row.followed ? "primary" : "default"}
            onClick={() => void toggleFollow()}>
            {row.followed ? "已关注" : "关注"}（{row.follower_count}）
          </Button>
        )}
        <Typography.Text type="secondary" className="tp-text-sm" data-testid="defect-detail-num">
          编号 {row.num}
        </Typography.Text>
      <Typography.Text type="secondary" className="tp-text-sm">
        创建于 {fmtTime(row.created_at) ?? "—"} · 更新于 {fmtTime(row.updated_at) ?? "—"}
      </Typography.Text>
    </>}>

      {/* D302：回收站态。缺陷详情此前根本不显示这一轴（列表有「回收站」视图、详情却与正常缺陷
          长得一模一样），于是在回收站里点进一条，看不出它已经不在活跃列表里。 */}
      {row.recycled && (
        <Alert type="warning" showIcon data-testid="defect-detail-recycled" style={{ marginBottom: 12 }}
          message="这条缺陷在回收站"
          description={"删除人 " + (row.delete_user_name ?? "—")
            + "，删除于 " + (fmtTime(row.delete_time) ?? "—")
            + "。恢复或彻底删除请回列表的「回收站」视图操作；工作流状态不受进出回收站影响。"} />
      )}

      <div className="tp-card tp-card--pad tp-card--gap">
        <Typography.Title level={4} style={{ marginTop: 0 }} data-testid="defect-detail-title">
          {row.title}
        </Typography.Title>
        <Space size={12} wrap>
          <Tag color={statusMeta(row.status).color}>{flowLabel(flow, row.status)}</Tag>
          <Tag color="default">{row.priority}</Tag>
          {/* D280：严重程度（未评估不画标签，不冒充「一般」）与来源 */}
          {row.severity && (
            <Tag color={severityMeta(row.severity).color} data-testid="defect-detail-severity">
              {severityMeta(row.severity).label}
            </Tag>
          )}
          {row.source && <Tag data-testid="defect-detail-source">{row.source}</Tag>}
          {row.tags.map((t) => <Tag key={t}>{t}</Tag>)}
        </Space>
        <Divider style={{ margin: "12px 0" }} />
        {/* D726：MS IssueEditDetail 用 ms-form-divider「基础信息」把标题/状态头与表单隔开；
            本仓此前 Divider 后直接接字段，无分区名。只加一行小节标题，标题 level4 与 testid 不动。 */}
        {/* D890：基础信息区按 MS IssueEditDetail 重排（截图 ms-defect-detail2.png 100–370px）：
            * 标题 标签在左 + 整行输入框；下一行三列 * 严重程度 / * 处理人 / * 状态；
            再下一行 * 缺陷内容 标签在左 + 整块编辑区。MS 没有的 优先级/缺陷来源/标签 不删，
            沿用同一套「标签在左」网格排在第二行（不丢本站独有可写位）。
            每个字段的 data-testid、取值与 onChange 一字未动，只改排版。 */}
        {/* D890：MS IssueEditDetail（截图 ms-defect-detail2.png）的分区头 = 左缘主色竖条 + 区名。
            原来是 h5 裸标题；h5 与 testid 保留，仅套上同款分区头。 */}
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12 }}>
          <span aria-hidden="true" style={{ width: 3, height: 14, borderRadius: "var(--tp-radius-xs)", background: "var(--tp-primary-600)", flex: "0 0 auto" }} />
          <Typography.Title level={5} style={{ margin: 0 }} data-testid="defect-detail-basic-section">
            基础信息
          </Typography.Title>
        </div>
        <Space direction="vertical" size={14} style={{ width: "100%" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <label htmlFor="defect-detail-title-input" style={{ width: 96, flex: "0 0 auto", textAlign: "right" }}>
              <span aria-hidden="true" style={{ color: tpv.func.error, marginRight: 4 }}>*</span>
              <Typography.Text>标题</Typography.Text>
            </label>
            <Input id="defect-detail-title-input" data-testid="defect-detail-title-input" maxLength={255} value={title}
              disabled={!canUpdate} onChange={(e) => setTitle(e.target.value)} />
          </div>
          {/* 三列等分：MS 三列各自是「标签 + 控件」，标签定宽 78、控件吃满剩余（grid 1fr 三列）。 */}
          <div style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) minmax(0,1fr) minmax(0,1fr)", gap: 16 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
              <label htmlFor="defect-detail-severity-select" style={{ width: 78, flex: "0 0 auto", textAlign: "right" }}>
                <span aria-hidden="true" style={{ color: tpv.func.error, marginRight: 4 }}>*</span>
                <Typography.Text>严重程度</Typography.Text>
              </label>
              <Select id="defect-detail-severity-select" data-testid="defect-detail-severity-select" style={{ flex: 1, minWidth: 0 }} allowClear
                value={severity ?? undefined} disabled={!canUpdate} placeholder="未评估"
                onChange={(v) => setSeverity(v ?? null)} options={SEVERITY_OPTIONS} />
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
              <label htmlFor="defect-detail-handle-select" style={{ width: 78, flex: "0 0 auto", textAlign: "right" }}>
                <span aria-hidden="true" style={{ color: tpv.func.error, marginRight: 4 }}>*</span>
                <Typography.Text>处理人</Typography.Text>
              </label>
              <Select id="defect-detail-handle-select" data-testid="defect-detail-handle-select" style={{ flex: 1, minWidth: 0 }} allowClear value={handle ?? undefined}
                disabled={!canUpdate} placeholder="未指派"
                onChange={(v) => setHandle(v ?? null)}
                options={members.map((m) => ({ value: m.user_id, label: m.name ?? m.account ?? m.user_id }))} />
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
              <label htmlFor="defect-detail-status" style={{ width: 78, flex: "0 0 auto", textAlign: "right" }}>
                <span aria-hidden="true" style={{ color: tpv.func.error, marginRight: 4 }}>*</span>
                <Typography.Text>状态</Typography.Text>
              </label>
              <Select id="defect-detail-status" data-testid="defect-detail-status" style={{ flex: 1, minWidth: 0 }} value={status}
                disabled={!canUpdate}
                onChange={(v) => setStatus(String(v))}
                options={statusChoices.map((v) => ({ value: v, label: flowLabel(flow, v) }))} />
            </div>
          </div>
          {statusChoices.length <= 1 && (
            <Typography.Text type="secondary" className="tp-text-sm" style={{ marginTop: -8 }}>（终态，无可转移去向）</Typography.Text>
          )}
          <div style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) minmax(0,1fr) minmax(0,1fr)", gap: 16 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
              <label htmlFor="defect-detail-priority" style={{ width: 78, flex: "0 0 auto", textAlign: "right" }}><Typography.Text>优先级</Typography.Text></label>
              <Select id="defect-detail-priority" style={{ flex: 1, minWidth: 0 }} value={priority} disabled={!canUpdate}
                onChange={(v) => setPriority(String(v))}
                options={["P0", "P1", "P2", "P3"].map((v) => ({ value: v, label: v }))} />
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
              <label htmlFor="defect-detail-source-input" style={{ width: 78, flex: "0 0 auto", textAlign: "right" }}><Typography.Text>缺陷来源</Typography.Text></label>
              <Input id="defect-detail-source-input" data-testid="defect-detail-source-input" style={{ flex: 1, minWidth: 0 }} maxLength={64}
                value={source} disabled={!canUpdate} placeholder="如「客户反馈」"
                onChange={(e) => setSource(e.target.value)} />
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
              <label htmlFor="defect-detail-tags" style={{ width: 78, flex: "0 0 auto", textAlign: "right" }}><Typography.Text>标签</Typography.Text></label>
              <Select id="defect-detail-tags" mode="tags" style={{ flex: 1, minWidth: 0 }} value={tags} disabled={!canUpdate}
                maxCount={20} tokenSeparators={[",", "，"]} onChange={setTags} />
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
            <label htmlFor="defect-detail-description" style={{ width: 96, flex: "0 0 auto", textAlign: "right", paddingTop: 4 }}>
              <span aria-hidden="true" style={{ color: tpv.func.error, marginRight: 4 }}>*</span>
              <Typography.Text>缺陷内容</Typography.Text>
            </label>
            <div style={{ flex: 1, minWidth: 0 }}>
              <Input.TextArea id="defect-detail-description" data-testid="defect-detail-description" rows={4} value={description}
                disabled={!canUpdate} onChange={(e) => setDescription(e.target.value)} />
              {/* 本域统一富文本渲染：编辑仍是 Markdown 文本，展示走 RichText（描述与评论同一组件）。 */}
              {description.trim() && (
                <div data-testid="defect-detail-description-preview"
                  style={{ marginTop: 8, padding: 8, background: tpv.bg.layout,
                    borderRadius: "var(--tp-radius-md)" }}>
                  <Typography.Text type="secondary" className="tp-text-sm">预览</Typography.Text>
                  <RichText text={description} />
                </div>
              )}
            </div>
          </div>
          {saveErr && <Alert type="error" showIcon data-testid="defect-detail-save-error" message={saveErr} />}
          {/* D890：保存钮上移到顶栏（MS 是右上「返回 / 保存」）。本卡片不再重复摆一枚。 */}
        </Space>
      </div>
      <div className="tp-card tp-card--pad tp-card--gap">
        <Typography.Title level={5} style={{ marginTop: 0 }} data-testid="defect-custom-section">
          自定义字段{tpl ? "（模板：" + tpl.name + "）" : ""}
        </Typography.Title>
        {tpl ? (
          <CustomFieldForm fields={tpl.fields} values={custom} onChange={setCustom}
            members={members} disabled={!canUpdate} />
        ) : (
          <Typography.Text type="secondary" className="tp-text-sm">
            模板字段没取到；保存时不会提交自定义字段
          </Typography.Text>
        )}
      </div>

      {/* S-1 / D682：执行现场。放在附件之前、自定义字段之后 —— 它是「这条缺陷说的那次失败
          长什么样」，读的顺序应在正文之后、附属档案之前。五种状态（无现场 / 在 / 已过保留期 /
          run 已删 / 无执行读位）的判法与文案都在组件里；无读位时它自己返回 null 不占位。 */}
      <DefectSceneCard projectId={pid} defectId={row.id} />



      {/* 0135：第三方平台身份与平台状态流转只读面（local 缺陷不渲染该卡；无平台数据也不画假空）。 */}
      {pt && pt.platform && (
        <div className="tp-card tp-card--pad tp-card--gap" data-testid="defect-platform-card">
          <Typography.Title level={5} style={{ marginTop: 0 }}>第三方平台</Typography.Title>
          <Space direction="vertical" size={6} style={{ width: "100%" }}>
            <Space size={8} wrap>
              <Tag data-testid="defect-platform-name">{pt.platform}</Tag>
              {pt.external_key && <Typography.Text className="tp-text-sm">外部单号 {pt.external_key}</Typography.Text>}
              <span data-testid="defect-platform-status">
                平台状态：
                {pt.platform_status
                  ? <Tag>{pt.platform_status}</Tag>
                  : <Typography.Text type="secondary" className="tp-text-sm">未同步（—）</Typography.Text>}
              </span>
              <Tag color={pt.configured ? "green" : "default"}>
                {pt.configured ? "本项目已配置该平台" : "本项目未配置该平台连接"}
              </Tag>
            </Space>
            {pt.transitions.length > 0 ? (
              <Space size={6} wrap data-testid="defect-platform-transitions">
                <Typography.Text className="tp-text-sm">平台可流转：</Typography.Text>
                {pt.transitions.map((t, i) => (
                  <Tag key={t.from_key + "->" + t.to_key + i}>
                    {t.from_key} → {t.to_key}
                  </Tag>
                ))}
              </Space>
            ) : (
              <Typography.Text type="secondary" className="tp-text-sm"
                data-testid="defect-platform-transitions-empty">
                暂无可流转的平台状态（{pt.note}）
              </Typography.Text>
            )}
          </Space>
        </div>
      )}

      {/* D891：MS 缺陷详情把次要信息收在「其他信息」三页签（关联用例 / 附件 / 评论，截图
          ms-defect-detail2.png 390–560px）。本地原先三张纵向卡片 → 同一个 Tabs 容器，
          卡片内部的字段、data-testid、请求与空态一字不动；forceRender 保证三页签照旧进页就渲染，
          既有 testid 断言（如 attachments / defect-comment-input）不因当前激活页签而扑空。 */}
      <div className="tp-card tp-card--pad tp-card--gap" data-testid="defect-other-info">
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
          <span aria-hidden="true" style={{ width: 3, height: 14, borderRadius: "var(--tp-radius-xs)", background: "var(--tp-primary-600)", flex: "0 0 auto" }} />
          <Typography.Title level={5} style={{ margin: 0 }}>其他信息</Typography.Title>
        </div>
        <Tabs
          data-testid="defect-other-tabs"
          defaultActiveKey="links"
          items={[
            { key: "links", forceRender: true,
              label: <span data-testid="defect-tab-links">关联用例</span>,
              children: (
                <div data-testid="defect-other-links">
  {/* D1075：MS 缺陷详情「其他信息 → 关联用例」是一张 ms-table（截图 ms-defect-detail2.png）：
      顶部主色「关联用例」按钮 + 无勾选列；行内红色删除钮。
      D1077：后端 defect_link_list 按表名反射只读 join 回 priority / module_id /
      module_path / project_name（不落库），列序对齐 MS TestCaseIssueList.vue：
      ID → 名称 → 用例等级 → 类型 → 所属模块 → 所属项目 →（本地原有）挂入时间 → 删除钮。
      所属模块按 MS 的 nodePath 口径只画「/父/子」，**不拼项目名**（该项目名是独立
      projectName 列，见 MS TestCaseService.setNodePath / addProjectName）；没有值画「—」。
      列头与行 testid 沿用原锚点：defect-link-add / defect-link-remove / defect-link-row。 */}
  <Space style={{ marginBottom: 8 }} wrap>
    <Typography.Title level={5} style={{ margin: 0 }}>关联用例（{links.length}）</Typography.Title>
    {canLink && (
      <Button type="primary" data-testid="defect-link-add"
        onClick={() => { setLinkOpen(true); setPicked([]); setLinkType("scenario"); setLinkKeyword("");
          void searchOptions(undefined, "scenario"); }}>
        关联用例
      </Button>
    )}
  </Space>
  {links.length === 0 ? <EmptyState compact title="尚未关联用例" /> : (
    <Table<DefectLink>
      size="small"
      rowKey="id"
      pagination={false}
      dataSource={links}
      onRow={() => ({ "data-testid": "defect-link-row" } as React.HTMLAttributes<HTMLTableRowElement>)}
      columns={[
        { title: "ID", dataIndex: "case_id", key: "case_id", width: 128, ellipsis: true,
          render: (v: string) => <Tooltip title={v}><span className="tp-text-sm">{v}</span></Tooltip> },
        { title: "名称", dataIndex: "case_name", key: "case_name", ellipsis: true,
          render: (_: string | null, l: DefectLink) => l.case_exists
            ? (l.case_name ?? l.case_id)
            : (
              <Tooltip title="对象已被删除；关联行保留以如实记录当时挂过什么">
                <Typography.Text type="secondary">对象已不存在（{l.case_id.slice(0, 8)}）</Typography.Text>
              </Tooltip>
            ) },
        { title: "用例等级", dataIndex: "priority", key: "priority", width: 80,
          render: (v: string | null | undefined) => v
            ? <span className={"tp-prio tp-prio--" + String(v).toLowerCase()}>{v}</span>
            : <Typography.Text type="secondary">—</Typography.Text> },
        { title: "类型", dataIndex: "case_type", key: "case_type", width: 96,
          render: (v: string) => <Tag>{CASE_TYPE_LABELS[v] ?? v}</Tag> },
        { title: "所属模块", dataIndex: "module_path", key: "module_path", width: 140, ellipsis: true,
          render: (v: string | null | undefined) => v
            ? <span className="tp-text-sm">{"/" + v}</span>
            : <Typography.Text type="secondary">—</Typography.Text> },
        { title: "所属项目", dataIndex: "project_name", key: "project_name", width: 104, ellipsis: true,
          // 项目名只认后端该行的 project_name：缺失对象时后端会给 null，不能拿当前项目名回填
          // （那会把已删对象说成还在本项目里）。
          render: (v: string | null | undefined) => v
            ? <span className="tp-text-sm">{v}</span>
            : <Typography.Text type="secondary">—</Typography.Text> },
        ...(narrowLinkCols ? [] : [{ title: "挂入时间", dataIndex: "created_at", key: "created_at", width: 128,
          render: (v: string | null) => (
            <Typography.Text type="secondary" className="tp-text-sm">
              {fmtTime(v, { seconds: false }) ?? "—"}
            </Typography.Text>) }]),
        ...(canLink ? [{ title: "", key: "ops", width: 56,
          render: (_: unknown, l: DefectLink) => (
            <Tooltip title="取消关联">
              <Button size="small" type="text" danger icon={<DeleteOutlined />}
                aria-label="取消关联" data-testid="defect-link-remove"
                onClick={() => void removeLink(l)} />
            </Tooltip>) }] : []),
      ]}
    />
  )}
                </div>
              ) },
            { key: "attachments", forceRender: true,
              label: <span data-testid="defect-tab-attachments">附件</span>,
              children: (
                <div data-testid="defect-other-attachments">
  <Space style={{ marginBottom: 8 }} wrap>
    <Typography.Title level={5} style={{ margin: 0 }}>附件</Typography.Title>
    {canWriteAttach && (
      <Button size="small" data-testid="defect-attach-relate-open"
        onClick={() => void openRelateFiles()}>关联已有文件</Button>
    )}
  </Space>
  <Attachments key={attKey} projectId={pid} targetType="bug" targetId={row.id}
    canWrite={canWriteAttach}
    canDelete={can(perms, "file:attachment:delete")} />
                </div>
              ) },
            { key: "comments", forceRender: true,
              label: <span data-testid="defect-tab-comments">评论</span>,
              children: (
                <div data-testid="defect-other-comments">
  <Typography.Title level={5} style={{ marginTop: 0 }}>评论（{row.comment_count}）</Typography.Title>
  {replyTo && (
    <Typography.Text type="secondary" className="tp-text-sm" data-testid="defect-reply-to">
      正在回复 @{replyTo.created_by_name ?? replyTo.created_by}
      <Button size="small" type="link" onClick={() => setReplyTo(null)}>取消</Button>
    </Typography.Text>
  )}
  {comments.length === 0 ? <EmptyState compact title="还没有评论" /> : (
    <div data-testid="defect-comment-list">
      {comments.map((c) => (
        <CommentNode key={c.id} c={c} canComment={canComment} meId={user?.id ?? ""}
          onReply={setReplyTo} onChanged={() => void load()} />
      ))}
    </div>
  )}
  {canComment && (
    <Space direction="vertical" size={6} style={{ width: "100%", marginTop: 12 }}>
      <Input.TextArea data-testid="defect-comment-input" rows={3} value={commentText}
        placeholder={replyTo ? "回复 @" + (replyTo.created_by_name ?? replyTo.created_by) : "写评论"}
        onChange={(e) => setCommentText(e.target.value)} />
      <Button type="primary" data-testid="defect-comment-submit" loading={commentBusy}
        onClick={() => void submitComment()}>
        发表评论
      </Button>
    </Space>
  )}
                </div>
              ) },
          ]}
        />
      </div>

      {/* D302：档案（谁建的、谁最后改的）。缺陷详情原来只有两个时间戳、没有人——
          出了分歧时「谁改的」正是第一个要问的，而 payload 里 created_by_name /
          updated_by_name 一直都有。 */}
      <div className="tp-card tp-card--pad tp-card--gap">
        <Typography.Title level={5} style={{ marginTop: 0 }}>档案</Typography.Title>
        <Typography.Text type="secondary" className="tp-text-sm" style={{ display: "block" }}
          data-testid="defect-detail-created-by">
          创建：{row.created_by_name ?? "—"} · {fmtTime(row.created_at) ?? "—"}
        </Typography.Text>
        <Typography.Text type="secondary" className="tp-text-sm" style={{ display: "block" }}
          data-testid="defect-detail-updated-by">
          最后更新：{row.updated_by_name ?? "—"} · {fmtTime(row.updated_at) ?? "—"}
        </Typography.Text>
        {row.recycled && (
          <Typography.Text type="secondary" className="tp-text-sm" style={{ display: "block" }}>
            删除：{row.delete_user_name ?? "—"} · {fmtTime(row.delete_time) ?? "—"}
          </Typography.Text>
        )}
      </div>

      {/* D344：变更历史（对象变更时间线）。append-only 流水，按 seq 倒序；actor 只存 id，
          名字在本页成员里解，解不出就报 id 前段——不演成「某个人」。空态：这条缺陷
          还从没被改过（或改动未触发写腿），如实空，不造一条。 */}
      <div className="tp-card tp-card--pad tp-card--gap">
        <Typography.Title level={5} style={{ marginTop: 0 }} data-testid="defect-history-title">
          变更历史（{history.length}）
        </Typography.Title>
        {history.length === 0 ? (
          <EmptyState compact testId="defect-history-empty" title="暂无变更记录" />
        ) : (
          <Timeline data-testid="defect-history"
            items={history.map((h) => {
              const actor = h.actor_id
                ? (members.find((m) => m.user_id === h.actor_id)?.name ?? h.actor_id.slice(0, 8))
                : "系统";
              return {
                key: h.id,
                children: (
                  <Space direction="vertical" size={2} style={{ width: "100%" }} data-testid="defect-history-row">
                    <Space size={8} wrap>
                      <Typography.Text strong>{h.action}</Typography.Text>
                      <Typography.Text type="secondary" className="tp-text-sm">
                        {actor} · {fmtTime(h.ts) ?? "—"}
                      </Typography.Text>
                    </Space>
                    {(h.changes ?? []).map((c, i) => (
                      <Typography.Text key={i} className="tp-text-sm" data-testid="defect-history-change">
                        {c.field}：{JSON.stringify(c.from ?? "∅")} → {JSON.stringify(c.to ?? "∅")}
                      </Typography.Text>
                    ))}
                  </Space>
                ),
              };
            })}
          />
        )}
      </div>



      <ModalShell centered open={linkOpen} onCancel={() => setLinkOpen(false)} size="md"
        title="关联用例" okText={"关联" + (picked.length ? "（" + picked.length + "）" : "")}
        cancelText="取消" okButtonProps={{ loading: linkBusy, disabled: picked.length === 0 }}
        onOk={() => void submitLinks()}>
        <Space direction="vertical" size={10} style={{ width: "100%" }}>
          <Space wrap>
            <Select data-testid="defect-link-type" value={linkType} style={{ width: 140 }}
              onChange={(v) => { setLinkType(String(v)); setPicked([]); void searchOptions(undefined, String(v)); }}
              options={Object.entries(CASE_TYPE_LABELS).map(([value, label]) => ({ value, label }))} />
            <Input.Search placeholder="按名称搜索" allowClear style={{ width: 240 }}
              value={linkKeyword} onChange={(e) => setLinkKeyword(e.target.value)}
              onSearch={(v) => void searchOptions(v)} />
          </Space>
          {options.length === 0 ? (
            // D417：被名称搜索筛空 ⇒ 挂「清除名称搜索」：清 keyword 并按当前类型无关键词重查
            // （同一个 searchOptions 处理函数，不是第二扇门；口径同 CaseList.tsx:804「清除筛选」）。
            // 没有关键词时空态不挂把手是正当的：候选确实取完了（标题里「已关联的不会重复出现」
            // 就是说这件事的口径句），而「换类型」的 Select（defect-link-type）常驻在这枚空态
            // 正上方，同视图无条件渲染，不再画第二枚。
            <EmptyState compact variant="filtered" title="没有可关联的用例（已关联的不会重复出现）"
              primary={linkKeyword.trim() ? (
                <Button size="small" data-testid="defect-link-clear"
                  onClick={() => { setLinkKeyword(""); void searchOptions(undefined); }}>清除名称搜索</Button>
              ) : undefined} />
          ) : (
            <Select mode="multiple" style={{ width: "100%" }} value={picked} onChange={setPicked}
              placeholder="选择要关联的用例" optionFilterProp="label"
              options={options.map((o) => ({ value: o.id, label: o.name }))} />
          )}
        </Space>
      </ModalShell>

      {/* 0135：关联已有文件（列文件库现有文件 → linkAttachments 挂到本缺陷；取消关联在附件卡「移除」）。 */}
      <ModalShell centered open={relOpen} onCancel={() => setRelOpen(false)} size="md"
        title="关联已有文件" okText={"关联" + (relPicked.length ? "（" + relPicked.length + "）" : "")}
        cancelText="取消" okButtonProps={{ loading: relBusy, disabled: relPicked.length === 0 }}
        onOk={() => void submitRelateFiles()}>
        <Space direction="vertical" size={10} style={{ width: "100%" }}>
          {relErr && <Alert type="error" showIcon message={relErr} />}
          {relFiles.length === 0 && !relErr ? (
            <EmptyState compact title="文件库里还没有可关联的文件" />
          ) : (
            <Select mode="multiple" style={{ width: "100%" }} value={relPicked} onChange={setRelPicked}
              placeholder="选择文件库里的文件" optionFilterProp="label"
              options={relFiles.map((f) => ({ value: f.blobId, label: f.name }))} />
          )}
          <Typography.Text type="secondary" className="tp-text-sm">
            关联的是文件内容（重复关联会被跳过）；取消关联请在附件卡逐条「移除」。
          </Typography.Text>
        </Space>
      </ModalShell>
    </DetailPage>
  );
}

export default function DefectDetailPage() {
  const { id } = useParams();
  const { project } = useAuth();
  return (
    <ProjectGate>
      {project && id ? <Detail id={id} /> : null}
    </ProjectGate>
  );
}
