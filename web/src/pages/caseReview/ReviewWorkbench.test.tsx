// 评审工作台（F-6，P0）的行为测试。钉的是四件事：
//   · **打开就读得到用例内容**——这是本任务存在的全部理由，所以「步骤描述 + 预期结果在页面上」
//     是第一条断言，而不是顺带断一下标题；
//   · **四态不许互换**：没取到 = error 变体 + 「不代表没有」；取到为空 = 明说没有 + 给把手；
//     读不到 / 已删 = 结论区按不动。失败绝不能被画成一句关于数据的结论。
//   · **以回执为准**：提交失败绝不自动跳下一条（跳了就是把没评的当评过的）；
//   · **队列的分母是本页**：顶栏的 n 必须等于传进来的队列长度。
//
// fetch 在 global 上收口（桩法同 `ui/ReferencesDrawer.test.tsx`），api/client.ts 走真链路，
// 这样「四条读面各发各的 URL」「不通过没意见时一次请求都不发」是被真跑出来的，不是想当然。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Modal } from "antd";

// antd Table / Modal 的响应式判断在 jsdom 里要 matchMedia（同 caseReviewDetail.test.tsx 顶部）。
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
window.scrollTo = (() => undefined) as unknown as typeof window.scrollTo;

import ReviewWorkbench from "./ReviewWorkbench";
import { NO_DATA } from "../../shared/numfmt";
import type { ReviewCaseRow } from "../../api/review";

// ── 夹具 ────────────────────────────────────────────────────────────────────
const PID = "p1";
const RID = "r1";

/** 夹具里只写一次，断言处逐字引用：改了夹具忘了改断言会红，而不是静默通过。 */
const STEP_DESC = "打开登录页并输入正确账号";
const STEP_EXPECTED = "跳转到工作台并显示用户名";

type RowSeed = Partial<ReviewCaseRow> & { case_id: string };

function row(over: RowSeed): ReviewCaseRow {
  return { id: "rl-" + over.case_id, review_id: RID, case_name: "用例 " + over.case_id,
    case_exists: true, result: "pending", re_review: false,
    reviewers: [{ user_id: "u1", name: "张三" }], updated_at: null, ...over };
}

function caseDetail(caseId: string) {
  return { id: caseId, num: 100234, project_id: PID, module_id: "m1", template_id: "t1",
    name: "登录" + caseId, priority: "P1", description: null,
    precondition: "已存在一个启用状态的账号", steps: [{ desc: STEP_DESC, expected: STEP_EXPECTED }],
    remark: null, case_status: "prepare", recycled: false, custom_fields: {},
    owner_id: "u1", owner_name: "张三", tags: [],
    created_by: "u1", created_by_name: "张三", updated_by: null, updated_by_name: null,
    created_at: null, updated_at: null };
}

const DEFECT_BODY = { items: [{ link_id: "l1", defect_id: "d1", num: 9001, title: "下单金额算错",
  status: "new", priority: "P1", severity: null, recycled: false, handle_user_id: null }], total: 1 };
const RELATION_BODY = { predecessors: [{ relation_id: "rel1", relation_type: "predecessor",
  case: { id: "c0", num: 100001, name: "造单" } }], successors: [] };
const ATTACH_BODY = { items: [{ id: "a1", target_type: "functional_case", target_id: "c1",
  role: "attachment", display_name: null,
  blob: { id: "b1", sha256: "s", size: 2048, mime: "image/png", original_name: "截图.png",
    created_at: null },
  created_by: "u1", created_by_name: "张三", created_at: null }] };
const TREE_BODY = { tree: [{ id: "m1", parent_id: null, name: "登录模块", sort: 1,
  status: "normal", case_count: 3, children: [] }], recycled: [] };

type Out = { status: number; json: unknown };
type Handler = (url: string, method: string, body: Record<string, unknown>) => Out;

/** 从 URL 取用例 id：读面是 `/functional-cases/{cid}`，写面是 `/cases/{cid}/results`。 */
function caseIdIn(url: string): string {
  const m = /\/cases\/([^/]+)\/results/.exec(url) ?? /\/functional-cases\/([^/?]+)/.exec(url);
  return m ? decodeURIComponent(m[1]) : "";
}

/** 四条读面 + 结论写面的默认回包。每条用例只写它要改的那一腿，其余走默认——
 *  否则每加一条读面都要在每个用例里补一遍假数据，那正好会掩盖「漏发请求」。 */
const base: Handler = (url, method) => {
  if (url.includes("/functional-modules/tree")) return { status: 200, json: TREE_BODY };
  if (url.includes("/defect-links")) return { status: 200, json: DEFECT_BODY };
  if (url.includes("/relations")) return { status: 200, json: RELATION_BODY };
  if (url.includes("/attachments")) return { status: 200, json: ATTACH_BODY };
  if (/\/case-reviews\/[^/]+\/cases\/[^/]+\/results/.test(url) && method === "GET") {
    return { status: 200, json: { items: [] } };
  }
  if (url.includes("/results") && method === "POST") {
    return { status: 200, json: row({ case_id: caseIdIn(url), result: "pass" }) };
  }
  // 用例详情：`?` 是必要的——列表 `/functional-cases?...` 与详情 `/functional-cases/{id}?...`
  // 都带 project_id，但只有详情那一段路径后面还有 id。
  if (/\/functional-cases\/[^/?]+\?/.test(url)) {
    return { status: 200, json: caseDetail(caseIdIn(url)) };
  }
  return { status: 404, json: { code: "not_found", message: "桩没覆盖这条 URL：" + url } };
};

let handler: Handler = base;
/** 只记 GET：断言「一次 POST 都没发」时，读面的请求不该混进来把计数撑大。 */
const gets: string[] = [];
const posts: Array<{ url: string; body: Record<string, unknown> }> = [];

beforeEach(() => {
  gets.length = 0;
  posts.length = 0;
  handler = base;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = (init?.body ? JSON.parse(String(init.body)) : {}) as Record<string, unknown>;
    if (method === "GET") gets.push(url); else posts.push({ url, body });
    const out = handler(url, method, body);
    // 先 await 再序列化：有的桩把回包挂成 Promise（测「换行那一帧」用），直接 stringify
    // 会把 Pending 本身序列化成 `{}` —— 于是「悬住」当场变成「答了个空对象」，那条用例
    // 会假绿（内容立刻 ready，只是空的）。序列化后再各自 parse：真 fetch 的回包是一次性的，
    // 桩复用同一对象会掩盖「读两次互相改」的错。
    const text = JSON.stringify(await out.json);
    return { ok: out.status < 400, status: out.status,
      json: async () => JSON.parse(text) } as unknown as Response;
  }) as unknown as typeof fetch;
});

afterEach(() => {
  cleanup();
  // 静态 Modal.confirm 挂在 body 上的独立 root，cleanup 拆不掉；不摘会带进下一条用例
  // （同 `ui/ModalShell.test.tsx` 里 Modal.destroyAll() 那笔账）。
  Modal.destroyAll();
  document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
  document.querySelectorAll(".ant-message-notice-wrapper").forEach((n) => n.remove());
  vi.restoreAllMocks();
});

// ── 渲染 / 等待 ─────────────────────────────────────────────────────────────
type Props = { onResult: ReturnType<typeof vi.fn>; onOpenCase: ReturnType<typeof vi.fn>;
  onClose: ReturnType<typeof vi.fn>; onClosed: ReturnType<typeof vi.fn> };

/** 打开工作台并把四个回调都换成 mock 后**返回**：每条用例只关心自己断的那一两个，
 *  再存一份「最后一次」的模块级变量是给测试之间留串味的口子（上一条没清就读到上一条的）。 */
function openWorkbench(over: { queue?: ReviewCaseRow[]; startIndex?: number } = {}): Props {
  const queue = over.queue ?? [row({ case_id: "c1" }), row({ case_id: "c2" })];
  const props: Props = { onResult: vi.fn(), onOpenCase: vi.fn(), onClose: vi.fn(), onClosed: vi.fn() };
  render(<ReviewWorkbench open projectId={PID} reviewId={RID} queue={queue}
    startIndex={over.startIndex ?? 0} {...props} />);
  return props;
}

/** 能**喂回一个新队列**的渲染。第 16 条要钉「父层那份行身份变了之后本地回执还在」，
 *  必须能把一个同内容、不同身份的数组递进去（生产里父层每次 setRows / load() 都是新数组），
 *  上面那个一次性的 render 做不到。feed 只换 queue，open 与 startIndex 原样不动。 */
function renderWB(initial: ReviewCaseRow[]): { feed: (q: ReviewCaseRow[]) => void; props: Props } {
  const props: Props = { onResult: vi.fn(), onOpenCase: vi.fn(), onClose: vi.fn(), onClosed: vi.fn() };
  let queue = initial;
  const view = () => (
    <ReviewWorkbench open projectId={PID} reviewId={RID} queue={queue} startIndex={0} {...props} />
  );
  const h = render(view());
  // feed 递进去的是**新数组**（哪怕内容逐字相同）：这条测试要钉的正是「身份变了别把本地结论冲掉」，
  // 而 React 认的正是数组身份。
  return { props, feed: (q: ReviewCaseRow[]) => { queue = q; h.rerender(view()); } };
}

/** 有次数上限的轮询。**不用 waitFor 重试带副作用的点击**：antd 门户在 RTL 的重试循环里
 *  会把进程冻死（CLAUDE.md「vitest 的坑」）。这里只等「某个读取条件成立」。 */
async function until(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    if (cond()) return;
    await new Promise((r) => { setTimeout(r, 10); });
  }
  throw new Error("等待超时：" + what + " | toasts=" + toasts()
    + " | progress=" + txt("rw-progress") + " | posts=" + posts.length);
}

const byId = (id: string): HTMLElement | null => document.querySelector(`[data-testid="${id}"]`);
const txt = (id: string): string => byId(id)?.textContent ?? "";
/** 折掉空白再比文字标签：antd 给「两个字」的按钮文案中间插一个真空格（提 交），
 *  那是它自己的排版规则、不是本任务的口径，逐字比会红在无关处。
 *  只用于按钮文案；「第 1 / 4 条（本页）」这类口径句子仍按原样逐字比。 */
const label = (id: string): string => txt(id).replace(/\s+/g, "");
const gone = (id: string): boolean => byId(id) === null;
const click = (id: string): void => {
  const el = byId(id);
  if (!el) throw new Error("找不到元素：" + id);
  fireEvent.click(el);
};
const value = (id: string): string => (byId(id) as HTMLTextAreaElement).value;
/** 结论单选：取当前选中的那一项的 value（没有选中返回 ""）。 */
function pickedAction(): string {
  const hit = Array.from(document.querySelectorAll<HTMLInputElement>("[data-testid='rw-action'] input"))
    .find((r) => r.checked);
  return hit?.value ?? "";
}
const actionInputs = (): HTMLInputElement[] =>
  Array.from(document.querySelectorAll<HTMLInputElement>("[data-testid='rw-action'] input"));

/** 等这一条的内容到手。以「步骤文字出现在页面上」为判据：四条读面各发各的，
 *  没有哪个单一请求的完成能代表「整块可以看了」，而步骤文字正是评审要看的东西。 */
async function settle(): Promise<void> {
  await until(() => txt("rw-steps").includes(STEP_DESC), "用例内容渲染出来");
}
async function waitedFor(urlPart: string): Promise<void> {
  await until(() => gets.some((u) => u.includes(urlPart)), "请求发出：" + urlPart);
}

/** Esc 走 rc-dialog 真实链路：它把 keydown 绑在 .ant-modal-wrap 上并判 keyCode===27。 */
function pressEsc(): void {
  const wrap = document.querySelector(".ant-modal-wrap") as HTMLElement | null;
  if (!wrap) throw new Error("弹窗不在 DOM 里，无法按 Esc");
  fireEvent.keyDown(wrap, { key: "Escape", code: "Escape", keyCode: 27, which: 27 });
}

async function confirmBox(): Promise<HTMLElement> {
  await until(() => document.querySelector(".ant-modal-confirm") !== null, "离开确认框出现");
  return document.querySelector(".ant-modal-confirm") as HTMLElement;
}

/** 收起确认框。受控 open 没变时 antd 不会自己拆掉静态 confirm 的 DOM（同
 *  `ui/ModalShell.test.tsx:105-108` 的账），所以「继续编辑」之后要手动摘掉它自己那一层
 *  root —— **只摘含 .ant-modal-confirm 的那层**，主弹窗也住 .ant-modal-root，一锅端会把工作台本体也拆没。 */
function dropConfirm(): void {
  document.querySelectorAll(".ant-modal-root").forEach((n) => {
    if (n.querySelector(".ant-modal-confirm")) n.remove();
  });
}

const toasts = (): string => Array.from(document.querySelectorAll(".ant-message-notice-content"))
  .map((n) => n.textContent).join("|");

/** 「这条评过没有」的**服务端口径**：读 rw-current-result（那行「这条已有结论：X」只在
 *  `row.result !== "pending"` 时渲染）。读数必须取自画面而不是测试自己维护的计数器，
 *  否则测的是测试的算术，不是组件的合并。 */
function serverPending(): boolean {
  return gone("rw-current-result");
}

/** 顶栏那句「第 i / n 条（本页）」里的 i（0 基）。拿不到返回 -1。 */
function progressIndex(): number {
  const m = txt("rw-progress").match(/^第 (\d+) \/ /);
  return m ? Number(m[1]) - 1 : -1;
}
/** 用画面上的上一条/下一条把光标挪到第 i 条：不碰组件内部状态，走的和人是同一套动作。
 *  有次数上限而不是 waitFor —— 移不过去就是坏了，该红在该处。 */
function gotoIndex(i: number): void {
  for (let guard = 0; guard < 40 && progressIndex() !== i; guard += 1) {
    click(progressIndex() < i ? "rw-next" : "rw-prev");
  }
  if (progressIndex() !== i) throw new Error("光标没走到第 " + (i + 1) + " 条");
}

/** 逐条走一遍队列，返回每个位置的「**这一条是哪个用例** = 评过没有」。
 *
 *  用例 id 从 rw-case-name 读（换行时内容会立刻清空，见测试 12，所以读不到陈旧的那一个），
 *  结论从 rw-current-result 读。两个都要：只数「还剩几条」的话，把结论合到**隔壁那条**头上
 *  也能凑出对的条数——而那是比条数错严重得多的错（评审工具把判断落到别人身上）。
 *  夹具里每条用例都能取到详情（名字一定渲染得出来）；已删的那条不走这个函数。 */
async function readVerdicts(q: ReviewCaseRow[]): Promise<string[]> {
  const back = progressIndex();
  const out: string[] = [];
  for (let i = 0; i < q.length; i += 1) {
    gotoIndex(i);
    await until(() => byId("rw-case-name") !== null, "第 " + (i + 1) + " 条的用例名渲染出来");
    const cid = (/登录(c\d+)/.exec(txt("rw-case-name")) ?? [])[1] ?? "?";
    out.push(cid + "=" + (serverPending() ? "待评审" : "已结论"));
  }
  gotoIndex(back);
  return out;
}

/** 等队列的「谁评过 / 谁没评过」长成 want 那样。合并与回流跨两帧，而且提交会把光标推到
 *  下一条，所以是整条队列重读一遍再比，而不是盯当前那条读一次。 */
async function waitVerdicts(q: ReviewCaseRow[], want: string[]): Promise<void> {
  let last: string[] = [];
  for (let i = 0; i < 40; i += 1) {
    last = await readVerdicts(q);
    if (last.join("|") === want.join("|")) return;
    await new Promise((r) => { setTimeout(r, 20); });
  }
  throw new Error("等待超时：队列结论状态是 [" + last.join(", ") + "]，要的是 [" + want.join(", ") + "]");
}

const postResults = (): Array<{ url: string; body: Record<string, unknown> }> =>
  posts.filter((p) => p.url.endsWith("/results"));

// ── 用例 ────────────────────────────────────────────────────────────────────
describe("ReviewWorkbench（F-6）", () => {
  it("1. 打开即读得到步骤内容：步骤描述与预期结果都在页面上", async () => {
    openWorkbench();
    await settle();
    expect(txt("rw-steps")).toContain(STEP_DESC);
    expect(txt("rw-steps")).toContain(STEP_EXPECTED);
    // 基本信息也必须在：评审人要一眼看见优先级 / 模块 / 负责人。
    expect(txt("rw-left")).toContain("P1");
    expect(txt("rw-left")).toContain("登录模块");
    expect(txt("rw-left")).toContain("张三");
    expect(txt("rw-precondition")).toContain("已存在一个启用状态的账号");
    // 四条读面各发各的 URL（前端编排，没有新建聚合端点）。
    expect(gets.some((u) => /\/functional-cases\/c1\?/.test(u))).toBe(true);
    expect(gets.some((u) => u.includes("/functional-cases/c1/defect-links"))).toBe(true);
    expect(gets.some((u) => u.includes("/functional-cases/c1/relations"))).toBe(true);
    expect(gets.some((u) => u.includes("/attachments") && u.includes("target_id=c1"))).toBe(true);
  });

  it("2. 不通过未填意见：一次 POST 都不发，且就地说明原因", async () => {
    openWorkbench();
    await settle();
    fireEvent.click(screen.getByText("不通过"));
    click("rw-submit");
    // 等一会儿才有意义：否则「还没发」和「不会发」长得一模一样。
    await new Promise((r) => { setTimeout(r, 150); });
    expect(postResults()).toHaveLength(0);
    expect(txt("rw-submit-error")).toContain("不通过必须填写意见");
    // 门不该把人已填的选择吞掉。
    expect(pickedAction()).toBe("fail");
  });

  it("3. 填了意见提交：body 是 action=fail + 填的文本；自动前进到下一条 pending；意见清空", async () => {
    const p = openWorkbench();
    await settle();
    fireEvent.click(screen.getByText("不通过"));
    fireEvent.change(byId("rw-comment") as HTMLElement, { target: { value: "缺一条并发场景" } });
    click("rw-submit");
    await until(() => postResults().length === 1, "结论请求发出");
    const req = postResults()[0];
    expect(req.url).toContain("/case-reviews/r1/cases/c1/results");
    expect(req.body).toMatchObject({ project_id: PID, review_id: RID, case_id: "c1",
      action: "fail", comment: "缺一条并发场景" });
    await until(() => txt("rw-progress").includes("第 2 / 2 条"), "顶栏前进到第 2 条");
    await waitedFor("/functional-cases/c2?");
    // 以回执为准：交回父层的是服务端那条回执，不是本地拼出来的 result。
    expect(p.onResult).toHaveBeenCalledTimes(1);
    expect(p.onResult.mock.calls[0][0]).toMatchObject({ case_id: "c1", result: "pass" });
    expect(value("rw-comment")).toBe("");
    expect(pickedAction()).toBe("pass");
  });

  it("4. 上一条/下一条：n 等于队列长度（本页），游标跟着走，且首条时上一条按不动", async () => {
    openWorkbench({ queue: [row({ case_id: "c1" }), row({ case_id: "c2" }),
      row({ case_id: "c3" }), row({ case_id: "c4" })] });
    await settle();
    expect(txt("rw-progress")).toBe("第 1 / 4 条（本页）");
    expect((byId("rw-prev") as HTMLButtonElement).disabled).toBe(true);
    click("rw-next");
    await until(() => txt("rw-progress").includes("第 2 / 4 条"), "前进到第 2 条");
    click("rw-next");
    await until(() => txt("rw-progress").includes("第 3 / 4 条"), "前进到第 3 条");
    click("rw-prev");
    await until(() => txt("rw-progress").includes("第 2 / 4 条"), "退回第 2 条");
    // n 是队列长度、不是服务端 total：这句话里的（本页）就是队列裁定的落点。
    expect(txt("rw-progress")).toContain("/ 4 条（本页）");
    // 等的是**渲染**而不是请求发出：请求在、回包没落地时画面还是空的，
    // 用 waitedFor 断这种句子会稳定假绿（本条第一版就红在这儿）。
    await until(() => txt("rw-case-name").includes("登录c2"), "c2 内容渲染出来");
  });

  it("5. case_exists=false：说「已不存在」、结论区按不动，但下一条照走（不静默跳过）", async () => {
    openWorkbench({ queue: [row({ case_id: "c1", case_exists: false, case_name: null }),
      row({ case_id: "c2" })] });
    await until(() => txt("rw-case-gone").includes("该用例已不存在，无法评审"), "已删提示出现");
    expect((byId("rw-submit") as HTMLButtonElement).disabled).toBe(true);
    const inputs = actionInputs();
    expect(inputs.length).toBe(3);
    expect(inputs.every((r) => r.disabled)).toBe(true);
    // 已删这条**仍然看得见**（静默跳过会让人以为它评过了）。
    expect(txt("rw-case-gone")).toContain("该用例已不存在");
    click("rw-next");
    await until(() => txt("rw-progress").includes("第 2 / 2 条"), "前进到第 2 条");
    expect(gone("rw-case-gone")).toBe(true);
    click("rw-prev");
    await until(() => txt("rw-case-gone").includes("已不存在"), "退回后已删提示又出现");
  });

  it("6. 一条读面 500：只有那一块是 error 变体并能单轴重试，其余三块照常", async () => {
    handler = (url, method, body) => (url.includes("/attachments")
      ? { status: 500, json: { code: "boom", message: "附件服务没应答" } }
      : base(url, method, body));
    openWorkbench();
    // 页签条只住「内容已到手」那一支（读不到内容时连页签都不该画），所以点页签前要先等内容。
    await settle();
    click("rw-tab-attachments");
    await until(() => byId("rw-attachments-error") !== null, "附件这一块进错误态");
    // 「不代表没有」这句必须在：失败绝不能被画成一句关于数据的结论。
    expect(txt("rw-attachments-error")).toContain("附件没取到——不代表没有附件");
    expect(txt("rw-attachments-error")).not.toContain("这个用例没有附件");
    expect(byId("rw-attachments-retry")).toBeTruthy();
    // 其余照常：主读面与另两轴都是数据而不是错误态。
    await settle();
    // 页签是**互斥渲染**（一次只挂当前那一块），所以读哪一块就得先切回那一块。
    click("rw-tab-defects");
    await until(() => byId("rw-defect-row") !== null, "关联缺陷行出现");
    expect(txt("rw-defect-row")).toContain("下单金额算错");
    click("rw-tab-relations");
    await until(() => byId("rw-relation-row") !== null, "依赖关系行出现");
    expect(gone("rw-relations-error")).toBe(true);
    expect(txt("rw-relation-row")).toContain("造单");
    // 单轴重试：只补那一发，不该把别的轴再问一遍。
    click("rw-tab-attachments");
    const before = gets.length;
    handler = base;
    click("rw-attachments-retry");
    await until(() => byId("rw-attachment-row") !== null, "重试后附件行出现");
    expect(gets.length - before).toBe(1);
  });

  it("6b. 403 与 500 是两句话：无权限走 locked 变体、不给重试，也不画空态", async () => {
    handler = (url, method, body) => (url.includes("/defect-links")
      ? { status: 403, json: { code: "insufficient_permission", message: "没权限",
        details: { perm: "functional:case:read" } } }
      : base(url, method, body));
    openWorkbench();
    await until(() => byId("rw-defects-locked") !== null, "关联缺陷报无权限");
    expect(txt("rw-defects-locked")).toContain("这一项需要「functional:case:read」权限");
    // 「没权限」与「加载失败」是两句话：这一条不许长成错误态那一句。
    expect(gone("rw-defects-error")).toBe(true);
    expect(txt("rw-defects-locked")).not.toContain("刷新或重试");
    // 无权限的把手**不渲染**（本仓口径：不渲染而不是置灰）——重试对没权限毫无用处。
    expect(gone("rw-defects-retry")).toBe(true);
    // 读不到 ≠ 没有：两句不许互换。
    expect(txt("rw-defects-locked")).not.toContain("这个用例没有关联缺陷");
    expect(gone("rw-defects-empty")).toBe(true);
  });

  it("6c. 主读面 403 也是两句话：整体走 locked 而不是 error，不给重试", async () => {
    handler = (url, method, body) => (/\/functional-cases\/c1\?/.test(url)
      ? { status: 403, json: { code: "insufficient_permission", message: "没权限",
        details: { perm: "functional:case:read" } } }
      : base(url, method, body));
    openWorkbench();
    await until(() => byId("rw-case-locked") !== null, "整体报无权限");
    expect(txt("rw-case-locked")).toContain("这一项需要「functional:case:read」权限");
    expect(gone("rw-case-error")).toBe(true);
    expect(gone("rw-case-retry")).toBe(true);
    expect((byId("rw-submit") as HTMLButtonElement).disabled).toBe(true);
  });

  it("7. 全部评完：toast 说「本页 n 条已全部评审」，父层收到退出通知", async () => {
    const p = openWorkbench();
    await settle();
    // 还剩下一条待评审时，主按钮不许提前承诺「提交」。
    expect(label("rw-submit")).toBe("提交并下一条");
    click("rw-submit");
    await until(() => txt("rw-progress").includes("第 2 / 2 条"), "前进到最后一条");
    // 最后一条没有「下一条」可去，按钮就该只说「提交」。
    expect(label("rw-submit")).toBe("提交");
    click("rw-submit");
    await until(() => toasts().includes("全部评审"), "全部评完的 toast 出现");
    expect(toasts()).toContain("本页 2 条已全部评审"); // 分母写明是本页
    expect(p.onClosed).toHaveBeenCalledTimes(1);
    expect(p.onClose).toHaveBeenCalledTimes(1);
  });

  it("8. 提交失败：停在当前条、错误就地显示，且不动父层", async () => {
    handler = (url, method, body) => (url.endsWith("/results")
      ? { status: 403, json: { code: "forbidden", message: "只有分派评审人或系统管理员可以提交结论" } }
      : base(url, method, body));
    const p = openWorkbench();
    await settle();
    click("rw-submit");
    await until(() => byId("rw-submit-error") !== null, "提交错误就地出现");
    expect(txt("rw-submit-error")).toContain("只有分派评审人或系统管理员可以提交结论");
    expect(txt("rw-progress")).toContain("第 1 / 2 条"); // 没跳走
    expect(p.onResult).not.toHaveBeenCalled();
    expect(p.onClose).not.toHaveBeenCalled();
    // 队列也没被推进（本地队列与画面一致）。
    expect(txt("rw-case-name")).toContain("登录c1");
  });

  it("9. 选了结论没提交 → Esc 走脏门：继续编辑原样还在，放弃修改才关", async () => {
    const p = openWorkbench();
    await settle();
    fireEvent.click(screen.getByText("不通过"));
    fireEvent.change(byId("rw-comment") as HTMLElement, { target: { value: "半路想改主意" } });
    pressEsc();
    const box = await confirmBox();
    expect(box.textContent).toContain("放弃未保存的修改？");
    fireEvent.click(box.querySelector('[data-testid="shell-leave-confirm-keep"]') as HTMLElement);
    expect(p.onClose).not.toHaveBeenCalled();
    dropConfirm();
    expect(p.onClosed).not.toHaveBeenCalled();
    expect(value("rw-comment")).toBe("半路想改主意");
    expect(pickedAction()).toBe("fail");
    // 选「放弃修改」才真的关，且两条通知都响（关掉 + 父层该重拉）。
    pressEsc();
    const box2 = await confirmBox();
    fireEvent.click(box2.querySelector('[data-testid="shell-leave-confirm-discard"]') as HTMLElement);
    await until(() => p.onClose.mock.calls.length === 1, "放弃后关掉");
    expect(p.onClosed).toHaveBeenCalledTimes(1);
  });

  it("9b. 默认结论 pass + 空意见 = 不脏：Esc 直通关闭，不问「放弃未保存的修改」", async () => {
    const p = openWorkbench();
    await settle();
    pressEsc();
    await until(() => p.onClose.mock.calls.length === 1, "不脏时直接关掉");
    expect(document.querySelector(".ant-modal-confirm")).toBeNull();
    expect(p.onClosed).toHaveBeenCalledTimes(1);
  });

  it("10. 键盘：Ctrl+Enter 与 Meta+Enter 都提交（Mac），走的是同一条 submit", async () => {
    openWorkbench();
    await settle();
    fireEvent.keyDown(byId("rw-body") as HTMLElement, { key: "Enter", ctrlKey: true });
    await until(() => postResults().length === 1, "Ctrl+Enter 发出提交");
    expect(postResults()[0].body).toMatchObject({ action: "pass", case_id: "c1" });
    await until(() => txt("rw-progress").includes("第 2 / 2 条"), "提交后前进");
    fireEvent.keyDown(byId("rw-body") as HTMLElement, { key: "Enter", metaKey: true });
    await until(() => postResults().length === 2, "Meta+Enter 也发提交");
    expect(postResults()[1].body).toMatchObject({ case_id: "c2" });
  });

  it("10b. 键盘挂在容器而不是 window：焦点在工作台外时不该抢走按键", async () => {
    const p = openWorkbench();
    await settle();
    // 容器外（document）按 Ctrl+Enter：工作台不该发结论。
    fireEvent.keyDown(document, { key: "Enter", ctrlKey: true });
    await new Promise((r) => { setTimeout(r, 60); });
    expect(postResults()).toHaveLength(0);
    expect(p.onClose).not.toHaveBeenCalled();
  });

  it("11. 步骤为空 = 明说「没有写步骤」并给去补的把手（不画一张空表假装正常）", async () => {
    handler = (url, method, body) => (/\/functional-cases\/c1\?/.test(url)
      ? { status: 200, json: { ...caseDetail("c1"), steps: [] } }
      : base(url, method, body));
    const p = openWorkbench();
    await until(() => byId("rw-steps-empty") !== null, "步骤空态出现");
    expect(txt("rw-steps-empty")).toContain("这个用例没有写步骤");
    click("rw-steps-goto"); // 空态自带把手（emptyStateActions 的口径）
    expect(p.onOpenCase).toHaveBeenCalledWith("c1");
  });

  it("12. 换下一条时上一条的内容一个字都不残留（评审工具最怕把 A 画在 B 上）", async () => {
    openWorkbench();
    await settle();
    expect(txt("rw-case-name")).toContain("登录c1");
    // 让 c2 的用例体回包悬住：这一帧最考验清场。resolve 存在对象里而不是裸变量——
    // TS 对闭包内的赋值不做流分析，裸 `let release` 会一直窄成 null，于是调用处报「不可调用」。
    // resolve 给的是**回包本体**（不是 {status,json} 外壳）：桩在序列化之前 await 这个 Promise。
    const gate: { resolve: (body: unknown) => void } = {
      resolve: () => { throw new Error("c2 的回包并没有被挂起，桩改错了"); },
    };
    handler = (url, method, body) => (url.includes("/functional-cases/c2?")
      ? { status: 200, json: new Promise<unknown>((res) => { gate.resolve = res; }) }
      : base(url, method, body));
    click("rw-next");
    await until(() => byId("rw-case-pending") !== null, "新一条进入加载中");
    expect(txt("rw-case-name")).not.toContain("登录c1");
    expect(txt("rw-left")).not.toContain(STEP_DESC);
    expect(txt("rw-left")).toContain("用例内容加载中");
    gate.resolve(caseDetail("c2"));
    await until(() => txt("rw-case-name").includes("登录c2"), "c2 内容落地");
  });

  it("13. 主读面失败 = 整体错误态 + 重试；重试取到后结论区恢复可用", async () => {
    handler = (url, method, body) => (/\/functional-cases\/c1\?/.test(url)
      ? { status: 500, json: { code: "boom", message: "用例服务没应答" } }
      : base(url, method, body));
    openWorkbench();
    await until(() => byId("rw-case-error") !== null, "整体错误态出现");
    expect(txt("rw-case-error")).toContain("用例内容没取到");
    // 内容读不到就不许按得动结论钮：看不见的东西没法下结论。
    expect((byId("rw-submit") as HTMLButtonElement).disabled).toBe(true);
    expect(actionInputs().every((r) => r.disabled)).toBe(true);
    const before = gets.length;
    handler = base;
    click("rw-case-retry");
    await until(() => txt("rw-steps").includes(STEP_DESC), "重试后内容到手");
    expect((byId("rw-submit") as HTMLButtonElement).disabled).toBe(false);
    expect(gets.length - before).toBe(1); // 重试只补那一发
  });

  it("13b. 三条从属轴取到但为空：各自说明去哪儿补，并都自带把手", async () => {
    // 桩要在 render **之前**换：effect 在 render 之后立刻发那四发，先 render 再换桩的话
    // 首帧用的还是默认桩（返回**有数据**），之后无论怎么等轴上都是数据而不是空。
    handler = (url, method, body) => {
      if (url.includes("/defect-links")) return { status: 200, json: { items: [], total: 0 } };
      if (url.includes("/relations")) return { status: 200, json: { predecessors: [], successors: [] } };
      if (url.includes("/attachments")) return { status: 200, json: { items: [] } };
      return base(url, method, body);
    };
    const p = openWorkbench();
    // 三条轴各是一句话、三个把手：同一段文案抄三遍是巧合，各钉各的才不会一起漂。
    await settle();
    expect(txt("rw-defects-empty")).toContain("这个用例没有关联缺陷");
    expect(byId("rw-defects-goto")).toBeTruthy();
    click("rw-tab-relations");
    await until(() => byId("rw-relations-empty") !== null, "依赖空态出现");
    expect(txt("rw-relations-empty")).toContain("这个用例没有前后置依赖");
    expect(byId("rw-relations-goto")).toBeTruthy();
    click("rw-tab-attachments");
    await until(() => byId("rw-attachments-empty") !== null, "附件空态出现");
    expect(txt("rw-attachments-empty")).toContain("这个用例没有附件");
    expect(byId("rw-attachments-goto")).toBeTruthy();
    click("rw-attachments-goto");
    expect(p.onOpenCase).toHaveBeenLastCalledWith("c1");
  });

  it("14. 从队列中间进场、评完尾部：说的是「还剩 m 条」而不是「已全部评审」，且不关窗", async () => {
    // 复现的是真实交互：本页 4 条全 pending，评审人从**第 3 行的行首「评审」**进来
    // （生产里 `openWorkbench(r)` 把 startIndex 定在这一行），评完第 3、第 4 条。
    // 旧实现只往后扫，扫到队尾就把「光标之后没有了」当「全部评完」，弹出
    // 「本页 4 条已全部评审」并把抽屉关掉，而第 1、2 条根本没看过 —— 撒的偏偏是
    // 决定「人能不能走开」的那一句。测试 7 从 index 0 进场，正好扫不到这条撒谎分支。
    const q = [row({ case_id: "c1" }), row({ case_id: "c2" }),
      row({ case_id: "c3" }), row({ case_id: "c4" })];
    const p = openWorkbench({ queue: q, startIndex: 2 });
    await settle();
    expect(txt("rw-progress")).toBe("第 3 / 4 条（本页）");
    click("rw-submit");                       // 评第 3 条
    await until(() => txt("rw-progress").includes("第 4 / 4 条"), "前进到第 4 条");
    // 等结论区可用再点：前进那一帧内容刚清空，那时按钮是真的按不动（看不见不许下结论）。
    await until(() => !(byId("rw-submit") as HTMLButtonElement).disabled, "第 4 条内容到手");
    click("rw-submit");                       // 评第 4 条（队尾）
    await until(() => toasts().includes("本页还剩 2 条待评审"), "报的是还剩几条");
    expect(toasts()).not.toContain("全部评审");
    // 抽屉必须还在：人还在队列中间，关窗等于把人踢出去。
    expect(byId("rw-body")).toBeTruthy();
    expect(p.onClose).not.toHaveBeenCalled();
    expect(p.onClosed).not.toHaveBeenCalled();
    // 光标原地不动，前面那两条也还原样躺在队列里待评审。
    expect(txt("rw-progress")).toBe("第 4 / 4 条（本页）");
    expect(await readVerdicts(q)).toEqual(
      ["c1=待评审", "c2=待评审", "c3=已结论", "c4=已结论"]);
  });

  it("15. 重入门：连按两次 Ctrl+Enter 只发一笔结论，父层中途换进来的队列也不被吞", async () => {
    // antd 的 loading 只挡鼠标点击，容器 onKeyDown 是直接调 submit() 的。
    // 让 POST 悬住才有得测：回包太快时 busy 早就落了，第二次按键本来也进不去。
    const gate: { resolve: (body: unknown) => void } = {
      resolve: () => { throw new Error("POST 没被挂起，桩改错了"); },
    };
    handler = (url, method, body) => (url.endsWith("/results") && method === "POST"
      ? { status: 201, json: new Promise<unknown>((res) => { gate.resolve = res; }) }
      : base(url, method, body));
    const h = renderWB([row({ case_id: "c1" }), row({ case_id: "c2" })]);
    await settle();
    const body = byId("rw-body") as HTMLElement;
    fireEvent.keyDown(body, { key: "Enter", ctrlKey: true });
    await until(() => postResults().length === 1, "第一笔提交发出");
    fireEvent.keyDown(body, { key: "Enter", ctrlKey: true });
    fireEvent.keyDown(body, { key: "Enter", ctrlKey: true });
    // 让出若干拍：没有重入门的话这几拍足够把第二、三笔发出去。
    await new Promise((r) => { setTimeout(r, 120); });
    expect(postResults()).toHaveLength(1);

    // 同一扇门还挡住另一件事：回执在飞的那段时间里父层把 queue 换了进来（生产里关掉抽屉后
    // load() 会重拉、队列中间进来一条新用例同理）。这里**从队头插一条**，让「下标」和
    // 「case_id」从此对不上：按下标合并会把结论落到插进来的那条头上，被评的那条反而还是
    // pending —— 评审工具把判断安到别的用例身上，比条数算错严重得多。
    const withHead = [row({ case_id: "c0" }), row({ case_id: "c1" }), row({ case_id: "c2" })]
      .map((r) => ({ ...r }));
    h.feed(withHead);
    await until(() => txt("rw-progress").includes("/ 3 条"), "父层插进来的那条进来");
    gate.resolve(row({ case_id: "c1", result: "pass" }));
    await waitVerdicts(withHead, ["c0=待评审", "c1=已结论", "c2=待评审"]);
    expect(h.props.onClose).not.toHaveBeenCalled();
  });

  it("16. 父层那份行的身份变了，本地已下的结论按 case_id 留住（不整份覆盖）", async () => {
    // 父层每次 setRows / load() 给的都是**新数组**，那个回流 effect 今天写的是
    // `setLocalQueue(queue)`：身份一变就整份覆盖，把之前每一笔合并的结果全冲掉。
    // 症状被抽屉遮罩挡着不明显，但正是它让「按下标合并」变成承重的东西。
    const q = [row({ case_id: "c1" }), row({ case_id: "c2" }), row({ case_id: "c3" })];
    const h = renderWB(q);
    await settle();
    // 先点再读：readVerdicts 会把光标移出去再移回来，那一趟让当前条重新取内容，
    // 内容没到手时结论区是**真的按不动**（看不见不许下结论），点下去会红在无关处。
    click("rw-submit");                      // 评第 1 条 → 回执 pass
    await waitVerdicts(q, ["c1=已结论", "c2=待评审", "c3=待评审"]);
    // 父层那份「变了」：三条同内容、但身份是新的（生产里 load() 回来的就是这种东西）。
    const refreshed = q.map((r) => ({ ...r }));
    h.feed(refreshed);
    await new Promise((r) => { setTimeout(r, 60); });
    expect(h.props.onClose).not.toHaveBeenCalled();
    // 留住的是服务端那条回执，不是本地乐观翻转：第 1 条仍是 pass，另两条仍待评审。
    expect(await readVerdicts(refreshed)).toEqual(["c1=已结论", "c2=待评审", "c3=待评审"]);
  });

  it("17. 关联缺陷的状态走姊妹页那张中文词表：画「新建」而不是原码 new", async () => {
    // 桩里的 DEFECT_BODY.status 就是 "new"（api/defect.ts:88 词表内的码）。
    // 渲染**同一份** CaseDefectLink 的姊妹页 functionalCaseDetail.tsx:124 画「新建」，
    // 这里画生码会让用户以为是两种状态。
    openWorkbench();
    await settle();
    await until(() => byId("rw-defect-row") !== null, "关联缺陷行出现");
    expect(txt("rw-defect-row")).toContain("新建");
    expect(txt("rw-defect-row")).not.toContain("new");
  });

  it("18. 「没取到」的哨兵是 shared/numfmt 的 NO_DATA，不是手抄的全角破折号", async () => {
    // 模块树挂了不挡评审（那是一格装饰），但画出来的必须是 NO_DATA。
    // `shared/numfmt.ts:16-21` 写明它是**半角连字符**且「新代码从本文件导入，不再各页自定」。
    handler = (url, method, body) => (url.includes("/functional-modules/tree")
      ? { status: 500, json: { code: "boom", message: "模块树没应答" } }
      : base(url, method, body));
    openWorkbench();
    await settle();
    expect(txt("rw-left")).toContain("模块 " + NO_DATA);
    // 反向那句才是承重的：正向含 NO_DATA 的断言对手抄一个逐字符相同的值照样绿。
    // 那个「不该出现」的值按码位写而不是把字符打进源码 —— 半角连字符与全角破折号
    // （U+2014）在多数字体里看着同一个样，打进去会让这条断言在该红的时候看着像对的。
    expect(txt("rw-left")).not.toContain("模块 " + String.fromCharCode(0x2014));
  });
});
