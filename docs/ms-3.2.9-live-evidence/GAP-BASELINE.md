# MeterSphere 3.2.9 在线站点 + 源码差距审计（本轮重新盘点）

> 事实源：在线站点 http://192.168.1.5:18000 （admin）与 `D:/item/metersphere` 源码。
> 本文件是本轮**新采集**的基线，不引用任何旧台账结论。

## 1. 已采集证据（docs/ms-3.2.9-live-evidence/screenshots/）

| 页面 | 文件 |
|---|---|
| API 接口定义 | api-definition.png |
| API 首页 | api_home.png |
| 测试跟踪首页 | track_home.png |
| 工作台 我的仪表盘 | workstation_dashboard.png |
| UI 测试 自动化 | ui_automation.png |
| 性能测试 首页 | performance_home.png |
| 报表统计 项目报表 | report_project-statistics.png |
| 项目设置 首页 | project_home.png |
| 系统设置 仪表盘 | setting_dashboard.png |

## 2. 在线站点壳层（DOM 实采）

- 左侧窄竖栏：logo + 8 个一级模块图标（工作台、测试跟踪、接口测试、UI 测试、性能测试、报表统计、项目设置、系统设置）。紫色底。**宽度以 AUDIT-DOM §1 的 1440×900 DOM 实测 44px 为准**（此处早先「约 56px」是 1280×800 缩放截图的目测读数，已作废）。
- 顶栏左侧：`项目: KBook` 下拉；其右是当前模块的横向下划线二级页签（如 API：首页 / 接口定义 / 接口自动化 / 测试报告；测试跟踪：首页 / 功能用例 / 用例评审 / 测试计划 / 缺陷管理 / 报告）。
- 顶栏右侧：帮助 `?`、铃铛、`默认工作空间` 下拉、语言切换、`Administrator` 下拉。
- 主色：`#783887`（body CSS var `--primary_color`）。背景 `#f0f2f5`；卡片白底圆角 4px，阴影极轻。
- 无面包屑、无多页签；页签是模块内导航。

## 3. TestPilot 现状（源码 read 实查）

- 壳层：ProLayout，左侧 208px 宽文字菜单（9 个一级：工作台、API 测试、UI 测试、ADB 测试、测试跟踪、性能测试、执行中心、项目管理、系统设置），顶栏 = 项目选择器 + 版本选择器 + ShellTabs（已开页面多页签）。
- 主色：`theme.ts` 的 primary 50.. 系列为绿色系（`#EAF6F1` …），非 MS 紫。
- API 定义页：`web/src/pages/api.tsx`（183k）。侧栏子菜单经 ShellTabs 固定段；表格列为 版本/接口/方法/状态/操作 等，与 MS 15 列差异明显。
- 测试跟踪：`web/src/pages/track.tsx`（字面 `PageHead title=...`），已有统计首页，需逐项对。
- 报表统计：MS 有独立一级模块 `#/report/project-statistics`（两张卡：测试用例统计 / 测试用例趋势）；TestPilot 无独立一级模块，分析页 `/analysis` 内有 Segmented「项目统计/企业报表」。
- 工作台：TestPilot `/workbench` 为「我的仪表盘」式聚合；MS 有 4 个二级页签 我的仪表盘 / 我的待办 / 我的关注 / 我创建的。

## 4. 差距优先级（本轮实施）

| 优先级 | 项 | 落点 |
|---|---|---|
| P0 | 主题主色与壳层视觉（紫 #783887、窄 icon rail、顶部下划线页签） | layout/*, theme.ts, styles.css |
| P0 | API 定义页列集/三 tab/高级搜索/行操作 | pages/api.tsx |
| P0 | 测试跟踪首页统计卡（我的待办 8 指标 / 我的关注 / 我创建的用例与缺陷环形） | pages/track.tsx |
| P0 | 报表统计独立入口（项目报表两卡） | 新增 report 页 + 路由 |
| P1 | 工作台 4 页签（仪表盘/待办/关注/我创建的） | pages/workbench*.tsx |
| P1 | 系统设置 首页 dashboard（系统用户/工作空间/项目 计数） | pages/systemDashboard.tsx |
| P1 | UI 测试 / 性能 首页卡片 | uiAutomation / performanceHome.tsx |
| P2 | 项目设置 首页（项目信息/成员/环境/更多） | pages/projectHome.tsx |

## 5. 复验命令

```
cd web && npx tsc -b && npx vitest run   # 开发期只跑改动相关单测
```

## 6. 本轮落地后的对照（D700–D707，2026-12-22 夜）

本文件 §3 的「现状」是实施前快照（保留作对照，不回写历史）。落地后的状态如下：

| 项 | 实施前（§3） | 落地后 | 提交 |
|---|---|---|---|
| 主色 | 绿色系 primary 500 #2BA47D | 紫 #783887 系 | 6676e5e3（提交信息残留 D685，注释已在 51026768 更正为 D700） |
| 顶部二级页签 | 多页签可关闭 | 模块内横向下划线页签 | 27a53b96 D704；名册 871785e8 D706 |
| API 定义列集 | 旧列 / 无路径列 | 17 个可藏列 + 操作；D707 起默认可见接口名称 / 请求类型 / 接口状态 / 责任人 / 最近结果 + 勾选 + 操作 = 7 格，路径与版本默认收起可勾回 | 6537cfff D701；71836f13 D707 |
| 报表统计 | 无独立一级模块 | #/report/project-statistics 项目报表两卡 | 4ba6819d D702 |
| 工作台 | 无页内四视图 | 我的仪表盘 / 我的待办 / 我的关注 / 我创建的 | 42613022 D705 |
| 测试跟踪首页 | 旧卡片集 | 四张分布图（用例数量统计 / 关联用例数量统计 / 测试计划遗留缺陷统计 / 用例责任人分布） | b7b41c55、9e88c64d D703 |
| 主题提交注释 | — | 6676e5e3 的提交信息写 D685（号已被占用），提交内注释已更正 D700 | 51026768 |

真浏览器量尺（Playwright，三档 1680/1440/1280）复验：`web/e2e/layoutParity.spec.mjs` 3 passed；
D707 后 `/#/api` 三档 7 / 7 / 5 列、over 恒 0；`/#/ui/reports` 三档 8 列、over 恒 0。
落地后 §3 已过时的差异：报表统计已建、工作台页签已在页内、主色已紫、测试跟踪首页四卡已补。
仍未闭环的诚实说明：责任人分布只有一维（无按模块/等级拆分），覆盖率卡未并入关联环图，
侧栏不是 MS 的 44px 窄栏（AUDIT-DOM §1 实测 44px；本文件 §2 的 56px 是缩放截图读数，应以 44px 为准），
AUDIT-DOM §3 的 Top 15 差异仍有未派的项（不宣称全站逐像素一致）。
