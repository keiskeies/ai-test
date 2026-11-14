"""演示种子（幂等）：演示项目 + 靶场环境 + 3 个接口 + 出厂假模型。

前置：backend/.venv/Scripts/python.exe -m alembic upgrade head
用法：backend/.venv/Scripts/python.exe scripts/seed_demo.py
可反复执行：已存在的数据跳过，不覆盖手工修改。
"""
from __future__ import annotations

import asyncio
import sys
from pathlib import Path

if str(Path(__file__).resolve().parents[1]) not in sys.path:  # 直接 python scripts/seed_demo.py 时可导入 app 包
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sqlalchemy import select

TARGET = "http://127.0.0.1:9999"

DEMO_PROJECT = "演示商城"
DEMO_ENV = "本地靶场"


def _req(path: str, method: str = "GET", auth: bool = True, body: dict | None = None) -> dict:
    """按靶场接口生成 api_definition 的 request 快照（§4.4 结构）。"""
    return {
        "method": method,
        "url": TARGET + path,
        "headers": [["Authorization", "Bearer {{token}}"]] if auth else [],
        "params": [],
        "body": body or {"type": "none"},
        "timeout_ms": 5000,
        "assertions": [{"type": "status_code", "expected": 200}],
    }


DEMO_APIS = [
    ("登录获取令牌", "POST", "/login", False,
     {"type": "json", "content": {"username": "demo", "password": "demo123"}}),
    ("查询订单", "GET", "/order/{id}", True, None),
    ("查询订单-1号单", "GET", "/order/1", True, None),
]


async def main() -> int:
    from app.core.db import get_sessionmaker
    from app.modules.api_test.models import ApiDefinition
    from app.modules.env.models import Environment
    from app.modules.iam.bootstrap import run_bootstrap
    from app.modules.iam.models import Project
    from app.modules.model_cfg.models import ModelConfig

    async with get_sessionmaker()() as db:
        r = await run_bootstrap(db)
        if r["printed_password"]:
            print("[seed] 已创建管理员 admin，初始密码（仅打印一次）：" + r["printed_password"])

        proj = (await db.execute(select(Project).where(Project.name == DEMO_PROJECT))).scalar_one_or_none()
        if proj is None:
            proj = Project(name=DEMO_PROJECT, description="S0 演示项目：靶场 mock 系统（:9999）")
            db.add(proj)
            await db.flush()
            print("[seed] 项目已建:", proj.name)
        else:
            print("[seed] 项目已存在:", proj.name)

        env = (await db.execute(select(Environment).where(
            Environment.project_id == proj.id, Environment.name == DEMO_ENV))).scalar_one_or_none()
        if env is None:
            env = Environment(project_id=proj.id, name=DEMO_ENV,
                              config={"vars": [["base_url", TARGET], ["token", "tk-demo"]]})
            db.add(env)
            print("[seed] 环境已建:", env.name, "->", TARGET)

        for name, method, p, auth, body in DEMO_APIS:
            ex = (await db.execute(select(ApiDefinition).where(
                ApiDefinition.project_id == proj.id, ApiDefinition.name == name))).scalar_one_or_none()
            if ex is None:
                db.add(ApiDefinition(project_id=proj.id, name=name, method=method, path=p,
                                     request=_req(p, method, auth, body), status="complete"))
                print("[seed] 接口已建:", method, p)

        fake = (await db.execute(select(ModelConfig).where(
            ModelConfig.base_url == "fake://basic_two_tools"))).scalar_one_or_none()
        if fake is None:
            has_default = (await db.execute(select(ModelConfig).where(
                ModelConfig.model_type == "CHAT", ModelConfig.is_default.is_(True)))).scalar_one_or_none()
            db.add(ModelConfig(name="演示假模型（离线回放）", model_type="CHAT", protocol="OPENAI_COMPAT",
                               base_url="fake://basic_two_tools", model_name="fake-basic",
                               supports_tools=True, is_default=has_default is None, enabled=True))
            print("[seed] 假模型已建（无需真 API Key 即可演示 Pilot）")

        await db.commit()
    print("[seed] 完成。下一步：python scripts/target_app.py 起靶场，python -m app.server 起平台")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
