// 环境 + 平台登记面主链 e2e：/environments → /settings 平台管理 → /integrations → /resource-pools → /plugins。
//
// 来历：§L40 债②剩下的 14 条未触达路由里，这五条是同一族（登记面 + 它的入口），一次收掉。
// 这一族最值得钉的**不是能不能 CRUD**（那是各页单测的形状），而是三条「登记面不假装」的口径：
// ①服务集成不探测连通性、令牌只回末 4 位；②资源池容量是登记值；③插件「已启用」≠「已装载」
// （后端 loadable 写死 false，platform_ops/services.py:345）。这三条一旦有人「顺手加个连通性
// 测试」或「把未装载改成已启用」，本页会红。
//
// 自纪律与前几份主链一致：每个期望值只取 asUser 回执或字面量，页面上读回来的串
// 永不作为另一页的期望值。写路径这里演 UI（三张表各新建一次），其余不重复演——
// 这三张登记表的表单形状是同一个（ModalShell + okButtonProps 的 testid），演一遍就够。
//
// 环境那一段多钉两件只有主从式页面才有的形状：右栏是**当前选中环境的草稿**（点另一行才换），
// 以及复制的命名与深拷贝规则住在后端一处（env/services.py:_copy_name + copy.deepcopy）——
// 副本改一个变量不许顺手改掉源环境。这条在 jsdom 里永远测不出来，只有真库里能证。
//
// **本族第一条踩过的坑（第一跑就红，红在我自己写的测试而不是页面）**：`click()` 在请求发出后就
// 返回，随后那条 asUser 直连回执 GET 会**跑到 UI 那次 POST 之前**——`.tmp/e2e-platops1.log` 里
// POST /envs/{id}/copy 的 201 打在我的核对 GET 之后，于是"库里 0 条副本"看着像复制功能坏了，
// 其实复制还没发生。所以这里每次 UI 写都 `waitForWrite` 等**它自己那次**响应落定，
// 再用回执断"写进去的东西长什么样"。等待与断言是两件事：等响应只保证顺序，断言只认回执。
import { expect, test } from "@playwright/test";
import { asUser, pickOption, seedProject } from "./helpers.mjs";
import { APP } from "./frontLane.mjs";

const uniq = (tag) => "登记链" + tag + "-" + Date.now().toString(36);

/** 等页面自己发出的那次写请求返回（返回后服务端已提交），避免核对 GET 抢在写之前。 */
async function waitForWrite(page, method, matchPath, action) {
  const resp = page.waitForResponse((r) => {
    const u = new URL(r.url());
    return r.request().method() === method && matchPath(u.pathname);
  });
  await action();
  return resp;
}

const ends = (tail) => (p) => p.endsWith(tail);
const has = (mid) => (p) => p.includes(mid);

test.describe("环境 + 平台登记面主链", () => {
  test("环境(UI 新建+改副本不脏源) → 平台管理入口 → 集成令牌只回末4位 → 资源池容量是登记值 → 插件恒未装载", async ({ page }) => {
    test.setTimeout(180_000);
    const { token, projectId } = await seedProject(page, "登记面主链");

    // ── ① /environments：UI 新建（带一个变量）→ 复制 → 改副本 → 断源没脏 ──────
    await page.goto(APP + "/#/environments");
    await expect(page.getByTestId("page-environments")).toBeVisible();
    // 取数在途时整块是 SkeletonTable，env-new 连 DOM 都没有 ⇒ 它出现＝新项目列表真取完了。
    // （左列那句「还没有环境」此刻也在，但它没有 testid，按文本断一个空态字符串没有信息量。）
    await expect(page.getByTestId("env-new")).toBeVisible();

    const envName = uniq("环境甲");
    await page.getByTestId("env-new").click();
    await page.getByTestId("env-name").fill(envName);
    // 变量的那一行是「添加一行」现造出来的：PairTable 空表只有表脚那枚钮，
    // env-var-key-0 在点击之后才存在（先 fill 会撞 element(s) not found）。
    await page.getByTestId("env-var-add").click();
    await page.getByTestId("env-var-key-0").fill("base_url");
    await page.getByTestId("env-var-val-0").fill("http://127.0.0.1:9999");
    // 新建 = POST /api/v1/envs（PATCH 是 /envs/{id}，endsWith("/envs") 只会命中这一条）。
    await waitForWrite(page, "POST", ends("/envs"), () => page.getByTestId("env-save").click());

    // 以回执为准：UI 新建走 POST /envs，库里必须恰好一条同名环境，且变量真落库
    // （不是只活在草稿 state 里）。config.vars 是 [k, v] 对的数组。
    const envList0 = await asUser(token, "get", "envs", { params: { project_id: projectId, size: 200 } });
    expect(envList0.ok).toBeTruthy();
    const mine = envList0.body.items.filter((e) => e.name === envName);
    expect(mine.length, "UI 新建后库里恰好一条同名环境").toBe(1);
    const envA = mine[0];
    expect(JSON.stringify(envA.config.vars)).toContain("base_url");
    await expect(page.getByText(envName, { exact: true })).toBeVisible();

    // 复制：命名规则（源名_副本）与深拷贝都在后端一处，前端只点一枚钮、不自己算第二遍。
    await waitForWrite(page, "POST", ends("/copy"),
      () => page.getByTestId("env-item").getByRole("button", { name: "复制环境-" + envName }).click());
    const envList1 = await asUser(token, "get", "envs", { params: { project_id: projectId, size: 200 } });
    const copies = envList1.body.items.filter((e) => e.name === envName + "_副本");
    expect(copies.length).toBe(1);
    const envB = copies[0];
    expect(envB.id).not.toBe(envA.id);
    expect(JSON.stringify(envB.config.vars), "副本带着源的变量").toContain("base_url");

    // 选中副本、改掉它的变量值、保存 —— 然后回库里看两个环境：源必须还是旧值。
    // 这条断言的存在理由就是那段深拷贝注释：JSON 列直接赋值会让两个环境共享嵌套 list，
    // 改副本会顺手改掉源，且 commit 前毫无征兆。
    await page.getByText(envB.name, { exact: true }).click();
    await expect(page.getByTestId("env-name")).toHaveValue(envB.name);
    await page.getByTestId("env-var-val-0").fill("http://changed-only-in-copy");
    // 改副本走 PATCH /envs/{id}（不是 POST /envs），等法按 id 精确到这一条环境。
    await waitForWrite(page, "PATCH", has("/envs/" + envB.id), () => page.getByTestId("env-save").click());
    const envList2 = await asUser(token, "get", "envs", { params: { project_id: projectId, size: 200 } });
    const srcAgain = envList2.body.items.find((e) => e.id === envA.id);
    const copyAgain = envList2.body.items.find((e) => e.id === envB.id);
    expect(JSON.stringify(srcAgain.config.vars), "改副本不许脏源环境").toContain("127.0.0.1:9999");
    expect(JSON.stringify(copyAgain.config.vars)).toContain("changed-only-in-copy");

    // ── ② 平台管理二级导航：这三张登记表的入口在这里（侧栏那三条是 hidden） ─────
    await page.goto(APP + "/#/settings");
    await expect(page.getByTestId("settings-tabs")).toBeVisible();
    await page.getByRole("tab", { name: "平台管理" }).click();
    await expect(page.getByTestId("platform-hub")).toBeVisible();
    // 入口不是死链：点「服务集成」那张卡真把人送到 /integrations（路由收敛进二级导航后，
    // 「索引页的链接与路由表还对不对」只有真点一次才知道）。
    await page.getByTestId("platform-link-/integrations").click();
    await expect(page.getByTestId("page-integrations")).toBeVisible();

    // ── ③ 服务集成：UI 建一条带令牌的，回执与页面都只回末 4 位 ─────────────────
    // 首屏空表那句是登记面自己的诚实空态（裸字符串 emptyText，无 testid）——按文本断，
    // 不为一个字符串新增锚点：测试锚点是冻结口径。
    await expect(page.getByText("还没有服务集成")).toBeVisible();
    // 「不探测连通性」这句口径必须写在卡里：页面上没法断「没发过出站请求」，
    // 但能断承诺在不在——删掉它等于把承诺悄悄收回，而下一个人只会看到开关少了一个。
    await expect(page.getByText("只登记配置，不主动发起任何出站请求")).toBeVisible();

    const siName = uniq("集成");
    await page.getByTestId("si-new").click();
    await page.getByTestId("si-kind").click();
    await pickOption(page, "GitLab");
    await page.getByTestId("si-name").fill(siName);
    await page.getByTestId("si-url").fill("https://gitlab.example.com/api/v4");
    await page.getByTestId("si-token").fill("sekrit-token-9f2d");
    await waitForWrite(page, "POST", ends("/service-integrations"), () => page.getByTestId("si-save").click());
    await expect(page.getByTestId("platform-integrations")).toContainText(siName);

    const siList = await asUser(token, "get", "service-integrations", { params: { project_id: projectId } });
    expect(siList.ok).toBeTruthy();
    const si = siList.body.items.find((x) => x.name === siName);
    expect(si, "UI 新建后库里有一条").toBeTruthy();
    expect(si.kind, "选项「GitLab」落的是词表值 gitlab").toBe("gitlab");
    expect(si.base_url).toBe("https://gitlab.example.com/api/v4");
    expect(si.enabled).toBe(true);
    expect(si.has_token).toBe(true);
    expect(si.token_hint, "mask_key 只露末 4 位").toBe("****9f2d");
    await expect(page.getByTestId("si-toggle-" + si.id)).toBeChecked();
    // 明文令牌在页面上任何一处都不许出现（「不回显」是这族最容易被顺手改坏的一条）。
    await expect(page.locator("body")).not.toContainText("sekrit-token-9f2d");

    // 启用开关是写路径不是本地 state：UI 拨一下，回执跟着翻。
    await waitForWrite(page, "POST", ends("/status"), () => page.getByTestId("si-toggle-" + si.id).click());
    const siList2 = await asUser(token, "get", "service-integrations", { params: { project_id: projectId } });
    expect(siList2.body.items.find((x) => x.id === si.id).enabled).toBe(false);

    // ── ④ 资源池：容量是登记值，且按登记值原样回读 ────────────────────────────
    await page.goto(APP + "/#/resource-pools");
    await expect(page.getByTestId("page-resource-pools")).toBeVisible();
    await expect(page.getByText("还没有资源池")).toBeVisible();
    const poolName = uniq("池");
    await page.getByTestId("pool-new").click();
    await page.getByTestId("pool-name").fill(poolName);
    await page.getByTestId("pool-kind").click();
    await pickOption(page, "UI");
    await page.getByTestId("pool-capacity").fill("8");
    await waitForWrite(page, "POST", ends("/resource-pools"), () => page.getByTestId("pool-save").click());
    const poolList = await asUser(token, "get", "resource-pools", { params: { project_id: projectId } });
    const pool = poolList.body.items.find((x) => x.name === poolName);
    expect(pool.kind, "选项「UI」落的是词表值 ui").toBe("ui");
    expect(pool.capacity, "容量原样存，不被 schema 的默认 1 吃掉").toBe(8);
    expect(pool.enabled).toBe(true);
    await expect(page.getByTestId("platform-pools")).toContainText(poolName);
    await expect(page.getByText("容量是登记值")).toBeVisible();

    // ── ⑤ 插件：启用是开关，装载恒「未装载」，说明句出自后端 meta ──────────────
    await page.goto(APP + "/#/plugins");
    await expect(page.getByTestId("page-plugins")).toBeVisible();
    await expect(page.getByText("还没有插件")).toBeVisible();
    const plName = uniq("插件");
    await page.getByTestId("plugin-new").click();
    await page.getByTestId("plugin-name").fill(plName);
    await waitForWrite(page, "POST", ends("/plugins"), () => page.getByTestId("plugin-save").click());
    const plList = await asUser(token, "get", "plugins", { params: { project_id: projectId } });
    const pl = plList.body.items.find((x) => x.name === plName);
    expect(pl.enabled, "默认启用").toBe(true);
    expect(pl.loadable, "本版本无装载点：后端 loadable 恒 false").toBe(false);
    expect(pl.kind).toBe("protocol");
    expect(pl.version).toBe("1.0.0");
    // 开关亮着 + 装载写着「未装载」同时成立，才是这页的诚实：启用≠已装载。
    await expect(page.getByTestId("plugin-toggle-" + pl.id)).toBeChecked();
    await expect(page.getByTestId("plugin-unloaded")).toBeVisible();
    const plMeta = await asUser(token, "get", "plugins/meta", { params: { project_id: projectId } });
    expect(plMeta.body.note, "卡上那句说明的出处是后端 meta，前端只转述").toBe(
      "插件清单只做登记：当前版本没有动态装载点，协议与断言仍走内置实现。");
    await expect(page.getByText("插件清单只做登记")).toBeVisible();
  });
});
