// 悬浮球的落点与吸附（2026-12-04）。与窗口那套一样是纯函数、视口当参数传——
// 数字不依赖测试机屏幕。
//
// 钉三件容易做错的事：贴边必须留安全距（别贴死/出屏）、视口改宽后仍贴着原来那条边、
// 吸附按球心就近而不是按左缘坐标。
import { describe, expect, it } from "vitest";
import { DEFAULT_BALL } from "../store";
import { BALL_GAP, BALL_SIZE, clampBall, resolveBall, snapBall } from "./useDragBall";

const VW = 1440;
const VH = 900;

describe("resolveBall", () => {
  it("没拖过 → 右下角、离边 BALL_GAP", () => {
    expect(resolveBall(DEFAULT_BALL, VW, VH))
      .toEqual({ x: VW - BALL_SIZE - BALL_GAP, y: VH - BALL_SIZE - BALL_GAP });
  });

  it("贴左边/右边的存档：视口变宽变窄都还贴着那条边（不是停在旧像素坐标里）", () => {
    const left = { x: 22, y: 300, side: "left" as const };
    expect(resolveBall(left, VW, VH).x).toBe(BALL_GAP);
    expect(resolveBall(left, 800, 600).x).toBe(BALL_GAP);
    const right = { x: 1300, y: 300, side: "right" as const };
    expect(resolveBall(right, VW, VH).x).toBe(VW - BALL_SIZE - BALL_GAP);
    expect(resolveBall(right, 800, 600).x).toBe(800 - BALL_SIZE - BALL_GAP);
  });

  it("纵向越界与拖动中的绝对坐标一律夹回视口（整颗球可见）", () => {
    expect(resolveBall({ x: 500, y: -400, side: null }, VW, VH).y).toBe(0);
    expect(resolveBall({ x: 500, y: 99999, side: null }, VW, VH).y).toBe(VH - BALL_SIZE);
    expect(resolveBall({ x: 99999, y: 10, side: null }, VW, VH).x).toBe(VW - BALL_SIZE);
    const withSide = resolveBall({ x: 0, y: 99999, side: "right" }, VW, VH);
    expect(withSide.y).toBe(VH - BALL_SIZE);
  });

  it("视口比球还小：落点收到 0，不产出负坐标", () => {
    expect(clampBall(-50, -50, 30, 30)).toEqual({ x: 0, y: 0 });
  });
});

describe("snapBall", () => {
  it("偏左就贴左、偏右就贴右，纵向保留人放的位置", () => {
    expect(snapBall(400, 500, VW, VH)).toEqual({ x: BALL_GAP, y: 500, side: "left" });
    expect(snapBall(1000, 500, VW, VH))
      .toEqual({ x: VW - BALL_SIZE - BALL_GAP, y: 500, side: "right" });
  });

  it("按球心判边而不是左缘：球身跨过中线时算右边", () => {
    // 左缘 700+23=723 < 720? 取 VW/2=720：700 的左缘在中线左，但球心 723 已在右
    expect(snapBall(VW / 2 - 20, 300, VW, VH).side).toBe("right");
    expect(snapBall(VW / 2 - 24, 300, VW, VH).side).toBe("left");
  });

  it("松手时纵向越界同样夹回视口", () => {
    expect(snapBall(10, -100, VW, VH).y).toBe(0);
    expect(snapBall(10, 5000, VW, VH).y).toBe(VH - BALL_SIZE);
  });
});
