// 未读数 store 的三条语义（D329）：拉取失败保留旧值、失败不许吵出 toast、负数不落进状态。
//
// 为什么在 store 里测而不是让铃铛/消息中心页顺带覆盖：refresh 是**跨页面共用**的那一个函数
// （铃铛在顶栏、消息中心在 /messages），在页面里各测一遍等于把同一句话抄两处。
//
// 为什么失败要从 global.fetch 打进来而不是 mock notifyInboxApi.unreadCount：
// 「失败不弹 toast」这句话的兑现者是 `api/notifyInbox.ts` 的 `{ silent: true }` 加
// `client.ts` 的错误分支。把 unreadCount 整个换掉，那条链路根本没过——**断言必绿而什么都没判**。
// 所以这里让 fetch 真的回 500，让 client 自己决定吵不吵。
import { message } from "antd";
import { act, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useInbox } from "./inboxStore";
import { notifyInboxApi } from "../api/notifyInbox";
import { setToken } from "../api/client";

function res(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

/** `/notify-inbox` 整条路回 500，其余请求回 200 空列表——「后端活着但盒子这一路坏了」。
 *  连删除一起坏是正对照要的：那条要用**非 silent** 的 remove 撞同一次失败。
 *  只让 unread-count 坏的话 remove 会拿到 200，正对照就在自己的桩上假绿（本轮实测踩过一次）。 */
function failInbox() {
  global.fetch = vi.fn(async (input: RequestInfo | URL) =>
    String(input).includes("/notify-inbox")
      ? res(500, { code: "http_500", message: "盒子读不到", details: {} })
      : res(200, { items: [] })) as unknown as typeof fetch;
}

const toastText = () =>
  Array.from(document.querySelectorAll(".ant-message")).map((n) => n.textContent).join("|");

beforeEach(() => {
  useInbox.setState({ unread: 0 });
  message.destroy(); // 上一条用例迟到的 toast 会挂在全局容器里，不清就污染「没有 toast」断言
  setToken("t");
});
afterEach(() => {
  message.destroy();
  vi.restoreAllMocks();
});

describe("未读数 store", () => {
  it("拉取成功用服务端的数覆盖（不是只增不减）", async () => {
    useInbox.setState({ unread: 9 });
    global.fetch = vi.fn(async () => res(200, { unread: 2 })) as unknown as typeof fetch;
    await useInbox.getState().refresh();
    expect(useInbox.getState().unread).toBe(2);
  });

  it("拉取 500：保留上一次的值，且一个字都不许弹（轮询每 30s 一次）", async () => {
    useInbox.setState({ unread: 6 });
    failInbox();
    await expect(useInbox.getState().refresh()).resolves.toBeUndefined();
    expect(useInbox.getState().unread).toBe(6);
    // 「没有 toast」是缺席断言，比存在断言要多等一会儿：antd 把节点挂进全局容器在下一个 tick，
    // 同步读到的空串不能区分「真的不弹」和「还没弹出来」——下一条正对照用 waitFor 才看得见，
    // 所以这一条也必须等同样的量级，否则去掉 silent 也不会红（本轮实测：同步读恒绿）。
    await act(async () => { await new Promise((r) => setTimeout(r, 100)); });
    expect(toastText()).toBe("");
  });

  it("正对照：同样失败的**非 silent** 请求确实会弹（证明上一条的判定看得见 toast）", async () => {
    // 没有这一条，上一条的 toastText()==="" 只是「探测器的探针没插电」。
    // 同一条 fetch 桩、同一个 client，只差 notifyInbox.ts 里那个 silent 位。
    failInbox();
    await expect(notifyInboxApi.remove("n1")).rejects.toThrow();
    // 必须等：antd 的 message.error 把节点挂进全局容器是在下一个 tick，
    // 同步读到的永远是空串——实测这样写会假红（「expected '' to contain」）。
    await waitFor(() => expect(toastText()).toContain("盒子读不到"));
  });

  it("setUnread 不吃负数：服务端少回一条就画 -1 的话，铃铛会挂个负角标", () => {
    useInbox.getState().setUnread(4);
    expect(useInbox.getState().unread).toBe(4);
    useInbox.getState().setUnread(-1);
    expect(useInbox.getState().unread).toBe(0);
  });
});
