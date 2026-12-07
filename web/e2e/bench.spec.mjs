// T15 试验台：发消息 → 事件卡按序 → 工具卡展开 → USAGE → 终态；ASK 挂起可中断。
// 2026-12-04：Pilot 改成全局悬浮窗，本文件的 `page.goto("/#/bench")` 换成点悬浮球开窗
// （openPilot）——窗口未开时是 display:none，DOM 一直在但 Playwright 看不见，必须先点开。
import { test, expect } from "@playwright/test";
import { openPilot } from "./helpers.mjs";

const uniq = Date.now().toString(36);

test("Pilot 试验台: fake 模型全流程事件流", async ({ page }) => {
  await page.goto("/#/login");
  await page.getByTestId("login-account").fill("admin");
  await page.getByTestId("login-password").fill("E2e@Pass123");
  await page.getByTestId("login-submit").click();
  await expect(page.getByTestId("workbench")).toBeVisible();

  // 先建一个项目并置为当前（会话需要 project_id）
  await page.getByTestId("project-create").click();
  await page.getByTestId("project-name").fill("bench项目-" + uniq);
  await page.getByTestId("project-name").press("Enter");
  await expect(page.getByTestId("project-list").getByText("bench项目-" + uniq, { exact: true })).toBeVisible();

  await openPilot(page);
  await expect(page.getByTestId("bench")).toBeVisible();
  // 未武装：整块是「选择项目并点开始新会话」引导（项目说明在武装后才会出现）
  await expect(page.getByTestId("bench")).toContainText("开始新会话");
  await page.getByTestId("bench-start").click();

  // 项目跟随顶栏（工作台「新建项目」已把新项目置为当前）：武装后窗口里不再有第二个项目下拉，
  // 底部那句「会话进行中——项目已锁定」点名项目来源。
  await expect(page.getByTestId("bench-project-hint")).toContainText("项目已锁定");
  await expect(page.getByTestId("bench-start")).toBeEnabled();

  // 会话就绪：三个选择器 + 输入区出现
  await expect(page.getByTestId("bench-mode-select")).toBeVisible();
  await expect(page.getByTestId("bench-thinking-select")).toBeVisible();
  await expect(page.getByTestId("bench-model-select")).toBeVisible();
  await expect(page.getByTestId("bench-input")).toBeVisible();

  // 发送
  await page.getByTestId("bench-input").fill("帮我建一个查询订单接口");
  await page.getByTestId("bench-send").click();

  // 事件卡按序出现：USER → 工具行（step 模式：一次工具 = 一行 tpw-step，不再分
  // TOOL_CALL/TOOL_RESULT 两行）。step 行上没有「调用工具」强文案（那是 card 变体
  // EventCard.tsx:281 的读法）；工具名在行内 .tpw-step-name —— 思考/USER/总结行都不含
  // 工具名，所以用工具名正则才是唯一判据。
  const cards = page.getByTestId("event-card");
  await expect(cards.filter({ hasText: "帮我建一个查询订单接口" }).first()).toBeVisible();
  const toolBlock = page.getByTestId("event-card").filter({ hasText: /env_list|api_definition_create/ }).first();
  await expect(toolBlock).toBeVisible({ timeout: 15_000 });
  // 行上状态段 .tpw-step-state 承担成败口径（与 card 变体同一组词：成功/失败）
  await expect(toolBlock).toContainText(/成功|失败/);

  // 返回结果可展开 JSON（默认折叠，折叠头只写「参数」「返回结果」，不再写事件名）
  await expect(toolBlock).toContainText(/env_list|api_definition_create/);
  await toolBlock.getByTestId("tool-expand").last().click();
  // 展开后同一卡片渲染 参数 + 返回 两个 CodeBlock（EventCard.tsx:111-115）
  await expect(toolBlock.getByTestId("tool-json")).toHaveCount(2);
  await expect(toolBlock.getByTestId("tool-json").first()).toBeVisible();

  // USAGE 状态条 + 终态（RUN_END → 回到空闲、中断按钮消失）
  await expect(page.getByTestId("usage-bar").first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("bench-status")).toHaveText("空闲", { timeout: 15_000 });
  await expect(page.getByTestId("bench-interrupt")).toHaveCount(0);
});

test("ASK 模式写工具 → 审批卡挂起 → 中断恢复空闲", async ({ page }) => {
  await page.goto("/#/login");
  await page.getByTestId("login-account").fill("admin");
  await page.getByTestId("login-password").fill("E2e@Pass123");
  await page.getByTestId("login-submit").click();
  await expect(page.getByTestId("workbench")).toBeVisible();
  await page.getByTestId("project-create").click();
  await page.getByTestId("project-name").fill("benchASK-" + uniq);
  await page.getByTestId("project-name").press("Enter");
  await expect(page.getByTestId("project-list").getByText("benchASK-" + uniq, { exact: true })).toBeVisible();
  await openPilot(page);
  await expect(page.getByTestId("bench-start")).toBeEnabled();
  await page.getByTestId("bench-start").click();
  // 切 ASK（默认已是 ASK 也无妨）
  await page.getByTestId("bench-mode-select").click();
  await page.getByText("询问（ASK）", { exact: true }).click();
  await page.getByTestId("bench-input").fill("用写工具创建一个接口");
  await page.getByTestId("bench-send").click();
  // fake://basic_two_tools 第二个工具是写类 → ASK 挂起出审批卡
  await expect(page.getByTestId("approval-card").first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("bench-status")).toHaveText("等待审批", { timeout: 15_000 });
  // 中断 → 回到空闲
  await page.getByTestId("bench-interrupt").click();
  await expect(page.getByTestId("bench-status")).toHaveText("空闲", { timeout: 15_000 });
});
