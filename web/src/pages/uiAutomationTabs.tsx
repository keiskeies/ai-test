// UI 自动化顶部页签（D716）：对齐 MeterSphere 的「场景 / 用例 / 套件」切换。
//
// 三块内容早已是三张独立整页（/ui/scenarios、/ui/cases、/ui/suites，app.tsx 有路由，
// 侧栏 navMenu 也各自挂着），所以这里只画导航条、用软导航切页，不搬内容、不加路由。
//
// 为什么不用 role="tab"：各整页里本来就有 antd Tabs 的桶，全仓测试用
// getAllByRole("tab") 精确钉着那一组；再挂 role=tab 会把已有断言打红，也会让读屏把
// 「换页」听成「换桶」。导航就是导航：<nav> + 链接 + aria-current="page"（照
// WorkbenchTabs.tsx 的先例）。当前项由页面自己传 active，不读 location——组件测试把
// 整页挂在 MemoryRouter 根路径 "/"，NavLink 的 isActive 在生产路由之外不可靠。
import { Link } from "react-router-dom";

export type UiAutomationView = "scenario" | "case" | "suite";

const VIEWS: ReadonlyArray<{ key: UiAutomationView; label: string; to: string }> = [
  { key: "scenario", label: "场景", to: "/ui/scenarios" },
  { key: "case", label: "用例", to: "/ui/cases" },
  { key: "suite", label: "套件", to: "/ui/suites" },
];

export default function UiAutomationTabs({ active }: { active: UiAutomationView }) {
  return (
    <nav aria-label="UI 自动化视图" data-testid="ui-automation-tabs"
      style={{ display: "flex", alignItems: "center", gap: 24,
        borderBottom: "1px solid var(--tp-split)", marginBottom: "var(--tp-gap-sm)" }}>
      {VIEWS.map((v) => {
        const on = v.key === active;
        return (
          <Link key={v.key} to={v.to} data-testid={"ui-automation-tab-" + v.key}
            aria-current={on ? "page" : undefined}
            className="tp-text-base"
            style={{ display: "inline-block", padding: "6px 2px", textDecoration: "none",
              color: on ? "var(--tp-primary-600)" : "var(--tp-text-2)",
              fontWeight: on ? 600 : 400,
              borderBottom: on ? "2px solid var(--tp-primary-600)" : "2px solid transparent",
              marginBottom: -1 }}>
            {v.label}
          </Link>
        );
      })}
    </nav>
  );
}
