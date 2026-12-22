# 壳层 rail + 顶部下划线二级页签 —— MeterSphere 3.2.9 实采与 TestPilot 对位审计（D704）

> 采样口径：2026-12-22，**在线 MS**（`http://192.168.1.5:18000`）已登录会话的真实截图 + DOM 量测 +
> 本地 MS 源码（`D:/item/metersphere`，只读参照）+ 本仓源码与真浏览器量测（1280×800，`http://127.0.0.1:5173`）。
> 不是根据旧台账推测：本文所有像素、行号、CSS 规则都能在下面的证据路径里复查。
> 本文件是 D704（原任务卡写 D689，lead 已更正为 D704）的审计部分；只读审计，不改任何别人的文件。

## 0. 结论（先看这三条）

1. **MS 的左侧 rail 是 44px，不是 56px。** `GAP-BASELINE.md:22` 的「宽约 56px」是把 1440×900 缩到
   1280×800 的像素粗估（`44 × 1280/1440 ≈ 39`，也不等于 56）；源码 `--asideWidth: 44px` 与像素
   边界（x=0..43 紫、x=44 起 #F5F6F7）两路互证。**保留此更正，不改 GAP-BASELINE.md**（不在本卡 write scope）。
2. **MS 顶栏 44px 高，白底，底部 1px `#e6e6e6`。** TestPilot 现为 56px 高（`theme.ts:250` /
   `styles.css:23`），无底边线（业主 2026-11-26 明确裁定不要下边线）。
3. **TestPilot 顶部页签的下划线视觉已基本对齐 MS，本轮只补了 hover 字色 + 契约钉**：
   2px 下划线、整项宽、14px、不加粗，MS 与 TP 逐项一致（见 §2、§4）。MS `is-active` 是
   `border-bottom:2px solid #783887`；TP 写的是 `var(--tp-primary-600)`，在 theme-purple 把主色改成
   MS 紫之前它还是现网绿 `#1D7257`——颜色归属主色梯度，不在本卡改（主题 token 是 theme-purple 的 write scope）。

**没做的部分：rail 收窄到 44px / 紫底 icon-only。** 原因见 §6：宽度有两个同源真相（`theme.ts` 的
`metrics.siderW` 与 `styles.css` 的 `--tp-metric-sider-w`，还有 `theme.drift.test.ts` 逐项对表），
而 styles.css 与 theme.ts 都不在本卡 write scope；只改一边会让顶栏 offset 与 sider 实宽错位。列在第 §7 的
协同清单里，留给主题/壳层宽度那一单一起改。

## 1. 在线 MS 实测（真截图逐像素）

截图目录：`docs/ms-3.2.9-live-evidence/screenshots/`（1280×800）。

### 1.1 左侧 rail

| 项 | 实测 | 证据 |
|---|---|---|
| rail 宽 | **44px**（x=0..43） | `track_home.png` y=300：x=43 为 rgb(120,56,135)，x=44 起 rgb(245,246,247) |
| rail 底色 | **#783887**（rgb(120,56,135)） | 同上，整列从 y=0 到 y=800 |
| rail 形态 | **折叠态 44px、icon-only**（截图 44px 宽的列里只有图标，没有任何文字）；展开态 150px 才带标题 | `--asideWidth: 44px; --asideOpenWidth: 150px`，`framework/sdk-parent/frontend/src/styles/business/main.css:80-81`；`AsideMenus.vue:208-214`（`el-menu--collapse` 用 `--asideWidth`，展开用 `--asideOpenWidth`） |
| 一级菜单 | 8 项：工作台 / 测试跟踪 / 接口测试 / UI 测试 / 性能测试 / 报表统计 / 项目设置 / 系统设置 | `AUDIT-DOM.md` §1；`AsideMenus.vue:213` 用 `width: var(--asideWidth)` |
| rail 激活态 | 当前行底 `var(--color)`（实测 rgb(113,27,142) = #711B8E），白 icon；高 56px（y=157..212） | 截图逐像素；`ms-app.css`: `.ms-menu-vertical>li.is-active{background:var(--color)!important;mix-blend-mode:hard-light;color:#fff!important}` |
| 图标 | 22px（`.ms-menu-img{font-size:22px}`） | `AsideMenus.vue:226-230` |
| 展开/折叠 | 折叠 44 / 展开 150（`--asideOpenWidth`）；截图是折叠态 | `main.css:80-81`; `AsideMenus.vue:208-214` |

### 1.2 顶栏与二级页签

| 项 | 实测 | 证据 |
|---|---|---|
| 顶栏高 | **44px**（y=0..43；y=43 是 1px #e6e6e6 底边，y=44 起 #F5F6F7 内容区） | `track_home.png` x=60 / x=200 / x=700 同一读数 |
| 顶栏底边 | 1px `#e6e6e6` → rgb(230,230,230) | 同上 |
| 顶栏内容 | 左：`项目: KBook` 下拉；其右：横向下划线二级页签；右：帮助/铃铛/工作空间/语言/用户 | `AUDIT-DOM.md` §1、§1.1 |
| 页签形态 | Element Plus `el-menu--horizontal`，平铺 `<li>`，**不是可关闭多页签** | `ApiHeaderMenus.vue:6-21`（mode="horizontal"） |
| 页签例子（接口测试） | 首页 / 接口定义 / 接口自动化 / 测试报告 | `ApiHeaderMenus.vue:7-20` |
| 激活下划线 | **2px 实线**，y=37–38，色 `#783887`，x=264..311 = **48px** | `track_home.png` 逐像素扫 y=37 |
| 激活项文字 | 同一张图 y=20 深色像素在 x=276..300（约 25px 宽）→ 48px 线 = 文字 + 两侧 padding | 同上 |
| 项内边距 | `padding: 0 10px`（就是 48 = 25 + 20 的出处） | `ApiHeaderMenus.vue:109-111`（scoped `.el-menu-item`） |
| 页签字号 | 14px | `.el-menu-item{font-size:14px;…}`，`ms-app.css`（Element 原样式） |
| 字重 | **不设 font-weight**（=400，不加粗） | 对 `ms-app.css` 里 `el-menu` / `horizontal` / `header-menu` 相关规则的复核：没有任何 `font-weight` |
| 激活字色 | `#303133`（`.el-menu--horizontal>.el-menu-item.is-active{…;color:#303133}`） | `ms-app.css` |
| 未激活字色 | `dimgray` = #696969（`.header-menu.el-menu--horizontal>li{…color:dimgray}`） | `menu-header.css:1-5` |
| hover | 只把字色提到 `#303133`，**底色仍 #fff**（horizontal 的 hover 规则覆盖了 `background-color:#f2ebf3`） | `ms-app.css`: `.el-menu--horizontal .el-menu-item:not(.is-disabled):hover{background-color:#fff}` + `…:hover{color:#303133}` |
| 高度 | `.header-menu.el-menu--horizontal>li{height:39px;line-height:40px}`，落在 44px 顶栏里 | `menu-header.css:1-5` |
| 横向菜单底边 | Element 默认 1px #e6e6e6，但 MS 用 `.el-menu.el-menu--horizontal{border-bottom:none!important}` 取消了，靠 `#menu-bar` 的 1px | `menu-header.css:35-37`; `ApiHeaderMenus.vue:92-95` |
| 顶栏其余元素 | `#menu-bar{border-bottom:1px solid #e6e6e6;background-color:#fff}` | `ApiHeaderMenus.vue:92-95` |

### 1.3 MS 实测原句（可复跑）

- 像素脚本：`web/.tmp/` 下的一次性 Python 读图；截图是 `docs/ms-3.2.9-live-evidence/screenshots/track_home.png`。
- 样式规则来自在线站点导出的 `web/.tmp/ms-app.css`（约 226KB，不入库）。
- 在线 DOM 实采 JSON：`web/.tmp/audit-ms-top-tabs.json`（8 个模块的页签文案）。

## 2. MS 源码证据（本仓外只读参照）

| 事实 | 文件:行 |
|---|---|
| `--asideWidth: 44px; --asideOpenWidth: 150px;` | `D:/item/metersphere/framework/sdk-parent/frontend/src/styles/business/main.css:80-81` |
| rail 用 `width: var(--asideWidth)` | `…/components/layout/AsideMenus.vue:213` |
| 横向页签 `<el-menu mode="horizontal">`，条目是 `<el-menu-item :index=…>` | `…/api-test/frontend/src/business/head/ApiHeaderMenus.vue:6-21` |
| 顶栏条 `#menu-bar{ border-bottom:1px solid #e6e6e6; background-color:#fff }` | 同上 `:92-95` |
| 本模块 `.el-menu-item{padding:0 10px}`（scoped） | 同上 `:109-111` |
| `.header-menu…>li{height:39px;line-height:40px;color:dimgray}` | `…/styles/business/menu-header.css:1-5` |
| `.el-menu.el-menu--horizontal{border-bottom:none!important}` | 同上 `:35-37` |

在线 CSS（`web/.tmp/ms-app.css`）关键规则原文：

```css
.el-menu--horizontal>.el-menu-item.is-active{border-bottom:2px solid #783887;color:#303133}
.el-menu--horizontal .el-menu-item:not(.is-disabled):focus,
.el-menu--horizontal .el-menu-item:not(.is-disabled):hover{outline:0;color:#303133}
.el-menu--horizontal>.el-menu-item:not(.is-disabled):hover{background-color:#fff}
.el-menu-item{font-size:14px;color:#303133;padding:0 20px;…;box-sizing:border-box}
```

> 注：最后一条 `padding:0 20px` 被 ApiHeaderMenus.vue 的 scoped `.el-menu-item{padding:0 10px}` 盖住；
> 实测下划线 48px = 文字 25px + 20px 内边距 + 边框/取整，与 `0 10px` 一致（如果真是 20px，线应该 ~65px）。

## 3. TestPilot 现状（改前）

| 部件 | 现状 | 源码位置 |
|---|---|---|
| 侧栏展开宽 | 208 | `web/src/theme.ts:251`（`siderW: 208`）; `web/src/styles.css:24`（`--tp-metric-sider-w: 208px`） |
| 侧栏折叠宽 | 56 | `theme.ts:252`; `styles.css:25`; `styles.css:396-411`（!important 强压 ProLayout 的 64） |
| 顶栏高 | 56 | `theme.ts:250`; `styles.css:23` |
| 侧栏底 | 白（`t.bg.container`），不是紫 | `shell.tsx:242-251`（`sider: { colorMenuBackground: t.bg.container }`） |
| 侧栏一级菜单 | ProLayout 文字菜单（9 项，含「快捷调试」），非 icon-only | `shell.tsx:284-289` menuItemRender; `navMenu.tsx` |
| 侧栏选中标记 | 3px 左竖条 | `styles.css:379-387` |
| 顶栏内容 | 项目选择器 + 页签条（`headerContentRender`），无面包屑 | `shell.tsx:275`; `shell.tsx:270` 的 `breadcrumbRender={false}` |
| 页签条 | `ShellTabs.tsx`，固定段（当前模块二级叶子）+ 历史段（详情） | `ShellTabs.tsx:94-114` |
| 下划线 | active `2px solid var(--tp-primary-600)`；inactive `2px solid transparent` | `ShellTabs.tsx:195` |
| 内边距 | `0 10px` → 线与整项等宽 | `ShellTabs.tsx:196` |
| 字号 | `var(--tp-fs-base)` = 14 | `ShellTabs.tsx:198`; `theme.ts` 字号 |
| 字重 | 未设（400，不加粗） | `ShellTabs.tsx` 无 fontWeight |
| hover（改前） | **无任何反馈** | grep `ShellTabs.tsx` 无 hover/mouse 处理 |
| 主色 token 现值 | 浅色 `#1D7257`（绿），深色 `#5BC49C` | `styles.css:82`、`:153` |

真浏览器量测（1280×800，登录后 `http://127.0.0.1:5173/`，截图 `web/.tmp/shell-before-1280.png`，不入库）：

| 部位 | 量测 |
|---|---|
| sider | x=0..207，宽 208，高 800，白底 |
| header | x=224..1263，高 56 |
| 页签条 | x=224，宽 546，高 56 |
| 当前 tab（「项目与工作台」） | x=224，w=104，h=56；文字 x=234，w=84；`padding: 0 10px`；color rgb(26,34,44)；14px/400 |
| 当前 tab 下划线 | x=224..327（104px = 整项宽），y=54–55，2px，rgb(29,114,87) = #1D7257 |
| 未激活 tab | x=332，w=94.64；color rgb(92,103,114)；borderBottom 2px transparent |
| 页签数量 | 当前模块 2 条（「项目与工作台」+ 1 条）。**不因为数量/文案与 MS 不同而改**，这属于导航信息架构 |

## 4. TestPilot 与 MS 差异表

| 项 | MS 3.2.9 | TestPilot（本轮前） | 本轮动了吗 | 判定 |
|---|---|---|---|---|
| rail 宽 | 44 | 208 | 否（§6） | 差距，需协同 |
| rail 折叠宽 | 44（同值） | 56 | 否 | 差距 |
| rail 底 | #783887 紫 | 白 | 否 | 差距 |
| rail 形态 | 图标（+展开 150 带字） | ProLayout 文字菜单 | 否 | 差距 |
| 顶栏高 | 44 | 56 | 否 | 差距 |
| 顶栏底边 | 1px #e6e6e6 | 无（业主 2026-11-26 明确不要） | 否 | **业主已裁定，保留不画** |
| 二级页签下划线 | 2px #783887，整项宽 | 2px `--tp-primary-600`，整项宽 | 颜色待 theme-purple | **形状已对齐** |
| 页签字号 | 14 | 14 | 否 | 一致 |
| 字重 | 400 | 400 | 否 | 一致 |
| 激活字色 | #303133 | `--tp-text-1` #1A222C | 否 | 同一档深色正文，可接受 |
| 未激活字色 | dimgray #696969 | `--tp-text-3` #5C6772 | 否 | 同一档次级字色 |
| hover | 字色 → #303133，底 #fff | 无反馈 | **是：字色 → text-1** | 已对齐语义（不改底） |
| 页签可关 | 否 | 历史段可关（业主 2026-12-10 要求） | 否 | **业主已裁定，保留** |
| 固定段 + 历史段 | 单组 | 固定段 + 历史段（竖线分隔） | 否 | **业主已裁定，保留** |

## 5. 本轮实际落地（D704）

1. `web/src/layout/ShellTabs.tsx`：
   - 加 `hoverKey` state（`useState`）+ 页签按钮 `onMouseEnter/onMouseLeave`；
   - 字色 `active || hoverKey === t.key ? var(--tp-text-1) : var(--tp-text-3)`；
   - 注释补上 MS 实测依据（y=37–38 的 2px #783887、48px 整项宽、14px 无加粗）。
   - **没有动**结构 / `role="tablist"` / `data-testid` / `className="tp-shell-tabs"` / 固定+历史分段 / 宽度 / 换行 / 滚动逻辑。
2. `web/src/layout/shell.test.tsx`：新增 `describe("D704 顶部页签下划线视觉对齐 MS")` 两条：
   - 选中项 `borderBottom === "2px solid var(--tp-primary-600)"`、未选中 `2px solid transparent`、全部 `padding 0px 10px`、字号 `var(--tp-fs-base)`；
   - hover 未选中项：字色 text-3 → text-1，`backgroundColor` 仍 transparent，离开后回 text-3；aria-selected 与下划线不变。
3. `docs/ms-3.2.9-live-evidence/AUDIT-SHELL.md`：本文件。

验证：`cd web && npx tsc -b` 通过；`npx vitest run src/layout/shell.test.tsx` **37/37 通过**（含新 2 条）。
`shellTabs.test.tsx` 本轮的 11 条失败是**既有欠账**，与本轮改动无关：
`navMenu.tsx:55` 的「快捷调试」（D514 引入）没同步进该测试的 `API_TABS` 名册，固定段多出 1 项后索引整体错位。
不是我的 write scope，未动它；详见 §8。

## 6. 为什么本轮不做 rail 收窄（需协调）

1. `metrics.siderW: 208` 在 `web/src/theme.ts:251`，`--tp-metric-sider-w: 208px` 在 `web/src/styles.css:24`，
   `theme.drift.test.ts`（逐项对表）要求两者同值。**这两个文件都不在 task-6 的 write scope**（lead 裁定：
   theme-purple 本轮只改主色梯度；`styles.css` 壳层段不许动）。
2. `styles.css:429-436` 的顶栏 `inset-inline-start/width` 读 `--tp-metric-sider-w`；`theme.ts:253` 的
   `siderWidth={metrics.siderW}` 读 TS 侧。**只改一个就会让顶栏与侧栏错位 164px**；必须同一提交里一起改。
3. `styles.css:396-411` 把折叠态硬编码的 64 强压成 56（`!important`），要改成 44 得同时改这两条规则和
   `theme.ts:252`。
4. 追加的视觉改造（紫底、icon-only、22px 图标、悬停展开 150）需要 sider 背景 token 与 `navTheme`
   相关 token 调整，同样属于 theme-purple 的主色/主题层。

结论：**壳层结构（组件+页签）归本卡，但宽度 token 在别人 write scope 里**；本卡不越权修改。

## 7. 后续精确清单（给下一张壳层宽度/主题卡）

| # | 文件:行 | 改什么 | 配套 |
|---|---|---|---|
| 1 | `web/src/theme.ts:250-252` | `topbarH: 44`、`siderW: 44`、`siderCollapsedW: 44` | 与 #2 同提交 |
| 2 | `web/src/styles.css:23-25` | 三个 `--tp-metric-*` 同值 | `theme.drift.test.ts` 对表 |
| 3 | `web/src/styles.css:396-411` | 折叠 !important 的 56 → 44（4 条宽度 + 占位块） | ProLayout collapsedWidth 64 仍需强压 |
| 4 | `web/src/styles.css:429-436` | 无需改（读变量），但要重测顶栏 offset | 真浏览器 1280 复量 |
| 5 | `shell.tsx:242-251` | sider 背景 `#783887`（浅）/深色对应；或 token `colorMenuBackground` 换紫 | 需新增 theme token |
| 6 | `styles.css:367-387` | 侧栏文字色/左竖条改紫底白 icon 的选中态 | 与 #5 一起 |
| 7 | `shell.tsx:284-289` + `navMenu.tsx` | 一级菜单 icon-only（22px 图标、13px 标题）；hover 展开 150 | — |
| 8 | `web/src/shared/statsWall.test.tsx:31` | 注释里 208 只是说明性数字（非断言），改宽后可留下 | — |
| 9 | `docs/ms-3.2.9-live-evidence/GAP-BASELINE.md:22` | 「56px」应为 44px（本卡无 write scope，未改） | 提一给 lead |

## 8. 风险 / 验证缺口（诚实口径）

- **jsdom 无排版**：新测试只钉行内样式字符串（`style.borderBottom` 等），量不到「下划线实际多宽 / 比文字多几 px」；
  真浏览器改前量过（104px = tab 全宽，y=54–55，2px）。改后**未真浏览器复量 hover**（本轮只有字色变化，无布局影响）。
- **hover 在真机需确认**：`onMouseEnter` 只对未选中项改字色，选中项默认已是 text-1；若未来加 CSS transition，
  `motion.contract.test.ts` 不禁 transition，但请另测一次。
- **MS 在线会话**：本卡复核用的是已采截图、在线导出 CSS 与本地 MS 源码；本轮没有再登录 MS 站点。
- **既有欠账**：`shellTabs.test.tsx` 的 `API_TABS`（`:44`）缺「快捷调试」，11 条红是 D514 遗留，
  修法是把「快捷调试」插到 `API_TABS` 的第 4 位并同步 `TRACK_TABS/TASK_TABS` 相关的索引断言；**不在本卡改动**（避免把无关欠账混进提交）。
- **GAP-BASELINE.md:22 的 56px**：那是 1440×900 截图缩到 1280 的粗估；在线 CSS 与源码是 44px。未改他人文件。
- **主色未落**：theme-purple 还没提交（`theme.ts` 仍 `#1D7257`）。本卡用 `var(--tp-primary-600)`，
  主色一改即变紫 #783887，不需要再动这里。

## 9. 参考（本文件依据的全部路径）

- `docs/ms-3.2.9-live-evidence/screenshots/track_home.png`（1280×800，在线 MS，接口测试首页）
- `docs/ms-3.2.9-live-evidence/AUDIT-DOM.md` §1、§1.1（在线 DOM 实采，44px rail / 各模块页签文案）
- `docs/ms-3.2.9-live-evidence/GAP-BASELINE.md:22-26`（注意 :22 的 56px 是粗估）
- `web/.tmp/ms-app.css`（在线 MS 导出样式，临时，不入库）
- `web/.tmp/audit-ms-top-tabs.json`（在线 MS 页签实采，临时，不入库）
- `web/.tmp/shell-before-1280.png`（TestPilot 改前 1280×800 截图，临时，不入库）
- 在线 MS 源码（只读）：`D:/item/metersphere/framework/sdk-parent/frontend/src/styles/business/main.css`、
  `…/styles/business/menu-header.css`、`…/components/layout/AsideMenus.vue`、
  `D:/item/metersphere/api-test/frontend/src/business/head/ApiHeaderMenus.vue`
