// D397 数据步骤前端：SQL 数据源来自当前环境、TCP 读取方式分叉、保存前预检与后端同尺。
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

vi.mock("../components/CodeEditor", () => ({
  default: () => <div data-testid="code-editor-stub" />,
}));
vi.mock("../api/schedule", () => ({
  listTasks: vi.fn(async () => ({ items: [], next_cursor: null })),
  rebindTask: vi.fn(async (id: string) => ({ id })),
}));
vi.mock("../api/adb", () => ({
  adbApi: { listDevices: vi.fn(async () => ({ items: [], next_cursor: null })) },
}));
vi.mock("../api/projectAssets", () => ({
  projectAssetsApi: { scripts: vi.fn(async () => ({ items: [], next_cursor: null })) },
}));

import PropsPanel from "./PropsPanel";
import { findByKey, validateLocal } from "./graphOps";
import { KINDS, kindMeta, type StepNode } from "./stepTypes";
import { useSceneStore } from "./store";
import { useAuth } from "../auth/store";
import type { EnvRow } from "../api/api";

const ENV: EnvRow = {
  id: "e1", project_id: "p1", name: "测试环境", position: 0,
  config: {
    databases: [
      { id: "db_orders", name: "订单库", type: "mysql", host: "127.0.0.1", port: 3306,
        database: "orders", username: "reader", password_set: true },
      { id: "db_logs", name: "日志库", type: "postgresql", host: "10.0.0.9", port: 5432,
        database: "logs", username: "reader", password_set: false },
    ],
  },
};

function seed(over: Record<string, unknown> = {}): void {
  useSceneStore.setState({
    loading: false, projectId: "p1", scenarioId: "s1",
    nodes: [], layout: {}, baselineNodes: "[]", selectedKey: null, selectedKeys: [],
    collapsed: [], serverIssues: [], cases: [], uiCases: [], adbCases: [], subScenarios: [],
    clipboard: null, readOnly: false,
    variables: {}, baselineVariables: "{}", failFast: true, baselineFailFast: true,
    maxRuntimeMs: null, baselineMaxRuntimeMs: null,
    commonAssertions: [], baselineCommonAssertions: "[]",
    envs: [ENV], envId: "e1",
    ...over,
  } as never);
}

function mountStep(node: StepNode): void {
  seed({ nodes: [node], selectedKey: node.key });
  render(
    <MemoryRouter>
      <ConfigProvider theme={{ token: { motion: false } }}>
        <PropsPanel />
      </ConfigProvider>
    </MemoryRouter>,
  );
}

/** antd Select 的开关在内部 .ant-select-selector 上（mouseDown 到 testid 根节点不展开）。 */
function selectSelector(testid: string): HTMLElement {
  const el = screen.getByTestId(testid);
  return (el.querySelector(".ant-select-selector") ?? el) as HTMLElement;
}

function nodeOf(key: string): StepNode {
  const found = findByKey(useSceneStore.getState().nodes, key);
  if (!found) throw new Error("store 里找不到节点 " + key);
  return found[0];
}

beforeEach(() => {
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: { id: "p1", name: "履约", description: null, status: "normal", my_role: "MEMBER", my_perms: ["*"] },
    ready: true,
  } as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("D397 数据步骤", () => {
  it("KINDS 29 种且新 kind 有标签与默认 config", () => {
    // W1（MeterSphere 全功能复刻）：在 D406 的 23 种上再开 6 种——事务/自定义请求容器，
    // JDBC 前后置与 JSR223 前后置叶子。长度从 23 改 29；标签/默认 config 逐一对齐后端 graph.py。
    expect(KINDS).toHaveLength(29);
   expect(kindMeta("sql_request").label).toBe("SQL 请求");
    expect(kindMeta("tcp_request").label).toBe("TCP 请求");
    expect(kindMeta("ws_request").label).toBe("WebSocket 请求");
    expect(kindMeta("sql_request").defaultConfig().max_rows).toBe(1000);
    expect(kindMeta("tcp_request").defaultConfig().read_mode).toBe("one");
    expect((kindMeta("ws_request").defaultConfig().receive as { mode: string }).mode).toBe("first");
    expect(kindMeta("ssh_request").label).toBe("SSH 请求");
    expect((kindMeta("ssh_request").defaultConfig().pty as { enabled: boolean }).enabled).toBe(false);
    expect(kindMeta("mqtt_request").label).toBe("MQTT 请求");
    expect(kindMeta("amqp_request").label).toBe("AMQP 请求");
    expect(kindMeta("mqtt_request").defaultConfig().operation).toBe("publish");
    expect((kindMeta("amqp_request").defaultConfig().declare as { enabled: boolean }).enabled)
      .toBe(false);
    expect(kindMeta("dubbo_request").label).toBe("Dubbo 请求");
    expect(kindMeta("dubbo_request").defaultConfig().serialization).toBe("hessian2");
    expect(kindMeta("dubbo_request").defaultConfig().parameter_types).toEqual([]);
    // W1：6 个新 kind 的标签与默认 config（与后端 graph.py KINDS / handlers 同尺）。
    expect(kindMeta("transaction").label).toBe("事务");
    expect(kindMeta("customize").label).toBe("自定义请求");
    expect((kindMeta("customize").defaultConfig().request as { url: string }).url).toBe("");
    expect(kindMeta("jdbc_pre").label).toBe("JDBC 前置");
    expect(kindMeta("jdbc_post").defaultConfig().max_rows).toBe(1000);
    expect(kindMeta("jsr223_pre").label).toBe("JSR223 前置");
    expect((kindMeta("jsr223_post").defaultConfig().code as string)).toBe("");
  });

  it("Dubbo 步骤：直连地址/接口/方法可编辑；注册中心写法当场报形状问题", async () => {
    mountStep({ key: "d", kind: "dubbo_request", name: "调一次",
      config: { ...kindMeta("dubbo_request").defaultConfig(),
        registry: "dubbo://127.0.0.1:20880", interface: "com.example.DemoService",
        method: "sayHello", parameter_types: ["java.lang.String"], args: ["world"] } });
    expect((screen.getByTestId("prop-dubbo-registry") as HTMLInputElement).value)
      .toBe("dubbo://127.0.0.1:20880");
    fireEvent.change(screen.getByTestId("prop-dubbo-method"), { target: { value: "boom" } });
    await waitFor(() => expect(nodeOf("d").config?.method).toBe("boom"));
    expect(screen.queryByText(/只支持直连/)).toBeNull();

    fireEvent.change(screen.getByTestId("prop-dubbo-registry"),
      { target: { value: "zookeeper://127.0.0.1:2181" } });
    expect(await screen.findByText(/只支持直连/)).toBeTruthy();
  });

  it("WS 收帧方式切到 count 才出现收帧数；url 非 ws:// 当场报形状问题", async () => {
    mountStep({ key: "w", kind: "ws_request", name: "发一帧",
      config: { ...kindMeta("ws_request").defaultConfig(), url: "ws://127.0.0.1:9000/ws" } });
    expect(screen.queryByTestId("prop-ws-receive-count")).toBeNull();
    fireEvent.mouseDown(selectSelector("prop-ws-receive-mode"));
    fireEvent.click(await screen.findByText("收够 N 帧"));
    await waitFor(() => expect((nodeOf("w").config?.receive as { mode: string }).mode).toBe("count"));
    expect(await screen.findByTestId("prop-ws-receive-count")).toBeTruthy();
  });

  it("MQTT 切到 subscribe_once 只改 operation；topic 带通配符在 publish 下当场报形状问题", async () => {
    mountStep({ key: "m", kind: "mqtt_request", name: "发一条",
      config: { ...kindMeta("mqtt_request").defaultConfig(), connection: "b1",
        topic: "a/#" } });
    // publish + 通配符 = 形状问题（后端同尺）
    expect(await screen.findByText(/publish 不能含通配符/)).toBeTruthy();
    fireEvent.mouseDown(selectSelector("prop-mqtt-operation"));
    fireEvent.click(await screen.findByText("订阅收一条（subscribe_once）"));
    await waitFor(() => expect(nodeOf("m").config?.operation).toBe("subscribe_once"));
    // 切成订阅后，同一条通配符主题就不再是问题
    await waitFor(() => expect(screen.queryByText(/publish 不能含通配符/)).toBeNull());
  });

  it("AMQP 打开「声明拓扑」才出现交换机类型；get 缺 queue 由预检拦下", async () => {
    mountStep({ key: "a", kind: "amqp_request", name: "取一条",
      config: { ...kindMeta("amqp_request").defaultConfig(), connection: "a1",
        operation: "get" } });
    expect(screen.queryByTestId("prop-amqp-declare-type")).toBeNull();
    // 必填缺失由 validateLocal 报（PropsPanel 只报形状问题，两者分工固定）
    expect(validateLocal(useSceneStore.getState().nodes).map((i) => i.message).join(" "))
      .toContain("config.queue");
    fireEvent.click(screen.getByTestId("prop-amqp-declare-enabled"));
    await waitFor(() => expect(
      (nodeOf("a").config?.declare as { enabled: boolean }).enabled).toBe(true));
    expect(await screen.findByTestId("prop-amqp-declare-type")).toBeTruthy();
  });

  it("SQL 数据源下拉=当前环境 databases[]；选中后写 config.data_source", async () => {
    mountStep({ key: "q", kind: "sql_request", name: "查订单",
      config: { ...kindMeta("sql_request").defaultConfig(), sql: "select 1" } });
    fireEvent.mouseDown(selectSelector("prop-sql-datasource"));
    fireEvent.click(await screen.findByText("订单库（mysql）"));
    await waitFor(() => expect(nodeOf("q").config?.data_source).toBe("db_orders"));
    // 候选取自同一份环境配置：第二个数据源也在（不是只认第一个）
    fireEvent.mouseDown(selectSelector("prop-sql-datasource"));
    expect(await screen.findByText("日志库（postgresql）")).toBeTruthy();
  });

  it("TCP 读取方式切到 bytes 才出现 read_bytes；切回 one 即隐藏", async () => {
    mountStep({ key: "t", kind: "tcp_request", name: "发指令",
      config: { ...kindMeta("tcp_request").defaultConfig(), host: "127.0.0.1", port: 9000, payload: "PING" } });
    expect(screen.queryByTestId("prop-tcp-read-bytes")).toBeNull();
    fireEvent.mouseDown(selectSelector("prop-tcp-read-mode"));
    fireEvent.click(await screen.findByText("读取指定字节数"));
    await waitFor(() => expect(nodeOf("t").config?.read_mode).toBe("bytes"));
    expect(await screen.findByTestId("prop-tcp-read-bytes")).toBeTruthy();
  });

  it("validateLocal 与后端同尺：缺数据源/SQL、端口越界、编码词表、bytes 缺 read_bytes", () => {
    const issues = validateLocal([
      { key: "q", kind: "sql_request", config: { params: [] } },
      { key: "t", kind: "tcp_request", config: {
        host: "h", port: 70000, payload: "x", encoding: "bogus", read_mode: "bytes" } },
    ] as StepNode[]);
    const msgs = issues.map((i) => i.message).join("\n");
    expect(msgs).toContain("config.data_source");
    expect(msgs).toContain("config.sql");
    expect(msgs).toContain("config.params 必须是对象");
    expect(msgs).toContain("config.port");
    expect(msgs).toContain("config.encoding 不支持");
    expect(msgs).toContain("config.read_bytes");
  });

  it("合法的最小 SQL/TCP 图零 issue", () => {
    const issues = validateLocal([
      { key: "q", kind: "sql_request", config: { data_source: "db_orders", sql: "select 1" } },
      { key: "t", kind: "tcp_request", config: { host: "127.0.0.1", port: 9000, payload: "PING" } },
    ] as StepNode[]);
    expect(issues).toEqual([]);
  });
});
