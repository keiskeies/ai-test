// 计划报告详情页（D183 步 6c）组件测试。fetch 全 mock，手法照 planDetail.test.tsx（6b，最新同族）。
// 这份文件防的谎，逐条编号：
// ① 无 testplan:report:read → 闸门一句人话，**任何请求一条都不发**（详情与 /items 都没发过，
//    门在 effect 上，不在渲染里）；
// ② 失败四态分岔：403 → PermEmpty（位名只认后端原话）；404 与 410 → 后端原话逐字上屏
//    （不翻译、不 closable、**不摆重试**——不存在不是暂时）；transient → 非 closable 错误条 +
//    重试钮真重发；
// ③ 无第二算式：两个率与八个计数渲染值逐字 == fixture（fixture 特意让 naive 除法对不上——
//    pass 2/8=25% vs 0.6、exec 6/8=75% vs 0.7；页面里任何复算必红，判据 2 到前端的形状）；
//    八个计数**互不相等**（total8/p2/f1/误报3/取消4/ex6/ig1/ne2）——两个字段同值时，「误报格读了
//    failed」这种变异对渲染断言是隐形的（D325 变异 2 首轮 SURVIVED 的根因）；
//    环钉在 PassRing 自己的 data-percent 上（外壳只挂原值 data-rate，6b V1 变异的教训）；
// ④ 快照不回查实时：表格行喂自 /items 分页窗口，**不喂**详情内联 items（fixture 里二者故意
//    不同——喂错必红）；页面全程不发 /plans/*/status，也不 join 资产表；
// ⑤ {executed:false, executing:true, result:"none"} → 画「执行中」**不画「未执行」**
//    （result 对没跑过的行恒是 none，必须先问 executing，口径同 6b③）；
// ⑥ 词表外 status 渲染原文（planDisplayMeta，R112：不回落友好标签）；
// ⑦ 缺 testplan:report:delete → 删除钮**不渲染**（不是禁用）；有 :delete 才在；
// ⑧ 删除线上 body 恰好 {project_id}；确认文案只说后端答过的事实（级联只按 report_id）；
//    删成功导航回所属计划详情——原地不留「已删除」假状态；
// ⑨ 明细分页请求形状：current/size 在场、**cursor 键永不在场**、total=137 行数≠总数
//    （total=items.length 在「共 137 条」露馅）、翻页恰好一条且是替换不是追加；
//    /items 响应缺 total 键 → 分页器整块不渲染；
// ⑩ 挂载扇出的 D127 绊线：详情与 /items 各恰好一条，300ms 观察窗后仍各一条；
// ⑪ 明细节单独挂：错误条上屏 + 空表文案指向错误条（把「取不到」演成「没有」是 6b 同款谎）；
// ⑫ 时间只走 fmtTime（+08:00 ISO → 上海墙钟逐字对，slice/toLocaleString 变异会红）；
// ⑬ env 诚实：env_id=null 渲染「沿用对象默认」不是「无环境」；有 id 画短 id 不编名；
// ⑭ 返回所属计划 / 所属计划链接真导航（探针页手法，6b ⑰ 同款）；
// ⑮ 页面契约：page-plan-report-detail + PageHead 标题「计划报告详情」（nav.spec 钉的同一对）；
// ⑯ G03 报告总结：三态不折叠（null「没写过」/ ""「写过又清空」各自一句、data-state 互异）；
//    缺 :update 编辑钮不渲染；PATCH body 恰好 {project_id, summary, summary_set:true}
//    （少哨兵=200 但一列没动，界面信了就是谎）；成功用**回包**写回本地（回包带落库后缀，
//    画草稿原文=回显变异必红；updated_at 从「—」换成回包新值），**不重走 GET**；
//    失败旧值留屏 + 原话错误条；「清空」走 summary:null 一支。
// ⑰ S-2 / D683「本次执行」列：三种形状同时在屏上分得开 —— 有值（画短 id + 跳 #/reports/:id
//    的新页签入口）/ 键缺失（0108 之前的后端，画「—」不崩）/ 键在场为 null（新后端答
//    「这行没记下派发来的执行」，同样「—」）。空态那句话只许说这列记的是什么，不许挑原因、
//    也不许说成「这个对象没跑过」（那是把不知道演成结论）。
// ⑱ R-6「资源池」身份格：报告投递时把选定的资源池盖进 run_info 快照，详情头出
//    resource_pool_name。三态**只有两态可画**：有值 → 名字直读（快照副本，不 join 实时池表）；
//    null（没绑池 / 事后快照那一类）与整键缺失（0109 之前的老后端）→ 都画「—」。关键是：
//    后端 PlanReportOut 没有「报告种类」判别位，null 的两种真话在出参里分不开 ⇒ 空态那句话
//    只说这格记的是什么 + 挡掉误读，**不许挑原因** —— 断言可见 tips 里既无「事后」也无「未派发」。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import PlanReportDetailPage from "./planReportDetail";
import { usePageMeta } from "../layout/pageMeta";
import { useAuth } from "../auth/store";
// 明细形状从 api 层导（那是加宽后的唯一真相，含 S-2 / D683 的 dispatch_run_id）；
// 页面与夹具各起一份 `components["schemas"]` 别名 = 夹具画的字段页面读不到也不红。
import type { PlanReportItemOut } from "../api/plan";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

// 头 fixture（判据 2 的引信）：naive 除法 pass=2/8=25%、exec=6/8=75%，
// 后端给的是 0.6 / 0.7——页面复算必被 ③ 抓到。八个计数（D363 起含取消格）也是 naive 拼不出的组合。
// D325：fake_error=3 与其余六个数**互不相等**且自洽（executed 6 = 2+1+3、
// not_executed 2 = total 8 − executed 6）。这是变异实测逼出来的：先前写成 1 时
// 它与 failed=1 同值，把这一格改成画 `report.failed` 后 24 例照全绿（SURVIVED）——
// 同值的两个字段之间互换是渲染断言杀不死的，只有互不相等才分得开。
function report(over: Record<string, unknown> = {}) {
  return { id: "r1", project_id: "p1", plan_id: "p1", name: "结算回归 报告",
    status: "completed", total: 8, passed: 2, failed: 1, fake_error: 3, executed: 6, executing: 1,
    // D363：cancelled=4 —— 与其余七格（8/2/1/3/6/1/2）逐一不等。
    // 本文件头部那条变异教训说得很明白：同值的两格互换，渲染断言杀不死。
    // 4 也不等于任何两格之差（8−6=2、8−2=6…），所以「拿差额冒充取消数」同样会红。
    cancelled: 4,
    not_executed: 2, pass_rate: 0.6, execute_rate: 0.7, created_by: "u1",
    // R-6：默认给一个真池名（= POOL_HV）；空值腿在 mock 里改成 null 或整键 delete。
    // 值与「—」不同形、也与别的字段不同值，互换时渲染断言杀得死。
    resource_pool_name: POOL_HV,
    created_at: "2026-11-20T12:00:00+08:00", updated_at: null,
    // 详情内联 items 故意与 /items 窗口**不同源**（④）：表格喂错必红。
    items: [{ id: "INLINE_ONLY", report_id: "r1", link_id: "lkX", subject_type: "api_case",
      subject_id: "cX", subject_name: "不该出现在表里的内联行", env_id: null,
      executed: true, executing: false, result: "passed", created_at: null, updated_at: null }],
    ...over };
}

function item(id: string, over: Partial<PlanReportItemOut> = {}): PlanReportItemOut {
  return { id, report_id: "r1", link_id: "lk-" + id, subject_type: "api_case", subject_id: "c1",
    subject_name: "登录用例", env_id: "e1", executed: true, executing: false, result: "passed",
    created_at: null, updated_at: null, dispatch_run_id: null, ...over };
}

/** ⑰ 三种形状的 fixture（⑰ 里逐条说清各钉哪一句）：
 *  IT1 / IT2 各带一条**互不相等**的 run id（同值的两行之间互换，渲染断言杀不死 ——
 *  本文件 ③ 那条变异教训在这里同样成立），IT9 是键在场值为 null（新后端答「没记下」）。
 *  id 长度刻意 > 8：短 id 与完整 id 两种画法才分得开（href 必须是完整的那一个）。 */
const RUN_IT1 = "run-it-1-0000000000000000000000";
const RUN_IT2 = "run-it-2-1111111111111111111111";

// 明细 fixture：it1 正常 passed；it2 {executed:false, executing:true, result:"none"}——
// 「跑着≠没跑过」那条谎的形状（⑤）；it9 env_id=null（⑬「沿用对象默认」腿）+ failed，
// 且 dispatch_run_id 留 null（⑰ 的空态腿：键在场值为 null）。
const IT1 = item("it1", { created_at: "2026-11-20T12:00:00+08:00", dispatch_run_id: RUN_IT1 });
const IT2 = item("it2", { subject_id: "c2", subject_name: "下单用例", executed: false,
  executing: true, result: "none", dispatch_run_id: RUN_IT2 });
const IT9 = item("it9", { subject_id: "c9", subject_name: "退款用例", env_id: null,
  result: "failed" });
/** 词表外的**结论**值（⑥b）：后端哪天加第五态，或这条明细被别的写入方写了个没见过的串。
 *  只在 `weirdResult` 腿里出现——默认腿的行数被 ⑨/⑩ 数着，不能多塞。 */
const IT8 = item("it8", { subject_id: "c8", subject_name: "对账用例", result: "awaiting_review" });
const ITEMS_TOTAL = 137; // 行数 3 ≠ 总数：total=items.length 在「共 137 条」露馅

/** ⑱ 资源池格用到的**真池名**：两条用到的必须互异、互不等号、也都不等「—」——
 *  有值腿画成另一个、或空态画成「没有池」这种近义名，都在这句话射程里。
 *  POOL_HV 是 null 腿的**对照池**：桩按 `poolName` 有没有给值决定回包形状，两腿共用同一份
 *  fixture —— 这一腿画成 POOL_HV 就说明「形状开关」根本没接上（正对照，repo ⑰ 同款）。 */
const POOL_HV = "高压集群";
const POOL_GPU = "GPU 训练池";

const calls: { url: string; method: string; body: unknown }[] = [];

/** 后端原话：独特到不可能被硬编码——前端翻译/硬编码必被 toBe 抓。 */
const NOT_FOUND_RAW = "报告不存在（跨项目与不存在同码同文，码 0xd183c4）";
const GONE_RAW = "报告已被回收（410 腿，码 0xd183c5）";

interface Opts {
  /** GET /plan-reports/{id} 的状态码覆盖（403/404/410/503…）。 */
  reportStatus?: number;
  /** 首次 GET /plan-reports/{id} 失败、之后成功（transient 重试腿）。 */
  reportFailOnce?: boolean;
  /** GET /items 的状态码覆盖（明细节失败腿）。 */
  itemsStatus?: number;
  /** /items 响应**去掉 total 键**（分页器整块不渲染腿）。 */
  itemsNoTotal?: boolean;
  /** 报告 fixture 的 status 字段覆盖（词表外值腿）。 */
  displayStatus?: string;
  /** 明细某行的 `result` 给一个**词表外**的值（⑥b 腿：结论侧的 R112，变异 V5 实测补的）。 */
  weirdResult?: boolean;
  /** 空报告：全零计数 + 两率 0.0 + 空 items（③b 腿，后端口径空报告是 0% 不是 100%）。 */
  emptyReport?: boolean;
  /** D230：导出端点状态码覆盖（失败腿）。 */
  exportStatus?: number;
  /** ⑯ 报告 fixture 的 summary 字段覆盖。**键的在场与否**有意义：不传 = 回包缺键，
   *  传 null = 后端答「没写过」——两种形状前端画成一样是折叠，分开测才杀得死。 */
  summary?: string | null;
  /** ⑰ 报告明细回包**去掉 dispatch_run_id 这个键**（0108 之前的后端形状：键根本不在，
   *  而不是值为 null —— 后者是新后端答「这行没记下派发来的执行」，两件事）。 */
  dispatchNoKey?: boolean;
  /** ⑱ 报告头回包的 resource_pool_name 形状（R-6）：
   *  · 不给 = 默认「有值」（POOL_HV）——正常新后端；
   *  · "null" = 键在场、值为 null —— 没有池 / 事后快照报告（run_info 整列 NULL），两种真话在后端
   *    详情头上没判别位，页面上不许挑。
   *  · "nokey" = 0109 之前的老后端 —— 整个键不存在，照样画「—」不崩。 */
  poolName?: string | null;
  /** ⑯ PATCH /summary 的状态码覆盖（保存失败腿）。 */
  summaryFailStatus?: number;
}

/** ⑯ PATCH 回包的时刻：与 fixture 的 updated_at:null 不同值，「更新时间跟着回包走」才测得出。 */
const PATCHED_AT = "2026-12-09T09:30:00+08:00";
/** ⑯ 后端原话：独特到不可能被硬编码。 */
const SUMMARY_FAIL_RAW = "总结保存失败：DB 连接超时（码 0xg03f1）";

/** D230 导出载体 fixture：内容独特到不可能被前端现拼（透传不等于字面相等即红）。 */
const EXPORT_HTML = "<!DOCTYPE html><html><body><h1>计划报告 · 结算回归 报告</h1>"
  + "<div>后端渲染的快照明细</div></body></html>";
const EXPORT_FILENAME = "结算回归 报告-2026-11-20.html";
/** 最近一次 createObjectURL 收到的 Blob（jsdom 没有真实下载，落地动作只能押在这里）。 */
let lastBlob: Blob | null = null;

function mockBackend(over: Opts = {}) {
  calls.length = 0;
  let reportFailed = false;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    const resp = (status: number, json: unknown) => ({
      ok: status < 400, status,
      // 深拷同 planDetail.test.tsx:152：桩不许比真 fetch 更好说话。
      json: async () => JSON.parse(JSON.stringify(json)) as unknown,
    }) as unknown as Response;
    if (url.startsWith("/api/v1/plan-reports/r1/items")) {
      if (over.itemsStatus) {
        return resp(over.itemsStatus, { code: "items_unavailable",
          message: "明细服务暂不可用：DB 连接超时", details: {} });
      }
      const cur = Number(new URLSearchParams(url.slice(url.indexOf("?") + 1)).get("current") ?? "1");
      if (over.emptyReport) return resp(200, { items: [], next_cursor: null, total: 0 });
      const items = cur === 3 ? [item("itZ", { subject_name: "第三页明细" })]
        : over.weirdResult ? [IT1, IT2, IT9, IT8] : [IT1, IT2, IT9];
      // ⑰ 旧后端形状：整键不在场。刻意走 delete 而不是 `dispatch_run_id: undefined` ——
      // 真后端的 JSON 线上本来就不会带 null 之外的「未定义」，桩要像真 fetch 那样说话。
      const rows = items.map((it) => {
        if (!over.dispatchNoKey) return it;
        const { dispatch_run_id: _drop, ...rest } = it;
        return rest;
      });
      // ⑨ 的另一半：缺 total 键 → 分页器整块不渲染（正对照是默认腿的「共 137 条」在场）。
      return resp(200, over.itemsNoTotal
        ? { items: rows, next_cursor: null }
        : { items: rows, next_cursor: null, total: ITEMS_TOTAL });
    }
    if (url.startsWith("/api/v1/plan-reports/r1/summary") && method === "PATCH") {
      // ⑯ 桩比真接口严格：哨兵不在场直接 422 形状回包——真后端 summary 缺省就是「不碰」，
      // 前端漏发 summary_set 是「200 + 一列没动」的静默谎，这里让它当场露馅。
      if (!body || body.summary_set !== true) {
        return resp(422, { code: "summary_sentinel_missing",
          message: "PATCH 缺 summary_set 哨兵：这一列不会被改（200 也不代表写了）", details: {} });
      }
      if (over.summaryFailStatus) {
        return resp(over.summaryFailStatus, { code: "summary_update_failed",
          message: SUMMARY_FAIL_RAW, details: {} });
      }
      // 回包 = 后端落库后的真值（PlanReportSummaryOut 形状）。故意与草稿差一个句号：
      // 页面画「回包」还是顺手回显「草稿」，渲染断言就此分得开（回显变异必红）。
      return resp(200, { report_id: "r1", plan_id: "p1",
        summary: body.summary === null ? null : body.summary + "。", updated_at: PATCHED_AT });
    }
    if (url.startsWith("/api/v1/plan-reports/r1/export") && method === "GET") {
      if (over.exportStatus) {
        return resp(over.exportStatus, { code: "export_failed",
          message: "导出失败：storage 不可写", details: {} });
      }
      return resp(200, { filename: EXPORT_FILENAME, media_type: "text/html; charset=utf-8",
        content: EXPORT_HTML, item_count: ITEMS_TOTAL });
    }
    if (url.startsWith("/api/v1/plan-reports/r1") && method === "DELETE") {
      return resp(200, { ok: true });
    }
    if (url.startsWith("/api/v1/plan-reports/r1?") && method === "GET") {
      if (over.reportStatus) {
        const s = over.reportStatus;
        const msg = s === 403 ? "缺少权限：testplan:report:read"
          : s === 410 ? GONE_RAW : NOT_FOUND_RAW;
        return resp(s, { code: s === 403 ? "insufficient_permission" : s === 410 ? "gone" : "not_found",
          message: msg, details: s === 403 ? { perm: "testplan:report:read" } : { report_id: "r1" } });
      }
      if (over.reportFailOnce && !reportFailed) {
        reportFailed = true;
        return resp(503, { code: "report_unavailable", message: "报告服务暂不可用：DB 连接超时",
          details: {} });
      }
      // ⑯ summary 的「键在场与否」是两件事：over 没给 summary → 回包缺键（契约破裂形状）；
      // 给了（哪怕 null）→ 键在场。用 in 判，不能用真值判。
      const head: Record<string, unknown> = over.emptyReport
        ? { total: 0, passed: 0, failed: 0, fake_error: 0, cancelled: 0, executed: 0, executing: 0,
            not_executed: 0, pass_rate: 0, execute_rate: 0, status: "not_started", items: [] }
        : over.displayStatus ? { status: over.displayStatus } : {};
      if ("summary" in over) head.summary = over.summary;
      // ⑱ 资源池格三形状：有值 / null / 整键缺失。
      if (over.poolName === "nokey") {
        const base = report(head);
        const { resource_pool_name: _drop, ...rest } = base;
        return resp(200, rest);
      }
      if (over.poolName === "null") head.resource_pool_name = null;
      else if (over.poolName) head.resource_pool_name = over.poolName;
      return resp(200, report(head));
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
}

// vitest 无 globals ⇒ RTL 自动 cleanup 不注册：两头各清一次（planDetail.test.tsx 同款）。
afterEach(cleanup);
beforeEach(() => {
  cleanup();
  localStorage.clear();
  lastBlob = null;
  // jsdom 不实现 createObjectURL：下载落地只能在这里押（revoke 同步清掉无副作用）。
  Object.defineProperty(URL, "createObjectURL", {
    writable: true, value: (b: Blob) => { lastBlob = b; return "blob:d230"; },
  });
  Object.defineProperty(URL, "revokeObjectURL", { writable: true, value: () => {} });
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

function renderPage(entry = "/plan-reports/r1"): void {
  // 探针路由：⑭ 的两条导航与 ⑧ 删后回跳都要能断「点了落在哪」（页面本体由本文件其余用例钉）。
  render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/plan-reports/:id" element={<PlanReportDetailPage />} />
        <Route path="/plan-reports" element={<div data-testid="plan-reports-probe">报告中心探针</div>} />
        <Route path="/plans/:id" element={<div data-testid="plan-probe">计划探针</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

const gets = (frag: string) => calls.filter((c) => c.method === "GET" && c.url.includes(frag));

/** 渲染 + 等首屏扇出落地 + D127 绊线：300ms 观察窗后**每个端点恰好一条**（⑩）。 */
async function renderSettled(): Promise<void> {
  renderPage();
  await waitFor(() => expect(screen.getByTestId("plan-report-item-row-it1")).not.toBeNull());
  await new Promise((r) => setTimeout(r, 300));
  expect(gets("/plan-reports/r1?")).toHaveLength(1);
  expect(gets("/plan-reports/r1/items")).toHaveLength(1);
}

function pager(): HTMLElement {
  return screen.getByTestId("list-pager");
}
function clickPage(n: number): void {
  fireEvent.click(pager().querySelector(`.ant-pagination-item-${n} a`) as Element);
}

/** 可见 Tooltip 的文本（reportDetail.test.tsx:241 / reports.test.tsx:164 同款分工）：
 *  antd 把弹层挂到 body 门户上，所以只能按「没被 hidden 的那一个」取，不能 getByText。 */
const visibleTips = () => Array.from(
  document.querySelectorAll(".ant-tooltip:not(.ant-tooltip-hidden) .ant-tooltip-inner"),
).map((n) => n.textContent).join("|");
function hoverTip(target: Element): void {
  fireEvent.mouseOver(target);
  fireEvent.mouseEnter(target);
}

describe("权限门（无 read 零请求；缺 delete 不渲染删除钮）", () => {
  it("① 无 testplan:report:read：闸门句在场，且**一条请求都不发**（详情与明细都没发过）", async () => {
    useAuth.setState({ project: { ...PROJECT, my_role: "MEMBER", my_perms: ["testplan:plan:read"] } });
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-report-detail-no-read")).not.toBeNull());
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId("plan-report-detail-overview")).toBeNull();
    expect(calls).toHaveLength(0); // 门在 effect：连 GET 都没发过，不是发了不画
  });

  it("⑦ 缺 testplan:report:delete：删除钮**不渲染**（不是禁用）；概览与明细照常（正对照）", async () => {
    useAuth.setState({ project: { ...PROJECT, my_role: "MEMBER",
      my_perms: ["testplan:report:read", "-system:*"] } });
    mockBackend();
    await renderSettled();
    expect(screen.queryByTestId("plan-report-detail-delete")).toBeNull();
    // 正对照：读到了内容、刷新在——缺席不是整页没渲染
    expect(screen.getByTestId("plan-report-detail-overview")).not.toBeNull();
    expect(screen.getByTestId("plan-report-detail-reload")).not.toBeNull();
  });
});

describe("失败四态（403 权限页 / 404·410 原话不重试 / transient 可重试）", () => {
  it("② 404：后端原话逐字上屏，页面不崩、没有重试钮（不存在不是暂时）", async () => {
    mockBackend({ reportStatus: 404 });
    renderPage();
    const alert = await screen.findByTestId("plan-report-detail-not-found");
    expect(screen.getByTestId("plan-report-detail-not-found-text").textContent).toBe(NOT_FOUND_RAW); // toBe：翻译必红
    expect(alert.querySelector(".ant-alert-close-icon")).toBeNull(); // × = 消证按钮，不许有
    expect(screen.queryByTestId("plan-report-detail-retry")).toBeNull();
    expect(screen.queryByTestId("plan-report-detail-overview")).toBeNull();
  });

  it("② 410：同一条诚实路（原话逐字、不重试）——410 单独一支，防哪天只认 404", async () => {
    mockBackend({ reportStatus: 410 });
    renderPage();
    const alert = await screen.findByTestId("plan-report-detail-not-found");
    expect(screen.getByTestId("plan-report-detail-not-found-text").textContent).toBe(GONE_RAW);
    expect(alert.querySelector(".ant-alert-close-icon")).toBeNull();
    expect(screen.queryByTestId("plan-report-detail-retry")).toBeNull();
  });

  it("② 403：撞后端门禁走 PermEmpty（位名只认后端原话）", async () => {
    mockBackend({ reportStatus: 403 });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("perm-empty")).not.toBeNull());
    expect(screen.getByTestId("perm-empty-desc").textContent).toContain("testplan:report:read");
    expect(screen.queryByTestId("plan-report-detail-overview")).toBeNull();
  });

  it("② transient 503：非 closable 错误条 + 原话；点重试真重发并落地", async () => {
    mockBackend({ reportFailOnce: true });
    renderPage();
    const alert = await screen.findByTestId("plan-report-detail-load-error");
    expect(alert.textContent).toContain("报告服务暂不可用：DB 连接超时");
    expect(alert.querySelector(".ant-alert-close-icon")).toBeNull();
    fireEvent.click(screen.getByTestId("plan-report-detail-retry"));
    await waitFor(() => expect(screen.getByTestId("plan-report-detail-overview")).not.toBeNull());
    expect(gets("/plan-reports/r1?")).toHaveLength(2); // 正对照：重试真发了第二条，不是白渲染
  });
});

describe("数字直读详情头（判据 2/3：无第二算式）", () => {
  it("③ 两个率与八个计数逐字 == fixture：naive pass=25%/exec=75% 的复算必红；环跟率走", async () => {
    mockBackend();
    await renderSettled();
    const pr = screen.getByTestId("plan-report-detail-pass-rate");
    expect(pr.getAttribute("data-rate")).toBe("0.6"); // 后端原值，不是 2/8
    expect(pr.textContent).toBe("60%"); // naive 除法给 25% —— 这里必红
    const er = screen.getByTestId("plan-report-detail-execute-rate");
    expect(er.getAttribute("data-rate")).toBe("0.7");
    expect(er.textContent).toBe("70%"); // naive executed/total 给 75% —— 这里必红
    // 「环跟率走」钉在**环自己画的那个数**上（6b V1 教训：钉外壳=钉副本，变异照绿）。
    const ring = within(screen.getByTestId("plan-report-detail-pass-ring"))
      .getByTestId("report-pass-rate");
    expect(ring.getAttribute("data-percent")).toBe("60"); // naive 除法给 25
    expect(ring.textContent).toBe("60%");
    expect(screen.getByTestId("plan-report-detail-pass-ring").getAttribute("data-rate")).toBe("0.6");
    // 八个计数逐字 == fixture（naive 拼不出的组合：total8/p2/f1/fe3/c4/ex6/ig1/ne2；
    // D363 的 cancelled=4 与其余七格互不相等——同值的两格互换是渲染断言杀不死的）
    expect(screen.getByTestId("plan-report-detail-total").textContent).toBe("8");
    expect(screen.getByTestId("plan-report-detail-executed").textContent).toBe("6");
    expect(screen.getByTestId("plan-report-detail-executing").textContent).toBe("1");
    expect(screen.getByTestId("plan-report-detail-not-executed").textContent).toBe("2");
    expect(screen.getByTestId("plan-report-detail-passed").textContent).toBe("2");
    expect(screen.getByTestId("plan-report-detail-failed").textContent).toBe("1");
    // D325：误报有自己的一格，且不是「executed 减出来的差额」——后端真列直读（口径同 ①）。
    expect(screen.getByTestId("plan-report-detail-fake-error").textContent).toBe("3");
    // D363：取消一格 = 存列直读，不是 total − executed 那种差额（那份差额这里是 2）。
    expect(screen.getByTestId("plan-report-detail-cancelled").textContent).toBe("4");
  });

  it("③b 空报告：0.0 照画 0%（空真不是结论），环也归 0", async () => {
    // 后端口径（PlanReportOut docstring）：空报告两率 0.0 不是 1.0。
    mockBackend({ emptyReport: true });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-report-detail-pass-rate")).not.toBeNull());
    expect(screen.getByTestId("plan-report-detail-pass-rate").textContent).toBe("0%"); // 不是 100% 也不是「-」
    expect(screen.getByTestId("plan-report-detail-execute-rate").textContent).toBe("0%");
    expect(within(screen.getByTestId("plan-report-detail-pass-ring"))
      .getByTestId("report-pass-rate").getAttribute("data-percent")).toBe("0");
  });

  it("⑥ 词表外 status 渲染原文（R112：不回落友好标签）", async () => {
    mockBackend({ displayStatus: "awaiting_approval" });
    renderPage();
    await waitFor(() => expect(
      screen.getByTestId("plan-report-detail-status").textContent).toBe("awaiting_approval"));
  });

  it("⑥b 词表外 **result** 也渲染原文（结论侧的 R112，和 status 同一把锁）", async () => {
    // 为什么单独一条：⑥ 只钉了 **status** 那一侧的兜底，`ItemResultCell` 里那份
    // `LINK_RESULTS[it.result] ?? {label: it.result}` **没人钉过**——把兜底改成
    // `?? LINK_RESULTS.none`（未知结论一律画「未执行」），21 例照全绿。
    // 这是我自己跑变异（V5）测出来的洞，不是 agent 报的：见台账第六十七轮 §三附。
    // 撒谎的形状很具体：一个没跑完就被判成「未执行」，和 ⑤ 是同一类谎的反面。
    mockBackend({ weirdResult: true });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-report-item-row-it8")).not.toBeNull());
    const cell = screen.getByTestId("plan-report-item-result-it8");
    expect(cell.textContent).toContain("awaiting_review"); // 生码原样上屏
    expect(cell.textContent).not.toContain("未执行"); // 绝不回落成认识的话
    expect(cell.getAttribute("data-result")).toBe("awaiting_review");
    // 正对照：同屏的词表内行照常画友好标签（不是整列退化成了原文）
    expect(screen.getByTestId("plan-report-item-result-it1").textContent).toContain("通过");
  });

  it("④ 表格喂自 /items 分页窗口，不喂详情内联 items；全程不回查实时状态", async () => {
    mockBackend();
    await renderSettled();
    // /items fixture 的行在；详情内联那份不同源（INLINE_ONLY），喂错它就会出现
    expect(screen.getByTestId("plan-report-item-row-it1")).not.toBeNull();
    expect(screen.queryByTestId("plan-report-item-row-INLINE_ONLY")).toBeNull();
    // 快照不回查实时：/plans 系一条都不发（详情与明细都不 join 实时态/资产表）
    expect(calls.filter((c) => c.url.includes("/plans/"))).toHaveLength(0);
  });
});

describe("明细诚实（⑤⑬⑪⑫）", () => {
  it("⑤ {executed:false, executing:true} → 执行中，且**不是**未执行（result 恒是 none）", async () => {
    mockBackend();
    await renderSettled();
    const cell = screen.getByTestId("plan-report-item-result-it2");
    expect(cell.getAttribute("data-result")).toBe("none"); // 后端原值在场……
    expect(cell.getAttribute("data-executing")).toBe("true"); // ……executing 必须先过一遍
    expect(cell.textContent).toContain("执行中");
    expect(cell.textContent).not.toContain("未执行"); // 正在跑被贴「未执行」= 本页最贵的谎
    // 正对照：全页只有 it2 一处「执行中」徽标，it1（executing:false）没有被顺带画上
    expect(screen.getAllByTestId("plan-report-item-executing")).toHaveLength(1);
  });

  it("⑬ env 诚实：env_id=null 渲染「沿用对象默认」不是「无环境」；有 id 画短 id 不编名", async () => {
    mockBackend();
    await renderSettled();
    expect(screen.getByTestId("plan-report-item-env-it9").textContent).toContain("沿用对象默认");
    expect(screen.getByTestId("plan-report-item-env-it9").textContent).not.toContain("无环境");
    expect(screen.getByTestId("plan-report-item-env-it1").textContent).toContain("e1"); // 生码直读
  });

  it("⑪ 明细单独挂：错误条上屏，空表文案指向错误条——取不到不许演成没有", async () => {
    mockBackend({ itemsStatus: 503 });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-report-detail-items-error")).not.toBeNull());
    expect(screen.getByTestId("plan-report-detail-items-error").textContent)
      .toContain("明细服务暂不可用：DB 连接超时");
    const items = screen.getByTestId("plan-report-detail-items").textContent ?? "";
    expect(items).toContain("原因见上方错误条"); // 不是「这份报告没有明细」
    expect(items).not.toContain("快照就是空的"); // 失败腿不许走空快照文案
    expect(screen.getByTestId("plan-report-detail-overview")).not.toBeNull(); // 正对照：头照常
  });

  it("⑫ 时间只走 fmtTime：+08:00 → 上海墙钟逐字对，缺值「—」（slice 变异会红）", async () => {
    mockBackend();
    await renderSettled();
    expect(screen.getByTestId("plan-report-detail-created").textContent).toBe("2026-11-20 12:00:00");
    expect(screen.getByTestId("plan-report-detail-updated").textContent).toBe("—");
    // 三行明细全钉：it1 有值走 fmtTime 换算，it2/it9 缺值画「—」（不是空串、不是编时刻）
    expect(screen.getAllByTestId("plan-report-item-created").map((n) => n.textContent))
      .toEqual(["2026-11-20 12:00:00", "—", "—"]);
  });
});

describe("「本次执行」列（⑰ S-2 / D683：有值给入口，没值只说这列记的是什么）", () => {
  it("⑰ 有值 → 短 id 上屏 + 入口 href 是完整 run id 的 #/reports/:id（新页签）", async () => {
    mockBackend();
    await renderSettled();
    const link = screen.getByTestId("plan-report-item-dispatch-link-it1");
    // 画的是短 id（与「对象 id」同一把尺子），但跳的是完整 id —— 截断串跳过去就是 404。
    expect(link.textContent).toBe(RUN_IT1.slice(0, 8) + "…");
    expect(link.getAttribute("href")).toBe("#/reports/" + RUN_IT1);
    // 新页签：人正看着这份报告，链接不许把他从这里带走（StepCompareModal 同款取舍）。
    expect(link.getAttribute("target")).toBe("_blank");
    // 各行读各自的字段：把 render 改成恒读第一行，这一条就红（两值刻意不相等）。
    expect(screen.getByTestId("plan-report-item-dispatch-link-it2").getAttribute("href"))
      .toBe("#/reports/" + RUN_IT2);
    // 正对照：有值的行**不该**挂着空态说明的可悬停壳。
    expect(screen.getByTestId("plan-report-item-dispatch-it1").querySelector("a")).not.toBeNull();
  });

  it("⑰ 值为 null（新后端答「这行没记下派发来的执行」）→ 只有「—」，绝不编一个入口", async () => {
    mockBackend();
    await renderSettled();
    const cell = screen.getByTestId("plan-report-item-dispatch-it9");
    expect(cell.textContent).toBe("—");
    expect(cell.querySelector("a")).toBeNull(); // 没有 id 可跳，编一个占位串就是把不知道演成有个执行
    // 空态那句话在场，且它挡掉的正是最容易犯的那个误读。
    hoverTip(cell.firstElementChild as Element);
    await waitFor(() => expect(visibleTips()).toContain("派发的那次执行"));
    expect(visibleTips()).toContain("不代表这个对象从没跑过");
    // 这句话也不许挑原因（后端没给区分位，挑哪种都是编）：既没说「事后生成」，
    // 也没说「这条关联没派发」。
    expect(visibleTips()).not.toContain("事后");
    expect(visibleTips()).not.toContain("未派发");
  });

  it("⑰ 键整个缺失（0108 之前的后端）→ 同样画「—」，页面照常渲染不崩", async () => {
    mockBackend({ dispatchNoKey: true });
    await renderSettled(); // renderSettled 自带 D127 绊线：崩在这一步也算红
    const cell = screen.getByTestId("plan-report-item-dispatch-it1");
    expect(cell.textContent).toBe("—");
    expect(cell.querySelector("a")).toBeNull();
    // 正对照：这一腿只有「本次执行」退化，别的列一个字没变（不是整列/整表塌了）。
    expect(screen.getByTestId("plan-report-item-result-it1").textContent).toContain("通过");
    expect(screen.getByTestId("plan-report-item-env-it1").textContent).toContain("e1");
  });

  it("⑰ 脚注说清这列记的是派发那天记下的，不是「最近一次」", async () => {
    mockBackend();
    await renderSettled();
    const foot = screen.getByTestId("plan-report-detail-items").textContent ?? "";
    expect(foot).toContain("为这条关联派发的那次执行");
    expect(foot).toContain("不是「最近一次」");
  });
});

describe("「资源池」身份格（⑱ R-6：report 跑在哪个池；空态不许挑原因）", () => {
  it("⑱ 有值 → 名字直读上屏（快照副本，不 join 池）", async () => {
    mockBackend({ poolName: POOL_GPU });
    await renderSettled();
    expect(screen.getByTestId("plan-report-detail-pool").textContent).toBe(POOL_GPU);
    // 有值那一格**不**挂空态说明的可悬停壳（正对照，repo ⑰ 同款）。
    const cell = screen.getByTestId("plan-report-detail-pool-cell");
    expect(cell.querySelector("a")).toBeNull();
    expect(cell.querySelector("button")).toBeNull();
  });

  it("⑱ 值为 null（没绑池 / 事后快照报告）→ 画「—」，tips 里并无「事后」也不挑「未派发」", async () => {
    // 这一腿咬得住的是下面两条**负向**断言：`not.toContain("事后")` /
    // `not.toContain("未派发")` —— null 有两种真话，弹层里出现任一种猜测都算挑了原因。
    mockBackend({ poolName: "null" });
    await renderSettled();
    const cell = screen.getByTestId("plan-report-detail-pool-cell");
    expect(cell.textContent).toBe("—");
    expect(cell.querySelector("a")).toBeNull();
    // 空态那句话在场：只说这格记的是什么 + 挡掉误读。
    hoverTip(cell.firstElementChild as Element);
    await waitFor(() => expect(visibleTips()).toContain("生成时快照里的资源池名"));
    expect(visibleTips()).toContain("不代表当时没有资源池");
    // 不许挑原因：null 的两种真话（没绑池 / 事后快照）后端没给判别位，挑哪种都是编。
    // 果实断言 in tips 才测得到 —— 不是页面文本在态，是弹层在态。
    expect(visibleTips()).not.toContain("事后");
    expect(visibleTips()).not.toContain("未派发");
  });

  it("⑱ 键整个缺失（0109 之前的老后端）→ 同样画「—」，页面照常渲染不崩", async () => {
    mockBackend({ poolName: "nokey" });
    await renderSettled(); // renderSettled 自带 D127 绊线：崩在这一步也算红
    expect(screen.getByTestId("plan-report-detail-pool").textContent).toBe("—");
    // 正对照：这一腿只有资源池一格退化，别的格一个字没变（不是整块塌了）。
    expect(screen.getByTestId("plan-report-detail-plan-link").textContent).toBe("p1");
    expect(screen.getByTestId("plan-report-detail-created").textContent).toBe("2026-11-20 12:00:00");
    // 老后端整键缺失也要有那句解释 —— 与 null 腿对称，别只画「—」不讲为什么。
    const cell = screen.getByTestId("plan-report-detail-pool-cell");
    hoverTip(cell.firstElementChild as Element);
    await waitFor(() => expect(visibleTips()).toContain("生成时快照里的资源池名"));
  });
});

describe("分页与请求形状（⑨⑩）", () => {
  it("⑨ total=137 →「共 137 条」；每条请求 current/size/project_id 在场、cursor 永不在场", async () => {
    mockBackend();
    await renderSettled();
    expect(pager().textContent).toContain("共 137 条"); // 行数 3 ≠ 总数
    expect(gets("/plan-reports/r1/items").length).toBeGreaterThan(0);
    for (const c of gets("/plan-reports/r1/items")) {
      const q = new URLSearchParams(c.url.slice(c.url.indexOf("?") + 1));
      expect(q.get("current")).toBe("1");
      expect(q.get("size")).toBe("50");
      expect(q.get("project_id")).toBe("p1");
    }
    expect(gets("/plan-reports/r1/items").some((c) => c.url.includes("cursor="))).toBe(false);
  });

  it("⑨ 点第 3 页：恰好一条 current=3（无 cursor），行是替换不是追加", async () => {
    mockBackend();
    await renderSettled();
    const before = gets("/plan-reports/r1/items").length;
    clickPage(3);
    await waitFor(() => expect(gets("/plan-reports/r1/items").length).toBe(before + 1));
    const last = gets("/plan-reports/r1/items").at(-1)!;
    const q = new URLSearchParams(last.url.slice(last.url.indexOf("?") + 1));
    expect(q.get("current")).toBe("3");
    expect(q.has("cursor")).toBe(false);
    await waitFor(() => expect(screen.getByTestId("plan-report-item-row-itZ")).not.toBeNull());
    expect(screen.queryByTestId("plan-report-item-row-it1")).toBeNull(); // append 变异这里 it1 还在
  });

  it("⑨ /items 响应缺 total 键 → 分页器整块不渲染（行照画 = 正对照）", async () => {
    mockBackend({ itemsNoTotal: true });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-report-item-row-it1")).not.toBeNull());
    expect(screen.queryByTestId("list-pager")).toBeNull(); // 「共 0 条」假象不许有
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByTestId("plan-report-item-row-it1")).not.toBeNull();
  });
});

describe("删除（⑦⑧：只说后端答过的事实，删后不留假状态）", () => {
  it("⑧ 确认文案含级联原话口径；DELETE body 恰好 {project_id}；成功后导航回所属计划", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-report-detail-delete")).not.toBeNull());
    fireEvent.click(screen.getByTestId("plan-report-detail-delete"));
    const ok = await screen.findByTestId("plan-report-detail-delete-ok");
    // 只许说 plan_report_delete 答过的事实：物理删不可恢复、同事务删头+明细、级联只按 report_id。
    expect(document.body.textContent).toContain("物理删除，不可恢复");
    expect(document.body.textContent).toContain("别的报告的明细一根毫毛不动");
    fireEvent.click(ok);
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE"
      && c.url.startsWith("/api/v1/plan-reports/r1"))).toBe(true));
    const d = calls.find((c) => c.method === "DELETE")!;
    expect(d.body).toEqual({ project_id: "p1" }); // 只断「发过 DELETE」= 没断 body
    // 善后=回所属计划详情；原地「已删除」假状态不许存在（探针在场即已离开本页）
    await waitFor(() => expect(screen.getByTestId("plan-probe")).not.toBeNull());
  });
});

describe("导航与页面契约（⑭⑮）", () => {
  it("⑭ 返回所属计划：点了真回 /plans/{plan_id}（plan_id 从详情头来，不硬编码）", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-report-detail-overview")).not.toBeNull());
    fireEvent.click(screen.getByTestId("plan-report-detail-back"));
    await waitFor(() => expect(screen.getByTestId("plan-probe")).not.toBeNull());
  });

  it("⑭ D1071 从报告中心来（?from=plan-reports）：按钮叫「返回报告列表」并真回 /plan-reports", async () => {
    mockBackend();
    renderPage("/plan-reports/r1?from=plan-reports");
    await waitFor(() => expect(screen.getByTestId("plan-report-detail-overview")).not.toBeNull());
    const back = screen.getByTestId("plan-report-detail-back");
    expect(back.textContent).toContain("返回报告列表");
    expect(back.textContent).not.toContain("返回所属计划");
    fireEvent.click(back);
    await waitFor(() => expect(screen.getByTestId("plan-reports-probe")).not.toBeNull());
    expect(screen.queryByTestId("plan-probe")).toBeNull();
  });

  it("⑭ 无 from 参（计划详情下钻/直链）：仍是「返回所属计划」并回 /plans/{plan_id}", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-report-detail-overview")).not.toBeNull());
    expect(screen.getByTestId("plan-report-detail-back").textContent).toContain("返回所属计划");
  });

  it("⑭ 概览里的所属计划短链也真导航（同一个 plan_id）", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-report-detail-plan-link")).not.toBeNull());
    fireEvent.click(screen.getByTestId("plan-report-detail-plan-link"));
    await waitFor(() => expect(screen.getByTestId("plan-probe")).not.toBeNull());
  });

  it("页面契约（⑮）：page-plan-report-detail + 面包屑尾节点「计划报告详情」（nav.spec 同源）", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("page-plan-report-detail")).not.toBeNull());
    expect(document.querySelector(".tp-page-title")).toBeNull();
    expect(usePageMeta.getState().meta?.title).toBe("计划报告详情");
  });
});

// D230 导出：页面只做落地——请求形状（project_id 在场）、内容逐字透传（不在前端拼/补数）、
// 文件名用后端给的（不自己命名）、明细条数照后端原话。
describe("导出报告（D230 ⑧）", () => {
  it("⑧ 点导出：GET export 端点 + Blob 内容逐字等于后端 content + 成功话术带后端文件名与条数", async () => {
    mockBackend();
    await renderSettled();
    expect(lastBlob).toBeNull(); // 正对照：没点之前不许有落地动作

    fireEvent.click(screen.getByTestId("plan-report-detail-export"));

    await waitFor(() => expect(gets("/plan-reports/r1/export")).toHaveLength(1));
    const call = gets("/plan-reports/r1/export")[0];
    expect(call.url).toContain("project_id=p1");
    await waitFor(() => expect(lastBlob).not.toBeNull());
    // 逐字透传：前端拼一个空壳或改一个字节，size 就对不上
    expect(lastBlob!.type).toBe("text/html; charset=utf-8");
    expect(lastBlob!.size).toBe(new Blob([EXPORT_HTML]).size);
    await waitFor(() => expect(document.body.textContent)
      .toContain("已导出 " + ITEMS_TOTAL + " 条明细（" + EXPORT_FILENAME + "）"));
  });

  it("⑧ 导出失败：不落地文件（没有假下载），错误走 client 原话", async () => {
    mockBackend({ exportStatus: 500 });
    await renderSettled();
    fireEvent.click(screen.getByTestId("plan-report-detail-export"));
    await waitFor(() => expect(gets("/plan-reports/r1/export")).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(lastBlob).toBeNull();
    expect(document.body.textContent).toContain("导出失败：storage 不可写");
  });
});

// G03 报告总结（口径 ⑨/⑯）：三态各画各的、写门缺位不渲染、PATCH 带哨兵、
// 成功用回包写回本地且不重走 GET、失败旧值留屏。
describe("报告总结三态与编辑（⑯）", () => {
  it("⑯ null 与 \"\" 渲染必须不同（data-state + 文案都分家）；缺键与 null 同画 unset", async () => {
    // 腿 A：summary:null —— 「还没人写过」。
    mockBackend({ summary: null });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-report-summary")).not.toBeNull());
    const nullLeg = screen.getByTestId("plan-report-summary-text");
    expect(nullLeg.getAttribute("data-state")).toBe("unset");
    const nullCopy = nullLeg.textContent ?? "";
    expect(nullCopy).toContain("还没人写");
    cleanup();

    // 腿 B：summary:"" —— 同一个「空」的另一半，绝不能塌回腿 A 那句话。
    mockBackend({ summary: "" });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-report-summary-text")).not.toBeNull());
    const emptyLeg = screen.getByTestId("plan-report-summary-text");
    expect(emptyLeg.getAttribute("data-state")).toBe("cleared");
    const emptyCopy = emptyLeg.textContent ?? "";
    expect(emptyCopy).toContain("清空");
    expect(emptyCopy).not.toBe(nullCopy); // 折叠成同一句话的变异在这里红

    // 腿 C（对照）：回包**缺 summary 键**（契约破裂形状）→ 与 null 同画 unset，不是崩溃。
    cleanup();
    mockBackend(); // over 不带 summary → 键不在场
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-report-summary-text")).not.toBeNull());
    expect(screen.getByTestId("plan-report-summary-text").getAttribute("data-state")).toBe("unset");
  });

  it("⑯ 有 :update 编辑钮在场；缺 :update 整钮不渲染（不是禁用），读照常", async () => {
    mockBackend({ summary: "本轮结算回归全过，余 1 条误报为环境抖动。" });
    await renderSettled();
    expect(screen.getByTestId("plan-report-summary-edit")).not.toBeNull();
    expect(screen.getByTestId("plan-report-summary-text").getAttribute("data-state")).toBe("written");
    expect(screen.getByTestId("plan-report-summary-text").textContent)
      .toContain("余 1 条误报为环境抖动");

    cleanup();
    useAuth.setState({ project: { ...PROJECT, my_role: "MEMBER",
      my_perms: ["testplan:report:read"] } });
    mockBackend({ summary: "另一段总结" });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-report-summary-text")).not.toBeNull());
    // 假门禁令：摆一个点了必 403 的钮（哪怕 disabled）都不许——钮根本不在场。
    expect(screen.queryByTestId("plan-report-summary-edit")).toBeNull();
    expect(screen.getByTestId("plan-report-summary-text").textContent).toContain("另一段总结");
  });

  it("⑯ 保存：PATCH body 恰好 {project_id, summary, summary_set:true}；画回包不画草稿；不重走 GET", async () => {
    mockBackend({ summary: "旧总结" });
    await renderSettled();
    fireEvent.click(screen.getByTestId("plan-report-summary-edit"));
    const input = screen.getByTestId("plan-report-summary-input") as HTMLTextAreaElement;
    // 草稿初值 = 当前值（编辑既有总结不该从空串开始）。
    expect(input.value).toBe("旧总结");
    fireEvent.change(input, { target: { value: "新总结草稿" } });
    fireEvent.click(screen.getByTestId("plan-report-summary-save"));

    await waitFor(() => expect(calls.filter((c) => c.method === "PATCH"
      && c.url.startsWith("/api/v1/plan-reports/r1/summary"))).toHaveLength(1));
    const patch = calls.find((c) => c.method === "PATCH")!;
    // 恰好这三个键：report_id 从路径来（后端 @service 合并），多塞/漏哨兵都红。
    expect(patch.body).toEqual({ project_id: "p1", summary: "新总结草稿", summary_set: true });

    // 屏上必须是**回包**（桩在落库值尾巴上加了句号）：回显草稿的变异在这红。
    await waitFor(() => expect(screen.getByTestId("plan-report-summary-text").textContent)
      .toBe("新总结草稿。"));
    expect(screen.getByTestId("plan-report-summary-text").getAttribute("data-state")).toBe("written");
    // 更新时间跟着回包走（fixture 是 null →「—」）；且全程没重走 GET（裁定 5）。
    expect(screen.getByTestId("plan-report-detail-updated").textContent).toBe("2026-12-09 09:30:00");
    expect(gets("/plan-reports/r1?")).toHaveLength(1);
  });

  it("⑯ 保存失败：错误条上屏（后端原话），旧值原样留在屏上，也不重走 GET", async () => {
    mockBackend({ summary: "不该被冲掉的旧总结", summaryFailStatus: 503 });
    await renderSettled();
    fireEvent.click(screen.getByTestId("plan-report-summary-edit"));
    fireEvent.change(screen.getByTestId("plan-report-summary-input"),
      { target: { value: "写坏的新值" } });
    fireEvent.click(screen.getByTestId("plan-report-summary-save"));

    await waitFor(() => expect(screen.getByTestId("plan-report-summary-error")).not.toBeNull());
    expect(screen.getByTestId("plan-report-summary-error").textContent).toContain(SUMMARY_FAIL_RAW);
    // 旧事实不许被乐观预写冲掉——失败后屏上仍是保存前的值。
    expect(screen.getByTestId("plan-report-summary-text").textContent).toBe("不该被冲掉的旧总结");
    expect(gets("/plan-reports/r1?")).toHaveLength(1); // 失败也不许顺手整屏重取
  });

  it("⑯ 清空走 summary:null 一支；成功后回到 unset 态（与 \"\" 的 cleared 不是一回事）", async () => {
    mockBackend({ summary: "写过的总结" });
    await renderSettled();
    fireEvent.click(screen.getByTestId("plan-report-summary-edit"));
    fireEvent.click(screen.getByTestId("plan-report-summary-clear"));

    await waitFor(() => expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(1));
    expect(calls.find((c) => c.method === "PATCH")!.body)
      .toEqual({ project_id: "p1", summary: null, summary_set: true });
    await waitFor(() => expect(screen.getByTestId("plan-report-summary-text")
      .getAttribute("data-state")).toBe("unset"));
    expect(screen.getByTestId("plan-report-summary-text").textContent).toContain("还没人写");
  });

  it("⑯ summary 不是报告快照列：总结块在场不碰明细/刷新请求形状（正对照防误伤）", async () => {
    // renderSettled 的 D127 绊线（GET 头 + /items 各恰好一条）在有总结块的世界里照绿，
    // 证明编辑件没有偷偷多发/重发任何读请求。
    mockBackend({ summary: "总结在场" });
    await renderSettled();
    expect(screen.getByTestId("plan-report-summary")).not.toBeNull();
    expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(0);
  });
});
