// 功能用例详情（D193 建页；D301 按 MS 的「内容为主 + 属性/评审在侧」重排）。
//
// D301 这一刀补的是**一处真缺口**，不只是布局：前置条件 / 步骤 / 备注 / 用例状态
// 这四项在列表页的抽屉里能改，详情页却一个字都不显示——点进来看不到「这条用例怎么执行」，
// 详情页就只剩名称与优先级。模板仍在创建后固定（与 MS 的模板选择器只在新建时出现一致），
// 模块可移动。
// 1.4 详情补齐（2026-12-08 对齐波 B1）：在主栏补上三块此前没有的从属数据——
// 关联缺陷（defect_case_link 的双向读面：写面在缺陷域，这里只反查）、前后置依赖
// （带计数与诚实空态，替代此前无计数的共享卡）、变更历史（object_change 流水，
// 口径与缺陷详情 D344 同源）。页内自建呈现而非改 ui/CaseRelations：那一刀不在
// 本刀所有权内，见开发波次派发 §一。
import { useCallback, useEffect, useRef, useState } from "react";
import { useBlocker, useNavigate, useParams } from "react-router-dom";
// D1065：步骤行的插入/复制/删除内核（与新建编辑抽屉共用一份，语义对齐 MS）。
import { insertStepAfter, isFirstAndOnlyStep, removeStepAt } from "../shared/caseStepOps";
import {
  Alert, Button, Checkbox, Input, Modal, Select, Space, Table, Tabs, Tag, Typography, message,
} from "antd";
import { ArrowLeftOutlined, NodeIndexOutlined, PlusOutlined, ReloadOutlined, StarOutlined } from "../ui/icons";
import ProjectGate from "../layout/ProjectGate";
import DetailPage from "../ui/DetailPage";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr, get } from "../api/client";
import {
  CASE_STATUS_OPTIONS, caseStatusLabel, functionalApi,
  type CaseChangeRow, type CaseDefectLink, type CaseDetail, type CaseRelationItem,
  type CaseRelations, type CaseRow, type CaseStep, type FunctionalModuleNode,
} from "../api/functional";
import type { CaseDiffOut, CaseVersionRow } from "../api/functional";
import { defectApi, severityMeta, statusMeta, type DefectRow } from "../api/defect";
import { projectMetaApi, type TemplateDetail } from "../api/projectMeta";
import { reviewApi, REVIEW_STATUS_META, RESULT_META, type CaseReviewLink } from "../api/review";
import CustomFieldForm from "../ui/CustomFields";
import Attachments from "../ui/Attachments";
import CaseComments from "../ui/CaseComments";
import AutomationLinks from "../ui/AutomationLinks";
import EmptyState from "../ui/EmptyState";
import ModalShell from "../ui/ModalShell";
import EditorField from "../ui/EditorField";
import { registerTabGuard } from "../layout/shellTabsStore";
import { fmtTime } from "../shared/timefmt";
import { flattenModules } from "./functionalCases";
// F-2：选库框与列表页新建抽屉共用一份（同一个动作不该有两份文案与两套错误分支）。
import PublicLibraryPicker from "./functionalCases/PublicLibraryPicker";
import RelationGraphDrawer from "./functionalCases/RelationGraphDrawer";
import ScrollArea from "../ui/ScrollArea";
import ResizableSplit from "../ui/ResizableSplit";
import { SkeletonDetail } from "../ui/Skeleton";

import { versionApi } from "../api/version";
const CASE_TYPE_OPTIONS = [
  { value: "functional", label: "功能用例" },
  { value: "performance", label: "性能用例" },
  { value: "api", label: "接口用例" },
];
const METHOD_OPTIONS = [
  { value: "manual", label: "手工" },
  { value: "auto", label: "自动化" },
];
// D1220：MS 用例详情的「更改类型」下拉两个口径：步骤描述（逐行）/ 文本描述（整段）。
const STEP_MODEL_OPTIONS = [
  { value: "STEP", label: "步骤描述" },
  { value: "TEXT", label: "文本描述" },
];
const DEMAND_PLATFORM_OPTIONS = [
  { value: "jira", label: "Jira" },
  { value: "tapd", label: "TAPD" },
  { value: "zentao", label: "禅道" },
  { value: "azure_devops", label: "Azure DevOps" },
  { value: "other", label: "其他" },
];
const RELATE_TEST_OPTIONS = [
  { value: "api_case", label: "接口用例" },
  { value: "scenario", label: "场景" },
  { value: "ui_case", label: "UI 用例" },
  { value: "adb_case", label: "设备用例" },
  { value: "perf_case", label: "性能用例" },
  { value: "other", label: "其他" },
];
const PRIO_COLOR: Record<string, string> = { P0: "red", P1: "volcano", P2: "blue", P3: "default" };
type MemberRow = { user_id: string; account: string | null; name: string | null };
/** 步骤行要一个稳定 key（Table 的 rowKey），与列表页抽屉同款：下标会在删行后错位。 */
type StepRow = CaseStep & { key: number };
let stepKeySeq = 0;
const nextStepKey = (): number => { stepKeySeq += 1; return stepKeySeq; };

/** 1.4 关联缺陷卡（双向读面的用例侧）。写面刻意不在这里新造一条：加/删都调缺陷域
 *  既有的 defectApi.addLinks / removeLink（perm defect:link:update），单一写入口。
 *  读入口随 functional:case:read（新端点本身就挂这一位，后端门禁永远在服务端）；
 *  候选挑选还要 defect:defect:read——缺它就不画「关联缺陷」钮，点开的 403 不该存在。 */
function DefectLinksCard({ projectId, caseId, canLink, canPick, canCreate, onCount }: {
  projectId: string; caseId: string; canLink: boolean; canPick: boolean; canCreate: boolean;
  // D1063：把本卡读到的关联缺陷条数回填给详情页的页签角标。null＝这次没取到，父级不画数字。
  onCount?: (n: number | null) => void;
}) {
  const nav = useNavigate();
  const [items, setItems] = useState<CaseDefectLink[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string | undefined>();
  const [candidates, setCandidates] = useState<DefectRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [modalErr, setModalErr] = useState<string | null>(null);
  // D561：在用例详情里直接新建缺陷并自动关联（MS case.create_defect 的对位）。
  // 轻量三字段：标题（后端唯一必填）+ 优先级 + 描述。建完立刻 addLinks 到本用例——
  // 「新建并关联」是一个动作的两半，分两步会让人建完忘了关联、或关联时缺陷已不在眼前。
  const [createOpen, setCreateOpen] = useState(false);
  const [cTitle, setCTitle] = useState("");
  const [cPrio, setCPrio] = useState("P2");
  const [cDesc, setCDesc] = useState("");
  const [cBusy, setCBusy] = useState(false);
  const [cErr, setCErr] = useState<string | null>(null);
  // D1063：回调放进 ref，load 的依赖仍只认 projectId/caseId——否则父级每次渲染
  // 新建的回调会让 useCallback 变脸、useEffect 跟着重发请求。
  const onCountRef = useRef(onCount);
  onCountRef.current = onCount;

  const load = useCallback(async () => {
    setErr(null);
    try {
      const r = await functionalApi.defectLinks(projectId, caseId);
      setItems(r.items);
      onCountRef.current?.(r.items.length);
    } catch {
      setErr("关联缺陷没取到——不代表没有关联，刷新或重试本卡片");
      onCountRef.current?.(null);
    }
  }, [projectId, caseId]);
  useEffect(() => { void load(); }, [load]);

  async function openAdd(): Promise<void> {
    setOpen(true); setPicked(undefined); setModalErr(null);
    try {
      const r = await defectApi.list({ project_id: projectId, current: 1, size: 200 });
      const linked = new Set(items.map((x) => x.defect_id));
      setCandidates(r.items.filter((d) => !d.recycled && !linked.has(d.id)));
    } catch { setCandidates([]); }
  }

  async function submit(): Promise<void> {
    if (!picked) return;
    setBusy(true); setModalErr(null);
    try {
      const out = await defectApi.addLinks(projectId, picked, "functional_case", [caseId]);
      message.success(out.created > 0 ? "已关联" : "该缺陷本来就已关联");
      setOpen(false); await load();
    } catch (e) {
      if (e instanceof ApiErr) setModalErr(e.message);
    } finally { setBusy(false); }
  }

  async function remove(r: CaseDefectLink): Promise<void> {
    try {
      await defectApi.removeLink(projectId, r.defect_id, r.link_id);
      message.success("已取消关联");
      await load();
    } catch { /* toast */ }
  }

  // D561：新建缺陷并自动关联到本用例。两步在同一事务里说清：缺陷建出来了但关联失败
  // 时，话术是「缺陷已建，但关联没成」——不能让人以为要重头再建一遍。
  function openCreate(): void {
    setCTitle(""); setCPrio("P2"); setCDesc(""); setCErr(null); setCreateOpen(true);
  }

  async function submitCreate(): Promise<void> {
    if (!cTitle.trim()) { setCErr("请填写缺陷标题"); return; }
    setCBusy(true); setCErr(null);
    try {
      const created = await defectApi.create({
        project_id: projectId, title: cTitle.trim(), priority: cPrio,
        description: cDesc.trim() || null,
      });
      // 建完立刻关联到本用例（functional_case 是 DefectLinkAddIn 的白名单之一）。
      try {
        await defectApi.addLinks(projectId, created.id, "functional_case", [caseId]);
      } catch {
        message.warning("缺陷已建，但关联没成——去缺陷页手动关联");
      }
      message.success("已新建缺陷并关联");
      setCreateOpen(false);
      await load();
    } catch (e) {
      if (e instanceof ApiErr) setCErr(e.message);
    } finally { setCBusy(false); }
  }

  return (
    <div data-testid="fcd-defects">
      <Space style={{ marginBottom: 8 }} wrap>
        <Typography.Title level={5} style={{ margin: 0 }}>关联缺陷（{items.length}）</Typography.Title>
        {canLink && canPick && (
          <Button size="small" data-testid="fcd-defect-add" onClick={() => void openAdd()}>关联缺陷</Button>
        )}
        {/* D561：新建缺陷并自动关联——门控 defect:defect:create + defect:link:update
            （建了关联不上等于白建，两位缺一就不画这根把手）。 */}
        {canCreate && canLink && (
          <Button size="small" data-testid="fcd-defect-create" onClick={openCreate}>新建缺陷</Button>
        )}
      </Space>
      {err ? (
        <EmptyState variant="error" compact testId="fcd-defects-error" title={err}
          primary={<Button size="small" onClick={() => void load()}>重试本卡片</Button>} />
      ) : items.length === 0 ? (
        <EmptyState compact testId="fcd-defects-empty"
          title="当前没有关联缺陷"
          primary={canLink && canPick
            ? <Button size="small" data-testid="fcd-defects-empty-add" onClick={() => void openAdd()}>关联缺陷</Button>
            : undefined} />
      ) : (
        <Space direction="vertical" size={6} style={{ width: "100%" }}>
          {items.map((d) => {
            const sm = statusMeta(d.status);
            return (
              <Space key={d.link_id} size={8} wrap data-testid="fcd-defect-row">
                <Typography.Link data-testid={`fcd-defect-${d.defect_id}`}
                  onClick={() => nav("/defects/" + d.defect_id)}>
                  {d.num} {d.title}
                </Typography.Link>
                <Tag color={sm.color}>{sm.label}</Tag>
                <Tag>{d.priority}</Tag>
                {d.severity && <Tag color={severityMeta(d.severity).color}>{severityMeta(d.severity).label}</Tag>}
                {d.recycled && <Tag color="red">回收站</Tag>}
                {canLink && (
                  <Button size="small" type="link" danger data-testid={`fcd-defect-remove-${d.link_id}`}
                    onClick={() => void remove(d)}>
                    取消关联
                  </Button>
                )}
              </Space>
            );
          })}
        </Space>
      )}

      <ModalShell open={open} onCancel={() => setOpen(false)} centered size="md"
        title="关联缺陷" okText="关联" cancelText="取消"
        okButtonProps={{ loading: busy, disabled: !picked, "data-testid": "fcd-defect-link-ok" }}
        onOk={() => void submit()}>
        <Space direction="vertical" size={10} style={{ width: "100%" }}>
          <Select showSearch optionFilterProp="label" style={{ width: "100%" }} value={picked}
            data-testid="fcd-defect-link-select" onChange={setPicked} placeholder="选择缺陷（名称或编号搜索）"
            options={candidates.map((d) => ({ value: d.id, label: d.num + " " + d.title }))} />
          <Typography.Text type="secondary" className="tp-text-sm">
            回收站里的缺陷不出现在候选里；已关联过的也不会重复出现。
          </Typography.Text>
          {modalErr && <Typography.Text type="danger">{modalErr}</Typography.Text>}
        </Space>
      </ModalShell>

      {/* D561：新建缺陷并自动关联。轻量三字段（标题必填 + 优先级 + 描述），
          建完立刻 addLinks 到本用例——「新建并关联」是一个动作的两半。 */}
      <ModalShell open={createOpen} onCancel={() => setCreateOpen(false)} centered size="md"
        title="新建缺陷并关联到本用例" okText="新建并关联" cancelText="取消"
        okButtonProps={{ loading: cBusy, "data-testid": "fcd-defect-create-ok" }}
        onOk={() => void submitCreate()}>
        <Space direction="vertical" size={10} style={{ width: "100%" }}>
          <div>
            <Typography.Text type="secondary" className="tp-text-sm">标题（必填）</Typography.Text>
            <Input value={cTitle} data-testid="fcd-defect-create-title" maxLength={255}
              placeholder="一句话说清这个问题" onChange={(e) => setCTitle(e.target.value)} />
          </div>
          <div>
            <Typography.Text type="secondary" className="tp-text-sm">优先级</Typography.Text>
            <Select style={{ width: "100%" }} value={cPrio} data-testid="fcd-defect-create-prio"
              options={["P0", "P1", "P2", "P3"].map((v) => ({ value: v, label: v }))}
              onChange={setCPrio} />
          </div>
          <div>
            <Typography.Text type="secondary" className="tp-text-sm">描述（可选）</Typography.Text>
            <Input.TextArea value={cDesc} data-testid="fcd-defect-create-desc" rows={3}
              placeholder="复现步骤、期望与实际（可留空，建完再补）"
              onChange={(e) => setCDesc(e.target.value)} />
          </div>
          {cErr && <Typography.Text type="danger">{cErr}</Typography.Text>}
        </Space>
      </ModalShell>
    </div>
  );
}

/** 1.4 前后置依赖卡：与共享 ui/CaseRelations 同款交互，但补齐派发点名要的两件事——
 *  标题带计数、空态对读的人也在（共享卡无计数，且「没有前后置关系」只在 canEdit 时画，
 *  只读用户看到的是两块裸「无」；那一刀不在本刀所有权内，故在本页自建呈现）。
 *  读写仍走 functional:case:read / functional:case:update 同一组端点，不是第二套数据。 */
function RelationsCard({ projectId, caseId, canEdit, caseName, onCount }: {
  projectId: string; caseId: string; canEdit: boolean; caseName: string;
  // D1063：把前置+后置条数回填给详情页的页签角标。null＝这次没取到，父级不画数字。
  onCount?: (n: number | null) => void;
}) {
  const [rel, setRel] = useState<CaseRelations>({ predecessors: [], successors: [] });
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [graphOpen, setGraphOpen] = useState(false);
  const [type, setType] = useState<"predecessor" | "successor">("predecessor");
  const [target, setTarget] = useState<string | undefined>();
  const [candidates, setCandidates] = useState<CaseRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [modalErr, setModalErr] = useState<string | null>(null);

  const onCountRef = useRef(onCount);
  onCountRef.current = onCount;

  const load = useCallback(async () => {
    setErr(null);
    try {
      const r = await functionalApi.relations(projectId, caseId);
      setRel(r);
      // D1063：与卡片标题同一口径——前置 + 后置都算。
      onCountRef.current?.(r.predecessors.length + r.successors.length);
    } catch {
      setErr("前后置关系没取到——不代表没有关系，刷新或重试本卡片");
      onCountRef.current?.(null);
    }
  }, [projectId, caseId]);
  useEffect(() => { void load(); }, [load]);

  async function openAdd(kind: "predecessor" | "successor"): Promise<void> {
    setType(kind); setOpen(true); setTarget(undefined); setModalErr(null);
    try {
      const r = await functionalApi.listCases({ project_id: projectId, current: 1, size: 200 });
      setCandidates(r.items.filter((c) => !c.recycled && c.id !== caseId));
    } catch { setCandidates([]); }
  }

  async function submit(): Promise<void> {
    if (!target) return;
    setBusy(true); setModalErr(null);
    try {
      await functionalApi.addRelation(projectId, caseId, target, type);
      message.success("关系已添加");
      setOpen(false); await load();
    } catch (e) {
      if (e instanceof ApiErr) setModalErr(e.message);
    } finally { setBusy(false); }
  }

  async function remove(r: CaseRelationItem): Promise<void> {
    try {
      await functionalApi.deleteRelation(projectId, r.relation_id);
      message.success("关系已删除");
      await load();
    } catch { /* toast */ }
  }

  const group = (items: CaseRelationItem[], label: string, kind: "predecessor" | "successor") => (
    <Space size={6} wrap>
      <Typography.Text strong>{label}</Typography.Text>
      {items.length === 0 ? <Typography.Text type="secondary" className="tp-text-sm">无</Typography.Text>
        : items.map((x) => (
          <Tag key={x.relation_id} closable={canEdit}
            onClose={(e) => { e.preventDefault(); void remove(x); }}>
            {x.case.num} {x.case.name}
          </Tag>
        ))}
      {canEdit && items.length === 0 && (
        <Button size="small" type="link" icon={<PlusOutlined />}
          onClick={() => void openAdd(kind)}>
          添加
        </Button>
      )}
    </Space>
  );
  const empty = rel.predecessors.length === 0 && rel.successors.length === 0;

  return (
    <div data-testid="fcd-relations">
      <Space style={{ marginBottom: 8 }} wrap>
        <Typography.Title level={5} style={{ margin: 0 }} data-testid="fcd-relations-title">
          前后置用例（前置 {rel.predecessors.length} / 后置 {rel.successors.length}）
        </Typography.Title>
        <Button size="small" data-testid="fcd-relation-graph" icon={<NodeIndexOutlined />}
          onClick={() => setGraphOpen(true)}>
          依赖图谱
        </Button>
        {canEdit && (
          <Button size="small" data-testid="fcd-relation-add" icon={<PlusOutlined />}
            onClick={() => void openAdd("predecessor")}>
            添加关系
          </Button>
        )}
      </Space>
      {err ? (
        <EmptyState variant="error" compact testId="fcd-relations-error" title={err}
          primary={<Button size="small" onClick={() => void load()}>重试本卡片</Button>} />
      ) : empty ? (
        <EmptyState compact testId="fcd-relations-empty"
          title="当前没有前后置关系"
          primary={canEdit
            ? <Button size="small" data-testid="fcd-relations-empty-add"
                onClick={() => void openAdd("predecessor")}>添加关系</Button>
            : undefined} />
      ) : (
        <Space direction="vertical" size={6} style={{ width: "100%" }}>
          {group(rel.predecessors, "前置", "predecessor")}
          {group(rel.successors, "后置", "successor")}
        </Space>
      )}

      <ModalShell open={open} onCancel={() => setOpen(false)} centered size="md"
        title="添加前后置关系" okText="添加" cancelText="取消"
        okButtonProps={{ loading: busy, disabled: !target }} onOk={() => void submit()}>
        <Space direction="vertical" size={10} style={{ width: "100%" }}>
          <Select value={type} style={{ width: 160 }} onChange={(v) => setType(v as "predecessor" | "successor")}
            options={[{ value: "predecessor", label: "前置（它先跑）" },
              { value: "successor", label: "后置（它后跑）" }]} />
          <Select showSearch optionFilterProp="label" style={{ width: "100%" }} value={target}
            onChange={setTarget} placeholder="选择用例"
            options={candidates.map((c) => ({ value: c.id, label: c.num + " " + c.name }))} />
          {modalErr && <Typography.Text type="danger">{modalErr}</Typography.Text>}
        </Space>
      </ModalShell>
      <RelationGraphDrawer open={graphOpen} projectId={projectId} caseId={caseId}
        caseName={caseName} onClose={() => setGraphOpen(false)} />
    </div>
  );
}

/** 1.4 变更历史卡：object_change 流水（append-only，seq 最新在前），渲染口径与缺陷
 *  详情 D344 同款。actor 只存 id，名字由后端在页内成员里解好送过来（actor_name），
 *  解不出就报 id 前段——不演成「某个人」。 */
function ChangeHistoryCard({ projectId, caseId, reloadKey }: {
  projectId: string; caseId: string; reloadKey: number;
}) {
  const [rows, setRows] = useState<CaseChangeRow[]>([]);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    setErr(null);
    try { setRows((await functionalApi.changes(projectId, caseId, 1, 100)).items); }
    catch { setErr("变更历史没取到——不代表没有改动，刷新或重试本卡片"); }
  }, [projectId, caseId]);
  // reloadKey：保存成功后由父层 +1 触发重拉（流水是服务端真值，不在前端拼假行）。
  useEffect(() => { void load(); }, [load, reloadKey]);

  return (
    <div data-testid="fcd-history">
      <Typography.Title level={5} style={{ marginTop: 0 }} data-testid="fcd-history-title">
        变更历史（{rows.length}）
      </Typography.Title>
      {err ? (
        <EmptyState variant="error" compact testId="fcd-history-error" title={err}
          primary={<Button size="small" onClick={() => void load()}>重试本卡片</Button>} />
      ) : rows.length === 0 ? (
        // D417 账上正当无把手：详情页里的只读历史子表——变更记录由字段级写入被动产生，
        // 本页没有「补一条历史」的动作；desc 只解释追溯口径，不指路去别处点具名控件。
        <EmptyState compact testId="fcd-history-empty" title="暂无变更记录"
          desc="字段级流水从本次改造上线后开始积累，更早的改动不会追溯出现。" />
      ) : (
        <Space direction="vertical" size={8} style={{ width: "100%" }}>
          {rows.map((h) => (
            <div key={h.id} data-testid="fcd-history-row">
              <Space size={8} wrap>
                <Typography.Text strong>{h.action}</Typography.Text>
                <Typography.Text type="secondary" className="tp-text-sm">
                  {(h.actor_name ?? h.actor_id?.slice(0, 8)) || "系统"} · {fmtTime(h.ts) ?? "—"}
                </Typography.Text>
              </Space>
              {(h.changes ?? []).map((c, i) => (
                <Typography.Text key={i} className="tp-text-sm" data-testid="fcd-history-change">
                  {c.field}：{JSON.stringify(c.from ?? "∅")} → {JSON.stringify(c.to ?? "∅")}
                </Typography.Text>
              ))}
            </div>
          ))}
        </Space>
      )}
    </div>
  );
}

/** D684 版本历史卡：同一条用例（同 ref_id 血缘）的版本链。后端按 created_at 升序回全链
 *  （最老在前），当前版本行 is_latest=true。本页只做只读呈现 + 两版本字段级对比——
 *  检出（以旧版本快照插新行）不在本刀范围。保存成功后父层 bump versionKey 重拉：
 *  跨版本编辑会插新行，链是服务端真值，不在前端拼假行。 */
function VersionHistoryCard({ projectId, caseId, canRead, canCreate, canUpdate, canDelete,
  reloadKey, onChanged }: {
  projectId: string; caseId: string; canRead: boolean;
  canCreate: boolean; canUpdate: boolean; canDelete: boolean;
  reloadKey: number; onChanged: (openCaseId?: string) => void;
}) {
  const [rows, setRows] = useState<CaseVersionRow[]>([]);
  const [refId, setRefId] = useState("");
  const [err, setErr] = useState<string | null>(null);
  // 对比弹窗：勾选两行（先勾的当左、后勾的当右）+ 回包。
  const [sel, setSel] = useState<string[]>([]);
  const [diff, setDiff] = useState<CaseDiffOut | null>(null);
  const [diffBusy, setDiffBusy] = useState(false);
  const [diffErr, setDiffErr] = useState<string | null>(null);
  // 0125：版本写操作（创建版本 / 检出 / 置为最新 / 删除）
  const [createOpen, setCreateOpen] = useState(false);
  const [verOpts, setVerOpts] = useState<{ id: string; name: string }[]>([]);
  const [optsLoading, setOptsLoading] = useState(false);
  const [newVersionId, setNewVersionId] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [writeErr, setWriteErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!canRead) return;
    setErr(null);
    try {
      const r = await functionalApi.caseVersions(projectId, caseId);
      setRows(r.items);
      setRefId(r.ref_id);
    } catch { setErr("版本历史没取到——刷新或重试本卡片"); }
  }, [projectId, caseId, canRead]);
  useEffect(() => { void load(); }, [load, reloadKey]);

  function toggle(id: string): void {
    setSel((xs) => xs.includes(id) ? xs.filter((x) => x !== id)
      : xs.length >= 2 ? xs : [...xs, id]);
  }

  async function openCreate(): Promise<void> {
    setCreateOpen(true);
    setWriteErr(null);
    setNewVersionId(undefined);
    setOptsLoading(true);
    try { setVerOpts(await versionApi.options(projectId)); }
    catch { setVerOpts([]); setWriteErr("项目版本候选没取到，稍后重试"); }
    finally { setOptsLoading(false); }
  }

  const usedVersions = new Set(rows.map((r) => r.version_id).filter(Boolean));
  const availableOpts = verOpts.filter((o) => !usedVersions.has(o.id))
    .map((o) => ({ value: o.id, label: o.name }));

  async function doCreateVersion(): Promise<void> {
    if (!newVersionId) { message.warning("请选择一个项目版本"); return; }
    setBusy(true); setWriteErr(null);
    try {
      const out = await functionalApi.createVersion(projectId, caseId, newVersionId);
      setCreateOpen(false);
      await load();
      onChanged(out.id !== caseId ? out.id : undefined);
    } catch (e) {
      setWriteErr(e instanceof ApiErr ? e.message : "创建版本失败，请重试");
    } finally { setBusy(false); }
  }

  async function doCheckout(rowId: string): Promise<void> {
    setBusy(true); setWriteErr(null);
    try {
      const out = await functionalApi.checkoutVersion(projectId, caseId, rowId);
      await load();
      onChanged(out.id !== caseId ? out.id : undefined);
    } catch (e) {
      setWriteErr(e instanceof ApiErr ? e.message : "检出失败，请重试");
    } finally { setBusy(false); }
  }

  async function doSetLatest(rowId: string): Promise<void> {
    setBusy(true); setWriteErr(null);
    try {
      await functionalApi.setLatestVersion(projectId, caseId, rowId);
      await load();
      onChanged();
    } catch (e) {
      setWriteErr(e instanceof ApiErr ? e.message : "置为最新失败，请重试");
    } finally { setBusy(false); }
  }

  function doDelete(row: CaseVersionRow): void {
    Modal.confirm({
      title: "删除这个历史版本？",
      content: `删除后版本 #${row.num}${row.version_name ? "（" + row.version_name + "）" : ""} 的快照将不可恢复。`,
      okText: "删除", okButtonProps: { danger: true, "data-testid": "fcd-version-del-ok" },
      cancelText: "取消",
      onOk: async () => {
        setBusy(true); setWriteErr(null);
        try {
          await functionalApi.deleteVersion(projectId, caseId, row.id);
          setSel((xs) => xs.filter((x) => x !== row.id));
          await load();
          onChanged();
        } catch (e) {
          setWriteErr(e instanceof ApiErr ? e.message : "删除版本失败，请重试");
          throw e;
        } finally { setBusy(false); }
      },
    });
  }

  async function doDiff(leftId: string, rightId: string): Promise<void> {
    if (!leftId || !rightId || !refId) return;
    // 左=较早、右=较新；按版本链时间序归位：链是 created_at 升序，下标小者较早。
    const li = rows.findIndex((r) => r.id === leftId);
    const ri = rows.findIndex((r) => r.id === rightId);
    const lId = li <= ri ? leftId : rightId;
    const rId = li <= ri ? rightId : leftId;
    setDiffBusy(true); setDiffErr(null);
    try { setDiff(await functionalApi.caseDiff(projectId, refId, lId, rId)); }
    catch (e) { setDiffErr(e instanceof ApiErr ? e.message : "对比没取到，重试或换个版本对"); }
    finally { setDiffBusy(false); }
  }

  const latestRow = rows.find((r) => r.is_latest);
  const canDiff = canRead && sel.length === 2 && Boolean(refId);
  const selSingle = sel.length === 1 ? rows.find((r) => r.id === sel[0]) : undefined;
  const canDiffLatest = canRead && Boolean(selSingle && !selSingle.is_latest && latestRow && refId);
  return (
    <div data-testid="fcd-versions">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <Typography.Title level={5} style={{ marginTop: 0 }} data-testid="fcd-versions-title">
          版本历史（{rows.length}）
        </Typography.Title>
        {canRead && canCreate && (
          <Button size="small" data-testid="fcd-version-create-open" onClick={() => void openCreate()}>
            创建版本
          </Button>
        )}
      </div>
      {err ? (
        <EmptyState variant="error" compact testId="fcd-versions-error" title={err}
          primary={<Button size="small" onClick={() => void load()}>重试本卡片</Button>} />
      ) : rows.length === 0 ? (
        // D417 账上正当无把手：当前版本行必在链里，这一支正常渲染不到；真到（历史数据
        // 血缘键异常）只如实说「暂无版本」，desc 解释口径，不指路去别处点具名控件。
        <EmptyState compact testId="fcd-versions-empty" title="暂无版本记录"
          desc="版本链按血缘键归集同一条用例的多个版本；当前版本至少会在链里出现一行。" />
      ) : (
        <>
          <Typography.Text type="secondary" className="tp-text-sm">
            勾选两个版本后可做字段级对比；勾选一个非当前版本可与最新版本对比。
          </Typography.Text>
          <div className="tp-list" style={{ marginTop: 8 }}>
            {rows.map((v, i) => (
              <div key={v.id} data-testid="fcd-version-row" style={{ padding: "6px 0" }}>
                <Space size={8} wrap>
                  <Checkbox data-testid={"fcd-version-sel-" + v.id} checked={sel.includes(v.id)}
                    disabled={i === 0 && rows.length < 2}
                    onChange={() => toggle(v.id)} />
                  <Typography.Text strong data-testid={"fcd-version-num-" + v.id}>
                    #{v.num}
                  </Typography.Text>
                  <Typography.Text data-testid={"fcd-version-name-" + v.id}>{v.name}</Typography.Text>
                  {v.is_latest && <Tag color="green" data-testid={"fcd-version-latest-" + v.id}>当前版本</Tag>}
                  <Typography.Text type="secondary" className="tp-text-sm">
                    {(v.created_by_name ?? v.created_by?.slice(0, 8)) || "—"} · {fmtTime(v.created_at) ?? "—"}
                  </Typography.Text>
                  {v.version_name && (
                    <Typography.Text type="secondary" className="tp-text-sm">
                      版本：{v.version_name}
                    </Typography.Text>
                  )}
                  {!v.is_latest && canUpdate && (
                    <Button size="small" type="link" disabled={busy}
                      data-testid={"fcd-version-set-latest-" + v.id}
                      onClick={() => void doSetLatest(v.id)}>
                      置为最新
                    </Button>
                  )}
                  {!v.is_latest && canUpdate && (
                    <Button size="small" type="link" disabled={busy}
                      data-testid={"fcd-version-checkout-" + v.id}
                      onClick={() => void doCheckout(v.id)}>
                      检出
                    </Button>
                  )}
                  {!v.is_latest && rows.length > 1 && canDelete && (
                    <Button size="small" type="link" danger disabled={busy}
                      data-testid={"fcd-version-delete-" + v.id}
                      onClick={() => doDelete(v)}>
                      删除
                    </Button>
                  )}
                </Space>
              </div>
            ))}
          </div>
          <Space size={8} wrap>
            <Button size="small" data-testid="fcd-versions-diff" disabled={!canDiff}
              loading={diffBusy} onClick={() => void doDiff(sel[0] ?? "", sel[1] ?? "")}>
              对比选中版本
            </Button>
            <Button size="small" data-testid="fcd-versions-diff-latest"
              disabled={!canDiffLatest || diffBusy}
              onClick={() => void doDiff(selSingle?.id ?? "", latestRow?.id ?? "")}>
              与最新版本对比
            </Button>
          </Space>
        </>
      )}
      {writeErr && <Alert type="error" showIcon style={{ marginTop: 8 }} message={writeErr} />}

      <ModalShell centered open={createOpen} destroyOnHidden title="创建版本"
        okText="创建" onOk={() => void doCreateVersion()} confirmLoading={busy}
        okButtonProps={{ "data-testid": "fcd-version-create-ok" }}
        cancelText="取消" onCancel={() => setCreateOpen(false)}>
        <Typography.Paragraph type="secondary" className="tp-text-sm">
          以当前最新版本内容为快照，绑定到所选项目版本并成为新的当前版本。
        </Typography.Paragraph>
        <Select data-testid="fcd-version-create-select" style={{ width: "100%" }}
          loading={optsLoading} value={newVersionId} onChange={setNewVersionId}
          placeholder={availableOpts.length === 0 ? "没有可用的项目版本（已用版本不可重复创建）" : "选择项目版本"}
          options={availableOpts} disabled={optsLoading || availableOpts.length === 0} />
      </ModalShell>

      {diff && (
        <ModalShell centered open destroyOnHidden size="lg" title="版本对比"
          okText="关闭" onCancel={() => setDiff(null)}
          footer={[<Button key="c" data-testid="fcd-diff-close" onClick={() => setDiff(null)}>关闭</Button>]}>
          <Typography.Paragraph type="secondary" className="tp-text-sm">
            左=较早版本，右=较新版本；改动字段高亮，未改字段淡化。
          </Typography.Paragraph>
          <div style={{ display: "flex", gap: 16 }}>
            {(["left", "right"] as const).map((side) => {
              const v = diff[side];
              return (
                <div key={side} style={{ flex: "1 1 0", minWidth: 0 }} data-testid={"fcd-diff-col-" + side}>
                  <Typography.Text strong>{side === "left" ? "较早版本" : "较新版本"}</Typography.Text>
                  <Typography.Text type="secondary" className="tp-text-sm">
                    #{v.num} · {v.name}{v.is_latest ? "（当前）" : ""}
                  </Typography.Text>
                </div>
              );
            })}
          </div>
          <Space direction="vertical" size={10} style={{ width: "100%", marginTop: 12 }}>
            {diff.fields.map((f) => (
              <div key={f.field} data-testid={"fcd-diff-" + f.field}
                style={f.changed ? { background: "#fffbe6", padding: 6, borderRadius: "var(--tp-radius-sm)" } : undefined}>
                <Typography.Text strong className="tp-text-sm">{f.label}</Typography.Text>
                <div style={{ display: "flex", gap: 16, marginTop: 4 }}>
                  {(["left", "right"] as const).map((side) => (
                    <div key={side} style={{ flex: "1 1 0", minWidth: 0 }}
                      data-testid={"fcd-diff-" + f.field + "-" + side}>
                      <Typography.Text type={f.changed ? undefined : "secondary"} className="tp-text-sm">
                        {renderDiffValue(f.field, side === "left" ? f.left : f.right)}
                      </Typography.Text>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </Space>
        </ModalShell>
      )}
      {diffErr && <Alert type="error" showIcon style={{ marginTop: 8 }} message={diffErr} />}
    </div>
  );
}

/** D684：对比单元格的值渲染。steps 是后端归一化过的 JSON 串，解析成「第 n 步 desc →
 *  expected」逐行摆；解析失败退回原串（不吞错误也不假装是步骤）。 */
function renderDiffValue(field: string, raw: string | null) {
  if (raw === null || raw === "") return <Typography.Text type="secondary">（空）</Typography.Text>;
  if (field !== "steps") return <>{raw}</>;
  try {
    const arr = JSON.parse(raw) as { desc?: string; expected?: string }[];
    if (!Array.isArray(arr) || arr.length === 0) return <Typography.Text type="secondary">（无步骤）</Typography.Text>;
    return (
      <div>
        {arr.map((s, i) => (
          <div key={i} className="tp-text-sm">
            {i + 1}. {s.desc ?? ""}{s.expected ? " → " + s.expected : ""}
          </div>
        ))}
      </div>
    );
  } catch { return <>{raw}</>; }
}

/**
 * D557：把一条服务端用例序列化成与 formSnapshot 同构的快照，用作 dirty 基线。
 * 必须与 formSnapshot 逐字段同构、同顺序、同归一化（steps 只取 desc/expected 两列，
 * 与 save 提交的 cleanSteps 口径一致），否则「刚进场就显示未保存」或「改了却不说 dirty」。
 */
function snapshotFromCase(c: CaseDetail): string {
  return JSON.stringify([
    c.name, c.priority, c.description ?? "", c.module_id, c.owner_id, c.tags ?? [],
    c.custom_fields ?? {}, c.precondition ?? "",
    (c.steps ?? []).map((s) => [s.desc, s.expected]), c.remark ?? "", c.case_status || "prepare",
    c.case_type ?? "", c.method ?? "", c.test_id ?? "", c.other_test_name ?? "",
    c.step_model || "STEP", c.step_description ?? "", c.expected_result ?? "",
    c.demand_id ?? "", c.demand_platform ?? "", c.demand_name ?? "",
  ]);
}

function Detail({ id }: { id: string }) {
  const { project, user } = useAuth();
  const nav = useNavigate();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canUpdate = can(perms, "functional:case:update");
  // D684：版本链与对比两端点同守 functional:case:read——页面能进来已隐含读权限，
  // 但整块仍显式按读位门控（缺位整块不渲染，与其余卡同一纪律）。
  const canRead = can(perms, "functional:case:read");
  const canCreate = can(perms, "functional:case:create");
  const canComment = can(perms, "functional:case:comment");
  // F-2：加入公共库写的是公共用例库那个域（publiccase:item:add），不是 functional:*。
  const canAddPublicCase = can(perms, "publiccase:item:add");
  // D556：页内删除挂功能用例删除位（与列表页行内「回收」同一位）。
  const canDelete = can(perms, "functional:case:delete");

  const [row, setRow] = useState<CaseDetail | null>(null);
  const [tpl, setTpl] = useState<TemplateDetail | null>(null);
  const [tree, setTree] = useState<FunctionalModuleNode[]>([]);
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [reviews, setReviews] = useState<CaseReviewLink[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [priority, setPriority] = useState("P2");
  const [description, setDescription] = useState("");
  const [moduleId, setModuleId] = useState<string | null>(null);
  const [ownerId, setOwnerId] = useState<string | null>(null);
  const [tags, setTags] = useState<string[]>([]);
  const [custom, setCustom] = useState<Record<string, unknown>>({});
  // D301：用例内容四项（与列表页抽屉同一套字段与三态哨兵）
  const [precondition, setPrecondition] = useState("");
  const [steps, setSteps] = useState<StepRow[]>([]);
  const [remark, setRemark] = useState("");
  const [caseStatus, setCaseStatus] = useState("prepare");
  // 0125：MS 用例详情字段
  const [caseType, setCaseType] = useState<string | undefined>();
  const [method, setMethod] = useState<string | undefined>();
  const [testId, setTestId] = useState<string | undefined>();
  const [otherTestName, setOtherTestName] = useState("");
  const [stepModel, setStepModel] = useState("STEP");
  const [stepDescription, setStepDescription] = useState("");
  const [expectedResult, setExpectedResult] = useState("");
  const [demandPlatform, setDemandPlatform] = useState<string | undefined>();
  const [demandId, setDemandId] = useState("");
  const [demandName, setDemandName] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const [followBusy, setFollowBusy] = useState(false);
  // F-2：页头那枚「添加到公共用例库」的开合。这里不需要像列表页那样存「哪一条」——
  // 详情页永远只有当前这一条用例（row.id），而列表页要存是因为它在一张表前挑行。
  const [pickLibraryOpen, setPickLibraryOpen] = useState(false);
  // D556：页头「复制」「删除」。复制走 batchCopy 单条（名称加「（副本）」后缀，与列表页
  // 批量复制同口径）；删除走 deleteCase（回收，不抹掉——回收站可恢复）。两个 busy 态
  // 分开：复制成功要跳新用例，删除成功要跳列表，互不干扰。
  const [copying, setCopying] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [delOpen, setDelOpen] = useState(false);
  // 1.4：保存成功后 bump 一下，变更历史卡据此重拉服务端流水（不在前端拼假行）。
  const [historyKey, setHistoryKey] = useState(0);
  // D684：保存成功后 bump 一下，版本历史卡据此重拉版本链（跨版本编辑会插新行）。
  const [versionKey, setVersionKey] = useState(0);
  // D1063：四个从属页签的角标计数（关联测试用例 / 关联缺陷 / 依赖关系 / 评论）。
  // 由子卡按「服务端回执」经 onCount 回填；null＝还没取到或取失败，页签上不画数字。
  // 用例详情与变更记录没有角标（MS CaseEditInfoComponent 的六枚页签里只有这四枚带数）。
  const [autoCount, setAutoCount] = useState<number | null>(null);
  const [defectCount, setDefectCount] = useState<number | null>(null);
  const [relationCount, setRelationCount] = useState<number | null>(null);
  const [commentCount, setCommentCount] = useState<number | null>(null);

  // D557：未保存离开拦截。基线 = 最近一次「服务端真值落到表单」时的序列化快照；
  // 当前表单值偏离基线即 dirty。基线只在 load 成功与 save 成功后刷新——前者是进场，
  // 后者是「改动已落库」，两者之间用户的每次编辑都算未保存。用 useMemo 而非逐个
  // setter 打 dirty 标记：字段有十几个，漏标一个就是「改了却说不 dirty」的假绿。
  const baselineRef = useRef<string>("");
  // 表单当前值的序列化（与 snapshotFromCase 同构，供 dirty 比对）。
  const formSnapshot = JSON.stringify([
    name, priority, description, moduleId, ownerId, tags, custom,
    precondition, steps.map((s) => [s.desc, s.expected]), remark, caseStatus,
    caseType ?? "", method ?? "", testId ?? "", otherTestName,
    stepModel, stepDescription, expectedResult,
    demandId, demandPlatform ?? "", demandName,
  ]);
  const dirty = Boolean(row) && formSnapshot !== baselineRef.current;
  const [leaveOpen, setLeaveOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setErr(null);
    // D1063：重新拉详情会卸载再挂载四个子卡，先清旧数——同一 Detail 实例切用例时
    // 也不能把上一条用例的角标留在新用例上。
    setAutoCount(null); setDefectCount(null); setRelationCount(null); setCommentCount(null);
    try {
      const [c, t, ms] = await Promise.all([
        functionalApi.getCase(pid, id),
        functionalApi.tree(pid),
        get<{ items: MemberRow[] }>("/projects/" + encodeURIComponent(pid) + "/members", { silent: true })
          .catch(() => ({ items: [] as MemberRow[] })),
      ]);
      setMembers(ms.items);
      const rs = await reviewApi.caseReviews(pid, id).catch(() => ({ items: [] as CaseReviewLink[] }));
      setReviews(rs.items);
      setRow(c);
      setTree(t.tree);
      setName(c.name);
      setPriority(c.priority);
      setDescription(c.description ?? "");
      setModuleId(c.module_id);
      setOwnerId(c.owner_id);
      setTags(c.tags ?? []);
      setCustom(c.custom_fields ?? {});
      setPrecondition(c.precondition ?? "");
      setSteps((c.steps ?? []).map((s) => ({ ...s, key: nextStepKey() })));
      setRemark(c.remark ?? "");
      setCaseStatus(c.case_status || "prepare");
      setCaseType(c.case_type ?? undefined);
      setMethod(c.method ?? undefined);
      setTestId(c.test_id ?? undefined);
      setOtherTestName(c.other_test_name ?? "");
      setStepModel(c.step_model || "STEP");
      setStepDescription(c.step_description ?? "");
      setExpectedResult(c.expected_result ?? "");
      setDemandPlatform(c.demand_platform ?? undefined);
      setDemandId(c.demand_id ?? "");
      setDemandName(c.demand_name ?? "");
      const d = await projectMetaApi.template(pid, c.template_id).catch(() => null);
      setTpl(d);
      // D557：进场即基线——这一屏就是服务端真值，dirty 从 false 起算。
      baselineRef.current = snapshotFromCase(c);
    } catch (e) {
      setErr(e instanceof ApiErr ? e.message : "用例详情加载失败");
    } finally { setLoading(false); }
  }, [pid, id]);
  useEffect(() => { void load(); }, [load]);

  async function save(): Promise<void> {
    if (!row) return;
    if (!name.trim()) { message.warning("用例名称必填"); return; }
    if (!caseStatus) { message.warning("用例状态必填"); return; }
    setSaving(true);
    setSaveErr(null);
    try {
      // 两列全空的行不提交（后端也会丢，但请求体里就不该出现空行）
      const cleanSteps: CaseStep[] = steps
        .map(({ desc, expected }) => ({ desc: desc.trim(), expected: expected.trim() }))
        .filter((s) => s.desc || s.expected);
      const out = await functionalApi.updateCase(row.id, {
        project_id: pid, name: name.trim(), priority, description, description_set: true,
        precondition: precondition.trim() || null, precondition_set: true,
        steps: cleanSteps, steps_set: true,
        remark: remark.trim() || null, remark_set: true,
        case_status: caseStatus,
        owner_id: ownerId, owner_set: true,
        tags,
        case_type: caseType ?? null, method: method ?? null,
        test_id: testId ?? null, test_id_set: true,
        other_test_name: otherTestName.trim() || null, other_test_name_set: true,
        step_model: stepModel, step_description: stepDescription.trim() || null,
        step_description_set: true, expected_result: expectedResult.trim() || null,
        expected_result_set: true,
        demand_id: demandId.trim() || null, demand_id_set: true,
        demand_platform: demandPlatform ?? null, demand_platform_set: true,
        demand_name: demandName.trim() || null, demand_name_set: true,
        module_id: moduleId, module_set: true,
        ...(tpl ? { custom_fields: custom } : {}),
      });
      setRow({ ...row, ...out });
      setCustom(out.custom_fields ?? {});
      setPrecondition(out.precondition ?? "");
      setSteps((out.steps ?? []).map((s) => ({ ...s, key: nextStepKey() })));
      setRemark(out.remark ?? "");
      setCaseStatus(out.case_status || "prepare");
      setCaseType(out.case_type ?? undefined);
      setMethod(out.method ?? undefined);
      setTestId(out.test_id ?? undefined);
      setOtherTestName(out.other_test_name ?? "");
      setStepModel(out.step_model || "STEP");
      setStepDescription(out.step_description ?? "");
      setExpectedResult(out.expected_result ?? "");
      setDemandPlatform(out.demand_platform ?? undefined);
      setDemandId(out.demand_id ?? "");
      setDemandName(out.demand_name ?? "");
      setHistoryKey((k) => k + 1);
      setVersionKey((k) => k + 1);
      // D557：改动已落库，基线推到服务端回读的新值——保存后 dirty 归 false。
      baselineRef.current = snapshotFromCase(out);
      message.success("已保存");
    } catch (e) {
      if (e instanceof ApiErr) setSaveErr(e.message);
    } finally { setSaving(false); }
  }

  // D557：未保存离开拦截（三件套，口径同 SceneEditor.tsx:143-157）。
  // ① useBlocker 拦 nav()/Link/浏览器后退——data router 才有（app.tsx createHashRouter）；
  // ② beforeunload 拦关标签页/刷新（浏览器级确认，内容浏览器自绘）；
  // ③ registerTabGuard 让页签关闭也走确认（shellTabsStore 只认显式注册）。
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    dirty && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => { setLeaveOpen(blocker.state === "blocked"); }, [blocker.state]);

  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => {
      if (dirty) { e.preventDefault(); e.returnValue = ""; }
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [dirty]);

  // 页签关闭守卫：只认显式注册，没注册不拦（宁可不做成永远不拦的假确认）。
  useEffect(() => registerTabGuard("/functional/cases/" + id, () => dirty), [id, dirty]);

  // Ctrl/⌘+S 保存（输入控件里的按键不劫持——与 SceneEditor 的 isTypingTarget 同口径）。
  // save 每次渲染都是新函数且读最新 state；用 ref 存最新 save，避免监听器绑在首帧、
  // 闭包里的 save 还看着 row=null（load 未完成）而静默 return。
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "s") return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      e.preventDefault();
      if (canUpdate && !saving) void saveRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canUpdate, saving]);

  /** D234：关注/取关（回执两问现查，直接覆盖本页）。 */
  async function toggleFollow(): Promise<void> {
    if (!row) return;
    setFollowBusy(true);
    try {
      const out = row.followed
        ? await functionalApi.unfollowCase(pid, row.id)
        : await functionalApi.followCase(pid, row.id);
      setRow({ ...row, followed: out.following, follower_count: out.follower_count });
    } catch { /* toast */ } finally { setFollowBusy(false); }
  }

  // D556：复制本条。batchCopy 单条（case_ids=[row.id]），名称加「（副本）」后缀——
  // 与列表页批量复制同口径。副本落在同模块（不传 module_id = 保持原模块）。成功跳新用例。
  async function doCopy(): Promise<void> {
    if (!row) return;
    setCopying(true);
    try {
      const r = await functionalApi.batchCopy({
        project_id: pid, case_ids: [row.id], name_suffix: "（副本）",
      });
      message.success("已复制 1 条");
      const newId = r.case_ids[0];
      if (newId) nav("/functional/cases/" + newId);
    } catch { /* toast */ } finally { setCopying(false); }
  }

  // D556：删除本条（回收，不抹掉）。成功跳列表——详情对着一条已回收的用例没有意义。
  async function doDelete(): Promise<void> {
    if (!row) return;
    setDeleting(true);
    try {
      await functionalApi.deleteCase(pid, row.id);
      message.success("已放入回收站");
      setDelOpen(false);
      nav("/functional/cases");
    } catch { /* toast */ } finally { setDeleting(false); }
  }

  function patchStep(key: number, patch: Partial<CaseStep>): void {
    setSteps((xs) => xs.map((x) => (x.key === key ? { ...x, ...patch } : x)));
  }

  if (loading) return <SkeletonDetail rows={5} />;
  if (err || !row) {
    return <Alert type="error" showIcon data-testid="fc-detail-load-error"
      message="用例详情没取到" description={err ?? "用例不存在或已删除"} />;
  }

  const stepColumns = [
    {
      // D1221：MS CaseStepItem 的序号列宽 107px（本地此前 56px 偏窄，序号和「用例步骤」挤在一起）。
      title: "序号", width: 107,
      render: (_: unknown, __: StepRow, index: number) => (
        <Typography.Text type="secondary" data-testid={`fcd-step-no-${index}`}>{index + 1}</Typography.Text>
      ),
    },
    {
      // D1220：MS CaseStepItem 表头是「用例步骤」（不是「步骤描述」，那是模型名）。
      title: "用例步骤",
      render: (_: unknown, r: StepRow, index: number) => (
        <Input.TextArea autoSize={{ minRows: 1, maxRows: 4 }} value={r.desc} disabled={!canUpdate}
          data-testid={`fcd-step-desc-${index}`} placeholder="这一步做了什么"
          onChange={(e) => patchStep(r.key, { desc: e.target.value })} />
      ),
    },
    {
      title: "预期结果",
      render: (_: unknown, r: StepRow, index: number) => (
        <Input.TextArea autoSize={{ minRows: 1, maxRows: 4 }} value={r.expected} disabled={!canUpdate}
          data-testid={`fcd-step-expected-${index}`} placeholder="应该看到什么"
          onChange={(e) => patchStep(r.key, { expected: e.target.value })} />
      ),
    },
    // D1065：与 MS 详情页 CaseStepItem 同形——文字链接「插入 / 复制 / 删」，插在当前行之后。
    ...(canUpdate ? [{
      // D1221：MS CaseStepItem 第四列有「操作」表头（本地此前是空表头，读起来像凭空多一列按钮）。
      title: "操作", width: 150,
      render: (_: unknown, r: StepRow, index: number) => (
        <div style={{ display: "flex", gap: 4, whiteSpace: "nowrap" }}>
          <Button type="text" size="small" data-testid={`fcd-step-insert-${index}`}
            onClick={() => setSteps((xs) => insertStepAfter(xs, index, { key: nextStepKey(), desc: "", expected: "" }))}>插入</Button>
          <Button type="text" size="small" data-testid={`fcd-step-copy-${index}`}
            onClick={() => setSteps((xs) => insertStepAfter(xs, index, { key: nextStepKey(), desc: r.desc, expected: r.expected }))}>复制</Button>
          <Button type="text" danger size="small" data-testid={`fcd-step-del-${index}`}
            disabled={isFirstAndOnlyStep(index, steps.length)}
            onClick={() => setSteps((xs) => removeStepAt(xs, index))}>删除</Button>
        </div>
      ),
    }] : []),
  ];

  return (
    <DetailPage testId="page-functional-case-detail" title="用例详情" actions={<>
        <Button icon={<ArrowLeftOutlined />} onClick={() => nav("/functional/cases")}>返回列表</Button>
        <Button icon={<ReloadOutlined />} onClick={() => void load()}>刷新</Button>
        {/* F-2：把这一条加进公共用例库。缺 publiccase:item:add 时整枚不进 DOM
            （本仓口径：无权限的入口点不进 DOM，不是画一枚按不动的钮）。
            放页头而不是新造页签：这页的从属数据卡（AutomationLinks 等）都在正文里，
            而「加入公共库」是对**这一条用例**的动作，不是它的一份从属数据。 */}
        {canAddPublicCase && (
          <Button data-testid="fc-detail-add-to-library" onClick={() => setPickLibraryOpen(true)}>
            添加到公共用例库
          </Button>
        )}
        {canUpdate && (
          <Button data-testid="fc-detail-follow" data-followed={row.followed ? "1" : "0"}
            loading={followBusy} onClick={() => void toggleFollow()}
            icon={<StarOutlined
              style={row.followed ? { color: "#faad14" } : { color: "#bfbfbf" }} />}>
            {row.followed ? "已关注" : "关注"}
          </Button>
        )}
        {/* D556：页内复制 / 页内删除（MS「更多」组的两件）。复制走 batchCopy 单条、
            删除走 deleteCase（回收）。都挂 functional:case:update / functional:case:delete。 */}
        {canUpdate && (
          <Button data-testid="fc-detail-copy" loading={copying} onClick={() => void doCopy()}>
            复制
          </Button>
        )}
        {canDelete && (
          <Button danger data-testid="fc-detail-delete" onClick={() => setDelOpen(true)}>
            删除
          </Button>
        )}
        <Typography.Text type="secondary" className="tp-text-sm">
          编号 {row.num} · 创建于 {fmtTime(row.created_at) ?? "—"} · 更新于 {fmtTime(row.updated_at) ?? "—"}
        </Typography.Text>
      </>}>

      {/* 两栏共用一条滚动轴（C3）：整块只在右栏之外滚，主栏与侧栏不会各滚各的。
          用 ScrollArea 而不是裸 div：滚动阴影 + 底部渐隐在这里最有意义——侧栏比主栏长时，
          到底了要看得出来。 */}
      <ScrollArea fill label="用例内容与从属数据" testId="fcd-columns-wrap">
      {/* D720：两栏之间是可拖拽分隔条（ResizableSplit），宽度偏好按项目落 localStorage。
          原 gap:12 的间距由 10px 热区 + 6px 可视条承担，paddingRight:4 不变。 */}
      <ResizableSplit
        testId="fcd-columns"
        storageKey="functional-case-detail.split"
        projectId={pid}
        label="调整用例内容与属性栏宽度"
        style={{ paddingRight: 4 }}
        left={(
          <>
            {/* ── 主栏：MS 功能用例详情把主区拆成六枚页签（用例详情 / 关联测试用例 / 关联缺陷 / 依赖关系 / 评论 / 变更记录）。
                这里只换容器：原先纵向堆叠的卡片整块搬进对应页签，内部字段、testid 与数据口径一字不动。
                forceRender 让未激活页签也照样渲染——原先进页就取的数据不因换容器变成按需请求。 */}
            <div data-testid="fcd-main" style={{ minWidth: 0 }}>
              <Tabs
                data-testid="fcd-tabs"
                items={[
                  {
                    key: "detail",
                    label: <span data-testid="fcd-tab-detail">用例详情</span>,
                    // forceRender：六个页签的数据都是进页就取（原先是纵向卡片）；保留 DOM 也让既有 testid 断言不受激活页签影响。
                    forceRender: true,
                    children: (
                      <>
                    <div className="tp-card tp-card--pad tp-card--gap">
                                {/* D1220：MS 用例详情顶部是「【编号】 名称」一行（名称不放在表单里，也不是「用例名称」
                                    字段）；等级/状态/模板收为一枚徽标组。fc-detail-title 仍只包名称（既有断言逐字等它）。 */}
                                <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                                  <span data-testid="fcd-num" className="tp-text-sm" style={{ color: "var(--tp-text-3)", fontWeight: 500 }}>
                                    【{row.num}】
                                  </span>
                                  {/* fc-detail-title 的 textContent 是既有断言锚点（等 row.name），且改名未保存前不能跟 state；
                                      所以做成 sr-only 的语义标题，视觉上就是紧挨着编号的可编辑标题输入（同一行，字号/字重同 h4）。 */}
                                  <Typography.Title level={4} data-testid="fc-detail-title" style={{
                                    position: "absolute", width: 1, height: 1, margin: -1, padding: 0,
                                    overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap", border: 0 }}>
                                    {row.name}
                                  </Typography.Title>
                                  <Input data-testid="fcd-field-name" maxLength={255} value={name} disabled={!canUpdate}
                                    variant="borderless" aria-label="用例名称" placeholder="一句话说清要验证什么"
                                    style={{ flex: "1 1 320px", minWidth: 160, paddingInline: 0,
                                      fontSize: 20, lineHeight: "28px", fontWeight: 600 }}
                                    onChange={(e) => setName(e.target.value)} />
                                  <Tag color={PRIO_COLOR[row.priority] ?? "default"} data-testid="fcd-priority-tag">{row.priority}</Tag>
                                  <Tag data-testid="fcd-status-tag">{caseStatusLabel(caseStatus)}</Tag>
                                  <Tag>{tpl?.name ?? "模板未取到"}</Tag>
                                  {row.recycled && <Tag color="red">回收站</Tag>}
                                </div>
                                {/* D726：MS 的用例详情把主表单从从属卡片里分出来（用例详情 / 关联用例 / 关联缺陷 / 评论 …）；
                                    本仓主卡此前只有标题+表单，没有分区名。只补一行小节标题，字段与 testid 一字不动。 */}
                                <Typography.Title level={5} style={{ marginTop: 4, marginBottom: 8 }} data-testid="fcd-section-content">
                                  用例内容
                                </Typography.Title>
                                <div className="tp-case-form" style={{ padding: 0, overflow: "visible" }}>
                                  <EditorField label="前置条件" hint="执行这条用例之前，环境 / 数据 / 账号需要处于什么状态">
                                    <Input.TextArea data-testid="fcd-field-precondition" rows={3} maxLength={20000}
                                      value={precondition} disabled={!canUpdate}
                                      placeholder="例如：已登录管理员账号；项目内已有默认模板"
                                      onChange={(e) => setPrecondition(e.target.value)} />
                                  </EditorField>
                                  <EditorField label="更改类型" hint="步骤描述逐行填写；文本描述用整段描述 + 预期结果">
                                    <Select data-testid="fcd-field-step-model" style={{ width: "100%" }}
                                      value={stepModel} disabled={!canUpdate}
                                      onChange={setStepModel} options={STEP_MODEL_OPTIONS} />
                                  </EditorField>
                                  {stepModel === "TEXT" ? (
                                    <>
                                      <EditorField label="步骤描述" hint="文本模式下整段描述执行步骤">
                                        <Input.TextArea data-testid="fcd-field-step-description" rows={4}
                                          maxLength={20000} value={stepDescription} disabled={!canUpdate}
                                          placeholder="例如：打开登录页，输入正确凭据并提交"
                                          onChange={(e) => setStepDescription(e.target.value)} />
                                      </EditorField>
                                      <EditorField label="预期结果" hint="文本模式下整段描述预期结果">
                                        <Input.TextArea data-testid="fcd-field-expected-result" rows={4}
                                          maxLength={20000} value={expectedResult} disabled={!canUpdate}
                                          placeholder="例如：跳转到首页并显示当前账号"
                                          onChange={(e) => setExpectedResult(e.target.value)} />
                                      </EditorField>
                                    </>
                                  ) : (
                                  <EditorField label="用例步骤" hint="每行一步；两列都空的行不会保存">
                                    <Table<StepRow> size="small" pagination={false} rowKey="key"
                                      className="tp-step-table" data-testid="fcd-steps"
                                      dataSource={steps} columns={stepColumns}
                                      locale={{ emptyText: canUpdate
                                        ? "还没有步骤；点下方「添加步骤」逐行补"
                                        : "这条用例没有步骤" }} />
                                    {canUpdate && (
                                      <Button type="dashed" block data-testid="fcd-step-add" style={{ marginTop: 8 }}
                                        onClick={() => setSteps((xs) => [...xs, { key: nextStepKey(), desc: "", expected: "" }])}>
                                        添加步骤
                                      </Button>
                                    )}
                                  </EditorField>
                                  )}
                                  <EditorField label="备注" hint="只给组内看，不影响执行判定">
                                    <Input.TextArea data-testid="fcd-field-remark" rows={3} maxLength={20000}
                                      value={remark} disabled={!canUpdate}
                                      placeholder="可选：执行注意事项、数据来源等"
                                      onChange={(e) => setRemark(e.target.value)} />
                                  </EditorField>
                                  <EditorField label="描述" hint="这条用例的背景与范围">
                                    <Input.TextArea data-testid="fcd-field-description" rows={3}
                                      value={description} disabled={!canUpdate}
                                      onChange={(e) => setDescription(e.target.value)} />
                                  </EditorField>
                                </div>
                              </div>

                    <div className="tp-card tp-card--pad tp-card--gap">
                                <Typography.Title level={5} style={{ marginTop: 0 }}>自定义字段</Typography.Title>
                                {tpl ? (
                                  <CustomFieldForm fields={tpl.fields} values={custom} onChange={setCustom}
                                    members={members} disabled={!canUpdate} />
                                ) : (
                                  <Typography.Text type="secondary" className="tp-text-sm">模板字段没取到；保存时不会提交自定义字段</Typography.Text>
                                )}
                              </div>

                    <div className="tp-card tp-card--pad tp-card--gap">
                                <Attachments projectId={pid} targetType="functional_case" targetId={row.id}
                                  canWrite={can(perms, "file:attachment:create")}
                                  canDelete={can(perms, "file:attachment:delete")} />
                              </div>
                      </>
                    ),
                  },
                  {
                    key: "automation",
                    label: (
                      <span data-testid="fcd-tab-automation">关联测试用例{autoCount != null && autoCount > 0 && (
                        <span className="tp-tabcount" data-testid="fcd-tab-count-automation">{autoCount}</span>
                      )}</span>
                    ),
                    // forceRender：六个页签的数据都是进页就取（原先是纵向卡片）；保留 DOM 也让既有 testid 断言不受激活页签影响。
                    forceRender: true,
                    children: (
                      <>
                    <div className="tp-card tp-card--pad tp-card--gap">
                                <AutomationLinks projectId={pid} caseId={row.id} canEdit={canUpdate}
                                  onCount={setAutoCount} />
                              </div>
                      </>
                    ),
                  },
                  {
                    key: "defects",
                    label: (
                      <span data-testid="fcd-tab-defects">关联缺陷{defectCount != null && defectCount > 0 && (
                        <span className="tp-tabcount" data-testid="fcd-tab-count-defects">{defectCount}</span>
                      )}</span>
                    ),
                    // forceRender：六个页签的数据都是进页就取（原先是纵向卡片）；保留 DOM 也让既有 testid 断言不受激活页签影响。
                    forceRender: true,
                    children: (
                      <>
                    <div className="tp-card tp-card--pad tp-card--gap">
                                <DefectLinksCard projectId={pid} caseId={row.id}
                                  canLink={can(perms, "defect:link:update")} canPick={can(perms, "defect:defect:read")}
                                  canCreate={can(perms, "defect:defect:create")} onCount={setDefectCount} />
                              </div>
                      </>
                    ),
                  },
                  {
                    key: "relations",
                    label: (
                      <span data-testid="fcd-tab-relations">依赖关系{relationCount != null && relationCount > 0 && (
                        <span className="tp-tabcount" data-testid="fcd-tab-count-relations">{relationCount}</span>
                      )}</span>
                    ),
                    // forceRender：六个页签的数据都是进页就取（原先是纵向卡片）；保留 DOM 也让既有 testid 断言不受激活页签影响。
                    forceRender: true,
                    children: (
                      <>
                    <div className="tp-card tp-card--pad tp-card--gap">
                                <RelationsCard projectId={pid} caseId={row.id} canEdit={canUpdate} caseName={row.name}
                                  onCount={setRelationCount} />
                              </div>
                      </>
                    ),
                  },
                  {
                    key: "comments",
                    label: (
                      <span data-testid="fcd-tab-comments">评论{commentCount != null && commentCount > 0 && (
                        <span className="tp-tabcount" data-testid="fcd-tab-count-comments">{commentCount}</span>
                      )}</span>
                    ),
                    // forceRender：六个页签的数据都是进页就取（原先是纵向卡片）；保留 DOM 也让既有 testid 断言不受激活页签影响。
                    forceRender: true,
                    children: (
                      <>
                    <div className="tp-card tp-card--pad tp-card--gap">
                                <CaseComments projectId={pid} caseId={row.id} meId={user?.id ?? ""} canWrite={canComment}
                                  onCount={setCommentCount} />
                              </div>
                      </>
                    ),
                  },
                  {
                    key: "history",
                    label: <span data-testid="fcd-tab-history">变更记录</span>,
                    // forceRender：六个页签的数据都是进页就取（原先是纵向卡片）；保留 DOM 也让既有 testid 断言不受激活页签影响。
                    forceRender: true,
                    children: (
                      <>
                    <div className="tp-card tp-card--pad tp-card--gap">
                                <ChangeHistoryCard projectId={pid} caseId={row.id} reloadKey={historyKey} />
                              </div>
                    
                              {/* D684：版本历史卡。缺 functional:case:read 时整块不进 DOM（本仓口径：
                                  无权限的入口点不进 DOM，不是画一枚按不动的钮）；页面能进来已隐含读权限，
                                  显式门控只为与其余从属卡同一纪律。 */}
                              {canRead && (

                    <div className="tp-card tp-card--pad tp-card--gap">
                                  <VersionHistoryCard projectId={pid} caseId={row.id} canRead={canRead}
                                    canCreate={canCreate} canUpdate={canUpdate} canDelete={canDelete}
                                    reloadKey={versionKey}
                                    onChanged={(openCaseId) => {
                                      if (openCaseId && openCaseId !== row.id) { nav("/functional/cases/" + openCaseId); return; }
                                      void load();
                                      setVersionKey((k) => k + 1);
                                    }} />
                                </div>
                              )}
                      </>
                    ),
                  },
                ]}
              />
            </div>
          </>
        )}
        right={(
          <>
            {/* ── 侧栏：属性 + 所属评审 + 元信息（常驻，不随主栏滚走） ── */}
            <aside data-testid="fcd-side" style={{ position: "sticky", top: 0 }}>
          <div className="tp-card tp-card--pad tp-card--gap">
            <Typography.Title level={5} style={{ marginTop: 0 }}>用例属性</Typography.Title>
            <div className="tp-case-form" style={{ padding: 0, overflow: "visible" }}>
              <EditorField label="用例状态" hint="未开始 / 进行中 / 已完成（与计划执行结论不是一回事）">
                <Select data-testid="fcd-field-status" style={{ width: "100%" }}
                  value={caseStatus} disabled={!canUpdate}
                  onChange={setCaseStatus} options={CASE_STATUS_OPTIONS} />
              </EditorField>
              <EditorField label="优先级">
                <Select data-testid="fcd-field-priority" style={{ width: "100%" }}
                  value={priority} disabled={!canUpdate} onChange={setPriority}
                  options={["P0", "P1", "P2", "P3"].map((v) => ({ value: v, label: v }))} />
              </EditorField>
              <EditorField label="所属模块">
                <Select data-testid="fcd-field-module" allowClear style={{ width: "100%" }}
                  value={moduleId ?? undefined} disabled={!canUpdate} placeholder="未分类"
                  onChange={(v) => setModuleId(v ?? null)} options={flattenModules(tree)} />
              </EditorField>
              <EditorField label="责任人" hint="可留空：还没定人时不伪造默认指派">
                <Select data-testid="fc-detail-owner" allowClear style={{ width: "100%" }}
                  value={ownerId ?? undefined} disabled={!canUpdate} placeholder="未指派"
                  onChange={(v) => setOwnerId(v ?? null)}
                  options={members.map((m) => ({
                    value: m.user_id, label: m.name ?? m.account ?? m.user_id,
                  }))} />
              </EditorField>
              <EditorField label="标签">
                <Select mode="tags" data-testid="fc-detail-tags" style={{ width: "100%" }}
                  value={tags} disabled={!canUpdate} placeholder="回车或逗号分隔"
                  tokenSeparators={[",", "，"]} onChange={(v: string[]) => setTags(v)} />
              </EditorField>
              {/* 模板与版本在详情里只读：模板创建后固定（换模板会让已有自定义字段静默失效），
                  版本改绑走列表页的抽屉，这里只如实报「现在是哪一个」。
                  D330 需求单号同理只读：单条绑定走列表页选中一行后的「批量编辑」。 */}
              <EditorField label="模板">
                <Typography.Text data-testid="fcd-template" className="tp-text-sm">
                  {tpl?.name ?? "模板未取到"}
                </Typography.Text>
              </EditorField>
              <EditorField label="所属版本">
                <Typography.Text data-testid="fcd-version" className="tp-text-sm" type={row.version_name ? undefined : "secondary"}>
                  {row.version_name ?? "未绑版本"}
                </Typography.Text>
              </EditorField>
              <EditorField label="需求单号" hint="本仓自由填写单号，不接需求平台：能不能点开要看你们有没有需求系统">
                <Typography.Text data-testid="fcd-demand" className="tp-text-sm" type={(demandId || row.demand_id) ? undefined : "secondary"}>
                  {demandId || row.demand_id || "未关联需求"}
                </Typography.Text>
              </EditorField>
              <EditorField label="用例类型">
                <Select data-testid="fcd-field-case-type" allowClear style={{ width: "100%" }}
                  value={caseType} disabled={!canUpdate} placeholder="未指定"
                  onChange={(v) => setCaseType(v ?? undefined)} options={CASE_TYPE_OPTIONS} />
              </EditorField>
              <EditorField label="执行方式">
                <Select data-testid="fcd-field-method" allowClear style={{ width: "100%" }}
                  value={method} disabled={!canUpdate} placeholder="未指定"
                  onChange={(v) => setMethod(v ?? undefined)} options={METHOD_OPTIONS} />
              </EditorField>
              <EditorField label="关联测试">
                <Space direction="vertical" size={6} style={{ width: "100%" }}>
                  <Select data-testid="fcd-field-test-id" allowClear style={{ width: "100%" }}
                    value={testId} disabled={!canUpdate} placeholder="选择关联测试类型"
                    onChange={(v) => setTestId(v ?? undefined)} options={RELATE_TEST_OPTIONS} />
                  {testId === "other" && (
                    <Input data-testid="fcd-field-other-test-name" value={otherTestName}
                      disabled={!canUpdate} placeholder="关联测试名称"
                      maxLength={255} onChange={(e) => setOtherTestName(e.target.value)} />
                  )}
                </Space>
              </EditorField>
              <EditorField label="需求平台">
                <Space direction="vertical" size={6} style={{ width: "100%" }}>
                  <Select data-testid="fcd-field-demand-platform" allowClear style={{ width: "100%" }}
                    value={demandPlatform} disabled={!canUpdate} placeholder="选择需求平台"
                    onChange={(v) => setDemandPlatform(v ?? undefined)} options={DEMAND_PLATFORM_OPTIONS} />
                  <Input data-testid="fcd-field-demand-id" value={demandId}
                    disabled={!canUpdate || !demandPlatform} placeholder="需求编号/链接"
                    maxLength={255} onChange={(e) => setDemandId(e.target.value)} />
                  {demandPlatform === "other" && (
                    <Input data-testid="fcd-field-demand-name" value={demandName}
                      disabled={!canUpdate} placeholder="需求名称"
                      maxLength={255} onChange={(e) => setDemandName(e.target.value)} />
                  )}
                </Space>
              </EditorField>
            </div>
          </div>

          <div className="tp-card tp-card--pad tp-card--gap">
            <Typography.Title level={5} style={{ marginTop: 0 }}>所在评审（{reviews.length}）</Typography.Title>
            {reviews.length === 0 ? (
              <Typography.Text type="secondary" className="tp-text-sm">尚未加入任何评审</Typography.Text>
            ) : (
              <Space direction="vertical" size={6} style={{ width: "100%" }}>
                {reviews.map((r) => {
                  const sm = REVIEW_STATUS_META[r.status] ?? { label: r.status, color: "default" };
                  const rm = RESULT_META[r.result] ?? { label: r.result, color: "default" };
                  return (
                    <Space key={r.review_id} size={8} wrap>
                      <Typography.Link onClick={() => nav("/reviews/" + r.review_id)}>
                        {r.review_name}
                      </Typography.Link>
                      <Tag color={sm.color}>{sm.label}</Tag>
                      <Tag color={rm.color}>{rm.label}</Tag>
                      {r.re_review && <Tag color="warning">重审</Tag>}
                      <Typography.Text type="secondary" className="tp-text-sm">
                        通过率 {r.pass_rate}%（{r.case_count} 条）
                      </Typography.Text>
                    </Space>
                  );
                })}
              </Space>
            )}
          </div>

          <div className="tp-card tp-card--pad tp-card--gap">
            <Typography.Title level={5} style={{ marginTop: 0 }}>档案</Typography.Title>
            <Typography.Text type="secondary" className="tp-text-sm" style={{ display: "block" }}>
              编号 {row.num}
            </Typography.Text>
            <Typography.Text type="secondary" className="tp-text-sm" style={{ display: "block" }}>
              创建于 {fmtTime(row.created_at) ?? "—"}
            </Typography.Text>
            <Typography.Text type="secondary" className="tp-text-sm" style={{ display: "block" }}>
              更新于 {fmtTime(row.updated_at) ?? "—"}
            </Typography.Text>
            {typeof row.follower_count === "number" && (
              <Typography.Text type="secondary" className="tp-text-sm"
                data-testid="fc-detail-follower-count" style={{ display: "block" }}>
                {row.follower_count} 人关注
              </Typography.Text>
            )}
          </div>
            </aside>
          </>
        )}
      />
      </ScrollArea>
      {saveErr && <Alert type="error" showIcon style={{ marginTop: 12 }} message={saveErr} />}
      {canUpdate && (
        <div style={{ flex: "0 0 auto", display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 8, paddingTop: 12 }}>
          {/* D557：有未保存改动时亮一句，与 SceneEditor 的 canvas-hint-dirty 同口径——
              让用户在点「返回列表」前就看见「这页还没存」。 */}
          {dirty && (
            <Typography.Text type="warning" data-testid="fcd-hint-dirty">有未保存修改（Ctrl+S 保存）</Typography.Text>
          )}
          <Button type="primary" data-testid="fc-detail-save" loading={saving} onClick={() => void save()}>
            保存
          </Button>
        </div>
      )}

      <PublicLibraryPicker open={pickLibraryOpen} projectId={pid} caseId={row.id}
        caseName={row.name} onClose={() => setPickLibraryOpen(false)} />

      {/* D556：删除确认。删除=回收（不抹掉，回收站可恢复），所以话说清「可恢复」。 */}
      <Modal centered open={delOpen} destroyOnHidden data-testid="fcd-delete-modal" title="删除这条用例？"
        okText="删除" okButtonProps={{ danger: true, loading: deleting, "data-testid": "fcd-delete-ok" }}
        cancelText="取消" onCancel={() => setDelOpen(false)} onOk={() => void doDelete()}>
        <Alert type="warning" showIcon
          message="删除后放入回收站，可在回收站恢复；彻底删除请到回收站操作。" />
      </Modal>

      {/* D557：未保存离开确认。useBlocker 拦下跳转后弹这句；放弃=proceed，留下=reset。 */}
      <Modal centered open={leaveOpen} destroyOnHidden data-testid="fcd-leave-guard-modal" title="有未保存的修改"
        okText="放弃修改并离开" okButtonProps={{ danger: true, "data-testid": "fcd-leave-go" }}
        cancelText="留下继续编辑" cancelButtonProps={{ "data-testid": "fcd-leave-stay" }}
        onOk={() => { if (blocker.state === "blocked") { blocker.proceed(); } setLeaveOpen(false); }}
        onCancel={() => { if (blocker.state === "blocked") { blocker.reset(); } setLeaveOpen(false); }}>
        <Alert type="warning" showIcon message="现在离开会丢掉未保存的修改（Ctrl+S 可保存）。" />
      </Modal>
    </DetailPage>
  );
}

export default function FunctionalCaseDetailPage() {
  const { id } = useParams();
  const { project } = useAuth();
  return <ProjectGate>{project && id ? <Detail id={id} /> : null}</ProjectGate>;
}
