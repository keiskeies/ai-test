// 元素库页（T14，§11.4.11 / §11.5.4）：新建 → 引用检测删除（R106 硬拦）→ 回收/恢复 →
// 逐字输名彻底删除 → 模块彻底删除元素不陪葬；另一条只读成员「写入口一个都不渲染」。
// 造数据走 API，UI 只验 UI（helpers.mjs 约定）；⑥ 的 toast 同时钉 ModuleTree 彻底删除
// 回执修复——旧代码只认 detached_definitions/detached_scenarios，「N 个元素转为未分类」会静默丢失。
import { expect, request, test } from "@playwright/test";
import { ADMIN, BASE, asUser, pickOption, seedMember, seedProject } from "./helpers.mjs";
import { APP } from "./frontLane.mjs";

/** 管理员 token（只读成员那条需要一个旁观者往她项目里放数据）。 */
async function adminToken() {
  const ctx = await request.newContext({ baseURL: BASE + "/" });
  const r = await ctx.post("auth/login", { data: ADMIN });
  expect(r.ok()).toBeTruthy();
  const token = (await r.json()).token;
  await ctx.dispose();
  return token;
}

test("元素库：新建 → 引用拦截 → 回收恢复 → 输名彻底删除 → 模块 purge 元素不陪葬", async ({ page }) => {
  test.setTimeout(180_000);
  const { token, projectId } = await seedProject(page, "ui-elements");
  await page.goto(`${APP}/#/ui/elements`);
  await expect(page.getByTestId("page-ui-elements")).toBeVisible();
  await expect(page.getByTestId("ui-element-new")).toBeVisible();

  // ① 新建：名称 / 类型▾ / 表达式 → 行出现，定位方式是徽标，超长表达式省略 + 复制入口
  await page.getByTestId("ui-element-new").click();
  await page.getByTestId("ui-element-name").fill("登录按钮");
  await page.getByTestId("ui-element-type").click();
  await pickOption(page, "xpath");
  await page.getByTestId("ui-element-new-locator")
    .fill("#app > div.container > form.login-form > button[type=submit]:nth-child(3) > span.label");
  await page.getByTestId("ui-element-new-ok").click();
  const rowA = page.getByRole("row").filter({ hasText: "登录按钮" });
  await expect(rowA.getByTestId("ui-element-row-name")).toHaveText("登录按钮");
  await expect(rowA.getByTestId("ui-element-tag-xpath")).toBeVisible();
  await expect(rowA.getByTestId("ui-element-used-by")).toHaveText("0");
  // 表达式列＝ellipsis + copyable（uiElements.tsx:512-515）：整串只在「复制钮 + hover 省略提示」
  // 两处可达，可见文本在 e2e 固定视口（1440×900，playwright.config:22）被 CSS 截断（本轮快照
  // 实证 innerText 停在「div.container」，login-form 段不可见）。钉：复制钮在场 ＋ hover 该格
  // 的省略文本出完整串（tooltip＝ellipsis={{tooltip: v}}，与视口宽窄无关；xpath=.. 取拥有复制钮
  // 的那枚 .ant-typography，不靠可见文本匹配以免截断即假红）。
  const exprCopy = rowA.locator(".ant-typography-copy").first();
  await expect(exprCopy).toBeVisible();
  await exprCopy.locator("xpath=..").hover();
  await expect(page.locator(".ant-tooltip:not(.ant-tooltip-hidden)")).toContainText("login-form");

  // ② 被未回收用例引用 → 删除弹窗列出用例名，删不掉（后端 409，前端如实展示）
  const els = await asUser(token, "get", "ui-elements?project_id=" + projectId);
  expect(els.status).toBe(200);
  const elId = els.body.items.find((e) => e.name === "登录按钮").id;
  const uc = await asUser(token, "post", "ui-cases", { data: {
    project_id: projectId, name: "登录流程", priority: "P1",
    steps: [{ id: "s1", type: "click", element_id: elId }],
  } });
  expect(uc.status).toBe(201);
  await page.getByTestId("ui-element-reload").click();
  await expect(rowA.getByTestId("ui-element-used-by")).toHaveText("1"); // used_by 与拦截同源
  // 行操作合并（2026-12-03 规范 §3）：normal 行「回收」收进 ⋯ 菜单，先开菜单再点菜单项
  // Dropdown 关闭后 body portal 菜单 DOM 保留（隐藏态）——strict mode 下 getByTestId
  // 会撞「残留 + 当前」两枚同 testid。统一用 :visible 只看当前打开的菜单（同 settingsTabs）。
  const deleteItem = () => page.locator('[data-testid="ui-element-delete"]:visible');
  await rowA.getByTestId("ui-element-row-actions-more").click();
  await deleteItem().click();
  await page.getByTestId("ui-element-del-ok").click();
  const refs = page.getByTestId("ui-element-refs");
  await expect(refs).toBeVisible();
  await expect(refs.getByTestId("ui-element-ref-case")).toContainText("登录流程");
  await expect(refs).toContainText("先解引用再来");
  await expect(rowA).toBeVisible(); // 弹窗关掉也没删掉
  const still = await asUser(token, "get", "ui-elements/" + elId + "?project_id=" + projectId);
  expect(still.status).toBe(200);
  expect(still.body.status).toBe("normal");
  // 先点「知道了」关掉 refs Modal（Modal 默认 keyboard:true，Escape 会连弹窗一起关），
  // 再 Escape 收掉残留的行菜单（body portal Dropdown 不销毁，不关会 strict mode 撞两个
  // 同 testid「回收」菜单项）
  await page.getByTestId("ui-element-refs-ok").click();
  await page.keyboard.press("Escape");

  // ③ 回收 → 回收站视图能恢复
  await page.getByTestId("ui-element-new").click();
  await page.getByTestId("ui-element-name").fill("临时占位");
  await page.getByTestId("ui-element-new-locator").fill("#tmp-placeholder");
  await page.getByTestId("ui-element-new-ok").click();
  const rowB = page.getByRole("row").filter({ hasText: "临时占位" });
  await expect(rowB).toBeVisible();
  await rowB.getByTestId("ui-element-row-actions-more").click();
  await deleteItem().click();
  await page.getByTestId("ui-element-del-ok").click();
  await expect(rowB).toHaveCount(0);
  await page.getByTestId("module-recycled-toggle").click();
  await expect(rowB.getByTestId("ui-element-restore")).toBeVisible();
  await rowB.getByTestId("ui-element-restore").click();
  await page.getByTestId("module-recycled-toggle").click();
  // normal 行（恢复后）的「回收」收在 ⋯ 菜单里（uiElements.tsx:572-576 RowActions 菜单项）：
  // 菜单关着时 ui-element-delete 不在 DOM，先开菜单再断言可见，别拿关着的菜单当行内钮。
  await rowB.getByTestId("ui-element-row-actions-more").click();
  await expect(deleteItem()).toBeVisible();

  // ④ 彻底删除要逐字输名：差一个字符按钮是灰的
  await deleteItem().click();
  await page.getByTestId("ui-element-del-ok").click();
  await page.getByTestId("module-recycled-toggle").click();
  await rowB.getByTestId("ui-element-row-actions-more").click();
  await page.getByTestId("ui-element-purge").click();
  const ok = page.getByTestId("ui-element-purge-ok");
  await expect(ok).toBeDisabled();
  await page.getByTestId("ui-element-purge-confirm").fill("临时占位 ");
  await expect(ok).toBeDisabled(); // 尾部差一个空格都不行（服务端同样硬校验）
  await page.getByTestId("ui-element-purge-confirm").fill("临时占位");
  await expect(ok).toBeEnabled();
  await ok.click();
  await expect(rowB).toHaveCount(0);
  const rec = await asUser(token, "get", "ui-elements?project_id=" + projectId + "&recycled=true");
  expect(rec.body.items.find((e) => e.name === "临时占位")).toBeFalsy();

  // ⑥ 建子模块 → 子模块下建元素 → 回收 + 彻底删除子模块：元素仍在且归「未分类」。
  //    toast 里「1 个元素转为未分类」是 ModuleTree purge 回执读到 detached_elements 的证据。
  await page.getByTestId("module-recycled-toggle").click(); // 退出回收站
  await page.getByTestId("module-create").click();
  await page.getByTestId("module-name").fill("登录页");
  await page.getByTestId("module-name").press("Enter");
  const modNode = page.locator(".ant-tree-treenode").filter({ hasText: "登录页" }).first();
  await expect(modNode).toBeVisible();
  // 模块节点操作是行内 icon 按钮（styles.css:1765-1767，hover/focus-within 才显形，
  // 2026-12-05 改版）：先 hover 节点让按钮可点，点 aria-label「新建子模块-<名>」，
  // 不再是历史版本的「模块菜单」下拉（ModuleTree.test.tsx:313 断言旧钮已绝迹）。
  await modNode.hover();
  await modNode.getByLabel("新建子模块-登录页").click();
  await page.getByTestId("module-name").fill("表单");
  await page.getByTestId("module-name").press("Enter");
  // ⑥ 父节点此刻是「全展开」：@104 切出回收站把 ModuleTree 的 expanded 重置为 null（:79），
  // null → expandedKeys=allKeys(nodes)（:235），数据一到 表单 自动可见。先轮询等它自动出现；
  // 只有 3s 内仍缺席（万一被钉收起）才手动点一次父节点开关——幂等，避免在自动展开时把父
  // 节点折回去（旧版无条件点 switcher 就是这么把自己坑红的：全展开态点一次 = 收起 = 子消失）。
  const subNode = page.locator(".ant-tree-treenode").filter({ hasText: "表单" }).first();
  await expect(subNode).toBeVisible({ timeout: 3000 }).catch(async () => {
    await modNode.locator(".ant-tree-switcher").click();
  });
  await expect(subNode).toBeVisible();
  await subNode.locator(".ant-tree-node-content-wrapper").click();
  await page.getByTestId("ui-element-new").click();
  await page.getByTestId("ui-element-name").fill("用户名输入框");
  await page.getByTestId("ui-element-new-locator").fill("#username");
  await page.getByTestId("ui-element-new-ok").click();
  const rowC = page.getByRole("row").filter({ hasText: "用户名输入框" });
  // 选中的是叶子模块「表单」，列表就是它自己的行（按模块筛选只看该模块自己的行，
  // 与树徽标「element_count=直属…」同口径，R120——这里不是「含子树」的证明，叶子没子孙）
  await expect(rowC).toBeVisible();
  const els2 = await asUser(token, "get", "ui-elements?project_id=" + projectId);
  const rowCEl = els2.body.items.find((e) => e.name === "用户名输入框");
  expect(rowCEl.module_id).toBeTruthy(); // 归属子模块坐实

  // ⑤′ 徽标口径（R122 → D423）：往「表单」模块塞一条用例后，后端 count 从 1 变 2
  //    （元素 1 + 用例 1），而本页列表还是 1 行。旧实现让徽标读 count、再拿 Tooltip
  //    解释「用例存在时徽标会比行数大」——业主裁定「解释不等于修好」，这正是演示项目
  //    里「徽标 5 / 列表 4 行」被当场问住的那个形状。D423 改成本页徽标读 element_count：
  //    **徽标必须与本页行数一致**，多出来的那条用例不许把徽标顶到 2。
  const mods = await asUser(token, "get", "ui-modules?project_id=" + projectId);
  const formMod = (function find(ns) {
    for (const n of ns || []) { if (n.name === "表单") return n; const r = find(n.children); if (r) return r; }
    return null;
  })(mods.body.tree);
  expect(formMod).toBeTruthy();
  expect(formMod.count).toBe(1); // 先钉「只有 1 个元素」的基线
  const inForm = await asUser(token, "post", "ui-cases", { data: {
    project_id: projectId, name: "表单模块的用例", priority: "P2", module_id: formMod.id,
    steps: [{ id: "s1", type: "click", element_id: rowCEl.id }],
  } });
  expect(inForm.status).toBe(201);
  // 分母坐实：这条用例真挂进了「表单」，后端合成数确实变成 2（徽标若跟着变 2 就是缺陷复发）
  const mods2 = await asUser(token, "get", "ui-modules?project_id=" + projectId);
  const formMod2 = (function find(ns) {
    for (const n of ns || []) { if (n.name === "表单") return n; const r = find(n.children); if (r) return r; }
    return null;
  })(mods2.body.tree);
  expect(formMod2.count).toBe(2);
  expect(formMod2.element_count).toBe(1);
  expect(formMod2.case_count).toBe(1);
  await page.getByTestId("ui-element-reload").click();
  const badge = page.getByTestId("module-count-表单");
  await expect(badge).toHaveText("1"); // D423：读 element_count，不是合成数 2
  await expect(rowC).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "用户名输入框" })).toHaveCount(1);
  await badge.hover();
  const tip = page.locator(".ant-tooltip:not(.ant-tooltip-hidden)");
  await expect(tip).toContainText("未回收元素数（直属，不含子模块）");
  // 旧那句「解释」在新口径下是说谎，整页不许再出现（钉文案不钉节点）
  await expect(page.locator("body")).not.toContainText("元素 + UI 用例合计");

  // 「放入回收站」也是行内 icon（aria-label「删除-<名>」，hover 才显形，同 :124 注释），
  // 不是历史版本的菜单项
  await subNode.hover();
  await subNode.getByLabel("删除-表单").click();
  await page.getByRole("button", { name: "放入回收站" }).click(); // Modal.confirm 的确认
  await page.getByTestId("module-recycled-toggle").click();
  // 回收站视图的「彻底删除」同样在 .tp-modtree-actions 里（ModuleTree.tsx:255，display:none
  // 直到 hover），先 hover 节点再断言与点击
  const recycledNode = page.locator(".ant-tree-treenode").filter({ hasText: "表单" }).first();
  await expect(recycledNode).toBeVisible();
  await recycledNode.hover();
  await expect(page.getByTestId("module-purge-表单")).toBeVisible();
  await page.getByTestId("module-purge-表单").click();
  await page.getByTestId("module-purge-confirm").fill("表单");
  await page.getByTestId("module-purge-ok").click();
  // 回执两句都要说：这个模块回收站里彻底删掉时，1 个元素 + ⑤′ 那条用例一起转未分类。
  // 旧消息只报元素那一侧（detached_cases 被丢掉）——少说一件事的成功提示仍是说错话（R122）。
  await expect(page.locator(".ant-message")).toContainText("1 个元素转为未分类");
  await expect(page.locator(".ant-message")).toContainText("1 条 UI 用例转为未分类");
  await page.getByTestId("module-recycled-toggle").click();
  await expect(rowC).toBeVisible(); // 元素没陪葬
  const after = await asUser(token, "get", "ui-elements/" + rowCEl.id + "?project_id=" + projectId);
  expect(after.status).toBe(200);
  expect(after.body.module_id).toBeNull(); // 归「未分类」（后端语义的前端可见性）
});

test("元素库只读成员：新建 / 删除 / 回收站入口不在 DOM 里（不是 disabled）", async ({ page }) => {
  const { projectId } = await seedMember(page, "t14只读", "READONLY", "ro_el");
  // 管理员先在这个项目放一个元素：让「有数据可删但按钮不渲染」这件事真的成立
  const admin = await adminToken();
  const made = await asUser(admin, "post", "ui-elements", { data: {
    project_id: projectId, name: "只读可见元素", locator_type: "id", locator: "ro-el",
  } });
  expect(made.status).toBe(201);

  await page.goto(`${APP}/#/ui/elements`);
  await expect(page.getByTestId("page-ui-elements")).toBeVisible();
  await expect(page.getByTestId("ui-element-row-name")).toHaveText("只读可见元素");
  // settings.spec 钉的手感：写入口一个都不渲染
  await expect(page.getByTestId("ui-element-new")).toHaveCount(0);
  await expect(page.getByTestId("module-create")).toHaveCount(0);
  await expect(page.getByTestId("module-recycled-toggle")).toHaveCount(0);
  await expect(page.getByTestId("ui-element-delete")).toHaveCount(0);
});
