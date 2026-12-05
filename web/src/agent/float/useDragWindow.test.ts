// 窗口落位的夹取规则（2026-12-04 悬浮窗）。纯函数，视口当参数传进来——
// 所以这些数字不依赖测试环境是 1024 还是 1440，换机器不会假红。
//
// 这里钉的全是「窗口回不来」的坏形状：拖到只剩一条边、拖出视口下方、尺寸超过屏幕。
// 一个回不来的窗，用户唯一的办法是清 localStorage——那不算设计。
import { describe, expect, it } from "vitest";
import { DEFAULT_GEO, MIN_H, MIN_W } from "../store";
import { resizeGeo, resolveGeo } from "./useDragWindow";

const VW = 1440;
const VH = 900;
const EDGE = 8;
const KEEP = 80;

describe("resolveGeo", () => {
  it("没拖过（x/y 为负）→ 按视口落右下角，并给悬浮球让出一格", () => {
    const g = resolveGeo(DEFAULT_GEO, VW, VH);
    expect(g.w).toBe(DEFAULT_GEO.w);
    expect(g.h).toBe(DEFAULT_GEO.h);
    expect(g.x).toBe(VW - g.w - EDGE);
    expect(g.y).toBe(VH - g.h - 88);
  });

  it("视口比默认尺寸还小：默认位先被夹进屏幕再落位（小屏笔电不该看到窗比屏大）", () => {
    const g = resolveGeo(DEFAULT_GEO, 440, 300);
    expect(g.w).toBe(440 - EDGE * 2); // 宽被视口夹住
    expect(g.h).toBe(MIN_H); // 高夹到下限为止——再小就装不下输入区，宁可让人拖
    expect(g.x).toBe(EDGE);
    expect(g.y).toBe(0); // 默认位算出来是负的（比屏还高的窗），落回顶边
  });

  it("往左上拖过头：至少留 80px 在屏内，标题栏还抓得住", () => {
    const g = resolveGeo({ x: -900, y: -300, w: 480, h: 620 }, VW, VH);
    expect(g.x).toBe(EDGE - 480 + KEEP);
    expect(g.y).toBe(0);
  });

  it("往右下拖过头：右缘最多到视口减 80，下缘最多到视口减 44（标题栏永不在屏外）", () => {
    const g = resolveGeo({ x: 5000, y: 5000, w: 480, h: 620 }, VW, VH);
    expect(g.x).toBe(VW - KEEP);
    expect(g.y).toBe(VH - 44);
  });

  it("尺寸超过视口 → 夹回视口内；小于下限 → 抬回下限", () => {
    const big = resolveGeo({ x: 10, y: 10, w: 99999, h: 99999 }, VW, VH);
    expect(big.w).toBe(VW - EDGE * 2);
    expect(big.h).toBe(VH - EDGE * 2);
    const tiny = resolveGeo({ x: 10, y: 10, w: 100, h: 100 }, VW, VH);
    expect(tiny.w).toBe(MIN_W);
    expect(tiny.h).toBe(MIN_H);
  });

  it("存档里是畸形值（0 尺寸）也不会产出看不见、也拖不回来的窗", () => {
    const g = resolveGeo({ x: 0, y: 0, w: 0, h: 0 }, VW, VH);
    expect(g.w).toBe(MIN_W);
    expect(g.h).toBe(MIN_H);
    expect(g.x).toBeGreaterThanOrEqual(EDGE - g.w + KEEP);
    expect(g.y).toBeGreaterThanOrEqual(0);
  });
});

// ── 八向把手的缩放数学（2026-12-04 补：业主点名「对边拖动改大小」）──────────
// 钉的是两件最容易做错的事：
//  · 拖左/上边时**对侧那条边必须钉住**——否则拖左边缘会变成整块窗往右跑；
//  · 尺寸下限在 resizeGeo 里就吃掉，不留给 resolveGeo 去夹（夹回来会「弹一下」，手感像坏了）。
describe("resizeGeo", () => {
  const base = { x: 200, y: 100, w: 480, h: 620 };

  it("拖右边/下边：只改尺寸，原点不动", () => {
    expect(resizeGeo(base, "e", 120, 0)).toEqual({ x: 200, y: 100, w: 600, h: 620 });
    expect(resizeGeo(base, "s", 0, -40)).toEqual({ x: 200, y: 100, w: 480, h: 580 });
  });

  it("拖左边/上边：右缘与下缘各自钉住（x/y 随尺寸反向补偿）", () => {
    const east = base.x + base.w;   // 700
    const south = base.y + base.h;  // 720
    const w = resizeGeo(base, "w", 60, 0);
    expect(w.w).toBe(420);
    expect(w.x + w.w).toBe(east);   // 右缘不动
    const n = resizeGeo(base, "n", 0, 80);
    expect(n.h).toBe(540);
    expect(n.y + n.h).toBe(south);  // 下缘不动
  });

  it("角把手同时动两条边，且对侧照旧钉住", () => {
    const se = resizeGeo(base, "se", 50, 30);
    expect(se).toEqual({ x: 200, y: 100, w: 530, h: 650 });
    const nw = resizeGeo(base, "nw", 50, 30);
    expect(nw).toEqual({ x: 250, y: 130, w: 430, h: 590 });
  });

  it("往里拖过下限：停在 MIN_W/MIN_H，对侧边不继续吃进去", () => {
    const tooFar = resizeGeo(base, "e", -5000, 0);
    expect(tooFar.w).toBe(MIN_W);
    expect(tooFar.x).toBe(base.x);
    const tooFarW = resizeGeo(base, "w", 5000, 0);
    expect(tooFarW.w).toBe(MIN_W);
    // 下限生效时右缘仍然钉住：x 只前进到「原右缘 - MIN_W」，不会穿过去
    expect(tooFarW.x + tooFarW.w).toBe(base.x + base.w);
    const tooFarN = resizeGeo(base, "n", 0, 5000);
    expect(tooFarN.h).toBe(MIN_H);
    expect(tooFarN.y + tooFarN.h).toBe(base.y + base.h);
  });

  it("同一把手反向拖回原位移 = 原几何（把手不累积误差）", () => {
    const there = resizeGeo(base, "se", 137, -64);
    expect(resizeGeo(there, "se", -137, 64)).toEqual(base);
    // nw 这组位移刻意选在不碰下限的范围：撞上 MIN_W 之后再反向拖，
    // 少掉的那段宽度是回不来的（下限优先于可逆性，这是有意的）。
    const nwThere = resizeGeo(base, "nw", 40, 30);
    expect(resizeGeo(nwThere, "nw", -40, -30)).toEqual(base);
  });
});
