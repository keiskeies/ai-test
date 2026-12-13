// C-2 的**判据**：命令行「类型」列与断言卡的 type 该出哪个中文。
//
// 为什么单独钉这两个纯函数：UI 与 ADB 是**同一个调试壳**（ui/CaseDebugPanel.tsx）、
// 同一张断言卡（api/DebugPanel.tsx），而两张命令表有四个同名 type，其中
// `assert_element` 在 UI 叫「断言元素」、在 ADB 叫「断言控件」（实测另三个逐字相同）。
// 域判据写错 = 给一半的步骤贴错名字 = **主动说错**，比留生码更坏。
//
// 这里也钉住一段历史口径，防止有人「优化」回去：早先的实现取两域中文名的**交集**
// （两域说法不同就不翻），后果是 assert_element 在 UI 面板也退回原码，而同屏的
// open/click 都是中文 —— 半生不熟的一列。现在的口径是「调用方报域，壳按域查表」。
//
// node 环境（vitest.config.ts 只把 *.test.tsx 丢进 jsdom）：本文件一条都不碰排版。
import { describe, expect, it } from "vitest";
import { cmdLabel, cmdTableFor } from "./debugRows";
import { LABELS as UI_CMD_LABELS } from "./commands";
import { LABELS as ADB_CMD_LABELS } from "../adb/commands";

describe("cmdTableFor：域决定表，认不出的域退空表", () => {
  it("ui_case → UI 表，adb_case → ADB 表（各就各位）", () => {
    expect(cmdTableFor("ui_case")).toBe(UI_CMD_LABELS);
    expect(cmdTableFor("adb_case")).toBe(ADB_CMD_LABELS);
  });

  it("认不出的 kind（老数据 / 新域）给空表：于是 cmdLabel 一律退原码，不猜域", () => {
    expect(cmdLabel("api_case", "assert_element")).toBe("assert_element");
    expect(cmdLabel(null, "open")).toBe("open");
    expect(cmdLabel(undefined, "open")).toBe("open");
  });

  it("空表是同一个共享对象（调用点按 kind 记忆才不会每次重建）", () => {
    expect(cmdTableFor("nope")).toBe(cmdTableFor("also_nope"));
  });
});

describe("cmdLabel：本域查得到出中文，查不到出原码", () => {
  it("同名不同话的键**各按本域**出话 —— 这正是按域查表的存在理由", () => {
    expect(cmdLabel("ui_case", "assert_element")).toBe("断言元素");
    expect(cmdLabel("adb_case", "assert_element")).toBe("断言控件");
  });

  it("两域独有的 type 在别的域里查不到 → 原码（不串域）", () => {
    expect(cmdLabel("ui_case", "click_xy")).toBe("click_xy"); // ADB 独有
    expect(cmdLabel("adb_case", "open")).toBe("open"); // UI 独有
  });

  it("表外的值原样返回（后端加命令 / 老数据），空串也不编一个词", () => {
    expect(cmdLabel("adb_case", "drag_v2")).toBe("drag_v2");
    expect(cmdLabel("ui_case", "")).toBe("");
  });

  it("前提还在：两表确实存在「同名不同话」的键，否则本判据空转", () => {
    const amb = Object.keys(UI_CMD_LABELS)
      .filter((k) => k in ADB_CMD_LABELS && UI_CMD_LABELS[k] !== ADB_CMD_LABELS[k]);
    expect(amb.length).toBeGreaterThan(0);
    for (const k of amb) {
      expect(cmdLabel("ui_case", k)).toBe(UI_CMD_LABELS[k]);
      expect(cmdLabel("adb_case", k)).toBe(ADB_CMD_LABELS[k]);
    }
  });
});
