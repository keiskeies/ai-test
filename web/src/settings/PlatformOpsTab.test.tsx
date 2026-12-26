// 平台运维（D203）组件测试。
// 钉：① 三块列表渲染（令牌只回末 4 位、插件恒「未装载」）；② 新建集成的 POST body；
// ③ 资源池容量入 body；④ 插件 config 非 JSON 时前端拦下（不发请求）；
// ⑤ READONLY（*:read）看不到任何写钮；⑥ 启停走 /status 并把新值带进 body。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import { IntegrationsSection, PluginsSection, PoolsSection, SystemPoolsSection, SystemPluginsSection } from "./PlatformOpsTab";

// 2026-12-02：三块各自独立成页，聚合组件已删除；测试仍按「三块同屏」钉接口契约，
// 这里在测试内组合，不把聚合器加回生产代码。
function PlatformOpsAll({ projectId, perms }: { projectId: string; perms: string[] }) {
  return (
    <>
      <IntegrationsSection projectId={projectId} perms={perms} />
      <PoolsSection projectId={projectId} perms={perms} />
      <PluginsSection projectId={projectId} perms={perms} />
    </>
  );
}

const calls: { url: string; method: string; body: unknown }[] = [];

const INT = {
  id: "i1", project_id: "p1", kind: "github", name: "主仓库",
  base_url: "https://api.github.com", has_token: true, token_hint: "****abcd",
  description: null, enabled: true, created_by: "u1", created_at: null, updated_at: null,
};
const POOL = {
  id: "p1pool", project_id: "p1", name: "本地池", kind: "local", description: null,
  capacity: 4, enabled: true, created_by: "u1", created_at: null, updated_at: null,
};
const PLUG = {
  id: "pl1", project_id: "p1", name: "kafka", kind: "protocol", version: "1.0.0",
  description: null, config: '{"brokers":[]}', enabled: true, loadable: false,
  created_by: "u1", created_at: null, updated_at: null,
};
const SYS_POOL = {
  id: "sp1", project_id: null, name: "系统池", kind: "api", description: null,
  capacity: 6, enabled: true, created_by: "u1", created_at: null, updated_at: null,
};
const SYS_PLUG = {
  id: "spl1", project_id: null, name: "sys-kafka", kind: "protocol", version: "1.0.0",
  description: null, config: '{"a":1}', enabled: true, loadable: false,
  created_by: "u1", created_at: null, updated_at: null,
};

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

beforeEach(() => {
  calls.length = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    // 0138 系统级（必须先于项目级判，因路径同样含 /resource-pools /plugins）
    if (url.endsWith("/service-integrations/i1/test") && method === "POST") {
      return resp(200, { ok: true, message: "服务可达（HEAD HTTP 200）", http_status: 200, authenticated: true });
    }
    if (url.includes("/system/resource-pools") && method === "GET") return resp(200, { items: [SYS_POOL] });
    if (url.endsWith("/system/resource-pools") && method === "POST") {
      return resp(201, { ...SYS_POOL, id: "sp9", ...body });
    }
    if (url.includes("/system/resource-pools/") && method === "PATCH") {
      return resp(200, { ...SYS_POOL, ...body });
    }
    if (url.includes("/system/resource-pools/") && url.endsWith("/status")) {
      return resp(200, { ...SYS_POOL, enabled: body.enabled });
    }
    if (url.includes("/system/resource-pools/") && url.endsWith("/delete")) {
      return resp(200, { ok: true });
    }
    if (url.endsWith("/system/plugins/meta")) {
      return resp(200, { kinds: ["protocol", "assertion"], note: "插件清单只做登记：没有动态装载点。" });
    }
    if (url.includes("/system/plugins") && method === "GET") return resp(200, { items: [SYS_PLUG] });
    if (url.endsWith("/system/plugins") && method === "POST") {
      return resp(201, { ...SYS_PLUG, id: "spl9", ...body });
    }
    if (url.includes("/system/plugins/") && method === "PATCH") {
      return resp(200, { ...SYS_PLUG, ...body });
    }
    if (url.includes("/system/plugins/") && url.endsWith("/status")) {
      return resp(200, { ...SYS_PLUG, enabled: body.enabled });
    }
    if (url.includes("/system/plugins/") && url.endsWith("/delete")) {
      return resp(200, { ok: true });
    }
    if (url.includes("/service-integrations/meta")) return resp(200, { kinds: ["github", "gitlab", "gitee"] });
    if (url.includes("/service-integrations?") && method === "GET") return resp(200, { items: [INT] });
    if (url.endsWith("/service-integrations") && method === "POST") {
      return resp(201, { ...INT, id: "i9", ...body, has_token: Boolean(body.token), token_hint: "****wxyz" });
    }
    if (url.includes("/status") && method === "POST") return resp(200, { ...INT, enabled: body.enabled });
    if (url.includes("/resource-pools?") && method === "GET") return resp(200, { items: [POOL] });
    if (url.endsWith("/resource-pools") && method === "POST") {
      return resp(201, { ...POOL, id: "p9", ...body });
    }
    if (url.includes("/plugins/meta")) {
      return resp(200, { kinds: ["protocol", "assertion"], note: "插件清单只做登记：没有动态装载点。" });
    }
    if (url.includes("/plugins?") && method === "GET") return resp(200, { items: [PLUG] });
    if (url.endsWith("/plugins") && method === "POST") return resp(201, { ...PLUG, id: "pl9", ...body });
    // 三块登记面的删除都是 POST .../delete（行操作收进 ⋯ 之后照样得发出去）
    if (url.endsWith("/delete") && method === "POST") return resp(200, { ok: true });
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
});

afterEach(cleanup);

const FULL = ["*"];

/** 行操作合并成「编辑 + ⋯」（2026-12-03 §3）：菜单项不展开就不在 DOM 里，先点 ⋯。 */
async function openRowMenu(prefix: string): Promise<void> {
  fireEvent.click(screen.getByTestId(prefix + "-row-actions-more"));
  await waitFor(() => expect(screen.getByTestId(prefix + "-del")).toBeTruthy());
}

describe("平台运维", () => {
  it("三块列表渲染：令牌只回末 4 位、插件恒「未装载」、资源池容量可见", async () => {
    render(<PlatformOpsAll projectId="p1" perms={FULL} />);
    await waitFor(() => expect(screen.getByText("主仓库")).toBeTruthy());
    expect(screen.getByText("****abcd")).toBeTruthy();
    expect(screen.getAllByText("本地池").length).toBeGreaterThan(0);
    expect(screen.getByText("4")).toBeTruthy();
    await waitFor(() => expect(screen.getByText("kafka")).toBeTruthy());
    expect(screen.getByTestId("plugin-unloaded").textContent).toBe("未装载");
    expect(screen.getByText(/没有动态装载点/)).toBeTruthy();
  });

  it("新建集成：POST body 逐字段（含 token）", async () => {
    render(<PlatformOpsAll projectId="p1" perms={FULL} />);
    await waitFor(() => expect(screen.getByText("主仓库")).toBeTruthy());
    fireEvent.click(screen.getByTestId("si-new"));
    fireEvent.change(screen.getByTestId("si-name"), { target: { value: "备份仓库" } });
    fireEvent.change(screen.getByTestId("si-url"), { target: { value: "https://gitlab.com" } });
    fireEvent.change(screen.getByTestId("si-token"), { target: { value: "glpat-wxyz" } });
    fireEvent.click(screen.getByTestId("si-save"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && x.url.endsWith("/service-integrations"));
      expect(c).toBeTruthy();
      expect(c!.body).toMatchObject({
        project_id: "p1", kind: "github", name: "备份仓库",
        base_url: "https://gitlab.com", token: "glpat-wxyz", enabled: true,
      });
    });
  });

  it("新建资源池：容量进 body", async () => {
    render(<PlatformOpsAll projectId="p1" perms={FULL} />);
    await waitFor(() => expect(screen.getByText("本地池")).toBeTruthy());
    fireEvent.click(screen.getByTestId("pool-new"));
    fireEvent.change(screen.getByTestId("pool-name"), { target: { value: "UI 池" } });
    fireEvent.click(screen.getByTestId("pool-save"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && x.url.endsWith("/resource-pools"));
      expect(c).toBeTruthy();
      expect(c!.body).toMatchObject({ project_id: "p1", name: "UI 池", kind: "local", capacity: 1 });
    });
  });

  it("插件 config 非 JSON：前端拦下且不发 POST", async () => {
    render(<PlatformOpsAll projectId="p1" perms={FULL} />);
    await waitFor(() => expect(screen.getByText("kafka")).toBeTruthy());
    fireEvent.click(screen.getByTestId("plugin-new"));
    fireEvent.change(screen.getByTestId("plugin-name"), { target: { value: "坏插件" } });
    fireEvent.change(screen.getByTestId("plugin-config"), { target: { value: "{not json" } });
    fireEvent.click(screen.getByTestId("plugin-save"));
    await waitFor(() => expect(screen.getByText("配置必须是合法 JSON")).toBeTruthy());
    expect(calls.some((x) => x.method === "POST" && x.url.endsWith("/plugins"))).toBe(false);
  });

  it("启停：POST /status 带 enabled=false", async () => {
    render(<PlatformOpsAll projectId="p1" perms={FULL} />);
    const sw = await screen.findByTestId("si-toggle-i1");
    fireEvent.click(sw);
    await waitFor(() => {
      const c = calls.find((x) => x.url.endsWith("/service-integrations/i1/status"));
      expect(c?.body).toMatchObject({ project_id: "p1", integration_id: "i1", enabled: false });
    });
  });

  it("行操作：删除收在 ⋯ 里，三块各自打到自己那条 /delete", async () => {
    render(<PlatformOpsAll projectId="p1" perms={FULL} />);
    await waitFor(() => expect(screen.getByText("主仓库")).toBeTruthy());
    // 菜单没展开之前删除根本不在 DOM 里——危险项不再常驻行内，这条就是迁移本身
    expect(screen.queryByTestId("si-del")).toBeNull();
    for (const [prefix, url] of [
      ["si", "/service-integrations/i1/delete"],
      ["pool", "/resource-pools/p1pool/delete"],
      ["plugin", "/plugins/pl1/delete"],
    ] as const) {
      await openRowMenu(prefix);
      fireEvent.click(screen.getByTestId(prefix + "-del"));
      await waitFor(() => expect(
        calls.some((x) => x.method === "POST" && x.url.endsWith(url))).toBe(true));
    }
  });

  it("行操作：编辑仍是主操作，一步直达编辑弹窗并回显原行", async () => {
    render(<PlatformOpsAll projectId="p1" perms={FULL} />);
    await waitFor(() => expect(screen.getByText("主仓库")).toBeTruthy());
    fireEvent.click(screen.getByTestId("si-edit"));
    await waitFor(() => expect(screen.getByTestId("si-name")).toBeTruthy());
    expect((screen.getByTestId("si-name") as HTMLInputElement).value).toBe("主仓库");
    expect(screen.getByText("编辑服务集成")).toBeTruthy();
  });

  it("READONLY（*:read）：三块列表都在，但没有任何写钮", async () => {
    render(<PlatformOpsAll projectId="p1" perms={["*:read"]} />);
    await waitFor(() => expect(screen.getByText("主仓库")).toBeTruthy());
    expect(screen.getByText("kafka")).toBeTruthy();
    expect(screen.queryByTestId("si-new")).toBeNull();
    expect(screen.queryByTestId("pool-new")).toBeNull();
    expect(screen.queryByTestId("plugin-new")).toBeNull();
    expect(screen.queryByText("编辑")).toBeNull();
    expect(screen.queryByText("删除")).toBeNull();
    // 整列都有门禁：只读角色连 ⋯ 都不该出现——点开是个空菜单，等于骗人有一个动作。
    expect(screen.queryByTestId("si-row-actions")).toBeNull();
    expect(screen.queryByTestId("pool-row-actions")).toBeNull();
    expect(screen.queryByTestId("plugin-row-actions")).toBeNull();
    expect((screen.getByTestId("si-toggle-i1") as HTMLButtonElement).disabled).toBe(true);
  });

  // ── 0138：连通性测试（手动触发，结果上屏） ──
  it("连通性测试：行菜单点「测试连接」→ POST /test（body 逐字）并把结果上屏", async () => {
    render(<PlatformOpsAll projectId="p1" perms={FULL} />);
    await waitFor(() => expect(screen.getByText("主仓库")).toBeTruthy());
    expect(screen.queryByTestId("si-test")).toBeNull();
    await openRowMenu("si");
    fireEvent.click(screen.getByTestId("si-test"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && x.url.endsWith("/service-integrations/i1/test"));
      expect(c).toBeTruthy();
      expect(c!.body).toMatchObject({ project_id: "p1", integration_id: "i1" });
    });
    const result = await screen.findByTestId("si-test-result");
    expect(result.textContent).toContain("服务可达（HEAD HTTP 200）");
    expect(result.textContent).toContain("主仓库");
  });

  it("READONLY 行菜单不存在：不会渲染「测试连接」假入口", async () => {
    render(<PlatformOpsAll projectId="p1" perms={["*:read"]} />);
    await waitFor(() => expect(screen.getByText("主仓库")).toBeTruthy());
    expect(screen.queryByTestId("si-row-actions")).toBeNull();
    expect(screen.queryByTestId("si-test")).toBeNull();
  });
});

describe("0138 系统级资源池 / 插件", () => {
  it("系统级资源池：独立列表 + 新建 body 不含 project_id + 启停/删除走 /system/*", async () => {
    render(<SystemPoolsSection perms={FULL} />);
    await waitFor(() => expect(screen.getByText("系统池")).toBeTruthy());
    expect(calls.some((c) => c.method === "GET" && c.url.includes("/system/resource-pools"))).toBe(true);
    fireEvent.click(screen.getByTestId("sys-pool-new"));
    fireEvent.change(screen.getByTestId("sys-pool-name"), { target: { value: "新系统池" } });
    fireEvent.click(screen.getByTestId("sys-pool-save"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && x.url.endsWith("/system/resource-pools"));
      expect(c).toBeTruthy();
      expect(c!.body).toMatchObject({ name: "新系统池", kind: "local", capacity: 1 });
      expect(c!.body as Record<string, unknown>).not.toHaveProperty("project_id");
    });
    const sw = await screen.findByTestId("sys-pool-toggle-sp1");
    fireEvent.click(sw);
    await waitFor(() => expect(calls.some((c) =>
      c.url.endsWith("/system/resource-pools/sp1/status")
      && (c.body as { pool_id?: string }).pool_id === "sp1")).toBe(true));
    fireEvent.click(screen.getByTestId("sys-pool-row-actions-more"));
    await waitFor(() => expect(screen.getByTestId("sys-pool-del")).toBeTruthy());
    fireEvent.click(screen.getByTestId("sys-pool-del"));
    await waitFor(() => expect(calls.some((c) =>
      c.method === "POST" && c.url.endsWith("/system/resource-pools/sp1/delete"))).toBe(true));
  });

  it("系统级插件：装载列恒「未装载」；config 非 JSON 前端拦下且不发 POST", async () => {
    render(<SystemPluginsSection perms={FULL} />);
    await waitFor(() => expect(screen.getByText("sys-kafka")).toBeTruthy());
    expect(screen.getByTestId("sys-plugin-unloaded").textContent).toBe("未装载");
    expect(screen.getByText(/没有动态装载点/)).toBeTruthy();
    fireEvent.click(screen.getByTestId("sys-plugin-new"));
    fireEvent.change(screen.getByTestId("sys-plugin-name"), { target: { value: "坏系统插件" } });
    fireEvent.change(screen.getByTestId("sys-plugin-config"), { target: { value: "{oops" } });
    fireEvent.click(screen.getByTestId("sys-plugin-save"));
    await waitFor(() => expect(screen.getByText("配置必须是合法 JSON")).toBeTruthy());
    expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/system/plugins"))).toBe(false);
  });

  it("系统级只读：不渲染新建/编辑/删除/⋯，启停开关按不动", async () => {
    render(<><SystemPoolsSection perms={["*:read"]} /><SystemPluginsSection perms={["*:read"]} /></>);
    await waitFor(() => expect(screen.getByText("系统池")).toBeTruthy());
    await waitFor(() => expect(screen.getByText("sys-kafka")).toBeTruthy());
    expect(screen.queryByTestId("sys-pool-new")).toBeNull();
    expect(screen.queryByTestId("sys-plugin-new")).toBeNull();
    expect(screen.queryByTestId("sys-pool-row-actions")).toBeNull();
    expect(screen.queryByTestId("sys-plugin-row-actions")).toBeNull();
    expect((screen.getByTestId("sys-pool-toggle-sp1") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("sys-plugin-toggle-spl1") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("D1271 资源池表头对齐 MS 设置页", () => {
  // MS #/setting/testresourcepool 实测表头：标题 18px/700 独占 40px 行，工具条另起一行。
  for (const c of [
    { name: "项目资源池", head: "pool-head", title: "pool-head-title", toolbar: "pool-head-toolbar", newBtn: "pool-new" },
    { name: "系统级资源池", head: "sys-pool-head", title: "sys-pool-head-title", toolbar: "sys-pool-head-toolbar", newBtn: "sys-pool-new" },
  ]) {
    it(c.name + "：标题独占一行 18px/700，工具条另起一行且搜索在右", async () => {
      render(c.head.startsWith("sys-") ? <SystemPoolsSection perms={FULL} /> : <PoolsSection projectId="p1" perms={FULL} />);
      await waitFor(() => expect(screen.getByTestId(c.head)).toBeTruthy());
      const head = screen.getByTestId(c.head);
      const title = screen.getByTestId(c.title);
      const toolbar = screen.getByTestId(c.toolbar);
      expect(head.contains(title)).toBe(true);
      expect(head.contains(toolbar)).toBe(true);
      expect(title.style.fontSize).toBe("18px");
      expect(title.style.fontWeight).toBe("700");
      expect(title.style.lineHeight).toBe("20.7px");
      // 标题所在行里没有按钮与搜索框——它们是下一行的事。
      expect(title.parentElement!.querySelector("button")).toBeNull();
      expect(title.parentElement!.querySelector("input")).toBeNull();
      expect(toolbar.style.justifyContent).toBe("space-between");
      expect(toolbar.contains(screen.getByTestId(c.newBtn))).toBe(true);
      expect(toolbar.querySelector("input")).not.toBeNull();
    });
  }
});

