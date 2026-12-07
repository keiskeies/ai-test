// 计划详情·计划报告页签（C1c：从 planDetail.tsx 抽出，自带取数）。
//
// 报告是**生成时刻的快照**：这一节的读、改（改名）、删、生成各自一门，门的判据
// 全在这一节内部；页体只需要把 planId 与权限传进来。三个动作的回执都需要重取本表，
// 所以它们跟 loadReports 一起留在同一个文件里——跨文件传 loadReports 才是真耦合。
import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Input, Modal, Space, Table, Tag, Typography, message } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useNavigate } from "react-router-dom";
import { ApiErr } from "../../api/client";
import { planApi, type PlanReportListRow } from "../../api/plan";
import { can } from "../../auth/perms";
import { ratePct } from "../../shared/passRate";
import { fmtTime } from "../../shared/timefmt";
import { ListPager } from "../../shared/listPagination";
import SectionCard from "../../ui/SectionCard";
import RowActions from "../../ui/RowActions";
import EmptyState from "../../ui/EmptyState";
import { planDisplayMeta } from "../plans";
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

  const reportColumns: ColumnsType<PlanReportListRow> = [
    { title: "报告名", dataIndex: "name", key: "name",
      render: (v: string, r) => (
        // 6c 落地：/plan-reports/:id 路由已在 app.tsx（`{path:"plan-reports/:id"}`），
        // 报告名列与 ⑨ 测试同批翻成真链接（plans.tsx 名称列同款形状）。
        <a data-testid={"plan-report-row-" + r.id} onClick={() => nav("/plan-reports/" + r.id)}>{v}</a>
      ) },
    { title: "生成时状态", key: "status", width: 110,
      render: (_: unknown, r) => {
        const m = planDisplayMeta(r.status);
        return <Tag color={m.color} data-testid={"plan-report-status-" + r.id}>{m.label}</Tag>;
      } },
    { title: "通过率", key: "pass", width: 150, align: "right",
      render: (_: unknown, r) => (
        <Space size={6} data-testid={"plan-report-pass-" + r.id}
          data-rate={String(r.pass_rate)} data-execute-rate={String(r.execute_rate)}>
          <PassRing rate={r.pass_rate} size={30} />
          <span>{ratePct(r.pass_rate)}</span>
        </Space>
      ) },
    { title: "执行率", key: "exec", width: 80, align: "right",
      render: (_: unknown, r) => <span className="tp-num">{ratePct(r.execute_rate)}</span> },
    { title: "过/败", key: "counts", width: 80, align: "right",
      render: (_: unknown, r) => (
        <Typography.Text className="tp-text-sm tp-num">{r.passed + " / " + r.failed}</Typography.Text>) },
    { title: "生成时间", dataIndex: "created_at", key: "created_at", width: 150,
      render: (v: string | null) => (
        <Typography.Text className="tp-text-sm">{fmtTime(v) ?? "—"}</Typography.Text>) },
  ];
  // D210：操作列只在有 update/delete 其一时出现（两个都缺 = 整列不渲染，不摆空白列）。
  // 出现时按规范 §3.1 合并成「详情 + ⋯」：详情 = 名称列那条链接的行内替身（同一条路由，
  // 不新开接口），改名/删除都收进 ⋯，删除作为不可逆项置底加分隔线。
  if (canReportUpdate || canReportDelete) {
    reportColumns.push({
      title: "", key: "ops", width: 96, fixed: "right",
      render: (_: unknown, r: PlanReportListRow) => (
        <RowActions testId="plan-report-row-actions"
          primary={{ label: "详情", testId: "plan-report-open-" + r.id,
            onClick: () => nav("/plan-reports/" + r.id) }}
          items={[
            ...(canReportUpdate ? [{
              key: "rename", label: "重命名", testId: "plan-report-rename-" + r.id,
              onClick: () => renameReport(r),
            }] : []),
            ...(canReportDelete ? [{
              key: "del", label: "删除", danger: true, separatorBefore: true,
              testId: "plan-report-remove-" + r.id, onClick: () => removeReport(r),
            }] : []),
          ]} />
      ),
    });
  }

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
