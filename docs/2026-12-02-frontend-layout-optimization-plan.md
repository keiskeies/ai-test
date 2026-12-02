# 前端布局 / 尺寸 / 展开收起优化方案（评审稿）

> 日期：2026-12-02　状态：待评审　范围：`web/src` 全部前端页面与公共组件（约 50 个页面）
> 上游依据：`docs/2026-11-22-frontend-design-system.md`（token / 满高契约 / ProLayout 收口）
> 本文所有路径相对仓库根目录，行号基于 2026-12-02 工作树。

## 实施状态（2026-12-02 当日完成）

评审意见按本文建议执行：antd Splitter（零新依赖）、窄屏 Drawer 降级、UI 偏好全量持久化（版本化 + 项目隔离）。

| 包 | 状态 | 落地要点 |
|---|---|---|
| W0 | ✅ | 改造前 175 文件 / 2623 测试全绿；新增 12 条契约测试；新增 `e2e/layoutOptimization.spec.mjs`（1024/1440 两档，含无横向挤压与密度持久化） |
| W1 | ✅ | 新增 `ui/usePersistedUiState.ts`、`ui/useResizableDrawer.ts`、`ui/CaseDebugPanel.tsx`；三套底部调试面板合一，把手热区 6→10px、↑↓/Home/End 可调、抬起才落盘；`DebugDrawer` 左列表 300→`min(300px,32%)` |
| W2 | ✅ | `scene/SceneEditor.tsx` 三栏换 antd `Splitter`，左右可拖可折叠（`scene-toggle-assets`/`scene-toggle-props`），尺寸按百分比存；`IssuePanel` 可折叠；`Canvas` 小地图可关闭；顶栏单行不折行 |
| W3 | ✅ | 模式/节点折叠/分栏尺寸/面板高度/Tab 类偏好统一走 `tp.ui.<project>.<key>` + version；`Ctrl/⌘+B` 切侧栏、`Ctrl/⌘+J` 切运行面板；折叠开关补 `aria-expanded`，用户菜单改原生 button，搜索触发框补 role/aria；命令面板补焦点陷阱、关闭还原焦点、z-index 1100 |
| W4 | ✅ | ≤1200 主从页左树收 Drawer（`api-tree-drawer-open` / `scene-tree-drawer-open`），列表卡实测 345→662px；全局弹层 `max-width:calc(100vw-16px)`；`70vh→70dvh`、`100vh→100dvh`、`calc(100vh-160px)→dvh`；侧栏宽度从 `metrics.siderW` 单点取值；修注释漂移与 `.tp-field` 重复定义；矮屏 min-height 兜底 |
| W5 | ✅ | 场景级 8 段可逐段折叠 + 锚点 + 一键全折/全展（按场景记忆）；列表缩进封顶 76px；列表密度定为全站单一紧凑档（设计决定，不做开关） |

**验收**：前端全量测试 177 文件 / 2635 用例通过；`tsc -b` 通过；`pnpm build` 通过；`pnpm build:e2e` + 布局 e2e 2/2 通过；`eslint` 0 error（8 warning，均为改造前既有）；`audit:debt --check` 通过。
**残留**：本文 §3 的 P2-1/P2-2 已修；跨设备同步（布局偏好仍存 localStorage）与 ProLayout 升级预算未纳入本轮。

---

## 0. 一页摘要（评审决策入口）

**结论先行**：项目已有相当成熟的自研设计系统（满高链、token、ProLayout、列表统一、深浅主题），
主要缺口**不是"布局错乱"，而是四项能力**：①可调尺寸 ②状态记忆 ③窄屏降级 ④键盘可达。
行业成熟方案可低成本补齐，**不需要推翻现有骨架**。

**建议批准的五个工作包**：

| 包 | 内容 | 优先级 | 关键收益 |
|---|---|---|---|
| W0 | 回归护栏先行（契约测试 + 1440/1280/1024/768 截图基线） | P0 | 后续所有改动的 safety net |
| W1 | 抽统一「面板壳」（`useResizableDrawer` + `BottomPanel`），三套底部调试面板合一 | P0 | 消除 3 份同构代码 + 统一停靠/拖拽/键盘/持久化 |
| W2 | 场景编辑器三栏换 antd `Splitter`（已装 5.29.3），左右可折叠可拖 | P0 | 1024 视口中列从约 184px 恢复可用 |
| W3 | `usePersistedUiState` 统一收口 UI 偏好（带版本号、按项目隔离） | P1 | 除侧栏外所有面板状态"刷新即忘"问题解决 |
| W4 | 响应式与弹层兜底：全局 `max-width:calc(100vw-32px)`、`70vh→70dvh`、主从页窄屏降级 | P1 | 消除横向溢出与魔法数字 |
| W5 | 渐进式披露：场景 8 段分组折叠 + 锚点、一键全折/全展；列表密度固定为紧凑档 | P2 | 降低深层嵌套的操作成本 |

**明确不做**：不引入 Dockview / FlexLayout 等停靠库（当前复杂度不划算）；不新增 `calc(100vh - N)`；
不在列表页启用 `scroll.x` + 固定列（rc-table measure row 会打挂现有勾选断言）。

**需要评审拍板**：见 §7。

---

## 1. 背景与目标

- 用户诉求：扫描前端每个页面，梳理布局/大小/展开收起的现状与优化空间，对标市面成熟实现。
- 扫描方法：源码静态分析（约 50 个页面 + 公共组件 + 场景编辑器/Agent/调试面板）+ 已有 1024px 截图复核
  + 契约测试约束核对 + antd / ProLayout / Linear / VS Code / react-resizable-panels 公开实践对照。
- 目标：产出**可评审、可排期、可验收**的改造方案，不写"建议优化一下"这类空结论。

---

## 2. 现状盘点

### 2.1 全局壳层（`web/src/layout/shell.tsx:213-309`）

- ProLayout `layout="mix"` + `splitMenus={false}` + `navTheme="light"`；顶栏 56 / 侧栏 208 / 折叠 56 / 内容 padding 0（`:238,241-248,304`）。
- 折叠状态：`useState`（`:157`）+ `localStorage["tp_sider_collapsed"]`（`:38,160-165`），logo 块承担折叠入口（`:218-231`），官方底部折叠钮关闭（`:246`）。
- 折叠形态随态切换：展开=`group`，折叠=`sub` + antd 飞层（`:261`）。
- 内容区 `.tp-content` 最大宽 1600 居中（`styles.css:429-435`）。
- 顶栏三个断点：≤1150 搜索退图标、≤1200 隐用户名、≤900 隐版本切换 + 项目切换压 160px（`styles.css:370-389`）。

**已有能力（保留）**：框架接管通用布局/滚动/折叠/响应式；侧栏偏好持久化且 `try/catch` 兜隐私模式；
`--tp-metric-*` 与 TS `metrics` 有漂移测试对表（`theme.drift.test.ts`）。

### 2.2 页面分类

| 类别 | 代表页面 | 布局模式 |
|---|---|---|
| 列表页（17 页） | functionalCases / uiCases / api / defects / plans / reports / runs / scenes / files | `tp-fill-stack → tp-fill → ListPanel / AdminTable`，列名单一 |
| 主从页 | api / scenes / uiElements | 左树 `flex="288px"` + `<Row wrap={false}>`（`api.tsx:785-801`、`scenes.tsx:812`） |
| 全屏编辑 | api 记录编辑 | Drawer `width="100%"`（`api.tsx:1151-1156`）+ 左档案 `clamp(340px,22vw,400px)` + 右上下分栏（`styles.css:925-995`） |
| 详情 / 设置 | reportDetail / xxxDetail / settings / modelConfig | 内容高 + Drawer/Modal（全仓约 130 处调用，宽度 480–960 字面量） |
| 工作台 | workbench / workbenchPanels / workbenchTrend | 卡片墙 `auto-fill minmax` + `70vh` 图表（`workbench.tsx:659`） |
| 共享 / 预览 | shareView / versionView / scenePreview | 独立 `minHeight:"100vh"`（`shareView.tsx:184`） |

### 2.3 复杂交互区

- **场景编辑器**（空间冲突最重）：顶栏 `<Space wrap>` 15–18 个控件（`SceneEditor.tsx:197-275`）；
  三栏左 240 / 中自适应 / 右 360 硬编码（`:276-291`）；底部 `DebugDrawer`；`IssuePanel` 只在中列底部。
- **Agent 会话**：`flexWrap` 容器左 `1 1 360px` + 右 256 固定（`bench.tsx:431-435,537`），
  右栏产出列表无 maxHeight（`:559-571`）。
- **三套底部调试面板**：`scene/DebugDrawer.tsx`、`ui/UiDebugPanel.tsx`、`adb/AdbDebugPanel.tsx`
  高度公式 `min(300,max(120,35vh))` + 6px 把手 + `setPointerCapture` **逐字重复**；
  `UiDebugPanel` 与 `AdbDebugPanel` 约 90% 内容重复；停靠语义三种（flex 子项 / sticky / 普通块）。
- **树**：ModuleTree（antd Tree + `expanded:null` workaround）、AssetTree（手写 div 无折叠）、
  场景（自绘节点 + store `collapsed`），三套口径。
- **浮层**：`CommandPalette` 是全项目健壮性最高的浮层（打开即 reset、Esc 挂 window、↑↓循环 + Enter），
  但无焦点陷阱、关闭不还原焦点、`zIndex:1000` 与 antd 弹层同层。

### 2.4 持久化现状

生产代码只有 4 类 UI 偏好落盘：

| 偏好 | 键 | 位置 |
|---|---|---|
| 侧栏折叠 | `tp_sider_collapsed` | `shell.tsx:38,156-165` |
| 主题三态 | `tp_theme` | `ui/themeMode.ts` |
| 列表列设置 | `tp.ptable.api` 等 | `ui/AdminTable.tsx` / ProTable `options.setting` |
| 工作台卡片 / 最近元素 | `tp_ui_*` | `workbench.tsx`、`ElementPicker.tsx:75-80` |

**其余全部"刷新即忘"**：画布/列表节点折叠、画布/列表模式、调试抽屉高度、PropsPanel Tab、
ModuleTree 展开态、ImportWizard 步骤、工作台"显示全部"、搜索词。

---

## 3. 问题清单（按严重程度）

### 3.1 P0 — 影响可用性与可维护性

| # | 问题（证据） | 影响 | 对应工作包 |
|---|---|---|---|
| P0-1 | 场景编辑器左 240 + 右 360 固定（`SceneEditor.tsx:277,288`）；1024 视口扣侧栏 208 + padding 32 后中列仅约 **184px**；左右无折叠/无拖拽/无 media query | 窄屏几乎无法编辑画布 | W2 |
| P0-2 | 调试抽屉上限 `45vh`（`DebugDrawer.tsx:128`）+ `IssuePanel` `min(28vh,240px)`（`:19`）；768 高屏下顶栏折行后再抢高，画布可压到约 **116px**（`SceneEditor.tsx:186,197,280-292`） | 三方抢高，画布不可用 | W1/W2 |
| P0-3 | 三套底部调试面板同构代码逐字重复：高度公式 `DebugDrawer.tsx:18-22` / `UiDebugPanel.tsx:19-24` / `AdbDebugPanel.tsx:21-25`；6px 把手 `:146-157` / `:98-109` / `:107-118`；全仓仅这三处用 `setPointerCapture` | 改一处漏两处；停靠行为还不一致（`UiDebugPanel.tsx:93` sticky vs `AdbDebugPanel.tsx:102-105` 普通块） | W1 |
| P0-4 | 尺寸口径四套并存：TS `metrics`（`theme.ts:169-176`）↔ CSS 变量（`styles.css:12-17`）↔ JS prop `siderWidth=208`（`shell.tsx:238`）↔ `!important` 覆盖（`styles.css:304-309,317-322`）；`--tp-metric-sider-w/-collapsed-w` 是**死变量** | 改宽度要动四处；ProLayout 内部 64px 占位块靠属性选择器 hack | W0/W4 |
| P0-5 | `styles.css` 大量 `!important` 对抗 ProLayout 内部 DOM：`:161-186` 滚动容器、`:310-322` 折叠宽度/占位块、`:484-494` 首帧钉死、`:770` 表头 | 依赖升级即碎；现有契约测试是源码文本断言，钉不住真实计算样式 | W0 |

### 3.2 P1 — 体验一致性与效率

| # | 问题（证据） | 影响 | 对应工作包 |
|---|---|---|---|
| P1-1 | 除侧栏外所有面板状态不持久化（详见 §2.4） | 每次刷新重来，长任务反复调面板 | W3 |
| P1-2 | 360px 属性面板内反复折行：`PropsPanel.tsx:414-425` 变量行、`491` CSV 每格 96、`1054-1099` 断言行 3–4 行；场景级 8 段单列长滚无折叠/锚点（`:381-584`） | 找一段设置要滚很久 | W2/W5 |
| P1-3 | 主从页左树固定 288（`api.tsx:801`、`scenes.tsx:812`）；无 ≤1200 降级 | 与场景编辑器同类窄屏问题 | W4 |
| P1-4 | 弹层/抽屉宽度散落字面量（约 130 处调用，480–960/100%），无统一 `max-width` 兜底；`api.tsx:1328` 用 `calc(100vh - 160px)`；`workbench.tsx:659` 用 `70vh` | 窄屏/移动浏览器工具栏伸缩时溢出或遮挡 | W4 |
| P1-5 | `CommandPalette.tsx:182-193,228` 无焦点陷阱、关闭不还原焦点、`zIndex:1000`；报表明细自绘遮罩也用 1000（`reportDetail.tsx:261`）；自绘菜单 1049/1050（`styles.css:1193-1195`） | 键盘用户与读屏体验差；层级冲突风险 | W3 |
| P1-6 | 键盘可达性：折叠开关未暴露 `aria-expanded`（`shell.tsx:219-227`）；搜索触发框无 `role="button"`/`aria-label`（`:283-297`）；用户菜单非 button（`:204-208`）；所有面板开合无快捷键 | 键盘/读屏用户受阻 | W1/W3 |
| P1-7 | 展开层级过深且无"全部折叠/展开"：场景 8 段 → 公共断言 → 断言行 → CodeEditor；会话 chip → Collapse → CodeBlock → pre；`ListMode.tsx:240` 缩进 `12+depth*16` 无上限、`259` nowrap 深层溢出 | 认知负荷高、深层行内容被推出可视区 | W5 |
| P1-8 | 重复造轮子：断言行编辑器两份（`PropsPanel.tsx:1022-1109` vs `RequestEditor.tsx:294-368`）；`UiDebugPanel` / `AdbDebugPanel` 约 90% 重复；搜索四种实现 | 口径不一致，维护成本高 | W1/W5 |

### 3.3 P2 — 规范与长期健康

| # | 问题（证据） | 影响 | 对应工作包 |
|---|---|---|---|
| P2-1 | 注释漂移：`SceneEditor.tsx:184` 写 "topbar 56 + pagepad 24×2 = 104"，实际 pagePad=16（calc 为 88）；`styles.css:604-605` / `workbench.tsx:277` 写"页边距 48 / 封顶 1552"，实际 32 / 1568 | 误导后续改动 | W4 |
| P2-2 | `html,body{overflow-x:clip}`（`styles.css:134`）掩盖真实溢出，依赖每页正确设置 `--tp-table-min`（`:723`） | 溢出难发现 | W4 |
| P2-3 | `.tp-field` 重复定义（`styles.css:1000-1009` 与 `:1230-1235`，后者 display:flex→block 覆盖） | 表单口径不一致 | W4 |
| P2-4 | 满高链 `min-height:480px`（`styles.css:571,582`）与 `SceneEditor.tsx:186` 的 560 在 ≤600px 高视口令页面本身滚动，违背"页面本身不滚"设计目标 | 矮屏破功 | W4 |
| P2-5 | `.tp-content max-width:1600` 只居中内容，顶栏/侧栏贴边（`styles.css:429-435`）；14 处 Spin `margin:"20vh auto"`（`app.tsx`）；面包屑硬裁 320px 无 tooltip（`styles.css:524`） | 超宽屏对齐断裂、细节粗糙 | W4/W5 |
| P2-6 | 展开/收起无动画也不轻量：`if(!open)return null`（`DebugDrawer.tsx:127`、`CommandPalette.tsx:195`）瞬时闪烁；`prefers-reduced-motion` 又一刀切禁动画（`styles.css:1157+`） | 手感不一致 | W1 |

---

## 4. 市面成熟做法对照

| 方案 | 核心机制 | 项目里怎么用 | 代价 |
|---|---|---|---|
| **Ant Design `Splitter`**（本地 5.29.3 已确认，含 `collapsible` / `lazy` / `onResizeEnd` / `onCollapse` / `min` / `max`） | 声明式分栏、折叠阈值、拖拽手柄、懒加载 | 零新依赖替换场景三栏 + 统一 DebugDrawer 左右分栏；`onResizeEnd` 落盘 | 需核对与现有 `tp-fill` 高度函数兼容 |
| **react-resizable-panels / shadcn Resizable** | `autoSaveId` 免代码持久化；`role="separator"` + 方向键；折叠阈值吸附 | 若将来做"多面板工作区"再引入；当前 Splitter 已够 | 新增依赖 |
| **VS Code** | 活动栏 + 主/次侧栏 + 底部面板；重启恢复完整布局；`⌘B` / `⌘J` / `⌘\` | 侧栏切换、面板切换快捷键；布局树持久化 | 快捷键需与 Ctrl+K 体系核对 |
| **Linear** | 倒 L 型全局 chrome；严格对齐；按视图类型（list/board/split/fullscreen）压测布局；紧凑/舒适密度档 | 用"视图类型"约束页面自由度；把 density 并入列设置面板 | 属于规范约束，改造成本主要在评审共识 |
| **ProLayout** | 官方响应式折叠、mix 布局、断点内建、窄屏 Drawer 模式 | 继续用官方能力，减少 CSS `!important` 对抗；窄屏走官方 Drawer | 升级需截图护栏 |
| **CSS `dvh/svh/lvh` + 容器查询** | `100dvh` 避开移动工具栏跳动；`auto-fill minmax` 按容器而非视口排布 | `styles.css:569-570` 已用 dvh；`tp-wall` 已用容器思路，推广到面板/表单 | 低 |
| **大表虚拟化**（rc-virtual-list / tanstack-virtual） | 只渲染可视行 | 仅当单页行数超过分页上限才引入，与现有列设置偏好共用面板 | 高，暂不做 |

---

## 5. 实施方案

### W0 — 回归护栏先行（P0，其他包的前置）

1. 在 `pageLayout.contract.test.ts` / `fillHeight.contract.test.ts` 现有文本断言之外，补 playwright 截图基线：
   1440×900 / 1280×800 / 1024×768 / 768×900，覆盖列表页、api 主从页、场景编辑器、工作台。
2. 记录改造前关键度量（中列宽度、画布高度、侧栏计算宽度）作为验收基线。
3. 契约测试继续作为 gate：改布局类名必须同步更新断言。

**验收**：四档视口截图可复现；契约测试全绿。

### W1 — 统一面板壳：三套底部调试面板合一（P0）

1. 新增 `ui/useResizableDrawer.ts`：把三处重复的 `defaultHeight()` + 6px 把手 `setPointerCapture`
   收成一处；热区从 6px 提到 8–12px；把手加 `role="separator"` / `aria-orientation="horizontal"` /
   `aria-valuenow` + ↑↓ 方向键调节（步进 16px，Shift 64px）。
2. 新增 `ui/BottomPanel.tsx`：统一停靠语义（统一 sticky bottom）、开合过渡 + `prefers-reduced-motion` 兜底、
   拖拽结束才写盘（不是每次 pointermove）。
3. 合并 `UiDebugPanel` / `AdbDebugPanel` 的 90% 重复（`ShotImg`、时间线、截图、变量快照、复用 `DebugPanel`），
   差异收敛为 props（mode/device 徽标）。
4. `DebugDrawer` 左列表固定 300 改为 `min(300px, 32%)` + 可折叠。

**验收**：三个宿主页面外观保持一致；拖拽/键盘调高可用；刷新后高度保留（W3 完成后）；无重复把手代码。

### W2 — 场景编辑器三栏可拖拽分栏（P0）

1. `SceneEditor.tsx:276-291` 的 flex 三栏替换成 antd `Splitter`：
   - 左面板 `defaultSize≈18%`，`min≈160px`，`collapsible`，折叠后 40px 竖排图标轨；
   - 右面板 `defaultSize≈28%`，`min≈280px`，`collapsible`；
   - `lazy` 让画布不因拖拽反复重排；`onResizeEnd` / `onCollapse` 落盘。
2. 顶栏 15–18 个控件按"常用 / 溢出菜单"分层，窄屏只折一行。
3. `IssuePanel` 加折叠按钮（默认半开），与 DebugDrawer 共用可视高度预算；
   `Canvas.tsx:348` MiniMap 加开关。
4. 中列最小宽设硬下限（建议 ≥400px），左右栏在 ≤1200 视口自动收起。

**验收**：1024×768 下左右栏折叠后中列 ≥ 400px；拖拽/折叠/键盘操作可用；尺寸刷新后保留。

### W3 — UI 状态持久化与可访问性（P1）

1. 新增 `ui/usePersistedUiState.ts`：
   - 命名空间 `tp.ui.<区域>.<键>`，带 `version` 字段和"未知面板裁剪"，避免删面板后读到脏布局；
   - 按项目隔离（key 拼 projectId），`try/catch` 兜隐私模式；
   - 覆盖：抽屉高度、PropsPanel Tab、画布/列表模式、`collapsed[]`、ModuleTree 展开态、
     `showAllProjects`、IssuePanel 开合、搜索词（仅保留用户主动输入的）。
2. 深链状态（tab / 详情 id）继续走 URL，只有布局偏好落 localStorage。
3. a11y 修补：折叠开关补 `aria-expanded`（`shell.tsx:219-227`）；搜索触发框改原生 `button` 或补
   `role="button"` + `aria-label`（`:283-297`）；用户菜单改 button（`:204-208`）；
   `CommandPalette` 补焦点陷阱 + 关闭还原焦点 + `zIndex` 统一到 1100。
4. 快捷键：沿用 `Ctrl/⌘+K` 体系，补 `Ctrl/⌘+B` 切侧栏、`Ctrl/⌘+J` 切底部调试面板（与 VS Code 一致），
   先在编辑器/详情页生效，不动全局输入场景。

**验收**：刷新后布局与面板状态恢复；Tab/树/模式不丢；键盘可完成侧栏/面板开合；读屏可识别控件状态。

### W4 — 响应式与弹层兜底（P1）

1. `app.tsx:235` 的 `ConfigProvider` 是全局入口，配一条全局 CSS：
   `.ant-drawer-content, .ant-modal-content { max-width: calc(100vw - 32px) }`；
   页面内 `70vh → 70dvh`（保留 `vh` fallback）；`api.tsx:1328` 的 `calc(100vh - 160px)` 改 `dvh`。
2. 主从页（api / scenes / uiElements）≤1200 时左树收为 Drawer 遮罩而非挤压；
   不依赖 ProLayout 未文档化的 `isMobile` 分支，显式设 `breakpoint` / `collapsedWidth`。
3. 把 `siderWidth` / `collapsedWidth` 从 `theme.ts metrics` 传给 ProLayout，删 `styles.css:317-322` 的
   64px 属性选择器 hack 和死变量；集中标注仍必须存在的 ProLayout 内部覆盖。
4. 修注释漂移：`SceneEditor.tsx:184`、`styles.css:604-605`、`workbench.tsx:277`；
   删 `styles.css:1230-1235` 重复的 `.tp-field` 定义；`app.tsx` 14 处 `20vh` 收进 token。
5. 移除 `min-height:480/560` 造成的矮屏页面滚动：在 ≤600px 高视口允许 `.tp-fill` 内部滚动而非撑破页面。

**验收**：1024 / 768 视口无横向滚动；弹层不越界；侧栏宽度只有一处真相；注释与实测值一致。

### W5 — 渐进式披露（P2）

1. `PropsPanel.tsx:381-584` 场景级 8 段改 antd `Collapse`，分组可折叠 + 顶部锚点跳转，记住展开分组。
2. 编辑器加"全部折叠 / 全部展开"按钮（画布节点、列表模式、场景段共用）；
   `ListMode.tsx:240` 缩进封顶（如 `min(12+depth*16, 76)`）+ 超深提示。
3. ~~`ui/AdminTable.tsx` 加 density 档（紧凑/舒适），并入列设置面板并持久化（参考 Linear）~~
   → **不做**。密度是版式决定，全站固定紧凑档；分段开关曾被塞进接口页工具栏，业主
   2026-12-02 明确否掉（"你见过什么系统里放个这玩意"），已连同 `DensityToggle` /
   `tableDensity` 一起删除。
4. 统一搜索交互口径（AssetTree / ListMode / ElementPicker / CommandPalette）的占位文案与空态。

**验收**：场景 8 段可一键定位；深层列表不溢出；列表行高全站一致（无密度开关）。

---

## 6. 实施顺序与依赖

```
W0 护栏 ─┬─> W1 面板壳 ──> W3 持久化 + a11y
         ├─> W2 场景三栏 ──┘
         └─> W4 响应式/弹层 ──> W5 渐进式披露
```

- 建议第一批：W0 + W1 + W2（同一迭代），先把最痛的场景编辑器与重复代码解决。
- 第二批：W3 + W4，统一状态与窄屏。
- 第三批：W5，体验打磨。
- 每批结束跑四档视口截图回归 + 现有契约测试 + `npm test`（web）。

---

## 7. 需要评审拍板的事项

1. **分栏方案**：采用已装的 antd `Splitter`（零新依赖）还是引入 `react-resizable-panels`（`autoSaveId` 更省事、ARIA 更完整）？建议前者。
2. **窄屏主从页策略**：≤1200 左树收为 Drawer 遮罩，还是直接折叠为图标轨？建议 Drawer，与移动端一致。
3. **持久化范围**：只存布局（宽度/高度/开合），还是连 Tab / 树展开 / 搜索词一起存？建议全存但带版本与项目隔离。
4. **密度切换**是否进入本轮（P2）——若排期紧可延后。
5. **快捷键** `Ctrl/⌘+B` / `Ctrl/⌘+J` 是否与现有或规划中的浏览器/应用快捷键冲突。
6. 是否同意为 ProLayout 升级预留预算：目前有 6+ 处 CSS `!important` 对抗内部 DOM，升级前需要 e2e 护栏。

---

## 8. 风险与护栏

| 风险 | 规避 |
|---|---|
| 契约测试是源码文本断言，钉不住真实计算样式 | W0 补浏览器实测截图基线；改类名同步更新断言 |
| ProLayout 升级破坏大量 `!important` 覆盖 | 集中标注所有覆盖点；升级作为独立变更 + 截图回归 |
| 布局持久化读到脏数据（面板已删） | 带 `version`，加载时裁剪未知面板；`try/catch` 兜隐私模式 |
| `scroll.x` + 固定列会打挂勾选断言（设计文档 §6 已记录） | 不在本轮做；如必须做，单独评估 measure row |
| 新依赖引入与内网构建 | 优先用已装 antd Splitter；Monaco 继续自托管无 CDN |
| 无障碍改造牵涉面广 | 分批：先补属性（低风险），再补焦点陷阱（需回归浮层） |

---

## 附录 A：关键证据索引

- 全局壳：`web/src/layout/shell.tsx:38,157-165,204-208,213-309`；`web/src/styles.css:12-17,161-186,304-322,370-389,429-435,565-586,1000-1009,1157-1166,1230-1235`
- 场景编辑器：`web/src/scene/SceneEditor.tsx:96-98,135-147,184-186,197-303`；`Canvas.tsx:103,127-137,318-365,385-389`；`PropsPanel.tsx:381-584,788,905-911,1022-1109`；`DebugDrawer.tsx:18-22,45,50,127-157,175-176,191`；`IssuePanel.tsx:17-19`
- 主从/列表：`web/src/pages/api.tsx:785-801,1151-1156,1240-1255,1328`；`scenes.tsx:812`；`workbench.tsx:277,431-435,537,559-571,659`
- 调试面板：`web/src/ui/UiDebugPanel.tsx:17-24,26-50,63,93,98-109,142-191`；`web/src/adb/AdbDebugPanel.tsx:21-25,35-59,72,101-118,157-207`
- 其他：`web/src/components/CommandPalette.tsx:99-102,182-193,225-251`；`web/src/pages/reportDetail.tsx:261,670-688`；`web/src/ui/AdminTable.tsx`
- 契约测试：`web/src/pageLayout.contract.test.ts`、`web/src/fillHeight.contract.test.ts`、`web/src/theme.drift.test.ts`、`web/src/layout/shell.test.tsx:413-441`

## 附录 B：口径约定

- `metrics`（`theme.ts:169-176`）：topbarH 56 / siderW 208 / siderCollapsedW 56 / pageMax 1600 / pagePad 16 / controlH 32。
- 满高公式：`.tp-fill` = `calc(100dvh - var(--tp-metric-topbar-h) - var(--tp-metric-page-pad) * 2)`（`styles.css:569-575`），即 **88px** 扣减（旧注释 104 已过期）。
- 持久化命名：`tp_sider_collapsed` / `tp_theme` / `tp.ptable.*` 为既有键，不改名；新增一律 `tp.ui.*` + version。
- z-index 建议标尺：1000 = overlay / 1050 = popup / 1100 = toast & command palette。
