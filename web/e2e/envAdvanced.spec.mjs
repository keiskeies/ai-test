// D397 环境高级配置 e2e：认证/全局断言/全局提取/数据库/TCP 五段真落库，GET 回显脱敏。
//
// 只证「UI ↔ 库 ↔ 脱敏」这三段，不证 SQL/TCP 执行（那需要真数据库/socket；
// handler 契约在 backend tests/test_sql_step.py / test_tcp_step.py，执行器在
// tests/test_sql_exec.py / test_tcp_exec.py）。密码用可识别串，断言它**不出现在** GET 响应里。
import { expect, test } from "@playwright/test";
import { asUser, pickOption, seedProject } from "./helpers.mjs";

test("环境高级配置：认证/断言/提取/数据库/TCP 保存后落库且密码只回「已设置」", async ({ page }) => {
  test.setTimeout(90_000);
  const { token, projectId } = await seedProject(page, "d395环境");
  await page.goto("/#/api");
  await expect(page.getByTestId("page-api")).toBeVisible();

  // 环境选择器收进了高级搜索浮层（4a54397：filtersCollapsible）——先展开浮层
  await page.getByTestId("lt-search").click();
  await page.getByTestId("env-manage").click();
  await page.getByTestId("env-new").click();
  await page.getByTestId("env-name").fill("高级环境");

  // 全局认证：Basic + 明文密码（保存后应只剩 password_set）
  await page.getByRole("tab", { name: /^全局认证/ }).click();
  await page.getByTestId("env-auth-type").click();
  await pickOption(page, "Basic");
  await page.getByTestId("env-auth-username").fill("reader");
  await page.getByTestId("env-auth-secret").fill("S3cret!d395");

  // 全局断言（默认 status_code 200）与全局提取
  await page.getByRole("tab", { name: /^全局断言/ }).click();
  await page.getByTestId("env-global-assert-add").click();
  await page.getByRole("tab", { name: /^全局提取/ }).click();
  await page.getByTestId("env-global-extract-add").click();
  await page.getByTestId("env-global-extract-var-0").fill("sid");
  await page.getByTestId("env-global-extract-expr-0").fill("$.sid");

  // 数据库：一条 MySQL 数据源（不连库，只验配置落库与脱敏）
  await page.getByRole("tab", { name: /^数据库配置/ }).click();
  await page.getByTestId("env-db-add").click();
  await page.getByTestId("env-db-name-0").fill("订单库");
  await page.getByTestId("env-db-host-0").fill("127.0.0.1");
  await page.getByTestId("env-db-database-0").fill("orders");
  await page.getByTestId("env-db-username-0").fill("reader");
  await page.getByTestId("env-db-password-0").fill("DbP@ss!d395");

  // TCP：复用关闭 + NODELAY 开启
  // 16 个内层 tab 挤在窄列，rc-tabs 的 nav 在 Playwright 滚动定位时把 click 的 mouseup
  // 落在滚动中的目标以外——快照里 TCP 是 focus（[active]）但面板没切过去。改用元素自身
  // click()（DOM 事件直发，不经滚动+真实鼠标），再等面板真渲染出 env-tcp-reuse。
  const tcpTab = page.getByRole("tab", { name: /^TCP 配置/ });
  await tcpTab.evaluate((el) => el.click());
  await expect(page.getByTestId("env-tcp-reuse")).toBeVisible({ timeout: 10_000 });
  await page.getByTestId("env-tcp-reuse").click();
  await page.getByTestId("env-tcp-nodelay").click();

  await page.getByTestId("env-save").click();
  await expect(page.getByTestId("env-item").filter({ hasText: "高级环境" })).toBeVisible();

  const list = await asUser(token, "get", "envs?project_id=" + projectId + "&size=200");
  expect(list.status).toBe(200);
  const env = list.body.items.find((e) => e.name === "高级环境");
  expect(env, "环境没有落库").toBeTruthy();
  const cfg = env.config;

  // token_set 由 sanitize_config 恒输出（advanced_config.py:241-242，Basic 无 token 时为 false）
  expect(cfg.auth).toEqual({ type: "basic", config: { username: "reader", password_set: true, token_set: false } });
  expect(cfg.assertions).toEqual([{ type: "status_code", expected: 200 }]);
  expect(cfg.extractors).toEqual([{ var: "sid", from: "last_response", expr: "$.sid" }]);
  expect(cfg.databases).toHaveLength(1);
  expect(cfg.databases[0]).toMatchObject({
    name: "订单库", type: "mysql", host: "127.0.0.1", database: "orders",
    username: "reader", password_set: true,
  });
  expect(cfg.tcp).toMatchObject({ re_use_connection: false, nodelay: true });
  // 明文绝不回传（服务端 sanitize_config 的唯一职责，e2e 用真 HTTP 再钉一遍）
  const raw = JSON.stringify(list.body);
  expect(raw).not.toContain("S3cret!d395");
  expect(raw).not.toContain("DbP@ss!d395");
});
