"""文件库 / 附件域（D195）。

**一张内容表 + 一张仓库条目表 + 一张链接表**，替代 MS 的三套附件模型
（file_association / bug_local_attachment / functional_case_attachment，取证 §6 第 1 条）：

- `file_blob`：内容寻址（project + sha256 唯一），同一份字节在同一项目只落一次盘。
  仓库文件、缺陷/用例附件、富文本贴图都指向它。
- `file_folder` + `file_entry`：项目文件库的目录树与条目（可有多版本，v1 即 root）。
- `file_link`：附件/富文本链接（target_type + target_id + blob + role），硬删。

删除语义：仓库条目软删（回收站），附件链接硬删；两者删除后都做 blob 引用计数，
零引用才删盘上字节（不留下 MS 的死链 200 空体，取证 §6 第 4 条）。
"""
from __future__ import annotations

from datetime import datetime

from sqlalchemy import Boolean, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, ProjectScopedMixin, TimestampMixin, UtcDateTime, new_id

STATUS_NORMAL = "normal"
STATUS_RECYCLED = "recycled"
# 0132：附件/关联目标扩到跨用例类型（MS FileAssociationType：API/CASE/SCENARIO/TEST_CASE，
# 加上本仓的缺陷与性能用例）。存量行只有 bug/functional_case，新值只扩不缩。
# 2026-12-12：ui_scenario 接入附件（复用既有 file_link.target_type 字符串列，无新表/新列；
# 权限与审计沿用 file_attachment_* 三服务）。
TARGET_TYPES: tuple[str, ...] = (
    "bug", "functional_case", "api_definition", "api_case", "scenario", "perf_case",
    "ui_scenario")
LINK_ROLES: tuple[str, ...] = ("attachment", "richtext")
MODULE_TYPES: tuple[str, ...] = ("folder", "repository")


class FileBlob(Base):
    __tablename__ = "file_blob"
    __table_args__ = (
        UniqueConstraint("project_id", "sha256", name="uq_file_blob_project_sha"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    project_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    size: Mapped[int] = mapped_column(Integer, nullable=False)
    mime: Mapped[str] = mapped_column(String(255), nullable=False)
    original_name: Mapped[str] = mapped_column(String(255), nullable=False)
    storage_key: Mapped[str] = mapped_column(String(500), nullable=False)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime(), nullable=False)


class FileFolder(ProjectScopedMixin, TimestampMixin, Base):
    __tablename__ = "file_folder"
    __table_args__ = (
        UniqueConstraint("project_id", "parent_id", "name", name="uq_file_folder_parent_name"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    parent_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    sort: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default=STATUS_NORMAL)
    # 0132（MS FileModuleDialog / FileModule）：模块类型 = 普通目录 / Git 仓库。
    # repository_token 用 core.security.enc_key 加密落库，出参只给 has_repository_token，
    # 绝不回显明文（与 notify_channel config 同口径）。
    module_type: Mapped[str] = mapped_column(String(16), nullable=False, default="folder",
                                             server_default="folder")
    repository_path: Mapped[str | None] = mapped_column(String(500), nullable=True)
    repository_username: Mapped[str | None] = mapped_column(String(200), nullable=True)
    repository_token: Mapped[str | None] = mapped_column(String(500), nullable=True)
    repository_desc: Mapped[str | None] = mapped_column(Text, nullable=True)


class FileEntry(ProjectScopedMixin, TimestampMixin, Base):
    """项目文件库条目（仓库文件）。`root_id/version/is_latest` 给将来的重传版本留位。"""

    __tablename__ = "file_entry"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    folder_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    blob_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    tags: Mapped[str | None] = mapped_column(String(500), nullable=True)
    root_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    is_latest: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default=STATUS_NORMAL, index=True)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    # 2026-12-11：列表拖拽排序位（0 = 从未排过，列表 ORDER BY 把它排到最后）。
    sort: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    # 0132：JAR 加载开关（MS FileMetadata.loadJar；公共脚本引擎加载 JAR 的资格位）与
    # Git 来源元数据（分支/仓库内路径/commitId/commitMessage；非 Git 来源一律 NULL）。
    load_jar: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="0")
    git_branch: Mapped[str | None] = mapped_column(String(200), nullable=True)
    git_path: Mapped[str | None] = mapped_column(String(500), nullable=True)
    git_commit_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    git_commit_message: Mapped[str | None] = mapped_column(String(500), nullable=True)


class FileLink(Base):
    """附件/富文本链接。硬删；同一 target+blob+role 只一条。"""

    __tablename__ = "file_link"
    __table_args__ = (
        UniqueConstraint("target_type", "target_id", "blob_id", "role",
                         name="uq_file_link_target_blob_role"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    project_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    target_type: Mapped[str] = mapped_column(String(24), nullable=False, index=True)
    target_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    blob_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    role: Mapped[str] = mapped_column(String(16), nullable=False, default="attachment")
    display_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime(), nullable=False)


class FileCommit(TimestampMixin, Base):
    """Git 仓库模块拉取下来的提交历史（0132）。

    每次 pull 记录一条（同一 commit 不重复记）；`(project_id, folder_id, commit_id)` 唯一。
    非 Git 来源的仓库没有行——不编造 commit。
    """

    __tablename__ = "file_commit"
    __table_args__ = (
        UniqueConstraint("project_id", "folder_id", "commit_id", name="uq_file_commit_folder_commit"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    project_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    folder_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    commit_id: Mapped[str] = mapped_column(String(64), nullable=False)
    message: Mapped[str | None] = mapped_column(String(500), nullable=True)
    author: Mapped[str | None] = mapped_column(String(200), nullable=True)
    committed_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
