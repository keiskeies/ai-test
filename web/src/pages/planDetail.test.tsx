// 测试计划详情页（D183 步 6b）组件测试。fetch 全 mock，同 plans.test.tsx 手法（最新同族）。
// 这份文件防的谎，逐条编号：
// ① 无 testplan:plan:read → 闸门一句人话，**任何请求一条都不发**（含 /status、/case-links、
//    /reports、/envs——门在 effect 上，不在渲染里）；
// ② 失败三态分岔：403 → PermEmpty（位名只认后端原话）；404/410 → 后端原话逐字上屏（不翻译、
//    不 closable、**不摆重试**——不存在不是暂时）；transient → 非 closable 错误条 + 重试钮真重发；
// ③ 无第二算式：两个率渲染值逐字 == fixture 的 pass_rate/execute_rate（fixture 特意
//    passed:2/total:3 与 pass_rate:0.6、executed:3/total:3 与 execute_rate:0.8 对不上——
//    页面里任何 naive 除法必红，这正是后端 M5/P3 变异要杀的形状）；
// ④ 跨页 straddle：分页关联行的 id 不在 status.links 里 → 渲染「—」（data-result=unknown），
//    绝不现算一个结论填上；join 得上的行照常画结论；
// ⑤ {executed:false, executing:true} → 画「执行中」**不画「未执行」**（_link_result 对
//    executed==0 恒回 none，包括正在跑的——executing 必须先过一遍，见 planDetail.tsx 文件头③）；
// ⑥ 词表外 status 渲染原文（R112 口径走 planDisplayMeta，不回落友好标签）；
// ⑦ 写钮一律按权限位**不渲染**（不是禁用）：link:create/report:create/link:update/
//    link:delete 各钉一次；归档额外要求 :manage 且 !archived（MEMBER 的 -*:manage 必须挡住）；
// ⑧ 线上 body 逐字段：POST case-links 恰好 {project_id,subject_type,subject_id,env_id}
//    无多余键（不夹带 plan_id）；PATCH env 与 clear_env **永远只带一个**；DELETE 带 JSON body；
// ⑨ 报告行**是真链接且点了真导航**：/plan-reports/:id 由 6c 落地（app.tsx 路由与名列、本条
//    同批翻——6a ⑬/6b 同款纪律）。6a/6b 当初钉「不可点」防的是 app.tsx 末尾 catch-all
//    `{path:"*", → Navigate "/" replace}` 把点不存在路由的人静默弹回工作台；路由在场这把锁就消失。
// ⑩ 页码请求形状：链接列表 total=137 行数≠总数（total=items.length 在「共 137 条」露馅）、
//    每条带 current 不带 cursor、翻页恰好一条且是替换不是追加；报告侧响应缺 total 键 →
//    该分页器整块不渲染（另一分支的正对照是链接侧的「共 137 条」在场）；
// ⑪ 挂载扇出的 D127 绊线：/plans、/status、/case-links、/reports、/envs 各恰好一条，
//    300ms 观察窗后仍各一条（load 依赖里塞回它写的 state 就在这红）；
// ⑫ 分节读门：缺 link:read → 关联节明说不演空表且该节零请求，计划/状态/报告照常；
// ⑬ env 诚实：env_id 空渲染「沿用对象默认」不是「无环境」；缺 env:config:read 的
//    :update 角色不摆空下拉假门；
// ⑭ 时间只走 fmtTime（+08:00 ISO → 上海墙钟逐字对，slice/toLocaleString 变异会红）；
// ⑮ 选择器诚实：不支持服务端搜索的类型，搜索框旁自报「在本页已加载的 N 条里筛」；
//    只有 scenario 把 keyword 真传给后端；缺对象读权限 → 明说「读不到清单≠没有」且
//    ID 通路同屏在；
// ⑯ 归档是终态：确认文案说无反归档，归档后钮消失、徽标翻转、/status 重取一次；
// ⑰ 「返回计划列表」真导航（路由 6b 已落地，同 plans ⑬ 的探针页手法）；
// ⑱ 页面契约：page-plan-detail + PageHead 标题「计划详情」（nav.spec 钉的同一对）；
// ⑨b 生成报告：POST body 恰好 {project_id}，成功后重拉列表（不本地插行）。
// ⑲ D225 执行计划：POST body 恰好 {project_id, plan_id}；回执逐条列「已投递/原因」，
//    跳过原因是后端原话；成功后状态与关联各重取；归档计划与 READONLY 都不摆执行钮。
// ⑳ R-6 接线（**翻掉 ⑲ 的「点一下就 POST」**）：那颗钮现在开的是**执行配置弹窗**（不是
//    二次确认框）——钮本身零 POST；「保存并执行」⇒ 先 PATCH 池再 POST，顺序与两条 body
//    逐字段（POST 仍恰好 {project_id, plan_id}，一个字节都不许多）；取消 ⇒ execute 零调用
//    （等一拍再断，同 tick 断是恒真）；PATCH 被拒 ⇒ 原话留屏可重试且绝不 POST；池没改
//    ⇒ 零 PATCH；池走 resource:pool:read（缺位不渲染选择器、零池请求）、执行走
//    testplan:plan:execute（两位各管各的）；池 PATCH 不抹掉关注两问；存池成功后把刚存的
//    值 merge 进本地 plan —— 重开弹窗的预选 = 刚存的值（不是旧值），且不发新请求。
// ㉑ G02 类型页签（本轮）：五个 MS 页签共用一份实现；词表配对与键序走源码抠取门
//    （后端 PLAN_CASE_TYPE_TABS 是唯一真相，adb_case 故意不在词表）；页签懒挂——进页
//    /cases 与 /report-preview 零请求；关键词回车提交才发且恰好一条（每敲一发一条必红）；
//    缺 link:read 明说不演空表。
// ㉒ G03 统计预览（本轮）：快照头/实时桶/占位三块各说各的——report:null 说「还没生成
//    过报告」不演假 0；率只 data-rate 原值 + ratePct（fixture 的 1/4 配 0.75，naive
//    除法必红）；pool_note 后端原话逐字 toBe（抄池名/翻译必红）；env_ids 空是「沿用对象
//    默认」，非空才多拉一次 env 清单画名字。
// ㉓ G03 收尾·报告总结（本轮）：三态不折叠（null「没写过」/ ""「写过又清空」的 data-state
//    与文案都分家）；缺 :update 编辑钮不渲染；PATCH body 恰好 {project_id, summary,
//    summary_set:true}（桩扣哨兵，漏发必 422）；成功画**回包**不画草稿、绝不重取
//    /report-preview（裁定 5）；失败旧值留屏 + 原话错误条。
 // ㉔ D1076 顶栏计划切换下拉：读门同主读（无 read 零请求）；清单一次 size=200；当前计划
 //    永远合入（清单空/失败/不含当前计划时也不显 id）；选中别的计划 → 路由 /plans/{id}。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation, useParams } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import PlanDetailPage from "./planDetail";
import { PLAN_TYPE_TABS } from "./planDetail/caseTabs";
import { ENV_INHERIT } from "./planDetail/cells";
import { usePageMeta } from "../layout/pageMeta";
import { useAuth } from "../auth/store";
// PlanLinkRow 是**手写镜像**（api/plan.ts：生成物没有 executor_id/sort_order，gen:api 禁跑）
// —— F-5 的桩要按 executor_id 筛「指派给我的」，所以夹具的字典用它，不引生成物那个别名。
import type { PlanLinkRow } from "../api/plan";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };
const READONLY_PROJECT = { ...PROJECT, my_role: "READONLY", my_perms: ["*:read", "-system:*"] };

function plan(over: Record<string, unknown> = {}) {
  return { id: "p1", project_id: "p1", name: "结算回归", description: "覆盖结算主链路",
    archived: false, created_by: null, updated_by: null,
    created_at: "2026-11-20T10:30:00+08:00", updated_at: null, ...over };
}

// R-6：模拟真后端「已存的池」——GET /plans/p1? 回这个值、PATCH 池把请求体写回这个值。
// 有了它，「存池 → 重开弹窗 → 预选 = 刚存的值」这条腿才是非恒真的：桩真的把池记下来了，
// 页面 merge 进本地 plan 才能在下一次打开时把它读回来（没 merge 就是旧值，⑳i 会红）。
let poolStore: string | null = null;

/** 关联行夹具。返回类型取**手写镜像** PlanLinkRow（= PlanLinkOut + executor_id/sort_order）：
 *  生成物里没有 executor_id 那列（gen:api 禁跑），而 F-5 的桩要按它筛「指派给我的」。 */
function link(id: string, over: Partial<PlanLinkRow> = {}): PlanLinkRow {
  return { id, project_id: "p1", plan_id: "p1", subject_type: "api_case", subject_id: "c1",
    subject_name: "登录用例", env_id: null, created_by: null, created_at: null,
    updated_at: null, ...over };
}

// 关联页 fixture：lk1 能被 status join 上（passed）；lk2 join 上但 {executed:false,
// executing:true, result:"none"}——正是「跑着≠没跑过」那条谎的形状；lk9 **故意不在
// status.links 里**（status 覆盖全部关联、本页只画一页，跨页是常态）→ 必须画「—」。
const L1 = link("lk1", { subject_id: "c1", subject_name: "登录用例",
  created_at: "2026-11-19T08:00:00+08:00" });
const L2 = link("lk2", { subject_id: "c2", subject_name: "下单用例", env_id: "e1" });
const L9 = link("lk9", { subject_id: "c9", subject_name: "跨页用例" });
const LINKS_TOTAL = 137; // 行数 3 ≠ 总数：total=items.length 在「共 137 条」露馅

// 状态 fixture（判据 2 的引信）：naive 除法 pass=2/3=66.7%、exec=3/3=100%，
// 后端给的是 0.6 / 0.8——页面复算必被 ③ 抓到。
function status(over: Record<string, unknown> = {}) {
  return {
    plan_id: "p1", project_id: "p1", name: "结算回归", archived: false,
    status: "in_progress", total: 3, passed: 2, failed: 1, fake_error: 0,
    // D363：cancelled=4 与其余七个数互不相等（纪律同 planReportDetail.test.tsx 头注释）。
    // 4 > total 3 是口径本身：取消按 run 计、邻格按关联计，不是写错的数。
    cancelled: 4,
    executed: 3, executing: 1, not_executed: 0,
    pass_rate: 0.6, execute_rate: 0.8,
    links: [
      { link_id: "lk1", subject_type: "api_case", subject_id: "c1", subject_name: "登录用例",
        env_id: null, executed: true, executing: false, result: "passed" },
      { link_id: "lk2", subject_type: "api_case", subject_id: "c2", subject_name: "下单用例",
        env_id: "e1", executed: false, executing: true, result: "none" },
    ],
    ...over,
  };
}

// 报告行 = PlanReportListRowOut 形状（**没有 items**——services._report_row 现核）。
const REPORT = { id: "r1", project_id: "p1", plan_id: "p1", name: "结算回归 报告",
  status: "completed", total: 3, passed: 2, failed: 1, fake_error: 0, cancelled: 4,
  executed: 3, executing: 1, not_executed: 0, pass_rate: 0.6, execute_rate: 0.8,
  created_by: null,
  created_at: "2026-11-20T12:00:00+08:00", updated_at: null };

const ENVS = [{ id: "e1", project_id: "p1", name: "测试环境", position: 0, config: null },
  { id: "e2", project_id: "p1", name: "预发环境", position: 1, config: null }];

// D342：计划脑图（作用域树）fixture。模块「结算」挂两条功能用例（login 已 passed、
// order 还没批），一条孤例落 unfiled；用例叶 id = 功能用例本体 id，link_id = 本计划写键。
const PLAN_MINDER = {
  project_id: "p1", plan_id: "p1",
  nodes: [{
    id: "mod1", name: "结算", case_count: 2, children: [],
    cases: [
      { id: "fc1", num: 1001, name: "登录功能用例", priority: "P1", link_id: "lkF",
        module_id: "mod1", result: "pass", executed: true, executed_by: "u1" },
      { id: "fc2", num: 1002, name: "下单功能用例", priority: "P2", link_id: "lkF2",
        module_id: "mod1", result: "none", executed: false },
    ],
  }],
  unfiled_cases: [{ id: "fc9", num: 1009, name: "无模块功能用例", priority: "P3",
    link_id: "lkF9", module_id: null, result: "none", executed: false }],
  total_cases: 3,
};

// D207：计划缺陷清单行（PlanBugOut 形状）。
const BUGS = [
  { id: "bg1", num: 100001, title: "登录接口 500", status: "in_process", priority: "P1",
    handle_user_id: "u1", handle_user_name: "张三", tags: ["登录"],
    created_at: "2026-11-19T09:00:00+08:00", updated_at: "2026-11-20T09:00:00+08:00" },
  { id: "bg2", num: 100002, title: "支付超时", status: "resolved", priority: "P2",
    handle_user_id: null, handle_user_name: null, tags: [], created_at: null, updated_at: null },
];

const API_CASES = [{ id: "c1", project_id: "p1", definition_id: "d1", name: "登录用例",
  priority: "P1", request: null, assertions: [], dataset_id: null, sort: 0,
  status: "normal", effective_request: null }];
const SCENARIOS = [{ id: "s1", project_id: "p1", name: "结算主链路", status: "normal" }];

const calls: { url: string; method: string; body: unknown }[] = [];

/** 后端原话：独特到不可能被硬编码——前端翻译/硬编码必被 toBe 抓。 */
const NOT_FOUND_RAW = "计划不存在（跨项目与不存在同码同文，码 0xd183b6）";
const BACKEND_409_LINK = "该对象已在此计划中";
// G03：services.py 的 _PREVIEW_POOL_NOTE 逐字（多段相邻字面量拼接后的完整句子）。
// 这份常量是**桩素材**（塞进 /report-preview 回包的 pool_note），不是断言。真正的锁在文件末尾
// 那条「pool_note 逐字上屏」腿里：它拿本常量比**渲染出来的文本**，另有一条比**后端源码**——
// 两半缺一半就都是空话（只比渲染 = 与自己写的常量比，恒真；只比源码 = 页面爱怎么改写都看不见）。
// 常量本身漂了会红在后端源码那一半，红在「fixture 已不是后端原话」这句话上。
const POOL_NOTE = "未采集：这一格要回答的是「这批对象各自跑在哪台执行器上」，本仓执行面"
  + "（接口/场景/UI/ADB 的执行进程、压测的后端进程内协程）没有把逐条对象的落点"
  + "记到计划读得到的位置。计划级的资源池绑定本身是生效的：执行时按计划记着的那个池"
  + "校验，并把那一刻的池名盖进报告快照 —— 这里缺的是「精确到每一条对象」那一层，"
  + "不是「池配置没起作用」。";

// ㉓ 总结 PATCH 的桩素材：回包时刻与 REPORT.updated_at:null 不同值；回包 summary 比草稿
// 多一个句号——「画回包」还是「回显草稿」，渲染断言就此分得开。
const PATCHED_AT = "2026-12-09T09:30:00+08:00";
const SUMMARY_FAIL_RAW = "总结保存失败：DB 连接超时（预览页腿，码 0xg03f2）";

interface Opts {
  /** GET /plans/{id} 的状态码覆盖（403/404/503…）。 */
  planStatus?: number;
  /** 首次 GET /plans/{id} 失败、之后成功（transient 重试腿）。 */
  planFailOnce?: boolean;
  /** 首次 GET /status 失败、之后成功（状态卡失败腿）。 */
  statusFailOnce?: boolean;
  /** POST case-links 失败且 message=BACKEND_409_LINK。 */
  linkCreateFail?: boolean;
  /** 计划已归档（归档钮必须缺席）。 */
  archivedPlan?: boolean;
  /** 状态 fixture 的 status 字段覆盖（词表外值腿）。 */
  displayStatus?: string;
  /** /status 响应整块覆盖（空计划 0.0 腿）。 */
  statusOver?: Record<string, unknown>;
  /** D306：选择器里 UI/ADB 用例清单的覆盖（默认空；停用用例那条腿要真行）。 */
  uiCases?: unknown[];
  /** GET /envs 的状态码覆盖（env 取失败腿）。 */
  envsStatus?: number;
  /** 关联侧 total：默认 137（跨页腿）；true → total == items.length（D206 排序把手可见腿）。 */
  linksOnOnePage?: boolean;
  /** D218：关联列表换成一条功能用例（结论历史 Drawer 腿）。 */
  functionalLinks?: boolean;
  /** D398：关联列表换成 N 条、按 current/size 真切片（全选翻页腿）。 */
  manyLinks?: number;
  /** F-5：接口页签换成 N 条并真按 size/current 切片（默认只有 2 条 = 一页，
   *  验不了「换筛选回第 1 页」这件事）。奇偶交替指派：约一半是指派给当前用户（u1）的。 */
  manyCases?: number;
  /** G02：类型页签 /cases **首拉** 503（错误条 + 空态文案分岔 + 原地重试真重发腿）。 */
  casesFail?: boolean;
  /** 缺口①：功能模块树 /functional-modules/tree 503（模块过滤错误条 + 重试腿）。 */
  moduleTreeFail?: boolean;
  /** G03：report-preview 首拉 503（错误条 + 「失败不留谎」清屏腿）。 */
  previewFail?: boolean;
  /** G03：report-preview 响应整块覆盖（report:null / env_ids 非空等腿）。 */
  previewOver?: Record<string, unknown>;
  /** ㉓ 预览里报告 fixture 的 summary 字段。**键在场与否**有意义：不传 = 回包缺键
   *  （契约破裂形状）；传 null = 后端答「没写过」。两种形状画成一样就是折叠。 */
  summary?: string | null;
  /** ㉓ PATCH /plan-reports/r1/summary 的状态码覆盖（保存失败腿）。 */
  summaryFailStatus?: number;
  /** R-6：PATCH /plans/p1（执行配置弹窗存池）的状态码覆盖（保存失败腿）。
   *  池清单本身取失败那一档**不在这里加旋钮** —— 那是弹窗自己的三态，
   *  已由 runConfigModal.test.tsx 第 4 条腿钉过；接线层重复一遍只会多一把尺子。 */
  poolPatchStatus?: number;
  /** R-6-F-1：计划**开局就已绑定**着某个池（写进 poolStore ⇒ GET /plans/p1 回它）。
   *  「清除绑定」那条链需要一个「已绑 + 清单为空」的起点，默认 poolStore=null 造不出来。 */
  poolBound?: string;
  /** R-6-F-1：`enabled_only=true` 那一趟返回空清单。空清单 + 已绑陈旧池 = 空态上那把
   *  「清除资源池绑定」把手唯一的出现条件（runConfigModal.tsx 的 `options.length === 0` 分支）。 */
  poolsEmpty?: boolean;
  /** D1076：GET /plans? 的候选清单覆盖（缺省 = 当前 p1 + 另一个计划 p2）。 */
  planList?: Record<string, unknown>[];
  /** D1076：GET /plans? 503（清单没取到 → 当前计划仍显示、提示只说当前） */
  planListFail?: boolean;
}

// R-6：弹窗池清单 fixture（`enabled_only=true` 那一趟的返回；api/platformOps.ts Pool 镜像）。
const POOLS = [
  { id: "pool-1", project_id: "p1", name: "本地池", kind: "local", description: null,
    capacity: 4, enabled: true, created_by: "u1", created_at: null, updated_at: null },
  { id: "pool-2", project_id: "p1", name: "远端池", kind: "api", description: null,
    capacity: 8, enabled: true, created_by: "u1", created_at: null, updated_at: null },
];
// R-6：PATCH 池配置的回包 updated_at 与 plan() 的 created_at 不同值 —— 「画回包」与
// 「回显草稿」分得开；同时它必须**不带** followed/follower_count（真后端 plan_update
// 不回答关注两问，接线处若整块覆盖就会把星标抹掉，那条由 R-6 ④ 钉）。
const POOL_PATCHED_AT = "2026-12-16T09:30:00+08:00";
// R-6：PATCH 被拒时的后端原话（独特到不可能被硬编码）。
const POOL_PATCH_FAIL_RAW = "资源池不存在或已停用（跨项目同码，码 0xr6pool）";

// D206：执行人下拉的成员名单（GET /projects/p1/members）。
const MEMBERS = [
  { user_id: "u1", account: "zhangsan", name: "张三", role_code: "PROJECT_ADMIN", role_name: "项目管理员" },
  { user_id: "u2", account: "lisi", name: "李四", role_code: "MEMBER", role_name: "成员" },
];

function mockBackend(over: Opts = {}): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  calls.length = 0;
  // R-6-F-1：poolBound 让用例从「已绑着某池」开局（清除绑定那条链的起点）。
  poolStore = over.poolBound ?? null; // 每个用例从零开始「已存的池」：不重置的话前一个用例 PATCH 过的池会串进来
  let planFailed = false;
  let statusFailed = false;
  let casesFailed = false; // casesFail 的「已失败过一次」闩：第二次放行，供原地重试腿验证恢复
  // 返回 handler 给「要改写某一条请求」的腿复用（⑳d2 只接管 PATCH，其余原样转发），
  // 免得那种腿自己抄一份桩 —— 抄一份就等于多一把会和主桩漂移的尺子。
  const handler = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    const resp = (status: number, json: unknown) => ({
      ok: status < 400, status,
      // 深拷同 plans.test.tsx:88-91：桩不许比真 fetch 更好说话——同引用两次 setState
      // 会被 React 按同一性跳过，无限重取回路就永远测不出。
      json: async () => JSON.parse(JSON.stringify(json)) as unknown,
    }) as unknown as Response;
    // D1076：计划切换下拉的清单（GET /plans?project_id=…&current=1&size=200）。
    // 必须独立于 /plans/p1? 那条读：路径不同，用 startsWith("/api/v1/plans?") 区分。
    if (url.startsWith("/api/v1/plans?") && method === "GET") {
      if (over.planListFail) {
        return resp(503, { code: "plan_list_unavailable", message: "计划清单暂不可用", details: {} });
      }
      const items = over.planList ?? [plan(), plan({ id: "p2", name: "另一个计划" })];
      return resp(200, { items, next_cursor: null, total: items.length });
    }
    if (url.startsWith("/api/v1/plans/p1/status")) {
      if (over.statusFailOnce && !statusFailed) {
        statusFailed = true;
        return resp(503, { code: "status_unavailable", message: "状态服务暂不可用", details: {} });
      }
      return resp(200, status({ ...(over.displayStatus ? { status: over.displayStatus } : {}),
        ...(over.statusOver ?? {}) }));
    }
    if (url.startsWith("/api/v1/projects/p1/members") && method === "GET") {
      return resp(200, { items: MEMBERS, next_cursor: null });
    }
    // 缺口①：功能模块树（只读过滤轴的数据源）。root「结算」挂 child「下单」，
    // 与 planMinder 的 mod1 同族但独立一棵（functional_module，不是 plan_module）。
    // moduleTreeFail 让「模块树加载失败」那条腿能验错误条 + 重试。
    if (url.startsWith("/api/v1/functional-modules/tree") && method === "GET") {
      if (over.moduleTreeFail) {
        return resp(503, { code: "module_tree_unavailable", message: "模块服务暂不可用", details: {} });
      }
      return resp(200, {
        tree: [
          { id: "mod-root", name: "结算", parent_id: null, sort: 0, status: "normal",
            children: [
              { id: "mod-child", name: "下单", parent_id: "mod-root", sort: 0, status: "normal",
                children: [] },
            ] },
          { id: "mod-other", name: "履约", parent_id: null, sort: 1, status: "normal",
            children: [] },
        ],
        recycled: [],
      });
    }
    // D206 三条写面必须排在泛化的 /case-links 之前（否则会被 POST→201 分支吞掉）。
    if (url.endsWith("/case-links/assign") && method === "POST") {
      const ids = ((body ?? {}) as { link_ids?: string[] }).link_ids ?? [];
      return resp(200, { updated: ids.length });
    }
    if (url.endsWith("/case-links/sort") && method === "POST") {
      const ids = ((body ?? {}) as { link_ids?: string[] }).link_ids ?? [];
      return resp(200, { updated: ids.length });
    }
    if (url.endsWith("/case-links/batch-delete") && method === "POST") {
      const ids = ((body ?? {}) as { link_ids?: string[] }).link_ids ?? [];
      return resp(200, { updated: ids.length });
    }
    if (url.startsWith("/api/v1/plans/p1/case-links/") && (method === "PATCH" || method === "DELETE")) {
      if (method === "DELETE") return resp(200, { ok: true });
      const id = url.slice("/api/v1/plans/p1/case-links/".length).split("?")[0];
      const base = [L1, L2, L9].find((l) => l.id === id) ?? L1;
      const b = (body ?? {}) as Record<string, unknown>;
      return resp(200, { ...base, env_id: b.clear_env ? null : (b.env_id ?? base.env_id ?? null) });
    }
    if (url.startsWith("/api/v1/plans/p1/case-links")) {
      if (method === "POST") {
        if (over.linkCreateFail) {
          return resp(409, { code: "conflict", message: BACKEND_409_LINK, details: {} });
        }
        const b = (body ?? {}) as Record<string, unknown>;
        return resp(201, { id: "lkNew", project_id: "p1", plan_id: "p1",
          subject_type: b.subject_type ?? "api_case", subject_id: b.subject_id ?? "c1",
          subject_name: "新对象", env_id: (b.env_id as string | undefined) ?? null,
          created_by: null, created_at: null, updated_at: null });
      }
      const qs = new URLSearchParams(url.slice(url.indexOf("?") + 1));
      const cur = Number(qs.get("current") ?? "1");
      const size = Number(qs.get("size") ?? "20");
      const st = qs.get("subject_type");
      if (over.manyLinks) {
        // D398：205 条 = 200 + 5 两页；桩必须按 size/current 真切片
        const all = Array.from({ length: over.manyLinks }, (_, i) =>
          link("lk" + (i + 1), { subject_name: "用例" + (i + 1) }));
        const start = (cur - 1) * size;
        return resp(200, { items: all.slice(start, start + size), next_cursor: null, total: all.length });
      }
      let items = over.functionalLinks
        ? (cur === 1 ? [link("lkF", { subject_type: "functional_case", subject_id: "fc1",
            subject_name: "登录功能用例" })] : [])
        : (cur === 3 ? [link("lkZ", { subject_name: "第三页用例" })] : [L1, L2, L9]);
      // D300：桩也照真后端的样子**按 subject_type 缩分母**——只回空表会让「过滤生效」
      // 与「页面把结果丢了」两种情形在同一屏上分不开。
      if (st) items = items.filter((l) => l.subject_type === st);
      return resp(200, { items, next_cursor: null,
        total: st ? items.length
          : (over.functionalLinks ? items.length : (over.linksOnOnePage ? items.length : LINKS_TOTAL)) });
    }
    if (url.startsWith("/api/v1/plans/p1/bugs")) {
      return resp(200, { items: BUGS, next_cursor: null, total: BUGS.length });
    }
    // D218：结论变更历史（append-only 流水）。12 条历史 → 第 1 页 10 条、第 2 页 2 条，
    // 「共 12 条」与翻页后的 seq 集合一起断「分页真的在服务端切」。
    if (url.includes("/functional-cases/") && url.includes("/history")) {
      const q = new URLSearchParams(url.slice(url.indexOf("?") + 1));
      const cur = Number(q.get("current") ?? "1");
      const size = Number(q.get("size") ?? "10");
      const all = Array.from({ length: 12 }, (_, i) => {
        const seq = 12 - i;
        return { id: "h" + seq, seq, result: seq === 12 ? "pass" : "fail",
          comment: "第 " + seq + " 次改判", executed_by: seq % 2 ? "u1" : "u2",
          created_at: "2026-11-21T10:00:00+08:00" };
      });
      const start = (cur - 1) * size;
      return resp(200, { items: all.slice(start, start + size), next_cursor: null, total: all.length });
    }
    if (url.startsWith("/api/v1/plans/p1/functional-cases?") && method === "GET") {
      return resp(200, { items: [{ link_id: "lkF", result: "pass", updated_at: null }],
        next_cursor: null });
    }
    if (url.startsWith("/api/v1/plan-reports/r1/summary") && method === "PATCH") {
      // ㉓ 桩比真接口严格：哨兵不在场直接 422 形状回包——真后端 summary 缺省是「不碰」，
      // 前端漏发 summary_set 是「200 + 一列没动」的静默谎，这里让它当场露馅。
      if (!body || body.summary_set !== true) {
        return resp(422, { code: "summary_sentinel_missing",
          message: "PATCH 缺 summary_set 哨兵：这一列不会被改（200 也不代表写了）", details: {} });
      }
      if (over.summaryFailStatus) {
        return resp(over.summaryFailStatus, { code: "summary_update_failed",
          message: SUMMARY_FAIL_RAW, details: {} });
      }
      return resp(200, { report_id: "r1", plan_id: "p1",
        summary: body.summary === null ? null : body.summary + "。", updated_at: PATCHED_AT });
    }
    if (url.startsWith("/api/v1/plan-reports/r1") && (method === "PATCH" || method === "DELETE")) {
      if (method === "PATCH") {
        const b = (body ?? {}) as { name?: string };
        return resp(200, { ...REPORT, name: b.name ?? REPORT.name });
      }
      return resp(200, { ok: true });
    }
    if (url.startsWith("/api/v1/plans/p1/reports")) {
      if (method === "POST") {
        return resp(201, { ...REPORT, id: "rNew", items: [] });
      }
      // 报告侧**故意不带 total 键**：⑩ 的另一半——缺 total → 该分页器整块不渲染。
      return resp(200, { items: [REPORT], next_cursor: null });
    }
    if (url.startsWith("/api/v1/plans/p1/archive") && method === "POST") {
      return resp(200, plan(over.archivedPlan ? {} : { archived: true }));
    }
    // D231：关注/取关（写位 :update）。回执两位都是现查结果，页面照抄、不本地 ±1。
    if (url === "/api/v1/plans/p1/follow" && method === "POST") {
      return resp(200, { following: true, follower_count: 3 });
    }
    if (url === "/api/v1/plans/p1/unfollow" && method === "POST") {
      return resp(200, { following: false, follower_count: 2 });
    }
    if (url.startsWith("/api/v1/plans/p1?") && method === "GET") {
      if (over.planStatus) {
        const s = over.planStatus;
        return resp(s, { code: s === 403 ? "insufficient_permission" : "not_found",
          message: s === 403 ? "缺少权限：testplan:plan:read" : NOT_FOUND_RAW,
          details: s === 403 ? { perm: "testplan:plan:read" } : { plan_id: "p1" } });
      }
      if (over.planFailOnce && !planFailed) {
        planFailed = true;
        return resp(503, { code: "plan_unavailable", message: "计划服务暂不可用：DB 连接超时", details: {} });
      }
      // 返回「已存的池」（默认 null）：存池那条腿 PATCH 之后，重开弹窗的预选靠这一条读回来。
      return resp(200, plan({ resource_pool_id: poolStore, ...(over.archivedPlan ? { archived: true } : {}) }));
    }
    if (url.startsWith("/api/v1/envs?") && method === "GET") {
      if (over.envsStatus) {
        return resp(over.envsStatus, { code: "boom", message: "环境清单没取到", details: {} });
      }
      return resp(200, { items: ENVS, next_cursor: null });
    }
    if (url.startsWith("/api/v1/api-cases?") && method === "GET") {
      return resp(200, { items: API_CASES, next_cursor: null });
    }
    if (url.startsWith("/api/v1/scenarios?") && method === "GET") {
      return resp(200, { items: SCENARIOS, next_cursor: null });
    }
    if (url.startsWith("/api/v1/ui-cases?") && method === "GET") {
      return resp(200, { items: over.uiCases ?? [], next_cursor: null });
    }
    if (url.startsWith("/api/v1/adb-cases?") && method === "GET") {
      return resp(200, { items: [], next_cursor: null });
    }
    // D342：计划脑图（作用域树，只读投影）+ 树上批结论（executeFunctional，写键 link_id）。
    if (url.startsWith("/api/v1/plans/p1/functional-minder") && method === "GET") {
      return resp(200, JSON.parse(JSON.stringify(PLAN_MINDER)));
    }
    if (url === "/api/v1/plans/p1/functional-cases/execute" && method === "POST") {
      return resp(200, { ok: true });
    }
    // R-6：执行配置弹窗的池清单（runConfigModal 只按 enabled_only=true 取「可用池」）。
    if (url.startsWith("/api/v1/resource-pools?") && method === "GET") {
      return resp(200, { items: over.poolsEmpty ? [] : POOLS, next_cursor: null });
    }
    // R-6：存池（PATCH /plans/p1，来自弹窗的「保存并执行」）。桩比真后端严格：没有
    // resource_pool_set 哨兵 ⇒ 这一列根本不会被改，真后端是「200 + 一列没动」的静默谎，
    // 这里让它当场 422（㉓ summary 桩同一条尺子）。
    // 回包**故意不带 followed / follower_count**：plan_update 回执是 PlanOut，不回答关注
    // 两问（archive 那条注释点过同一位风险）——接线若整块覆盖 plan，星标会被抹成未关注。
    if (url.startsWith("/api/v1/plans/p1") && method === "PATCH") {
      if (over.poolPatchStatus) {
        return resp(over.poolPatchStatus, { code: "pool_unavailable",
          message: POOL_PATCH_FAIL_RAW, details: {} });
      }
      const b = (body ?? {}) as Record<string, unknown>;
      if (b.resource_pool_set !== true) {
        return resp(422, { code: "resource_pool_sentinel_missing",
          message: "PATCH 缺 resource_pool_set 哨兵：这一列不会被改（200 也不代表写了）", details: {} });
      }
      // 把请求体写进「已存的池」：真后端 plan_update 就是这么存的，⑳i 的重开预选靠它读回来。
      poolStore = (b.resource_pool_id as string | null | undefined) ?? null;
      return resp(200, plan({ resource_pool_id: poolStore, updated_at: POOL_PATCHED_AT }));
    }
    // D225：执行计划逐条回执（一条投出去 + 两条如实跳过，跳过原因必须是后端给的人话）。
    if (url === "/api/v1/plans/p1/execute" && method === "POST") {
      return resp(200, {
        plan_id: "p1", submitted: 1, skipped: 2, items: [
          { link_id: "lk1", subject_type: "scenario", subject_id: "s1",
            subject_name: "结算主链路", run_id: "run-d225", reason: null },
          { link_id: "lk2", subject_type: "api_case", subject_id: "c2",
            subject_name: "下单用例", run_id: null,
            reason: "接口用例尚无独立执行引擎（目前只能经场景执行）" },
          { link_id: "lk9", subject_type: "functional_case", subject_id: "fc1",
            subject_name: "登录功能用例", run_id: null,
            reason: "功能用例是人工执行，请在关联行点「记录结论」" },
        ],
      });
    }
    // G02（Phase 1.1）：类型页签数据面（plan_cases_by_type）。桩与真后端同一纪律：
    // type 决定查询分流（映射外的 type → 422，不是静默空表）；keyword 是 subject_name
    // 快照上的服务端 LIKE；total 是过滤后的真分母（不是 items.length）。
    // F-5：mine_only 同一条尺子——谓词先落、再数、再切片，所以 total 与 items 一起缩。
    // 身份按「当前用户 = u1」（beforeEach 里 useAuth 的那个人）：桩只认 mine_only 这个
    // flag，不认 query 里的 user_id（真后端也没有那个入参，认了就等于能查别人的待办）。
    if (url.startsWith("/api/v1/plans/p1/cases?") && method === "GET") {
      if (over.casesFail && !casesFailed) {
        casesFailed = true;
        return resp(503, { code: "cases_unavailable", message: "类型服务暂不可用：分片超时", details: {} });
      }
      // executor_id 只在 PlanLinkRow（手写镜像）上有，生成物 PlanLinkOut 里没有那列 ——
      // 所以夹具走 PlanLinkRow，不给 schema.d.ts 加东西（gen:api 禁跑）。
      // manyCases：接口页签换成 N 条并按 current/size 真切片（默认 2 条只够一页，
      // 那验不出「换了筛选必须回第 1 页」——停在第 2 页落在无关切片上是另一句谎）。
      // 奇偶交替指派 ⇒ 一半是我的、一半不是，所以 mine_only 筛完仍跨多页。
      const many: PlanLinkRow[] = Array.from({ length: over.manyCases ?? 0 }, (_, i) =>
        link("lkM" + (i + 1), { subject_id: "cm" + (i + 1),
          subject_name: "大批量接口用例" + (i + 1),
          executor_id: i % 2 === 0 ? "u1" : "u2" }));
      const byType: Record<string, PlanLinkRow[]> = {
        // 缺口①：功能页签三条用例分挂三个模块（root/child/other），验模块子树过滤。
        // 关联行不带 module_id（plan_case_link 没这列），模块归属在桩里按 subject_id 记。
        functional: [
          link("lkF", { subject_type: "functional_case", subject_id: "fc1",
            subject_name: "登录功能用例" }),
          link("lkF2", { subject_type: "functional_case", subject_id: "fc2",
            subject_name: "下单功能用例" }),
          link("lkF3", { subject_type: "functional_case", subject_id: "fc3",
            subject_name: "履约功能用例" }),
        ],
        api: over.manyCases ? many
          : [link("lkA1", { subject_id: "c1", subject_name: "接口用例A", executor_id: "u1" }),
            link("lkA2", { subject_id: "c2", subject_name: "接口用例B", env_id: "e1",
              executor_id: "u2" })],
        api_scenario: [link("lkS1", { subject_type: "scenario", subject_id: "s1",
          subject_name: "结算主链路" })],
        ui: [], performance: [],
      };
      // 缺口①：功能用例的模块归属（桩侧的「用例本体 module_id」）。fc1 挂 root、
      // fc2 挂 child（root 的子）、fc3 挂 other。子树过滤 = root 含 fc1+fc2、child 只含 fc2。
      const fcModule: Record<string, string> = { fc1: "mod-root", fc2: "mod-child",
        fc3: "mod-other" };
      const q = new URLSearchParams(url.slice(url.indexOf("?") + 1));
      const t = q.get("type") ?? "";
      if (!(t in byType)) {
        return resp(422, { code: "invalid_type", message: "type 不在页签词表内", details: {} });
      }
      let items: PlanLinkRow[] = byType[t];
      const kw = q.get("keyword");
      if (kw) items = items.filter((l) => l.subject_name.includes(kw));
      // "true"/"True" 都算开（前端 qs() 发 String(true)="true"，Pydantic 两种拼法都认）。
      const mine = (q.get("mine_only") ?? "").toLowerCase() === "true";
      if (mine) items = items.filter((l) => l.executor_id === "u1");
      // 缺口①：module_id 子树过滤——**只对 functional 生效**（其余类型后端忽略，桩同款）。
      // 子树 = 选中模块 + 其所有后代（mod-root 含 mod-child）。与后端 _functional_subtree_ids 同尺。
      const moduleId = q.get("module_id");
      if (moduleId && t === "functional") {
        const subtree = new Set<string>([moduleId]);
        if (moduleId === "mod-root") subtree.add("mod-child"); // root 的子树含 child
        items = items.filter((l) => subtree.has(fcModule[l.subject_id] ?? ""));
      }
      const cur = Number(q.get("current") ?? "1");
      const size = Number(q.get("size") ?? "50");
      const start = (cur - 1) * size;
      return resp(200, { items: items.slice(start, start + size), next_cursor: null, total: items.length });
    }
    // G03（Phase 1.2）：报告预览。数字照③的纪律造——functional_case 桶 passed:1/total:4
    // 而 pass_rate:0.75，页面上任何 naive 除法（25%）必被钉死率的断言抓红。
    if (url.startsWith("/api/v1/plans/p1/report-preview") && method === "GET") {
      if (over.previewFail) {
        return resp(503, { code: "preview_unavailable", message: "预览服务暂不可用：聚合超时", details: {} });
      }
      const stat = (subject_type: string, x: Record<string, number>) => ({
        subject_type, total: 0, passed: 0, failed: 0, fake_error: 0,
        executed: 0, executing: 0, not_executed: 0, pass_rate: 0.0, execute_rate: 0.0, ...x,
      });
      // ㉓ summary 的「键在场与否」两件事：over 没给 → 报告行缺键；给了（哪怕 null）→ 键在场。
      // previewOver.report 整体覆盖时以其为准（既有 report:null 等腿不动）。
      const po = over.previewOver ?? {};
      const reportRow = "report" in po ? po.report
        : ("summary" in over ? { ...REPORT, summary: over.summary } : REPORT);
      return resp(200, {
        plan_id: "p1", project_id: "p1", report: reportRow,
        types: [
          stat("functional_case", { total: 4, passed: 1, failed: 1, executed: 2,
            not_executed: 2, pass_rate: 0.75, execute_rate: 0.5 }),
          stat("api_case", { total: 3, passed: 2, failed: 1, executed: 3,
            pass_rate: 0.8, execute_rate: 0.9 }),
          stat("scenario", { total: 2, passed: 2, executed: 2 }),
          stat("ui_case", {}), // 空桶：两率 0.0 不是 1.0（后端 PlanPreviewTypeStat 口径）
          stat("adb_case", { total: 1, failed: 1, executed: 1, execute_rate: 1.0 }),
          stat("perf_case", { total: 1, passed: 1, executed: 1, pass_rate: 1.0, execute_rate: 1.0 }),
        ],
        bug_count: 5, blocked: 2, skipped: 1,
        // 空 env_ids = 「全部沿用对象默认」；非空腿走 over.previewOver。
        env_ids: [] as string[], pool_state: "not_collected", pool_note: POOL_NOTE,
        ...(over.previewOver ?? {}),
      });
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  };
  global.fetch = vi.fn(handler) as unknown as typeof fetch;
  return handler;
}

// vitest 无 globals ⇒ RTL 自动 cleanup 不注册：两头各清一次（plans.test.tsx:129-137 同款）。
afterEach(cleanup);
beforeEach(() => {
  cleanup();
  // RowActions 的 ⋯ 菜单挂在 body 上、antd 不销毁展开过的浮层：上一用例开过的菜单会带着
  // plan-report-remove-r1 混进下一用例的「不在 DOM」断言（uiCases.test.tsx 同款对策）。
  document.querySelectorAll(".ant-dropdown").forEach((n) => n.remove());
  // D1076：antd Select 的候选浮层也挂在 body 上，展开过的会带着旧选项混进下一用例。
  document.querySelectorAll(".ant-select-dropdown").forEach((n) => n.remove());
  localStorage.clear();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

function renderPage(entry = "/plans/p1"): void {
  // /plans 探针路由：⑰ 的返回导航与 ⑨「点了真去报告详情」都要能断「点了落在哪」。
  // 6c：/plan-reports/:id 探针是 ⑨ 翻面的另一半——断的是导航目标，不是页面本体（那由
  // planReportDetail.test.tsx 自己钉）。
  render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/plans/:id" element={<PlanDetailPage />} />
        <Route path="/plans" element={<div data-testid="list-probe">列表探针</div>} />
        <Route path="/plan-reports/:id" element={<div data-testid="report-probe">报告探针</div>} />
        <Route path="/defects/:id" element={<div data-testid="defect-probe">缺陷探针</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

const gets = (frag: string) => calls.filter((c) => c.method === "GET" && c.url.includes(frag));

/** 渲染 + 等首屏扇出落地 + D127 绊线：300ms 观察窗后**每个端点恰好一条**（⑪）。 */
async function renderSettled(): Promise<void> {
  renderPage();
  await waitFor(() => expect(screen.getByTestId("plan-link-row-lk1")).not.toBeNull());
  await waitFor(() => expect(screen.getByTestId("plan-report-row-r1")).not.toBeNull());
  await new Promise((r) => setTimeout(r, 300));
  expect(gets("/plans/p1?")).toHaveLength(1);
  expect(gets("/plans/p1/status")).toHaveLength(1);
  expect(gets("/plans/p1/case-links")).toHaveLength(1);
  expect(gets("/plans/p1/bugs")).toHaveLength(1);
  expect(gets("/plans/p1/reports")).toHaveLength(1);
  expect(gets("/envs?")).toHaveLength(1);
}

/** AntD 在两汉字按钮里插空格、页码必须走类选择器（plans.test.tsx 同款）。
 *  D207 之后页面上同时有「关联用例」与「计划缺陷」两个分页器：
 *  这里只取关联用例卡片里的那个（报告侧仍缺 total，不参与）。 */
function pager(): HTMLElement {
  return within(screen.getByTestId("plan-detail-links")).getByTestId("list-pager");
}
function clickPage(n: number): void {
  fireEvent.click(pager().querySelector(`.ant-pagination-item-${n} a`) as Element);
}
/** 元素文本（同 runConfigModal.test.tsx 的 textOf：别用 toHaveTextContent，本仓没装那套匹配器）。 */
const textOf = (testId: string): string =>
  screen.getByTestId(testId).textContent ?? "";
function openSelectByTestId(testid: string): void {
  const trigger = screen.getByTestId(testid).querySelector(".ant-select-selector") as HTMLElement;
  fireEvent.mouseDown(trigger);
}
async function clickOption(text: string): Promise<void> {
  const opt = await screen.findByText(text, {
    selector: ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content",
  });
  fireEvent.click(opt);
}

/**
 * 行操作合并为「主操作 + ⋯」（2026-12-03 交互规范 §3）：次要动作在菜单里，要先展开才在场。
 * 按行 id 定位那颗 ⋯（关联表 plan-link-、报告表 plan-report- 两套壳），expectId 当
 * 「菜单真的展开了」的同步点。只有一个把手的行不给 ⋯（§3.1 不合并单动作）→ 直接抛错。
 */
async function openPlanRowMenu(rowId: string, expectId: string): Promise<void> {
  const row = 'tr[data-row-key="' + rowId + '"]';
  await waitFor(() => expect(document.querySelector(row)).not.toBeNull());
  const more = document.querySelector(row + ' [data-testid="plan-link-row-actions-more"],'
    + row + ' [data-testid="plan-report-row-actions-more"]') as HTMLElement | null;
  if (!more) throw new Error("这一行没有 ⋯ 菜单（单把手行不合并，见 linksTab/reportsTab 的 ops 列）");
  fireEvent.click(more);
  await waitFor(() => expect(screen.getByTestId(expectId)).toBeTruthy());
}

/** G02：类型页签的行菜单（plan-case-row-actions 壳）。openPlanRowMenu 只认
 *  plan-link-/plan-report- 两套壳，页签是第三套——单独一颗 ⋯ 的定位器。 */
async function openCaseRowMenu(rowId: string, expectId: string): Promise<void> {
  const row = 'tr[data-row-key="' + rowId + '"]';
  await waitFor(() => expect(document.querySelector(row)).not.toBeNull());
  const sel = row + ' [data-testid="plan-case-row-actions-more"]';
  const more = document.querySelector(sel) as HTMLElement | null;
  if (!more) throw new Error("类型页签这一行没有 ⋯ 菜单");
  fireEvent.click(more);
  await waitFor(() => expect(screen.getByTestId(expectId)).toBeTruthy());
}

// ── ㉑ 词表门：后端 PLAN_CASE_TYPE_TABS == 前端 PLAN_TYPE_TABS（配对 + 键序）───────
// 手法同 planReportRow.contract.test.ts：从两边源码现抠，读不到/抠不出就抛——
// 静默跳过的契约测试等于没有契约。光 import 对不上键序（数组序是产品承诺的页签排班），
// 所以前端这份也要按源码字面量抠，不是拿运行时对象比对象。
const HERE = dirname(fileURLToPath(import.meta.url));
function readSrc(p: string, what: string): string {
  try {
    return readFileSync(p, "utf8");
  } catch {
    throw new Error(`读不到${what}：${p}（契约测试不能跳过）`);
  }
}
const pyTabsSrc = readSrc(join(HERE, "../../../backend/app/modules/testplan/schemas.py"), "后端 testplan/schemas.py");
const pyBlock = pyTabsSrc.match(/PLAN_CASE_TYPE_TABS:\s*dict\[str,\s*str\]\s*=\s*\{([\s\S]*?)\}/);
if (!pyBlock) throw new Error("后端 schemas.py 里抠不出 PLAN_CASE_TYPE_TABS——改名/挪走这条要跟进");
const BE_PAIRS = [...pyBlock[1].matchAll(/"(\w+)"\s*:\s*"(\w+)"/g)].map((m) => [m[1], m[2]]);
if (BE_PAIRS.length !== 5) throw new Error(`后端词表只抠到 ${BE_PAIRS.length} 对，解析器失效了`);
const feTabsSrc = readSrc(join(HERE, "planDetail/caseTabs.tsx"), "前端 planDetail/caseTabs.tsx");
const feBlock = feTabsSrc.match(/export const PLAN_TYPE_TABS = \[([\s\S]*?)\n\] as const/);
if (!feBlock) throw new Error("caseTabs.tsx 抠不出 PLAN_TYPE_TABS 字面量——改名/挪走这条要跟进");
const FE_PAIRS = [...feBlock[1].matchAll(/type:\s*"(\w+)",\s*subjectType:\s*"(\w+)"/g)].map((m) => [m[1], m[2]]);
if (FE_PAIRS.length !== 5) throw new Error(`前端词表只抠到 ${FE_PAIRS.length} 对，解析器失效了`);

describe("㉑ 词表门：PLAN_TYPE_TABS 是后端 PLAN_CASE_TYPE_TABS 的镜像（源码抠取，不比对记忆）", () => {
  it("配对与键序逐字相同；adb_case 不在词表（无 MS 页签，看处是关联页签的分段器）", () => {
    expect(FE_PAIRS, "配对或顺序漂了：后端 " + JSON.stringify(BE_PAIRS)
      + " 前端 " + JSON.stringify(FE_PAIRS)).toEqual(BE_PAIRS);
    expect(BE_PAIRS.map((p) => p[1]), "后端词表混进 adb_case？类型页签的产品承诺变了").not.toContain("adb_case");
    // 运行时镜像（渲染页签用的就是这份）与源码抠取一致：手改字面量之外的路径没有第二真相。
    expect(PLAN_TYPE_TABS.map((t) => [t.type, t.subjectType])).toEqual(BE_PAIRS);
  });
});

describe("权限门（无 read 零请求；写钮缺位不渲染）", () => {
  it("① 无 testplan:plan:read：闸门句在场，且**一条请求都不发**（含子列表与 envs）", async () => {
    useAuth.setState({ project: { ...PROJECT, my_role: "MEMBER", my_perms: ["notify:channel:read"] } });
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-detail-no-read")).not.toBeNull());
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId("plan-detail-status-card")).toBeNull();
    expect(calls).toHaveLength(0); // 门在 effect：连 GET 都没发过，不是发了不画
  });

  it("①b 有 plan:read 缺 link:read/report:read：两节各明说不演空表、各零请求；计划/状态照常", async () => {
    useAuth.setState({ project: { ...PROJECT, my_role: "MEMBER",
      my_perms: ["testplan:plan:read", "-system:*"] } });
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-detail-status-card")).not.toBeNull());
    expect(screen.getByTestId("plan-detail-links-noread")).not.toBeNull();
    expect(screen.getByTestId("plan-detail-reports-noread")).not.toBeNull();
    expect(screen.queryByTestId("plan-detail-links")).toBeNull();
    expect(screen.queryByTestId("plan-detail-bugs")).toBeNull();
    expect(screen.queryByTestId("plan-detail-reports")).toBeNull();
    await new Promise((r) => setTimeout(r, 50));
    expect(gets("/case-links")).toHaveLength(0); // ⑫ 缺席断言的正对照在下面的请求计数里
    expect(gets("/bugs")).toHaveLength(0);
    expect(gets("/reports")).toHaveLength(0);
    expect(gets("/plans/p1?")).toHaveLength(1); // 正对照：不是整页都没请求
    expect(gets("/plans/p1/status")).toHaveLength(1);
  });

  it("⑦ READONLY：加关联/生成报告/归档/摘除/env 下拉都不在 DOM；表格与刷新在（缺席≠没渲染）", async () => {
    useAuth.setState({ project: READONLY_PROJECT });
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-link-row-lk1")).not.toBeNull());
    expect(screen.queryByTestId("plan-link-create")).toBeNull();
    expect(screen.queryByTestId("plan-report-generate")).toBeNull();
    expect(screen.queryByTestId("plan-detail-archive")).toBeNull();
    expect(screen.queryByTestId("plan-detail-execute")).toBeNull();
    expect(screen.queryByTestId("plan-link-remove-lk1")).toBeNull();
    expect(screen.queryByTestId("plan-link-env-edit-lk1")).toBeNull();
    expect(screen.queryByTestId("plan-link-env-edit-lk2")).toBeNull();
    // 正对照：行、结论单元格、返回/刷新都在——写钮的缺席不是整个区域没渲染
    expect(screen.getByTestId("plan-link-result-lk1")).not.toBeNull();
    expect(screen.getByTestId("plan-detail-reload")).not.toBeNull();
    expect(screen.getByTestId("plan-detail-back")).not.toBeNull();
  });

  it("⑦ 归档额外要求 :manage：MEMBER（有读写无 manage）没有归档钮；持 * 且未归档才有", async () => {
    useAuth.setState({ project: { ...PROJECT, my_role: "MEMBER",
      my_perms: ["testplan:plan:read", "testplan:plan:update", "testplan:link:read", "-system:*"] } });
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-detail-status-card")).not.toBeNull());
    expect(screen.queryByTestId("plan-detail-archive")).toBeNull();
    expect(screen.getByTestId("plan-detail-reload")).not.toBeNull(); // 正对照：页没挂在半路
  });

  it("⑦ 已归档计划没有归档把手（终态不摆假门；删除本刀不在详情页提供）", async () => {
    mockBackend({ archivedPlan: true });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-detail-archived-tag")).not.toBeNull());
    expect(screen.queryByTestId("plan-detail-archive")).toBeNull();
    expect(screen.getByTestId("plan-detail-reload")).not.toBeNull(); // 正对照
  });
});

describe("失败三态（403 权限页 / 404 原话不重试 / transient 可重试）", () => {
  it("② 404：后端原话逐字上屏，页面不崩、没有重试钮（不存在不是暂时）", async () => {
    mockBackend({ planStatus: 404 });
    renderPage();
    const alert = await screen.findByTestId("plan-detail-not-found");
    expect(screen.getByTestId("plan-detail-not-found-text").textContent).toBe(NOT_FOUND_RAW); // toBe：翻译必红
    expect(alert.querySelector(".ant-alert-close-icon")).toBeNull(); // × = 消证按钮，不许有
    expect(screen.queryByTestId("plan-detail-retry")).toBeNull();
    expect(screen.queryByTestId("plan-detail-status-card")).toBeNull();
  });

  it("② 403：撞后端门禁走 PermEmpty（位名只认后端原话）", async () => {
    mockBackend({ planStatus: 403 });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("perm-empty")).not.toBeNull());
    expect(screen.getByTestId("perm-empty-desc").textContent).toContain("testplan:plan:read");
    expect(screen.queryByTestId("plan-detail-status-card")).toBeNull();
  });

  it("② transient 503：非 closable 错误条 + 原话；点重试真重发并落地", async () => {
    mockBackend({ planFailOnce: true });
    renderPage();
    const alert = await screen.findByTestId("plan-detail-load-error");
    expect(alert.textContent).toContain("计划服务暂不可用：DB 连接超时");
    expect(alert.querySelector(".ant-alert-close-icon")).toBeNull();
    fireEvent.click(screen.getByTestId("plan-detail-retry"));
    await waitFor(() => expect(screen.getByTestId("plan-detail-status-card")).not.toBeNull());
    expect(gets("/plans/p1?")).toHaveLength(2); // 正对照：重试真发了第二条，不是白渲染
  });

  it("② 状态单独挂：计划卡照画（名字/时间在），但**不画态**、两个率缺席", async () => {
    mockBackend({ statusFailOnce: true });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-detail-status-error")).not.toBeNull());
    expect(screen.getByTestId("plan-detail-created").textContent).toBe("2026-11-20 10:30:00");
    expect(screen.queryByTestId("plan-detail-display-status")).toBeNull(); // 态只有 /status 答过
    expect(screen.queryByTestId("plan-detail-pass-rate")).toBeNull(); // 没结论就整块不画，不演 0%
    expect(screen.getByTestId("plan-detail-status-error").textContent).toContain("状态服务暂不可用");
  });
});

describe("数字直读 /status（判据 2/3：无第二算式）", () => {
  it("③ 两个率逐字 == fixture：naive pass=66.7%/exec=100% 的复算必红；环跟率走", async () => {
    mockBackend();
    await renderSettled();
    const pr = screen.getByTestId("plan-detail-pass-rate");
    expect(pr.getAttribute("data-rate")).toBe("0.6"); // 后端原值，不是 2/3
    expect(pr.textContent).toBe("60%"); // naive 除法给 67% —— 这里必红
    const er = screen.getByTestId("plan-detail-execute-rate");
    expect(er.getAttribute("data-rate")).toBe("0.8");
    expect(er.textContent).toBe("80%"); // naive executed/total 给 100% —— 这里必红
    // 「环跟率走」必须钉在**环自己画的那个数**上。先前钉的是外壳 data-percent——外壳当时
    // 是页面第三处 `Math.round(pass_rate*100)`，把 `<PassRing rate=...>` 换成
    // `passed/total` 时外壳照样跟着变，变异 V1 实测 SURVIVED（改坏了还全绿）。
    // 外壳已改成只挂原值 data-rate，环（PassRing 内的 report-pass-rate）是唯一算式。
    const ring = within(screen.getByTestId("plan-detail-pass-ring"))
      .getByTestId("report-pass-rate");
    expect(ring.getAttribute("data-percent")).toBe("60"); // naive 除法给 67
    expect(ring.textContent).toBe("60%");
    expect(screen.getByTestId("plan-detail-pass-ring").getAttribute("data-rate")).toBe("0.6");
    // 计数也只从 /status 来（fixture: total 3 / executed 3 / executing 1 / passed 2 / failed 1）
    const card = screen.getByTestId("plan-detail-status-card").textContent ?? "";
    expect(card).toContain("60%");
    expect(card).toContain("80%");
    // D325：误报一格直读 /status 的 fake_error（fixture 是 0，正对照见下面那条覆盖 2 的用例）。
    expect(screen.getByTestId("plan-detail-fake-error").textContent).toBe("0");
  });

  it("D325 误报计数：直读 /status 的 fake_error，不并进通过也不并进未通过", async () => {
    // 后端口径：executed = passed + failed + fake_error ⇒ 误报既不计通过也不计失败。
    // 这组数是 naive 拼不出的：若页面把误报并进 failed，通过率仍是 20%，只有「误报那一格
    // 画的是后端原值 2」这一句能被钉住；两个率继续断在 fixture 原值上，防的是
    // 「顺手在 TS 里补一份 passed/(total) 或 executed-failed-fe」的第二算式形状。
    mockBackend({ statusOver: { fake_error: 2, passed: 1, executed: 4, total: 5,
      not_executed: 1, pass_rate: 0.2, execute_rate: 0.8 } });
    await renderSettled();
    expect(screen.getByTestId("plan-detail-fake-error").textContent).toBe("2");
    expect(screen.getByTestId("plan-detail-pass-rate").getAttribute("data-rate")).toBe("0.2");
    expect(screen.getByTestId("plan-detail-execute-rate").getAttribute("data-rate")).toBe("0.8");
  });

  it("D363 取消计数：画 cancelled 原值，不并进已执行也不并进未执行", async () => {
    // 后端口径：total = passed + failed + fake_error + not_executed（cancelled 不在里面），
    // executed 也不含 cancelled ⇒ 这一格既不是差额也不是子集。这组数是 naive 拼不出的：
    // total5 而 cancelled7 只有「按 run 计 + 独立一格」才可能出现。
    // 邻格没有 testid（已执行/未执行直接画裸数），所以「没被借走」由两率代证：
    // execute_rate 若被 cancelled 抬动就不是 0.6（页面本来就禁做除法）。
    mockBackend({ statusOver: { cancelled: 7, total: 5, passed: 1, failed: 0, fake_error: 0,
      executed: 3, executing: 0, not_executed: 2, pass_rate: 0.2, execute_rate: 0.6 } });
    await renderSettled();
    expect(screen.getByTestId("plan-detail-cancelled").textContent).toBe("7");
    expect(screen.getByTestId("plan-detail-execute-rate").getAttribute("data-rate")).toBe("0.6");
    expect(screen.getByTestId("plan-detail-pass-rate").getAttribute("data-rate")).toBe("0.2");
  });

  it("③b 空计划：0.0 照画 0%（空真不是结论），环也归 0；join 全空则行画「—」不编「通过」", async () => {
    mockBackend({ statusOver: { status: "not_started", total: 0, passed: 0, failed: 0,
      cancelled: 0, executed: 0, executing: 0, not_executed: 0, pass_rate: 0,
      execute_rate: 0, links: [] } });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-detail-pass-rate")).not.toBeNull());
    expect(screen.getByTestId("plan-detail-pass-rate").textContent).toBe("0%"); // 不是 100% 也不是「-」
    expect(screen.getByTestId("plan-detail-execute-rate").textContent).toBe("0%");
    expect(within(screen.getByTestId("plan-detail-pass-ring"))
      .getByTestId("report-pass-rate").getAttribute("data-percent")).toBe("0");
    expect(screen.getByTestId("plan-detail-display-status").textContent).toBe("未开始");
    // 正对照：links 清空后每行都 join 不上 → 全「—」（unknown），没有任何一行被画成「通过」
    expect(screen.getByTestId("plan-link-result-lk1").getAttribute("data-result")).toBe("unknown");
    expect(screen.queryByTestId("plan-link-executing")).toBeNull();
  });

  it("④ straddle join：lk9 不在 status.links → 「—」（data-result=unknown），join 上的照常", async () => {
    mockBackend();
    await renderSettled();
    const unknown = screen.getByTestId("plan-link-result-lk9");
    expect(unknown.textContent).toBe("—");
    expect(unknown.getAttribute("data-result")).toBe("unknown"); // 不是 none——没答过≠答了没跑
    expect(screen.getByTestId("plan-link-result-lk1").getAttribute("data-result")).toBe("passed"); // 正对照
    expect(screen.getByTestId("plan-link-result-lk1").textContent).toContain("通过");
  });

  it("⑤ {executed:false, executing:true} → 执行中，且**不是**未执行（_link_result 回的是 none）", async () => {
    mockBackend();
    await renderSettled();
    const cell = screen.getByTestId("plan-link-result-lk2");
    expect(cell.getAttribute("data-result")).toBe("none"); // 后端原值在场……
    expect(cell.getAttribute("data-executing")).toBe("true"); // ……executing 必须先过一遍
    expect(cell.textContent).toContain("执行中");
    expect(cell.textContent).not.toContain("未执行"); // 正在跑被贴「未执行」= 本页最贵的谎
    // 正对照：全页只有 lk2 一处「执行中」徽标，lk1（executing:false）没有被顺带画上
    expect(screen.getAllByTestId("plan-link-executing")).toHaveLength(1);
  });

  it("⑥ 词表外 status 渲染原文（R112：不回落友好标签）", async () => {
    mockBackend({ displayStatus: "awaiting_approval" });
    renderPage();
    await waitFor(() => expect(
      screen.getByTestId("plan-detail-display-status").textContent).toBe("awaiting_approval"));
  });

  it("⑥b 词表外 **result** 也渲染原文（结论侧的 R112，与 ⑥ 同一把锁）", async () => {
    // 这条是**我自己跑变异补的**，不是照着用例清单写的：⑥ 只钉了 status 那一侧的兜底，
    // `LinkResultCell` 里 `LINK_RESULTS[st.result] ?? {label: st.result}` 那份**没人钉过**——
    // 把它改成 `?? LINK_RESULTS.none`（没见过的结论一律画「未执行」），31 例照全绿
    // （变异 V5b 实测 SURVIVED，见 `.tmp/d183s6/6b-mut-V5b.log`）。
    // 撒谎的形状很具体：一个还在跑、后端没判过的行被说成「未执行」，和 ⑤ 是同一类谎。
    mockBackend({ statusOver: { links: [
      { link_id: "lk1", subject_type: "api_case", subject_id: "c1", subject_name: "登录用例",
        env_id: null, executed: true, executing: false, result: "awaiting_review" },
      { link_id: "lk2", subject_type: "api_case", subject_id: "c2", subject_name: "下单用例",
        env_id: "e1", executed: false, executing: true, result: "none" },
    ] } });
    renderPage();
    await waitFor(() => expect(
      screen.getByTestId("plan-link-result-lk1").textContent).toContain("awaiting_review"));
    const cell = screen.getByTestId("plan-link-result-lk1");
    expect(cell.textContent).not.toContain("未执行"); // 绝不回落成认识的话
    expect(cell.getAttribute("data-result")).toBe("awaiting_review");
    // 正对照：同屏**词表内**那行照常走自己的分支（lk2 = none + executing → 只画「执行中」），
    // 证明兜底改动没有把整列拖成原文；这行同时是 ⑤ 的地盘，两条各钉各的。
    const ok = screen.getByTestId("plan-link-result-lk2");
    expect(ok.textContent).toContain("执行中");
    expect(ok.textContent).not.toContain("未执行");
  });
});

describe("线上 body 逐字段（断 JSON 本体，不钉「发过请求」）", () => {
  it("⑧ 加关联：POST body 恰好 {project_id,subject_type,subject_id,env_id}，不夹带 plan_id；成功后重拉列表与状态", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-link-create")).not.toBeNull());
    fireEvent.click(screen.getByTestId("plan-link-create"));
    await screen.findByTestId("plan-picker-type");
    // 默认 api_case：等 api-cases 清单落地后点选 c1（正对照在下一条的搜索筛选里）
    await waitFor(() => expect(screen.getByTestId("plan-picker-row-c1")).not.toBeNull());
    fireEvent.click(screen.getByTestId("plan-picker-row-c1"));
    openSelectByTestId("plan-picker-env");
    await clickOption("预发环境");
    fireEvent.click(screen.getByTestId("plan-picker-submit"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST"
      && c.url.startsWith("/api/v1/plans/p1/case-links"))).toBe(true));
    const c = calls.find((x) => x.method === "POST" && x.url.startsWith("/api/v1/plans/p1/case-links"))!;
    expect(c.body).toEqual({ project_id: "p1", subject_type: "api_case",
      subject_id: "c1", env_id: "e2" }); // 恰四键；plan_id 在路径不在 body，混进来必红
    await waitFor(() => expect(gets("/case-links").length).toBeGreaterThan(1));
    await waitFor(() => expect(gets("/plans/p1/status").length).toBeGreaterThan(1)); // 分母变了
  });

  it("⑧ 后端 409 原话逐字回显在选择器里，弹窗不关可改可重试", async () => {
    mockBackend({ linkCreateFail: true });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-link-create")).not.toBeNull());
    fireEvent.click(screen.getByTestId("plan-link-create"));
    await screen.findByTestId("plan-picker-id");
    fireEvent.change(screen.getByTestId("plan-picker-id"), { target: { value: "c9" } });
    fireEvent.click(screen.getByTestId("plan-picker-submit"));
    await waitFor(() => expect(screen.getByTestId("plan-picker-save-error")).not.toBeNull());
    expect(screen.getByTestId("plan-picker-save-error-text").textContent).toBe(BACKEND_409_LINK);
    expect(screen.getByTestId("plan-picker-id")).not.toBeNull(); // 失败不关窗
  });

  it("⑧ env 改绑 PATCH 只带 env_id；清空 PATCH 只带 clear_env——两个键永不同时在场", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-link-env-edit-lk1")).not.toBeNull());
    // 改绑：lk1 当前未覆盖 → 选「预发环境」
    openSelectByTestId("plan-link-env-edit-lk1");
    await clickOption("预发环境");
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    const p = calls.find((c) => c.method === "PATCH")!;
    expect(p.url).toContain("/plans/p1/case-links/lk1");
    expect(p.body).toEqual({ project_id: "p1", env_id: "e2" }); // 恰两键
    // 清空：lk2 当前覆盖 e1 → 点下拉的 clear
    fireEvent.mouseDown(screen.getByTestId("plan-link-env-edit-lk2")
      .querySelector(".ant-select-clear") as Element);
    await waitFor(() => expect(calls.filter((c) => c.method === "PATCH").length).toBe(2));
    const pc = calls.filter((c) => c.method === "PATCH")[1];
    expect(pc.url).toContain("/plans/p1/case-links/lk2");
    expect(pc.body).toEqual({ project_id: "p1", clear_env: true }); // 恰两键，env_id 不在
    for (const c of calls.filter((x) => x.method === "PATCH")) {
      const b = c.body as Record<string, unknown>;
      expect("env_id" in b && "clear_env" in b).toBe(false); // 422「不能同时给」由构造堵死
    }
  });

  it("⑧ 摘除：DELETE 带 JSON body {project_id}（后端从 body 读）；确认后重拉列表与状态", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-link-remove-lk1")).not.toBeNull());
    fireEvent.click(screen.getByTestId("plan-link-remove-lk1"));
    fireEvent.click(await screen.findByTestId("plan-link-remove-ok"));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE"
      && c.url.startsWith("/api/v1/plans/p1/case-links/lk1"))).toBe(true));
    const d = calls.find((c) => c.method === "DELETE")!;
    expect(d.body).toEqual({ project_id: "p1" }); // 只断「发过 DELETE」= 没断 body
    await waitFor(() => expect(gets("/case-links").length).toBeGreaterThan(1));
  });
});

describe("计划缺陷区块（D207 只读聚合）", () => {
  it("⑲ 缺陷行按状态词表人话上屏，标题是真链接且点了真去 /defects/:id", async () => {
    mockBackend();
    await renderSettled();
    expect(screen.getByTestId("plan-detail-bugs")).not.toBeNull();
    // 状态用缺陷域词表渲染，不把 in_process 原文丢给用户（R112 只对词表外的值兜底）。
    expect(screen.getByTestId("plan-bug-status-bg1").textContent).toBe("处理中");
    expect(screen.getByTestId("plan-bug-status-bg2").textContent).toBe("已解决");
    const row = screen.getByTestId("plan-bug-row-bg1");
    expect(row.tagName).toBe("A");
    expect(row.textContent).toBe("登录接口 500");
    // 处理人：有名字画名字；（无 id）画「—」，不编名字——由行渲染覆盖。
    expect(screen.getByTestId("plan-detail-bugs").textContent).toContain("张三");
    fireEvent.click(row);
    await waitFor(() => expect(screen.getByTestId("defect-probe")).not.toBeNull());
  });
});

describe("报告区块（6c 落地后行名是真链接；快照列照画）", () => {
  it("⑨ 报告行**是真链接且点了真去 /plan-reports/r1**（6b 钉「不是链接」与名列同批翻——路由在场，catch-all 弹回工作台已不存在）", async () => {
    // 6a ⑬/6b ⑨ 的翻面先例：app.tsx 已挂 `{path:"plan-reports/:id"}`，入口与这条 pin 必须
    // 同一提交翻——只翻一半要么留下「能点但弹回工作台」的假门，要么留下钉死路的空断言。
    mockBackend();
    await renderSettled();
    const cell = screen.getByTestId("plan-report-row-r1");
    expect(cell.tagName).toBe("A");
    // 正对照（点击**前**断言——点击即卸载，之后这些 testid 都不在 DOM 里）：翻成链接≠列没数据。
    const passCell = screen.getByTestId("plan-report-pass-r1");
    expect(passCell.getAttribute("data-rate")).toBe("0.6");
    expect(passCell.textContent).toContain("60%");
    // 环单独钉一次：上面 toContain("60%") 由旁边那个 `<span>{ratePct}</span>` 单独满足，
    // 环被改成 passed/total 现算（66.7→67）时它照绿——和状态卡 V1 同一个洞，变异 V3 实测。
    expect(within(passCell).getByTestId("report-pass-rate").getAttribute("data-percent")).toBe("60");
    expect(screen.getByTestId("plan-report-status-r1").textContent).toBe("已完成");
    fireEvent.click(cell);
    await waitFor(() => expect(screen.getByTestId("report-probe")).not.toBeNull());
  });

  it("生成报告：POST body 恰好 {project_id}，成功后报告列表重拉（不本地插行）", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-report-generate")).not.toBeNull());
    const before = gets("/plans/p1/reports").length;
    fireEvent.click(screen.getByTestId("plan-report-generate"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST"
      && c.url.startsWith("/api/v1/plans/p1/reports"))).toBe(true));
    const c = calls.find((x) => x.method === "POST" && x.url.includes("/plans/p1/reports"))!;
    expect(c.body).toEqual({ project_id: "p1" });
    await waitFor(() => expect(gets("/plans/p1/reports").length).toBeGreaterThan(before));
  });
});

describe("分页与请求形状（⑩⑪⑭）", () => {
  it("⑩ 链接侧 total=137 →「共 137 条」；每条请求 current 在场、cursor 永不在场", async () => {
    mockBackend();
    await renderSettled();
    expect(pager().textContent).toContain("共 137 条"); // 行数 3 ≠ 总数
    expect(gets("/case-links").length).toBeGreaterThan(0);
    for (const c of gets("/case-links")) {
      const q = new URLSearchParams(c.url.slice(c.url.indexOf("?") + 1));
      expect(q.get("current")).toBe("1");
      expect(q.get("size")).toBe("50");
    }
    expect(gets("/case-links").some((c) => c.url.includes("cursor="))).toBe(false);
  });

  it("⑩ 报告侧响应缺 total 键 → 该分页器整块不渲染（DOM 里只剩关联、缺陷、功能三个）", async () => {
    mockBackend();
    await renderSettled();
    // D207：链接侧 + 计划缺陷侧各有 total，报告侧缺 total 键故不渲染。
    // D1150：默认页签是「功能测试用例」，它也有自己的分页器（total=3）→ 一共三只。
    expect(screen.getAllByTestId("list-pager")).toHaveLength(3);
    expect(screen.getByTestId("plan-report-row-r1")).not.toBeNull(); // 正对照：不是整节没渲染
  });

  it("⑩ 点第 3 页：恰好一条 current=3（无 cursor），行是替换不是追加", async () => {
    mockBackend();
    await renderSettled();
    const before = gets("/case-links").length;
    clickPage(3);
    await waitFor(() => expect(gets("/case-links").length).toBe(before + 1));
    const last = gets("/case-links").at(-1)!;
    const q = new URLSearchParams(last.url.slice(last.url.indexOf("?") + 1));
    expect(q.get("current")).toBe("3");
    expect(q.has("cursor")).toBe(false);
    await waitFor(() => expect(screen.getByTestId("plan-link-row-lkZ")).not.toBeNull());
    expect(screen.queryByTestId("plan-link-row-lk1")).toBeNull(); // append 变异这里 lk1 还在
  });

  it("⑭ 时间只走 fmtTime：+08:00 → 上海墙钟逐字对，缺值「—」（slice 变异会红）", async () => {
    mockBackend();
    await renderSettled();
    expect(screen.getByTestId("plan-detail-created").textContent).toBe("2026-11-20 10:30:00");
    expect(screen.getByTestId("plan-detail-updated").textContent).toBe("—");
    expect(screen.getAllByTestId("plan-link-created").map((n) => n.textContent))
      .toEqual(["2026-11-19 08:00:00", "—", "—"]);
  });
});

describe("选择器诚实（⑮：不许把「读不到/没搜到」演成「没有」）", () => {
  it("⑮ api_case 无服务端 keyword：搜索框旁自报「在本页已加载的 N 条里筛」，客户端过滤生效", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-link-create")).not.toBeNull());
    fireEvent.click(screen.getByTestId("plan-link-create"));
    await waitFor(() => expect(screen.getByTestId("plan-picker-row-c1")).not.toBeNull());
    expect(screen.getByTestId("plan-picker-filter-note").textContent).toContain("在本页已加载的 1 条里筛");
    expect(screen.getByTestId("plan-picker-filter-note").textContent).toContain("后端不支持按名搜索");
    // 正对照 + 过滤腿：命中关键词留下，不命中明说「筛不到 ≠ 不存在」
    fireEvent.change(screen.getByTestId("plan-picker-search"), { target: { value: "登录" } });
    expect(screen.getByTestId("plan-picker-row-c1")).not.toBeNull();
    fireEvent.change(screen.getByTestId("plan-picker-search"), { target: { value: "zzz不存在的名字" } });
    expect(screen.queryByTestId("plan-picker-row-c1")).toBeNull();
    expect(screen.getByTestId("plan-picker-list").textContent).toContain("没有匹配项");
    // 诚实标签整句在场（筛不到 ≠ 不存在 说的是这句话）
    expect(screen.getByTestId("plan-picker-filter-note").textContent).toContain("筛不到 ≠ 不存在");
    // 请求形状正对照：api-cases 全程只一条（客户端过滤不许再打后端）
    expect(gets("/api-cases").length).toBe(1);
  });

  it("⑮ scenario 支持后端搜索：keyword 真随请求上线（诚实标签同样在场）", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-link-create")).not.toBeNull());
    fireEvent.click(screen.getByTestId("plan-link-create"));
    await screen.findByTestId("plan-picker-type");
    openSelectByTestId("plan-picker-type");
    await clickOption("场景（scenario）");
    await waitFor(() => expect(screen.getByTestId("plan-picker-row-s1")).not.toBeNull());
    fireEvent.change(screen.getByTestId("plan-picker-search"), { target: { value: "结算" } });
    await waitFor(() => expect(gets("/scenarios").at(-1)!.url).toContain("keyword="));
    expect(screen.getByTestId("plan-picker-filter-note").textContent).toContain("场景支持后端搜索");
  });

  it("⑮ 缺 api:case:read：类型明说「读不到清单 ≠ 没有」，ID 通路同屏可用", async () => {
    useAuth.setState({ project: { ...PROJECT, my_perms: [
      "testplan:plan:read", "testplan:link:read", "testplan:link:create",
      "testplan:link:update", "testplan:link:delete", "env:config:read", "-system:*"] } });
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-link-create")).not.toBeNull());
    fireEvent.click(screen.getByTestId("plan-link-create"));
    await waitFor(() => expect(screen.getByTestId("plan-picker-perm-note")).not.toBeNull());
    expect(screen.getByTestId("plan-picker-perm-note").textContent).toContain("api:case:read");
    expect(screen.getByTestId("plan-picker-perm-note").textContent).toContain("不代表项目里没有");
    // 空列表不许冒充「没有用例」：清单区根本没渲染
    expect(screen.queryByTestId("plan-picker-list")).toBeNull();
    expect(screen.getByTestId("plan-picker-id")).not.toBeNull(); // ID 出口在
    expect(gets("/api-cases").length).toBe(0); // 没权限就不打这一枪
    // ID 通路走通：手填 id 挂入，body 恰三键（没选环境就不带 env_id 键）
    fireEvent.change(screen.getByTestId("plan-picker-id"), { target: { value: "c42" } });
    fireEvent.click(screen.getByTestId("plan-picker-submit"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST"
      && c.url.startsWith("/api/v1/plans/p1/case-links"))).toBe(true));
    const c = calls.find((x) => x.method === "POST" && x.url.startsWith("/api/v1/plans/p1/case-links"))!;
    expect(c.body).toEqual({ project_id: "p1", subject_type: "api_case", subject_id: "c42" });
  });
});

describe("归档（终态）与返回（⑯⑰）", () => {
  it("⑯ 归档：确认文案说无反归档；POST body 恰好 {project_id}；徽标翻、把手消失、/status 重取", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-detail-archive")).not.toBeNull());
    fireEvent.click(screen.getByTestId("plan-detail-archive"));
    const ok = await screen.findByTestId("plan-detail-archive-ok");
    expect(document.body.textContent).toContain("没有反归档入口");
    fireEvent.click(ok);
    await waitFor(() => expect(calls.some((c) => c.method === "POST"
      && c.url.endsWith("/plans/p1/archive"))).toBe(true));
    const c = calls.find((x) => x.method === "POST" && x.url.endsWith("/archive"))!;
    expect(c.body).toEqual({ project_id: "p1" });
    await waitFor(() => expect(
      screen.getByTestId("plan-detail-archived-tag").textContent).toBe("已归档"));
    expect(screen.queryByTestId("plan-detail-archive")).toBeNull(); // 终态：把手随状态退场
    await waitFor(() => expect(gets("/plans/p1/status").length).toBe(2)); // 现算态跟着重取
  });

  it("⑰ 返回计划列表：点了真回 /plans（6b 路由落地的另一半）", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-detail-status-card")).not.toBeNull());
    fireEvent.click(screen.getByTestId("plan-detail-back"));
    await waitFor(() => expect(screen.getByTestId("list-probe")).not.toBeNull());
  });

  it("页面契约（⑱）：page-plan-detail + 面包屑尾节点「计划详情」（nav.spec 同源）", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("page-plan-detail")).not.toBeNull());
    // 标题进顶栏面包屑后，页面本身不再画标题块；这里钉的是「登记给面包屑的那句话」。
    expect(document.querySelector(".tp-page-title")).toBeNull();
    expect(usePageMeta.getState().meta?.title).toBe("计划详情");
  });

  it("⑬ env 诚实：未覆盖渲染「沿用对象默认」；缺 env:config:read 时 :update 角色也不摆空下拉", async () => {
    useAuth.setState({ project: { ...PROJECT, my_perms: [
      "testplan:plan:read", "testplan:link:read", "testplan:link:update", "-system:*"] } });
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-link-env-lk1")).not.toBeNull());
    expect(screen.getByTestId("plan-link-env-lk1").textContent).toContain("沿用对象默认");
    expect(screen.getByTestId("plan-link-env-lk2").textContent).toContain("e1"); // 无 env 读位画短 id
    expect(screen.queryByTestId("plan-link-env-edit-lk1")).toBeNull(); // 空下拉 = 假门
    expect(gets("/envs").length).toBe(0); // 摆不出下拉就连清单都不拉
    expect(screen.getByTestId("plan-detail-reload")).not.toBeNull(); // 正对照
  });
});

describe("D206 执行人 / 排序 / 批量摘除", () => {
  it("执行人：未指派 → 下拉选成员 → POST assign 逐字段，页面就地换名字", async () => {
    mockBackend();
    await renderSettled();
    const sel = screen.getByTestId("plan-link-executor-edit-lk1");
    expect(sel.textContent).toContain("未指派");

    openSelectByTestId("plan-link-executor-edit-lk1");
    await clickOption("李四");
    await waitFor(() => {
      const c = calls.find((c) => c.method === "POST" && c.url.endsWith("/case-links/assign"));
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({ project_id: "p1", link_ids: ["lk1"], executor_id: "u2" });
    });
    await waitFor(() => expect(sel.textContent).toContain("李四"));
  });

  it("排序：跨页（total 137）不摆把手；整页时才出现，上移 → POST sort 覆盖全部 id", async () => {
    mockBackend();
    await renderSettled();
    // 跨页时后端会 422 incomplete_sort（只排前 50 条 = 假门），所以把手必须缺席
    expect(screen.queryByTestId("plan-link-up-lk2")).toBeNull();

    cleanup();
    mockBackend({ linksOnOnePage: true });
    renderPage();
    const up = await screen.findByTestId("plan-link-up-lk2");
    fireEvent.click(up);
    await waitFor(() => {
      const c = calls.find((c) => c.method === "POST" && c.url.endsWith("/case-links/sort"));
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({ project_id: "p1", link_ids: ["lk2", "lk1", "lk9"] });
    });
  });

  it("拖拽排序：拖动六点把手落到第 3 行 → POST sort 带重排后的全部 id", async () => {
    mockBackend({ linksOnOnePage: true });
    await renderSettled();
    const handle = await screen.findByTestId("plan-link-drag-lk1");
    const sec = screen.getByTestId("plan-detail-links");
    const rows = sec.querySelectorAll(".ant-table-tbody tr.ant-table-row");
    expect(rows.length).toBe(3);
    fireEvent.dragStart(handle);
    fireEvent.dragOver(rows[2]);
    fireEvent.drop(rows[2]);
    await waitFor(() => {
      const c = calls.find((c) => c.method === "POST" && c.url.endsWith("/case-links/sort"));
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({ project_id: "p1", link_ids: ["lk2", "lk9", "lk1"] });
    });
  });

  it("批量摘除：勾选前不摆按钮；勾选后确认 → POST batch-delete 只带选中 id", async () => {
    mockBackend({ linksOnOnePage: true });
    await renderSettled();
    expect(screen.queryByTestId("plan-link-batch-remove")).toBeNull();

    const headerBox = document.querySelector("thead .ant-checkbox-input") as HTMLInputElement;
    fireEvent.click(headerBox);
    // 批量入口 2026-12-11 收进行首竖排 ⋮ 菜单：展开后才在 DOM 里（按卡片圈定，页里不止一张表）
    fireEvent.click(screen.getByTestId("plan-detail-links")
      .querySelector('[data-testid="batch-menu-trigger"]') as HTMLElement);
    await waitFor(() => expect(screen.getByTestId("plan-link-batch-remove")).not.toBeNull());
    fireEvent.click(screen.getByTestId("plan-link-batch-remove"));
    // 只能认「批量摘除」这一个 confirm：Modal.confirm portal 在 cleanup 外，
    // 前面用例可能留下别的 danger 模态，按类选择会点到别人的 OK（实测踩过）。
    const modal = await waitFor(() => {
      const m = Array.from(document.querySelectorAll(".ant-modal-confirm"))
        .find((el) => el.textContent?.includes("批量摘除"));
      expect(m).not.toBeUndefined();
      return m as HTMLElement;
    });
    fireEvent.click(modal.querySelector(".ant-btn-dangerous") as Element);
    await waitFor(() => {
      const c = calls.find((c) => c.method === "POST" && c.url.endsWith("/case-links/batch-delete"));
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({ project_id: "p1", link_ids: ["lk1", "lk2", "lk9"] });
    });
  });

  // D398：表头「选择所有数据」——205 条 = 两页（200+5），批量摘除带全部 link id
  it("选择所有数据：按 200/页翻页拉全量，批量摘除带全部 205 个 id", async () => {
    mockBackend({ manyLinks: 205 });
    await renderSettled();
    await waitFor(() => expect(within(screen.getByTestId("plan-detail-links"))
      .getByTestId("list-pager").textContent).toContain("共 205 条"));

    fireEvent.click(screen.getAllByTestId("plan-link-sel-scope")[0]);
    await waitFor(() => expect(screen.getAllByTestId("plan-link-sel-menu").length).toBeGreaterThan(0));
    fireEvent.click(within(screen.getAllByTestId("plan-link-sel-menu")[0])
      .getByText("选择所有数据（共 205 条）"));
    // 全选要先按 200/页把 205 条拉回来（异步）：等行复选框落成勾上再展开菜单。
    await waitFor(() => {
      const bx = Array.from(document.querySelectorAll<HTMLInputElement>(".ant-table-tbody input[type=checkbox]"));
      expect(bx.length > 0 && bx.every((b) => b.checked)).toBe(true);
    });
    fireEvent.click(screen.getByTestId("plan-detail-links")
      .querySelector('[data-testid="batch-menu-trigger"]') as HTMLElement);
    expect(screen.getByTestId("plan-link-batch-bar").textContent).toContain("批量处理（选中 205 项）");
    const size200 = calls.filter((c) => c.method === "GET" && c.url.includes("/case-links?")
      && new URL(c.url, "http://x").searchParams.get("size") === "200");
    expect(size200.length).toBe(2); // 200 + 5 两页

    fireEvent.click(screen.getByTestId("plan-link-batch-remove"));
    // 静态 Modal.confirm 挂在 cleanup 外：上一条用例的「批量摘除 3 条」也在 body 里。
    // 按**本次条数**圈住它，否则点到旧闭包里那 3 个 id（全量跑时实测踩过）。
    const titles = await screen.findAllByText("从计划批量摘除 205 条关联？");
    const modal = titles.at(-1)!.closest(".ant-modal") as HTMLElement;
    fireEvent.click(modal.querySelector(".ant-btn-dangerous") as Element);
    await waitFor(() => {
      const posts = calls.filter((c) => c.method === "POST" && c.url.endsWith("/case-links/batch-delete"));
      expect(posts.length).toBe(1);
      expect((posts[0].body as { link_ids: string[] }).link_ids.length).toBe(205);
    });
  });
});

describe("D210 报告改名 / 删除", () => {
  it("重命名：确认后 PATCH /plan-reports/r1 恰好 {project_id, name}，成功后重取报告列表", async () => {
    mockBackend();
    await renderSettled();
    const before = gets("/plans/p1/reports").length;
    await openPlanRowMenu("r1", "plan-report-rename-r1");
    fireEvent.click(screen.getByTestId("plan-report-rename-r1"));
    const modal = await waitFor(() => {
      const m = Array.from(document.querySelectorAll(".ant-modal-confirm"))
        .find((el) => el.textContent?.includes("重命名报告"));
      expect(m).not.toBeUndefined();
      return m as HTMLElement;
    });
    fireEvent.change(within(modal).getByTestId("plan-report-rename-input"), {
      target: { value: " 新标题 " },
    });
    fireEvent.click(modal.querySelector(".ant-btn-primary") as Element);
    await waitFor(() => {
      const c = calls.find((c) => c.method === "PATCH" && c.url.includes("/plan-reports/r1"));
      expect(c).toBeTruthy();
      // trim 后的名，且不带 report_id 之类多余键
      expect(c!.body).toEqual({ project_id: "p1", name: "新标题" });
    });
    await waitFor(() => expect(gets("/plans/p1/reports").length).toBeGreaterThan(before));
  });

  it("删除：确认后 DELETE /plan-reports/r1 带 {project_id}，成功后重取列表", async () => {
    mockBackend();
    await renderSettled();
    const before = gets("/plans/p1/reports").length;
    // 2026-12-20 对位 MS TestPlanReportList：删除是行内常驻 danger 圆钮，不必先开 ⋯。
    await waitFor(() => expect(screen.getByTestId("plan-report-remove-r1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("plan-report-remove-r1"));
    const modal = await waitFor(() => {
      const m = Array.from(document.querySelectorAll(".ant-modal-confirm"))
        .find((el) => el.textContent?.includes("删除报告"));
      expect(m).not.toBeUndefined();
      return m as HTMLElement;
    });
    fireEvent.click(modal.querySelector(".ant-btn-dangerous") as Element);
    await waitFor(() => {
      const c = calls.find((c) => c.method === "DELETE" && c.url.includes("/plan-reports/r1"));
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({ project_id: "p1" });
    });
    await waitFor(() => expect(gets("/plans/p1/reports").length).toBeGreaterThan(before));
  });

  it("缺 :update/:delete 位（READONLY 只有 *:read）→ 整列不出现，不演禁用假门", async () => {
    useAuth.setState({ project: READONLY_PROJECT });
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-report-row-r1")).not.toBeNull()); // 读门在，报告照看
    expect(screen.queryByTestId("plan-report-row-actions")).toBeNull();
    expect(screen.queryByTestId("plan-report-open-r1")).toBeNull();
    expect(screen.queryByTestId("plan-report-rename-r1")).toBeNull();
    expect(screen.queryByTestId("plan-report-remove-r1")).toBeNull();
  });
});

// ── D218：功能用例的结论历史（Drawer + 服务端页码分页）──────────────────────────
describe("D218 功能用例结论历史", () => {
  it("打开历史：current=1&size=10、newest-first、共 12 条；翻第 2 页再发 current=2", async () => {
    mockBackend({ functionalLinks: true });
    renderPage();
    // 本腿的关联列表只有一条功能用例（没有 lk1），所以等它自己的行，不复用等 lk1 的 helper
    // 「历史」是查看动作，合并后进 ⋯（规范 §3.1：主操作留给「记录结论」）
    await openPlanRowMenu("lkF", "plan-func-history-lkF");
    fireEvent.click(screen.getByTestId("plan-func-history-lkF"));
    expect(await screen.findByTestId("plan-func-history-table")).toBeTruthy();
    const histCalls = () => calls.filter((c) => c.url.includes("/history"));
    await waitFor(() => expect(histCalls().length).toBe(1));
    expect(histCalls()[0].url).toContain("current=1");
    expect(histCalls()[0].url).toContain("size=10");
    expect(histCalls()[0].url).toContain("project_id=p1");
    // newest-first：第 12 次改判在第 1 页，第 1 次不在（服务端真的切了页）
    expect(await screen.findByText("第 12 次改判")).toBeTruthy();
    expect(screen.queryByText("第 1 次改判")).toBeNull();
    expect(document.body.textContent).toContain("共 12 条");
    fireEvent.click(document.querySelector(".ant-pagination-item-2 a") as Element);
    await waitFor(() => expect(histCalls().length).toBe(2));
    expect(histCalls()[1].url).toContain("current=2");
    expect(await screen.findByText("第 1 次改判")).toBeTruthy();
    expect(screen.queryByText("第 12 次改判")).toBeNull();
  });
});


// ── D225：执行计划（投递回执）────────────────────────────────────────────
describe("D225 执行计划", () => {
  it("POST body 恰好 {project_id, plan_id}；回执逐条列结果；状态与关联各重取一次", async () => {
    mockBackend();
    renderPage();
    const statusBefore = calls.filter((c) => c.url.includes("/plans/p1/status")).length;
    const linksBefore = calls.filter((c) => c.url.includes("/case-links")).length;
    // R-6 翻面：这颗钮不再自己投递，先把配置弹窗打开、在里面点「保存并执行」。
    // 池没改动过 ⇒ 不 PATCH（下面 ⑳b 专钉 PATCH 那条腿）。
    fireEvent.click(await screen.findByTestId("plan-detail-execute"));
    await screen.findByTestId("plan-run-config-pool");
    fireEvent.click(screen.getByTestId("plan-run-config-ok"));

    const modal = await screen.findByTestId("plan-execute-modal");
    await waitFor(() => expect(within(modal).getByText("已投递 1 条，2 条未投递")).not.toBeNull());
    const post = calls.find((c) => c.url === "/api/v1/plans/p1/execute" && c.method === "POST");
    expect(post).toBeTruthy();
    expect(post!.body).toEqual({ project_id: "p1", plan_id: "p1" });
    // 跳过原因是后端原话，不是前端编的「不支持」
    expect(within(modal).getByText(/接口用例尚无独立执行引擎/)).not.toBeNull();
    expect(within(modal).getByText(/功能用例是人工执行/)).not.toBeNull();
    expect(within(modal).getByText("结算主链路")).not.toBeNull();
    // 投递后状态卡与关联表都要重取（不是本地插一行）
    await waitFor(() => expect(calls.filter((c) => c.url.includes("/plans/p1/status")).length)
      .toBeGreaterThan(statusBefore));
    await waitFor(() => expect(calls.filter((c) => c.url.includes("/case-links")).length)
      .toBeGreaterThan(linksBefore));
    // 关闭把手的唯一契约是「存在且点了不炸」；AntD 的关层是动画 + 卸载的混合行为，
    // 断 DOM 是否消失会把实现细节钉死（rc-motion 版本一变就红）。
    fireEvent.click(screen.getByTestId("plan-execute-close"));
    expect(screen.getByTestId("plan-execute-close")).toBeTruthy();
  });

  it("归档计划不摆执行钮（后端 409 的假门）", async () => {
    mockBackend({ archivedPlan: true });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-detail-status-card")).not.toBeNull());
    expect(screen.queryByTestId("plan-detail-execute")).toBeNull();
    expect(screen.queryByTestId("plan-detail-archive")).toBeNull();
  });

  // ── R-6 Task 6：那颗钮改开**执行配置弹窗**（不是执行确认框）───────────────────
  // 上面那条「点一下就直接 POST」的形状已经翻面：现在 POST 发生在弹窗里点「保存并执行」
  // **之后**，而且弹窗会先 PATCH 池。这个弹窗是**配置入口**，不是二次确认框 —— 所以这里
  // 钉的是「钮不再自己 POST」+「取消真的不投递」+「POST body 一个字节都没变」三件事。
  // testid 一枚都不新增：打开动作发生在既有的 plan-detail-execute 上，弹窗内部那 15 枚
  // 全是 Task 5 已有的（runConfigModal.tsx）。
  //
  // **这里不拿 DOM 消失当「弹窗已关」的证据**：jsdom 里 rc-motion 的动画永远不结束，
  // antd 关掉后 `.ant-modal` 一直带着 `ant-zoom-leave` 留在 DOM 里（实测：cancel 后 400ms
  // `plan-run-config-ok` 仍数得到 1 枚）。所以「关了吗 / 有没有叠两扇窗」这类问题在下面
  // 全部改钉**行为**（还投不投、再开还能不能走通），而「onClose 是否同步置 false」由
  // 最后那条源码门钉 —— 手法与本文件 ㉑ 的 PLAN_TYPE_TABS 抠取门同款（读源码文本，不比记忆）。

  /** 点「执行计划」并等配置弹窗渲染完。等**内容**而不是等外壳：expectPool=true 等池选择器
   *  （隐含池清单已回、已预选）；false 用于无 resource:pool:read 那一腿 —— 那里选择器整块
   *  不渲染，等它就永远超时，所以等**恒在场**的「执行模式」只读文本。 */
  async function openRunConfig(expectPool: boolean): Promise<void> {
    fireEvent.click(await screen.findByTestId("plan-detail-execute"));
    await screen.findByTestId(expectPool ? "plan-run-config-pool" : "plan-run-config-mode-value");
  }

  const posts = () => calls.filter((c) => c.url === "/api/v1/plans/p1/execute" && c.method === "POST");
  const poolPatches = () => calls.filter((c) => c.method === "PATCH" && c.url === "/api/v1/plans/p1");


  it("⑳ 点「执行计划」只打开配置弹窗：POST execute 零调用（弹窗开着 ≠ 已投递）", async () => {
    mockBackend();
    renderPage();
    await openRunConfig(true);
    expect(screen.getByTestId("plan-run-config-modal")).toBeTruthy();
    // 正对照：弹窗里**确实**有把手能触发执行 —— 缺席断言没有把「弹窗压根没渲染」冒充成功
    expect(screen.getByTestId("plan-run-config-ok")).toBeTruthy();
    expect(screen.getByTestId("plan-run-config-cancel")).toBeTruthy();
    expect(screen.getByTestId("plan-run-config-pool")).toBeTruthy();
    // 一条 execute 都没有（真红在「按钮还是当场 POST」的旧形状上）。
    expect(posts()).toHaveLength(0);
    // 回执层也不该在场：没投递过就没有回执可画
    expect(screen.queryByTestId("plan-execute-modal")).toBeNull();
  });

  it("⑳b 弹窗里改绑并点「保存并执行」：PATCH 先于 POST，两条 body 逐字段；回执与重取照常", async () => {
    mockBackend();
    renderPage();
    await openRunConfig(true);
    // 池选择器预选 = 计划现值（fixture 没绑池 ⇒ 没预选）。改绑到 pool-2 才会真发 PATCH。
    openSelectByTestId("plan-run-config-pool");
    await clickOption("远端池（接口）");
    const statusBefore = calls.filter((c) => c.url.includes("/plans/p1/status")).length;
    const linksBefore = calls.filter((c) => c.url.includes("/case-links")).length;
    fireEvent.click(screen.getByTestId("plan-run-config-ok"));

    const modal = await screen.findByTestId("plan-execute-modal");
    await waitFor(() => expect(within(modal).getByText("已投递 1 条，2 条未投递")).not.toBeNull());
    // 两条请求各恰好一条（PATCH 多一条 = 接线自己又存了一回；POST 多一条 = 双投）
    expect(poolPatches()).toHaveLength(1);
    expect(posts()).toHaveLength(1);
    // 顺序是本卡的骨架：池没存上就投递 = 拿旧配置跑（Task 5 文件头那条「绝对反面」）
    expect(calls.indexOf(posts()[0])).toBeGreaterThan(calls.indexOf(poolPatches()[0]));
    // 线上 body 逐字段：**POST 一个字节都没动**（弹窗只负责先 PATCH 池；夹带池 id 必红）
    expect(poolPatches()[0].body).toEqual({
      project_id: "p1", resource_pool_set: true, resource_pool_id: "pool-2" });
    expect(posts()[0].body).toEqual({ project_id: "p1", plan_id: "p1" });
    // 回执逐条列结果 / 跳过原因是后端原话（D225 那半口径随接线搬到这里，一处都不许丢）
    expect(within(modal).getByText(/接口用例尚无独立执行引擎/)).not.toBeNull();
    expect(within(modal).getByText(/功能用例是人工执行/)).not.toBeNull();
    expect(within(modal).getByText("结算主链路")).not.toBeNull();
    // 投递后状态卡与关联表都要重取（不是本地插一行）
    await waitFor(() => expect(calls.filter((c) => c.url.includes("/plans/p1/status")).length)
      .toBeGreaterThan(statusBefore));
    await waitFor(() => expect(calls.filter((c) => c.url.includes("/case-links")).length)
      .toBeGreaterThan(linksBefore));
    // 回执层的关闭把手照旧：唯一契约是「存在且点了不炸」（见上面那段「不看 DOM 消失」）
    fireEvent.click(screen.getByTestId("plan-execute-close"));
    expect(screen.getByTestId("plan-execute-close")).toBeTruthy();
  });

  it("⑳c 取消 ⇒ execute 零调用；等一拍再断；取消后重开仍能走完整链路", async () => {
    mockBackend();
    renderPage();
    await openRunConfig(true);
    fireEvent.click(screen.getByTestId("plan-run-config-cancel"));
    // **真等一拍**再断零调用：同一 tick 里断是恒真（POST 在 Promise 链后面，取消的 setState
    // 也还没跑完 effect）。100ms 足够那条 .then 落地——如果接线写错，它一定已经发出去了。
    await new Promise((r) => setTimeout(r, 100));
    expect(posts()).toHaveLength(0);
    // 取消也不该留下一份空回执：回执只由真投递产生
    expect(screen.queryByTestId("plan-execute-modal")).toBeNull();
    // 取消没把状态搞坏：再开 → 改绑 → 执行，链路完整（这条同时是上面那条零调用的正对照：
    // 同一条路能走通 ⇒ 上一句的「没投出去」是取消造成的，不是弹窗坏了/按钮死了）
    await openRunConfig(true);
    openSelectByTestId("plan-run-config-pool");
    await clickOption("本地池（本地）");
    fireEvent.click(screen.getByTestId("plan-run-config-ok"));
    await waitFor(() => expect(posts().length).toBe(1));
    expect(poolPatches()[0].body).toEqual({
      project_id: "p1", resource_pool_set: true, resource_pool_id: "pool-1" });
    expect(screen.getByTestId("plan-execute-modal")).toBeTruthy();
  });

  it("⑳d PATCH 被拒 ⇒ 绝不 POST（原话留屏可重试）；取消 ⇒ 既不 POST 也不重取", async () => {
    mockBackend({ poolPatchStatus: 503 });
    renderPage();
    await openRunConfig(true);
    const statusBefore = calls.filter((c) => c.url.includes("/plans/p1/status")).length;
    const linksBefore = calls.filter((c) => c.url.includes("/case-links")).length;
    openSelectByTestId("plan-run-config-pool");
    await clickOption("远端池（接口）");
    fireEvent.click(screen.getByTestId("plan-run-config-ok"));
    // 后端原话逐字上屏（翻译/编一句「保存失败」必红），窗口不关、可重试
    await waitFor(() => expect(screen.getByTestId("plan-run-config-save-error")).not.toBeNull());
    expect(screen.getByTestId("plan-run-config-save-error").textContent).toContain(POOL_PATCH_FAIL_RAW);
    // 这条腿的靶心：配置没存上**不许**顺手投出去。POST 只在 onRun 之后发生，而 PATCH 失败
    // 时 catch 里根本不调 onRun（runConfigModal.tsx:211）——只有接线处钉得到。
    expect(posts()).toHaveLength(0);
    expect(screen.queryByTestId("plan-execute-modal")).toBeNull();
    // 取消：aliveRef 那一侧的「不回调」到这里才变成「不 POST / 不重取」
    fireEvent.click(screen.getByTestId("plan-run-config-cancel"));
    await new Promise((r) => setTimeout(r, 100));
    expect(posts()).toHaveLength(0);
    expect(calls.filter((c) => c.url.includes("/plans/p1/status")).length).toBe(statusBefore);
    expect(calls.filter((c) => c.url.includes("/case-links")).length).toBe(linksBefore);
  });

  it("⑳d2 PATCH 还在飞的时候点取消 ⇒ 回来后既不 POST 也不重取（C-2 在接线这一侧的实体）", async () => {
    // Task 5 的 aliveRef 只保证弹窗不再回调 onRun；「不回调 ⇒ 不 POST」住在接线处。
    // 要让这条真能红，PATCH 必须**真的在飞**：接管那一条 fetch、先不给 resolve，在里面
    // 点取消，再放行 ⇒ 若 onClose 没把 open 同步关掉，弹窗的 aliveRef 仍是 true，
    // onRun 会被回调、POST 会发出去（这条就红）。其余请求原样转给主桩（不抄第二把尺子）。
    const handler = mockBackend();
    let release: (() => void) | null = null;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if ((init?.method ?? "GET").toUpperCase() === "PATCH" && url === "/api/v1/plans/p1") {
        calls.push({ url, method: "PATCH",
          body: init?.body ? JSON.parse(String(init.body)) : undefined });
        return await new Promise<Response>((res) => {
          release = () => res({ ok: true, status: 200,
            json: async () => plan({ resource_pool_id: "pool-2" }) } as unknown as Response);
        });
      }
      return handler(input, init);
    }) as unknown as typeof fetch;
    renderPage();
    await openRunConfig(true);
    openSelectByTestId("plan-run-config-pool");
    await clickOption("远端池（接口）");
    const statusBefore = calls.filter((c) => c.url.includes("/plans/p1/status")).length;
    fireEvent.click(screen.getByTestId("plan-run-config-ok"));
    await waitFor(() => expect(poolPatches()).toHaveLength(1)); // PATCH 已上路且没回
    fireEvent.click(screen.getByTestId("plan-run-config-cancel"));
    await new Promise((r) => setTimeout(r, 20)); // 让取消的 setState 走完 effect（aliveRef 置 false）
    (release as unknown as () => void)(); // 放行：PATCH 现在才成功
    await new Promise((r) => setTimeout(r, 120));
    expect(posts()).toHaveLength(0);
    expect(calls.filter((c) => c.url.includes("/plans/p1/status")).length).toBe(statusBefore);
  });

  it("⑳e 池没改动过就直接执行 ⇒ 零 PATCH；POST body 仍恰好 {project_id, plan_id}", async () => {
    mockBackend();
    renderPage();
    await openRunConfig(true);
    fireEvent.click(screen.getByTestId("plan-run-config-ok"));
    await waitFor(() => expect(posts().length).toBe(1));
    // 无池读位的人选择器不渲染、值恒等于初值 ⇒ 没改就不 PATCH，否则去撞后端
    // plan_update 里**条件性**的 resource:pool:read（services.py:1084-1087）
    expect(poolPatches()).toHaveLength(0);
    expect(posts().map((c) => c.body)).toEqual([{ project_id: "p1", plan_id: "p1" }]);
  });

  it("⑳f 池走**读位**、执行走**执行位**：缺 :execute ⇒ 钮不摆且池请求一条不发；缺 :update ⇒ 后端拒了也不 POST", async () => {
    // 后端两处门是两位：plan_update 里带 resource_pool_set 才 require resource:pool:read
    // （services.py:1084-1087），plan_execute 要 testplan:plan:execute ⇒ 接线不许拿一个位
    // 当另一个用（拿 :execute 去门池那一格 = 持执行位的人能改池绑定）。
    useAuth.setState({ project: { ...PROJECT, my_role: "MEMBER",
      my_perms: ["testplan:plan:read", "resource:pool:read", "-system:*"] } });
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-detail-status-card")).not.toBeNull());
    expect(screen.queryByTestId("plan-detail-execute")).toBeNull(); // 缺 :execute ⇒ 不摆钮
    await new Promise((r) => setTimeout(r, 50));
    expect(calls.filter((c) => c.url.startsWith("/api/v1/resource-pools"))).toHaveLength(0);
    // 正对照：同一角色只多一枚 :execute 就能开窗、池清单真发一条 —— 上面那条零请求
    // 不是「整页没跑」，也不是弹窗自己偷偷读身份（它只吃父级传的 perms）。
    // cleanup() 是必需的：antd 关窗只是动画，前一棵树的 plan-detail-execute 会留在 DOM 里
    // 让 findByTestId 报 multiple（同上面「不看 DOM 消失」那段，1224 行排序那条同款手法）。
    cleanup();
    useAuth.setState({ project: { ...PROJECT, my_role: "MEMBER",
      my_perms: ["testplan:plan:read", "testplan:plan:execute", "resource:pool:read", "-system:*"] } });
    mockBackend();
    renderPage();
    await openRunConfig(true);
    expect(calls.filter((c) => c.url.startsWith("/api/v1/resource-pools"))).toHaveLength(1);
    // 再缺一枚 :update（连起来读：池能读、能动、能执行，但改不了计划配置）：钮照摆（执行位齐），
    // 池那一格照渲染；点执行 ⇒ 由后端拒，前端不自己演「保存失败」，也绝不 POST
    cleanup();
    useAuth.setState({ project: { ...PROJECT, my_role: "MEMBER",
      my_perms: ["testplan:plan:read", "testplan:plan:execute", "resource:pool:read",
        "-testplan:plan:update", "-system:*"] } });
    mockBackend({ poolPatchStatus: 403 });
    renderPage();
    await openRunConfig(true);
    openSelectByTestId("plan-run-config-pool");
    await clickOption("远端池（接口）");
    fireEvent.click(screen.getByTestId("plan-run-config-ok"));
    await waitFor(() => expect(poolPatches()).toHaveLength(1));
    await waitFor(() => expect(screen.getByTestId("plan-run-config-save-error")).not.toBeNull());
    expect(posts()).toHaveLength(0);
  });

  it("⑳g 无 resource:pool:read：选择器不渲染、零池请求，执行照常，关注两问不动", async () => {
    // 只显式拒掉池那一族（matchPerm 的显式拒绝优先于正通配，见 auth/perms.ts）：其余位一个
    // 都不动 ⇒ 这一腿钉的只有「池的读位」这一件事，不会顺手把 env/link/report 的取数也关掉。
    useAuth.setState({ project: { ...PROJECT, my_perms: ["*", "-resource:pool:*"] } });
    mockBackend();
    await renderSettled();
    expect(screen.getByTestId("plan-detail-follower-count").textContent).toContain("0 人关注");
    fireEvent.click(screen.getByTestId("plan-detail-follow"));
    await waitFor(() => expect(screen.getByTestId("plan-detail-follow")
      .getAttribute("data-followed")).toBe("true"));
    expect(screen.getByTestId("plan-detail-follower-count").textContent).toContain("3 人关注");
    await openRunConfig(false);
    expect(screen.queryByTestId("plan-run-config-pool")).toBeNull();
    expect(screen.getByTestId("plan-run-config-pool-note").textContent)
      .toContain("resource:pool:read");
    expect(calls.filter((c) => c.url.startsWith("/api/v1/resource-pools"))).toHaveLength(0);
    fireEvent.click(screen.getByTestId("plan-run-config-ok"));
    await waitFor(() => expect(posts().length).toBe(1));
    // 池没改（也没池可改）⇒ 零 PATCH，所以去撞后端那道条件性 resource:pool:read 的是 0 次
    expect(poolPatches()).toHaveLength(0);
    expect(screen.getByTestId("plan-detail-follow").getAttribute("data-followed")).toBe("true");
    expect(screen.getByTestId("plan-detail-follower-count").textContent).toContain("3 人关注");
  });

  it("⑳g2 真发出去一次池 PATCH ⇒ 回包整块覆盖会把关注两问抹掉（必须 merge，不是替换）", async () => {
    // 权限用默认 PROJECT（`*`）：这一腿只管「PATCH 回包怎么合进本地 plan」，
    // 不再顺手改别的位 —— renderSettled 的扇出断言要求 link/report/env 三族读位都在。
    mockBackend();
    await renderSettled();
    fireEvent.click(screen.getByTestId("plan-detail-follow"));
    await waitFor(() => expect(screen.getByTestId("plan-detail-follow")
      .getAttribute("data-followed")).toBe("true"));
    expect(screen.getByTestId("plan-detail-follower-count").textContent).toContain("3 人关注");
    await openRunConfig(true);
    openSelectByTestId("plan-run-config-pool");
    await clickOption("远端池（接口）");
    fireEvent.click(screen.getByTestId("plan-run-config-ok"));
    await waitFor(() => expect(poolPatches()).toHaveLength(1));
    await waitFor(() => expect(posts().length).toBe(1));
    expect((screen.getByTestId("plan-detail-follower-count").textContent ?? "")).toContain("3 人关注");
    expect(screen.getByTestId("plan-detail-follow").getAttribute("data-followed")).toBe("true");
  });

  it("⑳i 存池成功后把刚存的值 merge 进本地 plan：重开弹窗预选 = 刚存的池，且不发新请求", async () => {
    // 这条腿钉的是复审那条 finding：runFromConfig 收到弹窗交回的池 id 后必须 merge 进本地
    // plan —— 否则弹窗第二次打开时预选显示的是**旧池**（计划初值），实际跑的是新池，界面
    // 没有一句实话；同会话再点保存还会因 selected === initialPool 而静默少发一路 PATCH。
    // 用「桩真的把池记下来」（poolStore）让这条腿非恒真：页面 merge 了，重开的预选才读得回
    // 刚存的值；没 merge 就是旧值（或没值），本腿会红。
    mockBackend();
    renderPage();
    await openRunConfig(true);
    openSelectByTestId("plan-run-config-pool");
    await clickOption("远端池（接口）");          // 改绑到 pool-2（远端池）
    fireEvent.click(screen.getByTestId("plan-run-config-ok"));
    await waitFor(() => expect(poolPatches()).toHaveLength(1));
    await waitFor(() => expect(posts()).toHaveLength(1));
    // merge 不是整块覆盖：PATCH 的 PlanOut 不带关注两问，星标/关注数不能被回包抹掉。
    expect(screen.getByTestId("plan-detail-follow").getAttribute("data-followed")).toBe("false");
    expect(screen.getByTestId("plan-detail-follower-count").textContent).toContain("0 人关注");

    // 重开弹窗。⚠ 不拿「选择器从 DOM 消失」当关窗证据（本文件反复说过 jsdom 的 rc-motion
    // 不卸载节点）：这里只需要证明「merge 生效」——把刚存的值交出去、页面写进本地 plan，
    // 下次打开预选读的就是它。重开后选择器（哪怕仍是旧节点）的显示值若是刚存的「远端池（接口）」
    // 而不是计划初值（空），merge 就成立；若接线只是开窗不 merge，这里显示的是空，本腿红。
    fireEvent.click(screen.getByTestId("plan-detail-execute"));
    await waitFor(() => expect(textOf("plan-run-config-pool")).toContain("远端池（接口）"));
    // 不发新请求：merge 用的是弹窗交回来的值，不是顺手 loadPlan() 重取（⑳h 源码门也钉这条）。
    expect(gets("/plans/p1?")).toHaveLength(1);
  });

  // ── 源码门：onClose / onRun 必须**同步**把 open 置 false ──────────────────────
  // 「同步」这件事在 jsdom 里没有任何运行时痕迹（React 的 setState 与 .then 里的 setState
  // 渲染出来的 DOM 一模一样），所以只能按源码文本钉 —— 手法同本文件 ㉑ 的 PLAN_TYPE_TABS
  // 抠取门（读源码，不比记忆；读不到就抛，静默跳过的契约测试等于没有契约）。
  // 钉的是**调用点**而不是函数体：只许 `setRunCfgOpen(false); void executePlan();` 这种
  // 前后相邻的两条语句，`.then(...)` / `await` 之后再关窗一律红。
  // 为什么值得钉：弹窗的 aliveRef（Task 5 的 C-2）认的是 props.open —— open 还挂着就等于
  // 它永远觉得自己活着，「PATCH 回来时用户已取消 ⇒ 不再回调 onRun」变成纸面保护；
  // 双击那颗钮也会两趟都投出去。运行时侧的近似证据在 ⑳d2。
  it("⑳h 源码门：那颗钮只开窗；onRun 在调 executePlan 之前同步关窗；POST body 两键", () => {
    const src = readSrc(join(HERE, "planDetail.tsx"), "接线页 planDetail.tsx");
    // 注释里出现 await / then 是常事（本卡自己就在注释里写这两个词），判定前先把行注释抠掉，
    // 否则这条门会因为「解释为什么不许 await」而红 —— 那是把门修成了噪音。
    const code = (s: string): string => s.split("\n")
      .map((l) => l.replace(/\/\/.*$/, ""))
      .join("\n");
    // 1) 那颗钮只开窗，不许直接投（钮本身与 testid 由 ⑳/⑳b 的运行时腿钉，这里只钉 onClick 去哪）
    const btn = code(src).match(/data-testid="plan-detail-execute"[\s\S]{0,200}?onClick=\{([^}]*)\}/);
    if (!btn) throw new Error("planDetail.tsx 里抠不出 plan-detail-execute 的 onClick——挪走/改名要跟进");
    expect(btn[1]).toContain("setRunCfgOpen(true)");
    expect(btn[1]).not.toContain("executePlan");
    // 2) onRun 的函数体：关窗必须排在 executePlan 之前，且中间不许有 await / .then。
    // 签名带 poolId（弹窗把刚存的池 id 交回来，页面 merge 进本地 plan——见 planDetail.tsx 的
    // runFromConfig 注释与 ⑳i 那条运行时腿）。
    const runFn = code(src).match(/function runFromConfig\(poolId: string \| null\): void \{([\s\S]*?)\n {2}\}/);
    if (!runFn) throw new Error("抠不出 runFromConfig 的函数体——改名/挪走要跟进");
    const body = runFn[1];
    const iClose = body.indexOf("setRunCfgOpen(false)");
    // 匹配真实调用 void executePlan()，不是注释里提到的裸词 executePlan（⑳h 源码门
    // 的注释本身含「executePlan」字样，裸 indexOf 会误匹配到注释、把顺序判反）。
    const iExec = body.indexOf("void executePlan()");
    expect(iClose).toBeGreaterThanOrEqual(0);
    expect(iExec).toBeGreaterThan(iClose);
    // 查「关窗 → 投递」之间那一段可执行代码：不许有 await / .then。从 iClose 起切而非
    // 从头切——函数体顶上的注释本身在解释「不许 await / .then」，含这两个词，从头切会
    // 把注释误判成违例（⑳h 源码门的注释即证）。
    expect(body.slice(iClose, iExec)).not.toMatch(/\bawait\b|\bthen\s*\(/);
    // 3) onClose 同样只关窗，不许顺带投递、也不许把关窗挂到 Promise 后面
    const close = code(src).match(/<RunConfigModal[\s\S]*?onClose=\{([^}]*)\}/);
    if (!close) throw new Error("抠不出 RunConfigModal 的 onClose——弹窗接线被改形状了");
    expect(close[1]).toContain("setRunCfgOpen(false)");
    expect(close[1]).not.toMatch(/\bthen\s*\(|executePlan|runFromConfig/);
    // 4) POST 的 body 只有接线这一处，且两个键都不许多（附注：一个字节都不许动）
    const exec = code(src).match(/planApi\.execute\(([\s\S]*?)\)/);
    if (!exec) throw new Error("抠不出 planApi.execute 的调用——POST 挪走了要跟进");
    expect(exec[1].replace(/\s+/g, "")).toBe("plan.id,{project_id:projectId,plan_id:plan.id}");
  });

  // ── R-6-F-1：清除绑定之后，界面不许再说「还绑着」（挂账 F-1，业主指定在这里修） ────
  // 挂账时的三节链条（台账 §7）：① clearBinding 只 setSelected(null)，既不动 initialPool
  // 也不通知父级；② 页面刻意不在执行后 loadPlan()（成功保存之后一发 503 的 GET 会把整页
  // 翻成「加载失败」——见 planDetail.tsx:167 的注释）；③ 重开时弹窗按 plan.resource_pool_id
  // 预选。三节各自都对，接起来却是：库里已经解开、屏幕上第二遍仍显示旧池。更坏的那一支
  // 是「清除 → 重开 → 保存并执行」：selected === initialPool ⇒ 跳过 PATCH，却照旧 onRun(旧池)，
  // 等于把刚删掉的绑定又交回页面。
  //
  // 断言位置由**实测**选定（不靠推断）：探针跑过一次，结论两条 ——
  //   · `destroyOnHidden` 让关窗后 `[data-testid="plan-run-config-bound"]` 只剩 1 个节点，
  //     所以重开之后量到的那一屏就是新开的那扇窗（不必担心量到旧窗残留）；
  //   · 重开的那一屏在修之前确实带着「计划还绑着一个不可用的池」+「清除资源池绑定」把手，
  //     即这条腿红得下来（不是恒绿）。
  // 反过来，`calls.length` 当「没顺手重取」的证据是**错的**：重开窗会合法地重取一次池清单
  // （runConfigModal 的取数 effect 认 props.open），所以只按 ⑳i 的口径钉计划本身的 GET。

  it("F-1a 清除绑定成功后关窗再重开：那一屏不许再说「还绑着一个不可用的池」，也不顺手重取计划", async () => {
    // pool-9 不在清单里（陈旧绑定）+ poolsEmpty ⇒ 走空态那一屏，那里才有解绑把手。
    mockBackend({ poolBound: "pool-9", poolsEmpty: true });
    renderPage();
    await openRunConfig(false);
    await screen.findByTestId("plan-run-config-pool-empty");
    // 前提坐实：这一屏确实指着一条绑定（否则后面的缺席断言是在空场上打赢仗）。
    expect(textOf("plan-run-config-pool-empty")).toContain("计划还绑着一个不可用的池");
    fireEvent.click(screen.getByTestId("plan-run-config-pool-unbind"));
    await waitFor(() => expect(poolPatches()).toHaveLength(1));
    expect(poolPatches()[0].body).toEqual({
      project_id: "p1", resource_pool_set: true, resource_pool_id: null });

    fireEvent.click(screen.getByTestId("plan-run-config-cancel"));
    await new Promise((r) => setTimeout(r, 50));
    fireEvent.click(screen.getByTestId("plan-detail-execute"));
    await screen.findByTestId("plan-run-config-pool-empty");
    // ★ 库里已经解开了：这一屏既不该说「还绑着」，也不该摆一枚解绑把手（它解一条不存在的绑定）。
    expect(textOf("plan-run-config-pool-empty")).not.toContain("计划还绑着一个不可用的池");
    expect(screen.queryByTestId("plan-run-config-pool-unbind")).toBeNull();
    // 不许顺手 loadPlan()：清除后靠弹窗交回来的值 merge，与 ⑳i/⑳h 同一族口径。
    expect(gets("/plans/p1?")).toHaveLength(1);
  });

  it("F-1b 清除后重开再点「保存并执行」：不复活绑定（POST 两键、PATCH 仍只清除那一发）", async () => {
    // 更坏的那一支：跳过 PATCH 却仍把旧池交回页面 ⇒ 本地 plan 又写上 pool-9。
    // ⚠ 请求条数**不是**这条腿的判别式（修与不修都是 PATCH 1 + POST 1）——它只是护栏；
    // 真判别式是最后重开那一屏：绑定复活了它就改口说「还绑着」。
    mockBackend({ poolBound: "pool-9", poolsEmpty: true });
    renderPage();
    await openRunConfig(false);
    await screen.findByTestId("plan-run-config-pool-empty");
    fireEvent.click(screen.getByTestId("plan-run-config-pool-unbind"));
    await waitFor(() => expect(poolPatches()).toHaveLength(1));
    fireEvent.click(screen.getByTestId("plan-run-config-cancel"));
    await new Promise((r) => setTimeout(r, 50));

    fireEvent.click(screen.getByTestId("plan-detail-execute"));
    await screen.findByTestId("plan-run-config-pool-empty");
    fireEvent.click(screen.getByTestId("plan-run-config-ok"));
    const modal = await screen.findByTestId("plan-execute-modal");
    await waitFor(() => expect(within(modal).getByText("已投递 1 条，2 条未投递")).not.toBeNull());
    expect(poolPatches()).toHaveLength(1);            // 只有清除那一发
    expect(posts()).toHaveLength(1);
    expect(posts()[0].body).toEqual({ project_id: "p1", plan_id: "p1" });  // 一个字节都没夹带
    fireEvent.click(screen.getByTestId("plan-execute-close"));
    await new Promise((r) => setTimeout(r, 50));

    fireEvent.click(screen.getByTestId("plan-detail-execute"));
    await screen.findByTestId("plan-run-config-pool-empty");
    expect(textOf("plan-run-config-pool-empty")).not.toContain("计划还绑着一个不可用的池");
  });
});

// ── D231：计划关注 ─────────────────────────────────────────────────────────
describe("D231 关注（两问都照抄后端回执）", () => {
  it("① 关注钮 body 恰为 {project_id}；followed 与 follower_count 跟着回执走（不本地 ±1）", async () => {
    mockBackend();
    await renderSettled();
    expect(screen.getByTestId("plan-detail-follower-count").textContent).toContain("0 人关注");
    const btn = screen.getByTestId("plan-detail-follow");
    expect(btn.getAttribute("data-followed")).toBe("false");

    fireEvent.click(btn);
    await waitFor(() => expect(calls.some(
      (c) => c.url === "/api/v1/plans/p1/follow" && c.method === "POST")).toBe(true));
    const req = calls.find((c) => c.url === "/api/v1/plans/p1/follow");
    expect(req!.body).toEqual({ project_id: "p1" });
    // 桩给的是 count=3（不是 0+1），页面必须显示 3——本地 +1 的人会显示 1。
    await waitFor(() => expect(screen.getByTestId("plan-detail-follow")
      .getAttribute("data-followed")).toBe("true"));
    expect(screen.getByTestId("plan-detail-follower-count").textContent).toContain("3 人关注");

    // 再点：followed 已 true → 走 unfollow；回执 count=2 照抄。
    fireEvent.click(screen.getByTestId("plan-detail-follow"));
    await waitFor(() => expect(calls.some(
      (c) => c.url === "/api/v1/plans/p1/unfollow" && c.method === "POST")).toBe(true));
    await waitFor(() => expect(screen.getByTestId("plan-detail-follow")
      .getAttribute("data-followed")).toBe("false"));
    expect(screen.getByTestId("plan-detail-follower-count").textContent).toContain("2 人关注");
  });

  it("② READONLY：关注钮不渲染（写位 :update），「N 人关注」是读信息照常在场", async () => {
    useAuth.setState({ project: READONLY_PROJECT });
    mockBackend();
    renderPage();
    // READONLY 没有 env:config:read，envs 腿本来就不发——不用 renderSettled 的全腿断言。
    await waitFor(() => expect(screen.getByTestId("plan-detail-follower-count")).not.toBeNull());
    expect(screen.queryByTestId("plan-detail-follow")).toBeNull();
    expect(screen.getByTestId("plan-detail-follower-count").textContent).toContain("0 人关注");
  });
});
describe("D298 页签容器（关联用例 / 计划缺陷 / 计划报告）", () => {
  it("三个页签都在；D1150：默认「功能测试用例」，点「计划报告」切过去后卡片跟着进激活页", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-detail-links")).toBeTruthy());
    const tabs = screen.getByTestId("plan-detail-tabs");
    // D1150：顶栏 5 个 MS 页签（4 个类型 + 报告统计），其余入口在「更多」下拉里，
    // 原来的 testid 一字不动（getByTestId 仍找得到）。
    for (const label of ["功能测试用例", "接口测试用例", "UI 测试用例", "性能测试用例", "报告统计"]) {
      expect(within(tabs).getAllByText(label).length).toBeGreaterThan(0);
    }
    expect(within(tabs).getByTestId("plan-tab-case-functional")).toBeTruthy();
    expect(within(tabs).getByTestId("plan-tab-links")).toBeTruthy();
    expect(within(tabs).getByTestId("plan-tab-bugs")).toBeTruthy();
    expect(within(tabs).getByTestId("plan-tab-reports")).toBeTruthy();
    // D1230：场景用例不再占顶级页签也不在「更多」里——它在接口测试用例页内分段器（点开接口页才有）。
    expect(within(within(tabs).getByTestId("plan-tab-more-menu")).queryByTestId("plan-tab-case-api_scenario")).toBeNull();
    expect(within(tabs).getByTestId("plan-tab-comments")).toBeTruthy();
    expect(within(tabs).getByTestId("plan-tab-more")).toBeTruthy();
    expect(within(tabs).getByTestId("plan-tab-more").getAttribute("aria-expanded")).toBe("false");
    // 默认激活「功能测试用例」，且真数据已经渲染（不是空表）。
    await waitFor(() => expect(
      screen.getByTestId("plan-detail-cases-functional").closest(".ant-tabs-tabpane-active")).toBeTruthy());
    expect(await screen.findByTestId("plan-case-row-lkF")).not.toBeNull();
    expect(screen.getByTestId("plan-detail-cases-functional").textContent).toContain("共 3 条");
    // 报告卡虽已渲染（forceRender，避免切页白屏），但不在激活页里
    expect(screen.getByTestId("plan-detail-links").closest(".ant-tabs-tabpane-active")).toBeNull();
    expect(screen.getByTestId("plan-detail-reports").closest(".ant-tabs-tabpane-active")).toBeNull();
    fireEvent.click(within(tabs).getByTestId("plan-tab-reports"));
    await waitFor(() => expect(
      screen.getByTestId("plan-detail-reports").closest(".ant-tabs-tabpane-active")).toBeTruthy());
    expect(screen.getByTestId("plan-detail-links").closest(".ant-tabs-tabpane-active")).toBeNull();
    expect(screen.getByTestId("plan-detail-cases-functional").closest(".ant-tabs-tabpane-active")).toBeNull();
  });
});

describe("D1070 计划列表「查看报告」深链 ?tab=reports", () => {
  it("带 ?tab=reports 进页 → 报告页签激活；点回关联用例 → tab 参数摘掉、默认页激活", async () => {
    mockBackend();
    renderPage("/plans/p1?tab=reports");
    await waitFor(() => expect(screen.getByTestId("plan-detail-reports")).toBeTruthy());
    expect(screen.getByTestId("plan-detail-reports").closest(".ant-tabs-tabpane-active")).toBeTruthy();
    expect(screen.getByTestId("plan-detail-links").closest(".ant-tabs-tabpane-active")).toBeNull();
    // 深链进报告页时功能页签还没被点开（懒挂）→ 用 queryByTestId 断「不在激活页」。
    expect(screen.queryByTestId("plan-detail-cases-functional")).toBeNull();
    fireEvent.click(within(screen.getByTestId("plan-detail-tabs")).getByTestId("plan-tab-links"));
    await waitFor(() => expect(
      screen.getByTestId("plan-detail-links").closest(".ant-tabs-tabpane-active")).toBeTruthy());
  });

  it("非法 tab 值回落默认页（不钉在空页签上）", async () => {
    mockBackend();
    renderPage("/plans/p1?tab=nope");
    // D1150：默认页 = 功能测试用例（不再是关联用例），而且真的取到了这类数据。
    await waitFor(() => expect(
      screen.getByTestId("plan-detail-cases-functional").closest(".ant-tabs-tabpane-active")).toBeTruthy());
    expect(await screen.findByTestId("plan-case-row-lkF")).not.toBeNull();
    expect(screen.getByTestId("plan-detail-links").closest(".ant-tabs-tabpane-active")).toBeNull();
  });
});

describe("D300 关联用例按类型看（后端过滤，不是本地分组）", () => {
  it("七格里六个类型都在，角标来自 /status；点「场景用例」请求带 subject_type，空态说清是这一类没有", async () => {
    mockBackend();
    await renderSettled();
    const bar = screen.getByTestId("plan-link-type");
    for (const t of ["all", "functional_case", "api_case", "scenario", "ui_case", "adb_case", "perf_case"]) {
      expect(within(bar).getByTestId("plan-link-type-" + t)).toBeTruthy();
    }
    // 角标读 /status 的 links（fixture 里 2 条 api_case），不是拿一页行数现编
    expect(within(bar).getByTestId("plan-link-type-api_case").textContent).toContain("2");
    expect(within(bar).getByTestId("plan-link-type-scenario").textContent).toContain("0");

    const before = gets("/case-links").length;
    fireEvent.click(within(bar).getByTestId("plan-link-type-scenario"));
    await waitFor(() => expect(gets("/case-links").length).toBe(before + 1));
    const q = new URLSearchParams(gets("/case-links").at(-1)!.url.split("?")[1] ?? "");
    expect(q.get("subject_type")).toBe("scenario");
    // 空态必须说「这一类没有」——画「还没有关联，点右上角「加关联」」会把过滤读成全空计划
    await waitFor(() => expect(
      screen.getByText("这个类型在计划里还没有用例（切到「全部」看其他类型）")).toBeTruthy());

    // 切回「全部」：参数下线、行回来
    fireEvent.click(within(bar).getByTestId("plan-link-type-all"));
    await waitFor(() => expect(screen.getByTestId("plan-link-row-lk1")).toBeTruthy());
    const back = new URLSearchParams(gets("/case-links").at(-1)!.url.split("?")[1] ?? "");
    expect(back.has("subject_type")).toBe(false);
  });

  it("换类型把页码退回第 1 页（第 3 页时切类型 → 请求 current=1）", async () => {
    mockBackend();
    await renderSettled();
    clickPage(3);
    await waitFor(() => expect(screen.getByTestId("plan-link-row-lkZ")).toBeTruthy());

    fireEvent.click(screen.getByTestId("plan-link-type-api_case"));
    await waitFor(() => expect(
      new URLSearchParams(gets("/case-links").at(-1)!.url.split("?")[1] ?? "").get("subject_type"))
      .toBe("api_case"));
    // 停在第 3 页切类型会撞一个「过滤后只剩 3 条、你要看第 3 页」的空屏——页码与过滤必须同时重置
    expect(new URLSearchParams(gets("/case-links").at(-1)!.url.split("?")[1] ?? "")
      .get("current")).toBe("1");
  });

  it("按类型看时排序把手不摆：子集内部的相对序回到「全部」没有答案", async () => {
    mockBackend({ linksOnOnePage: true });
    await renderSettled();
    expect(screen.getByTestId("plan-link-up-lk2")).toBeTruthy(); // 整页装得下 → 把手在
    fireEvent.click(screen.getByTestId("plan-link-type-api_case"));
    await waitFor(() => expect(
      new URLSearchParams(gets("/case-links").at(-1)!.url.split("?")[1] ?? "").get("subject_type"))
      .toBe("api_case"));
    expect(screen.queryByTestId("plan-link-up-lk2")).toBeNull();
  });
});

describe("D300 加关联时与类型过滤对齐", () => {
  it("正在看「场景用例」时加了一条接口用例 → 过滤切到接口用例，新行不再被过滤藏起来", async () => {
    mockBackend();
    await renderSettled();
    fireEvent.click(screen.getByTestId("plan-link-type-scenario"));
    await waitFor(() => expect(
      screen.getByText("这个类型在计划里还没有用例（切到「全部」看其他类型）")).toBeTruthy());

    fireEvent.click(screen.getByTestId("plan-link-create"));
    await waitFor(() => expect(screen.getByTestId("plan-picker-row-c1")).not.toBeNull());
    fireEvent.click(screen.getByTestId("plan-picker-row-c1"));
    fireEvent.click(screen.getByTestId("plan-picker-submit"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST"
      && c.url.startsWith("/api/v1/plans/p1/case-links"))).toBe(true));

    // 加完不该停在「场景用例」的空态（那会被读成没加上）——过滤跟着切到 api_case
    await waitFor(() => expect(screen.getByTestId("plan-link-row-lk1")).toBeTruthy());
    const last = gets("/case-links").at(-1)!;
    expect(new URLSearchParams(last.url.split("?")[1] ?? "").get("subject_type")).toBe("api_case");
    // 一次写动作只该有一条读请求（切类型已经会重取，不许再叠一次 loadLinks——
    // 两路同时触发会让「加一条」付出两次分页查询，且其中一次的响应可能先到、覆盖后到的）
    const postAt = calls.findIndex((c) => c.method === "POST"
      && c.url.startsWith("/api/v1/plans/p1/case-links"));
    expect(postAt).toBeGreaterThanOrEqual(0);
    expect(calls.slice(postAt).filter((c) => c.method === "GET"
      && c.url.includes("/case-links")).length).toBe(1);
  });
});

// ── D306：停用的 UI 用例拒绝入列（业主定调「停用 = 拒绝入列」） ──────────────────
// 后端 plan_link_create 的 _subject 会给 409 subject_disabled（test_d183_plan_links.py 钉）；
// 前端这层的义务是**别让用户白点一次**：行上标「已停用」，选中后在提交按钮上方说明原因。
describe("D306 停用用例在关联选择器里先标出来", () => {
  const UI_CASES = [
    { id: "u-on", project_id: "p1", module_id: null, name: "启用的UI用例", priority: "P2",
      enabled: true, owner_id: null, project_public: true, status: "normal", step_count: 0,
      last_run_at: null, last_run_status: null, updated_by: null, created_at: null,
      updated_at: null, issues: [] },
    { id: "u-off", project_id: "p1", module_id: null, name: "停用的UI用例", priority: "P2",
      enabled: false, owner_id: null, project_public: true, status: "normal", step_count: 0,
      last_run_at: null, last_run_status: null, updated_by: null, created_at: null,
      updated_at: null, issues: [] },
  ];

  it("停用行带「已停用」标签；选中后出现「挂入会被拒绝」的说明；启用行没有标签", async () => {
    mockBackend({ uiCases: UI_CASES });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-link-create")).not.toBeNull());
    fireEvent.click(screen.getByTestId("plan-link-create"));
    await screen.findByTestId("plan-picker-type");
    // 切到 UI 用例类型（默认 api_case）
    openSelectByTestId("plan-picker-type");
    await clickOption("UI 用例（ui_case）");
    await waitFor(() => expect(screen.getByTestId("plan-picker-row-u-off")).not.toBeNull());

    // ① 停用行有标签，启用行没有——标签挂行不挂列表（否则整屏都是「已停用」）
    expect(screen.getByTestId("plan-picker-disabled-u-off").textContent).toContain("已停用");
    expect(screen.queryByTestId("plan-picker-disabled-u-on")).toBeNull();

    // ② 选中停用行 → 出现说明；换选启用行 → 说明消失（不是一次性 latch）
    fireEvent.click(screen.getByTestId("plan-picker-row-u-off"));
    await waitFor(() => expect(screen.getByTestId("plan-picker-disabled-note")).not.toBeNull());
    expect(screen.getByTestId("plan-picker-disabled-note").textContent).toContain("拒绝");
    fireEvent.click(screen.getByTestId("plan-picker-row-u-on"));
    await waitFor(() => expect(screen.queryByTestId("plan-picker-disabled-note")).toBeNull());
  });
});

// ── D342：计划脑图（作用域树，只批状态不新开结构写）────────────────────────
describe("D342 计划脑图", () => {
  it("脑图页签挂作用域树：孤例进未分类，批结论走 executeFunctional（写键 link_id）", async () => {
    mockBackend();
    renderPage();
    // 页签（forceRender）在场，切过去看树
    fireEvent.click(await screen.findByTestId("plan-tab-minder"));
    // 作用域树来自 /functional-minder（GET 一条）：模块挂两条、孤例进「未分类用例」
    await waitFor(() => expect(screen.getByTestId("minder-module-mod1")).not.toBeNull());
    expect(gets("/plans/p1/functional-minder")).toHaveLength(1);
    expect(screen.getByTestId("minder-unfiled")).not.toBeNull();
    expect(screen.getByTestId("minder-case-fc9")).not.toBeNull();
    // 结论徽标直读 case.result：login=passed→通过；order 未执行→「未执行」
    expect(screen.getByTestId("plan-minder-badge-lkF").textContent).toContain("通过");
    expect(screen.getByTestId("minder-case-badge-fc2").textContent).toContain("未执行");
    // 可写角色：树上「批结论」钮在场，点开选「通过」→ POST /functional-cases/execute 带 link_id
    fireEvent.click(screen.getByTestId("minder-case-mark-fc2"));
    const markSel = await screen.findByTestId("plan-minder-mark-lkF2");
    fireEvent.mouseDown(markSel.querySelector(".ant-select-selector") as Element);
    await clickOption("通过");
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST"
        && x.url === "/api/v1/plans/p1/functional-cases/execute");
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({ project_id: "p1", link_ids: ["lkF2"], result: "pass" });
    });
  });

  it("READONLY：脑图只读——树上「批结论」钮不渲染（徽标照画）", async () => {
    useAuth.setState({ project: READONLY_PROJECT });
    mockBackend();
    renderPage();
    fireEvent.click(await screen.findByTestId("plan-tab-minder"));
    await waitFor(() => expect(screen.getByTestId("minder-case-fc1")).not.toBeNull());
    // 只读用户没有结构写入口：任何一条用例叶都不给「批结论」钮
    expect(screen.queryByTestId("minder-case-mark-fc1")).toBeNull();
    expect(screen.queryByTestId("minder-case-mark-fc2")).toBeNull();
    // 正对照：徽标（读信息）照常画
    expect(screen.getByTestId("plan-minder-badge-lkF")).not.toBeNull();
  });
});

// ── G02 / G03 共用小工具 ────────────────────────────────────────────────────
/** 点开设定类型的页签并等首轮数据落地。懒挂 ⇒ 点击前卡片根本不在 DOM，
 *  findByTestId 本身就是「已挂载」的同步点；再等 spin 收（请求失败时 spin 也要收）。 */
async function openCaseTab(type: string): Promise<HTMLElement> {
  fireEvent.click(await screen.findByTestId("plan-tab-case-" + type));
  const card = await screen.findByTestId("plan-detail-cases-" + type);
  await waitFor(() => expect(card.querySelector(".ant-spin-spinning")).toBeNull());
  return card;
}
/** 缺读位时页签画的是告警条、不是 SectionCard（caseTabs.tsx:193 整块不演空表），
 *  所以权限门这条腿不能用 openCaseTab——它等的卡片在这种权限形态下根本不挂。 */
async function openCaseTabNoRead(type: string): Promise<void> {
  fireEvent.click(await screen.findByTestId("plan-tab-case-" + type));
  await screen.findByTestId("plan-detail-cases-noread-" + type);
}
async function openSummaryTab(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByTestId("plan-tab-summary"));
  const card = await screen.findByTestId("plan-detail-summary");
  await waitFor(() => expect(card.querySelector(".ant-spin-spinning")).toBeNull());
  return card;
}
const qsOf = (url: string): URLSearchParams =>
  new URLSearchParams(url.slice(url.indexOf("?") + 1));

// ── G02：五个类型页签（一份实现、词表镜像、懒挂、服务端 LIKE）────────────────
describe("G02 类型页签：懒挂与请求形状 / 服务端关键词", () => {
  it("未点开的页签零请求；点开恰好一条默认形状（size=50 无 cursor）；join 与脚注", async () => {
    mockBackend();
    await renderSettled();
    // D1150：进页默认激活「功能测试用例」→ 它那一条是进页就该取的（真数据已渲染）；
    // 其余 4 个类型页签仍懒挂，没点开连请求都不发（进页扇出不许从 5 条膨胀）。
    expect(gets("/plans/p1/cases")).toHaveLength(1);
    expect(qsOf(gets("/plans/p1/cases")[0].url).get("type")).toBe("functional");
    expect(await screen.findByTestId("plan-case-row-lkF")).not.toBeNull();
    expect(screen.getByTestId("plan-detail-cases-functional").textContent).toContain("共 3 条");
    expect(gets("/plans/p1/report-preview")).toHaveLength(0);
    // 页签文案 = PLAN_TYPE_TABS 的 label（配对/键序由 ㉑ 门钉，这里只验渲染接线）。
    // D1230：顶级页签只有 4 个类型（场景用例是接口页内分段，不在顶栏）；其文案取自同一词表。
    for (const t of PLAN_TYPE_TABS.filter((x) => x.type !== "api_scenario")) {
      expect(screen.getByTestId("plan-tab-case-" + t.type).textContent).toBe(t.label);
    }
    // R2 D833：页签文案对齐 MS（「报告统计」）；卡片标题仍叫「报告统计预览」，不动。
    expect(screen.getByTestId("plan-tab-summary").textContent).toBe("报告统计");
    await openCaseTab("api");
    // D1230：接口页内的分段器（接口用例 | 场景用例）就挂在当前 pane 里。
    expect(screen.getByTestId("plan-case-type-seg")).toBeTruthy();
    expect(screen.getByTestId("plan-tab-case-api_scenario").textContent).toBe("场景用例");
    const cs = gets("/plans/p1/cases");
    expect(cs).toHaveLength(2);
    // 形状逐参数：分页页码制（current/size，后端 PlanCasesByTypeIn 无 cursor）；
    // size=50 是后端默认值，不是前端拍脑袋。
    const q = qsOf(cs.at(-1)!.url);
    expect([...q.entries()].sort()).toEqual(
      [["current", "1"], ["project_id", "p1"], ["size", "50"], ["type", "api"]]);
    expect(cs[0].url).not.toContain("cursor=");
    const card = screen.getByTestId("plan-detail-cases-api");
    expect(within(card).getByTestId("plan-case-row-lkA1").textContent).toBe("接口用例A");
    // 环境列两句话：有覆盖画短 id 生码（名称清单是关联页签的事），没覆盖说人话。
    expect(within(card).getByTestId("plan-case-env-lkA2").textContent).toBe("e1");
    expect(within(card).getByTestId("plan-case-env-lkA1").textContent).toBe(ENV_INHERIT);
    // join 口径 ②：本腿 status 只报 lk1/lk2，lkA* join 不上 → 「—」（unknown），绝不现算。
    expect(within(card).getByTestId("plan-link-result-lkA1").getAttribute("data-result")).toBe("unknown");
    expect(within(card).getByTestId("plan-link-result-lkA1").textContent).toBe("—");
    // 诚实脚注：adb_case 不在页签词表（后端映射表里就没有它），指路关联页签分段器。
    expect(within(card).getByText(/ADB 用例可挂进计划但没有对应类型页签/)).not.toBeNull();
    // 点开第二个只发自己那条（各自独立的数据面，不是一点全拉）。
    await openCaseTab("api_scenario");
    expect(gets("/plans/p1/cases")).toHaveLength(3);
    expect(qsOf(gets("/plans/p1/cases").at(-1)!.url).get("type")).toBe("api_scenario");
    expect(screen.getByTestId("plan-case-row-lkS1").textContent).toBe("结算主链路");
  });

  it("关键词是服务端 LIKE：回车才提交且恰好一条、trim 后上 wire；清空后 URL 无 keyword", async () => {
    mockBackend();
    renderPage();
    await openCaseTab("api");
    await waitFor(() => expect(screen.getByTestId("plan-case-row-lkA1")).not.toBeNull());
    const input = screen.getByTestId("plan-case-kw-api");
    fireEvent.change(input, { target: { value: "  接口用例A  " } });
    // 输入过程不发请求：每敲一发 LIKE 不是搜索，是刷屏。
    // D1150：1 = 进页默认功能页得那条 + 点开接口页那条；输入时不涨。
    expect(gets("/plans/p1/cases")).toHaveLength(2);
    fireEvent.keyDown(input, { key: "Enter", code: "Enter", keyCode: 13, which: 13 });
    fireEvent.keyUp(input, { key: "Enter", code: "Enter" });
    await waitFor(() => expect(gets("/plans/p1/cases")).toHaveLength(3));
    const q = qsOf(gets("/plans/p1/cases").at(-1)!.url);
    expect(q.get("keyword")).toBe("接口用例A"); // trim 上 wire（桩按真值 LIKE，带空格必筛空）
    expect(q.get("current")).toBe("1"); // 换筛选回第 1 页
    // 过滤后 total 是缩分母：「共 1 条」是真话（不是筛前 2）。
    await waitFor(() => expect(screen.getByTestId("plan-detail-cases-api").textContent).toContain("共 1 条"));
    expect(screen.getByTestId("plan-case-row-lkA1")).not.toBeNull();
    expect(screen.queryByTestId("plan-case-row-lkA2")).toBeNull();
    // 筛空：空态说「当前筛选下没有」，不是「计划里没这一类」——两种「空」分开。
    fireEvent.change(input, { target: { value: "不存在的名字" } });
    fireEvent.keyDown(input, { key: "Enter", code: "Enter", keyCode: 13, which: 13 });
    fireEvent.keyUp(input, { key: "Enter", code: "Enter" });
    expect(await screen.findByText("当前筛选下没有这一类用例（清空关键词看全部）")).toBeTruthy();
    expect(screen.getByTestId("plan-detail-cases-api").textContent).toContain("共 0 条");
    // 清空：qs() 丢空串 → URL 里根本没有 keyword 参数（不是 keyword=）。
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.keyDown(input, { key: "Enter", code: "Enter", keyCode: 13, which: 13 });
    fireEvent.keyUp(input, { key: "Enter", code: "Enter" });
    await waitFor(() => expect(gets("/plans/p1/cases")).toHaveLength(5));
    expect(gets("/plans/p1/cases").at(-1)!.url).not.toContain("keyword");
    expect(screen.getByTestId("plan-case-row-lkA2")).not.toBeNull();
  });

  // 缺口①（2026-12-17）：功能页签的只读模块过滤。这一节断的是**module_id 进了主表请求**
  // （/plans/p1/cases 的 query），不是组件里那个 state——开关对了但没进 wire 是本任务最可能
  // 的失效形状：表看起来筛过了，而「共 N 条」是服务端按全量报的，只有 URL 能证伪。
  it("功能页签选父模块 ⇒ 主表带 module_id 且含子树用例；选叶子 ⇒ 只自己；清掉 ⇒ 键不发", async () => {
    mockBackend();
    renderPage();
    await openCaseTab("functional");
    // 进功能页签：模块树被拉一次（只读过滤轴的数据源），主表先画全量三条。
    await waitFor(() => expect(gets("/functional-modules/tree")).toHaveLength(1));
    await waitFor(() => expect(screen.getByTestId("plan-case-row-lkF3")).not.toBeNull());
    expect(screen.getByTestId("plan-detail-cases-functional").textContent).toContain("共 3 条");
    // 选中父模块「结算」(mod-root)：子树 = root + child ⇒ fc1(root)+fc2(child)，不含 fc3(other)。
    const tree = screen.getByTestId("plan-case-module-functional");
    fireEvent.mouseDown(tree.querySelector(".ant-select-selector") as Element);
    const rootOpt = await screen.findByTitle("结算");
    fireEvent.click(rootOpt);
    await waitFor(() => {
      const cs = gets("/plans/p1/cases").filter((c) => qsOf(c.url).get("type") === "functional");
      expect(qsOf(cs.at(-1)!.url).get("module_id")).toBe("mod-root");
    });
    await waitFor(() => expect(screen.getByTestId("plan-case-row-lkF")).not.toBeNull());
    await waitFor(() => expect(screen.getByTestId("plan-case-row-lkF2")).not.toBeNull());
    expect(screen.queryByTestId("plan-case-row-lkF3")).toBeNull(); // other 分支不在 root 子树
    expect(screen.getByTestId("plan-detail-cases-functional").textContent).toContain("共 2 条");
    // 选叶子「下单」(mod-child)：只 fc2。
    fireEvent.mouseDown(tree.querySelector(".ant-select-selector") as Element);
    const childOpt = await screen.findByTitle("下单");
    fireEvent.click(childOpt);
    await waitFor(() => {
      const cs = gets("/plans/p1/cases").filter((c) => qsOf(c.url).get("type") === "functional");
      expect(qsOf(cs.at(-1)!.url).get("module_id")).toBe("mod-child");
    });
    await waitFor(() => expect(screen.getByTestId("plan-case-row-lkF2")).not.toBeNull());
    expect(screen.queryByTestId("plan-case-row-lkF")).toBeNull(); // root 不是 child 子树
    expect(screen.queryByTestId("plan-case-row-lkF3")).toBeNull();
    expect(screen.getByTestId("plan-detail-cases-functional").textContent).toContain("共 1 条");
    // 「全部模块」= 不传 module_id：首拉（moduleFilter=null）那条请求就没有 module_id 键。
    // （allowClear 的 × 在 jsdom 里要 hover 才挂载、点不稳，清除腿改由「清除筛选」按钮那条
    //  空态把手覆盖——它是真 Button，jsdom 点得动；这里只钉「不选 = 不带键」这条诚实口径。）
    const firstFunc = gets("/plans/p1/cases").find(
      (c) => qsOf(c.url).get("type") === "functional" && !qsOf(c.url).has("module_id"));
    expect(firstFunc).not.toBeUndefined();
  });

  it("模块过滤入口只在功能页签渲染；接口页签无入口（诚实：不画一个用不上的选择器）", async () => {
    mockBackend();
    renderPage();
    await openCaseTab("functional");
    await waitFor(() => expect(gets("/functional-modules/tree")).toHaveLength(1));
    expect(screen.getByTestId("plan-case-module-functional")).not.toBeNull();
    // 切到接口页签：模块入口不渲染，且接口页签零模块树请求（懒挂纪律同 G02）。
    await openCaseTab("api");
    expect(screen.queryByTestId("plan-case-module-api")).toBeNull();
    expect(gets("/functional-modules/tree")).toHaveLength(1); // 没因为切页签再拉
  });

  it("模块树加载失败 ⇒ 错误条 + 重试真重发；不静默吞成「没有模块」", async () => {
    mockBackend({ moduleTreeFail: true });
    renderPage();
    await openCaseTab("functional");
    // 错误条上屏（诚实：取不到 ≠ 没有），且带原地重试把手。
    expect(await screen.findByTestId("plan-case-module-error-functional")).not.toBeNull();
    const before = gets("/functional-modules/tree").length;
    fireEvent.click(screen.getByTestId("plan-case-module-retry-functional"));
    await waitFor(() => expect(gets("/functional-modules/tree").length).toBe(before + 1));
  });
});

// ── ㉔ F-5：只看指派给我的（服务端谓词，前端只发一个 flag）─────────────────────
// 这一节断的是**请求发出去了没有**，不是组件里那个 bool。开关的状态对了但没进 query 是本
// 任务最可能的失效形状：表看起来筛过了（前端把别人的行留着），而「共 N 条」是服务端按
// 全量报的——数字与表对不上，正是裁定要避免的那句谎，只有 URL 能证伪。
describe("㉔ F-5 只看指派给我的：flag 上 wire / 筛后分母 / 空态两条件都认", () => {
  it("勾上 → 请求带 mine_only=true 且只剩指派给我那条，「共 1 条」跟着缩；再点掉 → 整个键不发", async () => {
    mockBackend();
    renderPage();
    await openCaseTab("api");
    await waitFor(() => expect(screen.getByTestId("plan-case-row-lkA1")).not.toBeNull());
    // 默认关：缺省视图不发这个键（关掉时发 mine_only=false 会把默认请求形状改掉）。
    expect(gets("/plans/p1/cases").at(-1)!.url).not.toContain("mine_only");
    const box = screen.getByTestId("plan-case-mine-api");
    // testid 落在 <input type=checkbox> 上（antd 把 rest props 透给 input），文案在 label 里。
    expect(box.closest("label")?.textContent).toContain("只看指派给我的");
    fireEvent.click(box);
    // D1150：首拉功能页 1 + 点开接口页 1 + 勾上 1 = 3。
    await waitFor(() => expect(gets("/plans/p1/cases")).toHaveLength(3));
    const q = qsOf(gets("/plans/p1/cases").at(-1)!.url);
    expect(q.get("mine_only")).toBe("true"); // qs() 把 true 变成 "true"，后端 Pydantic 认这个拼法
    expect(q.get("current")).toBe("1"); // 换筛选回第 1 页（与关键词同口径）
    expect(q.get("type")).toBe("api"); // 没顺手把别的谓词弄丢
    await waitFor(() => expect(screen.getByTestId("plan-detail-cases-api").textContent).toContain("共 1 条"));
    expect(screen.getByTestId("plan-case-row-lkA1")).not.toBeNull(); // executor_id=u1 = 当前用户
    expect(screen.queryByTestId("plan-case-row-lkA2")).toBeNull(); // u2 那条不是我的
    // 反向对照：把谓词恒真写死的实现过不了这一步（同案 Reviews 的「我关注的」同款对照）。
    fireEvent.click(box);
    await waitFor(() => expect(gets("/plans/p1/cases")).toHaveLength(4));
    const back = qsOf(gets("/plans/p1/cases").at(-1)!.url);
    expect(back.has("mine_only")).toBe(false); // 不是 mine_only=false
    await waitFor(() => expect(screen.getByTestId("plan-case-row-lkA2")).not.toBeNull());
    expect(screen.getByTestId("plan-detail-cases-api").textContent).toContain("共 2 条");
  });

  it("切换归第 1 页：停在第 2 页时勾上，发出去的是 current=1（否则落在无关切片）", async () => {
    // 120 条 = 50/页三页；桩按 current/size 真切片，所以「停在第 2 页」是可测的事实。
    mockBackend({ manyCases: 120 });
    renderPage();
    const card = await openCaseTab("api");
    await waitFor(() => expect(screen.getByTestId("plan-case-row-lkM1")).not.toBeNull());
    const pager = within(card).getByTestId("list-pager");
    fireEvent.click(pager.querySelector(".ant-pagination-item-2 a") as Element);
    await waitFor(() => expect(qsOf(gets("/plans/p1/cases").at(-1)!.url).get("current")).toBe("2"));
    fireEvent.click(within(card).getByTestId("plan-case-mine-api"));
    // D1150：4 = 首拉功能页 + 首拉接口页 + 翻到第 2 页 + 勾上开关（翻页自己也发一条）。
    await waitFor(() => expect(gets("/plans/p1/cases")).toHaveLength(4));
    const q = qsOf(gets("/plans/p1/cases").at(-1)!.url);
    expect(q.get("mine_only")).toBe("true");
    expect(q.get("current")).toBe("1"); // 换筛选必归第 1 页（与关键词同口径）
    // 筛后 60 条（120 条里一半指派给我）：分母跟着缩，页脚说的是筛后的数。
    await waitFor(() => expect(within(card).getByTestId("list-pager").textContent).toContain("共 60 条"));
  });

  it("开关开着且关键词为空：空态不提「清空关键词」，清除筛选一把关掉两个条件", async () => {
    // api_scenario 那条 lkS1 没指派任何人 → 开着开关就是空表（「未指派」不等于「我的」）。
    mockBackend();
    renderPage();
    await openCaseTab("api"); // D1230：场景用例在接口页内分段器里，先点开接口页才有这枚按钮。
    const card = await openCaseTab("api_scenario");
    await waitFor(() => expect(screen.getByTestId("plan-case-row-lkS1")).not.toBeNull());
    fireEvent.click(within(card).getByTestId("plan-case-mine-api_scenario"));
    await waitFor(() => expect(within(card).queryByTestId("plan-case-row-lkS1")).toBeNull());
    // 输入框本来是空的，那句「清空关键词看全部」会指着一个空控件让用户清它 —— 撒谎。
    expect(screen.getByTestId("plan-case-kw-api_scenario").getAttribute("value")).toBe("");
    const empty = await screen.findByText("当前筛选下没有这一类用例（关掉「只看指派给我的」看全部）");
    expect(empty.textContent).not.toContain("清空关键词");
    expect(within(card).getByText(/当前筛选下没有/)).toBeTruthy(); // 冻结开头逐字在场
    // 把手说「清除筛选」就得清掉全部：点完两个条件都不在请求里了。
    fireEvent.click(within(card).getByTestId("plan-case-clear-api_scenario"));
    // D1150：1（默认功能页首拉）+ 1（点开接口页）+ 1（点开场景分段）+ 1（勾上）+ 1（清除）= 5。
    await waitFor(() => expect(gets("/plans/p1/cases").length).toBe(5));
    const q = qsOf(gets("/plans/p1/cases").at(-1)!.url);
    expect(q.has("mine_only")).toBe(false);
    expect(q.has("keyword")).toBe(false);
    expect(q.get("current")).toBe("1");
    await waitFor(() => expect(within(card).getByTestId("plan-case-row-lkS1")).not.toBeNull());
  });

  it("两个条件都活着：空态把两个都提出来，一个都不藏", async () => {
    mockBackend();
    renderPage();
    const card = await openCaseTab("api");
    await waitFor(() => expect(screen.getByTestId("plan-case-row-lkA1")).not.toBeNull());
    fireEvent.click(within(card).getByTestId("plan-case-mine-api"));
    // D1150：首拉功能页 1 + 点开接口页 1 + 勾上 1 = 3。
    await waitFor(() => expect(gets("/plans/p1/cases")).toHaveLength(3));
    const input = screen.getByTestId("plan-case-kw-api");
    fireEvent.change(input, { target: { value: "不存在的名字" } });
    fireEvent.keyDown(input, { key: "Enter", code: "Enter", keyCode: 13, which: 13 });
    fireEvent.keyUp(input, { key: "Enter", code: "Enter" });
    const empty = await screen.findByText(
      "当前筛选下没有这一类用例（关掉「只看指派给我的」并清空关键词看全部）");
    expect(empty.textContent).toContain("只看指派给我的");
    expect(empty.textContent).toContain("清空关键词");
  });
});

describe("G02 类型页签：空态 / 失败 / 摘除 / 功能页人工结论", () => {
  it("首访空表：EmptyState 指路关联页签 + 「共 0 条」是查无数据的真话；错误腿画后端原话", async () => {
    mockBackend();
    renderPage();
    await openCaseTab("ui");
    // total=0（不是 null）→ 分页器大方画「共 0 条」；空态说的是「这一类还没有」。
    expect(await screen.findByText("这一类在计划里还没有用例（去「关联用例」页签加关联）")).toBeTruthy();
    expect(screen.getByTestId("plan-detail-cases-ui").textContent).toContain("共 0 条");
  });

  it("503：错误条逐字回后端原话 + 空态改口「原因见上方错误条」（失败不演空表）", async () => {
    mockBackend({ casesFail: true });
    renderPage();
    // D1150：进页默认激活「功能测试用例」→ 首拉 503 落在这张卡上（不再自己点开 performance）。
    await openCaseTab("functional");
    expect(await screen.findByTestId("plan-detail-cases-error-functional")).toBeTruthy();
    expect(screen.getByTestId("plan-detail-cases-functional").textContent)
      .toContain("类型服务暂不可用：分片超时"); // ApiErr.message 原话，不翻译
    // 空态改口只说「原因见上方错误条」——D417 追加裁定把「点右上角『刷新』重试」那句指路
    // 换成了原地「重试」把手（caseTabs.tsx:223-227）。指路句不配把手是这条门的现行违规，
    // 所以这里钉的是**把手真能重发**，而不是那句已经被判违规的话。
    expect(screen.getByText("没取到这一类用例——原因见上方错误条")).toBeTruthy();
    // 失败把数据清干净再挂错误：不许在空/旧行上盖一条「加载失败」。
    expect(screen.queryByTestId("plan-case-row-lkA1")).toBeNull();
    // 原地「重试」不是装饰：点下去真发第二次请求，错误条随之消失（桩第二次放行）。
    const casesCalls = calls.filter((c) => c.url.startsWith("/api/v1/plans/p1/cases")).length;
    fireEvent.click(screen.getByTestId("plan-case-retry-functional"));
    await waitFor(() => expect(
      calls.filter((c) => c.url.startsWith("/api/v1/plans/p1/cases")).length,
    ).toBe(casesCalls + 1));
    await waitFor(() => expect(screen.queryByTestId("plan-detail-cases-error-functional")).toBeNull());
  });

  it("接口行只剩摘除一个把手 → 不套 ⋯（§3.1 单动作不合并）；DELETE body 恰 {project_id}，确认后重拉本页与状态", async () => {
    mockBackend();
    renderPage();
    await openCaseTab("api");
    await waitFor(() => expect(screen.getByTestId("plan-case-row-lkA1")).not.toBeNull());
    // 非功能行 actCount=1（只有摘除）：画裸按钮，没有 RowActions 壳。
    // D1150：默认激活的功能页签也有自己的 ⋯ 行菜单（还挂在 DOM 里，只是隐藏），
    // 所以这条「没有 RowActions 壳」必须限定在接口卡片内断。
    expect(within(screen.getByTestId("plan-detail-cases-api"))
      .queryByTestId("plan-case-row-actions-more")).toBeNull();
    const before = gets("/plans/p1/cases").length;
    fireEvent.click(screen.getByTestId("plan-case-remove-lkA1"));
    fireEvent.click(await screen.findByTestId("plan-case-remove-ok"));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE"
      && c.url.startsWith("/api/v1/plans/p1/case-links/lkA1"))).toBe(true));
    const d = calls.find((c) => c.method === "DELETE" && c.url.includes("case-links/lkA1"))!;
    expect(d.body).toEqual({ project_id: "p1" }); // 后端从 body 读，缺了是 422
    await waitFor(() => expect(gets("/plans/p1/cases").length).toBe(before + 1));
    await waitFor(() => expect(gets("/plans/p1/status").length).toBe(2)); // 分母变了要重取
  });

  it("功能页：结论走 /functional-cases 精确四值 + 主操作记录结论/⋯ 历史；执行 body 恰三键；历史抽屉共 12 条", async () => {
    mockBackend();
    renderPage();
    await openCaseTab("functional");
    // 精确四值来源独立：结论列拉 /functional-cases（size=200 上限，join 键 link_id）。
    await waitFor(() => expect(gets("/plans/p1/functional-cases?")).toHaveLength(1));
    expect(gets("/plans/p1/functional-cases?").at(-1)!.url).toContain("size=200");
    // fixture {result:"pass", updated_at:null} 没带 executed → 诚实画「未执行」，
    // 不拿 result 字段反推执行过（后端没答 executed 就不演）。
    const cell = screen.getByTestId("plan-func-result-lkF");
    expect(cell.getAttribute("data-result")).toBe("none");
    expect(cell.textContent).toBe("未执行");
    // 功能行 actCount=3 → RowActions：主操作是「记录结论」，历史/摘除进 ⋯。
    expect(screen.getByTestId("plan-func-exec-lkF")).not.toBeNull();
    await openCaseRowMenu("lkF", "plan-func-history-lkF");
    // 执行：默认 pass，body 恰 {project_id, link_ids, result}——comment 空串被丢，不是空串上 wire。
    fireEvent.click(screen.getByTestId("plan-func-exec-lkF"));
    await screen.findByTestId("plan-func-exec-modal");
    fireEvent.click(await screen.findByTestId("plan-func-exec-ok"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST"
        && x.url === "/api/v1/plans/p1/functional-cases/execute");
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({ project_id: "p1", link_ids: ["lkF"], result: "pass" });
    });
    // 成功后本页重取 + 状态卡重取（结论与两率同源不同出口）。
    await waitFor(() => expect(gets("/plans/p1/cases").length).toBe(2));
    await waitFor(() => expect(gets("/plans/p1/status").length).toBe(2));
    // 历史抽屉：本页签没拉成员名单 → 执行人画短 id 生码（这条腿断抽屉真的挂得上）。
    await openCaseRowMenu("lkF", "plan-func-history-lkF");
    fireEvent.click(screen.getByTestId("plan-func-history-lkF"));
    expect(await screen.findByTestId("plan-func-history-table")).toBeTruthy();
    expect(document.body.textContent).toContain("共 12 条");
  });
});

describe("G02/G03 权限门：缺位整块不演空屏、零请求", () => {
  it("缺 link:read：五页签各自明说 + 零 /cases；缺 report:read：预览明说 + 零 /report-preview；计划读照常", async () => {
    useAuth.setState({ project: { ...PROJECT, my_role: "MEMBER",
      my_perms: ["testplan:plan:read", "-system:*"] } });
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-detail-status-card")).not.toBeNull());
    await openCaseTabNoRead("api");
    expect(screen.getByTestId("plan-detail-cases-noread-api")).not.toBeNull();
    // 门在 effect：缺位时连 GET 都没发过，不是发了不画（正对照下面 /plans/p1? =1）。
    expect(gets("/plans/p1/cases")).toHaveLength(0);
    fireEvent.click(await screen.findByTestId("plan-tab-summary"));
    await screen.findByTestId("plan-detail-summary-noread");
    expect(gets("/plans/p1/report-preview")).toHaveLength(0);
    expect(gets("/plans/p1?")).toHaveLength(1);
    expect(gets("/plans/p1/status")).toHaveLength(1);
  });
});

// ── ㉓ G03 收尾：预览页的报告总结块（三态 / 写门 / PATCH / 回包写回不重取） ──
describe("G03 报告总结（预览页）", () => {
  it("㉓ null 与 \"\" 的 data-state 与文案都分家；缺键与 null 同画 unset", async () => {
    mockBackend({ summary: null });
    renderPage();
    await openSummaryTab();
    const nullLeg = screen.getByTestId("plan-preview-summary-text");
    expect(nullLeg.getAttribute("data-state")).toBe("unset");
    const nullCopy = nullLeg.textContent ?? "";
    expect(nullCopy).toContain("还没人写");
    cleanup();

    // 同一个「空」的另一半：塌回上一句就是折叠后端保住的区分。
    mockBackend({ summary: "" });
    renderPage();
    await openSummaryTab();
    const emptyLeg = screen.getByTestId("plan-preview-summary-text");
    expect(emptyLeg.getAttribute("data-state")).toBe("cleared");
    const emptyCopy = emptyLeg.textContent ?? "";
    expect(emptyCopy).toContain("清空");
    expect(emptyCopy).not.toBe(nullCopy); // 两句折叠成一句的变异在这里红

    // 对照：回包缺 summary 键（契约破裂形状）→ 与 null 同画 unset，不崩不演 cleared。
    cleanup();
    mockBackend(); // over 不带 summary → 键不在场
    renderPage();
    await openSummaryTab();
    expect(screen.getByTestId("plan-preview-summary-text").getAttribute("data-state")).toBe("unset");
  });

  it("㉓ 缺 :update：编辑钮不渲染（读照常）；有 :update：钮在场", async () => {
    useAuth.setState({ project: { ...PROJECT, my_role: "MEMBER",
      my_perms: ["testplan:plan:read", "testplan:report:read", "-system:*"] } });
    mockBackend({ summary: "有总结" });
    renderPage();
    await openSummaryTab();
    expect(screen.getByTestId("plan-preview-summary-text").textContent).toContain("有总结");
    // 假门禁令：一个点了必 403 的钮（哪怕 disabled）都不该在场。
    expect(screen.queryByTestId("plan-preview-summary-edit")).toBeNull();

    cleanup();
    useAuth.setState({ project: PROJECT }); // 回到 ["*"]（beforeEach 只在用例之间复位，不在腿之间）
    mockBackend({ summary: "有总结" });
    renderPage();
    await openSummaryTab();
    expect(screen.getByTestId("plan-preview-summary-edit")).not.toBeNull();
  });

  it("㉓ 保存：PATCH body 恰好 {project_id, summary, summary_set:true}；画回包不画草稿；不重取 preview", async () => {
    mockBackend({ summary: "旧总结" });
    renderPage();
    await openSummaryTab();
    fireEvent.click(screen.getByTestId("plan-preview-summary-edit"));
    const input = screen.getByTestId("plan-preview-summary-input") as HTMLTextAreaElement;
    expect(input.value).toBe("旧总结"); // 草稿初值 = 当前值
    fireEvent.change(input, { target: { value: "新总结草稿" } });
    fireEvent.click(screen.getByTestId("plan-preview-summary-save"));

    await waitFor(() => expect(calls.filter((c) => c.method === "PATCH"
      && c.url === "/api/v1/plan-reports/r1/summary")).toHaveLength(1));
    const patch = calls.find((c) => c.method === "PATCH")!;
    // 恰好三键：report_id 从路径来（后端 @service 合并进 payload），漏哨兵被桩 422。
    expect(patch.body).toEqual({ project_id: "p1", summary: "新总结草稿", summary_set: true });

    // 屏上是回包（桩加了句号）而不是草稿；且 /report-preview 没有第二条（裁定 5：不整屏重取）。
    await waitFor(() => expect(screen.getByTestId("plan-preview-summary-text").textContent)
      .toBe("新总结草稿。"));
    expect(gets("/plans/p1/report-preview")).toHaveLength(1);
  });

  it("㉓ 保存失败：原话错误条上屏，旧值原样留屏，也不顺手重取 preview", async () => {
    mockBackend({ summary: "不该被冲掉的旧总结", summaryFailStatus: 503 });
    renderPage();
    await openSummaryTab();
    fireEvent.click(screen.getByTestId("plan-preview-summary-edit"));
    fireEvent.change(screen.getByTestId("plan-preview-summary-input"),
      { target: { value: "写坏的新值" } });
    fireEvent.click(screen.getByTestId("plan-preview-summary-save"));

    await waitFor(() => expect(screen.getByTestId("plan-preview-summary-error")).not.toBeNull());
    expect(screen.getByTestId("plan-preview-summary-error").textContent).toContain(SUMMARY_FAIL_RAW);
    expect(screen.getByTestId("plan-preview-summary-text").textContent).toBe("不该被冲掉的旧总结");
    expect(gets("/plans/p1/report-preview")).toHaveLength(1);
  });

  it("㉓ 清空走 summary:null 一支；成功回 unset 态", async () => {
    mockBackend({ summary: "写过的总结" });
    renderPage();
    await openSummaryTab();
    fireEvent.click(screen.getByTestId("plan-preview-summary-edit"));
    fireEvent.click(screen.getByTestId("plan-preview-summary-clear"));

    await waitFor(() => expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(1));
    expect(calls.find((c) => c.method === "PATCH")!.body)
      .toEqual({ project_id: "p1", summary: null, summary_set: true });
    await waitFor(() => expect(screen.getByTestId("plan-preview-summary-text")
      .getAttribute("data-state")).toBe("unset"));
  });
});

// ── ㉒b G03 占位那格：pool_note 是后端原话，逐字上屏（I-1）────────────────────
// 这条为什么必须存在：文件头 ㉒ 一直写着「pool_note 后端原话逐字 toBe（抄池名/翻译必红）」，
// 而那条锁**从来没被写过** —— POOL_NOTE 只有定义 + 塞 fixture 两处引用，零断言。
// 后果很具体：页面把这句翻译、缩写，或者干脆从资源池登记表抄一个池名上屏，全文件不会红。
// 两半缺一半都是空话，所以两条一起写：
//   ① 渲染半：屏上的文本 === fixture 注入的那句（证明页面**没有**改写它）；
//   ② 后端半：fixture 那句 === 从 services.py 现抠的 `_PREVIEW_POOL_NOTE`（证明 ① 比的
//      不是自己随手写的一句话）。少了 ②，① 就是「与常量比常量」的恒真式。
// 手法同本文件 ㉑ 的 PLAN_CASE_TYPE_TABS 门（源码抠取，抠不出就抛，不静默跳过）。
const BE_POOL_NOTE = (() => {
  const src = readSrc(join(HERE, "../../../backend/app/modules/testplan/services.py"),
    "后端 testplan/services.py");
  const blk = src.match(/_PREVIEW_POOL_NOTE\s*=\s*\(\s+((?:"[^"]*"\s*)+)\)/);
  if (!blk) throw new Error("后端 services.py 里抠不出 _PREVIEW_POOL_NOTE——改名/挪走这条要跟进");
  const parts = [...blk[1].matchAll(/"([^"]*)"/g)].map((m) => m[1]);
  if (parts.length < 2) throw new Error(`_PREVIEW_POOL_NOTE 只抠到 ${parts.length} 段，解析器失效了`);
  return parts.join("");
})();

describe("㉒b G03 资源池占位那格（I-1：后端原话逐字上屏，且不许说反生效的那半句）", () => {
  it("pool_note 逐字上屏（不翻译、不缩写、不抄池名），且 fixture 就是后端源码里那句", async () => {
    mockBackend();
    renderPage();
    await openSummaryTab();
    // ① 渲染半：与 fixture 注入的那句逐字相等。页面上多一个空格、少一个破折号都红。
    expect(screen.getByTestId("plan-summary-pool-note").textContent).toBe(POOL_NOTE);
    // ② 后端半：fixture 就是 services.py 的 `_PREVIEW_POOL_NOTE` 拼接结果（否则 ① 恒真）。
    expect(POOL_NOTE).toBe(BE_POOL_NOTE);
    // 内容口径（I-1 本体）：这一格缺的是「逐条对象各自落在哪台执行器上」，
    // 而**计划级池绑定已经生效** —— 旧文案那句「登记表与本计划的执行无绑定关系」在 R-6
    // 之后是假的，而它是用户判断「我配的池到底起作用没有」的唯一依据。
    expect(BE_POOL_NOTE).toContain("未采集");
    expect(BE_POOL_NOTE).toContain("生效");
    expect(BE_POOL_NOTE).not.toContain("无绑定关系");
    // 内部代号不许上屏（用户不认识 R-6 / Task N 这类名字）
    expect(BE_POOL_NOTE).not.toMatch(/R-6|Task \d/);
  });
});

// ── D1150 计划详情页签对齐 MS：5 顶级 + 更多下拉 + 功能页内列表/脑图分段 ─────────
describe("D1150 页签收敛：5 个顶级 MS 页签、更多下拉、功能页内列表/脑图分段", () => {
  it("顶栏恰 5 个（4 类型 + 报告统计）；更多收 5 项且点开真切页、切完自动收起", async () => {
    mockBackend();
    renderPage();
    const tabs = await screen.findByTestId("plan-detail-tabs");
    await waitFor(() => expect(screen.getByTestId("plan-case-row-lkF")).not.toBeNull());
    const tops = Array.from(tabs.querySelectorAll(".ant-tabs-nav-list .ant-tabs-tab"))
      .map((n) => n.textContent);
    expect(tops).toEqual(["功能测试用例", "接口测试用例", "UI 测试用例", "性能测试用例", "报告统计"]);
    const more = within(tabs).getByTestId("plan-tab-more");
    const menu = within(tabs).getByTestId("plan-tab-more-menu");
    expect(menu.style.display).toBe("none");
    fireEvent.click(more);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(menu.style.display).not.toBe("none");
    expect(Array.from(menu.querySelectorAll('[role="menuitem"]')).map((n) => n.textContent))
      .toEqual(["关联用例", "计划缺陷", "计划报告", "评论"]);
    // D1230：场景用例不在「更多」里——点「计划缺陷」先验菜单真能切页且切完自动收起。
    fireEvent.click(within(menu).getByTestId("plan-tab-bugs"));
    await waitFor(() => expect(screen.getByTestId("plan-detail-bugs").closest(".ant-tabs-tabpane-active")).toBeTruthy());
    expect(menu.style.display).toBe("none");
    expect(more.getAttribute("aria-expanded")).toBe("false");
    // 接口测试用例页内分段：默认「接口用例」，点「场景用例」真切到 api_scenario 且卡片取到数。
    await openCaseTab("api");
    const seg = screen.getByTestId("plan-case-type-seg");
    expect(within(seg).getByTestId("plan-case-sub-api").getAttribute("aria-selected")).toBe("true");
    expect(within(seg).getByTestId("plan-tab-case-api_scenario").getAttribute("aria-selected")).toBe("false");
    fireEvent.click(within(seg).getByTestId("plan-tab-case-api_scenario"));
    await waitFor(() => expect(
      screen.getByTestId("plan-detail-cases-api_scenario").closest(".ant-tabs-tabpane-active")).toBeTruthy());
    expect(await screen.findByTestId("plan-case-row-lkS1")).not.toBeNull();
    expect(within(seg).getByTestId("plan-tab-case-api_scenario").getAttribute("aria-selected")).toBe("true");
    expect(within(seg).getByTestId("plan-case-sub-api").getAttribute("aria-selected")).toBe("false");
  });

  it("功能页内分段器：列表默认、点脑图才挂并只拉一次 /functional-minder；切回列表是隐藏不卸载", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plan-case-row-lkF")).not.toBeNull());
    const seg = screen.getByTestId("plan-case-view");
    expect(within(seg).getByTestId("plan-case-view-list").getAttribute("aria-selected")).toBe("true");
    expect(within(seg).getByTestId("plan-tab-minder").getAttribute("aria-selected")).toBe("false");
    expect(screen.queryByTestId("plan-detail-minder-pane")).toBeNull();
    expect(gets("/plans/p1/functional-minder")).toHaveLength(0);
    fireEvent.click(within(seg).getByTestId("plan-tab-minder"));
    await waitFor(() => expect(screen.getByTestId("plan-detail-minder-pane").style.display).toBe("block"));
    expect(gets("/plans/p1/functional-minder")).toHaveLength(1);
    fireEvent.click(within(seg).getByTestId("plan-case-view-list"));
    expect(screen.getByTestId("plan-detail-minder-pane").style.display).toBe("none");
    // 列表回来了、数据还在（display:none 不卸载，回来不重取）
    expect(screen.getByTestId("plan-case-row-lkF")).not.toBeNull();
    expect(gets("/plans/p1/functional-minder")).toHaveLength(1);
    expect(gets("/plans/p1/cases").filter((c) => qsOf(c.url).get("type") === "functional")).toHaveLength(1);
  });
});

// ── D1230 接口测试用例页内分段：接口用例 | 场景用例（对齐 MS）──────────────────
describe("D1230 接口测试用例页内分段（接口用例 | 场景用例）", () => {
  it("点分段「场景用例」→ 顶栏仍高亮接口测试用例、卡片进激活页、请求 type=api_scenario；切回接口用例也认", async () => {
    mockBackend();
    renderPage();
    await openCaseTab("api");
    const seg = screen.getByTestId("plan-case-type-seg");
    expect(Array.from(seg.querySelectorAll('[role="tab"]')).map((n) => n.textContent))
      .toEqual(["接口用例", "场景用例"]);
    expect(within(seg).getByTestId("plan-case-sub-api").getAttribute("aria-selected")).toBe("true");
    fireEvent.click(within(seg).getByTestId("plan-tab-case-api_scenario"));
    const sc = await screen.findByTestId("plan-detail-cases-api_scenario");
    expect(sc.closest(".ant-tabs-tabpane-active")).toBeTruthy();
    expect(screen.queryByTestId("plan-detail-cases-api")).toBeNull();
    expect(screen.getByTestId("plan-tab-case-api").closest(".ant-tabs-tab")!.className)
      .toContain("ant-tabs-tab-active");
    expect(await screen.findByTestId("plan-case-row-lkS1")).not.toBeNull();
    expect(gets("/plans/p1/cases")).toHaveLength(3);
    expect(qsOf(gets("/plans/p1/cases").at(-1)!.url).get("type")).toBe("api_scenario");
    // 切回接口用例：只挂一张卡、只多一条 api 请求。
    fireEvent.click(within(seg).getByTestId("plan-case-sub-api"));
    await waitFor(() => expect(screen.getByTestId("plan-detail-cases-api").closest(".ant-tabs-tabpane-active")).toBeTruthy());
    expect(screen.queryByTestId("plan-detail-cases-api_scenario")).toBeNull();
    await waitFor(() => expect(gets("/plans/p1/cases")).toHaveLength(4));
    expect(qsOf(gets("/plans/p1/cases").at(-1)!.url).get("type")).toBe("api");
  });

  it("深链 ?tab=case-api_scenario：直进场景档，接口顶级页签高亮，一张卡、一条请求", async () => {
    mockBackend();
    renderPage("/plans/p1?tab=case-api_scenario");
    const sc = await screen.findByTestId("plan-detail-cases-api_scenario");
    expect(sc.closest(".ant-tabs-tabpane-active")).toBeTruthy();
    expect(screen.getByTestId("plan-tab-case-api").closest(".ant-tabs-tab")!.className)
      .toContain("ant-tabs-tab-active");
    expect(within(screen.getByTestId("plan-case-type-seg")).getByTestId("plan-tab-case-api_scenario")
      .getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByTestId("plan-detail-cases-api")).toBeNull();
    const cs = gets("/plans/p1/cases");
    expect(cs).toHaveLength(1);
    expect(qsOf(cs[0].url).get("type")).toBe("api_scenario");
  });
});

// ── ㉔ D1076 顶栏计划切换下拉 ────────────────────────────────────────────────
/** 切到 p2 之后把详情页卸掉：只验「选中项 → 路由」这一跳，不替 p2 补全套桩。 */
function SwitchGate() {
  const { id } = useParams();
  const loc = useLocation();
  return (
    <>
      <span data-testid="location-probe">{loc.pathname}{loc.search}</span>
      {id === "p1" ? <PlanDetailPage /> : null}
    </>
  );
}
function renderSwitch(entry = "/plans/p1"): void {
  render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/plans/:id" element={<SwitchGate />} />
        <Route path="/plans" element={<div data-testid="list-probe">列表探针</div>} />
      </Routes>
    </MemoryRouter>,
  );
}
const visibleOptions = (): string[] => Array.from(
  document.querySelectorAll(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content"),
).map((n) => n.textContent ?? "");

describe("㉔ D1076 计划详情顶栏计划切换下拉", () => {
  it("清单只拉一次 size=200；当前值画计划名；选项不重复；选另一条 → /plans/p2 且不重拉 p1", async () => {
    mockBackend();
    renderSwitch();
    await waitFor(() => expect(gets("/plans?").length).toBe(1));
    await waitFor(() => expect(screen.getByTestId("plan-detail-switch")).not.toBeNull());
    const listUrl = gets("/plans?")[0].url;
    const q = new URLSearchParams(listUrl.slice(listUrl.indexOf("?") + 1));
    expect(q.get("project_id")).toBe("p1");
    expect(q.get("current")).toBe("1");
    expect(q.get("size")).toBe("200");
    // 当前值 = 计划名（不是 id），且标签 [计划] 在场（MS SelectMenu 的 [title]）
    expect(textOf("plan-detail-switch-label")).toBe("[计划]");
    await waitFor(() => expect(textOf("plan-detail-switch")).toContain("结算回归"));
    openSelectByTestId("plan-detail-switch");
    await waitFor(() => expect(visibleOptions()).toEqual(["结算回归", "另一个计划"]));
    await clickOption("另一个计划");
    await waitFor(() => expect(textOf("location-probe")).toBe("/plans/p2"));
    // 换计划是换路由，不是就地重拉；p1 的旧读数也不会被带成 p2 的请求
    expect(gets("/plans?").length).toBe(1);
    expect(gets("/plans/p2").length).toBe(0);
  });

  it("清单 503：当前计划名照旧显示，不造假选项；下拉尾部自报没取到，不额外 toast 重试", async () => {
    mockBackend({ planListFail: true });
    renderSwitch();
    await waitFor(() => expect(screen.getByTestId("plan-detail-switch")).not.toBeNull());
    await waitFor(() => expect(gets("/plans?").length).toBe(1));
    await waitFor(() => expect(textOf("plan-detail-switch")).toContain("结算回归"));
    openSelectByTestId("plan-detail-switch");
    await waitFor(() => expect(screen.getByTestId("plan-detail-switch-hint").textContent)
      .toBe("计划清单没取到，只能看到当前计划"));
    expect(visibleOptions()).toEqual(["结算回归"]);
    expect(gets("/plans?").length).toBe(1);
  });

  it("清单为空：当前计划仍合入（有名字可选），提示「没有别的计划」", async () => {
    mockBackend({ planList: [] });
    renderSwitch();
    await waitFor(() => expect(gets("/plans?").length).toBe(1));
    await waitFor(() => expect(textOf("plan-detail-switch")).toContain("结算回归"));
    openSelectByTestId("plan-detail-switch");
    await waitFor(() => expect(screen.getByTestId("plan-detail-switch-hint").textContent)
      .toBe("没有别的计划"));
    expect(visibleOptions()).toEqual(["结算回归"]);
  });

  it("当前计划不在清单里：合入当前一条（label = plan.name，不拿 id 顶上），其余照列", async () => {
    mockBackend({ planList: [plan({ id: "p9", name: "远处计划" })] });
    renderSwitch();
    await waitFor(() => expect(gets("/plans?").length).toBe(1));
    await waitFor(() => expect(textOf("plan-detail-switch")).toContain("结算回归"));
    expect(textOf("plan-detail-switch")).not.toContain("p1");
    openSelectByTestId("plan-detail-switch");
    await waitFor(() => expect(visibleOptions()).toEqual(["结算回归", "远处计划"]));
    expect(visibleOptions().filter((s) => s === "结算回归")).toHaveLength(1);
  });

  it("无 read 权限：连计划清单那条 GET 都不发，切换下拉也不渲染（门与主读同一条）", async () => {
    useAuth.setState({ project: { ...PROJECT, my_role: "MEMBER", my_perms: ["notify:channel:read"] } });
    mockBackend();
    renderSwitch();
    await waitFor(() => expect(screen.getByTestId("plan-detail-no-read")).not.toBeNull());
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toHaveLength(0);
    expect(gets("/plans?")).toHaveLength(0);
    expect(screen.queryByTestId("plan-detail-switch")).toBeNull();
  });

  it("showSearch：输入关键字只筛候选，不丢当前值、不发请求", async () => {
    mockBackend();
    renderSwitch();
    await waitFor(() => expect(gets("/plans?").length).toBe(1));
    await waitFor(() => expect(textOf("plan-detail-switch")).toContain("结算回归"));
    openSelectByTestId("plan-detail-switch");
    const input = screen.getByTestId("plan-detail-switch").querySelector(".ant-select-selection-search-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "另一个" } });
    await waitFor(() => expect(visibleOptions()).toEqual(["另一个计划"]));
    await waitFor(() => expect(textOf("plan-detail-switch")).toContain("结算回归"));
    expect(gets("/plans?").length).toBe(1);
  });
});
