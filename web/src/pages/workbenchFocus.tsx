// 我的关注整页（7.1 / G18 工作台四页之一）：路由 /workbench/focus，取数走 GET /workbench-focus
// （路由带 workbench/ 前缀、端点带 - 后缀，两者不同形，写清楚免得找错）。
//
// 与工作台「我的关注与创建」卡的关系：卡上 followed_plan / followed_functional_case /
// followed_defect 来自 /workbench-stats，本页三个 total 来自 /workbench-focus——两端在后端
// 吃同一份 Select（follow_queries.followed_*_src）。「计数与对应列表一致」由这份共享谓词
// 在结构上保证：本页**不拼任何过滤条件**，也不在前端数行数冒充总数。
//
// 回收态口径（后端 follow_queries 模块注的同一条）：计数吃关注表行数、列表对回收对象
// **不过滤**——回收站里的关注行还挂在计数里，列表若滤掉就成了「计数 5、列表 4」。
// 所以回收/归档只如实画 Tag，不藏行。
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Alert, Button, Card, Space, Table, Tabs, Tag, Typography } from "antd";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import EmptyState from "../ui/EmptyState";
import StatBlock from "../ui/StatBlock";
import { ListPager } from "../shared/listPagination";
import { useAuth } from "../auth/store";
import { ApiErr } from "../api/client";
import { workbenchListApi, type WorkbenchFocusPage } from "../api/workbench";

type Tab = "plan" | "case" | "defect";

const NO_DATA = "-";

export default function WorkbenchFocusPage() {
  const { project } = useAuth();
  const nav = useNavigate();
  const [tab, setTab] = useState<Tab>("plan");
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const [data, setData] = useState<WorkbenchFocusPage | null>(null);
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
      const r = await workbenchListApi.focus(query);
      setData(r); setErr(null);
    } catch (e) {
      setErr(e instanceof ApiErr ? e.message : "关注列表读取失败");
      setData(null);
    } finally { setLoading(false); }
  }, [project, query]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { setPage(1); }, [tab]);

  const total = data
    ? (tab === "plan" ? data.plan_total : tab === "case" ? data.case_total : data.defect_total)
    : null;

  // D417 A′：这里原来只写「在详情页点『关注』后会出现」——一句指路话，用户读完还得
  // 自己去找那个页面。关注动作确实住在详情页，但本页能给的是**直达那一页的钮**，
  // 所以挂 primary 导航钮；错误态不挂（重试住在卡片头，裁定 L）。
  const focusTarget: Record<Tab, { to: string; label: string }> = {
    plan: { to: "/plans", label: "去看测试计划" },
    case: { to: "/functional/cases", label: "去看功能用例" },
    defect: { to: "/defects", label: "去看缺陷" },
  };

  const emptyFor = (what: Tab) => (
    <EmptyState testId="focus-empty" variant={err ? "error" : "first"}
      title={err ? "关注列表没取到，以上方提示为准"
        : what === "plan" ? "还没有关注的计划" : what === "case" ? "还没有关注的用例" : "还没有关注的缺陷"}
      desc={err ? undefined : "打开一条记录，在详情页点「关注」，它就会出现在这里。"}
      primary={err ? undefined : (
        <Button type="primary" data-testid={"focus-empty-go-" + what}
          onClick={() => nav(focusTarget[what].to)}>{focusTarget[what].label}</Button>
      )} />
  );

  return (
    <div className="tp-fill-stack" data-testid="page-wb-focus">
      <PageHead title="我的关注"
        desc="当前项目里我关注的计划、功能用例与缺陷。计数与工作台「我的关注与创建」卡同源；回收对象不藏行，只标状态。" />
      <ProjectGate>
        {err && (
          <Alert type="error" showIcon style={{ marginBottom: 12 }} data-testid="focus-error"
            message={err}
            action={<a data-testid="focus-retry" onClick={() => void load()}>重试</a>} />
        )}
        <div className="tp-fill-body">
          <Card size="small" className="tp-listpanel">
            <div className="tp-statstrip" style={{ padding: "12px 16px 0" }}>
              <StatBlock label="关注计划" size="md" testId="focus-total-plan"
                value={data ? data.plan_total : NO_DATA} />
              <StatBlock label="关注用例" size="md" testId="focus-total-case"
                value={data ? data.case_total : NO_DATA} />
              <StatBlock label="关注缺陷" size="md" testId="focus-total-defect"
                value={data ? data.defect_total : NO_DATA} />
              <StatBlock label="共关注" size="md" testId="focus-total-all"
                value={data ? data.followed_total : NO_DATA}
                hint="三者之和，与分桶同一条查询" />
            </div>
            <Tabs data-testid="focus-tabs" activeKey={tab} onChange={(k) => setTab(k as Tab)}
              style={{ padding: "0 16px" }}
              items={[
                { key: "plan", label: `计划${data ? " " + data.plan_total : ""}` },
                { key: "case", label: `功能用例${data ? " " + data.case_total : ""}` },
                { key: "defect", label: `缺陷${data ? " " + data.defect_total : ""}` },
              ]} />
            {tab === "plan" && (
              <Table data-testid="focus-table" rowKey="plan_id" loading={loading}
                dataSource={data?.plans ?? []} pagination={false}
                locale={{ emptyText: emptyFor("plan") }}
                columns={[
                  { title: "计划", dataIndex: "plan_name",
                    render: (v: string, r) => (
                      <Typography.Link data-testid={"focus-open-plan-" + r.plan_id}
                        onClick={() => nav("/plans/" + r.plan_id)} strong>{v}</Typography.Link>
                    ) },
                  { title: "状态", key: "archived", width: 110,
                    render: (_, r) => (r.archived == null
                      ? <Tag>已不存在</Tag>
                      : r.archived ? <Tag>已归档</Tag> : <Tag color="green">进行中</Tag>) },
                ]} />
            )}
            {tab === "case" && (
              <Table data-testid="focus-table" rowKey="case_id" loading={loading}
                dataSource={data?.cases ?? []} pagination={false}
                locale={{ emptyText: emptyFor("case") }}
                columns={[
                  { title: "用例", dataIndex: "case_name",
                    render: (v: string, r) => (
                      <Space size={8} wrap>
                        <Typography.Link data-testid={"focus-open-case-" + r.case_id}
                          onClick={() => nav("/functional/cases/" + r.case_id)} strong>{v}</Typography.Link>
                        {r.num != null && <Tag>#{r.num}</Tag>}
                      </Space>
                    ) },
                  // 回收态如实带出（不过滤的口径见文件头）；词表外的值渲染原文（R112）。
                  { title: "状态", dataIndex: "case_status", width: 110,
                    render: (v: string | null) => (v == null
                      ? <Tag>已不存在</Tag>
                      : v === "recycled" ? <Tag color="orange">回收站</Tag>
                        : <Tag color="green">{v === "normal" ? "正常" : v}</Tag>) },
                ]} />
            )}
            {tab === "defect" && (
              <Table data-testid="focus-table" rowKey="defect_id" loading={loading}
                dataSource={data?.defects ?? []} pagination={false}
                locale={{ emptyText: emptyFor("defect") }}
                columns={[
                  { title: "缺陷", dataIndex: "title",
                    render: (v: string, r) => (
                      <Space size={8} wrap>
                        <Typography.Link data-testid={"focus-open-defect-" + r.defect_id}
                          onClick={() => nav("/defects/" + r.defect_id)} strong>{v}</Typography.Link>
                        {r.num != null && <Tag>#{r.num}</Tag>}
                      </Space>
                    ) },
                  { title: "状态", key: "recycled", width: 110,
                    render: (_, r) => (r.recycled == null
                      ? <Tag>已不存在</Tag>
                      : r.recycled ? <Tag color="orange">回收站</Tag> : <Tag color="green">正常</Tag>) },
                ]} />
            )}
            <div className="tp-cardfoot">
              <Typography.Text className="tp-cardfoot-note tp-text-sm" type="secondary">
                总数与工作台「我的关注与创建」卡同一个查询算出；关注对象进了回收站也照列，只标状态。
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
