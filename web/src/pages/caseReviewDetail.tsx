// 评审详情（D194）：通过率/状态 + 用例表 + 单条/批量结论 + 评审人 + 历史 + 重审。
// 状态/通过率只从后端读（读时聚合），页面不重算。
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Alert, Button, Input, Progress, Segmented, Select, Space, Table, Tag, Typography, message, Modal } from "antd";
import { ArrowLeftOutlined, ReloadOutlined } from "../ui/icons";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr, get } from "../api/client";
import { functionalApi, type CaseRow, type MinderCase } from "../api/functional";
import {
  ACTION_LABEL, RESULT_META, REVIEW_STATUS_META, reviewApi,
  type ReviewCaseRow, type ReviewMinderCase, type ReviewMinderTree, type ReviewResultRow, type ReviewRow,
} from "../api/review";
import { useAppEnabled } from "../shared/projectApps";
import CaseMindmap from "../api/CaseMindmap";
import { fmtTime } from "../shared/timefmt";
import { ListPager } from "../shared/listPagination";
import SelectScopeTitle from "../ui/SelectScopeTitle";
import RowActions from "../ui/RowActions";
import BulkBar from "../ui/BulkBar";
import EmptyState from "../ui/EmptyState";
import { MAX_SELECT_ALL, fetchAllIds } from "../shared/selectAll";
import ModalShell from "../ui/ModalShell";
import { SkeletonDetail } from "../ui/Skeleton";

type MemberRow = { user_id: string; account: string | null; name: string | null };
type Action = "suggestion" | "pass" | "fail";

function SubmitModal({ open, title, busy, onClose, onSubmit }: {
  open: boolean;
  title: string;
  busy: boolean;
  onClose: () => void;
  onSubmit: (action: Action, comment: string) => Promise<void>;
}) {
  const [action, setAction] = useState<Action>("pass");
  const [comment, setComment] = useState("");
  useEffect(() => { if (open) { setAction("pass"); setComment(""); } }, [open]);
  return (
    <ModalShell open={open} onCancel={onClose} centered size="sm" title={title}
      okText="提交" cancelText="取消" okButtonProps={{ loading: busy, "data-testid": "review-submit-ok" }}
      onOk={() => {
        if (action === "fail" && !comment.trim()) { message.warning("不通过必须填写意见"); return; }
        void onSubmit(action, comment.trim());
      }}>
      <Space direction="vertical" size={10} style={{ width: "100%" }}>
        <Select data-testid="review-submit-action" value={action} style={{ width: 160 }}
          onChange={(v) => setAction(v as Action)}
          options={[
            { value: "pass", label: "通过" },
            { value: "fail", label: "不通过" },
            { value: "suggestion", label: "建议（不结论）" },
          ]} />
        <Input.TextArea data-testid="review-submit-comment" rows={4} value={comment}
          placeholder={action === "fail" ? "不通过必须填写意见" : "评审意见（可选）"}
          onChange={(e) => setComment(e.target.value)} />
      </Space>
    </ModalShell>
  );
}

function Detail({ id }: { id: string }) {
  const { project, user } = useAuth();
  const nav = useNavigate();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canUpdate = can(perms, "review:review:update");
  const canSubmit = can(perms, "review:result:create");

  // D342：评审脑图（作用域树）——受项目开关 minder.enable 管；只画本评审挂进的功能用例
  // 与用到的模块子树，树上只批评审结论（走 submit / reReview，不新开结构写端点）。
  const minderOn = useAppEnabled(pid, "minder.enable");
  const [minder, setMinder] = useState<ReviewMinderTree | null>(null);
  const [minderError, setMinderError] = useState<string | null>(null);
  const [view, setView] = useState<"list" | "mind">("list");
  const showMind = minderOn && view === "mind";

  const [review, setReview] = useState<ReviewRow | null>(null);
  const [rows, setRows] = useState<ReviewCaseRow[]>([]);
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [current, setCurrent] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [total, setTotal] = useState<number | null>(null);
  const [resultFilter, setResultFilter] = useState<string | undefined>();
  const [todoOnly, setTodoOnly] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  // D398：表头「选择所有数据 / 选择可见数据」（与场景页 D291 同口径）。
  const [selAll, setSelAll] = useState(false);
  const [selAllBusy, setSelAllBusy] = useState(false);
  const selAllRef = useRef(false);
  const selAllSigRef = useRef("");
  const [busy, setBusy] = useState(false);

  const [submitTarget, setSubmitTarget] = useState<ReviewCaseRow | null>(null);
  const [batchOpen, setBatchOpen] = useState(false);
  const [assocOpen, setAssocOpen] = useState(false);
  const [reviewerOpen, setReviewerOpen] = useState(false);
  const [history, setHistory] = useState<{ caseId: string; name: string; rows: ReviewResultRow[] } | null>(null);
  const [candidates, setCandidates] = useState<CaseRow[]>([]);
  const [assocIds, setAssocIds] = useState<string[]>([]);
  const [reviewerIds, setReviewerIds] = useState<string[]>([]);
  const [reviewerMode, setReviewerMode] = useState<"replace" | "append">("replace");

  /** D398：列表条件的唯一组装点——load 与「选择所有数据」的翻页拉取共用。 */
  const buildListQuery = useCallback((sizeArg: number, currentArg: number) => ({
    project_id: pid, review_id: id, result: resultFilter,
    todo_only: todoOnly || undefined, current: currentArg, size: sizeArg,
  }), [pid, id, resultFilter, todoOnly]);
  /** 筛选指纹：全选只对「按下全选时的那套条件」负责；筛选变化即退出。 */
  const filterSig = JSON.stringify([pid, id, resultFilter, todoOnly]);

  const load = useCallback(async () => {
    setLoading(true); setErr(null);
    // D398：换筛选 = 换集合，退出全选模式并清空；同筛选下翻页保留跨页全量。
    if (selAllRef.current && selAllSigRef.current !== filterSig) {
      selAllRef.current = false;
      setSelAll(false);
      setSelected([]);
    }
    try {
      const [r, cs] = await Promise.all([reviewApi.get(pid, id), reviewApi.cases(buildListQuery(pageSize, current))]);
      setReview(r); setRows(cs.items); setTotal(cs.total);
    } catch (e) {
      setErr(e instanceof ApiErr ? e.message : "评审详情加载失败");
    } finally { setLoading(false); }
  }, [buildListQuery, filterSig, pid, id, current, pageSize]);
  useEffect(() => { void load(); }, [load]);

  // ── D398：表头全选范围（复刻 MS「选择所有数据 / 选择可见数据」）───────────────
  /** 只选当前页（MS 的「选择可见数据」） */
  function pickVisible(on: boolean): void {
    selAllRef.current = false;
    setSelAll(false);
    setSelected(on ? rows.map((r) => r.case_id) : []);
  }
  async function selectAllData(): Promise<void> {
    setSelAllBusy(true);
    try {
      const { ids, truncated } = await fetchAllIds(
        async (cur) => {
          const page = await reviewApi.cases(buildListQuery(200, cur));
          return { items: page.items, total: page.total ?? null };
        },
        (r) => r.case_id,
      );
      selAllRef.current = true;
      selAllSigRef.current = filterSig;
      setSelAll(true);
      setSelected(ids);
      if (truncated) message.warning("一次最多全选 " + MAX_SELECT_ALL + " 条，请先用筛选缩小范围");
      else message.success("已选择当前筛选下的 " + ids.length + " 条用例");
    } catch {
      message.error("全选失败：没有取完当前筛选下的用例，请重试");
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

  useEffect(() => {
    void (async () => {
      try {
        const r = await get<{ items: MemberRow[] }>("/projects/" + encodeURIComponent(pid) + "/members",
          { silent: true });
        setMembers(r.items);
      } catch { setMembers([]); }
    })();
  }, [pid]);

  async function submitOne(target: ReviewCaseRow, action: Action, comment: string): Promise<void> {
    setBusy(true);
    try {
      await reviewApi.submit(pid, id, target.case_id, action, comment || undefined);
      message.success("结论已提交");
      setSubmitTarget(null);
      await load();
    } catch { /* toast */ } finally { setBusy(false); }
  }

  async function submitBatch(action: Action, comment: string): Promise<void> {
    setBusy(true);
    try {
      const out = await reviewApi.batchSubmit(pid, id, selected, action, comment || undefined);
      message.success("已提交 " + out.affected + " 条" + (out.skipped.length ? "，跳过 " + out.skipped.length + " 条" : ""));
      setBatchOpen(false); clearSel();
      await load();
    } catch { /* toast */ } finally { setBusy(false); }
  }

  async function reReview(row: ReviewCaseRow): Promise<void> {
    try {
      await reviewApi.reReview(pid, id, row.case_id);
      message.success("已重新提审");
      await load();
    } catch { /* toast */ }
  }

  async function removeRow(row: ReviewCaseRow): Promise<void> {
    Modal.confirm({
      centered: true, title: "从评审移除「" + (row.case_name ?? row.case_id) + "」？",
      content: "该用例在此评审里的结论历史会一起删除。",
      okText: "移除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        await reviewApi.disassociate(pid, id, row.case_id);
        message.success("已移除");
        await load();
      },
    });
  }

  async function openHistory(row: ReviewCaseRow): Promise<void> {
    try {
      const r = await reviewApi.history(pid, id, row.case_id);
      setHistory({ caseId: row.case_id, name: row.case_name ?? row.case_id, rows: r.items });
    } catch { /* toast */ }
  }

  async function openAssoc(): Promise<void> {
    setAssocIds([]);
    setAssocOpen(true);
    try {
      const r = await functionalApi.listCases({ project_id: pid, current: 1, size: 200 });
      setCandidates(r.items.filter((c) => !c.recycled));
    } catch { setCandidates([]); }
  }

  async function submitAssoc(): Promise<void> {
    if (assocIds.length === 0) return;
    setBusy(true);
    try {
      const out = await reviewApi.associate(pid, id, assocIds);
      message.success("已关联 " + out.created + " 条" + (out.skipped ? "，跳过 " + out.skipped + " 条" : ""));
      setAssocOpen(false); await load();
    } catch { /* toast */ } finally { setBusy(false); }
  }

  async function submitReviewers(): Promise<void> {
    if (selected.length === 0 || reviewerIds.length === 0) return;
    setBusy(true);
    try {
      await reviewApi.setReviewers(pid, id, selected, reviewerIds, reviewerMode);
      message.success("评审人已更新");
      setReviewerOpen(false); await load();
    } catch { /* toast */ } finally { setBusy(false); }
  }

  useEffect(() => {
    if (!minderOn) { setMinder(null); return; }
    let dead = false;
    reviewApi.reviewMinder(pid, id).then(
      (t) => { if (!dead) { setMinder(t); setMinderError(null); } },
      (e: unknown) => { if (!dead) { setMinder(null); setMinderError(e instanceof ApiErr ? e.message : "评审脑图没取到"); } },
    );
    return () => { dead = true; };
  }, [pid, id, minderOn, loading]);

  /** 树上批一条评审结论（case_id 定位）：复用既有的单条评审弹窗（submit 端点，不新开结构写）。 */
  function markReviewCase(raw: MinderCase): void {
    const c = raw as ReviewMinderCase;
    setSubmitTarget({ id: c.id, case_id: c.id, review_id: id, case_name: c.name, case_exists: c.name !== "",
      result: c.result, re_review: c.re_review, reviewers: [], updated_at: null } as ReviewCaseRow);
  }
  function reviewCaseBadge(raw: MinderCase): ReactNode {
    const c = raw as ReviewMinderCase;
    const m = RESULT_META[c.result] ?? { label: c.result, color: "default" };
    return (
      <Space size={4} data-testid={"review-minder-badge-" + c.id}>
        <Tag color={m.color}>{m.label}</Tag>
        {c.re_review && <Tag color="warning">重审</Tag>}
      </Space>
    );
  }

  if (loading && !review) return <SkeletonDetail rows={4} />;
  if (err || !review) {
    return <Alert type="error" showIcon data-testid="review-detail-load-error"
      message="评审详情没取到" description={err ?? "评审不存在"} />;
  }
  const sm = REVIEW_STATUS_META[review.status] ?? { label: review.status, color: "default" };

  return (
    <div data-testid="page-case-review-detail" className="tp-fill-stack">
      <PageHead title="评审详情" />
      <Space style={{ marginBottom: 12 }} wrap>
        <Button icon={<ArrowLeftOutlined />} onClick={() => nav("/reviews")}>返回列表</Button>
        <Button icon={<ReloadOutlined />} onClick={() => void load()}>刷新</Button>
      </Space>

      <div className="tp-card" style={{ padding: 16, marginBottom: 12 }}>
        <Space align="center" size={12} wrap>
          <Typography.Title level={4} style={{ margin: 0 }} data-testid="review-detail-title">{review.name}</Typography.Title>
          <Tag color={sm.color}>{sm.label}</Tag>
          <Tag>{review.pass_rule === "multiple" ? "多人通过" : "单人通过"}</Tag>
          {review.tags?.map((t) => <Tag key={t} data-testid="review-detail-tag">{t}</Tag>)}
          <Typography.Text type="secondary" className="tp-text-sm">
            编号 {review.num} · 创建人 {review.created_by_name ?? "—"} · 更新于 {fmtTime(review.updated_at) ?? "—"}
          </Typography.Text>
        </Space>
        <Space size={24} style={{ marginTop: 12 }} wrap>
          <Progress type="line" percent={review.pass_rate} style={{ width: 260 }}
            status={review.status === "completed" && review.pass_count < review.case_count ? "exception" : "normal"} />
          <Typography.Text>通过 {review.pass_count} / 共 {review.case_count} 条</Typography.Text>
          <Typography.Text type="secondary">已出结论 {review.resolved_count} 条</Typography.Text>
          <Typography.Text type="secondary">评审人 {review.reviewer_count} 人</Typography.Text>
        </Space>
        {review.description && (
          <Typography.Paragraph style={{ marginTop: 8, marginBottom: 0 }}>{review.description}</Typography.Paragraph>
        )}
      </div>

      <div className="tp-card" style={{ padding: 16 }}>
        <Space style={{ marginBottom: 10 }} wrap>
          <Typography.Title level={5} style={{ margin: 0 }}>评审用例（{review.case_count}）</Typography.Title>
          {minderOn && (
            <Segmented size="small" data-testid="review-view" value={showMind ? "mind" : "list"}
              onChange={(v) => setView(v === "mind" ? "mind" : "list")}
              options={[
                { value: "list", label: "列表" },
                { value: "mind", label: "脑图" },
              ]} />
          )}
          {!showMind && (<>
          {canUpdate && (
            <Button size="small" data-testid="review-assoc" onClick={() => void openAssoc()}>关联用例</Button>
          )}
          </>)}
          <Select allowClear placeholder="结论筛选" style={{ width: 120 }} value={resultFilter}
            options={Object.entries(RESULT_META).map(([value, m]) => ({ value, label: m.label }))}
            onChange={(v) => { setResultFilter(v); setCurrent(1); }} />
          <Select allowClear placeholder="只看我的待办" style={{ width: 140 }}
            value={todoOnly ? "todo" : undefined}
            options={[{ value: "todo", label: "我的待办" }]}
            onChange={(v) => { setTodoOnly(v === "todo"); setCurrent(1); }} />
        </Space>
        {/* 批量条（接口页口径）：勾选才出现，另起一行，不挤工具栏——原先三枚批量钮与计数
            常驻工具栏，勾选一变整条线左右抖动（规范 §4.2）。 */}
        {!showMind && selected.length > 0 && (canSubmit || canUpdate) && (
          <BulkBar testId="review-detail-batch-bar" count={selected.length} scope={selAll ? "all" : "page"}
            pageLabel={<span data-testid="review-detail-batch-count">已选 {selected.length} 项</span>}
            allLabel={<span data-testid="review-detail-batch-count">已全选当前筛选下 {selected.length} 项</span>}
            onClear={clearSel}
            actions={(<>
              {canSubmit && (
                <Button size="small" type="primary" data-testid="review-batch-submit"
                  onClick={() => setBatchOpen(true)}>批量评审（{selected.length}）</Button>
              )}
              {canUpdate && (
                <Button size="small" data-testid="review-batch-reviewers"
                  onClick={() => { setReviewerIds([]); setReviewerMode("replace"); setReviewerOpen(true); }}>
                  批量改评审人
                </Button>
              )}
              {canUpdate && (
                <Button size="small" data-testid="review-batch-rereview"
                  onClick={async () => {
                    try {
                      await reviewApi.batchReReview(pid, id, selected);
                      message.success("已重新提审");
                      clearSel(); await load();
                    } catch { /* toast */ }
                  }}>
                  批量重审
                </Button>
              )}
            </>)} />
        )}
        {!showMind && <Table<ReviewCaseRow> rowKey="case_id" loading={loading} dataSource={rows} pagination={false}
          rowSelection={{
            selectedRowKeys: selected,
            // D398：手动勾/取消 = 退出「所有数据」模式
            onChange: (keys) => { selAllRef.current = false; setSelAll(false); setSelected(keys.map(String)); },
            columnWidth: 64,
            columnTitle: (
              <SelectScopeTitle testIdPrefix="review-detail"
                allSelected={selAll}
                pageAll={rows.length > 0 && rows.every((r) => selected.includes(r.case_id))}
                pageSome={rows.some((r) => selected.includes(r.case_id))}
                visibleCount={rows.length} totalCount={total} busy={selAllBusy}
                onToggle={(on) => pickVisible(on)}
                onPickVisible={(on) => pickVisible(on)}
                onSelectAll={() => void selectAllData()} />
            ),
          }}
          locale={{ emptyText: <EmptyState
            variant={resultFilter !== undefined || todoOnly ? "filtered" : "first"}
            title={resultFilter !== undefined || todoOnly
              ? "当前筛选（结论 / 我的待办）下没有用例" : "评审里还没有用例"} /> }}
          columns={[
            { title: "用例", key: "name", render: (_, r) => (
              r.case_exists ? (
                <Typography.Link onClick={() => nav("/functional/cases/" + r.case_id)}>
                  {r.case_name ?? r.case_id}
                </Typography.Link>
              ) : <Typography.Text type="secondary">对象已不存在（{r.case_id.slice(0, 8)}）</Typography.Text>
            ) },
            { title: "评审人", key: "reviewers", width: 200, render: (_, r) => (
              r.reviewers.length ? r.reviewers.map((x) => <Tag key={x.user_id}>{x.name ?? x.user_id}</Tag>)
                : <Typography.Text type="secondary">未分派</Typography.Text>) },
            { title: "结论", dataIndex: "result", width: 110, render: (v: string, r) => {
              const m = RESULT_META[v] ?? { label: v, color: "default" };
              return (
                <Space size={4}>
                  <Tag color={m.color}>{m.label}</Tag>
                  {r.re_review && <Tag color="warning">重审</Tag>}
                </Space>
              );
            } },
            { title: "更新时间", key: "upd", width: 140, render: (_, r) => (
              <Typography.Text type="secondary" className="tp-text-sm">
                {fmtTime(r.updated_at, { seconds: false }) ?? "—"}
              </Typography.Text>) },
            { title: "", key: "ops", width: 96, fixed: "right", render: (_, r) => {
              // 行操作合并（规范 §3.1）：评审是这一行的主动作，但只有「分派给我 / 我是管理员 /
              // 还没分派」才点得动——点不动的入口不摆假门（§11 权限），退回把「历史」这条
              // 人人都能看的查看动作提为主操作，其余进 ⋯。菜单序：查看 → 修改 → 危险。
              const canReview = canSubmit && (r.reviewers.length === 0 || user?.is_system_admin
                || r.reviewers.some((x) => x.user_id === user?.id));
              return (
                <RowActions testId="review-row-actions"
                  primary={canReview
                    ? { label: "评审", testId: "review-case-submit", onClick: () => setSubmitTarget(r) }
                    : { label: "历史", testId: "review-case-history", onClick: () => void openHistory(r) }}
                  items={[
                    ...(canReview ? [{ key: "history", label: "历史",
                      testId: "review-case-history", onClick: () => void openHistory(r) }] : []),
                    ...(canUpdate ? [{ key: "rereview", label: "重审",
                      onClick: () => void reReview(r) }] : []),
                    ...(canUpdate ? [{ key: "remove", label: "移除", danger: true, separatorBefore: true,
                      onClick: () => void removeRow(r) }] : []),
                  ]} />
              );
            } },
          ]}
          footer={() => (
            <div className="tp-cardfoot">
              <Typography.Text type="secondary" className="tp-cardfoot-note tp-text-sm">
                结论由分派评审人或系统管理员提交；不通过必须填意见
              </Typography.Text>
              <ListPager current={current} pageSize={pageSize} total={total}
                onPage={setCurrent} onPageSize={(s) => { setPageSize(s); setCurrent(1); }} />
            </div>
          )}
        />}
        {showMind && (
          <div data-testid="review-minder">
            {minderError && (
              <Alert type="error" showIcon style={{ marginBottom: 8 }} data-testid="review-minder-error"
                message="评审脑图加载失败" description={minderError} />
            )}
            <CaseMindmap projectId={pid} canEdit={false}
              data={minder ?? undefined}
              caseBadge={reviewCaseBadge}
              onMarkResult={canSubmit ? markReviewCase : undefined}
              onOpenCase={(cid) => nav("/functional/cases/" + cid)} />
          </div>
        )}
      </div>

      <SubmitModal open={submitTarget !== null}
        title={"评审：" + (submitTarget?.case_name ?? "")}
        busy={busy} onClose={() => setSubmitTarget(null)}
        onSubmit={(action, comment) => submitOne(submitTarget!, action, comment)} />
      <SubmitModal open={batchOpen} title={"批量评审 " + selected.length + " 条用例"}
        busy={busy} onClose={() => setBatchOpen(false)}
        onSubmit={(action, comment) => submitBatch(action, comment)} />

      <ModalShell open={assocOpen} onCancel={() => setAssocOpen(false)} centered size="md"
        title="关联用例" okText={"关联" + (assocIds.length ? "（" + assocIds.length + "）" : "")}
        cancelText="取消" okButtonProps={{ loading: busy, disabled: assocIds.length === 0 }}
        onOk={() => void submitAssoc()}>
        <Select mode="multiple" style={{ width: "100%" }} value={assocIds} onChange={setAssocIds}
          optionFilterProp="label" placeholder="选择要加入评审的用例"
          options={candidates.map((c) => ({ value: c.id, label: c.num + " " + c.name }))} />
        <Typography.Paragraph type="secondary" className="tp-text-sm" style={{ marginTop: 8 }}>
          未指定评审人时沿用本评审已有评审人；重复关联会跳过。
        </Typography.Paragraph>
      </ModalShell>

      <ModalShell open={reviewerOpen} onCancel={() => setReviewerOpen(false)} centered size="md"
        title={"改评审人（已选 " + selected.length + " 条用例）"}
        okText="应用" cancelText="取消" okButtonProps={{ loading: busy, disabled: reviewerIds.length === 0 }}
        onOk={() => void submitReviewers()}>
        <Space direction="vertical" size={10} style={{ width: "100%" }}>
          <Select value={reviewerMode} style={{ width: 160 }} onChange={(v) => setReviewerMode(v as "replace" | "append")}
            options={[{ value: "replace", label: "整体替换" }, { value: "append", label: "追加" }]} />
          <Select mode="multiple" style={{ width: "100%" }} value={reviewerIds} onChange={setReviewerIds}
            optionFilterProp="label" placeholder="选择评审人"
            options={members.map((m) => ({ value: m.user_id, label: m.name ?? m.account ?? m.user_id }))} />
        </Space>
      </ModalShell>

      <ModalShell open={history !== null} onCancel={() => setHistory(null)} centered size="md"
        title={"结论历史：" + (history?.name ?? "")} footer={null}>
        <Table rowKey="id" size="small" pagination={false} dataSource={history?.rows ?? []}
          columns={[
            { title: "评审人", key: "u", render: (_, x) => x.user_name ?? x.user_id },
            { title: "动作", dataIndex: "action", width: 100, render: (v: string) => ACTION_LABEL[v] ?? v },
            { title: "意见", dataIndex: "comment", render: (v: string | null) => v ?? "—" },
            { title: "有效", dataIndex: "active", width: 70, render: (v: boolean) => v ? <Tag color="green">有效</Tag> : <Tag>作废</Tag> },
            { title: "时间", key: "t", width: 150, render: (_, x) => fmtTime(x.created_at) ?? "—" },
          ]} />
      </ModalShell>
    </div>
  );
}

export default function CaseReviewDetailPage() {
  const { id } = useParams();
  const { project } = useAuth();
  return <ProjectGate>{project && id ? <Detail id={id} /> : null}</ProjectGate>;
}
