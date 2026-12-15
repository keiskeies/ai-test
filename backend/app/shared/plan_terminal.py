"""R-1 T3：run 落终态后问一句「要不要收尾我这批所属的那份执行容器」（计划 §R-1 第 3 步）。

为什么放 `app/shared` 而不是各域直接 import testplan：契约 4
（`pyproject.toml` 的 `execution-forbids-app-modules`）禁止 `app.modules.execution` import
**任何** `app.modules`，且该契约是**传递**的 —— 就算本文件 import testplan、被执行调到的
那条腿同样红（台账 R28 写的执行核口径：execution = shared + stdlib + httpx + lxml）。
所以这里只做 REGISTRY 名字桥（照 `app/shared/plan_refs.py` 的形状），真正的实现在 testplan
注册的内部服务 `plan_run_terminal`（`http=None` ⇒ 不开路由，`tool=False` ⇒ 不进 Agent 工具箱）。

**唯一的吞点在**本文件的 `notify_plan_run_terminal`：`plan_refs` 未注册时选择 500，理由是
「注册顺序悄悄决定删除保护生不生效」不可接受。这里刻意相反（裁决 4 末句）——
**未注册或收尾抛错都只记 warning 后返回**。因为被通知的那一侧已经不是旁路了：run 行了，
一次已经跑完的执行没有理由因为「报告进度还没刷新」而失败。报告进度落后是可以修的，
把一次真实通过的执行报成 500 是会让人去查一个不存在的执行 bug 的。

吞点的数量是本文件的存在意义之一：**只有这里吞**。五个调用点（ui/adb 的 `_publish`、
scenario 的 `events.publish`、api 的 `_run_case_once`、execution 的 `settle_dead_run`）
都直接 `await` 本函数、自己不加 try/except —— 五处各吞一次 = 五份会各自漂移的容错口径，
而且其中任何一处写漏 `except` 时，异常就会把已经跑完的执行带崩（那正是这条桥要避免的事）。
"""
import logging

from app.core.registry import REGISTRY

log = logging.getLogger("testpilot")


async def notify_plan_run_terminal(db, run_id: str) -> None:
    """把「这条 run 落终态了」告诉计划域。绝不抛、绝不返回有意义的值。

    入参只要 `run_id`（裁决 8）：project_id / report_id / status 都在 run 行上，由接收端
    现读。让调用方抄一份事实进 payload 就是造第二份会漂的真相 —— 尤其 `status`，调用方
    抄一个、run 行另有一个时，读侧没有仲裁办法（执行侧的终态写点有十几处，漂几乎是必然）。

    `db` 用调用方**已 commit 之后**的同一个 session（裁决 10：通知必须在 commit 之后）。
    顺序颠倒的后果不是「报告慢一点」：收尾读的是 run 行与 plan_report_item，通知先跑就
    读到旧状态，算出来的七个计数是投递前的值，而它下面那几条 UPDATE 已经把这份报告标成
    「没有 queued/running 了」—— 一份永远停在旧数字还说着自己已经跑完的报告。
    """
    spec = REGISTRY.get("plan_run_terminal")
    if spec is None:
        # 未注册 = 装配问题（`app/main.py` 的 _SERVICE_MODULES 漏登记，或 worker 还没
        # create_app()）。run 是对的，所以只说一声，不炸。
        log.warning("plan_run_terminal 未注册，跳过报告收尾：run=%s", run_id)
        return
    try:
        from app.core.service import ServiceCtx

        # 新建一个 ctx，**不复用调用方的 ctx**（形状照 core/automation_sync.py:80 那条
        # 同进程桥的先例）。三个理由，第一条就足够定形状：
        # ① 五个调用点里有三个是事件漏斗（ui/adb 的 `_publish(db, bus, run_id, …)`、
        #    scenario 的 `events.publish(db, run_id, …)`）与 execution 的
        #    `settle_dead_run(db, rec)` —— 它们手上**只有一个 session，没有 ctx**
        #    （事件落库这一层不认识「谁」）。为了传一个 ctx 而把身份参数从四个调用点一路
        #    往下钻，改的是四个与本刀无关的签名。
        # ② 反过来就算有 ctx 也不该用：接收端刻意不做权限判定（裁决 8），那么 ctx 上的
        #    perms/entry 在这条路上没有任何作用 —— 带一个「看起来在起作用、实际没人读」
        #    的身份快照，是留给下一个读者的假线索。
        # ③ entry 填 "schedule" 是词表内三个值（http/agent/schedule，core/service.py:23）里
        #    唯一说得通的：这条路既不是人点的（http）、也不是 Pilot 调的（agent），而是
        #    系统自己收敛的旁路。词表外的值（比如随手写 "system"）会被 normalize_entry
        #    悄悄吸回 "http"，那才是查不出来的假身份。
        ctx = ServiceCtx(entry="schedule", user_id="", db=db)
        # 收尾写的事务归**这座桥**，不归调用方，也不归路由投影层。三句都不是洁癖，是实测：
        # ① 投影层在这条路上物理不存在。`plan_run_terminal` 是 `http=None`，桥里调的是
        #    `spec.handler` 本体（不是 FastAPI 那层包装），所以 `core/service.py` 里 body
        #    分支那句 `await db.commit()`（:544）一次也不会执行。
        # ② 调用方也不替我们补。`_finalize_report` 只 flush（它得让 `plan_execute` 按条
        #    自己 commit），而五个调用点里有一个的整条腿**挂在 GET 上**
        #    （`settle_dead_run` 的四个自愈入口全是读端点，`core/service.py:609` 的 GET
        #    分支到 return 为止没有 commit）。不在此处提交的后果不是「报告晚一点刷新」：
        #    run 行已经 commit 成终态了，而报告那七个计数的 UPDATE 随 session 一起被丢弃、
        #    连一句 warning 都没有 —— 一份永远停在旧数字还标着「已跑完」的报告。
        # ③ 用 savepoint 而不是「裸 handler + 出错时 rollback 调用方的 session」：
        #    `db` 是**调用方的**，而 rollback 会连带过期它手上已加载的 ORM 对象
        #    （本机实测：rollback 之后读一个普通属性抛 MissingGreenlet）。这个害处在本仓
        #    是**当下可达**的，不是理论：`run_get` 调完 `settle_dead_run` 立刻读
        #    `r.request_snapshot` / `r.assertions`（execution/services.py 的末尾两行），
        #    `scenario/engine/events.py` 的 publish 在通知之后还要 `_envelope(row)`
        #    读 row.seq/payload/ts —— 在那两个位置 rollback 等于把「报告数字旧」换成
        #    「详情页 500」。同仓 `events.py` 的 `replay_events` 早为同一族事立过口径
        #    （D11：「在这里 rollback 等于替别人丢掉工作」）。savepoint 的边界正好是这次
        #    收尾：出错时它只回滚自己那半截写，调用方的待提交写与已加载对象都不动
        #    （本机实测：调用方 pending 一条 + savepoint 内抛 ⇒ 外层 commit 后
        #    调用方那行在、坏那行不在，session 继续可用）。C7b 钉这一条。
        #    `begin_nested()` 在没有外层事务时自己起一个（五个调用点都排在
        #    `await db.commit()` 之后，正是这个状态，本机实测），所以下面那句 commit
        #    提交的就是这次收尾，不多不少。
        async with db.begin_nested():
            await spec.handler(spec.model.model_validate({"run_id": run_id}), ctx)
        await db.commit()
    except Exception:  # noqa: BLE001  裁决 4：旁路吞一切。真相（run 行）已在库里
        # 到这里不需要再收拾 session：`async with db.begin_nested()` 退出时已经把这次
        # 收尾写回滚干净（异常正是从它的 `__aexit__` 里重新抛出来的），
        # 调用方那条 session 因此始终可用 —— 这是选 savepoint 的主要理由，
        # 不是顺手省一句 rollback。C7b 钉的就是「抛完之后调用方还能 commit 自己的写」。
        log.exception("计划报告收尾异常（已吞，run 终态已落库）：run=%s", run_id)
