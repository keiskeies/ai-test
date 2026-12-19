"""报表构建器 schemas（0096 / 计划 5.1–5.3，G09）。

配套 `report_definition_services.py`。GET 端点的 payload 只放**标量**字段
（core/service.py 的 GET 投影只映射标量查询参数，list/dict 字段不进 query）；
带轴配置（dimensions/measures/filters 是 list）的预览与导出走 POST——
defect_export 先例（读类动作用 POST，不影响 READONLY 的 `*:read` glob）。
"""
from __future__ import annotations

from pydantic import BaseModel, Field


# ── 目录（AxisConfig 的选项来源）───────────────────────────────────────
class ReportCatalogIn(BaseModel):
    project_id: str


class CatalogDatasetOut(BaseModel):
    datasets: list[dict] = []
    caliber_version: str = ""


# ── 报表定义 CRUD ──────────────────────────────────────────────────────
class ReportDefinitionIn(BaseModel):
    project_id: str
    name: str = Field(min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=1000)
    dataset: str = Field(min_length=1, max_length=32)
    # [{field, granularity?}]，一期 ≤1 轴（数据集层校验，见 datasets.resolve_dims）。
    dimensions: list[dict] = Field(default_factory=list, max_length=4)
    measures: list[str] = Field(default_factory=list, max_length=8)
    chart_type: str = Field(default="line", pattern=r"^(line|bar|pie|table)$")
    # 筛选条件 + 一个时间窗条目 {"field":"time","op":"days","value":30}。
    # 值只作绑定参数，白名单字段在 datasets.py——导出/筛选是注入面，这里不拼 SQL。
    filters: list[dict] = Field(default_factory=list, max_length=20)


class ReportDefinitionUpdateIn(BaseModel):
    project_id: str
    definition_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=1000)
    dataset: str | None = Field(default=None, min_length=1, max_length=32)
    dimensions: list[dict] | None = Field(default=None, max_length=4)
    measures: list[str] | None = Field(default=None, max_length=8)
    chart_type: str | None = Field(default=None, pattern=r"^(line|bar|pie|table)$")
    filters: list[dict] | None = Field(default=None, max_length=20)


class ReportDefinitionListIn(BaseModel):
    project_id: str
    # 「我的 / 全部」归属页签：mine=owner_id 是我；all=不筛。标量才能进 GET query。
    tab: str = Field(default="all", pattern=r"^(mine|all)$")


class ReportDefinitionItem(BaseModel):
    id: str
    project_id: str | None
    name: str
    description: str | None
    dataset: str
    dimensions: list = []
    measures: list = []
    chart_type: str
    filters: list = []
    owner_id: str | None
    created_by: str | None
    created_at: str | None
    updated_at: str | None
    # 「这行是不是我做的」前端拿来放行 改/删/存为（后端同步把关，双保险）。
    is_mine: bool = False


class ReportDefinitionListOut(BaseModel):
    items: list[ReportDefinitionItem] = []


class ReportDefinitionDeleteIn(BaseModel):
    project_id: str
    definition_id: str


class ReportDefinitionDuplicateIn(BaseModel):
    """复制报表定义（缺口 P2「报表复制」）。只拷配置，不拷历史快照。"""

    project_id: str
    definition_id: str
    # 副本名：缺省自动「原名称 副本」；传了就用传的（仍走 200 上限校验）。
    name: str | None = Field(default=None, min_length=1, max_length=200)


# ── 取数（定义 /data 走 GET 标量；未保存的构建器预览走 POST）───────────
class ReportDataIn(BaseModel):
    project_id: str
    definition_id: str
    days: int | None = Field(default=None, ge=1, le=366)  # 临时覆盖定义里的时间窗


class ReportPreviewIn(BaseModel):
    """构建器实时预览（还没保存，没有 definition_id）：与定义同款的轴配置。"""
    project_id: str
    dataset: str = Field(min_length=1, max_length=32)
    dimensions: list[dict] = Field(default_factory=list, max_length=4)
    measures: list[str] = Field(default_factory=list, max_length=8)
    filters: list[dict] = Field(default_factory=list, max_length=20)
    days: int = Field(default=30, ge=1, le=366)


class ReportDataRow(BaseModel):
    key: str
    label: str
    values: dict[str, float | int | None] = {}


class ReportDataOut(BaseModel):
    project_id: str
    definition_id: str | None = None
    dataset: str
    x_field: str = ""
    x_granularity: str | None = None
    measures: list[dict] = []   # 口径元数据（分子/分母/空值语义/cancelled 注）——前端上屏用
    rows: list[ReportDataRow] = []
    scanned: int = 0
    days: int | None = None
    caliber_version: str = ""
    note: str = ""              # 降级说明（缺内容位/未出数）；ok 恒真的诚实口径靠这句


class ReportExportIn(BaseModel):
    """CSV 导出：给了 definition_id 就按存档定义导（轴字段整包忽略）；没给则按预览配置导。

    不继承 ReportPreviewIn：那个模型 dataset 是必填，而「导一份存档」时用户手里只有
    definition_id——必填会逼前端把定义的轴再抄一遍（抄错就以错为准，注入面反而变大）。
    """
    project_id: str
    definition_id: str | None = None
    dataset: str = Field(default="", max_length=32)
    dimensions: list[dict] = Field(default_factory=list, max_length=4)
    measures: list[str] = Field(default_factory=list, max_length=8)
    filters: list[dict] = Field(default_factory=list, max_length=20)
    # None = 沿用定义/预览里的时间窗，不默认 30 覆盖存档窗口。
    days: int | None = Field(default=None, ge=1, le=366)
    # 导出行上限是**响应体尺寸护栏**，不是产品口径：默认 5000 未做渲染压测（未实测），
    # 超出截断并在 notes 里如实报数（不静默丢行）。
    max_rows: int = Field(default=5000, ge=1, le=20000)


class ReportExportOut(BaseModel):
    filename: str
    content: str          # 带 BOM 的 CSV 文本（defect_export 同形，前端 downloadBlob 落地）
    exported: int = 0
    notes: list[str] = []


# ── 历史快照（5.3）：账本与定义分家 ────────────────────────────────────
class SnapshotCreateIn(BaseModel):
    project_id: str
    definition_id: str
    days: int | None = Field(default=None, ge=1, le=366)


class SnapshotItem(BaseModel):
    id: str
    project_id: str | None
    definition_id: str | None
    name: str
    created_by: str | None
    created_at: str | None
    # 列表页就带上口径版本与定义存活性——UI 要当场写「该快照用的是旧口径/定义已删」。
    caliber_version: str = ""
    definition_alive: bool = True


class SnapshotListIn(BaseModel):
    project_id: str
    definition_id: str | None = None


class SnapshotListOut(BaseModel):
    items: list[SnapshotItem] = []


class SnapshotGetIn(BaseModel):
    project_id: str
    snapshot_id: str


class SnapshotOut(BaseModel):
    id: str
    project_id: str | None
    definition_id: str | None
    name: str
    payload: dict = {}
    caliber_version: str = ""
    definition_alive: bool = True
    created_by: str | None
    created_at: str | None


class SnapshotDeleteIn(BaseModel):
    project_id: str
    snapshot_id: str


class SnapshotCompareIn(BaseModel):
    project_id: str
    left_id: str
    right_id: str


class SnapshotCompareOut(BaseModel):
    left: SnapshotOut
    right: SnapshotOut
    # 按行 key 对齐的差值：{row_key: {measure_key: delta|null}}；率值任一侧 null → delta null。
    diff: dict[str, dict[str, float | None]] = {}
    notes: list[str] = []
