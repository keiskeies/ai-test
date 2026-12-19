"""环境 schemas。"""
from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field


class EnvCreateIn(BaseModel):
    project_id: str
    name: str = Field(min_length=1, max_length=200)
    position: int = 0
    config: dict[str, Any] | None = None


class EnvListIn(BaseModel):
    project_id: str
    cursor: str | None = None
    size: int = Field(default=50, ge=1, le=200)


class EnvUpdateIn(BaseModel):
    project_id: str
    env_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    position: int | None = None
    config: dict[str, Any] | None = None


class EnvDeleteIn(BaseModel):
    project_id: str
    env_id: str


class EnvCopyIn(BaseModel):
    """复制环境：只有源 id 与本项目，名称/序号由后端生成（避免前端两处各算一套）。"""

    project_id: str
    # 路由把 /envs/{env_id}/copy 的路径参数注入到这里（与 EnvUpdateIn 同一条机制）
    env_id: str


class EnvImportItem(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    position: int = Field(default=0, ge=0, le=999)
    config: dict[str, Any] | None = None


class EnvImportIn(BaseModel):
    """环境导入：先整批校验再一次性提交，任一失败时整批零写入。"""

    project_id: str
    environments: list[EnvImportItem] = Field(min_length=1, max_length=200)
    on_duplicate: str = Field(default="reject", pattern="^(reject|skip)$")


class EnvImportOut(BaseModel):
    created: int
    skipped: int
    items: list[EnvOut] = []


class OkOut(BaseModel):
    ok: bool = True


class GlobalConfigGetIn(BaseModel):
    project_id: str


class GlobalConfigUpdateIn(BaseModel):
    project_id: str
    scope_type: str = Field(pattern="^(VAR|HEADER|ASSERT|EXTRACT)$")
    items: list[list[str]] = []


class GlobalConfigOut(BaseModel):
    scopes: dict[str, list] = {}


class EnvResolveIn(BaseModel):
    project_id: str
    env_id: str | None = None
    # 0139：选择环境组时按组内首个可用环境解析（与 testplan._env_group_env_id 同序：
    # sort, env_id）。env_id 显式给出时优先，env_group_id 只在没给 env_id 时兜底。
    env_group_id: str | None = None


class EnvDbCheckIn(BaseModel):
    """数据库连接校验（0139）：按环境已保存的数据源 id 做一次最小连接探测。"""

    project_id: str
    # 路由把 /envs/{env_id}/database-check 的路径参数注入到这里
    env_id: str
    db_id: str = Field(min_length=1, max_length=100)


class EnvDbCheckOut(BaseModel):
    """连接探测结论：ok=false 时 message 是脱敏后的人话错误（不抛 500）。"""

    ok: bool
    elapsed_ms: int = 0
    message: str | None = None


class EnvResolveOut(BaseModel):
    """执行链路要用的全部环境层（全局⊕环境）。

    新增三段都是环境配置的扩展面（对齐 MeterSphere）：
    - domains：[[模块 id 或空串, 域名]]，空串键 = 默认域名；
    - http：跟随重定向/证书校验/HTTP2/Cookie 共享；
    - scripts：环境级前置/后置脚本（沙箱执行）。

    默认值刻意等于「本功能上线前的行为」：不跟随重定向、校验证书、不开 HTTP2、
    不共享 Cookie、无脚本——旧环境不配这三段时执行结果一字不变。
    fake_error（D325）是唯一不给默认值的一段：误报开关的默认值是「不判定」，
    漏传一段会让执行核以为环境关了开关，规则库静默失效（假阴性）——
    宁可在构造处直接报错，逼新调用方显式表态。
    """

    vars: list[list[str]] = []
    headers: list[list[str]] = []
    timeout_ms: int | None = None
    env_name: str | None = None
    domains: list[list[str]] = []
    http: dict[str, Any] = {}
    # 0139：http 段可带 conditions（HTTP 条件表，结构见 env/http_conditions.py）；无该段时
    # 出参仍只有四个布尔键，与上线前逐字一致。
    # D358：hosts 域名→IP 绑定（[[域名, 目标 ip 或 ip:port], ...]）。与 domains 不等价——
    # domains 改的是发出去的 base URL，hosts 只换解析目标、Host 头保持原域名（见
    # shared/hosts_transport.py）。旧环境不配此段时为空列表，执行链行为逐字不变。
    hosts: list[list[str]] = []
    fake_error: dict[str, bool]
    scripts: dict[str, Any] = {}
    # D397：环境高级配置扩展面。默认全空 = 旧环境行为逐字不变。
    # timeouts：{connect_ms, response_ms}（缺省回退 timeout_ms）；
    # auth：解密后的 {type, config:{username/password/token}}，空 = 未启用；
    # assertions/extractors：环境级全局断言/提取（作用于每次请求）；
    # certificate：规范化后的 PEM 材料（PKCS12 已转 PEM，可 model_dump 序列化）；
    # databases：解密后的数据源列表（含 password 明文，仅供执行链路）；
    # tcp：环境 TCP 选项（classname/re_use_connection/nodelay/close_connection）。
    timeouts: dict[str, int] = {}
    auth: dict[str, Any] = {}
    assertions: list[dict[str, Any]] = []
    extractors: list[dict[str, Any]] = []
    certificate: dict[str, Any] = {}
    databases: list[dict[str, Any]] = []
    tcp: dict[str, Any] = {}
    # D400：WebSocket 环境段（verify_tls / open_timeout_ms）。空 = 旧环境行为逐字不变。
    ws: dict[str, Any] = {}
    # D402：SSH 连接（执行侧已解密，含口令/私钥明文，仅供执行链路）。
    ssh: dict[str, Any] = {}
    # D404/D405：MQTT / AMQP 连接（执行侧已解密，含口令明文，仅供执行链路）。
    mqtt: dict[str, Any] = {}
    amqp: dict[str, Any] = {}
    # D406：Dubbo 直连连接（执行侧已解密，含 token 明文，仅供执行链路）。
    dubbo: dict[str, Any] = {}


class EnvOut(BaseModel):
    id: str
    project_id: str
    name: str
    position: int = 0
    config: dict[str, Any] | None = None


# ── 0133：环境变更历史（读面；写侧由 env_update 里的 shared.object_change.record_change 落） ──
class EnvHistoryListIn(BaseModel):
    project_id: str
    env_id: str


class EnvHistoryRow(BaseModel):
    """一条环境变更流水（object_change 原样投影；changes 的字段级前后值来自写侧脱敏快照）。"""

    id: str
    seq: int
    action: str
    entry: str
    actor_id: str | None = None
    actor_name: str | None = None
    changes: list[dict[str, Any]] = []
    ts: str | None = None


class EnvHistoryListOut(BaseModel):
    items: list[EnvHistoryRow] = []
    # 上限 100 条（最新在前）；truncated=true 表示还有更早的流水没返回（不静默截断）。
    truncated: bool = False
