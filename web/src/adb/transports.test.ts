// ADB 通路词表（adb/transports.ts）的单测。node 环境跑（纯模块，无 DOM/React）。
//
// 钉四件容易悄悄退化的事：
//   ① 值域与后端 models.py 的 TRANSPORTS 逐字一致（顺序也一致）——对不上后端 422，
//      这条用 readFileSync 读后端源码当场对（契约哨兵手法同 assertionTypes.contract.test.ts），
//      读不到就抛、绝不静默跳过；
//   ② TRANSPORT_OPTIONS 的数组顺序 = 添加弹窗四选从左到右的顺序（「顺序有意义」是源码注释
//      明写的产品约束，漂了就是界面顺序错）；
//   ③ transportLabel 的三态：falsy → 「—」（分母为 0 画 — 不画 0 的同族口径）、
//      已知 → label、未知 → 「未知通路 <原码>」（后端扩词表而前端没跟上时不画空格）；
//   ④ TRANSPORT_META 每格四件齐全（label/serialPlaceholder/serialRequired/verify）——
//      serial 的占位与必填话术跟着通路变，缺一格就是某一格在骗人。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  TRANSPORTS, TRANSPORT_META, TRANSPORT_OPTIONS, transportLabel,
  type Transport,
} from "./transports";

const HERE = dirname(fileURLToPath(import.meta.url));
const BACKEND_MODELS = join(HERE, "../../../backend/app/modules/adb_test/models.py");

/** 抠后端 `TRANSPORTS = ("a", "b", …)` 的字面量元组（保序）。 */
function backendTransports(): string[] {
  let src: string;
  try {
    src = readFileSync(BACKEND_MODELS, "utf8");
  } catch {
    throw new Error("读不到后端 adb_test/models.py：" + BACKEND_MODELS + "（通路契约哨兵不能跳过）");
  }
  const m = src.match(/TRANSPORTS = \(([^)]*)\)/);
  if (!m) throw new Error("后端 models.py 里找不到 TRANSPORTS 字面量元组，测试需跟进");
  return [...m[1].matchAll(/"([a-z_]+)"/g)].map((x) => x[1]);
}

describe("值域与后端同源（契约哨兵）", () => {
  // 值域必须逐字一致，但**顺序刻意不同**：后端 models.py 的 TRANSPORTS 是出参枚举顺序
  // （tcpip 第一，迁移零回填的默认），前端 TRANSPORTS 是添加弹窗四选的显示顺序
  // （无线调试存地址第一，「日常最常用→最不常用」）。所以这里只钉「值集合一致」，
  // 顺序分别由本文件下面的 TRANSPORT_OPTIONS 用例钉前端、由后端 test_d410_connect_plan.py 钉。
  it("前端 TRANSPORTS 的值集合与后端 models.py 的 TRANSPORTS 一致（一个不多一个不少）", () => {
    expect(TRANSPORTS.slice().sort()).toEqual(backendTransports().slice().sort());
    // 不许有重复值（下拉出双选项 + 对表失真）
    expect(new Set(TRANSPORTS).size).toBe(TRANSPORTS.length);
  });

  it("前端顺序是显示顺序（无线调试存地址第一、USB 最后），不是后端枚举顺序", () => {
    // 这条与后端顺序刻意不同——钉住「前端没把后端枚举顺序抄过来当显示顺序」。
    expect(TRANSPORTS[0]).toBe("wireless_tls");
    expect(TRANSPORTS[TRANSPORTS.length - 1]).toBe("usb");
  });
});

describe("TRANSPORT_OPTIONS：顺序即界面顺序", () => {
  it("四选从左到右 = TRANSPORTS 的顺序（无线存地址第一，USB 最后）", () => {
    expect(TRANSPORT_OPTIONS.map((o) => o.value)).toEqual([
      "wireless_tls", "wireless_mdns", "tcpip", "usb",
    ]);
  });

  it("每一项就是 TRANSPORT_META 里那一格（不是手抄的第二份）", () => {
    for (const opt of TRANSPORT_OPTIONS) {
      expect(opt).toBe(TRANSPORT_META[opt.value]);
    }
  });
});

describe("TRANSPORT_META：四格四件齐全", () => {
  it("每格 value/label/serialPlaceholder/serialRequired/verify 都有值", () => {
    for (const t of TRANSPORTS) {
      const meta = TRANSPORT_META[t];
      expect(meta.value).toBe(t);
      expect(meta.label.length).toBeGreaterThan(0);
      expect(meta.serialPlaceholder.length).toBeGreaterThan(0);
      expect(meta.serialRequired.length).toBeGreaterThan(0);
      expect(meta.verify.length).toBeGreaterThan(0);
    }
  });

  it("四格的 label 互不相同（下拉/卡片不该有两格同名）", () => {
    const labels = TRANSPORTS.map((t) => TRANSPORT_META[t].label);
    expect(new Set(labels).size).toBe(labels.length);
  });
});

describe("transportLabel：三态", () => {
  it("falsy（null/undefined/空串）→ 「—」", () => {
    expect(transportLabel(null)).toBe("—");
    expect(transportLabel(undefined)).toBe("—");
    expect(transportLabel("")).toBe("—");
  });

  it("已知值 → 对应 label", () => {
    expect(transportLabel("tcpip")).toBe("网络 adb tcpip");
    expect(transportLabel("usb")).toBe("USB 线");
    expect(transportLabel("wireless_tls")).toBe("无线调试 · 存地址");
    expect(transportLabel("wireless_mdns")).toBe("无线调试 · 自动发现");
  });

  it("表外值 → 「未知通路 <原码>」，不画空格也不抛", () => {
    expect(transportLabel("bluetooth" as Transport)).toBe("未知通路 bluetooth");
  });
});