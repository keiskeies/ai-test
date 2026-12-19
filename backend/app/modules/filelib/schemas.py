"""文件库 / 附件 schemas（D195）。"""
from __future__ import annotations

from datetime import UTC, datetime

from pydantic import BaseModel, Field

from app.modules.filelib.models import LINK_ROLES, MODULE_TYPES, TARGET_TYPES

_TARGET_PATTERN = "^(" + "|".join(TARGET_TYPES) + ")$"
_ROLE_PATTERN = "^(" + "|".join(LINK_ROLES) + ")$"
_MODULE_TYPE_PATTERN = "^(" + "|".join(MODULE_TYPES) + ")$"


def iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    return (dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt).isoformat()


# ══════════ 目录树 ══════════
class FolderNode(BaseModel):
    id: str
    parent_id: str | None = None
    name: str
    sort: int = 0
    status: str = "normal"
    module_type: str = "folder"
    repository_path: str | None = None
    repository_username: str | None = None
    repository_desc: str | None = None
    # 明文 token 永不回显；只给「配没配」。
    has_repository_token: bool = False
    file_count: int = 0
    children: list[FolderNode] = []


class FolderTreeIn(BaseModel):
    project_id: str
    include_recycled: bool = False


class FolderTreeOut(BaseModel):
    tree: list[FolderNode] = []
    recycled: list[FolderNode] = []


class FolderCreateIn(BaseModel):
    project_id: str
    parent_id: str | None = None
    name: str = Field(min_length=1, max_length=200)
    sort: int = 0
    module_type: str = Field(default="folder", pattern=_MODULE_TYPE_PATTERN)
    repository_path: str | None = Field(default=None, max_length=500)
    repository_username: str | None = Field(default=None, max_length=200)
    repository_token: str | None = Field(default=None, max_length=1000)
    repository_desc: str | None = None


class FolderUpdateIn(BaseModel):
    project_id: str
    folder_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    sort: int | None = None
    parent_id: str | None = None
    parent_set: bool = False
    module_type: str | None = Field(default=None, pattern=_MODULE_TYPE_PATTERN)
    repository_path: str | None = Field(default=None, max_length=500)
    repository_path_set: bool = False
    repository_username: str | None = Field(default=None, max_length=200)
    repository_username_set: bool = False
    repository_token: str | None = Field(default=None, max_length=1000)
    repository_token_set: bool = False
    repository_desc: str | None = None
    repository_desc_set: bool = False


class FolderGetIn(BaseModel):
    project_id: str
    folder_id: str


class FolderPurgeIn(BaseModel):
    project_id: str
    folder_id: str
    confirm_name: str = Field(min_length=1, max_length=200)


class FolderPurgeOut(BaseModel):
    ok: bool = True
    purged_folders: int = 0


# ══════════ 仓库文件 ══════════
class FileBlobOut(BaseModel):
    id: str
    sha256: str
    size: int
    mime: str
    original_name: str
    created_at: str | None = None


class FileEntryOut(BaseModel):
    id: str
    project_id: str
    folder_id: str | None = None
    name: str
    description: str | None = None
    tags: list[str] = []
    version: int = 1
    is_latest: bool = True
    recycled: bool = False
    blob: FileBlobOut
    load_jar: bool = False
    git_branch: str | None = None
    git_path: str | None = None
    git_commit_id: str | None = None
    git_commit_message: str | None = None
    created_by: str | None = None
    created_by_name: str | None = None
    created_at: str | None = None
    updated_at: str | None = None


class FileListIn(BaseModel):
    project_id: str
    folder_id: str | None = None
    unfiled_only: bool = False
    keyword: str | None = Field(default=None, max_length=255)
    recycled: bool = False
    # 0132（MS MyFile 快捷节点）：只列我上传的文件。
    mine: bool = False
    # D222：高级搜索条件组（JSON 串，形状见 shared/filter_registry）。与 folder_id /
    # unfiled_only / keyword / recycled 这些顶层轴并行 AND；None 或空串 = 没筛选。
    filter: str | None = None
    current: int = Field(default=1, ge=1)
    size: int = Field(default=20, ge=1, le=200)


class FileGetIn(BaseModel):
    project_id: str
    file_id: str


# ══════════ 版本历史（D639 ⑥：file_entry.root_id/version/is_latest 的读取面）══════════
# 对齐 MS FileRepositoryController 的两个口（只读参照，实现自己写）：
# · GET /file/repository/fileVersion/{refId} → 本仓 GET /files/{file_id}/versions
#   （refId 语义 = 本仓 root_id：同根的所有版本行，按 version 倒序）。
# · MS 的版本行带 commitId/commitMessage（Git attachInfo 解析）；本仓没有 Git 存储，
#   版本行的可观测事实是「谁在什么时候传了哪份内容」——出参如实给 version/上传人/
#   时间/大小，不编造 commit 字段。
class FileVersionListIn(BaseModel):
    project_id: str
    file_id: str


class FileVersionOut(BaseModel):
    id: str
    version: int
    is_latest: bool
    name: str
    size: int
    mime: str
    git_branch: str | None = None
    git_commit_id: str | None = None
    git_commit_message: str | None = None
    created_by: str | None = None
    created_by_name: str | None = None
    created_at: str | None = None


class FileVersionListOut(BaseModel):
    items: list[FileVersionOut] = []


# ══════════ 用例反向引用（D639 ⑥：file_link 的读面）══════════
# 对齐 MS POST /file/repository/relevance/case/{refId}：给一个文件，反查哪些用例
# 挂了它。MS 按 refId 聚合全部版本再查关联；本仓 file_link 挂在 blob 上，
# 所以「这个文件」= 同根全部版本的所有 blob（版本升级换新 blob，旧版本引用不断）。
class FileRelevanceCaseIn(BaseModel):
    project_id: str
    file_id: str


class FileRelevanceCaseOut(BaseModel):
    """一条引用 = 一个用例 + 它挂的文件版本。case 可能已被回收（status=recycled），
    如实带出 status 让前端显形，不静默过滤。"""
    link_id: str
    case_id: str
    target_type: str = "functional_case"
    case_num: int | None = None
    case_name: str | None = None
    case_status: str | None = None
    file_version: int
    file_commit_id: str | None = None


class FileRelevancePullIn(BaseModel):
    """PULL（MS case/version/update/{refId}）：把某文件根上旧版本的关联迁到最新版本。"""
    project_id: str
    file_id: str
    target_types: list[str] = []


class FileRelevancePullOut(BaseModel):
    ok: bool = True
    updated: int = 0
    merged: int = 0


class FileRelevanceCaseListOut(BaseModel):
    items: list[FileRelevanceCaseOut] = []


class FileUpdateIn(BaseModel):
    project_id: str
    file_id: str
    name: str | None = Field(default=None, min_length=1, max_length=255)
    description: str | None = None
    tags: list[str] | None = None
    folder_id: str | None = None
    folder_set: bool = False
    load_jar: bool | None = None


class FilePurgeIn(BaseModel):
    project_id: str
    file_id: str
    confirm_name: str = Field(min_length=1, max_length=255)


# ══════════ 批量动作（D681）══════════
# 做哪几个动作由 MeterSphere 2.10 实际有什么决定，不按猜测铺：
# 文件库的批量**变更**端点一共 3 个——`POST /file/metadata/delete/batch`（批量删，
# FileMetadataController.java:88-92）、`POST /file/metadata/move`（批量移到目录，同文件
# :99-104）、`POST /file/module/delete`（批量删目录，FileModuleController.java:53-58）；
# 批量权限位也只有 BATCH+DELETE / BATCH+MOVE / BATCH+DOWNLOAD 三个
# （project-management/backend/src/main/resources/permission.json 的 124/129/134 行）。
# 另一个批量端点 `POST /file/metadata/download/zip` 是打包下载（流式返回），按本模块分工
# 属于 routes.py 的裸路由（services.py 文件头：「上传/下载不是 @service」），本次不碰。
#
# **MS 没有、我方这一轮也不提供的**：批量恢复、批量改标签、批量改权限位。MS 的文件库连
# 回收站都没有——`file_metadata` 没有 status/recycle 列（domain/FileMetadata.java 的字段里
# 只有 latest/refId，没有删除位），删除是一层硬删，「恢复」在它那里无从存在；
# `/file/metadata/update` 只吃单条，没有批量改 tags 的口。
# 我方把删除做成了两层（回收 + 彻底删除），所以 MS 那一个 delete/batch 对应到我方是
# **两个**口：回收（可逆的那半，必须有，否则「批量删除」直接不可逆）与彻底删除
# （MS 那一档的语义）。批量恢复是我方独有的缺口，本轮不做，已在交付报告里单独提出。
#
# 与 MS 形状不同的三处（都是它的缺陷，逐条见各服务注释）：
# 1. 批量是**全有或全无**：MS 的 deleteBatch 所在类没有 @Transactional，第 k 条炸了
#    前 k-1 条已经删掉（FileMetadataService.java:221-227 是个 forEach）。
# 2. **跨项目/不存在/状态不对的 id 一律 404 并把 id 带进 details**：MS 的 move 那条
#    UPDATE 连 project_id 条件都没有（BaseFileMetadataMapper.xml:144-150）。
# 3. 重复 id 直接 422，不静默吞。

# 单次批量上限 200，依据是**同模块已有批量口的同量级上界**：`FileListIn.size` 的 `le=200`
# （列表一页最多 200 行，批量就是「把这一页勾满」）与下面 `AttachmentLinkIn.blob_ids` 的
# `max_length=200`。不另起一个凭空的数字。
_BATCH_MAX = 200


class FileBatchMoveIn(BaseModel):
    """批量移动到目录。`folder_id=null` = 移到未分类。

    **这里刻意不像 `FileUpdateIn` 那样配一个 `folder_set` 开关**，不是疏忽：
    单条 PATCH 有其他轴可改，所以「这个字段没出现」必须能表示「别动目录」；
    批量移动只有这一根轴，「没出现」只能表示**调用方忘了说要搬到哪**——那是入参错，
    不是「搬到未分类」，也不该是一次什么都没搬的 200。
    所以 `folder_id` 是**必填**（无默认值）：Pydantic 对必填字段天然分得开
    「缺这个键」（422 field required）与「显式传 null」（合法，含义是未分类）。
    配了开关反而危险：`folder_set` 漏传时 `folder_id` 取默认 None，
    一句 `r.folder_id = folder_id` 就把整批文件悄悄搬到未分类——本仓最讨厌的那种静默改动。
    """

    project_id: str
    file_ids: list[str] = Field(min_length=1, max_length=_BATCH_MAX)
    folder_id: str | None


class FileBatchDeleteIn(BaseModel):
    """批量放入回收站的入参（MS 的 delete/batch 只收 id 列表；我方多带一条项目轴做归属判定）。

    重复 id 由服务层 422 拒掉（对齐 `api_definition_batch_move`）：不静默吞重复——
    「我以为我动了两个」和「其实只有一个」是两件不同的事，得让用户看见。
    """

    project_id: str
    file_ids: list[str] = Field(min_length=1, max_length=_BATCH_MAX)


class FileBatchPurgeIn(BaseModel):
    """批量彻底删除：`file_ids` 与 `confirm_names` 长度必须一致且逐位对齐。

    **为什么有确认串**：单条 `file_purge` 要求逐字敲文件名（services.file_purge 的
    `confirm_name`）。批量口若没这道闸，「彻底删除」就变成勾一下再点一下按钮就没了的
    操作，比单条更草率，而它一次能删的量比单条大得多——闸只该更硬。
    一句共同文案删掉 N 个不同名字的文件仍然弱于单条，所以名字逐位传、服务端逐个比对，
    对不上就 409 并把**是哪几个**对不上带回去。
    """

    project_id: str
    file_ids: list[str] = Field(min_length=1, max_length=_BATCH_MAX)
    confirm_names: list[str] = Field(min_length=1, max_length=_BATCH_MAX)


class FileFolderBatchDeleteIn(BaseModel):
    project_id: str
    folder_ids: list[str] = Field(min_length=1, max_length=_BATCH_MAX)


class FileBatchOut(BaseModel):
    """批量回执：`affected` = 真正被改动的行数。

    全有或全无的语义下它要么等于去重后的 id 数、要么这一次请求整个失败，
    所以这个数永远是「一个都没动」或「你说的那些全动了」二者之一。
    """

    ok: bool = True
    affected: int = 0


# ══════════ 附件链接 ══════════
class AttachmentLinkIn(BaseModel):
    project_id: str
    target_type: str = Field(pattern=_TARGET_PATTERN)
    target_id: str
    blob_ids: list[str] = Field(min_length=1, max_length=200)
    role: str = Field(default="attachment", pattern=_ROLE_PATTERN)
    display_names: dict[str, str] | None = None


class AttachmentLinkOut(BaseModel):
    created: int = 0
    skipped: int = 0


class AttachmentListIn(BaseModel):
    project_id: str
    target_type: str = Field(pattern=_TARGET_PATTERN)
    target_id: str
    role: str = Field(default="attachment", pattern=_ROLE_PATTERN)


class AttachmentOut(BaseModel):
    id: str
    target_type: str
    target_id: str
    role: str
    display_name: str | None = None
    blob: FileBlobOut
    created_by: str | None = None
    created_by_name: str | None = None
    created_at: str | None = None


class AttachmentListOut(BaseModel):
    items: list[AttachmentOut] = []


class TargetPurgeIn(BaseModel):
    project_id: str
    target_type: str = Field(pattern=_TARGET_PATTERN)
    target_id: str


class TargetPurgeOut(BaseModel):
    ok: bool = True
    removed_links: int = 0


class AttachmentDeleteIn(BaseModel):
    project_id: str
    link_id: str


# ══════════ 内部 blob 读取（D397：环境证书配置） ══════════
class BlobGetIn(BaseModel):
    project_id: str
    blob_id: str


class BlobMetaOut(BaseModel):
    id: str
    size: int
    mime: str
    original_name: str
    sha256: str


class BlobContentOut(BaseModel):
    content_b64: str
    size: int

class FileZipIn(BaseModel):
    """批量 ZIP 下载入参（MS /file/metadata/download/zip）。上限同批量口 200。"""
    project_id: str
    file_ids: list[str] = Field(min_length=1, max_length=200)


# ══════════ Git 仓库模块（0132）══════════
class RepositoryConnectIn(BaseModel):
    project_id: str
    folder_id: str | None = None
    repository_path: str | None = Field(default=None, max_length=500)
    repository_username: str | None = Field(default=None, max_length=200)
    repository_token: str | None = Field(default=None, max_length=1000)


class RepositoryConnectOut(BaseModel):
    ok: bool
    branches: list[str] = []
    message: str | None = None


class RepositoryPullIn(BaseModel):
    project_id: str
    folder_id: str
    branch: str | None = Field(default=None, max_length=200)
    git_path: str | None = Field(default=None, max_length=500)


class RepositoryPullOut(BaseModel):
    ok: bool = True
    folder_id: str
    branch: str | None = None
    commit_id: str | None = None
    commit_message: str | None = None
    imported: int = 0
    updated: int = 0


class RepositoryCommitListIn(BaseModel):
    project_id: str
    folder_id: str


class RepositoryCommitOut(BaseModel):
    id: str
    folder_id: str
    commit_id: str
    message: str | None = None
    author: str | None = None
    committed_at: str | None = None
    created_at: str | None = None


class RepositoryCommitListOut(BaseModel):
    items: list[RepositoryCommitOut] = []
