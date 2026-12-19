# P2 批次的 e2e 组合方案（业主第 5 条：精简 + 组合）

> 本文**只是方案**，不是执行记录。业主口径：全部做完才统一跑 e2e；e2e 要精简和组合，
> 判断哪些可以同步跑、哪些没必要过深。本文就是那个判断。
> 前置事实：e2e 走独立库 `testpilot_e2e` + `alembic upgrade head`（见 `e2e/globalSetup.mjs:17`），
> **不受 dev 库停在 0119 的影响** —— 也就是说 D600 那四个筛选在 e2e 车道里是能真跑的，
> 不必等业主批 dev 库迁移。

## 1. 现状：现有 5 个 spec 与本轮 P2 改动零交集

| spec | 覆盖 | 与本轮关系 |
|---|---|---|
| `auth.spec.mjs` | 登录/项目切换/错误口令 | 无关 |
| `layoutOptimization.spec.mjs` | ≤1200 与 1440 两档布局 | 无关 |
| `layoutParity.spec.mjs` | 三档视口零溢出、首屏 ≤8 列 | **间接相关**（见 §3.1） |
| `overlays.spec.mjs` | 顶栏与浮层不撑滚动条 | 无关 |
| `sceneList.spec.mjs` | 场景列表/画布同源、拖拽、调试抽屉 | 无关 |

本轮 P2 改了 8 块（D600/D606/D610/D611/D612/D615/D616/D618/D620），**一条 e2e 都没覆盖**。

## 2. 什么值得过 e2e，什么不值得

判据（按本仓已有口径，不是新发明）：

1. **jsdom 抓不到、只有真浏览器才抓得到的**，才值得付 e2e 的代价（一次构建 + 起后端 + 起前端）。
   排版、真实字体度量、浏览器事件、跨页面导航都是这一类。
2. **纯逻辑与形状**（口径文案、字段可选性、筛选谓词、权限降级）**不该进 e2e** ——
   本批已经用单测钉死（batch-a~f 共 37 条后端 + 31 条前端 + 本轮契约门）。
3. **已有门守着的**不重复：`product.contract`（列宽/BulkBar/Empty）、`navRoute`（路由）、
   `theme.tokens`（色值棘轮）都在 vitest 里，e2e 再验一遍是浪费车道。

## 3. 值得进 e2e 的：合成 **2 条**，不是一条一块

### 3.1 条一：「首页三块 + 报表打印」跨页串跑（D616 / D618 / D610）

一条用例串四步，共用同一次登录与同一个项目（`seedProject` 已有这能力）：

1. `#/api-home`：定时任务段画「已启用 0 / 共 0」+ 空态说明；**建一个定时任务后回来断言变 1/1**。
   为什么值得：D616 这个 bug 就是「段缺失时整页崩」，而 vitest 里夹具是手写的、
   永远缺不到点上。真后端返回的 `HomeScheduleBlock` 才是真相。
2. `#/performance`：两块最近列表各 5 条 + 口径句；**改一条用例的更新时间后断言它排到第一**。
   为什么值得：`RECENT_LIMIT = 5` 与 `updated_at` 排序是真后端行为，单测用假数据验不出来。
3. `#/analysis`：新建报表定义 → 点 ⋮「生成打印件」→ 断言 HTML 落盘 + **文案不谎称已导出 PDF**。
   为什么值得：打印走 `window.open` + Blob，jsdom 里根本没有 `window.open`。
4. 顺带断言页签条含「分享管理」且点进去不白屏 —— 这条直接钉住本轮真浏览器抓到的那个白屏
   （`ff53d89`）。契约门只能验源码形状，**验不出「点进去真的画出来了」**。

**同步跑**：这 4 步在同一个 `page` 里顺序跑，不需要并行（它们共享登录态与项目）。

### 3.2 条二：「列表筛选下推」跨三页（D600 / D611 / D615）

一条用例参数化跑三张列表（压测用例 / 功能用例 / 缺陷），每张只做两件事：

1. 用 `asUser()` 直连后端造两条数据（一条命中筛选、一条不命中）。
2. 在 UI 上设筛选 → 断言**请求真的带上了那个参数**（`page.on('request')`）且列表只剩命中的那条。

为什么值得：这三页的 bug 形状都是「前端加了筛选控件，但请求没带参数」或「带了参数但
服务端谓词写反」。`page.on('request')` 是**只有 e2e 能验**的那一环 —— vitest 里 fetch 是
mock 的，mock 永远按预期应答。

**同步跑**：三张表在同一个 `page` 里顺序切路由。

## 4. 明确不进 e2e 的（及理由）

| 项 | 理由 |
|---|---|
| D606 报表创建人轴 | 口径与聚合逻辑，9 条后端单测已钉（含「f2 不是行约束」那条） |
| D612 工作台四页签 | 纯读面，`workbench/creation` 的取数已有单测；版式由 `layoutParity` 守 |
| D615 回收站 | 破坏性动作的确认流程，`product.contract` 已守「危险项置底」 |
| D619/D621 分享有效期与分位数 | 上一批已验过，本轮未改 |
| 权限降级 | `3027e87` 已把这四条搬出浏览器车道（不开浏览器的测试不该付构建代价） |

## 5. 跑法与车道

```bash
cd /d/item/ai-test/web && pnpm e2e   # 自起后端 8321 + 靶子 9999 + 前端 5321
```

- 两条新 spec 都是**单 page 顺序跑**，不并行：它们共享 `seedProject` 的登录态与项目，
  并行会互相污染数据（e2e 库常驻，不 wipe）。
- 与现有 5 个 spec 之间**可以**并行（各用自己的项目），但 Playwright 的 worker 数按现有配置走。
- 前置：`pnpm build`（`globalSetup` 会检查 dist 是否过期）。

## 6. 与 dev 库迁移的关系（重要）

本轮真浏览器查看时发现 `#/performance-cases` 在 **dev 库**上 500 —— dev 库停在 0119 而链头
是 0123，D600 的四个筛选依赖 0120~0122 加的列。

**这不阻塞 e2e**：e2e 用 `testpilot_e2e` 且跑 `alembic upgrade head`，列是全的。
dev 库要不要升到 0123 是**另一件事**，且属破坏性动作，等业主点头（已提问，未获回）。
→ **已过期，见 §7 末段**：dev 库已升到 0123 head。

## 7. 执行记录（2026-12-18 深夜，全部落地）

两条 spec 都已落地并实跑。最终全量：`cd web && npx playwright test` →
**14 passed / 0 failed / 38.7s**（原有 5 个 spec + 新增 2 个，零打架）。

| spec | 覆盖 | 单跑 |
|---|---|---|
| `e2e/p2Home.spec.mjs` | D616 定时任务段随建随变 / D618 两块最近列表 / D610 打印件口径句 / 分享页不白屏 | 1 passed (9.3s) |
| `e2e/p2FilterPushdown.spec.mjs` | D600 创建人与更新时间轴真下推（含变异测试） | 1 passed (8.5s) |

### 落地时对本文两处设想的订正（都是「方案与源码不符」，不是实现偷工）

1. **§3.2 的「参数化跑三张列表」不成立**。落地前先核源码：`apiCases.tsx` 与
   `defects.tsx` 里 grep `created_by` / `since` **零命中**；D611 是工作台计数、
   D615 是站内信深链，都不是列表筛选。给一张没有筛选控件的表写「设筛选→断言带参数」，
   只会得到一条永远红或永远假的测试。所以条二**收窄成 D600 一页**——
   本批唯一真做了下推的列表。偏差写在 spec 文件头，不藏。
2. **§3.1 第 3 步的入口描述不准**。落地走行内 `⋯` 菜单的 `an-defs-print-<id>`
   （`analysis.tsx:461-466`），不是 role+name：菜单项文字被 `<Tooltip>` 包着，
   `getByRole` 的 name 匹配会跟着 Tooltip 文案漂。

### 写这两条时踩到的锚点坑（都是先推错、核源码后订正）

- 端点是 `/performance-cases`（**复数**，`api/performance.ts:401/407`），不是 `perf-cases`。
- 整页容器锚是 `perf-workbench`（`performanceCases.tsx:828`），**没有** `pc-table`。
- 搜索钮 testid 是 `perf-search`（`Input.Search`，回车触发），不是 `pc-search`。
- `perf-home-recent-cases-note` **只在 `items.length > 0` 支渲染**
  （`performanceHome.tsx:207-237`）；空项目走 `-empty` 支，钉 note 必红。
- antd Dropdown 菜单项**懒渲染**，打开前不在 DOM 里 ⇒ 必须先开菜单再断言。
- 分享页四态互斥（`shareManage.tsx:139-161`）：未开启 / 无权限 / 取数失败 / 空态，
  外加 `links === null` 的 loading 卡。**不要**把断言绑到具体某态——那会把
  「分享开关」这种项目配置也钉进 e2e。改成「四态之一落地且不停在 loading」。

### 变异测试（铁律：门绿不等于门守得住）

条二的核心断言 `expect(gotSince.length).toBeGreaterThan(0)` 临时改成 `toBe(999)`
⇒ **1 failed**；改回 ⇒ **1 passed**。门真守得住，不是「绿但没守」。

### §6 的「等业主点头」已过期

dev 库已按业主「不用再问」的口径 + 三条依据（dry-run 零 DROP、库是本项目自有、
CLAUDE.md 本来写了用 `scripts/migrate_dev.py`）升到 **0123 head**，
`#/performance-cases` 的 500 已消。详见 `2026-12-15-gap-E-perf-report.md` 的 S.6。

## 8. 全量验收执行记录（2026-12-19，开发全部完成后的统一 e2e）

业主口径第 4 条「等全部任务都开发完成再做 e2e 测试」触发本轮。开发侧已全部收口
（B2 接口版本管理 `4b9e261a`+`a0e12318`、dev 库 0124 head、所有复刻树 100%），
于是跑全量：**14 passed / 0 failed / 51.6s**（`web/.tmp/e2e-full-20261219-r2.log`）。

### 8.1 跑之前修的两处前置（不修则构建/起服务直接红）

1. **tsc -b 三处测试文件类型错误**（`bfd5b64f`）：`pnpm e2e = tsc -b && vite build`，
   tsc 红则构建不过。① `batchRun.test.tsx`：vitest 2.1.9 的 `spyOn` 对 antd message
   的 callable 对象方法推不出 `Mock<Procedure>`，变量类型改 `MockInstance` 并显式导入；
   ② `CustomFields.test.tsx`：未知类型夹具 `"weird_type"` 不在闭合联合 `FieldType` 里，
   夹具处对这一个值断言一次类型边界（测试语义不变）。修后 tsc exit 0、
   两文件 vitest 19/19 绿。
2. **靶场端口被第三方占用**（`4cbdec70`）：9999 被无关应用 WorkBuddy 长期占着
   （12-17 起），playwright webServer 绑不上 exit 3。杀别人的进程属破坏性动作不能做，
   于是仿 D428 frontLane 先例建 `e2e/targetLane.mjs` 唯一来源：默认仍 9999（约定不变），
   `TP_E2E_TARGET_PORT` 可覆盖；本轮用 9998（seed_demo 假接收端同段、实测无监听）。
   webServer 经 `TP_TARGET_PORT` 转接、sceneList/layoutParity 两 spec 改读 `TARGET`、
   seed_demo.py 同源。

### 8.2 结果与判定

14 条全绿、零 flaky、零跳过：auth×2、layoutOptimization×2、layoutParity×3、
overlays×1、p2FilterPushdown×1、p2Home×1、sceneList×4。e2e 库 `testpilot_e2e`
经 `alembic upgrade head` 到 0124（0123→0124 迁移在 e2e 车道真实跑通）。
**无产品缺陷红灯**——唯一的环境阻塞（端口占用）已车道化，不是产品代码问题。

至此「复刻 MeterSphere → 全量 e2e」的主线闭环：开发全部完成 + 全量 e2e 全绿。

