// 我的待办整页（7.1 / G18 工作台四页之一）：路由 /workbench/todo，
// 取数走 GET /workbench-todos（路由带 workbench/ 前缀、端点带 - 后缀，两者不同形，写清楚免得找错）。
//
// 与工作台卡的关系：卡上「待我执行 N · 待我评审 M」来自 /workbench-stats，本页两个 total
// 来自 /workbench-todos——两端在后端吃**同一份 Select**（todo_queries.exec_todo_src /
// review_todo_src，count 与当页只差 offset/limit）。所以这一页不许再拼任何过滤条件：
// 前端每复刻一次 WHERE，就多一把会漂移的尺子（任务卡 7.1 验收「计数与对应列表一致」的落点）。
//
// 诚实口径：请求失败时两个读数画「-」而不是 0（「没取到」≠「没有待办」，workbench.tsx
// 的钉死口径同族）；空态分清「真没有」与「没取到」。
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Alert, Card, Space, Table, Tabs, Tag, Typography } from "antd";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import EmptyState from "../ui/EmptyState";
import StatBlock from "../ui/StatBlock";
import { ListPager } from "../shared/listPagination";
import { useAuth } from "../auth/store";
import { ApiErr } from "../api/client";
import { workbenchListApi,
  type TodoExecItem, type TodoReviewItem, type WorkbenchTodoPage } from "../api/workbench";

type Tab = "exec" | "review";

/** 「没取到」的画法：null →「-」，绝不画 0（与 workbench.tsx 的 NO_DATA 同尺）。 */
const NO_DATA = "-";

export default function WorkbenchTodoPage() {
  const { project } = useAuth();
  const nav = useNavigate();
  const [tab, setTab] = useState<Tab>("exec");
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const [data, setData] = useState<WorkbenchTodoPage | null>(null);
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
      const r = await workbenchListApi.todos(query);
      setData(r); setErr(null);
    } catch (e) {
      // 失败要说出来并清数：留着旧数据翻页，读到的就是「第 3 页的新世界」配「第 1 页的总数」。
      setErr(e instanceof ApiErr ? e.message : "待办读取失败");
      setData(null);
    } finally { setLoading(false); }
  }, [project, query]);

  useEffect(() => { void load(); }, [load]);
  // 换页签回第 1 页：停在第 3 页换桶，落的是另一桶无关的切片（listPagination 注释③同 hazard）。
  useEffect(() => { setPage(1); }, [tab]);

  const total = data ? (tab === "exec" ? data.my_execution_total : data.my_review_total) : null;

  // 这个空态有意不挂把手（D417 棘轮账上的一条，理由写在这）：待办由**别人**指派，
  // 「没有待你的活」不是本页能解决的问题——造一个「去计划里指派自己」的钮是把管理动作
  // 塞进个人待办页。desc 只解释口径、不写「打开 X 点 Y」那种指路话，所以 A′ 不咬。
  const emptyFor = (what: "exec" | "review") => (
    <EmptyState testId="todos-empty" variant={err ? "error" : "first"}
      title={err ? "待办没取到，以上方提示为准"
        : what === "exec" ? "没有待你执行的用例" : "没有待你评审的评审单"}
      desc={err ? undefined
        : what === "exec" ? "计划里把功能用例指派给你、且还没人记录结论时，会出现在这里。"
          : "别人发起评审并把你列为评审人、且有用例没出结论时，会出现在这里。"} />
  );

  return (
    <div className="tp-fill-stack" data-testid="page-wb-todos">
      <PageHead title="我的待办"
        desc="待我执行＝计划里指派给我、还没有人工结论的功能用例；待我评审＝我是评审人且名下有未出结论的用例。数字与工作台待办卡同源。" />
      <ProjectGate>
        {err && (
          <Alert type="error" showIcon style={{ marginBottom: 12 }} data-testid="todos-error"
            message={err}
            action={<a data-testid="todos-retry" onClick={() => void load()}>重试</a>} />
        )}
        <div className="tp-fill-body">
          <Card size="small" className="tp-listpanel">
            <div className="tp-statstrip" style={{ padding: "12px 16px 0" }}>
              <StatBlock label="待我执行" size="md" testId="todos-total-exec"
                value={data ? data.my_execution_total : NO_DATA}
                hint="计划内指派给我、尚无结论的功能用例" />
              <StatBlock label="待我评审" size="md" testId="todos-total-review"
                value={data ? data.my_review_total : NO_DATA}
                hint="我是评审人、名下有未出结论的用例" />
            </div>
            <Tabs data-testid="todos-tabs" activeKey={tab} onChange={(k) => setTab(k as Tab)}
              style={{ padding: "0 16px" }}
              items={[
                { key: "exec", label: `待我执行${data ? " " + data.my_execution_total : ""}` },
                { key: "review", label: `待我评审${data ? " " + data.my_review_total : ""}` },
              ]} />
            {tab === "exec" ? (
              <Table<TodoExecItem>
                className="tp-tablecard" data-testid="todos-table" rowKey="link_id"
                loading={loading} dataSource={data?.my_executions ?? []} pagination={false}
                locale={{ emptyText: emptyFor("exec") }}
                columns={[
                  { title: "用例", dataIndex: "case_name",
                    render: (v: string, r) => (
                      <Space size={8} wrap>
                        <Typography.Link data-testid={"todos-open-exec-" + r.link_id}
                          onClick={() => nav("/functional/cases/" + r.case_id)} strong>
                          {v}
                        </Typography.Link>
                        {r.num != null && <Tag>#{r.num}</Tag>}
                        {r.priority && <Tag>{r.priority}</Tag>}
                      </Space>
                    ) },
                  { title: "所属计划", dataIndex: "plan_name", width: 240,
                    render: (v: string, r) => (
                      <Typography.Link data-testid={"todos-open-plan-" + r.plan_id}
                        onClick={() => nav("/plans/" + r.plan_id)}>{v}</Typography.Link>
                    ) },
                ]} />
            ) : (
              <Table<TodoReviewItem>
                className="tp-tablecard" data-testid="todos-table" rowKey="review_id"
                loading={loading} dataSource={data?.my_reviews ?? []} pagination={false}
                locale={{ emptyText: emptyFor("review") }}
                columns={[
                  { title: "评审单", dataIndex: "review_name",
                    render: (v: string, r) => (
                      <Space size={8}>
                        <Typography.Link data-testid={"todos-open-review-" + r.review_id}
                          onClick={() => nav("/reviews/" + r.review_id)} strong>{v}</Typography.Link>
                        <Tag>#{r.num}</Tag>
                      </Space>
                    ) },
                ]} />
            )}
            <div className="tp-cardfoot">
              <Typography.Text className="tp-cardfoot-note tp-text-sm" type="secondary">
                总数与工作台待办卡同一个查询算出；本页只翻当页。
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
