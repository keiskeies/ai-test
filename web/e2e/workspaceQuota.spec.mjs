// G01 配额链路的浏览器级证据（§L38 记的债：P0 新功能没配 e2e，先还风险最高的一条）。
//
// 这条 spec 证明的是 pytest 证不到的那一段。`tests/test_g25_quota_gate.py` 钉死了
// 「HTTP 口上软放行 / 硬 409」，`tests/test_g1_workspace.py::test_workspace_roles_scope_and_isolation`
// 钉死了逐空间授权矩阵——那全是 API 级。本仓最大的假门形状恰恰是「配额页能设、能显示、
// 但不拦任何东西」（`shared/quota_gate.py` 头注原话），要证的是**页面输入框里存的数字
// 就是创建门读的那个数字**：真表单 → 真保存 → 真换页 → 真点新建，只能走真浏览器
// （AGENTS.md §6：布局与链路不能只靠 jsdom）。
//
// 车道口径：5321/8321 自有 e2e 车道（frontLane + playwright.config 的 webServer），
// 不碰 5173/8000。组织/空间是平台级对象、跨跑常驻，所以每个名字带时间戳、结尾显式回收
// ——layoutParity 那腿栽过一次的教训（rows 一跑一涨）。
import { expect, request, test } from "@playwright/test";
import { APP } from "./frontLane.mjs";
import { ADMIN, BASE, asUser, seedProject } from "./helpers.mjs";

const PW = "Member@123";

/** 新账号自己登录拿 token（登录口不认 Bearer，不能借 asUser 发）。 */
async function login(account, password) {
  const ctx = await request.newContext({ baseURL: BASE + "/" });
  const r = await ctx.post("auth/login", { data: { account, password } });
  expect(r.ok(), account + " 登录失败: " + JSON.stringify(await r.json())).toBeTruthy();
  const token = (await r.json()).token;
  await ctx.dispose();
  return token;
}

/**
 * 本轮建过的平台级对象。中途失败也要回收：`testpilot_e2e` 库跨跑常驻，漏一次
 * 下一跑的配额页就多一行（本 spec 首跑失败即实测到 17 行残留把 tab 的定位器撑爆）。
 */
const created = [];

/** best-effort 回收一个「组织 → 空间（+ 归属的项目）」，已删的不报错。 */
async function dispose(rec) {
  if (rec.projectId) {
    await asUser(rec.token, "post", "system/workspaces/projects/remove", {
      data: { workspace_id: rec.wsId, target_project_id: rec.projectId },
    });
  }
  await asUser(rec.token, "post", "system/workspaces/delete", { data: { workspace_id: rec.wsId } });
  await asUser(rec.token, "post", "system/orgs/delete", { data: { org_id: rec.orgId } });
}

test.afterEach(async () => {
  for (const rec of created.splice(0)) await dispose(rec);
});

/**
 * 建「组织 → 空间」，projectId 给了就归档进去。
 *
 * 配额按**项目所属空间**定位，没归档的项目压根不受约束——所以测门必须归档，
 * 只测授权的两条不归档（少一个待回收的项目）。
 */
async function makeWorkspace(token, projectId, tag) {
  const org = await asUser(token, "post", "system/orgs", {
    // 组织 code 有格式约束（OrgIn._ORG_CODE）且唯一：小写 + 每跑唯一
    data: { name: "G01空间组" + tag, code: "g01" + tag + "o" },
  });
  expect(org.status, "组织建不出来: " + JSON.stringify(org.body)).toBe(201);
  const ws = await asUser(token, "post", "system/workspaces", {
    data: { org_id: org.body.id, name: "G01空间" + tag },
  });
  expect(ws.status, "空间建不出来: " + JSON.stringify(ws.body)).toBe(201);
  const rec = { token, orgId: org.body.id, wsId: ws.body.id, projectId };
  created.push(rec);
  if (projectId) {
    const assign = await asUser(token, "post", "system/workspaces/projects/assign", {
      data: { workspace_id: ws.body.id, target_project_id: projectId },
    });
    expect(assign.status, "项目没归档进空间，配额压根不会生效").toBe(200);
  }
  return rec;
}

/** 收尾并断言真删干净了（afterEach 的兜底不报红，这里要报：漏删是会被下一跑继承的债）。 */
async function cleanup(rec) {
  if (rec.projectId) {
    await asUser(rec.token, "post", "system/workspaces/projects/remove", {
      data: { workspace_id: rec.wsId, target_project_id: rec.projectId },
    });
  }
  const ws = await asUser(rec.token, "post", "system/workspaces/delete", {
    data: { workspace_id: rec.wsId },
  });
  expect(ws.ok, "空间没删掉，下跑配额页会多一行: " + JSON.stringify(ws.body)).toBe(true);
  const org = await asUser(rec.token, "post", "system/orgs/delete", { data: { org_id: rec.orgId } });
  expect(org.ok, "组织没删掉，下跑组织页会多一行: " + JSON.stringify(org.body)).toBe(true);
  created.splice(created.indexOf(rec), 1);
}

/** 配额页 → 本空间那一行 → 编辑抽屉（行 testid 是 quota-row-<workspace_id>，QuotaTab.tsx:168）。 */
async function openQuotaDrawer(page, wsId) {
  await page.goto(APP + "/#/workspaces");
  await expect(page.getByTestId("page-system-workspaces")).toBeVisible();
  // 按 role 点签，不按文本：空间名本身含「配额」，getByText 会把行名也捞进来
  await page.getByRole("tab", { name: "配额" }).click();
  await expect(page.getByTestId("tab-quota")).toBeVisible();
  const row = page.getByTestId("quota-row-" + wsId);
  await expect(row, "配额列表里没有本轮播的空间").toBeVisible();
  await row.getByTestId("quota-edit-" + wsId).click();
  const drawer = page.getByTestId("quota-drawer");
  await expect(drawer).toBeVisible();
  // 等表单回填完成再动手填数：抽屉挂载后异步拉 quota/get，回填是 setLimits(服务端那份)。
  // 抢在它落地之前填，打的字会被那份 null 冲掉——实测就是这样把限额 1 洗成不限的
  // （本文件首跑 quota-exceeded 不出现的原因）。人看见的是「数字闪一下就没了」，
  // 用例先等到用量出现，就是在等「眼前这份已经是库里的了」。
  await expect(drawer.locator("[data-testid^=quota-label-]").first()).toContainText("已用");
  return drawer;
}

// DrawerShell 的关闭钮没有 testid（冻结锚点里没有它），用仓内通用锚点。
const closeDrawer = (page) => page.locator(".ant-drawer-open .ant-drawer-close").click();

/** HTTP 接口的最小合法请求对象（协议默认 http，_normalize_request 要 method+url）。 */
const REQ = {
  method: "GET", url: "http://127.0.0.1:9/none", body: { type: "none" },
  assertions: [{ type: "status_code", expected: 200 }],
};

async function createApi(token, projectId, name) {
  return asUser(token, "post", "api-definitions", {
    data: { project_id: projectId, name, method: "GET", path: "/g01/" + name, request: REQ },
  });
}

test("G01 配额页设的数字就是创建门读的数字（软→建得出，硬→真拦）", async ({ page }) => {
  test.setTimeout(180_000);
  const { token, projectId } = await seedProject(page, "g01-quota");
  const tag = Date.now().toString(36).slice(-6);
  const ws = await makeWorkspace(token, projectId, tag);

  // ── 软模式（默认）：限额 1，数字是从页面里填进去的 ──
  let drawer = await openQuotaDrawer(page, ws.wsId);
  await drawer.getByTestId("quota-limit-api").fill("1");
  await drawer.getByTestId("quota-save").click();
  await expect(page.locator(".ant-message")).toContainText("配额已保存");
  await closeDrawer(page);

  // 软模式建第 1、2 条都过：限额只告警不阻断（D9「先软后硬」的软半边）
  expect((await createApi(token, projectId, "软甲" + tag)).status).toBe(201);
  expect((await createApi(token, projectId, "软乙" + tag)).status,
    "软模式不该阻断创建").toBe(201);

  // 用量得能在页面上看见——「设了 1、用量显示 0」就是门与表两本账。
  // 接口按**空间**计数（quota_services._count_in_workspace），两条都算这个空间的账。
  drawer = await openQuotaDrawer(page, ws.wsId);
  await expect(drawer.getByTestId("quota-label-api")).toContainText("已用 2");
  await expect(page.getByTestId("quota-exceeded"))
    .toContainText("未开硬拦截，只告警不阻断");

  // ── 硬模式：同一个抽屉里打开硬拦截再存一次 ──
  await drawer.getByTestId("quota-hard").click();
  await drawer.getByTestId("quota-save").click();
  await closeDrawer(page);

  // 浏览器里真点「新建接口」：UI 路径也撞门，不是只有 curl 会撞。
  // 名与路径是 api.tsx:651-652 的前端必填，不填就被拦在浏览器里、根本到不了后端；
  // 填够这两样之后，后端把配额门排在重名与请求体校验之前（services.py:206），
  // 所以撞出来的必是配额那句，不会是「接口名已存在」那种误导话。
  await page.goto(APP + "/#/api");
  await expect(page.getByTestId("page-api")).toBeVisible();
  await page.getByTestId("api-new").click();
  await page.getByTestId("def-name").fill("硬拦" + tag);
  await page.getByTestId("def-path").fill("/g01/硬拦");
  await page.getByTestId("api-save").click();
  await expect(page.locator(".ant-message")).toContainText("配额超限");
  await expect(page.locator(".ant-message")).toContainText("上限 1");

  // 撞门的代价是不留行：409 之后列表里不许躺进半条脏数据
  const after = await asUser(token, "get",
    "api-definitions?project_id=" + projectId + "&size=100");
  expect(after.ok).toBe(true);
  expect(after.body.items.some((i) => i.name === "硬拦" + tag),
    "409 了却留了行——配额门的回滚不干净").toBe(false);

  // API 路径撞同一扇门（同一句文案，前端不重写一份）
  const hard = await createApi(token, projectId, "硬丙" + tag);
  expect(hard.status).toBe(409);
  expect(hard.body.code).toBe("quota_exceeded");
  expect(hard.body.message).toContain("上限 1");

  await cleanup(ws);
});

test("G01 空间管理员自己改配额改得动，别人的空间连读都读不到", async ({ page }) => {
  test.setTimeout(180_000);
  const tag = Date.now().toString(36).slice(-6);
  const acct = "g01w" + tag;
  // 本页不挂项目（workspaces.tsx 头注：空间与组织同为平台级分组层），
  // 所以只要管理员 token，不必 seedProject——否则浏览器会带一个新人读不到的项目快照，
  // 进站刷一串 403，把「他看不见 B」这条的证据搅浑。
  const admin = await login(ADMIN.account, ADMIN.password);

  const u = await asUser(admin, "post", "system/users", {
    data: { account: acct, name: "空间管理员" + tag, password: PW },
  });
  expect(u.status, "建普通用户失败: " + JSON.stringify(u.body)).toBe(201);

  // A 是他的空间、B 不是（成员资格逐空间，不是全局晋升）
  const a = await makeWorkspace(admin, null, tag + "a");
  const b = await makeWorkspace(admin, null, tag + "b");
  const uTok = await login(acct, PW);

  // 还没进来：读 A 的详情 403（不可见与不存在同形，空间 id 不做探测面）
  expect((await asUser(uTok, "post", "system/workspaces/get", {
    data: { workspace_id: a.wsId },
  })).status, "非成员读到了别人的空间").toBe(403);

  const add = await asUser(admin, "post", "system/workspaces/members/set", {
    data: { workspace_id: a.wsId, account: acct, role_code: "WORKSPACE_ADMIN" },
  });
  expect(add.status, "授空间管理员失败: " + JSON.stringify(add.body)).toBe(200);

  // 列表里只有 A：后端按成员身份逐行投影 my_role，前端不画碰不得的按钮
  await page.addInitScript((t) => localStorage.setItem("tp_token", t), uTok);
  await page.goto(APP + "/#/workspaces");
  await expect(page.getByTestId("tab-workspaces")).toBeVisible();
  await expect(page.getByTestId("workspace-row-" + a.wsId)).toBeVisible();
  await expect(page.getByTestId("workspace-row-" + b.wsId)).toHaveCount(0);

  // 他自己在页面里把限额改成 7 并存进去——空间管理员不是只能围观
  const drawer = await openQuotaDrawer(page, a.wsId);
  await drawer.getByTestId("quota-limit-api").fill("7");
  await drawer.getByTestId("quota-save").click();
  await expect(page.locator(".ant-message")).toContainText("配额已保存");
  await closeDrawer(page);
  const readback = await asUser(uTok, "post", "system/workspaces/quota/get", {
    data: { workspace_id: a.wsId },
  });
  expect(readback.status, "空间管理员读不到自己空间的配额").toBe(200);
  expect(readback.body.limits.api, "页面里存的 7 没落到库上").toBe(7);

  // B 仍然不是他的：读 403、改也 403
  expect((await asUser(uTok, "post", "system/workspaces/get", {
    data: { workspace_id: b.wsId },
  })).status, "成了 A 的管理员就能看 B —— 角色跨空间泄漏").toBe(403);
  const touchB = await asUser(uTok, "post", "system/workspaces/quota/update", {
    data: { workspace_id: b.wsId, limits: { api: 0 } },
  });
  expect(touchB.status, "改得动别人空间的配额").toBe(403);

  await cleanup(a);
  await cleanup(b);
});
