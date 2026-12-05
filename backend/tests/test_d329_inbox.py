"""D329（审计 A1）判据：站内信收件箱——出站订阅之外的那一半。

地基判据只有一条，其余全是它的推论：**没有订阅就没有站内信**（`emit_inbox` 挂在
`subscription_hooks._handle` 的订阅循环里、`if not subs: return []` 之后）。这条一旦被挪到
`object_event` 入口，第 2/4/7 条会同时变味而全绿——所以每条各钉一段后果。

**为什么处处要三个角色**：口径 ⑥ 把操作人从收件人里剔掉。两角场景（管理员订阅 + 管理员动手）
下「接收人收到」这件事根本不可能发生，于是「排除自己」与「一条都没写」两种实现都绿。
空断言最常见的一种成因不是断言写松了，是场景里没有可断的正例。

各条钉住的口径：

1. 没订阅 ⇒ 没有行（emit 挂在订阅循环里的唯一直接判据）。
2. **一人一行，与渠道数无关**（两个人 × 两个渠道 = 各 1 行）：emit 落进渠道循环就是 2 行。
3a. **站内信先于渠道发送落账**（口径 ⑤）。判据是「渠道收到 POST 的那一刻，按**另一条连接**读
    已经能读到行」——同一条连接读自己未提交的写恒真，那样写等于永远绿。
3b. 渠道回 500 之后行还在（后果面；与 3a 的分工见各自 docstring）。
4. 操作人自己没有行，同批的收件人有行。
5. 只看得见自己的行；别人的 id 递进来一律 404，且「别人的行」与「不存在的行」同码同 code。
6. 项目过滤真过滤，且 count 与列表同口径（不传＝跨项目）。
7. 三个写端点都回**还剩几条**未读；重复标已读不双扣；删已读行也回数。
8. 枚外 status 422 并列出合法值，不静默画一张空表。
9. 同秒落账的三行翻页不许跳条/重条。
10. DELETED 的行在对象**彻底删除**之后仍在，快照里的 id/标题还是那一刻的（口径 ④）。
11. 词表改名（0073）前后解出同一批人：解析器、迁移本体、回滚三段各一条。
12. `emit_inbox` 自身的三条：重复接收人只写一行、提不出 id 的快照不写、返回值＝写入条数。
13. 服务面在注册表里的形状（静态门，admin 头糊不住）。

直插 `NotifyInbox` / `NotifySubscription` 的用例（9、11、12 的靶子行）绕开主路是有意的：那几条
要的是「同一秒」与「改名**前**的旧值」，走主路都造不出来。走主路的形状在 1-7 已钉过。

11 的迁移腿在**模块级同步夹具**里跑 alembic（不是在 async 用例里）：seed 必须发生在 0072 建表
之后、0073 之前，而 session 夹具跑时库已在 head。它做完再升到 head，把库还原成别处期望的样子；
不 rollback 版本戳是因为 `_handle` 末尾会 commit，回滚会连别人推高的戳一起洗掉。
"""
from __future__ import annotations

import asyncio
import importlib.util
import json
import os
import uuid
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

import pymysql
import pytest
from alembic import command
from sqlalchemy import func, select

from app.core.db import new_id
from app.modules.notify.models import NotifyInbox
from app.modules.notify.subscription_hooks import _ASSIGNEE_KEY, SKIPPED_NOT_MEMBER, _resolve
from app.shared.localenv import require_env
from tests.test_d320_defect_events import _chan, _defect, _member, _proj, _sub
from tests.test_notify import FakeReceiver

_BASE = "/api/v1"
_INBOX = _BASE + "/notify-inbox"
# 从 backend/tests/ 往上两层 = backend/
_BACKEND = Path(__file__).resolve().parents[1]
_MIG0073 = _BACKEND / "migrations" / "versions" / "0073_receiver_vocabulary.py"
_OLD_TOKEN = "HANDLE_USER"
_NEW_TOKEN = "PROCESSOR"


# ——————————————————————— 公共小工具 ———————————————————————

async def _rows(session, uid: str) -> list[NotifyInbox]:
    """读某个人的盒子行。**直接 SELECT，不 rollback、不 expunge**。

    第一版这里写的是 `await session.rollback()` + 逐行 `expunge`，注释理由是「MySQL REPEATABLE
    READ 会让我停在旧快照上」。那个理由**不成立**，而且两个动作各自都有代价：

    - 不需要新快照：`app` 夹具把 `get_db` 覆盖成**同一个 `session`**（`conftest.py:136-137`），
      应用侧的写与本文件的读走同一条连接。自己事务里已提交的写本来就读得到，跨事务可见性
      根本不是这里的变量。真需要「另一条连接已提交而我读不到」那种判据的用例（3a）自己开连接。
    - `rollback()` **总会**过期身份图里的实例（与 `expire_on_commit=False` 无关，实测：
      有活跃事务时 rollback 之后同步读属性直接 MissingGreenlet）。而用例手里一直攥着
      `make_user` 返回的 `User` 对象，于是下一次 `p["third"][0].id` 就变成一次同步 lazy-load。
      `expunge` 更糟：对象脱离会话之后再读**未加载**的属性，抛的是 DetachedInstanceError。

    实测炸点形状（`_d329_run.log`）：`assert len(await _rows(session, third.id)) == 1` 里
    `_n_rows(...)` 先在参数求值**之前**跑完一次 rollback，`third.id` 才求值 ⇒ 报的是
    `SELECT app_user ... WHERE id=%s` 的 MissingGreenlet——与收件箱一行代码都不相干。
    """
    return list((await session.execute(
        select(NotifyInbox).where(NotifyInbox.receiver_id == uid)
        .order_by(NotifyInbox.created_at, NotifyInbox.id))).scalars().all())


async def _n_rows(session, uid: str, want: int) -> int:
    """等「盒子里至少 want 行」。**当前实现下它第一圈就该返回**：`object_event` 是
    `await _object_event_hook(...)`（`app/core/service.py:270`），钩子内联跑完才回响应，
    所以 `await _defect(...)` 返回时行已经在库里。

    那还留着轮询干什么：**它是一次可观察的哨**。真出现第二圈，说明发射点被挪成了后台任务
    （或 `emit_inbox` 的 commit 被合并进了外层事务），那时断言仍会对，但「发送在途」那类
    时序结论的前提就变了——与其让那种改动静默通过，不如留一个会绕圈的循环在这里。
    """
    for _ in range(50):
        n = len(await _rows(session, uid))
        if n >= want:
            return n
        await asyncio.sleep(0.01)
    return len(await _rows(session, uid))


async def _n_msgs(rec: FakeReceiver, want: int) -> int:
    for _ in range(50):
        if len(rec.received) >= want:
            break
        await asyncio.sleep(0.01)
    return len(rec.received)


async def _mine(client, h, **q) -> dict:
    r = await client.get(_INBOX, params=q or None, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def _unread(client, h, **q) -> int:
    r = await client.get(_INBOX + "/unread-count", params=q or None, headers=h)
    assert r.status_code == 200, r.text
    return int(r.json()["unread"])


async def _three(client, session, make_user, tag: str, *,
                 chan_type: str = "WEBHOOK", config: dict | None = None) -> dict:
    """一个项目 + 三个成员（boss 动手，mate/third 当收件人）+ 一个渠道。

    渠道一定建：订阅写入侧要求 `channel_ids` 非空（`subscription_services._check_required`），
    没渠道就 422——那会让用例在准备阶段红，而红的原因与判据无关。
    """
    boss, hb = await make_user(f"i{tag}boss", admin=True)
    mate, hm = await make_user(f"i{tag}mate")
    third, ht = await make_user(f"i{tag}third")
    pid = await _proj(client, hb, f"D329{tag}")
    for uid in (boss.id, mate.id, third.id):
        await _member(client, hb, pid, uid)
    if chan_type == "WEBHOOK" and config is None:
        raise AssertionError("WEBHOOK 渠道要给 url（用 FakeReceiver().url，别拼死端口）")
    cid = await _chan(session, f"c-i{tag}", ctype=chan_type, config=config or {})
    return {"boss": (boss, hb), "mate": (mate, hm), "third": (third, ht), "cid": cid, "pid": pid}


# ——————— 11 的迁移腿：库版本操作用同步夹具（理由见模块 docstring 末段） ———————

def _sync_url(url: str) -> str:
    return url.replace("+asyncmy", "+pymysql")


def _connect(url: str):
    u = urlsplit(_sync_url(url))
    return pymysql.connect(host=u.hostname, port=u.port or 3306, user=u.username,
                           password=u.password, autocommit=True,
                           database=u.path.lstrip("/"), connect_timeout=10)


# 迁移腿用**本文件私有的临时库**，不蹭 conftest 那个 session 库。两条理由：
# ① 迁移腿要把版本打到 0072（低于 head），而 session 的 `engine`/`app` 夹具假设库在 head；
#    文件里只有这一条用例需要降级，不值得让共用的 session 停在降级后的库上。
# ② 与并行会话撞名。conftest 的库名精确到**秒**（`conftest.py:28`），同一秒起跑的两个 pytest
#    会共用同一个 schema，其中一个的 `DROP DATABASE` 会把另一个刚建好的表清空——而 alembic
#    版本戳还在，于是对面那条会话的 `upgrade head` 会当成「表没了但戳是新的」重放整条链。
#    `_d329_run.log` 里「两条 Context impl 紧跟着 `Running upgrade -> 0001` + Table 'app_user'
#    already exists」就是这个形状（不是我 seed 写坏了，也不是 0072 建表语句写坏了）。
# 建库成本实测约 5 秒（整条 0001→0073 链），所以每次跑都用新名字，不留复用逻辑。
def _file_db() -> str:
    base = require_env("TP_DB_URL")  # 连接串只从环境/.env 读，与 conftest 同口径
    u = urlsplit(base)
    schema = "testpilot_d329_" + uuid.uuid4().hex[:8]
    conn = pymysql.connect(host=u.hostname, port=u.port or 3306, user=u.username,
                           password=u.password, autocommit=True)
    with conn.cursor() as cur:
        cur.execute("CREATE DATABASE IF NOT EXISTS " + chr(96) + schema + chr(96) +
                    " CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci")
    conn.close()
    return urlunsplit(u._replace(path="/" + schema))


def _drop_db(url: str, *, ok: bool) -> None:
    """删本文件私有库。`ok=False` 时**留着现场**并报错：

    夹具的 teardown 在测试断言**之后**才跑，所以「再升到 head」那一步失败会在库里留着旧值、
    而 pytest 仍显示这条通过——除非这里把它当成失败报出来。现场同理：红了就别把库删了，
    否则复盘时只剩一条断言消息，没有可查的行。
    """
    if not ok:
        raise AssertionError(
            f"0073 的迁移腿未全部通过，故意保留现场库：{url}")
    u = urlsplit(_sync_url(url))
    conn = pymysql.connect(host=u.hostname, port=u.port or 3306, user=u.username,
                           password=u.password, autocommit=True)
    with conn.cursor() as cur:
        cur.execute("DROP DATABASE IF EXISTS " + chr(96) + u.path.lstrip("/") + chr(96))
    conn.close()


def _alembic(url: str):
    from alembic.config import Config

    cfg = Config(str(_BACKEND / "alembic.ini"))
    cfg.set_main_option("script_location", str(_BACKEND / "migrations"))
    cfg.set_main_option("sqlalchemy.url", _sync_url(url))
    return cfg


def _stamp(url: str) -> str | None:
    """库里的 `alembic_version`——**每条迁移指令之后都要读它**。

    为什么这是必需的一步而不是保险：alembic 的 `upgrade()` 指向一个**已经在下游**的版本是
    **静默 no-op**（实测：0073 上 `upgrade "0072"` 返回 0、版本戳仍是 0073、什么都没跑）。
    我第一版正是把「降级到 0072」写成了 `upgrade`，于是被 0073 从来没跑过，而 seed 的那行
    旧值原样躺着——断言当场红是对的，但要红得说清是「迁移没跑」还是「迁移跑了没改对」。
    """
    conn = _connect(url)
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT version_num FROM alembic_version")
            rows = cur.fetchall()
    finally:
        conn.close()
    return rows[0][0] if rows else None


def _head() -> str:
    """迁移链的当前 head（**每次现算，不写死**）。

    这条夹具原先把 `upgrade head` 的期望戳写成 `"0073"`，于是 0074/0075/0076 一落地整条腿就在
    setup 阶段红（`upgrade head` 会一路跑到 0076，而 `_stamp` 拿 0073 去比）。这不是 0073 坏了：
    `_migrate` 那条「戳必须落在 expect」的判定是对的，错的是 expect 由人抄了一份链尾号。
    所以这里改成从 ScriptDirectory 读——同时它还是一道门：**出现第二个 head 就当场红**，
    因为那时 `upgrade head` 会跑两条分支，「跑完 0073」这件事不再是「升到 head」的同义词。
    """
    from alembic.config import Config
    from alembic.script import ScriptDirectory

    cfg = Config(str(_BACKEND / "alembic.ini"))
    cfg.set_main_option("script_location", str(_BACKEND / "migrations"))
    heads = ScriptDirectory.from_config(cfg).get_heads()
    if len(heads) != 1:
        raise AssertionError("迁移链有 " + str(len(heads)) + " 个 head（" + str(heads) +
                             "）：本夹具靠「升到 head」隐含「跑过 0073」，多分支时这个隐含不成立")
    return str(heads[0])


def _migrate(url: str, direction: str, rev: str, *, expect: str) -> None:
    """跑一条 alembic 指令，然后**验版本戳真的落到了 expect**。

    `direction` 只收 "upgrade"/"downgrade" 两个字面值：把 downgrade 误写成 upgrade 是这条
    用例唯一能悄悄绿过去的方式（见 `_stamp`），所以不让调用点自由拼字符串。
    """
    fn = {"upgrade": command.upgrade, "downgrade": command.downgrade}[direction]
    fn(_alembic(url), rev)
    got = _stamp(url)
    if got != expect:
        raise AssertionError(
            f"{direction} {rev} 之后版本戳是 {got}、期望 {expect}："
            "迁移根本没跑（alembic 对方向/顺序不符的目标是静默 no-op），"
            "后面的断言就会对着没动过的数据绿")


@pytest.fixture(scope="module")
def seeded_legacy() -> dict:
    """seed 一条**改名前**的订阅，然后升到 head——迁移的升级腿就跑在这条真行上。

    为什么不能拿 session 夹具里的真订阅当靶子：那是用改名**后**的代码写进去的，值天然是新
    词表，迁移在它上面永远绿（一条不需要改的行）。所以这里手工 seed `_OLD_TOKEN`，
    让「代码已改、库里还是旧值」这个线上真实状态出现在测试里。

    顺序：整链升到 head ⇒ downgrade 到 0072（表已存在、0073 已撤）⇒ seed ⇒ upgrade head
    （这一步才是被测的 0073）。每一步都验版本戳（`_stamp` 的理由）。
    库是本文件私有的（`_file_db`），用完即删，不碰 session 夹具那条链。

    head 由 `_head()` 现算：这条腿在 0073 之后又被 0074/0075/0076 顺带跑了一遍**真 up/down**，
    那是白赚的集成检查，但它成立的前提是「head 恰好只有一个」。
    """
    url = _file_db()
    top = _head()
    passed = False
    try:
        _migrate(url, "upgrade", "head", expect=top)
        _migrate(url, "downgrade", "0072", expect="0072")
        sid, pid, uid = new_id(), "seed-i11-proj", "seed-i11-user"
        conn = _connect(url)
        try:
            with conn.cursor() as cur:
                cur.execute(
                    "INSERT INTO notify_subscription (id, project_id, object_type, event,"
                    " channel_ids, receivers, enabled, created_at, updated_at)"
                    " VALUES (%s,%s,'DEFECT','ASSIGN','[]',%s,1,NOW(),NOW())",
                    (sid, pid, json.dumps([_OLD_TOKEN, uid, "CREATE_USER"])),
                )
        finally:
            conn.close()
        _migrate(url, "upgrade", "head", expect=top)
        # `head` 一起 yield 出去：测试体末尾还要「降级后再升一次」验可重放，那时必须升回
        # **同一个** head。再算一遍会让「夹具跑的是 0076、重放跑的是 0077」这种漂移看不见。
        yield {"id": sid, "project_id": pid, "user_id": uid, "url": url, "head": top}
        passed = True  # 只有测试体正常返回才走到这行；teardown 里的断言到不了这里
    finally:
        _drop_db(url, ok=passed)


def _receivers_of(row: dict) -> list:
    conn = _connect(row["url"])
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT receivers FROM notify_subscription WHERE id=%s", (row["id"],))
            raw = cur.fetchone()[0]
    finally:
        conn.close()
    return json.loads(raw) if isinstance(raw, (str, bytes, bytearray)) else raw


# ——————————————————————— 1. 地基 ———————————————————————

async def test_no_subscription_means_no_inbox_row(client, session, make_user) -> None:
    """三角色齐备、动手的是真缺陷、订阅一条不挂 ⇒ 谁都不该有行。"""
    # 渠道照样要建（订阅写入侧要求 channel_ids 非空，没渠道会在准备阶段 422），但这个 url
    # **永远不该被请求**：一条订阅都没挂 ⇒ `_handle` 在 `if not subs: return []` 就返回了。
    # 用端口 1 这个必然连不上的地址是故意的死端口——它同时是这条用例的正对照：将来有人在这条
    # 里挂了订阅，外呼会立刻连不上并红，而不是悄悄打到别人进程里的接收端。
    p = await _three(client, session, make_user, "1", config={"url": "http://127.0.0.1:1/hook"})
    await _defect(client, p["boss"][1], p["pid"], "这个项目什么都没订")
    await asyncio.sleep(0.2)  # 与 _quiet 同法：让出主路，别把时序写进断言
    for key in ("boss", "mate", "third"):
        assert len(await _rows(session, p[key][0].id)) == 0, key


# ——————————————————————— 2. 一人一行，与渠道数无关 ———————————————————————

async def test_one_row_per_receiver_regardless_of_channels(client, session, make_user) -> None:
    rec1, rec2 = FakeReceiver(), FakeReceiver()
    try:
        boss, hb = await make_user("i2boss", admin=True)
        mate, _hm = await make_user("i2mate")
        third, _ht = await make_user("i2third")
        pid = await _proj(client, hb, "D329多渠道")
        for uid in (boss.id, mate.id, third.id):
            await _member(client, hb, pid, uid)
        c1 = await _chan(session, "c-i2a", ctype="WEBHOOK", config={"url": rec1.url})
        c2 = await _chan(session, "c-i2b", ctype="WEBHOOK", config={"url": rec2.url})
        await _sub(client, hb, pid, "CREATE", [c1, c2], [mate.id, third.id])

        await _defect(client, hb, pid, "两个渠道两个人")
        assert await _n_rows(session, mate.id, 1) == 1, \
            "两个人两个渠道还该各 1 行：emit 在渠道循环之前，不在里面"
        assert await _n_rows(session, third.id, 1) == 1
        assert len(await _rows(session, third.id)) == 1
        assert len(await _rows(session, boss.id)) == 0, "操作人不在 receivers 里就不该有行"
        # 反向对照：外呼确实按渠道各发了一次——否则「只有 1 行」只是因为整条链路没跑
        assert await asyncio.gather(_n_msgs(rec1, 1), _n_msgs(rec2, 1)) == [1, 1]
    finally:
        rec1.stop()
        rec2.stop()


# ——————————————— 3a. 站内信在渠道发送**之前**已落账 ———————————————

async def test_inbox_row_is_committed_before_the_channel_call(client, session, make_user) -> None:
    """渠道收到 POST 的那一刻，另开一条 MySQL 连接数 `notify_inbox`：必须是 1。

    这是「emit 在渠道循环之前 + 自带 commit」唯一的直接证法，而且必须换连接读：用测试自己那条
    会话读自己未提交的写恒真（MySQL 的 READ COMMITTED 也照样看得见自己的未提交事务）。

    取证过程里推翻了我自己一开始的写法。原本打算「fake 回 500 ⇒ 行数还是 1」，那条**前提**是假的：
    `senders.send` 的签名承诺是永不抛（`senders.py:268`；HTTP ≥400 回 `ok=False`，`senders.py:188`），
    `_handle` 只在 `failures` 非空时上抛（`subscription_hooks.py:316`），而 `failures` 只在
    `senders.send` 自己抛异常时才填（`:220-221`）。HTTP 500 走不到上抛那条路 ⇒ 「故障 ⇒ 整段回滚」
    不存在，那条用例只会证明「500 不影响任何东西」。故障注入因此换成**时刻注入**。

    时刻从哪来：把 `rec.received` 换成一个 append 时开探针的 list 子类——假渠道的 handler 是
    **先 append 再写响应**（`test_notify.py:43-48`），所以探针正好落在「HTTP 请求已到达应用、
    响应尚未返回」这一格，而且是同步阻塞在那里读的（不是靠 sleep 撞窗口）。探针在**另一条 MySQL
    连接**上读：测试自己那条会话读自己未提交的写恒真，MySQL 允许事务看见自己的未提交事务，
    用它会永远绿。探针必须换线程跑（handler 线程本身就是另一个线程，主协程此刻被 await 挂住）。
    """
    seen: dict[str, object] = {}
    probe_url = os.environ["TP_DB_URL"]

    def _probe() -> None:
        try:
            conn = _connect(probe_url)
            try:
                with conn.cursor() as cur:
                    cur.execute("SELECT count(*) FROM notify_inbox")
                    seen["n"] = int(cur.fetchone()[0])
            finally:
                conn.close()
        except Exception as e:  # noqa: BLE001  探针坏了不许把响应卡死（下面按 n 缺失判红）
            seen["err"] = repr(e)

    class _TriggerList(list):
        """假渠道收到请求的那一刻开探针：读的是「发送在途」这一格，不是发送之后。"""

        def append(self, item) -> None:  # type: ignore[override]
            super().append(item)
            _probe()

    rec = FakeReceiver()
    try:
        p = await _three(client, session, make_user, "3a", config={"url": rec.url})
        await _sub(client, p["boss"][1], p["pid"], "CREATE", [p["cid"]], [p["mate"][0].id])
        rec.received = _TriggerList(rec.received)  # 换在订阅之后、发射之前

        await _defect(client, p["boss"][1], p["pid"], "发送在途")

        assert "err" not in seen, f"探针没跑起来：{seen.get('err')}"
        assert "n" in seen, "探针一次都没跑（append 挂钩失效 ⇒ 这条用例什么都没判）"
        assert seen["n"] == 1, (
            f"渠道收到 POST 那一刻盒子里有 {seen['n']} 行（应 1）："
            "emit 挪进渠道循环了，或它没自己 commit")
        assert len(rec.received) == 1
    finally:
        rec.stop()


# ——————————————— 3b. 渠道失败不影响盒子（口径 ⑤ 的后果面） ———————————————

async def test_failing_channel_leaves_the_inbox_row(client, session, make_user) -> None:
    """渠道 500 ⇒ 行还在、铃铛仍计数。

    与 3a 的分工：3a 判**顺序**（盒子先写），这条判**后果**（渠道结果不参与）。只留这条的话
    emit 放在渠道之后也绿；只留 3a 的话，将来给 `_handle` 加一句「渠道全失败就回滚」也没人拦。
    """
    rec = FakeReceiver(status=500)
    try:
        p = await _three(client, session, make_user, "3b", config={"url": rec.url})
        await _sub(client, p["boss"][1], p["pid"], "CREATE", [p["cid"]], [p["mate"][0].id])
        await _defect(client, p["boss"][1], p["pid"], "渠道 500")
        assert await _n_msgs(rec, 1) == 1, "反向对照：外呼真发生过（不是接收端根本没工作）"
        assert len(await _rows(session, p["mate"][0].id)) == 1
        assert await _unread(client, p["mate"][1]) == 1, "故障渠道不该让铃铛少一个数"
    finally:
        rec.stop()


# ——————————————————————— 4. 操作人被剔除，别人不受影响 ———————————————————————

async def test_operator_excluded_but_named_receivers_are_not(client, session, make_user) -> None:
    """口径 ⑥：解出来正是操作人的那格要被剔掉，具名收件人不该被剔。

    只断「boss 0 行」是空的——一个人都解出来时它也绿。所以同一批里必须有 mate 的**具名 id**
    （绝不该被 ⑥ 剔）：mate 有行 + boss 没行，才叫「剔掉了操作人」。

    顺带记一条本仓表达不出来的形状：`_check_required` 要求 `channel_ids` 非空
    （`subscription_services.py:107-112`），所以「纯站内信、不发任何外部渠道」的订阅建不出来。
    站内信跟着订阅走是这条口径的代价，写在模块 docstring，不是漏做。
    """
    rec = FakeReceiver()
    try:
        p = await _three(client, session, make_user, "4", config={"url": rec.url})
        await _sub(client, p["boss"][1], p["pid"], "CREATE", [p["cid"]],
                   [p["mate"][0].id, "CREATE_USER", "OPERATOR"])
        await _defect(client, p["boss"][1], p["pid"], "排除自己")
        assert await _n_rows(session, p["mate"][0].id, 1) == 1, "具名收件人必须有行（分母）"
        assert len(await _rows(session, p["boss"][0].id)) == 0, \
            "boss 同时是操作人、创建人与 OPERATOR，三个 token 解出的都是他 ⇒ 被 ⑥ 剔掉"
    finally:
        rec.stop()


# ——————————————————————— 5. 只看得见自己的行 ———————————————————————

async def test_scoped_to_caller_and_404_on_others(client, session, make_user) -> None:
    rec = FakeReceiver()
    try:
        p = await _three(client, session, make_user, "5", config={"url": rec.url})
        await _sub(client, p["boss"][1], p["pid"], "CREATE", [p["cid"]],
                   [p["mate"][0].id, p["third"][0].id])
        await _defect(client, p["boss"][1], p["pid"], "隔离靶子")
        assert await _n_rows(session, p["mate"][0].id, 1) == 1

        body = await _mine(client, p["mate"][1])
        assert body["total"] == 1 and len(body["items"]) == 1
        assert body["items"][0]["objects"][0]["name"] == "隔离靶子"
        assert body["items"][0]["operator_name"] == p["boss"][0].name, "正文要能说是谁干的"
        assert await _unread(client, p["mate"][1]) == 1
        assert (await _mine(client, p["third"][1]))["total"] == 1
        assert (await _mine(client, p["boss"][1]))["total"] == 0

        rid = (await _rows(session, p["mate"][0].id))[0].id
        other = await client.post(_INBOX + f"/{rid}/read", json={}, headers=p["third"][1])
        assert other.status_code == 404, other.text
        r = await client.delete(_INBOX + f"/{rid}", headers=p["third"][1])
        assert r.status_code == 404, r.text
        assert await _unread(client, p["mate"][1]) == 1, "别人的标读/删除都动不到我的行"
        # 「别人的行」与「不存在的行」必须同码同 code（能区分＝探测别人 id 的 oracle）
        ghost = await client.post(_INBOX + "/no-such-notification/read", json={},
                                  headers=p["mate"][1])
        assert ghost.status_code == 404, ghost.text
        assert ghost.json()["code"] == other.json()["code"], "两种 404 的 code 不一样＝探测 oracle"
    finally:
        rec.stop()


# ——————————————————————— 6. 项目过滤 ———————————————————————

async def test_project_filter_actually_filters(client, session, make_user) -> None:
    rec = FakeReceiver()
    try:
        p = await _three(client, session, make_user, "6", config={"url": rec.url})
        hb, hm = p["boss"][1], p["mate"][1]
        mate_id = p["mate"][0].id
        a = await _proj(client, hb, "D329过滤A")
        b = await _proj(client, hb, "D329过滤B")
        for pid in (a, b):
            await _member(client, hb, pid, mate_id)
            await _sub(client, hb, pid, "CREATE", [p["cid"]], [mate_id])
        await _defect(client, hb, a, "A 项目")
        await _defect(client, hb, b, "B 项目")
        assert await _n_rows(session, mate_id, 2) == 2
        assert await _unread(client, hm) == 2
        assert (await _mine(client, hm, project_id=a))["total"] == 1
        assert (await _unread(client, hm, project_id=a)) == 1
        assert await _unread(client, hm) == 2, "count 不传项目＝跨项目，与列表同口径（口径 ②）"

        r = await client.post(_INBOX + "/read-all", json={"project_id": a}, headers=hm)
        assert r.status_code == 200 and r.json()["count"] == 1, r.text
        assert await _unread(client, hm) == 1, "限定项目的 read-all 不许顺手清掉 B"
    finally:
        rec.stop()


# ——————————————————————— 7. 写端点回的是「还剩几条」 ———————————————————————

async def test_write_endpoints_return_remaining_unread(client, session, make_user) -> None:
    rec = FakeReceiver()
    try:
        p = await _three(client, session, make_user, "7", config={"url": rec.url})
        hb, hm = p["boss"][1], p["mate"][1]
        mate_id = p["mate"][0].id
        await _sub(client, hb, p["pid"], "CREATE", [p["cid"]], [mate_id])
        for t in ("计数靶子1", "计数靶子2", "计数靶子3"):
            await _defect(client, hb, p["pid"], t)
        assert await _n_rows(session, mate_id, 3) == 3
        rows = await _rows(session, mate_id)

        r = await client.post(_INBOX + f"/{rows[0].id}/read", json={}, headers=hm)
        assert r.status_code == 200, r.text
        assert r.json()["count"] == 2, "count 是标完之后的剩余（3-1=2），不是这次改动的条数"
        r = await client.post(_INBOX + f"/{rows[0].id}/read", json={}, headers=hm)
        assert r.json()["count"] == 2, "重复点同一条不该双扣"

        r = await client.delete(_INBOX + f"/{rows[0].id}", headers=hm)
        assert r.status_code == 200 and r.json()["count"] == 2, \
            "删掉一条已读：总条数少一条、未读不变，仍要回数（铃铛只认这个数）"

        r = await client.post(_INBOX + "/read-all", json={}, headers=hm)
        assert r.status_code == 200 and r.json()["count"] == 0, r.text
        assert await _unread(client, hm) == 0
        assert (await _mine(client, hm, status="READ"))["total"] == 2
        assert (await _mine(client, hm, status="UNREAD"))["total"] == 0
    finally:
        rec.stop()


# ——————————————————————— 8. 枚外 status ———————————————————————

async def test_illegal_status_is_rejected_not_ignored(client, make_user) -> None:
    _u, hu = await make_user("i8boss", admin=True)
    r = await client.get(_INBOX, params={"status": "unred"}, headers=hu)
    assert r.status_code == 422, r.text
    body = r.json()
    assert body["code"] == "invalid_status", body
    assert body["details"]["allowed"] == ["UNREAD", "READ"], \
        "422 要列出合法值，否则用户以为自己真的没有未读"
    # 合法值照放（含不传＝全部）：这条挡住「为了让上面那条绿而把 status 一律 422」
    assert (await client.get(_INBOX, params={"status": "UNREAD"}, headers=hu)).status_code == 200
    assert (await client.get(_INBOX, headers=hu)).status_code == 200


# ——————————————————————— 9. 同秒落账的翻页顺序 ———————————————————————

async def test_same_second_rows_page_without_gaps(client, session, make_user) -> None:
    boss, hb = await make_user("i9boss", admin=True)
    pid = await _proj(client, hb, "D329翻页")
    now = datetime.now(UTC).replace(microsecond=0)
    for i in range(3):
        session.add(NotifyInbox(project_id=pid, object_type="DEFECT", event="CREATE",
                                receiver_id=boss.id, operator_id=boss.id, operator_name=boss.name,
                                objects=[{"id": f"o{i}", "name": f"第{i}条"}],
                                created_at=now, updated_at=now))
    await session.commit()

    seen: list[str] = []
    for page in (1, 2, 3):
        body = await _mine(client, hb, page=page, size=1)
        assert body["total"] == 3
        assert len(body["items"]) == 1, f"第 {page} 页拿到 {len(body['items'])} 条"
        seen.append(body["items"][0]["objects"][0]["id"])
    assert len(set(seen)) == 3, f"同秒行翻页重复/遗漏：{seen}（created_at.desc() 之后的 id 二级序没了？）"


# ——————————————————————— 10. DELETED 的快照不随对象消失 ———————————————————————

async def test_deleted_object_keeps_its_snapshot(client, session, make_user) -> None:
    rec = FakeReceiver()
    try:
        p = await _three(client, session, make_user, "10", config={"url": rec.url})
        hb = p["boss"][1]
        await _sub(client, hb, p["pid"], "DELETED", [p["cid"]], [p["mate"][0].id])
        d = await _defect(client, hb, p["pid"], "会被回收的缺陷")
        r = await client.post(f"{_BASE}/defects/{d['id']}/delete",
                              json={"project_id": p["pid"]}, headers=hb)
        assert r.status_code == 200, r.text
        assert await _n_rows(session, p["mate"][0].id, 1) == 1
        row = (await _rows(session, p["mate"][0].id))[0]
        assert row.event == "DELETED"
        objs = row.objects if isinstance(row.objects, list) else json.loads(row.objects)
        assert [o["id"] for o in objs] == [d["id"]], "深链 id 必须在（对象行随后进回收站）"
        assert objs[0]["name"] == "会被回收的缺陷", "标题是那一刻的快照，不是事后现查"

        r = await client.post(f"{_BASE}/defects/{d['id']}/purge",
                              json={"project_id": p["pid"], "confirm_title": "会被回收的缺陷"},
                              headers=hb)
        assert r.status_code == 200, r.text
        assert len(await _rows(session, p["mate"][0].id)) == 1, "口径 ④：彻底删除不许销毁通知本身"
        assert await _unread(client, p["mate"][1]) == 1, "purge 之后铃铛上还该看得见这条"
    finally:
        rec.stop()


# ——————————————— 11. 词表改名：解析器 / 迁移升级 / 迁移回滚 ———————————————

async def test_rename_keeps_the_resolved_receiver_set(client, session, make_user) -> None:
    """改名之后 `PROCESSOR` 解出的就是改名前 `HANDLE_USER` 解出的那个人。

    为什么这条不能省：`_resolve` 对认不出的 token 走 `else: _add(tok)` 当**用户 id**
    （`subscription_hooks.py:197-198`），成员过滤再把它落成 `skipped_not_member`。
    所以「代码改了、库里旧值没 rewrite」的表征是**静默少发**：界面显示订着，通知一条不到。

    三段一起才算钉住：
    - 新 token 解出承办人（列名取自 `_ASSIGNEE_KEY`——改名时最容易漏的一处，它不在词表里）；
    - 旧 token 已不在词表（掉进 else ⇒ 被成员过滤点名）：这行挡住「两个名字都留在词表」那种
      等效实现，那种写法前一条也绿，而订阅页会画出两个重复的处理人选项。
    """
    rec = FakeReceiver()
    try:
        p = await _three(client, session, make_user, "11", config={"url": rec.url})
        items = [{"id": "d1", "name": "靶子", "created_by": p["boss"][0].id,
                  _ASSIGNEE_KEY["DEFECT"]: p["mate"][0].id}]
        new, _sk = await _resolve(session, p["pid"], "DEFECT", [_NEW_TOKEN], items, p["boss"][0].id)
        assert new == [p["mate"][0].id], \
            f"{_NEW_TOKEN} 没解出承办人（DEFECT 列={_ASSIGNEE_KEY['DEFECT']}）：{new}"
        old, sk = await _resolve(session, p["pid"], "DEFECT", [_OLD_TOKEN], items, p["boss"][0].id)
        assert old == [], "旧 token 还在词表 ⇒ 改名没生效，订阅页会画出两个重复的处理人选项"
        assert sk[SKIPPED_NOT_MEMBER] == [_OLD_TOKEN], \
            f"旧 token 要作为用户 id 被成员过滤点名，不是静默丢掉：{sk}"
    finally:
        rec.stop()


def test_migration_0073_rewrites_seeded_row_and_rolls_back(seeded_legacy: dict) -> None:
    """0073 的升级跑在真库真行上（模块夹具已 seed 一条改名前的订阅），随后验降级。

    `scripts/check_migration_down.py` 的判定是**整库快照差集**——纯 DML 的迁移在它眼里什么都没动
    （这是它设计上看不见的东西，不是它漏了）。所以这条才是 0073 的真判据：它同时挡住两种相反的
    错误，升级没改（线上＝静默少发）与降级没改回（回滚后旧代码同样静默少发）。
    """
    spec = importlib.util.spec_from_file_location("m0073", _MIG0073)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    assert mod._OLD == _OLD_TOKEN and mod._NEW == _NEW_TOKEN

    want_new = [_NEW_TOKEN, seeded_legacy["user_id"], "CREATE_USER"]
    got = _receivers_of(seeded_legacy)
    assert got == want_new, \
        f"upgrade 之后库里还是 {got}：迁移没改到这一行（线上＝界面显示订着、通知一条不到）"

    _migrate(seeded_legacy["url"], "downgrade", "0072", expect="0072")
    try:
        assert _receivers_of(seeded_legacy) == [_OLD_TOKEN, seeded_legacy["user_id"], "CREATE_USER"], \
            "downgrade 没把值换回来：手写 DML 不写在 downgrade() 里就是永久单向门"
    finally:
        # 再升一次不为「还原现场」（库是本文件私有的，夹具用完就删），为的是**升级腿可重放**：
        # 降级之后再升上来必须还是新词表，否则线上「回滚一版再升回来」会把订阅悄悄改回旧值。
        _migrate(seeded_legacy["url"], "upgrade", "head", expect=seeded_legacy["head"])
        assert _receivers_of(seeded_legacy) == want_new


# ——————————————— 12. 发射侧自身的三条不变量 ———————————————

async def test_emit_inbox_dedupes_and_needs_an_id(client, session, make_user) -> None:
    """`emit_inbox` 自己：重复接收人只写一行、提不出 id 的快照不写、返回值＝写入条数。

    第 2 条判的是「渠道数」那一维，判不到 receivers 内部重复——那是 `_resolve` 去重之外的第二道
    （`dict.fromkeys`）。为什么两处都要：同项目同事件的两条订阅（不同 receivers）解出的人可以
    重叠，那时 `_handle` 会对同一批人调 emit 两次。
    """
    from app.modules.notify.inbox_services import emit_inbox, snapshot_of

    boss, hb = await make_user("i12boss", admin=True)
    mate, hm = await make_user("i12mate")
    pid = await _proj(client, hb, "D329发射侧")
    await _member(client, hb, pid, mate.id)

    items = [{"id": "d1", "title": "只有 title"}, {"name": "没有 id 的对象"},
             {"id": "d2", "name": ""}]
    assert snapshot_of(items) == [{"id": "d1", "name": "只有 title"}, {"id": "d2", "name": ""}], \
        "快照留 id+name：缺陷载荷只有 title，要当 name；name 空仍保留（深链还在）；没 id 的丢掉"

    n = await emit_inbox(session, project_id=pid, object_type="DEFECT", event="CREATE",
                         items=items, receiver_ids=[mate.id, mate.id, ""],
                         operator_id=boss.id, operator_name=boss.name)
    assert n == 1, "重复接收人与空 id 都不该多写一行"
    assert await _unread(client, hm) == 1, "count 端点要能立刻看到刚写的那条"
    row = (await _rows(session, mate.id))[0]
    assert row.operator_name == boss.name and row.status == "UNREAD"

    n = await emit_inbox(session, project_id=pid, object_type="DEFECT", event="CREATE",
                         items=[{"name": "没有 id"}], receiver_ids=[mate.id],
                         operator_id=boss.id, operator_name=boss.name)
    assert n == 0, "提不出 id 的快照不写行（写了也点不动，还白占一个未读数）"
    assert int((await session.execute(
        select(func.count()).select_from(NotifyInbox)
        .where(NotifyInbox.receiver_id == mate.id))).scalar_one()) == 1


# ——————————————— 13. 服务面在注册表里的形状（静态门） ———————————————

def test_inbox_services_are_self_scoped_and_registered() -> None:
    """五条端点全是 `auth:self` + `dynamic_perm` + `tool=False`，且不新造权限点（口径 ①）。

    为什么值得静态钉：`auth:self` 一旦写成 `notify:inbox:read`，非管理员登录会 403，而所有 HTTP
    用例都用 admin 头跑 ⇒ 全绿。这条读注册表、不看响应码，admin 也糊不过去。
    """
    from app.core.registry import REGISTRY
    from app.main import _SERVICE_MODULES

    assert "app.modules.notify.inbox_services" in _SERVICE_MODULES, \
        "漏 import = 路由静默 404（test_notify 对 notify.service 同法钉过）"
    for name in ("notify_inbox_list", "notify_inbox_count", "notify_inbox_read",
                 "notify_inbox_read_all", "notify_inbox_delete"):
        sp = REGISTRY.get(name)
        assert sp is not None, f"{name} 没注册"
        assert sp.perm == "auth:self", f"{name} 的权限位是 {sp.perm}：见模块口径 ①"
        assert sp.dynamic_perm is True, f"{name} 少了 dynamic_perm"
        assert sp.tool is False, f"{name} 不该暴露给 agent 工具面"


# ———————————— D-快捷搜索：对象名（JSON 快照）与操作人两处，count 与列表同口径 ————————————

async def test_inbox_keyword_searches_object_name_and_operator(client, session, make_user) -> None:
    """搜索打的是「对象名 + 操作人」——用户找一条历史消息时记得的正是这两件事。

    钉四件：① 对象名在 JSON 快照里也能搜到（cast 成文本做包含，不是只搜列）；② 操作人可搜；
    ③ % / _ 当字面量；④ total 与 items 吃同一份条件（不同口径的话「共 N 条」会骗人）。
    """
    boss, hb = await make_user("i14boss", admin=True)
    pid = await _proj(client, hb, "D329搜索")
    now = datetime.now(UTC).replace(microsecond=0)

    def _row(name: str, op: str, i: int) -> NotifyInbox:
        return NotifyInbox(project_id=pid, object_type="DEFECT", event="CREATE",
                           receiver_id=boss.id, operator_id=boss.id, operator_name=op,
                           objects=[{"id": f"o{i}", "name": name}],
                           created_at=now, updated_at=now)

    session.add(_row("登录失败", "张三", 1))
    session.add(_row("支付超时", "李四", 2))
    await session.commit()

    def names(body: dict) -> list[str]:
        return sorted(i["objects"][0]["name"] for i in body["items"])

    hit = await _mine(client, hb, keyword="登录")
    assert names(hit) == ["登录失败"] and hit["total"] == 1

    by_op = await _mine(client, hb, keyword="李四")
    assert names(by_op) == ["支付超时"] and by_op["total"] == 1

    assert (await _mine(client, hb, keyword="%"))["total"] == 0     # 字面量，不是通配符
    assert (await _mine(client, hb, keyword="   "))["total"] == 2   # 全空白 = 不过滤
