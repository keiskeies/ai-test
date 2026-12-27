// 计划详情·计划报告页签（C1c：从 planDetail.tsx 抽出，自带取数）。
//
// 报告是**生成时刻的快照**：这一节的读、改（改名）、删、生成各自一门，门的判据
// 全在这一节内部；页体只需要把 planId 与权限传进来。三个动作的回执都需要重取本表，
// 所以它们跟 loadReports 一起留在同一个文件里——跨文件传 loadReports 才是真耦合。
import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Input, Modal, Space, Table, Typography, message } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useNavigate } from "react-router-dom";
import { ApiErr } from "../../api/client";
import { planApi, type PlanReportListRow } from "../../api/plan";
import { can } from "../../auth/perms";
import { ratePct } from "../../shared/passRate";
import { fmtDuration } from "../../shared/numfmt";
import { PLAN_DISPLAY, PLAN_REPORT_TRIGGER_LABEL, TRIGGERS } from "../../shared/runVocab";
import { ListPager } from "../../shared/listPagination";
import SectionCard from "../../ui/SectionCard";
import RowActions from "../../ui/RowActions";
import type { RowActionItem, RowOperatorItem } from "../../ui/RowActions";
import { DeleteOutlined, FileTextOutlined } from "../../ui/icons";
import EmptyState from "../../ui/EmptyState";
import { bindReportColumns } from "../../ui/reportColumns";
import { PassRing } from "../reports";
import { EchoBlock } from "./cells";

export default function ReportsTab({
  planId, projectId, perms, refreshToken,
}: {
  planId: string;
  projectId: string;
  perms: string[];
  refreshToken: number;
}) {
  const nav = useNavigate();
  const canReportRead = can(perms, "testplan:report:read");
  const canReportCreate = can(perms, "testplan:report:create");
  // D210：改名（:update）与删除（:delete）各按自己的位渲染——缺位不摆钮，不演禁用假门。
  const canReportUpdate = can(perms, "testplan:report:update");
  const canReportDelete = can(perms, "testplan:report:delete");

  const [reports, setReports] = useState<PlanReportListRow[]>([]);
  const [reportTotal, setReportTotal] = useState<number | null>(null);
  const [reportCurrent, setReportCurrent] = useState(1);
  const [reportPageSize, setReportPageSize] = useState(50);
  const [reportsError, setReportsError] = useState<string | null>(null);
  const [reportBusy, setReportBusy] = useState(false);

  const loadReports = useCallback(async (): Promise<void> => {
    if (!canReportRead) return;
    try {
      const page = await planApi.listReports(planId,
        { project_id: projectId, current: reportCurrent, size: reportPageSize });
      setReports(page.items);
      setReportTotal(page.total ?? null);
      setReportsError(null);
    } catch (e: unknown) {
      setReports([]); setReportTotal(null);
      setReportsError(e instanceof ApiErr ? e.message : "报告列表加载失败");
    }
  }, [canReportRead, projectId, planId, reportCurrent, reportPageSize]);
  useEffect(() => { void loadReports(); }, [loadReports, refreshToken]);

  function generateReport(): void {
    setReportBusy(true);
    planApi.createReport(planId, { project_id: projectId })
      .then(() => {
        message.success("报告已生成（当前结论定格为快照）");
        void loadReports();
      })
      .catch(() => { /* 原话已由 client toast */ })
      .finally(() => setReportBusy(false));
  }

  // D210：改名 = 只改标题（后端 plan_report_rename 只写 name 一列），不重新生成、不动快照。
  // 输入框用 Modal.confirm 内联（不引第二套表单组件）；空名在本地拦下（不把一次必然 422 的
  // 请求发出去），失败保持弹窗（Promise.reject）让用户改。
  function renameReport(row: PlanReportListRow): void {
    let next = row.name;
    Modal.confirm({
      centered: true,
      title: `重命名报告「${row.name}」`,
      content: (
        <Input defaultValue={row.name} maxLength={200} data-testid="plan-report-rename-input"
          onChange={(e) => { next = e.target.value; }} />
      ),
      okText: "保存", cancelText: "取消",
      okButtonProps: { "data-testid": "plan-report-rename-ok" } as never,
      onOk: async () => {
        const name = next.trim();
        if (!name) {
          message.error("报告名不能为空");
          return Promise.reject(new Error("empty"));
        }
        try {
          await planApi.renameReport(row.id, { project_id: projectId, name });
          message.success("报告已改名");
          void loadReports();
        } catch {
          return Promise.reject(new Error("rename failed"));
        }
      },
    });
  }

  function removeReport(row: PlanReportListRow): void {
    Modal.confirm({
      centered: true,
      title: `删除报告「${row.name}」？`,
      content: "报告与其全部明细会一起物理删除（后端同事务级联，只删这一份）。不可恢复。",
      okText: "删除", cancelText: "取消",
      okButtonProps: { danger: true, "data-testid": "plan-report-delete-ok" } as never,
      onOk: async () => {
        try {
          await planApi.deleteReport(row.id, { project_id: projectId });
          message.success("报告已删除");
          void loadReports();
        } catch {
          return Promise.reject(new Error("delete failed"));
        }
      },
    });
  }

  // F-7 接线：名称 / 结果 / 通过率 / 创建时间 / 操作五列改由 `ui/reportColumns.tsx`
  // （kind="plan"）产出 —— 这一站的收益是**结果列从 Tag 变成 StatusDot**（与报告中心同形状，
  // 状态是「程度」不是「分类」，`ui/StatusDot.tsx:1-5`），以及三处列头改口（裁定 3）：
  // 报告名→名称、生成时状态→结果、生成时间→创建时间。
  //
  // ⚠ 这一页的表是**裸 antd Table**（卡体内嵌，不接列偏好、没有勾选列），所以：
  //  · 没有 applyColumnPrefs / columnsScrollX 要接 —— 模板返回全列就是这里要的；
  //  · 锚点整格交给 rowTestId，产出的三个名字与今天**逐字相同**
  //    （`plan-report-row-{id}` / `plan-report-status-{id}` / `plan-report-pass-{id}`，
  //     `planDetail.test.tsx:522`/`:942`/`:945`/`:951` 钉着），时间格是新加的 `plan-report-time-{id}`；
  //  · 「执行率」「过/败」两列是本页专属（模板没有这两个轴），插在通过率与时间之间，位置不变。
  const planCols = bindReportColumns<PlanReportListRow>(
    "plan",
    {
      // 直接吃词表本身（`shared/runVocab.ts` 的 PLAN_DISPLAY 四态）而不是 planDisplayMeta：
      // 模板查不到 key 时自己就渲染原码 + default 色，和 vocabMeta 的兜底逐字同一条纪律
      // （`runVocab.ts:148-171`），所以「词表外的值渲染原文」这条不因为换控件而丢。
      statusMeta: PLAN_DISPLAY,
      onNameClick: (r) => nav("/plan-reports/" + r.id),
      rowTestId: (key, r) => (key === "name" ? "plan-report-row-" + r.id : "plan-report-" + key + "-" + r.id),
      // 通过率那一格整格交回页面：环 + 文本两件套的形状与 `data-rate` / `data-execute-rate`
      // 外壳被 `planDetail.test.tsx:946-950` 逐字钉着，模板只在「页面不给这一槽」时画纯文本。
      // 环自己带 `report-pass-rate`（`reports.tsx:45` 那个 PassRing），模板不再套锚点壳。
      renderPass: (r) => (
        <Space size={6} data-testid={"plan-report-pass-" + r.id}
          data-rate={String(r.pass_rate)} data-execute-rate={String(r.execute_rate)}>
          <PassRing rate={r.pass_rate} size={30} />
          <span>{ratePct(r.pass_rate)}</span>
        </Space>
      ),
      // D210：操作列只在有 update/delete 其一时出现（两个都缺 = 整列不渲染，不摆空白列）。
      // 模板正是按「renderActions 给了没给」决定出不出这一列（`reportColumns.tsx` 的 ops 分支：
      // 空操作列是一条 96px 的白柱），所以这里不给 renderActions 就是整列消失，行为与今天一致。
      // 2026-12-20：按 MS TestPlanReportList 对位（width 110、列头「操作」）：详情（primary 圆形，
      // 保留 plan-report-open-<id>）与删除（danger 圆形，保留 plan-report-remove-<id>，
      // 仅 canReportDelete）常驻；重命名（plan-report-rename-<id>，仅 canReportUpdate）留在 ⋯。
      actionsWidth: 110,
      actionsTitle: "操作",
      ...(canReportUpdate || canReportDelete ? { renderActions: (r: PlanReportListRow) => {
        const ops: RowOperatorItem[] = [
          {
            key: "open", label: "详情", icon: <FileTextOutlined />, tone: "primary" as const,
            testId: "plan-report-open-" + r.id, onClick: () => nav("/plan-reports/" + r.id),
          },
          ...(canReportDelete ? [{
            key: "del", label: "删除", icon: <DeleteOutlined />, tone: "danger" as const,
            testId: "plan-report-remove-" + r.id, onClick: () => removeReport(r),
          }] : []),
        ];
        const items: RowActionItem[] = canReportUpdate ? [{
          key: "rename", label: "重命名", testId: "plan-report-rename-" + r.id,
          onClick: () => renameReport(r),
        }] : [];
        return <RowActions testId="plan-report-row-actions" operators={ops} items={items} />;
      } } : {}),
    },
    // 后端行 → 模板的槽：只搬字段、不做算术。这一站没有触发方式、也没有耗时轴
    //（`AXES.plan`：两者整列不出现），所以两槽不填。
    (r) => ({
      id: r.id,
      name: r.name,
      status: r.status,
      // 必填槽但这一站画不出来：`AXES.plan.elapsed === false`，耗时列整列不出现，
      // 所以这里填 null 是「这一站后端压根没有这一项」的如实写法。槽之所以仍必填：
      // 那三站真有的站要是漏填，编译期就得响（模板文件头「不猜字段名」那条纪律）。
      elapsedMs: null,
      // 这一格装的是 created_at，而它的语义是**报告生成时刻**（页脚那句话就在说这件事）：
      // 模板给这一站的列头是「创建时间」，旧标题「生成时间」其实更准 —— 差别记在报告里，
      // 两个都比「执行时间」诚实，裁定 3 要的是四站同一个词。
      createdAt: r.created_at ?? null,
      passRate: r.pass_rate,
    }),
  ).map((c) => (String(c.key) === "pass"
    // 通过率列宽沿用本页的 150，不用模板的 92：这一格是**环 + 文本**两件套
    //（PassRing size=30 + 一个百分数），92 是给中心站那种纯文本读数量出来的。
    // 宽属版式、不属口径，裁定 3 统一的是列头与控件；真浏览器里的宽度归后面那波量版式。
    ? { ...c, width: 150 } : c)) as ColumnsType<PlanReportListRow>;
  const execCol: ColumnsType<PlanReportListRow>[number] = { title: "执行率", key: "exec", width: 80, align: "right",
    render: (_: unknown, r) => <span className="tp-num">{ratePct(r.execute_rate)}</span> };
  const countsCol: ColumnsType<PlanReportListRow>[number] = { title: "过/败", key: "counts", width: 80, align: "right",
    render: (_: unknown, r) => (
      <Typography.Text className="tp-text-sm tp-num">{r.passed + " / " + r.failed}</Typography.Text>) };
  // 0135：触发方式 / 耗时（后端 PlanReportListRowOut 新增字段；空值画「—」不编默认）。
  const triggerCol: ColumnsType<PlanReportListRow>[number] = { title: "触发方式", key: "trigger",
    width: 100, render: (_: unknown, r) => {
      const v = r.trigger_mode;
      if (!v) return <span data-testid={"plan-report-trigger-" + r.id}>—</span>;
      const m = TRIGGERS[v];
      // 与计划报告中心同一套列文案（MS 该列逐字「手动触发」「定时任务」，无 icon）。
      const planLabel = PLAN_REPORT_TRIGGER_LABEL[v];
      return <span data-testid={"plan-report-trigger-" + r.id}>{planLabel ?? (m ? m.icon + " " + m.label : v)}</span>;
    } };
  const elapsedCol: ColumnsType<PlanReportListRow>[number] = { title: "耗时", key: "elapsed",
    width: 90, align: "right", render: (_: unknown, r) => (
      <span className="tp-num" data-testid={"plan-report-elapsed-" + r.id}>
        {r.elapsed_ms == null ? "—" : fmtDuration(r.elapsed_ms)}
      </span>) };
  // 模板出的顺序是 名称 / 结果 / 通过率 / 创建时间 / 操作，本页那两根专属列插在通过率之后
  //（保持今天的相对位置：执行率、过/败 一直在通过率与时间之间）。
  const reportColumns: ColumnsType<PlanReportListRow> = [
    ...planCols.slice(0, 3), execCol, countsCol, triggerCol, elapsedCol, ...planCols.slice(3),
  ];

  if (!canReportRead) {
    return (
      <Alert type="warning" showIcon data-testid="plan-detail-reports-noread"
        message="当前项目没有 testplan:report:read 权限"
        description="计划报告清单需要读权限，缺位时这一节整块不演空表。" />
    );
  }

  return (
    <SectionCard title="计划报告" testId="plan-detail-reports"
      actions={canReportCreate && (
        <Button size="small" type="primary" loading={reportBusy}
          data-testid="plan-report-generate" onClick={generateReport}>生成报告</Button>
      )}>
      {reportsError && (
        <Alert type="error" showIcon style={{ marginBottom: 8 }} data-testid="plan-detail-reports-error"
          message="报告列表加载失败" description={<EchoBlock text={reportsError} />} />
      )}
      <Table<PlanReportListRow> size="small" rowKey="id" dataSource={reports}
        columns={reportColumns} pagination={false}
        locale={{ emptyText: <EmptyState variant={reportsError ? "error" : "first"}
          title={reportsError
            ? "没取到报告——原因见上方错误条，点右上角「刷新」重试"
            : canReportCreate
              ? "还没有报告"
              : "还没有报告（你没有 testplan:report:create 权限）"}
          desc={reportsError || !canReportCreate ? undefined : "报告是生成时刻的定格快照：此后的执行不动已生成的报告。"}
          // D417：复用卡头「生成报告」的同一个 handler 与同一份 in-flight 状态。
          primary={!reportsError && canReportCreate ? (
            <Button type="primary" loading={reportBusy}
              data-testid="plan-report-generate-empty" onClick={generateReport}>生成报告</Button>
          ) : undefined} /> }} />
      {/* 页码与脚注并成一排（卡内脚注格 .tp-cardfoot，口径同列表页）：省下卡体里整整一行。 */}
      <div className="tp-cardfoot">
        <Typography.Text className="tp-cardfoot-note tp-text-sm" type="secondary">
            报告是生成时刻的定格快照：此后的执行不动已生成的报告。点报告名进详情页
            （/plan-reports/:id，含明细分页——6c 已落地）。
        </Typography.Text>
        <ListPager current={reportCurrent} pageSize={reportPageSize} total={reportTotal}
          onPage={setReportCurrent} onPageSize={setReportPageSize} />
      </div>
    </SectionCard>
  );
}
