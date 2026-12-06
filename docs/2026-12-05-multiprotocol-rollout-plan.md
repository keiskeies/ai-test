# 多协议落地计划：WebSocket / SSH / MQTT / AMQP / Dubbo（2026-12-05）

> 状态：**已结案（2026-12-06）**。A（WebSocket）、B（SSH）、C（MQTT + AMQP）、D（Dubbo）
> 四批全部落地，`PROTOCOLS` 八个条目均 `enabled=true`；实施记录见 §11.1 / §11.4 / §11.5 / §11.6。
> 下文 §1–§9 是**立项时的基线与设计**，保留作对照；当前真值以代码与 §11 为准。
> 验收按 §11.3 口径（不宣称「全量 pytest 绿」）：AMQP 已于 2026-12-06 用 Docker 里的
> RabbitMQ 完成首次真 broker 往返（24 例全绿，见 §11.5）；Dubbo 仅直连 + hessian2
> （不接注册中心）。

## 0. 结论

立项时（2026-12-05）**只有 HTTP/HTTPS、TCP、SQL 三个协议真正端到端可用**；Dubbo /
WebSocket / MQTT / AMQP / SSH 在词表里是 `enabled=false` 的占位，四层（词表、写入口、
执行核、前端编辑器）同时封锁，库里不存在「能选但跑不了」的接口行。这一点当时由
`backend/tests/test_d399_protocols.py` 钉死。

> **结案更新（2026-12-06）**：八个协议现已全部 `enabled=true`。同一条门禁改为断言
> 「WebSocket / SSH / MQTT / AMQP / Dubbo 全部上线，词表里不再有置灰占位」；翻开关
> 或加新协议仍必须同步改这条测试。其余限制见文首状态段。

落地顺序与理由：

| 批次 | 协议 | 新依赖 | 依赖成熟度 | 一句话理由 |
|---|---|---|---|---|
| **A** | WebSocket | `websockets` | 高（aio-libs 官方） | 与 HTTP 用户心智最近，可复用 TCP 的编解码与读模式；顺带把前端编辑器重构成表驱动 |
| **B** | SSH | `asyncssh` | 高（活跃） | 独立、无耦合、无共享语义债 |
| **C** | MQTT + AMQP | `aiomqtt` / `aio-pika` | 高（均活跃） | 两者骨架同形（connection / operation / payload / wait），同批做可只设计一次 |
| **D** | Dubbo | `hessian2` + 自写协议帧 | **低**（Python 侧无成熟稳定客户端） | 先做技术验证（spike），打通一个真实 Java 服务再决定是否立项 |

**不做的事**（§9）：注册中心发现、TLS 客户端证书以外的传输层加密、gRPC、Kafka、协议插件化框架。

---

## 1. 现状基线（已有什么，在哪）

### 1.1 立项时已上线三协议的完整链路（历史基线）

| 层 | 位置 | 说明 |
|---|---|---|
| 词表 | `backend/app/shared/protocol_specs.py:14-23` | 8 项，`enabled` 是唯一开关 |
| 写入口归一 | `backend/app/modules/api_test/services.py:150-158 _write_protocol` | `normalize_protocol` → `require_enabled`，未上线协议 422 |
| 请求校验 | `backend/app/modules/api_test/protocol_schemas.py:88-102 normalize_request` | 按协议分发 Pydantic 模型；HTTP 仍走 `schemas.RequestObject` |
| 覆盖层校验 | 同文件 `:154-165 normalize_overlay` | `extra="forbid"`，写错键当场 422 |
| 执行分发 | `backend/app/modules/execution/protocols.py:32-50 run_protocol` | 唯一分发点，未知协议返回 `ok=False` 而非抛异常 |
| 执行器 | `backend/app/shared/tcp_exec.py`（210 行）、`sql_exec.py`（235 行） | 纯执行层，不认识领域模块 |
| 环境段 | `backend/app/modules/env/schemas.py:118-126 EnvResolveOut` | `databases[]` / `tcp{}` 是扩展面 |
| 环境写侧 | `backend/app/modules/env/advanced_config.py` | `*_config` / `_seal_*` / `_validate_*` / `resolve_*` 四组函数成对出现 |
| 接口链路接线 | `api_test/services.py:1089-1116 _run_protocol_request` | 变量渲染 → 执行 → 提取器 → 环境断言，报告快照 |
| 场景 step | `scenario/graph.py:22-27 KINDS`、`scenario/engine/handlers.py:538,607,1714` | 校验与执行器两处成对 |
| 前端编辑器 | `web/src/api/ProtocolRequestEditor.tsx:32-40` | `{protocol === "tcp" && ...}` if 链 |
| 前端环境面板 | `web/src/api/EnvPanel.tsx:786-796` | 每个环境段一个 Tab |
| 前端列表投影 | `web/src/api/protocols.ts:49-60 protocolIdentity`、`CaseList.tsx:39-50` | 与后端 `derive_identity` 同口径 |
| 契约测试 | `backend/tests/test_d399_protocols.py` | 词表 / 投影 / 覆盖层 / 真实 TCP 回显 / 真实 MySQL |

### 1.2 立项时五个未上线协议已有的「半成品」（历史基线）

只有三样，**都不是实现**：

1. 词表条目（`protocol_specs.py:18-22`）—— `enabled=false, batch="后续批次"`。
2. `OVERLAY_KEYS`（`:31-45`）—— 已登记 5 个协议的**用例覆盖键**。这是字段形状契约，
   新请求模型必须逐字使用这些键名，否则前端 `PROTO_OVERLAY_KEYS` 与后端两套真相。
3. `derive_identity`（`:86-115`）—— 列表行的稳定投影（`DUBBO iface#method`、`SSH user@host:port`）。

没有：请求 Pydantic 模型、执行器、环境段、场景 kind、前端表单。

### 1.3 已登记但未使用的键（新模型必须对齐）

| 协议 | `OVERLAY_KEYS` 已登记 |
|---|---|
| websocket | `url, headers, subprotocols, send, receive, close_after` |
| ssh | `connection, command, pty, timeout_ms, read_until` |
| mqtt | `connection, operation, topic, qos, retain, payload, payload_encoding, wait` |
| amqp | `connection, operation, exchange, routing_key, queue, declare, payload, properties, wait` |
| dubbo | `registry, interface, service_version, group, method, parameter_types, args, attachments, timeout_ms, serialization` |

> 硬约束：**键名不改**。嵌套对象（如 `connection`）按「整键覆盖、整对象替换」语义，
> 已在 `protocol_specs.py:29-30` 的注释里写明，不要改成深合并。

---

## 2. 统一扩展点地图

每上一个协议，改动面固定为下面这些格子。**表里没有的层不要动**。

### 2.1 接口定义链路（api_test）

| # | 文件 | 改什么 |
|---|---|---|
| 1 | `shared/protocol_specs.py` | `enabled` 翻 `True`（**一次只翻一个**） |
| 2 | `api_test/protocol_schemas.py` | 新增 `XRequest` / `XOverlay` 模型 + `normalize_request` / `normalize_overlay` 各加一个分支 |
| 3 | `shared/<x>_exec.py`（新文件） | 执行器：连接、收发、超时、错误全部吸收成异常类型 |
| 4 | `execution/protocols.py` | `run_protocol` 加分支；`_run_x` 把结果映射成 `RunResult` |
| 5 | `api_test/services.py:1089` | `_run_protocol_request` 把新环境段传进去（现在是 `databases` / `tcp_options` 两个关键字） |

### 2.2 环境链路（env）

| # | 文件 | 改什么 |
|---|---|---|
| 6 | `env/advanced_config.py` | `x_config`（读）/ `_validate_x`（写侧校验）/ `_seal_x`（密钥加密）/ `resolve_x`（执行侧解密）四个函数 |
| 7 | `env/schemas.py:118-126` | `EnvResolveOut` 加一个字段，默认空 = 旧环境行为不变 |
| 8 | `env/services.py:539-540,606-607,656-665` | 把新段串进 `layers` 与 `EnvResolveOut` 构造 |

### 2.3 场景链路（scenario）

| # | 文件 | 改什么 |
|---|---|---|
| 9 | `scenario/graph.py:22-27` | `KINDS` 加 kind |
| 10 | `scenario/graph.py:131-230,316-320` | 形状校验分支（`_x_problems` + `requiredConfig` 同源） |
| 11 | `scenario/engine/handlers.py:1714` | `h_x_request` 实现 + `HANDLERS` 注册 |
| 12 | `scenario/engine/context.py:81-106` | 新协议需要的连接缓存/配置字段（参照 `tcp_cache`） |

### 2.4 前端

| # | 文件 | 改什么 |
|---|---|---|
| 13 | `api/ProtocolRequestEditor.tsx` | 字段组（§5 重构后是往表里加一行） |
| 14 | `api/EnvPanel.tsx` | 新 Tab（参照 `TcpTab`） |
| 15 | `api/protocols.ts:49-60` | `protocolIdentity` 与后端 `derive_identity` 同步 |
| 16 | `api/CaseList.tsx:36-50` | `KEY_LABEL` + `PROTO_OVERLAY_KEYS` 补新键的中文名 |
| 17 | `scene/stepTypes.ts:13,91` | `Kind` 联合类型 + 中文 label |
| 18 | `scene/AssetTree.tsx:13`、`scene/ListMode.tsx:86-87` | 可选 kind 列表 |
| 19 | `scene/graphOps.ts:586,657`、`scene/dataStepConfig.ts:45` | 默认配置 + 必填校验 |
| 20 | `scene/PropsPanel.tsx:870,942-945` | 步骤属性面板表单 |

**结论：一个协议完整落地约 20 个触点**（接口链路 5 + 环境 3 + 场景 4 + 前端 8）。
其中场景链路（9-12、17-20）可以**延后一版**——接口调试与用例运行不依赖它。
每个批次开工前必须明确「本批是否含场景 step」，否则验收口径会打架。

### 2.5 可复用的现成能力（不要重写）

| 能力 | 位置 | 复用方式 |
|---|---|---|
| payload 编解码 | `shared/tcp_exec.py:encode_payload / decode_payload` | WS 二进制帧、MQTT/AMQP payload 直接 import，**不要复制一份** |
| 断言唯一实现 | `shared/assertions.py:evaluate` + `ResponseView` | 结果映射进 `status/headers/body_text/elapsed_ms` 四字段即免费获得全部断言类型 |
| 变量渲染 | `shared/vars.py:render_deep` / `ctx.render` | `run_protocol` 已统一渲染，新执行器只吃渲染后的值 |
| 环境断言/提取器 | `api_test/services.py:1097-1114` | 非 HTTP 共用同一条出口，无需改动 |
| 统一判定口 | `handlers.py:_finalize_result` / `_step_assertions` | 新 step 最后一行调它，误报/报告/提取全部自动一致 |

---

## 3. 批次 A：WebSocket

### 3.1 依赖

`websockets>=13`（aio-libs 官方，客户端 + 服务端同一库；测试用 `websockets.serve` 起本地回显，不需要额外靶子）。

### 3.2 请求模型（`protocol_schemas.WsRequest`）

字段逐字使用已登记键（`backend/app/modules/api_test/protocol_schemas.py`）：

```python
class WsReceive(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: Literal["first", "count", "until_close"] = "first"
    count: int | None = Field(default=None, ge=1, le=1000)
    timeout_ms: int = Field(default=5000, ge=1, le=600000)

class WsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")   # 见下方「实施修正 ①」
    url: str                                    # ws:// 或 wss://，必填
    headers: list[Pair] = []                    # 复用 schemas.check_pairs（2/4 元同一把尺）
    subprotocols: list[str] = []
    send: str = ""                              # 要发送的帧内容（恒文本帧）
    receive: WsReceive = WsReceive()
    close_after: bool = True
    assertions: list[Assertion] = []
```

约束（写侧 422，不进库）：
- `url` 必须以 `ws://` / `wss://` 开头，否则点名；
- `receive.mode == "count"` 时 `count` 必填；
- `close_after=False` 且 `receive.mode != "until_close"` → 允许（长连接单帧场景），但报告里记 `x-ws-closed: false`；
- `send` 非空时按文本帧发送；**接收**二进制帧时按 utf-8 解，解不出回退 hex（复用
  `tcp_exec.decode_payload`），响应头不额外标记编码——body 是 hex 字符串这一点与 TCP 同款。

**实施修正 ①（相对本节初稿）**：`verify_tls` / `open_timeout_ms` **不进请求模型**，只在环境
`ws` 段（§3.5）。初稿把 `verify_tls` 放进请求里的 `WsConnection`，落地时判定为「同一份信任
策略挂两处 = 两套真相」，与 HTTP 的 domains 同理。因此也不存在 `WsConnection` 这一层嵌套。
**实施修正 ②**：`WsRequest` 显式 `extra="forbid"`。既有 `TcpRequest` / `SqlRequest` 是默认
`ignore`（历史口径，本次不动），但新协议不再沿用——把 `method`/`body` 写进 WS 请求必须当场
422，不能静默丢弃。

### 3.3 执行语义（`shared/ws_exec.py`）

```
connect(url, headers, subprotocols, verify_tls, open_timeout)
  → send(send) if send
  → 按 receive.mode 收集帧
  → close(code) if close_after
返回 WsOutcome(frames: list[str], close_code: int|None, elapsed_ms, remote)
```

错误口径（全部转 `WsExecError`，由 `_run_ws` 折成 `ok=False`）：

| 场景 | error 文案要点 |
|---|---|
| 握手返回 401/403/404 | 点名状态码 + `Sec-WebSocket-Accept` 缺失，**不伪造 200** |
| 证书校验失败（wss） | 点名 `verify_tls` 与目标主机，提示环境证书配置 |
| 收到 `receive.timeout_ms` 内零帧 | 「等待 N ms 未收到任何帧」——零帧判 error，与 TCP 零字节同口径 |
| 对端 close code ≠ 1000 | 不判失败（正常业务关闭），但写进 `x-ws-close-code` 供断言 |
| 帧数超过 `count` | 只取前 N 帧，报告标 `truncated` |

### 3.4 ResponseView 映射（决定能写什么断言）

| 字段 | 值 |
|---|---|
| `status` | 会话成功恒 `200`（与 TCP 同口径：非 HTTP 没有 HTTP 状态码） |
| `body_text` | **最后一帧**的文本（多帧时前面的进 `x-ws-frames` 计数） |
| `headers` | `content-type: text/plain`、`x-ws-frames`、`x-ws-close-code`、`x-ws-remote`、`x-ws-closed`、`x-ws-verified`（`x-ws-subprotocol` 仅协商成功时出现） |
| `elapsed_ms` | 建连 + 收发总耗时 |

可直接用的断言：`status_code`、`body_contains`、`regex`、`header_exists`、`response_time_lt`、`script`、`json_path_equals`（帧是 JSON 时）。
`xpath` 不适用（不是 XML 响应体）；`AssertionEditor` 的词表本就全量可选，本批不做按协议过滤
（不做 = 用户选 xpath 会得到一条失败行，不会静默通过，属可接受噪音；真要过滤是独立的一刀）。

### 3.5 环境段

`env` 新增 `ws: {verify_tls: bool, open_timeout_ms: int}`（默认 `verify_tls=True` / `5000`，与 HTTP 默认一致）。
**不加认证配置**——WS 鉴权走请求头，复用 `headers`，避免出现第二套 token 存放处。
写侧 `_validate_ws` 用 `_unknown_keys` 拒未知键；读侧 `ws_config` 脏值回默认（旧环境不配此段，
执行行为与上线前逐字相同）。`x-ws-verified=false` 是「这次没校验证书」的唯一证据。

### 3.6 场景 step（本批做）

- kind `ws_request`，`config` 形状 = `WsRequest` 去掉 `assertions`；
- `graph.py` 校验：`_required_config` 只判「url 是否填了」，`_ws_problems` 判「填了但填错」
  （scheme / 词表 / 边界）——「没填」与「填错」是两句话，混在一起用户不知道该改哪个；
- `handlers.py:h_ws_request` **不重写一遍校验**：直接把 cfg 交给 `run_protocol("websocket", …)`，
  与接口调试/用例运行共用同一份执行核；本函数只做两件场景特有的事——把 `MissingVar` 折成
  步骤 error（不抛穿 runner）、把结论交给 `_finalize_result`；
- 前端 `stepTypes.ts` 加 `ws_request: "WebSocket 请求"`，`PropsPanel` 加表单（字段与 `WsRequest` 逐字一致）。

### 3.7 测试清单

| 文件 | 钉什么 |
|---|---|
| `backend/tests/test_ws_exec.py`（新，13 例） | 单帧、count、until_close（含对端不关的读超时收尾）、零帧、握手 401、subprotocol、非 UTF-8 二进制回退 hex、请求头真到达服务端 |
| `backend/tests/test_ws_step.py`（新，19 例） | 写侧模型（scheme / count / extra=forbid / pairs）、`run_protocol` 往返与断言、变量渲染、零帧 `ok=False`、端口不通不抛、`ws_options` 进响应头、场景 step 四种结局、接口定义投影与 `/api-debug` 真回显 |
| `test_d399_protocols.py:63-64` | `enabled["websocket"]` 由 `False` 改 `True`（**必改，否则 CI 红**） |
| `web/src/api/ProtocolRequestEditor.test.tsx`（新） | 渲染出的 `data-testid` 集合（§5 重构的行为不变证明） |

### 3.8 验收

- 本地起 `websockets.serve` 回显，`POST /api-debug` 带 `protocol=websocket` 返回 `ok=true`、`body_text` 等于回显内容；
- 未上线协议（dubbo 等）仍 422「尚未开放」；
- 列表行 `method=WS`、`path=ws://host:port/path`；
- 场景画布能拖出 `ws_request` 并跑通；
- `npx tsc -b && npx vitest run`、`pytest` 全绿。

---

## 4. 批次 B / C / D

### 4.1 批次 B：SSH

**依赖**：`asyncssh>=2.14`（本机 2.24.2 实测；import 惰性）。

**字段**（已登记键；`connection` 是**环境连接 id**，不是内联对象——落地时修正）：

```python
class SshPty(BaseModel):                    # extra=forbid
    enabled: bool = False
    term: str = "xterm"
    cols: int = Field(default=80, ge=1, le=1000)
    rows: int = Field(default=24, ge=1, le=1000)

class SshRequest(BaseModel):                # extra=forbid
    connection: str = Field(min_length=1, max_length=64)   # env.ssh.connections[].id
    command: str = Field(min_length=1, max_length=100000)
    pty: SshPty = SshPty()
    timeout_ms: int = Field(default=30000, ge=1, le=600000)
    read_until: str | None = Field(default=None, max_length=500)
    assertions: list[Assertion] = []
```

环境段（`env.ssh.connections[]`，与 `databases[]` 同构）：

```python
{"id", "name", "host", "port", "username",
 "password" | "password_enc", "private_key" | "private_key_enc",
 "passphrase" | "passphrase_enc", "known_hosts": "strict|ignore", "known_hosts_path"}
```

**关键决策**：
- 凭据**不进 `request`**：请求 JSON 会被复制到用例、导出与报告，只放连接 id。写侧 `_seal_ssh`
  把三件套加密（口径同 `_seal_databases`：留空沿用旧密文、点「清除」发空串），读侧只回
  `password_set/private_key_set/passphrase_set`，执行侧 `resolve_ssh` 才解密。
- `known_hosts="strict"` 默认，且**必须有文件**：文件不存在直接报错，不静默降级；
  `ignore` 需显式选，并在响应头 `x-ssh-host-key-verified: false` 留证。
- 退出码不用 HTTP 状态码表达：`status=200` = 会话完成，退出码放 `x-ssh-exit-code`。
  远端 exit 127 不是「平台 5xx」。断言用 `script` 读 header，**不新增断言类型**（§8 R8）。
- 列表投影（`derive_identity`）改成连接 id：同一台机两种写法不会变成两个接口，且投影里
  不可能带出 host/user（更不可能带出凭据）。

**ResponseView**：`status=200`（会话完成）、`body_text=stdout`、`headers` 带
`x-ssh-exit-code` / `x-ssh-stderr-b64`（base64，换行会破坏 header）/ `x-ssh-host-key-verified`
/ `x-ssh-remote` / `x-ssh-truncated`。

**难点与测试**：`read_until` 的匹配（读到即返回，剩余输出丢弃并标记 `truncated`）、PTY 模式下的 ANSI 转义（本批原样保留，不剥离，报告里说明）。测试用本地 `asyncssh` server 起一个跑 `echo` 的会话。

### 4.2 批次 C：MQTT + AMQP（同批）

**依赖**：`aiomqtt>=2.0`、`aio-pika>=9.4`（均惰性 import）；测试用 `amqtt>=0.11`（纯 Python
MQTT broker）+ 真实 RabbitMQ（AMQP 没有纯 Python broker）。

两者骨架同形，**共享一个内部模块** `shared/broker_common.py`：

```python
async def wait_first(stream, timeout_ms: int, what: str) -> Any
# 超时抛 BrokerExecError("等待 N ms 未收到 …：连接与订阅都已建立，但没有消息到达（…）")
# —— 与「连不上」分成两句话，排查方向完全不同
```

**实施修正（相对初稿）**：`connection` 从**内联对象**改成**环境连接 id**（同 SQL 的
`data_source`、SSH 的 `connection`）。理由是同一件事：请求 JSON 会被复制到用例、导出与报告，
而 MQTT/AMQP 的连接都带口令。于是环境新增两段：

```json
{"mqtt": {"connections": [{"id","name","host","port":1883,"username",
                           "password"|"password_enc","tls","tls_verify",
                           "client_id","keepalive_s"}]},
 "amqp": {"connections": [{"id","name","host","port":5672,"vhost","username",
                           "password"|"password_enc","tls","tls_verify"}]}}
```

**MQTT 字段**（已登记键）：

```python
class MqttWait(BaseModel):                  # extra=forbid
    timeout_ms: int = Field(default=5000, ge=1, le=600000)

class MqttRequest(BaseModel):               # extra=forbid
    connection: str = Field(min_length=1, max_length=64)   # env.mqtt.connections[].id
    operation: Literal["publish", "subscribe_once"]
    topic: str = Field(min_length=1, max_length=500)       # publish 不许带 + / #
    qos: Literal[0, 1, 2] = 0
    retain: bool = False
    payload: str = ""
    payload_encoding: Literal["utf-8", "hex", "base64"] = "utf-8"
    wait: MqttWait = MqttWait()
    assertions: list[Assertion] = []
```

**AMQP 字段**（已登记键）：

```python
class AmqpDeclare(BaseModel):               # enabled 默认 False：不去动别人的 broker 拓扑
    enabled: bool = False
    exchange_type: Literal["direct", "fanout", "topic", "headers"] = "direct"
    exchange_durable: bool = True
    queue_durable: bool = True
    bind: bool = True

class AmqpProperties(BaseModel):
    content_type: str = "text/plain"
    headers: dict[str, str] = {}
    correlation_id: str | None = None
    reply_to: str | None = None

class AmqpRequest(BaseModel):               # extra=forbid
    connection: str                         # env.amqp.connections[].id
    operation: Literal["publish", "get"]
    exchange: str = ""; routing_key: str = ""; queue: str = ""
    declare: AmqpDeclare = AmqpDeclare()
    payload: str = ""                       # 本批只发 UTF-8 文本（见下）
    properties: AmqpProperties = AmqpProperties()
    wait: AmqpWait = AmqpWait()
    assertions: list[Assertion] = []
```

**ResponseView**：`status=200`；MQTT 的 `body_text` = 收到的那条消息（publish 为空串），
headers 带 `x-mqtt-broker/-operation/-topic/-qos/-retain/-payload-encoding/-payload-bytes`；
AMQP 带 `x-amqp-broker/-operation/-exchange/-routing-key/-queue/-message-count/...`。

**几个落地时才定下来的口径**：

1. **qos 在前端用 number 而不是 select**：后端是 `Literal[0,1,2]`，下拉写回的是字符串 `"1"`，
   落库前就 422。数字输入框是唯一不会说谎的控件。
2. **AMQP 的 `payload` 只发 UTF-8**：`payload_encoding` 不在 AMQP 已登记键里。加键是独立一刀，
   本批宁可窄一点，也不偷偷往覆盖键集合里塞东西。
3. **`get` 的轮询必须自己 sleep**：`Queue.get(fail=False)` 在队列空时**立刻**回 None（broker 回
   GetEmpty，不是等超时），不 sleep 会把整个等待预算变成 RPC 空转。单轮 timeout 压到 1s，
   broker 卡住时还能在预算内重试。
4. **`declare` 默认关**：测试工具不该悄悄在别人的生产 broker 上创建 durable 队列。

**风险（本批最大）**：消息可能永不到达。口径是「超时 = error，不是 pass」，且错误文案必须
说清是「等到超时」而不是「连接失败」。测试用真 broker：MQTT 用 `amqtt` 在**独立线程 + Selector
事件循环**里起（Windows 的 Proactor 不支持 `add_reader`，而同进程换全局 policy 会污染 adb/ui
那些要 Proactor 的测试）；AMQP 用真实 RabbitMQ，连不上就**显式 skip** 并写明起法，不允许假 mock
通过。

### 4.3 批次 D：Dubbo

> **spike 已完成（2026-12-06）：可行。** 直连 + hessian2 已打通真实 Java provider（强类型 3/3、
> 泛化 `$invoke` 3/3，单次往返 0–31 ms）。协议帧、响应体「hessian int 而非裸字节」的坑、
> 4 参 `$invoke` 失败原因，都写在 `docs/2026-12-06-dubbo-spike-report.md`。

**依赖**：`hessian2>=0.2`（PyPI 有 cp312 wheel）。**不需要** JVM 客户端，**不需要** sidecar。

**原计划的三条风险，spike 后的状态**：

| 原风险 | 结论 |
|---|---|
| Python 侧无成熟客户端 | 已消除：协议 + hessian2 约 150 行，纯 `socket` + `struct` |
| 注册中心三选一 | 仍在，但**用「只做直连」隔离**：本批不做 zookeeper/nacos |
| 可能转 sidecar | 不再需要：直连 + 泛化调用覆盖主场景 |

**请求字段（已登记键）**：`registry` / `interface` / `service_version` / `group` / `method` /
`parameter_types` / `args` / `attachments` / `timeout_ms` / `serialization`。

- `registry` 本批只接受**直连**：`dubbo://host:port`，或环境 `dubbo.connections[]` 的连接 id；
  写 `zookeeper://…` / `nacos://…` 当场 422 并说明「本批不支持注册中心」。
- `parameter_types` 是 **java 类型名**（`java.lang.String` / `int` / `java.util.Map`），
  由客户端拼成 `$invoke` 调用；不需要用户写 JVM 描述符。
- `serialization` 本批只允许 `hessian2`（其余值 422），因为只有这一种被验证过。
- `attachments` 是 `Map<String,String>`，与 `dubbo`/`path`/`interface` 等内置键合并时
  内置键优先（用户不能覆盖路由键，否则报错会变成「服务找不到」）。

**ResponseView**：`status=200`；`body_text` = 返回值序列化成 JSON（字符串就是字符串本身，
Map/List 转 JSON）；`headers` 带 `x-dubbo-address` / `x-dubbo-interface` / `x-dubbo-method` /
`x-dubbo-group` / `x-dubbo-version` / `x-dubbo-exception`（provider 抛异常时非空）。

**测试**：编解码单测（无 Java，任何机器可跑）+ 端到端（起 `spike/dubbo-spike` 的 provider，
缺 java/jar 时显式 skip）。细节见 spike 报告 §8。

---

## 5. 批 A 附带：`ProtocolRequestEditor` 表驱动重构

### 5.1 为什么现在做

现状 `ProtocolRequestEditor.tsx:32-40` 是 if 链，两个协议 174 行。加到 7 个协议约 500 行，
且每加一个协议都要改同一个 `return` 块——这是 C 批开始必然踩的冲突点。**在只有 2 个协议时重构，
成本最低、回归面最小。**

### 5.2 方案

```ts
type FieldKind = "text" | "number" | "select" | "switch" | "textarea" | "json" | "kv";
interface ProtoField {
  key: string; label: string; kind: FieldKind;
  required?: boolean; hint?: string; min?: number; max?: number;
  options?: { value: string; label?: string }[];
  showIf?: (v: Raw) => boolean;      // 取代 `readMode === "bytes" &&`
  width?: 1 | 2;                      // 栅格占几列
}
const PROTO_FIELDS: Record<string, ProtoField[]> = { tcp: [...], sql: [...] };
```

渲染器按 `PROTO_FIELDS[protocol]` 循环；`json` 字段沿用 SQL 的参数 JSON 编辑器（含「保存最后一次合法值」语义）。

### 5.3 行为不变的证明方式

1. 现有 `data-testid` **一个不改、一个不少**（`-tcp-host`、`-sql-params` …）；
2. 新增 `ProtocolRequestEditor.test.tsx`：对 tcp / sql 各渲染一次，断言 `querySelectorAll("[data-testid]")`
   的 id 集合与改前快照逐字相等；
3. `npx vitest run` 全绿 + 手动在真浏览器打开两个协议各保存一次。

> 这一条与仓库既有口径一致：布局/结构类改动必须真浏览器看，jsdom 绿不代表对。

---

## 6. 每批的 DoD（完成定义）

一批算完成，必须同时满足：

- [ ] 词表 `enabled=true`，且 `test_d399_protocols.py` 的 enabled 断言已同步改（**这一条不改就等于没上线**）
- [ ] 请求模型 + 覆盖层模型都有 `extra="forbid"` 与占位符校验（`check_placeholders_deep`）
- [ ] 执行器单测覆盖：成功、超时、连接失败、协议级错误码四类
- [ ] `run_protocol` 未知协议分支仍返回 `ok=False`（不许抛异常）
- [ ] 环境段：写侧校验 + 密钥加密 + 执行侧解密三件套齐全；密钥不出现在 `sent_request` 快照（照 `test_d399_protocols.py:222`）
- [ ] 若含场景 step：`graph.py` 校验、`handlers.py` 注册、`test_engine_handlers.py:141-149` 的 `HANDLERS` 精确集合已同步
- [ ] 前端：`protocolIdentity`、`KEY_LABEL`、`PROTO_OVERLAY_KEYS` 三处同步
- [ ] 列表行投影稳定（`derive_identity` 已有实现，验证不 500、不空投影）
- [ ] 真浏览器走一遍：新建接口 → 调试 → 建用例 → 运行 → 报告能看到响应体与断言行
- [ ] `cd web && npx tsc -b && npx vitest run`；`pytest`；`ruff`；`mypy`

---

## 7. 门禁与契约改动清单（会红的测试，按批次）

| 文件:行 | 内容 | 何时改 |
|---|---|---|
| `backend/tests/test_d399_protocols.py:60-61` | 词表顺序精确列表 | 仅在调整顺序时 |
| `backend/tests/test_d399_protocols.py:63-64` | `enabled` 断言 | **每翻一个协议必须改** |
| `backend/tests/test_d399_protocols.py:117-118` | 「dubbo 尚未开放」422 | 翻 dubbo 那批改 |
| `backend/tests/test_engine_handlers.py:141-149` | `HANDLERS` 精确集合 | 每加一个场景 kind |
| `backend/app/modules/scenario/graph.py:22-27` | `KINDS` 白名单 | 每加一个场景 kind |
| `web/src/product.contract.test.ts` | 空态/行操作/批量条三把契约门 | 本计划**不触碰**（不加新列表页） |
| `backend/tests/test_d47a_list_filters.py:478` | `filter-meta` 的 kinds 集合 | 若新协议要进筛选器（本计划不做） |

---

## 8. 风险登记

| # | 风险 | 影响 | 缓解 |
|---|---|---|---|
| R1 | `require_enabled` 无灰度，翻开关即对外可见 | 半成品暴露给用户 | 逐协议翻，禁止批量；每批一个 commit |
| R2 | 前端 if 链随协议数线性膨胀 | 后续批次改动互相冲突 | 批 A 先做 §5 重构 |
| R3 | 长连接类协议（WS/MQTT/AMQP）的「零消息」被误判为通过 | 假绿，比报错更危险 | 零帧/零消息一律 `ok=False`，文案区分「等待超时」与「连接失败」 |
| R4 | Dubbo Python 生态不可靠 | 投入后无法交付 | 先 spike，验收标准见 §4.3；失败即转向 sidecar 方案 |
| R5 | 新协议密钥进 `config_json` 明文 | 安全事故 | 全部走 `_seal_*` 加密 + `test_env_secret_masking` 覆盖 |
| R6 | 场景 step 与接口链路口径漂移（两份校验） | 界面能存、引擎跑不了 | `graph.py` 校验直接复用请求模型，不手写第二套 |
| R7 | CI 无 broker/SSH 环境 | 测试只能 mock，等于没测 | docker 起 mosquitto/rabbitmq；无环境时 `skipif` 并**在报告里显式标 skip**，不静默绿 |
| R8 | 断言类型不够用（退出码、帧数、消息数） | 用户写不出断言 | 本批用 `script` 兜；若三批后仍高频，再统一加类型（一次性动前后端） |

---

## 9. 范围外（明确不做）

1. **注册中心发现**（zookeeper / nacos）——Dubbo 只做直连。
2. **gRPC / Kafka / GraphQL / SOAP** ——不在本计划的 5 个协议内。
3. **协议插件化框架**——不为「未来可能加协议」抽象一层注册机制；20 个触点的复制成本低于抽象成本，
   等第 4 个协议落地后再评估是否抽。
4. **TLS 双向认证的新增配置面**——复用环境既有证书段（`certificate`），不新开一套。
5. **OpenAPI 导出支持非 HTTP**——`export_services.py:238-240` 现有行为（跳过并写 note）保持不变。

---

## 10. 附录

### A. 新增依赖

| 包 | 版本 | 引入批次 | import 时机 |
|---|---|---|---|
| `websockets` | `>=13` | A | 惰性（`shared/ws_exec.py` 内） |
| `asyncssh` | `>=2.14` | B | 惰性 |
| `aiomqtt` | `>=2.0` | C | 惰性 |
| `aio-pika` | `>=9.4` | C | 惰性 |
| `hessian2` | `>=0.1` | D（spike） | 惰性 |

**惰性 import 是硬要求**：照 `sql_exec.py` / `playwright` / `uiautomator2` 的既有口径——
没装某个协议依赖时，后端必须仍能启动，只影响该协议的执行。

### B. 关键决策记录

| 决策 | 理由 |
|---|---|
| 非 HTTP 成功恒 `status=200` | 与 TCP/SQL 已上线口径一致；协议真实状态放 `x-*` header，避免 `status_code` 断言语义分叉 |
| 复用 `tcp_exec.encode_payload/decode_payload` | 编码词表（utf-8/hex/base64）已在 `shared/tcp_exec.py` 与 `graph.py` 两处引用；再抄一份就是第二套真相 |
| 不新增断言类型 | 动 `ASSERTION_TYPES` 要同步前端编辑器与多份测试；`script` + `x-*` header 已够用 |
| 场景 step 与接口链路同批 | 分两批会出现「接口能调试、场景存不进去」的中间态，用户会当成 bug 报 |
| Dubbo 最后做且先 spike | Python 侧客户端生态是真实风险，不是排期问题 |

### C. 与既有文档的关系

- `docs/2026-11-28-metersphere-v210-parity-audit.md:540` 把「Dubbo/TCP/WebSocket/SQL 多协议定义」
  列为差集项；本文是该项的落地计划，TCP/SQL 已完成，剩余 4 个按本文批次推进。
- 本文不修改 `AGENTS.md` 的协作规矩；执行时仍遵守「5173 唯一 dev、`dev_backend.py` 起后端、
  小步提交、改前重读文件」。

---

## 11. 实施记录

### 11.1 批 A（WebSocket，D400）——已落地

| 层 | 落点 | 备注 |
|---|---|---|
| 依赖 | `backend/requirements.txt` / `pyproject.toml` 的 `websockets>=13` | 惰性 import；本机 17.4 实测 |
| 词表 | `shared/protocol_specs.py` `websocket.enabled=true, batch="D400"` | 逐协议翻，其余四个仍 false |
| 请求模型 | `api_test/protocol_schemas.py` `WsRequest` / `WsReceive` / `WsOverlay` | `extra="forbid"`；headers 走 `check_pairs` |
| 执行器 | `shared/ws_exec.py`（`ws_roundtrip` / `WsExecError` / `WsOutcome`） | 一次往返；零帧判 error；二进制回退 hex |
| 执行核 | `execution/protocols.py` `run_protocol(..., ws_options=)` + `_run_ws` | 未知协议仍 `ok=False` |
| 接口链路 | `api_test/services.py` `_run_protocol_request` 传 `env["ws"]` | 提取器/环境断言/报告快照原样复用 |
| 环境段 | `env/advanced_config.py` `ws_config`/`_validate_ws`；`env/schemas.py`、`env/services.py` | 无密钥，故无 `_seal_ws` |
| 场景 | `scenario/graph.py`（KINDS/必填/`_ws_problems`）、`handlers.py:h_ws_request`、`context.py`、`runner.py` | 19 个 kind |
| 前端 | `ProtocolRequestEditor`（表驱动 + ws 字段组）、`protocols.ts`、`CaseList.tsx`、`EnvPanel.tsx`（WebSocket 配置 Tab）、`stepTypes/AssetTree/ListMode/graphOps/dataStepConfig/PropsPanel` | 编辑器新增 `pairs` / `csv` 两种字段形态与点号路径写回 |
| 测试 | `tests/test_ws_exec.py`(13) / `tests/test_ws_step.py`(19)；改 `test_d399_protocols` / `test_scenario_graph` / `test_engine_handlers` / `test_scenario_data_kinds` / `EnvPanel.test` / `PropsPanel.data.test` | 全绿 |

**实施中做出的三个判断（与初稿不同，理由已写进代码注释）**：

1. `verify_tls` / `open_timeout_ms` 只在环境 `ws` 段，不进请求模型（初稿 §3.2 有 `WsConnection`）。
2. `WsRequest` 显式 `extra="forbid"`，TCP/SQL 两个既有模型保持 `ignore` 不动（历史口径）。
3. 场景 `h_ws_request` 不重写一遍校验，直接交给 `run_protocol`——与接口调试/用例运行共用一份
   执行核；只有「缺变量折成步骤 error」是场景特有的。

**验收证据**：`tsc -b` 通过；`vitest` 199 文件 2880 例全绿；`ruff` / `mypy`（本次改动 11 个文件
零问题）/ `import-linter` 4 条契约 KEPT；WS 往返在 `pytest` 里用真握手覆盖（含 401 握手、零帧、
二进制回退）。

### 11.2 下一批开工前要做的事（B：SSH）

- 先确认 `asyncssh` 的 known_hosts 策略：`strict` 下没有 host key 库会让本地测试全部失败，
  测试要么预置 known_hosts，要么显式 `ignore` 并在报告里标 `x-ssh-host-key-verified=false`。
- 密钥/口令必须进环境 `ssh.connections[]` 并走 `_seal_*` 加密路径（本批 WS 没有密钥，所以
  没验证到这条；SSH 是第一次真正踩它）。
- 退出码断言用 `script` + `x-ssh-exit-code`，不新增断言类型（§8 R8 的既定策略）。

### 11.3 全量 pytest 的基线现状（本批实测，供后续批次参考）

本批把后端全量跑了一遍（3101 个 nodeid，约 87 分钟），结论分三类，**必须分开看**：

| 类别 | 证据 | 处理 |
|---|---|---|
| **本批引入** | `test_d369_encoding_hygiene`：`api_test/services.py` 被按无 BOM 重写，而它还挂在 BOM 白名单里；`test_d378_pairs_shape_gate`：新增的 `config.url（ws:// 或 wss://）` 被该门的 `//` 注释切分规则截断，与后端文案对不上；`test_d372` 身份快照分母 +1 | **本批已修**（见下） |
| **基线就有（与本批无关）** | `test_no_hardcoded_credentials` 命中 `test_sql_exec.py:37` 的 URL 编码假口令（`git show HEAD` 可复现）；`test_engine_runner` 因 `handlers.py` 注释里出现 "api_test" 而红；`test_agent_metatools_cards` 的 Pilot 路由白名单缺 `/plugins`、`/system/users` 等 5 条；`test_d372::test_no_self_granted_wildcard_perms_for_a_real_user` 命中 `test_env_advanced_config.py:46`、`test_env_secret_masking.py:116` | **不动**（属他人改动面 / 需业主裁定），已在此登记 |
| **运行期环境性** | 76% 之后成片 F（先 `test_permission_matrix` 整块、随后 DB 相关用例），单独重跑对应文件即恢复；日志尾部没有 short summary 段 | 判为远程 MySQL / 会话级 DB 在长跑中断，不作代码结论 |

**本批修掉的三处**：

1. `test_d369_encoding_hygiene.py`：按该门自己的规矩把 `api_test/services.py` 从 `BOM_WHITELIST` 摘掉
   （它现在是无 BOM 的 UTF-8，状态更好；白名单的作用是「今天还带着 BOM 的文件」）。
2. `test_d378_pairs_shape_gate.py`：必填文案两端统一为 `config.url（WebSocket 地址，需以 ws 或
   wss 开头）`——**刻意不在文案里写 `ws://`**，因为该门解析 `.ts` 时按 `//` 切注释，`ws://`
   会把字符串截断成半句。顺带把 `config.data_source` 的既有漂移（后端有「」、前端没有）对齐，
   这条在 HEAD 上就是红的。
3. `test_d372_no_fabricated_admin.py`：`PIN_FILE_COUNTS` 补 4 个文件（本批新增 `test_ws_step.py`，
   以及 HEAD 上就已漂移未登记的 `test_d399_protocols.py` / `test_env_advanced_config.py` /
   `test_env_secret_masking.py`），`PIN_SHAPE_COUNTS` 两格 8→10、18→20。分母门的要求就是
   「新增快照必须显式承认」，所以按实测值入册而不是改断言。

> 口径：**「全量 pytest 绿」在本仓当前不是一个可达的状态**（基线有 3 处红门）。后续批次的验收应
> 写成「本批触达的测试文件全绿 + 与基线红灯清单比对后无新增」，而不是笼统的「pytest 绿」。

### 11.4 批 B（SSH，D402）——已落地

| 层 | 落点 | 备注 |
|---|---|---|
| 依赖 | `asyncssh>=2.14`（`requirements.txt` / `pyproject.toml`） | 惰性 import；本机 2.24.2 |
| 词表 | `protocol_specs` `ssh.enabled=true, batch="D402"`；`derive_identity` 改为连接 id | 其余三个仍置灰 |
| 请求模型 | `protocol_schemas` `SshRequest` / `SshPty` / `SshOverlay` | `extra="forbid"`，凭据键写进来即 422 |
| 执行器 | `shared/ssh_exec.py`（`ssh_run`） | 退出码/stderr/PTY/read_until/超时；strict 缺文件即报错 |
| 执行核 | `execution/protocols.py` `_run_ssh` + `ssh_options` | 找不到连接 id → 指环境，不误导成「认证失败」 |
| 环境段 | `advanced_config`：`ssh_config` / `_validate_ssh` / `_seal_ssh` / `resolve_ssh` + `sanitize` 掩码 | 三件套走既有 `enc_key`/`dec_key` |
| 场景 | `graph.py`（KINDS/必填/`_ssh_problems`）、`handlers.h_ssh_request`、`context.ssh`、`runner` | 20 个 kind |
| 前端 | 编辑器 ssh 字段组（PTY 三字段随开关出现）、`EnvPanel`「SSH 连接」Tab（增删行/密文三态/known_hosts）、`protocols.ts`、`CaseList`、场景 6 处 | — |
| 测试 | `test_ssh_exec.py`(13) / `test_ssh_step.py`(19)；同步 kind 集合与协议开关；身份快照入册 | 210 例触达文件全绿 |

**实施中遇到的两个真坑（后续批次会再撞）**：

1. **asyncssh 的服务端会话写法会死锁**：用 `SSHServerSession` + `exec_requested` 手工写
   stdout/exit，客户端 `run()` / `stdout.read()` 会在收到 exit-status 与 channel close 之后
   仍然挂住（实测 8s 超时）。正解是 `create_server(..., process_factory=handle)`，由框架管
   通道生命周期。测试靶子因此改用 `process_factory`。
2. **异常类名不是文档里那个**：`asyncssh.Disconnected` 在 2.24 不存在（应为
   `ConnectionLost` / `DisconnectError`），照文档抄会在 except 行抛 `AttributeError`——
   「连接失败」那条路径反而 500。测试 `test_connect_refused_is_error` 现在钉住了它。

**已知限制**（写进代码注释，不藏）：
- 私钥只支持整段文本（OpenSSH/PEM），不支持「从文件选择」——那要接文件库 blob，属另一刀；
- 会话不做复用（与 WS 同理：SSH 会话状态跨步骤会互相污染）；
- 大输出不设上限（`max_bytes` 不在已登记键里），要限得先加键再谈。

### 11.5 批 C（MQTT + AMQP，D404/D405）——已落地

| 层 | 落点 | 备注 |
|---|---|---|
| 依赖 | `aiomqtt>=2.0` / `aio-pika>=9.4`（运行）、`amqtt>=0.11`（测试靶子） | 全惰性 import；amqtt 把 websockets 钉在 <16，实测 15.0.1 下 WS 13 例仍全绿 |
| 公共件 | `shared/broker_common.py`（`BrokerExecError` / `wait_first` / `ssl_context` / `broker_target`） | 两个协议的超时口径逐字相同 |
| 执行器 | `shared/mqtt_exec.py`、`shared/amqp_exec.py` | publish / subscribe_once、publish / get |
| 请求模型 | `protocol_schemas` `MqttRequest`/`MqttWait`/`MqttOverlay`、`AmqpRequest`/`AmqpDeclare`/`AmqpProperties`/`AmqpWait`/`AmqpOverlay` | 均 `extra="forbid"`；凭据键写进来即 422 |
| 执行核 | `execution/protocols.py` `_run_mqtt` / `_run_amqp` + `mqtt_options` / `amqp_options` | 成功恒 `status=200`，真实信息进 `x-mqtt-*` / `x-amqp-*` |
| 环境段 | `advanced_config`：`_seal_conns`（通用，ssh/mqtt/amqp 共用）、`_validate_broker_conns`、`resolve_mqtt`/`resolve_amqp`、sanitize 三段统一 | 口令走既有 `enc_key`/`dec_key` |
| 场景 | `graph.py`（KINDS 22、必填、`_mqtt_problems`/`_amqp_problems`）、`h_mqtt_request`/`h_amqp_request`、`context`/`runner` | 两个 kind 都复用 `run_protocol` |
| 前端 | 编辑器 mqtt/amqp 字段组；环境面板「MQTT 连接 / AMQP 连接」Tab；`protocols.ts`、`CaseList`、api 页文案；场景 6 处 | 新增 `envConfig` 的 `parseEnvMqtt/parseEnvAmqp` |
| 测试 | `test_mqtt_exec.py`(9) / `test_mqtt_step.py`(19) 全绿；`test_amqp_exec.py` / `test_amqp_step.py` 共 **24 例全绿**（2026-12-06 首次真 broker 验证） | 起法与 guest 账号坑见下方环境限制 |

**本批踩到的两个真坑**：

1. **aiomqtt（paho）也走 `loop.add_reader/add_writer`**：Windows 的 ProactorEventLoop 直接
   `NotImplementedError`。不只是 broker，**被测客户端**也必须在 Selector 循环上跑。做法是按
   **模块**覆盖 pytest-asyncio 的 `event_loop_policy`（`tests/broker_targets.py`），不动全局
   policy——adb/ui 那些测试要靠 Proactor 起子进程。
2. **amqtt 的认证是「所有插件都 True 才放行」**：老的 `auth: {allow-anonymous: true}` 段仍会
   从 EntryPoints 加载 `FileAuthPlugin`，而它没有口令文件时返回 False，于是「带用户名连接」
   一律 `Not authorized`。正解是显式写 `plugins` 段（键名是 dataclass 字段的下划线形式：
   `allow_anonymous` / `password_file`），并给真口令文件（argon2）。

**环境限制的结案（2026-12-06 补记）**：立项时本机 Docker Desktop 确实起不来——
`wsl.exe` 被安全策略 Program Blacklist 拦住，`docker desktop start` 的日志明确写了
`PROGRAM BLOCKED BY SECURITY POLICY`。所以当时 AMQP 只留了 12 个 skip + 4 个无 broker
契约检查，并如实登记为「未真验」。

后来直接用 `docker` 命令验证：Docker 服务端 27.4.0 实际可用，`docker ps` / `docker images`
都正常；此前 `docker version` 的一次连接失败被我误判成「Docker 完全不可用」，绕去查 WSL
是判断失误。真验起法（已实测）：

```bash
docker run -d --name amqp-loopback -p 127.0.0.1:5673:5672 \
  -e RABBITMQ_DEFAULT_USER=itest -e RABBITMQ_DEFAULT_PASS=itest rabbitmq:3-alpine
TESTPILOT_AMQP_URL=amqp://itest:itest@127.0.0.1:5673/ \
  pytest tests/test_amqp_*.py
```

`guest` 只许从 broker 自己的回环连入，走 Docker 端口映射会被拒
（`Server connection unexpectedly closed`），必须建自定义账号。端口绑 `127.0.0.1` 而非
`0.0.0.0`：2026-12-06 review 发现原起法把 `itest/itest` 的 broker 暴露在局域网，已收紧。

**首次真验结果**：`test_amqp_exec.py` + `test_amqp_step.py` **24 例全绿**，原先 12 个 skip
全部转为通过。当时的补偿仍保留：无 broker 时显式 skip + 4 条 API 契约检查
（`aio_pika.connect_robust` / `Message` / `ExchangeType` / `AbstractQueue.get`），防止以后
又变成假绿；逐行读 `Queue.get` 得到的「每轮 sleep」轮询也保留（详见 §4.2 第 3 条）。

> 也就是说：MQTT 与 AMQP 现在都是端到端验证过的（真 broker 真往返）。此前「AMQP 只有静态
> 契约 + 逻辑审查」是历史状态，不再是当前状态。

### 11.6 批 D（Dubbo，D406）——已落地

| 层 | 落点 | 备注 |
|---|---|---|
| 依赖 | `hessian2>=0.2`（运行） | 全惰性 import；协议帧自写（约 250 行），**不引注册中心、不引 JVM、不引 sidecar** |
| 执行器 | `shared/dubbo_exec.py`（`build_frame` / `parse_response_body` / `format_value` / `exception_text` / `error_body_text` / `parse_address` / `dubbo_invoke`） | 纯函数部分可单测；`dubbo_invoke` 用 `asyncio.open_connection`，一次调用一次连接 |
| 请求模型 | `protocol_schemas` `DubboRequest` / `DubboOverlay` | 均 `extra="forbid"`；键名严格照 §1.3 登记的十个（`registry/interface/service_version/group/method/parameter_types/args/attachments/timeout_ms/serialization`） |
| 执行核 | `execution/protocols.py` `_run_dubbo` + `dubbo_options`；`_dubbo_target` 解析 registry | 成功恒 `status=200`，真实信息进 `x-dubbo-address/-interface/-method/-group/-version/-exception` |
| 环境段 | `advanced_config`：`dubbo.connections[]`（`_seal_conns` 复用，`_DUBBO_SECRETS=("token",)`）、`_validate_dubbo`、`resolve_dubbo`、sanitize 四段统一 | token 走既有 `enc_key`/`dec_key`；`group`/`version` 是连接的默认值 |
| 场景 | `graph.py`（KINDS 23、必填、`_dubbo_problems`）、`h_dubbo_request`、`context`/`runner` | 复用 `run_protocol`；`x-dubbo-exception` 让「业务异常」可被断言 |
| 前端 | 编辑器 dubbo 字段组（`args` 是新增的 **JSON 数组**字段形态）、`CaseList` 覆盖键与标签、`envConfig.parseEnvDubbo`、环境面板「Dubbo 连接」Tab | `ProtoField.jsonShape` 只影响 dubbo 的 args，其余 json 字段仍是对象 |
| 测试 | `test_dubbo_codec.py`(24，无 Java) / `test_dubbo_exec.py`(12，真 provider) / `test_dubbo_step.py`(15，含 2 例真往返) | 靶子 `tests/dubbo_targets.py`：随机端口起 `spike/dubbo-spike`，缺 Java 显式 skip |

**本批踩到的三个真坑**（都已写进代码注释，别再踩）：

1. **JDK 17+ 必须给 provider 加两个 `--add-opens`**：
   `java.base/java.lang=ALL-UNNAMED` 是 hessian 的 `ThrowableSerializer` 反射
   `Throwable.detailMessage` 所需，缺了会 `status=50 BAD_RESPONSE`（"Failed to send
   response"）；
   `java.base/java.math=ALL-UNNAMED` 是 `SerializerFactory` 静态初始化构造
   `BigIntegerDeserializer` 所需，缺了虽不致命但会打一屏 `InaccessibleObjectException` 栈，
   把真正的失败淹掉。两者都是**环境**问题不是协议问题，但现象极像协议写错，测试靶子已固定带上。
2. **空 `service_version` / `group` 会让 provider 回 `status=40` + `parameterTypes=null`**：
   真实原因是「服务键对不上」，可错误句完全看不出这一点。执行器现在在 40 时把本次发出的
   `group`/`version` 摊进错误句里，并说明「留空也算不一致」。
3. **异常对象要先解成字段字典**：`hessian2.loads_many(body)` 默认对未注册的 Java 类
   `DecodeError`（`GenericException` 就是），加 `unknown_class="dict"` 才能拿到
   `exceptionClass`/`exceptionMessage`。顺带的好处：Java Pojo 返回值也能解成字典转 JSON，
   所以「本批不支持 Pojo」应理解为「不做 nativejava 反序列化」，而不是「解不出来」。

**与 spike 报告的差异（已回写 §4.3 与报告 §6）**：
- 报告 §6 曾提议 `parameter_types_mode: "jvm"` 作为高级选项——**没做**，因为 §1.3 的键表
  里没有这个键，加键是独立一刀。强类型调用只在编解码单测里钉住（`generic=False`）。
- 报告说「provider 抛异常只取可读前缀 + 原始 hex」——实际做到了更好：字段字典 + 砍堆栈，
  报告里的 `x-dubbo-exception` 可直接断言。

**场景画布的 6 处前端接线**（与前五批同构，漏一处就是「接口能跑、画布不能存」）：
`stepTypes.ts`（kind/标签/图标/默认 config）、`dataStepConfig.ts`（`dubboConfigProblems` 形状预检）、
`graphOps.ts`（必填 + 形状预检）、`ListMode.tsx`（摘要与添加/插入菜单）、`AssetTree.tsx`（逻辑控件
清单）、`PropsPanel.tsx`（配置表单 + 断言页签）。`parameter_types` / `args` 用新增的
`JsonArrayBox`（`JsonBox` 固定收对象，这是 antd 组件 API 覆盖不了的形状，只加这一层薄封装）。

**本批新踩的第 4 个坑（d378 文案门）**：必填文案里写了 `dubbo://`，而该门按 `//` 切 `.ts`
注释，前端只解析到半句；后端 AST 却能拿到整句，于是两端「看似同一句」却红。与 §11.3 里
`ws://` 的处置一致——**凡是进 `requiredConfig()` 的文案都不写 `://`**，改成
`config.registry（dubbo 直连地址 host:port 或环境「Dubbo 连接」里的 id）`，并把
`config.interface` 一并逐字对齐到后端的「如 com.example.DemoService」。

**最终验收（按 §11.3 的口径，不宣称「全量绿」）**：
- 后端本批触达文件全绿：`test_dubbo_codec.py`(24) / `test_dubbo_exec.py`(12) /
  `test_dubbo_step.py`(15) / `test_d399_protocols.py` / `test_engine_handlers.py` /
  `test_scenario_graph.py` / `test_d378_pairs_shape_gate.py` 等；`ruff check app tests` 无输出。
- 前端 `src/scene` 与 API 相关回归：31 个测试文件 / 388 例全绿；`tsc --noEmit` 通过。
- 基线红灯仍按 §11.3 登记，未新增；AMQP 未真验的限制仍按 §11.5 保留（本机无 broker）。
