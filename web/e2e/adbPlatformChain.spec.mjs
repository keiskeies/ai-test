// /#/adb/platform（执行机 ADB 环境自检）的语义腿 —— §L39 债 ②「没碰过的路由」的最后一条。
//
// 为什么这条债值得还、且只能这样还：
// 这页是**排错入口**。它画错一个词，运维就会去换一台本来没问题的手机、或者去装一份本来就
// 有的 platform-tools（adbPlatform.tsx 头注 ①③ 点名的正是这两种误指挥）。
// 单测 adbPlatform.test.tsx 已逐条钉过三态映射与取数（11 条 it），但它跑在 jsdom 上，
// 而且 fixture 是**手写的** out-shape —— 它证明不了「页面画的」等于「后端这次真说的」。
// 这里补的是单测给不了的两半：① 对着真后端的同一次回执逐格对账；② 真视口下长路径不撑破容器。
//
// 不写死"这台机器没有 adb"：腿 ①/② 的期望值全部取自 API 响应本身（机器上有没有 adb、
// mDNS 通不通都会变，「页面 = 后端说的」这条不会变）。只有"发现清单默认不自动探测"那条
// 依赖 adb 缺位分支，它按 API 读回的 adb_path 决定断言哪一支，另一支如实 skip（mixedScene 先例）。
import { expect, test } from "@playwright/test";
import { APP } from "./frontLane.mjs";
import { asUser, parkBallAway, seedProject } from "./helpers.mjs";

/** 页面自己的结论标口径（adbPlatform.tsx:72-75 overallTag）——这边独立重写一份当裁判。 */
const overallLabel = (s) =>
  (!s.probed ? "仅配置面（未探测）" : s.ok ? "自检通过" : "自检发现问题");

/**
 * glob 语义的独立复刻（后端唯一真相在 core/permissions.py:8-22：先扫 deny 支，再扫允许支；
 * `x:*` 前缀匹配、`*:x` 尾词匹配）。e2e 跑 .mjs，import 不动后端的 python，也不该 import
 * 前端那份——**两边各抄一份、中间用真请求对账**才叫对账，共用一份就成了自我印证。
 */
const matchPerm = (patterns, perm) => {
  const one = (p) => (p === "*" ? true
    : p.endsWith(":*") ? perm.startsWith(p.slice(0, -1))
      : p.startsWith("*:") ? perm.endsWith(p.slice(1))
        : p === perm);
  if (patterns.some((p) => p.startsWith("-") && one(p.slice(1)))) return false;
  return patterns.some((p) => !p.startsWith("-") && one(p));
};

test("ADB 自检页：页面画的每条结论都是后端这次真说的，没探的绝不画成探过", async ({ page }) => {
  test.setTimeout(240_000);
  const { token, projectId } = await seedProject(page, "plat-自检");

  const urls = [];
  page.on("request", (r) => urls.push(r.url()));
  await page.goto(APP + "/#/adb/platform");
  await parkBallAway(page);
  await expect(page.getByTestId("page-adb-platform")).toBeVisible();

  // ① 进页只发自检，**不自动发发现**（adbDiscover.tsx:171 的口径句「进页不自动探测」）。
  //    发现要起 adb 子进程，进页就发＝每次打开排错页都白等一轮超时。
  await expect(page.getByTestId("adb-platform-config")).toBeVisible();
  expect(urls.filter((u) => u.includes("/adb-devices/discover")),
    "进页就发了发现请求（页面自称不自动探测）").toHaveLength(0);

  // ② 与后端**同一次回执**逐格对账。基准来自 API，不来自我对机器的假设。
  const st = await asUser(token, "get", "adb-platform/status?project_id=" + projectId);
  expect(st.status, "自检端点本身没通，后面的对账没有基准").toBe(200);
  const body = st.body;

  const overall = page.getByTestId("adb-platform-overall");
  await expect(overall).toContainText(overallLabel(body));
  // 附注跟着 probed 翻面：probed=false 时说「能力位来自本次实测」就是对没起子进程的这次撒谎
  await expect(overall).toContainText(body.probed
    ? "能力位来自本次实测"
    : "关掉探测时不起 adb 子进程，能力位一律未知");

  const cfg = page.getByTestId("adb-platform-config");
  if (body.adb_path === null) await expect(cfg).toContainText("未找到");
  else await expect(cfg).toContainText(body.adb_path);
  // 端点标：「平台下发」与「默认链」对运维的意义相反（一个说我们指定了端口，一个说可能被 IDE 互踢）
  await expect(cfg).toContainText(body.server_endpoint_configured ? "平台下发 -H/-P" : "adb 默认链");
  // 凭据只报存在性（schemas.py AdbPlatformCredentialsOut：只报有无，绝不回显内容）
  await expect(cfg).toContainText(body.credentials.adbkey ? "是" : "否");
  // 三态里最该错的一格：pt_gte_30=null 时说「未知（没读到）」，说「不支持」会指挥人去升级。
  // 定位到那一行再读，不整块 containsText：「支持」是「不支持」的子串，整块匹配等于没断言。
  const pt30Cell = cfg.locator("tr", { hasText: "adb pair 闸门" }).locator("td");
  await expect(pt30Cell).toHaveText(body.pt_gte_30 === true ? "支持"
    : body.pt_gte_30 === false ? "不支持" : "未知（没读到）");

  for (const h of body.hints) {
    const box = page.getByTestId("adb-hint-" + h.code);
    await expect(box, `后端回了 ${h.code}，页面上没有这条`).toBeVisible();
    await expect(box).toContainText(h.text);
  }
  const drawn = await page.locator("[data-testid^=adb-hint-]").count();
  expect(drawn, `页面画了 ${drawn} 条 hint，后端这次只给了 ${body.hints.length} 条`)
    .toBe(body.hints.length);

  // ③ 原文默认收起；展开后是 adb 自己说的话（这页存在的目的就是让人看到原文，不翻译不精简）
  await expect(page.getByTestId("adb-platform-raw-text")).toHaveCount(0);
  await page.getByTestId("adb-platform-raw-toggle").click();
  const raw = page.getByTestId("adb-platform-raw-text");
  await expect(raw).toContainText("$ adb version");
  if (body.version.raw) await expect(raw).toContainText(body.version.raw);

  // ④ 关掉探测，请求确实带 probe=false（"adb 装都没装的机器别每刷一次页等 10s"是这页的刚需）
  const off = page.waitForRequest((r) =>
    r.url().includes("/adb-platform/status") && r.url().includes("probe=false"));
  await page.getByTestId("adb-probe-switch").click();
  await off;
  const offBody = await asUser(token, "get", `adb-platform/status?project_id=${projectId}&probe=false`);
  expect(offBody.status).toBe(200);
  expect(offBody.body.probed, "probe=false 后端还是起了探测（probed 仍为 true）").toBe(false);
  await expect(overall).toContainText("仅配置面（未探测）");

  // ⑤ 发现清单那一屏（同一页下方，adbDiscover.tsx）：点一下才起子进程，画的健康度必须
  //    与回执一致。这里的分叉不是猜机器：先用 API 读同一次回执，再按 enumeration_ok 断言。
  const disc = await asUser(token, "get", "adb-devices/discover?project_id=" + projectId);
  expect(disc.status, "发现端点本身没通").toBe(200);
  const d = disc.body;
  await page.getByTestId("adb-discover-run").click();
  const health = page.getByTestId("adb-discover-health");
  await expect(health).toBeVisible();
  await expect(health).toContainText(d.enumeration_ok ? "枚举路正常" : "枚举路失败");
  // 空态口径（adbDiscover.tsx:170-185）：只有两条路都可信才配说「没有发现到设备」，
  // 路没探通时说「没有设备」就是把没探画成探过且没有——与自检页那三态是同一条纪律。
  // 分叉不是猜机器：emptyView 是 AdminTable 的 locale.emptyText（adbDiscover.tsx:248），
  // **只有 discover 回执 items=[] 时才渲染**。这台机器发现了设备却断空态＝断言挂错对象
  // （2026-12-10 首跑实测：items>0 时 adb-discover-empty 根本不在 DOM）。items 无分页
  // （schemas.py:371 整表返回）⇒ 有 device 行时行数必等于 len(items)。
  const items = d.items ?? [];
  const bothTrustworthy = d.enumeration_ok && d.mdns_ok === true;
  const empty = page.getByTestId("adb-discover-empty");
  if (items.length === 0) {
    await expect(empty).toContainText(bothTrustworthy
      ? "这台执行机没有发现到设备"
      : d.enumeration_ok ? "mDNS 那条路没探通" : "这条路没探通，不能断定没有设备");
  } else {
    await expect(empty, "发现了设备还画空态，口径就是假的").toHaveCount(0);
    const rows = await page.locator('[data-testid="adb-discover-table"] .ant-table-tbody tr.ant-table-row').count();
    expect(rows, `回执 ${items.length} 台，表格画了 ${rows} 行`).toBe(items.length);
    // 首行 serial 必须在页面上读得出来（回执与渲染逐台对账的最低面）
    await expect(page.locator('[data-testid="adb-discover-table"]')).toContainText(items[0].serial);
  }
  if (d.enumeration_error) await expect(health).toContainText(d.enumeration_error);

  // ⑥ 版式：本页没有 <Table>，用文档级横向溢出这条非表形状（同 layoutParity 的 systemDashboard 腿）。
  //    先注入已知量自证，否则"零溢出"与"尺子瞎"同形。宽度是**相对量** = clientWidth + 300
  //    （2026-12-10 首跑修正）：定长 300px 的盒子塞在 left:0 整块落在 1280 视口内，
  //    scrollWidth 一步都不动 ⇒ delta=0，炸的是尺子而不是页面（与 layoutRulers 那次同一种错）。
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.reload();
  await expect(page.getByTestId("page-adb-platform")).toBeVisible();
  const docOverflow = () => page.evaluate(() =>
    document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const base = await docOverflow();
  const withProbe = await page.evaluate(() => {
    const box = document.createElement("div");
    box.style.cssText = "position:absolute;left:0;top:0;height:1px;width:"
      + (document.documentElement.clientWidth + 300) + "px";
    document.body.appendChild(box);
    const v = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    box.remove();
    return v;
  });
  expect(withProbe - base, "注入 300px 没让文档横向滚动条动起来，溢出尺失明").toBeGreaterThanOrEqual(250);
  expect(base, `1280 档文档级横向溢出 ${base}px（凭据目录这类长路径没被 word-break 吃住）`).toBe(0);
});

test("ADB 自检页：没有 adb:device:read 的人看到「没有自检入口」，后端也真不给", async ({ page }) => {
  test.setTimeout(180_000);
  const admin = await seedProject(page, "plat-缺位");
  // 内置四枚角色（iam/roles.py:8-14）里能读项目的那几枚都罩得住 adb:device:read：
  // READONLY 是 `*:read`，而 permissions.py:20 的 `*:` 匹配的是**尾词**（`:read` 结尾全命中）。
  // 所以"无此一位"只能造自定义角色，用同一套 glob 的 deny 支（permissions.py:10-12 先查 deny）：
  // `["*:read", "-adb:device:read"]` 保留其余读位（壳层照常渲染），只摘掉这一位。
  const stamp = Date.now().toString(36).slice(-6);
  const role = await asUser(admin.token, "post", "custom-roles", {
    data: { project_id: admin.projectId, name: "无设备读位" + stamp,
      template_code: "READONLY", perms: ["*:read", "-adb:device:read"] },
  });
  expect(role.status, "建自定义角色失败: " + JSON.stringify(role.body)).toBe(201);

  const acct = "noadb_" + stamp;
  const user = await asUser(admin.token, "post", "system/users", {
    data: { account: acct, name: "无设备读位成员", password: "Member@123" },
  });
  expect(user.status).toBe(201);
  const put = await asUser(admin.token, "put",
    `projects/${admin.projectId}/members/${user.body.id}`, { data: { role_code: role.body.code } });
  expect(put.status, "挂自定义角色失败: " + JSON.stringify(put.body)).toBeTruthy();

  const login = await asUser(admin.token, "post", "auth/login", {
    data: { account: acct, password: "Member@123" },
  });
  expect(login.status).toBe(200);
  const memberToken = login.body.token;
  const pj = await asUser(memberToken, "get", "projects/" + admin.projectId);
  expect(pj.status).toBe(200);
  // 前提自查：服务端下发的 my_perms 按 glob 语义（core/permissions.py:8-22 的形状，
  // 这边独立重写一份当裁判）确实解不出那一位。不这么查的话，这条腿万一因为别的原因
  // 画了 locked（比如成员没挂上），证的就不是"缺位画 locked"而是别的东西。
  const patterns = pj.body.my_perms ?? [];
  expect(patterns.length, "my_perms 没下发，前端会退回按 my_role 猜内置模板").toBeGreaterThan(0);
  expect(matchPerm(patterns, "adb:device:read"), "这位成员其实有 adb:device:read，前提不成立").toBe(false);
  expect(matchPerm(patterns, "project:read"), "deny 写过头，连项目读都摘了（壳层会整个不一样）").toBe(true);
  await page.addInitScript(([tk, project]) => {
    localStorage.setItem("tp_token", tk);
    localStorage.setItem("tp_project", JSON.stringify(project));
  }, [memberToken, pj.body]);

  await page.goto(APP + "/#/adb/platform");
  await parkBallAway(page);
  await expect(page.getByTestId("page-adb-platform")).toHaveCount(0);
  const locked = page.getByTestId("adb-platform-locked");
  await expect(locked).toBeVisible();
  // locked ≠ empty，且要说清缺哪一位——否则人只会反复刷新这个页面
  await expect(locked).toContainText("adb:device:read");
  // 前端藏起来不算门禁：后端必须自己挡（对照腿 ① 里 admin 同参是 200）
  const denied = await asUser(memberToken, "get", "adb-platform/status?project_id=" + admin.projectId);
  expect(denied.status, "前端藏了入口，但后端没挡").toBe(403);
});
