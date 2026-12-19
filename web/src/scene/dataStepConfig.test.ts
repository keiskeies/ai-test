// dataStepConfig.ts 数据步骤配置校验单测（收敛测试债①：315 行、7 协议 configProblems，零直接测试）。
// 与后端 graph.py 的 _*_problems 同尺（保存期形状校验，必填由 requiredConfig 另报）。
// 钉住：各协议的正整数/枚举/对象形状校验 + 默认值常量。
import { describe, expect, it } from "vitest";
import {
  sqlConfigProblems, tcpConfigProblems, wsConfigProblems, sshConfigProblems,
  mqttConfigProblems, amqpConfigProblems, dubboConfigProblems,
  SQL_MAX_ROWS_DEFAULT, SQL_TIMEOUT_MS_DEFAULT, TCP_MAX_BYTES_DEFAULT,
  TCP_ENCODINGS, TCP_READ_MODES, WS_RECEIVE_MODES, MQTT_OPERATIONS, AMQP_OPERATIONS,
  AMQP_EXCHANGE_TYPES, DUBBO_SERIALIZATIONS,
} from "./dataStepConfig";

describe("默认值常量", () => {
  it("SQL/TCP 默认值与后端同源", () => {
    expect(SQL_MAX_ROWS_DEFAULT).toBe(1000);
    expect(SQL_TIMEOUT_MS_DEFAULT).toBe(10000);
    expect(TCP_MAX_BYTES_DEFAULT).toBe(65536);
  });
  it("词表非空且带 value/label", () => {
    for (const e of TCP_ENCODINGS) expect(e.value).toBeTruthy();
    for (const m of TCP_READ_MODES) expect(m.value).toBeTruthy();
    for (const m of WS_RECEIVE_MODES) expect(m.value).toBeTruthy();
    for (const o of MQTT_OPERATIONS) expect(o.value).toBeTruthy();
    for (const o of AMQP_OPERATIONS) expect(o.value).toBeTruthy();
    expect(AMQP_EXCHANGE_TYPES).toContain("direct");
    expect(DUBBO_SERIALIZATIONS).toContainEqual(expect.objectContaining({ value: "hessian2" }));
  });
});

describe("sqlConfigProblems", () => {
  it("params 非对象 → 报错", () => {
    expect(sqlConfigProblems({ params: "x" })).toContain("config.params 必须是对象（命名参数 :name）");
    expect(sqlConfigProblems({ params: [1] })).toContain("config.params 必须是对象（命名参数 :name）");
  });
  it("max_rows/timeout_ms 非正整数 → 报错", () => {
    expect(sqlConfigProblems({ max_rows: 0 })).toContain("config.max_rows 必须是正整数");
    expect(sqlConfigProblems({ timeout_ms: -1 })).toContain("config.timeout_ms 必须是正整数");
  });
  it("commit 非布尔 / assertions 非数组 → 报错", () => {
    expect(sqlConfigProblems({ commit: "yes" })).toContain("config.commit 必须是布尔值");
    expect(sqlConfigProblems({ assertions: {} })).toContain("config.assertions 必须是数组");
  });
  it("合法配置 → 无问题", () => {
    expect(sqlConfigProblems({ params: { a: 1 }, max_rows: 100, timeout_ms: 5000, commit: true, assertions: [] })).toEqual([]);
  });
});

describe("tcpConfigProblems", () => {
  it("encoding/read_mode 不支持 → 报错", () => {
    expect(tcpConfigProblems({ encoding: "utf-9" })).toContain("config.encoding 不支持：utf-9");
    expect(tcpConfigProblems({ read_mode: "x" })).toContain("config.read_mode 不支持：x");
  });
  it("read_mode=bytes 时 read_bytes 必须正整数", () => {
    expect(tcpConfigProblems({ read_mode: "bytes", read_bytes: 0 })).toContain("config.read_bytes（read_mode=bytes 时必须是正整数）");
  });
  it("超时类非正整数 → 报错", () => {
    expect(tcpConfigProblems({ connect_timeout_ms: 0 })).toContain("config.connect_timeout_ms 必须是正整数");
  });
});

describe("wsConfigProblems", () => {
  it("url 非 ws/wss 开头 → 报错", () => {
    expect(wsConfigProblems({ url: "http://x" })).toContain("config.url 必须以 ws:// 或 wss:// 开头");
  });
  it("receive.mode 不支持 / count 非正整数 → 报错", () => {
    expect(wsConfigProblems({ receive: { mode: "x" } })).toContain("config.receive.mode 不支持：x");
    expect(wsConfigProblems({ receive: { mode: "count", count: 0 } })).toContain("config.receive.count（mode=count 时必须是正整数）");
  });
  it("headers 非数组 / send 非字符串 → 报错", () => {
    expect(wsConfigProblems({ headers: {} })).toContain("config.headers 必须是数组");
    expect(wsConfigProblems({ send: 1 })).toContain("config.send 必须是字符串");
  });
});

describe("sshConfigProblems", () => {
  it("pty 非对象 → 报错", () => {
    expect(sshConfigProblems({ pty: "x" })).toContain("config.pty 必须是对象（enabled / term / cols / rows）");
  });
  it("pty.term 空 / cols 非正整数 → 报错", () => {
    expect(sshConfigProblems({ pty: { term: "" } })).toContain("config.pty.term 不能为空");
    expect(sshConfigProblems({ pty: { cols: 0 } })).toContain("config.pty.cols 必须是正整数");
  });
  it("read_until 非字符串 → 报错", () => {
    expect(sshConfigProblems({ read_until: 1 })).toContain("config.read_until 必须是字符串");
  });
});

describe("mqttConfigProblems", () => {
  it("operation 不支持 → 报错", () => {
    expect(mqttConfigProblems({ operation: "x" })).toContain("config.operation 不支持：x");
  });
  it("publish 时 topic 含通配符 → 报错", () => {
    expect(mqttConfigProblems({ operation: "publish", topic: "a/+" })).toContain("config.topic：publish 不能含通配符 + / #（只有订阅允许）");
  });
  it("qos 越界 / retain 非布尔 → 报错", () => {
    expect(mqttConfigProblems({ qos: 3 })).toContain("config.qos 只能是 0 / 1 / 2");
    expect(mqttConfigProblems({ retain: "yes" })).toContain("config.retain 必须是布尔值");
  });
});

describe("amqpConfigProblems", () => {
  it("operation 不支持 → 报错", () => {
    expect(amqpConfigProblems({ operation: "x" })).toContain("config.operation 不支持：x");
  });
  it("declare.exchange_type 不支持 → 报错", () => {
    expect(amqpConfigProblems({ declare: { exchange_type: "x" } })).toContain("config.declare.exchange_type 不支持：x");
  });
  it("properties.headers 非对象 → 报错", () => {
    expect(amqpConfigProblems({ properties: { headers: [] } })).toContain("config.properties.headers 必须是对象（名→值）");
  });
});

describe("dubboConfigProblems", () => {
  it("registry 非 dubbo:// 且非变量 → 报错", () => {
    expect(dubboConfigProblems({ registry: "zookeeper://x" })).toContain("config.registry 只支持直连 dubbo://host:port 或环境「Dubbo 连接」的 id（本批不支持 zookeeper / nacos 注册中心），收到 zookeeper://x");
  });
  it("parameter_types 含 JVM 描述符 → 报错", () => {
    expect(dubboConfigProblems({ parameter_types: ["Ljava/lang/String;"] })).toContain("config.parameter_types 要填 Java 类型名（java.lang.String / int），不是 JVM 描述符（Ljava/lang/String;）");
  });
  it("args 与 parameter_types 数量不一致 → 报错", () => {
    expect(dubboConfigProblems({ parameter_types: ["int"], args: [1, 2] })).toContain("config.args 有 2 个，parameter_types 有 1 个，两者必须一一对应");
  });
  it("合法配置 → 无问题", () => {
    expect(dubboConfigProblems({ registry: "dubbo://1.2.3.4:20880", parameter_types: ["java.lang.String"], args: ["x"] })).toEqual([]);
  });
});