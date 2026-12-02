"""D357：Mock 按入站请求头/参数组合匹配（TCP mock 不做）。

`MockRule.headers`/`body` 是**响应**内容；本刀补的是**入站请求**维度——`match_req`
（{"headers":{..},"params":{..}}，留空即纯方法+路径匹配，今天的行为零回填）。

三层判据：
1. 纯函数 `match_rule` 的请求维度命中/落空/大小写/缺 ctx（无 DB）；
2. DB 往返：建带 match_req 的规则 → 公开路由按入站头分流 → 试匹配端点带回 req_headers；
3. 派发腿：`serve_mock` 真的把入站请求喂进 `match_rule`（能力存在 ⇒ 能力被派发）。

请求体与 TCP mock 明确不做（审计 §783 裁定：body 无稳定标量比较语义、TCP 属基础设施）。
"""
from __future__ import annotations

import ast
from datetime import datetime
from pathlib import Path

from app.modules.mock.models import MockRule
from app.modules.mock.services import match_rule

_BASE = "/api/v1"
_T0 = datetime(2026, 1, 1)


def _rule(id: str, path: str, *, match_req=None, method: str = "GET",
          match_type: str = "exact", priority: int = 0, created: datetime = _T0) -> MockRule:
    return MockRule(id=id, project_id="p", service_id="s", name=id, method=method,
                    path=path, match_type=match_type, status_code=200, match_req=match_req,
                    priority=priority, enabled=True, created_at=created)


# ══════════ 1. 纯函数：请求维度命中/落空 ══════════
def test_plain_rule_ignores_req_ctx():
    """无 match_req 的规则：无论给不给入站请求都命中——今天的行为逐字不变。"""
    r = _rule("a", "/x")
    assert match_rule([r], "GET", "/x", None) is r
    assert match_rule([r], "GET", "/x", {"headers": {}, "params": {}}) is r
    assert match_rule([r], "GET", "/x",
                      {"headers": {"X-A": "1"}, "params": {"q": "2"}}) is r


def test_req_header_must_match():
    r = _rule("h", "/x", match_req={"headers": {"X-Api-Key": "k1"}})
    assert match_rule([r], "GET", "/x", None) is None           # 声明了条件却没入站请求
    assert match_rule([r], "GET", "/x",
                      {"headers": {"X-Api-Key": "k1"}, "params": {}}) is r
    assert match_rule([r], "GET", "/x",
                      {"headers": {"X-Api-Key": "k2"}, "params": {}}) is None


def test_header_name_is_case_insensitive():
    r = _rule("h", "/x", match_req={"headers": {"X-Api-Key": "k1"}})
    assert match_rule([r], "GET", "/x",
                      {"headers": {"x-api-key": "k1"}, "params": {}}) is r


def test_req_param_must_match():
    r = _rule("p", "/x", match_req={"params": {"tenant": "acme"}})
    assert match_rule([r], "GET", "/x", {"headers": {}, "params": {"tenant": "acme"}}) is r
    assert match_rule([r], "GET", "/x", {"headers": {}, "params": {}}) is None
    # 参数值精确：多出来的另一个参数不挡（只校验声明的键）
    assert match_rule([r], "GET", "/x",
                      {"headers": {}, "params": {"tenant": "acme", "extra": "z"}}) is r


def test_specific_wins_on_tie_and_falls_back_without_ctx():
    """同级优先下带条件者更具体；但入站请求没带条件时，纯路径规则兜底（不是全落空）。"""
    plain = _rule("plain", "/x", created=_T0)
    cond = _rule("cond", "/x", match_req={"headers": {"X": "1"}}, created=_T0)
    rules = [plain, cond]
    # 都满足（plain 无要求 + cond 的 X 也带了）⇒ 同级下 cond（更具体）胜
    assert match_rule(rules, "GET", "/x",
                     {"headers": {"X": "1"}, "params": {}}).id == "cond"
    # 没带 X ⇒ cond 落空，plain 兜底
    assert match_rule(rules, "GET", "/x", {"headers": {}, "params": {}}).id == "plain"
    # 完全没给入站请求 ⇒ cond 落空，plain 兜底
    assert match_rule(rules, "GET", "/x", None).id == "plain"


# ══════════ 2. 派发腿：serve_mock 真的把入站请求喂进 match_rule ══════════
def test_serve_mock_feeds_incoming_request_into_match_rule():
    """能力被派发（第 12 道差集）：路由侧必须把 request.headers/query_params 组成 req_ctx
    传给 match_rule——只加参数不接线＝写了没人读。"""
    routes = Path(__file__).resolve().parents[1] / "app" / "modules" / "mock" / "routes.py"
    tree = ast.parse(routes.read_text(encoding="utf-8"))
    calls = [n for n in ast.walk(tree) if isinstance(n, ast.Call)
             and isinstance(n.func, ast.Name) and n.func.id == "match_rule"]
    assert len(calls) == 1, "routes.py 里 match_rule 应恰好一处调用"
    # 那处调用必须传了第 4 个位置参（req_ctx）——传了但只 3 个参数＝没接上
    assert len(calls[0].args) >= 4, "serve_mock 未把入站请求喂进 match_rule"
    src = routes.read_text(encoding="utf-8")
    assert "request.query_params" in src and "request.headers" in src


# ══════════ 3. DB 往返：公开路由按入站头/参数分流 ══════════
async def test_mock_req_match_roundtrip(client, make_user):
    _, h = await make_user("d357a", admin=True)
    pid = (await client.post(_BASE + "/projects", json={"name": "D357 Mock"},
                             headers=h)).json()["id"]
    s = await client.post(_BASE + "/mock-services",
                          json={"project_id": pid, "name": "Svc"}, headers=h)
    assert s.status_code == 201, s.text
    s = s.json()

    # 无条件兜底规则
    base = await client.post(_BASE + "/mock-rules", json={
        "project_id": pid, "service_id": s["id"], "name": "兜底", "method": "GET",
        "path": "/x", "match_type": "exact", "body": "base"}, headers=h)
    assert base.status_code == 201, base.text

    # 带入站头条件的规则：只有带 X-Region=cn 的请求才命中
    cond = await client.post(_BASE + "/mock-rules", json={
        "project_id": pid, "service_id": s["id"], "name": "条件", "method": "GET",
        "path": "/x", "match_type": "exact", "body": "cond",
        "match_req": {"headers": {"X-Region": "cn"}}}, headers=h)
    assert cond.status_code == 201, cond.text
    assert cond.json()["match_req"] == {"headers": {"X-Region": "cn"}}

    url = "/mock/" + s["id"] + "/x"
    # 带条件头 ⇒ 命中条件规则
    assert (await client.get(url, headers={"X-Region": "cn"})).text == "cond"
    # 不带 ⇒ 落到兜底
    assert (await client.get(url)).text == "base"
    # 值不对 ⇒ 不命中条件规则，落到兜底
    assert (await client.get(url, headers={"X-Region": "us"})).text == "base"

    # 试匹配端点：带回 req_headers 才命中条件规则
    t = await client.post(_BASE + "/mock-rules/test", json={
        "project_id": pid, "service_id": s["id"], "method": "GET", "path": "/x",
        "req_headers": {"X-Region": "cn"}}, headers=h)
    assert t.status_code == 200 and t.json()["matched"] is True
    assert t.json()["rule"]["name"] == "条件"
    t2 = await client.post(_BASE + "/mock-rules/test", json={
        "project_id": pid, "service_id": s["id"], "method": "GET", "path": "/x"},
        headers=h)
    assert t2.json()["rule"]["name"] == "兜底"


async def test_mock_req_match_by_param(client, make_user):
    _, h = await make_user("d357b", admin=True)
    pid = (await client.post(_BASE + "/projects", json={"name": "D357 Mock2"},
                             headers=h)).json()["id"]
    s = (await client.post(_BASE + "/mock-services",
                           json={"project_id": pid, "name": "Svc"}, headers=h)).json()
    await client.post(_BASE + "/mock-rules", json={
        "project_id": pid, "service_id": s["id"], "name": "参数规则", "method": "GET",
        "path": "/q", "match_type": "exact", "body": "hit",
        "match_req": {"params": {"kind": "vip"}}}, headers=h)

    assert (await client.get("/mock/" + s["id"] + "/q", params={"kind": "vip"})).text == "hit"
    assert (await client.get("/mock/" + s["id"] + "/q")).status_code == 404  # 无参数规则兜底
