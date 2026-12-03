// 计划详情·计划缺陷页签（C1c：从 planDetail.tsx 抽出，自带取数）。
//
// 这一节是只读聚合（D207）：计划内用例在缺陷详情里关联的缺陷，按缺陷去重后投影成一份清单。
// 它只依赖 planId + 分页，与关联用例页签的数据毫无交集——留在页体里纯粹是历史原因
// （原来三张卡纵向堆叠）。搬出来后页体少 60 行状态与 40 行列定义。
import { useCallback, useEffect, useState } from "react";
import { Alert, Table, Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useNavigate } from "react-router-dom";
import { ApiErr } from "../../api/client";
import { planApi, type PlanBugRow } from "../../api/plan";
import { statusMeta as defectStatusMeta } from "../../api/defect";
import { fmtTime } from "../../shared/timefmt";
import { ListPager } from "../../shared/listPagination";
import SectionCard from "../../ui/SectionCard";
import { EchoBlock, shortId } from "./cells";

export default function BugsTab({
  planId, projectId, refreshToken,
}: {
  planId: string;
  projectId: string;
  refreshToken: number;
}) {
  const nav = useNavigate();
  const [bugs, setBugs] = useState<PlanBugRow[]>([]);
  const [bugTotal, setBugTotal] = useState<number | null>(null);
  const [bugCurrent, setBugCurrent] = useState(1);
  const [bugPageSize, setBugPageSize] = useState(50);
  const [bugsError, setBugsError] = useState<string | null>(null);

  const loadBugs = useCallback(async (): Promise<void> => {
    try {
      const page = await planApi.listBugs(planId,
        { project_id: projectId, current: bugCurrent, size: bugPageSize });
      setBugs(page.items);
      setBugTotal(page.total ?? null);
      setBugsError(null);
    } catch (e: unknown) {
      setBugs([]); setBugTotal(null);
      setBugsError(e instanceof ApiErr ? e.message : "缺陷清单加载失败");
    }
  }, [projectId, planId, bugCurrent, bugPageSize]);
  useEffect(() => { void loadBugs(); }, [loadBugs, refreshToken]);

  const bugColumns: ColumnsType<PlanBugRow> = [
    { title: "ID", dataIndex: "num", key: "num", width: 90, align: "right",
      render: (v: number) => <Typography.Text className="tp-text-sm tp-num">{v}</Typography.Text> },
    { title: "标题", dataIndex: "title", key: "title",
      render: (v: string, r) => (
        <a data-testid={"plan-bug-row-" + r.id} onClick={() => nav("/defects/" + r.id)}>{v}</a>
      ) },
    { title: "状态", key: "status", width: 100,
      render: (_: unknown, r) => {
        const m = defectStatusMeta(r.status);
        return <Tag color={m.color} data-testid={"plan-bug-status-" + r.id}>{m.label}</Tag>;
      } },
    { title: "优先级", dataIndex: "priority", key: "priority", width: 80 },
    { title: "处理人", key: "handle", width: 120,
      render: (_: unknown, r) => (
        <Typography.Text className="tp-text-sm">
          {r.handle_user_name ?? (r.handle_user_id ? shortId(r.handle_user_id) : "—")}
        </Typography.Text>
      ) },
    { title: "更新时间", dataIndex: "updated_at", key: "updated_at", width: 150,
      render: (v: string | null) => (
        <Typography.Text className="tp-text-sm">{fmtTime(v) ?? "—"}</Typography.Text>) },
  ];

  return (
    <SectionCard title="计划缺陷" testId="plan-detail-bugs">
      {bugsError && (
        <Alert type="error" showIcon style={{ marginBottom: 8 }} data-testid="plan-detail-bugs-error"
          message="缺陷清单加载失败" description={<EchoBlock text={bugsError} />} />
      )}
      <Table<PlanBugRow> size="small" rowKey="id" dataSource={bugs} columns={bugColumns}
        pagination={false}
        locale={{ emptyText: bugsError
          ? "没取到缺陷——原因见上方错误条，点右上角「刷新」重试"
          : "这个计划还没有关联缺陷（计划内用例在缺陷详情里关联缺陷后，这里会出现）" }} />
      <div className="tp-cardfoot">
        <Typography.Text className="tp-cardfoot-note tp-text-sm" type="secondary">
            清单按缺陷去重：一条缺陷被计划内多条用例指向也只出一道；只读投影，回收站里的缺陷不出现。
        </Typography.Text>
        <ListPager current={bugCurrent} pageSize={bugPageSize} total={bugTotal}
          onPage={setBugCurrent} onPageSize={setBugPageSize} />
      </div>
    </SectionCard>
  );
}
