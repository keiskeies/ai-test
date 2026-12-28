// 工作台页内导航（D705）：对齐在线 MeterSphere 工作台顶部的四个下划线页签
// —— 我的仪表盘 / 我的待办 / 我的关注 / 我创建的。
//
// 为什么是四条真实路由而不是页内分桶：这四块在 D227/D238/D612/D613 时代就已经是
// 独立整页（/workbench/todo|focus|creation），MS 也把它们当作「工作台的四张视图」
// 而不是同一屏里的桶。所以这里只画导航条，不搬内容、不改内容。
//
// 为什么不用 role="tab"：三张整页里各有一组 antd Tabs 桶（功能用例/缺陷/场景/压测用例、
// 待我执行/待我评审……），workbenchCreation.test.tsx:85 的 `getAllByRole("tab")` 精确
// 钉着「页签是唯一带 role 的那一组」。导航条再挂 role=tab 会当场把那条已有断言打红，
// 也会让读屏把「换页」听成「换桶」。导航就是导航：<nav> + 链接 + aria-current="page"。
// 当前项由页面自己传 active（不读 location）：组件测试把整页挂在 MemoryRouter 根路径 "/"，
// 那时 location 与生产路由不同，靠 NavLink 的 isActive 会把四个都算成非当前。
import { Link } from "react-router-dom";

export type WorkbenchView = "dash" | "todo" | "focus" | "creation";

const VIEWS: ReadonlyArray<{ key: WorkbenchView; label: string; to: string }> = [
  { key: "dash", label: "我的仪表盘", to: "/" },
  { key: "todo", label: "我的待办", to: "/workbench/todo" },
  { key: "focus", label: "我的关注", to: "/workbench/focus" },
  { key: "creation", label: "我创建的", to: "/workbench/creation" },
];

// D1871：页签高度对齐 v2.10 实时站点工作台（#/workstation/*）：MS .el-tabs__item 实测
// 40px（1440/1024 两档同值），此前本地链接 36px（padding 6px + 1px 边线 + 2px 下边框）。
// 导航条与链接都定高 40px；链接用 inline-flex 垂直居中，底边 2px 选中线仍贴 nav 底边。
export default function WorkbenchTabs({ active }: { active: WorkbenchView }) {
  return (
    <nav aria-label="工作台视图" data-testid="workbench-view-tabs"
      style={{ display: "flex", alignItems: "stretch", gap: 24,
        borderBottom: "1px solid var(--tp-split)", marginBottom: "var(--tp-gap-sm)", height: 40 }}>
      {VIEWS.map((v) => {
        const on = v.key === active;
        return (
          <Link key={v.key} to={v.to} data-testid={"workbench-view-tab-" + v.key}
            aria-current={on ? "page" : undefined}
            className="tp-text-base"
            style={{ display: "inline-flex", alignItems: "center", alignSelf: "stretch", height: 40, boxSizing: "border-box", padding: "0 2px", textDecoration: "none",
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
