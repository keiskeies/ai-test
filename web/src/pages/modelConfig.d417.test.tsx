// D417：模型配置页两处空态自带主行动。
// ① ProviderEditor 的模型目录空态（:399）：旧句「还没有X模型：加一行，或用『获取可用
//    模型』从网关拉」是拿一句话指着正下方常驻的 provider-add-model——现在空态直接挂
//    同一个处理器的按钮（provider-add-model-empty），点它真加出一行 model-row；
// ② PresetPicker 的筛空（:478）：旧句「用『OpenAI 兼容（自定义）』自己填」指着被搜索
//    词筛出清单的那个钮——primary 就是它本尊（preset-pick-custom → onPick("custom")），
//    点它等价于点预设卡：新建草稿卡挂出来，名字是预设名。
// 页面门是 sysadmin + model:cfg:read，useAuth 直接 setState 进白名单。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConfigProvider } from "antd";
import { MemoryRouter } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import ModelConfigPage from "./modelConfig";
import { useAuth } from "../auth/store";

const calls: { url: string; method: string }[] = [];

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status,
    json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url, method });
    if (url.includes("/model-providers") && method === "GET") return resp(200, []);
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: true, status: "active" },
    project: { id: "p1", name: "履约", description: null, status: "normal",
      my_role: "PROJECT_ADMIN", my_perms: ["*"] },
    ready: true,
  });
});
afterEach(cleanup);

function renderPage(): void {
  render(<MemoryRouter><ConfigProvider theme={{ token: { motion: false } }}>
    <ModelConfigPage />
  </ConfigProvider></MemoryRouter>);
}

describe("空态自带主行动（D417）", () => {
  it("预设有空目录：主行动加一行模型；指路句退役", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("provider-add")).toBeTruthy());
    fireEvent.click(screen.getByTestId("provider-add"));
    // 「azure」筛出的预设 models 是空的 → 新建草稿一展开就是空目录
    fireEvent.change(screen.getByPlaceholderText(/搜厂商名/), { target: { value: "azure" } });
    fireEvent.click(await screen.findByTestId("preset-azure"));
    const empty = await screen.findByText("还没有对话模型",
      { selector: ".ant-empty-description, .tp-empty-title" });
    expect(empty.textContent).toBe("还没有对话模型");
    // 旧的指路句（冒号后那段）不许残留在 DOM 里
    expect(document.body.textContent).not.toContain("加一行，或用");
    expect(document.body.textContent).not.toContain("从网关拉");
    expect(screen.queryAllByTestId("model-row")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("provider-add-model-empty"));
    await waitFor(() => expect(screen.queryAllByTestId("model-row")).toHaveLength(1));
    // 加了行，空态退场
    expect(screen.queryByText("还没有对话模型",
      { selector: ".ant-empty-description, .tp-empty-title" })).toBeNull();
  });

  it("PresetPicker 筛空：primary 就是 custom 预设本尊，点开等价于点它的预设卡", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("provider-add")).toBeTruthy());
    fireEvent.click(screen.getByTestId("provider-add"));
    fireEvent.change(screen.getByPlaceholderText(/搜厂商名/), { target: { value: "不存在的厂商" } });
    const empty = await screen.findByText("没有匹配的厂商",
      { selector: ".ant-empty-description, .tp-empty-title" });
    expect(empty.textContent).toBe("没有匹配的厂商");
    expect(document.body.textContent).not.toContain("自己填");
    fireEvent.click(screen.getByTestId("preset-pick-custom"));
    // 与点 preset-custom 同一处理链：新建草稿卡挂出，名字取 custom 预设名
    await screen.findByTestId("provider-editor");
    expect(await screen.findByTestId("provider-card-new")).toBeTruthy();
    expect(screen.getByTestId("provider-card-new").textContent).toContain("OpenAI 兼容（自定义）");
  });
});
