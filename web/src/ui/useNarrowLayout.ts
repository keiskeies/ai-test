// 窄屏容器降级（W4）：主从页左树在 ≤1200px 收成 Drawer，而不是把列表挤到 800px 以下。
// 用 matchMedia 而不是直接读 innerWidth：浏览器做媒体查询比对 resize 事件更准，
// jsdom（matchMedia 桩恒 false）与 SSR 自动走桌面分支，不破坏现有组件测试。
import { useEffect, useState } from "react";

const QUERY = "(max-width: 1200px)";

export function useNarrowLayout(): boolean {
  const [narrow, setNarrow] = useState(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
    try { return window.matchMedia(QUERY).matches; } catch { return false; }
  });
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(QUERY);
    const onChange = (e: MediaQueryListEvent | MediaQueryList) => setNarrow(e.matches);
    onChange(mq);
    // Safari <14 只有 addListener
    if (mq.addEventListener) {
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    }
    mq.addListener(onChange);
    return () => mq.removeListener(onChange);
  }, []);
  return narrow;
}
