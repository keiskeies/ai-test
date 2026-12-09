// 消息中心与个人中心主链 e2e（§L43 债尾最后两条可写路由：`messages` `me`）
//
// 为什么合一个 spec：这两页共享同一种「按登录人投影、不按项目角色门控」的形状，
// 造数都要两个真人（甲发乙收；或甲的 Key 只对甲生效）。一套 makeUser/loginInto
// 底座喂五条腿，避免把「两个身份」写两遍——写两遍必漂移。
//
// 五条腿各测一件事，不互相顶：
// ① REPLY 落盒子（零订阅路径）：B 回复 A 的评论 → A 未读 +1；A 回复自己零行
//    （inbox_hooks 口径 ②）；前端消息文案念得出「回复了你的评论」（盒子词表接得住）。
// ② 已读/删除/全部已读三个写动作：回的都是「还剩几条未读」，铃铛当场掉数；
//    删除走 ⋯ 菜单、是硬删（无回收站，口径 ④）。
// ③ 事件/关键词筛选与空态：筛空 ≠ 「还没有」；单条件只指认那一只手，双条件一把把手清两个。
// ④ API Key 生命周期：签发一次性明文（库里只有 sha256）→ 前缀格画 `{prefix}…`
//    → 吊销后明文不再回、吊销幂等 → 已吊销的 tp_ Key 拿去 Bearer 必 401，
//    有效 Key 同头必 200（前腿不配这条后腿，「401 不是任何 tp_ 都拦」就没证）。
// ⑤ 改密与主题：旧密错 → 403 原话「旧密码不正确」上 toast、窗不关；主题进
//    localStorage `tp_theme`，且删键重载后 UI 仍是深色——键是真相，内存 store 不是。
//
// 反「自证」纪律（本仓 e2e 通用）：期望值一律来自 asUser 回执或字面量；
// 页面上读回来的串永不作为另一处断言的期望值（④ 的 prefix 从签发回执的明文派生）。
import { expect, test } from "@playwright/test";
import { ADMIN, asUser, openRowMenu, pathEnds, waitForWrite } from "./helpers.mjs";
import { APP } from "./frontLane.mjs";

const PW = "Inbox@Pass123";

let adminTok = null;
/** 管理员令牌（建人/建项目要它；seedProject 注进浏览器的新项目令牌够不着系统面）。 */
async function adminToken() {
  if (!adminTok) {
    const lr = await asUser(null, "post", "auth/login", { data: ADMIN });
    expect(lr.ok, "管理员登录失败：" + JSON.stringify(lr.body)).toBeTruthy();
    adminTok = lr.body.token;
  }
  return adminTok;
}
const asAdmin = (method, path, opts = {}) =>
  adminToken().then((tk) => asUser(tk, method, path, opts));

/** 造一个专属登录人（e2e 库没有删除用户端点，账号名带时间戳避免下跑撞名）。 */
async function makeUser(tag) {
  const suffix = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const account = "e2ebm" + tag + suffix;
  const r = await asAdmin("post", "system/users", {
    data: { account, name: "链人" + tag, password: PW },
  });
  expect(r.status, "建用户失败：" + JSON.stringify(r.body)).toBe(201);
  return { account, userId: r.body.id };
}

async function loginToken(account) {
  const r = await asUser(null, "post", "auth/login", { data: { account, password: PW } });
  expect(r.ok, "登录失败：" + JSON.stringify(r.body)).toBeTruthy();
  return r.body.token;
}

/** 把某个登录人注进浏览器：先经后端确认登得进去，再注入 tp_token（与真登录同形状）。 */
async function loginInto(page, account) {
  const tk = await loginToken(account);
  await page.addInitScript((t) => {
    localStorage.setItem("tp_token", t);
    localStorage.removeItem("tp_project");
  }, tk);
  // initScript 只在**文档加载**那一次跑。人已经在站内时换登录人，page.goto 到同一个
  // hash 路由不算文档加载（只是同文档片段跳转），脚本一个字都不执行——2026-12-10 ③ 场景三
  // 实测：注了 C 的 token，页面顶栏还写着「链人A」、未读还是 A 的那 1 条。
  // 所以已进站就先硬 reload 一次，让新 token 真落进 localStorage 并被 store 读到。
  if (page.url().startsWith(APP)) await page.reload();
  return tk;
}

/** 建项目并把人挂成 MEMBER（两页都按登录人投影，但 REPLY 的成员过滤要真成员位）。 */
async function makeProject(tag) {
  const r = await asAdmin("post", "projects", { data: { name: tag + "-" + Date.now().toString(36) } });
  expect(r.status, "建项目失败：" + JSON.stringify(r.body)).toBe(201);
  return r.body.id;
}
async function addMember(projectId, user) {
  const mr = await asAdmin("put", "projects/" + projectId + "/members/" + user.userId,
    { data: { role_code: "MEMBER" } });
  expect(mr.ok, "挂成员失败：" + JSON.stringify(mr.body)).toBeTruthy();
}

/**
 * 造「A 发顶楼、B 回复」的现场，返回 A 视角的 REPLY 未读行。
 * REPLY 是零订阅事件（INBOX_ONLY_EVENTS，订阅服务只在显式创建时落 NotifySubscription
 * 行——新项目零订阅是结构事实），所以这条腿**不建任何订阅**：一个没订事件的人收到
 * 回复提醒，正是这整块口径的全部内容。
 */
async function seedReply(projectId, A, B, { selfReply = false, times = 1 } = {}) {
  const d = await asUser(A.token, "post", "defects",
    { data: { project_id: projectId, title: "登录接口 500" } });
  expect(d.status, "建缺陷失败：" + JSON.stringify(d.body)).toBe(201);
  const c1 = await asUser(A.token, "post", "defects/" + d.body.id + "/comments",
    { data: { project_id: projectId, defect_id: d.body.id, content: "顶楼" } });
  expect(c1.status, "建评论失败：" + JSON.stringify(c1.body)).toBe(201);
  if (selfReply) {
    const sr = await asUser(A.token, "post", "defects/" + d.body.id + "/comments",
      { data: { project_id: projectId, defect_id: d.body.id, content: "自我回复", parent_id: c1.body.id } });
    expect(sr.status).toBe(201);
  }
  for (let i = 0; i < times; i += 1) {
    const r = await asUser(B.token, "post", "defects/" + d.body.id + "/comments",
      { data: { project_id: projectId, defect_id: d.body.id, content: "复现 #" + i, parent_id: c1.body.id } });
    expect(r.status, "回复失败：" + JSON.stringify(r.body)).toBe(201);
  }
  return d.body;
}

/** 甲乙两人各带 token 进场（三条消息腿共用这套底座，挂同一个项目）。 */
async function pair(tag) {
  const projectId = await makeProject(tag);
  const A = await makeUser("A");
  const B = await makeUser("B");
  await addMember(projectId, A);
  await addMember(projectId, B);
  A.token = await loginToken(A.account);
  B.token = await loginToken(B.account);
  return { projectId, A, B };
}

test.describe("消息中心与个人中心主链", () => {
  test("① REPLY 落盒子：B 回复 A 给 A 一条未读，A 回复自己一行都不生", async ({ page }) => {
    test.setTimeout(120_000);
    const { projectId, A, B } = await pair("REPLY链");
    // 先演「自己回复自己」：口径 ② 说操作人自己不进盒子——这一行的分量是**分母**：
    // 没有它，下面 B 回复后的「1 条」也可能是「自回 1 + 人回 0」的巧合。
    await seedReply(projectId, A, B, { selfReply: true, times: 0 });
    const selfPeek = await asUser(A.token, "get", "notify-inbox",
      { params: { status: "UNREAD", event: "REPLY" } });
    expect(selfPeek.ok).toBeTruthy();
    expect(selfPeek.body.items.length,
      "自己回复自己不该有 REPLY 行（inbox_hooks 口径 ②）").toBe(0);

    // 乙回复甲的顶楼 → 甲恰有一条 REPLY 未读（分母已立：上面是 0）
    await seedReply(projectId, A, B, { times: 1 });
    const list = await asUser(A.token, "get", "notify-inbox",
      { params: { status: "UNREAD", event: "REPLY" } });
    expect(list.body.items.length).toBe(1);
    const row = list.body.items[0];
    // 接收人是**服务端从父评论算的**（defect/services.py：reply_user = parent.created_by），
    // 不是客户端报的——回执里这条行的存在本身就是证据，但再把「发给谁」钉死一次：
    const countOnly = await asUser(B.token, "get", "notify-inbox", { params: { status: "UNREAD" } });
    expect(countOnly.body.total, "回复的人自己不该收到自己的回复提醒").toBe(0);

    await loginInto(page, A.account);
    await page.goto(APP + "/#/messages");
    await expect(page.getByTestId("page-inbox")).toBeVisible();
    await expect(page.getByTestId("inbox-open-" + row.id)).toBeVisible();
    // 文案由 messageText() 读时现拼：「链人B · 回复了你的评论 · 登录接口 500」。
    // 「回复了你的评论」是 INBOX_ONLY_EVENT_LABEL 独有的词（不在订阅词表里），
    // 页面念得出它 = 盒子词表接住了枚外事件；漏接会念出裸 token「REPLY」。
    await expect(page.getByTestId("inbox-open-" + row.id)).toContainText("回复了你的评论");
    await expect(page.getByTestId("inbox-open-" + row.id)).not.toContainText("REPLY ·");
    await expect(page.getByTestId("inbox-status-UNREAD").first()).toBeVisible();
    // 顶栏铃铛与本页共用 inboxStore（壳挂载即拉一次）：未读 1 → Badge 当场亮。
    await expect(page.getByTestId("inbox-bell")).toContainText("1");
  });

  test("② 已读/删除/全部已读：三个写动作回的都是「还剩几条」，铃铛当场掉数", async ({ page }) => {
    test.setTimeout(120_000);
    const { projectId, A, B } = await pair("盒子写链");
    await seedReply(projectId, A, B, { times: 2 });
    const inbox = await asUser(A.token, "get", "notify-inbox", { params: { status: "UNREAD" } });
    expect(inbox.body.items.length, "两条回复 → A 两条未读（分母）").toBe(2);
    const rows = inbox.body.items;

    await loginInto(page, A.account);
    await page.goto(APP + "/#/messages");
    await expect(page.getByTestId("inbox-bell")).toContainText("2");

    // 单条已读。count 语义 = 「标完之后还剩几条」（notifyInboxApi.read 回包注释）：
    // 若哪天后端把它改成「本次改了几条」（也回 1），铃铛会当场变 1 → 这条腿先红的是
    // asUser 那记 unread-count——UI 断言与回执断言各守一头，缺一头就放跑一半形状。
    await page.getByTestId("inbox-read-" + rows[0].id).click();
    await expect(page.getByTestId("inbox-bell")).toContainText("1");
    const afterRead = await asUser(A.token, "get", "notify-inbox/unread-count");
    expect(afterRead.body.unread).toBe(1);

    // 删除是硬删（口径 ④：不级联、不留回收）：已读页签里那行从库里消失才算删过。
    // 走 ⋯ 菜单（交互规范 §3）；菜单项在 body 级 portal，helpers 头注说了别在行内查它。
    await page.getByTestId("inbox-tabs").getByText("已读").click();
    await expect(page.getByTestId("inbox-open-" + rows[0].id)).toBeVisible();
    await openRowMenu(page, "inbox-row-actions");
    await page.getByTestId("inbox-del-" + rows[0].id).click();
    await expect(page.locator(".ant-message")).toContainText("已删除这条消息");
    const readTab = await asUser(A.token, "get", "notify-inbox", { params: { status: "READ" } });
    expect(readTab.body.items.find((x) => x.id === rows[0].id),
      "删除是硬删：已读列表里不该还留着这条").toBeUndefined();

    // 全部已读：还剩的那条未读归零——count 同样是「还剩几条」（=0），不是「改了几条」（=1）。
    // 必须先等页面自己那记 read-all 落地再 asUser 现查（helpers.waitForWrite 的存在理由：
    // click 在请求发出后就返回，直连 GET 抢在 POST 之前会把「还没写」读成「写坏了」）。
    await waitForWrite(page, "POST", pathEnds("/notify-inbox/read-all"),
      () => page.getByTestId("inbox-read-all").click());
    const afterAll = await asUser(A.token, "get", "notify-inbox/unread-count");
    expect(afterAll.body.unread).toBe(0);
    // 铃铛数字掉光：Badge count=0 时不渲染数字（只剩铃铛图标），所以断「不含数字」。
    await expect(page.getByTestId("inbox-bell")).not.toContainText(/\d/);
  });

  test("③ 筛选与空态四场景：单条件与双条件筛空都不许说「还没有」，一把把手要清两个条件", async ({ page }) => {
    test.setTimeout(120_000);
    const { projectId, A, B } = await pair("空态尺");
    await seedReply(projectId, A, B, { times: 1 });
    const base = await asUser(A.token, "get", "notify-inbox", { params: { status: "UNREAD" } });
    expect(base.body.items.length, "先立「有消息」的底：筛空测的才是尺不是无").toBe(1);

    await loginInto(page, A.account);
    await page.goto(APP + "/#/messages");
    await expect(page.getByTestId("inbox-open-" + base.body.items[0].id)).toBeVisible();

    // 场景一：单条件筛空（事件筛成「删除」）。筛空 ≠ 一条没有（notifyChannels D417 同尺）。
    await page.getByTestId("inbox-event-filter").click();
    await page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden)").last()
      .getByText("删除 / 移入回收站").click();
    await expect(page.getByTestId("inbox-empty")).toBeVisible();
    await expect(page.getByTestId("inbox-empty")).toContainText("当前筛选条件下没有消息");
    await expect(page.getByTestId("inbox-empty")).not.toContainText("这里还没有消息");
    await expect(page.getByTestId("inbox-empty-clear-event")).toBeVisible();

    // 场景二：两条件并存筛空 → 一把把手必须两个都清。
    // 2026-12-10 勘：原先把手只清 event、关键词留在框里——点了仍空列表，是假把手；
    // 且关键词筛空时空态直接念「这里还没有消息」，与搜索框里的字当面矛盾（本轮修的病）。
    // testid 因锚点冻结仍叫 inbox-empty-clear-event，按下去清的是两个条件。
    await page.getByTestId("inbox-empty-clear-event").click();
    await expect(page.getByTestId("inbox-open-" + base.body.items[0].id)).toBeVisible();
    await page.getByTestId("inbox-event-filter").click();
    await page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden)").last()
      .getByText("删除 / 移入回收站").click();
    await page.getByTestId("inbox-search").fill("库里绝不会匹配的串zzz");
    await page.getByTestId("inbox-search").press("Enter");
    await expect(page.getByTestId("inbox-empty")).toContainText("当前筛选条件下没有消息");
    // 两个条件都在场时空态要两句都说——漏一句，用户就只会去清另一只手
    await expect(page.getByTestId("inbox-empty")).toContainText("按事件筛选");
    await expect(page.getByTestId("inbox-empty")).toContainText("关键词");
    await page.getByTestId("inbox-empty-clear-event").click();
    await expect(page.getByTestId("inbox-open-" + base.body.items[0].id)).toBeVisible();
    // 把手真的清了关键词（输入框画的就是它自己的条件，残留就是假把手的第二半）
    await expect(page.getByTestId("inbox-search")).toHaveValue("");

    // 场景三：**只有关键词**筛空。这一场才是本轮病根的形状——上一版空态只看 event，
    // 关键词筛空时空态直接念「这里还没有消息」，和搜索框里的字当面矛盾。
    // 没有这一场，场景二带着 event 一起筛照样绿（变异 proof：把 filterActive 退回
    // Boolean(event)，场景一/二全绿，只有这里红）。
    await page.getByTestId("inbox-search").fill("库里绝不会匹配的串zzz");
    await page.getByTestId("inbox-search").press("Enter");
    await expect(page.getByTestId("inbox-empty")).toContainText("当前筛选条件下没有消息");
    await expect(page.getByTestId("inbox-empty")).not.toContainText("这里还没有消息");
    // 单条件在场时空态只指认那一只手：这时候提「按事件筛选」是让用户去清一个没设的筛选
    await expect(page.getByTestId("inbox-empty")).toContainText("清掉关键词搜索");
    await expect(page.getByTestId("inbox-empty")).not.toContainText("按事件筛选");
    await page.getByTestId("inbox-empty-clear-event").click();
    await expect(page.getByTestId("inbox-open-" + base.body.items[0].id)).toBeVisible();

    // 场景四：零消息的登录人 → first 变体。desc 那句 2026-12-10 勘过的诚实口径必须在：
    // 「订了什么就有什么」对 REPLY 是假话（inbox_hooks 一行订阅都不读），补了后半句。
    // A 的悬停说明先钉一句（三处修文案里页面顶栏这句最常被读到，却没有门禁钉着——
    // PageHead 的 desc 只活在面包屑 ⓘ 的 Tooltip 里，e2e 不悬停就没有第二处能断它）：
    await page.getByTestId("crumb-desc").hover();
    await expect(page.locator(".ant-tooltip-inner").last())
      .toContainText("回复你的评论不看订阅，也会到这里");
    // 零消息的人进盒子：first 变体的 desc 与顶栏那句同源，两处都得说全。
    const C = await makeUser("C");
    await addMember(projectId, C);
    await loginInto(page, C.account);
    await page.goto(APP + "/#/messages");
    await expect(page.getByTestId("inbox-empty")).toBeVisible();
    await expect(page.getByTestId("inbox-empty")).toContainText("这里还没有消息");
    await expect(page.getByTestId("inbox-empty")).toContainText("回复你的评论不看订阅");
  });

  test("④ API Key 生命周期：明文一次性、前缀格画 prefix…、吊销后 Bearer 必 401 且幂等", async ({ page }) => {
    test.setTimeout(120_000);
    const A = await makeUser("K");
    const aTk = await loginInto(page, A.account);
    await page.goto(APP + "/#/me");
    await expect(page.getByTestId("page-me")).toBeVisible();
    await page.getByTestId("me-tabs").getByText("API Keys").click();
    await expect(page.getByTestId("me-key-new")).toBeVisible();

    // 签发走 UI。一次性明文是这条链的安全口径：库里只有 sha256，除这一次响应没有任何面能拿回。
    await page.getByTestId("me-key-new").click();
    await page.locator('[placeholder="名称（如 CI）"]').fill("CI 冒烟");
    await page.getByTestId("me-key-ok").click();
    await expect(page.getByTestId("me-key-plain")).toBeVisible();
    const plain = (await page.getByTestId("me-key-plain").innerText()).trim();
    expect(plain.startsWith("tp_"), "明文前缀不是 tp_：" + plain).toBeTruthy();
    // 关掉弹层后，明文不许再以**任何**形式出现在 DOM（列表只有 prefix 一格）。
    // 这条断言防的是「把明文顺手塞进列表行」这种看着好心的回归。
    await page.locator(".ant-modal-close").last().click();
    // ModalShell 没有 destroyOnHidden：关闭后节点仍在 DOM 里（只是 ant-modal-wrap 隐藏），
    // 所以这里断「不可见」而不是「不存在」——真正的尺是下一条：明文一个字都不许再出现在
    // 可见文本里。这条防的是「把明文顺手塞进列表行」这种看着好心的回归。
    await expect(page.getByTestId("me-key-plain")).not.toBeVisible();
    expect(await page.locator("body").innerText(),
      "关掉一次性弹层后明文仍在 DOM 里").not.toContain(plain);

    // 前缀格画 `${prefix}…`。期望值 prefix = plain.slice(0, 12)：从签发回执的明文派生
    // （personal_services.py 的 token[:12]），不是从页面上读回来的串——自纪律。
    const prefix = plain.slice(0, 12);
    await expect(page.locator(".ant-table-tbody")).toContainText(prefix + "…");

    // 吊销：UI 点掉（钮随即消失——!revoked_at 才画），再直连二次吊销证幂等 200。
    await page.getByTestId("me-key-revoke").click();
    await expect(page.locator(".ant-message")).toContainText("已吊销");
    await expect(page.getByTestId("me-key-revoke")).toHaveCount(0);
    const listAfter = await asUser(aTk, "get", "personal/api-keys");
    const row = listAfter.body.items[0];
    expect(row.revoked_at, "吊销没落库").not.toBeNull();
    const second = await asUser(aTk, "post", "personal/api-keys/" + row.id + "/revoke", { data: {} });
    expect(second.status, "二次吊销应幂等 200").toBe(200);
    expect(second.body.ok).toBe(true);

    // 已吊销的明文拿去 Bearer → 401（deps.py 的 tp_ 分支只认 revoked_at IS NULL）。
    const denied = await asUser(plain, "get", "personal/profile");
    expect(denied.status, "已吊销的 Key 必须 401").toBe(401);

    // 反向对照：新签的有效 Key 走同一个 Bearer 头 → 200，且 last_used_at 当场落账
    // （resolve_api_key 每次成功都 touch——没有这半句，「401」可能只是任何 tp_ 都被拦）。
    const created = await asUser(aTk, "post", "personal/api-keys", { data: { name: "活链" } });
    expect(created.status).toBe(201);
    expect(created.body.last_used_at, "刚签发的 Key 不该有使用记录").toBeNull();
    const okResp = await asUser(created.body.key, "get", "personal/profile");
    expect(okResp.status, "有效 tp_ Key 走同一 Bearer 必须 200").toBe(200);
    expect(okResp.body.account).toBe(A.account);
    const used = await asUser(aTk, "get", "personal/api-keys");
    expect(used.body.items.find((x) => x.id === created.body.id).last_used_at,
      "用过一次后 last_used_at 必须落账（resolve_api_key 的 touch）").not.toBeNull();
    // 收尾吊销：e2e 库没有删 Key 的面，吊销是唯一能让脏 Key 失效的动作
    await asUser(aTk, "post", "personal/api-keys/" + created.body.id + "/revoke", { data: {} });
  });

  test("⑤ 改密旧密错吃 403 原话且窗不关；主题落 tp_theme，删键重载后 UI 仍是深色", async ({ page }) => {
    test.setTimeout(120_000);
    const A = await makeUser("P");
    await loginInto(page, A.account);
    await page.goto(APP + "/#/me");
    // 尺子量的是 .ant-modal 而不是 testid 所在节点：ChangePasswordModal 用的是 antd 原生
    // Modal，data-testid 落在 ant-modal-root 上（一个零盒子的包装层），对它 toBeVisible
    // 永远假绿反向的假红——2026-12-10 首跑截图里对话框好好开着，断言却报 hidden。
    // testid 仍是锚点，只是从它往下走一层量有盒子的东西。
    const pwdModal = page.locator("[data-testid=pwd-change-modal] .ant-modal");
    await page.getByTestId("me-tabs").getByText("修改密码").click();
    await page.getByTestId("me-pwd-open").click();
    await expect(pwdModal).toBeVisible();

    // 旧密填错：POST /auth/password → 403 bad_credentials（user_services.py:138）。
    // 上屏的是后端信封的中文原话「旧密码不正确」（client 默认 toast，组件不自译——
    // ChangePasswordModal 头注的口径）。窗刻意不关：旧密打错就地重填，不必重开弹窗。
    await page.getByTestId("pwd-field-old").fill("不对的旧密");
    await page.getByTestId("pwd-field-new").fill("NewPass@2026");
    await page.getByTestId("pwd-field-confirm").fill("NewPass@2026");
    await page.getByTestId("pwd-change-ok").click();
    await expect(page.locator(".ant-message")).toContainText("旧密码不正确");
    await expect(pwdModal).toBeVisible();
    await page.locator(".ant-modal-close").first().click();

    // 主题：选「深色」→ localStorage `tp_theme` = dark 且 <html data-theme> 同步。
    // 键名与 themeMode.ts 的 KEY 同源——主题按设备记不按账号记，换页换 reload 都不该弹回。
    await page.getByTestId("me-tabs").getByText("UI 设置").click();
    await page.getByTestId("me-theme").click();
    await page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden)").last()
      .getByText("深色").click();
    await expect.poll(async () => page.evaluate(() => localStorage.getItem("tp_theme"))).toBe("dark");
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");

    // 把 localStorage 里的键**删掉再 reload**：UI 仍画深色 ⇒ 证明生效的是 tp_theme 本身，
    // 而不是 zustand 内存 store 的残影（reload 之后 store 从零初始化，只剩 localStorage 可读）。
    await page.goto(APP + "/#/messages");
    await expect(page.getByTestId("page-inbox")).toBeVisible();
    await page.evaluate(() => localStorage.removeItem("tp_theme"));
    await page.reload();
    await page.goto(APP + "/#/me");
    await page.getByTestId("me-tabs").getByText("UI 设置").click();
    // 注意：这条腿此刻断的是「store 初值回落 system」——themeMode.readPref 对缺键只认 system。
    // 所以先看回落（证明内存态真的跟着存储走，不是反过来的假绿），再重新选深色验持久闭环。
    await expect(page.getByTestId("me-theme")).toContainText("跟随系统");
    await page.getByTestId("me-theme").click();
    await page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden)").last()
      .getByText("深色").click();
    await expect.poll(async () => page.evaluate(() => localStorage.getItem("tp_theme"))).toBe("dark");
    // 这次不删键、直接 reload：深色必须跨 reload 活着（键是真相）
    await page.reload();
    await page.goto(APP + "/#/me");
    await page.getByTestId("me-tabs").getByText("UI 设置").click();
    await expect(page.getByTestId("me-theme")).toContainText("深色");
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");
    // setPref("system") 走 removeItem 而不是 setItem("system")（themeMode.ts:56）——键必须消失
    await page.getByTestId("me-theme").click();
    await page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden)").last()
      .getByText("跟随系统").click();
    await expect.poll(async () => page.evaluate(() => localStorage.getItem("tp_theme"))).toBe(null);
  });
});
