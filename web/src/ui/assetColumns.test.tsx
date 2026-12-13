// 公共列模板的口径测试（F-14）。
//
// 这里只钉**模板自己**承诺的东西：哨兵、换算、不画秒、默认收起、查不到码位原样出。
// 各页的渲染形状（哪些列出现、按什么顺序、权限门控）归各页自己的测试文件，
// 不在这里重测一遍 —— 那只会得到「同一个行为两处钉、改一处忘另一处」的假绿。
// 之所以必须单独有这份文件：模板被四个文件吃，某一页的测试全绿而模板被改坏
// （比如把 `?? "—"` 写成 `?? ""`）时，只有这份文件会当场红，而且红在**真正被改坏**那一行。
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  ASSET_OPS_FIXED, ASSET_OPS_TITLE, ASSET_OPS_WIDTH,
  PRIO_COLOR, assetPriorityColumn, assetTimeCell, assetUpdatedColumn,
} from "./assetColumns";

// 列的 render 是 antd 签名 (value, row)，这里直接调它拿元素，不借整张表渲染 ——
// 借表渲染就把 AdminTable/ProTable 也测进来了，那些门已经有自己的测试文件。
// 两次 cast 都要过 `unknown`：`AssetColumn` 的真实形状是 antd 的列联合类型
// （`ColumnsType<R>[number]`，含没有 dataIndex/render 的分组列分支），绕过去比把它写全便宜。
const pick = (col: unknown): Record<string, unknown> => col as Record<string, unknown>;
const cell = (col: unknown) => pick(col) as unknown as { render: (v: unknown, r: unknown) => React.ReactElement };

/** 直接渲一个单元格返回值。 */
function show(el: React.ReactElement): HTMLElement {
  const { container } = render(el);
  return container;
}

describe("assetTimeCell（D8：时间列唯一的换算出口）", () => {
  it("不画秒：到分钟为止", () => {
    expect(assetTimeCell("2026-11-16T10:00:59+00:00")).toBe("2026-11-16 18:00");
  });
  it("空值画全角破折号，不画 0/空串/null 字样（哨兵不能与「有值」混）", () => {
    expect(assetTimeCell(null)).toBe("—");
    expect(assetTimeCell(undefined)).toBe("—");
    expect(assetTimeCell("")).toBe("—");
  });
});

describe("assetUpdatedColumn（D8：key 全站是 upd，默认收起）", () => {
  const col = () => assetUpdatedColumn<{ updated_at?: string | null }>({
    get: (r) => r.updated_at, width: 150,
  });

  it("key/dataIndex/title 与五站现有形状逐字一致", () => {
    const c = pick(col());
    expect(c.title).toBe("更新时间");
    expect(c.key).toBe("upd");
    expect(c.dataIndex).toBe("updated_at");
    expect(c.width).toBe(150);
  });

  it("默认 defaultHidden —— 计划 F-14「更新时间默认隐藏」由模板表述一次", () => {
    expect(pick(col()).defaultHidden).toBe(true);
  });

  it("defaultHidden: false 是显式豁免（场景页现状：可见 + 窄屏收）", () => {
    const c = pick(assetUpdatedColumn<{ updated_at?: string | null }>({
      get: (r) => r.updated_at, width: 132, defaultHidden: false,
    }));
    expect(c.defaultHidden).toBeUndefined();
  });

  // 场景页的更新时间列带 testid，而 testid 是冻结口径（简报硬约束）⇒ 模板不许把锚点抽掉。
  // 这条钉的是「传了才画、且不画进别人的格子里」，与下面 priority 那条同一手法。
  it("testId 只有传了才画：场景页的 scene-updated 锚点不许被模板吃掉", () => {
    const withId = show(cell(assetUpdatedColumn<{ updated_at?: string | null }>({
      get: (r) => r.updated_at, width: 132, defaultHidden: false, testId: "scene-updated",
    })).render(undefined, { updated_at: "2026-11-16T10:00:59+00:00" }));
    expect(withId.querySelector('[data-testid="scene-updated"]')).not.toBeNull();
    expect(withId.textContent).toBe("2026-11-16 18:00");
    const plain = show(cell(assetUpdatedColumn<{ updated_at?: string | null }>({
      get: (r) => r.updated_at, width: 150,
    })).render(undefined, { updated_at: null }));
    expect(plain.querySelector("[data-testid]"), "另三站原先没有这枚 testid，模板不许凭空造").toBeNull();
  });

  it("格子里没值时画「—」，不画 undefined/null 字样", () => {
    const html = show(cell(col()).render(undefined, { updated_at: null }));
    expect(html.textContent).toBe("—");
  });
});

describe("assetPriorityColumn / PRIO_COLOR（D10：三站逐字重复的配色表）", () => {
  it("四档配色按 P0→红、P3→无底色排（表内容一旦被改，三站同时变，故必须钉死）", () => {
    expect(PRIO_COLOR).toEqual({ P0: "red", P1: "volcano", P2: "blue", P3: "default" });
  });

  it("key 由调用方给（统一 key 会改掉 localStorage 里已存的列偏好形状），宽度默认 80（D10：三站实测都是 80）", () => {
    expect(pick(assetPriorityColumn({ key: "prio" })).key).toBe("prio");
    expect(pick(assetPriorityColumn({ key: "priority" })).key).toBe("priority");
    expect(pick(assetPriorityColumn({ key: "prio" })).dataIndex).toBe("priority");
    expect(pick(assetPriorityColumn({ key: "prio" })).width).toBe(80);
  });

  it("查不到的码位原样输出、底色落 default —— 词表纪律：不现编中文", () => {
    const el = show(cell(assetPriorityColumn({ key: "prio" })).render("P9", {}));
    expect(el.textContent).toBe("P9");
    // antd 只给有颜色的 Tag 加颜色类：P0 有、P9 没有 ⇒ 「查不到落 default」这条真被画出来了。
    const known = show(cell(assetPriorityColumn({ key: "prio" })).render("P0", {}));
    expect(known.querySelector(".ant-tag")?.className).toContain("ant-tag-red");
    expect(el.querySelector(".ant-tag")?.className).not.toContain("ant-tag-red");
  });

  it("testId 只有传了才画（另两站的测试按文本查，不能凭空多出一枚 testid）", () => {
    const withId = show(cell(assetPriorityColumn<{ p: string }>({
      key: "prio", testId: (r) => "scene-prio-" + r.p,
    })).render("P1", { p: "P1" }));
    expect(withId.querySelector('[data-testid="scene-prio-P1"]')).not.toBeNull();
    const plain = show(cell(assetPriorityColumn({ key: "prio" })).render("P1", {}));
    expect(plain.querySelector("[data-testid]")).toBeNull();
  });

  it("defaultHidden 默认不写（uiCases/adbCases 两站的优先级在首屏）、传 true 才收起（场景页）", () => {
    expect(pick(assetPriorityColumn({ key: "priority" })).defaultHidden).toBeUndefined();
    expect(pick(assetPriorityColumn({ key: "prio", defaultHidden: true })).defaultHidden).toBe(true);
    expect(pick(assetPriorityColumn({ key: "prio", defaultHidden: false })).defaultHidden).toBeUndefined();
  });
});

describe("操作列三个数（D9：五站逐字相同的一行）", () => {
  it("title 空串 / 宽 96 / 右钉 —— 各页只写这三个常量，谁漂了就一起漂", () => {
    expect(ASSET_OPS_TITLE).toBe("");
    // 96 还被 product.contract.test.ts 的「key:"ops" 列宽 ≤120」看着；写一处就不会有站漂过线。
    expect(ASSET_OPS_WIDTH).toBeLessThanOrEqual(120);
    expect(ASSET_OPS_WIDTH).toBe(96);
    expect(ASSET_OPS_FIXED).toBe("right");
  });
});
