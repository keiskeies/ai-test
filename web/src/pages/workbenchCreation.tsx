// 我创建的整页（7.1 / G18 工作台四页之一）：/workbench-created 的列表视图。
//
// 两桶只有功能用例与缺陷——接口/场景/UI/ADB 资产表没有 created_by 列（D238 口径，
// 后端 follow_queries 同注释），不拿资产总数冒充「我创建的」。
//
// 两把尺必须说白（任务卡 7.1 的诚实点）：贡献卡上的近 7 天缺陷数来自
// created_defect_src(since=…)（窗口起点与 /workbench-stats 同一算法），本页同时给出
// defect_total（全部非回收）与 defect_total_7d（近 7 天）——两个数同源于同一个
// Select，7 天版只是多叠一个 created_at >= since。页面把它们并排写清楚，
// 用户拿贡献卡的 3 对这里的 47 不会对不上。
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Alert, Button, Card, Space, Table, Tabs, Tag, Typography } from "antd";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import EmptyState from "../ui/EmptyState";
import StatBlock from "../ui/StatBlock";
import { ListPager } from "../shared/listPagination";
import { useAuth } from "../auth/store";
import { ApiErr } from "../api/client";
import { statusMeta } from "../api/defect";
import { fmtTime } from "../shared/timefmt";
import { workbenchListApi, type WorkbenchCreatedPage } from "../api/workbench";

type Tab = "case" | "defect";

const NO_DATA = "-";

export default function WorkbenchCreationPage() {
  const { project } = useAuth();
  const nav = useNavigate();
  const [tab, setTab] = useState<Tab>("case");
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const [data, setData] = useState<WorkbenchCreatedPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const query = useMemo(
    () => ({ project_id: project?.id ?? "", page, size }),
    [project?.id, page, size],
  );

  const load = useCallback(async () => {
    if (!project) return;
    setLoading(true);
    try {
      const r = await workbenchListApi.created(query);
      setData(r); setErr(null);
    } catch (e) {
      setErr(e instanceof ApiErr ? e.message : "创建列表读取失败");
      setData(null);
    } finally { setLoading(false); }
  }, [project, query]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { setPage(1); }, [tab]);

  const total = data ? (tab === "case" ? data.case_total : data.defect_total) : null;

  // D417 A′：空态不写「去 X 页新建一条」这种指路话——读完还得自己找那扇门。
  // 本页不能凭空造一个「新建」钮（创建表单在那两张表里，不是这里），能给的真把手是
  // **直达那一页的导航**，与 workbench.tsx:412「查看运行记录」同一形状；错误态不挂
  // （重试住在上方 Alert 里，裁定 L）。
  const createTarget: Record<Tab, { to: string; label: string }> = {
    case: { to: "/functional/cases", label: "去功能用例页" },
    defect: { to: "/defects", label: "去缺陷页" },
  };
  const emptyFor = (what: Tab, title: string, tip: string) => (
    <EmptyState testId="creation-empty" variant={err ? "error" : "first"}
      title={err ? "列表没取到，以上方提示为准" : title}
      desc={err ? undefined : tip}
      primary={err ? undefined : (
        <Button type="primary" data-testid={"creation-empty-go-" + what}
          onClick={() => nav(createTarget[what].to)}>{createTarget[what].label}</Button>
      )} />
  );

  return (
    <div className="tp-fill-stack" data-testid="page-wb-creation">
      <PageHead title="我创建的"
        desc="当前项目里我创建的功能用例与缺陷（只有这两类真的记创建人：其余对象那列要么没建、要么建了没人写值，算不出来就不拿资产总数冒充）。数字与工作台「我的关注与创建」卡同源。" />
      <ProjectGate>
        {err && (
          <Alert type="error" showIcon style={{ marginBottom: 12 }} data-testid="creation-error"
            message={err}
            action={<a data-testid="creation-retry" onClick={() => void load()}>重试</a>} />
        )}
        <div className="tp-fill-body">
          <Card size="small" className="tp-listpanel">
            <div className="tp-statstrip" style={{ padding: "12px 16px 0" }}>
              <StatBlock label="功能用例" size="md" testId="creation-total-case"
                value={data ? data.case_total : NO_DATA}
                hint="只算正常状态（回收站不算）" />
              <StatBlock label="缺陷（全部）" size="md" testId="creation-total-defect"
                value={data ? data.defect_total : NO_DATA}
                hint="不限时间，回收站不算" />
              <StatBlock label="缺陷（近 7 天）" size="md" testId="creation-total-defect-7d"
                value={data ? data.defect_total_7d : NO_DATA}
                hint="工作台贡献卡上的就是这个数" />
            </div>
            <Tabs data-testid="creation-tabs" activeKey={tab} onChange={(k) => setTab(k as Tab)}
              style={{ padding: "0 16px" }}
              items={[
                { key: "case", label: `功能用例${data ? " " + data.case_total : ""}` },
                { key: "defect", label: `缺陷${data ? " " + data.defect_total : ""}` },
              ]} />
            {tab === "case" && (
              <Table data-testid="creation-table" rowKey="case_id" loading={loading}
                dataSource={data?.cases ?? []} pagination={false}
                locale={{ emptyText: emptyFor("case", "还没有你创建的功能用例",
                  "功能用例在那张表里建；建完回到这里就能看到。") }}
                columns={[
                  { title: "用例", dataIndex: "case_name",
                    render: (v: string, r) => (
                      <Space size={8} wrap>
                        <Typography.Link data-testid={"creation-open-case-" + r.case_id}
                          onClick={() => nav("/functional/cases/" + r.case_id)} strong>{v}</Typography.Link>
                        {r.num != null && <Tag>#{r.num}</Tag>}
                        {r.priority && <Tag>{r.priority}</Tag>}
                      </Space>
                    ) },
                  { title: "创建时间", dataIndex: "created_at", width: 170,
                    render: (v: string | null) => (
                      <Typography.Text type="secondary" className="tp-text-sm">
                        {fmtTime(v, { seconds: false }) ?? "—"}
                      </Typography.Text>
                    ) },
                ]} />
            )}
            {tab === "defect" && (
              <Table data-testid="creation-table" rowKey="defect_id" loading={loading}
                dataSource={data?.defects ?? []} pagination={false}
                locale={{ emptyText: emptyFor("defect", "还没有你创建的缺陷",
                  "缺陷在缺陷页提；提完回到这里就能看到。") }}
                columns={[
                  { title: "缺陷", dataIndex: "title",
                    render: (v: string, r) => (
                      <Space size={8} wrap>
                        <Typography.Link data-testid={"creation-open-defect-" + r.defect_id}
                          onClick={() => nav("/defects/" + r.defect_id)} strong>{v}</Typography.Link>
                        {r.num != null && <Tag>#{r.num}</Tag>}
                      </Space>
                    ) },
                  // 状态词表与缺陷列表页同源（statusMeta，词表外渲染原文）；null 只在
                  // 用例行理论缺失时出现，如实画「—」。
                  { title: "状态", dataIndex: "status", width: 110,
                    render: (v: string | null) => (v == null ? "—" : <Tag color={statusMeta(v).color}>{statusMeta(v).label}</Tag>) },
                  { title: "创建时间", dataIndex: "created_at", width: 170,
                    render: (v: string | null) => (
                      <Typography.Text type="secondary" className="tp-text-sm">
                        {fmtTime(v, { seconds: false }) ?? "—"}
                      </Typography.Text>
                    ) },
                ]} />
            )}
            <div className="tp-cardfoot">
              <Typography.Text className="tp-cardfoot-note tp-text-sm" type="secondary">
                功能用例只算正常状态；缺陷全部数与近 7 天数同出一个查询——贡献卡上是近 7 天那个。
              </Typography.Text>
              <ListPager current={page} pageSize={size} total={total}
                onPage={setPage} onPageSize={setSize} />
            </div>
          </Card>
        </div>
      </ProjectGate>
    </div>
  );
}
