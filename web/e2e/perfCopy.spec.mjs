// D318 收尾附带：性能用例「复制」弹窗的浏览器层证据（补齐 ledger §109 记的证据缺口）。
//
// 为什么单独立一个规格，而不是说「API 测过了就够了」：
// API 面 test_ms_parity_env_perf_sysparam.py::test_perf_case_copy_deep_copies_everything_but_runs
// 已经证了深拷贝本体（它改副本请求头再回读原用例，这才是真证深拷贝——只比 dict 相等是证不出来的）。
// 但那条用例走的是 json 直调，**它测不到三件只在浏览器里存在的事**，而弹窗自己用文案承诺了它们：
// ① 预填名 `源名 - 副本` 是**前端**写的默认值（perf-copy-name 的初值来自 setCopyName），
//    后端 PerfCaseCopyIn.name 是 Optional、缺省才由后端兜底命名——两头各有一份默认值，
//    前端那份写错了 API 用例永远看不见（它不传 name）。
// ② 「副本名称必填」是纯前端拦截（submitCopy 开头 return，压根不发请求）。后端 name=None
//    照样 201，所以这条分支**只有浏览器能测**；这里用请求监听器证「真的一个 /copy 都没发」，
//    不是证「发了但被拒」。
// ③ 失败时弹窗不关、用户输入不丢（submitCopy 只在成功分支 setCopying(null)，catch 是空的）。
//    这条决定的是「409 之后用户要不要重新敲一遍名字」，属交互契约，API 面无从表达。
//
// 「副本不带历史报告」在浏览器层的证法：源用例先真跑一次（靶场 :9999，1s 时长），
// 于是源行的「最近结果」必有一枚结果 Tag、副本行必是「未运行」且没有 Tag。**两行都断言**：
// 只断言副本行「未运行」是空的——源行万一没落上 run，两边都显示未运行，断言照样绿。
// 结果 Tag 的具体词（通过/失败/错误）不断言：那由靶场当时的响应码决定，不是本规格要钉的事。
// 两侧都**只量「最近结果」那一格**：整行找 `.ant-tag` 会被左边的「状态」标签喂饱，
// 「源行必有结果 Tag」就成了永远绿（首次实跑 2026-11-26 就是这么红的——红在副本那侧
// 数到状态标签，而源那侧本来一点也测不到）。见 resultColIndex。
//
// 监听器不是死器：本文件另一个用例真的等到了一次 POST /copy——「0 未命中」有分母才叫结论。
import { expect, test } from "@playwright/test";
import { asUser, seedProject } from "./helpers.mjs";
import { APP } from "./frontLane.mjs";

const PERF_URL = "http://127.0.0.1:9999/ui/login"; // 靶场端点，1s 时长就够落一条 run

const uniq = (tag) => "复制压测" + tag + "-" + Date.now().toString(36);

/** 造一条最小可复制的性能用例（造数据走 API，UI 只验 UI）。 */
async function seedPerfCase(token, projectId, name) {
  const r = await asUser(token, "post", "performance-cases", {
    data: {
      project_id: projectId, name, method: "GET", url: PERF_URL,
      headers: [["X-Trace", "e2e"]],
      assertions: [{ type: "status_code", expected: 200 }],
      concurrency: 1, duration_seconds: 1, timeout_ms: 2000, tags: ["冒烟"],
    },
  });
  expect(r.status, "造性能用例失败：" + JSON.stringify(r.body)).toBe(201);
  return r.body;
}

async function openPage(page) {
  await page.goto(APP + "/#/performance-cases");
  await expect(page.getByTestId("perf-workbench")).toBeVisible();
}

/**
 * 「最近结果」列下标，从表头现算。不能整行找 `.ant-tag`：左边「状态」列每行都渲染一枚
 * 标签，会把「源行有结果 Tag」喂成永远绿（2026-11-26 首次实跑就是这条规格自己错了）。
 */
async function resultColIndex(page) {
  const heads = page.getByRole("columnheader");
  const n = await heads.count();
  for (let i = 0; i < n; i++) {
    if ((await heads.nth(i).innerText()).includes("最近结果")) return i;
  }
  throw new Error("表头里没有「最近结果」列：列名改了要同步改这里");
}

/** 打开某个用例的复制弹窗；返回源行 + 弹窗控件。复制收在行 ⋯ 菜单里（RowActions），先开菜单。 */
async function openCopyModal(page, name, caseId) {
  const row = page.getByRole("row").filter({ hasText: name });
  await expect(row).toBeVisible();
  await row.getByTestId("perf-row-actions-more").click();
  await page.getByTestId("perf-copy-" + caseId).click();
  await expect(page.getByTestId("perf-copy-source")).toBeVisible();
  return row;
}

test("复制弹窗：默认名由前端预填、原用例框只读、保存后列表真刷新且副本无历史报告", async ({ page }) => {
  const { token, projectId } = await seedProject(page, "e2e-perf-copy");
  const src = await seedPerfCase(token, projectId, uniq("源"));
  // 源用例真跑一次：源行必须有结果 Tag，副本行才有可对比的「有历史」基线
  const run = await asUser(token, "post", `performance-cases/${src.id}/run`, {
    data: { project_id: projectId, case_id: src.id },
  });
  expect(run.ok, "源用例执行失败：" + JSON.stringify(run.body)).toBeTruthy();
  expect(run.body.total_requests).toBeGreaterThan(0);

  await openPage(page);
  const srcRow = await openCopyModal(page, src.name, src.id);

  const copyName = uniq("副本");
  await expect(page.getByTestId("perf-copy-source")).toHaveValue(src.name);
  await expect(page.getByTestId("perf-copy-name")).toHaveValue(src.name + " - 副本");
  await page.getByTestId("perf-copy-name").fill(copyName);

  const posted = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().includes("/copy")) posted.push(r.url());
  });
  await page.getByTestId("perf-copy-save").click();
  await expect.poll(() => posted.length).toBe(1); // 恰好一次：没被点两下重复提交

  // 列表刷新出来的副本，不是前端往内存里 push 的假行：刷新后仍在
  await expect(page.getByRole("row").filter({ hasText: copyName })).toBeVisible();
  await page.getByTestId("perf-reload").click();
  const copyRow = page.getByRole("row").filter({ hasText: copyName });
  await expect(copyRow).toBeVisible();

  // 两行一起断言，且都只看「最近结果」那一格（见 resultColIndex 为何不能整行找 .ant-tag）
  const col = await resultColIndex(page);
  const srcCell = srcRow.locator("td").nth(col);
  const copyCell = copyRow.locator("td").nth(col);
  await expect(srcCell.locator(".ant-tag")).toHaveCount(1);
  await expect(srcCell).not.toContainText("未运行");
  await expect(copyCell).toContainText("未运行");
  await expect(copyCell.locator(".ant-tag")).toHaveCount(0);

  // 库里也真有一条（UI 显示绿了不算）
  const listed = await asUser(token, "get", "performance-cases", {
    params: { project_id: projectId },
  });
  const names = listed.body.items.map((c) => c.name);
  expect(names).toContain(src.name);
  expect(names).toContain(copyName);
  const copy = listed.body.items.find((c) => c.name === copyName);
  expect(copy.last_run_id).toBeNull();
  expect(copy.headers).toEqual([["X-Trace", "e2e"]]); // 副本带的是源配置，不是空壳

  // 副本没有压测报告：报告列表里查不到属于它的执行记录
  const runs = await asUser(token, "get", "performance-runs", {
    params: { project_id: projectId, case_id: copy.id },
  });
  expect(runs.body.items).toHaveLength(0);
});

test("副本重名 409：弹窗不关且名字不丢；空名走前端拦截、一个请求都不发", async ({ page }) => {
  const { token, projectId } = await seedProject(page, "e2e-perf-copy-conflict");
  const src = await seedPerfCase(token, projectId, uniq("源"));
  const taken = uniq("占用");
  // 先用 API 占掉这个名字，让 UI 那次复制必撞 409
  const occupied = await asUser(token, "post", `performance-cases/${src.id}/copy`, {
    data: { project_id: projectId, case_id: src.id, name: taken },
  });
  expect(occupied.status).toBe(201);

  await openPage(page);
  await openCopyModal(page, src.name, src.id);

  // 空名分支：清空后点保存 → 前端 warning，且**没发出任何 /copy 请求**
  const posted = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().includes("/copy")) posted.push(r.url());
  });
  await page.getByTestId("perf-copy-name").fill("   ");
  await page.getByTestId("perf-copy-save").click();
  await expect(page.getByText("副本名称必填")).toBeVisible();
  await expect(page.getByTestId("perf-copy-source")).toBeVisible();
  expect(posted).toEqual([]);

  // 撞 409：弹窗保持打开，且用户敲的名字还在（不用重敲一遍）
  const keep = taken;
  await page.getByTestId("perf-copy-name").fill(keep);
  await page.getByTestId("perf-copy-save").click();
  await expect(page.getByTestId("perf-copy-source")).toBeVisible();
  await expect(page.getByTestId("perf-copy-name")).toHaveValue(keep);
  expect(posted.length).toBe(1); // 409 这一发真发出去了（监听器非死器）

  // 改名后可复制成功（证明上一条拦的是名字冲突，不是页面坏了）
  const free = uniq("副本");
  await page.getByTestId("perf-copy-name").fill(free);
  await page.getByTestId("perf-copy-save").click();
  await expect(page.getByRole("row").filter({ hasText: free })).toBeVisible();
  await expect(page.getByTestId("perf-copy-source")).toBeHidden();
});
