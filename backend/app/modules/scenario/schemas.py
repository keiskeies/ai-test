"""scenario schemas（§11.4.8/§11.4.9）：场景 CRUD + 模块树 + 引用检测 + duplicate/batch_move。"""
from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

from app.modules.scenario.models import PRIORITIES


class OkOut(BaseModel):
    ok: bool = True


# —— 模块树 ——
class ScenarioModuleNode(BaseModel):
    id: str
    parent_id: str | None = None
    name: str
    sort: int = 0
    status: str = "normal"
    count: int = 0  # 直属未回收场景数（含私有可见性过滤）
    children: list[ScenarioModuleNode] = []


class ScenarioModuleTreeIn(BaseModel):
    project_id: str
    include_recycled: bool = False


class ScenarioModuleTreeOut(BaseModel):
    tree: list[ScenarioModuleNode] = []
    recycled: list[ScenarioModuleNode] = []


class ScenarioModuleCreateIn(BaseModel):
    project_id: str
    parent_id: str | None = None
    name: str = Field(min_length=1, max_length=200)
    sort: int = 0


class ScenarioModuleUpdateIn(BaseModel):
    project_id: str
    module_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    sort: int | None = None
    parent_id: str | None = None  # 显式传入（含 null）即移动；缺省=不动父级


class ScenarioModuleDeleteIn(BaseModel):
    project_id: str
    module_id: str


class ScenarioModulePurgeIn(BaseModel):
    project_id: str
    module_id: str
    confirm_name: str = Field(min_length=1, max_length=200)


class ScenarioModulePurgeOut(BaseModel):
    ok: bool = True
    purged_modules: int = 0
    detached_scenarios: int = 0


# —— 场景 CRUD ——
class ScenarioCreateIn(BaseModel):
    project_id: str
    name: str = Field(min_length=1, max_length=200)
    # 0133：基础信息描述 / 场景级公共请求头 / 共享 Cookie / 环境组绑定（均可缺省，
    # 旧调用方一个字不改也照常创建——默认值 = 旧行为）。
    description: str | None = Field(default=None, max_length=1000)
    headers: dict[str, str] = Field(default_factory=dict)
    share_cookie: bool = False
    env_group_id: str | None = None
    module_id: str | None = None
    priority: str = "P2"
    # D284：标签（去空白/去重保序，空 = 无标签；存法见 shared/tags.py）
    tags: list[str] = Field(default_factory=list)
    step_graph: dict = Field(default_factory=lambda: {"version": 1, "nodes": []})
    variables: dict[str, str] = {}
    # D352 参数化类型层：key 同 variables、value＝类型串（"list"/"counter"/"random"/"csv"；
    # 各类型在 run 装配期由对应展开器处理，见 shared/vars，此处只存类型串）
    var_types: dict[str, str] = {}
    fail_fast: bool = True
    max_runtime_ms: int | None = Field(default=None, ge=1000)
    # T20b 公共断言：场景级质量门，执行期对**每一个发出请求的步骤**求值（R88）；空 = 不启用
    common_assertions: list[dict[str, Any]] = Field(default_factory=list)
    # D392（D352 CSV 场景级数据驱动）：N 行循环数据集，{"columns": [...], "rows": [[...]]}。
    # 可空：None/不传＝无数据集＝既有单趟行为（零 422 陷阱）；run 装配期喂 run_graph 的 tree_dataset。
    tree_dataset: dict | None = None
    env_id: str | None = None
    version_id: str | None = None
    project_public: bool = True

    @field_validator("priority")
    @classmethod
    def _p(cls, v: str) -> str:
        if v not in PRIORITIES:
            raise ValueError("优先级必须是 P0-P3")
        return v


class ScenarioUpdateIn(BaseModel):
    project_id: str
    scenario_id: str
    version: int = Field(ge=1)  # 乐观锁：不匹配 → 409 conflict + current_version
    name: str | None = Field(default=None, min_length=1, max_length=200)
    # 0133：基础信息编辑（对齐 MS 场景编辑器左栏）。description 走显式声明位
    # （None = 不改、description_set=True + null/"" = 清空）；headers 同 variables 整体覆盖
    # （None = 不改、{} = 清空）；share_cookie 用 bool | None（None = 不改）。
    description: str | None = Field(default=None, max_length=1000)
    description_set: bool = False
    headers: dict[str, str] | None = None
    share_cookie: bool | None = None
    env_group_id: str | None = None
    env_group_set: bool = False
    priority: str | None = None
    # D284：标签三态——None = 不改、[] = 清空、带值 = 覆盖（与 api/functional 同款）
    tags: list[str] | None = None
    module_id: str | None = None
    module_set: bool = False  # 显式声明改绑/解绑模块（module_id 可为 null）
    step_graph: dict | None = None
    variables: dict[str, str] | None = None
    # D352：None = 不改；带值 = 覆盖整个类型层（与 variables 同款整体覆盖，不做逐 key 合并）
    var_types: dict[str, str] | None = None
    fail_fast: bool | None = None
    max_runtime_ms: int | None = Field(default=None, ge=1000)
    max_runtime_set: bool = False  # 显式声明改/清执行超时
    # T20b 公共断言：与 max_runtime_set 同款显式声明位——None 只表示「不改」，
    # 清空必须 common_assertions_set=True + common_assertions=[]（不许一值两义）。
    common_assertions: list[dict[str, Any]] | None = None
    common_assertions_set: bool = False
    # D392（D352 CSV 场景级数据驱动）：三态同 common_assertions——None 只表示「不改」，
    # 清空必须 tree_dataset_set=True + tree_dataset=None（不许一值两义）。
    tree_dataset: dict | None = None
    tree_dataset_set: bool = False
    env_id: str | None = None
    env_set: bool = False
    # D295：版本三态（version_set=true 时可为 null 清空）
    version_id: str | None = None
    version_set: bool = False
    project_public: bool | None = None

    @field_validator("priority")
    @classmethod
    def _p(cls, v: str | None) -> str | None:
        if v is not None and v not in PRIORITIES:
            raise ValueError("优先级必须是 P0-P3")
        return v


class ScenarioListIn(BaseModel):
    project_id: str
    # 单值 module_id（直属）保留：与 module_ids 并存不互斥，现有调用方（工具入口等）不受影响。
    module_id: str | None = None
    recycled: bool = False
    cursor: str | None = None
    # current（D47-b 步 5b）：页码分页入口，MS 页脚的 {current, pageSize, total} 口径。
    # None = 键集/游标路径（响应形状逐字节不变）；与 cursor 互斥，两者同时到场在 handler 里 400。
    current: int | None = None
    size: int = Field(default=50, ge=1, le=200)
    # module_ids（D47-b 步 5b）：模块 id 集下推到 SQL（此前是前端拉一页回浏览器内存过滤）。
    # 场景树徽标是**直属**计数、前端 ownModuleIds 也只给选中节点自己——两边口径已一致，
    # 这里语义 = 「前端把直属那一个 id 发来」，不做子树展开（子树是另一刀，要业主先裁）。
    # None = 不加这一路；**空列表 = 谁都不匹配**（含 module_id IS NULL 的未分类行），不是「没筛选」。
    module_ids: list[str] | None = Field(
        default=None, description="直属模块 id 集（由前端从树上算好）；[]=不匹配任何行"
    )
    # keyword（D47-b 步 5b）：**只打 name 一列**的包含匹配——现状本地框就只搜 name，
    # 不顺手扩列（那是行为改变）。大小写不敏感来自 utf8mb4_0900_ai_ci（与浏览器
    # toLowerCase 同宽度）；% 与 _ 是字面量（转义复用 shared.filters._like）。全空白 = 没筛选。
    keyword: str | None = Field(default=None, description="名称关键字（大小写不敏感）；全空白=不过滤")
    # D284：标签精确筛选（FIND_IN_SET；全空白 = 不过滤）。与上面几路并行 AND。
    tag: str | None = Field(default=None, max_length=200, description="标签精确筛选；全空白=不过滤")
    # D333：只看我关注的（视图轴）。与 functional 的 followed_by_me 同口径，**故意不进**
    # SCENARIO_LIST_FILTER：它答的是「谁在看」，不是「这条资产是什么」。
    followed_by_me: bool = False
    version_id: str | None = Field(default=None, description="版本筛选；None=不过滤")
    # filter（D214）：D47-a 高级搜索条件组（JSON 串，形状见 shared.filters）。
    # 与 module_id/module_ids/keyword/recycled 并行 AND；字段白名单见 SCENARIO_LIST_FILTER。
    filter: str | None = Field(default=None, description="高级搜索条件组（JSON）；白名单外字段 400")
    # 0133：定时状态快捷筛选（对齐 MS 场景列表 schedule 筛选 open/close/unset）：
    # enabled = 至少有一条启用中的定时任务；disabled = 有任务但没有启用的；none = 未配置任何任务。
    # None = 不过滤。实现走 schedule_task 表名反射（契约 1 零横向 import）。
    schedule_state: str | None = Field(
        default=None, pattern="^(enabled|disabled|none)$",
        description="定时状态筛选：enabled/disabled/none；None=不过滤")


class ScenarioGetIn(BaseModel):
    project_id: str
    scenario_id: str


class ScenarioDeleteIn(BaseModel):
    """D338 ③ 回收站的入参。**不**复用 ScenarioGetIn：那张模子被 get/restore/revisions 共用，
    把破坏性的 force 塞进去等于给三个只读入口各加一个没人读的字段。

    与 api_test 的 CaseDeleteIn 同手感：第一段不带 force 只会 409 并列出引用者（误触不了），
    force=True 是「已经看见清单、确认要连带断掉那些步骤」的第二段。
    """

    project_id: str
    scenario_id: str
    force: bool = False


class ScenarioResolveIn(BaseModel):
    """D338：执行引擎取子场景的入参（与 api_test 的 CaseResolveIn 同族）。"""

    project_id: str
    scenario_id: str


class ScenarioResolveOut(BaseModel):
    """子场景的**可执行**形态：图快照 + 变量层 + 执行策略。

    与 `scenario_get` 的有意分歧（同 CaseResolveOut 与 api_debug 的关系）：这里返回的是
    引擎要的那几样，不是给人看的详情——不含 step_count/关注人/版本号，也不做 live issues
    校验。取不到（已删除/回收/不可见）时一律 not_found 404，由 handler 折成那一步的
    error 明细，而不是让整场执行中断。

    刻意**不含 env_id**：环境是一次 run 的范围（域名/HTTP 配置/前后置脚本只在开跑时解析
    一次挂进 ctx），子场景中途换环境等于一次运行用两份配置。所以子场景自己绑的环境不生效，
    这条限制由画布那一步的提示告诉用户（D338 ④），不在这里留一个没人读的字段。

    也**不含 priority**：优先级是管理属性（列表排序与筛选），执行路径上没有读它的人；
    留着只会让人以为子场景优先级会影响执行。`max_runtime_ms` 则刻意带上又让引擎忽略——
    「时限是一次 run 的范围」这条判定要落在真正跑图的那一层（`h_scenario` 的 docstring），
    字段在这里缺席就等于把口径藏进 schema，改时限语义时没人被提醒。
    """

    scenario_id: str
    scenario_name: str
    step_graph: dict
    variables: dict[str, str] = {}
    var_types: dict[str, str] = {}
    fail_fast: bool = True
    max_runtime_ms: int | None = None
    common_assertions: list[dict[str, Any]] = []


# —— 变更历史（D262）——
class ScenarioRevisionListIn(BaseModel):
    project_id: str
    scenario_id: str
    cursor: str | None = None
    size: int = Field(default=20, ge=1, le=200)


class ScenarioRevisionOut(BaseModel):
    """一行历史：version = 变更后的版本号；changed 是 [{field, before, after}] 摘要。

    variables 的 before/after 只含 `keys`（键名），step_graph 只含 `step_count`——
    响应里不会出现变量值或步骤配置原文（那些可能有 token/密码）。
    """

    id: str
    scenario_id: str
    version: int
    actor_id: str | None = None
    actor_name: str | None = None
    changed: list[dict[str, Any]] = Field(default_factory=list)
    created_at: str | None = None
    # 0140：该版本在 `asset_version_snapshot` 里是否有完整内容快照（可被「恢复为当前」）。
    # 存量历史行/加快照前保存的版本为 False——前端据此不画一个点了必然失败的恢复钮，
    # 而不是把「没有快照」演成「恢复成功但内容不变」。
    has_snapshot: bool = False


class ScenarioRevisionDiffIn(BaseModel):
    """场景版本对比（D694，缺口 B3）：对比同一场景两个版本之间的变更摘要。

    scenario_revision 是 append-only 流水（每行 changed=[{field,before,after}]），
    对比 = 合并 (left_version, right_version] 区间内各行的 changed 摘要。
    """

    project_id: str
    scenario_id: str
    left_version: int = Field(ge=1)
    right_version: int = Field(ge=1)


class ScenarioRevisionDiffField(BaseModel):
    """一个字段在两个版本间的变化（before/after 来自流水摘要，敏感字段只含键名/步骤数）。"""

    field: str
    before: Any = None
    after: Any = None
    changed: bool = False


class ScenarioRevisionDiffOut(BaseModel):
    """版本对比出参：left/right 版本号 + 区间内字段级变化列表。"""

    scenario_id: str
    left_version: int
    right_version: int
    fields: list[ScenarioRevisionDiffField] = Field(default_factory=list)


class ScenarioVersionCheckoutIn(BaseModel):
    """0140：版本检出/回滚（把历史版本快照恢复为当前）。

    `version` 是要恢复的历史版本号；`current_version` 是调用方看到的当前版本（乐观锁，
    与 scenario_update 同一把尺：不一致 → 409 conflict + current_version，防止在别人刚
    保存后的旧画布上把新内容覆盖回滚）。恢复本身 version + 1，历史链不改写。
    """

    project_id: str
    scenario_id: str
    version: int = Field(ge=1)
    current_version: int = Field(ge=1)


class ScenarioRefSourceIn(BaseModel):
    """一条要被引用的来源资产（只支持现有模型能表达的两类引用步骤）。"""

    kind: Literal["scenario", "api_case"]
    id: str


class ScenarioRefImportIn(BaseModel):
    """0140：批量引用导入——把若干场景/接口用例作为引用步骤追加到多个目标场景。

    `target_ids` 是目标场景清单（每个目标独立成败，逐条回报）；`sources` 是要引用的资产。
    空白/重复的 target 在服务端校验（重复 422；不存在逐条冲突说明）。
    """

    project_id: str
    target_ids: list[str] = Field(min_length=1)
    sources: list[ScenarioRefSourceIn] = Field(min_length=1)


class ScenarioRefImportTargetOut(BaseModel):
    """单个目标场景的导入结果：ok=False 时 added=0 且 conflicts 给出原因。

    version 是成功写入后的新版本号；未写入（全跳过/校验失败）为 None，不把旧版本号
    冒充成「这次导入的结果」。
    """

    target_id: str
    target_name: str | None = None
    ok: bool = False
    version: int | None = None
    added: int = 0
    skipped: int = 0
    conflicts: list[str] = Field(default_factory=list)
    message: str | None = None


class ScenarioRefImportOut(BaseModel):
    ok: bool = True
    results: list[ScenarioRefImportTargetOut] = Field(default_factory=list)
    added_total: int = 0
    skipped_total: int = 0
    source_errors: list[str] = Field(default_factory=list)


class ScenarioPurgeIn(BaseModel):
    """彻底删除场景（R53）：confirm_name 与场景名逐字相等，仅回收站可 purge。"""

    project_id: str
    scenario_id: str
    confirm_name: str = Field(min_length=1, max_length=200)


class ScenarioOut(BaseModel):
    id: str
    project_id: str
    module_id: str | None = None
    name: str
    # 0133：基础信息与执行配置字段（旧响应缺省时前端按「未填/未绑」渲染，不画假值）
    description: str | None = None
    headers: dict[str, str] = Field(default_factory=dict)
    share_cookie: bool = False
    env_group_id: str | None = None
    env_group_name: str | None = None
    status: str = "normal"
    priority: str = "P2"
    # D284：标签数组（空数组 = 无标签，不画假 0/假值）
    tags: list[str] = Field(default_factory=list)
    step_graph: dict = Field(default_factory=lambda: {"version": 1, "nodes": []})
    variables: dict[str, str] = {}
    var_types: dict[str, str] = {}
    fail_fast: bool = True
    max_runtime_ms: int | None = None
    common_assertions: list[dict[str, Any]] = Field(default_factory=list)
    # D392（D352 CSV 场景级数据驱动）：N 行循环数据集 {"columns": [...], "rows": [[...]]}；NULL＝无数据集。
    tree_dataset: dict | None = None
    # D394（COUNTER 全局持久游标，比 MS 宽的自研扩展）：引擎独占写的执行残留 {name: int}，
    # 非用户可设配置（不进 CreateIn/UpdateIn、不开哨兵、不进导入条目），照 last_run_* 只读列口径。
    ctr_state: dict | None = None
    env_id: str | None = None
    version_id: str | None = None
    version_name: str | None = None
    owner_id: str | None = None
    project_public: bool = True
    version: int = 1
    step_count: int = 0
    last_run_at: str | None = None
    last_run_status: str | None = None
    updated_by: str | None = None
    # §11.4.18 回收站「删除人」列：id→人名由 scenario_list 分页后的小查询回填（_user_names）；
    # get/create 等单行出口恒为 None（单主体场景前端不吃这列）。查不到人 → None，
    # 前端画「—」——**绝不拿 user id 冒充人名**（uuid 摊在「删除人」列里是拿 bug 冒充数据）。
    updated_by_name: str | None = None
    # 对外时间戳一律带时区标记（services._iso）：裸 naive 字符串会被前端按本地时区解析，
    # 整页时间差 8 小时。列表页的「更新时间」列就吃这条。
    created_at: str | None = None
    updated_at: str | None = None
    # D292：列表补列——创建人（id→人名，查不到画「—」）、运行环境名、通过率。
    created_by: str | None = None
    created_by_name: str | None = None
    env_name: str | None = None
    pass_rate: float | None = None  # 终态 passed/(passed+failed+error)；无终态 = None
    # 0133：列表/详情的定时真相（对齐 MS 场景列表 cron/trigger/status 列）。走 schedule_task
    # 表名反射一次补齐，不让前端逐行反查项目级分页列表。
    # schedule_cron = 启用中任务的第一条 cron（多条按 id 升序取第一条）；没有启用的 = None；
    # schedule_task_count = 该场景下全部任务数（含停用），用来区分「已停用」与「未配置」。
    schedule_cron: str | None = None
    schedule_enabled: bool = False
    schedule_task_count: int = 0
    issues: list[dict[str, Any]] = []  # live issue（scenario_get 返回；create/update 时必为 []）
    produced: list[dict[str, str]] = []


# ══════════ D333：场景关注人（审计 A23） ══════════
# 拆出参的理由同 functional 的 CaseOut/CaseListRowOut/CaseDetailOut（D234）：`followed` 是
# 「当前登录人」的属性，不是场景的属性。挂在共用的 ScenarioOut 上，创建/更新/回收/恢复/
# 复制那一路根本没人查关注表，只能默认 False——于是「刚点完关注，改个优先级回执说没关注」。


class ScenarioListRowOut(ScenarioOut):
    """列表行：带「我关注了没」。只在读路径出现。"""

    followed: bool = False


class ScenarioDetailOut(ScenarioOut):
    """详情：现查关注态与关注人数（不存冗余列）。"""

    followed: bool = False
    follower_count: int = 0


class ScenarioFollowIn(BaseModel):
    project_id: str
    scenario_id: str


class ScenarioFollowOut(BaseModel):
    following: bool
    follower_count: int = 0


class ScenarioReferencesIn(BaseModel):
    project_id: str
    case_id: str | None = None
    definition_id: str | None = None
    # D338 ③：反查轴的第二类对象——「谁把这个场景当一步」。命名成 sub_scenario_id 而不是
    # scenario_id：这条查询里被引用的那个场景正是「本场景」，用 scenario_id 会和「要操作的
    # 场景」撞名（同文件其余 In 里 scenario_id 全是后者）。
    sub_scenario_id: str | None = None


class ScenarioReferenceItem(BaseModel):
    scenario_id: str
    scenario_name: str
    step_keys: list[str]
    sort: str = Field(default="P2", exclude=True)  # 服务内部排序键，不进响应 JSON


class ScenarioReferencesOut(BaseModel):
    items: list[ScenarioReferenceItem] = []


# —— 内部引用查询（1B RF9：删除保护用，不暴露 HTTP）——
class ScenarioCaseRefsIn(BaseModel):
    """批量口径：一次删除只涉及 1~2 个 id，但数据集删除会牵出一批用例，
    逐个问会把「场景数 × 用例数」变成 N+1 次全表扫。"""

    project_id: str
    case_ids: list[str] = Field(default_factory=list)
    definition_ids: list[str] = Field(default_factory=list)  # ui/adb 步骤的 ref（1C/1D 前一般为空）


class ScenarioRefGroup(BaseModel):
    ref_id: str  # 被引用的 case_id（或 definition_id）
    count: int = 0  # 引用它的未回收场景数：**永远照报**，拦不拦由数据决定，不由查看权限决定
    # 引用明细；调用方无 scenario:read 时为空列表（数量可见、名字不可见）
    items: list[ScenarioReferenceItem] = []


class ScenarioCaseRefsOut(BaseModel):
    groups: list[ScenarioRefGroup] = []
    # True = 有引用但明细被隐瞒（调用方缺 scenario:read）；UI 据此说明「为什么列表是空的」
    details_hidden: bool = False


class ScenarioDuplicateIn(BaseModel):
    project_id: str
    scenario_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    module_id: str | None = None


class ScenarioBatchMoveIn(BaseModel):
    project_id: str
    scenario_ids: list[str] = Field(min_length=1)
    module_id: str | None = None  # None = 移到根（未分类）


class ScenarioBatchIn(BaseModel):
    """D255：批量回收 / 批量恢复（全有或全无）。

    与 D251/D252 的接口定义批量同口径：重复 id → 422；任一不存在或状态不对 → 404
    且整批不动。场景列表页此前是「前端 for 循环逐条 delete」——3 条里第 2 条失败会
    留下半批已删、半批还在，用户看到的错误与真实状态对不上。
    """

    project_id: str
    scenario_ids: list[str] = Field(min_length=1, max_length=500)


class ScenarioBatchPurgeIn(ScenarioBatchIn):
    """D256：批量彻底删除。单条要逐字输场景名，批量降级为固定短语，但**服务端也验**——
    客户端 disabled 只是提示，API 直调不应该绕过这道确认。
    """

    confirm_word: str


class ScenarioBatchCopyIn(ScenarioBatchIn):
    """D257：批量复制。`module_id` 为 None 时各副本跟随各自源场景的模块。

    名称策略与单条 duplicate 不同：单条撞名是 409（用户自己起的名），批量里 N 个
    「- 副本」撞名若也 409，等于一次复制 200 个里有一个重名就全批失败。这里自动加
    数字后缀（「 - 副本 2」「 - 副本 3」…）保证每行都能落地，并在响应里回报最终名。

    D261：`target_project_id` 给定时复制到**另一个项目**（None/相同 = 项目内复制，
    旧语义不变）。跨项目时有两处必须按项目私有资产处理：
    - `env_id` **不跟随**：环境是项目私有资产（D181 已禁止跨项目引用），跟随过去
      会让副本一保存就违规；副本落 None，由目标项目的人重新绑定；
    - `module_id` 缺省 = 目标项目的「未分类」，**不跟来源模块**（模块树也是项目私有，
      同样的 id 在目标项目里不存在）。
    """

    module_id: str | None = None
    target_project_id: str | None = None


class ScenarioBatchCopyOut(BaseModel):
    ok: bool = True
    created: int
    names: list[str] = Field(default_factory=list)


class ScenarioBatchRunIn(ScenarioBatchIn):
    """D258：批量执行。`env_id` 只做统一覆盖；缺省时每个场景各用自己保存的环境。

    P1③：批量也带 fail_fast / resource_pool_id 覆写，语义与 ScenarioRunIn 同款
    （None=继承各场景保存的；给了就整批统一覆写）。
    """

    env_id: str | None = None
    env_group_id: str | None = None
    fail_fast: bool | None = None
    resource_pool_id: str | None = None


class ScenarioBatchRunFailed(BaseModel):
    scenario_id: str
    code: str
    message: str


class ScenarioBatchRunOut(BaseModel):
    """投递结果逐条可解释。

    预检（存在性/状态/重复/环境可解析）是全有或全无的；但「投递」是逐条 commit 的
    （enqueue 的设计不允许攒批），broker 在第 k 条时死掉的话前 k-1 条已经诞生。
    所以回包必须同时给 `run_ids` 与 `failed`，前端不能拿勾选数冒充「已启动数」。
    """

    ok: bool = True
    run_ids: list[str] = Field(default_factory=list)
    failed: list[ScenarioBatchRunFailed] = Field(default_factory=list)


class ScenarioBatchUpdateIn(ScenarioBatchIn):
    """W2：场景批量编辑（P1①，MS ApiScenarioBatchRequest.batchEditTags 的等价面）。

    字段集镜像 api_definition_batch_update（D332，api_test/schemas.py:845）——本仓批量编辑的
    既有口径：只收「批量改才有意义、且不碰内容」的列。刻意排除的：

    - `name`：批量改名没有语义（N 个场景同名撞 uq_scenario_project_name，逐条改名才合理）；
    - `step_graph` / `variables` / `common_assertions`：内容字段，批量覆盖是「覆盖」不是
      「编辑」（同 functional_case_batch_update 拒绝批量覆盖内容的口径，functional/services.py:1080）；
    - `module_id`：移模块走 scenario_batch_move（全有或全无），批量编辑不许另开路；
    - `owner_id`：本仓任何单条写入口都写不了（同 ApiDefBatchUpdateIn 的理由）。

    标签只做增删不做覆盖：tags=[「回归」] 的覆盖语义会静默清掉 N 行各自的标签（同 D332）。
    空列表按「没给」处理，不足以单独通过 empty_update 判据。
    """

    # 可见性：None = 不动（bool 没有「空值」可当哨兵，故用 None 本身，同 D332）
    project_public: bool | None = None

    # 版本三态：与 ScenarioUpdateIn 同形（不带 = 不改、带 null = 解绑、带值 = 改）
    version_id: str | None = None
    version_set: bool = False

    # 0133：批量编辑补优先级（对齐 MS 批量编辑属性；P0-P3 校验与单条同表）。
    # module_id 仍走 scenario_batch_move、owner_id 仍无单条写入口（见类 docstring）。
    priority: str | None = None

    # 标签增删（shared/tags 口径：去空白、去重保序、空 = None）
    tags_add: list[str] | None = None
    tags_remove: list[str] | None = None

    @field_validator("priority")
    @classmethod
    def _p(cls, v: str | None) -> str | None:
        if v is not None and v not in PRIORITIES:
            raise ValueError("优先级必须是 P0-P3")
        return v


class ScenarioBatchUpdateOut(BaseModel):
    ok: bool = True
    affected: int


ScenarioMoveTarget = Literal["duplicate", "batch_move"]


# —— 导出备份（D74，§11.4.8 场景列表批量条 [导出]）——
class ScenarioExportIn(BaseModel):
    """勾选（scenario_ids）或全量（缺省 = 项目内全部非回收可见场景；口径同接口域 ApiExportIn）。"""

    project_id: str
    scenario_ids: list[str] | None = Field(default=None, max_length=500)


class ScenarioExportOut(BaseModel):
    """scenarios = 每条场景一份**只读备份快照**（step_graph 逐字 + 保存期同口径 validate 判定
    + 引用原样 ref）；notes = 未导出/限制的人话如实报。

    **D274 起可回灌**（import_services.scenario_import）：导入会生成新 id、重新校验、
    模块/环境不存在则清空——是「复制成新场景」，不是恢复旧 id 的备份。
    """

    scenarios: list[dict[str, Any]] = []
    exported: int = 0
    notes: list[str] = []


# —— P1④ 变量导入导出（场景级，JSON；对齐 MS ScenarioVariable 的最小实现）——
# 本仓变量是 variables(name→value) + var_types(name→类型串) 两列 dict，类型特有配置
# （COUNTER/RANDOM 的 start:end:increment:format / min:max:format）打包进 value 串，
# 不是 MS 那种独立字段。所以导出每项 = {type,name,value,description}：type 取 var_types
# 映射大写 MS 词（缺省 CONSTANT）、value 原样（打包串不拆）、description 本仓无存储位
# 如实空串。CSV 变量的值在 tree_dataset（数据集不是变量），④ 不导。
class ScenarioVariableExportIn(BaseModel):
    """导出单场景的变量层（场景级覆写的最小实现）。"""

    project_id: str
    scenario_id: str


class ScenarioVariableExportOut(BaseModel):
    """variables = 变量数组（每项 {type,name,value,description}）；notes 人话如实报
    （敏感值已降级、CSV 未导等）。敏感键的 value 导成 "***" 占位（不导真值）。"""

    variables: list[dict[str, Any]] = []
    exported: int = 0
    notes: list[str] = []


class ScenarioJmxExportIn(BaseModel):
    """P1⑥ 场景 JMX 导出：勾选（scenario_ids）或全量（缺省 = 项目内全部非回收可见场景）。

    与 ScenarioExportIn 同口径（勾选/全量、重复 id 422、缺失 404 fail-fast）。
    """

    project_id: str
    scenario_ids: list[str] | None = Field(default=None, max_length=500)


class ScenarioJmxExportOut(BaseModel):
    """jmx = JMeter .jmx 文本（XML 字符串）；exported = 导出场景数；notes = 降级/未导如实报。

    只导 HTTP 主干（http_direct → HTTPSampler；容器/控制流 → JMeter 控制器；sleep → 定时器；
    assert → 断言）。其余 kind（sql/tcp/ws/mqtt/amqp/dubbo/ssh/ui/adb/资产引用/子场景/script/
    extract/set_var/break/continue/jdbc/jsr223）JMX 无对应元件，逐条点名降级（notes），
    不笼统报「部分降级」。往返自证：喂 importer_jmeter.parse 零 errors + http_direct 无损。
    """

    jmx: str
    exported: int = 0
    notes: list[str] = []


class ScenarioExportZipIn(BaseModel):
    """D686 场景打包导出 ZIP：勾选（scenario_ids）或全量（缺省 = 项目内全部非回收可见场景）。

    与 ScenarioExportIn / ScenarioJmxExportIn 同口径（勾选/全量、重复 id 422、缺失 404 fail-fast）。
    """

    project_id: str
    scenario_ids: list[str] | None = Field(default=None, max_length=500)


class ScenarioExportZipOut(BaseModel):
    """D686：ZIP 的 JSON 载体（与 PlanReportExportOut 同形——本仓导出统一回 JSON 载体，
    不用 FileResponse：@service 注册表是权限/审计/OpenAPI 同一张网，raw 路由会漏一张）。

    content = base64(zip 字节)：前端 atob 解回 Uint8Array 落 .zip。media_type 后端给死
    （application/zip），前端不猜类型。zip 内只装场景快照 JSON + 引用清单 + README——
    **不打包被引用的接口/UI/ADB 资产**（export_services 头注的诚实降级：跨域解析会把
    scenario:read 变成权限交集，README 里如实说明）。
    """

    filename: str
    media_type: str
    content: str
    exported: int = 0
    notes: list[str] = []


class ScenarioVariableImportIn(BaseModel):
    """导入 = 把变量数组合并进当前场景（同 name 覆写、新 name 追加）。
    敏感键若已存在保留旧值（不把导出的 *** 或旧密文导进去）；新敏感键追加时 value 原样。"""

    project_id: str
    scenario_id: str
    version: int = Field(ge=1)  # 乐观锁：与 scenario_update 同款
    variables: list[dict[str, Any]] = Field(min_length=1, max_length=500)


class ScenarioVariableImportOut(BaseModel):
    """updated = 合并后场景（含新 variables/var_types）；notes 如实报（覆写了几个、
    保留了几个敏感键、忽略了几个非法项）。"""

    updated: dict[str, Any]
    merged: int = 0
    notes: list[str] = []


# —— T11：执行 / 调试 / 取消 / 单步重跑 ——


class ScenarioRunIn(BaseModel):
    project_id: str
    scenario_id: str
    env_id: str | None = None  # None = 用场景配置的环境；给了就覆写（「选环境跑」）
    env_group_id: str | None = None  # 选组且未给 env_id 时取组内首个环境
    # P1③ 运行模式弹窗的诚实切片（R-6 裁定：串行是事实，不给并行假单选钮）：
    # fail_fast 覆写**本次**失败即停（None=用场景保存的，与 ScenarioDebugIn 同语义）；
    # resource_pool_id 是本次运行想用的资源池（校验在 scenario_run、快照进 request_snapshot）。
    # 两者都走既有 request_snapshot 通道，**不加列、不加迁移**。
    fail_fast: bool | None = None
    resource_pool_id: str | None = None


class RunEnqueueOut(BaseModel):
    run_id: str
    status: str = "queued"  # 投递语义：返回时还没跑完（inline 也是后台协程）


class ScenarioDebugIn(BaseModel):
    """调试跑**传入**的图（未保存也许可 debug，§11.5.6）；形状校验复用 T4 validate。

    fail_fast 是草稿的一部分：抽屉里改了失败策略没保存就点调试，执行必须按草稿来
    （T11 裁定①「执行了什么以入队快照为准」的完整含义——图、变量、失败策略三件同源）。
    None = 本次没改，继承保存行（缺省不是第三种策略，是「没改」）。
    """

    project_id: str
    scenario_id: str
    graph: dict
    variables: dict[str, str] | None = None
    env_id: str | None = None
    env_group_id: str | None = None  # 选组且未给 env_id 时取组内首个环境
    fail_fast: bool | None = None


class RunCancelIn(BaseModel):
    project_id: str
    run_id: str


class RunCancelOut(BaseModel):
    ok: bool = True
    status: str  # 置旗时的 run 状态（queued/running）


class RerunStepIn(BaseModel):
    project_id: str
    run_id: str  # 来源 run
    step_key: str
    row_no: int | None = Field(default=None, ge=1)
    env_id: str | None = None


class RerunStepOut(BaseModel):
    run_id: str
    status: str  # 同步等待的终态（run_single_step 本就 await 完成，裁定⑤）
    rerun_of: str


# ══════════ D336（审计 A7′）：只重跑失败步骤（单步重跑的批处理腿） ══════════
# 「整跑重跑」不在这里：`task_rerun`（taskcenter/services.py:244）早已按 subject_type 分派到
# 三个域的 run 服务，那才是整跑的唯一出口。在 scenario 里再开一条 mode=all = 第二条执行入口
# + 第二份手写域枚举（第 11 道差集点名的形状），故本服务只做「失败步批处理」这一件新事。
class RerunFailedIn(BaseModel):
    project_id: str
    run_id: str  # 来源报告


class RerunFailedChild(BaseModel):
    """一条子 run（一个失败步骤一条）。

    重建失败的那条没有 run_id：run_single_step 在建 run **之前**就把 snapshot_missing /
    越界挡住（T9 规矩：不留孤儿 run），所以这里必须能表达「这一步没跑成」——否则
    「重跑 3 步、1 步没出生」在响应里就只剩 2 条，谁也不知道少了哪一步。
    """

    step_key: str
    run_id: str | None = None
    status: str  # 子 run 终态；未出生时是错误码（snapshot_missing / validation_error…）
    message: str | None = None


class RerunFailedOut(BaseModel):
    rerun_of: str
    status: str  # 子 run 归并：任一未出生或没过即 failed（裁定⑤）
    runs: list[RerunFailedChild]
    # 被 fail_fast 挡下（未执行）的顶层步骤数：不随失败步重跑（裁定③），只报数不静默
    not_rerun_skipped: int = 0


# ══════════ D274：场景导入（回灌本平台导出的 JSON 快照） ══════════
class ScenarioImportEntry(BaseModel):
    """一条待导入场景。字段与 export_services._entry 的**可写子集**逐字对齐。

    导出文件里的 `scenario_id` / `validation` / `refs` 是溯源与只读判定，本模型不声明
    （pydantic 默认忽略未知键）：id 一律重新生成——跨项目/重复导入时沿用旧 id 会撞主键；
    validation 一律**重新现算**，不信任文件里那份结论（文件可能是手改过的）。
    """

    name: str = Field(min_length=1, max_length=200)
    priority: str = "P2"
    # 0133：基础信息与执行配置随导出/导入往返（旧文件没有这些键 = 默认，零变化）。
    description: str | None = Field(default=None, max_length=1000)
    headers: dict[str, str] = Field(default_factory=dict)
    share_cookie: bool = False
    env_group_id: str | None = None
    # D284：标签随导出/导入往返（存法不变，仍是逗号串）
    tags: list[str] = Field(default_factory=list)
    module_id: str | None = None
    step_graph: dict = Field(default_factory=lambda: {"version": 1, "nodes": []})
    variables: dict[str, str] = {}
    # D352：类型层随导出/导入往返（"list"/"counter"/"random"/"csv"；旧文件没有此键＝全常量，零变化）
    var_types: dict[str, str] = {}
    fail_fast: bool = True
    max_runtime_ms: int | None = Field(default=None, ge=1000)
    common_assertions: list[dict[str, Any]] = Field(default_factory=list)
    # D392（D352 CSV 场景级数据驱动）：数据集随导出/导入往返。旧文件没有此键＝None（全常量，
    # 零变化）——**必须显式声明**：本模型是 plain BaseModel（extra=ignore），漏声明＝import 静默丢列。
    tree_dataset: dict | None = None
    env_id: str | None = None
    version_id: str | None = None
    project_public: bool = True

    @field_validator("priority")
    @classmethod
    def _p(cls, v: str) -> str:
        if v not in PRIORITIES:
            raise ValueError("优先级必须是 P0-P3")
        return v


class ScenarioImportIn(BaseModel):
    """一次导入整份文件。上限 200 与批量操作的既有上限同尺（ScenarioBatchIn）。"""

    project_id: str
    scenarios: list[ScenarioImportEntry] = Field(min_length=1, max_length=200)


class ScenarioImportOut(BaseModel):
    """导入结果逐项如实报：renamed / cleared_modules / cleared_envs 都是**被改写的输入**，
    不是错误；notes 里再用人话点名跨域引用指针的口径。"""

    ok: bool = True
    imported: int = 0
    names: list[str] = Field(default_factory=list)
    renamed: list[dict[str, str]] = Field(default_factory=list)
    cleared_modules: list[str] = Field(default_factory=list)
    cleared_envs: list[str] = Field(default_factory=list)
    notes: list[str] = Field(default_factory=list)
