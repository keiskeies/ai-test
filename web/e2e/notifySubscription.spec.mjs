// D322 对象轴的 e2e：消息订阅在**真后端 + 真库 + 真出站**下按对象分叉。
//
// 为什么 vitest 那十几条不算数、非得再来这一份：组件测试的 fetch 是桩，它只证明「界面向后端
// 要了什么」，证明不了「后端真把这条事件发出去了、而且发的是这一类对象的正文」。对象轴最容易
// 坏的地方恰好在桩照不到的那一层——发射点没接、订阅按对象过滤写歪、正文取了两份手抄里的另一份。
// 这些在桩下全绿。
//
// 断言面是**靶场真收到的那份正文**（:9999 /hook?key=…，见 backend/scripts/target_app.py 的收件箱
// 注释），不是平台自己的 last_send 回执：只断回执的话，「发出去了」与「发出去的是对的东西」分不开
// ——正文写错、分叉没分、少解一个接收人，last_send.ok 全都照样 true。
//
// 三条如实口径：
// ① 接收人只用占位符 CREATE_USER。绝不在请求体里塞邮箱/用户名：地址由 IAM 在发送时解
//    （subscription_hooks 口径②），payload 能带地址就是把平台变成开放中继（D319 同族）。
//    链路成立的三条腿在这里逐条走通：create_project 把创建人写进 project_member（发送时还要
//    再判一次成员位）→ 发射点 _event_row 带 created_by → app_user 里解出显示名进「通知给」。
// ② 渠道是平台级资产，e2e 库里别人的渠道一直在长 ⇒ 用例自始至终只认自己那条唯一名的渠道，
//    结束时自删自己的订阅与渠道；靶场收件箱按 key 隔离、开头 DELETE 清零，同一条可原样重放。
// ③ 「没发」必须有分母：断 0 条之前，同一把尺子先在源那侧数到过 1 条，否则 0 命中只证明
//    「根本没打通」（vacuous absence）。
import { expect, request, test } from "@playwright/test";
import { asUser, BASE, pickOption, seedProject } from "./helpers.mjs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { E2E_DB_URL } from "./dbEnv.mjs";

const HOOK = "http://127.0.0.1:9999/hook";
const uniq = (tag) => "d322" + tag + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

/** 建一条 WEBHOOK 渠道，指向靶场收件箱的专属 key。 */
async function createHookChannel(token, key) {
  const r = await asUser(token, "post", "notify-channels", {
    data: { name: uniq("渠道"), type: "WEBHOOK", config: { url: HOOK + "?key=" + key } },
  });
  expect(r.ok, JSON.stringify(r.body)).toBeTruthy();
  return r.body;
}

async function subscribe(token, { projectId, objectType, event, channelId, receivers }) {
  const r = await asUser(token, "post", "notify-subscriptions", {
    data: {
      project_id: projectId, object_type: objectType, event,
      channel_ids: [channelId], receivers: receivers ?? ["CREATE_USER"],
    },
  });
  expect(r.ok, JSON.stringify(r.body)).toBeTruthy();
  return r.body;
}

async function readHook(key) {
  const res = await fetch(HOOK + "?key=" + encodeURIComponent(key));
  expect(res.ok, "靶场收件箱读不到（靶场没起 / 端口不是 9999 / 靶场跑的是旧版没有 /hook）")
    .toBeTruthy();
  return res.json();
}

/** 收件箱某条的正文：WEBHOOK 的信封是 {"text": markdown}（senders._http_payload）。 */
function bodyText(item) {
  const t = item?.body?.text;
  expect(typeof t, "对端收到的不是 {text} 信封：" + JSON.stringify(item?.body)).toBe("string");
  return t;
}

async function openTab(page, label) {
  await page.goto("/#/settings");
  await expect(page.getByTestId("page-settings")).toBeVisible();
  // 2026-12-10：分区从顶部 antd Tabs 换成左侧竖向页签（ui/SideTabs）。按无障碍名点，
  // 页签名就是那两个字（说明小字在 aria-label 之外），不必再依赖 antd 的 class 结构。
  await page.getByTestId("settings-tabs").getByRole("tab", { name: label, exact: true }).click();
}

/**
 * 按**内容**认出某个下拉并读出整份选项。helpers.pickOption 的 .last() 只够「点一项」，
 * 不够「读一份词表」：上个下拉还在退场动画里时 .last() 会把 A 的词表当成 B 的，那恰好是
 * 「切了对象但词表没换」这个缺陷该有的形状——断言会红在错误的地方，代码真错时也可能绿。
 * marker 必须是只在目标下拉出现的分叉词：「状态变化」「关注人」两边同名，不能当 marker。
 */
async function labelsOf(page, marker) {
  const dd = page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden)")
    .filter({ has: page.locator(".ant-select-item-option-content", { hasText: marker }) });
  await expect(dd, "找「" + marker + "」的下拉：一个都没有，或不止一个").toHaveCount(1);
  return dd.locator(".ant-select-item-option-content").allInnerTexts();
}

test("对象轴在真链路上分了：订「功能用例 · 新建用例」，对端收到的是用例味正文与用例路由", async ({ page }) => {
  test.setTimeout(120_000);
  const { token, projectId } = await seedProject(page, "d322用例正文");
  const key = uniq("case");
  await fetch(HOOK + "?key=" + key, { method: "DELETE" });
  const chan = await createHookChannel(token, key);
  const sub = await subscribe(token, { projectId, objectType: "FUNCTIONAL_CASE", event: "CREATE", channelId: chan.id });

  const name = uniq("用例");
  const created = await asUser(token, "post", "functional-cases", {
    data: { project_id: projectId, name },
  });
  expect(created.ok, JSON.stringify(created.body)).toBeTruthy();

  let inbox = { count: -1 };
  await expect.poll(async () => {
    inbox = await readHook(key);
    return inbox.count;
  }, { timeout: 20_000, message: "建了一条用例，靶场一条都没收到（发射点或订阅过滤没通）" }).toBe(1);
  const text = bodyText(inbox.items[0]);
  // 分叉①事件标签：缺陷那份写「新建缺陷」，用例这份写「新建用例」——串了就是正文说错事实。
  expect(text).toContain("新建用例");
  expect(text).not.toContain("新建缺陷");
  // 分叉②对象在标题里的名字。
  expect(text).toContain("### TestPilot 功能用例通知 · 新建用例");
  expect(text).not.toContain("缺陷通知");
  // 分叉③详情链接按对象走真路由：用例是 /functional/cases/<id>（App.tsx 注册的是
  // path "functional/cases/:id"）。这条同时钉住 §113.1——裁定里那句 /functional-cases/<id>
  // 是我没打开 App.tsx 就写下的错事实，真发出去的是带斜杠的那条。
  expect(text).toContain("/functional/cases/" + created.body.id);
  expect(text).not.toContain("/defects/" + created.body.id);
  // 正文念的是**这条用例**与**这个操作人**：载荷取错行、解错人都在这里翻红。
  expect(text).toContain(name);
  expect(text).toContain("- 通知给：");
  expect(text).toContain("- 操作人：");

  // 事件路径也走 D28 落账（这条只有跑起来的服务能证：桩里 last_send 是我自己编的）
  const chanAfter = await asUser(token, "get", "notify-channels/" + chan.id);
  expect(chanAfter.ok, JSON.stringify(chanAfter.body)).toBeTruthy();
  expect(chanAfter.body.last_send, "发送后 last_send 仍为空：事件路径没落账").not.toBeNull();
  expect(chanAfter.body.last_send.ok, JSON.stringify(chanAfter.body.last_send)).toBe(true);
  expect(chanAfter.body.last_send.raw).toContain('"received"');

  const del = await asUser(token, "post", "notify-subscriptions/" + sub.id + "/delete",
    { data: { project_id: projectId } });
  expect(del.ok, JSON.stringify(del.body)).toBeTruthy();
  expect((await asUser(token, "post", "notify-channels/" + chan.id + "/delete", { data: {} })).ok)
    .toBeTruthy();
});

test("订阅轴不串对象：只订缺陷新建，建缺陷收得到、建用例一条都不发", async ({ page }) => {
  test.setTimeout(120_000);
  const { token, projectId } = await seedProject(page, "d322不串对象");
  const key = uniq("cross");
  await fetch(HOOK + "?key=" + key, { method: "DELETE" });
  const chan = await createHookChannel(token, key);
  await subscribe(token, { projectId, objectType: "DEFECT", event: "CREATE", channelId: chan.id });

  // 先立分母：缺陷侧必须收得到。没有这一步，下面的「仍然 1 条」只证明链路没通。
  const defect = await asUser(token, "post", "defects", {
    data: { project_id: projectId, title: uniq("缺陷") },
  });
  expect(defect.ok, JSON.stringify(defect.body)).toBeTruthy();
  let afterDefect = { count: -1 };
  await expect.poll(async () => {
    afterDefect = await readHook(key);
    return afterDefect.count;
  }, { timeout: 20_000, message: "建缺陷本应触发 DEFECT/CREATE，靶场没收到" }).toBe(1);
  const dtext = bodyText(afterDefect.items[0]);
  expect(dtext).toContain("### TestPilot 缺陷通知 · 新建缺陷");
  expect(dtext).toContain("/defects/" + defect.body.id);

  // 同一渠道、同一接收人，只换对象：建用例不该打扰 DEFECT 订阅。
  const caseRes = await asUser(token, "post", "functional-cases", {
    data: { project_id: projectId, name: uniq("用例") },
  });
  expect(caseRes.ok, JSON.stringify(caseRes.body)).toBeTruthy();
  // poll 不是等它变多，而是给误发留一个会翻红的窗口：否则「异步还没到」会被读成「过滤生效了」。
  await expect.poll(async () => (await readHook(key)).count,
    { timeout: 5_000, intervals: [250], message: "用例事件发给了只订缺陷的订阅" }).toBe(1);
  expect((await readHook(key)).count, "用例事件发给了只订缺陷的订阅（object_type 过滤没生效）").toBe(1);

  const list = await asUser(token, "get", "notify-subscriptions", { params: { project_id: projectId } });
  for (const s of list.body.items) {
    expect((await asUser(token, "post", "notify-subscriptions/" + s.id + "/delete",
      { data: { project_id: projectId } })).ok).toBeTruthy();
  }
  expect((await asUser(token, "post", "notify-channels/" + chan.id + "/delete", { data: {} })).ok)
    .toBeTruthy();
});

test("界面上对象轴点得到：切到功能用例，事件与接收人换成用例的词表（词表来自真前端，不是桩）", async ({ page }) => {
  test.setTimeout(120_000);
  const { token, projectId } = await seedProject(page, "d322界面词表");
  const key = uniq("ui");
  const chan = await createHookChannel(token, key);

  await openTab(page, "消息设置");
  await expect(page.getByTestId("notify-subscription-tab")).toBeVisible();
  const draft = page.getByTestId("notify-sub-draft");

  // 对象轴三类都在（默认取第一类 = 缺陷）。必须是全量相等：toContain 会让「第三类压根没进
  // 下拉」照样绿，而那正是这条腿要拦的形状。排序是我算出来的不是记出来的：按码位
  // 功(529F) < 测(6D4B) < 缺(7F3A)。marker 仍用「功能用例」——它是三类里唯一的分叉词，
  // 「缺陷」是「新建缺陷」的子串，浮层没退干净时会撞到事件下拉（labelsOf 的口径）。
  await draft.getByTestId("notify-sub-object").click();
  expect((await labelsOf(page, "功能用例")).sort()).toEqual(["功能用例", "测试计划", "缺陷"]);
  await pickOption(page, "功能用例");

  // 切了对象之后，事件下拉里是用例的五条，缺陷味的两条一条都不许在
  await draft.getByTestId("notify-sub-event").click();
  const events = await labelsOf(page, "指派责任人");
  expect(events).toHaveLength(5);
  expect(events).toContain("指派责任人");
  expect(events).not.toContain("分配处理人");
  expect(events).toContain("新建用例");
  await pickOption(page, "指派责任人");

  // 接收人称呼同一把尺：PROCESSOR 在用例上叫责任人（缺陷上叫处理人）
  await draft.getByTestId("notify-sub-receivers").click();
  const recv = await labelsOf(page, "用例创建人");
  expect(recv).toContain("用例创建人");
  expect(recv).toContain("责任人");
  expect(recv).not.toContain("缺陷创建人");
  expect(recv).not.toContain("处理人");
  await pickOption(page, "用例创建人");

  // 「按角色」那四项点得到（上面刚点过），但**项目成员只能靠打字找**：接收人的 value 是
  // user_id、label 才是中文名，输入框若按默认的 value 过滤，打名字就一个都不剩。
  // 名字从接口取（UI 的 label 就是用它拼的），不在文里写死具体账号叫什么。
  // 下拉此时还开着（multiple 选完不收，见下面渠道那段注释），所以这里只填、不再 click。
  const members = await asUser(token, "get", "projects/" + projectId + "/members");
  const memberName = members.body.items[0].name;
  expect(typeof memberName).toBe("string");
  await draft.locator('[data-testid="notify-sub-receivers"] input').fill(memberName);
  await expect(page.locator(".ant-select-item-option").filter({ hasText: memberName }))
    .toHaveCount(1);
  await draft.locator('[data-testid="notify-sub-receivers"] input').fill("");

  // 渠道用 API 建的那条打靶渠道，界面只负责把它选进去（渠道页由 notifyChannel.spec 钉）。
  // 必须按**我自己那条的唯一名**选：e2e 库里别人建的 WEBHOOK 渠道一直在长（实测 37 条），
  // 按类型词选会 first() 抓到别人的渠道，于是下面那句 channel_ids 断言测的就不是这用了。
  // 而「按唯一名选」只能靠**打字过滤**：渠道一多，rc-virtual-list 只挂前四五项，
  // 直接点选项会永远等不到（第一版就是这么红的）。这一句同时是搜索的门——
  // 去掉 optionFilterProp="label" 后输入框按 value（uuid）过滤 ⇒ 名字一个都不剩，这里当场红。
  await draft.getByTestId("notify-sub-channels").click();
  await draft.locator('[data-testid="notify-sub-channels"] input').fill(chan.name);
  await expect(page.locator(".ant-select-item-option").filter({ hasText: chan.name }))
    .toHaveCount(1);
  await pickOption(page, chan.name);
  // 多选下拉选完不收（antd 的 multiple 保持展开），先关掉再提交：浮层挡住按钮时
  // playwright 会报「intercepts pointer events」，那是环境的红、不是产品的红，别混进来。
  await page.keyboard.press("Escape");

  await draft.getByTestId("notify-sub-add").click();
  await expect(page.getByText("订阅已新增")).toBeVisible();

  // 界面上的这一行必须是**服务端真存下的那一条**：对象与事件都按 UI 上选的落库。
  // （桩测的是「请求体发对了」，这里测的是「后端按这个 object_type 建出了一行」。）
  const list = await asUser(token, "get", "notify-subscriptions", { params: { project_id: projectId } });
  expect(list.ok, JSON.stringify(list.body)).toBeTruthy();
  expect(list.body.items).toHaveLength(1);
  expect(list.body.items[0]).toMatchObject({
    object_type: "FUNCTIONAL_CASE", event: "ASSIGN", receivers: ["CREATE_USER"], enabled: true,
  });
  expect(list.body.items[0].channel_ids).toEqual([chan.id]);
  const row = page.locator(".ant-table-row").filter({ hasText: "指派责任人" });
  await expect(row.getByTestId("notify-sub-obj")).toHaveText("功能用例");
  await expect(row.getByTestId("notify-sub-recv")).toHaveText("用例创建人");

  expect((await asUser(token, "post", "notify-subscriptions/" + list.body.items[0].id + "/delete",
    { data: { project_id: projectId } })).ok).toBeTruthy();
  expect((await asUser(token, "post", "notify-channels/" + chan.id + "/delete", { data: {} })).ok)
    .toBeTruthy();
});

// ── D323：第三类对象上场 ──────────────────────────────────────────────────────
// 下面三条各管一层，互不替代：
// ① 事件面（API）：计划的 COMMENT / STATUS_CHANGED 在**保存那一层**就被拒，且给出可订清单；
//    后端 tests/test_d323_plan_events.py 有同一条腿，那边拿的是 TestClient，这里拿的是
//    跑起来的真服务——两处的差别只在「装配是否真把这条校验挂上了路由」。
// ② 新机制（真出站 + 真库）：删除事件的关注人只能来自删除前快照。这条在桩下测不了
//    （桩会替我把 _follower_ids_by_plan 返回值编好），也只有真事务才复现「关注行同事务消失」。
// ③ 界面（真前端）：切到测试计划只剩三条事件、称呼换成计划的词——vitest 那份的选项是桩
//    渲染的，这一份读的是打包后的 dist。
const PY = process.env.TP_PYTHON
  ?? path.resolve(import.meta.dirname, "..", "..", "backend", ".venv", "Scripts", "python.exe");

/**
 * 直查 plan_follower 还剩几行。
 *
 * 为什么走子进程而不是接口：接口侧根本没有「列关注人」这个读数（plan_get 只给
 * follower_count，而计划删完之后 plan_get 是 404）。而这条腿要的正是**库里的行数**：
 * 「送达时关注表已空」是快照在起作用的唯一证据，任何接口读数都替不了它。
 * 口径同 palette.spec.mjs:17（web 包不带 MySQL 驱动，走 backend 的 venv + pymysql）。
 */
function followerRows(planId) {
  const out = execFileSync(PY, ["-I", "-c", `
import pymysql
from urllib.parse import urlsplit
u = urlsplit(${JSON.stringify(E2E_DB_URL.replace("+asyncmy", "+pymysql"))})
conn = pymysql.connect(host=u.hostname, port=u.port or 3306, user=u.username,
                       password=u.password, database=u.path.lstrip("/"), autocommit=True)
with conn.cursor() as c:
    c.execute("SELECT COUNT(*) FROM plan_follower WHERE plan_id = %s", (${JSON.stringify(planId)},))
    print(c.fetchone()[0])
conn.close()
`], { encoding: "utf8" });
  return Number(out.trim().split("\n").pop());
}

/** 在同项目挂一个成员并换成他的身份（同 uiCase.spec.mjs:360 的取证口径：权限取服务端下发那份）。 */
async function memberToken(token, projectId, role, tag) {
  const acct = tag + Date.now().toString(36).slice(-5);
  const u = await asUser(token, "post", "system/users", {
    data: { account: acct, name: "关注人" + tag, password: "Member@123" },
  });
  expect(u.status, JSON.stringify(u.body)).toBe(201);
  expect((await asUser(token, "put", "projects/" + projectId + "/members/" + u.body.id,
    { data: { role_code: role } })).ok).toBeTruthy();
  const ctx = await request.newContext({ baseURL: BASE + "/" });
  const lr = await ctx.post("auth/login", { data: { account: acct, password: "Member@123" } });
  expect(lr.ok()).toBeTruthy();
  const t = (await lr.json()).token;
  await ctx.dispose();
  return { token: t, userId: u.body.id, name: u.body.name };
}

test("计划事件轴只认三个词：COMMENT / STATUS_CHANGED 存不进去，且拒绝里给出可订清单", async ({ page }) => {
  test.setTimeout(120_000);
  const { token, projectId } = await seedProject(page, "d323事件面");
  const key = uniq("axis");
  await fetch(HOOK + "?key=" + key, { method: "DELETE" });
  const chan = await createHookChannel(token, key);
  const PLAN_EVENTS = ["CREATE", "DELETED", "ASSIGN"];

  for (const bad of ["COMMENT", "STATUS_CHANGED"]) {
    const r = await asUser(token, "post", "notify-subscriptions", {
      data: { project_id: projectId, object_type: "TEST_PLAN", event: bad,
        channel_ids: [chan.id], receivers: ["OPERATOR"] },
    });
    // 422 而不是 201：这两条一旦存进去就**永远静默**（发射点只有三个），用户看着一条
    // 亮着开关的订阅以为订上了——比压根没这个选项坏得多。
    expect(r.status, bad + " 竟被接受：" + JSON.stringify(r.body)).toBe(422);
    expect((r.body.details.allowed ?? []).slice().sort()).toEqual([...PLAN_EVENTS].sort());
  }
  // 被拒的两条不许留下行（否则界面上一眼望去全是「已订阅」，实际一条都发不出）
  const denied = await asUser(token, "get", "notify-subscriptions", { params: { project_id: projectId } });
  expect(denied.body.items).toHaveLength(0);

  // 反向对照：同一套渠道/接收人，只换事件词 → 三条都建得出来。
  // 没有这一步，上面那两个 422 也可能只是渠道没配好（422 串），判据就不成立了。
  const made = [];
  for (const ok of PLAN_EVENTS) {
    const r = await asUser(token, "post", "notify-subscriptions", {
      data: { project_id: projectId, object_type: "TEST_PLAN", event: ok,
        channel_ids: [chan.id], receivers: ["OPERATOR"] },
    });
    expect(r.ok, ok + " 在词表内却建不出来：" + JSON.stringify(r.body)).toBeTruthy();
    expect(r.body).toMatchObject({ object_type: "TEST_PLAN", event: ok });
    made.push(r.body.id);
  }
  for (const id of made) {
    expect((await asUser(token, "post", "notify-subscriptions/" + id + "/delete",
      { data: { project_id: projectId } })).ok).toBeTruthy();
  }
  expect((await asUser(token, "post", "notify-channels/" + chan.id + "/delete", { data: {} })).ok)
    .toBeTruthy();
});

test("删计划通知到关注人：送达时关注行已在同一事务里删净，只能来自删除前快照", async ({ page }) => {
  test.setTimeout(120_000);
  const { token, projectId } = await seedProject(page, "d323删除快照");
  const key = uniq("del");
  await fetch(HOOK + "?key=" + key, { method: "DELETE" });
  const watcher = await memberToken(token, projectId, "MEMBER", "watch");
  const chan = await createHookChannel(token, key);
  // 计划由 admin 建（CREATE_USER = admin），关注人是另一个人：两个解集来源分得开。
  const plan = await asUser(token, "post", "plans", {
    data: { project_id: projectId, name: uniq("计划") },
  });
  expect(plan.ok, JSON.stringify(plan.body)).toBeTruthy();
  expect((await asUser(watcher.token, "post", "plans/" + plan.body.id + "/follow",
    { data: { project_id: projectId } })).ok).toBeTruthy();
  // 分母：关注行真落了库。少了这一步，下面的「0 行」可能从来就是 0 行。
  expect(followerRows(plan.body.id), "关注行没落库，后面的正向对照就没有对照物").toBe(1);

  const sub = await subscribe(token, {
    projectId, objectType: "TEST_PLAN", event: "DELETED",
    channelId: chan.id, receivers: ["FOLLOW_PEOPLE", "CREATE_USER"],
  });

  const del = await asUser(token, "delete", "plans/" + plan.body.id,
    { data: { project_id: projectId } });
  expect(del.ok, JSON.stringify(del.body)).toBeTruthy();

  let inbox = { count: -1 };
  await expect.poll(async () => {
    inbox = await readHook(key);
    return inbox.count;
  }, { timeout: 20_000, message: "删了计划，靶场一条都没收到（删除事件的发射点没通）" }).toBe(1);
  const text = bodyText(inbox.items[0]);
  expect(text).toContain("### TestPilot 测试计划通知 · 已删除");
  // 计划是物理删：说「移入回收站」= 谎称还能找回（缺陷那句在这里是错的）。
  expect(text).not.toContain("移入回收站");
  expect(text).toContain(plan.body.name);
  expect(text).toContain("/plans/" + plan.body.id);
  // 「通知给」那一行的名单里必须有关注人——他是快照解出来的那个人。
  // 别写成 split("通知给：", 1)[1]：那是 Python 的 maxsplit，JS 的第二参是**返回长度**，
  // 数组被截成 1 项后 [1] 恒为 undefined——我第一次就这么写，红了以后差点去查快照。
  const recipientLine = text.split("\n").find(l => l.startsWith("- 通知给：")) ?? "";
  expect(recipientLine, "正文里没有「通知给」那一行：接收人一个都没解出来").not.toBe("");
  expect(recipientLine).toContain(watcher.name);

  // 正向对照：送达的那一刻，这条计划的关注行已经没了 ⇒ 上面那句「发给关注人」不可能来自
  // 现查关注表。口径若在将来被改成「发在 commit 之前」，这里会先红（那会破坏「通知炸不许
  // 把业务带崩」的前提，红得有道理）。
  expect(followerRows(plan.body.id), "级联没删净关注行：上面那条送达就证明不了快照在起作用").toBe(0);

  expect((await asUser(token, "post", "notify-subscriptions/" + sub.id + "/delete",
    { data: { project_id: projectId } })).ok).toBeTruthy();
  expect((await asUser(token, "post", "notify-channels/" + chan.id + "/delete", { data: {} })).ok)
    .toBeTruthy();
});

test("界面上切到测试计划：只剩三条事件，接收人称呼换成计划的词", async ({ page }) => {
  test.setTimeout(120_000);
  const { token, projectId } = await seedProject(page, "d323界面计划词表");
  const key = uniq("uiplan");
  const chan = await createHookChannel(token, key);

  await openTab(page, "消息设置");
  const draft = page.getByTestId("notify-sub-draft");

  await draft.getByTestId("notify-sub-object").click();
  await pickOption(page, "测试计划");
  await expect(draft.getByTestId("notify-sub-object").locator(".ant-select-selection-item"))
    .toHaveText("测试计划");

  await draft.getByTestId("notify-sub-event").click();
  const evs = await labelsOf(page, "新建计划");
  // 三条是**算出来的判据**，不是「比五条少」：退回全局词表 = 4/5 条，照抄缺陷那份 = 「已删除」
  // 变成「移入回收站」。两个方向各由下面两句分别拦。
  expect(evs).toHaveLength(3);
  expect([...evs].sort()).toEqual(["已删除", "指派责任人", "新建计划"]);
  expect(evs).not.toContain("状态变化");
  expect(evs).not.toContain("移入回收站");
  await pickOption(page, "新建计划");

  await draft.getByTestId("notify-sub-receivers").click();
  const recv = await labelsOf(page, "计划创建人");
  expect(recv).toContain("计划创建人");
  expect(recv).toContain("责任人");
  expect(recv).not.toContain("处理人");
  expect(recv).not.toContain("缺陷创建人");
  await pickOption(page, "计划创建人");

  await draft.getByTestId("notify-sub-channels").click();
  await draft.locator('[data-testid="notify-sub-channels"] input').fill(chan.name);
  await expect(page.locator(".ant-select-item-option").filter({ hasText: chan.name }))
    .toHaveCount(1);
  await pickOption(page, chan.name);
  await page.keyboard.press("Escape");

  await draft.getByTestId("notify-sub-add").click();
  await expect(page.getByText("订阅已新增")).toBeVisible();

  // 界面选的那一套要真存成 TEST_PLAN 行（后端若把对象写死成 DEFECT，这里当场红）
  const list = await asUser(token, "get", "notify-subscriptions", { params: { project_id: projectId } });
  expect(list.body.items).toHaveLength(1);
  expect(list.body.items[0]).toMatchObject({
    object_type: "TEST_PLAN", event: "CREATE", receivers: ["CREATE_USER"],
  });
  const row = page.locator(".ant-table-row").filter({ hasText: "新建计划" });
  await expect(row.getByTestId("notify-sub-obj")).toHaveText("测试计划");

  expect((await asUser(token, "post", "notify-subscriptions/" + list.body.items[0].id + "/delete",
    { data: { project_id: projectId } })).ok).toBeTruthy();
  expect((await asUser(token, "post", "notify-channels/" + chan.id + "/delete", { data: {} })).ok)
    .toBeTruthy();
});
