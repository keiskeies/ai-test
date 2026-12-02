"""门禁 ⑥（gen:api）的地基：OpenAPI 里 operationId 必须唯一。

为什么钉这条而不是钉「pnpm gen:api 跑通」：gen:api 要 MySQL/Redis 与自起 uvicorn，
它红的时候没人知道是数据库没起还是文档不合法。`openapi-typescript` 对重复 operationId
是直接 throw（不是告警），而 FastAPI 对 `api_route(methods=[GET,POST,…])` 只生成
**一条** operationId 却挂在该 handler 声明的每个 method 下——2026-11-28 实测：
mock 公开路由（`app/modules/mock/routes.py`，D201 落地）就是这么写的，于是
`web/src/api/schema.d.ts` 从 3ca9771 起再没重生成过一次（提交物停在 142d8a5）。
这条门是那种"坏了很久但没人发现"的形状：坏的时候没有红，只是产物悄悄变旧。

正对照（memory 第 26 条的规矩：没打过红的门只是对尺子的假设）：
`test_positive_control_checker_rejects_a_duplicated_operation_id` 现场造一份重复 id
喂给同一个判定函数。如果那个红没来，上面那条断言就是恒绿的空话。
"""
from __future__ import annotations

from collections import Counter
from typing import Any

_METHOD_KEYS = ("get", "post", "put", "patch", "delete", "head", "options", "trace")


def _duplicate_operation_ids(spec: dict[str, Any]) -> dict[str, list[str]]:
    """返回 {重复的 operationId: [该 id 覆盖的 METHOD path, …]}，无重复则为空。

    路径项下还混着 parameters/servers 等非 operation 键，只认 HTTP method 那几把。
    """
    seen: Counter[str] = Counter()
    where: dict[str, list[str]] = {}
    for path, item in (spec.get("paths") or {}).items():
        if not isinstance(item, dict):
            continue
        for method, op in item.items():
            if method not in _METHOD_KEYS or not isinstance(op, dict):
                continue
            oid = str(op.get("operationId") or "")
            if not oid:
                continue  # 缺 id 由 FastAPI 兜底生成，这里只管"撞名"
            seen[oid] += 1
            where.setdefault(oid, []).append(method.upper() + " " + path)
    return {oid: sites for oid, sites in where.items() if seen[oid] > 1}


def test_openapi_operation_ids_are_unique() -> None:
    """全库 500+ 条路由：一条 operationId 只能属于一个 (method, path)。"""
    from app.server import app

    dups = _duplicate_operation_ids(app.openapi())
    assert not dups, (
        "以下 operationId 被多条路由共用，openapi-typescript 会直接 abort（门禁 ⑥ 白屏）："
        + "; ".join(oid + " ← " + ", ".join(sites) for oid, sites in dups.items())
    )


def test_mock_public_route_registers_every_method_separately() -> None:
    """mock 那五条是本案现场：逐方法各一条，且 id 各不重名。

    只钉上面那条总数门不够——它会因为别处新增的唯一性破坏而红，却说不清是谁。
    这条直接点名 mock，红了能立刻读回 `mock/routes.py` 的注册方式。
    """
    from app.server import app

    ops = app.openapi()["paths"].get("/mock/{service_id}/{path}", {})
    got = {m: str(op.get("operationId") or "") for m, op in ops.items()
           if m in _METHOD_KEYS and isinstance(op, dict)}
    assert set(got) == {"get", "post", "put", "patch", "delete"}, got
    assert len(set(got.values())) == 5, got


def test_positive_control_checker_rejects_a_duplicated_operation_id() -> None:
    """正对照：判定函数必须真的能看见重复（否则上面两条是恒绿的尺子）。"""
    fake = {"paths": {"/x": {
        "get": {"operationId": "same_id"},
        "post": {"operationId": "same_id"},
        # 非 operation 键不许被算进来（parameters 没有 operationId）
        "parameters": [{"name": "q", "in": "query", "schema": {"type": "string"}}],
    }}}
    dups = _duplicate_operation_ids(fake)
    assert list(dups) == ["same_id"], dups
    assert sorted(dups["same_id"]) == ["GET /x", "POST /x"], dups
