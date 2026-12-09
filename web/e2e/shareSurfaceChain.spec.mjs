// 系统参数 → 公开分享页主链 e2e：/#/settings/system-parameters → 项目开关 → /#/api → /#/share/:token。
//
// 为什么这两页同一条链：全站只有分享页**不登录渲染**（app.tsx:291 明写「必须在 RequireAuth 之外」），
// 而系统参数那四个键里唯一有真消费点的正是 site_url——它经 siteOrigin()（api/systemParams.ts:74）
// 决定分享链接拼成什么。所以这条链测的是同一件事的两端：**管理员写下的配置，有没有真变成
// 别人手里那条链**。拆开测就只剩"两页各自能存能读"，那正是本仓最不该满足的绿。
//
// 这一族钉的四条口径：
// ① share.enable 关 ⇒ ShareButton **整颗不画**（ShareButton.tsx:52 `if (!enabled) return null`），
//    而后端 share_link_create 同时拒 409 application_disabled——藏起来与拒掉是两道独立防线。
//    画一颗点了必失败的钮就是假门，所以这里断的是 count 0 而不是 disabled。
// ② 已建好的链不受开关影响（models.py:35 描述与 services.py:117 注释是同一条**有意**口径：
//    关开关 ≠ 批量吊销别人发出去的链）。正向（新建被拒）与反向（旧链照常看）各钉一次——
//    只钉一侧等于没钉：真正的风险是有人"顺手改安全"，于是昨天发出去的链今天集体打不开。
// ③ prometheus_url / selenium_grid_url **没有消费点**，页面明写「填了不会改变任何一屏」。
//    这是为「不为演示造字段」立的哨（业主口径 2）。哪天执行器真接远程节点，这两句要连实现一起改回来。
// ④ site_url 留空 ⇒ 回落 window.location.origin。回落分支和被它替代的那条分支一样真，都得演。
//
// 与前面几份主链的自纪律一致：期望值只取 asUser 回执或字面量，页面上读回来的串永不作为
// 另一页的期望值；每次 UI 写都 waitForWrite 等它自己那次响应（原因见 helpers.mjs 该函数注释）。
// 唯一破例是 shareUrl() 拼出来的那条链——它**本来就没有别的真相源**，前端就是它的生成者。
import { expect, test } from "@playwright/test";
import { asUser, pathEnds, seedProject, waitForWrite } from "./helpers.mjs";
import { APP } from "./frontLane.mjs";

// 故意带末尾斜杠：siteOrigin() 与本页的效果预览各有一处 `replace(/\/+$/, "")`
// （systemParams.ts:76 与 systemParameters.tsx:53）——同一个规则两份实现，链子里必须真经过它一次，
// 否则"去掉末尾斜杠"这件事只能靠读代码信它。
const PROXY_NO_SLASH = "https://tp.example.com";
const PROXY_ORIGIN = PROXY_NO_SLASH + "/";
// 只是"管理员填的一个地址"，用来证明 help_url 真被顶栏消费（出现在 href 上），地址本身无业务含义。
const HELP_URL = "https://help.test/manual";
// HTTP 请求对象（§7.1）：assertions 可省，url 必填——形状照 e2e/closeout.spec.mjs 里跑通的 REQ。
const REQ = { method: "GET", url: "http://127.0.0.1:9999/share/probe", body: { type: "none" } };

const shareParams = (projectId, targetId) => ({
  params: { project_id: projectId, target_type: "api_doc", target_id: targetId },
});

/**
 * 把站点/帮助两个键清成空，其余两键原样留着（不是我要测的，不该顺手改平台级配置）。
 *
 * 为什么开跑前先清：系统参数是**平台级**的，不随 seedProject 的新项目走。上一轮跑到一半失败
 * （或有人手工填过），site_url 就留着了——那么本页第一句"未填写站点 URL"必然红，
 * 而那是一条与本次改动无关的红。用例自己声明起点，才谈得上可重放。
 * PUT 是整批接口，四个键一个都不能少（少一个 422 validation_error）。
 */
async function clearSiteParams(token) {
  const cur = await asUser(token, "get", "system-parameters");
  expect(cur.ok).toBeTruthy();
  const back = await asUser(token, "put", "system-parameters", { data: { values: {
    site_url: "", help_url: "",
    prometheus_url: cur.body.values.prometheus_url ?? "",
    selenium_grid_url: cur.body.values.selenium_grid_url ?? "",
  } } });
  expect(back.ok, "清空平台级站点参数失败，后面的断言没有意义").toBeTruthy();
}

test.describe("系统参数 + 公开分享主链", () => {
  test("站点 URL 落到分享链 → 开关关不给假门 → 不登录读得到 → 密码/吊销 → 关掉开关不影响已发的链", async ({ page }) => {
    test.setTimeout(180_000);
    const { token, projectId } = await seedProject(page, "分享面主链");
    const t = Date.now().toString(36);
    const password = "口令" + t;
    await clearSiteParams(token);

    // ── ① 系统参数：先只填 site_url，看预览**在保存之前**就换掉 ──────────────────
    await page.goto(APP + "/#/settings/system-parameters");
    await expect(page.getByTestId("page-system-parameters")).toBeVisible();
    await expect(page.getByTestId("sysparam-workbench")).toBeVisible();
    // 未填时那句是页面对"当前生效值"的如实交代，与预览行是一对（systemParameters.tsx:122）。
    await expect(page.getByText("未填写站点 URL，分享与 Mock 地址按当前地址生成。")).toBeVisible();
    await expect(page.getByTestId("sysparam-preview-share")).toHaveText(`${APP}/#/share/<token>`);

    await page.getByTestId("sysparam-site_url").fill(PROXY_ORIGIN);
    // 预览吃的是表单里正在输入的值（Form.useWatch，见 :52 那行注释「靠 getFieldValue 读会是旧值
    // （浏览器验收实测）」）。**保存前**就该是新 origin——这条断言钉的是"预览是活的"，
    // 一旦有人把 useWatch 换回 onValuesChange 里的 getFieldValue，它会红。
    await expect(page.getByTestId("sysparam-preview-share"))
      .toHaveText(`${PROXY_NO_SLASH}/#/share/<token>`);

    await page.getByTestId("sysparam-help_url").fill(HELP_URL);
    await waitForWrite(page, "PUT", pathEnds("/system-parameters"),
      () => page.getByTestId("sysparam-save").click());

    // 库里存的是**原样串**（带末尾斜杠）：去斜杠发生在读侧，不是写侧悄悄改写——
    // 写侧改写会让人以为"我填的和我看到的不一样"，读侧改写才是可解释的那一种。
    const sp = await asUser(token, "get", "system-parameters");
    expect(sp.body.values.site_url).toBe(PROXY_ORIGIN);
    expect(sp.body.values.help_url).toBe(HELP_URL);

    // 未接入 ≠ 不许填。这两句是"这栏当前没有消费点"的自证，删掉等于把字段说成已生效。
    await expect(page.getByTestId("sysparam-hint-prometheus_url"))
      .toContainText("这个值只存下来，填了不会改变任何一屏");
    await expect(page.getByTestId("sysparam-hint-selenium_grid_url"))
      .toContainText("这个值只存下来，填了不会改变任何一屏");

    // help_url 的真消费点在顶栏：HelpMenu 只在有地址时把「帮助文档」做成链接
    // （helpDocs.ts:58 href=null ⇒ 置灰 + missingReason）。**刷新一次**才叫证据：
    // 它证明地址是从后端读回来的，而不是只活在刚才那次保存的内存态里。
    await page.reload();
    await expect(page.getByTestId("sysparam-workbench")).toBeVisible();
    await page.getByTestId("help-menu").click();
    await expect(page.getByTestId("shell-help")).toHaveAttribute("href", HELP_URL);

    // ── ② 开关关着时不给假门：分享链接开关此刻是关的（models.py default=False） ────
    await page.goto(APP + "/#/settings");
    await page.getByRole("tab", { name: "执行配置" }).click();
    await expect(page.getByTestId("project-settings-tab")).toBeVisible();
    const shareSwitch = page.getByTestId("app-share.enable");
    await expect(shareSwitch).not.toBeChecked();
    // 「默认」标签与 not.toBeChecked 是一对：它证明这是**没人动过的代码默认**，
    // 不是上一轮跑剩下的覆盖行——否则下面"关 ⇒ 不画钮"证的是别的东西。
    await expect(page.getByTestId("project-settings-tab")).toContainText("分享链接");

    // 分享目标走 API 造：这条链的主角不是接口页的表单形状（那是 api.spec.mjs 的活）。
    const defName = "分享用接口-" + t;
    const def = await asUser(token, "post", "api-definitions", { data: {
      project_id: projectId, name: defName, method: "GET", path: "/share/probe", request: REQ } });
    expect(def.status).toBe(201);
    const defId = def.body.id;

    // 开关关 ⇒ 抽屉里那颗「分享」钮**根本不存在**。这一眼必须演：若写成"先打开再看有"，
    // 关的形状一次都没被验过，而假门正是从这一侧长回来的。
    await page.goto(APP + "/#/api");
    await page.getByTestId("api-row").filter({ hasText: defName }).click();
    await expect(page.getByTestId("api-detail-drawer")).toBeVisible();
    // ShareButton 在抽屉的 extra（标题栏），不在 api-detail-drawer 里面——所以这里按**页级**
    // testid 数，而不是把范围缩进 body。缩错会永远数到 0，那就是一条永远绿的假断言。
    await expect(page.getByTestId("share-open"), "开关关 ⇒ 整颗分享钮不画").toHaveCount(0);

    // ── ③ 打开开关：钮回来，链还没建 ───────────────────────────────────────────
    await page.goto(APP + "/#/settings");
    await page.getByRole("tab", { name: "执行配置" }).click();
    await waitForWrite(page, "PATCH", pathEnds("/project-applications/share.enable"),
      () => shareSwitch.click());
    await expect(shareSwitch).toBeChecked();
    // 开关是写路径不是本地 state：回执里这个项目现在真有一条 share.enable=true。
    const appsOn = await asUser(token, "get", "project-applications", { params: { project_id: projectId } });
    expect(appsOn.body.items.find((a) => a.key === "share.enable").enabled).toBe(true);

    await page.goto(APP + "/#/api");
    await page.getByTestId("api-row").filter({ hasText: defName }).click();
    await expect(page.getByTestId("share-open")).toBeVisible();

    // 无密码链（④ 验匿名读得到）+ 带密码链（⑤ 验密码门），同一条链里两种都要。
    await page.getByTestId("share-open").click();
    await waitForWrite(page, "POST", pathEnds("/share-links"),
      () => page.getByTestId("share-create").click());
    // site_url 真被消费：创建成功那句 toast 里那条完整链以 PROXY_NO_SLASH 开头（我写的末尾斜杠
    // 被去掉）。这是全站唯一一处把 shareUrl() 的结果摊给用户看的地方——表格里的「链接」列是
    // 后端相对路径 share_path，读它等于没读 site_url。token 是动态后缀，所以只断前缀。
    await expect(page.locator(".ant-message")).toContainText(PROXY_NO_SLASH + "/#/share/");
    const listOne = await asUser(token, "get", "share-links", shareParams(projectId, defId));
    const plain = listOne.body.items[0];
    expect(plain.has_password, "没填密码那条就是无密码链").toBe(false);
    expect(plain.share_path).toBe("/share/" + plain.token);
    expect(plain.title, "标题用的是抽屉里那条接口的名字").toBe(defName);
    expect(plain.view_count, "建好还没人看").toBe(0);

    // 弹窗不会自己关（ModalShell footer={null}），Esc 掉再开第二次。
    await page.keyboard.press("Escape");
    await page.getByTestId("share-open").click();
    await page.locator("input[placeholder='访问密码（可选）']").fill(password);
    await waitForWrite(page, "POST", pathEnds("/share-links"),
      () => page.getByTestId("share-create").click());
    const listTwo = await asUser(token, "get", "share-links", shareParams(projectId, defId));
    const gated = listTwo.body.items.find((x) => x.has_password);
    expect(gated, "带密码那条在库里").toBeTruthy();
    expect(listTwo.body.items.length, "两条链各一条，没有重复提交").toBe(2);
    await page.keyboard.press("Escape");

    // ── ④ 匿名读：全新 context，**不注入 token** ───────────────────────────────
    // 这段的分量全在"没用登录态"：分享页哪天被挪进 RequireAuth，带 token 的用例照样全绿，
    // 而真拿到链子的人看到的是登录页。seedProject 的 addInitScript 挂在 page 上、新 context
    // 的页面不会带上它——但这里仍然另开 context：一条**结构上**不可能带凭据的请求，
    // 比"我算过它不该带"可靠。e2e 日志里这几次 GET /share/{token} 全部无 Authorization 头。
    const anon = await page.context().browser().newContext();
    const anonPage = await anon.newPage();
    await anonPage.goto(APP + "/#/share/" + plain.token);
    await expect(anonPage.getByTestId("page-share")).toBeVisible();
    await expect(anonPage.getByTestId("share-api-name")).toHaveText(defName);
    await expect(anonPage.getByTestId("share-password-gate")).toHaveCount(0);

    // 访问计数是链子自己涨出来的：期望值来自回执读，不是把页面上显示的数抄回来当期望。
    const afterView = await asUser(token, "get", "share-links", shareParams(projectId, defId));
    expect(afterView.body.items.find((x) => x.id === plain.id).view_count).toBe(1);

    // ⑤ 带密码链：匿名先吃门；错口令门**不回退成"读到了"**
    await anonPage.goto(APP + "/#/share/" + gated.token);
    await expect(anonPage.getByTestId("share-password-gate")).toBeVisible();
    await anonPage.getByTestId("share-password").fill("不对的口令");
    await anonPage.getByTestId("share-password-submit").click();
    await expect(anonPage.getByTestId("share-password-gate")).toBeVisible();
    await expect(anonPage.getByText("密码不对，再试一次。")).toBeVisible();
    await anonPage.getByTestId("share-password").fill(password);
    await anonPage.getByTestId("share-password-submit").click();
    await expect(anonPage.getByTestId("share-api-name")).toHaveText(defName);

    // 认不出的 token：如实说"不存在或已失效"，不画半张空壳页
    await anonPage.goto(APP + "/#/share/not-a-real-token-" + t);
    await expect(anonPage.getByTestId("share-fail")).toContainText("分享不存在或已失效");
    await anonPage.close();
    await anon.close();

    // ── ⑥ 吊销：吊销后匿名看到的是失效，不是旧快照 ─────────────────────────────
    await page.getByTestId("share-open").click();
    // 按**这一行**点，不按第几行点：列表是 created_at 倒序，first() 会吊销掉刚建的带密码那条，
    // 于是⑦ 要验的"旧链照常能看"就没链可看了——位置选错不是红，是悄悄换成另一件事。
    // 名字用正则：antd 把两个汉字的按钮渲染成「吊 销」（中间夹一个空格做字距），
    // 精确串 "吊销" 匹配不到（同一个坑在 api.spec.mjs:92 的 "创 建" 上记过一次）。
    await waitForWrite(page, "POST", pathEnds("/revoke"), () => page.getByRole("row")
      .filter({ hasText: plain.token }).getByRole("button", { name: /吊\s*销/ }).click());
    await page.keyboard.press("Escape");
    const afterRevoke = await asUser(token, "get", "share-links", shareParams(projectId, defId));
    expect(afterRevoke.body.items.filter((x) => x.revoked_at).length, "吊销真落到库上").toBe(1);

    const anon2 = await page.context().browser().newContext();
    const anon2Page = await anon2.newPage();
    await anon2Page.goto(APP + "/#/share/" + plain.token);
    await expect(anon2Page.getByTestId("share-fail")).toBeVisible();
    await anon2Page.close();
    await anon2.close();

    // ── ⑦ 反向口径：开关关掉，已发出去的链照旧能看；新建被拒 ────────────────────
    await page.goto(APP + "/#/settings");
    await page.getByRole("tab", { name: "执行配置" }).click();
    await waitForWrite(page, "PATCH", pathEnds("/project-applications/share.enable"),
      () => shareSwitch.click());
    await expect(shareSwitch).not.toBeChecked();

    const denied = await asUser(token, "post", "share-links", { data: {
      project_id: projectId, target_type: "api_doc", target_id: defId } });
    expect(denied.status, "开关关 ⇒ 新建被后端拒").toBe(409);
    expect(denied.body.code).toBe("application_disabled");

    const anon3 = await page.context().browser().newContext();
    const anon3Page = await anon3.newPage();
    await anon3Page.goto(APP + "/#/share/" + gated.token);
    await expect(anon3Page.getByTestId("share-password-gate"),
      "开关关不影响已建好的链：密码门照常出").toBeVisible();
    await anon3Page.getByTestId("share-password").fill(password);
    await anon3Page.getByTestId("share-password-submit").click();
    await expect(anon3Page.getByTestId("share-api-name")).toHaveText(defName);
    await anon3Page.close();
    await anon3.close();

    // ── ⑧ 清空站点 URL：回落分支 + 把平台级配置还回默认 ────────────────────────
    // 系统参数是**平台级**（不挂项目），我这四个键一旦留下假地址，后面所有用例读到的都是它。
    // 这一笔既是还库，也真测 siteOrigin() 的回落分支——那是一条与被它替代分支同等重要的代码。
    await page.goto(APP + "/#/settings/system-parameters");
    await expect(page.getByTestId("sysparam-workbench")).toBeVisible();
    await page.getByTestId("sysparam-site_url").fill("");
    await page.getByTestId("sysparam-help_url").fill("");
    await waitForWrite(page, "PUT", pathEnds("/system-parameters"),
      () => page.getByTestId("sysparam-save").click());
    // 保存后 primeSystemParams 把 store 清空 ⇒ 预览当场回到"按当前地址生成"。
    await expect(page.getByTestId("sysparam-preview-share")).toHaveText(`${APP}/#/share/<token>`);
    await expect(page.getByText("未填写站点 URL，分享与 Mock 地址按当前地址生成。")).toBeVisible();
    const spReset = await asUser(token, "get", "system-parameters");
    expect(spReset.body.values.site_url).toBe("");
    expect(spReset.body.values.help_url).toBe("");
  });
});
