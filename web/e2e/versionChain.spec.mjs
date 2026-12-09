// 版本链 e2e：项目版本管理 + 版本视图（`project-versions` / `version-view`）。
//
// 来历：§L40 触达审计里这两条路由此前 e2e 零触达（管理页有 `projectVersions` 的单测、后端有
// `test_d295`/`test_d296`，缺的是「两个页面说的是同一套口径」这条跨页证据）。
// 两条链放一个文件不是凑数：管理页管版本本身（latest / 开关 / 删除拦截），视图页把同一批版本
// 的资产规模摊开——**latest 在管理页挪一格，视图页那句「最新」必须跟着挪**，
// 拆开测就只剩「两页各自能渲染」。
//
// 自纪律同 perfChain/planChain：UI 与 API 各写一半，期望值只认 asUser 回执或字面量，
// 绝不从页面上读回来再断言页面。
//
// ⑤ 是这一族最值钱的腿：「启用版本管理」那颗开关的 tooltip 明写
// 「关闭后，资产表单不再显示版本下拉（已有版本数据保留）」，而 `GET /project-version-options`
// 此前从不读那个标志 ⇒ 关掉之后下拉一个都不消失，那句话是假的。现在开关真的管事，而它管事的
// 方式是**候选回空**（不是各页自己读标志），所以这条同时演两半：下拉一起没了 **且**
// 已有数据仍带着自己的版本——只演前半，就把「连数据一起藏了」写成绿。
import { expect, test } from "@playwright/test";
import { asUser, seedProject } from "./helpers.mjs";
import { APP } from "./frontLane.mjs";

const uniq = (tag) => "版本链" + tag + "-" + Date.now().toString(36);

/** API 建一个版本（latest/status 走后端原话；UI 建版本那条腿在 ①/⑤ 里自己演）。 */
async function newVersion(token, projectId, name, extra = {}) {
  const r = await asUser(token, "post", "project-versions", {
    data: { project_id: projectId, name, ...extra },
  });
  expect(r.status, "建版本 " + name + " 失败：" + JSON.stringify(r.body)).toBe(201);
  return r.body;
}

/** API 建一条接口定义。不传 version_id = 让后端自己决定落哪个版本（正是被验的那件事）。 */
async function newDef(token, projectId, name, extra = {}) {
  const r = await asUser(token, "post", "api-definitions", {
    data: {
      project_id: projectId, name, method: "GET", path: "/" + encodeURIComponent(name),
      request: { method: "GET", url: "/" + encodeURIComponent(name) }, ...extra,
    },
  });
  expect(r.status, "建接口 " + name + " 失败：" + JSON.stringify(r.body)).toBe(201);
  return r.body;
}

/** 项目建好后第一次 list 时后端自动补的那条 v1.0.0（open + latest）。 */
async function listVersions(token, projectId) {
  const r = await asUser(token, "get", "project-versions", { params: { project_id: projectId } });
  expect(r.status).toBe(200);
  return r.body.items;
}

/** 行 ⋯ 展开（管理页的行操作是「编辑 + ⋯」，「设为最新 / 删除」都在 ⋯ 里）。 */
async function openRowMore(page, text) {
  await page.locator(".ant-table-row").filter({ hasText: text })
    .getByTestId("projectVersions-row-actions-more").click();
}

const globalVersion = (page) => page.getByTestId("global-version");
/** antd 下拉的选中值渲染在 selection-item 里，value 不落 testid，只能这么读。 */
const selectedText = (locator) => locator.locator(".ant-select-selection-item");
/** 当前真正展开着的那个下拉浮层（连着开两个时上一个还在退场动画里）。 */
const openDropdown = (page) => page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden)").last();

/**
 * 展开工具栏的「高级搜索」浮层（`lt-search` 触发，`lt-panel` 是内容，`destroyOnHidden` 见
 * `src/shared/listToolbar/ListToolbar.tsx:629`）。
 *
 * 为什么必须先点开再断言——**否则断言永远是绿的**：api 页 `api-version-filter`
 * 和 functionalCases 页 `fc-filter-version` 都住在 ListToolbar 的 `filters` 插槽里，
 * 带 `filtersCollapsible`——面板没打开时整个 `lt-panel` 没挂进 DOM，`toHaveCount(0)`
 * 在那一刻就是真的 0，跟版本管理开没开关半毛钱关系。
 * 只有先点开面板，再断言 `api-version-filter` 出现/缺席，"关了就没了"才是真话。
 *
 * 顶栏 `global-version`、管理页 `version-*`、视图页 `vv-*` 都是常驻挂载的，不受这条约束。
 */
async function openAdvanced(page) {
  await page.getByTestId("lt-search").click();
  await expect(page.getByTestId("lt-panel")).toBeVisible();
}
/** 收掉面板（不点「完成」也行，点面板外的地方一样收；这里走「完成」更明确）。 */
async function closeAdvanced(page) {
  await page.getByTestId("lt-filters-done").click();
  await expect(page.getByTestId("lt-panel")).toHaveCount(0);
}
/**
 * 关抽屉：api 的编辑器是 DrawerShell（`api.tsx:1358` 起），foot 里只有「调试 + 保存」，
 * **没有「取消」**——所以别写 `getByRole("button", {name:"取消"})`，那会 auto-wait 到超时。
 * 走 antd Drawer 自带的右上角 X（`.ant-drawer-close`），fc 的抽屉虽有 取消 也统一走这条更稳。
 */
async function closeDrawer(page) {
  await page.locator(".ant-drawer-open .ant-drawer-close").first().click();
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);
}

test.describe("版本链：管理页 + 视图页", () => {
  test("① 默认版本落最新 → 视图页两个计数口径 → 卡片深链落地即筛好", async ({ page }) => {
    test.setTimeout(150_000);
    const { token, projectId } = await seedProject(page, "版本链①");
    const v2Name = uniq("v2");
    const nA = uniq("落最新甲");
    const nB = uniq("落最新乙");
    const nOld = uniq("留旧版");

    const base = await listVersions(token, projectId);
    expect(base.map((v) => v.name), "新项目该自动有一条 v1.0.0").toEqual(["v1.0.0"]);
    const v1 = base[0];
    expect(v1.latest).toBe(true);

    // ── UI 建版本并勾「设为最新」：这条腿必须走浏览器（表单填得进去、存得下来） ──
    await page.goto(APP + "/#/project-versions");
    await expect(page.getByTestId("page-project-versions")).toBeVisible();
    await page.getByTestId("version-new").click();
    await page.getByTestId("version-field-name").fill(v2Name);
    await page.getByTestId("version-field-latest").click();
    await page.getByTestId("version-save").click();
    await expect(page.getByRole("row").filter({ hasText: v2Name })).toBeVisible();

    // 库里 latest 唯一且换到了新那条（不是两个都 true）：「新建资产默认落哪个版本」有第二个
    // 候选就是谁都说不清。
    const after = await listVersions(token, projectId);
    expect(after.filter((v) => v.latest).map((v) => v.name), "最新版应该只有一个").toEqual([v2Name]);
    const v2 = after.find((v) => v.name === v2Name);

    // ── 默认版本：不传 version_id 的资产落到 open+latest；传了就照传的走 ──
    const dA = await newDef(token, projectId, nA);
    expect(dA.version_id, "默认版本该落最新版").toBe(v2.id);
    expect(dA.version_name).toBe(v2Name);
    const dB = await newDef(token, projectId, nB);
    expect(dB.version_id).toBe(v2.id);
    const dOld = await newDef(token, projectId, nOld, { version_id: v1.id });
    expect(dOld.version_name).toBe("v1.0.0");

    // ── 视图页：默认落最新版；卡片正文 = 在库数，小字 = 含回收站口径 ──
    await page.goto(APP + "/#/version-view");
    await expect(page.getByTestId("vv-asset-api_definition")).toBeVisible();
    await expect(selectedText(page.getByTestId("vv-select"))).toContainText(v2Name);
    await expect(page.getByTestId("vv-latest")).toHaveText("最新");
    // 冻结的诚实口径句子：卡底把「正文是在库」说在白纸上，小字此刻是「共 N 条」
    await expect(page.getByTestId("vv-workbench")).toContainText("卡片上的数字是「在库」数量");
    await expect(page.getByTestId("vv-asset-count-api_definition")).toHaveText("2");
    await expect(page.getByTestId("vv-asset-total-api_definition")).toHaveText("共 2 条");
    // 接口用例没有独立列表页（后端 route=null）→ 不许画「去查看」：画一个跳到不存在的列表
    // 等于把「没做」演成「做好了」。
    await expect(page.getByTestId("vv-goto-api_case")).toHaveCount(0);
    await expect(page.getByTestId("vv-asset-api_case")).toContainText("在接口定义详情里看");

    // ── 深链：卡片「去查看」带 ?version_id=，落地即已按该版本筛好 ──
    await page.getByTestId("vv-goto-api_definition").click();
    await expect(page).toHaveURL(/#\/api\?version_id=/);
    await expect(page.getByTestId("page-api")).toBeVisible();
    // 筛的是库里真属于这个版本的那两条（v1 下那条不该混进来）——
    // 「落地即已筛好」的证据是**结果集**，不是某个控件上显示了什么。
    await expect(page.getByTestId("api-row")).toHaveCount(2);
    await expect(page.getByTestId("list-pager")).toContainText("共 2 条");
    // 再补一条「口径看得见」：版本筛选值确实进了页面控件，用户知道自己在筛谁。
    // 这一步必须**先展开高级搜索面板**——`api-version-filter` 住在 ListToolbar 的
    // filters 插槽（filtersCollapsible），面板没开时它压根不在 DOM 里。
    await openAdvanced(page);
    await expect(selectedText(page.getByTestId("api-version-filter"))).toContainText(v2Name);
    await closeAdvanced(page);

    // ── 回收站不算这个版本的内容，但删除拦截要算它：两个口径分开摆 ──
    const recycle = await asUser(token, "post", `api-definitions/${dB.id}/delete`, {
      data: { project_id: projectId, definition_id: dB.id },
    });
    expect(recycle.ok, "回收接口定义失败：" + JSON.stringify(recycle.body)).toBeTruthy();
    await page.goto(APP + "/#/version-view");
    await expect(page.getByTestId("vv-asset-api_definition")).toBeVisible();
    await expect(page.getByTestId("vv-asset-count-api_definition")).toHaveText("1");
    await expect(page.getByTestId("vv-asset-total-api_definition")).toHaveText("另在回收站 1 条");

    // 回收不是删除：restore 之后原样回归，版本绑定一个字没变
    const restored = await asUser(token, "post", `api-definitions/${dB.id}/restore`, {
      data: { project_id: projectId, definition_id: dB.id },
    });
    expect(restored.ok).toBeTruthy();
    expect(restored.body.version_id, "恢复后版本绑定该原样留着").toBe(v2.id);
    // **不能用 page.goto 同一个 hash URL**：hash-router 收到同一 hash 不会重挂组件，
    // 页面里的 overview 状态还是上一轮 fetch 的结果——那这一句断的是"页面自己没变"，
    // 不是"恢复生效"。走页内 refresh 按钮（真触发 loadVersions + loadOverview）。
    await page.getByTestId("vv-reload").click();
    await expect(page.getByTestId("vv-asset-total-api_definition")).toHaveText("共 2 条");
  });

  test("② 管理页挪 latest → 视图页那句「最新」跟着挪（全站只有一个最新）", async ({ page }) => {
    const { token, projectId } = await seedProject(page, "版本链②");
    const vOld = uniq("老线");
    // 先把 v1.0.0 逼出来：它由**第一次 list/options**自动补（`_ensure_default` 挂在读路径上），
    // `POST /project-versions` 自己不补。不先 list 就直接建 vOld，库里只有 vOld 一条，
    // 「挪 latest」就没有可挪的对象——视图页默认选中会是 vOld 而不是 v1.0.0（实跑踩过）。
    const base = await listVersions(token, projectId);
    expect(base.map((v) => v.name)).toContain("v1.0.0");
    await newVersion(token, projectId, vOld, { latest: false });

    // 视图页先落在最新那条（默认取 latest，不是「清单第一条」）
    await page.goto(APP + "/#/version-view");
    await expect(page.getByTestId("vv-asset-api_definition")).toBeVisible();
    await expect(selectedText(page.getByTestId("vv-select"))).toContainText("v1.0.0");
    await expect(page.getByTestId("vv-latest")).toHaveText("最新");

    // 管理页把最新挪走（行 ⋯ 里的「设为最新」；挪之前那条没有「最新」标签）
    await page.goto(APP + "/#/project-versions");
    await expect(page.getByTestId("version-table")).toBeVisible();
    await expect(page.getByRole("row").filter({ hasText: vOld })).not.toContainText("最新");
    await openRowMore(page, vOld);
    await page.getByTestId("version-set-latest-" + vOld).click();
    await expect(page.getByRole("row").filter({ hasText: vOld })).toContainText("最新");

    // 回视图页：默认选中直接是新最新，且下拉里**只有一条**带（最新）
    await page.goto(APP + "/#/version-view");
    await expect(page.getByTestId("vv-asset-api_definition")).toBeVisible();
    await expect(selectedText(page.getByTestId("vv-select"))).toContainText(vOld);
    await expect(page.getByTestId("vv-latest")).toHaveText("最新");
    await page.getByTestId("vv-select").click();
    const options = openDropdown(page).locator(".ant-select-item-option");
    await expect(options.filter({ hasText: "（最新）" })).toHaveCount(1);
    await expect(options.filter({ hasText: vOld })).toHaveCount(1);

    // 库里同一条：页面的话与后端回执对得上
    const items = await listVersions(token, projectId);
    expect(items.filter((v) => v.latest).map((v) => v.name)).toEqual([vOld]);
  });

  test("③ 删除双拦：最新版在界面上就禁用；被引用的摊开说清谁占着", async ({ page }) => {
    const { token, projectId } = await seedProject(page, "版本链③");
    const vBusy = uniq("占用");
    const base = await listVersions(token, projectId);
    const vLatest = base[0];
    const busy = await newVersion(token, projectId, vBusy, { latest: false });
    const def = await newDef(token, projectId, uniq("占位"), { version_id: busy.id });

    await page.goto(APP + "/#/project-versions");
    await expect(page.getByTestId("version-table")).toBeVisible();

    // 最新版：这一项直接在行菜单里禁用，并把原因写进文字（藏掉等于让用户以为能删）。
    await openRowMore(page, "v1.0.0");
    const delLatest = page.getByTestId("version-delete-v1.0.0");
    await expect(delLatest).toHaveText("删除（最新版不可删）");
    // 类名是 `ant-dropdown-menu-item-disabled` 不是 `ant-menu-item-disabled`——antd Dropdown
    // 的菜单项与 Menu 组件不是一套类名（实跑把这条打回来了）。更稳的是读 aria-disabled。
    await expect(delLatest.locator("xpath=ancestor::li[1]")).toHaveAttribute("aria-disabled", "true");
    // 不点它：禁用态本身就是断言（antd 的 disabled li 挂了 pointer-events，硬点会撞到超时，
    // 反而把「禁用」验成了「点不到」——两回事）。Escape 收菜单，进下一段。
    await page.keyboard.press("Escape");

    // 被引用那条：能点、有二确，但后端 409 把五类计数摊在同一张明细里说清是谁占着。
    // **点 confirm-title span**，不要 getByText：antd Modal.confirm 会把标题渲染两处——
    // `.ant-modal-title`（Modal 通用槽，confirm 模式下是隐藏空 div）与
    // `.ant-modal-confirm-title`（真显示的那个 span）。getByText 两个都命中，
    // .first() 又恰好抓到隐藏那个（实跑就是这样红的），要断的是"看得见的那一句"。
    await openRowMore(page, vBusy);
    await page.getByTestId("version-delete-" + vBusy).click();
    await expect(page.locator(".ant-modal-confirm-title"))
      .toContainText("删除版本「" + vBusy + "」？");
    await page.getByRole("button", { name: /^删\s*除$/ }).click();
    // 409 之后弹的是普通 Modal（不是 confirm），标题在 `.ant-modal-title`——
    // 上一句那把 `.ant-modal-confirm-title` 的抓法在这里不适用（这一句用 ModalShell）。
    await expect(page.getByText("版本引用明细 · " + vBusy)).toBeVisible();
    await expect(page.getByText("接口定义 1；删除版本不会连带删除这些资产，请先改绑到别的版本。"))
      .toBeVisible();
    // 409 不是「报错但已经删了」：库里那条还在
    expect((await asUser(token, "get", `project-versions/${busy.id}`, {
      params: { project_id: projectId },
    })).status).toBe(200);

    // 改绑之后引用清零，这时同一条 UI 路才删得掉（改绑走批量口：单条 PATCH 要带乐观锁版本号）
    const rebind = await asUser(token, "post", "api-definitions/batch-update", {
      data: {
        project_id: projectId, definition_ids: [def.id],
        version_id: vLatest.id, version_set: true,
      },
    });
    expect(rebind.status, "批量改绑失败：" + JSON.stringify(rebind.body)).toBe(200);
    expect(rebind.body.affected).toBe(1);

    await page.reload();
    await expect(page.getByTestId("version-table")).toBeVisible();
    await openRowMore(page, vBusy);
    await page.getByTestId("version-delete-" + vBusy).click();
    await page.getByRole("button", { name: /^删\s*除$/ }).click();
    await expect(page.getByRole("row").filter({ hasText: vBusy })).toHaveCount(0);
    expect((await asUser(token, "get", `project-versions/${busy.id}`, {
      params: { project_id: projectId },
    })).status, "库里也该真没了").toBe(404);
  });

  test("④ 新建版本存完，顶栏下拉立刻有它（不用刷新页面）", async ({ page }) => {
    const { token, projectId } = await seedProject(page, "版本链④");
    const vName = uniq("新线");

    await page.goto(APP + "/#/project-versions");
    await expect(page.getByTestId("page-project-versions")).toBeVisible();
    // 顶栏候选此刻只有自动建的那条（这一句是下一句的分母：不先钉住「还没有」，
    // 下一句「有了」可以是一直都有）
    await globalVersion(page).click();
    await expect(openDropdown(page).locator(".ant-select-item-option")).toHaveCount(1);
    await page.keyboard.press("Escape");

    await page.getByTestId("version-new").click();
    await page.getByTestId("version-field-name").fill(vName);
    await page.getByTestId("version-save").click();
    await expect(page.getByRole("row").filter({ hasText: vName })).toBeVisible();

    // **不刷新页面**：顶栏读的是 shared/versionOptions 那一份，管理页写完自己把它推平了。
    // 这条如果靠 page.goto 就什么都没证——重新挂载本来就会重新拉一次。
    await globalVersion(page).click();
    const options = openDropdown(page).locator(".ant-select-item-option");
    await expect(options).toHaveCount(2);
    await expect(options.filter({ hasText: vName })).toHaveCount(1);
    // 没勾 latest ⇒ 最新标记仍在旧那条身上（新建不等于抢最新）
    await expect(options.filter({ hasText: "（最新）" })).toHaveCount(1);
    await expect(options.filter({ hasText: vName + "（最新）" })).toHaveCount(0);
    // 库里对得上：新版 latest=false，latest 那面旗仍在 v1.0.0 身上
    const items = await listVersions(token, projectId);
    expect(items.find((v) => v.name === vName).latest).toBe(false);
    expect(items.find((v) => v.latest).name).toBe("v1.0.0");
  });

  test("⑤ 关掉「启用版本管理」：全站版本下拉一起消失，已有数据仍带着版本", async ({ page }) => {
    test.setTimeout(150_000);
    const { token, projectId } = await seedProject(page, "版本链⑤");
    const vName = uniq("留存版");
    const ver = await newVersion(token, projectId, vName, { latest: true });
    const def = await newDef(token, projectId, uniq("带版本"), { version_id: ver.id });
    expect(def.version_name).toBe(vName);

    // 开关开着：顶栏、列表筛选（藏在高级搜索面板里）、新建表单里的版本控件三处都在。
    // 顶栏 global-version 常驻挂载；列表那条**必须先展开面板**才在 DOM 里（见 openAdvanced 注释）。
    await page.goto(APP + "/#/api");
    await expect(page.getByTestId("page-api")).toBeVisible();
    await expect(globalVersion(page)).toBeVisible();
    await openAdvanced(page);
    await expect(page.getByTestId("api-version-filter")).toBeVisible();
    await closeAdvanced(page);
    await page.getByTestId("api-new").click();
    await expect(page.getByTestId("def-name")).toBeVisible();
    await expect(page.getByTestId("def-version")).toBeVisible();
    await closeDrawer(page);

    // 管理页关掉那颗开关
    await page.goto(APP + "/#/project-versions");
    await expect(page.getByTestId("version-enable")).toBeChecked();
    await page.getByTestId("version-enable").click();
    await expect(page.getByTestId("version-enable")).not.toBeChecked();
    await expect(page.getByText("版本管理已关闭：资产表单不再要求版本，已有版本数据保留。"))
      .toBeVisible();
    // 开关管事的机制：候选回空（不是各页自己读标志）
    const opts = await asUser(token, "get", "project-version-options", {
      params: { project_id: projectId },
    });
    expect(opts.body, "关掉后候选该是空数组").toEqual([]);

    // 三处控件一起消失（不刷新页面顶栏也消失：候选是同一份，管理页保存后立刻推平）。
    await expect(globalVersion(page)).toHaveCount(0);
    await page.goto(APP + "/#/api");
    await expect(page.getByTestId("page-api")).toBeVisible();
    await expect(globalVersion(page)).toHaveCount(0);
    // 列表筛选这条要**展开面板**才作数：面板没开时 api-version-filter 本就不在 DOM，
    // 直接 toHaveCount(0) 会把"面板没开"当成"控件消失"——那是永远绿的假话。
    await openAdvanced(page);
    await expect(page.getByTestId("api-version-filter")).toHaveCount(0);
    await closeAdvanced(page);
    await page.getByTestId("api-new").click();
    await expect(page.getByTestId("def-name")).toBeVisible();
    await expect(page.getByTestId("def-version")).toHaveCount(0);
    await closeDrawer(page);

    // 后半句「已有版本数据保留」：行还在，且详情里画的是它真实的版本，不是「未绑版本」
    await expect(page.getByTestId("api-row")).toHaveCount(1);
    await page.getByTestId("api-detail").first().click();
    await expect(page.getByTestId("detail-version")).toHaveText(vName);
    const rows = await asUser(token, "get", "api-definitions", { params: { project_id: projectId } });
    expect((rows.body.items ?? []).map((x) => x.version_name), "出参版本名不许一起藏掉")
      .toEqual([vName]);

    // 重新启用：候选回来（关掉不是删版本——行还在、latest 还在）
    await page.goto(APP + "/#/project-versions");
    await page.getByTestId("version-enable").click();
    await expect(page.getByTestId("version-enable")).toBeChecked();
    const back = await asUser(token, "get", "project-version-options", {
      params: { project_id: projectId },
    });
    expect(back.body.map((o) => o.name)).toContain(vName);
    await page.goto(APP + "/#/api");
    await expect(globalVersion(page)).toBeVisible();
    await openAdvanced(page);
    await expect(page.getByTestId("api-version-filter")).toBeVisible();
    await closeAdvanced(page);
  });
});
