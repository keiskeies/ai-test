// 帮助 / API 文档入口（G34 / 计划 7.5）的钉。三件事：
//  ① API 文档条目永远在、永远可点，且指向 backend/app/main.py 实测配置的路径
//    （docs_url="/api/docs"、openapi_url="/api/v1/openapi.json"，源码读数；对运行中
//     后端的 HTTP 请求本 Agent 不许发——未实测，见交付报告）。
//  ② 相对路径、不写死协议与端口（业主口径；同源经 vite /api 代理，见 helpDocs.ts 头注）。
//  ③ 帮助文档只看系统参数 help_url：配置了才出现 data-testid="shell-help" 的链接
//    （沿用原 HelpEntry 的 anchor 规格）；没配置诚实置灰写原因，**页面上不许出现
//    任何 example.com 之类的占位 href**（业主硬规矩：不为演示造字符）。
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConfigProvider, Modal } from "antd";
import zhCN from "antd/locale/zh_CN";

beforeAll(() => {
  vi.stubGlobal("matchMedia", vi.fn().mockImplementation((query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => undefined, removeListener: () => undefined,
    addEventListener: () => undefined, removeEventListener: () => undefined,
    dispatchEvent: () => false,
  })));
});
afterAll(() => { vi.unstubAllGlobals(); });

import HelpMenu from "./HelpMenu";
import { helpDocs, helpDocsNow } from "./helpDocs";
import { useSiteUrl } from "../api/systemParams";
import { antdThemeFor } from "../ui/antdTheme";

function renderMenu() {
  return render(<ConfigProvider theme={antdThemeFor("light")} locale={zhCN}><HelpMenu /></ConfigProvider>);
}

/** Dropdown 是 click 触发；弹层挂 body 独立 root，cleanup 管不到（口径同 adbCases.test.tsx）。 */
async function openMenu() {
  fireEvent.click(screen.getByTestId("help-menu"));
  return waitFor(() => {
    const dd = document.querySelector(".ant-dropdown:not(.ant-dropdown-hidden)");
    if (!dd) throw new Error("dropdown 未弹出");
    return dd as HTMLElement;
  });
}

function resetAll(): void {
  cleanup();
  Modal.destroyAll();
  document.querySelectorAll(".ant-dropdown").forEach((n) => n.remove());
  useSiteUrl.setState({ siteUrl: "", helpUrl: "", loaded: false });
}
beforeEach(resetAll);
afterEach(resetAll);

describe("HelpMenu / helpDocs", () => {
  it("API 文档两条永远可点，href 是 main.py 配置的相对路径（无协议无端口）", async () => {
    renderMenu();
    const dd = await openMenu();
    const docs = dd.querySelector('[data-testid="help-menu-api-docs"]') as HTMLAnchorElement | null;
    expect(docs?.getAttribute("href")).toBe("/api/docs");
    expect(docs?.getAttribute("target")).toBe("_blank");
    const json = dd.querySelector('[data-testid="help-menu-openapi-json"]') as HTMLAnchorElement | null;
    expect(json?.getAttribute("href")).toBe("/api/v1/openapi.json");
    // 端口不许写死：整张真相表里不许出现 :8000 / :5173 / http://
    const flat = JSON.stringify(helpDocs(null));
    expect(flat).not.toMatch(/:8000|:5173|http:\/\//);
  });

  it("help_url 未配置：帮助项置灰并写清原因，无占位链接、无 shell-help 锚点", async () => {
    renderMenu();
    const dd = await openMenu();
    expect(dd.querySelector('[data-testid="shell-help"]')).toBeNull();
    const help = Array.from(dd.querySelectorAll(".ant-dropdown-menu-item"))
      .find((n) => n.textContent?.includes("帮助文档"))!;
    expect(help.className).toContain("ant-dropdown-menu-item-disabled");
    expect(help.textContent).toContain("管理员未配置帮助文档地址（系统参数 help_url）");
    // 整个弹层里没有任何 <a> 指向编造的站点
    expect(dd.innerHTML).not.toMatch(/example\.com|docs\.test|placeholder/i);
  });

  it("help_url 配置后：shell-help 锚点回来，href/target/rel 沿用原 HelpEntry 规格", async () => {
    useSiteUrl.setState({ siteUrl: "", helpUrl: "https://help.internal/manual", loaded: true });
    renderMenu();
    const dd = await openMenu();
    const a = dd.querySelector('[data-testid="shell-help"]') as HTMLAnchorElement | null;
    expect(a?.getAttribute("href")).toBe("https://help.internal/manual");
    expect(a?.getAttribute("target")).toBe("_blank");
    expect(a?.getAttribute("rel")).toBe("noopener noreferrer");
    // 帮助文档配了站也只认参数值，API 文档两条不受影响
    expect(dd.querySelectorAll(".ant-dropdown-menu-item").length).toBe(3);
  });

  it("helpDocsNow 跟着 store 走：prime 前后条目状态切换", () => {
    expect(helpDocsNow().find((d) => d.key === "help")?.href).toBeNull();
    useSiteUrl.setState({ siteUrl: "", helpUrl: " https://x.dev/h ", loaded: true });
    const entry = helpDocsNow().find((d) => d.key === "help");
    expect(entry?.href).toBe("https://x.dev/h"); // trim：参数带空格是常事
    expect(helpDocs(null).length).toBe(3);
  });
});
