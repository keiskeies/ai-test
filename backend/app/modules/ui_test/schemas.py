"""ui_test schemas（§11.4.11 / §11.4.12 / §11.5.4）：模块树 + 元素库 + UI 用例。

一条贯穿本模块的口径：**`used_by` 是安全数字，不是浏览清单**。
列表列「关联用例数」与删除拦截必须来自同一次扫描——徽标说 0 而删除弹 409，
是 §11.5.4 那个界面能造成的最坏误导（`api_test/schemas.py:413-415` 为同样的
两个数写过注释，这里是同一道判断题）。差异只允许出现在**能不能说出名字**上
（见 `element_services._guard_delete` 的明细可见性），不允许出现在数量上。
"""
from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from pydantic import BaseModel, Field

from app.modules.ui_test.models import LOCATOR_TYPES, PRIORITIES

# 定位器类型词表的唯一来源是 models.LOCATOR_TYPES（R100/D2 的 5 种）。
# 这里用 join 生成 pattern 而不是再抄一遍字面量：加了第 6 种类型时只有模型文件
# 一个地方要改，改漏一侧的「模式校验通过但落库词表不认识」是查半天的坑。
_LOCATOR_PATTERN = "^(" + "|".join(LOCATOR_TYPES) + ")$"
_PRIORITY_PATTERN = "^(" + "|".join(PRIORITIES) + ")$"

# 浏览器词表（0094/G04，D1 场景层）：值域 = 执行器真相，不是 MS 的全集。
# execution/ui_core.py 只起 chromium，`browser_channel` 认 ""/chrome/msedge；
# 模型注释（models.UiCase.browser）已把这条钉成「一列装着执行器拒绝的值就是撒谎的列」。
# `chromium` 在这里是「显式声明用默认内核」的持久化写法（等价于 channel=""），
# chrome/msedge 走 channel 参数；firefox 存进来永远跑不起来，所以模式校验直接拒。
BROWSER_VALUES = ("chromium", "chrome", "msedge")
_BROWSER_PATTERN = "^(" + "|".join(BROWSER_VALUES) + ")$"


def iso(dt: datetime | None) -> str | None:
    """datetime → 带时区偏移的 ISO；None 透传（前端画「—」）。

    裸 naive 字符串到了前端 `new Date()` 会**按本地时区**解析，整页时间差 8 小时
    （scenario/services.py:46 的同一件事，ledger 记过）。留第二份的原因是消重要动
    已交付面，本批不动它；两处口径一致，合并留到有第三处需求时一起做。
    """
    if dt is None:
        return None
    return (dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt).isoformat()


class OkOut(BaseModel):
    ok: bool = True


# ══════════════════════════════ 模块树（R99 第三棵树）══════════════════════════════
class UiModuleNode(BaseModel):
    id: str
    parent_id: str | None = None
    name: str
    sort: int = 0
    status: str = "normal"
    # 一棵树服务两类资产（元素 + UI 用例），所以三个数都给：
    # count = 两者之和（共用组件 ModuleTree.tsx 的徽标语义「这个模块里有 N 项资产」），
    # 但元素库页只该看见 element_count、用例页只该看见 case_count——
    # 让两个页面都读 count 会各自说出一个错数字（模块里 1 个元素 + 2 条用例，
    # 元素库徽标说 3、列表只有 1 行）。分页各自读自己的那一列，别共用 count。
    count: int = 0
    element_count: int = 0
    case_count: int = 0
    children: list[UiModuleNode] = []


class UiModuleTreeIn(BaseModel):
    project_id: str
    include_recycled: bool = False


class UiModuleTreeOut(BaseModel):
    tree: list[UiModuleNode] = []
    recycled: list[UiModuleNode] = []


class UiModuleCreateIn(BaseModel):
    project_id: str
    parent_id: str | None = None
    name: str = Field(min_length=1, max_length=200)
    sort: int = 0


class UiModuleUpdateIn(BaseModel):
    project_id: str
    module_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    sort: int | None = None
    parent_id: str | None = None  # 显式传入（含 null）即移动；缺省=不动父级


class UiModuleDeleteIn(BaseModel):
    project_id: str
    module_id: str


class UiModulePurgeIn(BaseModel):
    project_id: str
    module_id: str
    confirm_name: str = Field(min_length=1, max_length=200)


class UiModulePurgeOut(BaseModel):
    ok: bool = True
    purged_modules: int = 0
    detached_elements: int = 0
    detached_cases: int = 0


# ══════════════════════════════ UI 套件（0094 / G04，计划 3.1）══════════════════
class UiSuiteCreateIn(BaseModel):
    project_id: str
    name: str = Field(min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=2000)
    sort: int = 0


class UiSuiteUpdateIn(BaseModel):
    """PATCH 语义：None = 不改。`description_set` 是清空声明位（同 UiCaseUpdateIn.steps_set 手法）。"""

    project_id: str
    suite_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = None
    description_set: bool = False
    sort: int | None = None


class UiSuiteDeleteIn(BaseModel):
    project_id: str
    suite_id: str


class UiSuitePurgeIn(BaseModel):
    """彻底删除套件（R53 同款）：confirm_name 逐字相等 + 仅回收站。
    与模块 purge 同一口径——收纳盒陪葬制不成立：套件物理删除时组内用例**不删**，
    只把 suite_id 摘掉（用例是资产，套件是编组）。"""

    project_id: str
    suite_id: str
    confirm_name: str = Field(min_length=1, max_length=200)


class UiSuiteListIn(BaseModel):
    project_id: str
    include_recycled: bool = False


class UiSuiteOut(BaseModel):
    id: str
    project_id: str
    name: str
    description: str | None = None
    sort: int = 0
    status: str = "normal"
    # 组内**未回收**用例数：与列表的 suite_id 筛选同源（同一张 ui_case 表、同一套
    # 可见性谓词）。回收站里的套件给 0 没有意义，所以徽标只在正常列表有意义。
    case_count: int = 0
    created_by: str | None = None
    updated_by: str | None = None
    # §11.4.18 回收站「删除人」列（与 UiElementOut / UiCaseOut 同口径：列表侧一次 IN
    # 批量回填，查不到 → None，前端画「—」，**不许**拿 user id 冒充人名）。
    # 这一行不是新增语义，是**补一条早就存在的意图**：`_suite_out` 一直收
    # `updated_by_name=`（`suite_services.py:86`）、`ui_suite_list` 也一直真发那条
    # IN 查询（`:109`），只是这个模型没声明该键 ⇒ Pydantic 直接丢弃，查询白跑一趟，
    # 回收站永远拿不到删除人。字段语义随视图变：回收站=删除人，正常行=最后编辑人，
    # 变的只是列的标题与出现与否（前端只在回收站视图渲染）。
    updated_by_name: str | None = None
    created_at: str | None = None
    updated_at: str | None = None


class UiSuiteListOut(BaseModel):
    items: list[UiSuiteOut] = Field(default_factory=list)
    recycled: list[UiSuiteOut] = Field(default_factory=list)


class UiSuitePurgeOut(BaseModel):
    """purge 回执（照 UiModulePurgeOut）：detached_cases = 被摘掉 suite_id 的用例数。
    数字必须回出来——前端提示「套件已删除，N 条用例回到未编组」没有它就只能含糊。"""

    ok: bool = True
    purged_suites: int = 0
    detached_cases: int = 0


# ── G04 补口③：套件级执行（POST /ui-suites/{suite_id}/run）────────────────────
class UiSuiteRunIn(BaseModel):
    """套件执行入参。名单**不由调用方给**：按下这一刻现查「套件内当前可见且正常」的
    用例（见 suite_services.ui_suite_run 的 docstring——这就是为什么不收 case_ids：
    收 id 清单等于让调用方替服务器记住名单，两边迟早说两句不同的话）。"""

    project_id: str
    suite_id: str
    # 环境只做统一覆盖；缺省时每条用例各用自己保存的 env_id（措辞与意图逐字同
    # scenario/schemas.py::ScenarioBatchRunIn.env_id——批量执行的环境语义只有一句话，
    # 两处各写一遍迟早漂移出一句半的）。
    env_id: str | None = None


class UiSuiteRunFailed(BaseModel):
    """投递阶段单条用例的失败回报（照 ScenarioBatchRunFailed）：code/message 就是
    那条 ui_case_run 会抛的 ApiError 的 code/message，不另造一套错误词表。"""

    case_id: str
    code: str
    message: str


class UiSuiteRunOut(BaseModel):
    """套件执行回执。enqueued == len(run_ids) 恒成立（R42：投不出去的那条会删行并
    以 failed 回报，绝不留 queued 孤儿，所以两个数不是两句可以各自圆的话）。
    空名单 → enqueued=0 的诚实回执（不是 404：套件在、能跑、只是没东西可跑）。"""

    ok: bool = True
    enqueued: int = 0
    run_ids: list[str] = Field(default_factory=list)
    failed: list[UiSuiteRunFailed] = Field(default_factory=list)
    suite_id: str
    suite_name: str
    # L-1「去看这批结果」的水位线：这批 run 里最早那条的出生时刻（naive UTC ISO，
    # 与 UI 报告列表 since 参数逐字同一口径；ui_test/report_services.py:135 把 since
    # 与排序键一起绑在 COALESCE(started_at, created_at) 上，刚投递的行 started_at 还是
    # NULL、只能靠 created_at 命中）。为什么由后端算而不让界面自己取当下时间：时钟只有
    # 一台，客户端取就要赌「浏览器时钟 ≈ 服务器时钟」，偏个几分钟，用户点「去看这批结果」
    # 就会看到一张**不含自己刚跑那批**的列表 —— 那正是本条要修掉的症状。
    # enqueued=0 时为 None：没有一批，也就没有「从何时起」。
    enqueued_from: str | None = None


# ══════════════════════════════════ 元素库 ══════════════════════════════════════
class UiElementCreateIn(BaseModel):
    project_id: str
    name: str = Field(min_length=1, max_length=200)
    locator_type: str = Field(pattern=_LOCATOR_PATTERN)
    locator: str = Field(min_length=1, max_length=500)
    module_id: str | None = None
    comment: str | None = Field(default=None, max_length=500)
    project_public: bool = True


class UiElementUpdateIn(BaseModel):
    """PATCH 语义：None = 不改。`module_set` 是「显式传了 module_id（含 null）」的声明位——
    与 scenario 的 module_set 同一手法：`module_id: null` 必须能移到未分类，
    而缺省字段不能 accidentally 把元素挪走。
    """

    project_id: str
    element_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    locator_type: str | None = Field(default=None, pattern=_LOCATOR_PATTERN)
    locator: str | None = Field(default=None, min_length=1, max_length=500)
    comment: str | None = Field(default=None, max_length=500)
    module_id: str | None = None
    module_set: bool = False
    project_public: bool | None = None


class UiElementGetIn(BaseModel):
    project_id: str
    element_id: str


class UiElementListIn(BaseModel):
    project_id: str
    module_id: str | None = None
    # 单独的「只看未分类」开关：module_id=null 在 Pydantic 里与「没传」无法区分，
    # 树侧栏的「未分类」筛选项必须有显式开关，否则点了没反应 = 假入口。
    unfiled_only: bool = False
    # D47-b 步 5c：模块集合与关键字搜索下推到 SQL（此前是前端拉一页回浏览器内存过滤：
    # 模块 = 选中节点那一枚**直属** id + 未分类哨兵 "__none"，关键词只打 name）。谓词语义
    # 与接口页（步 4a）同款，但**口径是直属**——UI 树徽标至今是直属计数
    # （module_services._counts 的 docstring 明写「count=直属未回收元素+用例」），前端
    # ownModuleIds 也只返回选中节点自己；module_ids 就是「把那一个直属 id 发来」，IN 单
    # 元素，与现状逐字等价，徽标一行没动。子树口径要列表与徽标同刀翻、先要业主裁定
    # （接口页那次裁定的边界只覆盖接口树），单边改列表就是「徽标写 3、列表出 7」那个谎。
    # None = 不加这一路；**空列表 = 谁都不匹配**（含 module_id IS NULL 的未分类行）——
    # [] 与 None 必须可区分，否则「清空选择」和「选了个恰好没有元素的模块」两种意图分不开。
    # 前端「未分类」哨兵 "__none" 永不是真模块 id，IN 之下 NULL 行天然不中；这条等价不靠
    # SQL 三值逻辑的巧合，tests/test_d47b_element_page 有专例钉「选中模块时未分类不进来」。
    module_ids: list[str] | None = Field(
        default=None, description="模块 id 集（UI 树口径=直属，前端算好发来）；[]=不匹配任何行"
    )
    # 关键字 = **只打 name 一列**：现状浏览器本地框就只搜 name，不顺手扩到 locator（那是
    # 行为改变）。全空白 = 没筛选（清空输入框和敲了空格是同一件事）。大小写不敏感由列的
    # utf8mb4_0900_ai_ci 提供（步 4 已取证；它同时重音不敏感，口径同 ApiDefListIn.keyword）。
    keyword: str | None = Field(default=None, description="元素名关键字（大小写不敏感）；全空白=不过滤")
    # D220：高级搜索条件组（JSON 串，形状见 shared/filter_registry）。与 keyword / module_ids /
    # recycled 这些顶层轴并行 AND；None 或空串 = 没筛选。字段白名单在 element_services 登记。
    filter: str | None = None
    recycled: bool = False
    cursor: str | None = None
    # current（D47-b 步 5c）：页码分页入口，MS 页脚的 {current, pageSize, total} 口径。
    # None = 键集/游标路径（形状逐字节不变）；与 cursor 互斥，两者同时到场在 handler 里 400。
    # 前提天然满足：筛选（project/module/module_ids/unfiled/recycled/keyword）本来就全在
    # SQL WHERE 里，total 与 items 吃同一份条件（姊妹刀 ui_case_list 步 5a 同款注释）。
    current: int | None = None
    size: int = Field(default=50, ge=1, le=200)


class UiElementPurgeIn(BaseModel):
    """彻底删除元素（R53）：confirm_name 逐字相等 + 仅回收站 + **引用硬拦**（R106，
    与场景 purge 的分歧见 element_services.ui_element_purge 的 docstring）。"""

    project_id: str
    element_id: str
    confirm_name: str = Field(min_length=1, max_length=200)


class UiElementOut(BaseModel):
    id: str
    project_id: str
    module_id: str | None = None
    name: str
    locator_type: str
    locator: str
    comment: str | None = None
    owner_id: str | None = None
    project_public: bool = True
    status: str = "normal"
    updated_by: str | None = None
    # §11.4.18 回收站「删除人」列：updated_by 的人名形态，列表侧批量回填（element_services._user_names）。
    # 查不到 → None（前端画「—」，**不许**拿 user id 冒充人名）。正常列表该字段语义是
    # 「最后编辑人」——列只在回收站视图出现，前端注释里有这条纪律。
    updated_by_name: str | None = None
    created_at: str | None = None
    updated_at: str | None = None
    # §11.5.4 的「关联用例数」列：未回收 UI 用例数，与删除拦截同源（模块 docstring）
    used_by: int = 0


# —— 内部引用查询（R106 删除保护；不暴露 HTTP，照 scenario_case_refs）——
class UiElementRefsIn(BaseModel):
    project_id: str
    element_ids: list[str] = Field(default_factory=list)


class UiCaseRefItem(BaseModel):
    case_id: str
    case_name: str
    step_indexes: list[int] = Field(default_factory=list)
    sort: str = Field(default="P2", exclude=True)  # 服务内部排序键，不进响应 JSON


class UiElementRefGroup(BaseModel):
    element_id: str
    # 引用数**永远照报**：拦不拦由数据决定，不由「有没有权限看是谁」决定
    count: int = 0
    items: list[UiCaseRefItem] = Field(default_factory=list)


class UiElementRefsOut(BaseModel):
    groups: list[UiElementRefGroup] = Field(default_factory=list)
    # True = 有引用但明细被隐瞒（调用方缺 ui:case:read）；UI 据此说明「为什么列表是空的」
    details_hidden: bool = False


# ══════════════════════════════════ UI 用例 ══════════════════════════════════════
class UiCaseCreateIn(BaseModel):
    project_id: str
    name: str = Field(min_length=1, max_length=200)
    module_id: str | None = None
    priority: str = Field(default="P2", pattern=_PRIORITY_PATTERN)
    enabled: bool = True
    # §7.2 命令数组（扁平、无树）。默认 None 而不是 []：空用例是 `empty_steps` 那条
    # 422 的主角，默认给个空数组等于把「忘了传 steps」和「传了空序列」混成一件事。
    steps: list[dict[str, Any]] | None = None
    env_id: str | None = None
    project_public: bool = True
    # ── 0094 场景层（计划 3.1/3.2，D4/G04）──────────────────────────────
    # browser：词表 = 执行器真相（BROWSER_VALUES）；None = 跟随系统默认（执行器读
    # settings.ui_browser_channel），不是「没有浏览器」。
    browser: str | None = Field(default=None, pattern=_BROWSER_PATTERN)
    performance_mode: bool = False
    # 场景变量：名字→值的扁平映射（执行器 render 吃的就是这个形状，shared/vars.py）。
    # 0094 迁移注释写的是「JSON 列表 [{name,value,remark}]」——那是编辑器的**展示行**形状；
    # 传输与落库用 dict 才是执行器真相（render(text, variables: Mapping[str,str])），
    # 备注不进执行路径，留在前端草稿里。NULL=从未配过 vs {}=配过且清空，两态在 Out 上可分辨。
    variables: dict[str, str] | None = None
    suite_id: str | None = None


class UiCaseUpdateIn(BaseModel):
    project_id: str
    case_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    priority: str | None = Field(default=None, pattern=_PRIORITY_PATTERN)
    enabled: bool | None = None
    steps: list[dict[str, Any]] | None = None
    # 与 scenario 的 max_runtime_set 同款声明位：steps 传 null 与不传是两件事
    # （PATCH 里 None 已经是「不改」，所以清空命令序列靠这个位）。
    steps_set: bool = False
    module_id: str | None = None
    module_set: bool = False
    env_id: str | None = None
    env_set: bool = False
    project_public: bool | None = None
    # ── 0094 场景层：三个可清空字段同样需要声明位（None=不改，声明位+null=清空）──
    browser: str | None = Field(default=None, pattern=_BROWSER_PATTERN)
    browser_set: bool = False
    performance_mode: bool | None = None
    variables: dict[str, str] | None = None
    variables_set: bool = False
    suite_id: str | None = None
    suite_set: bool = False


class UiCaseGetIn(BaseModel):
    project_id: str
    case_id: str


class UiCaseDeleteIn(BaseModel):
    """回收用例。force 与 adb_case_delete / api_case_delete 同款两段式：第一段不带
    force 只 409 并把引用者列出来；第二段给「已经看见引用清单、确认要连带断掉
    场景步骤」的人——明细被隐瞒时后端连 force 一起拦（case_services.ui_case_delete）。"""

    project_id: str
    case_id: str
    force: bool = False


class UiCaseListIn(BaseModel):
    project_id: str
    module_id: str | None = None
    unfiled_only: bool = False
    recycled: bool = False
    cursor: str | None = None
    # current（D47-b 步 5a）：页码分页入口，MS 页脚的 {current, pageSize, total} 口径。
    # None = 键集/游标路径（形状逐字节不变）；与 cursor 互斥，两者同时到场在 handler 里 400。
    # 前提天然满足：这两页的筛选（project/module/unfiled/recycled）本来就全在 SQL WHERE 里，
    # 没有本地过滤要下推，total 与 items 吃同一份条件（步 4b 对接口页的前置要求在这里免费成立）。
    current: int | None = None
    size: int = Field(default=50, ge=1, le=200)
    # D213：高级搜索条件（JSON 串，字段白名单在 case_services.UI_CASE_LIST_FILTER）。
    filter: str | None = None
    # ── 0094 场景层（计划 3.1）────────────────────────────────────────────
    # 按套件筛（套件树是跨模块的执行编组，与模块树正交，两把筛子可叠加）。
    suite_id: str | None = None
    # G04 补口②：套件轴的「未编组」哨兵，与模块轴 unfiled_only（同模型上方几行）成对——
    # 左树里「未编组」这个节点要的谓词就是 suite_id IS NULL，口径同源、方向相反。
    # 与 suite_id 语义互斥（一个说「在这组里」，一个说「不在任何组里」，不可能同真）；
    # 两者同时到场时 handler 静默取一（if/elif 顺序 = 未编组优先），与模块轴
    # unfiled_only vs module_id 的既有行为逐字同族——为什么不改成响亮的 400，
    # 设计依据写在 case_services.ui_case_list 谓词段的注释里。
    suite_unfiled_only: bool = False
    # 双视图（决策 D4）：command 不是新对象，是同一批 ui_case 的**步骤展开投影**。
    # 过滤条件（module/suite/recycled/filter/keyword）两视图吃同一份 WHERE，
    # 场景视图的「共 N 条」与指令视图的「共 M 步」由同一批用例算出（M = Σstep_count）。
    # 测试锚点：test 里「计数一致」验收就是拿两视图的 case_total 对比（见 case_services
    # .ui_case_list 的 docstring）。
    view: str = Field(default="scene", pattern="^(scene|command)$")


class UiCasePurgeIn(BaseModel):
    project_id: str
    case_id: str
    confirm_name: str = Field(min_length=1, max_length=200)


class UiCaseBatchDeleteIn(BaseModel):
    """批量回收（D273，对齐 api_case_batch_delete）：全有或全无，不提供批量 force。
    D396：上限 500 与前端「选择所有数据」同尺。"""

    project_id: str
    case_ids: list[str] = Field(min_length=1, max_length=500)


class UiCaseBatchRestoreIn(BaseModel):
    """批量恢复（D273）：全有或全无；任一名被占 → 409 整批不动（单条 restore 同口径）。
    D396：上限 500 与前端「选择所有数据」同尺。"""

    project_id: str
    case_ids: list[str] = Field(min_length=1, max_length=500)


class UiCaseBatchMoveIn(BaseModel):
    """D307：批量移动到模块。`module_id=None` = 移到「未分类」（这不是「不改」——
    端点的语义就是移动，前端要「不改」就别调它，所以不需要单条 PATCH 那种 module_set 声明位）。
    全有或全无：任一 id 不在本项目的正常集合里 → 404 整批不动。
    D396：上限 500 与前端「选择所有数据」同尺。"""

    project_id: str
    case_ids: list[str] = Field(min_length=1, max_length=500)
    module_id: str | None = None


class UiCaseBatchMoveOut(BaseModel):
    """D307：批量移动回执（真实移动条数，便于前端把提示说准）。"""

    moved: int


class UiCaseBatchSuiteIn(BaseModel):
    """批量移入/移出套件（计划 3.1，照 UiCaseBatchMoveIn 的纪律）。
    `suite_id=None` = 移出套件（回到未编组）——端点语义就是移动，不需要声明位。
    全有或全无：任一 id 不在本项目的正常集合里 → 404 整批不动。
    上限 500 与「选择所有数据」同尺（D396）。"""

    project_id: str
    case_ids: list[str] = Field(min_length=1, max_length=500)
    suite_id: str | None = None


class UiCaseBatchSuiteOut(BaseModel):
    moved: int


class UiCaseRunSummaryIn(BaseModel):
    """当前页用例的「通过率」批量投影入参（计划 3.1）。

    为什么不并进 GET /ui-cases：列表有一条钉死的契约——纯列表查询对 run_record
    **零 SELECT**（tests/test_ui_case.py::test_list_does_not_touch_run_record，
    「列表页随运行数线性变慢」是它防的病）。通过率住在运行表，所以它走独立批量口
    （`api_def_case_summary_batch` 同法）：列表渲染完当前页后二次请求补这列。
    上限 500 = 页大小上限 200 的富余（批选「所有数据」也不至于开第二刀）。"""

    project_id: str
    case_ids: list[str] = Field(min_length=1, max_length=500)


class UiCaseRunSummaryRow(BaseModel):
    case_id: str
    # 最近一次**正式执行**（trigger != debug）的通过率：pass/(total−skip)，
    # 口径逐字同 execution/report_services._pass_rate（分母 ≤0 → None，前端画「—」）。
    # 「只记正式执行」与 ui_case.last_run_* 冗余列同一句话（列表页那句冻结文案的口径）。
    # 没有任何正式执行 → None（不是 0：从没跑过和跑过全挂是两句不同的话）。
    pass_rate: float | None = None


class UiCaseRunSummaryOut(BaseModel):
    # 只回仍存在且可见的用例行；被删/不可见的 id 直接缺席，前端画「—」（同批量投影纪律）
    items: list[UiCaseRunSummaryRow] = Field(default_factory=list)


class UiCaseScheduleIn(BaseModel):
    """当前页用例的「定时」批量投影入参（同 RunSummary 的分离理由）。"""

    project_id: str
    case_ids: list[str] = Field(min_length=1, max_length=500)


class UiCaseScheduleRow(BaseModel):
    case_id: str
    # schedule_task 行 today 的 subject_type 白名单**不含 ui_case**（C2 域），所以这个数
    # 今天是恒 0 的诚实测量值，不是「没接好」的谎：列渲染成「—」并带说明。
    # 等白名单加上 ui_case，本投影零改动开始出数——这是把它做成批量口而不是冗余列的原因。
    schedule_total: int = 0
    schedule_enabled: int = 0
    # 恰好一条定时时给出 cron（两行以上只报计数：多个 cron 拼一格读不出下次触发）
    cron: str | None = None


class UiCaseScheduleOut(BaseModel):
    items: list[UiCaseScheduleRow] = Field(default_factory=list)


class UiCaseCommandRow(BaseModel):
    """指令视图的一行 = （用例，步骤）对（决策 D4：同一份 ui_case.steps 的展开投影，
    不是新对象、不是新表）。用例侧字段是随行冗余，让表格不用回头 join 场景视图。"""

    case_id: str
    case_name: str
    case_priority: str = "P2"
    case_enabled: bool = True
    # 用例级筛选轴（指令视图同样要按模块/套件/环境筛，谓词与场景视图逐字同一条）
    module_id: str | None = None
    suite_id: str | None = None
    env_id: str | None = None
    env_name: str | None = None
    suite_name: str | None = None
    # 步骤在用例内的 0 起序号（协议按序执行，§7.2；执行结果 step_key 用的是 step id）
    step_index: int
    # 摊平后的键集游标（f"{case_id}#{step_index}"）：前端翻页只回这个串，别自己拼
    key: str
    # 步骤协议 id（run_step_result.step_key）；旧脏数据缺 id → None，不编一个
    step_id: str | None = None
    step_type: str | None = None
    # 原始步骤对象原样带出（含前置/后置/错误处理这些进阶键）——投影不改写数据。
    # 非 dict 的畸形旧步骤 → None + step_type=None：指令视图把它亮出来正是它的价值
    # （场景视图的逐行标红靠 issues，指令视图按步摊平后这一行直接可见）。
    step: dict[str, Any] | None = None


class UiCaseCommandPageOut(BaseModel):
    """指令视图的分页回执。为什么不复用 core 的 Page 壳：Page 只有
    items/next_cursor/total 三格，而 3.1 的验收句「同一数据两种视图计数一致」需要一个
    能直接对的数——case_total 是本次筛选下的**用例数**，与场景视图同筛选条件下的
    total 必须相等（两视图共用同一条筛选语句是构造性保证，这个字段让它可以被断言）。
    total 则是展开后的**步骤行数**（= Σ step_count，口径同场景视图的「步骤数」列）。
    注：test_d47b 钉死的是场景视图（view 缺省）的键集合，本壳只服务 view=command，
    两种形状互不冲突。"""

    items: list[UiCaseCommandRow] = Field(default_factory=list)
    next_cursor: str | None = None
    total: int = 0
    case_total: int = 0


class UiCaseOut(BaseModel):
    id: str
    project_id: str
    module_id: str | None = None
    name: str
    priority: str = "P2"
    enabled: bool = True
    steps: list[dict[str, Any]] = Field(default_factory=list)
    env_id: str | None = None
    owner_id: str | None = None
    project_public: bool = True
    status: str = "normal"
    step_count: int = 0
    last_run_at: str | None = None
    last_run_status: str | None = None
    updated_by: str | None = None
    # §11.4.18 回收站「删除人」列（与 UiElementOut 同口径：列表侧批量回填，查不到 → None）
    updated_by_name: str | None = None
    created_at: str | None = None
    updated_at: str | None = None
    # 打开老用例就看见问题，不必等保存 422（scenario_get 的 live issues 同手感）
    issues: list[dict[str, Any]] = Field(default_factory=list)
    # ── 0094 场景层（计划 3.1/3.2）──────────────────────────────────────────
    # browser：None = 跟随系统默认（执行器读 settings.ui_browser_channel）。
    browser: str | None = None
    performance_mode: bool = False
    # variables：NULL（None）= 从未配过；{} = 配过且清空。两态必须可分辨——
    # 前端「场景变量」面板用它区分「没配」与「配了个空」，执行器合并口径也看它
    # （env.vars 打底、case.variables 覆盖，见 debug_services 的接线依赖报告）。
    variables: dict[str, str] | None = None
    suite_id: str | None = None
    # 列表页专用的人名/名字回填（与 updated_by_name 同法，一次 IN 小查询）：
    # env_name/suite_name 只在 GET /ui-cases 回填；create/update/get 回 None
    # ——详情页编辑器的名字来自它自己的下拉数据源，不给同一张表开两条回填路。
    env_name: str | None = None
    suite_name: str | None = None


class UiCaseReferencesIn(BaseModel):
    """HTTP 面单条查询（§11.4.12 用例详情的「场景引用」）。

    刻意不是 `case_ids: list`：路由由注册表投影而来，`core/service.py:262-270` 把 GET
    的字段摊成 query 参数，而 FastAPI 把 required 的 list 当 **body** ——写成 list
    会得到一条「存在但永远 422」的路由（本轮实测踩过）。批量口径住在内部件
    `ui_case_refs`，与 1B 的 `scenario_references`（GET 单查）/ `scenario_case_refs`
    （内部批量）同构。
    """

    project_id: str
    case_id: str


class ScenarioRefItem(BaseModel):
    scenario_id: str
    scenario_name: str
    step_keys: list[str] = Field(default_factory=list)
    sort: str = Field(default="P2", exclude=True)


class UiCaseReferencesOut(BaseModel):
    items: list[ScenarioRefItem] = Field(default_factory=list)
    details_hidden: bool = False


# —— 内部批量件（T10 删除保护；不暴露 HTTP）——
class UiCaseRefsIn(BaseModel):
    project_id: str
    case_ids: list[str] = Field(default_factory=list)


class UiCaseRefGroup(BaseModel):
    case_id: str
    count: int = 0
    items: list[ScenarioRefItem] = Field(default_factory=list)


class UiCaseRefsOut(BaseModel):
    groups: list[UiCaseRefGroup] = Field(default_factory=list)
    details_hidden: bool = False
