"""计划域 @service（D183 步 1 本体 CRUD/归档 + 步 2 关联 CRUD/级联 + 步 3 实时状态现算）。

步 1 的四条判断，都各有一条测试钉着（tests/test_d183_plan_crud.py）：

**1. 可见性 = 按 project_id 显式过滤，不喂 `shared/visibility`。** plan_record 没有
project_public 列（理由逐字写在 models.py docstring：没有表单能把计划置为行级私有，
visibility 助手对缺列的表会静默「每行都公开」——schedule_task 同款落法）。D279 加的
owner_id 只是责任人展示/筛选位，**不参与可见性**（不按 owner 收窄）。
跨项目访问与不存在同码同文案（不泄露存在性，`_plan` 的 404 是唯一出口）。
两面都有用例：跨项目 404 且与「不存在」逐字同文；同项目内成员**都能**看见彼此的
共享计划——正向断言，守的是「我们没有行级私有」这个决定本身，将来有人给列表加
visible_clause 会红在这里。

**2. 归档走 `testplan:plan:manage`，不走 `:update`。** 照 D159 在
adb_test/device_services.py:193-194 的同款理由：MEMBER 的 `-*:manage` 显式拒绝把这一位
收窄到项目管理员及以上。归档是单向门（§六 4，无反归档路径），操作面必须比改名窄。
正常更新路径也到不了 archived，而且**到不了的方式是说得出话的**：`PlanUpdateIn` 用一枚
只拒不存的哨兵字段把 `archived` 挡在校验门外（422 + 指向 /archive），不是靠 FastAPI
丢未知键的 200——机制与理由写在 schemas.PlanUpdateIn 的 docstring。

**3. 删除是物理删**（§四 末段，照 MS，无回收站）。步 1 没有关联表，硬删没有孤儿行；
步 2 建了 plan_case_link 并**兑现级联**：plan_delete 与删关联同事务一次 commit
（判断见下面的步 2 第 3 条），用例在 test_d183_plan_links.py 里证明级联真发生。

**4. 状态只有 archived 一个持久值。** 列表/详情不回「未开始/进行中/已完成」——那是
步 3 拿关联行现算的展示态（本刀只有关联表与关联 CRUD，现算与执行率仍归步 3）。

步 2 的三条判断（各由 tests/test_d183_plan_links.py 的用例钉着；口径是业主在派活时
裁定的，业主若改口径回头改这里）：

**1. 词表四值，词表外 422。** `plan_case_link` 只收 api_case / scenario / ui_case /
adb_case（schemas.PLAN_LINK_SUBJECT_TYPES 单份词表，写入口与测试读同一份）。拒收
`inline`：它的 subject_id 是常量 "inline"（api_test/services.py:476），挂进计划会匹配到
所有 inline run，是一条永远说不清的关联；拒收 `api_definition`：不是「用例」这一层的
东西。**默默收下词表外的值 = 一条永远显示「未执行」的关联行**——判据 1 那一类病的对偶
（有写入方、没有真相）。用例各断言一次：四种合法值收、`inline` 与 `"nonsense"` 拒。

**2. uq(plan_id, subject_type, subject_id)，同计划重复挂 409；不同计划挂同一对象放行。**
重复挂会让步 3 的执行率分母重复计数（MS 的关联表同尺）。而「同一用例挂两个计划可以用
不同环境跑」是 §二 3 那条能力的全部意义——把跨计划重复也一起禁了就把这条能力禁掉了，
用例钉正反两面。

**3. 级联 = 应用层，与 plan_delete 同事务。** 全仓零 ForeignKey（grep 实测），不引入
全仓第一个外键（那是 §5 架构评审的事）：删计划前按 plan_id 删干净关联行、再删计划，
**一次 commit**。谓词只按 plan_id——不许全表删，用例断言别的计划的关联行一根毫毛没动。

步 3 的四条判断（各由 tests/test_d183_plan_status.py 的用例钉着）：

**1. 「最近一次执行」这条路走 (b)：干脆不承诺「最近」。** run_record 的
created_at/updated_at/started_at/finished_at 全是 MySQL DATETIME 精度 0（information_schema
实测），而主键是 uuid4（core/db.py:52）——同一秒内的两条 run 之间没有确定全序，任何
「取最近一条」的 ORDER BY 都是假装有秩序。本刀的状态口径本来就不需要「最近那一条的具体
身份」：每条关联只问三件**与顺序无关**的事——「有没有过终态」「终态里有没有 failed/
error」「有没有 queued/running」。代码里没有一处 run_record 的 ORDER BY，tie-break 这个
问题因此不存在，而不是被一个任意的定义掩盖掉。

**2. 有终态但混着失败 → 结论记 failed（保守口径）。** 顺序不可用 ⇒ 「最近一次的结论」
不可严格判定；一条关联若既有 passed 又有 failed 终态，报 passed 可能把最后跑挂的用例
洗成绿的——谎的方向必须是「宁可显坏」。口径写进 _link_result，用例钉「先 passed 后
failed 的乱序造行也报 failed」。

**3. 终态词表三值写死，非 passed ≠ 失败。** run_record.status 实际五值（execution/
models.py:26 的注释「passed/failed/error」是错的，实测 new_run 出生即 queued、worker
领取置 running）：已执行 = 存在 ≥1 条终态（passed/failed/error）；queued/running 算
「执行中」，不算已执行、也不算任何结论，但拉低通过率的分母（§六 3）。cancelled/skip 是
run_step_result 层的状态，不在本映射内（词表里没有它们，出现也不识别——未知状态既不
计已执行也不计执行中，保守到「什么都不算」，将来加词要过用例）。

**4. 状态一个列都不存，读面 = GET /plans/{plan_id}/status 一个端点。** 库里仍只有
archived 一个真相（步 1 的 DDL 用例继续钉列集）；本刀**不**给计划列表端点挂状态——
列表行内嵌状态要把 N 次聚合折成批查询、页内排序键也要重新定，那是另一刀的活
（§五 步 6 前端接入时再裁）。本刀无「两种排序/取数模式的列表端点」（判据 7 前提不成立：
status 端点是单计划详情形状，plan_list/plan_link_list 的页码单键 id 序原样未动）。

步 4 的四条判断（各由 tests/test_d183_plan_reports.py 的用例钉着）：

**1. 报告的「执行结论」走步 3 的 (b) 路，不写「最近一次 run」。** run_record 的四个时刻列
全是 DATETIME 精度 0、主键 uuid4——同秒两条 run 没有确定全序（步 3 判断 1 实测），
「取最近一条再抄进报告」在我们这儿做不到诚实地成立；MS 报告明细那个 last_exec_report_id
指针在开源仓永远为空（取证 §6 第 2 条），照抄 = 抄一个说谎的指针。落法：明细存
**与顺序无关的结论与计数**（executed/executing/result + 头行五个计数），判定复用步 3 的
_link_result 与三组词表、取数复用 _plan_links、算式复用 _rates/_plan_display——
**一个函数，不是两份长得像的实现**（两套判定 = 两份会各自漂移的真相，§六 3「口径逐字
相同」的实现形态就是共用代码本身）。不建 run_id/last_run_id 指针列。

**2. 没有 pass_threshold 列，「通过/未通过」轴整轴不做。** 计划 §四 表格那句「生成时抄
通过阈值进报告」落不了地的原因 = **源列不存在**（plan_record 恰好九列，步 1 DDL 用例钉着；
MS 的阈值来自它的计划表单，我们没有那一栏）。凭空造列 = 判据 1 禁的「有 schema 没写入方」，
本刀的存在意义就是不重犯它。偏差记在 PlanReport 模型 docstring；要阈值先给 plan_record
加可写源列（另一刀、另一个 §5 评审）。status 列因此装步 3 四态词表的**定格**，不是第五态。

**3. §三 3 的环闭合：明细结果的写入方 = plan_report_create 本身，与建表同刀。**
生成服务逐行现算后插入，没有「以后接」的注释；用例证明「明细里的结果由生成路径写进去、
不是默认值」。同时**大声失败**（判据 6，MS 取证 §6 第 10 条的反面）：头行 + 明细一次
commit，任何异常由路由层统一 rollback（core/service.py:361-367）——失败 = 可见的
4xx/5xx + 库里零半成品，不是被吞的日志。

**4. 级联两条链同刀接进 plan_delete：** 删计划 → 按 plan_id 删净关联、报告头，报告明细
按「本计划的报告 id 子查询」删净，**一次 commit 同事务**（全仓零外键纪律，步 2 判断 3
同款：只按自有谓词删，别的计划的行必须逐根点名没动）。摘挂（plan_link_delete）**不**动
已生成的报告明细——证据链（link_id）允许悬空引用：MS 对「删了关联、报告仍要自证当时
结论」的同款处理，明细行带快照副本，对象/关联消失后报告照读。
"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import UTC, datetime
from html import escape
from typing import Any, NamedTuple, NoReturn

from sqlalchemy import Select, and_, case, column, func, or_, select, table
from sqlalchemy import delete as sa_delete
from sqlalchemy import update as sa_update

from app.core.db import new_id
from app.core.errors import ApiError, OkOut, Page, paginate_page
from app.core.permissions import match_perm
from app.core.service import (
    ServiceResult,
    ensure_project_access,
    object_event,
    service,
    trigger_from_entry,
)
from app.modules.testplan import schemas
from app.modules.testplan.models import (
    PLAN_ENVIRONMENT_TYPES,
    PLAN_EXECUTION_MODES,
    PLAN_FUNCTIONAL_RESULTS,
    PLAN_MANUAL_STATUSES,
    PLAN_NOTIFY_EVENTS,
    PlanCaseLink,
    PlanComment,
    PlanExecConfig,
    PlanExecutionQueue,
    PlanFollower,
    PlanFunctionalDetailExec,
    PlanFunctionalExec,
    PlanFunctionalExecHistory,
    PlanModule,
    PlanRecord,
    PlanReport,
    PlanReportItem,
)
from app.shared.filter_registry import FieldDecl, ListViewFilter, register
from app.shared.reorder import ReorderIn, ReorderOut, reorder_subset, sort_key
from app.shared.tags import join_tags, split_tags

# D323 对象轴（测试计划侧发射点）。值必须与 notify/models.py 的 SUBSCRIPTION_OBJECT_TYPES /
# SUBSCRIPTION_EVENTS_BY_OBJECT["TEST_PLAN"] 逐字一致，两份都不能 import（契约 1：testplan 与
# notify 互不认识），由 tests/test_d322_object_axis.py 做相等断言钉住（第 11 道差集）。
# 只有三个事件，不是漏做两个：计划状态是**每请求现算**的（plan_status 由归档位 + 关联项执行
# 结果当场算出，plan_record 表上没有 status 列），没有落库的状态改变就没有 STATUS_CHANGED；
# 计划评论这张表在本仓不存在，一条永不触发的订阅比没有更糟（D320 裁 REPLY 同尺）。
# 复制（plan_copy）**不发 CREATE**：口径与用例轴逐字同源（前端 api/functional.ts 的
# 「脑图与批量复制不在此列」）——一次复制造一份新计划，发一条是信息、批量复制是刷屏，
# 而复制人自己就是操作人，他不需要通知告诉自己刚做了什么。
OBJECT_TYPE = "TEST_PLAN"
PLAN_EVENT_CREATE = "CREATE"
PLAN_EVENT_DELETED = "DELETED"
PLAN_EVENT_ASSIGN = "ASSIGN"


def _event_row(p: PlanRecord, **extra: Any) -> dict[str, Any]:
    """事件载荷：够 notify 解接收人（created_by/owner_id）+ 写正文，一个字段不多。

    键名与缺陷/用例侧同形（id/title + 承办人列原样 + created_by）。**没有 num**：
    plan_record 没有编号列（testplan/models.py:48-90），模板对缺 num 的行本来就不画 `#编号`
    ——为渲染好看去补一个假编号，会造出一个哪儿都查不到的号。
    没有 status：计划的「状态」是派生值不是列（见上面三个事件的理由），编一个进载荷等于
    把某一瞬间的现算结果伪装成事实。

    `follower_ids` 只有 DELETED 用（见 plan_delete 的调用处）：计划的删除是物理删，
    plan_follower 与计划同事务删净，而通知按口径发在 commit **之后**——那时按 id 现查关注表
    必然查空，「删除时通知关注人」这条最自然的订阅会永不送达。所以关注人取删除前的快照，
    与 created_by/owner_id 同机制（那两列也是**已消失的行**上的快照，钩子本来就是从载荷解
    接收人、不是回库里读）。载荷里只有用户 id，没有地址，成员位与邮箱仍在发送侧再判一次。
    """
    return {"id": p.id, "title": p.name, "owner_id": p.owner_id, "created_by": p.created_by,
            **extra}


async def _follower_ids_by_plan(db, plan_ids: list[str]) -> dict[str, list[str]]:
    """删除快照用：{plan_id: [关注人 id]}，**一条查询**取全批（批量删不能按计划数发查询）。

    缺键的 plan 表示「没人关注」（调用方 .get(...) or []）；定序只为可复现，不参与语义。
    """
    if not plan_ids:
        return {}
    out: dict[str, list[str]] = {}
    rows = (await db.execute(
        select(PlanFollower.plan_id, PlanFollower.user_id)
        .where(PlanFollower.plan_id.in_(plan_ids))
        .order_by(PlanFollower.plan_id, PlanFollower.user_id))).all()
    for pid, uid in rows:
        out.setdefault(str(pid), []).append(str(uid))
    return out


# 关联 subject 的归属校验用**表名反射**而非 import api_test/scenario/ui_test/adb_test——
# 领域模块之间零横向 import 是 import-linter 契约 1 的红线，scenario/services.py 的
# ENVIRONMENT/API_CASE 两份反射与 execution 的 ledger R28 同理由。每份只带本文件用到的列。
SUBJECT_LABELS = {
    "api_case": "接口用例",
    "scenario": "场景",
    "ui_case": "UI 用例",
    "ui_scenario": "UI 场景",
    "adb_case": "ADB 用例",
    "functional_case": "功能用例",
    "perf_case": "性能用例",
}
# env_id **只出现在 scenario/ui_case/ui_scenario 三份反射里**——api_case/adb_case/
# functional_case 没有这一列（§四 末段的现查结论：api 的环境在执行时由请求体带、adb 的
# §4.5 刻意不列；功能用例是人工执行，不绑环境）。反射列抄多了就是对不存在的列写 SQL。
# enabled **只出现在 ui_case / ui_scenario / adb_case 三份反射里**——只有这几类资产有
# 「启用/停用」开关（frontend 的「启用」列读的就是这列）。反射少抄一列不会报错，只会让
# _subject 的停用拦截静默失效——所以这几份必须显式带上。
SUBJECT_TABLES = {
    "api_case": table("api_case", column("id"), column("project_id"), column("name"), column("status")),
    "scenario": table(
        "scenario", column("id"), column("project_id"), column("name"), column("status"), column("env_id")
    ),
    "ui_case": table(
        "ui_case", column("id"), column("project_id"), column("name"), column("status"),
        column("env_id"), column("enabled"),
    ),
    "ui_scenario": table(
        "ui_scenario", column("id"), column("project_id"), column("name"), column("status"),
        column("env_id"), column("enabled"),
    ),
    "adb_case": table(
        "adb_case", column("id"), column("project_id"), column("name"), column("status"), column("enabled")
    ),
    "functional_case": table(
        "functional_case", column("id"), column("project_id"), column("name"), column("status")
    ),
    # D340：性能用例可挂进计划（读侧）。反射表只带本文件用到的列：_subject 对 perf_case
    # 不读 env_id/不读 enabled（没有停用开关，回收站=status!=normal 已拦），四列足够。
    # 结论读侧另走 perf_run 反射（压测不写 run_record，见 §173.2），不在这里体现。
    "perf_case": table(
        "perf_case", column("id"), column("project_id"), column("name"), column("status")
    ),
}
# 功能用例详情/自定义字段读取用（跨域反射，不 import functional——import-linter 契约 1）。
FUNCTIONAL_CASE = table(
    "functional_case",
    column("id"),
    column("project_id"),
    column("name"),
    column("num"),
    column("priority"),
    column("module_id"),
    column("description"),
    column("status"),
    # 0126：步骤级执行/用例详情所需列（D289 前置条件/步骤/备注 + 0125 详情字段）
    column("precondition"),
    column("steps"),
    column("remark"),
    column("step_description"),
    column("expected_result"),
    column("step_model"),
    column("case_type"),
)
# D342：计划脑图要画「本计划用到的模块子树」。模块是 functional 域的，走表名反射
# （契约 1 的既有先例，零跨模块 import）。只取画节点要用的列：id/parent_id/name/sort/status。
FUNCTIONAL_MODULE = table(
    "functional_module",
    column("id"),
    column("project_id"),
    column("parent_id"),
    column("name"),
    column("sort"),
    column("status"),
)
FUNCTIONAL_CASE_FIELD = table(
    "functional_case_custom_field",
    column("case_id"),
    column("field_id"),
    column("project_id"),
    column("value"),
)
# 环境归属校验（D181 同款，scenario/services.py 的 _env 形状）。
ENVIRONMENT = table("environment", column("id"), column("project_id"))
# R-6（0109）：资源池归属/启停校验（同 ENVIRONMENT 的跨域先例——platform_ops 在
# 契约 1 的 independence 清单之外，跨模块读池只能靠表名反射，**不 import platform_ops**）。
# 列对 platform_ops/models.py ResourcePool（:47-62）现核：id/project_id/name/enabled 四列
# 都在、名同。**刻意不带** kind/capacity：本刀只答「这个池在不在、启没启用」，
# 预测这两列会诱惑后人把「能跑什么」写进计划绑池的口径——那是调度的事，不是这一格。
RESOURCE_POOL = table("resource_pool", column("id"), column("project_id"),
                      column("name"), column("enabled"))
# 0126：计划执行配置的环境组（跨域反射 env 域，不 import env 模型——契约 1）。
ENVIRONMENT_GROUP = table(
    "environment_group", column("id"), column("project_id"), column("name"),
)
ENVIRONMENT_GROUP_ITEM = table(
    "environment_group_item", column("group_id"), column("env_id"), column("project_id"),
    column("sort"),
)
# 0126：计划列表的定时摘要（跨域反射 schedule 域）。
SCHEDULE_TASK = table(
    "schedule_task", column("id"), column("project_id"), column("subject_type"),
    column("subject_id"), column("cron"), column("enabled"),
)

# R-6 池校验的三句人话（spec §5.3 要求「不存在 / 跨项目」与「已停用」分开说）。
# Task 2 写入口（plan_update 绑池）用 _POOL_MISSING_PICK；Task 3 投递侧（_verify_pool，
# 池是计划记住的，用户此刻不一定正看着池选择器）用 _POOL_MISSING_BOUND 与 _POOL_DISABLED。
_POOL_MISSING_PICK = "选择的资源池不存在，请重新选择"
_POOL_MISSING_BOUND = "计划绑定的资源池已被删除，请重新选择"
_POOL_DISABLED = "资源池「{name}」已被停用，请改用别的池或先到资源池页启用"
# 步 3 现算的 run 侧：同样**表名反射**不 import execution 的模型（跨域取列的既有先例）。
# 走反射不是门禁逼的：契约 1 是 independence，清单逐行点名 25 个领域模块但**没有 execution**，
# 字节镜像实测 testplan→execution 后仍 4 kept / 0 broken ⇒ 这条边 ④ 不拦。走反射是维持本模块
# 「零横向 import」的惯例；本刀唯一例外是 _status_coverage_guard 里那句函数内 import，
# 它取的是词表权威常量而不是数据列。列逐个对 app/modules/execution/models.py 现核
# （RunRecord，:16-41）：id/subject_type/subject_id/project_id/status 五列都在、名同，
# D362 起再加 trigger（:25，String(16) NOT NULL，词表 debug/manual/schedule/agent/webhook）。
# 刻意**不带** started_at/finished_at/created_at——本刀的状态口径与顺序无关（步 3 判断 1
# 走 (b) 路），带时间列就会诱惑后人加 ORDER BY 假装有秩序。cancelled/skip 属
# run_step_result.status，不在这张表上（判断 3），词表也不认它们。
# R-1 T3 再加 report_id（execution/models.py:42，indexed，T2 起由四域从 ctx.report_id 盖）：
# 收尾要按「同报告还有没有 queued/running 的 run」判定（裁决 11④⑤），那是这份反射唯一
# 答不了的问。带的是**这一列**而不是那张表的 report_id 反查 run：与上面五列同一判断 ——
# 只要谓词与计数用得着的列，不要任何排序/时间列。
RUN_RECORD = table(
    "run_record",
    column("id"),
    column("project_id"),
    column("subject_type"),
    column("subject_id"),
    column("status"),
    column("trigger"),
    column("report_id"),
)
# D340：性能用例挂进计划后，结论**不**在 run_record 上——压测只写自己的 perf_run 表
# （全仓 `grep -rn "RunRecord\|run_record" app/modules/performance/` → 0 命中）。若 perf_case
# 关联行也走 run_record，关联建得起、页签画得出，但永远显示「没跑过」（§173.2 的假失败）。
# 所以 perf_case 的结论读侧单独走这只反射：列对 performance/models.py PerfRun 现核
# （case_id 是「哪个用例」，status 三值 passed/failed/error，project_id 是项目归属）。
# case_id 就是关联行的 subject_id（perf_case 的 id），无需 subject_type/subject_id 两列。
PERF_RUN = table(
    "perf_run",
    column("case_id"),
    column("project_id"),
    column("status"),
)
# 0135：执行容器耗时计算只读 report_id 名下 run 的真实起止时刻（列对 execution/models.py
# RunRecord 现核：started_at/finished_at 是执行真实窗口，可空）。
RUN_RECORD_TIMED = table(
    "run_record",
    column("project_id"),
    column("report_id"),
    column("started_at"),
    column("finished_at"),
)
# D207：计划缺陷清单跨域反射（defect 域已落地，但契约 1 禁止 import；与服务侧口径逐列现核）。
# 只带列表投影 + 谓词用到的列：recycled 是回收站轴（回收站里的缺陷不该出现在计划清单里），
# updated_at 是默认排序键之一。**不**带 description/template_id 等详情列。
DEFECT = table(
    "defect",
    column("id"),
    column("project_id"),
    column("num"),
    column("title"),
    column("status"),
    column("priority"),
    column("handle_user_id"),
    column("tags"),
    column("recycled"),
    column("created_at"),
    column("updated_at"),
)
# 缺陷↔用例关联：本项目内 `(case_type, case_id)` 指向计划内关联行。
DEFECT_CASE_LINK = table(
    "defect_case_link",
    column("id"),
    column("project_id"),
    column("defect_id"),
    column("case_id"),
    column("case_type"),
)
APP_USER = table("app_user", column("id"), column("name"))
# D206 执行人归属校验：只读 project_member 是否存在 (project_id, user_id)。
# **表名反射而非 import iam.models**——领域模块之间零横向 import 是 import-linter 契约 1
# 的红线（本文件顶部 SUBJECT_TABLES 同款理由）；这里只需要证明「是不是本项目成员」，
# 不读角色、不读用户资料，带三列都嫌多，两列谓词就够。
PROJECT_MEMBER = table(
    "project_member", column("id"), column("project_id"), column("user_id")
)
# 词表（schemas，写入口校验与测试读的同一份）与反射表不许分叉：长出一边忘另一边 =
# 校验放行后查表 KeyError 500，或表反射在的词被 422 冤杀。在 import 时大声炸，
# 不留一条任何用例都走不到的运行期兜底分支（判据 1 的同一条纪律用在代码上）。
assert frozenset(SUBJECT_TABLES) == frozenset(schemas.PLAN_LINK_SUBJECT_TYPES), (
    "SUBJECT_TABLES 与 PLAN_LINK_SUBJECT_TYPES 分叉了：" + str(sorted(SUBJECT_TABLES))
)

# D212：计划列表的可筛面（§11.5.1 / D47-a 从「接口」页铺到计划页）。字段全是 plan_record
# 上真实存在的列，白名单外的字段 → 400 带本页清单，不静默忽略。project_id 刻意不可筛
# （越权正门，由 ensure_project_access 管）；module_id **可筛**，因为它是业务属性，
# 与左树的「整棵子树」过滤是两个入口（后者走 PlanListIn.module_id，不进条件组）。
PLAN_LIST_FILTER = ListViewFilter(
    view_type="plan",
    label="测试计划",
    fields={
        "name": FieldDecl(PlanRecord.name, "text", "计划名称"),
        "description": FieldDecl(PlanRecord.description, "text", "描述"),
        # archived 在库里 NOT NULL：FieldDecl 自动拿不到「为空/不为空」。
        "archived": FieldDecl(PlanRecord.archived, "bool", "是否归档", nullable=False),
        "module_id": FieldDecl(PlanRecord.module_id, "id", "所属模块"),
        # D279：阶段/计划与实际起止/责任人（六列都是真实列，白名单外字段照旧 400）。
        "stage": FieldDecl(PlanRecord.stage, "text", "测试阶段"),
        "planned_start": FieldDecl(PlanRecord.planned_start, "time", "计划开始"),
        "planned_end": FieldDecl(PlanRecord.planned_end, "time", "计划结束"),
        "actual_start": FieldDecl(PlanRecord.actual_start, "time", "实际开始"),
        "actual_end": FieldDecl(PlanRecord.actual_end, "time", "实际结束"),
        "owner_id": FieldDecl(PlanRecord.owner_id, "id", "责任人"),
        "created_by": FieldDecl(PlanRecord.created_by, "id", "创建人"),
        "updated_by": FieldDecl(PlanRecord.updated_by, "id", "更新人"),
        "created_at": FieldDecl(PlanRecord.created_at, "time", "创建时间", nullable=False),
        "updated_at": FieldDecl(PlanRecord.updated_at, "time", "更新时间", nullable=False),
    },
    # 测试阶段（smoke/regression 这类枚举码）不进去：它是档位不是名字。
    keyword_fields=("name", "description"),
)
register(PLAN_LIST_FILTER)


def _cfg_dict(cfg: dict | None) -> dict:
    """执行配置归一（缺行 = 默认值；不把缺行说成「配置了空值」）。"""
    cfg = cfg or {}
    return {
        "execution_mode": cfg.get("execution_mode") or "serial",
        "environment_type": cfg.get("environment_type") or "JSON",
        "environment_group_id": cfg.get("environment_group_id"),
        "environment_group_name": cfg.get("environment_group_name"),
        "manual_status": cfg.get("manual_status"),
    }


def _out(p: PlanRecord, owner_name: str | None = None, created_by_name: str | None = None,
         cfg: dict | None = None, sched: dict | None = None) -> schemas.PlanOut:
    """行 → 出参。owner_name/created_by_name 由读路批量解析后传入（列表一次 IN 查询，
    避免 N+1）；没有可解析的名字时如实给 None，前端画「—」，不画裸 UUID。
    cfg/sched 是 0126 的配置与定时摘要（缺省 = 全默认 / 无定时）。"""
    c = _cfg_dict(cfg)
    s = sched or {}
    return schemas.PlanOut(
        id=p.id,
        project_id=p.project_id,
        name=p.name,
        description=p.description,
        archived=p.archived,
        module_id=p.module_id,
        stage=p.stage,
        planned_start=schemas.iso(p.planned_start),
        planned_end=schemas.iso(p.planned_end),
        actual_start=schemas.iso(p.actual_start),
        actual_end=schemas.iso(p.actual_end),
        owner_id=p.owner_id,
        owner_name=owner_name,
        # D285：标签出数组（库里是逗号串；空 = 无标签）
        tags=split_tags(p.tags),
        automatic_status_update=bool(p.automatic_status_update),
        repeat_case=bool(p.repeat_case),
        # S-7：执行完通知回显（库里就是三值串，原样透出；词表由 PLAN_NOTIFY_EVENTS 钉）
        notify_event=p.notify_event,
        # R-6（0109）：计划记住的池回显（可空 = 没选过 / 已清空）。写回显同 notify_event，
        # 缺这一位弹窗预填永远读到 null，用户以为没保存上。
        resource_pool_id=p.resource_pool_id,
        execution_mode=c["execution_mode"],
        environment_type=c["environment_type"],
        environment_group_id=c["environment_group_id"],
        environment_group_name=c["environment_group_name"],
        manual_status=c["manual_status"],
        schedule_task_id=s.get("id"),
        schedule_cron=s.get("cron"),
        schedule_enabled=(bool(s["enabled"]) if "enabled" in s else None),
        created_by=p.created_by,
        created_by_name=created_by_name,
        updated_by=p.updated_by,
        created_at=schemas.iso(p.created_at),
        updated_at=schemas.iso(p.updated_at),
    )


async def _user_names(db, ids: set[str | None]) -> dict[str, str]:
    """负责人姓名一次批量解析（APP_USER 反射，跨域零 import；defect.services 同款）。"""
    real = {i for i in ids if i}
    if not real:
        return {}
    rows = (
        await db.execute(select(APP_USER.c.id, APP_USER.c.name).where(APP_USER.c.id.in_(real)))
    ).all()
    return {r.id: r.name for r in rows}


async def _exec_cfg_map(db, plan_ids: list[str]) -> dict[str, dict]:
    """批量取计划执行配置（一次 IN 查询 + 环境组名一次 IN 查询，绝不逐行查）。"""
    if not plan_ids:
        return {}
    rows = (
        await db.execute(
            select(PlanExecConfig).where(PlanExecConfig.plan_id.in_(plan_ids))
        )
    ).scalars().all()
    if not rows:
        return {}
    group_ids = {r.environment_group_id for r in rows if r.environment_group_id}
    gnames: dict[str, str] = {}
    if group_ids:
        grows = (
            await db.execute(
                select(ENVIRONMENT_GROUP.c.id, ENVIRONMENT_GROUP.c.name)
                .where(ENVIRONMENT_GROUP.c.id.in_(group_ids))
            )
        ).all()
        gnames = {str(gid): str(name) for gid, name in grows}
    return {
        r.plan_id: {
            "execution_mode": r.execution_mode,
            "environment_type": r.environment_type,
            "environment_group_id": r.environment_group_id,
            "environment_group_name": gnames.get(r.environment_group_id or ""),
            "manual_status": r.manual_status,
        }
        for r in rows
    }


async def _schedule_map(db, project_id: str, plan_ids: list[str]) -> dict[str, dict]:
    """批量取计划的定时任务摘要（subject_type=plan；启用优先、同态按 id 稳定取一条）。"""
    if not plan_ids:
        return {}
    rows = (
        await db.execute(
            select(
                SCHEDULE_TASK.c.id, SCHEDULE_TASK.c.subject_id,
                SCHEDULE_TASK.c.cron, SCHEDULE_TASK.c.enabled,
            )
            .where(
                SCHEDULE_TASK.c.project_id == project_id,
                SCHEDULE_TASK.c.subject_type == "plan",
                SCHEDULE_TASK.c.subject_id.in_(plan_ids),
            )
            .order_by(SCHEDULE_TASK.c.id)
        )
    ).all()
    out: dict[str, dict] = {}
    for tid, sid, cron, enabled in rows:
        cur = out.get(str(sid))
        cand = {"id": str(tid), "cron": str(cron), "enabled": int(enabled)}
        if cur is None or (not cur["enabled"] and cand["enabled"]):
            out[str(sid)] = cand
    return out


async def _out_named(db, p: PlanRecord) -> schemas.PlanOut:
    """写路径（create/update/archive/copy）的回执也要带 owner_name/created_by_name 与
    执行配置/定时摘要：前端用回执原地替换行，缺名字会把「责任人/创建人」列洗成「—」。"""
    names = await _user_names(db, {p.owner_id, p.created_by})
    cfg = (await _exec_cfg_map(db, [p.id])).get(p.id)
    sched = (await _schedule_map(db, p.project_id, [p.id])).get(p.id)
    return _out(
        p,
        names.get(p.owner_id) if p.owner_id else None,
        names.get(p.created_by) if p.created_by else None,
        cfg,
        sched,
    )


def _check_execution_mode(value: str | None) -> None:
    if value is not None and value not in PLAN_EXECUTION_MODES:
        raise ApiError(
            "invalid_execution_mode", "execution_mode 只支持 " + "/".join(PLAN_EXECUTION_MODES),
            422, {"execution_mode": value, "allowed": list(PLAN_EXECUTION_MODES)},
        )


def _check_environment_type(value: str | None) -> None:
    if value is not None and value not in PLAN_ENVIRONMENT_TYPES:
        raise ApiError(
            "invalid_environment_type",
            "environment_type 只支持 " + "/".join(PLAN_ENVIRONMENT_TYPES),
            422, {"environment_type": value, "allowed": list(PLAN_ENVIRONMENT_TYPES)},
        )


def _check_manual_status(value: str | None) -> None:
    if value is not None and value not in PLAN_MANUAL_STATUSES:
        raise ApiError(
            "invalid_manual_status", "manual_status 只支持 " + "/".join(PLAN_MANUAL_STATUSES),
            422, {"manual_status": value, "allowed": list(PLAN_MANUAL_STATUSES)},
        )


async def _check_env_group(db, project_id: str, group_id: str | None) -> str | None:
    """环境组必须属于本项目（跨项目与不存在同码同文案 422；返回组名）。"""
    if group_id is None:
        return None
    row = (
        await db.execute(
            select(ENVIRONMENT_GROUP.c.id, ENVIRONMENT_GROUP.c.name).where(
                ENVIRONMENT_GROUP.c.id == group_id,
                ENVIRONMENT_GROUP.c.project_id == project_id,
            )
        )
    ).first()
    if row is None:
        raise ApiError(
            "environment_group_not_found", "环境组不存在或不属于本项目", 422,
            {"environment_group_id": group_id},
        )
    return str(row[1])


async def _check_exec_config(db, project_id: str, *, mode: str, env_type: str,
                             group_id: str | None) -> None:
    """合并后的执行配置校验：GROUP 必须有环境组且组存在。"""
    _check_execution_mode(mode)
    _check_environment_type(env_type)
    if group_id is not None:
        await _check_env_group(db, project_id, group_id)
    if env_type == "GROUP" and not group_id:
        raise ApiError(
            "environment_group_required", "环境类型为 GROUP 时必须选择环境组", 422,
            {"environment_type": env_type},
        )


async def _env_group_env_id(db, project_id: str, group_id: str | None) -> str | None:
    """环境组在本项目内解析出的第一个仍存在的环境 id（按组内 sort/env_id 定序）。"""
    if not group_id:
        return None
    rows = (
        await db.execute(
            select(ENVIRONMENT_GROUP_ITEM.c.env_id)
            .where(
                ENVIRONMENT_GROUP_ITEM.c.group_id == group_id,
                ENVIRONMENT_GROUP_ITEM.c.project_id == project_id,
            )
            .order_by(ENVIRONMENT_GROUP_ITEM.c.sort, ENVIRONMENT_GROUP_ITEM.c.env_id)
        )
    ).all()
    for (env_id,) in rows:
        hit = (
            await db.execute(
                select(ENVIRONMENT.c.id).where(
                    ENVIRONMENT.c.id == env_id, ENVIRONMENT.c.project_id == project_id
                )
            )
        ).first()
        if hit is not None:
            return str(env_id)
    return None


def _as_naive_utc(dt: datetime | None) -> datetime | None:
    if dt is None or dt.tzinfo is None:
        return dt
    return dt.astimezone(UTC).replace(tzinfo=None)


def _check_span(start: datetime | None, end: datetime | None, label: str) -> None:
    """结束早于开始 → 422。比较前统一成 naive UTC（带 Z 与不带 Z 的输入混比会 TypeError）。"""
    s, e = _as_naive_utc(start), _as_naive_utc(end)
    if s is not None and e is not None and e < s:
        raise ApiError(
            "invalid_time_range", label + "结束时间早于开始时间", 422,
            {"start": schemas.iso(start), "end": schemas.iso(end)},
        )


def _check_notify_event(value: str | None) -> None:
    """`notify_event` 词表外 → 422，`details.allowed` 列全部合法值（S-7）。

    形状照 `notify/inbox_services._check_event`（:78-86）：枚外值**显式拒绝**而不是静默改成
    `none`。静默改值的代价是「我明明选了每次执行后，怎么还是收不到」——那句话里没有一处
    指向拼错的那个词，而 422 + allowed 一句话就把它说完了。
    `None` 放行是更新路径的「本次不带这一栏」（PlanUpdateIn 的 `str | None`），不是「改成空」。
    """
    if value is not None and value not in PLAN_NOTIFY_EVENTS:
        raise ApiError(
            "invalid_notify_event", "notify_event 不在词表内", 422,
            {"notify_event": value, "allowed": list(PLAN_NOTIFY_EVENTS)},
        )


# ── D231：关注（plan_follower）的两次现查 ──────────────────────────────────────
# 关注态**不存进 PlanOut**：真相在 plan_follower 的行在不在，读取路径每次现查——
# 存一列 followed 就是第二份会漂移的真相（缺陷关注同款：defect/services._followed_ids）。

async def _followed_ids(db, plan_ids: list[str], user_id: str) -> set[str]:
    """本页里「我关注了哪些」——一条 IN 查询批量取，绝不逐行查（N+1）。"""
    if not plan_ids:
        return set()
    rows = (
        await db.execute(
            select(PlanFollower.plan_id).where(
                PlanFollower.plan_id.in_(plan_ids), PlanFollower.user_id == user_id
            )
        )
    ).scalars().all()
    return set(rows)


async def _follower_count(db, plan_id: str) -> int:
    return int(
        (
            await db.execute(
                select(func.count()).select_from(PlanFollower).where(
                    PlanFollower.plan_id == plan_id
                )
            )
        ).scalar_one()
    )


async def _plan(db, project_id: str, plan_id: str) -> PlanRecord:
    """按 (id, project_id) 取行；别项目的计划与不存在同码同文案（不泄露存在性）。

    project_id 谓词是本表可见性的**全部**实现（判断 1）：没有第二层行级过滤，
    列表谓词与这里的谓词同尺——「列表里看得见」与「详情取得到」是同一个条件。
    """
    p = (
        await db.execute(
            select(PlanRecord).where(PlanRecord.id == plan_id, PlanRecord.project_id == project_id)
        )
    ).scalar_one_or_none()
    if p is None:
        raise ApiError("not_found", "计划不存在", 404, {"plan_id": plan_id})
    return p


async def _name_dup(db, project_id: str, name: str) -> None:
    """同项目重名 → 409（uq_plan_record_project_name 的预检，env_create 同款）。

    没有 `exclude` 参数：改名的调用方只在「名字真的变了」时才走到这里（plan_update），
    而名字变了的匹配行必然是另一条——排除自己那行是个永不生效的分支。
    saved_view_update 的同款裁决（view_services._assert_name_free docstring），照抄结论。
    """
    stmt = select(PlanRecord.id).where(PlanRecord.project_id == project_id, PlanRecord.name == name)
    if (await db.execute(stmt.limit(1))).first() is not None:
        raise ApiError("conflict", "计划名已存在", 409, {"name": name})


async def _module(db, project_id: str, module_id: str) -> PlanModule:
    """按 (id, project_id) 取模块；别项目与不存在同码同文案（计划模块树没有回收站，
    所以只有一种「取不到」，不像 functional 还要区分在回收站）。"""
    m = (
        await db.execute(
            select(PlanModule).where(PlanModule.id == module_id, PlanModule.project_id == project_id)
        )
    ).scalar_one_or_none()
    if m is None:
        raise ApiError("not_found", "模块不存在", 404, {"module_id": module_id})
    return m


async def _pool_ref(db, project_id: str, pool_id: str, *, missing: str) -> tuple[str, str]:
    """按 (id, project_id, enabled) 校验资源池，返回 (id, name)。

    答的是「你这次提交的配置值合不合法」，与 `_module`/`_env` 答的「我要操作的对象在
    不在」不是一回事（Task 2 裁定三）：三种不合法分开说人话 ——
    - 查不到（不存在**或跨项目**）→ 400，message 由 `missing` 给（跨项目与不存在
      **逐字同文案**，照 `_module` 的家规保留，不泄漏别人的池存在性；腿 D 钉的就是它）；
    - `enabled` 为假 → 400「已被停用」。
    用 `select(RESOURCE_POOL)` 一条查询取 id/name/enabled 再自己判 enabled，**不要**
    `select(...).where(enabled)` 把「不存在」与「已停用」压成同一个答案（spec §5.3）。
    状态码刻意用 400 不用 404：`_module` 的 404 是「你要操作的那个模块丢了」，这 400 是
    「你提交的配置值是坏的」——spec §5.3 直接要求「不存在/跨项目/已停用」分开报错。
    Task 3 的 `_verify_pool` 复用本函数（换 `missing=_POOL_MISSING_BOUND`）。
    """
    hit = (
        await db.execute(
            select(RESOURCE_POOL.c.id, RESOURCE_POOL.c.name, RESOURCE_POOL.c.enabled)
            .where(RESOURCE_POOL.c.id == pool_id, RESOURCE_POOL.c.project_id == project_id)
        )
    ).first()
    if hit is None:
        raise ApiError("invalid", missing, 400, {"resource_pool_id": pool_id})
    pool_id_, name, enabled = hit
    if not enabled:
        raise ApiError("invalid", _POOL_DISABLED.format(name=name), 400,
                       {"resource_pool_id": pool_id_})
    return pool_id_, name


async def _verify_pool(db, project_id: str, plan: PlanRecord) -> tuple[str, str] | None:
    """投递前的资源池校验：计划没绑池 → None，绑了 → 复用 `_pool_ref` 返回 `(pool_id, pool_name)`。

    放置顺序（在 `plan_execute` 里，归档门之后、建报告之前，spec §5.3）一次满足三件事：
    - **一条不投**：坏池 400 抛穿整个函数，投递循环根本走不到；
    - **一份报告不生**：校验点在 `if links:` 那次建 `plan_report` 容器**之前**，抛穿即容器没建；
    - **`execution_times` 不加**：本函数那唯一一次 `await ctx.db.commit()` 远在其后，且自
      `_plan` 到那次 commit 都在**同一条事务**里 —— 中途 raise 什么都留不下。
    另外两件事由同一次放置钉住：**零关联计划**配了坏池照样 400（否则它 200/`submitted=0`，
    把一个坏配置说成「跑完了，只是没东西跑」）；**归档永远优先**（归档是终态、不是配置能修的，
    那条 409 已有裁决钉着 ⇒ 顺序是**设计**不是巧合，腿 J 钉的就是它）。

    `missing` 用 `_POOL_MISSING_BOUND` 而不是 `_POOL_MISSING_PICK`：这条路径的「查不到」是
    **计划记住的指针悬空**（池被删了不会反向清 `plan_record.resource_pool_id`），不是用户此刻
    正看着池选择器选错 —— 两种语境两句话，spec §5.3。
    """
    if plan.resource_pool_id is None:
        return None
    return await _pool_ref(db, project_id, plan.resource_pool_id, missing=_POOL_MISSING_BOUND)


async def _sibling_name_taken(
    db, project_id: str, parent_id: str | None, name: str, exclude: str | None = None
) -> bool:
    """同父下重名预检（DB 约束在 parent_id NULL 时不拦重复，服务层才是真正生效的门）。"""
    stmt = select(PlanModule.id).where(
        PlanModule.project_id == project_id, PlanModule.name == name
    )
    stmt = (
        stmt.where(PlanModule.parent_id.is_(None))
        if parent_id is None
        else stmt.where(PlanModule.parent_id == parent_id)
    )
    if exclude is not None:
        stmt = stmt.where(PlanModule.id != exclude)
    return (await db.execute(stmt.limit(1))).first() is not None


async def _would_cycle(db, project_id: str, module_id: str, new_parent: str | None) -> bool:
    """沿新父链上溯，撞到自己 = 成环。guard 兜住「库里已有环」的脏数据（不死循环）。"""
    cur = new_parent
    guard = 0
    while cur:
        if cur == module_id:
            return True
        row = (
            await db.execute(
                select(PlanModule.parent_id).where(
                    PlanModule.id == cur, PlanModule.project_id == project_id
                )
            )
        ).first()
        cur = row[0] if row else None
        guard += 1
        if guard > 10000:
            return True
    return False


def _module_children_map(rows: list[PlanModule]) -> dict[str | None, list[PlanModule]]:
    kids: dict[str | None, list[PlanModule]] = {}
    for m in rows:
        kids.setdefault(m.parent_id, []).append(m)
    for v in kids.values():
        v.sort(key=lambda x: (x.sort, x.name, x.id))
    return kids


def _module_subtree_ids(rows: list[PlanModule], root_id: str) -> set[str]:
    """root 及其整棵子树的 id 集合（内存里走一遍，模块树规模是几十上百个节点，
    不值当为一条列表过滤发递归 CTE）。rows 是本项目的全部模块行。"""
    kids = _module_children_map(rows)
    out = {root_id}
    stack = [root_id]
    while stack:
        cur = stack.pop()
        for child in kids.get(cur, ()):
            if child.id not in out:  # 脏数据成环时不死循环
                out.add(child.id)
                stack.append(child.id)
    return out


def _build_module_tree(
    rows: list[PlanModule], counts: dict[str, int]
) -> list[schemas.PlanModuleNode]:
    by_id = {
        m.id: schemas.PlanModuleNode(
            id=m.id,
            parent_id=m.parent_id,
            name=m.name,
            sort=m.sort,
            plan_count=counts.get(m.id, 0),
        )
        for m in rows
    }
    roots: list[schemas.PlanModuleNode] = []
    for m in sorted(rows, key=lambda x: (x.sort, x.name, x.id)):
        node = by_id[m.id]
        if m.parent_id and m.parent_id in by_id:
            by_id[m.parent_id].children.append(node)
        else:
            roots.append(node)
    return roots


@service(
    perm="testplan:plan:read",
    effect="read",
    name="plan_module_tree",
    description="计划模块树（每个模块的直属计划数 + 未分组计划数；计数含归档计划）",
    http={"method": "GET", "path": "/plan-modules/tree", "tags": ["testplan"], "status": 200},
)
async def plan_module_tree(payload: schemas.PlanModuleTreeIn, ctx) -> schemas.PlanModuleTreeOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:plan:read")
    assert ctx.db is not None
    rows = (
        await ctx.db.execute(select(PlanModule).where(PlanModule.project_id == payload.project_id))
    ).scalars().all()
    counts: dict[str, int] = {}
    if rows:
        cr = (
            await ctx.db.execute(
                select(PlanRecord.module_id, func.count())
                .where(
                    PlanRecord.project_id == payload.project_id,
                    PlanRecord.module_id.is_not(None),
                )
                .group_by(PlanRecord.module_id)
            )
        ).all()
        counts = {mid: int(n) for mid, n in cr if mid is not None}
    unassigned = int(
        (
            await ctx.db.execute(
                select(func.count())
                .select_from(PlanRecord)
                .where(
                    PlanRecord.project_id == payload.project_id,
                    PlanRecord.module_id.is_(None),
                )
            )
        ).scalar_one()
    )
    return schemas.PlanModuleTreeOut(
        nodes=_build_module_tree(list(rows), counts), unassigned_count=unassigned
    )


@service(
    perm="testplan:plan:create",
    effect="write",
    name="plan_module_create",
    description="新建计划模块（父模块须在本项目；同父重名 409）",
    http={"method": "POST", "path": "/plan-modules", "tags": ["testplan"], "status": 201},
)
async def plan_module_create(payload: schemas.PlanModuleCreateIn, ctx) -> schemas.PlanModuleNode:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:plan:create")
    assert ctx.db is not None
    if payload.parent_id is not None:
        await _module(ctx.db, payload.project_id, payload.parent_id)
    if await _sibling_name_taken(ctx.db, payload.project_id, payload.parent_id, payload.name):
        raise ApiError("conflict", "同一父模块下名称已存在", 409, {"name": payload.name})
    m = PlanModule(
        project_id=payload.project_id,
        parent_id=payload.parent_id,
        name=payload.name,
        sort=payload.sort,
    )
    ctx.db.add(m)
    await ctx.db.commit()
    return schemas.PlanModuleNode(
        id=m.id, parent_id=m.parent_id, name=m.name, sort=m.sort, plan_count=0
    )


@service(
    perm="testplan:plan:update",
    effect="write",
    name="plan_module_update",
    description="改名/移动/排序计划模块（防环 422、同父重名 409）",
    http={"method": "PATCH", "path": "/plan-modules/{module_id}", "tags": ["testplan"], "status": 200},
)
async def plan_module_update(payload: schemas.PlanModuleUpdateIn, ctx) -> schemas.PlanModuleNode:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:plan:update")
    assert ctx.db is not None
    m = await _module(ctx.db, payload.project_id, payload.module_id)
    parent_id = m.parent_id
    if payload.parent_set:
        parent_id = payload.parent_id
        if parent_id is not None:
            await _module(ctx.db, payload.project_id, parent_id)
            if await _would_cycle(ctx.db, payload.project_id, m.id, parent_id):
                raise ApiError("cycle", "不能把模块移动到自己的子树里", 422, {"module_id": m.id})
    name = payload.name if payload.name is not None else m.name
    if (payload.name is not None and payload.name != m.name) or payload.parent_set:
        if await _sibling_name_taken(
            ctx.db, payload.project_id, parent_id, name, exclude=m.id
        ):
            raise ApiError("conflict", "同一父模块下名称已存在", 409, {"name": name})
    m.name = name
    m.parent_id = parent_id
    if payload.sort is not None:
        m.sort = payload.sort
    await ctx.db.commit()
    count = int(
        (
            await ctx.db.execute(
                select(func.count())
                .select_from(PlanRecord)
                .where(
                    PlanRecord.project_id == payload.project_id,
                    PlanRecord.module_id == m.id,
                )
            )
        ).scalar_one()
    )
    return schemas.PlanModuleNode(
        id=m.id, parent_id=m.parent_id, name=m.name, sort=m.sort, plan_count=count
    )


@service(
    perm="testplan:plan:delete",
    effect="destructive",
    name="plan_module_delete",
    description="删除计划模块（有子模块或计划 → 409；不递归删计划）",
    http={"method": "POST", "path": "/plan-modules/{module_id}/delete", "tags": ["testplan"], "status": 200},
)
async def plan_module_delete(payload: schemas.PlanModuleGetIn, ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:plan:delete")
    assert ctx.db is not None
    m = await _module(ctx.db, payload.project_id, payload.module_id)
    kids = int(
        (
            await ctx.db.execute(
                select(func.count())
                .select_from(PlanModule)
                .where(PlanModule.project_id == payload.project_id, PlanModule.parent_id == m.id)
            )
        ).scalar_one()
    )
    plans = int(
        (
            await ctx.db.execute(
                select(func.count())
                .select_from(PlanRecord)
                .where(
                    PlanRecord.project_id == payload.project_id,
                    PlanRecord.module_id == m.id,
                )
            )
        ).scalar_one()
    )
    if kids or plans:
        raise ApiError(
            "module_not_empty",
            "模块下还有 " + str(kids) + " 个子模块、" + str(plans) + " 个计划，不能删除",
            409,
            {"module_id": m.id, "children": kids, "plans": plans},
        )
    await ctx.db.delete(m)
    await ctx.db.commit()
    return OkOut(ok=True)


@service(
    perm="testplan:plan:create",
    effect="write",
    name="plan_create",
    description="在项目中创建测试计划（同项目重名 409；新建即未归档的项目级共享计划）",
    http={"method": "POST", "path": "/plans", "tags": ["testplan"], "status": 201},
)
async def plan_create(payload: schemas.PlanCreateIn, ctx) -> schemas.PlanOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:plan:create")
    assert ctx.db is not None
    await _name_dup(ctx.db, payload.project_id, payload.name)
    if payload.module_id is not None:
        await _module(ctx.db, payload.project_id, payload.module_id)
    # D279：责任人必须是本项目成员；两对时间必须同向（结束不早于开始）。
    if payload.owner_id is not None:
        await _check_owner(ctx.db, payload.project_id, payload.owner_id)
    _check_span(payload.planned_start, payload.planned_end, "计划")
    _check_span(payload.actual_start, payload.actual_end, "实际")
    _check_notify_event(payload.notify_event)
    # 0126：执行配置校验（环境类型 GROUP 必须有本项目环境组）+ 手动状态词表。
    _check_manual_status(payload.manual_status)
    await _check_exec_config(
        ctx.db, payload.project_id, mode=payload.execution_mode,
        env_type=payload.environment_type, group_id=payload.environment_group_id,
    )
    p = PlanRecord(
        project_id=payload.project_id,
        name=payload.name,
        description=payload.description,
        module_id=payload.module_id,
        stage=payload.stage,
        # 统一落 naive UTC：不落的话，create 回执是入参原偏移（+08:00），list/get 是库里
        # 读回的 UTC——同一条记录两种写法，前端按同一格式解析会看到「保存后变了」。
        planned_start=_as_naive_utc(payload.planned_start),
        planned_end=_as_naive_utc(payload.planned_end),
        actual_start=_as_naive_utc(payload.actual_start),
        actual_end=_as_naive_utc(payload.actual_end),
        owner_id=payload.owner_id,
        # D285：标签（去空白/去重保序；空 = 无标签）
        tags=join_tags(payload.tags),
        automatic_status_update=payload.automatic_status_update,
        repeat_case=payload.repeat_case,
        # S-7：不通知/仅失败/每次都通知（词表已在上面 _check_notify_event 验过）
        notify_event=payload.notify_event,
        created_by=ctx.user_id,
        updated_by=ctx.user_id,
    )
    ctx.db.add(p)
    await ctx.db.flush()
    # 缺行 = 默认值（serial/JSON/无手动状态）；只有显式写了非默认值才落配置行。
    if (payload.execution_mode != "serial" or payload.environment_type != "JSON"
            or payload.environment_group_id is not None or payload.manual_status is not None):
        ctx.db.add(
            PlanExecConfig(
                plan_id=p.id,
                project_id=payload.project_id,
                execution_mode=payload.execution_mode,
                environment_type=payload.environment_type,
                environment_group_id=payload.environment_group_id,
                manual_status=payload.manual_status,
                created_by=ctx.user_id,
                updated_by=ctx.user_id,
            )
        )
    await ctx.db.commit()
    # D323 发射点：新建计划 = CREATE（口径与缺陷/用例轴逐字同源：业务 commit 之后才发，
    # 返回值不读——通知失败不改写「计划已建」这个事实）。
    await object_event(ctx.db, project_id=p.project_id, object_type=OBJECT_TYPE,
                       event=PLAN_EVENT_CREATE, operator_id=ctx.user_id,
                       objects=[_event_row(p)])
    return await _out_named(ctx.db, p)


@service(
    perm="testplan:plan:read",
    effect="read",
    name="plan_list",
    description="列出本项目的测试计划（页码分页；未归档与已归档都在列表里，archived 是列不是筛选）",
    http={"method": "GET", "path": "/plans", "tags": ["testplan"], "status": 200},
)
async def plan_list(payload: schemas.PlanListIn, ctx) -> ServiceResult:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:plan:read")
    assert ctx.db is not None
    if payload.module_id is not None and payload.unassigned:
        raise ApiError(
            "validation_failed",
            "module_id 与 unassigned 不能同时指定（一个是某模块的子树、一个是未分组）",
            422,
        )
    # project_id 单谓词 = 判断 1 的列表侧；归档件不藏：MS 的计划列表是含归档的（归档件
    # 在执行编排里被跳过，但列得出来），藏起来会让「归档去哪了」变成失踪案。
    stmt = (
        select(PlanRecord)
        .where(PlanRecord.project_id == payload.project_id,
               PLAN_LIST_FILTER.parse(payload.filter))
        # 2026-12-11：手工顺序（sort=0 排最后），未排过时 id 升序原样。
        .order_by(*sort_key(PlanRecord), PlanRecord.id)
    )
    if payload.unassigned:
        stmt = stmt.where(PlanRecord.module_id.is_(None))
    elif payload.module_id is not None:
        # 点父节点看整棵子树（MS 左树行为）。目标模块须在本项目，否则 404——
        # 但过滤结果为空不返回 404（空列表是合法答案）。
        await _module(ctx.db, payload.project_id, payload.module_id)
        rows = (
            await ctx.db.execute(
                select(PlanModule).where(PlanModule.project_id == payload.project_id)
            )
        ).scalars().all()
        stmt = stmt.where(
            PlanRecord.module_id.in_(_module_subtree_ids(list(rows), payload.module_id))
        )
    # D285：标签精确筛选（FIND_IN_SET，不是 LIKE——「bug1」不被「bug」命中）；
    # 全空白 = 不过滤。与模块/关注/条件组并行 AND（不是模块过滤的 elif 分支）。
    if payload.tag and payload.tag.strip():
        stmt = stmt.where(func.find_in_set(payload.tag.strip(), PlanRecord.tags) > 0)
    if payload.followed_by_me:
        # D231：视图轴与缺陷 followed_by_me 同尺——project_id 一并带上，跨项目的关注行
        # 不会把别的项目的计划勾出来（关注行本身也带 project_id，这里再钉一次同项目）。
        stmt = stmt.where(
            PlanRecord.id.in_(
                select(PlanFollower.plan_id).where(
                    PlanFollower.user_id == ctx.user_id,
                    PlanFollower.project_id == payload.project_id,
                )
            )
        )
    page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    followed = await _followed_ids(ctx.db, [p.id for p in page.items], ctx.user_id)
    # D279：责任人姓名一次批量解析（本页 IN 查询，绝不逐行 join/查询）。
    # 0126：创建人姓名、执行配置、定时摘要同样本页批量取（不逐行 N+1）。
    names = await _user_names(
        ctx.db, {p.owner_id for p in page.items} | {p.created_by for p in page.items})
    plan_ids = [p.id for p in page.items]
    cfg_map = await _exec_cfg_map(ctx.db, plan_ids)
    sched_map = await _schedule_map(ctx.db, payload.project_id, plan_ids)
    return Page(
        items=[
            schemas.PlanListRowOut(
                **_out(
                    p,
                    names.get(p.owner_id) if p.owner_id else None,
                    names.get(p.created_by) if p.created_by else None,
                    cfg_map.get(p.id),
                    sched_map.get(p.id),
                ).model_dump(),
                followed=p.id in followed,
            )
            for p in page.items
        ],
        next_cursor=None,
        total=page.total,
    )


@service(
    perm="testplan:plan:read",
    effect="read",
    name="plan_get",
    description="获取计划详情（跨项目与不存在同码同文案；含我的关注态与关注总数）",
    http={"method": "GET", "path": "/plans/{plan_id}", "tags": ["testplan"], "status": 200},
)
async def plan_get(payload: schemas.PlanGetIn, ctx) -> schemas.PlanDetailOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:plan:read")
    assert ctx.db is not None
    p = await _plan(ctx.db, payload.project_id, payload.plan_id)
    # 两个数都现查 plan_follower（本函数是唯一读路）：详情页的「关注/取消关注」与
    # 「N 人关注」不存冗余列，列表也没有给过这两个数（PlanListRowOut 只有 followed）。
    followed = p.id in await _followed_ids(ctx.db, [p.id], ctx.user_id)
    return schemas.PlanDetailOut(
        **(await _out_named(ctx.db, p)).model_dump(), followed=followed,
        follower_count=await _follower_count(ctx.db, p.id),
    )


@service(
    perm="testplan:plan:update",
    effect="write",
    name="plan_follow",
    description="关注计划（幂等；写副作用走写位，不借用 read——MS 用 READ 位，我们不用）",
    http={"method": "POST", "path": "/plans/{plan_id}/follow", "tags": ["testplan"]},
)
async def plan_follow(payload: schemas.PlanFollowIn, ctx) -> schemas.PlanFollowOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:plan:update")
    assert ctx.db is not None
    await _plan(ctx.db, payload.project_id, payload.plan_id)
    exists = (
        await ctx.db.execute(
            select(PlanFollower).where(
                PlanFollower.plan_id == payload.plan_id, PlanFollower.user_id == ctx.user_id
            )
        )
    ).scalar_one_or_none()
    if exists is None:
        ctx.db.add(
            PlanFollower(
                plan_id=payload.plan_id, user_id=ctx.user_id,
                project_id=payload.project_id, created_at=datetime.now(UTC),
            )
        )
        await ctx.db.commit()
    return schemas.PlanFollowOut(
        following=True, follower_count=await _follower_count(ctx.db, payload.plan_id)
    )


@service(
    perm="testplan:plan:update",
    effect="write",
    name="plan_unfollow",
    description="取消关注计划（幂等；未关注时也回 following=false）",
    http={"method": "POST", "path": "/plans/{plan_id}/unfollow", "tags": ["testplan"]},
)
async def plan_unfollow(payload: schemas.PlanFollowIn, ctx) -> schemas.PlanFollowOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:plan:update")
    assert ctx.db is not None
    await _plan(ctx.db, payload.project_id, payload.plan_id)
    row = (
        await ctx.db.execute(
            select(PlanFollower).where(
                PlanFollower.plan_id == payload.plan_id, PlanFollower.user_id == ctx.user_id
            )
        )
    ).scalar_one_or_none()
    if row is not None:
        await ctx.db.delete(row)
        await ctx.db.commit()
    return schemas.PlanFollowOut(
        following=False, follower_count=await _follower_count(ctx.db, payload.plan_id)
    )


@service(
    perm="testplan:plan:update",
    effect="write",
    name="plan_sort",
    description="计划列表拖拽排序（ids 的先后即这些行在列表里的新顺序；只含本次可见的行）",
    http={"method": "POST", "path": "/plans/sort", "tags": ["testplan"], "status": 200},
)
async def plan_sort(payload: ReorderIn, ctx) -> ReorderOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:plan:update")
    assert ctx.db is not None
    updated = await reorder_subset(
        ctx.db, PlanRecord,
        (PlanRecord.project_id == payload.project_id,),
        payload.ids)
    return ReorderOut(updated=updated)


@service(
    perm="testplan:plan:update",
    effect="write",
    name="plan_update",
    description="修改计划名称/描述（**改不了归档**——归档走 /plans/{plan_id}/archive，:manage）",
    http={"method": "PATCH", "path": "/plans/{plan_id}", "tags": ["testplan"], "status": 200},
)
async def plan_update(payload: schemas.PlanUpdateIn, ctx) -> schemas.PlanOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:plan:update")
    assert ctx.db is not None
    p = await _plan(ctx.db, payload.project_id, payload.plan_id)
    # D323：ASSIGN 的判据需要**旧责任人**，所以在这里留一份快照——一旦走到下面的
    # `p.owner_id = payload.owner_id`，「换了人」这件事就再无第三处知道（用例轴同法：from_owner_id）。
    from_owner_id = p.owner_id
    if payload.name is not None and payload.name != p.name:
        await _name_dup(ctx.db, payload.project_id, payload.name)
        p.name = payload.name
    if payload.description is not None:
        p.description = payload.description
    if payload.module_set:
        # 显式哨兵：module_id 给 None = 移出到未分组（否则「不传」与「传 null」分不开）。
        if payload.module_id is not None:
            await _module(ctx.db, payload.project_id, payload.module_id)
        p.module_id = payload.module_id
    # R-6（0109）：资源池是**可清空的**，同样用 `resource_pool_set` 显式哨兵——
    # 不带 = 本次不动这一格（plans.tsx 那种整单 PATCH 不发这个哨兵，改名字不许把池
    # 顺手抹掉，腿 F2）；带 true + null = 清空（弹窗里点「不指定池」）。
    if payload.resource_pool_set:
        # 只在真动这一格时才要求 resource:pool:read（spec §5.2）——否则一个看不见池的
        # 人可以把计划绑到任意池上；但**没动这一格的 PATCH** 不该因为缺这个位而 403。
        ctx.require("resource:pool:read")
        if payload.resource_pool_id is not None:
            await _pool_ref(ctx.db, payload.project_id, payload.resource_pool_id,
                            missing=_POOL_MISSING_PICK)
        p.resource_pool_id = payload.resource_pool_id
    # D279：五个可清空位同样用显式哨兵（带 null = 清空，不带 = 不动）。
    if payload.stage_set:
        p.stage = payload.stage
    if payload.planned_start_set:
        p.planned_start = _as_naive_utc(payload.planned_start)
    if payload.planned_end_set:
        p.planned_end = _as_naive_utc(payload.planned_end)
    if payload.actual_start_set:
        p.actual_start = _as_naive_utc(payload.actual_start)
    if payload.actual_end_set:
        p.actual_end = _as_naive_utc(payload.actual_end)
    if payload.owner_set:
        if payload.owner_id is not None:
            await _check_owner(ctx.db, payload.project_id, payload.owner_id)
        p.owner_id = payload.owner_id
    # D285：标签三态（None = 不改、[] = 清空）
    if payload.tags is not None:
        p.tags = join_tags(payload.tags)
    # D292：两个开关是表单整单提交，带了就改（与 stage 等 *_set 位不同——它们允许
    # 「本次不动」，布尔开关在表单里永远有值）。
    if payload.automatic_status_update is not None:
        p.automatic_status_update = payload.automatic_status_update
    if payload.repeat_case is not None:
        p.repeat_case = payload.repeat_case
    # S-7：三值开关与两个布尔同款——表单整单提交，带了就改，None = 本次不动（不带哨兵的理由
    # 见 PlanUpdateIn.notify_event 的注释：这一列没有「清空」这个动作）。
    _check_notify_event(payload.notify_event)
    if payload.notify_event is not None:
        p.notify_event = payload.notify_event
    # 0126：执行配置（三格合并校验后才落值；None/未带哨兵 = 本次不动）。
    cfg_touched = (
        payload.execution_mode is not None
        or payload.environment_type is not None
        or payload.environment_group_set
        or payload.manual_status is not None
        or payload.manual_status_set
    )
    if cfg_touched:
        _check_manual_status(payload.manual_status)
        row = (
            await ctx.db.execute(
                select(PlanExecConfig).where(PlanExecConfig.plan_id == p.id)
            )
        ).scalar_one_or_none()
        cur_mode = row.execution_mode if row is not None else "serial"
        cur_type = row.environment_type if row is not None else "JSON"
        cur_group = row.environment_group_id if row is not None else None
        next_mode = payload.execution_mode if payload.execution_mode is not None else cur_mode
        next_type = payload.environment_type if payload.environment_type is not None else cur_type
        next_group = payload.environment_group_id if payload.environment_group_set else cur_group
        await _check_exec_config(
            ctx.db, payload.project_id, mode=next_mode, env_type=next_type, group_id=next_group)
        if row is None:
            row = PlanExecConfig(
                plan_id=p.id, project_id=p.project_id, created_by=ctx.user_id)
            ctx.db.add(row)
            cur_mode, cur_type, cur_group, row.manual_status = (
                "serial", "JSON", None, None)
        row.execution_mode = next_mode
        row.environment_type = next_type
        row.environment_group_id = next_group
        if payload.manual_status_set:
            row.manual_status = payload.manual_status
        elif payload.manual_status is not None:
            row.manual_status = payload.manual_status
        row.updated_by = ctx.user_id
    # 先后校验用**合并后的现值**：只改一端时也要和另一端比（改完才校验才不会漏）。
    _check_span(p.planned_start, p.planned_end, "计划")
    _check_span(p.actual_start, p.actual_end, "实际")
    # 每一次普通更新也落 updated_by：列语义是「最后谁动的」，归档那次同样动它（判断 2）。
    p.updated_by = ctx.user_id
    await ctx.db.commit()
    # D323 发射点：责任人**真的**换了人才发 ASSIGN（判据与用例轴逐字同形）。payload 原样送回
    # 当前责任人是表单的常态，按「本次带 owner_set 就发」写会让一次只改描述的保存顺带发一条
    # 分配通知。清空责任人（owner_set + null）也算一次分配——活儿没人接了，创建人需要知道；
    # 此时 PROCESSOR 解不出人，由 notify 侧按「解不出人就不发」的既有口径处理。
    if p.owner_id != from_owner_id:
        await object_event(ctx.db, project_id=p.project_id, object_type=OBJECT_TYPE,
                           event=PLAN_EVENT_ASSIGN, operator_id=ctx.user_id,
                           objects=[_event_row(p)])
    return await _out_named(ctx.db, p)


async def _purge_plan(db, p: PlanRecord) -> None:
    """删计划的一条事务内的全部刀（plan_delete 与 plan_batch_delete 共用的唯一实现）。

    全仓零外键，级联只能在应用层做。谓词**只有 plan_id**——按 (id, project_id) 取到计划
    已经证明了项目归属，关联行/报告与计划同 project_id 是写入方的不变式，多带一个
    project_id 谓词只会把「不变式哪天被写歪」伪装成「孤儿行合法地留在了库里」。
    报告明细**不按 plan_id 删**——它按 report_id 级联，先按「本计划的报告 id」删净明细，
    再删报告头（否则孤儿明细）；功能用例结论两张表按 plan_id 删净。
    **不 commit**：调用方决定事务边界（批量删要一次 commit 落所有刀）。
    """
    report_ids = select(PlanReport.id).where(PlanReport.plan_id == p.id)
    await db.execute(sa_delete(PlanReportItem).where(PlanReportItem.report_id.in_(report_ids)))
    await db.execute(sa_delete(PlanReport).where(PlanReport.plan_id == p.id))
    # D204：功能用例结论两张表同样按 plan_id 删净（都在同一次 commit 里）。
    await db.execute(
        sa_delete(PlanFunctionalExecHistory).where(PlanFunctionalExecHistory.plan_id == p.id)
    )
    await db.execute(sa_delete(PlanFunctionalExec).where(PlanFunctionalExec.plan_id == p.id))
    # 0126：步骤级执行现场与执行配置随计划删净（同事务）。
    await db.execute(
        sa_delete(PlanFunctionalDetailExec).where(PlanFunctionalDetailExec.plan_id == p.id)
    )
    await db.execute(sa_delete(PlanExecConfig).where(PlanExecConfig.plan_id == p.id))
    # D231：关注行按 plan_id 删净——计划没了，关注关系没有指向（同事务、同一条 commit）。
    await db.execute(sa_delete(PlanFollower).where(PlanFollower.plan_id == p.id))
    # 缺口②：计划评论按 plan_id 删净（同事务、同一条 commit）。全库无外键，评论随计划走；
    # 留下的行没有入口读得到（列表按 plan_id 取），只会占库并让评论计数永远偏大。
    await db.execute(sa_delete(PlanComment).where(PlanComment.plan_id == p.id))
    await db.execute(sa_delete(PlanCaseLink).where(PlanCaseLink.plan_id == p.id))
    await db.delete(p)


@service(
    perm="testplan:plan:delete",
    effect="destructive",
    name="plan_delete",
    description="删除计划（物理删，无回收站，不可逆；同事务级联删该计划的关联行）",
    http={"method": "DELETE", "path": "/plans/{plan_id}", "tags": ["testplan"], "status": 200},
)
async def plan_delete(payload: schemas.PlanDeleteIn, ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:plan:delete")
    assert ctx.db is not None
    p = await _plan(ctx.db, payload.project_id, payload.plan_id)
    # 已归档也允许删：归档封的是「继续用它」（步 2/3 的执行与批量跳过归档件），
    # 不是「不能清理」。反过来说没有「先反归档才能删」这种话——根本没有反归档。
    # 级联刀见 _purge_plan（步 2/4/204 的债都收在那一处），一次 commit 同事务落所有刀，
    # 任何一步抛错都会把它们一起回滚（不会留下「计划没了、关联/报告还在」的半截现场）。
    # D323：正文与关注人**在删除之前**取快照——行与关注关系都在这一次事务里消失，
    # 而通知按口径发在 commit 之后（理由见 _event_row 的 docstring）。
    snap = await _follower_ids_by_plan(ctx.db, [p.id])
    row = _event_row(p, follower_ids=snap.get(p.id, []))
    await _purge_plan(ctx.db, p)
    await ctx.db.commit()
    # D323 发射点：物理删 = DELETED（正文渲染成「已删除」，不是「移入回收站」——
    # 计划没有回收站，用那个词会把不可逆说成还能找回）。
    await object_event(ctx.db, project_id=payload.project_id, object_type=OBJECT_TYPE,
                       event=PLAN_EVENT_DELETED, operator_id=ctx.user_id, objects=[row])
    return OkOut(ok=True)


@service(
    perm="testplan:plan:delete",
    effect="destructive",
    name="plan_batch_delete",
    description="批量删除计划（物理删；任一计划不在本项目 → 404 整批不动；同事务级联）",
    http={"method": "POST", "path": "/plans/batch-delete", "tags": ["testplan"], "status": 200},
)
async def plan_batch_delete(payload: schemas.PlanBatchDeleteIn, ctx) -> OkOut:
    """MS `/delete/batch` 的等价面：全有或全无（与 plan_link_batch_delete 同纪律）。

    - 重复 id → 422（同一计划删两次没有第二种语义，说明调用方拼错了列表）。
    - 任一 id 不在本项目 → 404 + 列出缺的 ids，**整批一行都不删**——「删一半再报错」
      是最坏的一种成功：调用方以为失败、数据已经少了一块。
    - 权限位沿用 `testplan:plan:delete`：MS 有独立的 BATCH_DELETE 位，本仓不为此新造位
      （原子位原则；单删与批删是同一个破坏性动作的两种传参形状）。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:plan:delete")
    assert ctx.db is not None
    uniq = list(dict.fromkeys(payload.plan_ids))
    if len(uniq) != len(payload.plan_ids):
        raise ApiError("validation_failed", "plan_ids 不能重复", 422,
                       {"plan_ids": payload.plan_ids})
    rows = (
        await ctx.db.execute(
            select(PlanRecord)
            .where(PlanRecord.project_id == payload.project_id, PlanRecord.id.in_(uniq))
            .order_by(PlanRecord.id)
        )
    ).scalars().all()
    found = {p.id for p in rows}
    missing = [i for i in uniq if i not in found]
    if missing:
        raise ApiError("not_found", "计划不存在", 404, {"plan_ids": missing})
    snap = await _follower_ids_by_plan(ctx.db, [p.id for p in rows])
    snapshot: list[dict[str, Any]] = []
    for p in rows:
        # D323：先逐条取快照再删（同上），批量折叠成**一条**摘要事件——一个事件一次外呼，
        # 200 个计划发 200 封会把人当场劝退（template.render_object_event 的批量口径）。
        snapshot.append(_event_row(p, follower_ids=snap.get(p.id, [])))
    for p in rows:
        await _purge_plan(ctx.db, p)
    await ctx.db.commit()
    await object_event(ctx.db, project_id=payload.project_id, object_type=OBJECT_TYPE,
                       event=PLAN_EVENT_DELETED, operator_id=ctx.user_id, objects=snapshot)
    return OkOut(ok=True)


@service(
    perm="testplan:plan:manage",
    effect="write",
    name="plan_archive",
    description="归档计划（终态、单向门：MEMBER 被 -*:manage 拒绝，只剩项目管理员及以上；没有反归档端点）",
    http={"method": "POST", "path": "/plans/{plan_id}/archive", "tags": ["testplan"], "status": 200},
)
async def plan_archive(payload: schemas.PlanArchiveIn, ctx) -> schemas.PlanOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:plan:manage")
    assert ctx.db is not None
    p = await _plan(ctx.db, payload.project_id, payload.plan_id)
    if p.archived:
        # 对已归档的计划再归档一次不是幂等假成功，是把「门已经关上」说出去：
        # 重复归档请求大概率来自没看到终态提示的调用方，409 比 ok=true 更不容易骗人。
        raise ApiError("already_archived", "计划已归档（归档是终态，无反归档路径）", 409, {"plan_id": p.id})
    p.archived = True
    p.updated_by = ctx.user_id
    await ctx.db.commit()
    return await _out_named(ctx.db, p)


def _copy_name(source_name: str) -> str:
    """复制件的默认名：抄 MS 的 `<源名>_<5 位>_COPY` 形状（plan 上限 200，先保后缀）。

    随机后缀不是装饰：同项目重名 409（uq_plan_record_project_name），没有后缀时
    「复制两次」第二次必然撞名。MS 同款（TestPlanService.copy:1191-1194）。
    """
    suffix = f"_{new_id()[:5]}_COPY"
    return source_name[: 200 - len(suffix)] + suffix


@service(
    perm="testplan:plan:create",
    effect="write",
    name="plan_copy",
    description="复制计划（头 + 全部用例关联；不复制执行结论与已生成报告，复制件未归档）",
    http={"method": "POST", "path": "/plans/{plan_id}/copy", "tags": ["testplan"], "status": 201},
)
async def plan_copy(payload: schemas.PlanCopyIn, ctx) -> schemas.PlanOut:
    """D208：复制计划 = 新计划头 + 源计划的全部 plan_case_link，一条事务。

    抄什么（MS TestPlanService.copy 取证：copyPlanPrincipal + copyPlanCase）：
    - 计划头：description 抄；archived **不抄**（MS 把 status 复位 Prepare——复制件是
      可用的新计划）；module_id 随源抄（复制件留在源计划所在模块，不掉进未分组）；
      D279 的 stage/计划与实际起止/责任人同样随源抄（复制的是「同一套计划安排」，
      新计划就该继承同一责任人；执行结论才是不能抄的部分）；
      created_by/updated_by = 复制人。
    - 关联行：subject_type/subject_id/subject_name/env_id/executor_id/sort_order 逐列抄，
      created_by = 复制人（MS 的 createUser 同为当前用户）；新行 id、新 plan_id，
      uq(plan_id, subject_type, subject_id) 因 plan_id 变了不会撞。
    - **不抄**执行结论（plan_functional_exec/history）与已生成报告：MS 复制时把功能用例
      行重置为 Prepare，等价于「用例挂进去了、还没跑」；把上一轮的通过率搬进新计划 =
      新计划出生即谎称已执行。
    - 运行配置**只有资源池这一格**，它**随源抄**（原写法「本仓没有 plan 级运行配置」已被
      R-6 推翻 —— 迁移 0109 之后 `plan_record.resource_pool_id` 就是计划级运行配置）。
      抄的三条依据：① MS 取证支持抄 —— `TestPlanService.java` 的 copy 带着 `runModeConfig`
      走，只把里面的 `testPlanId` 换成新 id；② 本函数只能同项目内复制（下面构造里
      `project_id=src.project_id` 写死），抄池不可能把 id 泄到别的项目；③ 这一格在计划读
      路径本来就无条件出参（`PlanOut.resource_pool_id`），抄池不新增任何能力。
      产品理由与 stage/owner_id 同一句：复制的是「同一套计划安排」，「这个计划平时跑哪个池」
      正是这套安排的一部分 —— 洗掉它等于让用户复制完再重选一遍。
      （**执行人分配**仍然是「不抄」的：本仓没有 plan 级执行人分配表，指派落在关联行的
      `executor_id` 上，已经随下面的关联行逐列抄走了。）

    落库形状与 plan_delete 的级联反着来：那边按 plan_id 删干净，这边按 plan_id 抄一份；
    **一次 commit**，复制件与关联行要么都在、要么都不在。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:plan:create")
    assert ctx.db is not None
    src = await _plan(ctx.db, payload.project_id, payload.plan_id)
    name = payload.name if payload.name is not None else _copy_name(src.name)
    await _name_dup(ctx.db, payload.project_id, name)
    target = PlanRecord(
        project_id=src.project_id,
        name=name,
        description=src.description,
        archived=False,
        # 模块归属随源抄：复制件出现在源计划所在的模块里，而不是凭空掉进「未分组」。
        module_id=src.module_id,
        stage=src.stage,
        planned_start=src.planned_start,
        planned_end=src.planned_end,
        actual_start=src.actual_start,
        actual_end=src.actual_end,
        owner_id=src.owner_id,
        # D285：标签随源抄（复制的是同一套计划安排）
        tags=src.tags,
        # D292：两个开关是计划安排的一部分，复制件继承。
        automatic_status_update=src.automatic_status_update,
        repeat_case=src.repeat_case,
        # S-7：执行完通知与那两个开关同族（都是计划表单上的自有配置），复制件一并继承。
        # 复制计划的场景就是「同一批用例再来一轮」，把「这轮执行完要不要告诉我」洗回不通知
        # 等于替用户改决定，而且新计划通常正是他接下来要点执行的那一个。
        # 存量源恒为 none ⇒ 复制件也是 none ⇒ 这一行对既有行为零影响。
        notify_event=src.notify_event,
        # R-6：计划级运行配置只有这一格（池），随源抄，三条依据见本函数 docstring。
        # 复制件与源同项目（上面 project_id=src.project_id 写死）⇒ 这个 id 在新计划所在项目
        # 里依然可解析，不存在「把别的项目的池搬过来」这种形状。源没绑时抄过去就是 null。
        resource_pool_id=src.resource_pool_id,
        created_by=ctx.user_id,
        updated_by=ctx.user_id,
    )
    ctx.db.add(target)
    # flush 只为拿 target.id（id 是 Python 侧 default，不 flush 还是 None）；不 commit。
    await ctx.db.flush()
    # 0126：执行配置随源抄（同一套计划安排）；缺行 = 源为默认值，复制件也不落行。
    src_cfg = (
        await ctx.db.execute(
            select(PlanExecConfig).where(PlanExecConfig.plan_id == src.id)
        )
    ).scalar_one_or_none()
    if src_cfg is not None:
        ctx.db.add(
            PlanExecConfig(
                plan_id=target.id,
                project_id=src.project_id,
                execution_mode=src_cfg.execution_mode,
                environment_type=src_cfg.environment_type,
                environment_group_id=src_cfg.environment_group_id,
                # 手动状态不抄：复制件是新一轮计划，状态回到未设置（MS 同样复位 Prepare）。
                manual_status=None,
                created_by=ctx.user_id,
                updated_by=ctx.user_id,
            )
        )
    links = (
        await ctx.db.execute(
            select(PlanCaseLink)
            .where(PlanCaseLink.plan_id == src.id)
            .order_by(PlanCaseLink.id),  # 复制顺序不影响语义，定序只为可复现
        )
    ).scalars().all()
    for lk in links:
        ctx.db.add(
            PlanCaseLink(
                project_id=src.project_id,
                plan_id=target.id,
                subject_type=lk.subject_type,
                subject_id=lk.subject_id,
                subject_name=lk.subject_name,
                env_id=lk.env_id,
                executor_id=lk.executor_id,
                sort_order=lk.sort_order,
                seq=lk.seq,
                created_by=ctx.user_id,
            )
        )
    await ctx.db.commit()
    return await _out_named(ctx.db, target)


# ══════════════════ 步 2：plan_case_link 关联 CRUD ══════════════════


def _link_out(lk: PlanCaseLink) -> schemas.PlanLinkOut:
    return schemas.PlanLinkOut(
        id=lk.id,
        project_id=lk.project_id,
        plan_id=lk.plan_id,
        subject_type=lk.subject_type,
        subject_id=lk.subject_id,
        subject_name=lk.subject_name,
        env_id=lk.env_id,
        executor_id=lk.executor_id,
        sort_order=lk.sort_order,
        seq=lk.seq,
        created_by=lk.created_by,
        created_at=schemas.iso(lk.created_at),
        updated_at=schemas.iso(lk.updated_at),
    )


async def _env(db, project_id: str, env_id: str) -> None:
    """环境归属校验（D181 形状，scenario/services.py:_env 逐字同款码文）。

    按 (id, project_id) 双条件取行，查不到（不存在、或在别的项目）都是同一句
    404「环境不存在」——跨项目 env 与不存在同码同文案，不泄露存在性。病因同款：
    不在写入口拦，到点运行才在执行链路炸。
    """
    hit = (
        await db.execute(
            select(ENVIRONMENT.c.id).where(ENVIRONMENT.c.id == env_id, ENVIRONMENT.c.project_id == project_id)
        )
    ).first()
    if hit is None:
        raise ApiError("not_found", "环境不存在", 404, {"env_id": env_id})


# ── F-11：subject 的「取数 + 判定」拆成三件可共用的东西 ─────────────────────
# 为什么拆：批量版必须对同一种坏 subject 说与单条版**同一句话**，而它不可能一次调
# `_subject` 500 次（入参上限 500，见 schemas.PlanLinkBatchCreateIn.subject_ids）。
# 「一条」与「一批」各留一份规则 = 两份会各自漂移的真相（本仓的老病，§六 3 同款）。
# 拆完 `_subject` 的可观察行为逐字未动：tests/test_d183_plan_links.py 钉着三种拒绝的
# 码与文案（`:237` 词表 422 + details.subject_type、`:648` 回收站「场景不存在（在回收站）」、
# `:667` 停用 409 subject_disabled 且 details.name 回名字 —— 三处 2026-12-13 亲自打开核对）。

# env_id / enabled 各在哪几类反射里存在：**从 SUBJECT_TABLES 现算**，不手抄一份名单。
# 手抄的名单在有人给某个域加/删列时不会跟着变，那条判定就静默失效——SUBJECT_TABLES
# 头部（:202）记的正是这类病（「反射少抄一列不会报错，只会让 _subject 的停用拦截静默失效」）。
# 这里是反向：反射里有列而名单说没有，拦截同样失效。现算让它不可能分叉。
_SUBJECT_HAS_ENV = {t: "env_id" in tb.c for t, tb in SUBJECT_TABLES.items()}
_SUBJECT_HAS_ENABLED = {t: "enabled" in tb.c for t, tb in SUBJECT_TABLES.items()}


class _SubjectVerdict(NamedTuple):
    """一个 subject_id 的判定结果。单条版据此抛 ApiError，批量版据此进 skipped。

    `reason` 取 `schemas.PLAN_LINK_SKIP_REASONS` 里的行级两支，None = 可挂。
    `recycled` 只为把「查无此 id」与「在回收站」分开说：单条版这两句共用同一个 404 码
    （`_subject` docstring 的「不另造码」），所以这里也共用一个 reason，细节走 detail。
    """

    reason: str | None
    name: str | None = None
    env_id: str | None = None
    recycled: bool = False


def _reject_subject_type(subject_type: str) -> NoReturn:
    """词表外 subject_type → 422。原样搬自 `_subject`（文案与 details 一字未改）。"""
    raise ApiError(
        "validation_failed",
        "subject_type 只支持 "
        + "/".join(schemas.PLAN_LINK_SUBJECT_TYPES)
        + "（inline 的 subject_id 是常量、api_definition 不是用例层对象）",
        422,
        {"subject_type": subject_type},
    )


def _reject_subject(subject_type: str, subject_id: str, v: _SubjectVerdict) -> NoReturn:
    """把行级拒绝还原成单条版那三句原话（F-11 抽取时逐字未动，测试按整串比对）。"""
    if v.reason == "subject_disabled":
        # D306（业主定调「停用就按拒绝入列」）：停用的 UI/ADB 用例不能挂进计划。
        # 这是**状态冲突**不是「不存在」——用例还在、能看见、名字照显示，只是不许入列，
        # 所以码用 409 subject_disabled 并回名字，让前端能说「「登录冒烟」已停用」而不是
        # 编一句「用例不存在」（那是把可修复的状态说成数据没了）。
        raise ApiError(
            "subject_disabled",
            SUBJECT_LABELS[subject_type] + "「" + str(v.name) + "」已停用，不能加入测试计划（先启用再关联）",
            409,
            {"subject_type": subject_type, "subject_id": subject_id, "name": str(v.name)},
        )
    if v.recycled:
        raise ApiError(
            "not_found", SUBJECT_LABELS[subject_type] + "不存在（在回收站）", 404, {"subject_id": subject_id}
        )
    raise ApiError("not_found", SUBJECT_LABELS[subject_type] + "不存在", 404, {"subject_id": subject_id})


def _subject_query(subject_type: str, project_id: str, subject_ids: Sequence[str]) -> Select:
    """按类型一次取多个 subject（F-11）。列序与抽取前的单条查询逐列相同。

    调用方必须先过词表（`_reject_subject_type`）：SUBJECT_TABLES 的键集与词表由 :326 的
    import 时 assert 钉成同一份，所以这里不重复查表，写错的类型在 assert 那一层就起不来。
    """
    t = SUBJECT_TABLES[subject_type]
    cols = [t.c.id, t.c.name, t.c.status]
    if _SUBJECT_HAS_ENV[subject_type]:
        cols.append(t.c.env_id)
    if _SUBJECT_HAS_ENABLED[subject_type]:
        cols.append(t.c.enabled)
    return select(*cols).where(t.c.project_id == project_id, t.c.id.in_(list(subject_ids)))


def _classify_subject(subject_type: str, row: Any) -> _SubjectVerdict:
    """一行查询结果 → 能不能挂。`row is None` = 查无此 id（含「在别的项目」）。"""
    if row is None:
        return _SubjectVerdict(reason="subject_missing")
    m = row._mapping
    name = str(m["name"])
    env_id = str(m["env_id"]) if _SUBJECT_HAS_ENV[subject_type] and m["env_id"] is not None else None
    if str(m["status"]) != "normal":
        return _SubjectVerdict(reason="subject_missing", name=name, env_id=env_id, recycled=True)
    if _SUBJECT_HAS_ENABLED[subject_type] and not m["enabled"]:
        return _SubjectVerdict(reason="subject_disabled", name=name, env_id=env_id)
    return _SubjectVerdict(reason=None, name=name, env_id=env_id)


async def _subject_map(db, project_id: str, subject_type: str, subject_ids: Sequence[str]) -> dict[str, _SubjectVerdict]:
    """一趟取全批 subject 的判定。缺键不会发生：查不到的 id 也有值（subject_missing）。

    返回按**入参顺序**（dict 保序）——批量回执里 skipped 的顺序就是用户勾选的顺序，
    这样界面能把原因逐条贴回对应的行，不必再猜。
    """
    ids = list(dict.fromkeys(subject_ids))
    if not ids:
        return {}
    rows = (await db.execute(_subject_query(subject_type, project_id, ids))).all()
    found = {str(r._mapping["id"]): _classify_subject(subject_type, r) for r in rows}
    return {i: found.get(i, _SubjectVerdict(reason="subject_missing")) for i in ids}


def _plan_link_plan(
    *,
    plan: PlanRecord,
    project_id: str,
    subject_type: str,
    subject_id: str,
    name: str,
    env_id: str | None,
    taken_seqs: Sequence[int],
    actor_id: str | None,
) -> PlanCaseLink | None:
    """产出「要插入的这一行」，或者返回 None = 这一条挂不上。单条与批量共用（F-11）。

    None 只有一种含义（已在此计划且未开 `repeat_case`），单条版翻成 409、批量版翻成 skipped。
    刻意不返回原因字符串：那逼调用方用 `assert` 验码在不在词表里，而 `python -O` 会摘掉 assert。

    `taken_seqs` = 该计划该对象**已占用**的 seq 集合（批量版会把本次请求刚建的 seq 也
    并进来，所以同一批里第二次勾同一对象拿到的是 seq 2 而不是又算一遍 1）。
    `repeat_case` 口径（D292，抽取前写在 `plan_link_create` 里）：未开启时同计划重复挂
    是冲突；开启时重复挂**不是错误**，而是同一对象的另一次关联，seq = max+1。
    """
    if taken_seqs and not plan.repeat_case:
        return None
    seq = max(taken_seqs, default=-1) + 1 if plan.repeat_case else 0
    return PlanCaseLink(
        project_id=project_id,
        plan_id=plan.id,
        subject_type=subject_type,
        subject_id=subject_id,
        # 快照名从 subject 抄一次（models.PlanCaseLink:207 的「对象被删后列表仍可读」）
        subject_name=name,
        env_id=env_id,
        seq=seq,
        created_by=actor_id,
    )


async def _subject(db, project_id: str, subject_type: str, subject_id: str) -> tuple[str, str | None]:
    """按 (id, project_id) 取 subject，返回 (name, env_id)。词表内各域各查各的反射表。

    三种拒绝都开口说话（判断 1 的反面：不许默默收下）：
    - subject_type 不在词表 → 422 validation_failed（inline/api_definition 等）；
    - id 不存在或在别的项目 → 404，跨项目与不存在同码同文案（_plan/_env 同款纪律）；
    - 在回收站（status != normal）→ 404「（在回收站）」：回收站的行不是可执行对象，
      挂进来就是一条 run_record 永远配不上的关联——与各域 debug/run 路径对回收站
      行说「不存在（在回收站，请先恢复）」的同手感，不另造码。
    读 env_id 只发生在 scenario/ui_case 两份反射上（api/adb 没有这列，见 SUBJECT_TABLES 注释）。

    F-11 把取数与三种拒绝的**码文**抽到了 `_subject_query` / `_reject_subject_type` /
    `_reject_subject`（批量版共用，见那一段的注释），本函数的判定与可观察行为逐字未动。
    """
    if subject_type not in schemas.PLAN_LINK_SUBJECT_TYPES:
        _reject_subject_type(subject_type)
    # 单条走批量那条取数语句（ids = 单元素列表）：两条路读同一份列序、同一个判定函数，
    # 于是「单条挂得上而批量说它不存在」这种分叉在结构上不可能出现，不靠注释维持。
    row = (await db.execute(_subject_query(subject_type, project_id, [subject_id]))).first()
    v = _classify_subject(subject_type, row)
    if v.reason is not None:
        _reject_subject(subject_type, subject_id, v)
    assert v.name is not None  # reason 为 None 时 name 必在；给类型检查器收口，不是运行期兜底
    return v.name, v.env_id


async def _link(db, project_id: str, plan_id: str, link_id: str) -> PlanCaseLink:
    """取关联行：(id, project_id, plan_id) 三条件，任何一种错位都是同一句 404。

    挂别的计划的 link_id 与不存在的 link_id 逐字同文——与 _plan 同纪律，
    嵌套路径 /plans/{plan_id}/case-links/{link_id} 不泄露「这条 link 存在于别的计划」。
    """
    lk = (
        await db.execute(
            select(PlanCaseLink).where(
                PlanCaseLink.id == link_id,
                PlanCaseLink.project_id == project_id,
                PlanCaseLink.plan_id == plan_id,
            )
        )
    ).scalar_one_or_none()
    if lk is None:
        raise ApiError("not_found", "关联不存在", 404, {"link_id": link_id})
    return lk


async def _existing_seqs(db, plan_id: str, subject_type: str, subject_ids: Sequence[str]) -> dict[str, list[int]]:
    """这些对象在该计划已占用的 seq（D292 的新 seq 起点）。一趟取全批，不随勾选条数长查询。

    单条版也走它（ids = 单元素列表）——「一条」与「一批」的 seq 口径共用同一条查询，
    不养两份长得像的实现。缺键 = 该对象还没挂过（调用方 `.get(sid, [])`）。

    谓词**不带 project_id**：与抽取前那行查询逐字同尺，不顺手加严 —— plan_id 是 `_plan`
    按 (id, project_id) 取出来的，跨项目早在 :482 那层就 404 了；uq 的唯一性本身也只按
    (plan_id, subject_type, subject_id, seq) 四列（models.py:219 的 UniqueConstraint）。
    """
    ids = list(dict.fromkeys(subject_ids))
    if not ids:
        return {}
    rows = (
        await db.execute(
            select(PlanCaseLink.subject_id, PlanCaseLink.seq).where(
                PlanCaseLink.plan_id == plan_id,
                PlanCaseLink.subject_type == subject_type,
                PlanCaseLink.subject_id.in_(ids),
            )
        )
    ).all()
    out: dict[str, list[int]] = {}
    for sid, seq in rows:
        out.setdefault(str(sid), []).append(int(seq))
    return out


def _already_linked_error(plan_id: str, subject_type: str, subject_id: str) -> ApiError:
    """单条版的「已在计划中」409。文案与 details 从抽取前逐字搬来，一字未动。

    放在函数里而不是让批量版复用这句话：批量版**不报错**，它把同一件事写进
    `skipped(reason="already_linked")`（裁定 3：勾 200 条里 2 条已在计划中是日常不是异常，
    整批 409 会让人重勾一遍）。这里存在的意义是「单条那条 409 的说法只有一份」。
    tests/test_d183_plan_links.py:270 整串比对这句话 —— 摘掉预检改由 uq 的 IntegrityError
    兜底会红在这里（那条兜底说的是「数据唯一性冲突」，说不清是哪条已挂）。
    """
    return ApiError(
        "conflict",
        "该对象已在此计划中（此计划未开启「允许关联重复用例」）",
        409,
        {"plan_id": plan_id, "subject_type": subject_type, "subject_id": subject_id},
    )


@service(
    perm="testplan:link:create",
    effect="write",
    name="plan_link_create",
    description="把可执行用例挂进计划（四种 subject；同计划重复挂 409；env 能抄就抄、传了先验归属）",
    http={"method": "POST", "path": "/plans/{plan_id}/case-links", "tags": ["testplan"], "status": 201},
)
async def plan_link_create(payload: schemas.PlanLinkCreateIn, ctx) -> schemas.PlanLinkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:link:create")
    assert ctx.db is not None
    p = await _plan(ctx.db, payload.project_id, payload.plan_id)  # 计划不存在/跨项目 → 404
    name, subject_env = await _subject(ctx.db, payload.project_id, payload.subject_type, payload.subject_id)
    env_id: str | None
    if payload.env_id is not None:
        await _env(ctx.db, payload.project_id, payload.env_id)
        env_id = payload.env_id
    else:
        # 能抄就抄（§二 3：执行读关联行这一份）：scenario/ui_case 的 env_id 有值则抄，
        # api_case/adb_case 与「没值」都留空——空 = 执行时沿用该 subject 自己的默认口径。
        env_id = subject_env
    built = _plan_link_plan(
        plan=p,
        project_id=payload.project_id,
        subject_type=payload.subject_type,
        subject_id=payload.subject_id,
        name=name,
        env_id=env_id,
        taken_seqs=(await _existing_seqs(
            ctx.db, payload.plan_id, payload.subject_type, [payload.subject_id]
        )).get(payload.subject_id, []),
        actor_id=ctx.user_id,
    )
    if built is None:
        # 单条只有一个对象，拒了就拒了 → 维持 D292 之前的 409；批量版把同一件事写进 skipped。
        raise _already_linked_error(payload.plan_id, payload.subject_type, payload.subject_id)
    ctx.db.add(built)
    await ctx.db.commit()
    return _link_out(built)


@service(
    perm="testplan:link:create",
    effect="write",
    name="plan_link_batch_create",
    description="批量把同一种可执行用例挂进计划（部分成功：建成的照建，其余逐条给 reason；"
                "计划不存在 404、已归档 409、env 不属本项目 404、subject_type 词表外 422 才整批拒）",
    http={"method": "POST", "path": "/plans/{plan_id}/case-links/batch-create",
          "tags": ["testplan"], "status": 201},
)
async def plan_link_batch_create(
    payload: schemas.PlanLinkBatchCreateIn, ctx
) -> schemas.PlanLinkBatchCreateOut:
    """F-11：一次把某域列表里勾选的多个对象挂进同一个计划。

    **哪些错误整批拒、哪些逐条跳**（裁定 3 —— 加不是删，删错了不可逆所以全有或全无
    `:1972`，加不是）：只有**计划级 / 请求级**的前置错误整批拒，行级问题一律进 skipped，
    其余照常建 —— 勾 200 条里有 2 条已在计划中是日常，整批 409 会让人重勾一遍。
    - 计划不存在或跨项目 → 404（`_plan`，逐字同单条版，不泄露存在性）；
    - `subject_type` 词表外 → 422（`_reject_subject_type`，与单条版同一个函数、同一句话）；
    - 计划已归档 → 409 `already_archived`（裁定 4，照抄 `:2382` 与 `:1169` 的既定说法：
      归档是终态、不会再执行，往已关上的门里塞关联只会造一条永不执行的行）；
    - `env_id` 传了但不属本项目 → `_env` 的既有 404「环境不存在」。
    行级四支 reason（`schemas.PLAN_LINK_SKIP_REASONS`）：already_linked / subject_missing /
    duplicate_in_request 是简报定的三值，**subject_disabled 是第四支**——盘上单条版对停用
    用例说的是另一句话（`:1361` 的 409，测试 `test_d183_plan_links.py:667` 钉着），
    把它塞进 `subject_missing` 就是把「这条还能启用」报成「这条没了」，那是谎。

    **对账式**：`created + len(skipped) == len(payload.subject_ids)`（**按请求原文**计数，
    不是去重后）。开 `repeat_case` 时同一 id 写两遍会建出两行（seq 0/1，uq 含 seq 所以不撞
    键），此时「去重后」那一侧是 1 而回执是 2 —— 简报 §2 那句「（去重后）」与它自己的
    §6 测试 3（建 1 + 跳 1 = 2 ≠ 去重后 1）本来就不能同时成立，按原文计才两边都真。

    **一次事务一次 commit**（本仓惯例：`:1581` 与 `:1991` 都是末尾一次）：逐条 commit 会
    留下「建了一半」的库，而部分成功的语义要求的是**同事务内**建成一部分、跳过的不在库里。
    取数也是批量的：subject 名/环境一趟（`_subject_map`）、已占用 seq 一趟（`_existing_seqs`），
    不随勾选条数长查询。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:link:create")
    assert ctx.db is not None
    p = await _plan(ctx.db, payload.project_id, payload.plan_id)  # 计划不存在/跨项目 → 404（与单条版同尺）
    # 词表先于归档：422 说的是「这个请求体换任何计划都跑不通」，是最便宜也最确定的真相；
    # 顺序对单条版无影响（单条没有归档门），对批量版两种排法都不建任何行。
    if payload.subject_type not in schemas.PLAN_LINK_SUBJECT_TYPES:
        _reject_subject_type(payload.subject_type)
    if p.archived:
        raise ApiError("already_archived", "计划已归档，不能再加入用例（归档是终态，无反归档路径）", 409,
                       {"plan_id": p.id})
    env_override: str | None = None
    if payload.env_id is not None:
        await _env(ctx.db, payload.project_id, payload.env_id)
        env_override = payload.env_id

    verdicts = await _subject_map(ctx.db, payload.project_id, payload.subject_type, payload.subject_ids)
    taken = await _existing_seqs(ctx.db, payload.plan_id, payload.subject_type, payload.subject_ids)
    skipped: list[schemas.PlanLinkSkip] = []
    created = 0
    # 同一事务里已插的 seq：并进去才能让「同一批里第二次勾同一对象」拿到 seq 2 而不是重算 1。
    inserted: dict[str, list[int]] = {}
    # 每个 id 的**第一次**出现拿它的真实判定（建成 / already_linked / subject_missing /
    # subject_disabled），之后的每一次一律记 duplicate_in_request —— 与第一次的结果无关。
    # 只有 repeat_case=false 时才判重复：开着允许重复时「同一 id 两次」是业主开着的能力本身
    # （建 seq 0/1 两行），去重反而把它禁掉了。代价写在台账：坏 id 勾两遍得两条 subject_missing。
    # 不去重不只是多算一次：repeat_case=false 时 seq 恒 0，同一事务里插两条相同唯一键会在
    # flush 时撞 DDL 唯一键，报出来的就不是业务话了（理由逐字见 defect/services.py 的
    # defect_link_add，2026-12-13 在 :947-948）。
    # 「与第一次的结果无关」这句是刻意的：duplicate_in_request 从不暗示那一条建成了，
    # 建成了几个只看 created，所以第二次记什么都不会谎报进度（见测试 14 的那条反例）。
    consumed: set[str] = set()
    for sid in payload.subject_ids:
        if not p.repeat_case and sid in consumed:
            # 不带 detail：界面勾的就是这一行本身，名字它已经有了。
            skipped.append(schemas.PlanLinkSkip(subject_id=sid, reason="duplicate_in_request"))
            continue
        # 第一次出现**无论结果如何**都算用掉这个名额 —— 记在这里而不是各分支末尾，
        # 是因为漏掉任何一个 continue（比如判定不通过那条）就会让同一个坏 id 被判定两遍、
        # 回执里冒出两条同 reason 的记录，界面数出来的 skipped 就对不上勾了多少条。
        consumed.add(sid)
        v = verdicts[sid]
        if v.reason is not None:
            # detail 只带**单条版同一条拒绝本来就回**的字段（停用的 details.name、
            # 回收站这个区分位）；不硬凑字段 —— 有写入方没读方的列是本仓判据 1 禁的东西。
            detail: dict[str, object] | None
            if v.reason == "subject_disabled":
                detail = {"name": str(v.name)}
            elif v.recycled:
                detail = {"recycled": True}
            else:
                detail = None
            skipped.append(schemas.PlanLinkSkip(subject_id=sid, reason=v.reason, detail=detail))
            continue
        assert v.name is not None  # reason 为 None 时 name 必在（_classify_subject 的唯一出口）
        built = _plan_link_plan(
            plan=p,
            project_id=payload.project_id,
            subject_type=payload.subject_type,
            subject_id=sid,
            name=v.name,
            env_id=env_override if env_override is not None else v.env_id,
            taken_seqs=[*taken.get(sid, []), *inserted.get(sid, [])],
            actor_id=ctx.user_id,
        )
        if built is None:
            # 只剩 already_linked 这一支（库里已有且未开 repeat_case）。不带 detail：reason 已说尽，
            # 多塞字段就是多养一份没人读的真相。形状改 None 哨兵后这里不需要再验码 ——
            # 原先那句 `assert built == "already_linked"` 在 `python -O` 下整条被摘掉。
            skipped.append(schemas.PlanLinkSkip(subject_id=sid, reason="already_linked"))
        else:
            ctx.db.add(built)
            created += 1
            inserted.setdefault(sid, []).append(built.seq)
    await ctx.db.commit()
    return schemas.PlanLinkBatchCreateOut(created=created, skipped=skipped)


@service(
    perm="testplan:link:read",
    effect="read",
    name="plan_link_list",
    description="列出计划的关联行（页码分页；可按 subject_type 过滤；执行结论不在这里——join run_record 现算归步 3）",
    http={"method": "GET", "path": "/plans/{plan_id}/case-links", "tags": ["testplan"], "status": 200},
)
async def plan_link_list(payload: schemas.PlanLinkListIn, ctx) -> ServiceResult:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:link:read")
    assert ctx.db is not None
    await _plan(ctx.db, payload.project_id, payload.plan_id)  # 计划不存在/跨项目 → 404（列表不泄它有无关联）
    if payload.subject_type is not None and payload.subject_type not in schemas.PLAN_LINK_SUBJECT_TYPES:
        # 词表外的值不静默回空表：空表会被界面读成「这一类还没挂用例」，那是另一句话。
        raise ApiError(
            "validation_failed",
            "subject_type 只支持 " + "/".join(schemas.PLAN_LINK_SUBJECT_TYPES),
            422,
            {"subject_type": payload.subject_type},
        )
    stmt = (
        select(PlanCaseLink)
        .where(PlanCaseLink.plan_id == payload.plan_id, PlanCaseLink.project_id == payload.project_id)
        # D206：手工序优先；D292：同一对象的多次关联按 seq 排，最后按 id 兜底。
        .order_by(PlanCaseLink.sort_order, PlanCaseLink.seq, PlanCaseLink.id)
    )
    if payload.subject_type is not None:
        # D300：过滤只缩分母，不改排序口径——列表页与分页脚读的是同一条 stmt，
        # 两个口径（过滤后的 total / 全计划的 total）不能各算一份。
        stmt = stmt.where(PlanCaseLink.subject_type == payload.subject_type)
    page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    return Page(items=[_link_out(lk) for lk in page.items], next_cursor=None, total=page.total)


@service(
    perm="testplan:link:read",
    effect="read",
    name="plan_cases_by_type",
    description="按 MS 类型页签读计划关联行（type ∈ functional/api/api_scenario/ui/performance；"
    "keyword 打关联行名字快照；页码分页；与 /case-links 共用同一张 plan_case_link——"
    "type 只是查询分流，不开第二张关联表）",
    http={"method": "GET", "path": "/plans/{plan_id}/cases", "tags": ["testplan"], "status": 200},
)
async def plan_cases_by_type(payload: schemas.PlanCasesByTypeIn, ctx) -> ServiceResult:
    """Phase 1.1：MS 计划详情五个类型页签的后端读面。

    D3 的复用纪律在这一条上落成形状：**读的是同一张 plan_case_link**，`type` 经查表
    （schemas.PLAN_CASE_TYPE_TABS，唯一映射源）折成 subject_type 谓词——不开第二张关联表、
    不复制行。与 plan_link_list 的分工：那条按本仓六值词表过滤，这条按 MS 五值页签词表
    过滤 + 关键词；排序口径逐字相同（sort_order, seq, id），两条路对同一个筛选给出同一个序。

    词表外的 type 走 422 而不是静默空表（D300 同纪律）：空表会被界面读成「这一类还没挂
    用例」，那是另一句话。adb_case 在本仓能挂进计划、但没有对应 MS 页签——422 文案把这
    件事说破（「这一类型根本不在页签词表里」与「这个类型还没有用例」必须能分开），
    不悄悄吞掉，也不假装存在一个 performance 之外的第六页签。

    计划不存在/跨项目 → 404 先于词表 422（plan_link_list 同纪律：列表面不泄它有无关联）。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:link:read")
    assert ctx.db is not None
    await _plan(ctx.db, payload.project_id, payload.plan_id)  # 不存在/跨项目 → 404，先于词表判定
    subject_type = schemas.PLAN_CASE_TYPE_TABS.get(payload.type)
    if subject_type is None:
        raise ApiError(
            "validation_failed",
            "type 只支持 " + "/".join(schemas.PLAN_CASE_TYPE_TABS)
            + "；本仓另有 adb_case 可挂进计划，但 MS 的五个类型页签没有 ADB 这一页"
              "（要看 ADB 关联走 /case-links 的 subject_type 过滤）",
            422,
            {"type": payload.type},
        )
    stmt = (
        select(PlanCaseLink)
        .where(
            PlanCaseLink.plan_id == payload.plan_id,
            PlanCaseLink.project_id == payload.project_id,
            PlanCaseLink.subject_type == subject_type,
        )
        # 与 plan_link_list 逐字同序：手工序优先 → 同对象多次关联按 seq → id 兜底。
        .order_by(PlanCaseLink.sort_order, PlanCaseLink.seq, PlanCaseLink.id)
    )
    if payload.keyword:
        # 打在关联行的名字快照列上（不 join 用例本体：用例改名不许让分页脚跳数）。
        # LIKE 元字符转义与 plan_bug_list 逐字同款（% _ 反斜杠转义，MySQL/SQLite 皆成立）。
        kw = "%" + payload.keyword.replace("%", "\\%").replace("_", "\\_") + "%"
        stmt = stmt.where(PlanCaseLink.subject_name.like(kw))
    if payload.mine_only:
        # F-5「只看指派给我的」：谓词加在**同一条 stmt** 上，所以 paginate_page 里
        # count_of(stmt) 与 LIMIT/OFFSET 读的是同一把尺子——items 缩了 total 不跟着缩，
        # 分页脚就会按筛前的页数发下一跳（D300 在 subject_type 上钉过同一件事）。
        # 身份只认 ctx.user_id（认证层构造的权威身份），入参里没有 user_id 可自报。
        stmt = stmt.where(PlanCaseLink.executor_id == ctx.user_id)
    if payload.module_id is not None:
        # 缺口①（2026-12-17）：模块子树过滤**只对功能用例页签有意义**。其余四类型的关联行
        # 没有功能模块归属（只有 functional_case.module_id 指 functional_module），收到
        # module_id 时**忽略**——不是静默撒谎，是「这一维对这些类型不存在」。前端只在功能
        # 页签渲染模块过滤入口，用户永远看不到「选了模块却没过滤」的矛盾态（lead 裁定的诚实口径）。
        if subject_type == "functional_case":
            # join 用例本体拿 module_id（subject_type=functional_case 的关联行才 join 得上；
            # 与 plan_functional_case_list:2317 同一把 join 尺）。子树走 functional_module 的
            # parent_id 链（_functional_subtree_ids，第一步落好的那把），**不是** _module_subtree_ids。
            stmt = stmt.join(FUNCTIONAL_CASE, FUNCTIONAL_CASE.c.id == PlanCaseLink.subject_id)
            mod_rows = (
                await ctx.db.execute(
                    select(FUNCTIONAL_MODULE).where(
                        FUNCTIONAL_MODULE.c.project_id == payload.project_id,
                        FUNCTIONAL_MODULE.c.status == "normal",
                    )
                )
            ).all()
            subtree = _functional_subtree_ids(list(mod_rows), payload.module_id)
            stmt = stmt.where(FUNCTIONAL_CASE.c.module_id.in_(subtree))
    page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    return Page(items=[_link_out(lk) for lk in page.items], next_cursor=None, total=page.total)


@service(
    perm="testplan:link:update",
    effect="write",
    name="plan_link_update",
    description="改关联行的执行环境（**只改 env**：换 subject 是删了重挂；clear_env 显式清空）",
    http={
        "method": "PATCH",
        "path": "/plans/{plan_id}/case-links/{link_id}",
        "tags": ["testplan"],
        "status": 200,
    },
)
async def plan_link_update(payload: schemas.PlanLinkUpdateIn, ctx) -> schemas.PlanLinkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:link:update")
    assert ctx.db is not None
    await _plan(ctx.db, payload.project_id, payload.plan_id)
    lk = await _link(ctx.db, payload.project_id, payload.plan_id, payload.link_id)
    if payload.env_id is not None and payload.clear_env:
        # 「换成 A」与「清空」同时说 = 说不清的一句话，422 让调用方自己选（不猜）。
        raise ApiError(
            "validation_failed", "env_id 与 clear_env 不能同时给", 422, {"link_id": payload.link_id}
        )
    if payload.clear_env:
        lk.env_id = None
    elif payload.env_id is not None:
        await _env(ctx.db, payload.project_id, payload.env_id)
        lk.env_id = payload.env_id
    # 两者都没给：原样回执（幂等读回，不报错——PATCH 的「空补丁」不是攻击）。
    # 行上没有 updated_by 列：关联行的「谁挂的」是 created_by，改环境落审计（action=
    # plan_link_update），不新建一列「最后谁动的」——本刀没有任何写入路径能证明它有第二个
    # 读者（判据 1：plan_link_list 读的是 created_by，这一列步 3/6 的展示面也没有点它的名）。
    await ctx.db.commit()
    return _link_out(lk)


@service(
    perm="testplan:link:delete",
    effect="destructive",
    name="plan_link_delete",
    description="把用例从计划里摘除（只删关联行，对象本身毫发无损——摘挂不是删用例）",
    http={
        "method": "DELETE",
        "path": "/plans/{plan_id}/case-links/{link_id}",
        "tags": ["testplan"],
        "status": 200,
    },
)
async def plan_link_delete(payload: schemas.PlanLinkDeleteIn, ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:link:delete")
    assert ctx.db is not None
    await _plan(ctx.db, payload.project_id, payload.plan_id)
    lk = await _link(ctx.db, payload.project_id, payload.plan_id, payload.link_id)
    # D204：摘挂带走该关联的人工执行结论与流水（关联没了，结论没有挂靠对象）。
    await ctx.db.execute(
        sa_delete(PlanFunctionalExecHistory).where(PlanFunctionalExecHistory.link_id == lk.id)
    )
    await ctx.db.execute(sa_delete(PlanFunctionalExec).where(PlanFunctionalExec.link_id == lk.id))
    await ctx.db.execute(
        sa_delete(PlanFunctionalDetailExec).where(PlanFunctionalDetailExec.link_id == lk.id)
    )
    await ctx.db.delete(lk)
    await ctx.db.commit()
    return OkOut(ok=True)


# ══════════════════ D206：执行人指派 / 拖拽排序 / 批量取消关联 ══════════════════


async def _links_in_plan(db, project_id: str, plan_id: str, link_ids: list[str]) -> list[PlanCaseLink]:
    """批量取本计划的关联行；去重但保序。

    - 重复 id：422 说清（同一行被排两个位置 = 说不清哪个才是新顺序）。
    - 任一 id 不在本计划/本项目的：404 + 列出缺的 ids，**整批不动**（全有或全无）。
    """
    uniq = list(dict.fromkeys(link_ids))
    if len(uniq) != len(link_ids):
        raise ApiError("validation_failed", "link_ids 不能重复", 422, {"link_ids": link_ids})
    rows = (
        await db.execute(
            select(PlanCaseLink).where(
                PlanCaseLink.project_id == project_id,
                PlanCaseLink.plan_id == plan_id,
                PlanCaseLink.id.in_(uniq),
            )
        )
    ).scalars().all()
    found = {r.id for r in rows}
    missing = [i for i in uniq if i not in found]
    if missing:
        raise ApiError("not_found", "关联不存在", 404, {"link_ids": missing})
    by_id = {r.id: r for r in rows}
    return [by_id[i] for i in uniq]


async def _check_member(db, project_id: str, user_id: str, *,
                        code: str, label: str, field: str) -> None:
    """用户必须是本项目成员：指派给项目外的人 = 一条永远没人认领的假指派。"""
    hit = (
        await db.execute(
            select(PROJECT_MEMBER.c.id).where(
                PROJECT_MEMBER.c.project_id == project_id, PROJECT_MEMBER.c.user_id == user_id
            ).limit(1)
        )
    ).first()
    if hit is None:
        raise ApiError(code, label + "不是本项目成员", 422, {field: user_id})


async def _check_executor(db, project_id: str, executor_id: str) -> None:
    await _check_member(db, project_id, executor_id,
                        code="invalid_executor", label="执行人", field="executor_id")


async def _check_owner(db, project_id: str, owner_id: str) -> None:
    await _check_member(db, project_id, owner_id,
                        code="invalid_owner", label="责任人", field="owner_id")


@service(
    perm="testplan:link:update",
    effect="write",
    name="plan_link_assign",
    description="批量指派执行人（executor_id=None = 取消指派；执行人必须是本项目成员）",
    http={"method": "POST", "path": "/plans/{plan_id}/case-links/assign", "tags": ["testplan"],
          "status": 200},
)
async def plan_link_assign(payload: schemas.PlanLinkAssignIn, ctx) -> schemas.PlanLinkAssignOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:link:update")
    assert ctx.db is not None
    await _plan(ctx.db, payload.project_id, payload.plan_id)
    rows = await _links_in_plan(ctx.db, payload.project_id, payload.plan_id, payload.link_ids)
    if payload.executor_id is not None:
        await _check_executor(ctx.db, payload.project_id, payload.executor_id)
    for r in rows:
        r.executor_id = payload.executor_id
    await ctx.db.commit()
    return schemas.PlanLinkAssignOut(updated=len(rows))


@service(
    perm="testplan:link:update",
    effect="write",
    name="plan_link_sort",
    description="拖拽排序（link_ids 必须覆盖计划内全部关联，先后即新顺序）",
    http={"method": "POST", "path": "/plans/{plan_id}/case-links/sort", "tags": ["testplan"],
          "status": 200},
)
async def plan_link_sort(payload: schemas.PlanLinkSortIn, ctx) -> schemas.PlanLinkSortOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:link:update")
    assert ctx.db is not None
    await _plan(ctx.db, payload.project_id, payload.plan_id)
    rows = await _links_in_plan(ctx.db, payload.project_id, payload.plan_id, payload.link_ids)
    total = (
        await ctx.db.execute(
            select(func.count()).select_from(PlanCaseLink).where(
                PlanCaseLink.project_id == payload.project_id,
                PlanCaseLink.plan_id == payload.plan_id,
            )
        )
    ).scalar_one()
    if int(total) != len(rows):
        # 子集排序会让「未列出的行」与「第 1 名」抢同一个 sort_order，产生不确定序——
        # 不猜，要求整批。前端拖拽本来拿的就是当前页/整组的完整 id 列表。
        raise ApiError(
            "incomplete_sort",
            "排序必须覆盖计划内全部关联",
            422,
            {"expected": int(total), "given": len(rows)},
        )
    # 从 1 起：0 是「从未排过」的默认值，让排过的行整体前移，语义上说得清。
    for idx, r in enumerate(rows, start=1):
        r.sort_order = idx
    await ctx.db.commit()
    return schemas.PlanLinkSortOut(updated=len(rows))


@service(
    perm="testplan:link:delete",
    effect="destructive",
    name="plan_link_batch_delete",
    description="批量取消关联（只删关联行与该行的人工结论，用例本体不动；全有或全无）",
    http={"method": "POST", "path": "/plans/{plan_id}/case-links/batch-delete",
          "tags": ["testplan"], "status": 200},
)
async def plan_link_batch_delete(
    payload: schemas.PlanLinkBatchDeleteIn, ctx
) -> schemas.PlanLinkBatchDeleteOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:link:delete")
    assert ctx.db is not None
    await _plan(ctx.db, payload.project_id, payload.plan_id)
    rows = await _links_in_plan(ctx.db, payload.project_id, payload.plan_id, payload.link_ids)
    ids = [r.id for r in rows]
    await ctx.db.execute(
        sa_delete(PlanFunctionalExecHistory).where(PlanFunctionalExecHistory.link_id.in_(ids))
    )
    await ctx.db.execute(sa_delete(PlanFunctionalExec).where(PlanFunctionalExec.link_id.in_(ids)))
    await ctx.db.execute(
        sa_delete(PlanFunctionalDetailExec).where(PlanFunctionalDetailExec.link_id.in_(ids))
    )
    for r in rows:
        await ctx.db.delete(r)
    await ctx.db.commit()
    return schemas.PlanLinkBatchDeleteOut(updated=len(ids))


@service(
    perm="testplan:plan:read",
    effect="read",
    name="plan_case_refs",
    description="对象反查：批量查「这些对象被哪些未归档计划挂着」（S-9 开 HTTP：删除确认弹窗与"
                "「被引用于」卡先列清单，不必等 409；六域删除保护仍经 REGISTRY 直调）。"
                "无 testplan:plan:read 时数量照报、明细隐瞒",
    # S-9（计划 §4.4）：http=None → POST。路由形状选 POST + 整体 body 是有前提的——
    # GET 把 list 字段投影成 query 会掉进 ui_test/case_services.py 头部记录的「必 422」坑
    # （FastAPI 把 GET 上的 required 数组按 body 处理，路由活着但永远调不通）。
    # dynamic_perm=True（D164，先例 defect_org_flow_get）：静态 perm 只作 OpenAPI 投影占位，
    # 路由层不再 ctx.require——契约是「任何项目成员 count 照报、只有 plan:read 看得到明细」，
    # 静态门会把没有 plan:read 的成员整请求 403 掉，count 都报不出来，删除保护也会因
    # 「查询失败」而非「无明细」变形。鉴权唯一体内：ensure_project_access（成员位）
    # + match_perm（明细位），一行没改。
    # tool/resident 保持 False：这两面只管常驻 agent 工具面（registry.ToolSpec 口径），
    # 与 HTTP 路由和 REGISTRY.get 内部直调都无关；internal 调用方（shared/plan_refs.py 桥）
    # 走 spec.handler，语义与权限判定零变化——本次只加 HTTP 门面，不动内部口径。
    http={"method": "POST", "path": "/plan-case-refs", "tags": ["testplan"], "status": 200},
    tool=False, resident=False, dynamic_perm=True,
)
async def plan_case_refs(payload: schemas.PlanCaseRefsIn, ctx) -> schemas.PlanCaseRefsOut:
    """D335① 计划轴反查：与 `scenario_case_refs` 的删除保护引用查询同形，但轴反过来。

    两点有意分歧：① 入参是**对象钥匙**（subject_type + subject_ids，**不带 plan_id**）——
    六域删的是对象、要知道「哪些未归档计划还挂着它」，不是「某计划挂着哪些对象」；② 只数
    **未归档**计划（`PlanRecord.archived == False`）：归档是终态、不会再执行，不构成悬空
    引用风险；「归档 ≠ 解绑」——归档计划仍挂着关联行，但 guard 不拦它（它不执行）。
    count 永远照报，明细按 `testplan:plan:read` 决定给不给（见 `_plan_ref_groups`）。
    """
    if payload.subject_type not in schemas.PLAN_LINK_SUBJECT_TYPES:
        # 词表外的值 422 而不是静默回空桶：空桶会被删除保护读成「没挂着，放行」，
        # 那是比 422 危险得多的静默漏拦（plan_link_list 同款判断）。
        raise ApiError(
            "validation_failed",
            "subject_type 只支持 " + "/".join(schemas.PLAN_LINK_SUBJECT_TYPES),
            422,
            {"subject_type": payload.subject_type},
        )
    await ensure_project_access(ctx, payload.project_id)  # 只查归属，不 require 明细权限
    assert ctx.db is not None
    found = await _plan_refs_scan(ctx.db, payload.project_id, payload.subject_type,
                                  list(payload.subject_ids))
    return _plan_ref_groups(found, match_perm(ctx.perms, "testplan:plan:read"))


async def _plan_refs_scan(db, project_id: str, subject_type: str,
                          subject_ids: list[str]) -> dict[str, dict[str, str]]:
    """一趟查完挂着这些对象的所有关联行 + 计划头，归成 {subject_id: {plan_id: plan_name}}。

    只进**未归档**计划的桶（`not p.archived`）；同一对象被同一计划重复挂（D292 seq）只出一条。
    不用 visible_clause：删除保护口径必须比「看得见」更宽——别人的私有计划也挂着它，删了照样坏。
    可见性只影响**能不能说出计划名**（见 `_plan_ref_groups` 的 details_hidden）。
    """
    ids = [s for s in dict.fromkeys(subject_ids) if s]
    if not ids:
        return {}
    links = (await db.execute(
        select(PlanCaseLink).where(
            PlanCaseLink.project_id == project_id,
            PlanCaseLink.subject_type == subject_type,
            PlanCaseLink.subject_id.in_(ids),
        )
    )).scalars().all()
    if not links:
        return {}
    plan_ids = list(dict.fromkeys(lk.plan_id for lk in links))
    plans = (await db.execute(
        select(PlanRecord).where(
            PlanRecord.id.in_(plan_ids),
            PlanRecord.project_id == project_id,
        )
    )).scalars().all()
    # 未归档计划才进桶；归档的（或已被删的）拿不到名字 → 跳过。归档计划不执行，guard 不拦。
    names = {p.id: p.name for p in plans if not p.archived}
    out: dict[str, dict[str, str]] = {}
    for lk in links:
        name = names.get(lk.plan_id)
        if name is not None:
            out.setdefault(lk.subject_id, {})[lk.plan_id] = name
    return out


def _plan_ref_groups(found: dict[str, dict[str, str]], may_see: bool) -> schemas.PlanCaseRefsOut:
    """把「对象 → {plan_id: name}」折成删除保护回包（与 `scenario._ref_groups` 同口径）。

    count 永远照报（拦不拦由**数据**决定，不由查看权限决定，否则没计划权限的人反而能绕开
    保护直接删）；明细按 testplan:plan:read 决定给不给；有引用但看不见名字时 details_hidden=True
    ——「查不到是哪个计划」要说出口，不能退化成「没挂着」这种会让人误删的假安慰。
    """
    groups = [
        schemas.PlanRefGroup(
            subject_id=rid,
            count=len(plans),
            plans=[schemas.PlanRefItem(plan_id=pid, plan_name=n)
                   for pid, n in sorted(plans.items())] if may_see else [],
        )
        for rid, plans in sorted(found.items()) if plans
    ]
    return schemas.PlanCaseRefsOut(
        groups=groups,
        details_hidden=not may_see and any(g.count for g in groups),
    )


# ══════════════════ D204：计划内功能用例（人工执行） ══════════════════


def _functional_out(
    lk: PlanCaseLink, case_row, ex: PlanFunctionalExec | None
) -> schemas.PlanFunctionalCaseOut:
    """关联行 + 功能用例本体 + 当前结论 → 列表行。

    `case_row` 可能为 None（用例已被物理删）：name 退回关联行的快照名，num/priority
    退回空值——列表不因为用例没了就报错（快照名的存在意义，D183 同口径）。
    """
    return schemas.PlanFunctionalCaseOut(
        link_id=lk.id,
        case_id=lk.subject_id,
        num=int(case_row[0]) if case_row is not None else 0,
        name=str(case_row[1]) if case_row is not None else lk.subject_name,
        priority=str(case_row[2]) if case_row is not None else "P2",
        module_id=(str(case_row[3]) if case_row is not None and case_row[3] is not None else None),
        result=(ex.result if ex is not None else "none"),
        comment=(ex.comment if ex is not None else None),
        executed=ex is not None,
        executed_by=(ex.executed_by if ex is not None else None),
        executed_at=(schemas.iso(ex.executed_at) if ex is not None else None),
        executor_id=lk.executor_id,
        sort_order=lk.sort_order,
    )


async def _functional_case_rows(db, project_id: str, case_ids: list[str]) -> dict[str, tuple]:
    if not case_ids:
        return {}
    rows = (
        await db.execute(
            select(
                FUNCTIONAL_CASE.c.id,
                FUNCTIONAL_CASE.c.name,
                FUNCTIONAL_CASE.c.num,
                FUNCTIONAL_CASE.c.priority,
                FUNCTIONAL_CASE.c.module_id,
                FUNCTIONAL_CASE.c.description,
                FUNCTIONAL_CASE.c.precondition,
                FUNCTIONAL_CASE.c.steps,
                FUNCTIONAL_CASE.c.remark,
                FUNCTIONAL_CASE.c.step_description,
                FUNCTIONAL_CASE.c.expected_result,
                FUNCTIONAL_CASE.c.step_model,
                FUNCTIONAL_CASE.c.case_type,
            ).where(FUNCTIONAL_CASE.c.project_id == project_id, FUNCTIONAL_CASE.c.id.in_(case_ids))
        )
    ).all()
    # 前五行保持旧索引（num/name/priority/module_id/description），新列追加在尾部。
    # 注意 select 列序是 id/name/num/...，所以元组首项取 num(r[2])、次项才是 name(r[1])。
    return {str(r[0]): (r[2], r[1], r[3], *r[4:]) for r in rows}


def _parse_case_steps(raw: Any) -> list[dict[str, str]]:
    """functional_case.steps（JSON 文本 `[{desc, expected}]`）→ 规范化步骤列表。
    空/非法 JSON 一律当「没有分步」，不抛 500（存量脏数据不该让计划详情打不开）。"""
    if not raw:
        return []
    data = raw
    if isinstance(raw, str):
        try:
            import json

            data = json.loads(raw)
        except (ValueError, TypeError):
            return []
    if not isinstance(data, list):
        return []
    out: list[dict[str, str]] = []
    for item in data:
        if not isinstance(item, dict):
            continue
        desc = item.get("desc")
        expected = item.get("expected")
        out.append({
            "desc": str(desc) if desc is not None else "",
            "expected": str(expected) if expected is not None else "",
        })
    return out


def _step_results_out(raw: Any) -> list[schemas.PlanFunctionalStepResultOut]:
    """plan_functional_detail_exec.step_results（JSON）→ 出参列表（容错，非法形状丢弃）。"""
    if not isinstance(raw, list):
        return []
    out: list[schemas.PlanFunctionalStepResultOut] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        try:
            idx = int(item.get("index"))
        except (TypeError, ValueError):
            continue
        result = str(item.get("result") or "none")
        if result not in PLAN_FUNCTIONAL_RESULTS:
            result = "none"
        ar = item.get("actual_result")
        out.append(schemas.PlanFunctionalStepResultOut(
            index=idx, result=result, actual_result=(str(ar) if ar is not None else None)))
    return out


def _functional_subtree_ids(mod_rows, root_id: str) -> set[str]:
    """功能用例模块树里 root 及其整棵子树的 id 集合。

    **与 _module_subtree_ids 是两棵树，不能复用**：那一位 walk 的是 PlanModule（plan_module 表，
    配 PlanRecord.module_id）；这里过滤的是 FUNCTIONAL_CASE.module_id → 指向 functional_module 表
    （functional/models.py:34），两表 id 空间完全不相交。把功能模块 id 传进 PlanModule 子树，
    子树集合恒空 ⇒ 过滤后永远空列表 ⇒ 静默说谎（缺口① 2026-12-17 复核裁定）。

    mod_rows 是本项目 functional_module 的行（table() 声明序 id/project_id/parent_id/name/sort/status，
    故 parent_id 在 r[2]、id 在 r[0]）——形状照 plan_minder_tree:2369 的反射读法。
    """
    kids: dict[str | None, list[str]] = {}
    for r in mod_rows:
        kids.setdefault(str(r[2]) if r[2] is not None else None, []).append(str(r[0]))
    out = {root_id}
    stack = [root_id]
    while stack:
        cur = stack.pop()
        for child in kids.get(cur, ()):
            if child not in out:  # 脏数据成环时不死循环
                out.add(child)
                stack.append(child)
    return out


async def _functional_exec_map(db, link_ids: list[str]) -> dict[str, PlanFunctionalExec]:
    if not link_ids:
        return {}
    rows = (
        (await db.execute(select(PlanFunctionalExec).where(PlanFunctionalExec.link_id.in_(link_ids))))
        .scalars()
        .all()
    )
    return {e.link_id: e for e in rows}


@service(
    perm="testplan:link:read",
    effect="read",
    name="plan_functional_case_list",
    description="计划内功能用例列表（关联 + 用例快照 + 当前人工结论；可按模块/关键字/结论筛选）",
    http={"method": "GET", "path": "/plans/{plan_id}/functional-cases", "tags": ["testplan"], "status": 200},
)
async def plan_functional_case_list(payload: schemas.PlanFunctionalListIn, ctx) -> ServiceResult:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:link:read")
    assert ctx.db is not None
    await _plan(ctx.db, payload.project_id, payload.plan_id)
    if payload.result is not None and payload.result not in ("none", *PLAN_FUNCTIONAL_RESULTS):
        raise ApiError(
            "validation_failed",
            "result 只支持 none/" + "/".join(PLAN_FUNCTIONAL_RESULTS),
            422,
            {"result": payload.result},
        )
    stmt = (
        select(PlanCaseLink)
        .where(
            PlanCaseLink.plan_id == payload.plan_id,
            PlanCaseLink.project_id == payload.project_id,
            PlanCaseLink.subject_type == "functional_case",
        )
        .order_by(PlanCaseLink.sort_order, PlanCaseLink.id)
    )
    # 筛选下推 SQL（不在投影后过滤）：页码的 total 必须按同一谓词算，
    # 「投影后 continue」会让 total 数的是未筛全集，页脚直接说谎。
    if payload.keyword or payload.module_id is not None:
        stmt = stmt.join(FUNCTIONAL_CASE, FUNCTIONAL_CASE.c.id == PlanCaseLink.subject_id)
        if payload.keyword:
            stmt = stmt.where(FUNCTIONAL_CASE.c.name.like(f"%{payload.keyword}%"))
        if payload.module_id is not None:
            # 缺口①（2026-12-17）：点左树某模块 ⇒ 含该模块**及整棵子树**的用例（MS 左树行为，
            # FunctionalRelevance.vue 用 moduleIds 复数=子树）。子树走 functional_module 自己的
            # parent_id 链（_functional_subtree_ids），**不是** _module_subtree_ids——后者 walk 的是
            # plan_module 表，与 functional_case.module_id 的 id 空间不相交，套上去子树恒空=永远空列表。
            mod_rows = (
                await ctx.db.execute(
                    select(FUNCTIONAL_MODULE).where(
                        FUNCTIONAL_MODULE.c.project_id == payload.project_id,
                        FUNCTIONAL_MODULE.c.status == "normal",
                    )
                )
            ).all()
            subtree = _functional_subtree_ids(list(mod_rows), payload.module_id)
            stmt = stmt.where(FUNCTIONAL_CASE.c.module_id.in_(subtree))
    if payload.result is not None:
        stmt = stmt.outerjoin(PlanFunctionalExec, PlanFunctionalExec.link_id == PlanCaseLink.id)
        if payload.result == "none":
            stmt = stmt.where(PlanFunctionalExec.id.is_(None))
        else:
            stmt = stmt.where(PlanFunctionalExec.result == payload.result)
    page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    links = list(page.items)
    cases = await _functional_case_rows(ctx.db, payload.project_id, [lk.subject_id for lk in links])
    execs = await _functional_exec_map(ctx.db, [lk.id for lk in links])
    items = [_functional_out(lk, cases.get(lk.subject_id), execs.get(lk.id)) for lk in links]
    return Page(items=items, next_cursor=None, total=page.total)


@service(
    perm="testplan:link:read",
    effect="read",
    name="plan_minder_tree",
    description="计划脑图：本计划挂进的功能用例 + 用到的模块子树（服务端一次给整棵树，只读投影）",
    http={"method": "GET", "path": "/plans/{plan_id}/functional-minder", "tags": ["testplan"], "status": 200},
)
async def plan_minder_tree(payload: schemas.PlanMinderIn, ctx) -> schemas.PlanMinderTreeOut:
    """D342（A6）：计划视角的作用域树。

    只读投影，不新开结构写端点：树上能改的只有「这条关联的执行结论/执行人」，走已有的
    `plan_functional_case_execute` / `plan_link_assign`；模块与用例的结构写一律回功能用例页做
    （MS 的计划脑图同样是 `editTestCaseForMinder` 只批状态，不建不移不删——§134.1 取证）。
    树比功能脑图「瘦」：只画本计划真正挂进来的模块（含祖先链），没挂进来的模块裁掉；
    没有便签层（便签是功能用例域的东西，不跨进计划）。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:link:read")
    assert ctx.db is not None
    await _plan(ctx.db, payload.project_id, payload.plan_id)
    links = (await ctx.db.execute(
        select(PlanCaseLink).where(
            PlanCaseLink.plan_id == payload.plan_id,
            PlanCaseLink.project_id == payload.project_id,
            PlanCaseLink.subject_type == "functional_case",
        ).order_by(PlanCaseLink.sort_order, PlanCaseLink.id)
    )).scalars().all()
    cases = await _functional_case_rows(ctx.db, payload.project_id, [lk.subject_id for lk in links])
    execs = await _functional_exec_map(ctx.db, [lk.id for lk in links])

    def case_dto(lk: PlanCaseLink) -> schemas.PlanMinderCaseOut:
        row = cases.get(lk.subject_id)
        ex = execs.get(lk.id)
        return schemas.PlanMinderCaseOut(
            id=lk.subject_id,
            num=int(row[0]) if row is not None else 0,
            name=str(row[1]) if row is not None else lk.subject_name,
            priority=str(row[2]) if row is not None else "P2",
            link_id=lk.id,
            module_id=(str(row[3]) if row is not None and row[3] is not None else None),
            result=(ex.result if ex is not None else "none"),
            comment=(ex.comment if ex is not None else None),
            executed=ex is not None,
            executed_by=(ex.executed_by if ex is not None else None),
            executed_at=(schemas.iso(ex.executed_at) if ex is not None else None),
            executor_id=lk.executor_id,
        )

    # 每条关联落在哪个模块 = 用例当前的 module_id（快照名兜底：用例物理删了归未分类）。
    module_of_link: dict[str, str | None] = {}
    used_modules: set[str] = set()
    for lk in links:
        row = cases.get(lk.subject_id)
        mid = str(row[3]) if row is not None and row[3] is not None else None
        module_of_link[lk.id] = mid
        if mid:
            used_modules.add(mid)

    # 模块树（表名反射，行序 = table() 声明序 id/project_id/parent_id/name/sort/status）。
    all_mods = (await ctx.db.execute(
        select(FUNCTIONAL_MODULE).where(
            FUNCTIONAL_MODULE.c.project_id == payload.project_id,
            FUNCTIONAL_MODULE.c.status == "normal",
        )
    )).all()
    by_id: dict[str, tuple] = {str(r[0]): r for r in all_mods}
    keep: set[str] = set()
    for mid in used_modules:
        cur: str | None = mid
        while cur in by_id:
            if cur in keep:
                break
            keep.add(cur)
            p = by_id[cur][2]
            cur = str(p) if p is not None else None
    mods = [by_id[m] for m in keep]

    by_module: dict[str, list[PlanCaseLink]] = {}
    unfiled: list[PlanCaseLink] = []
    for lk in links:
        mid = module_of_link[lk.id]
        if mid and mid in keep:
            by_module.setdefault(mid, []).append(lk)
        else:
            unfiled.append(lk)

    def sort_key(mid: str) -> tuple[int, str, str]:
        r = by_id[mid]
        return (int(r[4]), str(r[3]), mid)

    def make_node(mid: str) -> schemas.PlanMinderNodeOut:
        r = by_id[mid]
        parent = str(r[2]) if r[2] is not None else None
        kids = sorted(
            (str(m[0]) for m in mods if (str(m[2]) if m[2] is not None else None) == mid),
            key=sort_key,
        )
        cs = [case_dto(lnk) for lnk in by_module.get(mid, [])]
        return schemas.PlanMinderNodeOut(
            id=mid, name=str(r[3]), parent_id=parent, sort=int(r[4]),
            case_count=len(cs), cases=cs, children=[make_node(k) for k in kids],
        )

    root_ids = sorted(
        (str(m[0]) for m in mods if (str(m[2]) if m[2] is not None else None) not in keep),
        key=sort_key,
    )
    return schemas.PlanMinderTreeOut(
        project_id=payload.project_id,
        plan_id=payload.plan_id,
        nodes=[make_node(k) for k in root_ids],
        unfiled_cases=[case_dto(lnk) for lnk in unfiled],
        total_cases=len(links),
    )


@service(
    perm="testplan:link:read",
    effect="read",
    name="plan_functional_case_detail",
    description="计划内功能用例详情（用例描述 + 自定义字段 + 当前人工结论）",
    http={
        "method": "GET",
        "path": "/plans/{plan_id}/functional-cases/{link_id}",
        "tags": ["testplan"],
        "status": 200,
    },
)
async def plan_functional_case_detail(
    payload: schemas.PlanFunctionalHistoryIn, ctx
) -> schemas.PlanFunctionalDetailOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:link:read")
    assert ctx.db is not None
    await _plan(ctx.db, payload.project_id, payload.plan_id)
    lk = await _link(ctx.db, payload.project_id, payload.plan_id, payload.link_id)
    if lk.subject_type != "functional_case":
        raise ApiError("not_found", "关联不存在", 404, {"link_id": payload.link_id})
    cases = await _functional_case_rows(ctx.db, payload.project_id, [lk.subject_id])
    row = cases.get(lk.subject_id)
    ex = (await _functional_exec_map(ctx.db, [lk.id])).get(lk.id)
    base = _functional_out(lk, row, ex)
    fields = (
        await ctx.db.execute(
            select(FUNCTIONAL_CASE_FIELD.c.field_id, FUNCTIONAL_CASE_FIELD.c.value).where(
                FUNCTIONAL_CASE_FIELD.c.project_id == payload.project_id,
                FUNCTIONAL_CASE_FIELD.c.case_id == lk.subject_id,
            )
        )
    ).all()
    detail_row = (
        await ctx.db.execute(
            select(PlanFunctionalDetailExec).where(
                PlanFunctionalDetailExec.link_id == lk.id,
                PlanFunctionalDetailExec.project_id == payload.project_id,
            )
        )
    ).scalar_one_or_none()
    return schemas.PlanFunctionalDetailOut(
        **base.model_dump(),
        description=(str(row[4]) if row is not None and row[4] is not None else None),
        custom_fields={str(fid): str(val) for fid, val in fields},
        # 0126：用例步骤与详情字段（row 为 0.. 旧五列之后追加的新列）
        precondition=(str(row[5]) if row is not None and row[5] is not None else None),
        steps=[
            schemas.PlanFunctionalCaseStepOut(index=i, desc=s["desc"], expected=s["expected"])
            for i, s in enumerate(_parse_case_steps(row[6] if row is not None else None))
        ],
        remark=(str(row[7]) if row is not None and row[7] is not None else None),
        step_description=(str(row[8]) if row is not None and row[8] is not None else None),
        expected_result=(str(row[9]) if row is not None and row[9] is not None else None),
        step_model=(str(row[10]) if row is not None and row[10] is not None else None),
        case_type=(str(row[11]) if row is not None and row[11] is not None else None),
        actual_result=(detail_row.actual_result if detail_row is not None else None),
        step_results=(
            _step_results_out(detail_row.step_results) if detail_row is not None else []
        ),
    )


@service(
    perm="testplan:functional:execute",
    effect="write",
    name="plan_functional_case_execute",
    description="给计划内功能用例写人工执行结论（批量；覆盖当前结论并追加一条历史；归档计划拒绝）",
    http={
        "method": "POST",
        "path": "/plans/{plan_id}/functional-cases/execute",
        "tags": ["testplan"],
        "status": 200,
    },
)
async def plan_functional_case_execute(payload: schemas.PlanFunctionalExecuteIn, ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:functional:execute")
    assert ctx.db is not None
    p = await _plan(ctx.db, payload.project_id, payload.plan_id)
    if p.archived:
        raise ApiError("already_archived", "计划已归档，不能再记录执行结论", 409, {"plan_id": p.id})
    if payload.result not in PLAN_FUNCTIONAL_RESULTS:
        raise ApiError(
            "validation_failed",
            "result 只支持 " + "/".join(PLAN_FUNCTIONAL_RESULTS),
            422,
            {"result": payload.result},
        )
    # 0126：步骤级结果校验（四态词表、index 不重复、总结果 pass 时步骤不得有失败/阻塞）。
    step_payload: list[dict[str, Any]] | None = None
    if payload.steps is not None:
        seen_idx: set[int] = set()
        for s in payload.steps:
            if s.index in seen_idx:
                raise ApiError("validation_failed", "步骤序号不能重复", 422,
                               {"index": s.index})
            seen_idx.add(s.index)
            if s.result not in PLAN_FUNCTIONAL_RESULTS:
                raise ApiError(
                    "validation_failed",
                    "步骤结论只支持 " + "/".join(PLAN_FUNCTIONAL_RESULTS),
                    422, {"index": s.index, "result": s.result},
                )
        if payload.result == "pass" and any(
            s.result in ("fail", "blocked") for s in payload.steps
        ):
            raise ApiError(
                "invalid_step_result",
                "存在失败或阻塞的步骤时，用例总体结论不能是通过",
                422,
                {"steps": [
                    {"index": s.index, "result": s.result}
                    for s in payload.steps if s.result in ("fail", "blocked")
                ]},
            )
        step_payload = [
            {"index": s.index, "result": s.result,
             "actual_result": s.actual_result}
            for s in payload.steps
        ]
    # 去重但保序：同一批里重复传同一个 link 不是两个关联，只写一条当前结论/一条历史。
    link_ids = list(dict.fromkeys(payload.link_ids))
    links = (
        (
            await ctx.db.execute(
                select(PlanCaseLink).where(
                    PlanCaseLink.plan_id == p.id,
                    PlanCaseLink.project_id == payload.project_id,
                    PlanCaseLink.id.in_(link_ids),
                )
            )
        )
        .scalars()
        .all()
    )
    found = {lk.id for lk in links}
    # 任一 link 不属于本计划 = 整批 404（不写半批，也不泄露别计划的 link 存在性）。
    missing = [lid for lid in link_ids if lid not in found]
    if missing:
        raise ApiError("not_found", "关联不存在", 404, {"link_ids": missing})
    bad_type = [lk.id for lk in links if lk.subject_type != "functional_case"]
    if bad_type:
        raise ApiError("validation_failed", "该关联不是功能用例，不能写人工结论", 422, {"link_ids": bad_type})
    existing = await _functional_exec_map(ctx.db, list(found))
    # 0126：步骤级执行现场（plan_functional_detail_exec，一条关联一行）。
    detail_rows = (
        (
            await ctx.db.execute(
                select(PlanFunctionalDetailExec).where(
                    PlanFunctionalDetailExec.link_id.in_(list(found)),
                    PlanFunctionalDetailExec.project_id == payload.project_id,
                )
            )
        )
        .scalars()
        .all()
        if found
        else []
    )
    detail_map = {r.link_id: r for r in detail_rows}
    # seq 按 link 各自续号（不依赖秒级 created_at 排序）。
    seq_rows = (
        await ctx.db.execute(
            select(PlanFunctionalExecHistory.link_id, func.max(PlanFunctionalExecHistory.seq))
            .where(PlanFunctionalExecHistory.link_id.in_(list(found)))
            .group_by(PlanFunctionalExecHistory.link_id)
        )
    ).all()
    seq_map = {str(lid): int(mx) for lid, mx in seq_rows}
    now = datetime.now(UTC)
    for lk in links:
        ex = existing.get(lk.id)
        if ex is None:
            ex = PlanFunctionalExec(
                project_id=payload.project_id,
                plan_id=p.id,
                link_id=lk.id,
                case_id=lk.subject_id,
                executed_at=now,
            )
            ctx.db.add(ex)
        ex.result = payload.result
        ex.comment = payload.comment
        ex.executed_by = ctx.user_id
        ex.executed_at = now
        # 0126：写步骤级现场（只传结论的旧调用方不碰这里，已存现场保持原样）。
        if payload.actual_result is not None or step_payload is not None:
            d = detail_map.get(lk.id)
            if d is None:
                d = PlanFunctionalDetailExec(
                    project_id=payload.project_id,
                    plan_id=p.id,
                    link_id=lk.id,
                    created_by=ctx.user_id,
                    updated_by=ctx.user_id,
                )
                ctx.db.add(d)
                detail_map[lk.id] = d
            else:
                d.updated_by = ctx.user_id
            if payload.actual_result is not None:
                d.actual_result = payload.actual_result
            if step_payload is not None:
                d.step_results = step_payload
        ctx.db.add(
            PlanFunctionalExecHistory(
                project_id=payload.project_id,
                plan_id=p.id,
                link_id=lk.id,
                case_id=lk.subject_id,
                seq=seq_map.get(lk.id, 0) + 1,
                result=payload.result,
                comment=payload.comment,
                executed_by=ctx.user_id,
            )
        )
    await ctx.db.commit()
    return OkOut(ok=True)


@service(
    perm="testplan:link:read",
    effect="read",
    name="plan_functional_case_history",
    description="计划内功能用例结论变更历史（append-only，执行序号倒序）",
    http={
        "method": "GET",
        "path": "/plans/{plan_id}/functional-cases/{link_id}/history",
        "tags": ["testplan"],
        "status": 200,
    },
)
async def plan_functional_case_history(payload: schemas.PlanFunctionalHistoryIn, ctx) -> ServiceResult:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:link:read")
    assert ctx.db is not None
    await _plan(ctx.db, payload.project_id, payload.plan_id)
    lk = await _link(ctx.db, payload.project_id, payload.plan_id, payload.link_id)
    stmt = (
        select(PlanFunctionalExecHistory)
        .where(
            PlanFunctionalExecHistory.link_id == lk.id,
            PlanFunctionalExecHistory.project_id == payload.project_id,
        )
        # seq 按 link 续号且唯一 → 单键就够定序；created_at 只做同秒兜底（MySQL DATETIME
        # 秒级精度，同秒两次改判靠时间戳分不出先后，D204 已经踩过）。
        .order_by(PlanFunctionalExecHistory.seq.desc(), PlanFunctionalExecHistory.created_at.desc())
    )
    # D218：页码分页。total 必须与 items 吃同一份 where（同一 stmt 交 paginate_page），
    # 不能另起一条不带 link/project 的 count——那会把别的计划的历史算进页脚。
    page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    return Page(
        items=[
            schemas.PlanFunctionalHistoryOut(
                id=h.id,
                seq=h.seq,
                result=h.result,
                comment=h.comment,
                executed_by=h.executed_by,
                created_at=schemas.iso(h.created_at),
            )
            for h in page.items
        ],
        next_cursor=None,
        total=page.total,
    )


# ══════════════════ 步 3：实时状态现算（只读，零落库） ══════════════════

# run_record.status 的三值终态词表与两个非终态（步 3 判断 3）。为什么不写成
# `status != 'queued'` 之类的否定式：execution/models.py:26 那句注释（「passed/failed/error」）
# 漏掉了出生即 queued 与 worker 领取置 running 两个非终态——否定式一旦照它写，
# 「非 passed 即失败」会把排队中的 run 判成失败（§四 ⚠ 点名的那条错法）。
TERMINAL_STATUSES = ("passed", "failed", "error", "fake_error")
FAILING_STATUSES = ("failed", "error")
INFLIGHT_STATUSES = ("queued", "running")
# D325 的第四种终态结论：误报既不计通过也不计失败，只计「已执行」（口径同 MS 的
# executedCount = 未通过 + 误报 + 通过）。它必须进 TERMINAL，否则一条只跑出误报的关联
# 会被判成「从没跑过」——计划执行率凭空少一格，比画错颜色更糟。
# 它刻意不进 FAILING：误报是「已知问题、这次不追究」，把它算成失败等于规则库白配。
UNCOUNTED_STATUSES = ("cancelled",)
# D363 的第五种 run 态：取消既不计已执行也不计未通过，只单独占报表的 cancelled 一格。
# 为什么不并进 TERMINAL：进了就把取消算进 executed 分子，执行率凭空抬高——「跑了但被取消」
# 与「没跑」在报表上必须分得开，但两者都不许算成跑过。
# 为什么单开一只报表格桶而不是直接拿 UNCOUNTED 当谓词（S3c 刻意要两者相等并强制签字）：
# 下一个「不计」的新状态出现时，这条门会红，逼人当场选边——单独建格还是并入 cancelled，
# 而不是让它走「四只 case() 全不命中」这条没有作者签字的路（那正是 D363 能活到今天的结构原因）。
CANCELLED_STATUSES = ("cancelled",)
# D340：perf_run.status 的三值（performance/services.py 权威：passed/failed/error）。
# 与 run_record 不同轴，**不许并进上面四只桶**（那只归属轴 _status_coverage_guard 量的是
# execution 的 RUN_STATUS_PATTERN，加 perf 的值会炸）。perf 同步跑到 duration 截止才落库，
# 落库即终态 ⇒ inflight/fake/cancelled 恒 0，只有 terminal（全三值）与 failing（failed+error）
# 两维有值。单独开一只常量，读侧只映射这两维。
PERF_TERMINAL_STATUSES = ("passed", "failed", "error")
PERF_FAILING_STATUSES = ("failed", "error")


def _status_coverage_guard() -> None:
    """归属轴必须与**权威词表**逐值相等（§181.2：判据的正向对照）。

    旧写法在这里硬编码六个字面量——那等于把「cancelled 不存在」钉成不变式：执行域哪天
    加第七个值，这条断言先炸，而炸的理由是错的（词表扩了不是 bug，漏归属才是）。
    权威在 execution/services.py:RUN_STATUS_PATTERN；函数内 import 是刻意的：
    execution 模块顶层不反向依赖 testplan（当场 grep：execution/ 对 modules.testplan
    零命中 ⇒ 无 import 环 ⇒ 这句可以在 import 期跑），测试 monkeypatch 权威也走到它。
    调用点在本文件模块层（紧接定义之后）＝ 与被它替掉的 assert 同位置、同「当场炸」语义。
    """
    from app.modules.execution.services import RUN_STATUS_PATTERN

    auth = set(RUN_STATUS_PATTERN.strip("^$()").split("|"))
    owned: set[str] = set()
    for bucket in (TERMINAL_STATUSES, INFLIGHT_STATUSES, UNCOUNTED_STATUSES):
        dup = owned & set(bucket)
        assert not dup, f"归属桶重叠：{sorted(dup)} ⇒ 一条 run 会被重复计数"
        owned |= set(bucket)
    miss, extra = sorted(auth - owned), sorted(owned - auth)
    assert owned == auth, (
        f"run_record.status 归属轴与权威不符：缺={miss} 多={extra}"
        "（先现查 execution 的写入点再改这里）"
    )


# 调用点钉在被替掉的那句 assert 的原位置（import 期）。为什么必须在模块层：定义了不调用
# ＝ 把「谁 import 谁当场炸」换成「只有跑到这条测试的人才炸」，而 §181.2 要的是前者。
_status_coverage_guard()


async def _link_results(
    db, links: list[PlanCaseLink], project_id: str
) -> dict[tuple[str, str], tuple[int, int, int, int, int]]:
    """对关联行按 (subject_type, subject_id) 去重后向 run_record 问五件**与顺序无关**的事。

    返回 {(subject_type, subject_id): (终态条数, 失败条数, 非终态条数, 误报条数, 取消条数)}
    ——只回答「有没有过」的量，不回答「最近是哪条」：五列聚合都是条件计数，没有任何 ORDER BY
    （步 3 判断 1 走 (b) 路的全部实现就在这句「没有 ORDER BY」上）。

    一条 GROUP BY (subject_type, subject_id) 的查询拿齐全部关联；project_id 谓词必须
    带上——run_record 与关联行同 project_id 是写入方常识但**不是不变式**（步 2 判断 3
    在级联处写过同一句话），少了它就是把「别项目恰好同 subject_id 的 run」算进本计划的
    通过率。没有 run 的 key 不在结果行里，取用时按 (0,0,0,0,0) 补——「没跑过」是数据形状，
    不是查询异常（D363 后桶是五列，接线形状由 `test_d363_plan_cancelled.py` 的腿 9 钉住）。

    D362：`trigger != "debug"` 也是必须的谓词，不是可选过滤。调试腿（`api_test/services.py`
    的 debug、adb/ui 的 debug_services）落的 `subject_type`/`subject_id` 与真执行**同一对键**，
    少了这条，一次调试点击就让 `terminal > 0` 成立 ⇒ 用例在计划里显示「已执行」，
    而它从未作为计划结论跑过。计划状态只有「结论」一种读法，所以这里不开 `include_debug`
    开关（报告页那个开关是给「我想看过程」的显式动作用的）。误伤面已核：计划自身的 run
    经 `core/service.py` `trigger_from_entry` 只会落 `manual`/`schedule`/`agent`，永不为 debug。
    """
    if not links:
        return {}
    pairs = sorted({(lk.subject_type, lk.subject_id) for lk in links})
    out: dict[tuple[str, str], tuple[int, int, int, int, int]] = {}
    # D275：SQLite 的绑定参数上限是 999（一对占 2 个），一页 50 个计划×多关联很容易超过。
    # 按 300 对分块，语义不变：pairs 已去重，块间无重键，按 key 合并即可。
    for i in range(0, len(pairs), 300):
        chunk = pairs[i:i + 300]
        stmt = (
            select(
                RUN_RECORD.c.subject_type,
                RUN_RECORD.c.subject_id,
                func.count(case((RUN_RECORD.c.status.in_(TERMINAL_STATUSES), 1))),
                func.count(case((RUN_RECORD.c.status.in_(FAILING_STATUSES), 1))),
                func.count(case((RUN_RECORD.c.status.in_(INFLIGHT_STATUSES), 1))),
                func.count(case((RUN_RECORD.c.status == "fake_error", 1))),
                func.count(case((RUN_RECORD.c.status.in_(CANCELLED_STATUSES), 1))),
            )
            .where(
                RUN_RECORD.c.project_id == project_id,
                RUN_RECORD.c.trigger != "debug",
                or_(
                    *[and_(RUN_RECORD.c.subject_type == st, RUN_RECORD.c.subject_id == sid)
                      for st, sid in chunk]
                ),
            )
            .group_by(RUN_RECORD.c.subject_type, RUN_RECORD.c.subject_id)
        )
        for st, sid, t, f, g, fe, cc in (await db.execute(stmt)).all():
            out[(str(st), str(sid))] = (int(t), int(f), int(g), int(fe), int(cc))
    return out


async def _perf_link_results(
    db, links: list[PlanCaseLink], project_id: str
) -> dict[tuple[str, str], tuple[int, int, int, int, int]]:
    """D340：perf_case 关联行按 case_id 向 **perf_run** 问「有没有过 / 有没有失败」。

    为什么单独一只：压测只写 perf_run 表、从不碰 run_record（§173.2 全仓 0 命中 RunRecord）。
    若让 perf_case 也走 _link_results 查 run_record，关联建得起、页签画得出，但永远「没跑过」
    ——假失败比 422 更难查。桶仍与 _link_results 同形（终态/失败/非终态/误报/取消）：perf 是
    同步跑到 duration 截止才落库、落库即终态，非终态恒 0；perf 没有 fake_error / cancelled 两轴，
    那两格也恒 0。喂回时与 run_record 关联行**共用同一个 _link_result**（§173 判据 3 纪律）。
    """
    if not links:
        return {}
    ids = sorted({lk.subject_id for lk in links if lk.subject_type == "perf_case"})
    out: dict[tuple[str, str], tuple[int, int, int, int, int]] = {}
    # 与 _link_results 同一分块纪律（SQLite 绑定参数上限，按 300 分块）。perf_run.case_id
    # 就是关联行的 subject_id（perf_case 的 id），谓词只带 project_id（同 _link_results 的
    # 「跨项目恰好同 id」防御）。
    for i in range(0, len(ids), 300):
        chunk = ids[i:i + 300]
        stmt = (
            select(
                PERF_RUN.c.case_id,
                func.count(case((PERF_RUN.c.status.in_(PERF_TERMINAL_STATUSES), 1))),
                func.count(case((PERF_RUN.c.status.in_(PERF_FAILING_STATUSES), 1))),
            )
            .where(PERF_RUN.c.project_id == project_id, PERF_RUN.c.case_id.in_(chunk))
            .group_by(PERF_RUN.c.case_id)
        )
        for cid, t, f in (await db.execute(stmt)).all():
            out[("perf_case", str(cid))] = (int(t), int(f), 0, 0, 0)
    return out


def _link_result(
    terminal: int, failing: int, inflight: int, fake: int = 0
) -> tuple[bool, bool, str]:
    """(executed, executing, result)。纯函数——单测直接喂计数向量，不经 HTTP 也测口径。

    优先级 failed > fake_error > passed（D325）：一次计划里既有真失败又有已知误报时，
    结论必须是那个真失败——一条误报规则不该把真实故障免成「已知问题」。
    `fake` 默认 0 让旧的三参调用点（含既有单测的逐向量钉）继续成立。
    """
    executed = terminal > 0
    executing = inflight > 0
    if not executed:
        return executed, executing, "none"
    if failing > 0:
        return executed, executing, "failed"
    if fake > 0:
        return executed, executing, "fake_error"
    return executed, executing, "passed"


def _plan_display(archived: bool, total: int, executed: int, passed: int) -> str:
    """展示态现算（§二 1：库里没有这一列，这里就是唯一产出口）。

    归档优先于一切现算值；其余三态只看「已执行/全过」两个量级，**与执行中的那部分无关**
    ——跑着不算跑完（§六 3）。total=0 的计划是 not_started：空计划「全部通过」是空真，
    报 completed 就是说谎（没有一条用例被验证过）。

    步 4 的同一张函数还被 plan_report_create 用来**抄一份定格**进 report.status——
    同一个产出口，现算与快照共用一份判定（两套判定 = 两份会各自漂移的真相）。
    """
    if archived:
        return "archived"
    if executed == 0:
        return "not_started"
    if executed == total and passed == executed:
        return "completed"
    return "in_progress"


def _rates(total: int, passed: int, executed: int) -> tuple[float, float]:
    """两个率的唯一算式（pass_rate, execute_rate）。

    判据 3 的「与步 3 口径逐字相同」在这里的实现 = **同一个函数**，不是两份长得像的代码：
    分母恒为 total（用例总数），未执行/执行中拉低通过率、「跑一半」拉低执行率；
    空计划 0.0 不是 1.0（除法没有「0/0=全过」这种数学捷径，界面上的 0% 才是诚实的）。
    """
    return (passed / total if total else 0.0, executed / total if total else 0.0)


async def _plan_links(db, project_id: str, plan_id: str) -> list[PlanCaseLink]:
    """计划的全部关联行，id 升序（plan_list/plan_link_list 同尺的绝对期望序）。

    步 3 现算与步 4 生成快照**共用这一份谓词与序**：同一个列表 = 同一个分母（判据 3），
    两条路各写一份查询就是给「实时态与报告对不上」留活口。
    """
    return list(
        (
            await db.execute(
                select(PlanCaseLink)
                .where(PlanCaseLink.plan_id == plan_id, PlanCaseLink.project_id == project_id)
                .order_by(PlanCaseLink.id)
            )
        )
        .scalars()
        .all()
    )


def _functional_result(ex: PlanFunctionalExec | None) -> tuple[bool, bool, str]:
    """功能用例当前结论 → 与 _link_result 同形的三问。

    pass → passed；fail/blocked/skip → **failed**（已执行但未通过）。为什么不把 blocked/skip
    单列进 LINK_RESULTS：计划状态/报告的通过率只有 passed/failed 两轴口径（D183 已裁），
    把「阻塞」谎报成「通过」会抬高通过率，谎报成"未执行"会拉低执行率；算作「未通过」
    是唯一不撒谎的一种。列表行仍显示原始 result，界面能区分「阻塞」与「失败」。
    """
    if ex is None:
        return False, False, "none"
    return True, False, ("passed" if ex.result == "pass" else "failed")


async def _aggregate_links(
    db, project_id: str, plan_id: str
) -> list[tuple[PlanCaseLink, tuple[bool, bool, str, int]]]:
    """关联行 + 各自现算结论（三问 + D363 的取消计数，仍与顺序无关）。

    步 3 的 plan_status 与步 4 的 plan_report_create **共用这一个折叠**：实时态与报告
    的每个数字都出自同一个函数（判据 3「口径逐字相同」的实现形态 = 共用代码，
    不是两份长得像的实现）。没有 run 的 key 按 (0,0,0,0,0) 补——「没跑过」是数据形状。
    第 4 元是取消条数，走独立布尔那一格，**不挤进 result 四值词表**（裁定：结论轴不动）。

    D204 起，functional_case 的结论来自人工执行表（plan_functional_exec），
    D340 起，perf_case 的结论来自 perf_run 表（压测不写 run_record），
    其余四类仍 join run_record；三条来源在同一个折叠里汇合，通过率分母不分裂。
    """
    links = await _plan_links(db, project_id, plan_id)
    manual = [lk for lk in links if lk.subject_type == "functional_case"]
    perf = [lk for lk in links if lk.subject_type == "perf_case"]
    buckets = await _link_results(
        db, [lk for lk in links if lk.subject_type not in ("functional_case", "perf_case")],
        project_id
    )
    # D340：perf_case 关联行**不**进 run_record 那只查询（压测从不写 run_record），
    # 单独走 perf_run 反射，再与 run_record 的桶合并——同一个折叠里汇合，通过率分母不分裂。
    buckets.update(await _perf_link_results(db, perf, project_id))
    execs = await _functional_exec_map(db, [lk.id for lk in manual])
    out: list[tuple[PlanCaseLink, tuple[bool, bool, str, int]]] = []
    for lk in links:
        if lk.subject_type == "functional_case":
            out.append((lk, _functional_result(execs.get(lk.id)) + (0,)))
        else:
            # D363：桶是五列，但 _link_result 的签名就是口径本体（四问出三问，向量表在
            # test_d183_plan_status.py 钉着）——取消计数不许进结论判定，原样走第四格。
            b5 = buckets.get((lk.subject_type, lk.subject_id), (0, 0, 0, 0, 0))
            out.append((lk, _link_result(*b5[:4]) + (b5[4],)))
    return out


@service(
    perm="testplan:plan:read",
    effect="read",
    name="plan_status",
    description="计划实时状态现算（未开始/进行中/已完成/归档 + 通过率/执行率；"
    "queued/running 算执行中不算已执行，两个率的分母都是用例总数；不落库）",
    http={"method": "GET", "path": "/plans/{plan_id}/status", "tags": ["testplan"], "status": 200},
)
async def plan_status(payload: schemas.PlanStatusIn, ctx) -> schemas.PlanStatusOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:plan:read")
    assert ctx.db is not None
    p = await _plan(
        ctx.db, payload.project_id, payload.plan_id
    )  # 跨项目与不存在同码同文案（判断 4 复用判断 1 的门）
    agg = await _aggregate_links(ctx.db, p.project_id, p.id)
    items: list[schemas.PlanLinkStatusOut] = []
    passed = failed = fake = cancelled = executed = executing = 0
    for lk, (ex, ing, result, cancel) in agg:
        if result == "passed":
            passed += 1
        elif result == "failed":
            failed += 1
        elif result == "fake_error":
            fake += 1  # D325：只计 executed（已在 executed 里），不补 passed/failed
        executed += int(ex)
        cancelled += int(cancel)
        executing += int(ing)
        items.append(
            schemas.PlanLinkStatusOut(
                link_id=lk.id,
                subject_type=lk.subject_type,
                subject_id=lk.subject_id,
                subject_name=lk.subject_name,
                env_id=lk.env_id,
                executed=ex,
                executing=ing,
                result=result,
            )
        )
    total = len(agg)
    # 分母恒为 total（§六 3）：未执行拉低通过率，「跑一半」拉低执行率。空计划 0.0 不是
    # 1.0——口径在 _rates（步 4 的报告读路径共用那一个函数，两处不可能漂移）。
    pass_rate, execute_rate = _rates(total, passed, executed)
    return schemas.PlanStatusOut(
        plan_id=p.id,
        project_id=p.project_id,
        name=p.name,
        archived=p.archived,
        status=_plan_display(p.archived, total, executed, passed),
        total=total,
        passed=passed,
        failed=failed,
        cancelled=cancelled,
        fake_error=fake,
        executed=executed,
        executing=executing,
        not_executed=total - executed,
        pass_rate=pass_rate,
        execute_rate=execute_rate,
        links=items,
    )


@service(
    perm="testplan:plan:read",
    effect="read",
    name="plan_status_batch",
    description="计划列表的批量状态投影（当前页一次算完：状态/通过率/执行率/各类型用例数；"
    "判据与 /plans/{plan_id}/status 共用 _plan_display/_link_result/_rates，不另立口径；"
    "只回仍存在的计划，total 供调用方对账）",
    http={"method": "POST", "path": "/plan-status-batch", "tags": ["testplan"], "status": 200},
)
async def plan_status_batch(payload: schemas.PlanStatusBatchIn, ctx) -> schemas.PlanStatusBatchOut:
    """D275：列表页一次拿齐当前页的状态/规模，**不逐行打 /status**（50 行就是 50 份明细）。

    与 plan_status 同源的三件套：同一份关联谓词、同一个 _link_result/_functional_result、
    同一个 _rates/_plan_display。差别只有「批量取数 + 不返回 links 明细」。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:plan:read")
    assert ctx.db is not None
    ids = list(dict.fromkeys(payload.plan_ids))
    plans = (
        (await ctx.db.execute(select(PlanRecord).where(
            PlanRecord.project_id == payload.project_id, PlanRecord.id.in_(ids))))
        .scalars().all()
    )
    if not plans:
        return schemas.PlanStatusBatchOut(items=[], total=0)
    # 一次取齐这些计划的全部关联行（id 升序 = 计划详情页的绝对期望序，口径同 _plan_links）。
    links = (
        (await ctx.db.execute(select(PlanCaseLink).where(
            PlanCaseLink.project_id == payload.project_id,
            PlanCaseLink.plan_id.in_([p.id for p in plans]),
        ).order_by(PlanCaseLink.id)))
        .scalars().all()
    )
    by_plan: dict[str, list[PlanCaseLink]] = {}
    for lk in links:
        by_plan.setdefault(lk.plan_id, []).append(lk)
    buckets = await _link_results(
        ctx.db, [lk for lk in links if lk.subject_type not in ("functional_case", "perf_case")],
        payload.project_id)
    # D340：perf_case 走 perf_run 反射，与 run_record 的桶合并（同 _aggregate_links 的纪律）。
    buckets.update(await _perf_link_results(
        ctx.db, [lk for lk in links if lk.subject_type == "perf_case"], payload.project_id))
    execs = await _functional_exec_map(
        ctx.db, [lk.id for lk in links if lk.subject_type == "functional_case"])
    items: list[schemas.PlanStatusSummaryOut] = []
    for p in plans:
        passed = failed = fake = cancelled = executed = executing = 0
        counts = {t: 0 for t in ("functional_case", "api_case", "scenario", "ui_case",
                                   "ui_scenario", "adb_case", "perf_case")}
        rows = by_plan.get(p.id, [])
        for lk in rows:
            if lk.subject_type in counts:
                counts[lk.subject_type] += 1
            if lk.subject_type == "functional_case":
                ex, ing, result, cancel = _functional_result(execs.get(lk.id)) + (0,)
            else:
                # 同 _aggregate_links：五列桶里只有前四列进 _link_result，取消列原样进第四格。
                b5 = buckets.get((lk.subject_type, lk.subject_id), (0, 0, 0, 0, 0))
                ex, ing, result, cancel = _link_result(*b5[:4]) + (b5[4],)
            if result == "passed":
                passed += 1
            elif result == "failed":
                failed += 1
            elif result == "fake_error":
                fake += 1
            executed += int(ex)
            cancelled += int(cancel)
            executing += int(ing)
        total = len(rows)
        pass_rate, execute_rate = _rates(total, passed, executed)
        items.append(schemas.PlanStatusSummaryOut(
            plan_id=p.id,
            archived=p.archived,
            status=_plan_display(p.archived, total, executed, passed),
            total=total,
            passed=passed,
            failed=failed,
            cancelled=cancelled,
            fake_error=fake,
            executed=executed,
            executing=executing,
            not_executed=total - executed,
            pass_rate=pass_rate,
            execute_rate=execute_rate,
            counts=schemas.PlanSubjectCountsOut(**counts),
        ))
    return schemas.PlanStatusBatchOut(items=items, total=len(items))


# ══════════════════ 步 4：plan_report + plan_report_item（生成 = 一次性快照） ══════════════════


def _report_row(r: PlanReport) -> schemas.PlanReportListRowOut:
    """报告头 → 行投影。三个派生数（not_executed/两率）在**存量计数**上现算——
    纯函数不漂移（存两份会各自漂移的真相才是病，见 PlanReport docstring）。"""
    pass_rate, execute_rate = _rates(r.total, r.passed, r.executed)
    return schemas.PlanReportListRowOut(
        id=r.id,
        project_id=r.project_id,
        plan_id=r.plan_id,
        name=r.name,
        status=r.status,
        total=r.total,
        passed=r.passed,
        failed=r.failed,
        cancelled=r.cancelled,
        fake_error=r.fake_error,
        executed=r.executed,
        executing=r.executing,
        not_executed=r.total - r.executed,
        pass_rate=pass_rate,
        execute_rate=execute_rate,
        # Phase 1.2：报告总结（可编辑元数据列，与 name 同族；NULL = 从未写过 ≠ "" 写过清空）。
        # 快照冻结族 = status + 七个计数 + 明细行——summary 不在那一族里（models docstring），
        # 它的读面就是列表行/详情/预览/导出正文四个，各面读同一列，没有第二份真相。
        summary=r.summary,
        # 0135：触发方式/耗时（可空 = 当时没记过，前端画「—」）。
        trigger_mode=r.trigger_mode,
        elapsed_ms=r.elapsed_ms,
        created_by=r.created_by,
        created_at=schemas.iso(r.created_at),
        updated_at=schemas.iso(r.updated_at),
    )


def _item_out(it: PlanReportItem) -> schemas.PlanReportItemOut:
    return schemas.PlanReportItemOut(
        id=it.id,
        report_id=it.report_id,
        link_id=it.link_id,
        subject_type=it.subject_type,
        subject_id=it.subject_id,
        subject_name=it.subject_name,
        env_id=it.env_id,
        executed=it.executed,
        executing=it.executing,
        result=it.result,
        # S-2：这一格必须显式传 —— `_item_out` 用的是关键字构造，漏传不报错、只是出参永远是
        # null，而前端把它读成「这条没投出去」。出参有两条读路（详情全量 + 分页端点）共用本函数，
        # 所以在这里补一次两条一起好（_report_item_stmt 那条「一份语句不分叉」是同一条纪律）。
        dispatch_run_id=it.dispatch_run_id,
        created_at=schemas.iso(it.created_at),
        updated_at=schemas.iso(it.updated_at),
    )


async def _report(db, project_id: str, report_id: str) -> PlanReport:
    """按 (id, project_id) 取报告行；别项目的报告与不存在同码同文案（_plan 同纪律）。"""
    r = (
        await db.execute(
            select(PlanReport).where(PlanReport.id == report_id, PlanReport.project_id == project_id)
        )
    ).scalar_one_or_none()
    if r is None:
        raise ApiError("not_found", "报告不存在", 404, {"report_id": report_id})
    return r


def _report_item_stmt(report_id: str, project_id: str) -> Select:
    """明细查询的**唯一一份**谓词与序（详情内联 _report_items 与步 5 的分页端点共用）。

    明细按 link_id 升序（绝对期望序：同报告内 uq(report_id, link_id) 让它成为全序；
    按 item id 排会把 uuid 的随机序读成「明细顺序」——plan_link_list 的 link id 升序才是
    用户认识的那个序，报告与实时态的 links 对齐同一个序）。

    project_id 谓词与父报告的归属判定同尺：明细行与报告头同 project_id 是写入方的常识
    但**不是不变式**（步 2/3 在级联与 run 聚合处写过同一句话）——少了它，「别项目恰好
    同 report_id 形状的行」就会混进 payload（report_id 是 uuid 撞不上是运气，不是设计）。

    步 5 起这一份语句被两条读路共用（详情全量 + 分页窗口）：**一份语句 = 同一个序**，
    「逐页走出的 items 与详情 payload 的 items 逐字节相等」是用例（test_d183_report_item_page），
    不是约定——两处各写一份 where/order_by 就是「同一条明细在两个端点顺序不同」的产房
    （与 _rates/_aggregate_links 同一纪律：一个函数，不是两份长得像的实现）。
    """
    return (
        select(PlanReportItem)
        .where(PlanReportItem.report_id == report_id, PlanReportItem.project_id == project_id)
        .order_by(PlanReportItem.link_id)
    )


async def _report_items(db, report_id: str, project_id: str) -> list[PlanReportItem]:
    """详情用的全量明细。谓词与序的理由与「不许分叉」的口径都写在 _report_item_stmt。"""
    return list((await db.execute(_report_item_stmt(report_id, project_id))).scalars().all())


@service(
    perm="testplan:report:create",
    effect="write",
    name="plan_report_create",
    description="生成计划报告（一次性快照：抄计划名/展示态/计数/逐关联结论进 report+item，"
    "此后用例怎么改、再执行多少次都不动已生成的报告；"
    "与实时状态同一套口径与同一份取数）",
    http={"method": "POST", "path": "/plans/{plan_id}/reports", "tags": ["testplan"], "status": 201},
)
async def plan_report_create(payload: schemas.PlanReportCreateIn, ctx) -> schemas.PlanReportOut:
    """生成 = 一次性快照。三件事都在这一个函数里（§三 3 的环闭合：写入方 = 生成路径本身）：

    1. **取数与步 3 逐字同源**：_plan_links（同一份谓词+序）→ _link_results/_link_result
       （同一份词表与判定）→ _rates/_plan_display（同一份算式）。报告与实时态若对不上，
       红的是这份共用代码，不是两份长得像的实现。
    2. **大声失败（判据 6，§三 5 的反面）**：整个生成在一个隐式事务里——头行与明细行
       **一次 commit**。任何一步抛错（校验、聚合查询、插入、uq 撞键的 IntegrityError），
       路由投影层统一 rollback（core/service.py:361-367：异常先回滚再落审计 ok=False 再重抛），
       调用方看到 4xx/5xx，库里**零半成品**。没有 try/except 吞、没有「先生成头、明细以后补」
       的两截写——MS 那种「报告生成失败静默只打日志」（取证 §6 第 10 条）是我们点名不抄的。
    3. **归档件照样能生成报告**：归档封的是「继续执行它」（§六 4），不封「给它的历史出凭证」。
       报告是对**过去**的定格，对归档计划生成报告恰恰是归档后的正当动作。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:report:create")
    assert ctx.db is not None
    p = await _plan(ctx.db, payload.project_id, payload.plan_id)
    # _aggregate_links = 步 3 现算用的同一个折叠（同一份谓词/序/词表/判定）：
    # 报告的每个数字都出自实时态用的同一份代码，「口径逐字相同」不靠两处小心对齐。
    agg = await _aggregate_links(ctx.db, p.project_id, p.id)
    passed = failed = fake = cancelled = executed = executing = 0
    rows: list[PlanReportItem] = []
    for lk, (ex, ing, result, cancel) in agg:
        if result == "passed":
            passed += 1
        elif result == "failed":
            failed += 1
        elif result == "fake_error":
            fake += 1
        executed += int(ex)
        cancelled += int(cancel)
        executing += int(ing)
        rows.append(
            PlanReportItem(
                project_id=p.project_id,
                report_id="",  # 下面回填（同对象同事务，不 flush 不半截落库）
                link_id=lk.id,
                subject_type=lk.subject_type,
                subject_id=lk.subject_id,
                subject_name=lk.subject_name,
                env_id=lk.env_id,
                executed=ex,
                executing=ing,
                result=result,
                # dispatch_run_id（0108）这里**不填**，留列默认 NULL —— 事后快照那类报告不是任何
                # 一次投递的容器，它没有「它那一次执行」，填任何值都是编。它答的是「截至生成这一刻
                # 这个 subject 的结论」（把历史全折叠），与容器行答的「我这一次投的是哪条 run」
                # 是两个不同的问题（models.PlanReportItem 逐列口径第 2 条）。
            )
        )
    total = len(agg)
    rep = PlanReport(
        project_id=p.project_id,
        plan_id=p.id,
        name=payload.name or p.name + " 报告",
        status=_plan_display(p.archived, total, executed, passed),
        total=total,
        passed=passed,
        failed=failed,
        cancelled=cancelled,
        fake_error=fake,
        executed=executed,
        executing=executing,
        # 0135：触发方式按当前请求入口抄一次（manual/schedule/agent）。事后快照报告
        # 也可能由定时报告任务生成（schedule → plan_report_create），所以不能写死 manual。
        trigger_mode=trigger_from_entry(ctx.entry),
        created_by=ctx.user_id,
    )
    # report_id 回填走内存对象（默认值在 flush 时才生成，而这里需要**先**知道 id 才能给
    # 明细带上 report_id）：显式 new_id() 与列默认同一个函数，id 语义不变。
    # 整批 add 之后**一次 commit**：头与明细同事务——任何异常都让两截一起回滚（判据 6 的
    # 「零半成品」由事务边界保证，不靠写序的自觉）。
    rep.id = new_id()
    for it in rows:
        it.report_id = rep.id
    ctx.db.add(rep)
    ctx.db.add_all(rows)
    await ctx.db.commit()
    return await _report_out(ctx.db, rep)


async def _report_out(db, r: PlanReport) -> schemas.PlanReportOut:
    """头 + 明细的全量投影（详情形状）。派生数在存量计数上现算（_rates 一个函数）；
    明细按 link_id 升序（_report_items 里有理由）。**这里没有任何 join run_record /
    plan_case_link**——报告读路径零现算是判据 2 的实现半边（变异「读取路径改成现算」
    必须红在快照用例上）。"""
    items = await _report_items(db, r.id, r.project_id)
    pass_rate, execute_rate = _rates(r.total, r.passed, r.executed)
    return schemas.PlanReportOut(
        id=r.id,
        project_id=r.project_id,
        plan_id=r.plan_id,
        name=r.name,
        status=r.status,
        total=r.total,
        passed=r.passed,
        failed=r.failed,
        cancelled=r.cancelled,
        fake_error=r.fake_error,
        executed=r.executed,
        executing=r.executing,
        not_executed=r.total - r.executed,
        pass_rate=pass_rate,
        execute_rate=execute_rate,
        # Phase 1.2：summary 进详情形状（与 _report_row 同一列，读者两处、值一份）。
        # 快照逐字节用例比的是同一份 payload 的两次读（summary 恒定时仍逐字节相等）；
        # 导出的 _report_html 不读这一格之外的东西，正文带不带总结见 plan_report_export。
        summary=r.summary,
        # R-6（Task 4）：报告详情说得出「这次跑在哪个池」——从投递快照 `run_info` 里取名字，
        # **不许** join `resource_pool` 现查（那是把快照读成实时值，违反报告读路径零现算的
        # 判据 2；池改名后旧报告会追名，design §2 反目标）。
        # `run_info` 整列可以是 NULL，而且事后快照那一类报告**必定**是 NULL ——
        # `plan_report_create` 那次 `PlanReport(...)` 不写 run_info（models.py:450-453 的
        # 两类行区分位就是 `run_info IS NOT NULL`）⇒ 这里必须容 NULL，不是防呆，是这条列的语义。
        resource_pool_name=(r.run_info or {}).get("resource_pool_name"),
        created_by=r.created_by,
        created_at=schemas.iso(r.created_at),
        updated_at=schemas.iso(r.updated_at),
        items=[_item_out(it) for it in items],
    )


@service(
    perm="testplan:report:update",
    effect="write",
    name="plan_report_rename",
    description="报告改名（只写 name 一列；计数/明细/生成时状态仍是冻结快照，不动）",
    http={"method": "PATCH", "path": "/plan-reports/{report_id}", "tags": ["testplan"], "status": 200},
)
async def plan_report_rename(payload: schemas.PlanReportRenameIn, ctx) -> schemas.PlanReportListRowOut:
    """D210：MS `/reName` 的同位。**只**改 name。

    为什么可以给一张「快照表」开 update：快照冻结的是**内容**（total/passed/failed/
    status 与逐行明细），标题是元数据——MS 的 reName 也只改标题。把整行当不可变而逼用户
    「删了重生成」才改名，等于用一个更贵、更丢证据的动作换同一结果。
    写入面收窄到 name 一列：不碰计数、不碰 items、不碰 plan_id/status（改名不是重算）。
    `updated_at` 由 TimestampMixin 的 onupdate 写——它从此不再是「没人动过这行」的证人，
    行不可变用例的口径同步收窄为「内容列不可变」（tests/test_d210_report_rename.py 钉住）。

    没有重名预检：plan_report 没有 name 唯一约束（MS 也没有）；同名报告靠 id 区分，
    报告按「计划 + 时间 + 计数」被引用，不像计划那样按名被别处引用。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:report:update")
    assert ctx.db is not None
    r = await _report(ctx.db, payload.project_id, payload.report_id)
    r.name = payload.name
    await ctx.db.commit()
    return _report_row(r)


@service(
    perm="testplan:report:update",
    effect="write",
    name="plan_report_update",
    description="写报告总结（只写 summary 一列；三态：不带 summary_set 不动、"
    "summary_set=true 写入（含空串=写过又清空）、summary_set=true+null 清空回 NULL；"
    "快照冻结族 status+七个计数+明细行一个字不碰）",
    http={"method": "PATCH", "path": "/plan-reports/{report_id}/summary", "tags": ["testplan"],
          "status": 200},
)
async def plan_report_update(
    payload: schemas.PlanReportSummaryUpdateIn, ctx
) -> schemas.PlanReportSummaryOut:
    """Phase 1.2：MS 报告「报告总结」的同位写入面（models docstring 从 0098 起就给它留了名）。

    与改名同族、同纪律：只动一列。快照冻结族（status + 七个计数 + 明细行）不在这条路径上
    ——总结在生成时刻**没有源**，它不是副本，也就无从「漂」（PlanReport docstring 原话）。
    updated_at 由 onupdate 跟跳，行不可变用例的口径从「改名之外」同步收窄为
    「改名与写总结之外」（与 D210 那次收窄同法）。

    三态用 `summary_set` 显式开关（PlanUpdateIn 的 *_set 哨兵先例）：本仓 pydantic 层
    未知/缺失键静默忽略，「没带 summary」与「带了 null」在 body 里不可区分，不立开关
    就没法表达「清空」——NULL（从未填写）与 ""（写过又清空）是两种事实，都得能表达。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:report:update")
    assert ctx.db is not None
    r = await _report(ctx.db, payload.project_id, payload.report_id)
    if payload.summary_set:
        r.summary = payload.summary
    await ctx.db.commit()
    return schemas.PlanReportSummaryOut(
        report_id=r.id,
        plan_id=r.plan_id,
        summary=r.summary,
        updated_at=schemas.iso(r.updated_at),
    )


@service(
    perm="testplan:report:read",
    effect="read",
    name="plan_report_get",
    description="读报告（详情 = 头 + 全量明细；纯读存量副本，**零现算零 join**——"
    "「读取路径改成现算」是本刀变异自证点名要杀的形状。步 5 起本端点形状"
    "**不许改**：快照逐字节用例比的就是这里的 body 逐字节相等，"
    "明细分页走 GET /plan-reports/{report_id}/items，不是给这里塞 current）",
    http={"method": "GET", "path": "/plan-reports/{report_id}", "tags": ["testplan"], "status": 200},
)
async def plan_report_get(payload: schemas.PlanReportGetIn, ctx) -> schemas.PlanReportOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:report:read")
    assert ctx.db is not None
    r = await _report(ctx.db, payload.project_id, payload.report_id)
    return await _report_out(ctx.db, r)


# ── D230：报告导出（自包含 HTML，JSON 载体） ──────────────────────────────────
# 展示词表在这里**只做渲染**（值本身仍是快照原值）：词表外的状态/结论画原码——与
# notify/template.REPORT_STATUS_LABEL 同一条纪律（陌生值不编友好话）。两份词表暂不收成
# 一份：一份渲染 Markdown 通知、一份渲染 HTML 文件，合并要动已交付面（同 iso 的三处裁决）。
_REPORT_STATUS_LABELS = {"not_started": "未开始", "in_progress": "进行中",
                         "completed": "已完成", "archived": "已归档"}
_REPORT_RESULT_LABELS = {"passed": "通过", "failed": "未通过", "none": "未执行",
                        "fake_error": "误报"}


def _pct(v: float) -> str:
    return f"{v * 100:.1f}%"


def _html_filename(name: str, created_at: str | None) -> str:
    """文件名 = 报告名-日期.html；Windows 禁用字符逐个换成 _（不截断名字，交给前端 download）。"""
    base = (name or "计划报告") + "-" + ((created_at or "")[:10] or "report")
    for ch in '\\/:*?"<>|':
        base = base.replace(ch, "_")
    return base.strip() + ".html"


def _report_html(r: schemas.PlanReportOut) -> str:
    """把一份**已冻结的报告快照**渲染成自包含 HTML（内联 CSS、零外链、零取数）。

    三件事一件都不做：不 join run_record/plan_case_link（读路径零现算，同 _report_out 的
    纪律）、不复算率（用 r.pass_rate/r.execute_rate）、不翻译词表外的值（原码上屏）。
    值一律 html.escape：用例名/环境 id 都是用户输入，导出文件会在浏览器里打开。
    """
    esc = escape
    status = _REPORT_STATUS_LABELS.get(r.status, r.status)
    rows: list[str] = []
    # 零误报的历史报告不多画一张空卡（导出是快照的换壳，卡片也该只报存量有的东西）
    fake_card = (f'<div class="card"><b>{r.fake_error}</b><span>误报</span></div>'
                 if r.fake_error else "")
    for idx, it in enumerate(r.items, 1):
        result = _REPORT_RESULT_LABELS.get(it.result, it.result)
        if it.executing:
            result += "（执行中）"
        rows.append(
            '<tr><td class="n">' + str(idx) + "</td>"
            + "<td>" + esc(it.subject_name or "") + "</td>"
            + "<td>" + esc(SUBJECT_LABELS.get(it.subject_type, it.subject_type)) + "</td>"
            + "<td>" + esc(it.env_id or "沿用对象默认") + "</td>"
            + "<td>" + esc(result) + "</td></tr>")
    body_rows = "\n".join(rows) if rows else \
        '<tr><td colspan="5" class="empty">（该报告没有明细行）</td></tr>'
    # Phase 1.2：报告总结进导出正文（models docstring 给 summary 点名的读者之一）。
    # NULL = 从未填写 → 整段不出现（不是空白一段假装"有总结但没写"）；空串 = 写过但清空
    # → 出现且内容为空是事实。转义与其余用户输入同一把尺（导出文件在浏览器里打开）。
    summary_block = (
        '<h2>报告总结</h2><div class="summary">'
        + esc(r.summary).replace("\n", "<br>") + "</div>"
        if r.summary is not None else "")
    # 资源池（M-6）：身份行带上「跑在哪个池」，与计划 ID / 生成时间 / 报告 ID 同一问
    # （「这份报告是谁、什么时候、在哪跑的」）。值就是快照那一格，零现算、不 join 池表。
    # null 时**整段不出现**，仿上面 `fake_card` 的「零存量不画」：导出没有弹层，回答不了
    # 「为什么没记下池」，画成「资源池：—」等于在这里另起一句没人负责的解释 —— 而报告页
    # 「不给区分位就不许挑原因」那条口径（`planReportDetail.tsx` 的 NO_POOL）不许在
    # 导出里被破，所以这里也不许出现「事后」「未派发」「没有资源池」这类因果句。
    pool_bit = (f" ｜ 资源池：{esc(r.resource_pool_name)}" if r.resource_pool_name else "")
    return """<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>计划报告 · {name}</title>
<style>
body{{font-family:-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;margin:32px;color:#1f2329;background:#fff}}
h1{{font-size:20px;margin:0 0 6px}}
.meta{{color:#646a73;font-size:12px;margin-bottom:18px}}
.cards{{display:flex;gap:12px;flex-wrap:wrap;margin-bottom:18px}}
.card{{border:1px solid #dee0e3;border-radius:8px;padding:10px 16px;min-width:96px}}
.card b{{display:block;font-size:20px}}
.card span{{color:#646a73;font-size:12px}}
table{{border-collapse:collapse;width:100%;font-size:13px}}
th,td{{border-bottom:1px solid #dee0e3;padding:8px 10px;text-align:left}}
th{{background:#f5f6f7;font-weight:600}}
td.n{{color:#646a73;width:48px}}
td.empty{{color:#646a73;text-align:center}}
h2{{font-size:15px;margin:20px 0 6px}}
.summary{{border-left:3px solid #dee0e3;padding:2px 0 2px 10px;color:#1f2329;font-size:13px;white-space:normal}}
footer{{margin-top:18px;color:#8f959e;font-size:12px}}
</style></head><body>
<h1>计划报告 · {name}</h1>
<div class="meta">状态：{status} ｜ 计划 ID：{plan_id} ｜ 生成时间：{created_at} ｜ 报告 ID：{id}{pool_bit}</div>
<div class="cards">
<div class="card"><b>{total}</b><span>总数</span></div>
<div class="card"><b>{passed}</b><span>通过</span></div>
<div class="card"><b>{failed}</b><span>未通过</span></div>{fake_card}
<div class="card"><b>{cancelled}</b><span>已取消次数</span></div>
<div class="card"><b>{executing}</b><span>执行中</span></div>
<div class="card"><b>{not_executed}</b><span>未执行</span></div>
<div class="card"><b>{pass_rate}</b><span>通过率</span></div>
<div class="card"><b>{execute_rate}</b><span>执行率</span></div>
</div>
{summary_block}
<table><thead><tr><th>#</th><th>用例名称</th><th>对象类型</th><th>环境</th><th>结论</th></tr></thead>
<tbody>
{rows}
</tbody></table>
<footer>本文件由 TestPilot 计划报告导出生成：内容是生成报告时的快照副本，不是实时数据。</footer>
</body></html>
""".format(name=esc(r.name), status=esc(status), plan_id=esc(r.plan_id),
           created_at=esc(r.created_at or "—"), id=esc(r.id), total=r.total,
           pool_bit=pool_bit,
           summary_block=summary_block,
           passed=r.passed, failed=r.failed, fake_card=fake_card,
           # D363：取消卡恒画（与上一行 fake_card 的「零存量不画」刻意相反）——这一格是这次口径的交付物，
           # 0 本身就是「这批里没人取消」这条信息，藏掉等于让读者以为这一列根本不存在。
           # 数字取自 r.cancelled 快照列，不是 total − executed 差额（差额会把「没跑过」与「取消过」算成一回事）。
           cancelled=r.cancelled,
           executing=r.executing,
           not_executed=r.not_executed, pass_rate=_pct(r.pass_rate),
           execute_rate=_pct(r.execute_rate), rows=body_rows)


@service(
    perm="testplan:report:read",
    effect="read",
    name="plan_report_export",
    description="导出计划报告为自包含 HTML（返回 JSON 载体 {filename,media_type,content}，"
                "由前端落地为文件；内容是生成时的快照副本，零现算零 join——"
                "格式偏差：MS 导出 PDF，本仓无 PDF 依赖，HTML 可离线打开/直接打印为 PDF）",
    http={"method": "GET", "path": "/plan-reports/{report_id}/export", "tags": ["testplan"], "status": 200},
)
async def plan_report_export(payload: schemas.PlanReportGetIn, ctx) -> schemas.PlanReportExportOut:
    """报告导出（D230）：与详情同一份快照投影（`_report_out`），再渲染成 HTML 字符串。

    三处裁决：
    1. **不新建权限位**：纯读，复用 `testplan:report:read`（同 plan_report_item_list）。
    2. **载体 = JSON 文本**（`content`），不是 `FileResponse`：本仓所有端点在 @service
       注册表里（权限矩阵/审计/OpenAPI 一网打尽），绕出去做 raw 路由就漏一张网；
       defect_export 的 CSV 载体先例在，前端 `downloadBlob` 落地为 .html 文件。
    3. **不重算**：率与计数直接抄快照行（`_report_out` 只在存量计数上做除法），明细抄
       明细副本——导出是「把已冻结的东西换个壳」，不是第二条读路径。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:report:read")
    assert ctx.db is not None
    r = await _report(ctx.db, payload.project_id, payload.report_id)
    out = await _report_out(ctx.db, r)
    return schemas.PlanReportExportOut(
        filename=_html_filename(out.name, out.created_at),
        media_type="text/html; charset=utf-8",
        content=_report_html(out),
        item_count=len(out.items),
    )


@service(
    perm="testplan:report:read",
    effect="read",
    name="plan_report_item_list",
    description="报告明细分页（页码制，D47-b 口径与 plan_report_list 同尺：只做页码不挂 "
    "cursor；行 = 明细副本原样，零现算零 join，序 = link_id 升序 = 详情 items 同一个序）",
    http={"method": "GET", "path": "/plan-reports/{report_id}/items", "tags": ["testplan"], "status": 200},
)
async def plan_report_item_list(payload: schemas.PlanReportItemListIn, ctx) -> ServiceResult:
    """步 5 唯一的新端点：明细的**页码窗口**（D183 §五 步 5「报告详情/明细分页」）。

    端点形状的两条裁决（业主复核项）：

    - **既有 GET /plan-reports/{report_id} 的形状一个字不动**（头 + 全量 items）。
      步 4 的中心用例 `test_snapshot_payload_is_byte_identical_after_everything` 断言的
      是两次 HTTP body **逐字节相等**，另有多条用例在 create/get 回执上索引 items[0]/[1]——
      给旧端点塞 current/size 改形状，是拿判据 2 的中心证据换分页便利，方向错了。
      新数据走新路径，旧路径的契约由快照用例继续守着。
    - **不新建权限位**：这是纯读端点，复用 `testplan:report:read`——注册一个没人实现的
      位名正是判据 1 的病用在权限面上（plan_status 复用 plan:read 是同款先例）。

    与 plan_report_list 同尺的三点：Page(items, next_cursor=None, total)、size 由
    paginate_page 夹在 1..200、绝对期望序单键。序的**同源**由 _report_item_stmt 一份
    语句兑现（详情与分页共用），用例钉「逐页走出的 items == 详情 payload 的 items」。
    快照语义在这里同样成立：分页只是窗口，读的还是存量副本，零 join run_record/关联行
    （变异「分页读路径改成现算」必须红在快照用例上——它读详情，序同则窗口同）。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:report:read")
    assert ctx.db is not None
    r = await _report(ctx.db, payload.project_id, payload.report_id)  # 不存在/跨项目与详情同码同文案
    stmt = _report_item_stmt(r.id, r.project_id)
    page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    return Page(items=[_item_out(it) for it in page.items], next_cursor=None, total=page.total)


@service(
    perm="testplan:report:read",
    effect="read",
    name="plan_report_list",
    description="列计划的报告（页码分页；行 = 报告头不带明细——列表不为每行明细付查询）",
    http={"method": "GET", "path": "/plans/{plan_id}/reports", "tags": ["testplan"], "status": 200},
)
async def plan_report_list(payload: schemas.PlanReportListIn, ctx) -> ServiceResult:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:report:read")
    assert ctx.db is not None
    await _plan(ctx.db, payload.project_id, payload.plan_id)  # 与 link_list 同纪律：不存在与「没报告」不同句
    stmt = (
        select(PlanReport)
        .where(PlanReport.plan_id == payload.plan_id, PlanReport.project_id == payload.project_id)
        .order_by(PlanReport.id)  # 绝对期望序 = id 升序（同族同尺，单键）
    )
    page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    return Page(items=[_report_row(r) for r in page.items], next_cursor=None, total=page.total)


def _cross_row(
    r: PlanReport, plan_names: dict[str, str], user_names: dict[str, str]
) -> schemas.PlanReportCrossRowOut:
    """跨计划报告中心行投影：复用 _report_row 的七个计数 + 两率口径（同一份纯函数，
    不漂移），再补两列跨计划视图独有的身份格——所属计划名与创建人姓名。

    计划名与姓名都从**批量解析好的 dict** 取（_cross_list 里一次 IN 查询解析完整页），
    这里零查询。计划被删 → plan_names.get 给 None（报告是快照，孤儿报告仍列得出，
    与「计划没了报告还在」那笔债的还法同尺：级联删计划时报告同事务删，所以孤儿
    只可能是历史遗留，不是常态）。"""
    base = _report_row(r)
    return schemas.PlanReportCrossRowOut(
        id=base.id,
        project_id=base.project_id,
        plan_id=base.plan_id,
        plan_name=plan_names.get(r.plan_id),
        name=base.name,
        status=base.status,
        total=base.total,
        passed=base.passed,
        failed=base.failed,
        cancelled=base.cancelled,
        fake_error=base.fake_error,
        executed=base.executed,
        executing=base.executing,
        not_executed=base.not_executed,
        pass_rate=base.pass_rate,
        execute_rate=base.execute_rate,
        summary=base.summary,
        trigger_mode=base.trigger_mode,
        elapsed_ms=base.elapsed_ms,
        created_by=base.created_by,
        created_by_name=user_names.get(r.created_by) if r.created_by else None,
        created_at=base.created_at,
        updated_at=base.updated_at,
    )


@service(
    perm="testplan:report:read",
    effect="read",
    name="plan_report_cross_list",
    description="跨计划报告中心（GET /plan-reports）：列本项目所有计划的报告，不挂 plan_id。"
    "筛选项 name/test_plan_name/creator 全可空（= 不过滤）；行带所属计划名与创建人姓名"
    "（一次批量解析，零逐行 join）。可见性 = project_id 单谓词，归档计划的报告不藏。",
    http={"method": "GET", "path": "/plan-reports", "tags": ["testplan"], "status": 200},
)
async def plan_report_cross_list(payload: schemas.PlanReportCrossListIn, ctx) -> ServiceResult:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:report:read")
    assert ctx.db is not None
    stmt = select(PlanReport).where(PlanReport.project_id == payload.project_id)
    # 报告名关键词（展示文本，LIKE 模糊；与 plan_link_list 的 keyword 同尺）。
    if payload.name and payload.name.strip():
        stmt = stmt.where(PlanReport.name.like("%" + payload.name.strip() + "%"))
    # 所属计划名关键词：子查询取本项目里名字匹配的计划 id，再 IN（不 join——全仓零外键，
    # join 会让 paginate_page 的 count 带上 join 的重复行风险；子查询 IN 是纯谓词）。
    if payload.test_plan_name and payload.test_plan_name.strip():
        sub = (
            select(PlanRecord.id)
            .where(
                PlanRecord.project_id == payload.project_id,
                PlanRecord.name.like("%" + payload.test_plan_name.strip() + "%"),
            )
        )
        stmt = stmt.where(PlanReport.plan_id.in_(sub))
    # 创建人关键词：解析后的姓名上打（MS creator 筛的是人名不是 id）。先按姓名反查
    # app_user.id 集合，再 IN created_by——姓名解析与 _user_names 同一张表同一把尺。
    if payload.creator and payload.creator.strip():
        creator_ids = (
            await ctx.db.execute(
                select(APP_USER.c.id).where(APP_USER.c.name.like("%" + payload.creator.strip() + "%"))
            )
        ).scalars().all()
        stmt = stmt.where(PlanReport.created_by.in_(creator_ids))
    stmt = stmt.order_by(PlanReport.id)  # 绝对期望序 = id 升序（同 plan_report_list 单键）
    page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    # 计划名 + 创建人姓名各一次批量解析（本页 IN 查询，绝不逐行 join/查询）。
    plan_ids = {r.plan_id for r in page.items}
    plan_rows = (
        await ctx.db.execute(
            select(PlanRecord.id, PlanRecord.name).where(PlanRecord.id.in_(plan_ids))
        )
    ).all() if plan_ids else []
    plan_names = {row.id: row.name for row in plan_rows}
    names = await _user_names(ctx.db, {r.created_by for r in page.items})
    return Page(
        items=[_cross_row(r, plan_names, names) for r in page.items],
        next_cursor=None,
        total=page.total,
    )


@service(
    perm="testplan:report:delete",
    effect="destructive",
    name="plan_report_delete",
    description="删除报告（物理删；同事务级联删该报告的明细行——只按 report_id 删，"
    "别的报告的明细一根毫毛不许动）",
    http={"method": "DELETE", "path": "/plan-reports/{report_id}", "tags": ["testplan"], "status": 200},
)
async def plan_report_delete(payload: schemas.PlanReportDeleteIn, ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:report:delete")
    assert ctx.db is not None
    r = await _report(ctx.db, payload.project_id, payload.report_id)
    # 级联 = 应用层、与删头同事务（步 2 判断 3 同款：全仓零外键，谓词只有 report_id——
    # 「全表删」会让「本报告明细没了」变绿，那是假证据，用例逐行点隔壁报告）。
    await ctx.db.execute(sa_delete(PlanReportItem).where(PlanReportItem.report_id == r.id))
    await ctx.db.delete(r)
    await ctx.db.commit()
    return OkOut(ok=True)


def _components_of(r: PlanReport) -> dict[str, bool]:
    """0135：报告六段分区开关。存量行 components 为 NULL → 回落全开（默认六段）；
    JSON 里只认识的六键进结果，未知键忽略（读侧不因脏键炸）。"""
    raw = r.components if isinstance(r.components, dict) else {}
    return {k: bool(raw.get(k, True)) for k in PLAN_REPORT_COMPONENTS}


@service(
    perm="testplan:report:delete", effect="destructive", name="plan_report_batch_delete",
    description="批量删除计划报告（跨计划中心勾选删除；逐份级联删明细，只按 report_id；"
                "不属于本项目的 id 计入 skipped 如实回），幂等：已不存在的 id 不算失败",
    http={"method": "POST", "path": "/plan-reports/batch-delete", "tags": ["testplan"], "status": 200},
)
async def plan_report_batch_delete(payload: schemas.PlanReportBatchDeleteIn,
                                   ctx) -> schemas.PlanReportBatchDeleteOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:report:delete")
    assert ctx.db is not None
    wanted = list(dict.fromkeys(payload.report_ids))
    rows = (await ctx.db.execute(
        select(PlanReport).where(
            PlanReport.project_id == payload.project_id, PlanReport.id.in_(wanted))
    )).scalars().all()
    if rows:
        ids = [r.id for r in rows]
        await ctx.db.execute(sa_delete(PlanReportItem).where(PlanReportItem.report_id.in_(ids)))
        for r in rows:
            await ctx.db.delete(r)
        await ctx.db.commit()
    return schemas.PlanReportBatchDeleteOut(
        ok=True, deleted=len(rows), skipped=len(wanted) - len(rows))


@service(
    perm="testplan:report:read", effect="read", name="plan_report_components_get",
    description="读取计划报告的六段分区开关（存量行回落全开）",
    http={"method": "GET", "path": "/plan-reports/{report_id}/components", "tags": ["testplan"],
          "status": 200},
)
async def plan_report_components_get(payload: schemas.PlanReportGetIn,
                                     ctx) -> schemas.PlanReportComponentsOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:report:read")
    assert ctx.db is not None
    r = await _report(ctx.db, payload.project_id, payload.report_id)
    return schemas.PlanReportComponentsOut(report_id=r.id, components=_components_of(r))


@service(
    perm="testplan:report:update", effect="write", name="plan_report_components_update",
    description="保存计划报告的六段分区开关（只改 components 元数据，不动快照计数与明细）",
    http={"method": "PATCH", "path": "/plan-reports/{report_id}/components", "tags": ["testplan"],
          "status": 200},
)
async def plan_report_components_update(payload: schemas.PlanReportComponentsUpdateIn,
                                        ctx) -> schemas.PlanReportComponentsOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:report:update")
    assert ctx.db is not None
    unknown = sorted(set(payload.components) - set(PLAN_REPORT_COMPONENTS))
    if unknown:
        raise ApiError("unknown_component", "未知的报告分区：" + ", ".join(unknown), 422,
                       {"unknown": unknown, "known": list(PLAN_REPORT_COMPONENTS)})
    r = await _report(ctx.db, payload.project_id, payload.report_id)
    merged = _components_of(r)
    for k, v in payload.components.items():
        merged[k] = bool(v)
    r.components = merged
    await ctx.db.commit()
    return schemas.PlanReportComponentsOut(report_id=r.id, components=merged)


@service(
    perm="testplan:report:read", effect="read", name="plan_report_sections_get",
    description="报告详情分区数据：六段开关 + 快照明细按 subject_type/result/executing 分组计数"
                "（只读 plan_report_item 快照行，不回查实时 run/资产表）",
    http={"method": "GET", "path": "/plan-reports/{report_id}/sections", "tags": ["testplan"],
          "status": 200},
)
async def plan_report_sections_get(payload: schemas.PlanReportGetIn,
                                   ctx) -> schemas.PlanReportSectionsOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:report:read")
    assert ctx.db is not None
    r = await _report(ctx.db, payload.project_id, payload.report_id)
    rows = (await ctx.db.execute(
        select(
            PlanReportItem.subject_type, PlanReportItem.result,
            PlanReportItem.executing, func.count(),
        ).where(
            PlanReportItem.report_id == r.id,
            PlanReportItem.project_id == payload.project_id,
        ).group_by(PlanReportItem.subject_type, PlanReportItem.result, PlanReportItem.executing)
    )).all()
    return schemas.PlanReportSectionsOut(
        report_id=r.id,
        components=_components_of(r),
        breakdown=[
            schemas.PlanReportBreakdownRow(
                subject_type=str(st), result=str(res), executing=bool(ex), count=int(n))
            for st, res, ex, n in rows
        ],
    )


@service(
    perm="testplan:report:delete",
    effect="destructive",
    name="run_record_delete",
    description="删除一条执行记录（run_record 的一行）。执行中的记录不许删（409）；删完重算受影响容器的收尾，否则容器计数会停在错的旧数上。",
    http={"method": "POST", "path": "/run-records/{run_id}/delete", "tags": ["testplan"], "status_code": 200},
)
async def run_record_delete(payload: schemas.PlanRunDeleteIn, ctx) -> OkOut:
    """D672：删一条执行记录。台账 §4 的三条约束逐条落在这里，不是「顺手写个删除」。

    **为什么单条记录要执行中判据、容器不要**：容器那份（`plan_report_delete`）本轮已复验是
    零执行中判据的，它的语义是「这次投递的容器整个不要了」。单条记录不同——
    `run_record` 是执行事实的账本，一条正在跑的 run 被删掉，worker 跑完回来写结果时
    行已没了，那不是「少一条记录」而是一次真实执行**静默消失且没有任何回执**：
    用户看到的是「我明明跑了，报告里没有」，而系统这边一切正常。所以 409，且
    **不提供「强制删除」按钮**——那等于把静默消失做成产品功能。真要清场该走可逆的
    停用/归档，不是删账本行。

    **为什么删完必须重算**：`_link_results` 的谓词是 project_id + (subject_type,
    subject_id) + trigger != 'debug'，**没有 report_id 过滤**（本轮复验）。所以删一行
    run 不是「这份报告少一条记录」，而是「这些关联行没跑过」——容器计数能从 7 掉到 0。
    `_finalize_report` 幂等，但只在它被再调一次时成立；删完不重算，报告就停在一个错的
    旧数上，而界面上看不出任何异常——这是最危险的一类 bug。

    **为什么不清 `plan_case_link.last_report_id`**：全仓那个键零读侧消费（本轮复验：
    只有 models 声明 + 一处写入，前端零引用）。清空它换不来任何正确性，只会销毁一份
    已经发生过的历史事实。等哪天真有读侧了再按那时的需要定口径——现在清是把选择权
    提前花掉。

    **事务边界在调用方（也就是本函数）**：`_finalize_report` 只 flush 不 commit，它自己
    的 docstring 第 1 条写明「不要顺手在本函数里 commit」。本函数没有那座 savepoint 桥，
    所以要自己 commit，但**必须放在所有重算都 flush 完之后**。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:report:delete")
    assert ctx.db is not None
    db = ctx.db
    # ① 取这条 run。走反射表而不是 import RunRecord：testplan 不许 import execution
    #    （import-linter 契约 1 的 independence 清单），本文件上方那张 RUN_RECORD 反射表
    #    就是为这件事存在的。只 select 下面判据与重算真用得着的五列——多取列会让人以为
    #    本函数在读 run 的业务内容，而它只关心「在不在跑、属于谁」。
    row = (
        await db.execute(
            select(
                RUN_RECORD.c.id,
                RUN_RECORD.c.status,
                RUN_RECORD.c.subject_type,
                RUN_RECORD.c.subject_id,
                RUN_RECORD.c.report_id,
            )
            .where(RUN_RECORD.c.id == payload.run_id)
            .limit(1)
        )
    ).first()
    if row is None:
        # 跨项目与不存在同码同文案：run_id 是 uuid，猜不出别人的，所以不必分两条。
        raise ApiError("not_found", "执行记录不存在或已删除", 404, {"run_id": payload.run_id})
    # ② 执行中不许删（口径 A）。词表与判据都和收尾④那句逐字同源
    #    （INFLIGHT_STATUSES 定义在本文件 :2677，收尾④在 :4191-4199 用同一份），
    #    不另立一套——两套判据迟早分叉，而分叉的表现是「界面说在执行、删除说可以删」。
    if row.status in INFLIGHT_STATUSES:
        raise ApiError(
            "conflict",
            "这条记录正在执行中，不能删除；请等它结束后再删",
            409,
            {"run_id": payload.run_id, "status": str(row.status)},
        )
    # ③ 删行。先记下它原来属于哪个容器——删了之后就问不到了。
    #    report_id 为 NULL 的 run（未纳入执行容器）**没有容器要重算**，这是正常形状不是
    #    异常，与 0092「老行不知道自己是哪一等、不回填」同款纪律。
    report_id = row.report_id
    await db.execute(sa_delete(RUN_RECORD).where(RUN_RECORD.c.id == payload.run_id))
    if report_id:
        rep = await _report(db, payload.project_id, str(report_id))
        # ④ 重算受影响容器的收尾（口径 B）。无条件调一次：_finalize_report 幂等，
        #    它的六个触发点都可能落到同一份报告上，幂等就是为这件事写的。
        #    它只 flush（自己的承诺），commit 留给本函数末尾统一做一次。
        await _finalize_report(db, payload.project_id, str(rep.plan_id), str(rep.id))
    await db.commit()
    return OkOut(ok=True)

# ══════════════════ D207：计划缺陷清单（只读聚合，零落库） ══════════════════


def _plan_bug_out(row, names: dict[str, str]) -> schemas.PlanBugOut:
    raw_tags = row.tags or ""
    return schemas.PlanBugOut(
        id=str(row.id),
        num=int(row.num),
        title=str(row.title),
        status=str(row.status),
        priority=str(row.priority),
        handle_user_id=(str(row.handle_user_id) if row.handle_user_id else None),
        handle_user_name=names.get(str(row.handle_user_id or "")),
        tags=[t for t in (x.strip() for x in raw_tags.split(",")) if t],
        created_at=schemas.iso(row.created_at),
        updated_at=schemas.iso(row.updated_at),
    )


def _plan_bug_stmt(project_id: str, plan_id: str, *cols) -> Select:
    """计划缺陷 join 的**唯一一份**谓词（plan_bug_list 与报告预览的缺陷数共用）。

    口径 = MS `ExtTestCaseMapper.getTestPlanBug`：计划内用例关联的缺陷，distinct。
    链路：`plan_case_link (subject_type, subject_id)` ← `defect_case_link (case_type, case_id)`
    → `defect`。三张表都用本域 ORM / 反射表，**不 import defect 领域模块**（契约 1）。
    回收站里的缺陷不出现（`recycled = 0`）：清单读的是「这个计划暴露了哪些缺陷」，
    已回收的缺陷已经不在缺陷面上，出现在这里会变成一条点进去 404 的死行。

    收成一份语句的理由与 _report_item_stmt 同条纪律：预览格「缺陷 N」与缺陷清单页
    「共 N 条」若各写一份 join，就是同一个数字两份真相（一边改了 recycled 口径另一边忘改）。
    cols 只换投影列（清单要整行、预览只要 id 数个数），FROM/WHERE/distinct 一处写死。
    """
    return (
        select(*(cols or (DEFECT.c.id,)))
        .select_from(
            DEFECT.join(
                DEFECT_CASE_LINK,
                and_(
                    DEFECT_CASE_LINK.c.defect_id == DEFECT.c.id,
                    DEFECT_CASE_LINK.c.project_id == DEFECT.c.project_id,
                ),
            ).join(
                PlanCaseLink,
                and_(
                    PlanCaseLink.subject_id == DEFECT_CASE_LINK.c.case_id,
                    PlanCaseLink.subject_type == DEFECT_CASE_LINK.c.case_type,
                    PlanCaseLink.plan_id == plan_id,
                    PlanCaseLink.project_id == project_id,
                ),
            )
        )
        .where(
            DEFECT.c.project_id == project_id,
            # 反射列无 Boolean 类型 ⇒ 用 `= 0` 显式写（MySQL tinyint / SQLite 皆成立）。
            DEFECT.c.recycled == 0,
        )
        .distinct()
    )


@service(
    perm="testplan:link:read",
    effect="read",
    name="plan_bug_list",
    description="计划缺陷清单（计划内用例关联的缺陷，按缺陷去重；只读、页码分页）",
    http={"method": "GET", "path": "/plans/{plan_id}/bugs", "tags": ["testplan"], "status": 200},
)
async def plan_bug_list(payload: schemas.PlanBugListIn, ctx) -> ServiceResult:
    """口径与 join 谓词都在 _plan_bug_stmt（与报告预览的缺陷数共用，一份真相）。"""
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:link:read")
    assert ctx.db is not None
    await _plan(ctx.db, payload.project_id, payload.plan_id)  # 不存在/跨项目 → 404（与 link_list 同纪律）
    stmt = _plan_bug_stmt(
        payload.project_id, payload.plan_id,
        DEFECT.c.id,
        DEFECT.c.num,
        DEFECT.c.title,
        DEFECT.c.status,
        DEFECT.c.priority,
        DEFECT.c.handle_user_id,
        DEFECT.c.tags,
        DEFECT.c.created_at,
        DEFECT.c.updated_at,
    ).order_by(DEFECT.c.updated_at.desc(), DEFECT.c.id.desc())
    # 确定性排序：updated_at 同秒（DATETIME 精度 0）时以 id 兜底，页码不重不漏。
    if payload.status:
        stmt = stmt.where(DEFECT.c.status == payload.status)
    if payload.priority:
        stmt = stmt.where(DEFECT.c.priority == payload.priority)
    if payload.keyword:
        kw = "%" + payload.keyword.replace("%", "\\%").replace("_", "\\_") + "%"
        stmt = stmt.where(DEFECT.c.title.like(kw))
    page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    rows = list(page.items)
    names: dict[str, str] = {}
    user_ids = {str(r.handle_user_id) for r in rows if r.handle_user_id}
    if user_ids:
        user_rows = (
            await ctx.db.execute(
                select(APP_USER.c.id, APP_USER.c.name).where(APP_USER.c.id.in_(user_ids))
            )
        ).all()
        names = {str(i): str(n) for i, n in user_rows}
    return Page(
        items=[_plan_bug_out(r, names) for r in rows], next_cursor=None, total=page.total
    )


# ── Phase 1.2：报告预览（计划详情内的一屏；快照头 + 实时分型 + 三块诚实占位） ──────────

# 资源池/执行器一格的口径常量。**两个事实分开，别一句话糊成一团**：
# ① 「这一批里每一条对象各自落在哪台执行器上」——本仓执行面（api/ui/adb 的执行进程、
#    perf 的进程内协程）确实没采集到计划读得到的位置，perf 侧先例 =
#    performance/report_services.py 的 `state="not_collected"` 注（R28 裁决）⇒ 这一格报
#    「未采集」是真话，`pool_state` 因此保持 `not_collected`。
# ② 「这个计划跑在哪个资源池上」——**已经采集并且生效**：计划记着一个池（迁移 0109），
#    投递前按它校验、投递那一刻把池名盖进报告快照。所以本格**不许**再说「登记表与本计划
#    的执行无绑定关系」：那句话在 R-6 之前是真的，之后是假的，而它是用户判断「池配置到底
#    生效没有」的唯一依据 —— 说反了就是让一个已经生效的配置看着像没生效。
# note 因此只写 ①，并明确挡掉「= ② 没生效」这个误读。
_PREVIEW_POOL_STATE = "not_collected"
_PREVIEW_POOL_NOTE = (
    "未采集：这一格要回答的是「这批对象各自跑在哪台执行器上」，本仓执行面"
    "（接口/场景/UI/ADB 的执行进程、压测的后端进程内协程）没有把逐条对象的落点"
    "记到计划读得到的位置。计划级的资源池绑定本身是生效的：执行时按计划记着的那个池"
    "校验，并把那一刻的池名盖进报告快照 —— 这里缺的是「精确到每一条对象」那一层，"
    "不是「池配置没起作用」。"
)


@service(
    perm="testplan:report:read",
    effect="read",
    name="plan_report_preview",
    description="计划详情的报告预览屏（最近一份报告头含总结 + 分类型实时统计 + "
    "缺陷/阻塞/跳过 + 在用环境 + 资源池诚实占位；率与恒等式出自 _rates 同一函数）",
    http={"method": "GET", "path": "/plans/{plan_id}/report-preview", "tags": ["testplan"],
          "status": 200},
)
async def plan_report_preview(
    payload: schemas.PlanReportPreviewIn, ctx
) -> schemas.PlanReportPreviewOut:
    """Phase 1.2：MS 报告页同屏信息量的本仓形状。三块数据、两种时间语义，形状上分开：

    1. `report` = **最近一份已生成报告**的头（冻结快照，含 summary）。None = 还没生成过
       报告——是「还没有」，不是 0（验收句「无数据时是『当前筛选下没有 X』，不是 0」的同款
       纪律）。"最近" = created_at 降序、同秒（DATETIME 秒精度分不出先后）以本族规范序 id
       兜底——uuid 主键不编码生成序，光按 id 排会把「后生成的」读成「id 大的」。
    2. 分类型统计/四格/环境 = **实时**现算，走 plan_status 与 plan_report_create 共用的
       同一个 _aggregate_links 折叠——第三处不许另写一份判定（两套判定 = 两份会各自漂移
       的真相，_rates/_plan_display docstring 反复说过的那件事）。分类型行含 adb_case：
       本屏不是 MS 五页签的读面，是事实面，仓里挂着什么就照实分什么。
    3. 缺陷数走 _plan_bug_stmt（与缺陷清单页同一条 join）；blocked/skip 从
       plan_functional_exec 的**原始** result 数（列表显示原始值、率折进 failed 的既有
       口径——_functional_result 的裁定，这里只换一双数数的手，不改折算）。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:report:read")
    assert ctx.db is not None
    p = await _plan(ctx.db, payload.project_id, payload.plan_id)  # 404 门（列表同纪律）
    # 最近一份 = 生成时间降序、同秒以 id（本族规范序）兜底。只取头，明细留给报告详情/分页端点。
    latest = (
        await ctx.db.execute(
            select(PlanReport)
            .where(PlanReport.plan_id == p.id, PlanReport.project_id == p.project_id)
            .order_by(PlanReport.created_at.desc(), PlanReport.id.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    agg = await _aggregate_links(ctx.db, p.project_id, p.id)
    # 分类型桶：六类全画（含 adb_case——预览是事实面，不是 MS 页签面；空的类型照画 0 行，
    # 类型行是「这一类的账」，0 是本类内的合法事实，与「词表外类型 422」不冲突）。
    buckets: dict[str, dict[str, int]] = {
        t: {"total": 0, "passed": 0, "failed": 0, "fake_error": 0,
            "executed": 0, "executing": 0}
        for t in ("functional_case", "api_case", "scenario", "ui_case", "ui_scenario",
                  "adb_case", "perf_case")
    }
    blocked = skipped = 0
    for lk, (ex, ing, result, _cancel) in agg:
        b = buckets.get(lk.subject_type)
        if b is None:  # 防御：词表外的存量脏行不炸预览（plan_status_batch 同款 counts 兜法）
            continue
        b["total"] += 1
        if result == "passed":
            b["passed"] += 1
        elif result == "failed":
            b["failed"] += 1
        elif result == "fake_error":
            b["fake_error"] += 1
        b["executed"] += int(ex)
        b["executing"] += int(ing)
    # 阻塞/跳过：功能用例的原始结论（rate 折算不改变列表可见事实，这一屏显示原始值）。
    manual_ids = [lk.id for lk, _ in agg if lk.subject_type == "functional_case"]
    if manual_ids:
        execs = await _functional_exec_map(ctx.db, manual_ids)
        for ex in execs.values():
            if ex.result == "blocked":
                blocked += 1
            elif ex.result == "skip":
                skipped += 1
    types: list[schemas.PlanPreviewTypeStat] = []
    for t, b in buckets.items():
        # _rates 一个函数、每个类型只算一次：空类型 0.0 不是 1.0（分母 0 的除法没有「全过」捷径）。
        pass_rate, execute_rate = _rates(b["total"], b["passed"], b["executed"])
        types.append(schemas.PlanPreviewTypeStat(
            subject_type=t,
            total=b["total"], passed=b["passed"], failed=b["failed"],
            fake_error=b["fake_error"], executed=b["executed"], executing=b["executing"],
            not_executed=b["total"] - b["executed"],
            pass_rate=pass_rate,
            execute_rate=execute_rate,
        ))
    # 缺陷数 = 与缺陷清单页同一条 join 的 distinct 行数（子查询包一层 count，口径不分叉）。
    bug_count = int((await ctx.db.execute(
        select(func.count()).select_from(_plan_bug_stmt(p.project_id, p.id).subquery())
    )).scalar_one())
    env_ids = sorted({lk.env_id for lk, _ in agg if lk.env_id})
    return schemas.PlanReportPreviewOut(
        plan_id=p.id,
        project_id=p.project_id,
        report=_report_row(latest) if latest is not None else None,
        types=types,
        bug_count=bug_count,
        blocked=blocked,
        skipped=skipped,
        env_ids=env_ids,
        pool_state=_PREVIEW_POOL_STATE,
        pool_note=_PREVIEW_POOL_NOTE,
    )


# ══════════════════════════════ D225：执行计划 ══════════════════════════════

# 四类「跑得起来」的关联对象 → 各自的投递服务名。经 REGISTRY 派发（契约 1：领域模块
# 之间零横向 import），与 api_test 问 scenario_case_refs / defect 问 project_meta 同款。
# api_case 自 D228 起有独立执行服务 api_case_run（trigger 按入口记 manual/schedule，
# 不是 debug——调试入口仍走 api_debug）。functional_case 刻意不在表里（人工执行）。
_PLAN_RUN_SERVICES = {
    "scenario": "scenario_run",
    "ui_case": "ui_case_run",
    "adb_case": "adb_case_run",
    "api_case": "api_case_run",
}

# R-1 T3（裁决 5）：四域 subject_type → 报告行上的那枚「这一路还在跑」标记。
# **只有四路**，不加 perf/functional 两路：`_PLAN_RUN_SERVICES` 就是四家（功能用例人工执行、
# 压测不随计划投），而 `run_record.subject_type` 里也没有第五个会进这四路的值。
# 计划 983 行的「默认六段」说的是 `components`（下面那份区块开关树），别把两个「六/四」混起来。
_PLAN_EXECUTING_FLAGS = {
    "api_case": PlanReport.is_api_executing,
    "scenario": PlanReport.is_scene_executing,
    "ui_case": PlanReport.is_ui_executing,
    "adb_case": PlanReport.is_adb_executing,
}

# 裁决 6：报告区块开关树的默认六段（计划 983 行逐字给的六个键）。本期**没有配置 UI**
# （计划 §10.1 第 3 条裁定不做），所以这一份是常量而不是用户输入；JSON 列可空是 T1 定的
# （已有数据时加 NOT NULL 会让生成路径当场 500），读侧取不到时回落同样这六段。
# 键的顺序 = 报告页从上到下的区块顺序，不是字母序（overview/summary 在最前是给读者的结论位）。
PLAN_REPORT_COMPONENTS: tuple[str, ...] = ("overview", "summary", "functional", "api", "ui", "perf")

# 裁决 §3.1 末：同一份报告里同一对象有多条终态 run 时（重跑腿会带来，见裁决 7），
# `plan_case_link.last_status` 取哪一个原值。下标越小越优先，键集与 TERMINAL_STATUSES 一
# 一对应（少了哪个值就是漏归属，下面收尾处按 TERMINAL_STATUSES 过滤，词表外的值进不来）。
# 方向与 `_link_result` 的 failed > fake_error > passed 一致（「宁可显坏」），只是那一层把
# error/failed 并成一格（它只答「有没有失败」），本列要报 run 的**原值**，所以必须给这两格
# 排出先后：error（执行中断/进程坏了）压过 failed（用例真挂）—— 一次投递里既有中断又有
# 失败时，「这批里最坏的那件事」是中断，它才是该被用户先看到的那句。
LAST_STATUS_PRIORITY: dict[str, int] = {"error": 0, "failed": 1, "fake_error": 2, "passed": 3}
assert set(LAST_STATUS_PRIORITY) == set(TERMINAL_STATUSES), (
    "last_status 的优先级表与终态词表不等值 ⇒ 有个新终态没定先后"
    "（先回上面加桶名，再回这里加一格）")


def _report_components() -> dict[str, bool]:
    """六段全开：没有配置 UI 就没有「关掉某段」这件事，全开是唯一的真值。

    存 `{键: true}` 而不是裸 list：T6 之后这一格会被**用户的开关树**覆盖，那时形状得是
    「每段一个开关」；现在写成 list 就得在换写入方时改列的 JSON 形状（旧行还要迁移）。
    """
    return {k: True for k in PLAN_REPORT_COMPONENTS}


def _run_info_snapshot(resource_pool_id: str | None = None,
                       resource_pool_name: str | None = None,
                       mode: str = "serial",
                       environment_type: str = "JSON",
                       environment_group_id: str | None = None,
                       environment_group_name: str | None = None) -> dict:
    """投递那一刻的运行配置快照（裁决 6 点名的那几格，**实测 8 个键**：`mode` /
    `resource_pool_id` / `resource_pool_name` / `retry_enable` / `retry_num` /
    `on_sample_error` / `env_map` / `report_type`。原注释写「七格」是 R-6 加进
    `resource_pool_name` 之后没跟着改的旧账 —— 键集的唯一尺子是本函数的 return 字面量）。
    每一格的依据写在旁边。

    两个入参来自 `plan_execute` 里 Task 3 `_verify_pool` 的返回值（绑了池 → `(pool_id,
    pool_name)`；没绑 / 校验不过 → None）。这两个参**刻意是值不是引用**：快照要的就是
    「投递那一刻叫什么」——池后来改名/删除不回头动历史报告的说法（design §2 反目标、
    §5.4）。调用方只可能在 `if links:` 建容器那一次传入。
    """
    return {
        # mode：本次投递的执行方式（0126：参与计划的执行配置，默认 serial）。
        "mode": mode,
        # 0126：环境类型/环境组快照（缺省 JSON 且无组，与配置缺行同值）。
        "environment_type": environment_type,
        "environment_group_id": environment_group_id,
        "environment_group_name": environment_group_name,
        # resource_pool_id：投递那一刻计划记着的池。业主 2026-12-16 推翻计划 §10.1 第 2 条
        # 「不做资源池」（原裁定：本格预留、值恒 null），逐字理由见
        # `docs/2026-12-16-r6-execution-config-design.md`；Task 4 起由 `_verify_pool` 的
        # 返回值填。**写 null 而不是省掉这个键**：读侧按固定键取，缺键与「没有池」分不清。
        "resource_pool_id": resource_pool_id,
        # resource_pool_name：投递那一刻池的名字，与 id 同源（明细行 `subject_name`
        # 的同一个先例：快照副本，不追名）。Report 出参从这一格取名字 —— 报告读路径
        # 零现算，为拿名字去 join `resource_pool` 就是把它读成实时值（判据 2）。
        "resource_pool_name": resource_pool_name,
        # retry_enable / retry_num：全仓没有任何重试机制（`grep -rn "retry_num\|retry_enable"
        # app/` 只命中 models.py 里本刀要写的这两行注释 ⇒ 零配置入口、零消费方）。
        # False/0 是「一次都不重试」的诚实事实，不是占位的假数据 —— 真做重试时这一格
        # 的写入方要换成计划级配置，读侧已经按布尔/整数读，不用再改形状。
        "retry_enable": False,
        "retry_num": 0,
        # on_sample_error：词表与默认值都取 performance 域的权威定义点
        # （jmx_schemas.ON_SAMPLE_ERRORS 五值，默认 "continue"）。计划级没有这个配置位，
        # 所以存的是词表默认值；它是「这次投递用了什么」的定格，不是某个压测用例的配置。
        "on_sample_error": "continue",
        # env_map：本期恒 null（计划 §10.1 第 1 条裁定「不做批量环境映射」）。环境覆盖
        # 现在只有关联行自己那一格 `plan_case_link.env_id`，那是逐条事实、不是投递级配置。
        "env_map": None,
        # report_type：报告展示方式。execution 域那份 `report_type(subject_type)` 是**逐执行
        # 对象**派生的中文名（「接口用例报告」/「场景测试报告」…），而一份计划容器里混着
        # 四类对象，没有任何一个 subject_type 能代表整份 ⇒ 不硬造一个。存 None = 「这份
        # 报告不属于任何一种单对象报告类型」，读侧（T4）按 subject_type 逐行报类型。
        "report_type": None,
    }


def _executing_flag_update(report_id: str, subject_type: str, value: bool):
    """把某一路的 is_*_executing 写成 value。只认 `_PLAN_EXECUTING_FLAGS` 的四域。

    走 UPDATE 而不是改 ORM 对象：这四格会被**并发**的投递与终态通知同时改，读改写会互相
    覆盖（A 读到 True→B 写 False→A 把 True 写回去）；一条 `SET 单列 = 值` 只碰自己那一列。

    词表外的 subject_type 直接 KeyError 而不是静默返回 None：调用方只有两处（投递循环按
    `_PLAN_RUN_SERVICES` 的四键、收尾按本表四键），真出现第五域时「静默不点亮标记」正是
    本仓禁的那种「跑起来了但没人说它在跑」；当场炸在加第五域的那天会指出该改哪张表。
    """
    col = _PLAN_EXECUTING_FLAGS[subject_type]
    return sa_update(PlanReport).where(PlanReport.id == report_id).values({col: value})


async def _finalize_report(db, project_id: str, plan_id: str, report_id: str) -> None:
    """执行容器的收尾（R-1 T3 / 裁决 11 的六件事）。普通 async 函数，测试可直接调。

    **幂等**：被调两次结果一致。它有三个触发点 —— 最后一条 run 落终态时的通知、
    `plan_execute` 的同步腿（含「全部跳过」那趟）、以后 T8 的超时收敛 —— 三者都可能
    先后落到同一份报告上，不幂等就是「谁最后跑谁说了算」。幂等的实现方式 = 六件事全部
    是**重算后覆盖**（`SET = 现算值`），没有任何一处是 `+=` 或「只写一次」。

    三条刻意不做的事：

    1. **不 commit、不 rollback。** 调用方拥有事务，而两条来路的调用方**不是同一层**：
       `plan_execute` 末尾自己 commit（它要按投递逐条提交，见该函数末尾的逐条提交段）；
       `plan_run_terminal` 这条路经 `app/shared/plan_terminal.py`，**那座桥用 savepoint 包住
       本函数的写、RELEASE 之后再 commit**（本函数只 flush 的语义不变）。这里 commit 会把
       调用方还没投影完的别的写入一起提交掉；rollback 更糟 —— 会把人家待提交的写吞掉。
       **尤其不要「顺手在本函数里 commit 一下」**：桥的 savepoint 只能回滚到它自己那次
       RELEASE 之前，本函数内部一旦 commit 过，半份聚合就成了 savepoint 也撤不回的事实，
       而那次异常仍会被桥吞成一行日志 —— 一份算错却标着「已跑完」的报告。
    2. **不碰 `name` / `created_by` / `run_info` / `components`。** 前三格是历史事实
       （谁在什么时候用什么配置投的），`components` 是区块树。收尾只许改「按事实现算」
       的那些格。
    3. **不做权限判定。** 权限在入口（`plan_report_*` 各自的 `ctx.require`）；收尾被
       worker/桥调用时没有「人」，在这里鉴权会把系统触发的收敛全挡掉。

    口径全部复用现算那一份：`_aggregate_links`（与 plan_status / plan_report_create 逐字
    同源）+ `_plan_display`（四态展示态唯一产出口），于是「报告统计」与「计划实时状态」
    对不上时红的是这份共用代码，不是两份长得像的实现。
    """
    rep = await db.get(PlanReport, report_id)
    if rep is None or rep.plan_id != plan_id or rep.project_id != project_id:
        # 报告行没了（被 plan_report_delete 删了）、或指针/归属与来路不符：无事可做。
        # 三种不符都是终态通知的正常分支，不是错误 —— 删报告与跑完最后一条 run 之间没有
        # 先后保证；project_id 不符只可能是数据脏（run 行与报告行不同项目），这里静默不刷
        # 比拿一个错项目的聚合去覆盖那份报告的计数诚实。
        # **必须先于 _plan**：计划被删时 plan_delete 按 plan_id 级联删掉了报告，所以
        # 「计划没了」这件事在这一步就以 `rep is None` 返回了；把 _plan 放在后面，
        # 那种情况下它会抛 404，被桥吞成一条 exception 级日志 —— 一个正常竞态
        # 伪装成一次故障，正是「warning 日志淹掉真问题」那条要避免的事。
        return
    p = await _plan(db, project_id, plan_id)
    agg = await _aggregate_links(db, project_id, plan_id)

    # ── ① + ③：七个计数 + status 现算覆盖
    passed = failed = fake = cancelled = executed = executing = 0
    for _lk, (ex, ing, result, cancel) in agg:
        if result == "passed":
            passed += 1
        elif result == "failed":
            failed += 1
        elif result == "fake_error":
            fake += 1
        executed += int(ex)
        cancelled += int(cancel)
        executing += int(ing)
    total = len(agg)
    # 0135：执行容器耗时 = 本报告名下 run 的真实起止窗口（只读实有 started_at/finished_at 的行；
    # 没有任何带时刻的 run → 保持 NULL，不写 0 冒充「跑了 0 毫秒」）。幂等：每次收尾重算覆盖。
    span = (await db.execute(
        select(func.min(RUN_RECORD_TIMED.c.started_at), func.max(RUN_RECORD_TIMED.c.finished_at)).where(
            RUN_RECORD_TIMED.c.project_id == project_id,
            RUN_RECORD_TIMED.c.report_id == report_id,
            RUN_RECORD_TIMED.c.started_at.is_not(None),
            RUN_RECORD_TIMED.c.finished_at.is_not(None),
        )
    )).first()
    elapsed_ms: int | None = None
    if span is not None and span[0] is not None and span[1] is not None:
        delta = span[1] - span[0]
        elapsed_ms = max(0, int(delta.total_seconds() * 1000))
    final_values: dict[str, Any] = dict(
        total=total, passed=passed, failed=failed, cancelled=cancelled,
        fake_error=fake, executed=executed, executing=executing,
        # 裁决 11③：status 跟着一起刷，并且**只能**由 _plan_display 产出。
        # 这条 UPDATE 因此是 plan_report.status 的第二个写入方 —— 与 plan_report_create
        # 那份「生成后逐字节冻结」的口径怎么共存，写在 models.PlanReport 的 status 列旁：
        # 冻结的是「事后快照」那类行，本函数只刷「执行容器」那类行（谁建的行决定，
        # 不由列值判断），而那类行的这一格本来就是活的。
        status=_plan_display(p.archived, total, executed, passed),
    )
    if elapsed_ms is not None:
        final_values["elapsed_ms"] = elapsed_ms
    await db.execute(
        sa_update(PlanReport)
        .where(PlanReport.id == report_id)
        .values(**final_values)
    )

    # ── ②：明细按 uq(report_id, link_id) upsert
    # S-2（D683 / 0108）先把手上这份容器的「link → 那次执行」读出来：队列行是这份报告
    # 投递那一刻留下的账，`link_id` + `run_id` 两格合起来就是「这条关联投出去的那条 run」，
    # 一条 link 一组里只有一行（容器行每次投递新建、`queue_row_ids` 按 lk.id 一号一行）。
    # 为什么不在这里按 `run_record WHERE report_id=R AND subject_id=S` 反查：`plan.repeat_case`
    # 开着时同一 subject 能在一计划里挂两次（D292），那样两行都满足条件、选不出是哪条 ——
    # 而队列行按 link 记账，天然精确。逐字依据见 0108 的 docstring §3。
    # 事后快照那类报告（plan_report_create 建的）一条队列行都没有 ⇒ 这张表空 ⇒ 明细的
    # dispatch_run_id 永远留 NULL，那是它的真话（它不是任何一次投递的容器）。
    run_by_link = {
        str(row.link_id): str(row.run_id)
        for row in (
            await db.execute(
                select(PlanExecutionQueue.link_id, PlanExecutionQueue.run_id).where(
                    PlanExecutionQueue.report_id == report_id,
                    PlanExecutionQueue.link_id.is_not(None),
                    PlanExecutionQueue.run_id.is_not(None),
                )
            )
        ).all()
    }
    existing = {it.link_id: it for it in await _report_items(db, report_id, project_id)}
    new_items: list[PlanReportItem] = []
    for lk, (ex, ing, result, _cancel) in agg:
        it = existing.get(lk.id)
        if it is None:
            it = PlanReportItem(
                id=new_id(),
                project_id=project_id,
                report_id=report_id,
                link_id=lk.id,
                # subject_* / env_id 从关联行抄（与 plan_report_create 同一份源）：这几格是
                # 「当时那条关联长什么样」的定格，之后改名/改绑环境都不动这里。
                subject_type=lk.subject_type,
                subject_id=lk.subject_id,
                subject_name=lk.subject_name,
                env_id=lk.env_id,
                executed=ex,
                executing=ing,
                result=result,
                dispatch_run_id=run_by_link.get(lk.id),
            )
            new_items.append(it)
        else:
            # 存量行只刷结论三格。subject_name/env_id 这里**跟着关联行走**：容器行不是
            # 「生成那一刻」的快照（那是事后快照行的口径），它答的是「这批投的现在什么结论」，
            # 而关联行改了名却还挂着同一条 link，明细里挂着旧名就是两个名字指同一个对象。
            it.executed = ex
            it.executing = ing
            it.result = result
            it.subject_name = lk.subject_name
            it.env_id = lk.env_id
            # dispatch_run_id 只在**取到值时**写，取不到就不碰这一格（不是「写 None 清掉」）：
            # 没投出去的关联（功能人工执行 / 压测 / handler 抛错那几条）本来就该是 NULL，
            # 而清空一个已有的指针会把「它那一次执行是哪条」这句已经记下的真话擦成谎。
            rid = run_by_link.get(lk.id)
            if rid is not None:
                it.dispatch_run_id = rid
    db.add_all(new_items)

    # ── ④：四路 is_*_executing 由 run 行现算（不靠投递时的赋值「记得清回去」）
    inflight = {(str(st)): 0 for st in _PLAN_EXECUTING_FLAGS}
    stmt = (
        select(RUN_RECORD.c.subject_type, func.count())
        .where(
            # project_id 谓词必须带：report_id 是 uuid，跨项目撞上是运气；本仓每处跨域聚合
            # 都带这一条（_link_results 同口径），不是多余。
            RUN_RECORD.c.project_id == project_id,
            RUN_RECORD.c.report_id == report_id,
            RUN_RECORD.c.status.in_(INFLIGHT_STATUSES),
        )
        .group_by(RUN_RECORD.c.subject_type)
    )
    for st, n in (await db.execute(stmt)).all():
        if st in inflight:
            inflight[str(st)] = int(n)
    for st, col in _PLAN_EXECUTING_FLAGS.items():
        await db.execute(
            sa_update(PlanReport).where(PlanReport.id == report_id).values({col: inflight[st] > 0})
        )

    # ── ⑤：本份报告下再没有 queued/running 的 run ⇒ 队列残留行归 done
    # 用「还有没有未完成的 run」当判据，而不是「我这次收尾了」：投递了 3 条时，前两条先跑完
    # 的那两次收尾都不许把整批标 done（第三条还在跑）。全部跳过的趟没有 run 行 ⇒ 这里读到 0
    # ⇒ 队列里那些 queued/running 一起落 done，正好接住裁决 3.1 那句「跳过的条目不能留在
    # running，要在本轮收尾里落掉」。
    still_running = int(
        (
            await db.execute(
                select(func.count())
                .select_from(RUN_RECORD)
                .where(
                    RUN_RECORD.c.project_id == project_id,
                    RUN_RECORD.c.report_id == report_id,
                    RUN_RECORD.c.status.in_(INFLIGHT_STATUSES),
                )
            )
        ).scalar_one()
    )
    if still_running == 0:
        await db.execute(
            sa_update(PlanExecutionQueue)
            .where(PlanExecutionQueue.report_id == report_id,
                   PlanExecutionQueue.status != "done")
            .values(status="done")
        )

    # ── ⑥：回写关联行的 last_report_id / last_status
    # 词表（裁决 §3.1 末）：**存 run_record.status 的终态原值**（passed/failed/error/
    # fake_error），不折进 LINK_RESULTS 四值。折了就把「执行中断 error」说成「跑失败 failed」，
    # 而这两件事在计划列表上是不同的话（一个是环境/进程坏了，一个是用例真挂了）。
    # 只覆盖**本次这份报告里有终态 run** 的关联：没有 run 的关联，它的 last_* 属于更早的
    # 某一次投递，把它刷成 None 是抹掉事实。
    # 一条关联在同一份报告里有多条终态 run 时（重跑腿会带来，见裁决 7）取哪个原值：按
    # 「宁可显坏」的保守方向定优先级 error > failed > fake_error > passed —— 与
    # `_link_result` 的 failed > fake_error > passed 同方向，只是那一层把 error/failed 并成
    # 一格（它只需答「有没有失败」），本列要报原值，所以必须给这两格排出先后。
    terminal_rows = (
        await db.execute(
            select(RUN_RECORD.c.subject_type, RUN_RECORD.c.subject_id, RUN_RECORD.c.status)
            .where(
                RUN_RECORD.c.project_id == project_id,
                RUN_RECORD.c.report_id == report_id,
                RUN_RECORD.c.status.in_(TERMINAL_STATUSES),
            )
        )
    ).all()
    # 同一对象在同一份报告里有多条终态 run 时取哪个原值：先后定在模块常量
    # LAST_STATUS_PRIORITY（理由写在那张表旁边）。
    by_subject: dict[tuple[str, str], str] = {}
    for st, sid, stt in terminal_rows:
        key = (str(st), str(sid))
        cur = by_subject.get(key)
        if cur is None or LAST_STATUS_PRIORITY[str(stt)] < LAST_STATUS_PRIORITY[cur]:
            by_subject[key] = str(stt)
    # 按状态分桶后**每个状态一条 UPDATE**（≤4 条语句），而不是逐关联一条：一个挂 500 条
    # 关联的计划，逐行 UPDATE 会让每次收尾（三个触发点 × 每条 run）都跑 500 条语句。
    by_status: dict[str, list[str]] = {}
    for lk, _tuple in agg:
        st = by_subject.get((lk.subject_type, lk.subject_id))
        if st is not None:
            by_status.setdefault(st, []).append(lk.id)
    for st, link_ids in by_status.items():
        # 走 UPDATE 而非改 ORM 对象：agg 里的 lk 可能同时被另一条并发收尾持有，
        # 且这里只碰两列，按 id 列表的 UPDATE 写面最小（issues_count 不在本刀，T4 的读侧）。
        await db.execute(
            sa_update(PlanCaseLink)
            .where(PlanCaseLink.id.in_(link_ids))
            .values(last_report_id=report_id, last_status=st)
        )

    # 明细的新行/改行都停在会话里，必须 flush 出去（`autoflush=False`，见 core/db.py 的
    # sessionmaker）—— 否则上面那几条 sa_update 与本函数的读都会看到一份没有明细的报表。
    # **只 flush 不 commit**：事务归调用方（本函数 docstring 的第 1 条刻意不做的事）——
    # 具体是 `plan_execute` 末尾那句，或 `app/shared/plan_terminal.py` 那座桥在 handler
    # 返回之后那句。少了后者，这条来路的收尾写会随 GET 请求结束一起丢掉。
    await db.flush()


@service(
    perm="testplan:plan:update",
    effect="write",
    name="plan_run_terminal",
    description="run 落终态后回收它所属的执行容器（重算七个计数/明细/四路执行标记/队列残留/"
                "关联行 last_*；非计划 run 与未完成批次如实返回 handled/finished=False，"
                "不落路由、不进 Agent 工具箱）",
    http=None,
    tool=False,
)
async def plan_run_terminal(payload: schemas.PlanRunTerminalIn, ctx) -> schemas.PlanRunTerminalOut:
    """终态通知的接收端（R-1 T3 / 裁决 4·8·9）。`http=None` → 不开路由，`tool=False` → 不进
    Agent 工具箱，形状照 `api_test/case_services.py` 的 `api_case_resolve`：它只是内部调用点。

    **不做 `ensure_project_access` / `ctx.require`**（裁决 8）。调它的是执行侧的旁路
    （ui/adb/scenario 的 `_publish` 漏斗、api 的 `_run_case_once`、execution 的死进程收敛），
    那些上下文里**没有人**：`ctx_from_actor` 重建的 ctx 带的是投递那一刻的身份快照，
    拿它鉴权会让「谁投的就只有谁能收尾」，而 worker 身份快照里没有计划更新位时，
    报告就永远停在执行中 —— 一个权限问题伪装成进度 bug，比反过来难查得多。
    入参也只有 `run_id`（裁决 8）：project_id 从 run 行现读，加进 payload 只是把
    「谁在调」伪装成「谁有权」。

    `perm` 填 `testplan:plan:update` 是**形状要求的占位**，不是权限判定：`@service` 在导入期
    硬校验 perm 必须含冒号（`core/service.py`），而本服务 `http=None` + `tool=False` ⇒
    这个值永远不会被 `ctx.require` 读到。为什么复用既有位而不新造一个（例如
    `testplan:plan:report`）：新增权限位要同时进权限字典、角色矩阵与前端词表，三处漏一处
    就是「有个谁都没有的位」（判据 1 那一类病），而本刀没有任何入口需要它。

    「什么都没做」有三种真相，返回值把它们分开（`PlanRunTerminalOut` 的 docstring）：
    与报告无关 / 批次还没跑完 / 收尾完成。不返回 bool 一个格子是因为那三件事在诊断时
    必须分得开（「报告怎么不动了」的第一问就是问是哪一种）。
    """
    assert ctx.db is not None
    row = (
        await ctx.db.execute(
            select(RUN_RECORD.c.project_id, RUN_RECORD.c.report_id, RUN_RECORD.c.status)
            .where(RUN_RECORD.c.id == payload.run_id)
        )
    ).first()
    if row is None:
        # run 行不存在：执行侧调错了 id，或 run 被删了。这不是「失败」——run 都不在了，
        # 没有任何报告需要收尾，返回 handled=False 让调用方的 warning（若有）说真话。
        return schemas.PlanRunTerminalOut(handled=False, finished=False, report_id=None)
    project_id, report_id, status = (None if v is None else str(v) for v in row)
    if not project_id or not report_id:
        # 非计划入口（直跑/调试/单步重跑）的 run：report_id NULL 是列语义本身。
        # 这一条是**绝大多数** run 的形状，所以它必须在做任何写之前返回 —— 否则每次直跑
        # 都会去刷一遍某个计划的聚合。
        # project_id 为空走同一条返回：列是 NOT NULL，理论上进不来，但拿空串去查计划会
        # 得到一句「计划不存在」的 404 —— 那不是这条分支该说的话。
        return schemas.PlanRunTerminalOut(handled=False, finished=False, report_id=None)
    if status not in TERMINAL_STATUSES:
        # 没落终态就被通知（调用点写错位置）。如实返回「没收尾」，不在这里替调用方圆场。
        return schemas.PlanRunTerminalOut(handled=True, finished=False, report_id=report_id)

    plan_id = (
        await ctx.db.execute(
            select(PlanReport.plan_id).where(PlanReport.id == report_id)
        )
    ).scalar_one_or_none()
    if plan_id is None:
        # 报告被删了（plan_report_delete 与跑完最后一条 run 之间没有先后保证）。
        return schemas.PlanRunTerminalOut(handled=False, finished=False, report_id=report_id)
    await _finalize_report(ctx.db, project_id, plan_id, report_id)
    # 还剩没跑完的？（收尾已经做完，这一格只回答「这份容器是否已收口」）
    left = int(
        (
            await ctx.db.execute(
                select(func.count())
                .select_from(RUN_RECORD)
                .where(
                    RUN_RECORD.c.project_id == project_id,
                    RUN_RECORD.c.report_id == report_id,
                    RUN_RECORD.c.status.in_(INFLIGHT_STATUSES),
                )
            )
        ).scalar_one()
    )
    return schemas.PlanRunTerminalOut(handled=True, finished=left == 0, report_id=report_id)


@service(
    perm="testplan:plan:execute",
    effect="write",
    name="plan_execute",
    description="执行计划：对计划内全部可运行关联对象（场景/UI 用例/ADB 用例/接口用例）"
                "各投一次 worker（trigger=manual），逐条回报 run_id 或跳过原因；归档计划 409；"
                "功能用例（人工执行）如实跳过，不静默吞",
    http={"method": "POST", "path": "/plans/{plan_id}/execute", "tags": ["testplan"]},
)
async def plan_execute(payload: schemas.PlanExecuteIn, ctx) -> schemas.PlanExecuteOut:
    """把计划里跑得起来的关联对象各投一次 worker，逐条回报结果。

    四条判断：

    **1. 投递走各自领域的既有执行服务，不在这里重写一遍引擎。** `scenario_run` /
    `ui_case_run` / `adb_case_run` / `api_case_run` 是四条唯一入口：它们各自做可见性、回收站、环境回落、
    broker 探活与 503 无孤儿回滚，还各自按本域权限位（`scenario:scenario:run` /
    `ui:case:run` / `adb:case:run` / `api:case:run`）再鉴一次。从计划里调用**不放大权限**：只有计划执行位
    而没有某域运行位的账号，那一条会记成跳过原因（域服务的 403 文案），其余照跑——
    整体 abort 会把「我压根没有场景执行权」演成「计划执行坏了」。

    **2. 逐条失败不许拖垮整批，但失败必须可见。** 每条独立 try；`ApiError` 的 message
    原样进 reason（回收站/不存在/broker 不可达都是人话），不是吞掉也不是 500。
    判据 6「大声失败」在这里的形态 = 每个没跑的对象都带一句得上屏的理由。

    **3. 只有 functional_case 如实跳过。** 功能用例是人工执行（D204 的结论表），给它们
    编一个「已投递」才是谎——跳过并写明原因，用户知道去关联行点「记录结论」。
    接口用例自 D228 起有独立执行服务 `api_case_run`，与调试共用 `_execute_case`，
    按本入口落 run（trigger=manual/schedule），已进入 `_PLAN_RUN_SERVICES`。

    **4. 归档计划 409，不执行。** 归档是终态（§六 4），封的就是「继续执行它」；
    报告生成例外（对过去的定格），执行不例外。

    **5.（R-1 T3）一次投递 = 一份执行容器，容器在投递之前落库。** 计划 §R-1 把报告定义成
    「执行容器」：用户点下去的那一刻就要有一个 id 可以跳过去看进度，而不是等 worker 跑完
    再补一张凭证。所以本函数分成三段——

    - **投递前**：建 `plan_report` 头 + 刷 `plan_record` 的两列 + 给每条可运行关联落一行
      `plan_execution_queue`（状态 `queued`），**一次 commit**。这一提交是 `ctx.report_id`
      能被下游 handler 写进 run 行的前提：四家执行服务都在**自己的事务**里 commit（下面
      那条 `await ctx.db.commit()` 早就只是形式），report 行不先提交，run 行的 `report_id`
      就指向一个还没存在的 id。这张队列行**不是**「run 出生前的临时占位」——run 在投递那一刻
      就有行了（`orchestration.enqueue` 是 new_run→commit→send_task，状态 queued），队列行装的是
      run 行没有的投递级事实与**根本没变成 run** 的那几条（功能/压测跳过、handler 抛错），
      真理由逐字写在 `models.PlanExecutionQueue` 的类 docstring（裁决 §3.3）。
    - **逐条**：投一条、把队列行翻成 `running`、把容器对应的 `is_*_executing` 点亮。翻转
      用的是 `WHERE id=... AND status='queued'` 的 UPDATE，**rowcount==1 才算这条真投出去
      了** —— 用返回值而不是用「我打算投它」当证据，全部跳过时才会留下一堆 `running` 的谎。
    - **收尾**：无条件调一次 `_finalize_report`（幂等）。全部跳过时它就是那条把队列行归
      `done`、把标记清零的路；真投出去时它多半只是把 `executing` 那一格重算了一遍，
      代价是一次聚合查询，换来的是「派发侧没有任何遗留态」这条不变式。

    零关联的计划**不建报告**（裁决 12）：没有一条待执行行的容器是一份永远为空的账，
    而 `plan_report` 列表里凭空多一行「报告」是给用户看的谎。只有功能/性能关联的计划
    照样建 —— 那些关联是真结论（人工执行 / perf_run），容器有内容可装。
    """
    from app.core.registry import REGISTRY

    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:plan:execute")
    assert ctx.db is not None
    p = await _plan(ctx.db, payload.project_id, payload.plan_id)
    if p.archived:
        raise ApiError("conflict", "计划已归档：归档是终态，不再参与执行", 409,
                       {"plan_id": p.id})
    # R-6（0109）：投递前校验计划记住的资源池 + 执行人要有池读权。落在这里（归档门之后、
    # 建报告/投递之前）而非 `if links:` 里面，原因是 spec §5.3 的三件事（见 `_verify_pool`
    # 的 docstring）：一条不投、一份报告不生、`execution_times` 不加；且**零关联计划**配了
    # 坏池照样 400（把它挪进 `if links:` 会让腿 I 红），归档永远优先于池（挪到归档门前会
    # 让腿 J 红）。**有池才要求 `resource:pool:read`**：没池的计划一切照旧，一个看不见池的
    # 人照样能执行一个根本没绑池的计划；有池（含绑了但行已删/停用的）就得先过这道权限门。
    if p.resource_pool_id is not None:
        ctx.require("resource:pool:read")
        # Task 4 把返回值接进 `run_info` 快照（pool_id + pool_name）——投递那一刻「跑在哪个池」
        # 的说法就此落进报告。没绑池的投递走上面 else 侧，snapshot 两参恒 None。
        pool = await _verify_pool(ctx.db, p.project_id, p)
    else:
        pool = None

    links = await _plan_links(ctx.db, p.project_id, p.id)
    # 0126：执行配置（缺行 = 默认 serial / JSON / 无环境组）。
    plan_cfg = _cfg_dict((await _exec_cfg_map(ctx.db, [p.id])).get(p.id))
    exec_mode = plan_cfg["execution_mode"]
    group_env_id = (
        await _env_group_env_id(ctx.db, p.project_id, plan_cfg["environment_group_id"])
        if plan_cfg["environment_type"] == "GROUP"
        else None
    )
    # 「这一条投不投得出去」在这份代码里只由 `_PLAN_RUN_SERVICES` 一次判定（下面的派发循环
    # 查这张表，查不到就走跳过分支）。这里**不**预先滤出一份 targets：队列行的范围要覆盖
    # 全部关联（见下面 queue_row_ids 那段），而「投了几条」是从 items 里有没有 run_id 数出来
    # 的 —— 两处各滤一遍就会分叉（滤的条件明明同一份，读的人却要比较两份谓词才敢信）。

    # ── 段 1：投递前把容器与排队事实落库（裁决 3.1：报告 + 计划两列 + N 行队列 = 一次 commit）
    report_id: str | None = None
    # 两份内存索引，都只在本次请求内活一次，都不落库（落库就是第二份需要同步的真相）：
    # - `queue_row_ids`：关联行 id → 那一行队列行的主键。`num` **刻意不是**全局唯一（每次
    #   投递都从 1 起，见 models.PlanExecutionQueue.num 的列旁依据），所以派发循环不能拿号
    #   找行 —— 拿一个不唯一的值当查找键，会把上一次投递留在 `queued` 的行一起翻掉。
    # - **每条关联一行、号从 1 连续**（按 links = `_plan_links()` 的 ORDER BY PlanCaseLink.id
    #   取号）。给投不出去的那几条建行不是浪费，而是这张表存在的**第二条真
    #   理由**（models.PlanExecutionQueue 的 ②）：功能用例（人工执行）与压测（不随计划投）
    #   在 `run_record` 上永远没有行，「投了 8 条、只有 6 条有 run」这件事**只有这里答得了**；
    #   只给四域建行就等于把「哪两条被跳过了」这条事实整块丢掉，验收 3 要的「N 条 → N 行、
    #   num 从 1 连续」也不成立。它们的落点是 `run_mode="serial"` + 停在 `queued`，再由
    #   `_finalize_report` 的 ⑤ 一并归 `done`（判据是「本份报告下再无 queued/running 的 run」，
    #   与有没有 run 无关）—— 所以「跳过/失败的条目不留在 running」这条验收由那一步兑现，
    #   不是靠这里少建行。真正**不该**建行的是零关联计划：那次投递根本没有容器（裁决 12）。
    # 两张表都由同一次遍历生成（同源同序 ⇒ 不会各数各的）。
    queue_row_ids: dict[str, str] = {lk.id: new_id() for lk in links}
    queue_num: dict[str, int] = {lk.id: n for n, lk in enumerate(links, start=1)}
    if links:
        # 七个计数按**投递前**的真实聚合填（§3.1「不要填 0 假装没历史」）：同一个折叠
        # _aggregate_links —— 与 plan_status / plan_report_create 逐字同源的那一份。
        # 一个跑过三次的计划，新容器出生时就该带着「已执行 3 条」，那是那一刻的事实。
        agg = await _aggregate_links(ctx.db, p.project_id, p.id)
        passed = failed = fake = cancelled = executed = executing = 0
        for _lk, (ex, ing, result, cancel) in agg:
            if result == "passed":
                passed += 1
            elif result == "failed":
                failed += 1
            elif result == "fake_error":
                fake += 1
            executed += int(ex)
            cancelled += int(cancel)
            executing += int(ing)
        report_id = new_id()
        ctx.db.add(
            PlanReport(
                id=report_id,
                project_id=p.project_id,
                plan_id=p.id,
                # 容器行的 name 与计划同名（不带「 报告」后缀：那是 plan_report_create 给
                # 「事后快照」起的名字，两类行在同一个列表里必须一眼分得开）。
                name=p.name,
                # 裁决 1：这一格只会是四态展示态词表里的值，产出口仍只有 _plan_display。
                # 从没跑过的计划在这一刻 executed=0 ⇒ not_started 是**对的**，不是漏算 ——
                # 「正在跑」由四路 is_*_executing + 队列行数说（那两列存在的理由）。
                status=_plan_display(p.archived, len(agg), executed, passed),
                total=len(agg),
                passed=passed,
                failed=failed,
                cancelled=cancelled,
                fake_error=fake,
                executed=executed,
                executing=executing,
                created_by=ctx.user_id,
                # 0135：触发方式按当前入口抄一次（HTTP 手动 / schedule 定时 / agent）。
                trigger_mode=trigger_from_entry(ctx.entry),
                run_info=_run_info_snapshot(
                    pool[0] if pool else None,
                    pool[1] if pool else None,
                    mode=exec_mode,
                    environment_type=plan_cfg["environment_type"],
                    environment_group_id=plan_cfg["environment_group_id"],
                    environment_group_name=plan_cfg["environment_group_name"],
                ),
                components=_report_components(),
            )
        )
        ctx.db.add_all(
            [
                PlanExecutionQueue(
                    # 主键由 new_id() 现给（同 plan_report.id 的写法：需要**先**知道 id 才能在
                    # 派发时按 id 找回这一行，而列默认值要 flush 时才生成）。
                    id=queue_row_ids[lk.id],
                    plan_id=p.id,
                    report_id=report_id,
                    # 这一格装的是「这条队列行要跑哪个对象」。列名叫 resource_id，T1 写的
                    # 注释是「资源池，本期恒 NULL（计划 §10.1 第 2 条）」——那是**还没有任何
                    # 写入方**时的理解。这里填 subject_id 是第一个真实写入方的判断，依据有两层：
                    # ① MS 的同位表 `TestPlanExecutionQueue.resourceId` 装的正是被排队的用例 id
                    # （`runMode=SERAIL` 的「同资源串行」就是按它互斥的），列名的本义是「资源
                    # = 被调度的对象」，不是「资源池」；② 不绑池的计划这一格留 NULL 也落得了库，
                    # 但那张表就答不出唯一有用的那问之外的第二问 ——「**哪几条**没开始」。
                    # 进度端点（T4）与报告页都得再回 plan_case_link 绕一圈才能说出是哪条。
                    # 池是**投递级**事实，不进这张逐行的资源表：计划级池默认值在
                    # `plan_record.resource_pool_id`（0109），投递快照在 `run_info`
                    # （Task 4 起带 id + 名字）——「在哪个池排队」与「跑哪个对象」不冲突。
                    resource_id=lk.subject_id,
                    # 0108（S-2 / D683）：这行的**显式关联身份**。`num` 也表达「第几条关联」，
                    # 但那是「与 `_plan_links` 的 ORDER BY 同序」的位置约定（两侧写法一致才成立），
                    # 而收尾时要把「这条关联 → 那次执行」盖到明细行上，需要的是**数据**而不是约定：
                    # `plan.repeat_case` 开着时同一 subject 能挂两次（D292），按 subject_id 反查
                    # 会命中两条 run 而分不出谁是谁。逐字依据见 models.PlanExecutionQueue.link_id。
                    link_id=lk.id,
                    # 0126：run_mode 取计划执行配置（缺行 = serial）。
                    run_mode=exec_mode,
                    # num = 本次投递内的序号，从 1 起且连续（裁决 2 + 验收 3）：与 _plan_links
                    # 的 ORDER BY PlanCaseLink.id 同序，所以第 N 行就是页面上第 N 条关联
                    # —— 含那几条投不出去的（它们占号，见上面建行范围那段）。
                    # 号从 queue_num 取 —— 与派发循环找行用的是**同一张表**，不是两处各数一遍。
                    num=queue_num[lk.id],
                    # 点按钮的那个人。ServiceCtx 没有 user_name（core/service.py 的字段单），
                    # 而 user_id 恒有值（build_ctx / ctx_from_actor 两条路都填）——不编一个名字。
                    execute_user=ctx.user_id,
                    status="queued",
                )
                # 遍历 links（不是 targets）：范围理由写在上面 queue_row_ids 旁边。
                for lk in links
            ]
        )
        # 自增必须写在 SQL 里（`+ 1` 编译成 `execution_times = execution_times + 1`）：读改写
        # 会让两个并发投递各读到同一个旧值、只加一次。
        await ctx.db.execute(
            sa_update(PlanRecord)
            .where(PlanRecord.id == p.id)
            .values(current_report_id=report_id, execution_times=PlanRecord.execution_times + 1)
        )
        await ctx.db.commit()
        # commit 把 ORM 对象全过期（expire_on_commit=False 只管已加载属性，关系与列仍会在下次
        # 取值时重取），重取一次让后面的循环拿到与库一致的行。
        p = await _plan(ctx.db, payload.project_id, payload.plan_id)

    items: list[schemas.PlanExecuteItemOut] = []
    # 报告这一格与 `ctx.plan_id` 同处赋值、同处清（裁决 7）。这里**只**给 report_id 赋值、
    # 不提前动 plan_id：腿 ① of test_d374_plan_id_at_birth 钉的是「plan_execute 体内
    # ctx.plan_id 恰赋值 2 处（设 + finally 清）」，多写一句防御性的 `= None` 会把那条
    # 形状断言变成 3 处 —— 而它本来就是 None（build_ctx / ctx_from_actor 都不设这一格），
    # 提前清一次不增加任何保证，只会让那条断言失去「设而不清」的判别力。
    ctx.report_id = report_id
    try:
        for lk in links:
            item = schemas.PlanExecuteItemOut(
                link_id=lk.id, subject_type=lk.subject_type,
                subject_id=lk.subject_id, subject_name=lk.subject_name,
            )
            svc_name = _PLAN_RUN_SERVICES.get(lk.subject_type)
            if svc_name is None:
                if lk.subject_type == "functional_case":
                    item.reason = "功能用例是人工执行，请在关联行点「记录结论」"
                elif lk.subject_type == "perf_case":
                    # D340：压测不投 worker（perf_case_run 同步跑到 duration 上限 60s，塞进
                    # plan_execute = 一个 HTTP 请求同步串 N×60s）。如实回报让用户去关联行/
                    # 性能域单独执行，不静默吞、也不谎报「已投递」。
                    item.reason = "压测用例请在关联行单独执行（不随计划批量投递）"
                elif lk.subject_type == "ui_scenario":
                    # ui_scenario 已进计划词表、但维持四路投递契约（_PLAN_RUN_SERVICES 不加第五路）：
                    # 如实回报去 UI 场景页/关联行单独执行，绝不静默吞或谎报投递。
                    item.reason = "UI 场景请在 UI 场景页单独执行（不随计划批量投递）"
                else:
                    item.reason = "未知关联类型：" + lk.subject_type
                items.append(item)
                continue
            spec = REGISTRY.get(svc_name)
            if spec is None:
                item.reason = f"{svc_name} 未注册（服务尚未初始化完成）"
                items.append(item)
                continue
            body: dict[str, str] = {"project_id": p.project_id,
                                    "scenario_id" if lk.subject_type == "scenario" else "case_id":
                                        lk.subject_id}
            # 环境覆盖只喂给认环境的那一家：ui/adb 两个执行入参没有 env_id（§四 末段），
            # 硬塞进去会在模型校验时 422，把「能跑」变成「全跳」。
            # 0126：environment_type=GROUP 时用环境组解析出的项目环境覆盖关联行环境。
            if lk.subject_type == "scenario":
                chosen_env = group_env_id or lk.env_id
                if chosen_env:
                    body["env_id"] = chosen_env
            ctx.plan_id = p.id
            # R-1 T3：report_id 在循环外一次赋值（不逐条赋值）。原因是 `ctx.report_id` 的
            # 正确值对本次投递的每条关联都相同 —— 逐条赋同一个值 4 次只会让
            # test_d374_plan_id_at_birth 腿① 钉的「ctx.plan_id 恰赋值 2 处」这类形状断言
            # 失去意义（把同一个值写 N 次不是更强的断言，只是更响）。裁决 3.1 要的「与
            # ctx.plan_id 同处赋值、finally 同处清」由下面那个 finally 一次满足。
            try:
                out = await spec.handler(spec.model.model_validate(body), ctx)
            except ApiError as e:
                item.reason = e.message
                items.append(item)
                continue
            finally:
                ctx.plan_id = None
            item.run_id = str(out.run_id)
            # D374/D376：run 属于哪个计划由 run 行出生时盖的 plan_id 权威承载（run_record.plan_id），
            # 旧关联表 D376 已退役，不再插关联行。跳过/失败没有 run，也自然没有回填。
            items.append(item)
            queue_id = queue_row_ids.get(lk.id)
            if queue_id is not None:
                # 队列行与容器是**同一趟**出生的（`queue_row_ids` 只由 links 填满，而 `if links:`
                # 那一趟同时给 report_id 赋了值）⇒ 拿得到队列行必然有容器。这一格对 mypy 是
                # `str | None`，依据写在上面那层而不在本地可见，所以在此点名。
                # 用 assert 而不是 `if queue_id is not None and report_id is not None:`：
                # 后者在不变式被将来重构打破时会**静默跳过点亮标记**，那正是 `_executing_flag_update`
                # 的 docstring 拒绝的「跑起来了但没人说它在跑」；assert 当场炸在破坏不变式的那次改动上。
                # 写法同本函数上方既有 `assert ctx.db is not None`。
                assert report_id is not None
                # rowcount==1 才是「这条真归我这个容器」的证据；==0 说明这行不在
                # （零关联计划没有队列行，或别人已经翻过），不动标记也不报错。
                # run_id 与 status **必须分两条 UPDATE 写**（0108 / S-2 / D683；原先写成一条，
                # 由真执行链判据刀测出是错的，见 `tests/test_d683_report_item_dispatch_run.py`
                # 腿 G 与下面这段）：
                # - `status` 是**可变态**，翻它要有前置状态可争（`queued` → `running`），
                #   争不到就说明别人已经动过这行，点亮标记那格只能跟着 rowcount 走；
                # - `run_id` 是**观察事实**（这一刻 `item.run_id` 装着这条 link 投出去的那条
                #   run），它是真话与否与被观察那行的当前状态无关。把它挂在 `status == "queued"`
                #   上，等于让「我说没说过实话」取决于「别人有没有先动过这行」。
                # 为什么会真的撞到：inline（pytest 与 e2e 用的那套）下执行服务在 handler **内部**
                # 就把 run 跑到终态，收尾经 `app/shared/plan_terminal.py` 的桥在同一条 session 上
                # 跑过一次，它的第⑤件会把本容器的队列行 `status != "done"` 一律归 `done` —— 于是
                # 回到这里时 `status == "queued"` 永不成立，run_id 永远写不进去。celery 下 handler
                # 只入队就返回，行还停在 queued，所以这个错**只**在 inline 形状上暴露，而桩测
                # （不碰桥）两家都看不见。
                # 按 `id == queue_id` 独占写入方这一格：队列行是本容器为这条 link 自己造的
                # （`queue_row_ids` 一号一行），所以「只盖自己那份、不改别人的章」由 id 保证，
                # 不需要状态条件（判据 D2 钉的就是这一条）。
                # 不检查这条的 rowcount：本仓 MySQL 侧没有 `found_rows`（现核 SQLAlchemy 2.1.8
                # 的 MySQLDialect 无该属性），rowcount 因此是**改变行数**而不是匹配行数 ——
                # 重复盖同一个值会回 0。拿它 assert 会把一次正常的重投炸成 500，而这条 UPDATE
                # 跑在「run 已经投出去之后」，抛穿出去就等于「run 在跑、计划却报错了」；
                # 真丢了行（`queue_row_ids` 被将来改坏）的后果是明细那一格留 NULL，
                # 由判据 A / D / G 大声红，不需要在这里用生产事故换提示。
                await ctx.db.execute(
                    sa_update(PlanExecutionQueue)
                    .where(PlanExecutionQueue.id == queue_id)
                    .values(run_id=item.run_id)
                )
                turned = await ctx.db.execute(
                    sa_update(PlanExecutionQueue)
                    .where(PlanExecutionQueue.id == queue_id,
                           PlanExecutionQueue.status == "queued")
                    .values(status="running")
                )
                if turned.rowcount == 1:
                    await ctx.db.execute(_executing_flag_update(report_id, lk.subject_type, True))
                # 每条投递之后各 commit 一次：把「队列翻 running + 标记点亮」与这家执行服务
                # 自己那次 commit 钉在同一侧。不 commit 的话这两条 UPDATE 会停在事务里，等
                # handler 内部下一次 commit 才落 —— 于是 handler 一旦 500，行就停在 queued，
                # 而 run 已经投出去了（跑完的终态通知找不到 running 行也无妨，但队列会一直
                # 显示「还没开始」，直到 worker 早就跑完）。
                await ctx.db.commit()
    finally:
        # 这里**只**清 report_id，不清 plan_id —— 两格的存活范围不是一回事，别为了对称多写一行：
        # - `report_id` 在循环外赋一次（一份容器对本次投递每条关联都相同），所以清除也只有这一处，
        #   它是这一格唯一的清点，删掉就等于让 ctx 带着报告 id 继续活（同一个 ctx 还要写审计、
        #   发 object_event，带着走就是给下一个对象盖上上一份报告）。
        # - `plan_id` 是**逐条**设、逐条清（设在本体 4260 附近、清在派发 try 的 finally），
        #   中间没有任何能抛穿的语句 ⇒ 每条关联走完必然已清。在这里再清一次是纯冗余，
        #   而冗余有代价：`test_d374_plan_id_at_birth` 腿① 钉的是「体内 ctx.plan_id 恰赋值 2 处
        #   （逐条设 + 逐条清）」，多一处外层清除就把计数顶成 3 —— 于是**删掉里面那条 finally**
        #   （真正防「第 2 条跳过、第 3 条错认领第 1 条的计划」的那行）反而把计数改回 2、
        #   让这条形状门变绿。保留 2 才守得住它想防的那个 bug。
        ctx.report_id = None

    submitted = sum(1 for i in items if i.run_id)
    if report_id is not None:
        # 无条件收尾（幂等，见 _finalize_report 的三条理由）。全跳时它是唯一会把队列行归
        # done、把四路标记清掉的路径 —— 留着不叫「等 worker」，叫留下一堆没人清的 running。
        await _finalize_report(ctx.db, p.project_id, p.id, report_id)
    return schemas.PlanExecuteOut(plan_id=p.id, submitted=submitted,
                                  skipped=len(items) - submitted, items=items,
                                  report_id=report_id)


# ─────────────────────────────────────────────────────────────────────────────
# 缺口②（2026-12-17）：计划评论（plan_comment）服务。
# 形状照 review/services.py:1472 的 CaseReviewComment 一族同构（仓里第三、第四份评论服务）。
# 与 review 的分工：review 评论挂 (review_id, case_id) 二元归属，计划评论只挂 plan_id
# （评论对象是整个计划）。权限照三份金线开独立 `testplan:plan:comment` 写位
# （不复用 testplan:plan:update——那条守的是计划本体改名/归档，借给它等于「能改计划的人
# 自动能在计划下发言」）。通知**刻意不发**（同 review 的口径，理由见下方注释）。
# ─────────────────────────────────────────────────────────────────────────────


async def _comment_row(db, project_id: str, comment_id: str) -> PlanComment:
    """按 id 取评论。**按 project_id 收，不按 plan_id**——与 defect/functional/review 同口径：
    改/删那条面的入参只有 comment_id（REST 上评论自成资源），项目域是它唯一的租户边界；
    跨项目拿别人的 comment_id 在这里就是 404，不是「找到了但不给你」。"""
    row = (await db.execute(select(PlanComment).where(
        PlanComment.id == comment_id,
        PlanComment.project_id == project_id))).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "评论不存在", 404, {"comment_id": comment_id})
    return row


def _comment_out(row: PlanComment, names: dict[str, str]) -> schemas.PlanCommentOut:
    return schemas.PlanCommentOut(
        id=row.id, plan_id=row.plan_id, parent_id=row.parent_id,
        content=row.content, reply_user_id=row.reply_user_id,
        reply_user_name=names.get(row.reply_user_id or ""),
        created_by=row.created_by, created_by_name=names.get(row.created_by),
        created_at=schemas.iso(row.created_at), updated_at=schemas.iso(row.updated_at),
    )


def _comment_tree(rows: list[PlanComment],
                  names: dict[str, str]) -> schemas.PlanCommentListOut:
    """两层嵌套（父不在本次结果里就升为顶层）——与 review/defect/functional 三份金线的
    这段完全相同，此处不另起口径。"""
    nodes = {r.id: _comment_out(r, names) for r in rows}
    roots: list[schemas.PlanCommentOut] = []
    for r in rows:
        node = nodes[r.id]
        if r.parent_id and r.parent_id in nodes:
            nodes[r.parent_id].children.append(node)
        else:
            roots.append(node)
    return schemas.PlanCommentListOut(items=roots, total=len(rows))


@service(
    perm="testplan:plan:read", effect="read", name="plan_comment_list",
    description="计划的评论（两层嵌套：顶层带 children）",
    http={"method": "GET", "path": "/plans/{plan_id}/comments",
          "tags": ["testplan"], "status": 200},
)
async def plan_comment_list(payload: schemas.PlanCommentListIn,
                            ctx) -> schemas.PlanCommentListOut:
    """权限取**读位** `testplan:plan:read`：与缺陷/功能用例/评审的评论列表同尺（那边是各自的
    `*:read`）。「看得到这个计划」的人必然也该看得到它的讨论区，给同一个读位另开一把钥匙
    只会让只读角色在自己的计划页上少一个评论区。"""
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:plan:read")
    assert ctx.db is not None
    # 父对象门：`_plan` 判计划在本项目存在（跨项目/已删 → 404，不许在死对象上留言）。
    await _plan(ctx.db, payload.project_id, payload.plan_id)
    rows = (await ctx.db.execute(select(PlanComment).where(
        PlanComment.project_id == payload.project_id,
        PlanComment.plan_id == payload.plan_id)
        .order_by(PlanComment.created_at, PlanComment.id))).scalars().all()
    names = await _user_names(ctx.db, {r.created_by for r in rows} | {r.reply_user_id for r in rows})
    return _comment_tree(rows, names)


@service(
    perm="testplan:plan:comment", effect="write", name="plan_comment_add",
    description="新增计划评论（parent_id 指向顶层评论时成为回复）",
    http={"method": "POST", "path": "/plans/{plan_id}/comments",
          "tags": ["testplan"], "status": 201},
    tool=False,
)
async def plan_comment_add(payload: schemas.PlanCommentAddIn,
                           ctx) -> schemas.PlanCommentOut:
    """**新开 `testplan:plan:comment` 写位**，不复用 `testplan:plan:update`。理由同
    review/defect/functional 三份金线：
    1. 三套评论都用独立的 `:comment` 位（`defect:defect:comment` /
       `functional:case:comment` / `review:review:comment`），四套评论权限口径不一致就是债。
    2. `testplan:plan:update` 在本域守的是**计划本体**（改名/归档/换责任人/复制），
       借给它就等于「能改计划的人自动能在别人计划下发言」，而只想放开讨论的项目
       只能整包开出计划编辑权。
    3. 新开位**不需要迁移**：权限位不是库表列，`REGISTRY.perm_points()` 由装饰器投影，
       内置角色靠通配吃到它（MEMBER/PROJECT_ADMIN 的 `*`），READONLY 的 `*:read` 不吃
       ⇒ 只读角色评论 403，正是要的。

    `tool=False`：写操作不进 Pilot 工具箱，与本域其它写面同口径。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:plan:comment")
    assert ctx.db is not None
    await _plan(ctx.db, payload.project_id, payload.plan_id)
    reply_user: str | None = None
    if payload.parent_id:
        parent = await _comment_row(ctx.db, payload.project_id, payload.parent_id)
        # 父评论必须挂在**同一个计划**上：只校 project_id 会让 A 计划的评论 id 拼到 B 计划的
        # 请求里，落库后两条计划的评论流互相串。
        if parent.plan_id != payload.plan_id:
            raise ApiError("not_found", "父评论不属于该计划", 404,
                           {"parent_id": payload.parent_id})
        if parent.parent_id:
            raise ApiError("bad_request", "只支持两级评论：回复不能挂在回复上", 422,
                           {"parent_id": payload.parent_id})
        reply_user = parent.created_by
    row = PlanComment(project_id=payload.project_id, plan_id=payload.plan_id,
                      parent_id=payload.parent_id, content=payload.content,
                      reply_user_id=reply_user, created_by=ctx.user_id)
    ctx.db.add(row)
    await ctx.db.commit()
    # 通知**不发**（本刀不发，与三份金线的差距是有意的、不是漏）：object_event 的订阅词表
    # 由 notify/models.SUBSCRIPTION_OBJECT_TYPES 校验，PLAN 是否进那张表、COMMENT 事件是否
    # 已登记都不属于「加评论区」这一刀。留作后续刀的缺口，记在这里免得读成「做完了包含通知」。
    names = await _user_names(ctx.db, {ctx.user_id, reply_user})
    return _comment_out(row, names)


@service(
    perm="testplan:plan:comment", effect="write", name="plan_comment_update",
    description="编辑计划评论（仅创建人可编辑）",
    http={"method": "PATCH", "path": "/plan-comments/{comment_id}", "tags": ["testplan"]},
    tool=False,
)
async def plan_comment_update(payload: schemas.PlanCommentUpdateIn,
                              ctx) -> schemas.PlanCommentOut:
    """**改别人的评论 = 403 `forbidden`，与 defect/functional/review 逐字同口径**。
    不给管理员开后门、也不让持 `:comment` 位的人互改——能不能评论（`:comment` 位）
    与这条评论是不是我写的（所有权）是两道独立的门。"""
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:plan:comment")
    assert ctx.db is not None
    row = await _comment_row(ctx.db, payload.project_id, payload.comment_id)
    if row.created_by != ctx.user_id:
        raise ApiError("forbidden", "只有评论创建人可以编辑", 403, {"comment_id": row.id})
    row.content = payload.content
    await ctx.db.commit()
    names = await _user_names(ctx.db, {row.created_by, row.reply_user_id})
    return _comment_out(row, names)


@service(
    perm="testplan:plan:comment", effect="destructive", name="plan_comment_delete",
    description="删除计划评论（仅创建人；父评论连同子回复一起删）",
    http={"method": "POST", "path": "/plan-comments/{comment_id}/delete", "tags": ["testplan"]},
    tool=False,
)
async def plan_comment_delete(payload: schemas.PlanCommentDeleteIn,
                              ctx) -> schemas.PlanCommentBatchOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("testplan:plan:comment")
    assert ctx.db is not None
    row = await _comment_row(ctx.db, payload.project_id, payload.comment_id)
    if row.created_by != ctx.user_id:
        raise ApiError("forbidden", "只有评论创建人可以删除", 403, {"comment_id": row.id})
    # 父删连子删（三份金线同语义）：只删父会让子回复变成孤儿，而 `_comment_tree` 的
    # 「父不在结果里就升为顶层」会把它们画成一堆没有上文的顶层评论。
    await ctx.db.execute(sa_delete(PlanComment).where(PlanComment.parent_id == row.id))
    await ctx.db.delete(row)
    await ctx.db.commit()
    return schemas.PlanCommentBatchOut(ok=True, affected=1)