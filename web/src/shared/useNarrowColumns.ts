// 窄屏收列（2026-12-03 视觉规范 §5.9）：1280–1439 时每张核心列表自动收起 2 个最低优先级列。
//
// 为什么不用纯 CSS：antd 的 colgroup 仍按声明宽度占位，display:none 掉单元格会留下空列。
// 索引在页面里按 hook 结果条件拼列，列宽合计随之变小，横向滚动自然消失。
//
// 为什么 jsdom 安全：测试环境的 matchMedia 桩一律 matches=false，本 hook 判为「宽」，
// 列集与 1440 桌面一致；只有真实浏览器窗口 ≤1439 才收起。
import { useEffect, useState } from "react";

const QUERY = "(max-width: 1439px)";

export function useNarrowColumns(query: string = QUERY): boolean {
  const [narrow, setNarrow] = useState<boolean>(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
    try { return window.matchMedia(query).matches; } catch { return false; }
  });
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined;
    const mq = window.matchMedia(query);
    const on = () => setNarrow(mq.matches);
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, [query]);
  return narrow;
}
