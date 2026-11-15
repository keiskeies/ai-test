"""全局快捷查找（§11.4.19 Ctrl+K / R51）：接口定义 / 用例 / 场景三路关键词检索。

落点为什么是独立模块 `app/modules/search/`：三路搜索要同时读 api_test 与 scenario
的模型——从任何一边 import 另一边都破契约 1（领域模块互相独立）。composition 层
（agent / main 装配层同类）才允许正向读领域模块，所以新模块住在这里：只 import
core/shared + 两个领域模块的 models，不 import iam，被契约 3 钉住不得反依赖 agent。

一期口径（§9.10）：MySQL LIKE 关键词，不上向量/FULLTEXT——向量路只服务
search_test_assets 与未来的语义检索，UI 快捷查找明写「关键词」。LIKE 的通配符
（% _ \\）转义为字面量：Ctrl+K 输入 "100%" 的用户要的是名字里真有 100% 的东西，
不是全表。

权限 perm=search:read：内置角色 READONLY 的 `*:read`、MEMBER/项目管理员的 `*`
都命中它，自定义角色不含即 403——「全局查找」是读能力，不给它任何跨项目的宽容：
先过 ensure_project_access（非成员 403），逐行再过 1A 的可见性谓词
（visible_clause / assert_row_visible 同一口径；回收资产不可见；定义回收则其用例
整体不可达，与 assert_def_alive 同尺）。
"""
from __future__ import annotations

from pydantic import BaseModel, Field, field_validator

from app.core.permissions import match_perm
from app.core.service import ensure_project_access, service
from app.modules.api_test.models import ApiCase, ApiDefinition
from app.modules.scenario.models import Scenario
from app.shared.visibility import visible_clause

PER_GROUP_LIMIT = 20


class SearchAssetItem(BaseModel):
    id: str
    name: str
    # 定义带 method+path；用例带所属定义名（结果分组里要能认出是哪条用例）；场景带优先级
    method: str | None = None
    path: str | None = None
    definition_id: str | None = None
    definition_name: str | None = None
    priority: str | None = None


class SearchAssetsIn(BaseModel):
    project_id: str
    q: str = Field(min_length=1, max_length=100)
    # 可选收窄（画布资产树等场景只搜一类）；缺省=三类全搜
    kind: str | None = Field(default=None, pattern="^(definition|case|scenario)$")

    @field_validator("q")
    @classmethod
    def _blank(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("搜索关键词不能为空白")
        return v.strip()


class SearchAssetsOut(BaseModel):
    definitions: list[SearchAssetItem] = []
    cases: list[SearchAssetItem] = []
    scenarios: list[SearchAssetItem] = []


def _like(q: str):
    """LIKE 通配符转义（配合 escape="\\"）："100%" / "a_b" 按字面匹配。"""
    esc = q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return lambda col: col.like("%" + esc + "%", escape="\\")


@service(
    perm="search:read", effect="read", name="search_assets",
    description="全局快捷查找：按名称/路径关键词搜接口定义、用例、场景（Ctrl+K，§11.4.19；一期 MySQL LIKE，§9.10）",
    http={"method": "GET", "path": "/search-assets", "tags": ["search"]},
)
async def search_assets(payload: SearchAssetsIn, ctx) -> SearchAssetsOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("search:read")
    assert ctx.db is not None
    from sqlalchemy import select

    q = payload.q
    like = _like(q)
    want = {"definition", "case", "scenario"} if payload.kind is None else {payload.kind}
    out = SearchAssetsOut()

    if "definition" in want:
        rows = (await ctx.db.execute(
            select(ApiDefinition)
            .where(ApiDefinition.project_id == payload.project_id,
                   ApiDefinition.status != "recycled",
                   visible_clause(ApiDefinition, ctx),
                   like(ApiDefinition.name) | like(ApiDefinition.path))
            .order_by(ApiDefinition.id).limit(PER_GROUP_LIMIT)
        )).scalars().all()
        out.definitions = [SearchAssetItem(id=r.id, name=r.name, method=r.method, path=r.path)
                           for r in rows]

    if "case" in want:
        # 可达性跟着定义走（assert_def_alive 同口径）：定义回收 = 用例整体不可见，
        # 用例行自己的 status 还是 normal 也不能搜出来。inner join + status 过滤。
        rows = (await ctx.db.execute(
            select(ApiCase, ApiDefinition.name)
            .join(ApiDefinition, ApiDefinition.id == ApiCase.definition_id)
            .where(ApiCase.project_id == payload.project_id,
                   ApiCase.status == "normal",
                   ApiDefinition.status != "recycled",
                   visible_clause(ApiCase, ctx),
                   like(ApiCase.name))
            .order_by(ApiCase.id).limit(PER_GROUP_LIMIT)
        )).all()
        out.cases = [SearchAssetItem(id=c.id, name=c.name, definition_id=c.definition_id,
                                     definition_name=dname)
                     for c, dname in rows]

    if "scenario" in want:
        rows = (await ctx.db.execute(
            select(Scenario)
            .where(Scenario.project_id == payload.project_id,
                   Scenario.status == "normal",
                   visible_clause(Scenario, ctx),
                   like(Scenario.name))
            .order_by(Scenario.id).limit(PER_GROUP_LIMIT)
        )).scalars().all()
        out.scenarios = [SearchAssetItem(id=s.id, name=s.name, priority=s.priority)
                         for s in rows]

    return out


def search_perm_granted(perms: set[str]) -> bool:
    """供装配层/工具面判断「这个角色能不能用全局查找」（测试与前端镜像位用）。"""
    return match_perm(perms, "search:read")


__all__ = ["SearchAssetItem", "SearchAssetsIn", "SearchAssetsOut",
           "search_assets", "search_perm_granted"]
