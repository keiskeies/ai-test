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
    s = _res([{"type": "script", "code": "assert True"}])
    assert not s["passed"] and "1B" in s["error"]
    u = _res([{"type": "weird"}])
    assert not u["passed"] and "未知断言类型" in u["error"]


def test_empty_assertions():
    assert evaluate([], R) == []