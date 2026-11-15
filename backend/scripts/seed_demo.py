"""演示种子（幂等）：演示项目 + 全局配置 + 模块树 + 5 接口 + 2 用例 + 数据集 + 靶场环境 + 出厂假模型。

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
MODULE_TOP = "交易链路"
MODULE_SUB = "下单"
DATASET = "订单参数集"


def _req(path: str, method: str = "GET", auth: bool = True, body: dict | None = None) -> dict:
    """按靶场接口生成 api_definition 的 request 快照（§4.4 结构；base_url 走全局变量层）。"""
    return {
        "method": method,
        "url": "${base_url}" + path,
        "headers": [["Authorization", "Bearer ${token}"]] if auth else [],
        "params": [],
        "body": body or {"type": "none"},
        "timeout_ms": 5000,
        "assertions": [{"type": "status_code", "expected": 200}],
    }


# name, method, path, auth, body
DEMO_APIS = [
    ("登录获取令牌", "POST", "/login", False,
     {"type": "json", "content": {"username": "demo", "password": "demo123"}}),
    ("查询订单", "GET", "/order/{id}", True, None),
    ("查询订单-1号单", "GET", "/order/1", True, None),
]


async def main() -> int:
    from app.core.db import get_sessionmaker
    from app.modules.api_test.models import ApiCase, ApiDefinition, ApiModule, DataSet
    from app.modules.env.models import Environment, GlobalConfig
    from app.modules.iam.bootstrap import run_bootstrap
    from app.modules.iam.models import Project
    from app.modules.model_cfg.models import ModelConfig

    async with get_sessionmaker()() as db:
        r = await run_bootstrap(db)
        if r["printed_password"]:
            print("[seed] 已创建管理员 admin，初始密码（仅打印一次）：" + r["printed_password"])

        proj = (await db.execute(select(Project).where(Project.name == DEMO_PROJECT))).scalar_one_or_none()
        if proj is None:
            proj = Project(name=DEMO_PROJECT, description="演示项目：靶场 mock 系统（:9999）")
            db.add(proj)
            await db.flush()
            print("[seed] 项目已建:", proj.name)
        else:
            print("[seed] 项目已存在:", proj.name)

        # 全局配置：base_url/token（§7.5 全局变量层，调试/执行都吃它）
        gcfg = (await db.execute(select(GlobalConfig).where(
            GlobalConfig.project_id == proj.id, GlobalConfig.scope_type == "VAR"))).scalar_one_or_none()
        if gcfg is None:
            db.add(GlobalConfig(project_id=proj.id, scope_type="VAR",
                              items=[["base_url", TARGET], ["token", "tk-demo"]]))
            print("[seed] 全局变量已建 -> ", TARGET)

        env = (await db.execute(select(Environment).where(
            Environment.project_id == proj.id, Environment.name == DEMO_ENV))).scalar_one_or_none()
        if env is None:
            env = Environment(project_id=proj.id, name=DEMO_ENV, config={"vars": []})
            db.add(env)
            print("[seed] 环境已建:", env.name)
        elif (env.config or {}).get("vars"):
            # 旧版种子把 base_url/token 放在环境层——迁移到全局层（环境=纯净切换位）
            env.config = {"vars": []}
            print("[seed] 环境变量已迁至全局层:", env.name)

        # 模块树两层
        top = (await db.execute(select(ApiModule).where(
            ApiModule.project_id == proj.id, ApiModule.parent_id.is_(None),
            ApiModule.name == MODULE_TOP))).scalar_one_or_none()
        if top is None:
            top = ApiModule(project_id=proj.id, name=MODULE_TOP)
            db.add(top)
            await db.flush()
            print("[seed] 模块已建:", top.name)
        sub = (await db.execute(select(ApiModule).where(
            ApiModule.project_id == proj.id, ApiModule.parent_id == top.id,
            ApiModule.name == MODULE_SUB))).scalar_one_or_none()
        if sub is None:
            sub = ApiModule(project_id=proj.id, parent_id=top.id, name=MODULE_SUB)
            db.add(sub)
            await db.flush()
            print("[seed] 模块已建:", top.name + "/" + sub.name)

        defs: dict[str, ApiDefinition] = {}
        for name, method, p, auth, body in DEMO_APIS:
            ex = (await db.execute(select(ApiDefinition).where(
                ApiDefinition.project_id == proj.id, ApiDefinition.name == name))).scalar_one_or_none()
            if ex is None:
                ex = ApiDefinition(project_id=proj.id, module_id=sub.id, name=name, method=method, path=p,
                                      request=_req(p, method, auth, body), status="complete")
                db.add(ex)
                await db.flush()
                print("[seed] 接口已建:", method, p)
            elif ex.module_id is None:
                ex.module_id = sub.id  # 旧版种子没挂模块——补挂，不碰其他字段
                print("[seed] 接口归位模块:", name)
            defs[name] = ex

        # 数据集：订单 id 列
        ds = (await db.execute(select(DataSet).where(
            DataSet.project_id == proj.id, DataSet.name == DATASET))).scalar_one_or_none()
        if ds is None:
            ds = DataSet(project_id=proj.id, name=DATASET, columns=["oid"],
                           rows=[["1"], ["2"], ["3"]])
            db.add(ds)
            await db.flush()
            print("[seed] 数据集已建:", ds.name)

        # 用例 2 条：一条纯继承，一条数据驱动覆盖 url
        c1 = defs["查询订单-1号单"]
        ex = (await db.execute(select(ApiCase).where(ApiCase.project_id == proj.id,
                                                 ApiCase.definition_id == c1.id,
                                                 ApiCase.name == "默认用例"))).scalar_one_or_none()
        if ex is None:
            db.add(ApiCase(project_id=proj.id, definition_id=c1.id, name="默认用例",
                           priority="P1", assertions=[{"type": "body_contains", "expected": "order"}]))
            print("[seed] 用例已建: 默认用例")
        c2 = defs["查询订单"]
        ex2 = (await db.execute(select(ApiCase).where(ApiCase.project_id == proj.id,
                                                  ApiCase.definition_id == c2.id,
                                                  ApiCase.name == "数据驱动"))).scalar_one_or_none()
        if ex2 is None:
            db.add(ApiCase(project_id=proj.id, definition_id=c2.id, name="数据驱动",
                           priority="P2", request={"url": "${base_url}/order/${oid}"},
                           dataset_id=ds.id))
            print("[seed] 用例已建: 数据驱动（绑 " + ds.name + "）")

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
