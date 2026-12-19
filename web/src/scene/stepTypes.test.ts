// stepTypes.ts 场景步骤类型元数据单测（收敛测试债①：场景画布 kind 元数据，零直接测试）。
// 钉住：KINDS 白名单、kindMeta 的域色/标签/图标映射、容器 children/branches 语义、
// defaultConfigFor 各 kind 的可保存底稿、未知 kind 的可读兜底。
import { describe, expect, it } from "vitest";
import {
  KINDS, CONTAINER_KINDS, REF_KINDS, REF_REQUIRED_KINDS, LOOP_KINDS,
  kindMeta, ELSE_COND, MAX_DEPTH,
} from "./stepTypes";

describe("KINDS 白名单与分组常量", () => {
  it("KINDS 含全部已知 kind（含 W1 新 6 个）", () => {
    for (const k of ["api_case", "http_direct", "loop", "if", "transaction", "customize", "jdbc_pre", "jsr223_post"]) {
      expect(KINDS).toContain(k);
    }
  });
  it("CONTAINER_KINDS 是走 children/branches 的串行容器", () => {
    expect(CONTAINER_KINDS).toContain("group");
    expect(CONTAINER_KINDS).toContain("transaction");
    expect(CONTAINER_KINDS).toContain("if");
  });
  it("REF_REQUIRED_KINDS = REF_KINDS + scenario", () => {
    expect([...REF_REQUIRED_KINDS].sort()).toEqual([...REF_KINDS, "scenario"].sort());
  });
  it("LOOP_KINDS = loop + foreach", () => {
    expect([...LOOP_KINDS].sort()).toEqual(["foreach", "loop"].sort());
  });
});

describe("kindMeta：域色/标签/图标映射", () => {
  it("api_case → api 域 + API 用例标签", () => {
    const m = kindMeta("api_case");
    expect(m.domain).toBe("api");
    expect(m.label).toBe("API 用例");
    expect(m.icon).toBe("api");
  });
  it("http_direct → logic 域 + HTTP 直连标签", () => {
    const m = kindMeta("http_direct");
    expect(m.domain).toBe("logic");
    expect(m.label).toBe("HTTP 直连");
  });
  it("scenario → pilot 域", () => {
    expect(kindMeta("scenario").domain).toBe("pilot");
  });
  it("容器 kind 标 containerKind：if=branches，其余=children", () => {
    expect(kindMeta("if").containerKind).toBe("branches");
    expect(kindMeta("group").containerKind).toBe("children");
    expect(kindMeta("loop").containerKind).toBe("children");
  });
  it("非容器 kind 无 containerKind", () => {
    expect(kindMeta("http_direct").containerKind).toBeUndefined();
  });
  it("未知 kind 保留原文 + 可读兜底（不抛错）", () => {
    const m = kindMeta("unknown_kind");
    expect(m.kind).toBe("unknown_kind");
    expect(m.label).toBe("unknown_kind");
    expect(m.icon).toBe("step");
  });
});

describe("defaultConfigFor：各 kind 的可保存底稿", () => {
  it("引用类 kind 底稿带空 ref", () => {
    expect(kindMeta("api_case").defaultConfig()).toEqual({ ref: "" });
  });
  it("http_direct 底稿带 method/url", () => {
    expect(kindMeta("http_direct").defaultConfig()).toMatchObject({ method: "GET", url: "" });
  });
  it("if 底稿带 else 分支", () => {
    const cfg = kindMeta("if").defaultConfig() as { branches: { cond: string }[] };
    expect(cfg.branches[0].cond).toBe(ELSE_COND);
  });
  it("loop 底稿带 mode/max_iter", () => {
    expect(kindMeta("loop").defaultConfig()).toMatchObject({ mode: "count", max_iter: 5 });
  });
  it("未知 kind 底稿 = 空对象", () => {
    expect(kindMeta("unknown_kind").defaultConfig()).toEqual({});
  });
  it("每次调用返回新对象（不共享引用）", () => {
    const a = kindMeta("http_direct").defaultConfig();
    const b = kindMeta("http_direct").defaultConfig();
    expect(a).not.toBe(b);
  });
});

describe("常量边界", () => {
  it("MAX_DEPTH 是正整数（画布嵌套上限）", () => {
    expect(MAX_DEPTH).toBeGreaterThan(0);
  });
});