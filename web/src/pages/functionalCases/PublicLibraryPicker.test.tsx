// 选库框单测（F-2）。拆出来单独跑而不是只挂在 functionalCases.test.tsx 里，是因为这三态
// （取到 / 取到但一个都不能写 / 没取到）与两种失败（409 重复、403 移交）跟页面无关，
// 挤在 65 条的列表页测试里，失败信息会先让你怀疑是抽屉没接上。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
window.scrollTo = (() => undefined) as unknown as typeof window.scrollTo;

import PublicLibraryPicker from "./PublicLibraryPicker";
import { message } from "antd";

type Lib = { id: string; name: string; item_count: number; can_write: boolean;
  project_id: string; description: string | null; visibility: string };

function lib(id: string, over: Partial<Lib> = {}): Lib {
  return { id, name: "库" + id, item_count: 3, can_write: true, project_id: "p1",
    description: null, visibility: "public", ...over };
}

const calls: { url: string; method: string; body: unknown }[] = [];
/** 候选这一路的盘面：有可写库 / 只有写不进去的库 / 一个库都没有 / 请求挂了。
 *  与列表页那个 mockBackend 同口径——「没取到」「取到但为空」必须能在桩里分开拧。 */
let mode: "writable" | "blockedOnly" | "none" | "fail" = "writable";
/** 确认加入这一路的盘面：成功 / 后端重复项护栏（409 conflict）/ 库被移交（403 forbidden）。 */
let addMode: "ok" | "conflict" | "forbidden" = "ok";

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

function mockBackend(): void {
  calls.length = 0;
  mode = "writable";
  addMode = "ok";
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    if (url.includes("/public-libraries?") && method === "GET") {
      if (mode === "fail") return resp(500, { code: "db_error", message: "库列表挂了" });
      if (mode === "none") return resp(200, { items: [], total: 0 });
      if (mode === "blockedOnly") {
        return resp(200, { items: [lib("l1", { can_write: false }), lib("l2", { can_write: false })], total: 2 });
      }
      // 混合：两条能写 + 一条不能写。不能写的那条**不许画名字**，所以断言里要能分辨它。
      return resp(200, { items: [lib("l1", { name: "回归公共库" }), lib("l2", { name: "冒烟公共库" }),
        lib("l3", { name: "别人的库", can_write: false })], total: 3 });
    }
    if (/\/public-libraries\/l1\/items$/.test(url) && method === "POST") {
      if (addMode === "conflict") {
        return resp(409, { code: "conflict", message: "该用例已在此库中", details: null });
      }
      if (addMode === "forbidden") {
        return resp(403, { code: "forbidden", message: "只有库所属项目成员可写/授权", details: null });
      }
      return resp(201, { id: "i1", library_id: "l1", case_name: "登录成功", priority: "P0",
        description: null, precondition: null, steps: [], remark: null, case_status: "prepare",
        tags: [], source_project_id: "p1", source_case_id: "c1", added_by: "u1",
        added_by_name: "张三", created_at: null });
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
}

function openPicker(onClose = vi.fn()): void {
  render(
    <MemoryRouter>
      <PublicLibraryPicker open projectId="p1" caseId="c1" caseName="登录成功" onClose={onClose} />
    </MemoryRouter>,
  );
}

/** 选一条候选。点 label 里的 input（本组件把 data-testid 挂在 label 上，
 *  点 label 在 jsdom 里不保证触发 input 的 change）。 */
function pick(id: string): void {
  const label = screen.getByTestId("plp-lib-" + id);
  fireEvent.click(label.querySelector("input") as HTMLElement);
}

async function openAndSettle(): Promise<void> {
  openPicker();
  await waitFor(() => expect(calls.some((c) => c.url.includes("/public-libraries?"))).toBe(true));
  // 等到候选区出现（或空态出现）为止——两态只会出现一个。
  await waitFor(() => expect(
    screen.queryByTestId("plp-list") ?? screen.queryByTestId("plp-empty")
    ?? screen.queryByTestId("plp-load-error")).toBeTruthy());
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  mockBackend();
});

afterEach(() => {
  message.destroy();
  document.querySelectorAll(".ant-message-notice-wrapper").forEach((n) => n.remove());
  cleanup();
});

describe("F-2 选库框", () => {
  it("成功列表：只画能写的库，不能写的只报条数不报名字", async () => {
    await openAndSettle();
    expect(screen.getByTestId("plp-lib-l1").textContent).toContain("回归公共库");
    expect(screen.getByTestId("plp-lib-l2").textContent).toContain("冒烟公共库");
    // l3 的**名字**不许出现在弹层里：能看见就是邀请一次必然 403 的点击
    expect(screen.queryByTestId("plp-lib-l3")).toBeNull();
    expect(document.body.textContent).not.toContain("别人的库");
    expect(screen.getByTestId("plp-blocked-hint").textContent).toContain("另有 1 个库你不是所属项目成员，加不进去");
    // 候选一次取全量：size 走本仓既有的「下拉取全量」口径（api/publiccase.ts:94 的 200）
    const req = calls.find((c) => c.url.includes("/public-libraries?"))!;
    expect(req.url).toContain("size=200");
    expect(req.url).toContain("current=1");
  });

  it("没选库时确认是禁用的；选完之后加入带 case_id，话术说清是快照", async () => {
    await openAndSettle();
    const ok = screen.getByTestId("plp-ok") as HTMLButtonElement;
    expect(ok.disabled).toBe(true);
    pick("l1");
    await waitFor(() => expect((screen.getByTestId("plp-ok") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("plp-ok"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST"
      && /\/public-libraries\/l1\/items$/.test(c.url))).toBe(true));
    expect(calls.find((c) => c.method === "POST")!.body)
      .toEqual({ project_id: "p1", library_id: "l1", case_id: "c1" });
    // 「快照」这句话是本动作最贵的一种误解（让人以为加了个引用），必须有。
    // 读 body 而不是 getByText：antd 的 toast 是 div 套 div，同一句话在多个祖先上
    // textContent 都命中，getByText 会先报「找到多个元素」而说不出文案有没有写。
    await waitFor(() => expect(document.body.textContent ?? "")
      .toContain("库内存的是当时的内容快照"));

  });

  it("取到但一个能写的库都没有：说清去哪儿建库，且不提加载失败", async () => {
    mode = "blockedOnly";
    await openAndSettle();
    const empty = screen.getByTestId("plp-empty");
    expect(empty.textContent).toContain("没有你能加入的公共用例库");
    // 「另有 K 个」在无可写库这条腿也要跟着出来——用户有理由知道自己看到的空是什么空
    expect(empty.textContent).toContain("另有 2 个库你不是所属项目成员，加不进去");
    expect(screen.getByTestId("plp-goto-libraries")).toBeTruthy();
    expect(screen.queryByTestId("plp-load-error")).toBeNull();
  });

  it("一个库都没有（total=0）：同一句「去哪儿建库」，不画错误也不画重试", async () => {
    mode = "none";
    await openAndSettle();
    expect(screen.getByTestId("plp-empty").textContent).toContain("没有你能加入的公共用例库");
    expect(screen.queryByTestId("plp-load-error")).toBeNull();
    expect(screen.queryByTestId("plp-retry")).toBeNull();
  });

  it("取失败：error 变体 + 重试；点重试真的重发请求", async () => {
    mode = "fail";
    openPicker();
    await waitFor(() => expect(calls.some((c) => c.url.includes("/public-libraries?"))).toBe(true));
    const err = await screen.findByTestId("plp-load-error");
    // 「error 变体」的可断言形状 = 这句话 + 把手住在这块空态**里面** + 另外两态一个字都不出现。
    // 只断言文案的话，把 variant 写成 first 而手搓一句「没取到」也能过；
    // 只断言有重试的话，「没取到」和「真没有」两张卡同框这种更糟的形状看不见。
    expect(err.textContent).toContain("公共用例库列表没取到");
    expect(err.textContent).toContain("不代表库里没有能加的库");
    const retry = screen.getByTestId("plp-retry");
    expect(err.contains(retry)).toBe(true);
    expect(screen.queryByTestId("plp-empty")).toBeNull();
    expect(screen.queryByTestId("plp-goto-libraries")).toBeNull();
    const before = calls.filter((c) => c.url.includes("/public-libraries?")).length;
    fireEvent.click(retry);
    await waitFor(() => expect(
      calls.filter((c) => c.url.includes("/public-libraries?")).length).toBeGreaterThan(before));
  });

  it("409：说「已经在这个库里了」，不报成加入失败", async () => {
    addMode = "conflict";
    await openAndSettle();
    pick("l1");
    fireEvent.click(screen.getByTestId("plp-ok"));
    await waitFor(() => expect(screen.getByTestId("plp-error").textContent)
      .toContain("这条用例已经在这个库里了"));
    expect(screen.getByTestId("plp-error").textContent).not.toContain("失败");
  });

  it("403：说清是「库改归别的项目」，与重复项是两句话", async () => {
    addMode = "forbidden";
    await openAndSettle();
    pick("l1");
    fireEvent.click(screen.getByTestId("plp-ok"));
    const box = await screen.findByTestId("plp-error");
    expect(box.textContent).toContain("这个库现在写不进去了");
    expect(box.textContent).not.toContain("已经在这个库里");
  });
});
