// 0139 环境补齐前端：
// ① envVars 纯函数：CSV/JSON 导入导出往返（含 RFC4180 引号/逗号/换行）、校验/合并；
// ② TypedVarsEditor：新增 COUNTER 保存进 config.var_defs（空表不发键）；导入 CSV 合并；
// ③ HTTP 条件表：保存进 config.http.conditions（空表不发键）；坏条件拦住不发请求；
// ④ 数据库测试连接：POST /envs/{id}/database-check，成功/失败都如实上屏；无权限不渲染按钮；
// ⑤ EnvSelect withGroups：选环境组 = 取组内第一个环境（并真发过 /env-groups）。
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConfigProvider, message } from "antd";
import { EnvManager, default as EnvSelect } from "./EnvPanel";
import {
  cleanVarDefs, exportVarDefsText, mergeVarDefs, parseVarDefs, parseVarDefsText,
  validateVarDefs, type EnvVarDef,
} from "./envVars";
import type { EnvRow } from "./api";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

const E1: EnvRow = {
  id: "e1", project_id: "p1", name: "alpha", position: 0,
  config: {
    vars: [["base_url", "http://x"]], headers: [], timeout_ms: null,
    domains: [["", ""]], hosts: [["", ""]], timeouts: {},
    auth: { type: "none", config: {} }, assertions: [], extractors: [],
    certificate: { mode: "none" }, databases: [], tcp: {
      classname: "TCPClientImpl", re_use_connection: true, nodelay: false, close_connection: false,
    }, ws: { verify_tls: true, open_timeout_ms: 5000 }, ssh: { connections: [] },
    mqtt: { connections: [] }, amqp: { connections: [] }, dubbo: { connections: [] },
    http: { follow_redirects: false, verify_ssl: true, http2: false, cookie_share: false },
    fake_error: { enabled: false, higher_than_error: true, higher_than_success: false },
    scripts: {
      setup: { enabled: false, code: "", language: "python" },
      teardown: { enabled: false, code: "", language: "python" },
    },
  },
};

const res = (body: unknown, status = 200) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as unknown as Response;

let lastPatch: Record<string, unknown> | null = null;
let dbCheckCalls: { url: string; body: unknown }[] = [];
let dbCheckResp: { ok: boolean; message: string | null; elapsed_ms: number } =
  { ok: true, message: null, elapsed_ms: 12 };
let groups: { id: string; name: string; envs: { id: string; name: string }[] }[] = [];

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const method = (init?.method ?? "GET").toUpperCase();
  if (url.startsWith("/api/v1/env-groups")) return res({ items: groups });
  if (url.startsWith("/api/v1/api-modules")) return res({ tree: [], recycled: [] });
  if (url.startsWith("/api/v1/public-scripts")) return res({ items: [] });
  if (method === "GET" && url.startsWith("/api/v1/envs?")) return res({ items: [E1], next_cursor: null });
  if (method === "POST" && /^\/api\/v1\/envs\/[^/]+\/database-check$/.test(url)) {
    dbCheckCalls.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
    return res(dbCheckResp);
  }
  if (method === "PATCH" && url === "/api/v1/envs/e1") {
    lastPatch = JSON.parse(String(init?.body ?? "{}"));
    return res(E1);
  }
  throw new Error("未 mock 的请求: " + method + " " + url);
});

function renderManager(props: Partial<Parameters<typeof EnvManager>[0]> = {}) {
  const env = props.envs ?? [E1];
  render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <EnvManager open onClose={() => {}} projectId="p1" envs={env} failed={false}
        onReload={async () => env} canManage canCreate selected="e1" onSelect={() => {}} {...props} />
    </ConfigProvider>,
  );
}

/** antd Select 在 jsdom 里要点开 .ant-select-selector 再点选项（既有测试同款）。 */
function pick(testId: string, optionText: string | RegExp) {
  const node = screen.getByTestId(testId);
  const selector = node.closest(".ant-select")?.querySelector(".ant-select-selector")
    ?? node.querySelector(".ant-select-selector") ?? node;
  fireEvent.mouseDown(selector);
  const opts = Array.from(document.querySelectorAll(".ant-select-item-option")) as HTMLElement[];
  const hit = opts.find((o) => typeof optionText === "string"
    ? (o.textContent ?? "").includes(optionText) : optionText.test(o.textContent ?? ""));
  if (!hit) throw new Error("找不到下拉项：" + String(optionText));
  fireEvent.click(hit);
}

beforeEach(() => {
  lastPatch = null;
  dbCheckCalls = [];
  dbCheckResp = { ok: true, message: null, elapsed_ms: 12 };
  groups = [];
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  message.destroy();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("① envVars 纯函数：导入导出与校验", () => {
  const defs: EnvVarDef[] = [
    { name: "base_url", type: "constant", value: "http://x" },
    { name: "cell", type: "csv", value: 'name,note\n"a,b","line1\nline2"', row: 2, col: 2 },
    { name: "pick", type: "list", value: "x,y", mode: "round_robin" },
    { name: "seq", type: "counter", start: 1, end: 5, increment: 2 },
    { name: "num", type: "random", min: 1, max: 9 },
  ];

  it("JSON 与 CSV 两种文本往返无损（CSV 引号内逗号/换行不破列）", () => {
    const json = exportVarDefsText(defs, "json");
    expect(JSON.parse(json).format).toBe("testpilot-env-vars");
    expect(parseVarDefsText(json)).toEqual(cleanVarDefs(defs).map((r) =>
      parseVarDefs([r])[0]).filter((d) => d !== undefined));
    const csv = exportVarDefsText(defs, "csv");
    const back = parseVarDefsText(csv);
    expect(back.map((d) => d.name)).toEqual(defs.map((d) => d.name));
    const csvDef = back.find((d) => d.name === "cell") as { value: string; row?: number; col?: number };
    expect(csvDef.value).toBe('name,note\n"a,b","line1\nline2"');
    expect(csvDef.row).toBe(2);
    expect(cleanVarDefs(back)).toEqual(cleanVarDefs(defs));
  });

  it("非法文本/非法字段抛人话错误；同名合并覆盖、其余保序追加", () => {
    expect(() => parseVarDefsText("")).toThrow(/为空/);
    expect(() => parseVarDefsText("{oops")).toThrow(/JSON/);
    expect(() => parseVarDefsText("a,b\n1,2")).toThrow(/表头/);
    expect(() => parseVarDefsText(
      JSON.stringify({ variables: [{ name: "x", type: "random", min: 9, max: 1 }] }),
    )).toThrow(/min 不能大于 max/);
    expect(validateVarDefs([
      { name: "x", type: "constant", value: "1" },
      { name: "x", type: "constant", value: "2" },
    ])[0].msg).toContain("重复");
    const merged = mergeVarDefs(
      [{ name: "a", type: "constant", value: "1" }],
      [{ name: "a", type: "constant", value: "9" }, { name: "b", type: "constant", value: "2" }],
    );
    expect(merged).toEqual([
      { name: "a", type: "constant", value: "9" },
      { name: "b", type: "constant", value: "2" },
    ]);
  });
});

describe("② 类型化变量编辑与批量导入（保存进 config.var_defs）", () => {
  it("新增 COUNTER 行 → PATCH config.var_defs 带 start/end/increment；不产生假的常量行", async () => {
    renderManager();
    await screen.findByTestId("env-name");
    fireEvent.click(screen.getByTestId("env-typedef-add"));
    pick("env-typedef-0-type", "COUNTER");
    fireEvent.change(screen.getByTestId("env-typedef-0-name"), { target: { value: "seq" } });
    const setNum = (id: string, value: string) => {
      const node = screen.getByTestId(id);
      const input = node.tagName === "INPUT" ? node : node.querySelector("input")!;
      fireEvent.change(input, { target: { value } });
    };
    setNum("env-typedef-0-start", "2");
    setNum("env-typedef-0-end", "6");
    setNum("env-typedef-0-increment", "2");
    fireEvent.click(screen.getByTestId("env-save"));
    await waitFor(() => expect(lastPatch).not.toBeNull());
    const cfg = (lastPatch!.config ?? {}) as Record<string, unknown>;
    expect(cfg.var_defs).toEqual([
      { name: "seq", type: "counter", start: 2, end: 6, increment: 2 },
    ]);
    expect(cfg.vars).toEqual([["base_url", "http://x"]]);
  });

  it("导入 CSV：常量进 vars 表、类型化进 var_defs；改完保存落库；坏文本就地报错不落草稿", async () => {
    renderManager();
    await screen.findByTestId("env-name");
    fireEvent.click(screen.getByTestId("env-vars-import-open"));
    fireEvent.change(await screen.findByTestId("env-vars-import-text"), {
      target: { value: "name,type,value,config\ntok,constant,abc,\npick,list,a,b,round_robin,bad" },
    });
    fireEvent.click(screen.getByTestId("env-vars-import-submit"));
    expect((await screen.findByTestId("env-vars-import-error")).textContent).toMatch(/config|JSON/);
    fireEvent.change(screen.getByTestId("env-vars-import-text"), {
      target: { value: 'name,type,value,config\ntok,constant,abc,\npick,list,"a,b","{""mode"":""round_robin""}"' },
    });
    fireEvent.click(screen.getByTestId("env-vars-import-submit"));
    await waitFor(() => expect(screen.queryByTestId("env-vars-import-text")).toBeNull());
    fireEvent.click(screen.getByTestId("env-save"));
    await waitFor(() => expect(lastPatch).not.toBeNull());
    const cfg = lastPatch!.config as Record<string, unknown>;
    expect(cfg.vars).toEqual([["base_url", "http://x"], ["tok", "abc"]]);
    expect(cfg.var_defs).toEqual([{ name: "pick", type: "list", value: "a,b", mode: "round_robin" }]);
  });

  it("空类型化变量不往请求体发 var_defs 键（存量请求形状不变）", async () => {
    renderManager();
    await screen.findByTestId("env-name");
    fireEvent.click(screen.getByTestId("env-save"));
    await waitFor(() => expect(lastPatch).not.toBeNull());
    expect("var_defs" in ((lastPatch!.config ?? {}) as Record<string, unknown>)).toBe(false);
  });
});

describe("③ HTTP 条件表", () => {
  it("新增条件（path_equals + 条件头 + 覆盖校验证书为关）→ 保存进 config.http.conditions", async () => {
    renderManager();
    await screen.findByTestId("env-name");
    fireEvent.click(screen.getByText("HTTP 配置"));
    fireEvent.click(await screen.findByTestId("env-http-cond-add"));
    pick("env-http-cond-0-match", "路径等于");
    fireEvent.change(screen.getByTestId("env-http-cond-0-value"), { target: { value: "/orders" } });
    fireEvent.change(screen.getByTestId("env-http-cond-0-hdr-key-0"), { target: { value: "X-Tenant" } });
    fireEvent.change(screen.getByTestId("env-http-cond-0-hdr-val-0"), { target: { value: "t1" } });
    pick("env-http-cond-0-ov-verify_ssl", "本次关闭");
    fireEvent.click(screen.getByTestId("env-save"));
    await waitFor(() => expect(lastPatch).not.toBeNull());
    const cfg = lastPatch!.config as { http: Record<string, unknown> };
    expect(cfg.http).toEqual({
      follow_redirects: false, verify_ssl: true, http2: false, cookie_share: false,
      conditions: [{
        match: "path_equals", value: "/orders",
        headers: [["X-Tenant", "t1"]], overrides: { verify_ssl: false },
      }],
    });
  });

  it("坏条件（无匹配值）拦住保存：PATCH 一条不发且就地说明原因", async () => {
    renderManager();
    await screen.findByTestId("env-name");
    fireEvent.click(screen.getByText("HTTP 配置"));
    fireEvent.click(await screen.findByTestId("env-http-cond-add"));
    fireEvent.click(screen.getByTestId("env-save"));
    expect(await screen.findByTestId("env-http-cond-issues")).not.toBeNull();
    expect(screen.getByTestId("env-http-cond-issues").textContent).toContain("缺匹配值");
    await new Promise((r) => setTimeout(r, 30));
    expect(lastPatch).toBeNull();
  });

  it("空条件表不往 config.http 发 conditions 键", async () => {
    renderManager();
    await screen.findByTestId("env-name");
    fireEvent.click(screen.getByTestId("env-save"));
    await waitFor(() => expect(lastPatch).not.toBeNull());
    const http = (lastPatch!.config as { http: Record<string, unknown> }).http;
    expect(http).toEqual({ follow_redirects: false, verify_ssl: true, http2: false, cookie_share: false });
  });
});

describe("④ 数据库连接校验入口", () => {
  const withDb: EnvRow = {
    ...E1,
    config: {
      ...(E1.config ?? {}),
      databases: [{ id: "db1", name: "订单库", type: "mysql", host: "127.0.0.1", port: 3306,
        database: "orders", username: "u", password_set: true }],
    },
  };

  it("点测试连接 → POST /envs/e1/database-check {project_id, env_id, db_id}，成功结论上屏", async () => {
    renderManager({ envs: [withDb] });
    await screen.findByTestId("env-name");
    fireEvent.click(screen.getByText("数据库配置（1）"));
    fireEvent.click(await screen.findByTestId("env-db-check-0"));
    await waitFor(() => expect(screen.getByTestId("env-db-check-result-0")).not.toBeNull());
    expect(dbCheckCalls).toHaveLength(1);
    expect(dbCheckCalls[0].url).toBe("/api/v1/envs/e1/database-check");
    expect(dbCheckCalls[0].body).toEqual({ project_id: "p1", env_id: "e1", db_id: "db1" });
    expect(screen.getByTestId("env-db-check-result-0").textContent).toContain("连接成功");
  });

  it("后端 ok=false → 原样显示失败原因（不装成功）", async () => {
    dbCheckResp = { ok: false, message: "连接被拒绝", elapsed_ms: 8 };
    renderManager({ envs: [withDb] });
    await screen.findByTestId("env-name");
    fireEvent.click(screen.getByText("数据库配置（1）"));
    fireEvent.click(await screen.findByTestId("env-db-check-0"));
    await waitFor(() => expect(screen.getByTestId("env-db-check-result-0").textContent)
      .toContain("连接失败：连接被拒绝"));
  });

  it("无管理权限时测试连接按钮不渲染（藏而不是禁用）", async () => {
    renderManager({ envs: [withDb], canManage: false, canCreate: false });
    await screen.findByTestId("env-name");
    fireEvent.click(screen.getByText("数据库配置（1）"));
    await screen.findByTestId("env-db-row-0");
    expect(screen.queryByTestId("env-db-check-0")).toBeNull();
  });
});

describe("⑤ EnvSelect 环境组选择", () => {
  function Harness() {
    const [v, setV] = useState<string | null>(null);
    return (
      <ConfigProvider theme={{ token: { motion: false } }}>
        <span data-testid="sel">{v ?? "null"}</span>
        <EnvSelect projectId="p1" value={v} onChange={setV} canManage canCreate withGroups />
      </ConfigProvider>
    );
  }

  it("拉 /env-groups 并展示；选组后选中的环境 = 组内第一个环境", async () => {
    groups = [{ id: "g1", name: "回归组", envs: [{ id: "e9", name: "beta" }] },
              { id: "g2", name: "空组", envs: [] }];
    // 让 /envs 返回 e9，否则过期值会被 EnvSelect 换掉（本条只钉选组映射）
    render(<Harness />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/api/v1/env-groups?project_id=p1"), expect.anything()));
    await waitFor(() => expect(screen.getByTestId("env-group-select")).not.toBeNull());
    pick("env-group-select", "回归组");
    await waitFor(() => expect(screen.getByTestId("sel").textContent).toBe("e9"));
  });
});
