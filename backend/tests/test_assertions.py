from app.shared.assertions import ResponseView, evaluate

R = ResponseView(status=200, headers={"content-type": "application/json", "x-trace": "t1"},
                 body_text="""{"code": 0, "data": {"token": "tk"}}""", elapsed_ms=120)


def _res(a):
    return evaluate(a, R)[0]


def test_all_types():
    assert _res([{"type": "status_code", "expected": 200}])["passed"]
    assert not _res([{"type": "status_code", "expected": 500}])["passed"]
    assert _res([{"type": "json_path_equals", "path": "$.data.token", "expected": "tk"}])["passed"]
    assert _res([{"type": "json_path_equals", "path": "$.code", "expected": "0"}])["passed"]  # 数字归一
    f = _res([{"type": "json_path_equals", "path": "$.nope", "expected": 1}])
    assert not f["passed"] and "路径不存在" in f["error"]
    assert _res([{"type": "body_contains", "expected": "token"}])["passed"]
    assert _res([{"type": "header_exists", "expected": "X-Trace"}])["passed"]
    assert _res([{"type": "response_time_lt", "expected": 1000}])["passed"]
    assert not _res([{"type": "response_time_lt", "timeout_ms": 50}])["passed"]  # 兼容 timeout_ms
    # 1B 起 script 断言真求值（§8.5）；旧的「恒失败并注明 1B 开放」已失效，
    # 留在那里就是一行自相矛盾的绿，故一并改写。
    ok = _res([{"type": "script", "code": "assert True"}])
    assert ok["passed"] is True
    bad = _res([{"type": "script", "code": "assert 1 == 2"}])
    assert not bad["passed"] and "AssertionError" in bad["error"]
    no = _res([{"type": "script"}])
    assert not no["passed"] and "code" in no["error"]
    u = _res([{"type": "weird"}])
    assert not u["passed"] and "未知断言类型" in u["error"]


def test_empty_assertions():
    assert evaluate([], R) == []


def test_result_echoes_path():
    """多条 jsonpath 断言同时跑时，结果卡要能看出是哪条：path 必须回显。"""
    rows = evaluate([
        {"type": "json_path_equals", "path": "$.data.token", "expected": "tk"},
        {"type": "json_path_equals", "path": "$.code", "expected": 1},
    ], R)
    assert [r["path"] for r in rows] == ["$.data.token", "$.code"]
    assert rows[0]["passed"] and not rows[1]["passed"]
    # 非 jsonpath 类型不硬塞 path 键，前端才不会以为有路径可显示
    assert "path" not in _res([{"type": "status_code", "expected": 200}])
