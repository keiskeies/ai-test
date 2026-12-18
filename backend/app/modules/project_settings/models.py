"""项目设置模型（D199）：应用开关与误报规则。

应用开关是一张 (project_id, key) 覆盖表：没有行 = 用代码里的默认值；有行 = 项目显式开关。
误报规则用于把已知失败标成误报（消费者后续接执行/报告）。
"""
from __future__ import annotations

from datetime import datetime

from sqlalchemy import Boolean, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, ProjectScopedMixin, TimestampMixin, UtcDateTime, new_id

APPLICATIONS: tuple[dict, ...] = (
    # 每一项都必须有真消费方（D318 的裁定依据）：开关的 description 是对用户的承诺，
    # 画在设置页上却没人读它 = 假控件。逐条落点：
    #   functional.re_review → functional/services.py（编辑后置重新提审）
    #   api.test / ui.test / testplan.enable / mock.enable → 侧栏菜单（web/src/layout/navMenu.tsx LEAF_APP）
    #   share.enable → 分享钮隐藏 + share_link_create 的 409 application_disabled
    #   minder.enable → 功能用例页的「脑图」视图档
    # 原「bug.sync 缺陷三方同步」已删（D318）：本平台没有 Jira/禅道 同步器，也没有
    # 缺陷平台绑定入口（口径同 2026-11-24「没有第三方同步就没有写入方，不做死列」）。
    # 留着一个打开也没人读的开关，等于替一个不存在的功能作承诺。
    {"key": "functional.re_review", "group": "测试跟踪", "label": "用例编辑后自动重审",
     "default": True, "description": "名称/描述实际变化时，把该用例在所有评审里置为重新提审"},
    {"key": "api.test", "group": "接口测试", "label": "接口测试",
     "default": True, "description": "项目菜单显示接口定义/用例/场景"},
    {"key": "ui.test", "group": "UI 测试", "label": "UI 测试",
     "default": True, "description": "项目菜单显示元素库/UI 用例"},
    {"key": "testplan.enable", "group": "测试跟踪", "label": "测试计划",
     "default": True, "description": "项目菜单显示测试计划"},
    {"key": "mock.enable", "group": "接口测试", "label": "API Mock",
     "default": False, "description": "项目菜单显示 Mock 服务"},
    {"key": "share.enable", "group": "协作", "label": "分享链接",
     "default": False, "description": "允许生成报告/文档分享链接（关闭不影响已建好的链接）"},
    {"key": "minder.enable", "group": "测试跟踪", "label": "用例脑图",
     "default": False, "description": "用例库脑图入口"},
)
APP_BY_KEY = {a["key"]: a for a in APPLICATIONS}


class ProjectApplication(Base):
    __tablename__ = "project_application"

    project_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(UtcDateTime(), nullable=False)


class FakeError(ProjectScopedMixin, TimestampMixin, Base):
    """误报规则库（D325 起有真消费方）：执行核经 shared/fake_error.py 读它。

    执行期判定链：环境开关（env config.fake_error）→ 本表启用的规则 → 命中的规则名
    记进 RunResult.fake_error → execution.save_run 定 run_record.status。
    消费者是 api_test 的接口执行与场景引擎的 http 步骤，不是「后续」。
    """

    __tablename__ = "fake_error"
    __table_args__ = (
        UniqueConstraint("project_id", "name", name="uq_fake_error_project_name"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    pattern: Mapped[str] = mapped_column(String(500), nullable=False)
    # 主体轴（0070）：拿响应哪一段去比。默认 any＝码+头+体拼合，让 0035 建的旧规则继续生效。
    subject: Mapped[str] = mapped_column(String(16), nullable=False, default="any")
    match_type: Mapped[str] = mapped_column(String(16), nullable=False, default="contains")
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)


SCRIPT_LANGUAGES: tuple[str, ...] = ("python", "javascript", "groovy", "shell")


class PublicScript(ProjectScopedMixin, TimestampMixin, Base):
    """公共脚本（C2）：可复用脚本库；内容更新时 version+1。"""

    __tablename__ = "public_script"
    __table_args__ = (
        UniqueConstraint("project_id", "name", name="uq_public_script_project_name"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    language: Mapped[str] = mapped_column(String(24), nullable=False, default="python")
    content: Mapped[str] = mapped_column(Text, nullable=False)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    # D639 P1：标签（逗号串，口径见 app/shared/tags.py；列宽 500 对齐 filelib）。
    tags: Mapped[str | None] = mapped_column(String(500), nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
