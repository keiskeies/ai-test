"""受限 exec 脚本沙箱（§8.5）：前置/后置脚本、script 步骤、script 断言共用同一份白名单。

定位要说清楚，**这是护栏不是安全边界**：真正的闸门是 builtins 白名单里根本没有
open/exec/eval/compile/getattr；AST 预检只是把最常见的误用变成立刻可读的报错（带行号，
比正则精确：retrieval( 不会被误判成 eval(）。能写场景脚本的人本来就有 scenario:update
权限，威胁模型是「误用与手滑」，不是对抗攻击者；§8.5 把强隔离推到三期，这里不谎称硬隔离。

四条不可省略的实现约束，都由 tests/test_sandbox.py 钉住：

1. 执行线程是 daemon：Python 没有安全终止点，超时后线程仍在跑，非 daemon 会让
   worker 退出时 join 挂死。
2. 超时/异常都不采信脚本写的变量：线程拿的是入参字典的副本，调用方那份永不被碰，
   僵尸线程事后写完也污染不到；半改状态比不改更危险。
3. 出网默认关闭：url_allowlist 为空时 http.get/post 一调用即报错，不是「能连内网
   只是没配」。
4. print 与 log 进同一条有序日志，各次调用各成一行（忽略 end=），总长受 max_output 约束。
"""
from __future__ import annotations

import ast
import base64
import datetime
import hashlib
import json
import math
import random
import re
import threading
import time
import urllib.parse
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

import httpx

DEFAULT_TIMEOUT_S = 5
DEFAULT_MAX_OUTPUT = 64_000
HTTP_BODY_CHARS = 200_000

# 预绑到全局的模块：脚本里直接写 json.dumps(...) 即可，不必 import
MODULES: dict[str, Any] = {
    "json": json, "re": re, "math": math, "datetime": datetime, "random": random,
    "time": time, "hashlib": hashlib, "base64": base64, "urllib": urllib,
    "parse": urllib.parse,
}
# 允许 import 的模块名（按顶层名判定）；其余在 AST 预检阶段就拒绝
IMPORT_WHITELIST = frozenset({
    "json", "re", "math", "datetime", "random", "time", "hashlib", "base64", "urllib",
    "uuid", "decimal", "itertools", "functools", "collections", "string", "statistics",
    "copy", "textwrap", "unicodedata",
})
BUILTINS: dict[str, Any] = {
    "len": len, "range": range, "str": str, "dict": dict, "list": list, "tuple": tuple,
    "set": set, "frozenset": frozenset, "int": int, "float": float, "bool": bool,
    "sorted": sorted, "reversed": reversed, "min": min, "max": max, "sum": sum,
    "abs": abs, "round": round, "enumerate": enumerate, "zip": zip, "map": map,
    "filter": filter, "any": any, "all": all, "isinstance": isinstance,
    "issubclass": issubclass, "repr": repr, "hash": hash, "ord": ord, "chr": chr,
    "bin": bin, "hex": hex, "oct": oct, "divmod": divmod, "pow": pow, "format": format,
    "Exception": Exception, "BaseException": BaseException, "ValueError": ValueError,
    "TypeError": TypeError, "KeyError": KeyError, "IndexError": IndexError,
    "AttributeError": AttributeError, "ZeroDivisionError": ZeroDivisionError,
    "RuntimeError": RuntimeError, "StopIteration": StopIteration,
}
# 这些名字整体不可见（连别名都不许起），堵住 x = eval; x(...) 的绕路
FORBIDDEN_NAMES = frozenset({
    "open", "exec", "eval", "compile", "getattr", "setattr", "delattr", "globals",
    "locals", "vars", "input", "exit", "quit", "breakpoint", "memoryview", "super",
    "type", "object", "classmethod", "staticmethod", "property", "importlib",
})
# 非 dunder 的帧/代码对象属性：顺着它们能爬出 exec 的全局字典，必须点名堵
FRAME_ATTRS = frozenset({"gi_frame", "gi_code", "gi_running", "f_back", "f_globals",
                         "f_locals", "f_code", "f_builtins"})


class ScriptDenied(Exception):
    """白名单拒绝：文案直接说清动了哪条规矩，别让用户去猜。"""


@dataclass
class ScriptResult:
    ok: bool
    vars: dict[str, Any] = field(default_factory=dict)
    logs: list[str] = field(default_factory=list)
    error: str | None = None
    truncated: bool = False
    thread: threading.Thread | None = None


def _is_dunder(x: str) -> bool:
    return len(x) > 4 and x.startswith("__") and x.endswith("__")


def _deny_import(name: str) -> str:
    return ("import " + name + " 被拒绝：不在脚本可导入模块白名单内（§8.5）；"
            "已预绑 json/re/math/datetime/random/time/hashlib/base64/urllib.parse，无需 import")


def _precheck(code: str) -> str | None:
    """AST 预检：返回拒绝原因，None 表示放行。语法错误也在这里归一成可读文案。"""
    try:
        tree = ast.parse(code, filename="script", mode="exec")
    except SyntaxError as e:
        return "SyntaxError: " + str(e.msg) + "（第 " + str(e.lineno) + " 行）"
    except BaseException as e:  # noqa: BLE001
        return type(e).__name__ + ": " + str(e)
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for a in node.names:
                if a.name.split(".")[0] not in IMPORT_WHITELIST:
                    return _deny_import(a.name)
        elif isinstance(node, ast.ImportFrom):
            if node.level:
                return "不允许相对导入（§8.5 白名单只放行白名单内的绝对导入）"
            root = (node.module or "").split(".")[0]
            if root not in IMPORT_WHITELIST:
                return _deny_import(node.module or "?")
        elif isinstance(node, ast.Attribute):
            if _is_dunder(node.attr) or node.attr in FRAME_ATTRS:
                return ("不允许访问双下划线（dunder）属性 " + node.attr
                        + "：这是绕过白名单的常见路径，请改用 ctx.vars 与白名单内置函数")
        elif isinstance(node, ast.Name):
            if _is_dunder(node.id):
                return ("不允许访问双下划线（dunder）名字 " + node.id
                        + "：这是绕过白名单的常见路径，请改用 ctx.vars 与白名单内置函数")
            if node.id in FORBIDDEN_NAMES:
                return "不允许使用 " + node.id + "（§8.5 白名单里没有它）"
    return None


def _safe_import(name, globals=None, locals=None, fromlist=(), level=0):
    """运行期第二道闸：AST 已拦一次，这里防动态拼出来的导入路径。"""
    root = str(name).split(".")[0]
    if level or root not in IMPORT_WHITELIST:
        raise ScriptDenied(_deny_import(str(name)))
    return __import__(name, globals, locals, fromlist, level)


class _Ctx:
    """脚本里的 ctx：vars 可读写，last_response 是本步响应的只读快照。"""

    def __init__(self, variables: dict, last_response: dict | None) -> None:
        self.vars = variables
        self.last_response = last_response or {}


class _Http:
    """受 URL 白名单约束的出网助手（§10-4）：前缀匹配，默认全拒。"""

    def __init__(self, allowlist: Sequence | None, timeout_s: float) -> None:
        self._allowlist = [p for p in (allowlist or []) if isinstance(p, str) and p]
        self._timeout = timeout_s

    def _gate(self, url) -> str:
        if not isinstance(url, str) or not url.strip():
            raise ScriptDenied("http 助手需要一个非空 URL 字符串，收到 " + repr(url))
        if not self._allowlist:
            raise ScriptDenied("出网未启用：本次执行没有配置 URL 白名单，http.get/post 一律拒绝"
                               "（默认关闭，不是「能连内网只是没配」）")
        if not any(url.startswith(p) for p in self._allowlist):
            raise ScriptDenied("URL " + repr(url) + " 不在出网白名单内；允许前缀："
                               + ", ".join(self._allowlist))
        return url

    def _call(self, method: str, url, **kw) -> dict:
        self._gate(url)
        kw.setdefault("timeout", self._timeout)
        kw.setdefault("trust_env", False)
        t0 = time.perf_counter()
        resp = httpx.request(method, url, **kw)
        return {
            "status": resp.status_code,
            "headers": {k.lower(): v for k, v in resp.headers.items()},
            "body": resp.text[:HTTP_BODY_CHARS],
            "elapsed_ms": int((time.perf_counter() - t0) * 1000),
        }

    def get(self, url, **kw) -> dict:
        return self._call("GET", url, **kw)

    def post(self, url, **kw) -> dict:
        return self._call("POST", url, **kw)


def _to_text(x) -> str:
    if isinstance(x, str):
        return x
    if isinstance(x, (dict, list, tuple, Mapping, Sequence)):
        try:
            return json.dumps(x, ensure_ascii=False, default=str)
        except (TypeError, ValueError):
            return repr(x)
    return str(x)


def _fmt_seconds(x: float) -> str:
    return str(int(x)) if float(x).is_integer() else str(x)


def run_script(code: str, *, ctx_vars: Mapping | None, last_response: dict | None = None,
               timeout_s: float = DEFAULT_TIMEOUT_S, max_output: int = DEFAULT_MAX_OUTPUT,
               url_allowlist: Sequence | None = None) -> ScriptResult:
    """在受限全局里 exec 一段脚本，返回变量增量、有序日志与错误；任何失败都不抛。

    ctx_vars 会被复制一份喂给脚本：**入参字典永不被改**，因此超时/异常路径返回的 vars
    一定是干净的原始快照——这就是「不采信超时线程输出」的可证伪实现。
    """
    original = dict(ctx_vars or {})
    if not isinstance(code, str) or not code.strip():
        return ScriptResult(False, original, [], "脚本内容为空：script 步骤/断言必须有 code 正文")
    reason = _precheck(code)
    if reason is not None:
        return ScriptResult(False, original, [], "脚本被拒绝：" + reason)

    logs: list = []
    lock = threading.Lock()
    state = {"truncated": False}

    def emit(parts: tuple, sep=" ") -> None:
        joiner = sep if isinstance(sep, str) else " "
        text = joiner.join(_to_text(p) for p in parts)
        with lock:
            used = sum(len(x) for x in logs)
            if used >= max_output:
                state["truncated"] = True
                return
            if used + len(text) > max_output:
                keep = max(0, max_output - used)
                if keep:
                    logs.append(text[:keep])
                state["truncated"] = True
                return
            logs.append(text)

    def log(*parts, **kw) -> None:
        emit(parts, kw.get("sep", " "))

    def script_print(*parts, **kw) -> None:
        emit(parts, kw.get("sep", " "))

    glb: dict = dict(MODULES)
    glb.update(BUILTINS)
    bi = dict(BUILTINS)
    # CPython 的 IMPORT_NAME 只从 __builtins__ 里取 __import__，
    # 放在全局的同名键根本不生效（第一版就是这么漏的），所以闸门必须塞进 builtins 字典。
    bi["__import__"] = _safe_import
    glb["__builtins__"] = bi
    glb["__name__"] = "tp_script"
    glb["log"] = log
    glb["print"] = script_print
    glb["http"] = _Http(url_allowlist, timeout_s)
    ctx = _Ctx(dict(original), last_response)
    glb["ctx"] = ctx

    failure: list = []

    def target() -> None:
        try:
            exec(code, glb)
        except ScriptDenied as e:
            failure.append(str(e))
        except AssertionError as e:
            # 断言失败是业务结论而不是脚本崩溃：原文给报告，不加工成「脚本异常」
            failure.append("AssertionError: " + (str(e) or "断言不成立"))
        except BaseException as e:  # noqa: BLE001 沙箱必须吸收一切异常，绝不让执行核 500
            failure.append(type(e).__name__ + ": " + str(e)[:300])

    t = threading.Thread(target=target, daemon=True, name="tp-script")
    t.start()
    t.join(timeout_s)
    with lock:
        snapshot = list(logs)
    if t.is_alive():
        # 线程不可强杀：它拿着副本继续跑，调用方这份快照与入参都不采信其后续写入
        return ScriptResult(False, original, snapshot,
                            "脚本超时 " + _fmt_seconds(timeout_s) + "s（§8.5 单脚本上限）；"
                            "后台线程无法强杀，其后续写入不会被采信",
                            state["truncated"], t)
    if failure:
        return ScriptResult(False, original, snapshot, failure[0], state["truncated"], t)
    return ScriptResult(True, ctx.vars, snapshot, None, state["truncated"], t)
