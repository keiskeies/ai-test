// 我的待办整页（7.1 / G18 工作台四页之一）：路由 /workbench/todo，
// 取数走 GET /workbench-todos（路由带 workbench/ 前缀、端点带 - 后缀，两者不同形，写清楚免得找错）。
//
// 与工作台卡的关系：卡上「待我执行 N · 待我评审 M」来自 /workbench-stats，本页各 total
// 来自 /workbench-todos——两端在后端吃**同一份 Select**（todo_queries 的 exec/review/todo_*_src，
// count 与当页只差 offset/limit）。所以这一页不许再拼任何过滤条件：前端每复刻一次 WHERE，
// 就多一把会漂移的尺子（任务卡 7.1 验收「计数与对应列表一致」的落点）。
//
// D614：待办补六桶（用例/计划/缺陷/接口定义/接口用例/场景），与原有两桶（待我执行/待我评审）
// 共八桶。每桶一条 Select 住 todo_queries，本页只翻当页。性能桶判 P2 不做（台账 E 265）。
//
// 诚实口径：请求失败时各读数画「-」而不是 0（「没取到」≠「没有待办」，workbench.tsx
// 的钉死口径同族）；空态分清「真没有」与「没取到」。
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Alert, Card, Space, Table, Tabs, Tag, Typography } from "antd";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import EmptyState from "../ui/EmptyState";
import StatBlock from "../ui/StatBlock";
import { ListPager } from "../shared/listPagination";
import { useAuth } from "../auth/store";
import { ApiErr } from "../api/client";
import { workbenchListApi, type WorkbenchTodoPage } from "../api/workbench";
import { todoDrillHref } from "../shared/homeDrilldown";

type Tab = "exec" | "review" | "case" | "plan" | "defect" | "api_def" | "api_case" | "scenario";

// D617：待办 8 桶的下钻入口（工作台待办卡 → /workbench/todo?bucket=<桶>）。
// 写端统一走 shared/homeDrilldown 的 todoDrillHref（不许手拼 '?bucket='）。
// 枚举与下面 Tab 联合同源：改 Tab 必须同步改 todoDrillHref 的入参类型。
const BUCKETS: Tab[] = ["exec", "review", "case", "plan", "defect", "api_def", "api_case", "scenario"];

function isBucket(s: string | null): s is Tab {
  return s !== null && (BUCKETS as string[]).includes(s);
}

/** 「没取到」的画法：null →「-」，绝不画 0（与 workbench.tsx 的 NO_DATA 同尺）。 */
const NO_DATA = "-";

export default function WorkbenchTodoPage() {
  const { project } = useAuth();
  const nav = useNavigate();
  // D617 写法 B：URL 当唯一真相。?bucket= 是 8 桶的进场口径——首帧读它定 tab，
  // 之后点页签/换桶都写回 URL（setSp），页签已开着再点另一个桶也生效（首屏快照写法
  // 在多页签壳里会静默失效，台账 §2.2 事实二）。非法/缺省的 ?bucket= 一律回落 exec。
  const [sp, setSp] = useSearchParams();
  const urlTab = sp.get("bucket");
  const [tab, setTab] = useState<Tab>(isBucket(urlTab) ? urlTab : "exec");
  // URL 上的 bucket 变了（别的页签推了不同桶）→ 本页跟着换，不重挂载也生效。
  useEffect(() => {
    if (isBucket(urlTab) && urlTab !== tab) setTab(urlTab);
  }, [urlTab, tab]);
  const pickTab = useCallback((t: Tab) => {
    setTab(t);
    setSp((prev) => { const n = new URLSearchParams(prev); n.set("bucket", t); return n; }, { replace: true });
  }, [setSp]);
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

  const bucketTotal = (t: Tab): number | null => {
    if (!data) return null;
    if (t === "exec") return data.my_execution_total;
    if (t === "review") return data.my_review_total;
    if (t === "case") return data.todo_case_total;
    if (t === "plan") return data.todo_plan_total;
    if (t === "defect") return data.todo_defect_total;
    if (t === "api_def") return data.todo_api_def_total;
    if (t === "api_case") return data.todo_api_case_total;
    return data.todo_scenario_total;
  };
  const total = bucketTotal(tab);

  // 这个空态有意不挂把手（D417 棘轮账上的一条，理由写在这）：待办由**别人**指派，
  // 「没有待你的活」不是本页能解决的问题——造一个「去计划里指派自己」的钮是把管理动作
  // 塞进个人待办页。desc 只解释口径、不写「打开 X 点 Y」那种指路话，所以 A′ 不咬。
  const bucketLabel: Record<Tab, string> = {
    exec: "待你执行的用例", review: "待你评审的评审单",
    case: "待你处理的功能用例", plan: "待你处理的计划",
    defect: "待你处理的缺陷", api_def: "待你处理的接口",
    api_case: "待你处理的接口用例", scenario: "待你处理的场景",
  };
  const bucketDesc: Record<Tab, string> = {
    exec: "计划里把功能用例指派给你、且还没人记录结论时，会出现在这里。",
    review: "别人发起评审并把你列为评审人、且有用例没出结论时，会出现在这里。",
    case: "你创建、且状态还没走到完结的功能用例。",
    plan: "你是负责人、且还没归档的计划。",
    defect: "你提的、且还没关闭或拒绝的缺陷。",
    api_def: "你负责、且还是草稿态的接口定义。",
    api_case: "你负责、且没被回收的接口用例。",
    scenario: "你负责、且没被回收的场景。",
  };
  const emptyFor = (what: Tab) => (
    <EmptyState testId="todos-empty" variant={err ? "error" : "first"}
      title={err ? "待办没取到，以上方提示为准" : "没有" + bucketLabel[what]}
      desc={err ? undefined : bucketDesc[what]} />
  );

  // D617：计数格可点 → 切到对应桶。StatBlock 只有 to（点击即 navigate，ui/StatBlock.tsx:33），
  // 没有 onClick——所以这里给 to=todoDrillHref(t)，导航到 ?bucket=<桶>；本页的 ?bucket= 读端
  // （上面那个 useEffect）跟着 URL 换 tab，闭环成立。不传 onClick（StatBlock 不认，传了会被静默丢弃）。
  const statProps = (t: Tab, label: string, testId: string, hint: string) => ({
    label, size: "md" as const, testId, value: bucketTotal(t) ?? NO_DATA, hint,
    to: todoDrillHref(t),
  });

  return (
    <div className="tp-fill-stack" data-testid="page-wb-todos">
      <PageHead title="我的待办"
        desc="待我执行＝计划里指派给我、还没有人工结论的功能用例；待我评审＝我是评审人且名下有未出结论的用例；其余六桶按「我负责 / 我创建且未完结」如实带出。数字与工作台待办卡同源。" />
      <ProjectGate>
        {err && (
          <Alert type="error" showIcon style={{ marginBottom: 12 }} data-testid="todos-error"
            message={err}
            action={<a data-testid="todos-retry" onClick={() => void load()}>重试</a>} />
        )}
        <div className="tp-fill-body">
          <Card size="small" className="tp-listpanel">
            <div className="tp-statstrip" style={{ padding: "12px 16px 0" }}>
              <StatBlock {...statProps("exec", "待我执行", "todos-total-exec", "计划内指派给我、尚无结论的功能用例")} />
              <StatBlock {...statProps("review", "待我评审", "todos-total-review", "我是评审人、名下有未出结论的用例")} />
              <StatBlock {...statProps("case", "待处理用例", "todos-total-case", "我创建且未完结的功能用例")} />
              <StatBlock {...statProps("plan", "待处理计划", "todos-total-plan", "我是负责人且未归档")} />
              <StatBlock {...statProps("defect", "待处理缺陷", "todos-total-defect", "我提的且未关闭")} />
              <StatBlock {...statProps("api_def", "待处理接口", "todos-total-api-def", "我负责且草稿态")} />
              <StatBlock {...statProps("api_case", "待处理接口用例", "todos-total-api-case", "我负责且未回收")} />
              <StatBlock {...statProps("scenario", "待处理场景", "todos-total-scenario", "我负责且未回收")} />
            </div>
            <Tabs data-testid="todos-tabs" activeKey={tab} onChange={(k) => pickTab(k as Tab)}
              style={{ padding: "0 16px" }}
              items={[
                { key: "exec", label: `待我执行${data ? " " + data.my_execution_total : ""}` },
                { key: "review", label: `待我评审${data ? " " + data.my_review_total : ""}` },
                { key: "case", label: `用例${data ? " " + data.todo_case_total : ""}` },
                { key: "plan", label: `计划${data ? " " + data.todo_plan_total : ""}` },
                { key: "defect", label: `缺陷${data ? " " + data.todo_defect_total : ""}` },
                { key: "api_def", label: `接口${data ? " " + data.todo_api_def_total : ""}` },
                { key: "api_case", label: `接口用例${data ? " " + data.todo_api_case_total : ""}` },
                { key: "scenario", label: `场景${data ? " " + data.todo_scenario_total : ""}` },
              ]} />
            {tab === "exec" && (
              <Table className="tp-tablecard" data-testid="todos-table" rowKey="link_id" loading={loading}
                dataSource={data?.my_executions ?? []} pagination={false}
                locale={{ emptyText: emptyFor("exec") }}
                columns={[
                  { title: "用例", dataIndex: "case_name",
                    render: (v: string, r) => (
                      <Space size={8} wrap>
                        <Typography.Link data-testid={"todos-open-exec-" + r.link_id}
                          onClick={() => nav("/functional/cases/" + r.case_id)} strong>{v}</Typography.Link>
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
            )}
            {tab === "review" && (
              <Table className="tp-tablecard" data-testid="todos-table" rowKey="review_id" loading={loading}
                dataSource={data?.my_reviews ?? []} pagination={false}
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
            {tab === "case" && (
              <Table className="tp-tablecard" data-testid="todos-table" rowKey="case_id" loading={loading}
                dataSource={data?.todo_cases ?? []} pagination={false}
                locale={{ emptyText: emptyFor("case") }}
                columns={[
                  { title: "用例", dataIndex: "case_name",
                    render: (v: string, r) => (
                      <Space size={8} wrap>
                        <Typography.Link data-testid={"todos-open-case-" + r.case_id}
                          onClick={() => nav("/functional/cases/" + r.case_id)} strong>{v}</Typography.Link>
                        {r.num != null && <Tag>#{r.num}</Tag>}
                      </Space>
                    ) },
                  { title: "状态", dataIndex: "case_status", width: 110,
                    render: (v: string | null) => (v == null ? <Tag>—</Tag> :
                      <Tag color={v === "completed" ? "green" : "blue"}>{v === "prepare" ? "准备中" : v === "underway" ? "进行中" : v === "completed" ? "已完成" : v}</Tag>) },
                ]} />
            )}
            {tab === "plan" && (
              <Table className="tp-tablecard" data-testid="todos-table" rowKey="plan_id" loading={loading}
                dataSource={data?.todo_plans ?? []} pagination={false}
                locale={{ emptyText: emptyFor("plan") }}
                columns={[
                  { title: "计划", dataIndex: "plan_name",
                    render: (v: string, r) => (
                      <Typography.Link data-testid={"todos-open-plan-" + r.plan_id}
                        onClick={() => nav("/plans/" + r.plan_id)} strong>{v}</Typography.Link>
                    ) },
                ]} />
            )}
            {tab === "defect" && (
              <Table className="tp-tablecard" data-testid="todos-table" rowKey="defect_id" loading={loading}
                dataSource={data?.todo_defects ?? []} pagination={false}
                locale={{ emptyText: emptyFor("defect") }}
                columns={[
                  { title: "缺陷", dataIndex: "title",
                    render: (v: string, r) => (
                      <Space size={8} wrap>
                        <Typography.Link data-testid={"todos-open-defect-" + r.defect_id}
                          onClick={() => nav("/defects/" + r.defect_id)} strong>{v}</Typography.Link>
                        {r.num != null && <Tag>#{r.num}</Tag>}
                      </Space>
                    ) },
                  { title: "状态", dataIndex: "status", width: 110,
                    render: (v: string | null) => (v == null ? <Tag>—</Tag> :
                      <Tag color={v === "closed" || v === "rejected" ? "default" : v === "resolved" ? "green" : "blue"}>{v}</Tag>) },
                ]} />
            )}
            {tab === "api_def" && (
              <Table className="tp-tablecard" data-testid="todos-table" rowKey="definition_id" loading={loading}
                dataSource={data?.todo_api_defs ?? []} pagination={false}
                locale={{ emptyText: emptyFor("api_def") }}
                columns={[
                  { title: "接口", dataIndex: "definition_name",
                    render: (v: string, r) => (
                      <Typography.Link data-testid={"todos-open-api-def-" + r.definition_id}
                        onClick={() => nav("/api?def=" + encodeURIComponent(r.definition_id))} strong>{v}</Typography.Link>
                    ) },
                  { title: "状态", dataIndex: "status", width: 110,
                    render: (v: string | null) => (v == null ? <Tag>—</Tag> :
                      <Tag color={v === "complete" ? "green" : "blue"}>{v === "draft" ? "草稿" : v === "complete" ? "已完成" : v}</Tag>) },
                ]} />
            )}
            {tab === "api_case" && (
              <Table className="tp-tablecard" data-testid="todos-table" rowKey="case_id" loading={loading}
                dataSource={data?.todo_api_cases ?? []} pagination={false}
                locale={{ emptyText: emptyFor("api_case") }}
                columns={[
                  { title: "接口用例", dataIndex: "case_name",
                    render: (v: string, r) => (
                      <Typography.Link data-testid={"todos-open-api-case-" + r.case_id}
                        onClick={() => nav("/api-cases")} strong>{v}</Typography.Link>
                    ) },
                  { title: "状态", dataIndex: "status", width: 110,
                    render: (v: string | null) => (v == null ? <Tag>—</Tag> :
                      <Tag color={v === "normal" ? "green" : "orange"}>{v === "normal" ? "正常" : v === "recycled" ? "回收站" : v}</Tag>) },
                ]} />
            )}
            {tab === "scenario" && (
              <Table className="tp-tablecard" data-testid="todos-table" rowKey="scenario_id" loading={loading}
                dataSource={data?.todo_scenarios ?? []} pagination={false}
                locale={{ emptyText: emptyFor("scenario") }}
                columns={[
                  { title: "场景", dataIndex: "scenario_name",
                    render: (v: string, r) => (
                      <Typography.Link data-testid={"todos-open-scenario-" + r.scenario_id}
                        onClick={() => nav("/scene/" + r.scenario_id)} strong>{v}</Typography.Link>
                    ) },
                  { title: "状态", dataIndex: "status", width: 110,
                    render: (v: string | null) => (v == null ? <Tag>—</Tag> :
                      <Tag color={v === "normal" ? "green" : "orange"}>{v === "normal" ? "正常" : v === "recycled" ? "回收站" : v}</Tag>) },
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
