"""计划域模型（D183 §四；列风格照 run_record——execution/models.py:16）。

plan_record 这一张表是整个计划的「形状示范」：每一个列都要能回答「谁写、谁读」
（计划 §三 6、§六 1），MS 有四列设计了没人写（实际结束时间、关联行三件套、报告明细结果、
死表列——取证 §三 1/2/3、§三 6），这一刀的存在意义就是不重犯。逐列口径：

- **只有 `archived` 一个状态真相**。MS 的 DDL 注释写四态、实际只写两值，中间态
  「未开始/进行中/已完成」是查询时拿关联行的最近结果现算的（取证 §二 1）。我们照这个
  形状：存一列没人维护的枚举 = 给未来的自己埋一个说谎的列。实时状态现算归步 3，
  步 1 不提供（那一刀连关联表都没有，没有可现算的输入——与其供一个恒为「未开始」的
  假状态，不如不提供）。
- **没有 project_public**——这一条最容易被「顺手补上」，别补。本仓没有任何表单/端点能
  把计划置为行级私有（计划新建就是项目级共享），MS 的计划也没有行级私有语义；列永远
  只有 true 一个值 = 谓词恒真 = 白建的索引 + 会骗人的 WHERE，而且
  `shared/visibility.py` 读的是 `getattr(row, "project_public", True)`——喂给它一张没这列
  的表 = 每行都公开且不报错，这个静默失效在 0018 记过账，
  `app/modules/schedule/models.py:10-13` 的注释就是为它写的。
  **所以可见性 = 按 project_id 显式过滤**（schedule_task 这一族的落法）：跨项目访问与
  不存在同码同文案 404，不喂 visibility 助手。判据用例钉两面：跨项目不可见 +
  同项目成员**都能**看见彼此的共享计划（正向断言——它守的是「我们没有行级私有」这个
  决定本身；将来有人给列表喂 visible_clause 会红在那里）。
- **D279 补了 owner_id 与四个时刻列**（stage/planned_start/planned_end/actual_start/
  actual_end）：与「没有实际结束时间」的旧判断不冲突——旧判断针对的是 MS 那种**没有
  写入方**的列；这一版每一列都有写入口（计划表单）和读方（列表/详情/筛选），不存在
  「有 schema 没写入方」。owner_id 只是责任人展示位，**不参与可见性**（仍按 project_id
  显式过滤，见上一条）；actual_* 是手填而非事件自动写：计划的「真正开始/结束」没有
  单一事件可挂（人工执行与外部 run_record 都有），自动写就是拿一个事件冒充全部真相。
- `created_by` 建行的服务写（plan_create）；`updated_by` 每一次改名/改描述/归档都写，
  「谁建的/最后谁动的」是计划列表的展示列（步 6 前端接），审计语义与 schedule_task
  的同名两列一致。
- `name` 同项目唯一（uq_plan_record_project_name）：计划按名引用（报告标题、任务中心），
  同名同项目会让「说的是哪一个」无法回答。environment 同型先例。

plan_case_link（步 2）与 plan_report / plan_report_item（步 4）的逐列口径写在各类
自己的 docstring 里。
"""

from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import JSON, Boolean, Index, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, ProjectScopedMixin, TimestampMixin, UtcDateTime, new_id

# S-7：计划「执行完通知」这一列的词表（`PlanRecord.notify_event` 的唯一合法值）。
# 为什么是三值而不是计划正文里那个「开关（默认关）」：正文另有一处（`docs/2026-12-12-ux-polish-plan.md:2224`）
# 要的是「认 run 终态 + 事件类型」，两者取交集后**诚实的只有一条轴** —— run 是不是通过了。
# 拿布尔表达就只能二选一：要么「开 = 每次都发」（通过也发，是噪音），要么「开 = 只发失败」
# （想每次都知道的人没有开关）。三值各自有独立用户，所以是三值。
# 为什么不纳 defect_assigned / review_invited / report_shared 这类：那些事件在
# `notify/models.SUBSCRIPTION_EVENTS`（notify/models.py:56）与 `SUBSCRIPTION_EVENTS_BY_OBJECT`
# （:86）上早就是校验真值、各有发射点。计划行上再抄一份枚举 = 同一个事实两份真相，
# 而且这一列会慢慢长成第二个订阅配置面（没人校验、没人发射的那一份）。
# 词表外值由服务层 422 拒（同 notify/inbox_services._check_event 形状），库里不静默改值。
PLAN_NOTIFY_EVENTS: tuple[str, ...] = ("none", "on_failure", "always")


class PlanRecord(ProjectScopedMixin, TimestampMixin, Base):
    __tablename__ = "plan_record"
    __table_args__ = (UniqueConstraint("project_id", "name", name="uq_plan_record_project_name"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    # 计划描述。MS 侧计划头带富文本描述，我们一期收纯文本：富文本要接文件库才能放图，
    # 文件库没有（§一 5），收 HTML 串再原样吐给前端渲染 = 前端 XSS 面。Text 不限长。
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    # 归档 = 终态、单向门（§六 4）：没有反归档端点，要反归档得先请业主裁。
    # 写入方唯一：plan_archive（testplan:plan:manage）；正常更新路径改不到它——
    # PlanUpdateIn 里的 archived 是一枚只拒不存的哨兵（拒收理由见 schemas）。
    archived: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="0")
    # D211：计划所属模块（可空 = 未分组）。指向 plan_module.id，无外键（全库纪律）；
    # 归属校验由写入方做（plan_create/plan_update 用 _module 验同项目存在）。
    # 模块删除时**不**级联删计划：有计划的模块 409 拒绝删（MS 是递归连计划一起删，
    # 我们不做这种「删文件夹顺手删内容」的隐含级联；计划删除仍只走 plan_delete 显式路径）。
    module_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    # D279：测试阶段（自由文本；MS 的阶段来自项目设置的下拉，本仓没有那张设置表，
    # 收自由文本比凭空造词表诚实）。空 = 未填。
    stage: Mapped[str | None] = mapped_column(String(32), nullable=True)
    # D279：计划/实际起止时刻。两对的先后顺序由服务层校验（结束早于开始 → 422），
    # 列上不再加 DB CHECK——跨方言的 CHECK 行为不一致，服务层是唯一写入口。
    planned_start: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    planned_end: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    actual_start: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    actual_end: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    # D279：责任人（app_user.id，无外键；写入时校验是本项目成员）。只是展示/筛选位，
    # 不是可见性列——见类 docstring 的第一条。
    owner_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    # D285：标签（逗号串，与功能用例/场景/接口定义同存法；`shared/tags.py` 统一读写）。
    # 空 = 无标签；列表顶层 `tag` 精确筛选用 FIND_IN_SET（不用 LIKE，bug1 不命中 bug10）。
    tags: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    # D292：MS 计划表单两个开关的真实列。
    # automatic_status_update = 自动化用例在计划内执行后同步关联功能用例的 case_status；
    # 默认 false，老计划行为不变（本仓此前状态现算、功能用例状态只人工改）。
    automatic_status_update: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="0")
    # repeat_case = 允许同一对象在同一计划中出现多次（MS「允许关联重复用例」）。
    # false 时服务层把 seq 钉在 0，保持旧的「重复挂 409」语义。
    repeat_case: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="0")
    # S-7：「执行完通知」——这个计划的**执行结果**要不要告诉人。三值而不是布尔，理由在
    # `PLAN_NOTIFY_EVENTS` 上方（计划正文写的是「开关」，但同文件另有一处要「终态 + 事件类型」，
    # 取交集之后诚实的形状只有三值）。
    # **这一列只管执行结果，与项目级订阅面正交**：`notify/models.SUBSCRIPTION_EVENTS`
    # （notify/models.py:56）那五件事（CREATE/STATUS_CHANGED/DELETED/COMMENT/ASSIGN）早就各有
    # 发射点与 `notify_subscription` 订阅面；在这里再立一份 defect_assigned / review_invited 之类
    # 的枚举 = 同一个事实两份真相（台账反复罚的形状）。
    # 默认 `none` + server_default 让**存量行逐字保持旧行为**（手动 run 零通知）：
    # 存量计划不是「没配置」，是「从未有过这个开关」，把 default 写成 on_failure 等于替所有人开功能。
    # 列宽 16：最长值 `always` 6 字符，16 是同族短枚举在用的同款宽度
    # （`run_record.trigger` execution/models.py:30、`run_record.status` :34 都是 String(16)）。
    notify_event: Mapped[str] = mapped_column(
        String(16), nullable=False, default="none", server_default="none")
    # R-1 T1（0104）：**当前**报告的指针（plan_report.id，无外键）。写方 = T3 的投递点
    # （`plan_execute` 投递前建报告后与 execution_times 同一条 UPDATE 盖这一格；写方从 T1
    # 规划的「T2」改成 T3 的依据见下方 PlanReport.run_info 那段 —— T2 落地时明确不建报告行）；
    # 读方 = T4 进度端点与计划详情的「当前报告」。可空的读法与
    # `run_record.plan_id` 同口径（execution/models.py:33）：NULL = 这计划从没被报告投过，
    # 不是「投过但丢了」。只存当前一份：历史由 plan_report 本表按 plan_id 列着，
    # 这里再存一份 id 列表就是第二份会腐烂的真相。
    current_report_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    # R-1 T1（0104）：投递过几次（**每次投递 +1**，不是「跑过几条用例」）。写方 = T3
    # （`plan_execute` 段 1，与 current_report_id 同一条 UPDATE，且必须写成 SQL 自增
    # `execution_times = execution_times + 1` —— 读改写会让两个并发投递各读到同一旧值、只加一次），
    # 读方 = 计划详情「已执行 N 次」。存量行 = 0 是真值：这一格当时根本不存在，
    # 不许按历史 run 数回填（迁移 docstring「零回填」段）。
    # 零关联计划不投递也不建报告（裁决 12）⇒ 那一趟这两格都不动：一次什么都没投的点击
    # 不该让「已执行 N 次」+1。
    execution_times: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    # 2026-12-11：列表拖拽排序位（0 = 从未排过，列表 ORDER BY 把它排到最后）。
    sort: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    # R-6（0109）：计划记住的**投递级资源池默认值**，可空可清空。这一格是**配置轴**，
    # **不是执行结果**（不答「这次跑完在哪个池」，那是投递快照的 run_info 里的活）。
    # 写方 = `plan_update` 带 `resource_pool_set` 哨兵的分支（无哨兵 = 整单 PATCH 不动这一格，
    # 「不传」与「传 null 清空」靠哨兵分开，理由同 module_id/module_set，schemas.py:96-99）；
    # 读方 = `plan_execute` 的 `_verify_pool` 与执行配置弹窗的预填。
    # 可空不回填不建索引的理由全在迁移 docstring §3；业主 2026-12-16 **推翻**计划 §10.1 第 2 条
    # 「不做资源池」（原裁定：run_info.resource_pool_id 预留、值恒 null），逐字理由见
    # `docs/2026-12-16-r6-execution-config-design.md` —— 那两处按旧裁定写的注释由 Task 3/4 一起改。
    # 列宽 36 = 资源池主键的文本长（UUID 串），全仓 id 列同款（如本表 id 本身）。
    resource_pool_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)


class PlanFollower(Base):
    """计划关注人 `plan_follower`（D231）：复合主键 = (plan_id, user_id)，一人一计划一行。

    形状与缺陷关注（defect/models.py:205 DefectFollower）同族，权限也同尺：MS 用 READ 位
    就能 follow/unfollow，我们**写副作用一律走写位**（`testplan:plan:update`），不借 read。

    要点名 `created_by` 吗？不需要：关注行的身份就是「谁」，`user_id` 本身就是答案。
    只保留 `created_at`（关注时间）；**不建 `updated_at`**——关注关系没有更新语义，
    建了就是一列永远等于 created_at 的假列。

    - 没有 `followed` 反向列：状态由本表「有没有这行」回答，不存第二份真相。
    - 级联在应用层（全仓零 ForeignKey）：plan_delete / plan_batch_delete 的 `_purge_plan`
      同事务按 plan_id 删净本表（与关联/报告/结论同一条事务）；删用户不级联
      （用户行被删后关注行悬空，计数仍如实——MS 同款）。
    - 可见性 = `project_id` 显式过滤（与本表族一致）：`followed_by_me` 的列表轴只在
      当前项目内取「我关注的行」，跨项目的关注行不会混进另一个项目的列表。
    """

    __tablename__ = "plan_follower"

    plan_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    project_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime(), nullable=False,
                                                 default=lambda: datetime.now(UTC))


class PlanModule(ProjectScopedMixin, TimestampMixin, Base):
    """计划模块树节点（D211）：计划列表的左树 + 按模块过滤 + 模块计数。

    形状与 functional_module 同族（parent_id + sort + 同父重名 409 + 防环），但**不做回收站**：
    计划本身没有回收站（物理删），模块再搞一套软删会让「模块在、计划没了」与
    「模块没了、计划在哪」两种半截现场并存。删模块的规则是**非空 409**：
    有子模块或有计划（含归档计划）就拒绝，先搬走/删掉内容再删——不做 MS 的递归删计划
    （`TestPlanModuleService.deleteModule` 会递归把模块下的计划一起 batchDelete；
    那是一次误点清空一整个模块的隐含级联，与本仓 D183 步 1「删除不藏第二层动作」相反）。

    - `parent_id` 可空 = 根模块；防环在 plan_module_update（不能把节点挂到自己子树）。
    - `name` 同父唯一：DB 约束 (project_id, parent_id, name) 在 parent_id NULL 时 MySQL
      不拦重复（NULL 互不相等），所以服务层 `_sibling_name_taken` 是真正生效的那道门；
      约束只为非根节点兜底。functional_module 同款落法。
    - `sort` 升序，同值按 (name, id) 兜底——树渲染绝不出现不确定序。
    - 计数不存列：tree 端点现场按 plan_record.module_id 聚合（archive 不改 module_id，
      所以计数含归档；要排除归档是列表过滤的事，不是树的事）。
    """

    __tablename__ = "plan_module"
    __table_args__ = (
        UniqueConstraint("project_id", "parent_id", "name", name="uq_plan_module_parent_name"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    parent_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    sort: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")


class PlanCaseLink(ProjectScopedMixin, TimestampMixin, Base):
    """关联行 plan_case_link（D183 步 2）：一张表装四种可执行 subject，不学 MS 一类一张。

    通用指针 (subject_type, subject_id) 接 run_record（execution/models.py:20-21 已验证的
    形状）：计划的执行数据源就是 run_record，关联表**不复制**任何执行结论（§三 2——MS 的
    「最近结果/最近时间/最近报告 id」三件套全仓无写入方，纯接口计划的现算状态永远停在
    未开始，就是这三列没人维护出来的；存结论 = 存一条会随重跑腐烂的谎）。
    ⚠ R-1 T1（0104）在这条线上开了一个**有写入方的例外**：`last_report_id` / `last_status` /
    `issues_count` 三格（逐列理由写在列旁）。那句话挡的是「有 schema 没写入方」，不是
    「关联表永远不许有执行信息」——别拿它当删这三格的依据，反过来，给这三格找新写入方时
    要先回答 MS 那三件套为什么烂掉这个问题。

    - **subject_type 只收四种可执行用例**：api_case / scenario / ui_case / adb_case，
      写入口 422 拒收其它值（词表 PLAN_LINK_SUBJECT_TYPES）。run_record 实际有六个取值，
      拒收 `inline` 是因为它的 subject_id 是常量 "inline"（api_test/services.py:476）——
      挂它进计划会匹配到**所有** inline run，是一条永远说不清的关联；`api_definition`
      不是「用例」这一层的东西。**不许**默默收下词表外的值：那条关联行会永远显示
      「未执行」，是判据 1 那一类病的对偶（有写入方、没有真相）。
    - **uq(plan_id, subject_type, subject_id, seq)**：**D292 之前**这一条没有 `seq`，那时
      「同一对象在同一计划里只能挂一条」成立；D292 对齐 MS「允许关联重复用例」后
      `seq` 进了唯一键（`plan.repeat_case=true` 时同一对象可挂多次，每次拿 max(seq)+1；
      false 时 seq 恒 0 = 老约束），那句「只能挂一条」**今天只在 repeat_case=false 时成立**。
      这条口径差别不只是考证：S-2（0108）之所以要给队列表补 link 身份，正是因为
      repeat_case 开着时「按 subject 反查这次投递的 run」会命中多条而分不出谁是谁
      （依据逐字写在 0108 的 docstring §3）。不同计划挂同一对象一直必须允许：
      「同一用例挂两个计划可以用不同环境跑」是 §二 3 那条能力的全部意义。
    - `executor_id`（D206）：这条关联指派给谁执行，可空（= 未指派）。写入方只有
      plan_link_assign（批量指派/取消指派，先验对方是本项目成员）；读方 = 关联列表与
      功能用例列表的「执行人」列。它只是**指派**，不是「谁真的执行了」——真实执行人
      在 run_record / plan_functional_exec.executed_by，两者不互相覆盖。
    - `sort_order`（D206）：计划内手工排序位（升序；同值按 id 兜底，绝不出现不确定序）。
      写入方只有 plan_link_sort（拖拽后整批重排）；读方 = plan_link_list 的 ORDER BY
      与前端拖拽回显。默认 0 = 从未排过，列表退化回 id 升序（D183 的绝对序不变）。
    - `env_id` 可空，**这一列是「这条关联用什么环境」的权威值**（§二 3）：执行读关联行
      这一份，而不是用例上当前的环境。建关联时能抄就抄（scenario/ui_case 有值则抄），
      抄不到留空——三种 subject 的环境来源本来就不一样（§四 末段：api_case 没有 env 列、
      环境是执行时由请求体带的；adb_case 没有且 §4.5 刻意不列），留空 = 沿用该 subject
      自己的默认口径。禁止为「统一」给那两个域补 env 列。
    - `subject_name` 是**快照名**（run_record.subject_name 同款理由）：对象被删后列表
      仍可读，不 join 别人的表就能说出「这里曾经挂过什么」。写入方 = plan_link_create
      （从对应域的表抄一次），读取方 = plan_link_list 自己。
    - `created_by`：谁把这条挂进来的（关联列表展示列，plan_create.created_by 同款语义）。
    - 级联删除在**应用层**（全仓零 ForeignKey 的纪律，plan_delete 与删关联同事务一次
      commit，services.plan_delete）；不引入全仓第一个外键——那是 §5 架构评审的事。
    """

    __tablename__ = "plan_case_link"
    # D292：唯一键加 seq。repeat_case=false 时 seq 恒 0（等于老约束）；
    # true 时同一对象可挂多次，每次拿 max(seq)+1，DB 仍能挡住「完全相同的重复行」。
    __table_args__ = (
        UniqueConstraint("plan_id", "subject_type", "subject_id", "seq",
                         name="uq_plan_case_link_plan_subject_seq"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    # 指向 plan_record.id。无外键（全库纪律），级联由 plan_delete 应用层做（类 docstring）。
    plan_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    subject_type: Mapped[str] = mapped_column(String(24), nullable=False)  # 四值词表，见类 docstring
    subject_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    subject_name: Mapped[str] = mapped_column(String(200), nullable=False)  # 快照名，对象删除后仍可读
    env_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    # D206：指派执行人（可空 = 未指派）+ 手工排序位（升序，同值按 id 兜底）。
    executor_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    # D292：重复关联序号（同计划同对象的第 N 次关联，从 0 起）。
    seq: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    # R-1 T1（0104）：关联行上的「最近一次执行事实」三格。**这与类 docstring 里那条
    # 「不复制执行结论」不矛盾，别照那句删它们**：那句挡的是 MS 那种**没有写入方**的
    # 三件套（`TestPlanTestCase` 的 lastResult/lastExecTime/lastExecReportId 全仓无 update，
    # 于是永远停在未开始 —— 取证 §三 2）。这三格每一格都有点名到的写入方：
    # `last_status` / `last_report_id` 由 T3 在 run 进终态时回写，`issues_count` 由 T4
    # **读时**从 `defect_case_link` 按 (case_type, case_id) 聚合（计划 §R-1 第 4 步：不在写时
    # 维护，免得缺陷增删把计划表拖成写放大面 —— 所以这一列存的是「上一次读到的数」，
    # 不是「当前缺陷数」，读方要按这个口径说话）。
    # last_status 用 String(24)：与 subject_type / plan_report.status 同一档（同族短码不新造宽度）。
    # 轴要说清：这三格只服务**有 run_record 的那一族**（写方 T3 的回写源就是 run 进终态）。
    # 词表 `PLAN_LINK_SUBJECT_TYPES` 现在是**六值**（api_case/scenario/ui_case/adb_case/
    # functional_case/perf_case，schemas.py:290），而功能用例与压测**都没有 run_record**
    # （功能用例在计划里是人工执行，压测走 perf_run）⇒ 那两族挂进来时这三格恒为 NULL/0，
    # 不是「跑失败」。两族各有自己的真相处：功能用例的人工结论归 plan_functional_exec
    # （那张表的 docstring 明确「不往 plan_case_link 上塞列」，两条轴各留一处真相）；
    # perf_case 的「还在跑」归 perf_run —— 它在四枚 is_*_executing 里也没有对应位
    # （那四枚对齐的是 run_record.subject_type 的四域，压测不在其中）。
    last_report_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    last_status: Mapped[str | None] = mapped_column(String(24), nullable=True)
    issues_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)


PLAN_FUNCTIONAL_RESULTS: tuple[str, ...] = ("pass", "fail", "blocked", "skip")


class PlanFunctionalExec(ProjectScopedMixin, TimestampMixin, Base):
    """计划内功能用例的**当前执行结论**（D204；一条关联一行，重复执行覆盖）。

    为什么不像接口/场景那样 join run_record：功能用例在计划里是**人工执行**（点通过/
    不通过/阻塞/跳过），没有 run_record 可 join。MS 把结论写在 `test_plan_functional_case`
    行上（一份单行状态），我们沿用同一语义但**不往 plan_case_link 上塞列**——关联行是
    「挂了什么」的指针，结论是「跑成什么」的事实，两条生命周期不同的东西不混表
    （D183 步 2 的 docstring 已钉过「关联行不复制执行结论」）。

    - `link_id` 唯一：一条关联只有一个当前结论；历史在 plan_functional_exec_history
      追加（append-only，谁改过看得见）。
    - `result` 四值 pass/fail/blocked/skip：blocked/skip 在通过率口径里算「未通过」
      （`_functional_result` 一处解释），但列表行显示原值，不把「阻塞」谎报成「失败」。
    - `executed_by/executed_at`：谁在什么时刻给的结论（当前结论的写入方）。updated_at
      由 TimestampMixin 的 onupdate 负责，语义 = 「这条结论最后被改的时刻」。
    - 级联：摘挂（plan_link_delete）与删计划（plan_delete）同事务删净本表与历史表；
      删用例本体**不动**计划侧的关联/结论（快照 + 证据链，D183 同口径）。
    """

    __tablename__ = "plan_functional_exec"
    __table_args__ = (UniqueConstraint("link_id", name="uq_plan_functional_exec_link"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    plan_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    link_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    case_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    result: Mapped[str] = mapped_column(String(16), nullable=False)
    comment: Mapped[str | None] = mapped_column(Text, nullable=True)
    executed_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    executed_at: Mapped[datetime] = mapped_column(UtcDateTime(), nullable=False)


class PlanFunctionalExecHistory(ProjectScopedMixin, TimestampMixin, Base):
    """功能用例结论变更的 append-only 流水（D204）。

    每次 execute（含同值重复提交）都追加一行——「谁在什么时候改成了什么」是计划执行
    记录的最小可追责面。行不可变（没有任何 update/delete 服务）；级联只随关联/计划删。

    排序用 `seq`（每条关联内 1,2,3…）而不是 created_at：MySQL DATETIME 默认秒级精度，
    同一秒内的两次改判用时间戳分不出先后（D204 测试当场栽过），序号才是确定事实。
    """

    __tablename__ = "plan_functional_exec_history"
    __table_args__ = (Index("ix_plan_functional_exec_history_link_seq", "link_id", "seq"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    plan_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    link_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    case_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    seq: Mapped[int] = mapped_column(Integer, nullable=False)
    result: Mapped[str] = mapped_column(String(16), nullable=False)
    comment: Mapped[str | None] = mapped_column(Text, nullable=True)
    executed_by: Mapped[str | None] = mapped_column(String(36), nullable=True)


class PlanReport(ProjectScopedMixin, TimestampMixin, Base):
    """报告头 plan_report（D183 步 4）：一次快照的头部，此后**独立演化**。

    快照语义（§二 2，判据 2 的靶心）：plan_report_create 把「生成时刻的计划名/结论/计数」
    抄进本行与 plan_report_item，之后改用例、再执行 N 次、归档计划——**本行一个字节都不动**，
    读取路径没有任何重算（MS 同口径；MS 唯一的例外「按任务查实时进度」我们整块不做，
    §一 后置的「任务中心」那一行也说了计划侧只读进度，报告不是它的数据源）。

    与 §四 表格的**两条已裁偏差**（业主口径优先于表格措辞，记在这里防「顺手补列」）：

    1. **没有 `pass_threshold` 列**。§四 表格写「生成时抄通过阈值进报告」，但落不了地的
       原因 = **源列不存在**：`plan_record` 恰好九列（步 1 的 DDL 用例逐列钉着），没有任何
       阈值可抄；MS 的阈值来自它的计划配置表单，我们没有那一栏。凭空造一列
       `pass_threshold` = 「有 schema 没写入方」= 判据 1 白纸黑字禁的病，而本刀存在的意义
       正是不重犯它（§三 1/2/3）。要加阈值：先给 plan_record 加**可写的源列**（另一刀、
       另一个 §5 评审），再谈抄进报告。
    2. **「通过/未通过」这一展示轴整轴不做**。MS 的 pass/fail 报告态 = 通过率 ≥ 阈值，
       阈值没有 ⇒ 这一轴没有诚实的算法。存量的 `status` 列因此装的是步 3 的**四态展示态**
       词表（not_started/in_progress/completed/archived，_plan_display 现算后**抄成快照**）
       ——它是「生成那一刻计划处于什么态」的定格，不是会腐烂的第五态。

    逐列口径（判据 1 的正面清单；**生成时刻**那九格的写入方全部 = plan_report_create 一个函数，
    读取方逐列点名。R-1 T1 起这张表多了四格**非快照**列 —— run_info / components / 四路
    is_*_executing —— 它们的写入方是 T2/T3，逐列点名写在列旁注释里）：
    - `plan_id`：指向 plan_record.id，生成时抄（无外键纪律同 plan_case_link）。读方 =
      详情/列表的归属谓词 + **plan_delete 的级联**（与删计划同事务按 plan_id 删净，
      同 §四 那笔债在步 2 的还法——不补这条就是「计划没了、报告还在」的孤儿报告）。
      级联只按 plan_id，别的计划一根毫毛不许动（步 2 判断 3 同款断言）。
    - `name`：报告名。生成时写入（payload 给名，没给则抄计划名）；D210 起可经
      `plan_report_rename`（PATCH /plan-reports/{id}，perm testplan:report:update）改名——
      这是 MS `/reName` 的同位，**只写 name 一列**。快照冻结的是内容（status/七个计数/明细），
      标题是元数据；改标题不是重算，也不动任何证据。读方 = 列表/详情。
    - `status`：_plan_display 的定格值（四态展示态词表，唯一产出口 `services._plan_display`）。
      **两类行两种口径，由「谁建的这行」决定，不由列值判断**（R-1 T3 重定的口径，裁决 11③）：
      - 由 `plan_report_create` 建的**事后快照**行：生成时抄一次，此后**没有任何路径改它**。
        这是判据 2 的靶心 —— 读取路径现算它是被禁的（快照逐字节用例 + 变异 M-读路径现算）。
      - 由 `plan_execute` 建的**执行容器**行：每轮收尾（`services._finalize_report`）按现有
        事实现算刷一次，所以它会从 `not_started` 走到 `in_progress` / `completed`。这类行的
        存在意义就是「这批跑到哪了」，不刷它就是个永远停在投递那一刻的假数。
      两类行共用一列而不拆成两列：值域相同（都是那四态）、语义也相同（「按这些事实处于什么
      态」），只是**事实集合会不会继续增长**不同；拆列会让读取方必须先看是谁建的 ——
      而 `plan_report` 上没有那一格（刻意不加：区分靠的是 `run_info` 有没有值，见下方 T1 块）。
      读方 = 详情/列表。
    - `total/passed/failed/fake_error/cancelled/executed/executing`：生成时刻 plan_status 同款聚合的
      **副本**（同一份 _link_results/_link_result 算出来的，口径与步 3 逐字相同 = 判据 3）。
      整数组由生成路径一次写入；读方 = 详情/列表的汇总区。**不存 pass_rate/execute_rate/
      not_executed**：它们是这些计数上的纯函数（除法无独立信息），存两份 = 两份会各自
      漂移的真相——判据 3 要钉的是**口径逐字相同**，不是**列数相同**。
      `fake_error`（D325）与 passed/failed 同族：它是**结论计数**而不是派生数，所以必须落列
      ——不存它，一份只出误报的历史报告在读取时无处可报（total 与 passed+failed 之差既
      不能算成失败也不能算成未执行，那是把新造的结论悄悄折回旧两轴）。
      口径：executed = passed + failed + fake_error（结论四值里除 none 外各归一格，
      而 none 恰好等价于「没有终态 ⇒ 未执行」），于是
      total = passed + failed + fake_error + not_executed 恒成立——用例钉这条恒等式。
      `cancelled`（D363）与上面那族**不同轴**：它是 run 态计数而不是结论计数，被取消的 run
      既不在 passed/failed/fake_error 里也不进 executed，所以它不参与上面两个式子——恒等式
      仍是四项，加了 cancelled 那一项反而会把它算两遍。它必须存列：历史报告里「这几条是被
      取消的」这件事除了这一格无处可报（total − passed − failed 那个差额既不能算失败也不能
      算未执行，那正是 D363 要堵的折回）。取消仍留在 not_executed 里（未执行 = total − executed）。
    - `created_by/created_at/updated_at`：语义与 plan_record 同族。updated_at 的第二个写入方
      是 D210 的改名服务（只改 name）；0098 起 `summary`（报告总结）是第三个（只改 summary，
      写入方 = plan_report_update，Phase 1.2 接线）——它改的是**可编辑元数据**，与 name 同类，
      所以「内容列不可变」的判定族一直是 status + 七个计数 + 明细行，summary 从第一天起就不在
      这一族里（它没有可抄的源，不是副本，也就无从「漂」）。**内容列**仍无列外路径——
      「未改名/未写总结的行 updated_at ≡ created_at」仍是快照语义的断言
      （用例 test_generated_rows_are_immutable_stamp 从库侧逐行钉；D210 起该断言的
      口径是「改名与写总结之外没有任何路径动过内容」，改名用例单独钉「改名只动 name/updated_at」）。
      若业主判这列多余，删列与删那条断言是同一个提交。
    """

    __tablename__ = "plan_report"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    plan_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    # 生成时刻的展示态定格（PLAN_DISPLAY_STATUSES 四值词表；「通过/未通过」轴不做，见类 docstring）
    status: Mapped[str] = mapped_column(String(24), nullable=False)
    total: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    passed: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    failed: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    # D325：结论为误报的条数（0071 加列，历史行 server_default 0 = 当时确实没有误报这件事，
    # 不是「未知」。规则库当时不存在，0 是那段历史的真值）。
    fake_error: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    # D363：结论为被取消的条数（0079 加列，历史行 server_default 0 = 当时确实没有取消这件事）。
    # 与 executed 正交：取消不进已执行分子，所以这格不能由 passed/failed/fake_error 差额推出来。
    cancelled: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    executed: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    executing: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    # 0098：报告总结（人写的结论，MS 报告「报告总结」的同位）。这是**可编辑列**，
    # 与 name 同类（元数据），不属于上面那族「生成时刻聚合结果副本」——快照冻结的是
    # status + 七个计数 + 明细行，那九格有源可抄、重算会漂；总结在生成时刻根本没有源。
    # NULL = 还没人写过（≠ 空串「写过但清空了」）。写入方 = plan_report_update（Phase 1.2），
    # 读方 = 详情 / 报告预览 / 导出与分享正文。
    summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    # R-1 T1（0104）：报告不再只是事后快照，而是**执行容器**（计划 §R-1「报告即执行容器」）。
    # 下面三族都是新加列，全部不进「事后快照」那类行的冻结判定 —— 那九格（status + 七个计数
    # + 明细行）有源可抄、重算会漂；这几格在生成时刻根本没有源。
    #
    # **两类行怎么分（T3 落地后必须写清的口径）**：本表现在有两种行 —— `plan_report_create`
    # 建的**事后快照**，与 `plan_execute` 建的**执行容器**。区分靠 `run_info` 有没有值：
    # 只有投递路径会写 `run_info`（它是「这一次投递用了什么配置」），事后快照没有配置可抄
    # ⇒ 恒 NULL。这不是一列新加的 flag，也就不需要加列 —— 判定用的那格本身就是这行存在意义
    # 的一部分（有配置快照 ⇔ 由某次投递而生）。读侧要区分两类行时按 `run_info IS NOT NULL`，
    # 别按 name 后缀或 status 值猜。
    #
    # - `run_info`：投递那一刻的**运行配置快照** `{mode, resource_pool_id,
    #   resource_pool_name, retry_enable, retry_num, on_sample_error, env_map,
    #   report_type}`。**写方 = T3**（`plan_execute` 段 1 建容器时写一次，此后收尾不碰它 ——
    #   它是历史事实）。
    #   T1 这里原来写「写方 = T2」：那是 T1 当时的规划，而 T2 落地时明确**不建报告行**
    #   （它的提交在 plan_execute 里留了一段「本刀这一格恒 None」的注释，T3 接手时删掉了），
    #   所以按原句读代码会找一个不存在的写入方（裁决 6 点名要改的就是这两处）。
    #   每一格的取值依据写在 `services._run_info_snapshot` 旁边。计划级「上次运行配置」
    #   与它是两回事（前者是下次弹窗的默认值、会随人改，后者是当时用了什么），分开放。
    #   resource_pool_id / resource_pool_name：Task 4 起由 `plan_execute` 的 `_verify_pool`
    #   返回值写入（业主 2026-12-16 推翻计划 §10.1 第 2 条「不做资源池」，原裁定：本格预留、
    #   值恒 null；理由见 `docs/2026-12-16-r6-execution-config-design.md`）。env_map 仍恒 null
    #   （计划 §10.1 第 1 条裁定「不做批量环境映射」），列先留形。
    # - `components`：报告区块开关树。本期**没有配置 UI**（§10.1 第 3 条），写方 = T3 建报告时
    #   写死默认六段（overview/summary/functional/api/ui/perf，见 `services.PLAN_REPORT_COMPONENTS`）；
    #   读方 = 报告页按它隐藏区块。事后快照行不写这一格 ⇒ 恒 NULL，读侧回落同样六段。
    #   必须可空：`plan_report` 已有数据时加 NOT NULL 会让生成路径当场 500（§10.2 T1 风险条），
    #   读不到时前端回落默认六段。
    # - `is_*_executing`：四路执行中标记（api / 场景 / UI / 设备，对齐 run_record.subject_type
    #   的四域；**只有四路**，裁决 5 的依据：`_PLAN_RUN_SERVICES` 就四家，功能用例人工执行、
    #   压测不随计划投）。写方 = T3：投递时按类型置 True，每轮收尾按
    #   「本报告的 run 行里这一路还有没有 queued/running」**现算覆盖**（不是「记得清回去」），
    #   T8 兜底收敛。读方 = 报告页轮询与「还在跑」的措辞。存量行 = False 是真值：那一刻确实
    #   四路都没在跑。事后快照行永远 False —— 它是在执行结束之后生成的，没有「还在跑」。
    #   **对 updated_at 的影响与那条快照断言的口径**：这四格走 UPDATE，会把 updated_at 顶起来。
    #   T1 在这里留的预告是「test_d183_plan_reports 那条 updated_at ≡ created_at 从 T3 起必须
    #   排除被执行翻过标记的行」。**T3 实测不需要改那条断言**：它按**自己生成的那份报告 id**
    #   过滤（`WHERE id=:rid` / `report_id=:rid`，:716-718），而生成的快照行不是执行容器、
    #   收尾函数只按 report_id 刷投递建的那类行 ⇒ 它筛选到的行里根本不会出现被翻过标记的行。
    #   这不是绕过那条断言：断言的口径本来就是「生成路径产出的行不可变」，而 T3 的写侧
    #   从不碰生成路径产出的行（`_finalize_report` 只被 plan_execute 与终态通知带着自己建的
    #   report_id 调用）。将来若有人让收尾也去刷快照行，那条断言会红，那时才需要重定口径。
    run_info: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    components: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    is_api_executing: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False,
                                                   server_default="0")
    is_scene_executing: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False,
                                                     server_default="0")
    is_ui_executing: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False,
                                                  server_default="0")
    is_adb_executing: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False,
                                                   server_default="0")
    # 0135：触发方式（manual/schedule/agent，写入方 = 建报告行时按当前入口
    # `core.service.trigger_from_entry(ctx.entry)` 抄一次）。可空：存量行 = 「当时没记过」，
    # 读侧画「—」，不回填编默认值。
    trigger_mode: Mapped[str | None] = mapped_column(String(24), nullable=True)
    # 0135：执行容器报告的实际执行耗时（毫秒）。写入方 = `_finalize_report` 收尾时按本报告
    # 名下 run_record 的 min(started_at) → max(finished_at) 现算覆盖（幂等，只写实有值）；
    # 无 run 的报告（事后快照 / 仅人工功能用例）保持 NULL，读侧画「—」。
    elapsed_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)


class PlanReportItem(ProjectScopedMixin, TimestampMixin, Base):
    """报告明细 plan_report_item（D183 步 4）：一条关联行在生成时刻的结论副本。

    §三 3 那个环在这里闭合：MS 的「执行生成的报告里接口/场景明细行结果无写入方」（生成时
    显式置 null、全仓无 update）是**必须自己补**的环——本表的 result/executed/executing
    与 plan_report_create **同刀落地**：生成服务逐行算好再插，不写「以后接」的注释，
    用例证明「明细里的结果确实由生成路径写进去的、不是默认值」。

    - **不存「最近一次 run」这种指针**（无 run_id/last_run_id/last_exec_report_id 列）：
      run_record 同秒无确定全序（DATETIME 精度 0 + uuid 主键，步 3 判断 1 实测），
      「最近一条 run」选不出诚实的定义——不建一个定义不出选哪条的指针列（判据 1）。
      结论与计数（有无终态 / 终态里有无 failed·error / 生成时刻的通过失败计数）仍
      **与顺序无关**，词表与算法复用步 3 的 _link_result 与三组词表——两套判定 =
      两份会各自漂移的真相。
      **0108（S-2 / D683）另加一列 `dispatch_run_id`，它不是被禁的那一种**：禁的是
      「按某种排序规则从多条 run 里挑一条代表」，而这一列记的是「**这份报告作为执行容器，
      为这条关联投出去的那一条 run**」——投递那一刻直接观察到的事实，不需要任何选择规则。
      两条语义差在名字上，所以这一列刻意不叫 run_id（依据逐字写在 0108 的 docstring；
      反面清单那条断言因此原样成立，未被放宽）。
    - **关于 MS 的对照（2026-12-16 重跑取证，改掉本类原先那句错话）**：这里曾写
      「MS 报告明细那个『最近执行报告 id』指针字段在开源仓**永远为空**，照抄 = 抄一个
      说谎的指针」。两句都不成立，是我没量就抄下来的：
      ① MS v2.10 里**没有** `lastReportId`/`last_report_id` 这个字段
      （`grep -rn -e lastReportId -e last_report_id --include=*.java --include=*.xml --include=*.sql .`
      → 零命中；两条模式写成两个 `-e` 而不是「反斜杠竖线」的交替写法，因为这段文字住在普通
      docstring 里，那个反斜杠会让 Python 报 SyntaxWarning —— 别把它改回去），
      所以「那个字段永远为空」连指代对象都没有；
      ② MS 明细行上真正的那个指针叫 `reportId`，而且**有写入方**——
      `TestPlanExecuteService.java:176/217/261` 三处 `dto.setReportId(执行返回的 map.get(id))`，
      执行那一刻就地盖章，再随明细整体序列化成 blob 冻结进 `test_plan_report_content`。
      也就是说 MS 的做法与本列**同构**：都是「投递/执行那一刻记下那一条 run 的 id 并冻结」，
      都不靠排序挑代表。本刀的 `dispatch_run_id` 等于把它那份 blob 摊平成一行一列，
      并修掉它两个毛病：它的 blob 只覆盖被执行到的用例，其余走
      `ORDER BY start_time DESC LIMIT 1` 回退（**重看报告时会漂到后来那次执行**），
      而功能用例那一整类根本没有指针。
      教训与 §6.5 ⑦ 同一类：**「社区版是空壳/永远为空」这种话必须由一次 `grep`/`find`
      产出来，不能从台账自己的散文里抄** —— 这次抄来的还是本刀的反对理由。
    - 逐列：`report_id`（指向 plan_report.id，生成时写；读方 = 详情按 report_id 取明细 +
      plan_report_delete 级联删明细）；`link_id`（指向 plan_case_link.id，**证据链**：
      摘挂/删关联都不许断——MS 对「删了关联、报告还要自证当时结论」的同款处理。摘挂是
      link_delete/plan_delete 的事，它们**不许**动已生成的明细，用例钉这一点）；
      `subject_type/subject_id`（从关联行抄，明细按它可追溯回对象）；
      `subject_name/env_id`（生成时刻的快照副本——之后改用例名、改绑环境都不动这里）；
      `executed/executing/result`（生成路径现算后抄入的结论，词表同 LINK_RESULTS）。
    - `created_at/updated_at`：同 PlanReport 的诚实条款——行不可变（没有任何 update 路径），
      updated_at ≡ created_at 是「快照没被动过」的断言本身。
    - 唯一键 (report_id, link_id)：一份报告里一条关联只出现一次（uq_plan_report_item_report_link）。
      不学 MS 的「允许重复关联」半实现开关（§三 4）——我们 uq 直接钉死，语义说得出话。
    """

    __tablename__ = "plan_report_item"
    __table_args__ = (UniqueConstraint("report_id", "link_id", name="uq_plan_report_item_report_link"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    report_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    # 指向 plan_case_link.id 的证据链：没有外键（全库纪律），摘挂与已生成明细的互不动
    # 由用例钉（link_delete 不动报告明细、报告明细引用已消失的 link 仍可读）。
    link_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    subject_type: Mapped[str] = mapped_column(String(24), nullable=False)
    subject_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    subject_name: Mapped[str] = mapped_column(String(200), nullable=False)
    env_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    executed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="0")
    executing: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="0")
    # LINK_RESULTS 四值词表（none/passed/failed/fake_error，D325 加第四值），生成路径写入——本表的存在意义就是
    # 这一列有写入方（§三 3）。默认值 False/none 只是库级兜底，生成路径永远显式写值。
    result: Mapped[str] = mapped_column(String(16), nullable=False, default="none", server_default="none")
    # S-2（D683 / 迁移 0108）：这份报告**作为执行容器**为这条关联投出去的那一条 run。
    # 名字刻意不叫 run_id —— 那张表上被禁的是「按排序挑一条代表」（类注释第 2 条），
    # 而这一列不需要选择规则：它是投递那一刻观察到的事实。两条语义差在名字上。
    # 可空且**不回填**，NULL 读得出两句不同的真话：① 这份报告是事后快照（`plan_report_create`
    # 建的行，它不是任何一次投递的容器，本来没有「它那一次」）；② 这条关联根本没投出去
    # （功能人工执行 / 压测不随计划投 / handler 抛错那几条 —— 正是 PlanExecutionQueue
    # 类注释里「run_record 上永远不会有行」那几条）。回填或填空串都把两句抹平成一句谎。
    # 不建索引：唯一读路径是拿着已取出的明细行按主键取 run，没有查询按这列筛。
    # 指针不会悬空的物理前提：run_record 永久保留不删（taskcenter/services.py:472），
    # 保留期清理只搬 run_step_result / run_artifact 的明细。
    dispatch_run_id: Mapped[str | None] = mapped_column(String(36), nullable=True)


# R-1 T1（0104）：排队状态的词表。**只有这三值**，T3 是唯一的消费方，T8 的超时收敛把残留行
# 标 abandoned 之前先把这三格归零（计划 §10.2 T8）——所以 abandoned 不在这里，它归 T8 自己定义，
# 本刀不预留一个当下无人写入的值（那正是本文件开头列的「有 schema 没写入方」）。
PLAN_QUEUE_STATUSES: tuple[str, ...] = ("queued", "running", "done")


class PlanExecutionQueue(Base):
    """排队事实 `plan_execution_queue`（R-1 T1 / 0104）：一次投递 × 每个待执行行一条。

    这张表回答的是「我点下去的那批，还有几条没开始、分别是哪几条」，而 T1 写在这里的理由是**假的**
    （T3 修正，逐字理由见下）：那句「队列里的行在 worker 领走之前根本没有 run 行」不成立 ——
    `orchestration.enqueue`（scenario/orchestration.py）的顺序是 探 broker → `new_run` 建行
    （`new_run` 的 docstring 明写 status=queued）→ commit → `send_task`，也就是说**投递那一刻
    run 行就有了**、状态是 queued，worker 只是后来把它领走。所以「还有几条 queued」这件事
    `run_record` 其实答得了（`report_id=? AND status='queued'`）。
    这张表**仍然**该存在，但真实的理由是另外两条（T3 按这两条写实现）：

    ① **承载 run 行没有的投递级事实**：`run_mode` / `resource_id` / `num` / `execute_user`
       四格都是「这一次投递怎么排的」的属性，不属于任何一条 run（同一次投递的四条 run 共用
       一个 run_mode 与一个执行人，`num` 更是只在投递内有意义）。
    ② **记录根本没变成 run 的那些条目**：功能用例（人工执行）、压测（不随计划投）、
       handler 抛 ApiError 的那几条（无权限 / 回收站 / broker 不可达），它们在 `run_record`
       上**永远不会有行**。这才是「投了 8 条、只有 6 条有 run」这种真相的唯一藏身处 ——
       也是 T4 数进度时**不能**把「队列行数」与「run 行数」当两件事各数一遍的原因
       （同一批投递交代两次 = 进度条能超过 100%）。

    MS 的同位是 `TestPlanExecutionQueue`（报告创建即入队），粒度也是「一次投递 × 每个待执行行」
    而不是「每个用例一行」（裁决 2 的实测依据：那张表没有任何用例级外键）。

    逐列口径（列先行：T1 零写入方；**T3 落地后的实际分工** = `plan_execute` 段 1 建行
    （status=queued）+ 投递循环翻 running + `services._finalize_report` 收尾翻 done；
    读方 = T4 进度端点数 queued/running + T8 扫残留）：

    - `id`：uuid 主键。不学 `plan_follower` 那种复合 PK —— 那张表的身份天然是二元组，
      而这里一次投递会出 N 行、N 不固定，代理主键更诚实。
    - `plan_id` / `report_id`：两个指针都是 NOT NULL —— 一行的身份就是「某计划的某份报告里的
      这个坑」，缺任何一方这行就说不清自己在等谁。列名用 `plan_id` 不用 `test_plan_id`
      （`plan_id` 作为列声明全仓 **7 处**、`test_plan_id` **0 处** —— 这个数复现的命令是
      `grep -rcE "^    plan_id: Mapped" app/`（行首四个空格 = 类体里的列声明；少了行首锚定，
      本段这句自述会被自己数进去 ⇒ 8，别照抄那个数）；`plan_case_link.plan_id` 是先例；
      计划 §10.2 那行写 `test_plan_id` 是笔误，leader 裁决 §五 2 已裁）。
      **`report_id` 带索引**（`ix_plan_execution_queue_report_id`）：读者永远先按报告圈定这组行 ——
      T4 的进度端点按 report_id 数 queued/running（计划 §R-1 第 5 步返回
      `items[{link_id,…,last_report_id,issues_count}]`），T3 的收尾判定是「**同报告**还有没有
      queued/running」（§R-1 第 3 步），两者都是按 report_id 的范围扫。同族先例就是本文件下方
      `PlanReportItem.report_id`（`index=True`，0026 建、`test_d183_plan_reports.py` 钉着索引名）。
    - `link_id`（**0108 / S-2 / D683 加**）：这行等的到底是**哪条关联**（plan_case_link.id，无外键）。
      加它的理由不是「缺一列」，而是这张表今天**只能用位置表达**自己的身份：`num` 的口径是
      「与 `_plan_links` 的 ORDER BY 同序，第 N 行 = 第 N 条关联」，那是一个**靠两侧写法一致
      才成立的约定**，不是数据 —— 排序规则一改，队列行与关联行的对应关系就静默错位。
      S-2 要在收尾时把「这条关联 → 那次执行」盖到报告明细上，正需要一条**显式**的 link 身份：
      `run_record` 不认识关联行（`grep -c link_id app/modules/execution/models.py` = 0），而
      `plan.repeat_case` 开着时同一 subject 能在一个计划里挂多次（D292；`_plan_link_plan` 的
      `if taken_seqs and not plan.repeat_case` 反过来说明开启时重复挂合法），那时
      「按 report_id + subject_id 反查 run」会命中两条、答不出是哪条。owner 裁定
      （2026-12-16，三选一）：**把身份补在本来就认识关联行的这张表上**，不在有歧义的一侧猜。
      **可空**：存量行（开发库现查 0 条）是「没有 link 身份」时代的行，NULL 就是它们的真话；
      不写 NOT NULL 也避开「表有数据时加 NOT NULL 列 MySQL 给存量行塞空串」这个形状
      （0092/0104 同款规避；空串比 NULL 更像一条真 link）。新行由 `plan_execute` 段 1 恒填。
      **不建索引**：读它的路径永远先按 `report_id` 圈定（走已有的 `ix_plan_execution_queue_report_id`），
      判法与下面 `status` 那条同一条尺子。
    - `resource_id`：**T3 起写关联行的 subject_id**（被排队的那个对象）。列名的本义按 MS 的
      同位表就是这个：`TestPlanExecutionQueue.resourceId` 装被调度的对象 id，`runMode=SERAIL`
      的「同资源串行」正是按它互斥 —— 「资源」= 被调度的对象，不是「资源池」。
      T1 写这里的「资源池，本期恒 NULL（§10.1 第 2 条）」是**没有写入方时**的理解；
      留 NULL 确实落得了库（列可空），但那样这张表就答不出上面第 ② 条真理由里的
      「分别是**哪几条**」——进度端点得回 plan_case_link 绕一圈才说出是哪条。
      「在哪个池排队」是执行侧的另一个槽，不与本列冲突——那格**已经**有了：
      `plan_record.resource_pool_id`（0109，投递级配置的默认值）+ 投递快照 `run_info`，
      无需在本表补列（真做「项目级队列列表」再随 status 那条索引一起判）。
    - `run_mode`：`serial` / `parallel`。默认 serial 是存量与新建共同的诚实默认值——
      且 worker 是 `--pool=solo`（Windows 不支持 prefork，`app/worker.py:3`）⇒ 并行没有
      执行体来跑，与有没有资源池无关（design §2 / `docs/2026-12-16-r6-execution-config-design.md`）。
    - `num`：同资源内的取号，**没有库级默认**（与迁移逐字对齐）：拿号是 T3 的职责，
      漏填时静默给 0 会让整批取号全等 ⇒ 串行退化成「谁先被扫到谁先跑」。
      先例是 `plan_functional_exec_history.seq`（Integer NOT NULL 无库级默认）。
    - `execute_user`：点执行的人（app_user.id，无外键）。审计 + 「谁投的」在报告页要说得出话。
    - `status`：`queued/running/done`（词表 `PLAN_QUEUE_STATUSES`）。**只有这一格不建索引**，
      尺子与上一条 report_id 不同：status 是**三值低基数**列，且读者永远先按 report_id 圈定
      （T4 数一组的 queued/running、T3 查同报告是否还有未完成的），在一个已经只有「一次投递 ×
      用例数」行的范围内按低基数列再筛，索引选不出什么、只多付一次写代价；T8 的超时扫是全表扫，
      也用不上。真出现「跨报告按 status 的列表读」（目前没有，也不在 T2~T8 的清单里）再补。
    - `run_id`（**0108 / S-2 / D683 加**）：这行投出去的那条 run（run_record.id，无外键）。
      值来自投递循环里的 `item.run_id = str(out.run_id)`（`services.py` 那处早已把它拿在手
      上、今天只进 HTTP 出参、用完就丢）—— 加这列是**留下一个已经存在的事实**，不是新造
      一份真相。⚠ 但它与 `status` **不是一条 UPDATE**（我最初写成一条，是真链判据
      `test_g1_real_chain_stamps_the_pointer` 测出来的）：`status` 翻 `running` 要带
      `status == "queued"` 这个可变态前置，而 inline 下
      执行服务在 handler 内部就把 run 跑到终态、收尾经桥先把本行归 `done`，那条前置那时早已
      不成立 ⇒ 挂在它上面的 `run_id` 永远写不进去。观察事实不该挂可变态前置，详见
      `services.py` 投递循环那一段。
      **可空是这张表的既有分工**，也正是本类头部第 ② 条真理由的形状：功能用例（人工执行）、
      压测（不随计划投）、handler 抛 ApiError 的那几条（无权限 / 回收站 / broker 不可达）在
      `run_record` 上永远不会有行，它们的队列行 `run_id` 永远是 NULL。所以 NULL 在这里
      **读得出话**：「这条没投出去 / 还没投出去」—— 别把它当脏数据填掉。
      与 `report_id` 的分工：`report_id` 说「这行属于哪次投递」，`run_id` 说「这行的执行体是哪条」；
      一次投递出一组同 `report_id` 的行、各自指向不同 run，所以两列不能互相推出。
      **不建索引**：读方是「按 report_id 取这组的 (link_id, run_id)」（走已有索引）与
      「拿着已取出的明细行按 PK 取 run」，没有任何查询按本列筛（判法同 0085 `run_record.plan_id`、
      0106 那三列、0107）。指针不悬空的物理前提：`run_record` 永久保留不删
      （`taskcenter/services.py:472` 明写，保留期只搬明细）。
    - **不带 `project_id`**（全文件另外 8 张表都挂 `ProjectScopedMixin`，只有这张不挂）：
      这行的可达路径只有 `report_id`（→ plan_report 有 project_id）与 `plan_id`（→ plan_record
      有），项目隔离在 T4 的读路径上游就已经兑现（进度端点先验报告属于本项目）；在这张表上再存
      一份 project_id 就是**第二份需要同步的真相** —— 报告被搬项目（本仓没有这个动作）或
      plan/report 的 project_id 不一致时，这一格会独立说谎。日后真要做「项目级队列列表」，
      补列与补索引是同一条迁移，跟 status 那条一起判。
    - `created_at`：入队时刻。模型侧走 `UtcDateTime`（与 `TimestampMixin` 同型 ⇒ 出参带
      `+00:00`，与同族的 `plan_report` / `plan_record` 一致）。
      **不建 `updated_at`**：这张表的「什么时候开始跑的」由 `status` + run 行自己的
      `started_at` 回答，`updated_at` 只是一格没人读的时间戳（`plan_follower` 不建 updated_at
      是同一条判断）。
    - 无外键（全库纪律）、**不随报告删除级联删**：残留行是 T8 的输入，也是「这批为什么没收尾」
      的唯一账本。真正清行的时机归 T3/T8 定（另刀）。
    """

    __tablename__ = "plan_execution_queue"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    plan_id: Mapped[str] = mapped_column(String(36), nullable=False)
    # index=True → ix_plan_execution_queue_report_id：读者（T3 收尾判定 / T4 进度）永远先按
    # report_id 圈定这组行，与下方 PlanReportItem.report_id（0026 建索引）同一条口径。
    report_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    resource_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    # 0108：这行的显式关联身份 + 它投出去的那条 run。两列都可空且语义不同 ——
    # link_id 的 NULL 只属于存量（加列前入队的）行，新行恒填；run_id 的 NULL 是永久状态
    # （根本没变成 run 的那几条）。逐字依据见本类逐列口径的 link_id / run_id 两段。
    link_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    run_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    run_mode: Mapped[str] = mapped_column(String(16), nullable=False, default="serial",
                                          server_default="serial")
    num: Mapped[int] = mapped_column(Integer, nullable=False)
    execute_user: Mapped[str | None] = mapped_column(String(36), nullable=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="queued",
                                        server_default="queued")
    created_at: Mapped[datetime] = mapped_column(UtcDateTime(), nullable=False,
                                                 default=lambda: datetime.now(UTC))


class PlanComment(ProjectScopedMixin, TimestampMixin, Base):
    """计划评论 `plan_comment`（缺口②，2026-12-17）：两层嵌套（parent_id 为空 = 顶层）。

    形状照 defect/models.py:256 DefectComment 与 review/models.py:131 CaseReviewComment
    （仓里第三、第四份同形评论表）。本仓评论**按域分表**（functional_case_comment /
    case_review_comment / defect_comment / plan_comment），所以**不需要** MS 统一评论表的
    type 判别式（TestCaseCommentType.java）——表名本身就是类型。

    - `plan_id`：评论挂在哪个计划上（替代 review 的 review_id+case_id 二元归属）。
    - `reply_user_id`：回复某条评论时冗余记录被回复者（MS 的 reply_user）。不参与级联，
      只用于详情渲染「回复 @某人」；用户被删后悬空由前端按未知用户渲染（同 defect/review）。
    - `notifier`（MS 的 @ 提及结果）**不建**：富文本 @ 能力未落地，建了就是有列没写入方。
    - 删除父评论时应用层同事务删子评论（MS 同语义）；删计划时 `_purge_plan` 同事务按
      plan_id 删净本表（全仓零 ForeignKey，级联只能在应用层）。
    - 可见性 = `project_id` 显式过滤（ProjectScopedMixin），与计划本体同一道门。
    """

    __tablename__ = "plan_comment"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    plan_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    parent_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    reply_user_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    created_by: Mapped[str] = mapped_column(String(36), nullable=False)


# ── 0126：计划执行配置扩展（环境类型/环境组/并行模式/手动状态）与功能用例步骤级执行 ──
# 不往 plan_record / plan_functional_exec / plan_functional_exec_history 加列：三张表的列集是
# 既有 DDL 契约门逐列钉死的（test_d183_plan_crud / test_d183_plan_status / test_d204），
# 新增配置与步骤结果各自独立成表，存量行零回填、缺行 = 默认值（serial / JSON / 无手动状态）。
PLAN_EXECUTION_MODES: tuple[str, ...] = ("serial", "parallel")
PLAN_ENVIRONMENT_TYPES: tuple[str, ...] = ("JSON", "GROUP")
PLAN_MANUAL_STATUSES: tuple[str, ...] = ("prepare", "underway", "finished", "completed")


class PlanExecConfig(ProjectScopedMixin, Base):
    """计划执行配置（0126）。plan_id 主键：一计划一行，缺行等价于全默认值。

    - `execution_mode`：serial / parallel（词表 PLAN_EXECUTION_MODES）。写入方 = plan_create /
      plan_update（执行配置弹窗）；读方 = plan_execute（落进 plan_execution_queue.run_mode 与
      报告 run_info.mode）。
    - `environment_type`：JSON（各对象按环境字段自行取环境）/ GROUP（使用环境组统一环境）。
      写入方同上；读方 = plan_execute（GROUP 时按环境组解析出项目环境覆盖 scenario 关联行）。
    - `environment_group_id`：environment_group.id（无外键，写入时校验同项目存在）。
    - `manual_status`：手动状态 prepare/underway/finished/completed（MS 计划状态列）；NULL = 未设置，
      前端按实时现算状态展示。归档仍由 plan_record.archived 优先回答。
    """

    __tablename__ = "plan_exec_config"

    plan_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    execution_mode: Mapped[str] = mapped_column(
        String(16), nullable=False, default="serial", server_default="serial")
    environment_type: Mapped[str] = mapped_column(
        String(16), nullable=False, default="JSON", server_default="JSON")
    environment_group_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    manual_status: Mapped[str | None] = mapped_column(String(16), nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)


class PlanFunctionalDetailExec(ProjectScopedMixin, Base):
    """功能用例步骤级执行现场（0126）。link_id 唯一：一条关联一行，重复保存覆盖。

    MS 的 `test_plan_functional_case` 把步骤结果 JSON 存在用例关联行上；本仓的
    plan_functional_exec 列集被 D204 契约门钉死，所以另立本表存「实际结果 + 步骤四态」。
    - `actual_result`：整体实际结果（MS 限 500 字，服务层校验）。
    - `step_results`：JSON 数组 `[{index, result, actual_result}]`，result 复用
      PLAN_FUNCTIONAL_RESULTS 四值；index 对应 functional_case.steps 的行号（0 基）。
    """

    __tablename__ = "plan_functional_detail_exec"
    __table_args__ = (
        UniqueConstraint("link_id", name="uq_plan_func_detail_exec_link"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    plan_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    link_id: Mapped[str] = mapped_column(String(36), nullable=False)
    actual_result: Mapped[str | None] = mapped_column(Text, nullable=True)
    step_results: Mapped[list | None] = mapped_column(JSON, nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
