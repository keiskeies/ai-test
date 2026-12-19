"""API 执行核（§8.1 api_case handler 的 1A 前身）：纯引擎无 DB，网络异常归一不抛。"""
from __future__ import annotations

import asyncio
import csv
import io
import json
import random
import ssl
import threading
import time
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import parse_qsl, urlsplit

import httpx

from app.shared.assertions import ResponseView, evaluate
from app.shared.env_scripts import phase_runs, run_phase, scripts_config
from app.shared.pairs import pair_enabled, pair_rows
from app.shared.request_auth import build_auth_kwargs
from app.shared.vars import MissingVar, ctr_next, render_deep

MAX_BODY_CHARS = 1_000_000  # Review Focus 2：超量截断 + truncated 标记
_TEXT_HINTS = ("json", "text", "xml", "html", "urlencoded", "javascript")

# ── 0139：环境变量类型化解析（CSV / LIST / COUNTER / RANDOM / 常量）──────────────
# 设计依据（对齐 MeterSphere 的变量类型面，落点选在执行核而不是 env 模块）：
# 1) 执行核是唯一渲染口。解析放在这里，debug（api_test）、场景 runner、计划投递三条腿
#    最终共用同一份实现；env_resolve 调同一个函数产出最终 vars，任何调用方拿到的都是
#    已解析的具体字符串，不会出现「一条路认类型、另一条路把它当字面量」的分叉。
# 2) 无状态类型（constant / csv / random）每次解析独立取值；有状态类型（LIST 轮询、
#    COUNTER）的游标是**进程内状态**，key=(scope, name)，scope 由 env_resolve 传入项目+环境。
#    进程重启或多 worker 部署时各自从头开始——这是刻意的诚实限制：不伪造跨进程一致，
#    也不为游标偷偷写库；UI 上写明这一点。
# 3) COUNTER 的有界推进复用 shared/vars.ctr_next（与场景 D391 同一套 start/end/increment
#    语义：越界锁 end、inc=0 恒当前值），不另造一份阈值词表。
# 4) 状态键带定义指纹：改了 start/end 或列表项，游标/轮询位自动重置，不沿用旧定义的进度。
_ENV_VAR_STATE_LOCK = threading.Lock()
_ENV_VAR_STATE: dict[tuple[str, str], tuple[str, int]] = {}


def reset_env_var_state(scope: str | None = None) -> None:
    """清空类型化变量的进程内状态（scope=None 全清；测试与 env_update/delete 用）。"""
    with _ENV_VAR_STATE_LOCK:
        if scope is None:
            _ENV_VAR_STATE.clear()
        else:
            for key in [k for k in _ENV_VAR_STATE if k[0] == scope]:
                _ENV_VAR_STATE.pop(key, None)


def _var_fingerprint(spec: dict) -> str:
    return json.dumps(spec, sort_keys=True, ensure_ascii=False, default=str)


def _csv_cell(name: str, spec: dict) -> str:
    """CSV 类型：按 1 起行/列取单元格（RFC 4180 引号/换行由 csv.reader 处理）。

    row/col 缺省 1（第一行第一列）是「表格左上角」的自然默认，写侧校验要求 ≥1；
    越界报出实际维度，不静默返回空串（静默空串会让断言对比空值变成假绿）。
    """
    delimiter = spec.get("delimiter") or ","
    if not isinstance(delimiter, str) or len(delimiter) != 1:
        raise ValueError("CSV 变量「" + name + "」的 delimiter 必须是单个字符")
    row = spec.get("row", 1)
    col = spec.get("col", 1)
    if not isinstance(row, int) or isinstance(row, bool) or row < 1:
        raise ValueError("CSV 变量「" + name + "」的 row 必须是 ≥1 的整数")
    if not isinstance(col, int) or isinstance(col, bool) or col < 1:
        raise ValueError("CSV 变量「" + name + "」的 col 必须是 ≥1 的整数")
    try:
        rows = list(csv.reader(io.StringIO(str(spec.get("value") or "")), delimiter=delimiter))
    except csv.Error as exc:
        raise ValueError("CSV 变量「" + name + "」解析失败：" + str(exc)[:120]) from exc
    if row > len(rows):
        raise ValueError(
            "CSV 变量「" + name + "」只有 " + str(len(rows)) + " 行，取不到第 "
            + str(row) + " 行")
    cells = rows[row - 1]
    if col > len(cells):
        raise ValueError(
            "CSV 变量「" + name + "」第 " + str(row) + " 行只有 " + str(len(cells))
            + " 列，取不到第 " + str(col) + " 列")
    return cells[col - 1]


def _list_value(scope: str, name: str, spec: dict) -> str:
    """LIST 类型：value 按逗号切分（与 MS LIST split(",") 同口径），随机或轮询取一项。"""
    items = [p.strip() for p in str(spec.get("value") or "").split(",")]
    items = [p for p in items if p != ""]
    if not items:
        raise ValueError("LIST 变量「" + name + "」候选为空（value 至少给一项，逗号分隔）")
    mode = spec.get("mode") or "random"
    if mode == "random":
        return random.SystemRandom().choice(items)
    if mode == "round_robin":
        key = (scope, name)
        fp = _var_fingerprint(spec)
        with _ENV_VAR_STATE_LOCK:
            prev = _ENV_VAR_STATE.get(key)
            idx = prev[1] if prev is not None and prev[0] == fp else 0
            _ENV_VAR_STATE[key] = (fp, idx + 1)
        return items[idx % len(items)]
    raise ValueError("LIST 变量「" + name + "」的 mode 只支持 random / round_robin，收到 "
                     + repr(mode))


def _counter_value(scope: str, name: str, spec: dict) -> str:
    """COUNTER 类型：每次解析取当前值并推进（有界，越界锁 end，复用 ctr_next）。"""
    start, end, inc = spec.get("start"), spec.get("end"), spec.get("increment")
    for cell_name, val in (("start", start), ("end", end), ("increment", inc)):
        if not isinstance(val, int) or isinstance(val, bool):
            raise ValueError("COUNTER 变量「" + name + "」的 " + cell_name + " 必须是整数")
    if inc == 0:
        raise ValueError("COUNTER 变量「" + name + "」的 increment 不能为 0")
    key = (scope, name)
    fp = _var_fingerprint(spec)
    with _ENV_VAR_STATE_LOCK:
        prev = _ENV_VAR_STATE.get(key)
        cur = prev[1] if prev is not None and prev[0] == fp else int(start)
        nxt = ctr_next(cur, int(end), int(inc))
        _ENV_VAR_STATE[key] = (fp, nxt)
    return str(cur)


def _random_value(name: str, spec: dict) -> str:
    """RANDOM 类型：每次解析在 [min, max] 闭区间抽一个整数。"""
    mini, maxi = spec.get("min"), spec.get("max")
    for cell_name, val in (("min", mini), ("max", maxi)):
        if not isinstance(val, int) or isinstance(val, bool):
            raise ValueError("RANDOM 变量「" + name + "」的 " + cell_name + " 必须是整数")
    if mini > maxi:
        raise ValueError("RANDOM 变量「" + name + "」的 min 不能大于 max")
    return str(random.SystemRandom().randint(int(mini), int(maxi)))


def resolve_env_variables(base_vars: Mapping[str, str] | None, defs: Any, *,
                          scope: str = "") -> dict[str, str]:
    """把环境层基变量与类型化定义合并成最终 str 变量表（返回新 dict，不改入参）。

    - 基变量（全局 VAR ⊕ 环境常量 vars）先落底；同名的类型化定义覆盖常量。
    - 未知类型/坏形状响亮抛 ValueError（写侧 422 已拦；存量脏配置在解析期暴露，
      不静默当常量发出去）。
    """
    out: dict[str, str] = {str(k): str(v) for k, v in (base_vars or {}).items()}
    if not isinstance(defs, list):
        return out
    for raw in defs:
        if not isinstance(raw, dict):
            raise ValueError("环境变量定义必须是对象")
        name = raw.get("name")
        if not isinstance(name, str) or not name.strip():
            raise ValueError("环境变量定义缺少 name")
        kind = raw.get("type")
        if kind == "constant":
            value = raw.get("value")
            out[name] = "" if value is None else str(value)
        elif kind == "csv":
            out[name] = _csv_cell(name, raw)
        elif kind == "list":
            out[name] = _list_value(scope, name, raw)
        elif kind == "counter":
            out[name] = _counter_value(scope, name, raw)
        elif kind == "random":
            out[name] = _random_value(name, raw)
        else:
            raise ValueError("环境变量「" + name + "」的类型不支持：" + repr(kind))
    return out


# ── 0139：HTTP 条件表（按请求路径/URL 命中条件切换 HTTP 配置）────────────────────
# 条件形状与 env 模块写侧校验同源：{match, value?, headers?, overrides?}。
# 只支持执行核看得见的事实（URL 路径/整串 URL），不提供「按模块」条件——模块 id 不在
# 执行核输入里，摆一个执行期永远命不中的选项是假控件。列表按顺序取第一条命中。
HTTP_CONDITION_MATCHES = ("all", "path_contains", "path_equals", "url_contains")
HTTP_CONDITION_OVERRIDES = ("follow_redirects", "verify_ssl", "http2")


def match_http_condition(url: str, conditions: Any) -> dict | None:
    """返回第一条命中的条件（无命中/无条件 = None）。脏条目跳过，不 500。"""
    if not isinstance(conditions, list) or not url:
        return None
    path = urlsplit(str(url)).path or ""
    for cond in conditions:
        if not isinstance(cond, dict):
            continue
        kind = cond.get("match") or "all"
        value = cond.get("value")
        if kind == "all":
            return cond
        if not isinstance(value, str) or not value:
            continue
        if kind == "path_contains" and value in path:
            return cond
        if kind == "path_equals" and path == value:
            return cond
        if kind == "url_contains" and value in str(url):
            return cond
    return None


def _condition_headers(req_headers: Any, cond_headers: Any,
                       render_vars: Mapping[str, str]) -> list:
    """命中条件的请求头叠加到请求上：同名（大小写不敏感）覆盖，其余保留。

    条件头是环境配置的一部分，允许写 ${var}，与请求头同一份 render_vars 渲染。
    """
    rendered = render_deep(cond_headers or [], render_vars)
    pairs: list[list[str]] = []
    for p in rendered if isinstance(rendered, list) else []:
        if not isinstance(p, (list, tuple)) or len(p) < 2:
            continue
        name = str(p[0]).strip()
        if name:
            pairs.append([name, "" if p[1] is None else str(p[1])])
    if not pairs:
        return list(req_headers or [])
    overridden = {k.lower() for k, _ in pairs}
    out = [list(p) for p in (req_headers or [])
           if isinstance(p, (list, tuple)) and p
           and str(p[0]).strip().lower() not in overridden]
    out.extend(pairs)
    return out


@dataclass
class RunResult:
    ok: bool                      # 网络层成功（发出去且收到响应）
    status: int | None
    headers: dict[str, str]
    body_text: str | None
    truncated: bool
    body_size: int
    elapsed_ms: int
    error: str | None
    assertions: list[dict] = field(default_factory=list)
    # 误报判定结论（D325）：{rule_names, rule_ids, subjects}，None = 未标误报。
    # 由调用方（api_test 的执行形状）写入，执行核自己不碰规则库——纯引擎无 DB。
    # 存名字而不是 bool：报告要能回答「凭哪条规则免罪的」。
    fake_error: dict | None = None
    # 提取器结论（D356）：{变量名: 值}，None = 这次执行压根没有提取器。
    # 与 fake_error 同族——都是「调用方写、执行核不判」的附加结论：执行核纯引擎无 DB，
    # 提取器挂在用例行上，只有 api_test 那层知道该不该跑。放这里而不是只放返回值，
    # 是为了让调试/运行两条出口从同一个对象里取到同一份值（两侧各读各的迟早对不上）。
    extracted: dict[str, str] | None = None
    # 请求级后置脚本（D496）回传的变量表：与 `extracted` 同族，都是「调用方要带走、
    # 执行核自己不留」的结论。回传的是**整张表**而不是增量——调用方（场景 dispatch、
    # 用例运行）直接拿去喂下一步，不必自己合并。脚本没跑（没填 / 没启用）= None。
    script_vars: dict[str, str] | None = None
    # D368 A 腿：执行核真正发出去的那一份渲染结果（`render_deep` 的返回值，不是入参模板）。
    # 报告侧因此不必自己再渲染一遍 —— D352 计数器 / D353 `${__*}` 让 render 带上状态之后，
    # 「同一函数 + 同一输入必然同读数」就不成立了。网络失败时它 = 「本来要发出去的那一份」，
    # 与 `_send` 里 error 腿照旧写 detail.request 的既有口径一致（证据要留，结论另给）。
    sent_request: dict | None = None
    # 0127 P0-4：脚本控制台日志（请求级 setup/teardown 脚本的 print/log 有序输出）。
    # 环境级脚本日志由 api_test 的调用方追加到同一列表（order：环境 setup → 请求 setup → 请求 teardown → 环境 teardown）。
    console: list[str] = field(default_factory=list)

    def passed(self) -> bool:
        return self.ok and all(a["passed"] for a in self.assertions)


def _is_text(content_type: str) -> bool:
    ct = (content_type or "").lower()
    return any(h in ct for h in _TEXT_HINTS)


def _is_pairs(x: Any) -> bool:
    """form body 的 pairs 列表形状：[[k, v], ...]（空列表也算，dict([]) = {}）。

    第二位之后允许还有槽位（字段表的「必填/描述」），与 `_multipart_fields` 同一读法——
    按 `len(p) == 2` 判会让宽一点的字段表掉进 `parse_qsl` 退回，把整张表当成 k=v&k=v 串重解。
    """
    return isinstance(x, list) and all(
        isinstance(p, (list, tuple)) and len(p) >= 2 for p in x)


def _multipart_fields(content: Any) -> list[tuple[str, tuple[None, str]]]:
    """form-data 的文本字段 → httpx `files=[(名, (None, 值))]`。

    为什么是 `files` 而不是 `data`：`data` 单独给永远编码成 x-www-form-urlencoded——
    httpx 只在存在 file 字段时才走 MultipartStream。而二元组 `(None, 值)` 让 filename 为空，
    `_multipart.FileField.render_headers` 的 `if self.filename` 不成立 ⇒ 不写 filename；
    `_guess_content_type(None)` 返回 None ⇒ 也不写那段的 Content-Type。发出去就是
    `Content-Disposition: form-data; name="x"` + 裸值，即一个普通文本表单段。

    字段形状与 form（urlencoded）同源：pairs 列表 / JSON 对象 / `k=v&k=v` 串都认，所以同一张
    字段表在两档之间切换不会读出另一副样子。第三位（必填）与第四位（描述）照 params 的口径
    忽略——它们是给界面的元信息，不是要发出去的东西；第五位（启用开关，D491）则**要**消费：
    关掉的字段不发（`pairs.pair_enabled`，与 headers/params 同一个开关口径）。

    本函数只解析、不判空：空字段表返回 []，「一个字段都没有要不要发」由 `_build_kwargs` 定。
    """
    raw = content
    if isinstance(raw, str):
        text = raw.strip()
        raw = None
        if text:
            try:
                raw = json.loads(text)
            except (ValueError, TypeError):
                raw = None
            if raw is None:
                raw = parse_qsl(text, keep_blank_values=True)
    if raw is None:
        return []
    if isinstance(raw, Mapping):
        items: list[Any] = list(raw.items())
    elif isinstance(raw, (list, tuple)):
        items = list(raw)
    else:
        raise ValueError("form-data 正文必须是字段表（pairs 列表 / JSON 对象 / k=v&k=v），实际是 "
                         + type(raw).__name__)
    out: list[tuple[str, tuple[None, str]]] = []
    for it in items:
        if not pair_enabled(it):
            continue  # 关掉的字段不发（D491）：与 headers/params 同一个开关，判据在权威里
        if not isinstance(it, (list, tuple)) or not it:
            raise ValueError('form-data 字段必须是 ["名","值"]，实际是 ' + repr(it)[:60])
        name = str(it[0]).strip()
        if not name:
            continue  # 没名字的字段发不出去（Content-Disposition 连 name 都没有），丢掉不装绿
        out.append((name, (None, "" if len(it) < 2 else str(it[1]))))
    return out


def _expand_path(url: str, path_params: Any) -> str:
    """把 URL 里的 `{名称}` 换成 REST 参数表里填的值（D400）。

    为什么执行层必须真读 `path_params`：接口定义多存一个字段而没人消费，就是本仓反复登记
    过的那类洞——「填了、被丢掉、结果照报成功」。REST 参数在 MS 里参与 URL 构造，所以这里
    也参与；替换发生在 `${var}` 渲染**之后**，参数值里写 `${base}` 才与 URL 本身同口径。
    表里没列的名字原样留着（`/x/{id}` 不填就发字面量），不做静默删除。关掉的行（第五位 `"0"`，
    D491）与「没列」同一处理——留着字面量，而不是拿空串把 `{id}` 抹平：URL 少一段路径是 404，
    留着 `{id}` 至少让人一眼看出这一行被关了。
    """
    if not isinstance(path_params, (list, tuple)) or not path_params:
        return url
    out = url
    for p in path_params:
        if not pair_enabled(p):
            continue
        if not isinstance(p, (list, tuple)) or not p or not str(p[0]).strip():
            continue
        name = "{" + str(p[0]).strip() + "}"
        out = out.replace(name, str(p[1] if len(p) > 1 else ""))
    return out


def _follow_redirects(req: dict, opts: dict) -> bool:
    """跟随重定向：请求显式开了就开，否则听环境（默认关）。

    只认请求侧的 `True`（D400）：环境的 `follow_redirects` 默认 False，请求写 false 既等于
    默认值，又会在「环境开了跟随」时静默反转环境配置——一个看不见的反向开关。所以存进去的
    三态里，null/false 一律不覆盖环境，UI 也只提供「跟随环境 / 跟随重定向」两档。
    """
    if req.get("follow_redirects") is True:
        return True
    return bool(opts.get("follow_redirects", False))


# D499 封顶：填 99 也只补 5 次。目标系统宕着的时候，无上限重试是把调试钮变成打靶脚本。
MAX_CONNECT_RETRIES = 5


def _connect_retries(req: dict) -> int:
    """连接重试次数（D499，对齐 MS「重试周期」）：非负整数，封顶 5，缺省 0=现状。

    脏值（字符串/浮点/负数）一律回落 0，不猜测：这是执行语义，宁可不重试，
    也不能把 "3次" 之类的输入脑补成某个数字去多发请求。
    """
    v = req.get("connect_retries")
    return min(v, MAX_CONNECT_RETRIES) if isinstance(v, int) and not isinstance(v, bool) and v > 0 else 0


def _max_redirects(req: dict) -> int | None:
    """重定向次数上限（D499，对齐 MS「重定向次数」）：正整数才生效，否则 httpx 默认 20。

    超限由 httpx 抛 TooManyRedirects → run_api 统一吸收成 ok=False——停在半路把「没到
    最终页」报成 200 是假绿，所以这里给的是**上限**而不是跳数。
    """
    v = req.get("max_redirects")
    return v if isinstance(v, int) and not isinstance(v, bool) and v > 0 else None


# D502 请求级等待封顶：填 999999 也只等 30s。单条请求把 worker 挂住是定时队列的天敌——
# 等待控制器是「等异步任务落库」用的，不是让人写一个一小时的空转。
MAX_WAIT_MS = 30_000


def _wait_ms(req: dict, key: str) -> int:
    """前置/后置等待毫秒（D502，对齐 MS「等待控制器」）：非负整数，封顶 30s，缺省 0。

    脏值回落 0、负数回落 0：等待不是必须发生的副作用，宁可不等也不能把 "-1" 猜成某个值。
    """
    v = req.get(key)
    return min(v, MAX_WAIT_MS) if isinstance(v, int) and not isinstance(v, bool) and v > 0 else 0


async def _sleep_cancellable(ms: int) -> None:
    """按 200ms 切片睡眠：长等待期间仍能让出事件循环（与场景 sleep 同一手法）。"""
    left = int(ms)
    while left > 0:
        chunk = min(left, 200)
        await asyncio.sleep(chunk / 1000.0)
        left -= chunk


def _sql_op(req: dict, key: str) -> dict | None:
    v = req.get(key)
    return v if isinstance(v, dict) and v.get("data_source") and v.get("sql") else None


async def _run_sql_op(op: dict, *, databases: list | None, sql_executor: Any,
                      render: dict[str, str]) -> tuple[dict[str, str], str | None]:
    """跑一条请求级 SQL（D503）：返回 (要写回的变量, 错误)。任何失败都转成人话，不抛。

    数据源按 id 从**环境** databases 里取——请求只存 id，凭据永远只在环境里。
    """
    ds = str(op.get("data_source"))
    db = next((d for d in (databases or []) if str(d.get("id")) == ds), None)
    if db is None:
        return {}, ("数据源「" + ds + "」不在当前环境配置里：请先在环境面板添加，"
                    "或在操作里选其它数据源")
    try:
        sql = render_deep(op.get("sql") or "", render)
        params = render_deep(op.get("params") or {}, render)
    except MissingVar as e:
        return {}, "缺少变量：${" + e.name + "}"
    fn = sql_executor or _default_sql_executor
    try:
        out = await fn(db, sql, params, max_rows=int(op.get("max_rows") or 1000),
                       timeout_ms=int(op.get("timeout_ms") or 10000),
                       commit=bool(op.get("commit", True)))
    except Exception as e:  # noqa: BLE001 SQL 侧任何失败都要变成结论，不是 500
        return {}, type(e).__name__ + ": " + str(e)[:180]
    written: dict[str, str] = {}
    rv = op.get("result_variable")
    if isinstance(rv, str) and rv.strip():
        written[rv.strip()] = out.body_text()
    names = op.get("variable_names") or []
    if names and out.rows:
        first = out.rows[0]
        for n in names:
            if isinstance(n, str) and n in first:
                written[n] = str(first[n])
    return written, None


async def _default_sql_executor(db, sql, params, **kw):
    from app.shared.sql_exec import execute_sql
    return await execute_sql(db, sql, params, **kw)


def _build_kwargs(req: dict, *, env_auth: dict | None = None) -> dict:
    """渲染后的 request dict → httpx 请求参数（§7.1 body 类型子集）。

    认证优先级：请求自带 auth（含显式 type=none）> 环境级全局认证 > 不认证。
    超时：D397 拆成 {connect_ms, response_ms}；缺省回退旧的单个 timeout_ms。
    """
    kw: dict[str, Any] = {}
    # 参数支持宽端 ["名","值","1|0","描述"]（D288）与第五位启用开关（D491）：执行只取前两位，
    # 关掉的行不发。读法统一走 pair_rows（= pair_kv + 开关过滤），别在这里写 (p[0], p[1])——
    # headers 与 params 同一条校验，宽端的头也在这一行过，越界的读法要么 500 要么静默丢
    # （见 pairs.pair_kv 的 docstring），自己加开关判断则会有第二份"什么算关"（pairs.pair_rows）。
    pairs = req.get("params") or []
    if pairs:
        kw["params"] = pair_rows(pairs)
    hdrs = req.get("headers") or []
    if hdrs:
        kw["headers"] = pair_rows(hdrs)
    body = req.get("body") or {"type": "none"}
    bt = body.get("type") or "none"
    content = body.get("content")
    if bt == "json":
        kw["content"] = (content if isinstance(content, str) else json.dumps(content)).encode("utf-8")
        kw.setdefault("headers", []).append(("Content-Type", "application/json"))
    elif bt == "xml":
        # D400：与 text 的唯一差别就是这一条 Content-Type——没有它，服务端按 JSON 猜正文，
        # XML 接口等于发了个没人认的请求。
        kw["content"] = str(content or "").encode("utf-8")
        kw.setdefault("headers", []).append(("Content-Type", "application/xml"))
    elif bt in ("text", "raw"):
        kw["content"] = str(content or "").encode("utf-8")
    elif bt == "form":
        # content=JSON 串的对象或 pairs 列表；也认导入器真实产出的 k=v&k=v 串（D172）：
        # JSON 失败或解析结果不是 Mapping/pairs → parse_qsl 退回；退回后仍无 pair 且非空白
        # → 抛人话（D157 纪律：宁抛不装绿），绝不静默 {} 把请求体清空。
        data: Any
        if isinstance(content, str):
            data = None
            if content.strip():
                try:
                    data = json.loads(content)
                except (ValueError, TypeError):
                    data = None
                if not isinstance(data, Mapping) and not _is_pairs(data):
                    data = dict(parse_qsl(content, keep_blank_values=True))
                    if not data:
                        raise ValueError("form body 无法解析（既不是 JSON 也不是 k=v&k=v）: " + content[:80])
            else:
                data = {}  # 空串/纯空白 → 空 data 合法
        else:
            data = content or {}  # dict/list/None 照旧
        if isinstance(data, Mapping):
            kw["data"] = dict(data)
        else:
            # pair_kv 对不成对的项直接抛（原来的 `dict((k,v) for ...)` 也会抛），不静默丢；
            # pair_rows 顺带跳过关掉的行（D491 的字段表开关）
            kw["data"] = dict(pair_rows(data))
    elif bt == "form-data":
        # multipart 的文本字段档（D489，对齐 MS 的 form-data）。Content-Type 一律不自己写：
        # httpx 只在 files 非空时才走 MultipartStream 并自己带上 boundary，手写会丢掉它。
        fields = _multipart_fields(content)
        if not fields:
            # 空字段表发出去是「有 Content-Type: multipart 却没有一段」——服务端读到的是坏请求。
            # 与 form 档同一口径宁抛不装绿（D157）：字段没填就是没填，别发。
            raise ValueError("form-data 正文一个字段都没有（要么填字段表，要么把 body 类型换成 none）")
        kw["files"] = fields
    auth_value = req.get("auth") if "auth" in req else env_auth
    kw.update(build_auth_kwargs(auth_value))  # 认证口径唯一归一处；非法值抛 RequestAuthError 不静默丢
    timeouts = req.get("timeouts")
    if isinstance(timeouts, dict) and timeouts.get("connect_ms") and timeouts.get("response_ms"):
        connect_s = float(timeouts["connect_ms"]) / 1000.0
        response_s = float(timeouts["response_ms"]) / 1000.0
        kw["timeout"] = httpx.Timeout(connect=connect_s, read=response_s,
                                      write=response_s, pool=connect_s)
    else:
        kw["timeout"] = float(req.get("timeout_ms") or 10000) / 1000.0
    return kw


def _script_row(phase: str, passed: bool, actual: str) -> dict:
    """请求级脚本的执行痕迹（D496）。

    成功也留一行：调试面板要能回答「脚本到底跑没跑」，而不是靠「没报错」反推。
    `type` 用 `request_script` 而不是环境那套 `env_script`——两种 scope 的处置动作不同
    （去接口编辑页改 vs 去环境配置改），混成一个类型，报告里就得反查该去哪改。
    """
    return {"type": "request_script", "path": phase, "passed": passed,
            "expected": ("前置脚本执行成功" if phase == "setup" else "后置脚本执行成功"),
            "actual": actual, "error": None, "scope": "request"}


def _script_actual(head: str, logs: list[str]) -> str:
    """脚本行的实际读数：结论 + 末尾几行日志（与环境后置脚本行同一口径，日志只留尾巴）。"""
    return head + ("；日志：" + " / ".join(logs[-5:]) if logs else "")


def _request_sql_row(phase: str, passed: bool, actual: str) -> dict:
    """请求级 SQL 的执行行（D503）：与 request_script 同为请求作用域的处置动作。"""
    return {"type": "request_sql", "path": phase, "passed": passed,
            "expected": ("前置 SQL 执行成功" if phase == "pre" else "后置 SQL 执行成功"),
            "actual": actual, "error": None, "scope": "request"}


def _auto_redirects(req: dict) -> bool:
    """自动重定向（D506，对齐 MS「其他设置」的第二档）：跟随 + 每一跳留一份证据。

    与 `follow_redirects` 的差别只在**留不留痕**，所以它自身就意味着「跟随」——单开这一档
    不配 `follow_redirects`、环境也没开跟随时照样跟到最终页。两档同时为真按本档走（超集，
    没有哪一档被丢掉），这也是后端不设互斥校验的理由：用例覆盖层能合出「定义开跟随 +
    用例开自动」，只管单条请求体的互斥门拦不住它，一个意图两种结果比不设更糟。
    """
    return req.get("auto_redirects") is True


def _redirect_rows(history: list) -> list[dict]:
    """跳转链证据行（D506）：每一跳一行，按跳转顺序，`path` 是第几跳。

    `expected` 恒为「跟随重定向到最终响应」——这不是一条待校验的断言，而是一行执行痕迹，
    与 `request_script` / `request_sql` 同族（成功也留一行，让报告能回答「到底跳没跳」）。
    Location 是响应头原值：相对跳转就照原样写相对值，不替它拼绝对 URL——拼出来的那串
    是人脑补的，不是对面给的。
    """
    rows: list[dict] = []
    for i, hop in enumerate(history, start=1):
        loc = hop.headers.get("location")
        rows.append({"type": "redirect", "path": str(i), "passed": True,
                     "expected": "跟随重定向到最终响应",
                     "actual": str(hop.status_code) + "→ " + (loc if loc else "（无 Location）"),
                     "error": None, "scope": "request"})
    return rows


def _response_snapshot(result: RunResult) -> dict:
    """本次响应的只读快照，形状与 assert/extract/handlers._response_view 逐字相同。

    执行核自己构造而不 import scenario 那份：两侧都在 import-linter 的 independence 清单里，
    横向 import 会把那条契约判破（代价是形状有两份，改动时要记得同步）。
    """
    return {"status": result.status, "headers": result.headers,
            "elapsed_ms": result.elapsed_ms, "body_size": result.body_size,
            "truncated": bool(result.truncated), "body": result.body_text}


async def run_api(request: dict, *, variables: dict[str, str] | None = None,
                  transport: httpx.AsyncBaseTransport | None = None,
                  http_options: dict | None = None,
                  cookies: httpx.Cookies | None = None,
                  env_auth: dict | None = None,
                  ssl_context: ssl.SSLContext | None = None,
                  databases: list | None = None,
                  sql_executor: Any = None) -> RunResult:
    """渲染 ${var}（未定义向上抛 MissingVar，由入口转 422）→ 发送 → 断言。网络异常 → ok=False 不抛。

    http_options 来自环境的 HTTP 配置（env_resolve）：跟随重定向 / 证书校验 / HTTP2。
    默认值刻意等于本功能上线前的行为（False/True/False），旧环境一字不配则结果不变。
    cookies 非 None = 调用方要求跨步骤共享 Cookie（场景级 jar）；请求结束后把客户端里的
    Cookie 合并回这只 jar，下一步新建 client 时再带上——`AsyncClient(cookies=...)` 会拷贝
    一份，不回写的话共享就是假的。
    env_auth 来自环境「全局认证配置」（D397）；请求自身 auth 优先。
    ssl_context 来自环境「证书配置」（mTLS / 自定义 CA）；给了它就以它做 verify，忽略
    verify_ssl 布尔（证书材料由调用方经 shared.tls_material 构建）。

    `request["scripts"]`（D496）是请求级前置/后置脚本，三条语义与 `shared.env_scripts` 逐字
    一致（同一个沙箱、同一把护栏）：前置改的变量参与本次渲染、前置失败**不发请求**、
    后置读响应只读快照且失败判这次执行不成立。环境脚本由调用方跑，本函数不重复跑它。
    """
    sc = scripts_config({"scripts": request.get("scripts")})
    # D400 响应契约是文档面：执行核不读它，也**不许渲染它**。render_deep 走整棵子树的每一个
    # 字符串，示例正文里粘一段带 `${order_id}` 的样例 JSON 就会 MissingVar——一次请求都没发出去
    # 的执行，因为「响应说明里写了个像变量的东西」判 error，正是最难查的假失败。所以摘在渲染
    # **之前**（摘晚了等于没摘）。它同时也不进 sent_request：报告要回答「实际发出去的是什么」，
    # 而响应契约不是发出去的东西（与 protocols._snapshot 摘 assertions 同一口径）。
    # D496 同理摘 `scripts`：脚本正文是 Python 不是模板，`t = '${a-b}'` 渲染一遍就是把
    # 变量值硬塞进源码——而且渲染器压根不该碰它（写侧门同步收窄，见 schemas 的 exclude）。
    payload = {k: v for k, v in request.items() if k not in ("response", "scripts")}
    # 0139：环境变量合并处。env_resolve 已把类型化变量（CSV/LIST/COUNTER/RANDOM）经
    # resolve_env_variables 解析成具体字符串并入 variables；这里统一收成一份 str 渲染变量，
    # 后续前置脚本/SQL/渲染/断言共用同一份，不在各分支再各拷一份。
    render_vars = dict(variables or {})
    rows: list[dict] = []
    console: list[str] = []
    if phase_runs(sc["setup"]):
        new_vars, logs, err = run_phase({"scripts": request.get("scripts")}, "setup",
                                        variables=render_vars)
        console.extend(str(x) for x in (logs or []))
        if err:
            # 前置失败一个请求都不发：拿半个模板去打目标系统，坏了也算在目标系统头上。
            # `sent_request` 显式给 None（D368 那道静态门要每个构造点都写这个键）：这一腿
            # 连渲染都没发生，「本来要发出去的那一份」不存在，编一份出来比留空更会骗人。
            failed = RunResult(False, None, {}, None, False, 0, 0,
                               "前置脚本失败：" + err,
                               [_script_row("setup", False, _script_actual(err, logs))],
                               sent_request=None)
            failed.console = console
            return failed
        render_vars = new_vars
        rows.append(_script_row("setup", True, _script_actual("执行成功", logs)))
    # D502：前置等待（对齐 MS 前置操作里的「等待控制器」）。放在前置脚本之后、渲染之前：
    # 等的是「外部世界准备好了」这件事，等完再取变量、再发请求。
    pre_wait = _wait_ms(request, "pre_delay_ms")
    if pre_wait:
        await _sleep_cancellable(pre_wait)
    # D503：前置 SQL（对齐 MS 的 JDBCPreProcessor）。放在渲染之前：它写回的变量参与本次
    # 请求渲染；失败则一个请求都不发——拿半个环境去请求，坏了算谁的。
    pre_sql = _sql_op(request, "pre_sql")
    if pre_sql is not None:
        sql_vars, sql_err = await _run_sql_op(pre_sql, databases=databases,
                                              sql_executor=sql_executor, render=render_vars)
        if sql_err:
            return RunResult(False, None, {}, None, False, 0, 0,
                             "前置 SQL 失败：" + sql_err,
                             [_request_sql_row("pre", False, sql_err)],
                             sent_request=None)
        render_vars.update(sql_vars)
        rows.append(_request_sql_row("pre", True, "执行成功"))
    req = render_deep(payload, render_vars)
    # D400：REST 路径参数在 `${var}` 之后展开，并写回 req['url']——sent_request 是报告的
    # 证据面（D368），它必须显示真正发出去的那条 URL，而不是展开前的模板。
    if isinstance(req, dict):
        req["url"] = _expand_path(req.get("url") or "", req.get("path_params"))
    # 0139：HTTP 条件表（按最终 URL 匹配，路径参数展开后的值参与匹配）。命中条件 = 本次请求
    # 切换 HTTP 配置：条件头同名覆盖请求头、overrides 覆盖环境 http 开关。
    opts = dict(http_options or {})
    matched_cond = match_http_condition(req.get("url") or "", opts.get("conditions"))
    if matched_cond is not None:
        req["headers"] = _condition_headers(
            req.get("headers"), matched_cond.get("headers"), render_vars)
        overrides = matched_cond.get("overrides")
        if isinstance(overrides, dict):
            for key in HTTP_CONDITION_OVERRIDES:
                if isinstance(overrides.get(key), bool):
                    opts[key] = overrides[key]
    kw = _build_kwargs(req, env_auth=env_auth)
    client_kwargs: dict[str, Any] = {}
    if opts.get("http2"):
        client_kwargs["http2"] = True
    if cookies is not None:
        client_kwargs["cookies"] = cookies
    # D499 重定向次数上限：超限 httpx 抛 TooManyRedirects，落进下面的统一吸收报失败。
    mr = _max_redirects(req)
    if mr is not None:
        client_kwargs["max_redirects"] = mr
    # D499 连接重试（对齐 MS「重试周期」）：只补「没到对面」的失败（ConnectError/
    # ConnectTimeout）。读超时/协议错误**不重发**——请求可能已被对面处理，重试一次
    # 就是复制一次副作用（下单/支付类接口）。默认 0 = 本功能上线前的行为。
    retries = _connect_retries(req)
    try:
        # 构造参数逐字写全（不用 **dict 拼）：tests/test_r143_trust_env_scan.py 的静态扫描
        # 只认 `trust_env=False` 字面量，拼进 kwargs 会让「宿主 no_proxy=[::1] 劫持出网」
        # 那道门失明——安全默认值不允许藏在变量后面。
        async with httpx.AsyncClient(
            transport=transport,
            follow_redirects=_follow_redirects(req, opts) or _auto_redirects(req),
            verify=ssl_context if ssl_context is not None else bool(opts.get("verify_ssl", True)),
            trust_env=False,
            **client_kwargs,
        ) as client:
            for attempt in range(retries + 1):
                try:
                    t0 = time.perf_counter()
                    resp = await client.request(req.get("method") or "GET", req.get("url") or "", **kw)
                    elapsed = int((time.perf_counter() - t0) * 1000)
                except (httpx.ConnectError, httpx.ConnectTimeout):
                    if attempt >= retries:
                        raise
                    continue
                break
            if cookies is not None:
                cookies.update(client.cookies)
    except Exception as e:  # noqa: BLE001 执行核必须吸收一切网络异常
        return RunResult(False, None, {}, None, False, 0, 0,
                         type(e).__name__ + ": " + str(e)[:180], sent_request=req)
    headers = {k.lower(): v for k, v in resp.headers.items()}
    raw = resp.content
    if _is_text(headers.get("content-type", "")):
        text = raw.decode("utf-8", errors="replace")
        truncated = len(text) > MAX_BODY_CHARS
        if truncated:
            text = text[:MAX_BODY_CHARS]
    else:
        text, truncated = None, False
    view = ResponseView(status=resp.status_code, headers=headers, body_text=text, elapsed_ms=elapsed)
    # D506：跳转链证据排在断言行**之前**——它描述的是「这次请求怎么走到这个响应的」，
    # 属于请求过程，不是对响应的判定；顺序颠倒在报告里读起来就成了先判定再解释来源。
    if _auto_redirects(req):
        rows += _redirect_rows(list(resp.history))
    rows += evaluate(req.get("assertions") or [], view, variables=render_vars)
    res = RunResult(True, resp.status_code, headers, text, truncated, len(raw), elapsed,
                    None, rows, sent_request=req)
    res.console = console
    # D502：后置等待（对齐 MS 后置操作里的「等待控制器」）。放在收到响应之后、后置脚本之前：
    # 等的是「对面把这次请求的影响沉淀下来」，沉淀完再让后置脚本去读。
    post_wait = _wait_ms(request, "post_delay_ms")
    if post_wait:
        await _sleep_cancellable(post_wait)
    # D503：后置 SQL（对齐 MS 的 JDBCPostProcessor）。失败 = 本次不成立，但响应证据保留
    # （与后置脚本同一处置：证据与结论分家）。
    post_sql = _sql_op(request, "post_sql")
    if post_sql is not None:
        sql_vars, sql_err = await _run_sql_op(post_sql, databases=databases,
                                              sql_executor=sql_executor, render=render_vars)
        if sql_err:
            res.ok = False
            res.error = "后置 SQL 失败：" + sql_err
            res.assertions = rows + [_request_sql_row("post", False, sql_err)]
            return res
        render_vars.update(sql_vars)
        rows = rows + [_request_sql_row("post", True, "执行成功")]
        res.assertions = rows
        # 与 script_vars 同族：SQL 写回的变量也要让调用方带走（后续步骤可读）。
        res.script_vars = {**(res.script_vars or {}), **sql_vars}
    # 后置脚本（D496）：只在真的收到响应之后跑——没有「响应之后」可言就没什么可读。
    # 变量表用的是本次执行真正生效的那一份（含前置脚本刚写的），脚本读到的与请求读到的一致。
    if phase_runs(sc["teardown"]):
        td_vars, td_logs, td_err = run_phase({"scripts": {"teardown": sc["teardown"]}},
                                             "teardown", variables=render_vars,
                                             last_response=_response_snapshot(res))
        if td_err:
            # 证据与结论分家：响应、断言、脚本行全留着，另给 ok=False 与人话 error。
            # 误报免罪的门在调用方是 `if result.ok`，所以脚本坏了不会被环境里一条响应
            # 正则免成「已知问题」——那是配置坏了，不是目标系统的已知毛病。
            res.ok = False
            res.error = "后置脚本失败：" + td_err
            res.assertions = rows + [_script_row("teardown", False, _script_actual(td_err, td_logs))]
            res.console = list(res.console) + [str(x) for x in (td_logs or [])]
            return res
        res.assertions = rows + [_script_row("teardown", True, _script_actual("执行成功", td_logs))]
        res.console = list(res.console) + [str(x) for x in (td_logs or [])]
        # D503：后置 SQL 的变量已经在 res.script_vars 里，脚本变量叠上去而不是覆盖。
        res.script_vars = {**(res.script_vars or {}), **td_vars}
    return res