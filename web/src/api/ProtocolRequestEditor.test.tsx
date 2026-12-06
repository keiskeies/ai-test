// 表驱动重构的**行为不变证明**（计划 §5.3）：重构前 ProtocolRequestEditor 是两条 if 分支，
// 锚点是测试与产品契约唯一稳定的抓手。这里把 tcp / sql 渲染出的 data-testid 集合逐字钉死，
// 谁在重构中丢了锚点、改了 id 拼法，这条当场红。
//
// 断言用的是「集合相等」而不是「包含」：多出一个没人要的锚点同样是回归（它会让
// e2e/PropsPanel 的 getByTestId 命中错元素）。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

// 断言行编辑器不是本文件要证明的东西（它有自己的一份实现与测试）；桩掉可让锚点集合
// 只反映「协议字段」，一条断言就能说清「字段没丢也没多」。
vi.mock("./AssertionEditor", () => ({
  default: (p: { prefix: string }) => <div data-testid={p.prefix + "-assert-stub"} />,
}));

import ProtocolRequestEditor from "./ProtocolRequestEditor";

function ids(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll("[data-testid]"))
    .map((el) => el.getAttribute("data-testid") ?? "")
    .sort();
}

function mount(protocol: string, value: Record<string, unknown> = {}) {
  const onChange = vi.fn();
  const utils = render(
    <ProtocolRequestEditor protocol={protocol} value={value} onChange={onChange} />,
  );
  return { ...utils, onChange };
}

describe("ProtocolRequestEditor 锚点集合（重构不变）", () => {
  beforeEach(() => cleanup());

  it("tcp：默认态锚点 = 8 个字段 + 编辑器 + 断言桩", () => {
    const { container } = mount("tcp");
    expect(ids(container)).toEqual([
      "proto-assert-stub",
      "proto-editor",
      "proto-tcp-connect-timeout",
      "proto-tcp-encoding",
      "proto-tcp-host",
      "proto-tcp-max-bytes",
      "proto-tcp-payload",
      "proto-tcp-port",
      "proto-tcp-read-mode",
      "proto-tcp-read-timeout",
    ]);
  });

  it("tcp：read_mode=bytes 才出现读取字节数（条件字段不多不少）", () => {
    const { container } = mount("tcp", { read_mode: "bytes" });
    expect(ids(container)).toContain("proto-tcp-read-bytes");
    cleanup();
    const again = mount("tcp", { read_mode: "one" });
    expect(ids(again.container)).not.toContain("proto-tcp-read-bytes");
  });

  it("sql：锚点 = 6 个字段 + 编辑器 + 断言桩", () => {
    const { container } = mount("sql");
    expect(ids(container)).toEqual([
      "proto-assert-stub",
      "proto-editor",
      "proto-sql-commit",
      "proto-sql-data-source",
      "proto-sql-max-rows",
      "proto-sql-params",
      "proto-sql-text",
      "proto-sql-timeout",
    ]);
  });

  it("未登记协议：只画提示，不画假控件", () => {
    // 举例从 dubbo 换成 kafka：D406 起 dubbo 已有字段表（上面那条钉着），
    // 这里要的只是一个「确实还没开放」的协议值。
    const { container, getByText } = mount("kafka");
    expect(getByText("该协议尚未开放编辑器")).toBeTruthy();
    expect(ids(container)).toEqual(["proto-assert-stub", "proto-editor"]);
  });

  it("websocket：锚点 = 8 个字段（请求头表空态只露「添加一行」，count 仅 count 模式出现）", () => {
    const { container } = mount("websocket");
    expect(ids(container)).toEqual([
      "proto-assert-stub",
      "proto-editor",
      "proto-ws-close-after",
      "proto-ws-headers-add",
      "proto-ws-receive-mode",
      "proto-ws-receive-timeout",
      "proto-ws-send",
      "proto-ws-subprotocols",
      "proto-ws-url",
    ]);
    cleanup();
    const counted = mount("websocket", { receive: { mode: "count" } });
    expect(ids(counted.container)).toContain("proto-ws-receive-count");
  });

  it("websocket：receive 嵌套写回不冲掉同层字段（点号路径逐字段更新）", () => {
    const { container, onChange } = mount("websocket",
      { url: "ws://h/p", receive: { mode: "count", count: 3, timeout_ms: 800 } });
    const send = container.querySelector('[data-testid="proto-ws-send"]') as HTMLTextAreaElement;
    fireEvent.change(send, { target: { value: "PING" } });
    expect(onChange).toHaveBeenLastCalledWith({
      url: "ws://h/p",
      receive: { mode: "count", count: 3, timeout_ms: 800 },
      send: "PING",
    });
  });

  it("ssh：锚点 = 6 个常显字段；PTY 关闭时不画 term/cols/rows", () => {
    const { container } = mount("ssh");
    expect(ids(container)).toEqual([
      "proto-assert-stub",
      "proto-editor",
      "proto-ssh-command",
      "proto-ssh-connection",
      "proto-ssh-pty-enabled",
      "proto-ssh-read-until",
      "proto-ssh-timeout",
    ]);
    cleanup();
    const withPty = mount("ssh", { pty: { enabled: true } });
    expect(ids(withPty.container)).toEqual([
      "proto-assert-stub",
      "proto-editor",
      "proto-ssh-command",
      "proto-ssh-connection",
      "proto-ssh-pty-cols",
      "proto-ssh-pty-enabled",
      "proto-ssh-pty-rows",
      "proto-ssh-pty-term",
      "proto-ssh-read-until",
      "proto-ssh-timeout",
    ]);
  });

  it("ssh：命令写回不丢 pty 嵌套（点号路径逐字段更新）", () => {
    const { container, onChange } = mount("ssh",
      { connection: "c1", pty: { enabled: true, term: "vt100", cols: 100, rows: 30 } });
    const cmd = container.querySelector('[data-testid="proto-ssh-command"]') as HTMLTextAreaElement;
    fireEvent.change(cmd, { target: { value: "uptime" } });
    expect(onChange).toHaveBeenLastCalledWith({
      connection: "c1",
      pty: { enabled: true, term: "vt100", cols: 100, rows: 30 },
      command: "uptime",
    });
  });

  it("mqtt：锚点 = 7 个常显字段（wait.timeout_ms 是点号路径）", () => {
    const { container } = mount("mqtt");
    expect(ids(container)).toEqual([
      "proto-assert-stub",
      "proto-editor",
      "proto-mqtt-connection",
      "proto-mqtt-operation",
      "proto-mqtt-payload",
      "proto-mqtt-payload-encoding",
      "proto-mqtt-qos",
      "proto-mqtt-retain",
      "proto-mqtt-topic",
      "proto-mqtt-wait-timeout",
    ]);
  });

  it("mqtt：qos 走 number 而不是 select——下拉会把 \"1\" 写回字符串，后端 Literal[0,1,2] 直接 422", () => {
    const { container, onChange } = mount("mqtt", { connection: "m1", topic: "a" });
    const qos = container.querySelector('[data-testid="proto-mqtt-qos"]') as HTMLInputElement;
    fireEvent.change(qos, { target: { value: "2" } });
    expect(onChange).toHaveBeenLastCalledWith({ connection: "m1", topic: "a", qos: 2 });
  });

  it("mqtt：改载荷不动 wait 嵌套（点号路径逐字段写回）", () => {
    const { container, onChange } = mount("mqtt",
      { connection: "m1", topic: "a", wait: { timeout_ms: 1000 } });
    const payload = container.querySelector('[data-testid="proto-mqtt-payload"]') as HTMLTextAreaElement;
    fireEvent.change(payload, { target: { value: "hi" } });
    expect(onChange).toHaveBeenLastCalledWith({
      connection: "m1", topic: "a", wait: { timeout_ms: 1000 }, payload: "hi",
    });
  });

  it("amqp：默认态 10 个字段；声明拓扑关闭时不画类型/绑定", () => {
    const { container } = mount("amqp");
    expect(ids(container)).toEqual([
      "proto-amqp-connection",
      "proto-amqp-content-type",
      "proto-amqp-correlation-id",
      "proto-amqp-declare-enabled",
      "proto-amqp-exchange",
      "proto-amqp-headers",
      "proto-amqp-operation",
      "proto-amqp-payload",
      "proto-amqp-queue",
      "proto-amqp-routing-key",
      "proto-amqp-wait-timeout",
      "proto-assert-stub",
      "proto-editor",
    ]);
    cleanup();
    const declared = mount("amqp", { declare: { enabled: true } });
    const declaredIds = ids(declared.container);
    expect(declaredIds).toContain("proto-amqp-declare-type");
    // 绑定开关只在「声明了交换机」时才有意义
    expect(declaredIds).not.toContain("proto-amqp-declare-bind");
    cleanup();
    const bound = mount("amqp", { exchange: "ex", declare: { enabled: true } });
    expect(ids(bound.container)).toContain("proto-amqp-declare-bind");
  });

  it("dubbo：默认态 10 个字段（registry / 接口 / 方法 / 参数类型 / 参数数组 …）", () => {
    const { container } = mount("dubbo");
    expect(ids(container)).toEqual([
      "proto-assert-stub",
      "proto-dubbo-args",
      "proto-dubbo-attachments",
      "proto-dubbo-group",
      "proto-dubbo-interface",
      "proto-dubbo-method",
      "proto-dubbo-parameter-types",
      "proto-dubbo-registry",
      "proto-dubbo-serialization",
      "proto-dubbo-service-version",
      "proto-dubbo-timeout",
      "proto-editor",
    ]);
  });

  it("dubbo：args 是数组字段，写对象要报错且不回写", () => {
    const { container, onChange } = mount("dubbo");
    const box = container.querySelector('[data-testid="proto-dubbo-args"]') as HTMLTextAreaElement;
    // 空态显示 []（数组字段的缺省文本，不是 {}）
    expect(box.value).toBe("[]");
    fireEvent.change(box, { target: { value: '{"a":1}' } });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: '["world", 3]' } });
    expect(onChange).toHaveBeenLastCalledWith({ args: ["world", 3] });
  });

  it("dubbo：parameter_types 按逗号拆成数组（空输入 = 空数组）", () => {
    const { container, onChange } = mount("dubbo");
    const box = container.querySelector('[data-testid="proto-dubbo-parameter-types"]') as HTMLInputElement;
    fireEvent.change(box, { target: { value: "java.lang.String, int" } });
    expect(onChange).toHaveBeenLastCalledWith({ parameter_types: ["java.lang.String", "int"] });
  });

  it("testIdPrefix 仍然整体前置（用例覆盖层与定义页共用同一套字段）", () => {
    const { container } = render(
      <ProtocolRequestEditor protocol="tcp" value={{}} onChange={() => {}} testIdPrefix="ov" />,
    );
    expect(ids(container)).toContain("ov-tcp-host");
    expect(ids(container)).not.toContain("proto-tcp-host");
  });
});

describe("ProtocolRequestEditor 写回口径（重构不变）", () => {
  beforeEach(() => cleanup());

  it("number 清空写回默认值（max_bytes → 65536）", () => {
    const a = mount("tcp");
    const maxBytes = a.container.querySelector('[data-testid="proto-tcp-max-bytes"]') as HTMLInputElement;
    fireEvent.change(maxBytes, { target: { value: "" } });
    expect(a.onChange).toHaveBeenLastCalledWith({ max_bytes: 65536 });
  });

  it("read_bytes 无默认值：填入真值按数字回写", () => {
    const b = mount("tcp", { read_mode: "bytes" });
    const readBytes = b.container.querySelector('[data-testid="proto-tcp-read-bytes"]') as HTMLInputElement;
    // 空值态下 antd InputNumber 不再发 change（内部态已空），「清空」走的是同一行
    // `next ?? def`，其分支已由上面的 max_bytes 覆盖，这里只钉「有值 → 数字」。
    fireEvent.change(readBytes, { target: { value: "5" } });
    expect(b.onChange).toHaveBeenLastCalledWith({ read_mode: "bytes", read_bytes: 5 });
  });

  it("commit 缺省即勾选（sql 的默认是允许写入）", () => {
    const { container } = mount("sql");
    const sw = container.querySelector('[data-testid="proto-sql-commit"]');
    expect(sw?.getAttribute("aria-checked")).toBe("true");
  });

  it("json 字段：非法 JSON 不回写，合法对象回写解析值", () => {
    const { container, onChange } = mount("sql", { params: { id: 1 } });
    const box = container.querySelector('[data-testid="proto-sql-params"]') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "{oops" } });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: '{"id":2}' } });
    expect(onChange).toHaveBeenLastCalledWith({ params: { id: 2 } });
  });
});
