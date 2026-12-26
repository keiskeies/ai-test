// F-4：功能用例详情页「关联测试用例」卡的验收。
//
// 桩法照 src/ui/ReferencesDrawer.test.tsx（global.fetch + resp()）与
// src/pages/api/ApiMockTab.test.tsx（Modal 收尾 + pickOption + callsFor）：
// 这两处是本仓唯一「读接口 + Modal.confirm + 选行弹窗」三样都齐的先例。
//
// 断言词表只用本仓已有的那批（toContain / toBeTruthy / toBeNull / toBe / toEqual）——
// 本仓没装 `@testing-library/jest-dom`（package.json 只有 @testing-library/dom + react，
// `git grep jest-dom HEAD` 全仓零命中，tsconfig 的 types 只有 vite/client），
// 写 `toBeInTheDocument()` / `toHaveTextContent()` 是**运行期**炸
// （`Invalid Chai property: …`），不是只红 tsc。
//
// 为什么这些断言必须在这儿跑而不在浏览器里看：本卡最容易出的三种谎 ——
// 取失败画成空、勾选中的行画成「未执行」、409 报成「关联失败」——
// 在版式上全是对的，只有断言抓得住。
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { message, Modal } from "antd";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AutomationLinks from "./AutomationLinks";
import { useAuth } from "../auth/store";

const navSpy = vi.fn();
// importOriginal 那一份必须留着：AutomationLinkPicker 里用了 antd，antd 会间接
// import react-router-dom 的其它出口，整模块替掉是白屏。
vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => navSpy,
}));

const PID = "p1";
const CID = "c1";

type Call = { url: string; method: string; body: Record<string, unknown> | null };
let calls: Call[] = [];
type Stub = { match: RegExp; method?: string; status?: number; body: unknown };
let stubs: Stub[] = [];

function resp(status: number, body: unknown): Response {
  return { ok: status < 400, status, json: async () => body } as unknown as Response;
}

/** 兜底路由：URL → 响应。先按 method 精确配对，再退到「不限 method」那条；一条都没有 = 测试自己写错了。 */
function route(url: string, method: string): { status: number; body: unknown } {
  const hit = stubs.find((s) => (s.method ?? "") === method && s.match.test(url))
    ?? stubs.find((s) => !s.method && s.match.test(url));
  if (!hit) throw new Error("未桩的请求：" + method + " " + url);
  return { status: hit.status ?? 200, body: hit.body };
}

/** 取「渲染期间发出的所有 fetch 都落定」的稳定态：不用 waitFor 重试有副作用的点击
 *  （CLAUDE.md：antd 门户在 jsdom 里会把进程冻死）。 */
async function settled(): Promise<void> {
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
}

async function settledTwice(): Promise<void> {
  // 解一条 / 关联一条都是「写请求回来 → 重新 GET 列表回来」两跳，再加 React 的两帧。
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
}

/** 数「这条卡往列表端点发了几发」用的过滤器（断言用，不是桩用）。
 *  和 `LINKS_URL` 同一条锚，但不含 case 路径段 —— 断言只想按「是不是列表端点」分类：
 *  GET 带 `?project_id=`、POST 不带查询串，两者都要算进去；
 *  `DELETE …/automation-links/l1` 是另一条端点，必须留在外面（它多一段路径，撞不上这个锚）。
 *  写成 `/automation-links$/` 会只数到 POST：GET 列表永远带查询串，于是
 *  「成功后按服务端刷新 → GET 两次」会数到 0 而红 —— 那是尺子错，不是组件错。 */
const LINKS_CALL = /\/automation-links(\?.*)?$/;

/** 候选表里某一行的勾选框。为什么不能 `getByTestId("auto-link-pick-row-a9")`：
 *  候选表（`AutomationLinkPicker.tsx`）用的是 `useRowSelect` 的 antd `rowSelection`，
 *  全仓没有任何地方给候选行发过 `*-row-<id>` 这种 testid（`grep -rn '"-row-"' src/ui/`
 *  只有本卡主表那枚行菜单 `auto-link-row-<链接行 id>-more`，是 RowActions 的，不是候选表的）。
 *  按行锁定勾选框的仓内先例是 `tr[data-row-key="…"]`（`api.test.tsx:2017`、
 *  `planDetail.test.tsx`）—— rowKey="id" 由 antd 自己落到 tr 上，不依赖组件配合。
 *  按行取而不是 `.ant-table-tbody input[type=checkbox]` 取第一个：那会把「勾的是哪一行」
 *  这个事实丢掉，候选顺序一变就勾错行还是绿的。 */
function pickRowCheckbox(rowId: string): HTMLElement {
  const tr = document.querySelector<HTMLElement>('div[data-testid="auto-link-pick-table"] tr[data-row-key="' + rowId + '"]');
  if (!tr) throw new Error("候选表里没有那一行：" + rowId);
  const box = tr.querySelector<HTMLInputElement>("input[type=checkbox]");
  if (!box) throw new Error("候选行 " + rowId + " 上没有勾选框");
  return box;
}

const LINKS = (items: unknown[]) => ({ items, total: items.length });
const RUNS = (items: unknown[]) => ({ items, total: items.length });
const CAND = (items: unknown[], total = items.length) => ({ items, total });
const OK = { ok: true };

/** 「这张卡的关联列表」这一条端点的桩正则，全文件只写这一份。
 *
 *  为什么结尾不是 `/automation-links$` 而是 `/automation-links(\\?.*)?$`：
 *  `functionalApi.automationLinks` 走 `qs({ project_id })`（`api/functional.ts:287-289`），
 *  真实请求永远带查询串（`…/automation-links?project_id=p1`），`$` 直接锚路径结尾匹配不上
 *  ⇒ `route()` 抛「未桩的请求」⇒ 组件**正确地**画 error 态 ⇒ 测试再去找表格里任何东西都找不到。
 *  保留 `$`、只多容纳一段查询串，是为了守住当初加锚要守的那件事：解除走的是
 *  `DELETE …/automation-links/<linkId>`（`api/functional.ts:294-296`，query 参数在 body 里、
 *  URL 不带 `?`）。裸 `/automation-links` 是它的前缀，去掉锚之后「不限 method」的 GET 桩会把
 *  那条 DELETE 也吃下来、返回 200 列表 —— 于是「确认之前一条 DELETE 都不发」那条用例
 *  会在桩接错的情况下绿。锚在，它匹配不上（`l1` 后面既不是结尾也不是 `?`）。 */
const LINKS_URL = /\/functional-cases\/c1\/automation-links(\?.*)?$/;

const link = (id: string, subjectType: string, subjectId: string, name: string | null) =>
  ({ id, case_id: CID, subject_type: subjectType, subject_id: subjectId,
    subject_name: name, created_at: null, created_by: "u1" });

// 缺口⑤：加 performance:case:read —— 候选轴从四类变五类，「全读得到」的集合也要跟着补一枚，
// 否则用 ALL_PERMS 的用例里「性能用例」这一项会因为缺读位而不渲染（那是权限门禁，不是 bug）。
const ALL_PERMS = ["functional:case:update", "functional:case:read", "api:case:read",
  "ui:case:read", "adb:case:read", "scenario:read", "performance:case:read"];

/** 权限只在这一处 setState，别在每条用例里各抄一份 user 形状（UserOut 加字段时会集体红）。 */
function perms(...p: string[]): void {
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: { id: PID, name: "履约", description: null, status: "normal", my_role: "PROJECT_ADMIN", my_perms: p },
    ready: true,
  });
}

/** antd Select 的浮层：mouseDown 展开，再从浮层里按 label 点（照 ApiMockTab.test.tsx 的 pickOption）。 */
async function pickOption(testId: string, label: string): Promise<void> {
  const sel = screen.getByTestId(testId).querySelector(".ant-select-selector") as HTMLElement;
  fireEvent.mouseDown(sel);
  await waitFor(() => {
    if (!document.querySelector(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content")) {
      throw new Error("浮层里一个候选都没有");
    }
  });
  const dds = Array.from(document.querySelectorAll(".ant-select-dropdown:not(.ant-select-dropdown-hidden)"));
  const dd = dds[dds.length - 1] as HTMLElement;
  const opt = Array.from(dd.querySelectorAll(".ant-select-item-option-content"))
    .find((n) => n.textContent === label);
  if (!opt) throw new Error("浮层里没有「" + label + "」");
  fireEvent.click(opt);
  return settled();
}

/** 浮层里当前列出来的所有候选项文本（不点，只看有没有）。 */
async function optionLabels(testId: string): Promise<string[]> {
  const sel = screen.getByTestId(testId).querySelector(".ant-select-selector") as HTMLElement;
  fireEvent.mouseDown(sel);
  await waitFor(() => {
    if (!document.querySelector(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content")) {
      throw new Error("浮层里一个候选都没有");
    }
  });
  const dd = document.querySelector(".ant-select-dropdown:not(.ant-select-dropdown-hidden)") as HTMLElement;
  return Array.from(dd.querySelectorAll(".ant-select-item-option-content")).map((n) => n.textContent ?? "");
}

/** 行菜单：RowActions 的触发器 testId 由它自己的 testId prop 派生（`<testId>-more`），
 *  而本卡传的是 `auto-link-row-<链接行 id>`（见 AutomationLinks.tsx 的操作列）。 */
async function openRowMenu(rowId: string, expectTestId: string): Promise<void> {
  fireEvent.click(screen.getByTestId("auto-link-row-" + rowId + "-more"));
  await waitFor(() => expect(screen.getByTestId(expectTestId)).toBeTruthy());
}

/** 等一条 antd 静态 toast 出现，并只在这一枚节点上给断言用。
 *  为什么不 `document.body.textContent` 一把梭：message 是挂在 body 上的**单例**，
 *  上一条用例的 toast 残骸（jsdom 不跑离场动画，节点不会自己消失）会混进来，
 *  于是「屏上有这句话」变成恒真 —— 这条口径与写法在 `pages/adbCaseDetail.test.tsx:273`
 *  记过（「断言一律圈在真身节点上，不赌全局屏面」）。本文件的 afterEach 也相应只摘
 *  notice 外壳、不摘 `.ant-message` 容器（理由写在那段注释里）。 */
async function waitForToast(needle: string): Promise<HTMLElement> {
  let hit: HTMLElement | undefined;
  await waitFor(() => {
    hit = Array.from(document.querySelectorAll<HTMLElement>(".ant-message-notice-content"))
      .find((n) => (n.textContent ?? "").includes(needle));
    if (!hit) throw new Error("屏上没有这条 toast：" + needle);
  });
  if (!hit) throw new Error("屏上没有这条 toast：" + needle);
  return hit;
}

/** Modal.confirm 的标题在 DOM 里出现**两遍**（`ant-modal-title` 与
 *  `ant-modal-confirm-title` 各一份，实测失败 DOM 就是这两枚），所以
 *  `screen.findByText("解除这条关联？")` 必然「Found multiple elements」——
 *  那是查询写错了，不是「确认框画了两遍」。按 antd 自己的确认框类名取标题、
 *  再数命中条数（仓内同类：`datasets.test.tsx:110`、`adbDevices.test.tsx:1175`）。
 *  数而不是取第一个：这条用例的正身之一是「点行菜单只弹**一张**确认框」。 */
function confirmTitles(): string[] {
  return Array.from(document.querySelectorAll(".ant-modal-confirm-title"))
    .map((n) => n.textContent ?? "");
}

/** 剥掉注释后再拿源码去比字面量（只剥块注释与**整行**注释，保留换行）。
 *
 *  为什么这条用例非剥不可：`AutomationLinks.tsx:217-220` 有一句记账注释
 *  ——「本文件此前自己抄了一份 TYPE_LABELS，那是第二份真相」——
 *  不剥注释的话 `not.toContain("TYPE_LABELS")` 把**记录自己修过什么**判成违规，
 *  下场是逼人删掉一句正当的注释或把断言改松（`emptyStateActions.contract.test.ts:41`
 *  与 `emoji.redline.test.ts:130` 记的都是这一类假红：那条红线甚至因为 CRLF 剥不动注释
 *  整条空转过，所以这里先归一化换行）。
 *  为什么只剥「行首 //」而不是 `//.*` 通吃：`//` 也出现在 `"https://…"` 这类字面量里，
 *  通吃会把代码啃穿（emptyStateActions 因此干脆不剥行注释）。行首这一档够用：
 *  真把词表抄回来一定是代码，落在行代码后面的尾注仍然会被数到 —— 宁可多报不可漏报。 */
function stripComments(s: string): string {
  return s.replace(/\r\n?/g, "\n")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n").map((l) => (/^\s*\/\//.test(l) ? "" : l)).join("\n");
}

beforeEach(() => {
  calls = [];
  stubs = [];
  navSpy.mockReset();
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }));
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = String(init?.method ?? "GET").toUpperCase();
    const raw = init?.body;
    calls.push({ url, method, body: raw ? (JSON.parse(String(raw)) as Record<string, unknown>) : null });
    const r = route(url, method);
    return resp(r.status, r.body);
  });
});

afterEach(() => {
  // 本仓 vitest 未开 globals ⇒ RTL 的自动 cleanup 没挂上（CaseList.test.tsx:79 同款注释）。
  // 不显式 cleanup 的话上一条用例的整棵 DOM 还挂在 document.body 上，
  // 「Found multiple elements by [data-testid=auto-link-table]」就是这么来的。
  cleanup();
  vi.unstubAllGlobals();
  // Modal.confirm 的静态弹窗挂 body 独立 root，cleanup 管不到（CaseList.test.tsx:540 同款收尾）。
  Modal.destroyAll();
  // message 是**单例**：静态 message.warning 挂在 body、不随组件卸载，所以「打开 404 那一条」
  // 写的「已经删了」会被后面任何断言 `document.body.textContent` 的用例摸到（实测：单独跑那条
  // 绿，全量跑它把上一发的 toast 混进屏面判定）。destroy() 只挂 leave 动画类、jsdom 不跑动画
  // ⇒ 节点永远留在树里，所以连 notice 外壳一起摘。
  // 但**不许摘整只 `.ant-message` 容器**：antd 静态实例缓存了自己的 holder，容器没了就不再
  // 重建，之后所有 toast 断言集体红（这条实测在 `pages/functionalCases.test.tsx:310-327` 记着，
  // 本文件此前就是这么把「已经删了」那条演成「屏上什么都没有」的 —— 桩修好后才暴露出来）。
  message.destroy();
  document.querySelectorAll(".ant-message-notice-wrapper").forEach((n) => n.remove());
  document.querySelectorAll(".ant-modal-root,.ant-modal-mask,.ant-dropdown").forEach((n) => n.remove());
});

describe("关联的测试用例卡（F-4）", () => {
  it("取到但一条都没有 → 空态说清怎么继续，且那枚「关联」就是挂在空态里的把手", async () => {
    perms(...ALL_PERMS);
    stubs = [{ match: LINKS_URL, body: LINKS([]) }];
    render(<AutomationLinks projectId={PID} caseId={CID} canEdit />);
    const empty = await screen.findByTestId("auto-link-empty");
    expect(empty.textContent).toContain("还没有关联自动化用例");
    // 把手必须挂在空态节点**里面**：emptyStateActions 把 children/primary 里出现按钮判为
    // 「有把手」，把它挪到卡片头（空态之外）这里会绿、门会红。
    expect(empty.querySelector('[data-testid="auto-link-open-pick"]')).toBeTruthy();
    // 空态不该顺手长出表头。
    expect(screen.queryByTestId("auto-link-table")).toBeNull();
  });

  it("取失败 → error 态 + 后端原话 + 重试，绝不画成空态；重试真的再发一次", async () => {
    perms(...ALL_PERMS);
    stubs = [
      { match: LINKS_URL, status: 500,
        body: { code: "internal_error", message: "关联表查询超时", details: null } },
    ];
    render(<AutomationLinks projectId={PID} caseId={CID} canEdit />);
    const failed = await screen.findByTestId("auto-link-failed");
    expect(failed.textContent).toContain("关联表查询超时");
    expect(screen.getByTestId("auto-link-retry")).toBeTruthy();
    // 两种态互斥：画了失败就不许同时画「还没有关联自动化用例」。
    expect(screen.queryByTestId("auto-link-empty")).toBeNull();
    // 全卡只有一张空态容器，重试钮是失败态自带的，不是空态那枚「关联」变了身。
    expect(screen.queryByTestId("auto-link-open-pick")).toBeNull();

    const before = calls.filter((c) => /automation-links/.test(c.url)).length;
    stubs = [{ match: LINKS_URL, body: LINKS([]) }];
    fireEvent.click(screen.getByTestId("auto-link-retry"));
    await settled();
    expect(calls.filter((c) => /automation-links/.test(c.url)).length).toBeGreaterThan(before);
    expect(await screen.findByTestId("auto-link-empty")).toBeTruthy();
  });

  it("关联：选类型 → 候选 → 勾选 → 确认，POST 的 subject_type 落在后端词表里，成功后按服务端刷新", async () => {
    perms(...ALL_PERMS);
    stubs = [
      { match: LINKS_URL, body: LINKS([]) },
      { match: /\/api-case-view/, body: CAND([{ id: "a9", name: "刷新令牌" }]) },
      { match: LINKS_URL, method: "POST", body: OK },
    ];
    render(<AutomationLinks projectId={PID} caseId={CID} canEdit />);
    fireEvent.click(await screen.findByTestId("auto-link-open-pick"));
    await pickOption("auto-link-pick-type", "用例");
    // 选中类型即自己发候选请求：弹窗里不该再放一个「搜索」主按钮（D147 的裁定）。
    await screen.findByTestId("auto-link-pick-table");
    expect(calls.some((c) => /api-case-view/.test(c.url))).toBe(true);
    // 「共 N 条」只在 N 来自服务端 total 时出现（口径纪律）。
    expect(screen.getByTestId("auto-link-pick-total").textContent).toContain("共 1 条");
    fireEvent.click(pickRowCheckbox("a9"));
    expect(screen.getByTestId("auto-link-pick-picked").textContent).toContain("刷新令牌");
    fireEvent.click(screen.getByTestId("auto-link-pick-submit"));
    await settledTwice();
    const posts = calls.filter((c) => c.method === "POST" && LINKS_CALL.test(c.url));
    expect(posts).toHaveLength(1);
    // 后端词表：functional/schemas.py 的 subject_type pattern（缺口⑤起含 perf_case，共五条）。
    expect(["api_case", "ui_case", "adb_case", "scenario", "perf_case"]).toContain(posts[0].body?.subject_type);
    expect(posts[0].body?.subject_id).toBe("a9");
    // 列表以服务端回执为准（不乐观插行）→ GET 列表要出现两次。
    expect(calls.filter((c) => c.method === "GET" && LINKS_CALL.test(c.url)).length).toBe(2);
  });

  it("重复关联：说人话「这条已经关联过了」，既不贴内部码 conflict 也不报成「关联失败」", async () => {
    perms(...ALL_PERMS);
    stubs = [
      { match: LINKS_URL, body: LINKS([]) },
      { match: /\/api-case-view/, body: CAND([{ id: "a9", name: "刷新令牌" }]) },
      { match: LINKS_URL, method: "POST", status: 409,
        body: { code: "conflict", message: "该自动化用例已关联到本功能用例", details: null } },
    ];
    render(<AutomationLinks projectId={PID} caseId={CID} canEdit />);
    fireEvent.click(await screen.findByTestId("auto-link-open-pick"));
    await pickOption("auto-link-pick-type", "用例");
    await screen.findByTestId("auto-link-pick-table");
    fireEvent.click(pickRowCheckbox("a9"));
    fireEvent.click(screen.getByTestId("auto-link-pick-submit"));
    await settledTwice();
    // 这一条**改了断言**（原来是「后端那句原话必须上屏」）。理由是那条断言把组件钉反了：
    // `linkErrText`（`AutomationLinkPicker.tsx:326-329`）有意把 409 换成一句人话，
    // 函数表头写的就是这条裁定（「409 不是『失败』，是『已经关联过了』」），
    // 同仓做同一件事的那一站（`PublicLibraryPicker.test.tsx:183-191`：409 → 一句人话 +
    // not.toContain("失败")）钉的也是这个形状。原断言因此是**反向钉**：
    // 真把 linkErrText 的 conflict 分支删掉（后端原话直接上屏）它反而绿 —— 假绿的反面。
    // 变异验证：删掉那个分支 ⇒ 本条当场红（见 task-F-4-fix-report.md 第 3 节）。
    const toast = await waitForToast("这条已经关联过了");
    expect(toast.textContent).toContain("这条已经关联过了");
    // 内部码不许出现在屏上（本仓口径：错误信封的 code 是给机器的，message/人话才是给人的）。
    expect(document.body.textContent).not.toContain("conflict");
    // 409 不是「失败」：把它报成笼统一句是把一个已知原因演成未知故障。
    expect(document.body.textContent).not.toContain("关联失败");
  });

  it("执行结果三态：取的过程中谁都不许写「未执行」，真没有才写", async () => {
    perms(...ALL_PERMS);
    // a1 那一条**必须**带一条 failed 记录：这条用例最后一句断言的是「有结论时状态词取自
    // shared 词表」（STATUSES.failed = 断言失败），桩若给空列表，那一格走的是 none 支、
    // `auto-link-run-tag-a1` 根本不存在 —— 于是「词表」这条从来没被钉过（假绿）。
    // created_at 带 `+00:00` 是按真实列形状来的：RunRecord.created_at 走
    // TimestampMixin→UtcDateTime，读回带偏移（`shared/timefmt.ts` 表头那段实测口径）。
    const failedRun = { id: "r1", subject_type: "api_case", subject_id: "a1",
      subject_name: "登录成功", env_name: null, trigger: "manual", status: "failed",
      status_code: null, elapsed_ms: null, error: null,
      created_at: "2026-12-10T03:24:05+00:00", created_by_name: null };
    stubs = [
      { match: LINKS_URL,
        body: LINKS([link("l1", "api_case", "a1", "登录成功"), link("l2", "api_case", "a2", "登录失败")]) },
      { match: /subject_id=a1/, body: RUNS([failedRun]) },
      { match: /subject_id=a2/, body: RUNS([]) },
    ];
    // 中间那一帧是这条用例的正身：a1 的查询**悬着**，a2 的已经回来并且真的是空。
    // 让两条都悬着才是「取数中」的定义 —— 谁都没有答案时，两条都必须说「正在取」。
    let releaseA1: (() => void) | null = null;
    let releaseA2: (() => void) | null = null;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = String(init?.method ?? "GET").toUpperCase();
      calls.push({ url, method, body: null });
      const r = route(url, method);
      if (/subject_id=a1/.test(url)) await new Promise<void>((res) => { releaseA1 = res; });
      if (/subject_id=a2/.test(url)) await new Promise<void>((res) => { releaseA2 = res; });
      return resp(r.status, r.body);
    });
    render(<AutomationLinks projectId={PID} caseId={CID} canEdit />);
    await screen.findByTestId("auto-link-table");
    const cellA1 = await screen.findByTestId("auto-link-run-cell-a1");
    const cellA2 = screen.getByTestId("auto-link-run-cell-a2");
    expect(cellA1.textContent).toContain("正在取最近结果");
    expect(cellA2.textContent).toContain("正在取最近结果");
    // 一帧里两条都不许被写成结论。
    expect(cellA1.textContent).not.toContain("未执行");
    expect(cellA2.textContent).not.toContain("未执行");

    // a2 取到了、确实是空 → 这一格才允许写「未执行」，而 a1 还在取，仍然不许写。
    releaseA2!();
    await settled();
    expect(cellA2.textContent).toContain("未执行");
    expect(cellA1.textContent).toContain("正在取最近结果");

    // a1 有一条 failed 的记录 → 状态词取自 shared 词表（STATUSES.failed = 断言失败）。
    releaseA1!();
    await settled();
    expect(screen.getByTestId("auto-link-run-tag-a1").textContent).toContain("断言失败");
    expect(screen.queryByTestId("auto-link-run-tag-a2")).toBeNull();
  });

  it("单条执行查询失败 → 那一格「没取到」，不降级成「未执行」，也不打断整张卡", async () => {
    perms(...ALL_PERMS);
    stubs = [
      { match: LINKS_URL,
        body: LINKS([link("l1", "api_case", "a1", "登录成功")]) },
      { match: /\/runs/, status: 500, body: { code: "internal_error", message: "执行服务未就绪", details: null } },
    ];
    render(<AutomationLinks projectId={PID} caseId={CID} canEdit />);
    await screen.findByTestId("auto-link-table");
    const cell = await screen.findByTestId("auto-link-run-cell-a1");
    expect(cell.textContent).toContain("没取到");
    expect(cell.textContent).not.toContain("未执行");
    // 取失败不该打断这张卡：关联列表本身照常显示。
    expect(screen.getByTestId("auto-link-table").textContent).toContain("登录成功");
  });

  it("被关联的对象已删除 → 说「对象已删除」，不把裸 id 当名字卖", async () => {
    perms(...ALL_PERMS);
    stubs = [
      { match: LINKS_URL,
        body: LINKS([link("l1", "ui_case", "deadbeef", null), link("l2", "api_case", "a1", "登录成功")]) },
      { match: /\/runs/, body: RUNS([]) },
    ];
    render(<AutomationLinks projectId={PID} caseId={CID} canEdit />);
    await screen.findByTestId("auto-link-table");
    const name1 = screen.getByTestId("auto-link-name-l1");
    expect(name1.textContent).toContain("对象已删除");
    // 「已经删了」与「名字确实为空」不是一回事：后者保留名字列的空值画法。
    expect(name1.textContent).not.toContain("deadbeef");
    expect(screen.getByTestId("auto-link-name-l2").textContent).toContain("登录成功");
  });

  it("候选只列有读权限的那几条轴；全部读不到时连「关联」都不渲染", async () => {
    perms("functional:case:update", "functional:case:read", "api:case:read");
    stubs = [
      { match: LINKS_URL, body: LINKS([link("l1", "api_case", "a1", "登录成功")]) },
      { match: /\/runs/, body: RUNS([]) },
      { match: /\/api-case-view/, body: CAND([{ id: "a9", name: "刷新令牌" }]) },
    ];
    const r = render(<AutomationLinks projectId={PID} caseId={CID} canEdit />);
    await screen.findByTestId("auto-link-table");
    fireEvent.click(screen.getByTestId("auto-link-open-pick"));
    await screen.findByTestId("auto-link-pick-type");
    const labels = await optionLabels("auto-link-pick-type");
    expect(labels).toContain("用例");
    expect(labels).not.toContain("UI 用例");
    r.unmount();

    // 各类轴一条都读不到：入口按钮不渲染（不是置灰）。
    perms("functional:case:update", "functional:case:read");
    const r2 = render(<AutomationLinks projectId={PID} caseId={CID} canEdit />);
    await screen.findByTestId("auto-link-table");
    expect(screen.queryByTestId("auto-link-open-pick")).toBeNull();
    expect(screen.getByTestId("auto-link-table").textContent).toContain("登录成功");
    r2.unmount();
  });

  it("打开：各轴的字面量前缀各跳各的路由；接口用例先换 definition_id；性能用例落列表页", async () => {
    perms(...ALL_PERMS);
    stubs = [
      { match: LINKS_URL,
        body: LINKS([
          link("l1", "api_case", "a1", "登录成功"),
          link("l2", "ui_case", "u1", "下单流程"),
          link("l3", "adb_case", "d1", "蓝牙连接"),
          link("l4", "scenario", "s1", "下单主链路"),
          link("l5", "perf_case", "pc1", "下单压测"),
        ]) },
      { match: /\/runs/, body: RUNS([]) },
      { match: /\/api-cases\/a1/, body: { definition_id: "d9" } },
    ];
    render(<AutomationLinks projectId={PID} caseId={CID} canEdit />);
    await screen.findByTestId("auto-link-table");
    fireEvent.click(screen.getByTestId("auto-link-open-l4"));
    expect(navSpy).toHaveBeenLastCalledWith("/scene/s1");
    fireEvent.click(screen.getByTestId("auto-link-open-l2"));
    expect(navSpy).toHaveBeenLastCalledWith("/ui/cases/u1");
    fireEvent.click(screen.getByTestId("auto-link-open-l3"));
    expect(navSpy).toHaveBeenLastCalledWith("/adb/cases/d1");
    // 缺口⑤：性能用例没有详情页路由（app.tsx 只有 /performance-cases 列表页），
    // 落点只能是列表页，不猜一个不存在的 /performance-cases/:id。
    fireEvent.click(screen.getByTestId("auto-link-open-l5"));
    expect(navSpy).toHaveBeenLastCalledWith("/performance-cases");
    fireEvent.click(screen.getByTestId("auto-link-open-l1"));
    // 接口用例的详情页住在 /api?def= 上，/api-cases 不读任何 query 参数（app.tsx 路由表 +
    // apiCases.tsx 只是 ApiCaseView 的壳）——少了这一次换取就落不到那一条用例上。
    await waitFor(() => expect(navSpy).toHaveBeenLastCalledWith("/api?def=d9&tab=case&case=a1"));
    expect(calls.some((c) => /\/api-cases\/a1\?project_id=p1/.test(c.url))).toBe(true);
  });

  it("打开时拿不到 definition_id（404）→ 停在原地说清楚，不跳一条断链", async () => {
    perms(...ALL_PERMS);
    stubs = [
      { match: LINKS_URL, body: LINKS([link("l1", "api_case", "a1", "登录成功")]) },
      { match: /\/runs/, body: RUNS([]) },
      { match: /\/api-cases\/a1/, status: 404,
        body: { code: "not_found", message: "用例不存在或不属于本项目", details: null } },
    ];
    render(<AutomationLinks projectId={PID} caseId={CID} canEdit />);
    await screen.findByTestId("auto-link-table");
    fireEvent.click(screen.getByTestId("auto-link-open-l1"));
    await settled();
    // silent: true ⇒ 这一发的 404 由本卡说成「已经删了或者没权限」，不是 client 的通用 toast。
    expect(document.body.textContent).toContain("已经删了");
    expect(navSpy).not.toHaveBeenCalled();
  });

  it("解除要先确认：确认之前一条 DELETE 都不发，确认之后按服务端回执重取列表", async () => {
    perms(...ALL_PERMS);
    // 这条用例要的是「解完之后屏上说的是**服务端**的话」，所以桩必须真的把那条删掉：
    // `stubs` 的 body 是**赋值时算好的一份常量**，静态桩做不到「DELETE 之后 GET 少一行」——
    // 那样组件重新取到的还是那一行，`auto-link-empty` 永远不出现（这条此前就是这么红的，
    // 而且红得像是组件没刷新）。这里换成本地 fetch 覆盖 + 一份可变的「服务端状态」，
    // 办法与本文件「执行结果三态」那条同款（它用同一招让两条查询分别悬着）。
    const server = { items: [link("l1", "api_case", "a1", "登录成功")] };
    stubs = [
      { match: /\/runs/, body: RUNS([]) },
    ];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = String(init?.method ?? "GET").toUpperCase();
      const raw = init?.body;
      calls.push({ url, method, body: raw ? (JSON.parse(String(raw)) as Record<string, unknown>) : null });
      if (method === "DELETE" && /\/automation-links\/l1$/.test(url)) {
        server.items = [];                        // 服务端真的删了
        return resp(200, OK);
      }
      if (method === "GET" && LINKS_URL.test(url)) return resp(200, LINKS(server.items));
      const r = route(url, method);
      return resp(r.status, r.body);
    });
    render(<AutomationLinks projectId={PID} caseId={CID} canEdit />);
    await screen.findByTestId("auto-link-table");
    const dels = () => calls.filter((c) => c.method === "DELETE").length;
    await openRowMenu("l1", "auto-link-del-l1");
    fireEvent.click(screen.getByTestId("auto-link-del-l1"));
    await waitFor(() => expect(confirmTitles()).toContain("解除这条关联？"));
    // 恰好一张：确认框是 destructive 写面的唯一闸门，弹两张等于多一次误点机会。
    expect(confirmTitles()).toHaveLength(1);
    // 确认之前一条 DELETE 都不发 —— 这一句必须在点「解除」之前问，问晚了它恒真。
    expect(dels()).toBe(0);
    fireEvent.click(screen.getByTestId("auto-link-del-ok"));
    await settledTwice();
    expect(dels()).toBe(1);
    // 解完以服务端为准：列表重新取一次（不是本地把行抽掉）。
    // 数到 2 才算「重取过」；只有 1 说明它只是本地删了行、根本没再问过服务端。
    expect(calls.filter((c) => c.method === "GET" && LINKS_CALL.test(c.url)).length).toBe(2);
    // 服务端说没有，屏上就得说没有（空态而不是留着那一行）。
    expect(await screen.findByTestId("auto-link-empty")).toBeTruthy();
    expect(screen.queryByTestId("auto-link-table")).toBeNull();
  });

  it("只读权限：不渲染「关联」，行里也不给 ⋮（无权限不置灰）；「打开」是读动作，留着", async () => {
    perms("functional:case:read", "api:case:read");
    stubs = [
      { match: LINKS_URL, body: LINKS([link("l1", "api_case", "a1", "登录成功")]) },
      { match: /\/runs/, body: RUNS([]) },
    ];
    render(<AutomationLinks projectId={PID} caseId={CID} canEdit={false} />);
    await screen.findByTestId("auto-link-table");
    expect(screen.queryByTestId("auto-link-open-pick")).toBeNull();
    expect(screen.queryByTestId("auto-link-row-l1-more")).toBeNull();
    expect(screen.getByTestId("auto-link-open-l1")).toBeTruthy();
  });

  it("类型列走 shared 词表，两处「关联」把手在全局只算一处（棘轮按出现次数）", async () => {
    // 读法必须是 `join(dirname(fileURLToPath(import.meta.url)), …)` 而不是
    // `readFileSync(new URL("./AutomationLinks.tsx", import.meta.url))`：本文件是
    // `*.test.tsx`，走 jsdom 环境（vitest.config.ts:18），那里的 `import.meta.url` 不是
    // file: 协议，Node 的 fs 直接抛「The URL must be of scheme file」—— 这条用例原本
    // 就是**因此**红的，连一个断言都没跑到。仓内同类（`api/CaseList.d356.test.tsx:247`、
    // `pages/me.test.tsx:223`）用的都是 fileURLToPath 这一份。
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "AutomationLinks.tsx"), "utf8");
    // 词表只有一份：本卡不许再抄一份 TYPE_LABELS（口径纪律：不在页面里各写一份）。
    // 比的是**剥掉注释之后**的源码，理由见 stripComments 的表头：那句记账注释里就有这个词。
    const code = stripComments(src);
    expect(code).toContain("vocabMeta(SUBJECT_TYPES, v).label");
    expect(code).not.toContain("TYPE_LABELS");
    // emptyStateActions 那把尺子数的是「空态出现次数 + 有无把手」。同一个 data-testid 字面量
    // 在源码里写两遍不是门的问题，但它意味着同一动作可能在同一屏出现两遍 —— 钉死只有一处。
    expect((code.match(/data-testid="auto-link-open-pick"/g) ?? [])).toHaveLength(1);
  });

  it("候选弹窗五条腿各查自己的端点（各列表端点权限位互不相同，所以不是一条通用腿）", async () => {
    perms(...ALL_PERMS);
    stubs = [
      { match: LINKS_URL, body: LINKS([link("l1", "api_case", "a1", "登录成功")]) },
      { match: /\/runs/, body: RUNS([]) },
      { match: /\/api-case-view/, body: CAND([{ id: "a9", name: "刷新令牌" }]) },
      { match: /\/ui-cases/, body: CAND([{ id: "u9", name: "下单流程" }]) },
      { match: /\/adb-cases/, body: CAND([{ id: "d9", name: "蓝牙连接" }]) },
      { match: /\/scenarios\?/, body: CAND([{ id: "s9", name: "下单主链路" }]) },
      // 缺口⑤：性能用例腿走 /performance-cases（perf_case_list，perm=performance:case:read）。
      { match: /\/performance-cases\?/, body: CAND([{ id: "pc9", name: "下单压测" }]) },
    ];
    render(<AutomationLinks projectId={PID} caseId={CID} canEdit />);
    await screen.findByTestId("auto-link-table");
    const urlsBefore = calls.length;
    fireEvent.click(screen.getByTestId("auto-link-open-pick"));
    await screen.findByTestId("auto-link-pick-table");
    // 默认类型 = 第一个读得到的（api_case），一打开就自己发候选请求，不需要人再点「搜索」。
    expect(calls.slice(urlsBefore).some((c) => /api-case-view/.test(c.url))).toBe(true);
    await pickOption("auto-link-pick-type", "UI 用例");
    expect(calls.some((c) => /\/ui-cases\?/.test(c.url))).toBe(true);
    // 五条都要问到：这条用例的名字写的就是「几条腿」，只验少数时 ADB/性能那一条换成任何
    // 别的端点都不会红（`fetcherFor` 的 UI/ADB 共用最后一支 return，最容易一起写错）。
    await pickOption("auto-link-pick-type", "ADB 用例");
    expect(calls.some((c) => /\/adb-cases\?/.test(c.url))).toBe(true);
    await pickOption("auto-link-pick-type", "场景");
    expect(calls.some((c) => /\/scenarios\?/.test(c.url))).toBe(true);
    // 缺口⑤：性能用例腿必须真的打到 /performance-cases（而不是借了别人那条腿）。
    await pickOption("auto-link-pick-type", "性能用例");
    expect(calls.some((c) => /\/performance-cases\?/.test(c.url))).toBe(true);
    // 腿与腿之间不许串台：查 UI 用例的那一发不能顺手打到接口端点上。
    expect(calls.filter((c) => /\/api-case-view\?/.test(c.url)).length).toBe(1);
  });

  // ↓↓ 下面两条钉的是 `AutomationLinkPicker.tsx` 文件头「四条硬口径」里此前**没人钉**的两条
  //    （规则 3 的「拿不到总数就不报数」与规则 4 的「失败与『没有』是两句话」）。
  //    那条注释原先写「每条都被 .test.tsx 钉着」却找不到出处，补测试而不是删注释。

  it("候选取失败 → 弹窗说「没取到——这不代表这类对象不存在」，绝不演成「这一类没有对象」", async () => {
    // 规则 4：四条候选列表都是 `silent: true`（不发全局 toast），失败之后屏上如果只剩
    // 一张空表，那就是把一个挂掉的请求说成「这类资产还没有」—— 本仓最要紧的那类谎，
    // 也正是 F-4 这张卡被重写的起因（主卡的 `catch { setItems([]) }` 同款）。
    perms(...ALL_PERMS);
    stubs = [
      { match: LINKS_URL, body: LINKS([]) },
      { match: /\/api-case-view/, status: 500,
        body: { code: "internal_error", message: "用例索引正在重建", details: null } },
    ];
    render(<AutomationLinks projectId={PID} caseId={CID} canEdit />);
    fireEvent.click(await screen.findByTestId("auto-link-open-pick"));
    const failed = await screen.findByTestId("auto-link-pick-failed");
    expect(failed.textContent).toContain("候选列表没取到");
    expect(failed.textContent).toContain("这不代表这类对象不存在");
    expect(failed.textContent).toContain("用例索引正在重建");
    // 两态互斥：说「没取到」的同一刻不许再说「这一类里没有可关联的对象」。
    expect(screen.queryByTestId("auto-link-pick-none")).toBeNull();
    expect(screen.queryByTestId("auto-link-pick-table")).toBeNull();
    // 重试真的再发一发，并且成功后换成正常态。
    const before = calls.filter((c) => /api-case-view/.test(c.url)).length;
    stubs = [
      { match: LINKS_URL, body: LINKS([]) },
      { match: /\/api-case-view/, body: CAND([{ id: "a9", name: "刷新令牌" }]) },
    ];
    fireEvent.click(screen.getByTestId("auto-link-pick-retry"));
    await settledTwice();
    expect(calls.filter((c) => /api-case-view/.test(c.url)).length).toBeGreaterThan(before);
    expect(await screen.findByTestId("auto-link-pick-table")).toBeTruthy();
    expect(screen.queryByTestId("auto-link-pick-failed")).toBeNull();
  });

  it("候选端点不给 total → 不画「共 N 条」也不画「加载更多」（拿不到总数就不报数）", async () => {
    // 规则 3 的后半句：`total` 只报服务端给的数，**拿不到就不报**。
    // 这一发模拟游标型回执（有 items、没有 total 键）。画「共 0 条」是把「我不知道有多少」
    // 说成「一共就这些」，画「加载更多」是承诺一个点不动的入口。
    perms(...ALL_PERMS);
    stubs = [
      { match: LINKS_URL, body: LINKS([]) },
      { match: /\/api-case-view/, body: { items: [{ id: "a9", name: "刷新令牌" }] } },
    ];
    render(<AutomationLinks projectId={PID} caseId={CID} canEdit />);
    fireEvent.click(await screen.findByTestId("auto-link-open-pick"));
    await screen.findByTestId("auto-link-pick-table");
    // 候选本身照常列出（拿不到总数不等于没有候选）。
    expect(document.body.textContent).toContain("刷新令牌");
    expect(screen.queryByTestId("auto-link-pick-total")).toBeNull();
    expect(screen.queryByTestId("auto-link-pick-more")).toBeNull();
  });
});

// D1063：详情页六枚页签的「关联测试用例」角标数从本卡的 onCount 回填。
describe("D1063 角标计数回填", () => {
  it("成功报服务端 total（不是本地 items.length）；失败报 null，重试成功后报数字", async () => {
    perms(...ALL_PERMS);
    const onCount = vi.fn();
    stubs = [{ match: LINKS_URL, status: 500,
      body: { code: "internal_error", message: "关联表查询超时", details: null } }];
    render(<AutomationLinks projectId={PID} caseId={CID} canEdit onCount={onCount} />);
    await screen.findByTestId("auto-link-failed");
    expect(onCount).toHaveBeenLastCalledWith(null);
    // 两条 items、total 故意给 5（分页下这是常态）：角标只认服务端 total。
    stubs = [{ match: LINKS_URL, body: { items: [
      link("l1", "api_case", "a1", "登录接口"), link("l2", "api_case", "a2", "下单接口"),
    ], total: 5 } }];
    fireEvent.click(screen.getByTestId("auto-link-retry"));
    await screen.findByTestId("auto-link-table");
    await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(5));
  });
});
