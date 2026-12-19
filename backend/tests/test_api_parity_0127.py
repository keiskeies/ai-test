"""0127 接口测试 P0 对位：Mock 渲染纯函数 + 新 schema 约束（无 DB、无网络）。"""
import base64
import json
import pytest

from app.modules.mock import render
from app.modules.mock import schemas as mock_schemas
from app.modules.api_test import schemas as api_schemas


def test_match_path_template_captures_rest():
    assert render.match_path_template("/users/{id}/orders/{oid}", "/users/7/orders/99") == {
        "id": "7", "oid": "99",
    }
    assert render.match_path_template("/users/{id}", "/users/7/extra") is None
    assert render.match_path_template("/static", "/static") is None
    assert render.match_path_template("/a/{x}/c", "/a/b/d") is None


def test_conditions_multi_location_and_ranges():
    ctx = {
        "headers": {"X-Env": "PROD", "X-Long": "abcdef"},
        "params": {"page": "2"},
        "rest": {"id": "42"},
        "body": '{"user":{"name":"alice","vip":true},"n":3}',
        "body_json": {"user": {"name": "alice", "vip": True}, "n": 3},
    }
    def hit(**c):
        return render.condition_hit(c, ctx)
    assert hit(location="header", key="x-env", match_range="eq", value="PROD")
    assert hit(location="header", key="X-Env", match_range="not_eq", value="DEV")
    assert hit(location="header", key="X-Long", match_range="contain", value="bcd")
    assert hit(location="header", key="X-Long", match_range="regular", value="^abc")
    assert hit(location="header", key="X-Long", match_range="length_eq", value="6")
    assert hit(location="header", key="X-Long", match_range="length_gt", value="5")
    assert hit(location="header", key="X-Long", match_range="length_lt", value="7")
    assert hit(location="header", key="X-Long", match_range="length_not_eq", value="3")
    assert hit(location="query", key="page", match_range="eq", value="2")
    assert hit(location="rest", key="id", match_range="eq", value="42")
    assert hit(location="body", key="n", type="json", match_range="eq", value="3")
    assert hit(location="body", key="user.name", type="json", match_range="eq", value="alice")
    assert hit(location="body", key="user.vip", type="json", match_range="eq", value="true")
    assert not hit(location="header", key="Missing", match_range="eq", value="x")
    assert not hit(location="header", key="X-Env", match_range="unknown", value="PROD")
    assert render.condition_hit({"location": "header", "key": "X-Env", "value": "PROD"}, None) is False


def test_match_rules_all_any_and_empty():
    ctx = {"headers": {"A": "1"}, "params": {"b": "2"}}
    c1 = {"location": "header", "key": "A", "match_range": "eq", "value": "1"}
    c2 = {"location": "query", "key": "b", "match_range": "eq", "value": "9"}
    assert render.match_rules_ok([], True, ctx) is True
    assert render.match_rules_ok(None, True, None) is True
    assert render.match_rules_ok([c1, c2], True, ctx) is False
    assert render.match_rules_ok([c1, c2], False, ctx) is True
    assert render.match_rules_ok([c1], True, None) is False


def test_resolve_variables_and_render_variants():
    ctx = {
        "headers": {"X-Token": "tok"},
        "params": {"uid": "u9"},
        "rest": {"rid": "r1"},
        "body": '{"name":"bob"}',
    }
    variables = [
        {"name": "uid", "range_type": "eq", "value": "fallback"},
        {"name": "rid", "value": "none"},
        {"name": "fixed", "value": "F", "type": "json"},
        {"name": ""},
    ]
    out = render.resolve_variables(variables, ctx)
    assert out["uid"] == "fallback"  # query 存在但不在范围（eq fallback）→ 用配置值
    assert out["rid"] == "r1"        # 未给范围 → 取入站值
    assert out["fixed"] == "F"

    rule = {
        "status_code": 201,
        "body": '{"uid":"${uid}","fixed":"${fixed}"}',
        "headers": {"X-Out": "${uid}"},
        "body_type": "json", "rsp_encode": "utf-8",
        "variables": variables,
    }
    r = render.render_response(rule, ctx)
    assert r["status_code"] == 201
    assert r["media_type"] == "application/json"
    assert r["body"] == '{"uid":"fallback","fixed":"F"}'
    assert r["headers"]["X-Out"] == "fallback"
    assert r["notes"] == []

    # base64 编码
    r64 = render.render_response({**rule, "rsp_encode": "base64"}, ctx)
    assert base64.b64decode(r64["body"]).decode("utf-8") == '{"uid":"fallback","fixed":"F"}'

    # xml / from_api / json_schema
    rx = render.render_response({"body": "<a/>", "body_type": "xml"}, None)
    assert rx["media_type"] == "application/xml" and rx["body"] == "<a/>"
    rf = render.render_response({"body": "x", "body_type": "from_api"}, None, from_api_body='{"ok":1}')
    assert rf["body"] == '{"ok":1}'
    rs = render.render_response({
        "body_type": "json_schema",
        "body_schema": {
            "type": "object",
            "properties": {
                "id": {"type": "integer", "example": 7},
                "name": {"type": "string", "default": "n"},
                "tags": {"type": "array", "items": {"type": "string", "enum": ["a", "b"]}},
            },
        },
    }, None)
    got = json.loads(rs["body"])
    assert got == {"id": 7, "name": "n", "tags": ["a"]}
    assert rs["media_type"] == "application/json"

    # 不支持的 schema 要如实进 notes，不冒充成功
    notes = []
    render.render_body({"body_type": "json_schema", "body_schema": {"type": "weird"}}, {}, notes=notes)
    assert notes


def test_apply_script_mutates_response_and_records_console():
    response = {"status_code": 200, "headers": {"A": "1"}, "body": "hi"}
    logs = render.apply_script(
        "ctx.vars['response']['status'] = 202\n"
        "ctx.vars['response']['body'] = 'changed'\n"
        "print('script-log')\n",
        req_ctx={"method": "GET"},
        response=response,
    )
    assert response["status_code"] == 202
    assert response["body"] == "changed"
    assert any("script-log" in x for x in logs)

    # 脚本异常不污染响应，写 notes
    r2 = {"status_code": 200, "headers": {}, "body": "keep"}
    notes = []
    logs2 = render.apply_script("raise ValueError('boom')", req_ctx=None, response=r2, notes=notes)
    assert r2["body"] == "keep"
    assert notes and "后置脚本执行失败" in notes[0]
    assert isinstance(logs2, list)


def test_mock_schema_validations_and_case_schemas():
    c = mock_schemas.MockCondition(location="rest", key="id", match_range="regular", value="^\\d+$")
    assert c.location == "rest"
    with pytest.raises(Exception):
        mock_schemas.MockCondition(location="cookie", key="a")
    with pytest.raises(Exception):
        mock_schemas.MockCondition(location="query", key="a", match_range="regex")
    with pytest.raises(Exception):
        mock_schemas.RuleCreateIn(
            project_id="p", service_id="s", name="r", path="/x", match_req={}, match_rules=[{"location": "query", "key": "a"}],
            status_code=200, body="x", body_type="json_schema",
        )
    with pytest.raises(Exception):
        mock_schemas.RuleCreateIn(
            project_id="p", service_id="s", name="r", path="/x", match_req={}, body_type="from_api", status_code=200, body="x",
        )
    ok = mock_schemas.RuleCreateIn(
        project_id="p", service_id="s", name="r", path="/x", match_req={"rest": {"id": "1"}},
        match_rules=[{"location": "rest", "key": "id", "match_range": "eq", "value": "1"}],
        variables=[{"name": "v", "value": "1", "range_type": "eq", "type": "text"}],
        status_code=200, body="ok", body_type="json_schema",
        body_schema={"type": "object"}, rsp_encode="base64", match_all=False,
    )
    assert ok.body_type == "json_schema" and ok.match_all is False

    # 用例/版本/导入新字段默认值向后兼容
    case_in = api_schemas.CaseCreateIn(project_id="p", definition_id="d", name="c")
    assert case_in.case_status == "Prepare" and case_in.tags == [] and case_in.env_id is None
    upd = api_schemas.CaseUpdateIn(project_id="p", case_id="c")
    assert upd.env_set is False
    commit = api_schemas.ImportCommitIn(project_id="p", items=[{"name": "x", "method": "GET", "path": "/x", "request": {}}])
    assert commit.mode == "incrementalMerge" and commit.cover_module is False
    auth = api_schemas.UrlAuth(auth_type="bearer", token="t")
    assert auth.headers is None
    with pytest.raises(Exception):
        api_schemas.UrlAuth(auth_type="basic", username="u")
    assert api_schemas.ApiDefCopyByVersionIn(
        project_id="p", version_id="v", definition_ids=["d"]).copy_case is True
    bsync = api_schemas.ApiCaseBatchSyncIn(project_id="p", case_ids=["c"], target_version_id="v")
    assert bsync.target_version_id == "v"
