# TestPilot

面向 API / UI / 设备的 AI 测试平台：把「接口 → 用例 → 场景 → 执行 → 报告」这条链
做成可反复执行、可追责、可被 AI（Pilot）调用的资产，而不是每个人手里一套脚本。

- 设计蓝图：[`docs/2026-11-13-ai-test-platform-design.md`](docs/2026-11-13-ai-test-platform-design.md)
- 能亲手跑起来的演示手册：[1A（接口与用例）](docs/superpowers/plans/README-1a-demo.md)、
  [1B（场景编排与执行）](docs/superpowers/plans/README-1b-demo.md)、
  [1C（元素库与 UI 用例）](docs/superpowers/plans/README-1c-demo.md)
- 实施计划与验收判据：[`docs/superpowers/plans/`](docs/superpowers/plans/)

## 批次状态

菜单里灰着的项带开放批次标注，**不做假按钮**；下表与 `web/src/layout/shell.tsx` 同源。

| 批次 | 内容 | 状态 |
|------|------|------|
| 1A | 项目/成员/权限、项目全局配置与环境分层变量、模块树、接口定义、请求编辑器与真实调试、用例（继承+覆盖+数据集）、数据集、运行记录、Pilot 试验台（三模式）、审计、回收站与彻底删除 | 已交付 |
| 1B | 场景编排（画布+列表同源）、执行引擎（数据集行展开/超时/取消）、Celery worker 投递、SSE 实时进度与断线续传、报告中心（含只读结果画布、失败单步重跑）、场景级公共断言、Ctrl+K 全局查找 | 已交付 |
| **1C** | **元素库（5 种定位方式、引用检测硬拦、回收站三件套）、UI 用例（命令列表编辑器 + 元素选择器 + 就地新建）、真浏览器执行（无头 chromium，逐命令耗时与截图）、UI 运行报告（命令树按执行顺序）、混合场景（`ui_case` 作为场景步骤）、Ctrl+K 五组直达** | **本轮交付** |
| 1D | ADB 设备管理、ADB 用例 | 未开放 |
| 1E | 模型配置中心界面、通知渠道、定时任务、工作台统计页、高级搜索/保存视图 | 未开放 |
| 1F | Pilot 自然语言生成场景骨架 | 未开放 |
| 二期 | MCP 服务、Skills、审批门（写/破坏性工具的页面批准）、场景变更历史、跨项目复制场景 | 未开放 |
| 三期 | 测试计划 | 未开放 |

`ui_case` / `adb_case` 两种步骤类型在 1B **保存即报错**并写明「1C/1D 开放」，
不会让你把场景跑到第 7 步才发现那一步没人执行。1C 起 `ui_case` 真的有执行器了
（与 API 步骤混着跑通），`adb_case` 仍按这句话报错到 1D。

## 最短启动

依赖：MySQL 8.x、Redis 7.x（1B 起 Redis 是硬依赖：Celery broker + 执行事件总线）、
Python 3.12、Node 22 + pnpm 10。

```bash
cp .env.example backend/.env            # 改库/Redis 地址与密钥
docker compose up -d mysql redis        # 或直连现网实例

cd backend
.venv/Scripts/python.exe scripts/migrate_dev.py      # 建表/对齐 head（Windows 路径；Linux 用 scripts/migrate_dev.py）
.venv/Scripts/python.exe scripts/seed_demo.py        # 演示数据（幂等，只补缺）
.venv/Scripts/python.exe -m uvicorn app.server:app --port 8320
# 另开终端（cwd=backend）：必须起 worker，否则执行投不出去（broker 不通直接 503，
# worker 没起则 run 永远停 queued——两种都不静默降级，见手册 §6.2 / R123）
.venv/Scripts/python.exe -m celery -A app.worker:celery_app worker --pool=solo -l info

cd ../web && pnpm install && pnpm build
# 1C 起多一件（只做一次）：UI 用例执行要真浏览器（版本配对见手册 §0.2）
pnpm exec playwright install chromium
TP_BACKEND=http://127.0.0.1:8320 npx vite preview --host 127.0.0.1 --port 5173 --strictPort
```

打开 http://127.0.0.1:5173（默认管理员见 `backend/.env` 的 `TP_BOOTSTRAP_*`）。
Windows 上 8000 常落在 Hyper-V 保留段里，所以演示统一用 8320（详见手册 §1）。

## 仓库结构

```
backend/   FastAPI + SQLAlchemy(async) + Celery；app/core（内核）+ app/modules/*（领域模块，互不依赖）
           app/modules/* 的每个 @service 一处标注 ⇒ HTTP 路由 + OpenAPI + Pilot 工具 schema
           + 权限位 + 审计 五路同生（架构口径见 docs/2026-11-13-s0-golden-slice.md）
web/       Vite + React + antd + @xyflow/react（Monaco 自托管，不连外网 CDN）
docs/      设计蓝图 + 各批次实施计划 + 三份业主演示手册（1A / 1B / 1C）
```

## 提交前必跑（六道门禁）

```bash
cd backend
.venv/Scripts/python.exe -m pytest -q                        # ① 单测/集成（需 MySQL + Redis）
.venv/Scripts/python.exe -m ruff check app tests migrations scripts   # ② lint
.venv/Scripts/lint-imports.exe                               # ③ 模块边界四契约（只认打印文字，别用 -m importlinter）
.venv/Scripts/python.exe scripts/migrate_dev.py              # ⑥ 开发库对齐 head
cd ../web
pnpm build:e2e && pnpm exec playwright test                   # ④⑤ e2e 构建 + e2e（生产包用 pnpm build）
```

> ④⑤ 用的是 **`build:e2e`** 而不是 `pnpm build`：编辑器回归要的夹具页 `probe.html`
> 只在 e2e 构建档位进包，拿生产产物跑 e2e 会被 `web/e2e/globalSetup.mjs` 当场拦下。
> `pnpm e2e` 已把两步串好。

**本轮实跑（1C 收尾，2026-11-16）**：① **590 passed**（287.96s）｜② All checks passed｜
③ **Contracts: 4 kept, 0 broken**｜④ 两个构建都过、`tsc` 0 错、vitest **147 passed**｜
⑤ **70 passed**（2.7m，workers=1）｜⑥ `0018 -> 0018 (head = 0018)` OK。

> 跑 ①⑤ 前先确认**没有你手工起的 celery worker 与 5173 preview**：前者会和测试抢同一个
> Redis 队列（golden 用例干等到超时报 `last=queued`，R118），后者的
> `reuseExistingServer: true` 会把 e2e 悄悄接到演示后端上（假绿）。这两条都是取证环境
> 互相踩，不是产品缺陷——但会让你误以为门禁红了。

CI 见 [`.github/workflows/ci.yml`](.github/workflows/ci.yml)：pytest 走 `TP_EXEC_MODE=inline`
（与 worker 同一份执行引擎），**CI 不起 worker**；celery 端到端由
`backend/scripts/verify_worker.py` 在本地/夜间任务证明（真 broker + 真 worker 子进程 +
跨进程 pub/sub），在 CI 里大声跳过而不是假装跑过。
