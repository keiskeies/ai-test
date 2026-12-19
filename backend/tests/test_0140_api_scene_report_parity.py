"""0140 接口/场景/报告对齐：纯函数口径单测（不碰库）。

覆盖两块不依赖 DB 的核心逻辑：
1) scenario/snapshot.py：快照构建（深拷贝隔离）、解析校验（缺核心字段/形状非法报错、
   可选字段回落默认）、引用步骤 key 去重递增；
2) execution/report_services.py::_step_summary_fields：从 run_step_result.detail 现算
   导出字段（请求摘要/大小、响应状态/大小、断言计数）——缺 detail/非 HTTP 元数据/形状
   不全逐字段留 None，不补默认值。
"""
from __future__ import annotations

import json
from types import SimpleNamespace

import pytest

from app.modules.execution.report_services import (
    ReportStepSummary,
    _SUMMARY_MAX,
    _step_summary_fields,
)
from app.modules.scenario.snapshot import (
    SNAPSHOT_ASSET_TYPE,
    SNAPSHOT_SCHEMA,
    build_scenario_snapshot,
    next_ref_step_key,
    parse_snapshot,
)


def _scn(**over):
    base = dict(
        name="下单主流程",
        description="描述",
        priority="P1",
        module_id="m1",
        tags="smoke, core",
        step_graph={"version": 1, "nodes": [{"key": "s1", "kind": "http", "config": {"url": "/x"}}]},
        variables={"base": "http://x", "token": "t"},
        var_types={"base": "string"},
        tree_dataset={"rows": [{"a": 1}]},
        fail_fast=False,
        max_runtime_ms=5000,
        common_assertions=[{"type": "status", "value": 200}],
        env_id="e1",
        headers={"X-Trace": "1"},
        share_cookie=True,
        env_group_id="g1",
        version_id="v1",
        project_public=False,
    )
    base.update(over)
    return SimpleNamespace(**base)


class TestScenarioSnapshot:
    def test_snapshot_constants_and_asset_type(self):
        assert SNAPSHOT_SCHEMA == 1
        assert SNAPSHOT_ASSET_TYPE == "api_scenario"

    def test_build_roundtrip(self):
        s = _scn()
        snap = build_scenario_snapshot(s)
        assert snap["schema"] == SNAPSHOT_SCHEMA
        assert snap["name"] == "下单主流程"
        # tags 逗号串 → 去空白保序列表
        assert snap["tags"] == ["smoke", "core"]
        values, err = parse_snapshot(snap)
        assert err is None and values is not None
        assert values["name"] == "下单主流程"
        assert values["priority"] == "P1"
        assert values["step_graph"] == snap["step_graph"]
        assert values["variables"] == {"base": "http://x", "token": "t"}
        assert values["var_types"] == {"base": "string"}
        assert values["tree_dataset"] == {"rows": [{"a": 1}]}
        assert values["fail_fast"] is False
        assert values["max_runtime_ms"] == 5000
        assert values["common_assertions"] == [{"type": "status", "value": 200}]
        assert values["env_id"] == "e1"
        assert values["headers"] == {"X-Trace": "1"}
        assert values["share_cookie"] is True
        assert values["env_group_id"] == "g1"
        assert values["version_id"] == "v1"
        assert values["project_public"] is False

    def test_build_deepcopies_nested_json(self):
        s = _scn()
        snap = build_scenario_snapshot(s)
        s.step_graph["nodes"][0]["config"]["url"] = "/mutated"
        s.common_assertions[0]["value"] = 500
        s.tree_dataset["rows"][0]["a"] = 999
        assert snap["step_graph"]["nodes"][0]["config"]["url"] == "/x"
        assert snap["common_assertions"][0]["value"] == 200
        assert snap["tree_dataset"]["rows"][0]["a"] == 1

    def test_build_handles_missing_or_wrong_types(self):
        s = _scn(step_graph=None, tags=None, variables=None, headers=None,
                 common_assertions=None, tree_dataset="bad", priority=None)
        snap = build_scenario_snapshot(s)
        assert snap["step_graph"] == {"version": 1, "nodes": []}
        assert snap["tags"] == []
        assert snap["variables"] == {}
        assert snap["headers"] == {}
        assert snap["common_assertions"] == []
        assert snap["tree_dataset"] is None
        assert snap["priority"] == "P2"
        values, err = parse_snapshot(snap)
        assert err is None and values is not None
        assert values["priority"] == "P2"

    @pytest.mark.parametrize("bad,needle", [
        (None, "不是对象"),
        ("x", "不是对象"),
        ({}, "场景名称"),
        ({"name": "  ", "step_graph": {"nodes": []}}, "场景名称"),
        ({"name": "a"}, "步骤图"),
        ({"name": "a", "step_graph": "x"}, "步骤图"),
        ({"name": "a", "step_graph": {"nodes": "x"}}, "步骤图"),
        ({"name": "a", "step_graph": {"nodes": []}, "variables": []}, "变量层"),
        ({"name": "a", "step_graph": {"nodes": []}, "var_types": []}, "参数类型层"),
        ({"name": "a", "step_graph": {"nodes": []}, "headers": {"k": 1}}, "请求头"),
    ])
    def test_parse_rejects_unreplayable(self, bad, needle):
        values, err = parse_snapshot(bad)
        assert values is None
        assert err is not None and needle in err

    def test_parse_optional_defaults(self):
        values, err = parse_snapshot({"name": "  场景  ", "step_graph": {"nodes": []}})
        assert err is None and values is not None
        assert values["name"] == "场景"
        assert values["priority"] == "P2"
        assert values["tags"] == []
        assert values["variables"] == {}
        assert values["var_types"] == {}
        assert values["headers"] == {}
        assert values["tree_dataset"] is None
        assert values["fail_fast"] is True
        assert values["share_cookie"] is False
        assert values["project_public"] is True
        assert values["max_runtime_ms"] is None
        assert values["common_assertions"] == []

    def test_parse_rejects_bool_max_runtime_and_coerces_values(self):
        values, err = parse_snapshot({
            "name": "a", "step_graph": {"nodes": []}, "max_runtime_ms": True,
            "variables": {"a": 1, "b": True},
            "description": 123, "env_id": 5, "module_id": 7,
            "tags": ["x", 2],
        })
        assert err is None and values is not None
        assert values["max_runtime_ms"] is None
        assert values["variables"] == {"a": "1", "b": "True"}
        assert values["description"] is None
        assert values["env_id"] is None
        assert values["module_id"] is None
        assert values["tags"] == ["x", "2"]

    def test_parse_returns_copy_of_graph(self):
        snap = {"name": "a", "step_graph": {"nodes": []}}
        values, err = parse_snapshot(snap)
        assert err is None and values is not None
        snap["step_graph"]["nodes"].append({"key": "new"})
        assert values["step_graph"]["nodes"] == []

    def test_next_ref_step_key_increments_without_collision(self):
        assert next_ref_step_key(set()) == "ref_1"
        assert next_ref_step_key({"ref_1"}) == "ref_2"
        assert next_ref_step_key({"ref_1", "ref_2", "ref_4"}) == "ref_3"
        assert next_ref_step_key({"x1"}, prefix="x") == "x2"
        existing = {"ref_1"}
        next_ref_step_key(existing)
        assert existing == {"ref_1"}


def _detail(**over):
    base = {
        "request": {
            "method": "GET",
            "url": "http://example.test/orders?page=1",
            "headers": {"X-A": "1"},
            "body": None,
        },
        "response": {"status": 200, "body_size": 12, "headers": {}},
        "assertions": [
            {"name": "status", "passed": True},
            {"name": "json", "passed": False},
            {"name": "note-only"},
        ],
        "logs": ["ok"],
    }
    base.update(over)
    return base


class TestStepSummaryFields:
    def test_missing_detail_all_none(self):
        for bad in (None, "x", [], {}):
            out = _step_summary_fields(bad)
            assert out == {
                "request_method": None, "request_url": None, "request_summary": None,
                "request_size": None, "response_status": None, "response_size": None,
                "assertions_total": None, "assertions_passed": None,
            }

    def test_full_detail(self):
        d = _detail()
        out = _step_summary_fields(d)
        assert out["request_method"] == "GET"
        assert out["request_url"] == "http://example.test/orders?page=1"
        assert out["request_summary"] == "GET http://example.test/orders?page=1"
        # 与 api_test 既有公式同一把尺：UTF-8 JSON 字节数
        expected_size = len(json.dumps(d["request"], ensure_ascii=False, default=str).encode("utf-8"))
        assert out["request_size"] == expected_size
        assert out["response_status"] == 200
        assert out["response_size"] == 12
        # 只统计带 passed 键的求值行：两条参与统计，一条通过
        assert out["assertions_total"] == 2
        assert out["assertions_passed"] == 1

    def test_summary_fallbacks(self):
        assert _step_summary_fields({"request": {"method": "POST"}})["request_summary"] == "POST"
        assert _step_summary_fields({"request": {"url": "/a"}})["request_summary"] == "/a"
        out = _step_summary_fields({"request": {"method": 1, "url": None}})
        assert out["request_summary"] is None
        assert out["request_method"] is None

    def test_long_summary_truncated(self):
        url = "/" + "a" * (_SUMMARY_MAX + 50)
        out = _step_summary_fields({"request": {"method": "GET", "url": url}})
        s = out["request_summary"]
        assert s is not None
        assert len(s) == _SUMMARY_MAX + 1
        assert s.endswith("…")

    def test_non_http_request_placeholder_has_no_size(self):
        out = _step_summary_fields({"request": {"case_id": "c1", "commands": 2}})
        assert out["request_size"] is None
        assert out["request_summary"] is None

    def test_response_status_fallback_and_reject_bool(self):
        assert _step_summary_fields({"response": {"status_code": 404}})["response_status"] == 404
        out = _step_summary_fields({"response": {"status": True, "status_code": 201}})
        assert out["response_status"] == 201
        out = _step_summary_fields({"response": {"status": "200"}})
        assert out["response_status"] is None
        out = _step_summary_fields({"response": {"body_size": -1}})
        assert out["response_size"] is None
        out = _step_summary_fields({"response": {"body_size": True}})
        assert out["response_size"] is None
        out = _step_summary_fields({"response": {"body_size": 0}})
        assert out["response_size"] == 0

    def test_assertions_shapes(self):
        out = _step_summary_fields({"assertions": []})
        assert out["assertions_total"] == 0
        assert out["assertions_passed"] == 0
        out = _step_summary_fields({"assertions": {"passed": True}})
        assert out["assertions_total"] is None
        assert out["assertions_passed"] is None
        out = _step_summary_fields({"assertions": [None, "x", {"passed": True}, {"passed": False}]})
        assert out["assertions_total"] == 2
        assert out["assertions_passed"] == 1

    def test_fields_fit_report_step_summary_model(self):
        fields = _step_summary_fields(_detail())
        m = ReportStepSummary(step_key="s1", kind="http_direct", status="success", **fields)
        assert m.request_summary == "GET http://example.test/orders?page=1"
        assert m.response_status == 200
        assert m.response_size == 12
        assert m.assertions_total == 2
        assert m.assertions_passed == 1
        legacy = ReportStepSummary(step_key="s2", kind="http_direct", status="failed")
        assert legacy.request_summary is None
        assert legacy.assertions_total is None
