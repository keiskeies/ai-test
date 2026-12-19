// 分享链接管理页（D620，§1.F）：全项目分享链接的集中读面 + 一键吊销。
//
// 为什么要有这一页：MS 没有「我发出的分享 / 全部吊销」界面，撤销只能逐对象或等过期
// （台账 E §1.F V）。本仓后端 share_link_list 的 target_type/target_id 都可空
// （schemas.py），不填就回全项目——缺的从来不是能力，是把手。
//
// 双视角（D620 补齐）：「全部有效链接」= 全项目；「我发出的」= 按创建人过滤。
// created_by 建链时一直有写（share_link_create 的 created_by=ctx.user_id），
// 此前没进 ShareOut——本次把它加进下发，过滤才有真依据，不是前端猜的。
// 历史行 created_by 可能为 NULL（模型列可空）：这类行归属不明，只进「全部」视图，
// 不假装是任何人发出的。
//
// 诚实条款：
// - 没选项目 / 无 share:link:read 位 / share.enable 关 → 三态各自一句话，不拿空列表冒充「没有」。
// - 吊销是 destructive：无 share:link:delete 位时整颗钮不渲染（不是置灰），一键吊销同理。
// - 一键吊销必须过确认弹窗，影响面写清：吊销几条、不可恢复、拿到链接的人立即失效。
// - 「共 N 条」只在拿到服务端 total 时出现；本页 list 回的是数组（无 total），故不写总数。
import { useCallback, useEffect, useMemo, useState } from "react";
import { Button, Card, Segmented, Table, Tag, Typography, message } from "antd";
import type { ColumnsType } from "antd/es/table";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import EmptyState from "../ui/EmptyState";
import RowActions from "../ui/RowActions";
import ModalShell from "../ui/ModalShell";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { shareApi, shareUrl, type ShareLink } from "../api/share";
import { ApiErr } from "../api/client";
import { useAppEnabled } from "../shared/projectApps";
import { fmtTime } from "../shared/timefmt";

/** 目标类型的中文词表：查不到原样输出原码，不编中文（词表纪律）。 */
const TARGET_LABEL: Record<ShareLink["target_type"], string> = {
  report: "报告", plan_report: "计划报告", api_doc: "接口文档", perf_report: "压测报告",
  ui_report: "UI 报告", // D688：UI 测试报告分享（词表与 share/models.py TARGET_TYPES 同步）。
};

export default function ShareManagePage() {
  const { project, user } = useAuth();
  const pid = project?.id ?? "";
  const perms = patternsForProject(project, user?.is_system_admin);
  const enabled = useAppEnabled(pid, "share.enable");
  const noGate = !can(perms, "share:link:read");
  const mayRevoke = can(perms, "share:link:delete");

  const [links, setLinks] = useState<ShareLink[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // 双视角：all=全部有效链接，mine=我发出的（按 created_by 过滤）。
  const [scope, setScope] = useState<"all" | "mine">("all");
  // 一键吊销确认弹窗的开关。
  const [revokeAllOpen, setRevokeAllOpen] = useState(false);
  const [revoking, setRevoking] = useState(false);

  const load = useCallback(async () => {
    if (!pid || noGate || !enabled) return;
    setLoading(true);
    try {
      const r = await shareApi.listAll(pid);
      setLinks(r.items); setErr(null);
    } catch (e) {
      // 失败要说出来并清数：留着旧数据翻页，读到的就是「第 3 页的新世界」配「第 1 页的总数」。
      setErr(e instanceof ApiErr ? e.message : "分享链接读取失败");
      setLinks(null);
    } finally { setLoading(false); }
  }, [pid, noGate, enabled]);

  useEffect(() => { void load(); }, [load]);

  // 「我发出的」：created_by 有真值才参与过滤；NULL 的历史行归属不明，只留在「全部」视图。
  const shown = useMemo(() => {
    if (!links) return links;
    if (scope === "mine" && user?.id) return links.filter((l) => l.created_by === user.id);
    return links;
  }, [links, scope, user?.id]);

  // 一键吊销的范围 = 当前视角下仍有效的行（已吊销的再吊一次是空操作，不凑数）。
  const activeIds = useMemo(
    () => (shown ?? []).filter((l) => !l.revoked_at).map((l) => l.id),
    [shown],
  );

  const revoke = useCallback(async (row: ShareLink): Promise<void> => {
    try {
      await shareApi.revoke(pid, row.id);
      message.success("已吊销");
      await load();
    } catch (e) {
      message.error(e instanceof ApiErr ? e.message : "吊销失败");
    }
  }, [pid, load]);

  // 逐条吊销（后端没有批量端点），任一条失败不中断其余，结束后如实报数。
  const revokeAll = useCallback(async (): Promise<void> => {
    setRevoking(true);
    let done = 0;
    for (const id of activeIds) {
      try {
        await shareApi.revoke(pid, id);
        done += 1;
      } catch { /* 单条失败继续吊其余的，最后统一报数 */ }
    }
    setRevoking(false);
    setRevokeAllOpen(false);
    if (done === 0) message.error("吊销失败，一条都没有成功");
    else if (done < activeIds.length) message.warning(`已吊销 ${done} 条，其余失败，请刷新后重试`);
    else message.success(`已吊销 ${done} 条链接`);
    await load();
  }, [pid, activeIds, load]);

  const columns = useMemo<ColumnsType<ShareLink>>(() => [
    { title: "标题", dataIndex: "title", key: "title",
      render: (v: string | null) => v || <Typography.Text type="secondary">（未命名）</Typography.Text> },
    { title: "对象", dataIndex: "target_type", key: "target", width: 110,
      render: (v: ShareLink["target_type"]) => TARGET_LABEL[v] ?? v },
    { title: "链接", key: "url", render: (_, r) => (
      <Typography.Text code className="tp-text-sm" copyable={{ text: shareUrl(r.token) }}>
        {r.share_path}
      </Typography.Text>) },
    { title: "密码", dataIndex: "has_password", key: "pwd", width: 70,
      render: (v: boolean) => (v ? <Tag>有</Tag> : "—") },
    { title: "过期", key: "exp", width: 170,
      render: (_, r) => (r.expires_at ? fmtTime(r.expires_at) ?? r.expires_at : "永不过期") },
    { title: "访问", dataIndex: "view_count", key: "views", width: 70 },
    { title: "状态", key: "st", width: 90, render: (_, r) => (
      r.revoked_at ? <Tag>已吊销</Tag> : <Tag color="green">有效</Tag>) },
    { title: "创建", key: "created", width: 170,
      render: (_, r) => fmtTime(r.created_at) ?? "—" },
    { title: "", key: "ops", width: 90, render: (_, r) => (
      !r.revoked_at && mayRevoke ? (
        <RowActions testId="share-row-actions"
          items={[{ key: "revoke", label: "吊销", danger: true, onClick: () => void revoke(r),
            testId: "share-revoke-" + r.id }]} />
      ) : null) },
  ], [mayRevoke, revoke]);

  return (
    <div className="tp-fill-stack" data-testid="page-share-manage">
      <PageHead title="分享管理" desc="集中查看与管理本项目发出的全部公开分享链接；吊销后立即失效。" />
      <ProjectGate>
        {!enabled ? (
          <EmptyState variant="locked" title="分享功能未开启"
            desc="本项目的分享开关处于关闭状态，链接管理不可用。" testId="share-manage-disabled" />
        ) : noGate ? (
          <EmptyState variant="locked" title="没有分享链接的读取权限"
            desc="需要 share:link:read 权限位才能查看与管理分享链接。" testId="share-manage-noperm" />
        ) : err ? (
          <EmptyState variant="error" title="分享链接读取失败" desc={err}
            primary={<Button data-testid="share-manage-retry" onClick={() => void load()}>重试</Button>}
            testId="share-manage-error" />
        ) : links === null ? (
          <Card size="small" className="tp-listpanel" loading style={{ minHeight: 200 }} />
        ) : (shown ?? []).length === 0 ? (
          // D417：分享链接只能由具体对象（报告/计划报告/接口文档/压测报告）详情页的
          // ShareButton 产生；本页是它们的集中读面，空态不另摆「去创建」的假门——创建入口
          // 住在别人的对象页里，这里只如实说明数据从哪来（同 RelationGraphDrawer 先例）。
          // desc 里不写「点/切到/用」再引「」的指针句：空态没有主把手，指针无处可去。
          <EmptyState variant="first" title="还没有分享链接"
            desc={scope === "mine"
              ? "你还没有发出过分享链接；他人发出的链接可在「全部有效链接」视角查看。"
              : "分享链接由报告、计划报告、接口文档、压测报告详情页的「分享」入口创建；本页集中查看与吊销。"}
            testId="share-manage-empty" />
        ) : (
          <Card size="small" className="tp-listpanel"
            title={<Segmented data-testid="share-scope" value={scope} onChange={(v) => setScope(v as "all" | "mine")}
              options={[{ value: "all", label: <span data-testid="share-scope-all">全部有效链接</span> },
                { value: "mine", label: <span data-testid="share-scope-mine">我发出的</span> }]} />}
            extra={mayRevoke && activeIds.length > 0 ? (
              <Button danger data-testid="share-revoke-all" onClick={() => setRevokeAllOpen(true)}>
                {`一键吊销 ${activeIds.length} 条`}</Button>
            ) : null}>
            <Table<ShareLink> rowKey="id" size="small" loading={loading} dataSource={shown ?? []}
              columns={columns} pagination={false} />
            <Typography.Paragraph type="secondary" className="tp-text-sm" style={{ marginBottom: 0 }}>
              {scope === "mine"
                ? "只列出你发出的链接；更早发出、未记录创建人的链接只在「全部有效链接」视角出现。吊销后不可恢复。"
                : "吊销后链接立即失效，拿到链接的人（含外部访客）将无法再访问对应内容。"}
            </Typography.Paragraph>
          </Card>
        )}
      </ProjectGate>
      {/* 一键吊销确认：影响面写清——吊几条、不可恢复、外部拿到链接的人立即失效。
          用 ModalShell（同 adbCases 彻底删除先例）：四档宽度语言统一，footer 固定。 */}
      <ModalShell size="sm" centered open={revokeAllOpen} title={`吊销全部 ${activeIds.length} 条有效链接？`}
        okText="确认吊销" cancelText="取消" okButtonProps={{ danger: true, "data-testid": "share-revoke-all-ok", loading: revoking }}
        onCancel={() => { if (!revoking) setRevokeAllOpen(false); }}
        onOk={() => void revokeAll()}>
        <Typography.Paragraph>
          将吊销当前视角下全部 {activeIds.length} 条有效链接，<Typography.Text strong>不可恢复</Typography.Text>。
        </Typography.Paragraph>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
          吊销后这些链接立即失效，拿到链接的人（含外部访客）将无法再访问对应内容。
        </Typography.Paragraph>
      </ModalShell>
    </div>
  );
}
