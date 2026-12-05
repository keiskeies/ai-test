// 只在「有东西在跑」时建一个心跳（2026-12-04 会话流改版）。
//
// 为什么单独一层：本轮计时是界面上唯一一个会自己动的读数。空闲/回放/未武装三态都不该有
// 心跳——没有 run 在飞还每秒重渲染整条会话流，既费电又让「静止的屏幕」看起来在忙。
import { useEffect, useState } from "react";

export function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [active]);
  return now;
}
