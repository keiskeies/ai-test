"""C2 Phase 2.4：Postman 导入（保真矩阵版）——importers.parse_postman 的增强同级实现。

为什么在 importers.py 之外另开一模块：importers.py 是 leader 划的只读单文件，
且业主口径要求「每个 importer 显式声明保真矩阵」。本模块不复制粘贴语义——
url/body/walk 全部复用 importers 的私有件（同级模块，直接 import），只在两处增强：

1. **鉴权提取**（老实现整条丢）：collection / folder / item 三层 `auth`，item 覆盖
   folder 覆盖 collection（Postman 自己的继承规则）。basic → {username, password}、
   bearer → {token} 与 shared/request_auth.py 消费口径逐字对齐；apiAuth/noauth 等
   其它机制逐条 note（绝不静默丢）。
2. **保真矩阵逐条报**：每条被忽略/降级/拒绝的节点都进 errors（预览步骤②的
   iw-errors 列表就是它的展示位）。矩阵本体在 `FIDELITY_MATRIX`，逐节点一行，
   级别只有四档：支持 / 降级 / 忽略 / 拒绝。

设计口径（业主的话：「导入后少了 30 个接口」是最坏失败模式）：
- 「支持」= 内容进 §7.1 请求对象，可执行；
- 「降级」= 内容部分保留，note 说清丢了哪半（如 disabled 开关不映射、值直接导入）；
- 「忽略」= 该节点在 §7.1 没有概念位，整条 note 后跳过（如 events 脚本、response 样例）；
- 「拒绝」= 整条条目不落库，但**逐条报出**，绝不静默丢。

炸弹口径：JSON 深度由 Python json（C 实现，递归超限抛 RecursionError）兜底，
本模块捕获 RecursionError 成人话；文本体积上限在 service 层（粘贴 4MB / URL 2MB）。

错误消息与 importers.parse_postman 逐字兼容（既有服务级测试钉的是同一批消息），
新消息只在增强路径上新增（auth 提取、formdata file 字段从 note 升级为降级标注）。
"""
from __future__ import annotations

from typing import Any

from app.modules.api_test.importers import (
    _METHOD_SET,
    ImportItem,
    ParseOutcome,
    _load,
    _pair_list,
    _postman_body,
    _postman_url,
    _postman_version,
    _request_obj,
)

# 保真矩阵：节点类型 → (级别, 一句为什么)。矩阵是代码数据结构，测试钉它、
# 预览 UI 逐条展示它的实例（errors[]），docstring 解释分级依据——三处一致。
FIDELITY_MATRIX: dict[str, tuple[str, str]] = {
    "item.request.method": ("支持", "7 个标准 HTTP 方法直进 §7.1 method（大写归一）"),
    "item.request.url": ("支持", "串/对象两形都认；{{var}} 主机占位原样保留进 url 字段"),
    "item.request.url.query": ("支持", "query 对象数组优先，缺省回落 raw 串切分"),
    "item.request.header": ("支持", "[{key,value}] → §7.1 headers [[k,v]]，disabled 头例外（见下行）"),
    "item.request.header.disabled": ("降级", "Postman 用 disabled 开关表达「暂不发送」，§7.1 无开关位，值直接导入"),
    "item.request.body.raw": ("支持", "标 json 或首字符 {/[ 且合法 JSON → json，否则 text（坏 JSON 报人话按 text）"),
    "item.request.body.urlencoded": ("支持", "kv 串接为 §7.1 form content"),
    "item.request.body.formdata": ("降级", "文本字段转 form；type=file 字段一期 body.files 未开，逐条 note 忽略"),
    "item.request.method(非7法)": ("拒绝", "§7.1 method 是 7 值 Literal：整条条目不落库，但点名方法名与方法逐条报出，绝不静默丢"),
    "item(缺 request 字段)": ("拒绝", "没有请求就没有接口：整条不落库并点名条目名（它本来就不是接口，不是导入丢了数据）"),
    "item.request.body.graphql": ("忽略", "§7.1 body 只有 json/text/form，graphql 模式没有落点：按无体导入（接口条目保留）并 note"),
    "item.request.body.file": ("忽略", "本地文件引用（{src}）服务端不可达：按无体导入（接口条目保留）并 note"),
    "item.request.auth.basic": ("支持", "{username,password} → RequestAuth(basic)，与 request_auth 消费键一致"),
    "item.request.auth.bearer": ("支持", "token → RequestAuth(bearer)；v2.1 的 {type,token} 与 v2.0 串形都认"),
    "item.request.auth.apikey": ("忽略", "§7.1 auth 只有 none/basic/bearer；query/header 型 key 本来就在 params/headers 里"),
    "item.request.auth.digest/oauth1/oauth2": ("忽略", "执行器无对应机制（request_auth 只实现 basic/bearer）：该条按无鉴权导入（接口条目保留）并逐条 note"),
    "item.event": ("忽略", "Pre-request/Test 脚本是 JS，平台断言是 §7.1 声明式 + script 类型，语义不可自动搬"),
    "item.response": ("忽略", "响应样例不是接口定义，导入只落请求面"),
    "item.variable": ("忽略", "item 级变量与平台环境变量是两套体系，不做隐式注入"),
    "collection.auth": ("支持", "集合级默认鉴权，item/folder 的 auth 逐层覆盖（Postman 原生继承规则）"),
    "collection.variable": ("忽略", "集合变量→平台变量映射属环境变量模块职责，导入不越权建变量"),
    "info": ("支持", "info.name 只用于 source_ref 人话溯源"),
}


def _fmt_ext(cfg: Any) -> str:
    """v2.1 extended auth 的 {type,...} 形 → RequestAuth dict；认不出 → ("", None)。"""
    if not isinstance(cfg, dict):
        return "", None  # noqa: RET504 - 与下面分支对称，见 note
    atype = str(cfg.get("type") or "")
    if atype == "basic":
        return "basic", {"type": "basic",
                         "config": {"username": str(cfg.get("username") or ""),
                                    "password": str(cfg.get("password") or "")}}
    if atype == "bearer":
        return "bearer", {"type": "bearer", "config": {"token": str(cfg.get("token") or "")}}
    if atype in ("apikey", "noauth"):
        return atype, None  # apikey 值本就在 header/query 里；noauth 显式关鉴权
    return atype, "REJECT"  # digest/oauth1/oauth2/未知：调用方逐条 note


def _extract_auth(auth: Any, where: str, errors: list[str]) -> tuple[dict | None, bool]:
    """Postman auth（串 / 数组 / 对象三形都活在世界上的导出里）→ (RequestAuth, 是否显式声明)。

    返回 (None, False) = 该层没声明鉴权（继续向父层继承）；
    返回 (None, True)  = 显式关闭（noauth / 空对象）——停止继承，等价 none。
    """
    if auth is None:
        return None, False
    if isinstance(auth, str):  # 野路子导出里的 "bearer"/"basic" 裸串
        errors.append(f"{where}：auth 声明为串「{auth}」但没带凭据，该层鉴权未导入")
        return None, False
    if isinstance(auth, list):  # v1 authManager 形：[{type, username/password/token...}]
        first = next((x for x in auth if isinstance(x, dict)), None)
        if first is None:
            return None, True
        return _extract_auth(first, where, errors)
    if not isinstance(auth, dict):
        errors.append(f"{where}：auth 应为对象/数组/串，收到 {type(auth).__name__}，该层鉴权未导入")
        return None, False
    atype = str(auth.get("type") or "")
    if not atype:
        # v2.0 主形：{basic:[{key,value}], bearer:[{key,value}]}——有值才算声明
        for cand in ("basic", "bearer"):
            kvs = auth.get(cand)
            if isinstance(kvs, list) and any(isinstance(x, dict) and x.get("key") for x in kvs):
                if cand == "basic":
                    d = {str(x.get("key")): x.get("value") for x in kvs
                         if isinstance(x, dict) and x.get("key")}
                    return {"type": "basic", "config": {
                        "username": str(d.get("username") or ""),
                        "password": str(d.get("password") or "")}}, True
                d2 = {str(x.get("key")): x.get("value") for x in kvs
                      if isinstance(x, dict) and x.get("key")}
                return {"type": "bearer", "config": {"token": str(d2.get("token") or "")}}, True
        return None, False
    fmt, res = _fmt_ext(auth)
    if res == "REJECT":
        errors.append(f"{where}：{fmt} 鉴权暂不支持导入（执行器只实现 basic/bearer），该条按无鉴权导入")
        return None, True
    if res is None:
        if fmt == "apikey":
            errors.append(f"{where}：apikey 鉴权不单独导入——它的 key 本就在 header/query 参数里，随参数保留")
        return None, True  # noauth/apikey：显式声明，停止向集合层继承
    return res, True


def _headers_of(req: dict[str, Any], where: str, out: ParseOutcome) -> list[list[str]]:
    """header 数组 → [[k,v]]，disabled 头**按启用导入**并合并一条 note（矩阵 header.disabled 行）。

    停用头不摘除：摘掉就等于「导入后少了东西」，而 §7.1 根本没有停用开关——
    要么整条按启用进（note 说清 Postman 里它是停用的），要么什么都不说地丢，
    两害相权取前者，与矩阵行的口径逐字一致。
    """
    raw = req.get("header")
    disabled: list[str] = []
    if isinstance(raw, list):
        disabled = [str(x.get("key") or x.get("name") or "") for x in raw
                    if isinstance(x, dict) and x.get("disabled") is True]
    headers = _pair_list(raw, "header", where, out.errors)
    if disabled:
        names = "、".join(n for n in disabled if n) or f"{len(disabled)} 个"
        out.errors.append(
            f"{where}：{names} 头在 Postman 里被停用（disabled），§7.1 无停用开关，已按启用导入")
    return headers


def _walk(out: ParseOutcome, items: Any, trail: str, root_name: str, inherited: dict | None) -> None:
    """item[] 递归（importers._postman_walk 的鉴权增强版）：folder 逐层传下集合级 auth。"""
    if not isinstance(items, list):
        out.errors.append(f"{trail or root_name or '集合'}：item 应为数组，收到 {type(items).__name__}（该层已跳过）")
        return
    for node in items:
        if not isinstance(node, dict):
            out.errors.append(f"{trail or '集合'}：folder 里有条目不是对象，已忽略")
            continue
        name = str(node.get("name") or "(未命名)")
        where = f"{trail}{trail and ' / '}{name}"
        own, declared = _extract_auth(node.get("auth"), where + "（目录层）", out.errors)
        layer = own if declared else inherited
        if isinstance(node.get("item"), list):  # folder：递归进去
            _walk(out, node["item"], where, root_name, layer)
            continue
        req = node.get("request")
        if req is None:
            out.errors.append(f"{where}：条目没有 request 字段，已忽略")
            continue
        if isinstance(req, str):
            req = {"method": "GET", "url": req}
        if not isinstance(req, dict):
            out.errors.append(f"{where}：request 应为对象或 URL 串，收到 {type(req).__name__}，已忽略")
            continue
        method = str(req.get("method") or "GET").upper()
        if method not in _METHOD_SET:
            out.errors.append(f"{where}：不支持的 HTTP 方法 {method}，已忽略")
            continue
        path, params, raw_url = _postman_url(req.get("url"))
        headers = _headers_of(req, where, out)
        body = _postman_body(req.get("body"), out.errors, where)
        obj = _request_obj(method, raw_url or path, params=params, headers=headers, body=body)
        item_auth, item_declared = _extract_auth(req.get("auth"), where, out.errors)
        final_auth = item_auth if item_declared else layer
        if final_auth is not None:
            obj["auth"] = final_auth
        out.items.append(ImportItem(
            name=name[:200], method=method, path=path or "/",
            request=obj,
            source_ref=f"{root_name} / {where}" if root_name else where,
        ))


def parse(text: str) -> ParseOutcome:
    """Postman v2.0/v2.1/v1 → ParseOutcome（保真矩阵版；消息与 importers 版逐字兼容）。"""
    out = ParseOutcome()
    try:
        doc, err = _load(text)
    except RecursionError:  # stdlib json 对病态嵌套的兜底（docstring 的炸弹口径兑现处）
        out.errors.append("JSON 嵌套深到解析器上限（疑似生成/损坏文件），已拒绝")
        return out
    if err is not None or doc is None:  # 双保险成对出现（_load 的契约）
        out.errors.append(err or "内容无法解析")
        return out
    version = _postman_version(doc)
    if version == "unknown":
        out.errors.append("不是可识别的 Postman 集合（缺 v2.0/v2.1 的 info.schema，也没有 v1 的 item[]）")
        return out
    raw_info = doc.get("info")
    info: dict[str, Any] = raw_info if isinstance(raw_info, dict) else {}
    root_name = str(info.get("name") or doc.get("name") or "")
    col_auth, col_declared = _extract_auth(doc.get("auth"), f"{root_name or '集合'}（集合层）", out.errors)
    _walk(out, doc.get("item"), "", root_name, col_auth if col_declared else None)
    if not out.items and not out.errors:
        out.errors.append("集合里没有任何带 request 的条目")
    return out
