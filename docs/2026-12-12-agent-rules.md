# 开发铁律与既有约定（所有通道的 subagent 必读）

你在 `D:/item/ai-test` 的 **main 工作区**里直接改。多个 agent 同时在同一份工作区写，
所以本文件的每一条都是防互相摧毁的硬规则，不是风格建议。

## 1. 你只能碰分给你的文件

派发 brief 里会列「你拥有的文件」。**那些之外的文件一律只读**。
需要改公共件时，**不要改**——在最终报告里写 `NEEDS SHARED: <文件> <要什么>`，由 leader 处理。

## 2. 禁止的动作

- **git 写命令全禁**：`add` / `commit` / `push` / `reset` / `checkout` / `restore` / `stash` / `clean`。
  提交由 leader 统一做。只许 `git status` / `git diff` / `git log` / `git show`。
- **不跑全量测试**：不许 `npx vitest run`（无参数）、不许裸 `pytest`。全量门禁和「正在改源码的 agent」
  互斥——本仓有一批契约门是**读源码文本断言形状**的（`web/src/product.contract.test.ts`、
  `backend/tests/test_d368_sent_request.py`），agent 改到一半时跑全量，红了不是缺陷、
  绿了也不是通过，结果不可解释。只跑你自己新增/改动的那**一个**测试文件：
  `cd web && npx vitest run src/path/to/your.test.tsx`。
- **不跑 Playwright / e2e**。业主明确：开发期不做 e2e，全部做完才统一跑。e2e 车道是全局串行资源。
- **不碰端口**：5173 / 8000 / 8321 / 5321 / 9999。不起 dev、不起 preview、不手敲 uvicorn、
  不杀不是你自己起的进程。
- **不跑迁移**：不 `alembic upgrade`。只写迁移文件，跑之前 leader 找业主确认。
- **不碰数据库**：`testpilot` 是共享 dev 库，`testpilot_e2e` / `testpilot_pytest` 是别的车道独占。
- **不改生成物**：`web/src/api/schema.d.ts` 是 `gen:api` 产物，禁止手改、禁止跑 `gen:api`。
  生成物缺字段时按本仓既有约定**在手写 api 层补形状**（见 `web/src/api/ui.ts:33-40` 的注释示范）。

## 3. 会红的门（改前端前必读）

`web/src/product.contract.test.ts` 钉死了这些，破一条全量就红：

1. **核心列表必须有默认收起**：`api.tsx` / `functionalCases` / `scenes` / `defects` / `runs` / `plans`
   要么有 `defaultHidden: true`，要么有 `DEFAULT_HIDDEN = [`。
2. **六个列表保留 RowActions 与 testid**：`fc-row-actions` `defect-row-actions` `api-row-actions`
   `scene-row-actions` `plans-row-actions` `runs-row-actions`。
3. **列表页禁止 `BulkBar`**：批量动作收进行首竖排 ⋮（`ui/batchMenu.tsx`）。
   注意 `AGENTS.md` §6 写「批量条统一 BulkBar」**已过期**，以契约测试为准。
4. **全站禁用 antd 默认 `<Empty>`**，一律 `ui/EmptyState.tsx`。
5. **`key:"ops"` 列宽 ≤120**；**动作列不许 `<Space>` 里塞 ≥2 个 `<Button>`**。
6. `PageHead` 必须写「页面名 · TestPilot」；`AdminTable` 默认 `middle`。

其它门：`navRoute.contract.test.ts`（菜单叶子 ↔ app.tsx 路由对账）、
`navTargets.contract.test.ts`（组件里写死的跳转目标必须被路由表接住）、
`pageLayout.contract.test.ts`（按源码文本断言每页骨架形状）。
**改导航或加路由时这两条 nav 门必须过**——所以新路由必须同时写进 `web/src/app.tsx`。

## 4. 口径纪律（这是本计划要修的病，别犯回去）

- **分母为 0 画 `—`**，不画 `0%`；拿不到总数**不画数字**。
- **"共 N 条"只在 N 来自服务端 total 时出现**。
- **三态不混用**：没取到 = `EmptyState variant="error"` + 重试；取到但为空 = 说明怎么创建；
  无权限 = `variant="locked"`。「加载失败」和「没权限」是两句不同的话，不许互相冒充。
- **无权限的按钮不渲染**（不是置灰）。
- **诚实口径的句子与 `data-testid` 一字不动**。改版式时「共 N 条」「当前筛选下没有 X」这类
  说明数据口径的文案，以及测试锚点 id，都是冻结的。

## 5. 不许出现无依据的魔数

业主明确要求：不要为了演示随手写死数值或字符串。

- 每个数字旁边必须有**设计依据**，写在紧邻注释里（为什么是这个值、量纲、谁定的）。
- 词表/枚举一律进 `web/src/shared/` 的既有词表模块（`runVocab.ts`、`failureVocab.ts`、
  `ui/commands.ts` 的 `LABELS`），**不在页面里各写一份**。查不到就原样输出原码，不编中文。
- 复用既有常量，不要复制粘贴一份新值。`theme.ts` 的尺寸变量与 `styles.css` 必须逐项同值
  （有 `theme.drift.test.ts` 会量）。

## 6. 商用质量线

- 别为了省事少做。别留 `TODO` 当交付。别写只覆盖 happy path 的实现。
- 新增的可选参数/可选列，**存量数据为空时不能崩、不能画假值**。
- 每个改动配单测。单测要能证伪：自己做一次变异测试（把产品代码那行改坏，测试必须红），
  报告里写清变异点与红的具体断言，并把产品文件恢复。
- RTL 里**别用 `waitFor` 重试有副作用的点击**（点开会挂 antd 门户的按钮）——会把 vitest 进程冻死。
  改成有界轮询：固定次数上限 + 每轮 `query*`，到点 `throw` 并把缺失 testid 写进失败信息。
- **两个汉字的按钮文案不要用 `getByText` 精确匹配。** antd `<Button>` 会在两个汉字之间
  插一个空格（`<span>重 试</span>`），`getByText("重试")` 找不到。2026-12-19 在
  `functionalCases/RelationGraphDrawer.test.tsx` 上踩过一次，三条断言连带红。
  优先用生产代码自带的 `data-testid`；没有 testid 时退而用 `getByText(/重\s*试/)`，
  正则把「antd 会插空格」这个事实显式写进断言，比裸文案耐读。
- **变异体没还原是本仓最高频的事故**（2026-12-19 一天抓到三次：`ui/statusCard.tsx`、
  `settings/QuotaTab.tsx`、`api/AssertionEditor.tsx`）。单工作区没有 worktree，你留下的变异体会让
  别人的 `tsc -b` 与 lead 的复验读到假世界。**变异必须当场做完四步：改 → 跑红 → 还原 →
  复跑确认绿**，绝不许攒到交付时统一还原。还原路径要**从仓库根写**（`git checkout --
  web/src/...`），用相对 `web/` 的路径会静默失效。
- **变异没打红 ⇒ 断言不够硬，要加强断言而不是换一个更容易打红的变异。** 一天里抓到三次这种
  「假绿」：`execModal` 的 `if (!row) return` 摘掉后仍然零 fetch（TypeError 被 catch 成 err），
  断言看不见差别；`orgs` 的 `Boolean()` 去掉后 `undefined` 与 `false` 同行为；
  `StepGroup` 的模板字面量用双引号匹配找不到变异目标。**标题里写了不等于断言查了。**
- **vitest 多文件合跑有已知的相互干扰。** 2026-12-19 抓到三次：各 1 条在多文件合跑时红、
  **单跑复验全绿**。判红之前必须先单跑那个文件，别拿合跑读数当结论。

## 7. 中文文件写入后必须自检

本仓出现过静默 U+FFFD 损坏。写完跑：

```bash
grep -c $'\ufffd' <你改过的每个文件>   # 必须全是 0
```

## 8. 报告要求

最终报告必须有：

1. **改了哪些文件**，每个文件改了什么（一到两句）。
2. **验收怎么过的**：跑了什么命令、输出结论（通过数）。数字必须实测，拿不到写「未实测」。
3. **变异证明**：你破坏了哪行产品代码、哪条断言变红、是否已恢复（`git diff` 对该文件应为空或只含你的改动）。
4. **U+FFFD 自检结果**（逐文件 0）。
5. `NEEDS SHARED:` 行（若有）。
6. 你**没做**的部分与原因——不许沉默跳过。若发现计划里的 file:line 已漂移或对不上，
   直接说出来，不要自己编一个能自圆其说的说法。
