// 组织面主链：`/#/orgs`（组织页）+ `/#/user-groups`（用户组页）。
//
// 这两页放一条链的原因不是"都是组织相关"，而是它们共用同一件**只在一处下发、却处处生效**的东西：
// `org_list` 每行带的 `my_perms`（backend/app/modules/iam/org_services.py:214-220 逐行投影）。
// 前端所有的钮藏/显（成员、用户组、状态流、编辑、删除）与用户组页**发不发那记请求**，
// 全都读同一份 my_perms。拆开测就只剩"两页各自渲染得出来"，而那正是本仓最不该满足的绿——
// D270 当年的病就是"接口按组织角色放行了，界面却是死路"：组织管理员（非系统管理员）进不去。
//
// 钉住的真话（每条都对应一个会被用户看见的谎）：
// 1. **组织管理员不是系统管理员，但必须进得来、用得起来**：他看得到自己那个组织、
//    「成员」「编辑」「用户组」按位出现，而「删除」「新建组织」不出现（那两枚是 isSysAdmin 专属）。
//    逐位各钉一次——只钉"有"或只钉"无"都等于没钉。
// 2. **没有「管用户组」位时不发那记请求**（UserGroupsTab.tsx:58-61 的 skip 分支）。
//    这条是本页最值钱的一条：打过去必然 403，把 403 演成"系统报错"就是把"没权限"演成"坏了"。
//    断两半：错误条说"没有那枚位"，且**整个用例期间 /system/orgs/groups/query 一发都没发**。
// 3. **没权限 ≠ 没有数据**：空态必须说「用户组没取到」，不能说「这个组织还没有用户组」。
//    后者会让用户以为自己组织的组是空的，然后去建重名的组。
// 4. **一个组织都没有的新用户看到诚实空态，不是 403 错误脸**（orgs.tsx:6 的口径）：
//    `org_list` 对登录用户恒 200（非管理员走 OrgMember inner join），所以错误条必须不存在，
//    而用户组页那枚把手必须指向 /orgs——组挂在组织下，那里才是能办事的地方。
//
// 与 helpers.seedMember 的分工：seedMember 造的是**项目内角色**（PUT /projects/{id}/members/{uid}），
// 组织角色是另一套（POST /system/orgs/members/set，ORG_ADMIN / ORG_MEMBER）。
// 这里自己造身份，并且第二个 initScript 里显式 removeItem("tp_project")——
// 组织页不套 ProjectGate（orgs.tsx:3 明写"平台级，不依赖当前项目"），
// 若把 admin 那份项目快照留给非管理员身份，进站会撞一次 /projects/{id} 403 再被 store 清掉，
// 那是拿一次竞态换一次绿。
import { expect, request as pwRequest, test } from "@playwright/test";
import { ADMIN, asUser, BASE } from "./helpers.mjs";
import { APP } from "./frontLane.mjs";

const CAP_GROUP = "system:org:group:manage";
const CAP_MEMBER = "system:org:member:manage";
const PW = "Member@123";

/** 本跑建的组织/用户登记处：平台级对象跨跑常驻，漏删就是给下一跑埋行（§L39 教训）。 */
const created = [];

test.afterEach(async () => {
  // 组织能删就删（删不掉要报红：漏删的债会被下一跑继承，静默兜底不算还）。
  // 用户没有删除口（只有 POST /system/users/{id}/status），所以账号会留在库里——
  // account 每跑唯一，与 helpers.seedMember 同一口径。
  for (const orgId of created.splice(0)) {
    const token = await adminToken();
    const r = await asUser(token, "post", "system/orgs/delete", { data: { org_id: orgId } });
    expect(r.ok, "组织没删掉，下跑 /orgs 会多一行: " + JSON.stringify(r.body)).toBe(true);
  }
});

async function adminToken() {
  if (adminToken.cached) return adminToken.cached;
  const ctx = await pwRequest.newContext({ baseURL: BASE + "/" });
  const lr = await ctx.post("auth/login", { data: ADMIN });
  expect(lr.ok()).toBeTruthy();
  adminToken.cached = (await lr.json()).token;
  await ctx.dispose();
  return adminToken.cached;
}

/** 建一个非系统管理员的平台用户，返回账号（组织成员按 account 挂，不按 id）。 */
async function makeUser(tag) {
  const account = "e2eorg" + tag + Date.now().toString(36).slice(-5);
  const r = await asUser(await adminToken(), "post", "system/users", {
    data: { account, name: "组织面" + tag, password: PW },
  });
  expect(r.status, "用户建不出来: " + JSON.stringify(r.body)).toBe(201);
  return account;
}

async function loginAs(account) {
  const ctx = await pwRequest.newContext({ baseURL: BASE + "/" });
  const lr = await ctx.post("auth/login", { data: { account, password: PW } });
  expect(lr.ok(), "登录失败: " + account).toBeTruthy();
  const token = (await lr.json()).token;
  await ctx.dispose();
  return token;
}

/** 把浏览器身份换成 token 所指的那个人，并且**不带项目快照**（组织页不需要项目）。 */
async function inject(page, token) {
  await page.addInitScript((tk) => {
    localStorage.setItem("tp_token", tk);
    localStorage.removeItem("tp_project");
  }, token);
}

async function makeOrg(tag) {
  const suffix = Date.now().toString(36).slice(-5);
  const r = await asUser(await adminToken(), "post", "system/orgs", {
    // org.code 有小写正则且唯一（OrgIn._ORG_CODE），照 workspaceQuota.spec.mjs:58 同一条约束
    data: { name: "组织面" + tag + suffix, code: "e2eo" + tag.toLowerCase() + suffix },
  });
  expect(r.status, "组织建不出来: " + JSON.stringify(r.body)).toBe(201);
  created.push(r.body.id);
  return r.body;
}

async function joinOrg(orgId, account, roleCode = "ORG_MEMBER") {
  const r = await asUser(await adminToken(), "post", "system/orgs/members/set", {
    data: { org_id: orgId, account, role_code: roleCode },
  });
  expect(r.status, "挂组织成员失败: " + JSON.stringify(r.body)).toBe(200);
}

/** 我视角下那个组织的 my_perms（UI 的钮全看它，期望值也必须从服务端拿，不写死）。 */
async function myOrgRow(token, orgId) {
  const r = await asUser(token, "post", "system/orgs/query", { data: {} });
  expect(r.status, "组织列表读不到: " + JSON.stringify(r.body)).toBe(200);
  return r.body.items.find((o) => o.id === orgId) ?? null;
}

test("① 组织管理员（非系统管理员）：进得来、逐位有钮，但删组织与新建组织不给", async ({ page }) => {
  const org = await makeOrg("Adm");
  const account = await makeUser("adm");
  await joinOrg(org.id, account, "ORG_ADMIN");
  const token = await loginAs(account);

  // 服务端那份 my_perms 先读到：ORG_ADMIN 应是全部五枚（org_services.py:219），
  // 「删除」却不给他——is_sys_admin 与组织角色是两回事，UI 必须分开判。
  const row = await myOrgRow(token, org.id);
  expect(row, "组织管理员看不到自己所在的组织").not.toBeNull();
  expect(row.my_role).toBe("ORG_ADMIN");
  expect(row.my_perms.length).toBe(5);
  expect(row.my_perms).toContain(CAP_MEMBER);
  expect(row.my_perms).toContain(CAP_GROUP);

  await inject(page, token);
  await page.goto(APP + "/#/orgs");
  await expect(page.getByTestId("page-orgs")).toBeVisible();
  const tr = page.getByTestId("org-row-" + org.id);
  await expect(tr).toBeVisible();
  await expect(tr).toContainText(org.code);
  await expect(tr).toContainText("组织管理员");

  // 给（逐位门）：成员是行主操作；⋯ 里用户组/状态流/编辑按位出现
  await expect(tr.getByTestId("org-members-" + org.id)).toBeVisible();
  await page.getByTestId("org-row-actions-more").click();
  const menu = page.locator(".ant-dropdown:not(.ant-dropdown-hidden)").last();
  await expect(menu.getByTestId("org-groups-" + org.id)).toBeVisible();
  await expect(menu.getByTestId("org-edit-" + org.id)).toBeVisible();
  await expect(menu.getByTestId("org-flow-" + org.id)).toBeVisible();
  // 不给：删除是系统管理员专属（OrgTab.tsx:275 的 isSysAdmin），平台级新建同理
  await expect(menu.getByTestId("org-delete-" + org.id)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("org-create")).toHaveCount(0);

  // 「进得来」的另一半：他也能进用户组独立页（前缀刻意不挂 /system/，app.tsx:280 注释）
  await page.goto(APP + "/#/user-groups");
  await expect(page.getByTestId("page-user-groups")).toBeVisible();
  await expect(page.getByTestId("user-groups-error")).toHaveCount(0);
});

test("② 没有「管用户组」位：不发那记必 403 的请求，空态说「没取到」而不是「还没有」", async ({ page }) => {
  const org = await makeOrg("NoCap");
  const account = await makeUser("nocap");
  await joinOrg(org.id, account, "ORG_MEMBER");
  const token = await loginAs(account);

  // 期望值来自服务端：普通组员（无组）my_perms 是空集
  const row = await myOrgRow(token, org.id);
  expect(row.my_role).toBe("ORG_MEMBER");
  expect(row.my_perms, "普通组员不该白拿管理位").toEqual([]);

  // 请求计数器必须挂在 goto 之前，否则第一发漏计 = 永远数到 0 = 永久绿
  const groupQueryHits = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname.endsWith("/system/orgs/groups/query")) groupQueryHits.push(r.url());
  });

  await inject(page, token);
  await page.goto(APP + "/#/user-groups");
  await expect(page.getByTestId("page-user-groups")).toBeVisible();

  // 组织照旧出现在选择器里，但尾巴上写明白读不到（UserGroupsTab.tsx:91）
  await expect(page.getByTestId("user-groups-org")).toContainText(org.name);
  await expect(page.getByTestId("user-groups-org")).toContainText("（无「管用户组」位）");

  // 先等 skip 分支留下的证据上屏（setGroupErr 与"不发请求"是同一段代码的先后两行），
  // 再数请求：反过来数会拿到"还没跑到那一步"的假 0。
  const err = page.getByTestId("user-groups-error");
  await expect(err).toBeVisible();
  // 主断言是这记请求**没发出去**（比文案更硬：文案可以照抄，请求发没发是事实）。
  // 变异证明见 ledger §L44：删掉 skip 分支后这里读到 1，页面文案同时变成「无此组织权限」。
  expect(groupQueryHits, "没权限还是把那记必 403 的请求发出去了").toHaveLength(0);
  await expect(err).toContainText("你在该组织没有「管用户组」位，组列表不可读");

  // 点刷新再数一次：刷新走的是同一条 loadGroups，不该绕过那道 skip
  await page.getByTestId("user-groups-refresh").click();
  await expect(err).toBeVisible();
  expect(groupQueryHits, "点「刷新」绕过了无位 skip").toHaveLength(0);

  // 空态口径：错误变体，说的是"没取到"。写成「这个组织还没有用户组」就是把没权限演成没数据。
  const panel = page.getByTestId("user-groups-tab");
  await expect(panel).toContainText("用户组没取到，以上方的加载失败提示为准");
  await expect(panel).not.toContainText("这个组织还没有用户组");

  // 组织页那侧同样按位藏钮：成员/用户组/编辑一枚都不给，但行本身读得到（org_list 不 403）
  await page.goto(APP + "/#/orgs");
  const tr = page.getByTestId("org-row-" + org.id);
  await expect(tr).toBeVisible();
  await expect(tr.getByTestId("org-members-" + org.id)).toHaveCount(0);
  await expect(page.getByTestId("org-error")).toHaveCount(0);
});

test("③ 反向腿：经用户组拿到那一枚位，请求真发出、组行真出现、「管理」钮真开抽屉", async ({ page }) => {
  const org = await makeOrg("GotCap");
  const account = await makeUser("gotcap");
  await joinOrg(org.id, account, "ORG_MEMBER");
  const token = await loginAs(account);

  // 先确认此刻无位（与②同一状态），再发位——"变好"这条腿要有前后对比才成立
  expect((await myOrgRow(token, org.id)).my_perms).toEqual([]);

  const grp = await asUser(await adminToken(), "post", "system/orgs/groups", {
    data: { org_id: org.id, name: "只读转管组", perms: [CAP_GROUP] },
  });
  expect(grp.status, "组建不出来: " + JSON.stringify(grp.body)).toBe(201);
  const add = await asUser(await adminToken(), "post", "system/orgs/groups/members/set", {
    data: { group_id: grp.body.id, account },
  });
  expect(add.status, "组员挂不上组: " + JSON.stringify(add.body)).toBe(200);

  // 位是从后端投影来的，不是前端猜的：同一个人、同一个组织，my_perms 多了一枚
  const after = await myOrgRow(token, org.id);
  expect(after.my_perms).toEqual([CAP_GROUP]);
  expect(after.my_role, "组里的位不该把组织角色改成 ORG_ADMIN").toBe("ORG_MEMBER");

  const hits = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname.endsWith("/system/orgs/groups/query")) hits.push(r.url());
  });
  await inject(page, token);
  await page.goto(APP + "/#/user-groups");
  await expect(page.getByTestId("page-user-groups")).toBeVisible();

  // 有位 → 请求真发出（②数到 0、这里必须 >0，两半合起来才证明那枚位真的管事）
  await expect.poll(() => hits.length, "有「管用户组」位却没发组列表请求").toBeGreaterThan(0);
  const tr = page.getByTestId("user-groups-row-" + grp.body.id);
  await expect(tr).toBeVisible();
  await expect(tr).toContainText("管用户组");
  // 词表纪律：管理位显示的是中文称呼，不是裸 token
  await expect(tr).not.toContainText(CAP_GROUP);

  // 「管理」不是假门：点了真开抽屉。标题在 DrawerShell 的 header（`.tp-shell-title`，
  // DrawerShell.tsx:50），而 org-group-drawer 那枚 testid 挂在**正文 div** 上（OrgGroupDrawer.tsx:
  // 抽屉 body）——把标题断在正文范围里永远读不到（§L42 ShareButton 同族：缩错范围不红，
  // 只是悄悄换成另一件事，这里至少还会红，那就先红对了）。
  await tr.getByTestId("user-groups-manage-" + grp.body.id).click();
  await expect(page.getByTestId("org-group-drawer")).toBeVisible();
  await expect(page.locator(".ant-drawer-open .tp-shell-title")).toContainText(org.name);
  await page.locator(".ant-drawer-open .ant-drawer-close").first().click();
  await expect(page.getByTestId("org-group-drawer")).toHaveCount(0);

  // 库里那一条的 perms 与界面显示同源（UI 绿了不算，位得真在那枚组上）
  const dbGrp = await asUser(await adminToken(), "post", "system/orgs/groups/query", {
    data: { org_id: org.id },
  });
  expect(dbGrp.status).toBe(200);
  const row = dbGrp.body.items.find((g) => g.id === grp.body.id);
  expect(row.perms).toEqual([CAP_GROUP]);
  expect(row.member_count).toBe(1);
});

test("④ 一个组织都没有：两页都是诚实空态，不是 403 错误脸", async ({ page }) => {
  const account = await makeUser("noorg");
  const token = await loginAs(account);

  // 后端口径先钉住：登录用户读组织列表是 200 空集，不是 403
  const r = await asUser(token, "post", "system/orgs/query", { data: {} });
  expect(r.status).toBe(200);
  expect(r.body.items).toEqual([]);

  await inject(page, token);
  await page.goto(APP + "/#/orgs");
  await expect(page.getByTestId("page-orgs")).toBeVisible();
  // 错误条必须不存在——有它就是"把没数据演成系统坏了"
  await expect(page.getByTestId("org-error")).toHaveCount(0);
  const tab = page.getByTestId("tab-orgs");
  await expect(tab).toContainText("还没有组织");
  // 非系统管理员的空态不递"新建组织"把手（递了就是假门：点下去必 403）
  await expect(page.getByTestId("org-create-empty")).toHaveCount(0);
  await expect(page.getByTestId("org-create")).toHaveCount(0);

  await page.goto(APP + "/#/user-groups");
  await expect(page.getByTestId("page-user-groups")).toBeVisible();
  await expect(page.getByTestId("user-groups-error")).toHaveCount(0);
  await expect(page.getByTestId("user-groups-org-error")).toHaveCount(0);
  // 把手指向 /orgs：组挂在组织下，那里才是能办事的地方
  const link = page.getByTestId("user-groups-empty-go-orgs");
  await expect(link).toBeVisible();
  await link.click();
  await expect(page).toHaveURL(/#\/orgs/);
  await expect(page.getByTestId("page-orgs")).toBeVisible();
});
