// 功能用例详情（D193 建页；D301 按 MS 的「内容为主 + 属性/评审在侧」重排）。
//
// D301 这一刀补的是**一处真缺口**，不只是布局：前置条件 / 步骤 / 备注 / 用例状态
// 这四项在列表页的抽屉里能改，详情页却一个字都不显示——点进来看不到「这条用例怎么执行」，
// 详情页就只剩名称与优先级。模板仍在创建后固定（与 MS 的模板选择器只在新建时出现一致），
// 模块可移动。
import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  Alert, Button, Input, Select, Space, Table, Tag, Typography, message,
} from "antd";
import { ArrowLeftOutlined, ReloadOutlined, StarOutlined } from "../ui/icons";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr, get } from "../api/client";
import {
  CASE_STATUS_OPTIONS, caseStatusLabel, functionalApi,
  type CaseDetail, type CaseStep, type FunctionalModuleNode,
} from "../api/functional";
import { projectMetaApi, type TemplateDetail } from "../api/projectMeta";
import { reviewApi, REVIEW_STATUS_META, RESULT_META, type CaseReviewLink } from "../api/review";
import CustomFieldForm from "../ui/CustomFields";
import Attachments from "../ui/Attachments";
import CaseComments from "../ui/CaseComments";
import CaseRelations from "../ui/CaseRelations";
import AutomationLinks from "../ui/AutomationLinks";
import EditorField from "../ui/EditorField";
import { fmtTime } from "../shared/timefmt";
import { flattenModules } from "./functionalCases";
import ScrollArea from "../ui/ScrollArea";
import { SkeletonDetail } from "../ui/Skeleton";

const PRIO_COLOR: Record<string, string> = { P0: "red", P1: "volcano", P2: "blue", P3: "default" };
type MemberRow = { user_id: string; account: string | null; name: string | null };
/** 步骤行要一个稳定 key（Table 的 rowKey），与列表页抽屉同款：下标会在删行后错位。 */
type StepRow = CaseStep & { key: number };
let stepKeySeq = 0;
const nextStepKey = (): number => { stepKeySeq += 1; return stepKeySeq; };

function Detail({ id }: { id: string }) {
  const { project, user } = useAuth();
  const nav = useNavigate();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canUpdate = can(perms, "functional:case:update");
  const canComment = can(perms, "functional:case:comment");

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
  const [saving, setSaving] = useState(false);
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const [followBusy, setFollowBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setErr(null);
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
      const d = await projectMetaApi.template(pid, c.template_id).catch(() => null);
      setTpl(d);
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
        module_id: moduleId, module_set: true,
        ...(tpl ? { custom_fields: custom } : {}),
      });
      setRow({ ...row, ...out });
      setCustom(out.custom_fields ?? {});
      setPrecondition(out.precondition ?? "");
      setSteps((out.steps ?? []).map((s) => ({ ...s, key: nextStepKey() })));
      setRemark(out.remark ?? "");
      setCaseStatus(out.case_status || "prepare");
      message.success("已保存");
    } catch (e) {
      if (e instanceof ApiErr) setSaveErr(e.message);
    } finally { setSaving(false); }
  }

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
      title: "序号", width: 56,
      render: (_: unknown, __: StepRow, index: number) => (
        <Typography.Text type="secondary" data-testid={`fcd-step-no-${index}`}>{index + 1}</Typography.Text>
      ),
    },
    {
      title: "步骤描述",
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
    ...(canUpdate ? [{
      title: "", width: 44,
      render: (_: unknown, r: StepRow, index: number) => (
        <Button type="text" danger size="small" data-testid={`fcd-step-del-${index}`}
          onClick={() => setSteps((xs) => xs.filter((x) => x.key !== r.key))}>删</Button>
      ),
    }] : []),
  ];

  return (
    <div data-testid="page-functional-case-detail" className="tp-fill-stack">
      <PageHead title="用例详情" />
      <Space style={{ marginBottom: 12 }} wrap>
        <Button icon={<ArrowLeftOutlined />} onClick={() => nav("/functional/cases")}>返回列表</Button>
        <Button icon={<ReloadOutlined />} onClick={() => void load()}>刷新</Button>
        {canUpdate && (
          <Button data-testid="fc-detail-follow" data-followed={row.followed ? "1" : "0"}
            loading={followBusy} onClick={() => void toggleFollow()}
            icon={<StarOutlined
              style={row.followed ? { color: "#faad14" } : { color: "#bfbfbf" }} />}>
            {row.followed ? "已关注" : "关注"}
          </Button>
        )}
        <Typography.Text type="secondary" className="tp-text-sm">
          编号 {row.num} · 创建于 {fmtTime(row.created_at) ?? "—"} · 更新于 {fmtTime(row.updated_at) ?? "—"}
        </Typography.Text>
      </Space>

      {/* 两栏共用一条滚动轴（C3）：整块只在右栏之外滚，主栏与侧栏不会各滚各的。
          用 ScrollArea 而不是裸 div：滚动阴影 + 底部渐隐在这里最有意义——侧栏比主栏长时，
          到底了要看得出来。 */}
      <ScrollArea fill label="用例内容与从属数据" testId="fcd-columns-wrap">
      <div data-testid="fcd-columns" style={{
        display: "flex", gap: 12, alignItems: "flex-start", paddingRight: 4,
      }}>
        {/* ── 主栏：用例内容 + 各类从属数据（MS 详情的主区域） ── */}
        <div data-testid="fcd-main" style={{ flex: "1 1 auto", minWidth: 0 }}>
          <div className="tp-card" style={{ padding: 16, marginBottom: 12 }}>
            <Space size={8} wrap style={{ marginBottom: 12 }}>
              <Tag color={PRIO_COLOR[row.priority] ?? "default"}>{row.priority}</Tag>
              <Tag data-testid="fcd-status-tag">{caseStatusLabel(caseStatus)}</Tag>
              <Tag>{tpl?.name ?? "模板未取到"}</Tag>
              {row.recycled && <Tag color="red">回收站</Tag>}
            </Space>
            <Typography.Title level={4} style={{ marginTop: 0 }} data-testid="fc-detail-title">{row.name}</Typography.Title>
            <div className="tp-case-form" style={{ padding: 0, overflow: "visible" }}>
              <EditorField label="用例名称" required>
                <Input data-testid="fcd-field-name" maxLength={255} value={name} disabled={!canUpdate}
                  placeholder="一句话说清要验证什么" onChange={(e) => setName(e.target.value)} />
              </EditorField>
              <EditorField label="前置条件" hint="执行这条用例之前，环境 / 数据 / 账号需要处于什么状态">
                <Input.TextArea data-testid="fcd-field-precondition" rows={3} maxLength={20000}
                  value={precondition} disabled={!canUpdate}
                  placeholder="例如：已登录管理员账号；项目内已有默认模板"
                  onChange={(e) => setPrecondition(e.target.value)} />
              </EditorField>
              <EditorField label="步骤描述" hint="每行一步；两列都空的行不会保存">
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

          <div className="tp-card" style={{ padding: 16, marginBottom: 12 }}>
            <Typography.Title level={5} style={{ marginTop: 0 }}>自定义字段</Typography.Title>
            {tpl ? (
              <CustomFieldForm fields={tpl.fields} values={custom} onChange={setCustom}
                members={members} disabled={!canUpdate} />
            ) : (
              <Typography.Text type="secondary" className="tp-text-sm">模板字段没取到；保存时不会提交自定义字段</Typography.Text>
            )}
          </div>

          <div className="tp-card" style={{ padding: 16, marginBottom: 12 }}>
            <Attachments projectId={pid} targetType="functional_case" targetId={row.id}
              canWrite={can(perms, "file:attachment:create")}
              canDelete={can(perms, "file:attachment:delete")} />
          </div>

          <div className="tp-card" style={{ padding: 16, marginBottom: 12 }}>
            <CaseRelations projectId={pid} caseId={row.id} canEdit={canUpdate} />
          </div>

          <div className="tp-card" style={{ padding: 16, marginBottom: 12 }}>
            <AutomationLinks projectId={pid} caseId={row.id} canEdit={canUpdate} />
          </div>

          <div className="tp-card" style={{ padding: 16, marginBottom: 12 }}>
            <CaseComments projectId={pid} caseId={row.id} meId={user?.id ?? ""} canWrite={canComment} />
          </div>
        </div>

        {/* ── 侧栏：属性 + 所属评审 + 元信息（常驻，不随主栏滚走） ── */}
        <aside data-testid="fcd-side" style={{
          flex: "0 0 clamp(300px, 24vw, 360px)", position: "sticky", top: 0,
        }}>
          <div className="tp-card" style={{ padding: 16, marginBottom: 12 }}>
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
                <Typography.Text data-testid="fcd-demand" className="tp-text-sm" type={row.demand_id ? undefined : "secondary"}>
                  {row.demand_id ?? "未关联需求"}
                </Typography.Text>
              </EditorField>
            </div>
          </div>

          <div className="tp-card" style={{ padding: 16, marginBottom: 12 }}>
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

          <div className="tp-card" style={{ padding: 16, marginBottom: 12 }}>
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
      </div>
      </ScrollArea>
      {saveErr && <Alert type="error" showIcon style={{ marginTop: 12 }} message={saveErr} />}
      {canUpdate && (
        <div style={{ flex: "0 0 auto", display: "flex", justifyContent: "flex-end", paddingTop: 12 }}>
          <Button type="primary" data-testid="fc-detail-save" loading={saving} onClick={() => void save()}>
            保存
          </Button>
        </div>
      )}
    </div>
  );
}

export default function FunctionalCaseDetailPage() {
  const { id } = useParams();
  const { project } = useAuth();
  return <ProjectGate>{project && id ? <Detail id={id} /> : null}</ProjectGate>;
}
