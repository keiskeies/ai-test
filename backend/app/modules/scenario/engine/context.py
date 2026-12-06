"""ExecutionContext：一次场景执行的变量、日志与渲染入口（§7.5 §8.3）。

设计约束（都是会咬人的坑）：
- base_vars 传进来先拷一份：runner 逐步写 vars，绝不能回头污染调用方的字典
  （环境快照、数据集行都握在调用方手里）。
- 变量值一律 str：§7.5 的分层合并就是字符串层，${port} 渲染进 path/query 也必须是 str，
  否则同一变量在断言里是 8080、在 URL 里是 "8080"，会出现难查的比较失败。
- render 对 str 走 render、对其余走 render_deep：handler 要渲染的是整个请求对象
  （headers/query/body），逐字段渲染会把调用方逼成模板字符串工人。
- vars_snapshot 是深拷贝：它是 §8.3 单步重跑的重建依据，落库后还要 JSON 序列化，
  与实时 vars 共享引用的话，后续步骤会改掉已落库的快照。
"""
from __future__ import annotations

import copy
from collections.abc import Mapping
from typing import Any

from app.shared.vars import MissingVar, render, render_deep

DEFAULT_TIMEOUT_MS = 10_000
# actor 里只搬这几样：ServiceCtx 需要的最小身份集合。多余的键（比如顺手传进来的
# db 或 session）搬进快照只会让人误以为它们也是快照语义。
ACTOR_KEYS = ("user_id", "user_name", "is_system_admin", "perms", "entry")


def _copy_actor(actor: Mapping | None) -> dict[str, Any] | None:
    """把发起人身份拷成脱离副本：一次执行的权限在一次运行内保持一致。

    执行可能跑几十分钟，期间发起人被降权、退出登录都是常态。刻意不回查数据库：
    否则跑到一半会突然从 pass 变成 insufficient_permission，报告无法解释自己。
    """
    if actor is None:
        return None
    out: dict[str, Any] = {}
    for k in ACTOR_KEYS:
        v = actor.get(k)
        if k == "perms":
            # perms 要交给 ServiceCtx.require 读，必须是 set；tuple/list 也接受
            out[k] = set(v) if isinstance(v, (list, tuple, set, frozenset)) else set()
        elif k == "user_id":
            out[k] = str(v) if v is not None else ""
        elif k == "user_name":
            out[k] = str(v or "")
        elif k == "is_system_admin":
            out[k] = bool(v)
        else:
            # 兜底字面量必须是词表成员（http/agent/schedule）。这里原先写的是 "web"——
            # 一个从来不在词表里的词，唯一读它的地方是 ServiceCtx 构造时的 normalize_entry，
            # 而它把词表外的一切一律折算成 http，所以 "web" 活着只等于「多一个同义词等着
            # 下一个人误当分支条件」。快照本身不查库（见本函数 docstring），但**写进快照的
            # 默认值**该由写的一方负责说清楚，不该留给读的一方猜。
            out[k] = str(v) if v is not None else "http"
    return out


class ExecutionContext:
    """一次执行的上下文。db/bus 供 handler 取数与发事件，本类只管变量、日志与渲染。"""

    def __init__(
        self,
        db: Any,
        bus: Any,
        run_id: str,
        project_id: str,
        base_vars: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
        timeout_ms: int = DEFAULT_TIMEOUT_MS,
        actor: Mapping | None = None,
        transport: Any = None,
        http_options: dict | None = None,
        domains: list[list[str]] | None = None,
        hosts: Mapping[str, str] | None = None,
        env_scripts: dict | None = None,
        cookies: Any = None,
        timeouts: Mapping[str, int] | None = None,
        env_auth: Mapping[str, Any] | None = None,
        env_assertions: list[dict] | None = None,
        env_extractors: list[dict] | None = None,
        certificate: Mapping[str, Any] | None = None,
        databases: list[dict] | None = None,
        tcp: Mapping[str, Any] | None = None,
        ws: Mapping[str, Any] | None = None,
        ssh: Mapping[str, Any] | None = None,
        mqtt: Mapping[str, Any] | None = None,
        amqp: Mapping[str, Any] | None = None,
        dubbo: Mapping[str, Any] | None = None,
    ) -> None:
        self.db = db
        self.bus = bus
        self.run_id = run_id
        self.project_id = project_id
        self.vars: dict[str, str] = {str(k): str(v) for k, v in (base_vars or {}).items()}
        self.headers: dict[str, str] = dict(headers or {})
        self.timeout_ms = int(timeout_ms)
        self.last_response: dict[str, Any] | None = None
        # 环境扩展层（对齐 MeterSphere）：域名设置 / HTTP 配置 / 环境前后置脚本。
        # 默认值等于「本功能上线前」：无域名、不跟随重定向、校验证书、无脚本。
        self.domains: list[list[str]] = [list(x) for x in (domains or [])]
        self.http_options: dict[str, Any] = dict(http_options or {})
        self.env_scripts: dict[str, Any] = dict(env_scripts or {})
        # D397 环境高级层（对齐 MeterSphere）：双超时 / 全局认证 / 全局断言提取 /
        # 证书 / 数据库 / TCP。缺省值逐字等于本功能上线前：不配 = 不用，不改变旧路径。
        self.timeouts: dict[str, int] = dict(timeouts or {})
        self.env_auth: dict[str, Any] = dict(env_auth or {})
        self.env_assertions: list[dict] = [dict(a) for a in (env_assertions or [])]
        self.env_extractors: list[dict] = [dict(a) for a in (env_extractors or [])]
        self.databases: list[dict] = [dict(d) for d in (databases or [])]
        self.tcp: dict[str, Any] = dict(tcp or {})
        # D400：WebSocket 环境段（verify_tls / open_timeout_ms）。缺省 = 校验证书 + 5s 建连。
        self.ws: dict[str, Any] = dict(ws or {})
        # D402：SSH 连接段（env_resolve 已解密；只在执行链路里存在）。
        self.ssh: dict[str, Any] = dict(ssh or {})
        # D404/D405：MQTT / AMQP 连接段（同上，口令已解密）。
        self.mqtt: dict[str, Any] = dict(mqtt or {})
        self.amqp: dict[str, Any] = dict(amqp or {})
        # D406：Dubbo 直连段（同上，token 已解密）。
        self.dubbo: dict[str, Any] = dict(dubbo or {})
        # TCP 连接复用缓存（env.tcp.re_use_connection 时由 tcp_exec 读写；run 结束关闭）。
        self.tcp_cache: dict[tuple[str, int], Any] = {}
        # 证书材料（env_resolve 已规范化为 PEM）：有 cert/ca 才建 SSLContext；构建失败不抛穿
        # 整次 run（那会让 run 卡在 running），记在 tls_error 上，由请求步骤判 error 并点名。
        self.tls_error: str | None = None
        self.ssl_context: Any = None
        cert = dict(certificate or {})
        if cert.get("cert_pem") or cert.get("ca_pem"):
            from app.shared.tls_material import TlsMaterialError, build_client_ssl_context
            try:
                self.ssl_context = build_client_ssl_context(
                    verify=bool((http_options or {}).get("verify_ssl", True)),
                    ca_pem=cert.get("ca_pem"),
                    cert_pem=cert.get("cert_pem"),
                    key_pem=cert.get("key_pem"),
                    key_password=cert.get("key_password"),
                    http2=bool((http_options or {}).get("http2", False)))
            except TlsMaterialError as e:
                self.tls_error = "环境证书配置无效：" + str(e)
        # D358 hosts 域名→IP 绑定（对齐 MeterSphere，与 domains 不等价，见 shared/hosts_transport）。
        # 只在调用方**没自带 transport**（生产路径）时按 hosts/证书建 transport：测试双打 /
        # 性能腿的既有注入优先，不被环境配置覆盖。hosts 为空且无证书 ⇒ 沿用入参 transport。
        self.hosts: Mapping[str, str] = dict(hosts or {})
        if transport is None and (self.hosts or self.ssl_context is not None):
            from app.shared.hosts_transport import build_hosts_transport
            self.transport = build_hosts_transport(
                self.hosts,
                verify=bool((http_options or {}).get("verify_ssl", True)),
                http2=bool((http_options or {}).get("http2", False)),
                tls=self.ssl_context)
        else:
            self.transport = transport
        # Cookie 共享：非 None 时本次 run 内所有请求共用一只 jar（由 runner 按环境开关建）。
        self.cookies = cookies
        # T20b 公共断言（R88 语义：作用于**每一个真正发出请求的步骤**，不是收尾判一次）。
        # 挂在 ctx 上而不是当参数层层往下传：handler 的签名是 T7 钉死的契约
        # （node, ctx, *, run_children, in_loop, run_lists），为一个场景级配置改所有
        # handler 签名不划算；而且「这一次运行的公共门」本来就是运行期上下文的一部分。
        self.common_assertions: list[dict] = []
        # D325 误报规则（同 common_assertions 的挂法：这是「这一次运行的判定门」，不是
        # 某个步骤的属性，所以改 handler 签名不划算）。runner 开跑时按环境开关取一次，
        # 空列表 = 环境没开判定 = 一步都不比（不查库、零开销）。
        self.fake_rules: list[Any] = []
        self.fake_flags: dict[str, bool] = {}
        # D338 子场景嵌套深度（顶层执行是 0，进入一层子场景 +1）。
        # 刻意不是构造参数而是运行期属性：顶层 run_graph 不需要知道这件事，两个构造点
        # 也不用各写一个 0；而 depth 闸放在 h_scenario 里——那是进子图的唯一一道门，
        # 在那里计数不会重复；放进 dispatch 既会重计又等于再造一份 kind 词表。
        # 为什么执行期还要再拦一层：保存期的 check_scenario_refs 看不见「并发保存」——
        # A→B 存好后 B→A 也能存好（各自保存时都无环），自引用更是自己一张图永远合法。
        # 撞闸的那一步判 error，而不是让递归把协程栈打爆。
        self.child_depth: int = 0
        self._logs: dict[str, list[str]] = {}
        # 发起人身份快照（T7 勘误③）：api_case 步骤要经 api_case_resolve，
        # 那个服务有 ensure_project_access + ctx.require，没有身份就寸步难行。
        # None 表示系统触发（定时/webhook）：没有发起人可用，与「有身份但没权限」
        # 是两回事，报错文案必须能区分这两种情况。
        self.actor = _copy_actor(actor)
        # （transport 赋值移到 hosts 处理处：没自带 transport 且配了 hosts 时按重定向建，否则沿用）

    def render(self, tpl: Any) -> Any:
        """渲染模板；缺变量抛 MissingVar（消息点名是哪个变量，Review Focus 8）。"""
        if isinstance(tpl, str):
            return render(tpl, self.vars)
        return render_deep(tpl, self.vars)

    def log(self, step_key: str, msg: str) -> None:
        """按步骤归集的日志，随 detail 一起落库；报告页与调试抽屉都读它。"""
        self._logs.setdefault(step_key, []).append(str(msg))

    def logs_for(self, step_key: str) -> list[str]:
        return list(self._logs.get(step_key, []))

    def vars_snapshot(self) -> dict[str, str]:
        """落库用的脱离副本（§8.3 单步重跑据此重建上下文）。"""
        return copy.deepcopy(self.vars)


__all__ = ["ACTOR_KEYS", "DEFAULT_TIMEOUT_MS", "ExecutionContext", "MissingVar"]
