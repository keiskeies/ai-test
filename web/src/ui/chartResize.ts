// 图表随容器宽自适应（D842）：ECharts 的 chart.resize() 只在 window resize 时被叫到。
// 但本仓大量「容器变宽而 window 不变」的交互：侧栏折叠/展开、抽屉/分栏拖拽、卡片换列。
// 实测（真浏览器 1440）：侧栏展开→折叠，ProjectStatChart 容器 1222→1328，画布却停在 1222。
// 这里把两种触发并到一起：window resize（既有行为，单测按这个锚点断言）+
// ResizeObserver（观察图表容器自身的尺寸变化）。返回值是清理函数。
type ResizableChart = { resize: () => void };

export function observeChartResize(el: Element | null, chart: ResizableChart): () => void {
  if (!el) return () => undefined;
  const onResize = () => chart.resize();
  window.addEventListener("resize", onResize);
  let ro: ResizeObserver | null = null;
  if (typeof ResizeObserver !== "undefined") {
    ro = new ResizeObserver(() => chart.resize());
    ro.observe(el);
  }
  return () => {
    window.removeEventListener("resize", onResize);
    ro?.disconnect();
  };
}
