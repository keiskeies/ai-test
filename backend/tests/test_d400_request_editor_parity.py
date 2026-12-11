"""D400 请求编辑器的四档补齐：路径参数、xml 正文、双超时/重定向、响应契约（文档面）。

这张卡的核心风险不是「少个功能」，而是本仓反复登记的那一类洞的**反向**形状：
接口定义多存一个字段而没人消费（「填了、被丢掉、结果照报成功」），以及反过来——
把文档面的字段喂给执行器，让一次请求都没发出去的执行因为「响应说明里写了个像变量的东西」
判失败。四档各有各的门：

1. **`path_params` 参与 URL 构造，且发生在 `${var}` 渲染之后。** 表里没列的名字原样发出
   （`/x/{id}` 不填就发字面量），不做静默删除——静默删除会让「少填一个参数」看起来像成功。
2. **`body.type=xml` 真的发出 `Content-Type: application/xml`。** 这是 xml 与 text 的**唯一**
   差别；少了它，XML 接口等于发了个没人认的请求，而我们的报告照报 200。
3. **响应契约不进渲染、不进 sent_request。** `render_deep` 走整棵子树，示例正文里粘一段
   带 `${order_id}` 的样例 JSON 就会 MissingVar。摘在渲染**之前**（摘晚了等于没摘），
   写侧的 `${…}` 门同步收窄——门与渲染器范围不同步就是假失败。
4. **契约本身存得下。** pydantic 丢未声明键：只在前端加编辑器 = 用户填完点保存、内容静默消失。
"""
from __future__ import annotations

import copy
import json
import pathlib

import httpx
import pytest

from app.modules.api_test.protocol_schemas import normalize_request
from app.modules.api_test.schemas import RequestObject
from app.modules.execution import core

BASE = "http://svc"


def _transport(captured: list, payload: bytes = b'{"ok":1}',
               content_type: str = "application/json"):
    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        return httpx.Response(200, content=payload, headers={"content-type": content_type})

    return httpx.MockTransport(handler)


def _req(**kw) -> dict:
    req = {"method": "GET", "url": BASE + "/t"}
    req.update(kw)
    return req


# ── 1. REST 路径参数 ───────────────────────────────────────────────────────────
async def test_path_params_expanded_into_url_after_render():
    captured: list = []
    res = await core.run_api(
        _req(url=BASE + "/order/{id}", path_params=[["id", "${oid}", "1", "订单号"]]),
        variables={"oid": "1001"}, transport=_transport(captured))
    assert res.ok is True, res.error
    assert str(captured[0].url) == BASE + "/order/1001"
    # 报告侧的证据面同样是展开后的那条 URL（D368：sent_request 回答「实际发出去的是什么」）
    assert res.sent_request["url"] == BASE + "/order/1001"


async def test_unfilled_placeholder_is_sent_literally():
    """表里没列的名字原样发出——静默删掉 `{id}` 会让「少填一个参数」看起来像成功。"""
    captured: list = []
    res = await core.run_api(
        _req(url=BASE + "/order/{id}/x", path_params=[["other", "1"]]),
        transport=_transport(captured))
    assert res.ok is True, res.error
    assert "%7Bid%7D" in str(captured[0].url) or "{id}" in str(captured[0].url)


# ── 2. xml 的 Content-Type ────────────────────────────────────────────────────
async def test_xml_body_sends_application_xml():
    captured: list = []
    res = await core.run_api(
        _req(method="POST", body={"type": "xml", "content": "<a>1</a>"}),
        transport=_transport(captured, b"<ok/>", "application/xml"))
    assert res.ok is True, res.error
    assert captured[0].headers.get("content-type") == "application/xml"
    assert captured[0].content == b"<a>1</a>"


async def test_text_body_sends_no_content_type():
    """text 与 xml 的**唯一**差别就是这条头——两档都发同一条头的话，xml 这档没有存在价值。"""
    captured: list = []
    res = await core.run_api(
        _req(method="POST", body={"type": "text", "content": "raw"}),
        transport=_transport(captured, b"ok", "text/plain"))
    assert res.ok is True, res.error
    assert captured[0].headers.get("content-type") is None


# ── 3. 响应契约是文档面：不渲染、不进实发证据 ─────────────────────────────────
async def test_response_contract_is_not_rendered():
    """示例正文里的 `${undef}` 不许把执行炸成 error：执行核压根不读那一枝。

    反例形状（这一格唯一能钉住的东西）：`render_deep(request)` 整棵渲染 ⇒
    MissingVar 从 run_api 抛出 ⇒ 调用方记 error「缺少变量：${undef}」，而请求一次都没发。
    """
    captured: list = []
    req = _req(url=BASE + "/order/${oid}", path_params=[["id", "1"]])
    req["response"] = {"headers": [["Content-Type", "application/json"]], "examples": [
        {"status": 404, "body": json.dumps({"id": "${undef_var_in_doc}", "msg": "没有这单"}),
         "description": "订单不存在"}]}
    res = await core.run_api(copy.deepcopy(req), variables={"oid": "9"},
                             transport=_transport(captured))
    assert res.ok is True, "响应契约里的 ${} 把执行炸了：" + str(res.error)
    assert str(captured[0].url) == BASE + "/order/9"


async def test_response_contract_absent_from_sent_request():
    """实发证据里不许有 response：报告要回答「发出去的是什么」，响应契约不是发出去的东西。

    同 protocols._snapshot 摘 assertions 的口径——那份也不是「发出去的东西」。
    """
    captured: list = []
    req = _req(response={"headers": [["X", "y"]], "examples": []})
    res = await core.run_api(copy.deepcopy(req), transport=_transport(captured))
    assert res.ok is True, res.error
    assert "response" not in res.sent_request
    # 摘的是渲染后的那一份，入参模板不受影响（执行核不改入参是既有不变式）
    assert req["response"]["headers"] == [["X", "y"]]


# ── 4. 存得下 + 写侧门的范围与渲染器同步 ─────────────────────────────────────
def test_response_contract_round_trips_through_normalize():
    """pydantic 丢未声明键：这一格红了就是「前端填完点保存、内容静默消失」。"""
    raw = _req(response={"headers": [["Content-Type", "application/json"]], "examples": [
        {"status": 201, "headers": [["Location", "/order/1"]], "body": '{"id": 1}',
         "description": "创建成功"}]})
    out = normalize_request("http", raw)
    assert out["response"]["examples"][0] == {
        "status": 201, "headers": [["Location", "/order/1"]], "body": '{"id": 1}',
        "description": "创建成功"}


def test_doc_placeholder_allowed_but_request_placeholder_still_422():
    """`${…}` 门的范围与渲染器同步收窄：文档枝放行，**其余一律照旧拦**。

    两腿都要钉。只钉「放行」那条，等于允许有人把整棵树的门关掉来过了这一格。
    """
    ok = RequestObject.model_validate(_req(
        url=BASE + "/x", response={"examples": [{"status": 500, "body": '{"trace": "${id}"}'}]}))
    assert ok.response.examples[0].body == '{"trace": "${id}"}'
    with pytest.raises(Exception) as ei:
        RequestObject.model_validate(_req(url=BASE + "/x/${bad-name}"))
    assert "bad-name" in str(ei.value)


def test_xml_is_a_declared_body_type():
    """Literal 里没有 xml = 前端选了它存 422；有它但执行核不分支 = 存得下跑不对。"""
    assert RequestObject.model_validate(_req(body={"type": "xml", "content": "<a/>"})).body.type == "xml"
    src = pathlib.Path(core.__file__).read_text(encoding="utf-8")
    assert '"application/xml"' in src, "schemas 收了 xml 但执行核没发那条 Content-Type"


def test_form_data_is_a_declared_body_type():
    """D489：form-data 进 Literal 的那一半腿——另一半（真发得出 multipart）在执行核测试里。"""
    ok = RequestObject.model_validate(_req(body={"type": "form-data", "content": '[["a","1"]]'})
                                      ).body
    assert ok.type == "form-data" and ok.content == '[["a","1"]]'
    src = pathlib.Path(core.__file__).read_text(encoding="utf-8")
    assert 'kw["files"]' in src, "Literal 收了 form-data 但执行核没走 httpx files=（data= 永远是 urlencoded）"
    # 反向：perf 的词表**不该**跟着收（jmx 只表达得出 json/text/form，收了就是存得下、发不出的假档）
    import app.modules.performance.schemas as perf_schemas

    assert "form-data" not in str(perf_schemas.RequestBody.model_fields["type"].annotation)


# ── 5. 走真 HTTP 的存→读往返（normalize 对表 ≠ 存得回来）──────────────────────
# 上面那格只证明 `normalize_request` 不丢 response。库里那条、以及读回来给前端的那条，
# 中间还隔着出参模型与 service 的投影——「normalize 收了但出参不给」是另一条独立的丢法。
# 只有从 HTTP 入口进、从 HTTP 出口出，才把这一段一起量到。
async def test_response_contract_survives_http_create_and_patch(client, make_user):
    boss, hb = await make_user("d400owner")
    pid = (await client.post("/api/v1/projects", json={"name": "p-d400"}, headers=hb)).json()["id"]
    contract = {"headers": [["Content-Type", "application/json"]], "examples": [
        {"status": 404, "headers": [["X-Trace-Id", "abc"]],
         "body": '{"msg": "没有这单", "id": "${order_id}"}', "description": "订单不存在"}]}
    body = {"method": "GET", "url": "http://svc/order",
            "response": {"headers": [], "examples": []}}
    r = await client.post("/api/v1/api-definitions", json={
        "project_id": pid, "name": "d400 契约", "method": "GET", "path": "/order",
        "request": body}, headers=hb)
    assert r.status_code == 201, r.text
    did = r.json()["id"]

    patch = {**body, "response": contract}
    r = await client.patch("/api/v1/api-definitions/" + did, json={
        "project_id": pid, "definition_id": did, "version": r.json()["version"],
        "request": patch}, headers=hb)
    assert r.status_code == 200, r.text
    assert r.json()["request"].get("response") == contract, "PATCH 的出参没带回响应契约"

    # 再读一次：证明它是真进了库、又原样出来，不是 service 把入参对象顺手回显
    r = await client.get("/api/v1/api-definitions", params={"project_id": pid}, headers=hb)
    assert r.status_code == 200, r.text
    row = next(x for x in r.json()["items"] if x["id"] == did)
    assert row["request"].get("response") == contract, "响应契约存进去了但读回来没有"


async def test_absent_contract_comes_back_empty_not_phantom(client, make_user):
    """一个示例都没写 → 读回来是空契约，不许凭空冒出一条 200 示例。

    `response` 与同级的 `auth`/`body` 一样是「中性缺省恒存在」（`AuthConfig()` /
    `RequestBody(type="none")`），所以这里钉的不是键在不在，而是缺省**内容**是空的：
    前端 count 直接读 `response.examples.length`，缺省里塞一条就是「我没写，它显示(1)」。
    """
    boss, hb = await make_user("d400empty")
    pid = (await client.post("/api/v1/projects", json={"name": "p-d400e"}, headers=hb)).json()["id"]
    r = await client.post("/api/v1/api-definitions", json={
        "project_id": pid, "name": "d400 无契约", "method": "GET", "path": "/order",
        "request": {"method": "GET", "url": "http://svc/order"}}, headers=hb)
    assert r.status_code == 201, r.text
    assert r.json()["request"].get("response") == {"headers": [], "examples": []}
