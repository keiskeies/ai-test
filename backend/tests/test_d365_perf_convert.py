"""D365：接口/场景一键转压测（不搬断言，如实回显丢弃清单）。

审计 §7 A3/接口域「由接口/场景一键转压测」：性能域与 api_test 此前无来源关联 ⇒ 真缺口。
本刀补一条转出端点 `perf_case_convert`：把源请求能 1:1 落进 PerfCase 的那一面
（method/url/headers/body/timeout_ms）搬过来，搬不走的（params/auth/assertions/提取器/
数据集、场景图里被跳过的步骤）全部进 discarded 如实回显——不静默丢、不假装搬全。

红集各讲一件事：
① api_case 转出：请求面搬对、assertions/dataset 如实进丢弃清单（断言绝不静默搬）。
② scenario 转出：取首个 http_direct 步骤，多步如实报「其余不搬」。
③ 不可执行源（无 url）⇒ 409，不造出空 url 的压测用例。
④ 源不存在 ⇒ 404（经 resolve 的 not_found 折成 404）。
"""
from __future__ import annotations

from app.modules.api_test.models import ApiCase, ApiDefinition

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _api_case(client, h, pid: str, *, with_dataset: bool = False,
                    body: dict | None = None) -> dict:
    body = body or {"type": "json", "content": '{"u":"demo"}'}
    req = {"method": "POST", "url": "/login", "headers": [["X-Src", "def"]],
           "params": [["t", "1"]], "body": body,
           "auth": {"type": "basic", "config": {"user": "u", "pass": "p"}},
           "assertions": [{"type": "status_code", "expected": 200}], "timeout_ms": 8000}
    d = await client.post(_BASE + "/api-definitions", headers=h,
                          json={"project_id": pid, "name": "登录", "method": "POST",
                                "path": "/login", "request": req})
    assert d.status_code in (200, 201), d.text
    did = d.json()["id"]
    c = await client.post(_BASE + "/api-cases", headers=h,
                          json={"project_id": pid, "definition_id": did, "name": "正常登录"})
    assert c.status_code in (200, 201), c.text
    out = {"did": did, "cid": c.json()["id"]}
    if with_dataset:
        ds = await client.post(_BASE + "/datasets", headers=h,
                               json={"project_id": pid, "name": "数据", "columns": ["c"],
                                     "rows": [["1"]]})
        if ds.status_code in (200, 201):
            out["ds"] = ds.json()["id"]
    return out


async def _scenario(client, h, pid: str, *, nodes: list[dict]) -> str:
    r = await client.post(_BASE + "/scenarios", headers=h,
                          json={"project_id": pid, "name": "压测源场景",
                                "step_graph": {"version": 1, "nodes": nodes}})
    assert r.status_code in (200, 201), r.text
    return r.json()["id"]


def _hd(key: str, url: str) -> dict:
    return {"key": key, "kind": "http_direct",
            "config": {"method": "GET", "url": url, "params": [["p", "1"]]}}


async def test_convert_api_case_moves_request_not_assertions(client, session, make_user) -> None:
    boss, h = await make_user("d365a", admin=True)
    pid = await _proj(client, h, "D365接")
    k = await _api_case(client, h, pid)
    r = await client.post(_BASE + "/performance-cases/convert", headers=h,
                          json={"project_id": pid, "source_type": "api_case", "source_id": k["cid"]})
    assert r.status_code == 201, r.text
    b = r.json()
    pc = b["perf_case"]
    assert pc["method"] == "POST" and pc["url"] == "/login"
    assert pc["headers"] == [["X-Src", "def"]]
    assert pc["body"] == {"type": "json", "content": '{"u":"demo"}'}
    assert pc["timeout_ms"] == 8000
    # 丢弃清单如实回显：断言/认证/参数/提取器一个都不静默搬
    fields = {d["field"] for d in b["discarded"]}
    assert "assertions" in fields and "auth" in fields and "params" in fields
    assert b["source"] == {"kind": "api_case", "id": k["cid"], "name": "正常登录"}
    # 断言真的没搬进去（perf 断言词表与 api 不同，搬进去本身就是假）
    assert pc["assertions"] == []


async def test_convert_drops_body_type_perf_cannot_send(client, session, make_user) -> None:
    """D489：api 收了 form-data，perf 的词表没有它——转压测必须显式丢掉并说出来。

    这里钉的是「存得进来但读不出」那条假绿：`_perf_from_request` 的字典是直接塞进
    `PerfCase(body=...)` 的，绕过 pydantic，不拦就存进一个压测执行层发不出的档
    （`_build_request_kwargs` 当裸 content 发，没有 boundary）。
    """
    boss, h = await make_user("d365fd", admin=True)
    pid = await _proj(client, h, "D365表单")
    k = await _api_case(client, h, pid, body={
        "type": "form-data", "content": '[["note","a&b"]]'})
    r = await client.post(_BASE + "/performance-cases/convert", headers=h,
                          json={"project_id": pid, "source_type": "api_case", "source_id": k["cid"]})
    assert r.status_code == 201, r.text
    b = r.json()
    assert b["perf_case"]["body"] == {"type": "none", "content": None}
    hit = [d for d in b["discarded"] if d["field"] == "body"]
    assert len(hit) == 1 and "form-data" in hit[0]["reason"], b["discarded"]


async def test_convert_scenario_takes_first_request_and_reports_rest(client, session, make_user) -> None:
    boss, h = await make_user("d365s", admin=True)
    pid = await _proj(client, h, "D365场")
    sid = await _scenario(client, h, pid, nodes=[
        _hd("n1", "https://h/a"), _hd("n2", "https://h/b"),
    ])
    r = await client.post(_BASE + "/performance-cases/convert", headers=h,
                          json={"project_id": pid, "source_type": "scenario", "source_id": sid})
    assert r.status_code == 201, r.text
    b = r.json()
    assert b["perf_case"]["url"] == "https://h/a"  # 首个
    fields = [d["field"] for d in b["discarded"]]
    assert "steps" in fields and "params" in fields  # 余下步骤 + 参数都如实报
    assert b["source"]["kind"] == "scenario" and b["source"]["id"] == sid


async def test_convert_nonexecutable_source_is_409(client, session, make_user) -> None:
    boss, h = await make_user("d365x", admin=True)
    pid = await _proj(client, h, "D365不可行")
    # 写入口会拦「定义无 request + 用例未覆盖 url」（422），所以直接落 ORM 造出这条不可行源：
    # 草稿定义（request=None）+ 用例 request=None ⇒ merge_request 返 None ⇒ api_case_resolve
    # executable=False ⇒ 转出 409（不造出空 url 的压测用例）。
    d = ApiDefinition(project_id=pid, name="草稿接口", method="GET", path="/x", request=None)
    session.add(d)
    await session.flush()
    c = ApiCase(project_id=pid, definition_id=d.id, name="未覆盖url")
    session.add(c)
    await session.commit()
    r = await client.post(_BASE + "/performance-cases/convert", headers=h,
                          json={"project_id": pid, "source_type": "api_case", "source_id": c.id})
    assert r.status_code == 409, r.text


async def test_convert_missing_source_is_404(client, session, make_user) -> None:
    boss, h = await make_user("d365m", admin=True)
    pid = await _proj(client, h, "D365缺源")
    r = await client.post(_BASE + "/performance-cases/convert", headers=h,
                          json={"project_id": pid, "source_type": "api_case",
                                "source_id": "no-such-case"})
    assert r.status_code == 404, r.text


async def test_convert_permission_denied(client, session, make_user) -> None:
    boss, hb = await make_user("d365p", admin=True)
    ro, hr = await make_user("d365p2")
    pid = await _proj(client, hb, "D365权限")
    k = await _api_case(client, hb, pid)
    # 只读成员没有 performance:case:create
    r = await client.post(_BASE + "/performance-cases/convert", headers=hr,
                          json={"project_id": pid, "source_type": "api_case", "source_id": k["cid"]})
    assert r.status_code in (403, 404), r.text  # 未入项目成员 ⇒ 项目门先拦（404）或写位拦（403）
