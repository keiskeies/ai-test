// 窗口落位的夹取规则（2026-12-04 悬浮窗；2026-12-07 D418 重写为「先整窗入屏」）。纯函数，
// 视口当参数传进来——所以这些数字不依赖测试环境是 1024 还是 1440，换机器不会假红。
//
// 这里钉的全是「窗口回不来」的坏形状：拖到只剩一条边、拖出视口下方、尺寸超过屏幕。
// 一个回不来的窗，用户唯一的办法是清 localStorage——那不算设计。
//
// D418 补的那一条最重要：**旧实现只夹锚点、从不夹对边**，所以 1285×805 实测下右缘到了
// 1484（出屏 199px）。下面「视口装得下就整窗入屏」那组用一批真实视口跑同一个谓词，
// 是这条修复的阳性对照——把 clampX/clampY 换回旧的锚点夹法，这组立刻红。
import { describe, expect, it } from "vitest";
import { DEFAULT_GEO, MIN_H, MIN_W } from "../store";
import { BALL_GAP, BALL_SIZE } from "./useDragBall";
import { BAR_H, EDGE, KEEP_VISIBLE, clampX, clampY, resizeGeo, resolveGeo } from "./useDragWindow";

const VW = 1440;
const VH = 900;

describe("resolveGeo", () => {
  it("没拖过 → 按视口落右下角，并给悬浮球让出一格（让位由球那侧的常量推导，不是字面量 88）", () => {
    const g = resolveGeo(DEFAULT_GEO, VW, VH);
    expect(g.w).toBe(DEFAULT_GEO.w);
    expect(g.h).toBe(DEFAULT_GEO.h);
    expect(g.x).toBe(VW - g.w - EDGE);
    expect(g.y).toBe(VH - g.h - (BALL_SIZE + BALL_GAP + EDGE));
  });

  it("视口比默认尺寸还小：默认位先被夹进屏幕再落位（小屏笔电不该看到窗比屏大）", () => {
    const g = resolveGeo(DEFAULT_GEO, 440, 300);
    expect(g.w).toBe(440 - EDGE * 2); // 宽被视口夹住
    expect(g.h).toBe(MIN_H); // 高夹到下限为止——再小就装不下输入区，宁可让人拖
    expect(g.x).toBe(EDGE);
    // 默认位算出来是负的（比屏还高的窗）：整窗放不下 ⇒ 标题栏落回顶边安全距。
    expect(g.y).toBe(EDGE);
  });

  it("往左上拖过头：整窗贴到左上安全距（旧实现会停在 x=EDGE-w+80，把左半边留在屏外）", () => {
    const g = resolveGeo({ x: -900, y: -300, w: 480, h: 620 }, VW, VH);
    expect(g.x).toBe(EDGE);
    expect(g.y).toBe(EDGE);
  });

  it("往右下拖过头：右缘/下缘各自停在视口减安全距，整窗仍在屏内", () => {
    const g = resolveGeo({ x: 5000, y: 5000, w: 480, h: 620 }, VW, VH);
    expect(g.x).toBe(VW - g.w - EDGE);
    expect(g.y).toBe(VH - g.h - EDGE);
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
    expect(g.x).toBe(EDGE);
    expect(g.y).toBe(EDGE);
  });

  // ── D418 阳性对照 ──────────────────────────────────────────────
  // 「视口装得下 ⇒ 整窗入屏」是这条卡要立的不变量。挑的视口都是真实档位（含本仓量测时
  // 被宿主锁死的 1285×805、以及规范里 1440 档），断言的是**四条边都不越界**，不是某一轴。
  // 判别句：把 clampX/clampY 换成旧式 `min(max(x, EDGE-w+KEEP), vw-KEEP)`，本组必须红。
  it.each([
    [1285, 805], [1440, 900], [1512, 982], [1920, 1080], [1024, 768],
  ])("视口 %d×%d：任意存档位置都被夹回整窗入屏", (vw, vh) => {
    for (const stored of [
      { x: -900, y: -300, w: 480, h: 620 },
      { x: 5000, y: 5000, w: 480, h: 620 },
      { x: 559, y: 705, w: 925, h: 121 },   // 实测出事那一组（右缘 1484 / 下缘 826）
      DEFAULT_GEO,
    ]) {
      const g = resolveGeo(stored, vw, vh);
      // 尺寸先被夹进「视口减两条安全距」，放不下时才停在 MIN（那时才允许降级）。
      const fitsW = vw - EDGE * 2 >= MIN_W;
      const fitsH = vh - EDGE * 2 >= MIN_H;
      if (fitsW) {
        expect(g.x).toBeGreaterThanOrEqual(EDGE);
        expect(g.x + g.w).toBeLessThanOrEqual(vw - EDGE);
      }
      if (fitsH) {
        expect(g.y).toBeGreaterThanOrEqual(EDGE);
        // 整窗放不下（窗比视口高）时只要求标题栏在屏内，见 clampY 的注释。
        if (g.h <= vh - EDGE * 2) expect(g.y + g.h).toBeLessThanOrEqual(vh - EDGE);
        else expect(g.y + BAR_H).toBeLessThanOrEqual(vh - EDGE);
      }
    }
  });

  it("降级态（视口窄到装不下 MIN_W）：至少保住 KEEP_VISIBLE 可抓区，窗还拖得回来", () => {
    const vw = 300; // < MIN_W + EDGE*2 = 416 ⇒ 走降级分支
    const g = resolveGeo({ x: 5000, y: 5000, w: 480, h: 620 }, vw, 800);
    expect(g.w).toBe(MIN_W);            // 下限优先：宁可宽比视口大
    // 降级口径：右缘至少留 KEEP_VISIBLE 在屏内（能抓住左半条拖回来）。
    expect(vw - g.x).toBeGreaterThanOrEqual(KEEP_VISIBLE);
    const left = resolveGeo({ x: -900, y: 10, w: 480, h: 620 }, vw, 800);
    // 左向对称口径：左缘最多到 vw - KEEP_VISIBLE（屏内至少还剩 KEEP_VISIBLE 的可抓条）。
    expect(left.x).toBeLessThanOrEqual(vw - KEEP_VISIBLE);
  });
});

// ── clampX / clampY 单轴口径（把「放得下 vs 放不下」两半各自钉死）──────────
describe("clampX / clampY", () => {
  it("放得下：两轴都是 [EDGE, extent-EDGE-size]", () => {
    expect(clampX(-100, 480, 1440)).toBe(EDGE);
    expect(clampX(99999, 480, 1440)).toBe(1440 - EDGE - 480);
    expect(clampY(-100, 620, 900)).toBe(EDGE);
    expect(clampY(99999, 620, 900)).toBe(900 - EDGE - 620);
  });

  it("纵轴窗比视口高：只保证标题栏整条可见（抓手在窗顶，脚在屏外可以）", () => {
    const vh = 500;
    const y = clampY(99999, 800, vh);
    expect(y).toBeGreaterThanOrEqual(EDGE);
    expect(y + BAR_H).toBeLessThanOrEqual(vh - EDGE);
    expect(y + 800).toBeGreaterThan(vh);   // 窗脚确实在屏外——这是有意的
  });

  it("纵轴连标题栏都塞不下：贴顶，而不是把标题栏推出屏", () => {
    expect(clampY(99999, 300, 40)).toBe(EDGE);
  });

  it("横轴连 KEEP_VISIBLE 都塞不下：贴左安全距，近边不越界", () => {
    expect(clampX(-99999, 600, 40)).toBe(EDGE - 600 + KEEP_VISIBLE);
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
