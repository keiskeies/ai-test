// debugRows.ts 的纯函数单测（T17）：后端 UiDebugOut 行形状的换算件。
// 断言行透传是 R108 的复用契约：DebugPanel 读的就是 {type,passed,expected,actual,error,path}，
// 这里改写或丢键都会让断言卡静默变成「期望 null」。
import { describe, expect, it } from "vitest";
import { artifactName, assertionRows, cmdRows, shotsByCommand, shotsByStep } from "./debugRows";

describe("artifactName", () => {
  it("ref 的目录前缀剥掉，取回文件名", () => {
    expect(artifactName("8f2c/shot-1.png")).toBe("shot-1.png");
  });
  it("没有斜杠就原样返回", () => {
    expect(artifactName("shot-1.png")).toBe("shot-1.png");
  });
});

describe("shotsByStep", () => {
  const arts = [
    { kind: "SCREENSHOT", step_key: "u3", ref: "r/shot-a.png", bytes: 10, reason: "命令失败自动截图" },
    { kind: "DOM", step_key: "u3", ref: "r/dom-a.html", bytes: 20, reason: "命令失败自动 DOM 快照" },
    { kind: "SCREENSHOT", step_key: "u3", ref: "r/shot-b.png", bytes: 30, reason: "整案终态截图" },
    { kind: "SCREENSHOT", step_key: "u1", ref: "r/shot-c.png", bytes: 5, reason: "screenshot 命令" },
  ];
  it("按命令 id 归组、只收 SCREENSHOT、保持顺序", () => {
    const m = shotsByStep(arts);
    expect(Object.keys(m).sort()).toEqual(["u1", "u3"]);
    expect(m.u3.map((s) => s.name)).toEqual(["shot-a.png", "shot-b.png"]);
    expect(m.u3[0].reason).toBe("命令失败自动截图");
  });
  it("对畸形输入不抛：ref 非串/缺键的行跳过", () => {
    const m = shotsByStep([
      { kind: "SCREENSHOT", step_key: "u1", ref: "", bytes: 0 },
      { kind: "SCREENSHOT", ref: "r/x.png", bytes: 0 },
    ] as never);
    expect(m["?"][0].name).toBe("x.png"); // step_key 缺失归到 "?"，不静默丢证据
    expect(m.u1).toBeUndefined();
  });
});

describe("shotsByCommand（T19：报告侧制品摘要按命令 id 归位）", () => {
  it("独立运行形状：step_key 就是命令 id，无 command 键 → 原样归位", () => {
    const m = shotsByCommand([
      { kind: "SCREENSHOT", step_key: "u3", ref: "r/a.png", bytes: 1, reason: "命令失败自动截图" },
      { kind: "DOM", step_key: "u3", ref: "r/b.html", bytes: 1 },
    ]);
    expect(Object.keys(m)).toEqual(["u3"]);
    expect(m.u3[0].reason).toBe("命令失败自动截图");
  });
  it("场景内形状：step_key 是画布步骤 key，command 键才是命令 id → 按 command 归位", () => {
    const m = shotsByCommand([
      { kind: "SCREENSHOT", step_key: "uin", command: "u3", ref: "r/a.png", bytes: 1 },
      { kind: "SCREENSHOT", step_key: "uin", ref: "r/no-cmd.png", bytes: 1 }, // 缺 command → 回落 step_key，不丢
    ]);
    expect(m.u3[0].name).toBe("a.png");
    expect(m.uin[0].name).toBe("no-cmd.png");
  });
  it("空/畸形不抛：ref 非串跳过，缺 step_key 归 '?'", () => {
    expect(shotsByCommand([])).toEqual({});
    const m = shotsByCommand([
      null as never,
      { kind: "SCREENSHOT", command: "u2" } as never, // ref 非串 → 跳过
      { kind: "SCREENSHOT", ref: "r/x.png", bytes: 0, command: "" } as never, // command 空串 → 回落 step_key 缺失 = "?"
    ]);
    expect(m["?"][0].name).toBe("x.png");
    expect(Object.keys(m)).toEqual(["?"]);
  });
});

describe("assertionRows", () => {
  it("R108 行形状原样透传，跨命令保序", () => {
    const rows = assertionRows([
      { id: "u1", assertions: [{ type: "assert_text", passed: true, expected: "A", actual: "A", error: null, path: "#t" }] },
      { id: "u2", assertions: [] },
      { id: "u3", assertions: [{ type: "assert_text", passed: false, expected: "B", actual: "C", error: null, path: "css:#t" }] },
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toEqual({ type: "assert_text", passed: false, expected: "B", actual: "C", error: null, path: "css:#t" });
  });
  it("assertions 缺失/非数组都不抛", () => {
    expect(assertionRows([{ id: "u1" }, null as never, { id: "u2", assertions: "nope" }])).toEqual([]);
  });
});

describe("cmdRows", () => {
  it("正常行逐键给渲染面", () => {
    const rows = cmdRows([{ id: "u1", type: "open", status: "pass", message: "打开 x", elapsed_ms: 12, assertions: [] }]);
    expect(rows[0]).toEqual({ id: "u1", type: "open", status: "pass", message: "打开 x", elapsed_ms: 12, assertions: 0 });
  });
  it("缺 id 的畸形行也给出行（?N），status 缺失按 error（宁可说没跑成）", () => {
    const rows = cmdRows([{}, { id: "", type: "x" }] as never);
    expect(rows[0].id).toBe("?1");
    expect(rows[0].status).toBe("error");
    expect(rows[1].id).toBe("?2");
  });
});
