"""路由探针子进程：只 import app.main、只调 create_app()，然后如实报告路由覆盖。

被 tests/test_registry.py::test_every_http_service_is_routed_by_real_app 用 subprocess
拉起来。为什么不就地跑：pytest 全量跑时，别的测试文件早就把各 services 模块 import 过了，
sys.modules 里一片齐全，「main.py 漏 import」这件事在进程内根本测不出来（T14 就是这么漏掉
artifact_download 的）。子进程是全新解释器，除了 app.main 谁都没 import，唯一真相。

sys.path 修正：`python tests/routing_probe.py` 会把 sys.path[0] 设成 tests/，app 包不在
里面；显式把 backend/ 插进去，好让这个文件从任何 cwd 都能跑。
"""
from __future__ import annotations

import asyncio
import importlib
import json
import logging
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from app import main as main_mod  # noqa: E402  （必须在 sys.path 修正之后）


def flatten_routes(cands: list) -> list:
    """按**真实匹配顺序**展平路由（fastapi 0.162 把 include_router 包成 _IncludedRouter）。

    直接用 `router.effective_candidates()`——那是 Router 自己匹配时读的那份列表，
    顺序即优先级；`_EffectiveRouteContext` 把 path/methods 透传出来，所以既不用
    `app.routes`（只看得见 16 条外壳），也不用我自己写一套"路径段谁更具体"的正则模型
    （写出来的模型只会验证我自己的假设，_match 还会改写 scope，抄不全是假绿）。
    """
    from fastapi.routing import _IncludedRouter

    out: list = []
    for cand in cands:
        if isinstance(cand, _IncludedRouter):
            out.extend(flatten_routes(cand.effective_candidates()))
            continue
        if getattr(cand, "path", None) is None:
            continue
        out.append(cand)
    return out


def _shadowed(routes: list) -> list[dict]:
    """静态路由被**更早**的同 method 参数路由命中 ⇒ 这个端点永远不可达。

    命中判定用 starlette 自己的 `matches(scope)`：分派用的就是那棵 path_regex，
    我再写一套"路径段谁更具体"的正则模型只会验证我自己的假设（`_match` 还会改写
    scope，抄不全是假绿）。`routes` 必须是 `flatten_routes` 的产物——那批 context 的
    path 与 path_regex 都已含 include 前缀，所以喂进去的 URL 也带前缀，两边同口径。
    """
    from starlette.routing import Match

    def scope_of(method: str, path: str) -> dict:
        return {"type": "http", "method": method, "path": path, "raw_path": path.encode(),
                "root_path": "", "headers": [], "query_string": b"", "scheme": "http"}

    hits: list[dict] = []
    for i, target in enumerate(routes):
        path = target.path
        if "{" in path:
            continue
        for earlier in routes[:i]:
            if "{" not in earlier.path:
                continue
            shared = sorted(set(earlier.methods or []) & set(target.methods or []))
            for method in shared:
                match, _child = earlier.matches(scope_of(method, path))
                if match == Match.FULL:
                    hits.append({"path": path, "method": method, "swallowed_by": earlier.path})
                    break
    return hits


def _selftest_shadow() -> dict:
    """植入正对照：一条「`{id}` 先注册、静态段后注册」的迷你路由，必须两种口径都认得出被吃。

    「扫描到 0 条遮蔽」在植入正对照打红之前，只是对我这两把尺子的信任，不是结论。
    - `structural`：上面的展平 + matches 判定确实会红；
    - `dispatch`：真的把请求喂进 ASGI，`scope["route"]`（路由层选定端点时自己写进去的）
      落到的就是那条 `{id}`——证的是真分派，不是我对分派的理解。
      迷你 app 没有任何依赖，所以连 DB 都不碰；探针里对真 app 的同类抽样也只会撞到
      get_db 的第一行 assert（依赖按签名顺序解析，db 在鉴权之前），不会跑进 handler。
    """
    from fastapi import APIRouter, FastAPI

    mini = APIRouter()

    @mini.get("/_probe/shadow/{zid}")
    async def _by_id(zid: str) -> dict:  # pragma: no cover - 只用于验证"被选中"
        return {"by": "id", "zid": zid}

    @mini.get("/_probe/shadow/list")
    async def _by_list() -> dict:  # pragma: no cover
        return {"by": "list"}

    mini_app = FastAPI()
    mini_app.include_router(mini, prefix="/api/v1")
    structural = bool(_shadowed(flatten_routes(mini_app.routes)))

    async def _dispatch() -> str | None:
        path = "/api/v1/_probe/shadow/list"
        scope = {"type": "http", "asgi": {"version": "3.0", "spec_version": "2.3"},
                 "http_version": "1.1", "method": "GET", "scheme": "http", "path": path,
                 "raw_path": path.encode(), "query_string": b"", "root_path": "",
                 "headers": [(b"host", b"t")], "client": ("t", 1), "server": ("t", 80),
                 "state": {}, "app": mini_app}

        async def receive() -> dict:
            return {"type": "http.request", "body": b"", "more_body": False}

        async def send(_msg: dict) -> None:
            return None

        await mini_app(scope, receive, send)
        return getattr(scope.get("route"), "path", None)

    landed = asyncio.run(_dispatch())
    # scope["route"] 挂的是 original_route，path **不带** include 前缀（fastapi 在
    # _handle_selected 里就挂本体），所以这里按后缀比而不是整串相等。
    return {"structural": structural, "dispatch": bool(landed) and landed.endswith("/_probe/shadow/{zid}"),
            "dispatch_landed_on": landed}


def _needs_db(route) -> bool:
    """这条路由的依赖图里有没有 `get_db`——即"探针进程里它一定死在依赖上"的判据。

    探针进程没 init_db，`app/core/db.py:get_db` 第一行 `assert _maker is not None` 就炸，
    handler 与鉴权一行都不会执行；而 `scope["route"]` 在选定端点时已经写好，异常照样判定。
    为什么不用「在不在 REGISTRY 里」当筛子（我第一版就是这么写的）：注册表只是路由来源之一，
    `defect/routes.py`、`functional/xmind_routes.py`、iam、agent 都是手写 `@router.get`，
    拿注册表 membership 当代理会静默漏掉这 10 条静态路由——正好是最需要盯的那批
    （`/defects/export-xlsx` 与 `/defects/{id}` 同段数）。真判据是依赖图，不是出身。
    """
    from app.core.db import get_db  # noqa: PLC0415

    def walk(dep) -> bool:
        return dep.call is get_db or any(walk(sub) for sub in dep.dependencies)

    return walk(route.dependant)


def _dispatch_probe(app, routes: list, *, cap: int = 150) -> dict:
    """抽样分派：把静态 GET 真喂进 ASGI，看 `scope["route"]` 落到哪条 path。

    抽的是「静态 + 同 method 下同段数确实有 `{param}` 对手 + 依赖里有 get_db」的 GET。
    前两条圈定风险面（没有对手就不可能被抢先，抽它只是把请求花在零风险项上），
    第三条是安全绳：保证请求在依赖阶段就终止，探针不会跑进 handler、也不会发
    `healthz`/`readyz` 那种真去探 MySQL/Redis/Qdrant 的跨机请求。
    """
    from fastapi.routing import APIRoute, _EffectiveRouteContext

    def api_route_of(cand):
        if isinstance(cand, _EffectiveRouteContext):
            return cand.original_route if isinstance(cand.original_route, APIRoute) else None
        return cand if isinstance(cand, APIRoute) else None

    api_routes = [(c, api_route_of(c)) for c in routes]
    api_routes = [(c, r) for c, r in api_routes if r is not None]
    statics = [(c, r) for c, r in api_routes
               if "{" not in c.path and "GET" in (c.methods or set())]
    rival_depths = {len(c.path.split("/")) for c, _ in api_routes
                    if "{" in c.path and "GET" in (c.methods or set())}
    at_risk = [(c.path, r) for c, r in statics if len(c.path.split("/")) in rival_depths]
    # 没有 get_db 的那些（healthz/readyz 会真去探 MySQL/Redis/Qdrant）不发请求，
    # 但**如实报出来**——静默跳过会让"抽了 N 条"这句话的分母悄悄变小。
    sampled = [p for p, r in at_risk if _needs_db(r)][:cap]
    skipped_no_db = sorted(p for p, r in at_risk if not _needs_db(r))

    async def _run() -> list[dict]:
        out: list[dict] = []
        for path in sampled:
            scope = {"type": "http", "asgi": {"version": "3.0", "spec_version": "2.3"},
                     "http_version": "1.1", "method": "GET", "scheme": "http", "path": path,
                     "raw_path": path.encode(), "query_string": b"", "root_path": "",
                     "headers": [(b"host", b"t")], "client": ("t", 1), "server": ("t", 80),
                     "state": {}, "app": app}

            async def receive() -> dict:
                return {"type": "http.request", "body": b"", "more_body": False}

            async def send(_msg: dict) -> None:
                return None

            try:
                await app(scope, receive, send)
            except Exception:  # noqa: BLE001 get_db 必炸（探针无 DB），route 已选定
                pass
            # scope["route"] 挂的是 original_route，path 不带 include 前缀
            landed = getattr(scope.get("route"), "path", None)
            want = path[len("/api/v1"):] if path.startswith("/api/v1") else path
            if landed != want:
                out.append({"path": path, "landed_on": landed})
        return out

    # 每一条抽样都会在 get_db 第一行 assert 炸掉，app/core/errors.py 的兜底 handler
    # 用 `.exception()` 把整段 traceback 打上 stderr（97 条 ≈ 5800 行）。这是本探针
    # **预期**的噪声、不是要人读的信号，所以显式关日志，而不是靠「测试只解析 stdout」
    # 把它掩盖过去。
    logging.disable(logging.CRITICAL)
    try:
        mismatches = asyncio.run(_run())
    finally:
        logging.disable(logging.NOTSET)

    return {"sampled": len(sampled), "mismatches": mismatches,
            "skipped_no_get_db": skipped_no_db}


def main() -> int:
    # 基线：探针自己只 import 了 app.main，此刻 app.modules.* 应该一个都不在场。
    # 若将来有人把领域模块提到 app/main.py 或 app/core/* 的顶层 import，这个基线就脏了，
    # 「create_app 有没有 import 它」的判定随之失效——所以把基线也如实报给测试去断言。
    preexisting = sorted(m for m in sys.modules if m.startswith("app.modules."))

    app = main_mod.create_app()
    have = set(app.openapi()["paths"].keys())

    from app.core.registry import REGISTRY  # noqa: PLC0415

    # 扫描口径与被替换掉的那版一致：app/ 下任何写了 http={ 的文件都算「带路由的模块」。
    root = pathlib.Path(main_mod.__file__).parent
    scanned = []
    for f in sorted(root.rglob("*.py")):
        if "__pycache__" in f.parts:
            continue
        if "http={" not in f.read_text(encoding="utf-8"):
            continue
        scanned.append(".".join(f.relative_to(root.parent).with_suffix("").parts))

    # create_app 该 import 的没 import 上 ⇒ 现在还不在场。先补 import 再比路由，
    # 才能把「漏 import」和「注册了但没建路由」分成两条不同的红来报。
    not_imported = [m for m in scanned if m not in sys.modules]
    for m in not_imported:
        importlib.import_module(m)

    # 扫描口径自检：注册表知道它有 http 路由、但扫描没把这个模块算进来 ⇒ 扫描瞎了。
    # 触发方式是有人改了 http={...} 的字面写法（比如抽成常量、换关键字），或把服务挪出
    # app/。这比「模块数 >= N」可靠——模块数会因为正当重构而变，这条不会无故红。
    scanned_set = set(scanned)
    blind = sorted({s.handler.__module__ for s in REGISTRY.all() if s.http is not None} - scanned_set)

    want = {"/api/v1" + s.http["path"] for s in REGISTRY.all() if s.http is not None}
    # 路由遮蔽（D403）：展平后的真实匹配顺序 + 植入正对照 + 抽样真分派，三样一起报，
    # 让"0 条遮蔽"这句话由测试拿着正对照一起验收，而不是由我说了算。
    flat = flatten_routes(app.routes)
    print(json.dumps({
        "scanned": len(scanned),
        "preexisting": preexisting,
        "not_imported": not_imported,
        "scan_blind": blind,
        "missing_paths": sorted(want - have),
        "n_paths": len(have),
        "shadowed": _shadowed(flat),
        "shadow_selftest": _selftest_shadow(),
        "dispatch": _dispatch_probe(app, flat),
        "n_flat_routes": len(flat),
    }, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
