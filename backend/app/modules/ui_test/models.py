"""UI 测试资产模型（§4.4 + 计划 T2）：UiModule + UiElement + UiCase。

三表同族于 scenario/api_test：软删两态（R53）、project 内同名唯一、无外键（全库无外键，
级联显式编码）。ui_module 是 R99 的第三棵树——独立于 api_module / scenario_module，
因为权限点与引用完整性不共享（接口的模块回收不该动到元素）。

元素是**扁平命名空间**（uq_ui_element_project_name 不含 module_id）：§11.5.4 的列表没有
「同模块可同名」的迹象，而引用检测要按名字找人——同名跨模块会让 409 的引用清单变成谜题。
"""
from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import JSON, Boolean, DateTime, Integer, SmallInteger, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, ProjectScopedMixin, TimestampMixin, UtcDateTime, new_id

PRIORITIES = ("P0", "P1", "P2", "P3")

# 软删两态，与场景/接口同族（R53）
STATUS_NORMAL = "normal"
STATUS_RECYCLED = "recycled"

# 定位器词表：一期 5 种（R100 / D2）为前 5 个，顺序不变以兼容历史数据与下拉顺序；
# 2026-12 对齐 MeterSphere 的 11 种定位类型（UiElementExcelDataCn.java）：在其基础上
# 保留本地既有的 text（Playwright 文本引擎），追加 7 种。小写下划线形式入库（与全站
# 词表一致）；唯一真值在这里，commands.ELEMENT_TYPES 是别名，执行核 _selector 有分支，
# schema pattern、前端 commands.ts / ElementPicker / CommandParams 全部从这份词表长。
LOCATOR_TYPES = (
    "id", "css", "xpath", "text", "name",
    "class_name", "tag_name", "link_text", "partial_link_text", "label", "value", "index",
)


class UiModule(ProjectScopedMixin, TimestampMixin, Base):
    """元素/用例的模块树（R99 第三棵树，权限与引用完整性独立）。"""

    __tablename__ = "ui_module"
    __table_args__ = (UniqueConstraint("project_id", "parent_id", "name", name="uq_ui_module_parent_name"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    parent_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    sort: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default=STATUS_NORMAL)
    # 根层（parent_id IS NULL）重名 DB 管不住：MySQL 唯一键不判等 NULL，服务层自查
    # （照 0016 的原话，别在这里假称约束覆盖了根层）。


class UiElement(ProjectScopedMixin, TimestampMixin, Base):
    """页面元素（§4.4）：一个定位器 + 一个人类可读名，被 UI 用例按 id 引用。"""

    __tablename__ = "ui_element"
    __table_args__ = (UniqueConstraint("project_id", "name", name="uq_ui_element_project_name"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    # 不设外键（全库无外键）：模块回收不删元素，模块彻底删除后 module_id 置 None
    module_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    locator_type: Mapped[str] = mapped_column(String(16), nullable=False)  # LOCATOR_TYPES 之一
    locator: Mapped[str] = mapped_column(String(500), nullable=False)
    comment: Mapped[str | None] = mapped_column(String(500), nullable=True)
    owner_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    # 两列都必须建：visibility.py 读的是 getattr(row, "project_public", True)，
    # 漏建不报错而等于「每一行都公开」——那是静默失效，test_ui_models 钉着。
    project_public: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default=STATUS_NORMAL)
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    # 2026-12-11：列表拖拽排序位（0 = 从未排过，列表 ORDER BY 把它排到最后）。
    sort: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")


class UiSuite(ProjectScopedMixin, TimestampMixin, Base):
    """UI 套件（0094，计划 6.3 / G04）：把若干 UI 用例编成一组按序执行。

    计划把这张表标为「可选，先不做」，但同一份计划又给 ui_case 加了 `suite_id`——
    指向不存在容器的指针是死指针（能写不能读，正是本仓「有 schema 没写入方」判据
    禁的病）。二选一里选了建表：套件本身是 MS 的一等对象（场景视图的分组单位），
    不是可有可无的装饰。

    没有 module_id：用例自己带 module_id 定位模块树，套件是「跨模块的一条执行编组」，
    再挂模块会让一棵套件树和一棵用例树互相矛盾（同一用例经两条路径归属两个模块）。
    `status` 词表跟 ui_module（normal/recycled）：分组容器的回收站语义跟模块走，
    不跟用例走（用例回收是「这条不测了」，容器回收是「这组不看了」，组内用例不动）。
    """

    __tablename__ = "ui_suite"
    __table_args__ = (UniqueConstraint("project_id", "name", name="uq_ui_suite_project_name"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default=STATUS_NORMAL, server_default=STATUS_NORMAL)
    sort: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)


class UiCase(ProjectScopedMixin, TimestampMixin, Base):
    """UI 用例（§4.4 + §11.5.4）：一条扁平的命令列表（§7.2 协议）+ 执行元信息。"""

    __tablename__ = "ui_case"
    __table_args__ = (UniqueConstraint("project_id", "name", name="uq_ui_case_project_name"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    module_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    # 2026-12-11：列表拖拽排序位（0 = 从未排过，列表 ORDER BY 把它排到最后）。
    sort: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    priority: Mapped[str] = mapped_column(String(4), nullable=False, default="P2")
    # §11.5.4 列表有「启用」列：停用的用例在场景里跳过执行（与 1B 的 disable 同语义）
    enabled: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=1)
    steps: Mapped[list] = mapped_column(JSON, nullable=False)  # §7.2 命令数组（扁平，无树）
    env_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    owner_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    project_public: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default=STATUS_NORMAL)
    step_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)  # 冗余计数，列表不 N+1
    last_run_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    last_run_status: Mapped[str | None] = mapped_column(String(16), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    # R104：**没有 version**（不做乐观锁，与 ApiCase 对齐）。加它要走批次决定，
    # tests/test_ui_models.py::test_ui_case_has_no_version_column 钉着这条决定。
    # ── 0094 场景化增列（计划 D4 / G04–G06）──────────────────────────────
    # 浏览器词表 = 执行器真相：execution/ui_core.py 只起 chromium，browser_channel
    # 只认 ""/chrome/msedge。存 firefox 的用例永远跑不起来——一列装着执行器拒绝的值
    # 就是撒谎的列。所以这里不照抄 MS 的 firefox/safari 全集，只开执行器支持的三个。
    # 解析规则（§L15 裁定 B，单一真相源在 debug_services._exec_profile）：
    # chromium→""（内置引擎）、chrome/msedge→原值当 channel、NULL→跟随全局
    # settings.ui_browser_channel。前端手抄同一词表（web/src/api/uiSuite.ts）。
    browser: Mapped[str | None] = mapped_column(String(16), nullable=True)
    # 性能模式（§L15 裁定 A）：为真 = 执行时跳过**自动**取证（命令失败自动截图/DOM、
    # 整案终态截图，见 execution/ui_core.py 的 auto_capture 闸）；用户自己写的
    # screenshot 命令是测试内容，照常执行。旧注释里"不存 trace、不等稳定"是执行核
    # 里不存在的行为，已删（D10：注释也不许撒谎）。不承诺提速幅度——没实测过。
    # 默认关：关是既有行为，存量行的 0 是真话而不是「未知」。
    performance_mode: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="0"
    )
    # 场景级变量（名字→值），执行时喂给 §7.2 命令的参数插值。NULL = 没定义变量，
    # 与 {} 有别：前者是「从未配过」，后者是「配过且清空」。
    variables: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # 所属套件（ui_suite.id）。可空：套件是可选的分组，裸用例继续存在。
    suite_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    # 0134：标签（字符串数组）。NULL = 没打过标签，与 []（打过且清空）两态可分辨。
    tags: Mapped[list | None] = mapped_column(JSON, nullable=True)


class UiScenario(ProjectScopedMixin, TimestampMixin, Base):
    """UI 场景实体（0110，设计文档 §4.7）：多步骤组合 + 环境 + 变量，一次执行一份报告。

    与 ui_case（扁平命令列表）、ui_suite（纯分组）并列的第三个 UI 一等对象。区别在执行语义：
    ui_case 是「一条命令列表跑一遍」，ui_scenario 是「把多条步骤组合起来、带自己的环境与变量、
    跑一次出一份报告」（对齐 MeterSphere 同名实体）。

    steps 与 ui_case.steps 同款扁平命令列表（§7.2 协议），**不是**画布 DAG——UI 场景的步骤仍是
    顺序命令，组合体现在「一个场景多步、可引用环境/变量」，不引入 scenario 的 node/edge 图。
    version 是**场景内容版本号**（每次保存 +1），不是乐观锁令牌——R104「ui_case 无 version」
    的决定钉在 test_ui_models.py，与本表无关。
    """

    __tablename__ = "ui_scenario"
    __table_args__ = (UniqueConstraint("project_id", "name", name="uq_ui_scenario_project_name"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    module_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    # §7.2 命令数组（扁平，无树），与 ui_case.steps 同款。
    steps: Mapped[list] = mapped_column(JSON, nullable=False)
    # 场景级变量（名字→值），执行时喂给步骤的参数插值。NULL = 从未配过，与 {}（配过且清空）有别。
    variables: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # 场景级环境映射（MS 同名 environment_json）。一期只落列不消费：执行核今天读 run 级 env_id，
    # 环境映射的执行语义留给后续批次。
    environment_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    env_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    priority: Mapped[str] = mapped_column(String(4), nullable=False, default="P2")
    enabled: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=1)
    owner_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    project_public: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default=STATUS_NORMAL)
    step_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)  # 冗余计数，列表不 N+1
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)  # 内容版本号，保存 +1（非乐观锁）
    last_run_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    last_run_status: Mapped[str | None] = mapped_column(String(16), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    # 0134：标签（字符串数组）。NULL = 没打过标签，与 []（打过且清空）两态可分辨。
    tags: Mapped[list | None] = mapped_column(JSON, nullable=True)


class UiReportMeta(ProjectScopedMixin, TimestampMixin, Base):
    """UI 报告人工补充信息（2026-12 / 迁移 0128）：目前只有「报告总结」。

    为什么单开一张表而不是给 run_record 加列：run_record 属于 execution 域（不可变执行
    事实，P1-5 裁定 D 连物理删都不做），报告总结是 UI 报告页的人工作注记，写腿与读腿都
    在 ui_test 域；分表不碰执行域表结构，也不把「可以改的总结」混进「不可变的执行快照」
    （§14 自包含口径）。主键 = run_id（一条 run 至多一条总结，upsert）；project_id 留在
    本表用于跨项目请求隔离，不 join run_record 判断归属之外的用途。
    """

    __tablename__ = "ui_report_meta"

    run_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)


class UiElementLog(ProjectScopedMixin, Base):
    """元素操作日志 + 版本快照（0134）。

    每次写操作落一行：version_no 按元素递增（1 起），snapshot 是操作后的可编辑字段副本
    （name / locator_type / locator / comment / module_id / project_public）。`action` 词表：
    create / update / copy / delete / restore / purge / import / batch_edit / batch_copy /
    excel_import / restore_version。没有外键（全仓纪律）——彻底删除元素后日志保留为历史事实。
    """

    __tablename__ = "ui_element_log"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    element_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    version_no: Mapped[int] = mapped_column(Integer, nullable=False)
    action: Mapped[str] = mapped_column(String(32), nullable=False)
    snapshot: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    actor_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    actor_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        UtcDateTime(), nullable=False, default=lambda: datetime.now(UTC))


class UiScenarioVersion(ProjectScopedMixin, Base):
    """UI 场景版本快照（0134）。

    version_no 与 ui_scenario.version 同号（每次保存 +1）；snapshot 是当时的可编辑字段副本
    （name / priority / enabled / steps / variables / environment_json / env_id / module_id /
    tags）。action 词表：create / save / copy / restore_version。无外键；场景彻底删除后快照
    保留为历史事实（与 perf_case_version 同口径）。
    """

    __tablename__ = "ui_scenario_version"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    scenario_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    version_no: Mapped[int] = mapped_column(Integer, nullable=False)
    action: Mapped[str] = mapped_column(String(32), nullable=False, default="save",
                                        server_default="save")
    snapshot: Mapped[dict] = mapped_column(JSON, nullable=False)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    created_by_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        UtcDateTime(), nullable=False, default=lambda: datetime.now(UTC))
