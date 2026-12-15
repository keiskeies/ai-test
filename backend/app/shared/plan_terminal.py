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

    `db` 刻意不标类型（duck-typed），不是漏写：本文件的 import 清单被
    `test_r1_t3_plan_report_container.py` 腿 D1 钉成「只有 logging + app.core」
    （契约 4 的传递闭包要求桥薄到底），加一句 `from sqlalchemy.ext.asyncio import
    AsyncSession` 或 `from __future__ import annotations` 都会把那条门弄红。
    代价要说清：mypy 因此看不见这里对 session 调的三件事（`begin_nested` /
    `commit` / `rollback`），类型检查帮不上忙 —— 顶上它们的是腿 C7b（savepoint
    回滚只吞自己的写）与腿 C8（savepoint 之外炸掉时 root rollback 救回 session）。
    改这三处调用时那两条腿就是类型检查的替身。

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
        # 收尾写的事务归**这座桥**，不归调用方，也不归路由投影层。两句都不是洁癖，是实测：
        # ① 投影层在这条路上物理不存在。`plan_run_terminal` 是 `http=None`，桥里调的是
        #    `spec.handler` 本体（不是 FastAPI 那层包装），所以 `core/service.py` 里 body
        #    分支那句 `await db.commit()`（:544）一次也不会执行。
        # ② 调用方也不替我们补。`_finalize_report` 只 flush（它得让 `plan_execute` 按条
        #    自己 commit），而五个调用点里有一个的整条腿**挂在 GET 上**
        #    （`settle_dead_run` 的四个自愈入口全是读端点，`core/service.py:609` 的 GET
        #    分支到 return 为止没有 commit）。不在此处提交的后果不是「报告晚一点刷新」：
        #    run 行已经 commit 成终态了，而报告那七个计数的 UPDATE 随 session 一起被丢弃、
        #    连一句 warning 都没有 —— 一份永远停在旧数字还标着「已跑完」的报告。
        #
        # 为什么用 savepoint 包住收尾，而不是「裸 handler + 出错时 rollback 调用方的」：
        # `db` 是**调用方的**，而 root rollback 会把它的状态一起清掉。害处当下可达 ——
        # `run_get` 调完 `settle_dead_run` 立刻读 `r.request_snapshot` / `r.assertions`
        # （execution/services.py:256-258），`scenario/engine/events.py` 的 publish 在通知
        # 之后还要 `_envelope(row)` 读 row.seq/payload/ts（:73）；在那两个位置 rollback
        # 等于把「报告数字旧」换成「详情页 500」。同仓 `events.py` 的 `replay_events`
        # 早为同一族事立过口径（D11：「在这里 rollback 等于替别人丢掉工作」）。
        # 本机实测（SQLAlchemy 2.1.8 / MySQL 8.4）：handler 抛 ⇒ savepoint 只回滚这次写，
        # 调用方那份没提交的写还在（脏对象没被过期），它已加载的**干净**对象也没被过期
        # （`_restore_snapshot` 只清被这次写碰过的行），下面那句 RELEASE + commit 照常。
        # 一条要说清的限度：`begin_nested()` 入口会先 flush 一次，而那次 flush 落在
        # SAVEPOINT **之前**（同仓 `core/versioning.py:92-97` 量的正是这件事）⇒ 调用方此刻
        # 若真有 pending，会被下面那句 commit 一起提交掉。五个调用点都排在
        # `await db.commit()` 之后（裁决 10），所以今天是空 flush —— 但这是现状，
        # 不是「永不捎带别人」的保证。别把这里当成可以随便提前 commit 的地方。
        # 显式拿句柄（不用 `async with`）是为了分清「炸在 savepoint 里面还是外面」，
        # 那决定了 root rollback 是该做（外面）还是绝不能做（里面）。
        #
        # 两条路必须分开处置，不能都落到最外面那个吞点里再一起收拾：handler 抛上来以后
        # 那个 `raise` 同样会被救场那层接住 —— 若「救 session」无条件挂在那层，「炸在
        # handler 里」这条腿也会被 root rollback 扫一遍，等于把这里花了整段注释排除掉的
        # 做法又装了回来（腿 C7b 量的就是这个回归）。反过来，只把 `sp.commit()` /
        # `db.commit()` 圈进救场也不够：`begin_nested()` 自己那次入口 flush 同样在
        # savepoint 之外（`core/versioning.py:92-97`），它炸完 session 一样是废的。
        # 所以用 `disposed` 记下「这次失败 savepoint 那一层已经处置过了」，救场只认这个
        # 事实、不猜异常是从第几句来的。
        disposed = False
        try:
            sp = await db.begin_nested()
            try:
                await spec.handler(spec.model.model_validate({"run_id": run_id}), ctx)
            except Exception:
                # 炸在里面：只回滚这次收尾写，调用方的写与对象一律不动，然后交给下面那个
                # 唯一的吞点（本文件只吞一处，形状门 D2 钉着）。**这里不做 root rollback**，
                # 理由见上面那段实测。sp.rollback() 自己炸时不置位 ⇒ 照样落到下面救场。
                await sp.rollback()
                disposed = True
                raise
            await sp.commit()  # RELEASE SAVEPOINT
            await db.commit()
        except Exception:
            # savepoint 护不住的四句：`begin_nested()` 入口那次 flush、handler 之外的一切、
            # `sp.commit()`、`db.commit()`。它们任一炸完，session 就是「不 rollback 再也没人
            # 能用」—— 中毒症状实测过（对一条 session 正在用的连接做 KILL 再 commit）：
            # 调用方之后每次查询抛 InvalidRequestError、每次 commit 抛 PendingRollbackError，
            # 只有 root rollback 救得回来。腿 C8 在本层造这个形状用的是「入口 flush 撞唯一
            # 约束」而不是 KILL —— 连接池开了 pool_pre_ping（core/db.py:74），KILL 会被池子
            # 静默换连接掩盖掉，在桥这一层量不到。
            # 可达性不用假想：COMMIT 恰好是 MySQL 会给 1205/1213/gone-away 的地方，
            # 而 `_finalize_report` 正是那种会在同一份报告上并发写多条 UPDATE 的收尾。
            # 这与上面「handler 抛时绝不 rollback」不矛盾：走到这里已经没有值得保的东西 ——
            # 调用方那份 pending（若有）本来就不可能再被提交了，留着只会让它变成一条
            # 离这里很远、看起来像另一个 bug 的 PendingRollbackError。
            if not disposed:
                try:
                    await db.rollback()
                except Exception:  # noqa: BLE001  收拾失败不许把旁路变成抛穿
                    pass
            raise
    except Exception:  # noqa: BLE001  裁决 4：旁路吞一切。真相（run 行）已在库里
        log.exception("计划报告收尾异常（已吞，run 终态已落库）：run=%s", run_id)
