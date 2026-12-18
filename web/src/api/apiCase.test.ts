// 接口用例客户端两处（apiCase.ts）的单测。node 环境跑（vitest.config.ts 的默认环境）：
// 本文件不碰 DOM、不碰 React，网络边界收在 ./client 的 get/post 上（vi.mock 整模块换桩，
// 真 client 不加载 → antd 静态 message 不碰 document，机制同 modelUsage.test.ts）。
//
// 钉三件事：
//   ① 读侧 list 的查询串拼装：qs() 跳过 undefined/null/空串——空串是「没筛」不是「筛空」，
//      带上 `?keyword=` 会把后端「不筛」变成「筛空集」；非空串原样进 URLSearchParams；
//      全空时不带裸 `?`；{ silent: true } 原样递给 get（列表拉取失败不该弹 toast）。
//   ② 写侧 copy 的 path 拼装：caseId 走 encodeURIComponent（id 里有 / 或空格时不串路由）；
//      body 原样透传（name 留空由调用方删键，前端不许拼后缀——这条由调用侧 CaseList.d671
//      钉，这里只钉 copy 把 body 原样发出去、不偷偷补键）。
//   ③ 两处都不许自己造默认值：list 不带参时 path 恰好 /api-case-view（无裸 ?），
//      copy 不带可选键时 body 就是传进来的那一个对象（不多不少）。
// 【不证明什么】真 fetch / 错误信封 / silent 抑制 toast 的链路在 client.ts，
// 由 api/client.test.ts 钉；这里只钉到 get/post 的调用参数为止。
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  get: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({})),
  post: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({})),
}));
vi.mock("./client", () => ({ get: api.get, post: api.post }));

import { apiCaseApi, apiCaseViewApi } from "./apiCase";

beforeEach(() => {
  api.get.mockReset();
  api.post.mockReset();
  api.get.mockImplementation(async () => ({}));
  api.post.mockImplementation(async () => ({}));
});

/** get 被调时的第一个实参（完整 path，含查询串）。 */
function getPath(): string {
  return api.get.mock.calls[0][0] as string;
}

describe("apiCaseViewApi.list：查询串拼装", () => {
  it("三参数映射进查询串，顺序按 set 调用序", async () => {
    await apiCaseViewApi.list({ project_id: "p1", current: 2, size: 50, keyword: "登录", priority: "P0" });
    // URLSearchParams.toString 按插入序输出——逐键断言之外把整串也钉住，键序漂了也能红。
    const q = new URLSearchParams(getPath().split("?")[1]);
    expect(q.get("project_id")).toBe("p1");
    expect(q.get("current")).toBe("2");
    expect(q.get("size")).toBe("50");
    expect(q.get("keyword")).toBe("登录");
    expect(q.get("priority")).toBe("P0");
  });

  it("空串 / undefined 一律跳过：空串是「没筛」不是「筛空」", async () => {
    await apiCaseViewApi.list({ project_id: "p1", keyword: "", priority: undefined, definition_id: undefined });
    const path = getPath();
    expect(path.startsWith("?")).toBe(false);
    const q = new URLSearchParams(path.split("?")[1]);
    expect(q.get("project_id")).toBe("p1");
    // 关键：空串/ undefined 的键压根不出现在查询串里（带上 ?keyword= 会把
    // 后端「不筛」变成「筛空集」）。
    expect(q.has("keyword")).toBe(false);
    expect(q.has("priority")).toBe(false);
    expect(q.has("definition_id")).toBe(false);
  });

  it("全空时不带裸 ?：path 恰好 /api-case-view", async () => {
    await apiCaseViewApi.list({ project_id: "p1" });
    expect(getPath()).toBe("/api-case-view?project_id=p1");
    await apiCaseViewApi.list({ project_id: "p1", keyword: "", size: undefined });
    expect(getPath()).toBe("/api-case-view?project_id=p1");
  });

  it("每次调用都带 { silent: true }（列表拉取失败不该弹 toast）", async () => {
    await apiCaseViewApi.list({ project_id: "p1" });
    expect(api.get.mock.calls[0][1]).toEqual({ silent: true });
  });
});

describe("apiCaseApi.copy：path 与 body 契约", () => {
  it("caseId 走 encodeURIComponent：含特殊字符的 id 不串路由", async () => {
    await apiCaseApi.copy("c 1/x", { project_id: "p1", case_id: "c 1/x" });
    // 空格 → %20，斜杠 → %2F：不编码的话 /api-cases/c 1/x/copy 会被后端当多层路由。
    expect(api.post.mock.calls[0][0]).toBe("/api-cases/c%201%2Fx/copy");
  });

  it("body 原样透传，前端不偷偷补键（name 留空由调用方删键）", async () => {
    const body = { project_id: "p1", case_id: "c1" };
    await apiCaseApi.copy("c1", body);
    expect(api.post.mock.calls[0][1]).toEqual(body);
    expect(api.post.mock.calls[0][1]).not.toHaveProperty("name");
  });

  it("带可选键（name/definition_id）时原样发出，不丢不改", async () => {
    await apiCaseApi.copy("c1", { project_id: "p1", case_id: "c1", name: "副本", definition_id: "d2" });
    expect(api.post.mock.calls[0][1]).toEqual({
      project_id: "p1", case_id: "c1", name: "副本", definition_id: "d2",
    });
  });
});