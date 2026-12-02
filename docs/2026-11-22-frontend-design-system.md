# 前端设计系统（2026-11-22 改版）

> 本条记录「为什么这样设计」与「改哪里会被门禁拦住」。视觉规范的上游仍是
> `docs/2026-11-13-ai-test-platform-design.md` §11.6 / §11.7；本轮把它从文档落到代码。

## 一、问题（改版前实测）

| 维度 | 实测 |
|---|---|
| 滚动 | 整页滚动（工作台文档高 9911px），侧栏菜单 1068px、`overflow:visible`——侧栏与页头随内容滚走，底部菜单永远在首屏之外 |
| 内滚 | 3 处 `calc(100vh - N)` 魔数（会话页 -330、画布 -104、详情 -120） |
| 主题 | 只有浅色；`tp.*` 是静态 hex，内联进组件后深色下不变 |
| 图标 | 39 个文件用 antd 图标，语义错位（工作台=人、任务中心=文档、ADB=品牌标） |
| 字号 | 292 处内联 `fontSize: 12`，无阶梯 |
| 徽标 | 35 处 antd 预设 Tag 色（#f6ffed 系）与灰绿底撞色 |
| 圆角 | 2/4/6/8/10/12 并存，无角色映射 |

## 二、三层结构

### 1. Token（`src/theme.ts` + `src/styles.css`）

- **尺寸**：`metrics`（顶栏 56 / 侧栏 208 / 折叠 56 / 页边距 16 / 控件 32），
  只在 theme.ts 声明，CSS 侧 `--tp-metric-*` 同值，漂移测试对表。
- **色**：`tp`（浅色）/ `tpDark`（深色）**同形**（`tpDark: typeof tp` 编译期钉住）；
  `tokensFor(mode)` 取具体值。`tpv` 是同形的变量形态（`var(--tp-…)`），**DOM 内联一律用它**。
  约定：React style/className → `tpv.*`；ECharts / Monaco / 需要算术的颜色 → `tp.*` 或
  `tokensFor(mode)`（canvas 不认 CSS 变量）。
- **Tag 三段色**：`tp.tag.<preset>.{fg,bg,bd}`，CSS 把 `.ant-tag-<preset>` 映射过去——
  35 处 `color="green"` 调用点不用改，色相统一为「浅底 + 深字 + 同相描边」。
- **阶梯**：`tp.radius`（2/4/6/8/10/12/999）、`tp.fontSize`（11/12/13/14/16/20/24）。
- CSS 类：`.tp-text-xs/sm/md/base`、`.tp-secondary/.tp-tertiary`、`.tp-num`、`.tp-mono`、
  `.tp-card`、`.tp-tablecard`、`.tp-filterbar`。

### 2. 骨架（ProLayout，`src/layout/shell.tsx`）

> **2026-11-22 收口：壳层整体改用官方 `@ant-design/pro-components` 的 ProLayout。**
> `layout="mix" + splitMenus={false}`：全宽顶栏（logo/项目切换/搜索/主题/用户）
> + 左侧整棵菜单；菜单滚动、展开折叠、固定头部/侧栏、响应式都是框架内建能力。
> 官方底部折叠钮关闭（`collapsedButtonRender={false}`），用顶栏最左按钮。
> 侧栏/头部背景接到我们的 CSS 变量；顶栏由半透明模糊钉回实色容器底。
> **2026-11-26 裁定：每页的标题块撤掉**——页面顶部不再画「大标题 + ⓘ + 说明行」，
> 位置感交给顶栏左侧的 `HeaderCrumbs`（`分组 › 页面 › 详情`，尾节点带说明悬停）。
> 页面只声明 `<PageHead title desc />`（登记给面包屑；`extra` 才画一行右对齐动作条）。

### 2.1 旧骨架说明（保留作背景）

```
.tp-app (100dvh)
├─ .tp-topbar 56        固定：logo / 项目切换 / 搜索(⌘K) / 主题 / 用户
└─ .tp-shell (flex:1, min-height:0)
   ├─ .tp-sidebar 208|56  内部滚动；底部折叠钮
   └─ .tp-main-content   唯一滚动容器（内边距 24、max-width 1600 居中）
```

- **滚动权只给两处**：侧栏自己滚、内容区自己滚；页面本身不滚。
- **面包屑在顶栏**（`.tp-crumbbar`，插在品牌区与全局操作区之间，用官方 `headerContentRender`
  钩子）：层级从侧栏菜单推（`navMenu.trailFor`），详情页追加页面声明的标题；
  菜单叶子不重复尾节点。正文因此从内容区第一像素开始（省 40~86px）。
- **禁止新增 `calc(100vh - N)`**：撑满用 flex + 每层 `min-height:0`。

### 3. 组件收口

- `ui/PageHead.tsx`（ProComponents `PageHeader` 适配层，`layout/ProjectGate` 再导出）、
  `ui/StateView.tsx`、`ui/Toolbar.tsx`、`ui/icons.tsx`（Lucide 同名导出）、
  `shared/roleName.ts`。
- **列表统一 `ui/AdminTable.tsx`（ProTable 适配层）**：默认关搜索/内置工具栏、无内建分页、
  统一白卡与中密度；**render 签名差异在适配层收口**（ProTable 是 `(dom, record)`，
  antd 是 `(value, record)`，不转会把进度环算成 NaN、把 null 改成 "-"）。
  接口页的列设置交给 `options.setting`，偏好落 `localStorage["tp.ptable.api"]`，
  自建 `applyColumnPrefs`/列设置弹层已退场；未换的只有「后端下发字段+操作符」的高级搜索——
  那是业务协议，不是布局轮子。详情页/导入预览里的嵌套表保留 antd `Table`（compact 场景）。

## 三、深浅主题

- 偏好三态：跟随系统（默认）/ 浅色 / 深色；`localStorage["tp_theme"]`，顶栏按钮循环。
- **首帧不闪**：`index.html` 内联脚本先写 `<html data-theme>`，与
  `ui/themeMode.ts#resolveInitialMode` 同一口径（两处实现，改动需同步）。
- antd 用 `antdThemeFor(mode)` 显式全量映射（**不用 darkAlgorithm**：它会改写品牌色与层次）；
  Monaco 切 `vs / vs-dark`；ECharts 按 `tokensFor(mode)` 重算并随 mode 重绘。
- 深色对比度实测：正文 14.2:1、辅助 4.68:1、Tag ≥6.17:1（AA 通过）。

### 3.1 双主题颜色逐项适配（2026-11-22 二轮）

方法：对**每种常用底**（layout 底、卡片白/深底、选中态、Tag 浅底）解对比度，正文/辅助
文字 ≥4.5:1（大字 ≥3.0），装饰性描边 ≥1.28:1；求解脚本在 `web/.tmp/solve*.mjs`
（亮度线性化 + 沿「底 → 锚点色」连线二分）。全部改在 token 层，调用点零改动。

- **浅景 text-3**：`#8A949E → #6B7680 → #667079`。前两版在深一档的底（layout #F6F8F7、
  选中态）上掉到 4.5 以下；现值在全部浅底 4.56–5.05:1。深色 text-3 `#8C99A4` 原本已过，未动。
- **浅景分层线**：`split #DCE1E6`、`border #CDD5DB`、`borderHover #B9C2CA`——
  保证分隔线在白卡与 layout 底都可见（≥1.28）但不抢内容。
- **功能色单源化**：`func.error → #B03A33`、`func.warning → #9A6404`（在**自己的浅徽标底**
  上 ≥4.5）。`antdTheme` 里 `colorError` 曾另抄 `#C0483F`，已收回引用 `tp.func.error`——
  同一红只允许一个出处。
- **Tag 前景/描边重解**：浅景 gold/orange/volcano/red 前景加深到 `#9A6404/#9A4B00/
  #98362F/#B03A33`（原值 2.6–4.3 不过线）；两套 `tag.*.bd` 全部沿底色同色相推出
  （浅景绿 `#C5DCD4` 系、深景绿 `#1C3F33` 系），描边可见且不与前景抢层级。
- **深色 Alert**：antd 深色下仍用浅粉底 `#FFF3F0` 配近白文字（1.11:1）。Alert 读全局
  `colorErrorBg/colorErrorBorder/…` 组件 token，在 `antdThemeFor(dark)` 里用 **tag 同相位
  色板**覆盖（error→volcano、success→green、warning→gold、info→blue），不新增色值。
- **空表占位行**：antd 给 `tr.ant-table-placeholder > td` 刷 `colorTextDisabled`（=text-4，
  在表底 1.9:1），且 Table **没有**对应组件 token（`placeholderColor` 在 5.29 不存在）——
  用 CSS 规则钉回 `--tp-text-3`（见 `styles.css` 的 `.tp-tablecard …` 规则）。
- **头像环**：`.tp-avatar` 描边改用 `--tp-primary-200`（原 border 色在深底上看不见）。
- **真 bug：场景页运行状态点**：`RUN_DOT` 硬编码浅景 hex（`#D3564F/#1D7257/#8B8E94`），
  深色底上近乎隐形 → 改 `tpv.func.*`，顺手把手抄棘轮 39 → 34。

## 四、图标与密度

- 图标：`@ant-design/icons` → `ui/icons`（Lucide，默认 1em / stroke **1.9**，2026-12-02 由
  1.75 上调——14–16px 下折算只有 1.0–1.2px，深底上发虚），调用点名不变。
- 表格：主列表 `size="middle"`（2026-12-02 起行 **37** / 表头 **34**：cellPaddingBlock
  12→8、inline 16→12），外层 `className="tp-tablecard"`（白卡 + 细边 + **6** 圆角），
  嵌套/预览表保留 `small`。

## 4.6 视觉收紧与对比度（2026-12-02 业主：「像个玩具，不是能商业化的软件」）

问题不在缺功能，在三件视觉事：文字层级糊、组件偏松、装饰偏软。全部改在 token 层，
调用点零改动。

- **文字色阶重排**（原 2=#5F6B76 / 3=#667079 只差 6 级，肉眼分不出）：
  浅景 `1 #1A222C / 2 #47525E / 3 #64707B / 4 #9AA4AE`（15.6 / 7.1 / 5.2 / 2.9）；
  深景 `1 #E9EEF2 / 2 #B9C3CB / 3 #97A3AE / 4 #6B767F`。四档互差 ≥20 级，1↔2↔3 均可辨。
- **深色底与卡拉开**：原 layout #0F1418 / container #161C21 只差 1.07，卡片完全靠边框立，
  一屏十几张卡就是「一堆描边方块」。现 `#0C1115 / #171E24 / #1E262D`，靠底色差分层。
- **圆角收一档**：`radius` 6/8/10/12 → `5 控件 / 6 卡片 / 8 浮层 / 10 大面`。
- **描边分级**：`split` 退到分隔线级（浅 #E4E9ED / 深 #29333B），`border` 才是围边
  （浅 #D3DAE0 / 深 #39454E）。结构线浅、围边线可见。
- **密度**：`controlH 32→30`、菜单项 `34→32`、组标题 `30→26`、Card `padding 20→16 /
  header 48→42`、Tabs gutter `24→20`。
  **列表密度是版式决定，不是用户偏好**：`AdminTable` 恒 `size="small"`，
  行距由 `cellPaddingBlockSM 7 / cellPaddingInlineSM 12` 定死。曾做过「舒适/紧凑」
  分段开关放在接口页工具栏右侧，看截图像开发调试面板，已删除（业主 2026-12-02 裁定）。
- **行高**：`.tp-text-*` 各收 1–2px（13px 正文 20→19），antd `lineHeight 1.5`。
- **字体栈**：`system-ui / Segoe UI` 提到最前——Windows 上原来的栈直接落雅黑，
  IP / 耗时 / ID 这些数字在 12–13px 下糊成一团。
- **表头**：`12px/500/text-3` → `12px/600/text-2 + 0.01em`；单元格 `tabular-nums`。
- **装饰去冗余**：设备卡撤掉左侧 4px 状态带（与 8px 圆点 + 状态 Tag 是同一件事说三遍，
  且彩条让卡片四边不等，是「玩具感」主要来源），状态改由「圆点扫读 + Tag 读文」两级表达。
- **空态**：`ant-empty-description` / `.tp-empty-desc` 由 text-3 提到 text-2。

- 页面说明：一页一句话说明数据口径（如运行记录「四类触发方式的执行存档」），
  现在收在面包屑尾节点旁的 ⓘ 悬停里，不再占正文高度。

### 4.6.1 三件「占高度又不像工具」的事（同日第二刀）

上一刀解决的是「灰」，这一刀解决的是「占」与「抢」：

- **筛选条不再折成三行**。`ListToolbar` 新增 `filtersCollapsible`：页面的快捷筛选件
  收进「筛选 · N」按钮，点开在**同一容器内**向下展开（不是 Popover——筛选条属于列表卡，
  portal 出去就不随页面滚动，reports.filters.test.tsx 也钉着「筛选件住在本页容器里」）。
  已开启：接口 / 场景 / 报告 / 缺陷 / 功能用例 / 运行记录 / 用例评审（7 页）。
  报告页 8 个筛选件 1440 视口实测 3 行 ≈ 100px → 1 行。
- **空表空态固定 240px**。此前把 `table` 拉到 100% 让「暂无数据」垂直居中，915 视口下
  空态吃掉 400–600px，一屏只剩一行字。现在 placeholder `td` 240px、内容顶对齐；
  `.tp-empty-fill` 改为顶部对齐 + 56px 上留白（垂直居中像「没加载完」）。
- **主按钮改中性深墨**。品牌绿留在链接、选中行、进度与图表；实心主按钮改为
  `action.primaryBg #1C2B26`（hover #263A32 / active #14201B），深色主题仍用提亮绿
  `#52B391`（深底上深墨会消失）。实现只覆盖 `components.Button.colorPrimary`——
  antd 的 solid 底取组件 token（button/style/index.js:364），而 link/text 按钮的字色取
  全局 `colorPrimaryText`，所以按钮中性化不会把链接染黑。
- **ProLayout 覆盖收敛**：顶栏/侧栏/内容区底色与顶栏高度改走 ProLayout 的 `layout token`
  （`header.colorBgHeader` 等），删掉 6 处 `!important`；搜索框与项目切换的宽度从内联
  style 挪进 `styles.css`（内联样式没有媒体查询，窄屏只能靠 `!important` 压）。
  全站仅存的一组 `!important` 只剩折叠侧栏 56px：ProLayout 把 `collapsedWidth=64`
  写死并同时写进 aside 的内联 style（SiderMenu.js:108 / :259），无 prop 可传。
- **布局偏好跨设备**：`usePersistedUiState` 写盘后 debounce 800ms 合并推送到
  `PATCH /personal/profile {prefs:{ui}}`（复用 `app_user.prefs`，无新表/新迁移）；
  登录后拉一次，远端优先、本地独有的键补推，失败静默。localStorage 仍是渲染期唯一读源。

### 4.6.2 伪装成控件的按钮、重复的入口（同日第三刀）

业主连看两处截图后的原话：「你见过什么系统里放个这玩意」。两句指向同一类错误——
**把内部调试便利当成了用户界面**：

- **密度开关删除**。接口页工具栏右侧曾有「舒适 / 紧凑」Segmented + 落盘偏好。密度是
  版式决定，不是用户选项（Linear 的 density 也是并入列设置，不是裸放工具栏）。现在
  `AdminTable` 恒 `size="small"`，行距由 `cellPaddingBlockSM 7 / cellPaddingInlineSM 12`
  定死，`DensityToggle` / `tableDensity` 两个文件一并删除，测试改为「恒 small 且不写偏好」。
- **顶栏搜索框改原生 button**。此前是 `readOnly` 的 `Input` 伪装按钮：有光标、可选中文本、
  看着能打字，点一下却只是弹命令面板。现在 `<button type="button" class="tp-shell-search">`
  = 放大镜 + 占位文案 + `Ctrl K` 键帽，自带 Enter/Space 与焦点环，不再补 `tabIndex` /
  `onKeyDown`。宽 260（≤1150 退成 30×30 图标钮），`overflow:hidden` 保证键帽不被切断。
- **裸 `+` 改成树底「新建模块」**。模块树标题行原有「回收站 ↺」与裸 `+` 两颗图标钮，
  `+` 与页面主按钮「新建接口」同形，读成同一个动作摆了两处。新建入口移到树底、
  整行文本 + 上方分隔线（Finder / Notion 的「新建文件夹」同款），标题行只留视图切换。
- **顺带修的两个顶栏缺陷**：① 面包屑 `ol` 是 `flex-wrap: wrap`，窄视口把页面名折到第二行，
  再被 20px 高的容器上下各裁一半（1024 实测只剩字的下半截）→ 禁掉换行、超长裁尾；
  ② 项目切换宽度随项目名长度变化（实测 316px），把搜索钮挤到 155px 并切断键帽 →
  宽度钉死 240（≤900 为 160）。

## 4.5 列表页统一版式（2026-11-26 业主：「风格完全不统一，筛选框/按钮好好排列」）

17 个列表页此前各抄一份骨架，长出四种形态：工具栏浮在页面底色上、筛选分两行、按钮夹在
筛选中间、「刷新」跑到第二行最左、ProTable 自带工具条又冒出一排图标。现在收成一套：

```
<div className="tp-fill tp-fill-body">              ← 满高正文
  [Col flex="288px" className="tp-fill-side"]       ← 左树（可选）：一张与右卡等高的卡
  <ListPanel toolbar={<ListToolbar … />}>           ← 右/主面板：工具栏 + 表 + 卡底脚注同卡
    <AdminTable … />                                ← 面板里的表不再画第二层边框
  </ListPanel>
</div>
```

- **`ui/ListPanel.tsx`**：唯一的面板壳（`.tp-listpanel` + `.tp-panel-toolbar`）。页面只传
  `toolbar` 与表本体，不再各写 `<Card styles={{body:{padding:0}}}>` + 内联 padding div。
- **工具栏两段分区**（`.tp-filterbar-main` / `.tp-filterbar-actions`）：
  左 = 一切影响「看到什么」的（视图 / 已存视图 / 高级搜索 / 列设置 / 页面筛选框），
  右 = 一切动作（刷新 / 导入 / 导出 / 回收站 / 主按钮）。外层不换行，筛选项多了在**左段内部**
  换行，动作恒在右边那一列——此前报告页九个筛选件把「刷新」挤到第三行最右。
- **主按钮恒在右组最末**（同屏唯一 primary）：接口/缺陷/文件/用例/计划/报告/定时任务同一顺序。
- 一页一条工具栏：页面的快捷筛选不再另起一行，统一通过 `ListToolbar` 的 `filters` 槽进来
  （`extra` 只放动作）。
- **卡片墙也是同一个面板**（2026-11-26 业主二次点名：「别单独将筛选和按钮放外边」）：
  设备管理的工具栏 / 卡片墙 / 卡底页码同样住进一张 `ListPanel`，墙在卡体里滚
  （`.tp-device-wall`）、页码在 `.tp-panel-foot`。此前这三段各自贴着页面底色，是这一轮
  唯一漏掉面板化的页。
- **数据集 / API Mock 同批统一**（2026-11-26）：
  - 数据集 = 左列表面板卡（工具栏进卡：视图 / 已存视图 / 高级搜索 / 列设置 + 新建，`compact`
    窄栏模式把视图收窄到 118）+ 右编辑面板卡（名称输入在左、粘贴/加列/加行/保存/关闭在右，
    网格在卡体里滚，变量名提示进卡底）。左栏 360 → 440：名称列终于有呼吸。
  - API Mock = 上下两张面板卡：① 服务（按内容高、最多 320 内部滚，卡头一行「Mock 服务 N 个 ·
    选一个看它的规则」+ 刷新/新建）；② 规则（吃剩余高度，卡头「规则 · 服务名」，工具栏一行，
    试匹配与公开地址进卡底）。此前三种容器并存：标题+按钮浮在页面底色、两张表裸铺、
    试匹配单独一张卡。
- **版本管理 / 版本视图同批统一**（2026-11-26，系统设置下两页）：
  - 版本管理：一张面板卡 = 工具栏（搜索 / 显示已关闭 / 启用版本管理 + 新建版本 / 刷新）
    + 表（`.tp-tablecard`，面板内自动免第二层框）+ 卡底页码。此前工具栏浮在页面底色、
    表裸铺、页码掉在卡外成一行。
  - 版本视图：一张面板卡 = 工具栏（版本下拉 + 刷新）+ 正文（元信息分区 `.tp-vv-meta`
    带下分隔线 → 五张资产卡 `.tp-vv-assets`）+ 卡底口径说明。元信息不再另套一张 Card。
- 例外只剩：任务中心的统计条是自己一张卡（读数是内容，不是筛选件）。
- **卡片墙（设备管理）的卡内结构**（2026-11-26 二次统一）：
  ```
  名字行   ● 设备名（省略号）              [状态] [停用]
  机型行   机型 · Android 版本（超长省略）
  读数行   [电量] [排队] 最后心跳 1m前       ← 不换行，心跳吃剩余宽
  序列号   192.168.1.01:5555               ← mono / tertiary
  ─────────────  动作条（margin-top:auto 贴底）
  测试连接          [Pilot][编辑][重连][强制释放][回收]
  ```
  - 动作条**恒一行**：卡里只留一个文字主操作，其余图标化 + tooltip（`aria-label` 同名，
    e2e/单测仍按 testid 找）。此前 5 个文字按钮 + 占用态的「强制释放」会换行，同排卡片
    被撑成 186/206/158 三种高度。
  - 网格 `--tp-wall-min: 276`：面板内可用宽要减左右内边距 24——1440 视口 4 列（卡宽 282）、
    1280 三列（旧值 376 只切 3 列，卡宽 389 里大片空白）。
  - 面板内的设备卡给最轻一档阴影（`--tp-shadow-s1`）：与面板同底色时只靠边框区分，会像
    「框里又画了一排框」。
  - 回收站视图：状态位说「已回收」（不报「离线」——设备已删除，报离线是误导），
    机型/电量/心跳三行不画（删掉的设备没有「此刻读数」），只留 serial 与删除人/时间。

## 五、验证

```bash
cd web
pnpm exec tsc -b
pnpm exec eslint src
pnpm exec vitest run                 # 1858 用例全绿
pnpm exec vite build --mode e2e
npx vite preview --port 5173         # 另起后端后：
node scripts/visual-snapshot.mjs http://localhost:5173 .tmp/snap   # 14 页 × 2 主题截图 + 布局读数
node scripts/dark-audit.mjs http://localhost:5173                 # 深色亮底巡检，0 处即通过
```

契约测试：`theme.drift.test.ts`（CSS var ↔ theme.ts，浅/深两块 + 呼吸光环分量）、
`theme.tokens.test.ts`（手抄棘轮，102 → 39 → 34）、`emoji.redline.test.ts`
（注释剥离已修 CRLF 盲区）、`ui/themeMode.test.tsx`（跟随系统 / 显式覆盖 / 首帧落盘）。

颜色专项巡检：`node .tmp/coloraudit.mjs`（14 页 × 浅/深两主题，逐元素读 computed
color/background/border 算对比度，28 组全过）——阈值即 §3.1 的那两条线。

## 六、列表页布局的三个坑（2026-11-22 截图复核后修）

1. **右列整块换行**：`<Col flex="auto">` 的 flex-basis 是 auto = 表格内容的 max-content；
   208px 树列 + 宽表 > 行宽时，antd `Row` 的 `flex-wrap: wrap` 把右列折到下一行、横跨全宽
   （表现为：工具栏占满屏宽、树卡片浮在上方孤零零）。修法：`flex="1 1 0"` + `min-width:0`。
2. **树卡片被拉长**：`Row` 默认 `align-items: stretch`，左列 Card 被拉到与右列等高，一两个
   节点也占 200+px。修法：`Row align="top"`。
3. **名称列被压扁**：无横向滚动时，固定列宽之和超过列宽，antd 把剩余列（名称）压到 60px，
   「查询订单」折成两行。修法：主表列宽收紧到能在 1440 右列放下（名称 200、方法 80、
   模块 100、副作用列 90–150），路径用 `ellipsis` + `title`。
   尝试过 `scroll.x` + `fixed` 左右固定列（蓝图书面做法），但 rc-table 会多渲染一行
   measure row，既有测试按「tbody 第几个 checkbox」勾选的断言全部错位——在测试契约改写
   之前先不用固定列。

工具栏一行放不下时的降级：次级动作（刷新/导入/导出）收成图标钮 + tooltip，视图选择器
150、搜索 180、环境 170；`筛选配置未取到` 仍保留可见文字（故障不许只藏在 tooltip 里）。

## 6.5 滚动条与溢出（2026-11-22 二次修复）

- **滚动条闪动**：`html { scrollbar-gutter: stable }` 预留槽位，内容高度在视口附近抖动
  （tooltip/popover 进出、ProTable 工具栏挂载）时不再出现「滚动条忽隐忽现 + 横向位移」。
- **滚动条太粗**：Windows Chrome 默认 17px。全局改为 10px 细滚动条（`scrollbar-width: thin`
  + `::-webkit-scrollbar`），thumb 用 `--tp-border`、圆角胶囊、透明轨道。注意体感宽度由
  `scrollbar-width: thin` 决定（Chrome 一旦声明它就忽略 webkit 宽度），所以不要再写 6px 死规则。
- **hover 出现超长滚动条**：两个来源——
  ① 工作台把账号下 **200 个项目卡全渲染**，页面实测 10038px（现在默认 12 个 +「显示全部」，
     实测 1568px）；
  ② 浮层贴近视口右/下缘时把文档撑宽撑高。`overflow-x: clip`（不产生滚动容器、不影响 sticky）
     + `.ant-tooltip/.ant-popover/.ant-dropdown/.ant-select-dropdown { max-width: calc(100vw - 16px) }`。
- ~~**页头吸顶重影**~~：2026-11-26 起页头整块撤掉（标题进顶栏面包屑），这条随之作废；
  留档是因为它解释过「吸顶条必须用实色底，不能用渐隐」——若以后再加吸顶工具条同理。

## 6.6 全屏记录编辑器版式（接口 / 功能用例 / 缺陷，2026-11-24）

截图诊断：旧版抽屉是 `Row/Col` 按内容高排，内容只占上半屏，右栏 1500 宽里只有一张
两列空表，下方三块死白；左栏标签与输入框同为 secondary 色，字段平铺无分组。

收敛后的骨架（`styles.css` 的 `.tp-record-editor*`，D287 首用于接口、D289 起三处共用；
字段壳统一用 `ui/EditorField.tsx`）：

1. **两栏满高**：档案栏 `flex: 0 0 360px` 独立滚动；工作区 `flex: 1 1 auto; min-height: 0`，
   主面板 `flex: 1` 吃满剩余高度。接口是「左档案 / 右请求」，功能用例与缺陷是「左内容 /
   右属性」，后者只加 `.tp-record-editor--side-right`（`order: 2` + 改左边框），不复制一套样式。
2. **满高链要接到 Tabs**：`RequestEditor` 根是普通 div，必须补
   `.tp-record-editor__fill > div { flex:1; min-height:0; display:flex; flex-direction:column }`
   再接 `.tp-fill-body`；只给 Tabs 加 `height:100%` 而父级没有确定高度，Body 页签仍会塌成内容高。
3. **左栏字段三层**：标签 12/500 用 `--tp-text-2`（不再与输入框同为 secondary）、必填点红、
   提示 `--tp-text-3`；可见性开关是带说明的独立行，不再和输入框混排。
4. **空态说下一步**：参数表空态写「还没有参数 + 点下方添加一行」，添加行收进表脚；
   Body=none 给虚线空态而不是空白；调试结果空态收成一行（旧版居中大 Empty 占白板）。
5. **URL 行是一条工具栏**：method / URL / timeout 同排，fill 模式下 URL flex 基准 200
   （1024 宽时超时输入框的 `ms` 附加宽约 150，基准 260 会把 timeout 挤到第二行）。
6. **参数表五列**：参数名 / 参数值 / 必填 / 描述 / 删。必填与描述写四元
   `["名","值","1|0","描述"]`；没填过元信息的行仍写两元，旧数据/导入/用例覆盖层形状不变。
   左栏宽度 `clamp(340px, 22vw, 400px)`：1024 不挤工作区，宽屏给档案更多呼吸。
7. **内容型表单（D289）**：功能用例左栏用 `.tp-case-form` 纵向滚动放名称/前置条件/步骤表/
   备注，步骤表 `.tp-step-table` 行内输入顶对齐、两列全空的行不提交；缺陷内容用
   `.tp-field--grow` + `.tp-defect-content` 吃掉左栏剩余高度（等宽字体、可纵向拉伸）。
   右侧属性栏的必填/提示仍走 `EditorField`，不另起一套标签样式。

## 七、已知残余

1. 手抄 Token 棘轮基线 34：画布节点与调试面板深色代码块的少量字面量，归 D48-d 待裁色包。
2. 接口页在 1440px 且**筛选配置/已存视图两个端点同时失败**时（本次 e2e 后端就缺 filter-meta），
   两个故障入口会把工具栏挤到第二行；端点正常时为单行。
3. 场景回收站视图多出「删除人/删除时间」两列，1440 下其余列会被等比压缩（未做横向滚动）。
4. antd 的 `<Empty>` 还留在表格占位与少量下拉里（测试把 `.ant-empty-description` 当把手），
   已用全局 CSS 统一观感；后续可逐页换 `StateView`。
5. 本轮未跑 Playwright e2e（需要完整后端与夹具）；已用 build + preview + 双主题截图与
   `dark-audit` 覆盖视觉面，交互契约由 1858 条单测兜底。
