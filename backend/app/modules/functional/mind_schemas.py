"""1.5 功能用例脑图工作视图的读面契约（B2）。

只读骨架：模块树 → 用例叶（带步骤），给 `MindWorkbench.tsx` 直接渲染。
不改 `schemas.py`（业主禁改共享件），这里的模型是**本文件自己的真相**；
节点/用例叶字段与 `functional.schemas.MinderNodeOut/MinderCaseOut` 对齐，
让前端能复用 `api/CaseMindmap` 的 `MinderNode/MinderTree` 形状（形状兼容即复用，
不复制组件）。写回步骤仍走既有用例 PATCH（`functional-cases/{id}`），这里不出写面。
"""
from __future__ import annotations

from pydantic import BaseModel

from app.modules.functional.schemas import CaseStep


class MindCaseOut(BaseModel):
    """脑图里的用例叶 + 步骤骨架。

    `steps` 用与用例本体同一份读回口径（`_load_steps`：NULL/坏 JSON = 空列表，
    不猜内容）；前端「编辑入口」保存时原样换行回传，走既有 `steps_set` 三态。
    """

    id: str
    num: int
    name: str
    priority: str
    steps: list[CaseStep] = []
    step_count: int = 0


class MindNodeOut(BaseModel):
    """工作视图的树节点（只有模块：工作视图不掺便签，便签编辑留在原脑图页）。"""

    id: str
    kind: str = "module"
    name: str
    parent_id: str | None = None
    sort: int = 0
    case_count: int = 0
    cases: list[MindCaseOut] = []
    children: list[MindNodeOut] = []


class MindWorkbenchIn(BaseModel):
    project_id: str
    # 只看某模块子树：不传 = 全项目。传了但模块不存在/已回收 → 404，不静默给空树。
    module_id: str | None = None


class MindWorkbenchOut(BaseModel):
    """计数全部在服务端算好（单一真相），前端不再聚合一遍。

    `total_nodes` = 模块节点 + 用例叶（含未归类用例的叶）+（有未归类用例时的）
    「未分类用例」合成组节点——前端 CaseMindmap 把合成组画成一个节点、组里每条
    未归类用例仍各画一叶，这里同口径。与脑图实际画出的节点一一对应，
    降级阈值按这个数判定。
    """

    project_id: str
    module_id: str | None = None
    nodes: list[MindNodeOut] = []
    unfiled_cases: list[MindCaseOut] = []
    module_count: int = 0
    # 只算这次画得出来的用例（全项目 = 模块叶 + 未分类；限定子树 = 子树内），
    # 与 nodes/unfiled_cases 一一对应；回收站不进脑图所以不算。
    total_cases: int = 0
    total_nodes: int = 0
