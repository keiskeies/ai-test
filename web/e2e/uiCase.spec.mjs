// T16（§11.4.12 展开区 / §11.4.13 元素选择器）的 e2e。
// 靶页是 probe.html?mount=ui-params —— 仓库既有的 e2e-only 夹具机制（probe.html 只在
// build:e2e 出货，globalSetup.mjs 拦错构建）。夹具挂载的是**真实** ElementPicker /
// CommandParams + 真实 api client（token 走 seedProject 注入的 localStorage），
// 打的是真 /ui-elements 与 /ui-cases——不是假用例页：T17 的 uiCaseDetail 才是这两个
// 组件的产品宿主，在它落地前，组件唯一的「可点」去处就是这个 e2e-only 夹具。
import { expect, test } from "@playwright/test";
import { asUser, pickOption, seedProject } from "./helpers.mjs";

const PROBE = "http://127.0.0.1:5173/probe.html?mount=ui-params";

/** 夹具里 CommandParams 的当前命令 JSON（元素/定位器字段真值以它为准）。 */
async function cmdJson(page) {
  return JSON.parse(await page.getByTestId("probe-cmd-json").textContent());
}

test("①③④ 选元素显示名 / 就地新建直接选中并入库 / 最近使用排第一", async ({ page }) => {
  test.setTimeout(180_000);
  const { token, projectId } = await seedProject(page, "t16-picker");
  await page.goto(PROBE);
  await expect(page.getByTestId("cmdp-type")).toBeVisible();

  // ③ 就地新建：picker 底部 [+] 内联展开新建表单（不是跳走、不是弹窗页），
  //    建完直接选中（Select 显示名），并出现在元素库列表（真产品页验证）。
  await page.getByTestId("el-pick-new-toggle").click();
  await page.getByTestId("el-pick-new-name").fill("元素甲");
  await page.getByTestId("el-pick-new-locator").fill("#probe-el-a");
  await page.getByTestId("el-pick-new-ok").click();
  await expect(page.getByTestId("el-pick-select")).toContainText("元素甲");
  const created = await asUser(token, "get", "ui-elements?project_id=" + projectId);
  expect(created.status).toBe(200);
  const elA = created.body.items.find((e) => e.name === "元素甲");
  expect(elA).toBeTruthy();
  expect(elA.locator).toBe("#probe-el-a");
  await page.goto("http://127.0.0.1:5173/#/ui/elements");
  await expect(page.getByRole("row").filter({ hasText: "元素甲" })).toBeVisible();

  // 库里有第二个元素供切换（**先建再挂载**：picker 的列表在挂载时拉一次，
  // 挂载后再建会撞上加载竞态——夹具不做轮询刷新，产品页 T17 有自己的刷新入口）
  const madeB = await asUser(token, "post", "ui-elements", { data: {
    project_id: projectId, name: "元素乙", locator_type: "css", locator: "#probe-el-b",
  } });
  expect(madeB.status).toBe(201);

  // 回到夹具（重新挂载；localStorage 登录态与最近使用都在）
  await page.goto(PROBE);
  await expect(page.getByTestId("cmdp-type")).toBeVisible();

  // ① 选元素 → 行摘要显示元素**名**而不是 id
  await page.getByTestId("el-pick-select").click();
  await pickOption(page, "元素乙");
  await expect(page.getByTestId("probe-summary")).toContainText("点击 元素乙");
  let cmd = await cmdJson(page);
  expect(cmd.element_id).toBe(madeB.body.id);
  expect(cmd.inline_locator).toBeNull();

  // ④ 最近使用：甲已被就地新建用过一次；这里选乙 → 乙排第一；再点最近使用里的甲
  //    （甲的第二次使用）→ 甲顶回第一；重新打开后甲仍排第一（tp_ui_recent_elements 同步钉）
  await expect(page.getByTestId(/^el-pick-recent-/).first()).toContainText("元素乙");
  await page.getByTestId("el-pick-recent-" + elA.id).click(); // 第二次使用甲
  const chips = page.getByTestId(/^el-pick-recent-/);
  await expect(chips.first()).toContainText("元素甲");
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("tp_ui_recent_elements")));
  expect(stored[0].id).toBe(elA.id);
  expect(stored.some((r) => r.id === madeB.body.id)).toBe(true);
});

test("② 就地定位：存 inline_locator 且 element_id 为 null，后端往返一次仍是如此", async ({ page }) => {
  test.setTimeout(120_000);
  const { token, projectId } = await seedProject(page, "t16-inline");
  await page.goto(PROBE);
  await expect(page.getByTestId("cmdp-type")).toBeVisible();

  // 切「就地定位」→ 元素选择器收起，互斥给不出两个都给（切一个就清另一个）
  await page.getByTestId("cmdp-locator-mode").getByText("就地定位").click();
  await expect(page.getByTestId("el-pick-select")).toHaveCount(0);
  await page.getByTestId("cmdp-inline-type").click();
  await pickOption(page, "xpath");
  await page.getByTestId("cmdp-inline-value").fill("//div[@id='probe']");
  let cmd = await cmdJson(page);
  expect(cmd.element_id).toBeNull();
  expect(cmd.inline_locator).toEqual({ type: "xpath", value: "//div[@id='probe']" });

  // 后端往返：夹具把这条命令真的 POST 进 ui-cases 再 GET 回来
  await page.getByTestId("probe-roundtrip-save").click();
  const rt = page.getByTestId("probe-roundtrip");
  await expect(rt).not.toHaveText("—");
  const back = JSON.parse(await rt.textContent());
  expect(back.element_id).toBeNull();
  expect(back.inline_locator).toEqual({ type: "xpath", value: "//div[@id='probe']" });

  const cases = await asUser(token, "get", "ui-cases?project_id=" + projectId);
  expect(cases.status).toBe(200);
  const saved = cases.body.items[0];
  const detail = await asUser(token, "get", "ui-cases/" + saved.id + "?project_id=" + projectId);
  expect(detail.status).toBe(200);
  expect(detail.body.steps[0].element_id).toBeNull();
  expect(detail.body.steps[0].inline_locator).toEqual({ type: "xpath", value: "//div[@id='probe']" });
});

test("⑤ 未开放类型在下拉里 disabled 且写明原因，点它不会选中", async ({ page }) => {
  test.setTimeout(120_000);
  const { token, projectId } = await seedProject(page, "t16-blocked");
  await page.goto(PROBE);
  await expect(page.getByTestId("cmdp-type")).toBeVisible();

  await page.getByTestId("cmdp-type").click();
  // 24 个选项是虚拟列表：不在视口里的选项不在 DOM 里，先搜索过滤到「上传」再看它
  await page.getByTestId("cmdp-type").locator("input").type("上传");
  const dropdown = page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden)").last();
  await expect(dropdown).toBeVisible();
  const opt = dropdown.locator(".ant-select-item-option").filter({ hasText: "上传" }).first();
  await expect(opt).toHaveClass(/ant-select-item-option-disabled/);
  // 原因就写在选项里，文案对齐 validateCommands 的「要到 1C+ 批次才开放」
  await expect(opt).toContainText("要到 1C+ 批次才开放");
  await opt.click(); // 点了也不会选中
  await expect(page.getByTestId("cmdp-type")).toContainText("点击");
  await page.keyboard.press("Escape");
  expect((await cmdJson(page)).type).toBe("click");

  // 服务端防线仍在（UI 拦不住的老数据也一样被 422 拒）
  const bad = await asUser(token, "post", "ui-cases", { data: {
    project_id: projectId, name: "老数据模拟", priority: "P2",
    steps: [{ id: "u1", type: "upload", input: "a.txt" }],
  } });
  expect(bad.status).toBe(422);
  expect(JSON.stringify(bad.body)).toContain("command_not_available");
});
