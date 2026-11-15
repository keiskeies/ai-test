"""TestPilot 后端应用组装入口。"""
from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI

from app.core.errors import install_error_handlers


@asynccontextmanager
async def lifespan(app: FastAPI):
    from app.core.db import get_sessionmaker
    from app.core.eventbus import init_bus
    from app.modules.iam.bootstrap import run_bootstrap
    from app.modules.iam.registry_sync import sync_perm_points
    from app.modules.model_cfg.seed import seed_default_model

    init_bus()

    async with get_sessionmaker()() as db:
        result = await run_bootstrap(db)
        if result["printed_password"]:
            print("[bootstrap] 已创建系统管理员 admin，初始密码（仅打印一次，请立即修改）：" + result["printed_password"])
        await sync_perm_points(db)
        await seed_default_model(db)
    yield


def create_app() -> FastAPI:
    # 导入以触发 @service 注册（后续模块在此追加 import）
    import app.modules.api_test.case_services  # noqa: F401
    import app.modules.api_test.module_services  # noqa: F401
    import app.modules.api_test.services  # noqa: F401
    import app.modules.audit.services  # noqa: F401
    import app.modules.env.services  # noqa: F401
    import app.modules.execution.artifacts  # noqa: F401
    import app.modules.execution.report_services  # noqa: F401
    import app.modules.execution.services  # noqa: F401
    import app.modules.iam.project_services  # noqa: F401
    import app.modules.iam.services  # noqa: F401
    import app.modules.iam.user_services  # noqa: F401
    import app.modules.model_cfg.services  # noqa: F401
    import app.modules.scenario.module_services  # noqa: F401
    import app.modules.scenario.services  # noqa: F401
    import app.modules.search.services  # noqa: F401  # composition 层：三路搜索正向读领域模型（契约 1 的正解）

    # 1C：ui_test 的服务面。import 顺序无关（@service 只登记），但必须全 import——
    # 漏一个就是「路由不存在 404」而不是报错，测试只会看到 404，很容易误判成权限问题。
    import app.modules.ui_test.case_services  # noqa: F401
    import app.modules.ui_test.debug_services  # noqa: F401
    import app.modules.ui_test.element_services  # noqa: F401
    import app.modules.ui_test.module_services  # noqa: F401
    from app.core.service import set_audit_writer, set_perms_resolver
    from app.modules.audit import services as audit_services
    from app.modules.iam.project_services import perms_for_user

    set_perms_resolver(perms_for_user)
    set_audit_writer(audit_services.record)

    app = FastAPI(
        title="TestPilot",
        version="0.1.0",
        docs_url="/api/docs",
        openapi_url="/api/v1/openapi.json",
        lifespan=lifespan,
    )
    install_error_handlers(app)

    from app.core.db import get_db
    from app.core.service import build_router
    from app.modules.agent.routes import router as agent_router
    from app.modules.iam.deps import get_current_user
    from app.modules.iam.models import User
    from app.modules.iam.routes import router as iam_router
    from app.modules.scenario.routes import build_scenario_router

    app.include_router(iam_router, prefix="/api/v1")
    app.include_router(agent_router, prefix="/api/v1")
    # 场景 run SSE：依赖由装配层注入（契约 1：scenario 不许 import iam 的 get_current_user）
    app.include_router(
        build_scenario_router(get_db_dep=get_db, get_user_dep=get_current_user,
                              user_model=User), prefix="/api/v1"
    )
    app.include_router(
        build_router(get_db_dep=get_db, get_user_dep=get_current_user, user_model=User), prefix="/api/v1"
    )

    @app.get("/api/v1/healthz")
    async def healthz() -> dict[str, str]:
        return {"status": "ok"}

    return app
