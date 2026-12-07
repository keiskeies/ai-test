// D397 SQL/TCP 场景步骤 e2e：从画布侧栏加步骤 → 属性面板配置 → 保存落库。
// 执行侧不在本文件（需要真数据库/socket）：SQL/TCP handler 在 backend tests/test_sql_step.py /
// test_tcp_step.py，执行器在 test_sql_exec.py / test_tcp_exec.py。
import { expect, test } from "@playwright/test";
import { asUser, pickOption, seedProject } from "./helpers.mjs";

test("SQL/TCP 步骤：数据源来自环境、字段保存进 step_graph、断言页签可用", async ({ page }) => {
  test.setTimeout(90_000);
  const { token, projectId } = await seedProject(page, "d395步骤");

  // 环境：只放公开形态的数据源（无密码），让 SQL 属性面板的候选有真来源
  const env = await asUser(token, "post", "envs", { data: {
    project_id: projectId, name: "数据环境", position: 0,
    config: { databases: [
      { id: "db_e2e", name: "订单库", type: "mysql", host: "127.0.0.1", port: 3306,
        database: "orders", username: "reader" },
    ] },
  } });
  expect(env.status, JSON.stringify(env.body)).toBe(201);

  const sc = await asUser(token, "post", "scenarios", { data: {
    project_id: projectId, name: "数据步骤场景", priority: "P2",
    env_id: env.body.id, step_graph: { version: 1, nodes: [] },
    variables: {}, fail_fast: true,
  } });
  expect(sc.status, JSON.stringify(sc.body)).toBe(201);

  await page.goto("/#/scene/" + sc.body.id);
  await expect(page.getByTestId("page-scene-editor")).toBeVisible();

  // SQL 步骤：数据源下拉出现环境里那条，选中 + 填 SQL
  await page.getByTestId("logic-add-sql_request").click();
  await expect(page.getByTestId("prop-sql-datasource")).toBeVisible();
  await page.getByTestId("prop-sql-datasource").click();
  await pickOption(page, "订单库（mysql）");
  await page.getByTestId("prop-sql-text").fill("select id from orders where id = :id");
  await page.getByTestId("prop-sql-max-rows").fill("50");

  // 断言页签：SQL 步骤与 http_direct 共用同一套断言行
  await page.getByRole("tab", { name: /^断言/ }).click();
  await page.getByTestId("prop-direct-assert-add").click();

  // TCP 步骤：地址/报文在步骤里；读取方式切 bytes 才要求 read_bytes
  await page.getByTestId("logic-add-tcp_request").click();
  // 属性面板 Tabs 是独立非受控组件（PropsPanel.tsx:1011 无 activeKey），点「断言」后切到
  // 新节点不重置页签——先切回「配置」才能看到 host（此前停在断言的 hidden 容器里）。
  await page.getByRole("tab", { name: /^配置/ }).click();
  await expect(page.getByTestId("prop-tcp-host")).toBeVisible();
  await page.getByTestId("prop-tcp-host").fill("127.0.0.1");
  await page.getByTestId("prop-tcp-port").fill("9000");
  await page.getByTestId("prop-tcp-payload").fill("PING");
  await page.getByTestId("prop-tcp-read-mode").click();
  await pickOption(page, "读取指定字节数");
  await expect(page.getByTestId("prop-tcp-read-bytes")).toBeVisible();
  await page.getByTestId("prop-tcp-read-bytes").fill("4");

  await page.getByTestId("scene-save").click();
  await expect(page.getByTestId("scene-dirty-dot")).toHaveCount(0);

  const saved = await asUser(token, "get", "scenarios/" + sc.body.id + "?project_id=" + projectId);
  expect(saved.status).toBe(200);
  const nodes = saved.body.step_graph.nodes;
  const sql = nodes.find((n) => n.kind === "sql_request");
  const tcp = nodes.find((n) => n.kind === "tcp_request");
  expect(sql, "SQL 步骤没落库").toBeTruthy();
  expect(sql.config).toMatchObject({
    data_source: "db_e2e",
    sql: "select id from orders where id = :id",
    max_rows: 50,
  });
  expect(sql.config.assertions).toHaveLength(1);
  expect(tcp, "TCP 步骤没落库").toBeTruthy();
  expect(tcp.config).toMatchObject({
    host: "127.0.0.1", port: 9000, payload: "PING", read_mode: "bytes", read_bytes: 4,
  });
});
