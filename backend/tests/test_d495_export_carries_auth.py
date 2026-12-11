"""D495 判据刀：认证「档位」必须穿过导出→导入活着回来，「凭据」一个字都不许进文件。

D494 补完 path_params/timeouts/follow_redirects/response 之后，把同一个请求对象剩下的字段
再量一遍，`auth` 是第四个洞，而且比前四个更糟：

- `export_services.py` 里 grep `auth` 命中 **0 处**——导出端一个字都不写；
  `importers.py` 里同样 0 处——导入端也没有读回。两头各丢一次。
- 后果不是"文档少个字段"，是**执行语义翻转**：`app/shared/request_auth.py:build_auth_kwargs`
  是真消费方（basic → httpx.BasicAuth、bearer → BearerAuth），认证丢了它不会报错，
  而是照发一个不带认证的请求。导出→清库→重导入→跑一轮，**全绿的报告里
  每个接口都在拿 401/403，断言却可能因为"响应包含"命中错误页里的字样而判过**。
  这正是 D378/D492/D494 那一族：有消费方、有界面、有存盘，只有导出这条通道没接。

为什么只带档位、不带口令（这一刀的关键裁定）：
- 导出物是**拿去分享**的（给对端、进 git、贴群里）。把 `password` / `token` 烘进 OpenAPI 文件
  等于把口令复制进一个没有口令管理的地方——AGENTS §5 的「代码里不许出现真口令」同理适用。
  MeterSphere 自己的 Swagger 导出也不带凭据。
- 所以走规范原生位（不是 x-tp-*）：`security` + `components.securitySchemes`，
  类型 `http`/`scheme: basic|bearer`。OpenAPI 的 Security Scheme 本来就**不设计**承载具体口令，
  外部工具读到的是"这接口要 Basic"，读不到口令——与我们的口径天然一致。
- 少了的那半必须**说出来**：notes 里逐条报"凭据未写入文件"，而不是默默变成 No Auth。

钉的契约：
1. basic/bearer 的**类型**往返存活；导入端得到 `{"type": ..., "config": {}}`——
   缺字段的 config 执行层会点名拒绝（`_require_str` 抛 RequestAuthError「缺 username」），
   这是诚实失败，比静默按 none 发请求强。
2. 口令/令牌**不得出现**在导出文件的任何位置（序列化全文里搜不到）。
3. `auth` 为 none 或压根没填 ⇒ 文档形状与 D495 之前逐字相同：不写 `security`，
   不写 `securitySchemes`。（没填过的接口不许因为改版式凭空长键——D494 同一条。）
4. 外来文档：`http` basic/bearer 认成档位；`apiKey`/`oauth2` **不凭空造 auth**——
   请求级 schema 只收 none/basic/bearer（`schemas.RequestAuth` 的 Literal），
   硬塞不存在的类型会把整条导入打成 422，那是假门不是补分支。
5. 坏 security（非数组、非对象、引用不存在的方案）如实丢掉，不判整份文档死刑。
"""
from __future__ import annotations

import json
from typing import Any

from app.modules.api_test.export_services import build_openapi_doc
from app.modules.api_test.importers import parse_openapi3

BASE = "https://api.d495.example.com"
SECRET_USER = "alice-不能出现在文件里"
SECRET_PASS = "p@ss-不能出现在文件里"
SECRET_TOKEN = "tok-不能出现在文件里"


def _req(method: str, url: str, **kw: Any) -> dict[str, Any]:
    req: dict[str, Any] = {"method": method, "url": url, "params": [], "headers": [],
                           "body": {"type": "none"}, "timeout_ms": 10000, "assertions": []}
    req.update(kw)
    return req


def _roundtrip(request: dict[str, Any], path: str = "/order/list") -> tuple[dict[str, Any], list[str]]:
    """导出 → 导入，返回（重导入的 request，导出 notes）。

    这里只断"没丢条目"（notes 里不许出现「未导出」）——认证那几条**本来就该**留下一句
    「凭据未写入文件」，那是要报的话，不是丢东西。
    """
    doc, notes = build_openapi_doc([("一条", "GET", path, request)])
    assert not [n for n in notes if "未导出" in n], notes
    text = json.dumps(doc, ensure_ascii=False)
    out = parse_openapi3(text)
    assert out.errors == [], out.errors
    assert len(out.items) == 1
    return out.items[0].request, notes


def _doc_of(request: dict[str, Any], path: str = "/order/list") -> tuple[dict[str, Any], list[str]]:
    return build_openapi_doc([("一条", "GET", path, request)])


def _foreign(schemes: dict[str, Any], security: list[Any]) -> Any:
    doc = {"openapi": "3.0.1", "servers": [{"url": BASE}],
           "paths": {"/order/list": {"get": {
               "summary": "外来", "responses": {"200": {"description": "ok"}},
               "security": security}}},
           "components": {"securitySchemes": schemes}}
    return parse_openapi3(json.dumps(doc, ensure_ascii=False))


# ————————————————— 1. 档位往返存活 —————————————————

def test_basic_type_survives_roundtrip() -> None:
    src = _req("GET", BASE + "/order/list",
               auth={"type": "basic", "config": {"username": SECRET_USER, "password": SECRET_PASS}})
    got, _ = _roundtrip(src)
    # 档位回来了；凭据是**故意**没回来的（见第 2 组），config 空 ⇒ 执行层点名拒绝而不是按 none 发
    assert got["auth"]["type"] == "basic"
    assert got["auth"].get("config", {}) == {}


def test_bearer_type_survives_roundtrip() -> None:
    src = _req("GET", BASE + "/order/list", auth={"type": "bearer", "config": {"token": SECRET_TOKEN}})
    got, _ = _roundtrip(src)
    assert got["auth"]["type"] == "bearer"
    assert got["auth"].get("config", {}) == {}


def test_missing_credentials_are_reported_not_silent() -> None:
    """少了的那半必须说出来：notes 里要点明"这份导出没带凭据"，不能默默变成 No Auth。"""
    src = _req("GET", BASE + "/order/list", auth={"type": "bearer", "config": {"token": SECRET_TOKEN}})
    _, notes = _doc_of(src)
    assert any("凭据" in n or "口令" in n or "令牌" in n for n in notes), notes


# ————————————————— 2. 凭据一个字都不进文件 —————————————————

def test_credentials_never_enter_the_file() -> None:
    """导出物是拿去分享的：口令/令牌在文件任何位置都不得出现（不是"藏在某个键里"）。"""
    src = _req("GET", BASE + "/order/list", auth={"type": "basic",
               "config": {"username": SECRET_USER, "password": SECRET_PASS}})
    doc, _ = _doc_of(src)
    text = json.dumps(doc, ensure_ascii=False)
    for secret in (SECRET_USER, SECRET_PASS):
        assert secret not in text, secret
    # 顺带把 bearer 的令牌位也钉住：换个类型再搜一次，防止只在 basic 一支上做了剔除
    doc2, _ = _doc_of(_req("GET", BASE + "/x", auth={"type": "bearer",
                                                     "config": {"token": SECRET_TOKEN}}))
    assert SECRET_TOKEN not in json.dumps(doc2, ensure_ascii=False)


# ————————————————— 3. 没填过的形状不许漂 —————————————————

def test_none_auth_is_not_written_as_security() -> None:
    """auth=none 是"没认证"，OpenAPI 里对应"不写 security"；写 `security: []` 是多余形状。"""
    doc, notes = _doc_of(_req("GET", BASE + "/order/list", auth={"type": "none"}))
    assert notes == [], notes
    op = doc["paths"]["/order/list"]["get"]
    assert "security" not in op
    assert "securitySchemes" not in doc["components"]


def test_absent_auth_leaves_doc_shape_unchanged() -> None:
    """压根没填 auth 的接口：导出文件与 D495 之前逐字相同（新键一个都不许出现）。"""
    src = _req("GET", BASE + "/order/list", params=[["trace", "on"]])
    doc, notes = _doc_of(src)
    assert notes == [], notes
    op = doc["paths"]["/order/list"]["get"]
    assert "security" not in op, sorted(op)
    assert doc["components"] == {"schemas": {}}, doc["components"]
    got = parse_openapi3(json.dumps(doc, ensure_ascii=False)).items[0].request
    assert "auth" not in got, got


# ————————————————— 4. 外来文档：认档位，不造没有的类型 —————————————————

def test_foreign_http_scheme_maps_to_type_only() -> None:
    """外来 http/bearer 只认成档位（无凭据可用 ⇒ config 空，执行层会点名要令牌）。"""
    out = _foreign({"tok": {"type": "http", "scheme": "bearer"}}, [{"tok": []}])
    assert out.errors == [], out.errors
    assert out.items[0].request["auth"] == {"type": "bearer", "config": {}}


def test_unsupported_foreign_scheme_does_not_invent_auth() -> None:
    """apiKey/oauth2 请求级 schema 收不下（Literal 只有 none/basic/bearer）⇒ 不凭空长 auth 键。"""
    for name, scheme in (("apiKey", {"type": "apiKey", "in": "header", "name": "X-Key"}),
                         ("oauth2", {"type": "oauth2", "flows": {"implicit": {
                             "authorizationUrl": "https://x.example/auth", "scopes": {}}}})):
        out = _foreign({name: scheme}, [{name: []}])
        assert out.errors == [], (name, out.errors)
        assert "auth" not in out.items[0].request, (name, out.items[0].request)


# ————————————————— 5. 坏 security 丢掉而不是炸整份文档 —————————————————

def test_malformed_security_is_dropped_not_fatal() -> None:
    """security 写成标量 / 非数组 scope / 引用不存在的方案：丢掉这一项，别判整份文档死刑。"""
    for bad in ("不是数组", [{"tok": "不是数组"}], [{"没这个方案": []}]):
        out = _foreign({"tok": {"type": "http", "scheme": "bearer"}}, bad)
        assert out.errors == [], (bad, out.errors)
        assert "auth" not in out.items[0].request, (bad, out.items[0].request)


def test_security_scheme_object_shape_stays_spec_native() -> None:
    """外部工具要的是规范形状：securitySchemes 用 http+scheme，不是我们的私有扩展。"""
    doc, _ = _doc_of(_req("GET", BASE + "/order/list",
                          auth={"type": "basic", "config": {"username": SECRET_USER,
                                                            "password": SECRET_PASS}}))
    op = doc["paths"]["/order/list"]["get"]
    assert op["security"] == [{"tp-basic": []}]
    assert doc["components"]["securitySchemes"] == {"tp-basic": {"type": "http", "scheme": "basic"}}
