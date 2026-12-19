"""API 接口定义模型（§4.4 S0 子集）。"""
from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import JSON, Boolean, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, ProjectScopedMixin, TimestampMixin, UtcDateTime, new_id


class ApiDefinition(ProjectScopedMixin, TimestampMixin, Base):
    """接口定义。D282 补 `description`（说明）与 `tags`（逗号串，同 defect.tags 的存法）。

    两列都有写入口（新建/编辑抽屉）与读方（列表列 / 详情 / 关键字搜索），不是死列。
    `version` 仍是乐观锁整数，不是发布版本——发布版本是独立能力（gap P2-9），
    不拿这个整数冒充。
    """

    __tablename__ = "api_definition"
    # 0124：唯一约束换版本作用域 (project_id, name) → (project_id, name, version_id)。
    # 同一条接口在不同版本各一行（靠 ref_id 串版本线）从此合法；同版本内同名仍有 DB 兜底。
    # ⚠ MySQL 唯一索引对 NULL 放行：version_id=NULL 的老行不受此约束保护，应用层查重兜底。
    __table_args__ = (UniqueConstraint("project_id", "name", "version_id", name="uq_apidef_project_name"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    module_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    # D399：协议是行级真相（http/tcp/sql/dubbo/…）；旧行由迁移 0090 回填 http。
    # method/path 对非 HTTP 是**展示投影**（TCP/SQL/…），由后端统一派生，客户端传值忽略。
    protocol: Mapped[str] = mapped_column(String(16), nullable=False, default="http")
    method: Mapped[str] = mapped_column(String(10), nullable=False)
    path: Mapped[str] = mapped_column(String(500), nullable=False)
    request: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="draft")  # draft/complete
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    owner_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    project_public: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    # D282：接口说明（自由文本）与标签（逗号串，去重保序；空 = 无标签）
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    tags: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    # D295：所属项目版本（可空；新建取默认版本）
    version_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    # 缺口 P2-9（发布版本）：跨版本引用 ID。同一条接口的多个版本行共享 ref_id
    # （对齐 MS ApiDefinitionService.java:841 test.setRefId(oldApi.getRefId())），
    # 靠 (ref_id, version_id) 定位「某接口在某版本的那一行」。首版 ref_id=id
    # （同 MS createNewVersionOrNot 首版语义）；迁移 0124 已把存量行回填 ref_id=id，
    # 新代码不再写 NULL。可空仅因旧行在回填前可能为空。
    ref_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    # 2026-12-11：列表拖拽排序位（0 = 从未排过，列表 ORDER BY 把它排到最后；
    # 写入方 = api_definition_sort，读方 = 接口列表的 ORDER BY）。
    sort: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")


class ApiModule(ProjectScopedMixin, TimestampMixin, Base):
    """接口模块树节点（无限级；软删=回收站）。"""

    __tablename__ = "api_module"
    __table_args__ = (UniqueConstraint("project_id", "parent_id", "name", name="uq_module_parent_name"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    parent_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    sort: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="normal")  # normal/recycled


class ApiSyncSource(ProjectScopedMixin, TimestampMixin, Base):
    """OpenAPI/Swagger 在线同步源（D345 / 审计 A17，§145）：存「这个 URL 是同步目标」这份配置。

    URL 拉取与解析管道全在（import_services._fetch_url + importers），本仓缺的只是
    「谁存这个 URL + 谁来定时打它」。表字段只取 §145.2 点名的一份：url / source /
    module_id（同步落库的归属，§145.4 唯一写入点）/ last_result（最近一次同步回执 JSON，
    与 schedule_task.last_run 同形状——同步腿不新开历史表，§145.3 裁定 5）。
    schedule_task(subject_type="openapi_sync", subject_id=本表 id) 指到这一行。

    §145.3.3 词表还列了源级 `enabled`，本表刻意不落地：启停的唯一真相是
    schedule_task.enabled（到点不打＝停用），再在源行写一列 enabled 就是写而从不
    读的装饰值（D384 同族口径）。同步腿的开关一律走 schedule_task。
    """

    __tablename__ = "api_sync_source"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    url: Mapped[str] = mapped_column(String(500), nullable=False)
    source: Mapped[str] = mapped_column(String(16), nullable=False, default="openapi3")  # openapi3/swagger2
    module_id: Mapped[str | None] = mapped_column(String(36), nullable=True)  # 新建接口的归属；空=根节点
    last_result: Mapped[dict | None] = mapped_column(JSON, nullable=True)  # 最近一次同步回执（created/updated/errors）
    # 0127（P0-5）：对齐 MS 同步任务配置。
    # - auth：URL 认证配置 {headers, query, auth_type, username, password, token}（可空=无认证）。
    # - import_mode：incrementalMerge（逐条跳过/覆盖）/ fullCoverage（整模块全量覆盖）。
    # - cover_module：全量模式下是否回收目标模块里本次未出现的接口。
    # - update_version_id：覆盖既有接口时把行更新到哪个版本（可空 = 不动版本）。
    auth: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    import_mode: Mapped[str] = mapped_column(String(32), nullable=False, default="incrementalMerge",
                                             server_default="incrementalMerge")
    cover_module: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="0")
    update_version_id: Mapped[str | None] = mapped_column(String(36), nullable=True)


class ApiCase(ProjectScopedMixin, TimestampMixin, Base):
    """接口用例：request=null 完全继承定义；否则按键浅覆盖（§7.5 分层）。"""

    __tablename__ = "api_case"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    definition_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    priority: Mapped[str] = mapped_column(String(4), nullable=False, default="P2")
    request: Mapped[dict | None] = mapped_column(JSON, nullable=True)  # 覆盖层（§7.1 键子集）
    assertions: Mapped[list | None] = mapped_column(JSON, nullable=True)  # 追加在定义断言之后
    # D356：声明式提取器 `{var, expr, from}` 数组（词表 = shared/extract.py 的 EXTRACT_SOURCES）。
    # 与 assertions 同为「用例自己的那一层」，不参与定义←用例的覆盖层合并（提取是执行期动作，
    # 不是请求形状）。None/空 = 不提取，老数据零迁移。
    extractors: Mapped[list | None] = mapped_column(JSON, nullable=True)
    dataset_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    sort: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    owner_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    project_public: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="normal")  # normal/recycled
    # 0127（P0-2）：对齐 MeterSphere 的用例能力。
    # - case_status：用例状态（Prepare/Underway/Completed，词表见 schemas.CASE_STATUSES）。
    #   与 status（normal/recycled 回收站轴）是两根轴，互不替代。
    # - tags：逗号串（同 api_definition.tags 的存法，出参 split 成数组）。
    # - env_id：用例级默认环境（可空；空 = 执行时按模块链解析默认环境，存量零回填）。
    case_status: Mapped[str] = mapped_column(String(16), nullable=False, default="Prepare",
                                             server_default="Prepare")
    tags: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    env_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    # D295：版本（接口用例可独立于定义绑版本；新建取定义版本或默认版本）
    version_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)


class ApiDefinitionRelation(ProjectScopedMixin, Base):
    """接口依赖边（D505，对齐 MS `relationship_edge` 的接口子集）。

    语义只做**关联/导航**：MS 的执行路径（`ApiDefinitionService` / `ApiScenarioService`）
    不读这些边，我方也不读——不假装「配了前置接口就会自动带跑」，那是「填了看着生效、
    执行时没人读」的反向洞。方向由查询侧决定：以我为 source = 我的前置；以我为 target
    = 把我当前置的那些接口（与 `RelationshipEdgeService.getRelationshipEdgeByType` 同尺）。

    `(project_id, source_id, target_id)` 唯一：同一条边不重复存；自环在写入口拒。
    项目内成对存在而不是跨项目——关系不泄露别项目里有没有这个 id。
    """

    __tablename__ = "api_definition_relation"
    __table_args__ = (UniqueConstraint("source_id", "target_id", name="uq_api_relation_pair"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    source_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    target_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)


class DataSet(ProjectScopedMixin, TimestampMixin, Base):
    """数据集：结构化表格（columns + rows），行即变量层。"""

    __tablename__ = "data_set"
    __table_args__ = (UniqueConstraint("project_id", "name", name="uq_dataset_project_name"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    columns: Mapped[list] = mapped_column(JSON, nullable=False)
    rows: Mapped[list] = mapped_column(JSON, nullable=False)


class ApiDefinitionFollower(Base):
    """接口定义关注人（D333，审计 A23）：真相是「这一行在不在」，不建 followed 冗余列。

    形状与 `FunctionalCaseFollower`（D234）/ `plan_follower`（D231）逐字同构：复合主键
    (definition_id, user_id) 保证一人一条，`project_id` 冗余带索引是给「只看我关注的」
    那条列表 SQL 直接按项目过滤。**无外键**（全仓纪律），级联写在 `api_definition_purge`
    里显式删；软删（回收站）不清关注——恢复后关注还在，与功能用例同款。
    """

    __tablename__ = "api_definition_follower"

    definition_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    project_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(
        UtcDateTime(), nullable=False, default=lambda: datetime.now(UTC))


class ApiCaseFollower(Base):
    """接口用例关注人（D333）：与 `ApiDefinitionFollower` 同形，挂的是用例。

    定义与用例各一张表而不是 `object_type` 一列顶两类：与本仓既有关注表一致，
    且级联各归各的删除服务（用例单独彻底删除时不该牵连同定义的关注行）。
    """

    __tablename__ = "api_case_follower"

    case_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    project_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(
        UtcDateTime(), nullable=False, default=lambda: datetime.now(UTC))
