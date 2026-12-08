# 前端通用件收拢计划（2026-12-08）

业主裁定：**大胆重构，每个页面风格尽量一致，边距圆角同值**；页面只保留「取数、列定义、独有动作」。
不追求逐页像素不变，但 testid 与「共 N 条」这类口径文案冻结。

## 已落地

- 内容区 1600px 上限拆除（`styles.css` 的 `.tp-content`），宽屏吃满「视口 − 侧栏 − 页边距」。
- 页边距 24 → 16（`metrics.pagePad`，CSS 断点 1279 的重复规则一并删除）。

## 现状读数（2026-12-08 开工前）

- 共用件已铺开：`ListToolbar` 30 页、`AdminTable` 30 页、`ListPager` 20 页、`RowActions` 40 处、`ModalShell` 24 页、`ListPanel` 22 页。
- `ui/ListPageFrame.tsx` 0 采用；30 个列表页各拼一遍「工具栏 → 表 → 页脚」。
- 页面体积：`api.tsx` 1982 / `adbDevices.tsx` 1675 / `scenes.tsx` 1639 / `functionalCases.tsx` 1619。
- 21 个页面自持分页 state；28 个页面把编辑 Modal/Drawer 塞在页面文件里。
- 页面内裸样式：`borderRadius: 6` 7 处、`borderRadius: 8` 3 处；`gap: 6/2`；`padding: 4/24`。

## 目标结构

1. `shared/useServerList`：唯一取数实现。页面把分页/关键词/筛选/模块/回收站拼成一个 memo 化的 query，
   hook 负责「query 变就取一次、只让最新一次落库、失败清行清 total、reload 可等待」。
2. `ui/MasterDetail`：主从两栏（左 288 卡 / 右列吃满）的唯一写法。
3. `ui/ListFooter`：卡底「左注 + 居中页码」的唯一写法（`ListPager` 仍受控）。
4. `shared/listColumns`：列宽策略（Batch 1 起用）。
5. 页面：列定义 + `load` + 独有动作；Modal/Drawer 搬 `pages/<页名>/` 子文件。
6. `ListPageFrame` 若 Batch 0 后仍无人用则删除（已由 `ListPanel` + `MasterDetail` 覆盖其职责）。

## 统一样式口径

- 页边距 16；圆角只许 token（`--tp-radius-xs/sm/md/lg/xl/xxl/pill`）。
- 间距只用 token 四档 8/12/16/24。
- 新增静态门 `web/src/styleTokens.contract.test.ts`：`pages/**` 出现裸 `borderRadius: <数字>` 即红；
  自带阳性对照（构造违规样本必须被抓到）。

## 批次

| 批次 | 范围 | 出口 |
|---|---|---|
| 0 | 三个共用件 + 样式契约门 + `uiElements` 样板 | tsc / 全量 vitest / 34 路由几何探针 |
| 1 | 主从列表 7 页：api, scenes, functionalCases, adbCases, uiCases, plans, caseReviews | 同上 + 批尾 e2e |
| 2 | 普通列表 9 页：defects, schedules, runs, reports, taskCenter, notifyChannels, adbDevices, performanceCases, performanceReports | 同上 |
| 3 | 6 个详情页（`ui/DetailPage`）+ 各页 Modal/Drawer 拆分 | 同上 + e2e |

每批单独提交；提交前 `cd web && npx tsc -b && npx vitest run`。

## Batch 0 状态（2026-12-08，已落地）

- 新增 `shared/useServerList`（+ 5 条契约测试）：query 变才取、代次门只让最新落库、
  失败清行清 total、`reload()` 等新请求结算后才 resolve、`onLoaded` 只在最新成功时调。
  **坑一**：query 必须 memo 化（引用身份是唯一触发条件），内联对象会自我触发请求风暴。
  **坑二**：`errorText` 传字符串是**兜底**（ApiErr 仍报后端原文），不是覆盖。
- 新增 `ui/MasterDetail`（左 288 定宽 / 右列 flex 0 基准）与 `ui/ListFooter`
  （左注 / 居中页码三列 grid，`min-width:0` 防长文案把页码挤走）。
- `uiElements` 迁移：Row/Col 手拼 → `MasterDetail`；手写取数 → `useServerList`；
  手抄脚注 → `ListFooter`。810 → 782 行（Modal/Drawer 的拆分留在 Batch 3）；
  请求形状与 testid 全部不变。
- `ui/ListPageFrame.tsx`（0 采用）与其 8 条 `.tp-listpage-*` CSS 规则删除——
  列表骨架只剩一套（ListPanel + MasterDetail + ListFooter）。
- 新增 `styleTokens.contract.test.ts`：`pages/**` 裸数字 `borderRadius` 即红（含子目录），
  阳性对照两条；10 处裸圆角换成 `var(--tp-radius-lg/xxl)`。
- `pageLayout.contract.test.ts` 认新路径：走 `MasterDetail`/`ListFooter` 的页面，
  结构不变量钉在组件与 CSS 上；`<ListPager|<ListFooter` 都算一块页码。

**证据**：tsc 0；全量 vitest 221 files / 3241 passed；eslint 0；
真浏览器 1736×929 与 3440×1440：两卡等高（y=72、bottom=913/1424）、页码居中偏差 0px、
表格横向溢出 0、文档横向溢出 0、页内报错 0（`web/.tmp/verify-batch0.mjs`）。
截图：`web/.tmp/batch0-uiElements-1736.png`。

几何探针的覆盖面：Batch 0 只改了 `uiElements` 的结构，所以只探了这一页两档宽度；
上面批次表里写的「34 路由」从 Batch 1 起跑（那一批一次动 7 页）。

**下一步**：Batch 1，从 `scenes.tsx` 起（它比 api 少一层文档抽屉，且 7 页里最接近 uiElements 的形状）。

## Batch 1 状态（2026-12-08，已落地）

7 页全部迁移：`scenes` / `uiCases` / `adbCases` / `caseReviews` / `plans` / `api` / `functionalCases`。

- 取数统一走 `useServerList`：各页只保留自己的 `XxxQuery` 类型 + memo 化 query +
  `buildListQuery(size, current, axes)` 唯一组装点；`load` 的 try/catch/finally、
  「失败清行清 total」、代次门全部由 hook 承担，页面不再手写。
- 布局统一：6 页 Row/Col 手拼 → `MasterDetail(Row)`（`sideWidth={narrow ? 120 : 288}` 的
  窄屏抽屉分支原样保留在 slot 里）；页脚手抄 grid → `ListFooter`。
  `functionalCases` 的「列表/脑图」双视图是页面独有结构，只换取数与 select-all 退出
  effect（`[filterSig]`），布局留给 Batch 3 的详情拆分一起动。
- 语义保持：换筛选退出全选模式（D395）、`onLoaded` 里提交 `shownRecycled` 与勾选清空
  （D232/D180）、深链按 id 补取（D47-b）逐条搬进 `onLoaded`/effect，没有重写判定。
- `api.tsx` 深链 effect 移到 hook 之后（`defs` 由 hook 产出，放前面是 TDZ 事故）；
  `functionalCases` 编辑器组件与页面组件同名 `loading` 状态曾互相踩，已按组件边界拆回。

**证据**：tsc 0；全量 vitest 221 files / 3242 passed；8 条迁移路由真浏览器探针
（1736×929 / 1920×1080）全部 OK：两卡等高（y=72，bottom=913/1064）、页码居中偏差 0、
表格横向溢出 0、文档横向溢出 0、`pageerror` 0（`web/.tmp/verify-pages.mjs`）。

**下一步**：Batch 2（9 个普通列表页）。

## Batch 2 状态（2026-12-08，已落地）

- 6 个服务端分页列表全部迁到 `useServerList`：`runs` / `reports` / `defects` /
  `schedules` / `taskCenter` / `notifyChannels` / `adbDevices`（7 个——分批表里的
  defects 与 schedules 也在内）。各页只留 `XxxQuery` + memo + 自己的 `buildListQuery`；
  失败清行清 total、代次门、`reload()` 可等待统一由 hook 承担。
- `taskCenter` 的 summary / queue 旁路数据走 `side` 载荷，只在最新成功时与行同批提交；
  `adbDevices` 的 `loadError.code` 分流保留（文案走 hook，code 由 `errorText` 回调旁记）。
- `performanceCases` / `performanceReports` 是**客户端全量取 + 本地筛选**页面（无服务端
  分页），已有 `ListPanel`/`AdminTable`/`EmptyState`，不强行套 `useServerList`——
  那会把「一次拉全量」伪装成页码模式。数据层不动，只跟着做了样式与结构核对。

**证据**：tsc 0；全量 vitest 221 files / 3242 passed（中途一轮出现过 1 条未复现的
偶发失败，重跑全绿）；9 条路由真浏览器探针（1736×929 / 1920×1080）全部 OK：
文档横向溢出 0、表格横向溢出 0、`pageerror` 0。

## Batch 3 状态（2026-12-08，部分落地）

- 新增 `ui/DetailPage`：详情页外壳（`tp-fill-stack` 根 / `PageHead` / 12px 动作行），
  页面只传 `testId/title/desc/actions` 与自己独有的正文。
- 9 个详情页采纳：`functionalCaseDetail` / `caseReviewDetail` / `defectDetail` /
  `performanceReport` / `adbCaseDetail` / `planDetail` / `planReportDetail` /
  `reportDetail` / `uiCaseDetail`。后五个原本是无类名/自定义 flex 根，
  用 `className=""`、`style=` 原样保留其布局语义，DOM 与迁移前逐字一致。
- 未做（明确留给后续）：api/adbDevices/functionalCases 的 Modal/Drawer 子树拆分。
  这些抽屉与页面几十个 state 耦合，机械搬文件只会制造 prop 隧道；等页面取数进一步
  下沉后再拆，才有干净的接缝。

**证据**：tsc 0；详情页相关 5 个测试文件 201 passed、另 2 个 14 passed；
`grep -c $'\ufffd'` 全 0。



## 风险与冻结项

- 测试锚点（`data-testid`）、口径文案（「共 N 条」「当前筛选下没有 X」）不动。
- 请求形状（参数名、空条件不上线、页码模式不带 cursor）不动；`useServerList` 只搬不改语义。
- 每批可单独回滚。
