// e2e 共用件：造数据走 API，UI 只验 UI；AntD 下拉的 a11y 隐藏 listbox 会骗过 role=option。
import { expect, request as pwRequest } from "@playwright/test";

export const BASE = "http://127.0.0.1:8321/api/v1";
export const ADMIN = { account: "admin", password: "E2e@Pass123" };

/** 建一个专属项目并把登录态注进浏览器：每个用例自己的数据，互不污染。 */
export async function seedProject(page, label) {
  const ctx = await pwRequest.newContext({ baseURL: BASE + "/" });
  const lr = await ctx.post("auth/login", { data: ADMIN });
  expect(lr.ok()).toBeTruthy();
  const token = (await lr.json()).token;
  const pr = await ctx.post("projects", {
    data: { name: label + "-" + Date.now().toString(36) },
    headers: { Authorization: "Bearer " + token },
  });
  expect(pr.ok()).toBeTruthy();
  const project = await pr.json();
  await ctx.dispose();
  await page.addInitScript(([t, pj]) => {
    localStorage.setItem("tp_token", t);
    localStorage.setItem("tp_project", JSON.stringify(pj));
  }, [token, project]);
  return { token, projectId: project.id, project };
}

/** 带身份直连后端核对事实（UI 显示绿了不算，库里得真有一条）。 */
export async function asUser(token, method, path, opts = {}) {
  if (!["get", "post", "patch", "delete", "put"].includes(method)) throw new Error("unsupported method: " + method);
  const ctx = await pwRequest.newContext({
    baseURL: BASE + "/", extraHTTPHeaders: { Authorization: "Bearer " + token },
  });
  // newContext() 返回的就是请求上下文本身，没有再下一层的 .request
  const r = await ctx[method](path, opts);
  const body = await r.json().catch(() => null);
  await ctx.dispose();
  return { status: r.status(), ok: r.ok(), body };
}

/**
 * 选 AntD Select 的项：只点浮层里真正可见的那一项。
 * rc-select 在输入框内部还藏了一份 role=listbox 的无障碍副本，
 * getByRole("option") 会先命中那份隐藏节点并一直等可见。
 */
export async function pickOption(page, name) {
  const dropdown = page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden)");
  await expect(dropdown).toBeVisible();
  await dropdown.locator(".ant-select-item-option").filter({ hasText: name }).first().click();
}
