# S0 金线演示手册（业主版 · 目标 30 分钟）

> 目标：从零把平台跑起来，亲眼看一遍「一个 @service 注解五路同生」与「Pilot 假模型回放驱动 ReAct」。
> 全程离线可演示（假模型无需任何 API Key）。

## 0. 前置

- MySQL 8.x 与 Redis 7.x：直连现网实例（默认开发配置 192.168.1.5），或 `docker compose up -d mysql redis` 起本地实例。
- Python 3.12（backend/.venv 已就绪）、Node 22 + pnpm 10（web/）。
- 所有后端命令均在 `backend/` 目录执行；Windows 用 `backend\.venv\Scripts\python.exe`。

环境变量（PowerShell 示例；Linux 用 export）：

```powershell
$env:TP_DB_URL       = "mysql+asyncmy://root:<密码>@192.168.1.5:3306/testpilot?charset=utf8mb4"
$env:TP_REDIS_URL    = "redis://:123456@192.168.1.5:16379/6"
$env:TP_SECRET_KEY   = "dev-secret-key-0123456789abcdef0123456789"
$env:TP_BOOTSTRAP_ACCOUNT  = "admin"
$env:TP_BOOTSTRAP_PASSWORD = "Admin@12345"   # 首次启动创建；之后可留空
```

## 1. 起基础设施与数据库（约 2 分钟）

```powershell
cd backend
..\backend\.venv\Scripts\python.exe -m alembic upgrade head   # 建表（幂等）
```

## 2. 起靶场（演示用"被测系统"，约 1 分钟）

```powershell
backend\.venv\Scripts\python.exe backend/scripts/target_app.py   # 另开一个终端
```

- 靶场 = 迷你商城 API：`POST /login`（demo/demo123 → token）、`GET /order/{id}`（需 Bearer，固定 JSON）。
- 自检：浏览器打开 http://127.0.0.1:9999/docs 能看到两个接口。

## 3. 灌演示数据（约 1 分钟）

```powershell
backend\.venv\Scripts\python.exe backend/scripts/seed_demo.py
```

- 幂等脚本：创建/补齐 **项目「演示商城」→ 环境「本地靶场」(base_url 指 :9999) → 3 个接口定义 → 出厂假模型「演示假模型（离线回放）」**。
- 首次运行会打印 admin 初始密码（仅一次）。

## 4. 起平台（约 1 分钟）

```powershell
# 后端
backend\.venv\Scripts\python.exe -m uvicorn app.server:app --port 8320   # cwd=backend；8000 见 §6 端口条
# 前端（另开终端）
cd web; pnpm install; pnpm build; $env:TP_BACKEND="http://127.0.0.1:8320"; npx vite preview --port 5173
```

- 后端自检：http://127.0.0.1:8320/api/docs 能看到全部路由（金线：**路由=注册表投影**，与 Agent 工具同一来源）。
- 前端：http://127.0.0.1:5173 → 用 admin / Admin@12345 登录。

## 5. 演示路径（约 15 分钟）

### 5.1 项目与环境（判据 2）

1. 工作台可见「演示商城」→ 点击进入（顶栏出现当前项目）。
2. 演示点：环境数据来自靶场配置；接口列表里有 seed 的 3 个接口（登录/查询订单/1 号单）。

### 5.2 一个注解五路同生（判据 1）

1. 打开 http://127.0.0.1:8320/api/v1/openapi.json —— 搜索 `api_definition_create`：HTTP 路由 + OpenAPI schema 都在。
2. 进 Pilot 试验台（左侧 ✦Pilot），选中项目后点「开始新会话」——
   工具清单卡里每个工具 = 注册表投影（名称/描述/只读|写入徽标/权限位）。**同一个 @service 声明，同时是 HTTP 路由、OpenAPI、Agent 工具、权限位、审计动作**。

### 5.3 Pilot 假模型回放（判据 3 前半）

1. 模式选「全自动（FULL）」、模型选「演示假模型（离线回放）」。
2. 发送：**帮我建一个查询订单接口**。
3. 逐步看事件卡：思考（灰斜体）→ 工具调用 env_list（蓝=只读）→ 结果 → 工具调用 api_definition_create（橙=写入）→ 结果可展开 JSON → 回答（Markdown）→ 用量条（1234/456 tokens）→ 状态回到「空闲」。
4. 演示点：回到项目接口列表，**「查询订单」已被 Pilot 建出**（TOOL_RESULT 里的 produced 链接可直接指过去）；刷新页面事件流仍在（事件逐步落库，SSE 可重放）。

### 5.4 权限模式与审计（判据 3 后半 + 审计）

1. 「重新开始」→ 模式改「询问（ASK）」→ 再发同一句：写工具出现 **审批卡**，状态「等待审批」。
   S0 边界：审批按钮是二期（§11.4.34）；现在演示「点停止中断本轮」或切 FULL 复跑。
2. 「重新开始」→ 模式「只读（PLAN）」→ 发同一句：写工具被模式门拒绝（结果卡红色「只读（PLAN）模式，写类工具被拒绝」），库里**不会**多出接口。
3. 审计（用 curl 或 MySQL 客户端查 audit_log）：`entry=http` 的手工建单 与 `entry=agent` 的 Pilot 工具调用**同表两入口**，动作/对象/成败/差异一目了然。
4. 加一个只读成员（S0 前端未做成员页，用 curl；先 POST /auth/login 拿 admin token）：

```bash
# 1) 造一个普通用户（S0 暂无建用户 API ⇒ 用 SQL 或复用 seed 说明；最快：注册式演示略，直接 DB 插入后可登录）
# 2) 加成员并设只读：
curl -X PUT "http://127.0.0.1:8320/api/v1/projects/<pid>/members/<uid>" \
  -H "Authorization: Bearer <admin_token>" -H "Content-Type: application/json" \
  -d '{"role_code": "READONLY"}'
```

   用该账号进试验台：工具清单**只剩只读工具**（§9.4 可见性过滤，模型根本看不到写工具）。

## 6. 真实模型复跑（可选，约 8 分钟）

1. 准备一个 OpenAI 兼容网关（例：本机 :9000 `/v1`），拿到 API Key。
2. S0 前端未做系统设置页 ⇒ 用 API 建模型（admin token）：

```bash
curl -X POST "http://127.0.0.1:8320/api/v1/model-cfgs" \
  -H "Authorization: Bearer <admin_token>" -H "Content-Type: application/json" \
  -d '{"name":"fundgpt","protocol":"OPENAI_COMPAT","base_url":"http://127.0.0.1:9000/v1","model_name":"fundgpt-coder-next","api_key":"<key>","is_default":true}'
# 探测连通性（GET {base_url}/models 回填延迟/能力）：
curl -X POST "http://127.0.0.1:8320/api/v1/model-cfgs/<cfg_id>/probe" -H "Authorization: Bearer <admin_token>"
```

   （模型配置读接口全员打码可见；删除仅系统管理员。seed 也可用 env 出厂：TP_MODEL_SEED_BASE_URL / TP_MODEL_SEED_NAME / TP_MODEL_SEED_API_KEY 随启动自动落库。）
3. 回试验台，模型选新配置，重复 5.3。真模型下工具 schema 来自同一注册表 —— 五路同生的直接验证。
   （S0 未做：会话级多轮上下文优化、审批闭环；出现跑偏属预期，属 1A/二期范围。）

## 7. 回归命令（演示前 3 分钟自检）

```powershell
cd backend
..\backend\.venv\Scripts\python.exe -m pytest -q            # 全量后端
..\backend\.venv\Scripts\python.exe -m ruff check app scripts tests
..\backend\.venv\Scripts\lint-imports.exe                    # 3 条架构契约
cd ..\web && pnpm build && pnpm exec playwright test          # 前端构建 + 浏览器金线
```

## 常见问题

- **端口绑不上（winerror 10013）**：Windows/Hyper-V 常把 7999-8098 整段保留，8000 就在里面。
  用 `netsh int ipv4 show excludedportrange protocol=tcp` 查保留段，本项目统一改用 **8320**；
  换端口后必须同步前端代理目标 `$env:TP_BACKEND="http://127.0.0.1:8320"`，否则页面能开但 /api 全挂。
- **登录 401**：清 localStorage（F12 → Application → Local Storage）重登；token 有效期 12h。
- **试验台无模型可选**：模型配置表为空 ⇒ 跑一次 seed_demo.py 或按 §6 建一个；非成员账号看不到试验台项目属正常（需项目成员）。
- **假模型没反应**：确认跑的是 seed 的「演示假模型」（base_url=fake://…），且 `tests/fixtures/fake_model/*.jsonl` 在仓库内（随代码分发）。

