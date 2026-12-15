# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 先读这两份（它们比本文件更权威）

- [`AGENTS.md`](AGENTS.md) — 多个 AI 编码工具同仓的硬规矩：唯一工作区、端口/进程归属、提交纪律、破坏性动作先问、本机环境已知事实、前端验收口径。**冲突时以它为准，本文件只做索引。**
- [`docs/2026-12-12-agent-rules.md`](docs/2026-12-12-agent-rules.md) — 开发铁律：文件所有权、禁止跑的东西、会红的门、数据口径纪律、报告要求。

仓库里大量「为什么这行长这样」的注释都来自这两份文件记录过的事故，别绕过它们。

## 这是什么

TestPilot：面向 API / UI / 设备的 AI 测试平台，把 `接口 → 用例 → 场景 → 执行 → 报告` 做成可复跑、可追责、可被 AI（Pilot）调用的资产。当前主线是**逐页对齐 MeterSphere v2.10 的功能面**（计划：[`docs/2026-12-08-metersphere-full-parity-plan.md`](docs/2026-12-08-metersphere-full-parity-plan.md)）。

- 前端 `web/`：React 18 + TypeScript + Ant Design + Vite，状态用 zustand，画布用 `@xyflow/react`，Monaco 自托管。
- 后端 `backend/`：FastAPI + SQLAlchemy(async) + Alembic + Celery，Python 3.12。
- **业务语言是中文**：注释、错误信息、界面文案、提交信息都写中文。
- MeterSphere 源码 clone 在仓库外（只读参照，GPLv3）：接口/字段/文案可对齐，**实现必须自己写**。

## 常用命令

所有命令都**显式 cd 到目标目录并用仓内解释器** —— 裸 `python` / `npx` 在不同 cwd 会解析到别的东西，失败形状看起来像「代码坏了」（`web/` 是 pnpm 布局，`node_modules/.bin` 里有本地 `vitest` 与 `tsc`）。

```bash
cd /d/item/ai-test/backend && .venv/Scripts/python.exe -m pytest tests/test_xxx.py -q        # 单个后端测试文件
cd /d/item/ai-test/backend && .venv/Scripts/python.exe -m pytest -q                            # 后端全量（需本机 MySQL + Redis）
cd /d/item/ai-test/backend && .venv/Scripts/python.exe -m ruff check app tests migrations scripts
cd /d/item/ai-test/backend && .venv/Scripts/python.exe -m mypy app
cd /d/item/ai-test/backend && .venv/Scripts/lint-imports.exe                                    # 模块边界四契约
cd /d/item/ai-test/web && npx tsc -b                                                            # 类型检查（tsconfig 是 noEmit）
cd /d/item/ai-test/web && npx vitest run src/ui/RowActions.test.tsx                             # 单个前端测试
cd /d/item/ai-test/web && npx eslint .
```

e2e（**开发期不跑**，业主口径：全部做完才统一跑；车道全局串行）：

```bash
cd /d/item/ai-test/web && pnpm e2e        # = pnpm build && playwright test（自起后端 8321 + 靶子 9999 + 前端 5321）
```

起服务（端口主人见 AGENTS.md §2，**全局只许一个 5173**）：

```bash
cd /d/item/ai-test/web && ESBUILD_BINARY_PATH=D:/item/ai-test/web/.tmp/toolchain/esb.exe npx vite --host 127.0.0.1 --port 5173 --strictPort
cd /d/item/ai-test/backend && .venv/Scripts/python.exe scripts/dev_backend.py                   # 8000 唯一入口，别手敲 uvicorn
cd /d/item/ai-test/backend && .venv/Scripts/python.exe -m celery -A app.worker:celery_app worker --pool=solo -l info
```

`ESBUILD_BINARY_PATH` 不是洁癖：本机杀软残留 minifilter 按镜像名拦 `esbuild.exe` 写文件，直起 vite 会在几十秒内带几百条 `Access is denied` 自杀（AGENTS.md §5，含 `esb.exe` 的重建方法）。

## 后端架构

### `@service`：一处标注，五路同生

后端只有一个注册点。`app/core/service.py` 的 `@service(perm=…, effect=…, name=…, description=…, http=…)` 挂在一个 async 函数上，同时产出：**HTTP 路由 + OpenAPI + Pilot(Agent) 工具 schema + 权限位 + 审计**。元数据落在 `app/core/registry.py` 的 `REGISTRY`（`ToolSpec`）。

- 被装饰函数的签名必须是 `(payload: <Pydantic 模型>, ctx: ServiceCtx)`，返回模型或 `Page[...]`（列表）。`perm` 必须含冒号（如 `api:case:read`）——这两条都在**导入时**校验，写错是启动起不来，不是运行时报错。
- `http` 省略 → 默认 `POST /{name}`；`http=None` → 不开路由（只做 Agent 工具或跨模块内部调用，如 `api_case_resolve` / `env_resolve`）；`tool=False` → 不进 Agent 工具箱。跨模块取数据就是靠 `REGISTRY.get("api_case_resolve")` 这种名字查找，或直接用 SQL 表名 join —— **不是** import 那个模块。
- **新写的 `*_services.py` 必须追加到 `app/main.py` 的 `_SERVICE_MODULES` 元组**。漏登记不报错，表现是前端 404。
- 已有 `routes.py` 的模块只有 8 个（`agent` / `defect` / `filelib` / `functional` / `iam` / `mock` / `scenario` / `share`），用于 `@service` 覆盖不了形状的东西：上传下载、公开分享入口、Mock 公开入口。加常规端点不要仿它。
- 权限走 `ctx.require(perm)`，缺位统一抛 `insufficient_permission` / 403，`details.perm` 是契约字段。

### 模块边界由 import-linter 钉死（四契约）

- `app/core` 不许认识 `app.modules`；`app/modules/execution` 是最底层，不许 import 任何 `app.modules`（执行核 = shared + stdlib + httpx + lxml，服务层要跨模块信息就用 SQL 表名 join）。
- **领域模块之间零横向 import**（契约 1 的 `independence` 清单）：跨模块取数据走 `REGISTRY` 上注册的 resolver（如 `api_case_resolve`、`env_resolve`），或者直接用 SQL 表名 join。
- **composition 层**（`agent` / `search` / `workbench` / `analysis` / `track`）可以正向读领域模型，但任何领域模块都不许认识 `agent`（契约 3）—— 业务模块必须能被 Agent 之外的一切复用。
- **加新领域模块必须同时登记进 `backend/pyproject.toml` 的两张清单**（契约 1 的 `modules` 与契约 3 的 `source_modules`）。漏登记 = 契约对它零扫描而输出照样写「Contracts: 4 kept」——**假绿**，历史上踩过（台账 R64）。

### 执行链

`TP_EXEC_MODE=celery`（默认）：投递方用 `send_task` **按任务名**投给 worker，不 import 引擎；`inline` 同进程跑**同一份** `run_graph`（pytest 与 e2e 用它）。`app/worker.py` 两条铁律：任务体第一步必须 `create_app()`（在那之前 `REGISTRY` 是空的），worker 内用 `asyncio.run` 桥接 async 代码；模块级不许 import scenario。执行进度经 Redis pub/sub（`app/core/eventbus.py`）+ SSE 推给前端，**seq 的真相在库里**，重放与直播共用信封。

### 配置与迁移

- 配置只从 **`backend/.env`** 读（`app/core/config.py`，前缀 `TP_`）。`.env.example` 是模板，真口令不许进代码。`TP_ENV` 决定 Celery 队列名（`tp.<env>`），这是「常驻演示 worker 抢走测试任务」物理上不可能的原因。
- 迁移在 `backend/migrations/versions/`，命名 `NNNN_主题.py`（当前链头 `0101`）。**每个迁移必带 `downgrade`**（`migrations/README`）。开发库对齐用 `scripts/migrate_dev.py`，**跑迁移属破坏性动作，先要业主点头**。

### 后端测试

`backend/tests/conftest.py`：库名钉死 `testpilot_pytest`（`TP_TEST_SCHEMA` 可覆盖），会话开始 **DROP + CREATE**，跑完删除；库名不带 `testpilot_` 前缀或等于 dev 库就直接 `RuntimeError`。默认 `TP_EXEC_MODE=inline`。全仓 400+ 个测试文件。

## 前端架构

### 一条数据链路必须同时改到的地方

`web/src/api/<域>.ts`（手写请求层）→ `web/src/pages/<页>.tsx`（页面）→ `web/src/app.tsx`（**哈希路由表**）+ `web/src/layout/navMenu.tsx`（菜单）。这两处不同步就会被 nav 门绊红：`navRoute.contract.test.ts` 对账「菜单叶子 ↔ 路由表」，`navTargets.contract.test.ts` 要求组件里写死的跳转目标被路由表接住。

`web/src/api/schema.d.ts` 是 `pnpm gen:api` 的产物，**禁止手改、禁止随手跑生成**（需要 MySQL/Redis 可达并占 e2e 库）。生成物缺字段时按既有约定在**手写 api 层补形状**（示范见 `web/src/api/ui.ts` 顶部注释）。

### 形状门（改前端前必读）

`web/src/**` 下有 **32 个** `*.contract.test.ts` / `*.drift.test.ts` / `*.redline.test.ts` / `*.mirror.test.ts`，它们**读源码文本（`readFileSync` + 正则）或扫 git 对象库**断言形状，而不是测组件行为（外加 `theme.tokens.test.ts` 这种没带后缀的同类棘轮）。改前端前先按名字找有没有守着你这块的门：根目录一批（`product` / `theme.drift` / `pageLayout` / `fillHeight` / `scrollX` / `zLayer` / `motion` / `styleTokens` / `cardSeparators` / `numfmt` / `navRoute` / `navTargets` / `emptyStateActions` / `commitClosure` / `emoji.redline` / `pageCopyVocab`），另有 `ui/`（`antdTheme.static` / `antdTheme.surface` / `commandsParity` / `locatorTypes` / `visual`）、`api/`（`assertionTypes` / `bodyTypes` / `extractSources` / `planReportRow`）、`shared/`（`subjectVocab` / `listFilters.mirror`）、`layout/applicationFlags`、`pages/`（`api.columns` / `adbTroubleshoot` / `performanceCases.ose` / `performance/onSampleError`）。

其中几条的行为会反直觉，先记住：

- `product.contract.test.ts` — 核心列表必须有默认收起列；六个列表保留 `*-row-actions` testid；**列表页禁止 `BulkBar`**（批量动作收进行首竖排 ⋮，见 `ui/batchMenu.tsx` —— **AGENTS.md §6 那句「批量条统一 BulkBar」已过期，以契约测试为准**）；全站禁用 antd 默认 `<Empty>`，一律 `ui/EmptyState.tsx`；`key:"ops"` 列宽 ≤120；动作列不许 `<Space>` 里塞 ≥2 个 `<Button>`。
- `commitClosure.contract.test.ts` — 它 `git grep` / `git ls-tree` 读的是 **HEAD 提交**，不是工作区。所以「提交了引用者、没提交被引用的文件」这种状态只有在**提交后**才红（未提交的改动它一概看不见）。
- `emptyStateActions.contract.test.ts` — 无把手空态数量的棘轮是**双向**的：`≤ N` 且 `≥ N`，
  `N` 就是该文件里的 `NO_PRIMARY_BASELINE`（2026-12-15 读为 **57**，`emptyStateActions.contract.test.ts:279`；
  这里抄的是当时那次的读数，以文件里的常量为准）。你改善了却没同步改 `NO_PRIMARY_BASELINE`，一样红。
- `pageCopyVocab.contract.test.ts` — 页头/空态的 `desc` 里不许出现后端实现名（表名列名、队列名、内部黑话）。但它**刻意不管** `同源` / `回写` / `权限位` / `管理位` / `不鉴权` / `（GET /xxx）`：前两个被 `pageLayout` 逐字冻结，其余是产品词表或必须让用户看见的安全事实。别把这些词加回词表 —— 加了就去撞别的门（理由写在该文件表头）。
- `emoji.redline.test.ts` — 白名单是**封闭集**，且每个白名单码位必须仍能扫到：删掉一个豁免对象会让这条红（纸面豁免也算债）。
- `theme.drift.test.ts` / `theme.tokens.test.ts` — 前者要求 `theme.ts` 的变量与 `styles.css` 逐项同值，且两侧豁免清单互查（有豁免名但对方清单里没有 → 红）；后者是**手抄色值的棘轮**：已有同值 Token 却绕过 Token 的字面量只减不增（野色不计入，别读成「全仓裸 hex 计数」）。

因为这些门读的是源码文本，**别人改到一半时它会红** —— 所以本仓规矩是只跑自己改动那**一个**测试文件，别在开发中途跑全量当结论（`docs/2026-12-12-agent-rules.md` §2）。

### 口径纪律（这些是产品要求，不是风格）

- 分母为 0 画 `—` 不画 `0%`；拿不到总数**不画数字**；「共 N 条」只在 N 来自服务端 total 时出现。
- 三态不混用：没取到 = `EmptyState variant="error"` + 重试；取到但为空 = 说明怎么创建；无权限 = `variant="locked"`。「加载失败」和「没权限」是两句不同的话。无权限的按钮**不渲染**，不是置灰。
- 说明数据口径的句子（「共 N 条」「当前筛选下没有 X」）与 `data-testid` **一字不动**，改版式时它们是冻结的。
- 词表/枚举进 `web/src/shared/`（`runVocab.ts`、`failureVocab.ts`、`ui/commands.ts` 的 `LABELS`），不在页面里各写一份；查不到就原样输出原码，不编中文。
- 不许出现无依据的魔数：每个数字旁边要有写明依据的紧邻注释。
- **布局类改动必须在真浏览器里量**：vitest 跑 jsdom，没有排版引擎，列挤爆/横向溢出/文字竖排在测试里全是绿的。量容器宽度：可见列宽合计 ≤ `.ant-table-content` 的 `clientWidth`，首屏可见列 ≤ 8。

### vitest 的几个坑

`vitest.config.ts`：默认环境是 `node`，**只有 `*.test.tsx` 走 jsdom**（`environmentMatchGlobs`）；`testTimeout` 抬到 20s（antd 大表在 jsdom 里的真实渲染成本，不是断言）；`setupFiles: src/test.setup.ts` 负责关 antd 的 message/Modal 定时器，否则全绿也退出码 1。RTL 里**别用 `waitFor` 重试有副作用的点击**（antd 门户会把进程冻死），改成有次数上限的轮询。

## 协作硬规矩（摘要，全文见 AGENTS.md）

- **唯一工作区 `D:/item/ai-test`、分支 `main`；不建 worktree、不开 slot。** 并行靠小步提交 + 改前重读文件。
- **一个端口一个主人**：5173 只许一个 vite dev（活着就复用，禁止起第二个）；8000 只由 `scripts/dev_backend.py` 起；8321/5321/9999 归 Playwright e2e；`testpilot_pytest` 归 pytest。多套服务 = 「我改了但你刷不出来」的真实成因。
- **改完就提交，提交前 `git status` 看清进了什么**，不要 `git add -A`（本仓混着 IDE 目录与历史 docs）。提交信息按领域分组，格式 `feat(web): …` / `feat(api_test): …` / `docs(dispatch): …`，正文中文，带上对应的 `D<N>` 编号（MeterSphere 复刻任务卡号）。
- **临时文件写进 `backend/.tmp/` 或 `web/.tmp/`**（`**/.tmp/` 已被 gitignore），别在仓库根目录散落探针脚本与日志。
- 破坏性动作先问业主：`DROP DATABASE`、删库/删文件、`git reset --hard`、`git checkout --`、杀不是自己起的进程、push、建/删 worktree。本项目只拥有 `testpilot` / `testpilot_e2e` / `testpilot_pytest` 三个库，`192.168.1.5` 上其余库不许碰。
- **写完中文文件自检**：`grep -c $'\ufffd' <文件>` 必须为 0（本仓出现过静默 U+FFFD 损坏）。

## `web/scripts/` 里的尺子

- `gen-api.mjs`（`pnpm gen:api`）— 自起后端拉 `openapi.json` → 写 `src/api/schema.d.ts`。占 e2e 库与 8321，需要 MySQL/Redis 可达；日常**不要跑**（见上面的生成物规矩）。
- `audit-test-debt.mjs`（`pnpm audit:debt`）— 唯一认可的「测试债」口径：零测试 import 的生产文件、有 `export default` 却没被测试接走的、e2e 里零引用的 `data-testid`。**README/计划里的这类数字只能由它产出**，别现写脚本另起一把尺子。它是找活的清单，不是缺陷清单，也不是门禁。
- `visual-snapshot.mjs`（`pnpm shots` / `shots:check`）、`ux-geom-sweep.mjs`、`dark-audit.mjs`、`audit-route-touch.mjs`、`commit_tree_import_check.py` — 真浏览器量版式/暗色/路由触碰的一次性量具。

## 文档现状（别照抄旧结论）

`docs/` 现在只有 5 份文件（两份计划 + 两份派发台账 + 上面的 agent-rules）。**README 里指向 `docs/2026-11-*` 与 `docs/superpowers/plans/` 的链接全部失效** —— 那 39 份历史规划/演示手册在 `c15a6e1`「业主裁定清理」里删掉了。README 的批次状态表、门禁数字与「八道门禁」同样有漂移（例如它还在写 e2e 用 `pnpm build:e2e`，而 `web/package.json` 现在只有 `build`，`web/e2e/globalSetup.mjs` 也已把 `probe.html` 从硬要求里摘掉）。README 与计划里的「NNN passed」都是**当时那台机器那次 venv** 的实录：判「这道门跑过没有、退出码与失败名是什么」，不要照抄数字。
