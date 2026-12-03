// D397 环境高级配置：脱敏回显 / 密码三种意图 / 新段落库 / 导出剔除证书。
// 这一层只钉「保存发出去的是什么」——后端校验/加密/执行在 pytest（test_env_advanced_config /
// test_env_secret_masking / test_sql_step / test_tcp_step）里，前端不复述那份逻辑。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EnvManager } from "./EnvPanel";
import type { EnvRow } from "./api";

// jsdom 没有 matchMedia，antd 的响应式栅格会直接抛；与 EnvPanel.test.tsx 同一份桩。
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

const E: EnvRow = {
  id: "e1", project_id: "p1", name: "alpha", position: 0,
  config: {
    vars: [["base_url", "http://127.0.0.1:9999"]], headers: [], timeout_ms: 3000,
    hosts: [["api.example.com", "10.0.0.8"]],
    timeouts: { connect_ms: 1000, response_ms: 5000 },
    auth: { type: "basic", config: { username: "reader", password_set: true } },
    assertions: [{ type: "status_code", expected: 200 }],
    extractors: [{ var: "tok", from: "last_response", expr: "$.token" }],
    certificate: { mode: "pem", client_cert_blob_id: "bc", client_key_blob_id: "bk",
      ca_blob_id: "bca", password_set: true },
    databases: [{ id: "db_orders", name: "订单库", type: "mysql", host: "127.0.0.1",
      port: 3306, database: "orders", username: "reader", password_set: true }],
    tcp: { classname: "TCPClientImpl", re_use_connection: false, nodelay: true,
      close_connection: false },
    domains: [], http: { follow_redirects: false, verify_ssl: true, http2: false, cookie_share: false },
    fake_error: { enabled: false, higher_than_error: true, higher_than_success: false },
    scripts: {
      setup: { enabled: false, code: "", language: "python" },
      teardown: { enabled: false, code: "", language: "python" },
    },
  },
};

const res = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

let lastPatch: Record<string, unknown> | null = null;
const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if (url.includes("/api-modules")) return res({ tree: [] });
  if (init?.method === "PATCH") {
    lastPatch = JSON.parse(String(init.body));
    return res({ ...E, ...lastPatch });
  }
  return res({});
});

function renderManager(embedded = false) {
  render(
    <EnvManager open onClose={() => {}} projectId="p1" envs={[E]} failed={false}
      onReload={async () => [E]} canManage canCreate selected="e1" onSelect={() => {}}
      embedded={embedded} />,
  );
}

beforeEach(() => {
  lastPatch = null;
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("D397 环境高级配置", () => {
  it("GET 脱敏：密码/Token 只显示「已设置」，页面不出现旧明文", async () => {
    renderManager();
    await waitFor(() => expect((screen.getByTestId("env-name") as HTMLInputElement).value).toBe("alpha"));
    expect(screen.queryByText("s3cret")).toBeNull();
    // 高级 Tab 全部在位（顺序不钉，只钉存在）
    for (const label of ["全局认证", "证书配置", "TCP 配置", "HTTP 配置"]) {
      expect(screen.getByText(label, { selector: ".ant-tabs-tab-btn" })).not.toBeNull();
    }
  });

  it("保存：新段完整发回；留空密码=不发键（后端保留旧密文），证书材料只发 blob id", async () => {
    renderManager();
    await waitFor(() => expect((screen.getByTestId("env-name") as HTMLInputElement).value).toBe("alpha"));
    fireEvent.click(screen.getByTestId("env-save"));
    await waitFor(() => expect(lastPatch).not.toBeNull());
    const cfg = (lastPatch!.config ?? {}) as Record<string, unknown>;
    expect(cfg.hosts).toEqual([["api.example.com", "10.0.0.8"]]);
    expect(cfg.timeouts).toEqual({ connect_ms: 1000, response_ms: 5000 });
    expect(cfg.auth).toEqual({ type: "basic", config: { username: "reader" } });
    expect(cfg.assertions).toEqual([{ type: "status_code", expected: 200 }]);
    expect(cfg.extractors).toEqual([{ var: "tok", from: "last_response", expr: "$.token" }]);
    expect(cfg.certificate).toEqual({ mode: "pem", client_cert_blob_id: "bc",
      client_key_blob_id: "bk", ca_blob_id: "bca" });
    expect(cfg.databases).toEqual([{ id: "db_orders", name: "订单库", type: "mysql",
      host: "127.0.0.1", database: "orders", username: "reader", port: 3306 }]);
    expect(cfg.tcp).toEqual({ classname: "TCPClientImpl", re_use_connection: false,
      nodelay: true, close_connection: false });
    // 明文绝不出现在请求体里
    expect(JSON.stringify(cfg)).not.toContain("s3cret");
  });

  it("点「清除」= 发明文空串（后端据此清旧密文），不是省略", async () => {
    renderManager();
    await waitFor(() => expect((screen.getByTestId("env-name") as HTMLInputElement).value).toBe("alpha"));
    fireEvent.click(screen.getByText("全局认证", { selector: ".ant-tabs-tab-btn" }));
    fireEvent.click(await screen.findByTestId("env-auth-secret-clear"));
    fireEvent.click(screen.getByTestId("env-save"));
    await waitFor(() => expect(lastPatch).not.toBeNull());
    expect((lastPatch!.config as Record<string, unknown>).auth).toEqual(
      { type: "basic", config: { username: "reader", password: "" } });
  });

  it("导出环境 JSON：证书段置 none 并标 secrets_omitted", async () => {
    let captured: Blob | null = null;
    // jsdom 不保证有 URL.createObjectURL（全量跑时确实不存在），所以不 spyOn——
    // 直接装一个可还原的实现，避免「单跑绿、全量红」。
    const had = Object.prototype.hasOwnProperty.call(URL, "createObjectURL");
    const original = URL.createObjectURL;
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true, writable: true,
      value: (b: Blob | MediaSource) => { captured = b as Blob; return "blob:test"; },
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true, writable: true, value: () => {},
    });
    try {
      // 导出/导入按钮只在 embedded（接口页内嵌）形态出现；Modal 形态没有它们
      renderManager(true);
      await waitFor(() => expect((screen.getByTestId("env-name") as HTMLInputElement).value).toBe("alpha"));
      fireEvent.click(screen.getByTestId("env-export"));
      await waitFor(() => expect(captured).not.toBeNull());
      const out = JSON.parse(await captured!.text());
      const env = out.environments[0];
      expect(env.secrets_omitted).toBe(true);
      expect(env.config.certificate).toEqual({ mode: "none" });
      expect(JSON.stringify(out)).not.toContain("bc");
    } finally {
      if (had) {
        Object.defineProperty(URL, "createObjectURL", {
          configurable: true, writable: true, value: original,
        });
      } else {
        delete (URL as unknown as Record<string, unknown>).createObjectURL;
      }
      delete (URL as unknown as Record<string, unknown>).revokeObjectURL;
    }
  });
});
