// 执行机「发现设备清单」（D416，计划 §7/§8 最后一块前端面）。
// 手法同 adbPlatform.test.tsx：fetch 全 mock、按 URL 路由（这页现在有两个端点：
// /adb-platform/status 与 /adb-devices/discover），组件测试直接渲染 DiscoverPanel。
//
// 钉的是这页最容易说谎的几格：
//  ① 两路健康度各说各的话——「这条路没探/没探通」绝不被画成「这台机器上没有设备」；
//  ② 「没探」永远不塌成「可用/不可用」（三态，同 §13 纪律 1）；
//  ③ 已登记 ≠ 可入库：registered 行给「打开」而不是再建一遍，likely_same_host 是
//     「可能是同一台的旧地址」这个弱断言，不许冒充 registered 的强断言；
//  ④ 一键入库真的把勾选项 POST 到 /adb-devices/import（importDevices 在此之前是零消费的孤儿能力），
//     且逐项回执（created/failed + error_code/原话）留在页面，不闪 toast；
//  ⑤ 超过 20 台不发给后端（后端 max_length=20 会整批 422，前端先把门讲清楚）。
import { beforeEach, describe, expect, it, vi } from "vitest";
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

import DiscoverPanel, {
  mdnsHealthText, enumHealthText, sourceText, claimText, importable,
} from "./adbDiscover";
import type { AdbDiscoveredItem, AdbDiscoverOut } from "../api/adb";

/** 一台「两路都健康、没登记、能直接入库」的发现项（本机 2026-12-06 实机形状的构造基准）。 */
function item(over: Partial<AdbDiscoveredItem> = {}): AdbDiscoveredItem {
  return {
    serial: "192.168.1.20:38751", source: "both", auth_state: "ready", raw_state: "device",
    model: "Pixel 6", transport_id: "17", hw_serial: "2A1900", host: "192.168.1.20", port: 38751,
    mdns_service: "_adb-tls-connect._tcp", suggested_transport: "wireless_mdns",
    suggested_name: "Pixel 6", registered_device_id: null, registered_recycled: false,
    likely_same_host_device_id: null, likely_same_host_serial: null,
    connectable: true, note: "", ...over,
  };
}

function out(over: Partial<AdbDiscoverOut> = {}): AdbDiscoverOut {
  return {
    items: [item()], enumeration_ok: true, enumeration_error: null,
    mdns_probed: true, mdns_ok: true, mdns_error: null,
    adb_path: "C:\\Android\\Sdk\\platform-tools\\adb.exe", hints: [], ...over,
  };
}

const urls: string[] = [];
const bodies: Record<string, unknown>[] = [];

function resp(statusCode: number, json: unknown): Response {
  return { ok: statusCode < 400, status: statusCode,
    json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

/** 按 URL 路由的 fetch：discover 与 import 各回各的，别的 URL 一律 404（漏接要看得见）。 */
function mockFetch(handler: (url: string, body?: unknown) => Response) {
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    urls.push(url);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (body !== undefined) bodies.push(body);
    return handler(url, body);
  }) as unknown as typeof global.fetch;
}

/** 默认：discover 回一份健康清单，import 回逐项全成。 */
function mockDefault(d: AdbDiscoverOut = out()) {
  mockFetch((url) => {
    if (url.includes("/adb-devices/import")) {
      return resp(200, importEcho());
    }
    if (url.includes("/adb-devices/discover")) return resp(200, d);
    return resp(404, { code: "not_found", message: "unexpected " + url });
  });
}

// import 回执按请求体里 items 的数量生成（不写死：条数本身就是被测行为）。
let importNext: { created: number; failed: number; results?: unknown[] } = { created: 0, failed: 0 };
function importEcho() {
  const n = (bodies[bodies.length - 1] as { items?: unknown[] })?.items?.length ?? 0;
  return {
    created: importNext.created || n, failed: importNext.failed,
    results: importNext.results ?? Array.from({ length: n }, (_, i) => ({
      serial: ((bodies[bodies.length - 1] as { items: { serial: string }[] }).items[i] ?? {}).serial ?? "",
      ok: true, device: null, error_code: null, error_message: null, error_details: null,
    })),
  };
}

function renderPanel(canCreate = true) {
  return render(<MemoryRouter><DiscoverPanel projectId="p1" canCreate={canCreate} /></MemoryRouter>);
}

/** 点「发现设备」并等表出现（这页不自动探测，每个用例都要先走这一步）。 */
async function open() {
  renderPanel();
  fireEvent.click(screen.getByTestId("adb-discover-run"));
  await waitFor(() => expect(screen.getByTestId("adb-discover-table")).toBeTruthy());
}

beforeEach(() => {
  cleanup();
  urls.length = 0;
  bodies.length = 0;
  importNext = { created: 0, failed: 0 };
});

// ── 纯函数 ──────────────────────────────────────────────────────────────

describe("健康度与认领的画法", () => {
  it("mDNS 三态 + 「没探」是第四个独立说法，四者互不相同", () => {
    const noProbe = mdnsHealthText({ mdns_probed: false, mdns_ok: null });
    const ok = mdnsHealthText({ mdns_probed: true, mdns_ok: true });
    const bad = mdnsHealthText({ mdns_probed: true, mdns_ok: false });
    const unknown = mdnsHealthText({ mdns_probed: true, mdns_ok: null });
    expect(noProbe).toContain("没探");
    expect(ok).toContain("可用");
    expect(bad).toContain("不可用");
    expect(unknown).toContain("未知");
    // 阳性对照式的互斥：任何两格同文 = 三态塌回两态
    const set = new Set([noProbe, ok, bad, unknown]);
    expect(set.size).toBe(4);
  });

  it("枚举路只有两态，但失败时必须带上错误原话的位置（这里只测句式）", () => {
    expect(enumHealthText({ enumeration_ok: true, enumeration_error: null })).toContain("正常");
    expect(enumHealthText({ enumeration_ok: false, enumeration_error: "adb died" })).toContain("失败");
  });

  it("source 三档各有说法，未知值原样透出不吞", () => {
    expect(sourceText("enumerated")).toBe("枚举");
    expect(sourceText("mdns")).toBe("mDNS");
    expect(sourceText("both")).toBe("两路都见");
    expect(sourceText("future_thing")).toBe("future_thing");
  });

  it("认领话术：registered 与 likely_same_host 是两句不同的话，都不许说成「没登记」", () => {
    const reg = claimText(item({ registered_device_id: "d1" }));
    const recycled = claimText(item({ registered_device_id: "d1", registered_recycled: true }));
    const likely = claimText(item({ likely_same_host_device_id: "d2", likely_same_host_serial: "OLD:5555" }));
    const fresh = claimText(item());
    expect(reg).toContain("已登记");
    expect(recycled).toContain("回收站");
    expect(likely).toContain("可能");
    expect(likely).toContain("OLD:5555");
    expect(likely).not.toContain("已登记");   // 弱断言不许借用强断言的词
    expect(fresh).toBe(null);
    expect(new Set([reg, recycled, likely, "∅"]).size).toBe(4);
  });

  it("importable：已登记或不可连都不该被勾选入库", () => {
    expect(importable(item())).toBe(true);
    expect(importable(item({ connectable: false }))).toBe(false);
    expect(importable(item({ registered_device_id: "d1" }))).toBe(false);
  });
});

// ── 组件 ────────────────────────────────────────────────────────────────

describe("发现清单", () => {
  it("不自动探测：挂载不发请求，点了才发；默认请求省略 include_mdns（客户端只在关掉时加参数）", async () => {
    mockDefault();
    renderPanel();
    await new Promise((r) => setTimeout(r, 0));
    expect(urls.filter((u) => u.includes("adb-devices")).length).toBe(0);
    fireEvent.click(screen.getByTestId("adb-discover-run"));
    await waitFor(() => expect(urls.some((u) => u.includes("/adb-devices/discover"))).toBe(true));
    expect(urls.some((u) => u.includes("project_id=p1"))).toBe(true);
    // 阳性对照是下一条的 include_mdns=false：这里钉「默认不加参数」＝后端默认 true
    expect(urls.some((u) => u.includes("include_mdns="))).toBe(false);
  });

  it("mDNS 开关关掉后请求带 include_mdns=false（省一次必失败的 8s 子进程）", async () => {
    mockDefault(out({ mdns_probed: false, mdns_ok: null }));
    renderPanel();
    fireEvent.click(screen.getByTestId("adb-discover-mdns-switch"));
    fireEvent.click(screen.getByTestId("adb-discover-run"));
    await waitFor(() => expect(urls.some((u) => u.includes("include_mdns=false"))).toBe(true));
  });

  it("两路健康分格画：枚举失败时错误原话进页面，0 行不许说成「没有设备」", async () => {
    mockDefault(out({ items: [], enumeration_ok: false, enumeration_error: "adb server 挂了", mdns_probed: false, mdns_ok: null }));
    await open();
    const health = screen.getByTestId("adb-discover-health");
    expect(health.textContent).toContain("adb server 挂了");
    expect(health.textContent).toContain("枚举");
    expect(health.textContent).toContain("没探");
    // 空态句子必须指向「路不通」而不是「没有设备」——这是本计划反复点名的假阴性
    const empty = document.body.textContent ?? "";
    expect(empty).toContain("这条路没探通");
    expect(empty).not.toContain("这台执行机没有发现到设备");
  });

  it("两路都健康且 0 台：这时才有资格说没有发现到设备", async () => {
    mockDefault(out({ items: [] }));
    await open();
    expect((document.body.textContent ?? "")).toContain("这台执行机没有发现到设备");
  });

  it("行上画认领与通路，registered 行给「打开」不给「入库」", async () => {
    mockDefault(out({ items: [
      item(),
      item({ serial: "emulator-5554", source: "enumerated", suggested_transport: "usb",
        mdns_service: null, host: null, port: null, registered_device_id: "d9" }),
    ] }));
    await open();
    const box = document.body.textContent ?? "";
    expect(box).toContain("两路都见");
    expect(box).toContain("已登记");
    // 「打开」认库里的设备 id；「入库」认 serial——两个钮各归各行，别互相冒充。
    expect(screen.getByTestId("adb-discover-open-d9").textContent).toContain("打开");
    expect(screen.queryByTestId("adb-discover-import-one-d9")).toBeNull();
    // 阳性对照（同命名空间）：可连未登记的那行确实拿到「入库」
    expect(screen.getByTestId("adb-discover-import-one-192.168.1.20:38751").textContent).toContain("入库");
  });

  // C-2：「授权态」这一列出中文。此前直出 `ready`，用户看着像「已就绪」却不知道就绪的是什么，
  // 而后端加一档时**不能**在这里补映射（同「建议通路」那列的理由，见下面那条通路腿与
  // adbTroubleshoot.contract.test.ts:219-226）—— 解法是 authLabel 走 authStateOf 归一：
  // 加档时这一列翻成「授权态未知」，既不是空白也不是假中文。
  it("授权态列出中文，表外的值降「授权态未知」而不是空白；建议通路仍直出原值", async () => {
    mockDefault(out({ items: [
      item(), // auth_state: "ready"
      item({ serial: "other-1", auth_state: "unauthorized" }),
      item({ serial: "other-2", auth_state: "brand_new_state" }), // 后端将来加的那一档
    ] }));
    await open();
    expect(screen.getByTestId("adb-discover-auth-192.168.1.20:38751").textContent).toBe("已授权");
    expect(screen.getByTestId("adb-discover-auth-other-1").textContent).toBe("未授权");
    const unknown = screen.getByTestId("adb-discover-auth-other-2");
    expect(unknown.textContent).toBe("授权态未知");
    expect((unknown.textContent ?? "").trim().length, "空白等于什么都没画").toBeGreaterThan(0);
    // 色仍走 AUTH_TAG_COLOR（C-2 只动文字，不动色）：ready 绿、unauthorized 红
    expect(screen.getByTestId("adb-discover-auth-192.168.1.20:38751").className)
      .toContain("ant-tag-green");
    expect(screen.getByTestId("adb-discover-auth-other-1").className).toContain("ant-tag-red");
    // raw_state 是 adb 原词，必须保持原样 —— 它就是留在界面上的那一份原码
    expect(screen.getByTestId("adb-discover-auth-192.168.1.20:38751").parentElement?.textContent)
      .toContain("device");
    // 反向腿：授权态那一格不再有英文原码
    expect(unknown.textContent).not.toContain("brand_new_state");
    // 建议通路那列**照旧直出**（这条门在 adbTroubleshoot.contract.test.ts，这里钉行为）
    expect(document.body.textContent ?? "").toContain("wireless_mdns");
  });

  it("不可连的行显示后端那句 note，且不给入库动作", async () => {
    mockDefault(out({ items: [item({ connectable: false, note: "在设备屏幕上点「允许 USB 调试」。" })] }));
    await open();
    expect((document.body.textContent ?? "")).toContain("在设备屏幕上点「允许 USB 调试」。");
    expect(screen.queryByTestId("adb-discover-ops-192.168.1.20:38751")).toBeNull();
  });

  // 长文本用 ellipsis 收，而不是靠 word-break 把一行撑成六行（真浏览器实测：首版全自适应
  // + word-break 时「备注」那格 1173px、行高 258px）。这条腿钉的是**收得住且不吞字**：
  // 渲染节点带 ellipsis 类，且全文仍在 DOM 里（tooltip 要的就是这一份，删字等于不可逆丢信息）。
  // 几何本身（列宽、行高、横向溢出）jsdom 量不出来，在真浏览器尺子上量：web/.tmp/d416-geom.mjs
  // 与 .tmp/d416-ellipsis.mjs（AGENTS.md §6）。
  it("长 note / 长 serial 走 ellipsis 收纳且全文仍在 DOM（截断只发生在视觉上）", async () => {
    const longNote = "设备还没批准这台电脑：在设备屏幕上点「允许 USB 调试」。".repeat(6);
    const longSerial = "emulator-5554-very-long-selector-for-overflow-probe-0123456789";
    mockDefault(out({ items: [item({ serial: longSerial, connectable: false, note: longNote })] }));
    await open();
    const body = document.body.textContent ?? "";
    expect(body).toContain(longNote);
    expect(body).toContain(longSerial);
    const ellipsed = document.querySelectorAll(".ant-table-tbody .ant-typography-ellipsis");
    // 阳性对照（同命名空间）：这一格里确实挂了 ellipsis，而不是"没截断所以也没丢字"。
    expect(ellipsed.length).toBeGreaterThan(0);
    expect([...ellipsed].some((el) => (el.textContent ?? "").includes(longSerial))).toBe(true);
  });

  it("hints 按 code 出锚点并渲染原文（复用自检页那套口径）", async () => {
    mockDefault(out({ hints: [{ code: "mdns_pairing_visible", level: "info", text: "发现 2 个配对端口服务，已排除。" }] }));
    await open();
    expect(screen.getByTestId("adb-discover-hint-mdns_pairing_visible").textContent)
      .toContain("配对端口服务");
  });

  it("请求失败：错误原话留在页面并给重试", async () => {
    mockFetch((url) => (url.includes("/discover")
      ? resp(500, { code: "internal", message: "adb 进程起不来" })
      : resp(404, {})));
    renderPanel();
    fireEvent.click(screen.getByTestId("adb-discover-run"));
    const err = await waitFor(() => screen.getByTestId("adb-discover-error"));
    expect(err.textContent).toContain("adb 进程起不来");
    expect(err.textContent).toContain("500");
  });

  describe("一键入库（把 importDevices 这个孤儿能力接上消费端）", () => {
    it("勾选 → 行首竖排 ⋮ 菜单 → POST import 带 serial/name/transport，回执逐项留在页面并复查清单", async () => {
      mockDefault(out({ items: [item(), item({ serial: "emulator-5554" })] }));
      await open();
      // 勾第一行（表格第 1 个非表头复选框）
      const boxes = Array.from(document.querySelectorAll(".ant-table-tbody input[type=checkbox]")) as HTMLInputElement[];
      expect(boxes.length).toBe(2);
      fireEvent.click(boxes[0]);
      // 批量入口 2026-12-11 收进行首竖排 ⋮ 菜单：展开后才在 DOM 里
      fireEvent.click(document.querySelector<HTMLElement>('[data-testid="batch-menu-trigger"]')!);
      await waitFor(() => expect(screen.getByTestId("adb-discover-batch-bar")).toBeTruthy());
      fireEvent.click(screen.getByTestId("adb-discover-import"));
      await waitFor(() => expect(urls.some((u) => u.includes("/adb-devices/import"))).toBe(true));
      const sent = bodies.find((b) => "items" in b) as {
        project_id: string; items: { serial: string; name: string | null; transport: string }[] };
      expect(sent.project_id).toBe("p1");
      expect(sent.items.length).toBe(1);
      expect(sent.items[0].serial).toBe("192.168.1.20:38751");
      expect(sent.items[0].name).toBe("Pixel 6");
      expect(sent.items[0].transport).toBe("wireless_mdns");
      // 回执面板 + 逐项 ok
      const res = await waitFor(() => screen.getByTestId("adb-discover-import-result"));
      expect(res.textContent).toContain("192.168.1.20:38751");
      // 入库后必须重新发现：否则「已登记」标记停在旧世界，用户会再入一次
      await waitFor(() => expect(urls.filter((u) => u.includes("/adb-devices/discover")).length).toBe(2));
    });

    it("部分成功不是失败：failed 行把 error_code 与原话逐字画出", async () => {
      importNext = {
        created: 1, failed: 1,
        results: [
          { serial: "A", ok: true, device: null, error_code: null, error_message: null, error_details: null },
          { serial: "B", ok: false, device: null, error_code: "adb_serial_conflict",
            error_message: "该 serial 已登记为「旧机器」", error_details: null },
        ],
      };
      mockDefault(out({ items: [item(), item({ serial: "emulator-5554" })] }));
      await open();
      const boxes = Array.from(document.querySelectorAll(".ant-table-tbody input[type=checkbox]")) as HTMLInputElement[];
      fireEvent.click(boxes[0]);
      fireEvent.click(boxes[1]);
      fireEvent.click(document.querySelector<HTMLElement>('[data-testid="batch-menu-trigger"]')!);
      fireEvent.click(await screen.findByTestId("adb-discover-import"));
      const res = await waitFor(() => screen.getByTestId("adb-discover-import-result"));
      expect(res.textContent).toContain("成功 1");
      expect(res.textContent).toContain("失败 1");
      expect(res.textContent).toContain("adb_serial_conflict");
      expect(res.textContent).toContain("该 serial 已登记为「旧机器」");
    });

    it("超过 20 台不发请求（后端 max_length=20 会整批 422，门在前端先讲清楚）", async () => {
      const many = Array.from({ length: 21 }, (_, i) => item({ serial: "10.0.0." + i + ":5555" }));
      mockDefault(out({ items: many }));
      await open();
      const head = document.querySelector(".ant-table-thead input[type=checkbox]") as HTMLInputElement;
      fireEvent.click(head);   // 全选本页
      fireEvent.click(document.querySelector<HTMLElement>('[data-testid="batch-menu-trigger"]')!);
      await waitFor(() => expect(screen.getByTestId("adb-discover-batch-bar")).toBeTruthy());
      // 菜单项不再是 <button>：禁用态读菜单项自己的 disabled 标记，
      // 超上限的「为什么点不了」写在表上方警示条里
      expect(screen.getByTestId("adb-discover-import").closest("li")?.className ?? "")
        .toContain("disabled");
      expect(screen.getByTestId("adb-discover-overmax").textContent).toContain("20");
    });

    it("已登记/不可连的行复选框是禁用的：勾不出必然 409 的组合", async () => {
      mockDefault(out({ items: [
        item({ registered_device_id: "d9" }),
        item({ serial: "u", connectable: false, note: "点允许。" }),
        item({ serial: "ok" }),
      ] }));
      await open();
      const boxes = Array.from(document.querySelectorAll(".ant-table-tbody input[type=checkbox]")) as HTMLInputElement[];
      expect(boxes.length).toBe(3);
      expect(boxes[0].disabled).toBe(true);
      expect(boxes[1].disabled).toBe(true);
      expect(boxes[2].disabled).toBe(false);
    });
  });

  it("没有 adb:device:create：表格照常读，但一个入库入口都不长", async () => {
    mockDefault();
    render(<MemoryRouter><DiscoverPanel projectId="p1" canCreate={false} /></MemoryRouter>);
    fireEvent.click(screen.getByTestId("adb-discover-run"));
    await waitFor(() => expect(screen.getByTestId("adb-discover-table")).toBeTruthy());
    expect(document.querySelector(".ant-table-tbody input[type=checkbox]")).toBeNull();
    expect(screen.queryByTestId("adb-discover-import")).toBeNull();
    expect(screen.queryByTestId("adb-discover-ops-192.168.1.20:38751")).toBeNull();
  });
});
