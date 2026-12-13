"""G04 补口②③ 首批测试：`suite_unfiled_only` 列表谓词 + `POST /ui-suites/{id}/run` 套件执行。

实现是未提交工作区里的 G04 两刀（case_services 的套件轴未编组哨兵、suite_services 的
ui_suite_run、debug_services 抽出的共用体 _enqueue_case_run）——本文件只钉现状，一条实现
都不改。每条腿在 docstring 里说清「它在拦什么谎」，与 test_g04_ui_suite.py 同一写法。

①~⑥ 列表轴（补口②）：unfiled 谓词正反两向、同轴互斥静默取一（未编组优先，if/elif
   是设计不是疏忽——同函数 cursor/current 那条响亮 400 是反例，为什么不学它写在源码注释里）、
   双视图共用同一条 WHERE、可见性双透镜、回收态不吃 unfiled。
⑦~⑯ 执行轴（补口③）：名单按下那一刻现查且与 case_count 徽标同源、回收套件 409、
   不存在/跨项目同 404、空名单诚实回执、停用进 failed 不炸批、env 覆盖与各自环境、
   坏 env 在门口炸且零半批、缺权限 403 点名、名单新鲜度、写路径可见性。

执行腿全部跑在 celery 档 + 假 broker + send 间谍上（test_queue_split 先例）：run 行停在
queued、绝不真开浏览器；投递真相以 run_record 行为准，spy 只做旁证。
"""
from __future__ import annotations

import time
from typing import Any

import pytest
from httpx import AsyncClient

_STEPS = [{"id": "open1", "type": "open", "input": "/ui/home"}]
# 两步用例：指令视图的 total（步数）与 case_total（用例数）必须分得开，一步用例两数恒等，
# 「case_total 是不是抄了 total」这种谎就得靠两步用例来拆穿。
# input 步的 _gate 门要 element_id 或 inline_locator（commands.py 的词表），用后者免造元素。
_STEPS2 = [{"id": "open1", "type": "open", "input": "/ui/home"},
           {"id": "t1", "type": "input",
            "inline_locator": {"type": "css", "value": "#q"}, "input": "x"}]


async def _setup(client: AsyncClient, make_user, tag: str):
    boss, hb = await make_user("srboss" + tag, name="赵老板")
    pid = (await client.post("/api/v1/projects", json={"name": "srt" + tag}, headers=hb)).json()["id"]
    return boss, hb, pid


async def _mk(client: AsyncClient, h, pid, name, **kw) -> dict[str, Any]:
    r = await client.post("/api/v1/ui-suites", json={"project_id": pid, "name": name, **kw}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _suite_list(client: AsyncClient, h, pid) -> dict[str, Any]:
    r = await client.get("/api/v1/ui-suites", params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def _case(client: AsyncClient, h, pid, name, **kw) -> dict[str, Any]:
    r = await client.post("/api/v1/ui-cases",
                          json={"project_id": pid, "name": name, "steps": list(_STEPS), **kw}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _case_get(client: AsyncClient, h, pid, cid) -> dict[str, Any]:
    r = await client.get("/api/v1/ui-cases/" + cid, params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def _case_delete(client: AsyncClient, h, pid, cid):
    return await client.post("/api/v1/ui-cases/" + cid + "/delete", json={"project_id": pid}, headers=h)


async def _list(client: AsyncClient, h, pid, **params):
    return await client.get("/api/v1/ui-cases", params={"project_id": pid, **params}, headers=h)


async def _move_out(client: AsyncClient, h, pid, cid) -> None:
    """移出套件 = suite_id=None + suite_set=True（None 不带声明位是「不改」不是「清空」）。"""
    r = await client.patch("/api/v1/ui-cases/" + cid,
                           json={"project_id": pid, "suite_id": None, "suite_set": True}, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["suite_id"] is None


async def _disable(client: AsyncClient, h, pid, cid) -> None:
    r = await client.patch("/api/v1/ui-cases/" + cid,
                           json={"project_id": pid, "enabled": False, "steps_set": False}, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["enabled"] is False


async def _run(client: AsyncClient, h, sid, pid, **body):
    return await client.post("/api/v1/ui-suites/" + sid + "/run",
                             json={"project_id": pid, **body}, headers=h)


async def _env(client: AsyncClient, h, pid, name: str) -> str:
    r = await client.post("/api/v1/envs", json={
        "project_id": pid, "name": name + str(time.time_ns() % 10**6),
        "config": {"vars": [["base_url", "http://127.0.0.1:9/"]]}}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _run_rows(conn, pid) -> dict[str, tuple[str, str | None]]:
    """run_record 按 run_id 索引：id 是 uuid4（不单调），「名单顺序」的核对锚是回执里的
    run_ids（循环 append，天然就是 roster 序），DB 行只做旁证——rid → (subject_id, env_id)。"""
    from sqlalchemy import text

    r = await conn.execute(
        text("SELECT id, subject_id, env_id FROM run_record WHERE project_id = :p"),
        {"p": pid})
    return {str(a): (str(b), str(c) if c is not None else None) for a, b, c in r.all()}


def _subjects(rows: dict[str, tuple[str, str | None]]) -> set[str]:
    return {sid for sid, _e in rows.values()}


class _SendSpy:
    """假 Celery 客户端：只记 send_task，不碰 broker（test_queue_split 同族）。"""

    def __init__(self) -> None:
        self.calls: list[tuple[str, tuple]] = []

    def send_task(self, name, args=None, queue=None, **kw):
        self.calls.append((name, tuple(args or ())))
        return object()


@pytest.fixture()
def spy_run(monkeypatch):
    """celery 档 + 假 broker + 投递间谍：套件执行腿的确定性底座。

    留在 inline 档会 asyncio.create_task(amain_ui_run) 真起浏览器；celery 档下 broker
    探针被换成 True、send_task 被 spy 截住，run 行停在 queued——断言全在 run_record 上，
    不赌任何执行器。
    """
    from app.core.config import get_settings
    from app.modules.ui_test import debug_services as dbg

    spy = _SendSpy()
    monkeypatch.setattr(get_settings(), "exec_mode", "celery", raising=False)
    monkeypatch.setattr(dbg, "_celery_client", lambda: spy)

    async def _alive() -> bool:
        return True

    monkeypatch.setattr(dbg, "_broker_alive", _alive)
    return spy


# ══════════════════════ ①~⑥ 列表轴：suite_unfiled_only ══════════════════════


async def test_unfiled_only_finds_unfiled_not_filed(client: AsyncClient, make_user) -> None:
    """① suite_unfiled_only=true 命中未编组用例，不命中已编组的。

    拦的谎：谓词写反（IS NOT NULL——「未编组」筛出一堆已编组的）；参数根本没接进
    WHERE（flag 是个装饰位，筛不筛一个样）。
    """
    _, h, pid = await _setup(client, make_user, "UF1")
    s = await _mk(client, h, pid, "甲组")
    u1 = await _case(client, h, pid, "未编1")
    u2 = await _case(client, h, pid, "未编2")
    f1 = await _case(client, h, pid, "已编1", suite_id=s["id"])

    r = await _list(client, h, pid, suite_unfiled_only=True)
    assert r.status_code == 200, r.text
    ids = {i["id"] for i in r.json()["items"]}
    assert ids == {u1["id"], u2["id"]}, "未编组视图只该有没进过任何套件的用例"
    assert f1["id"] not in ids, "已编组用例混进了未编组视图（IS NULL 写反或没接谓词）"
    # 「共 N 条」口径：total 只在页码模式填（键集路径 None 键整个摘掉，D47-b），
    # 且与 items 吃同一条 WHERE——unfiled 谓词漏进 COUNT 这里就会先红。
    rp = await _list(client, h, pid, suite_unfiled_only=True, current=1)
    assert rp.json()["total"] == 2, "unfiled 的 total 与行集不同数（COUNT 没吃同一句谓词）"


async def test_filed_case_found_via_suite_id_not_unfiled(client: AsyncClient, make_user) -> None:
    """② 反向：suite_id=X 命中 X 组成员且仅命中；不带任何套件参数则全给。

    拦的谎：elif 被改成永不分支（suite_id 白筛，未编组的也混进「甲组」列表）——
    与①是同族缺陷的两个方向，各钉各的。
    """
    _, h, pid = await _setup(client, make_user, "UF2")
    s = await _mk(client, h, pid, "甲组")
    u1 = await _case(client, h, pid, "未编1")
    f1 = await _case(client, h, pid, "已编1", suite_id=s["id"])
    f2 = await _case(client, h, pid, "已编2", suite_id=s["id"])

    r = await _list(client, h, pid, suite_id=s["id"])
    assert r.status_code == 200, r.text
    assert {i["id"] for i in r.json()["items"]} == {f1["id"], f2["id"]}, \
        "suite_id 视图混进了未编组用例，或漏了组内用例"
    rp = await _list(client, h, pid, suite_id=s["id"], current=1)
    assert rp.json()["total"] == 2

    r2 = await _list(client, h, pid, current=1)
    assert r2.status_code == 200 and r2.json()["total"] == 3, "不带套件参数 = 两轨全给"
    assert u1["id"] in {i["id"] for i in r2.json()["items"]}


async def test_suite_axis_conflict_resolves_unfiled_silently(client: AsyncClient, make_user) -> None:
    """③ suite_id 与 suite_unfiled_only 同时到场 → 未编组赢，HTTP 200，不 400。

    拦的谎：把同轴互斥改成 AND 语义（elif 被写成 if）——两条谓词叠加后「既在组里又不在
    组里」恒空集，页面上「未编组 + 某个组」一起点会筛出一张空表；或反过来 suite_id 赢
    （if/elif 顺序被翻转，未编组节点从此点开看到的是某个组的成员）。
    静默取一是现行设计（与模块轴 unfiled_only/module_id 的 if/elif 逐字同族），这里钉现状。
    """
    _, h, pid = await _setup(client, make_user, "UF3")
    s = await _mk(client, h, pid, "甲组")
    u1 = await _case(client, h, pid, "未编1")
    f1 = await _case(client, h, pid, "已编1", suite_id=s["id"])

    r = await _list(client, h, pid, suite_id=s["id"], suite_unfiled_only=True)
    assert r.status_code == 200, "同轴冲突被改成了响亮 400？现行口径是静默取一"
    ids = {i["id"] for i in r.json()["items"]}
    assert ids == {u1["id"]}, f"冲突时该未编组赢，实际 {ids}"
    assert f1["id"] not in ids


async def test_command_view_shares_unfiled_where_and_counts_match(client: AsyncClient, make_user) -> None:
    """④ view=command + suite_unfiled_only 照常生效；case_total == 场景视图 total；
    total 是步数（用例各 2 步 → 2 条用例 4 步，两个数必须分得开）。

    拦的谎：command 路径没吃同一条筛选语句（指令视图把已编组的也摊了进步数）；
    case_total 抄了 total（步数冒充用例数，「同一数据两种视图计数一致」的验收句就假了）。
    """
    _, h, pid = await _setup(client, make_user, "UF4")
    s = await _mk(client, h, pid, "甲组")
    await _case(client, h, pid, "未编1", steps=list(_STEPS2))
    await _case(client, h, pid, "未编2", steps=list(_STEPS2))
    await _case(client, h, pid, "已编1", suite_id=s["id"], steps=list(_STEPS2))

    scene = await _list(client, h, pid, suite_unfiled_only=True, current=1)
    assert scene.json()["total"] == 2
    cmd = await _list(client, h, pid, suite_unfiled_only=True, view="command")
    assert cmd.status_code == 200, cmd.text
    assert cmd.json()["case_total"] == 2, "指令视图用例数 ≠ 场景视图 total（两视图没共用 WHERE）"
    assert cmd.json()["case_total"] == scene.json()["total"]
    assert cmd.json()["total"] == 4, "total 该是步数（2 用例 × 2 步），case_total 抄 total 的谎在这里拆穿"
    # 反向确认：command 也认 suite_id
    cmd2 = await _list(client, h, pid, suite_id=s["id"], view="command")
    assert cmd2.json()["case_total"] == 1 and cmd2.json()["total"] == 2


async def test_unfiled_list_dual_lens_member_hides_others_private(client: AsyncClient, make_user) -> None:
    """⑤ 可见性双透镜：同一句 suite_unfiled_only，PROJECT_ADMIN（创建者）3 条全见；
    MEMBER 只见 public + 自己的私有条；两副透镜下列表 total 与指令视图 case_total 各自相等。

    拦的谎：列表 WHERE 里的 visible_clause 被摘（成员看见别人藏的私有用例）——
    同一句谎同时污染「共 N 条」和行集，所以两视图的数一起钉。
    """
    _, h, pid = await _setup(client, make_user, "UF5")
    await _case(client, h, pid, "公开")
    priv_boss = await _case(client, h, pid, "老板私有", project_public=False)
    member, hm = await make_user("srmember", name="钱成员")
    assert (await client.put(f"/api/v1/projects/{pid}/members/{member.id}",
                             json={"role_code": "MEMBER"}, headers=h)).status_code == 200
    priv_me = await _case(client, hm, pid, "成员私有", project_public=False)

    ra = await _list(client, h, pid, suite_unfiled_only=True, current=1)
    admin_items = {i["id"] for i in ra.json()["items"]}
    assert len(admin_items) == 3 and ra.json()["total"] == 3, "PROJECT_ADMIN 透镜：公开+双方私有全见"

    rm = await _list(client, hm, pid, suite_unfiled_only=True, current=1)
    mem_items = {i["id"] for i in rm.json()["items"]}
    assert priv_boss["id"] not in mem_items, "成员看见了老板藏起来的私有用例（visible_clause 被摘）"
    assert priv_me["id"] in mem_items, "自己的私有用例必须自己看得见（owner 分支不许被砍）"
    assert rm.json()["total"] == 2 == len(mem_items), "total 与行集各说各话"

    # 双视图共用 WHERE 在两副透镜下都成立
    assert (await _list(client, h, pid, suite_unfiled_only=True, view="command")).json()["case_total"] == 3
    assert (await _list(client, hm, pid, suite_unfiled_only=True, view="command")).json()["case_total"] == 2


async def test_unfiled_does_not_count_recycled_cases(client: AsyncClient, make_user) -> None:
    """⑥ 回收掉的用例不进 suite_unfiled_only（回收是视图轴，两轴可叠加各管各的）。

    拦的谎：status 谓词被摘（回收站里的未编组用例混进列表，「共 N 条」虚高）；
    或反过来 unfiled 把 status 轴吃掉（recycled=true + unfiled 反而查不到东西）。
    """
    _, h, pid = await _setup(client, make_user, "UF6")
    u1 = await _case(client, h, pid, "未编1")
    u2 = await _case(client, h, pid, "未编2")
    assert (await _case_delete(client, h, pid, u1["id"])).status_code == 200

    r = await _list(client, h, pid, suite_unfiled_only=True)
    assert {i["id"] for i in r.json()["items"]} == {u2["id"]}, "回收掉的用例还挂在未编组列表里"
    rp = await _list(client, h, pid, suite_unfiled_only=True, current=1)
    assert rp.json()["total"] == 1
    r2 = await _list(client, h, pid, suite_unfiled_only=True, recycled=True)
    assert {i["id"] for i in r2.json()["items"]} == {u1["id"]}, "回收站轴被 unfiled 吃掉（if/elif 串了轴）"


# ══════════════════════ ⑦~⑯ 执行轴：POST /ui-suites/{id}/run ══════════════════════


async def test_suite_run_enqueues_roster_and_matches_badge(client: AsyncClient, make_user, conn,
                                                           spy_run) -> None:
    """⑦ 正常套件：enqueued == 列表页 case_count 徽标 == GET ?suite_id= 行数（同源三处必须真数到
    同一个数）；run 行逐条落 queued、行序 = 列表序（order_by id）；failed 空；回执 enqueued==len(run_ids)。

    拦的谎：名单谓词与徽标不同源（徽标说 4 条、按下按钮跑了 5 条或 3 条）；忘了套件谓词
    把全项目都跑了；回收组内用例也被跑掉（roster 的 status==normal 被摘）。
    回收组内用例特意放进本套件：roster 与徽标对「回收」的等价口径（==normal vs !=recycled）
    在这里被同一把尺量。
    """
    _, h, pid = await _setup(client, make_user, "RUN7")
    s = await _mk(client, h, pid, "甲组")
    await _case(client, h, pid, "甲1", suite_id=s["id"])
    await _case(client, h, pid, "甲2", suite_id=s["id"])
    await _case(client, h, pid, "甲3", suite_id=s["id"])
    await _case(client, h, pid, "甲私有", suite_id=s["id"], project_public=False)
    c5 = await _case(client, h, pid, "甲回收", suite_id=s["id"])
    assert (await _case_delete(client, h, pid, c5["id"])).status_code == 200
    outside = await _case(client, h, pid, "组外")  # 未编组：不许被套件执行捎带

    r = await _run(client, h, s["id"], pid)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["ok"] is True and body["suite_id"] == s["id"] and body["suite_name"] == "甲组"
    assert body["failed"] == [], f"全员正常却报出 failed：{body['failed']}"
    assert body["enqueued"] == 4 == len(body["run_ids"]), \
        f"该投 4 条（组内 5 条里回收 1 条），实际 {body}"
    assert body["enqueued"] == len(body["run_ids"]), "R42：enqueued 与 run_ids 不许两句各圆各的"

    badge = {i["id"]: i for i in (await _suite_list(client, h, pid))["items"]}[s["id"]]
    assert badge["case_count"] == body["enqueued"], "名单与徽标不同源（一个数了组外/回收，另一个没有）"
    listed = (await _list(client, h, pid, suite_id=s["id"])).json()
    assert len(listed["items"]) == body["enqueued"], "执行名单与 ?suite_id= 列表不同数"
    rows = await _run_rows(conn, pid)
    assert _subjects(rows) == {i["id"] for i in listed["items"]}, "组外用例/回收用例被套件捎带跑了"
    assert outside["id"] not in _subjects(rows)
    # 名单顺序：回执 run_ids 是循环按 roster 逐条 append 的，对着列表的 order_by(UiCase.id)
    # 逐位核对——「同一把尺量顺序」不用先洗顺序（run_record.id 是 uuid，做不了顺序锚）。
    assert [rows[rid][0] for rid in body["run_ids"]] == [i["id"] for i in listed["items"]], \
        "回执顺序没跟着列表的 order_by(UiCase.id)（同源口径只剩集合级，对账要先洗顺序）"
    assert len(spy_run.calls) == 4, "run 行数与投递数不同数"


async def test_recycled_suite_run_rejected(client: AsyncClient, make_user, conn, spy_run) -> None:
    """⑧ 回收站里的套件 → 409 not_recycled，零投递。

    拦的谎：回收门被摘（「暂时不看了」被读成「能跑」，回收站里的容器照常开跑）；
    或者被改成 404（数据明明在回收站，把可修复的状态说成不存在）。
    """
    _, h, pid = await _setup(client, make_user, "RUN8")
    s = await _mk(client, h, pid, "要回收")
    await _case(client, h, pid, "组员", suite_id=s["id"])
    assert (await client.post(f"/api/v1/ui-suites/{s['id']}/delete",
                              json={"project_id": pid}, headers=h)).status_code == 200

    r = await _run(client, h, s["id"], pid)
    assert r.status_code == 409, f"回收套件的 run 该 409 not_recycled，实际 {r.status_code} {r.text}"
    assert r.json()["code"] == "not_recycled"
    assert r.json()["details"]["suite_id"] == s["id"]
    assert await _run_rows(conn, pid) == {}, "回收门被摘：一条 run 都不该出生"


async def test_missing_or_cross_project_suite_is_404_not_403(client: AsyncClient, make_user) -> None:
    """⑨ 套件不存在 → 404；别人的项目里的套件 → 与不存在逐字同码同文案（永不 403/409）。

    拦的谎：跨项目探测换来 403/409 —— 那是在向探测者确认「这个 id 在别处存在」；
    404 与不存在同码是可见性纪律（assert_row_visible 同族），不泄露存在性。
    """
    _, h, pid = await _setup(client, make_user, "RUN9")
    # 探测者两边都进得去（同一个人两个项目）：否则 403 来自项目门，测不到套件层的 404 纪律
    pid2 = (await client.post("/api/v1/projects", json={"name": "srt9b"}, headers=h)).json()["id"]
    s2 = await _mk(client, h, pid2, "别家套件")

    miss = await _run(client, h, "no-such-suite", pid)
    assert miss.status_code == 404, miss.text
    assert miss.json()["code"] == "not_found"

    cross = await _run(client, h, s2["id"], pid)
    assert cross.status_code == 404, f"跨项目套件该与不存在同码，实际 {cross.status_code}：存在性泄露"
    assert cross.json()["code"] == miss.json()["code"]
    assert cross.json()["message"] == miss.json()["message"], "跨项目与不存在文案分叉=确认了它存在"


async def test_empty_suite_run_is_honest_zero(client: AsyncClient, make_user, conn, spy_run) -> None:
    """⑩ 空套件 → HTTP 200、enqueued=0、run_ids/failed 皆空，不是 404 也不是 500。

    拦的谎：给空名单补一个 404（数据明明在，「没东西可跑」被演成「套件不存在」）
    或 409（空 = 不能跑？口径没这句）；或 ok/enqueued 与 run_ids 三处各说各话。
    """
    _, h, pid = await _setup(client, make_user, "RUN10")
    s = await _mk(client, h, pid, "空的")

    r = await _run(client, h, s["id"], pid)
    assert r.status_code == 200, f"空名单的诚实回执被改成了 {r.status_code}：{r.text}"
    body = r.json()
    assert body["ok"] is True and body["enqueued"] == 0
    assert body["run_ids"] == [] and body["failed"] == []
    assert body["suite_id"] == s["id"] and body["suite_name"] == "空的"
    assert await _run_rows(conn, pid) == {}


async def test_disabled_case_goes_to_failed_batch_continues(client: AsyncClient, make_user, conn,
                                                            spy_run) -> None:
    """⑪ 组内一条停用：failed=[{case_id, code=subject_disabled, message 点名停用}]，
    其余照常入列（enqueued==启用数）——一条停用用例没有否决全批的执行权。

    拦的谎：D308 停用门被摘（停用的也跑了——「停用=拒绝执行」的执行侧口径失守）；
    或停用炸了整批（409 整个请求而败，另外两条没跑却没有任何地方说这件事）。
    共用体 _enqueue_case_run 抛的 ApiError 在套件路径被转译成 failed 一行——同一颗雷、
    两种播报半径（单跑口 409 由 test_d308 钉，这里钉批量侧）。
    """
    _, h, pid = await _setup(client, make_user, "RUN11")
    s = await _mk(client, h, pid, "甲组")
    c1 = await _case(client, h, pid, "健在1", suite_id=s["id"])
    c2 = await _case(client, h, pid, "停用的", suite_id=s["id"])
    c3 = await _case(client, h, pid, "健在2", suite_id=s["id"])
    await _disable(client, h, pid, c2["id"])

    r = await _run(client, h, s["id"], pid)
    assert r.status_code == 200, "一条停用用例把整批改成了 409？批量侧不认这句话"
    body = r.json()
    assert body["enqueued"] == 2 == len(body["run_ids"]), body
    assert len(body["failed"]) == 1, body
    f = body["failed"][0]
    assert f["case_id"] == c2["id"], f"failed 指错了用例：{f}"
    assert f["code"] == "subject_disabled", f"D308 词表：{f['code']}"
    assert "停用" in f["message"], f"failed 的 message 要能让人知道为什么：{f['message']}"

    rows = await _run_rows(conn, pid)
    assert _subjects(rows) == {c1["id"], c3["id"]}, "run 行与 failed 对不上账"
    assert c2["id"] not in _subjects(rows), "停用的用例留下了 run 行（D308 门被摘）"


async def test_env_override_and_per_case_env(client: AsyncClient, make_user, conn, spy_run) -> None:
    """⑫ env_id 统一覆盖：按下的这一次全员跑在覆盖环境上；不带 env_id 时每条用例各用
    自己保存的 env_id（行级核对，不是一句「用了环境」的总括）。

    拦的谎：override 被无视（`env_id_override or case.env_id` 退化成 `case.env_id`，
    「这次统一跑测试环境」按出来还是各自的旧环境）；或反过来永远吃 override、
    不带时把用例自己保存的环境洗成 None。
    """
    _, h, pid = await _setup(client, make_user, "RUN12")
    e1 = await _env(client, h, pid, "环境一")
    e2 = await _env(client, h, pid, "环境二")
    e3 = await _env(client, h, pid, "覆盖用")
    s = await _mk(client, h, pid, "甲组")
    c1 = await _case(client, h, pid, "绑一", suite_id=s["id"], env_id=e1)
    c2 = await _case(client, h, pid, "绑二", suite_id=s["id"], env_id=e2)
    # 前提坐实：保存期环境确实落在用例行上（不是执行时才挂上去的）
    assert (await _case_get(client, h, pid, c1["id"]))["env_id"] == e1

    r = await _run(client, h, s["id"], pid)
    assert r.status_code == 200 and r.json()["enqueued"] == 2, r.text
    body = r.json()
    rows = await _run_rows(conn, pid)
    # 行序由 ⑦ 钉（两处同 order_by(UiCase.id)）；这条腿只核「每条用例的行挂哪个环境」，
    # 按 subject 建索引，不让 uuid 行序混进断言。
    assert {rows[rid][0]: rows[rid][1] for rid in body["run_ids"]} == {c1["id"]: e1, c2["id"]: e2}, \
        f"不带 override 时该各用各保存的环境，实际 {rows}"

    r2 = await _run(client, h, s["id"], pid, env_id=e3)
    assert r2.status_code == 200 and r2.json()["enqueued"] == 2, r2.text
    body2 = r2.json()
    rows2 = await _run_rows(conn, pid)
    assert {rows2[rid][0]: rows2[rid][1] for rid in body2["run_ids"]} == {c1["id"]: e3, c2["id"]: e3}, \
        f"按了统一环境还各跑各的（override 被无视）：{[(rows2[rid]) for rid in body2['run_ids']]}"


async def test_bad_env_404_at_gate_no_half_batch(client: AsyncClient, make_user, conn, spy_run) -> None:
    """⑬ 坏 env_id → 门口 404，且零 run 行——参数错了比「没东西可跑」更根本，
    空名单也不许洗白坏 env（scenario_batch_run 同序）。

    拦的谎：预检被摘——404 逐条拖进循环后被 except 吞成 failed，请求 200、
    enqueued=0、「两条都失败了」，看起来像跑过一轮实际什么都没发生（半批谎）。
    """
    _, h, pid = await _setup(client, make_user, "RUN13")
    s = await _mk(client, h, pid, "甲组")
    await _case(client, h, pid, "甲1", suite_id=s["id"])
    await _case(client, h, pid, "甲2", suite_id=s["id"])
    before = await _run_rows(conn, pid)

    r = await _run(client, h, s["id"], pid, env_id="no-such-env")
    assert r.status_code == 404, f"坏环境该在门口 404，实际 {r.status_code}：{r.text}"
    assert r.json()["code"] == "not_found"
    assert await _run_rows(conn, pid) == before == {}, "门口预检没拦住，留下了半批 run 行"


async def test_readonly_member_gets_403_naming_perm(client: AsyncClient, make_user, conn,
                                                     spy_run) -> None:
    """⑭ READONLY（无 ui:case:run）按下执行 → 403 insufficient_permission，
    details.perm 点名缺哪位；零投递。

    拦的谎：@service 的 perm 或 handler 的 ctx.require 任一处被换松（读权限就能触发执行，
    只读成员点了按钮就跑掉一批用例）。这条腿对「只改一处」不敏感——两道门（HTTP 门位 +
    体内 require）要同时拆才会红，正向对照按双注做。
    """
    _, h, pid = await _setup(client, make_user, "RUN14")
    s = await _mk(client, h, pid, "甲组")
    await _case(client, h, pid, "组员", suite_id=s["id"])
    ro, hr = await make_user("srreadonly", name="孙观察")
    assert (await client.put(f"/api/v1/projects/{pid}/members/{ro.id}",
                             json={"role_code": "READONLY"}, headers=h)).status_code == 200

    r = await _run(client, hr, s["id"], pid)
    assert r.status_code == 403, f"只读成员触发了执行：{r.status_code} {r.text}"
    assert r.json()["code"] == "insufficient_permission"
    assert r.json()["details"]["perm"] == "ui:case:run", \
        f"details.perm 该点名 ui:case:run，实际 {r.json().get('details')}"
    assert await _run_rows(conn, pid) == {}


async def test_roster_is_live_at_press_time(client: AsyncClient, make_user, conn, spy_run) -> None:
    """⑮ 名单是按下那一刻现查的：用例编进套件、又在按下之前被移出 → 不在 run_ids、
    零 run 行；不收 case_ids 的兑现（调用方手里的旧名单不作数）。

    拦的谎：名单在编组时就冻结（移出后再按，老组员照跑——「按下那一刻现查」是句空话）；
    套件谓词被摘（移出套件的用例还是被这次点击捎带跑了，和「全项目都跑了」同一族）。
    """
    _, h, pid = await _setup(client, make_user, "RUN15")
    s = await _mk(client, h, pid, "甲组")
    c1 = await _case(client, h, pid, "留守", suite_id=s["id"])
    c2 = await _case(client, h, pid, "临按下移出", suite_id=s["id"])
    await _move_out(client, h, pid, c2["id"])

    r = await _run(client, h, s["id"], pid)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["enqueued"] == 1 and body["failed"] == [], f"移出的用例还进了回执：{body}"
    rows = await _run_rows(conn, pid)
    assert [_subjects(rows)] == [{c1["id"]}], "按下之前移出的用例还是跑掉了（名单冻结在编组时）"
    assert c2["id"] not in _subjects(rows)


async def test_member_run_skips_others_private_cases(client: AsyncClient, make_user, conn,
                                                      spy_run) -> None:
    """⑯ 写路径的可见性：MEMBER 按下套件执行，只投自己看得见的（public + 自己的），
    老板藏的私有条一条不跑；PROJECT_ADMIN 同一套件按下则两条都跑。

    拦的谎：roster 的 visible_clause 被摘——列表上看不见的私有用例，被成员的一次点击
    偷偷执行（执行侧与列表侧两副 lens 必须同一副；⑤ 钉的是读路径，这条钉写路径，
    摘掉任何一侧的 clause 只有对应那条腿会红，所以分开立）。
    """
    _, h, pid = await _setup(client, make_user, "RUN16")
    s = await _mk(client, h, pid, "甲组")
    p1 = await _case(client, h, pid, "公开条", suite_id=s["id"])
    p2 = await _case(client, h, pid, "老板私有", suite_id=s["id"], project_public=False)
    member, hm = await make_user("srmember16", name="钱成员")
    assert (await client.put(f"/api/v1/projects/{pid}/members/{member.id}",
                             json={"role_code": "MEMBER"}, headers=h)).status_code == 200
    # 成员透镜下列表本来就只有 1 条（读路径在⑤已钉，这里只坐实前提）
    assert (await _list(client, hm, pid, suite_id=s["id"], current=1)).json()["total"] == 1

    r = await _run(client, hm, s["id"], pid)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["enqueued"] == 1 and body["failed"] == [], \
        f"成员点击跑出了看不见的私有用例或报出凭空的 failed：{body}"
    rows = await _run_rows(conn, pid)
    assert _subjects(rows) == {p1["id"]}, "私有用例被成员的点击跑了（roster 摘了可见性）"

    r2 = await _run(client, h, s["id"], pid)
    assert r2.json()["enqueued"] == 2, "PROJECT_ADMIN 同一套件该两条都跑"
    rows2 = await _run_rows(conn, pid)
    assert {p1["id"], p2["id"]} == _subjects(rows2), "管理员透镜反而漏了私有条"


# ═══════════════ L-1：执行回执里的「这批结果」时间窗（enqueued_from）═══════════════
# 本节自带两个小工具，不挪到文件顶部：只有这三条腿用（其余 16 条不读时间、不查报告列表），
# 放在一起才看得出「水印 → since → 列表」这条链是怎么被一次调用钉住的。


async def _born_rows(conn, pid) -> dict[str, tuple[str, Any]]:
    """run_id → (subject_id, created_at **补成 aware UTC**)。

    不扩用顶部的 `_run_rows`：它只取 env_id，而本节三条腿吃的正是 created_at；
    把时间列塞进那个被 16 条腿共用的形状里，等于让所有人为一条新腿的形状买单。

    为什么手动补时区：裸 SQL 取列绕过 `UtcDateTime.process_result_value`
    （app/core/db.py:33 那个 TypeDecorator 只在 ORM 读路径上生效），拿回来是 naive ——
    和水印（带 `+00:00`）直接比就是 aware vs naive，Python 抛 TypeError。
    """
    from datetime import UTC

    from sqlalchemy import text

    r = await conn.execute(
        text("SELECT id, subject_id, created_at FROM run_record WHERE project_id = :p"), {"p": pid})
    return {str(a): (str(b), c.replace(tzinfo=UTC) if c.tzinfo is None else c) for a, b, c in r.all()}


async def _reports(client: AsyncClient, h, pid, **params):
    """UI 报告列表（L-1 的落点页）。`since` 由调用方给，不预设档位。"""
    return await client.get("/api/v1/ui-reports", params={"project_id": pid, **params}, headers=h)


@pytest.fixture()
def slow_send(spy_run, monkeypatch):
    """在 `spy_run` 的基础上，让每次投递多花 1.2 秒。

    为什么需要它：`_batch_watermark` 取的是本批 `MIN(created_at)`，而写错成「接口
    返回那一刻的 now()」在快机上看不出来——MySQL DATETIME 没带 fsp（app/core/db.py:27
    的 `impl = DateTime`）→ 列只有秒精度，一批 2 条用例在同一个秒里出生时，MIN 和
    now() 截到秒完全相同，这条测试会变成纸老虎。把投递拖慢到秒级以上，本批的
    「最早出生」「最晚出生」「返回时刻」就落在三个不同的秒里，取错轴必红。

    1.2 秒的依据：跨开秒边界需要 > 1s（列精度 1s），留 0.2s 给调度抖动。
    这里是本机 `time.sleep`，不是在等任何外部东西 —— 事件循环上只有本请求，
    没有并发，所以它是确定性的放大，不是竞态。
    """
    real = spy_run.send_task

    def _slow(*a: Any, **kw: Any):
        time.sleep(1.2)
        return real(*a, **kw)

    monkeypatch.setattr(spy_run, "send_task", _slow)
    return spy_run


async def test_L1_enqueued_from_is_this_batches_min_created_at(client, make_user, conn,
                                                               slow_send) -> None:
    """L-1 主腿：`enqueued_from` == 本批 `run_ids` 里最早那条的 `created_at`，
    拿它当 `since` 回查报告列表，捞回的是**这一批**、不是整个项目。

    三个设计点各自对应一个会红的具体形状：

    1. **轴是 created_at，值取 MIN**：先跑一批（A，正常速度），再跑一批（B，慢速）。
       于是项目里同时存在「A 的两条」和「B 的两条」，且 B 内部跨秒（见 slow_send）。
       取 now() → 比 B 最晚那条还晚，B 第一条掉出去；取 MAX → 同上；
       取全项目 MIN → 落到 A 头上。三种写法都红在这条上。
    2. **时刻自描述时区**（`+00:00`）：`RunRecord.created_at` 走 TimestampMixin →
       UtcDateTime（app/core/db.py:57），读回带 UTC tzinfo，`iso_dt` 只是 isoformat，
       所以出参带偏移。少了它，前端 `parseUtc`（web/src/shared/timefmt.ts:36）虽然
       也按 UTC 兜底，但同一个响应里 `started_at` 是裸串、这个是带偏移串，两种形状
       并存就是 timefmt.ts 文件头记过的那笔债——别再添一处。
    3. **since 是批内尺，不是项目尺**：`since=水印` 只回 B 的两条，A 的两条必须在窗口外
       （这正是「查看这批结果」的全部意义）。反方向（把起点推过本批最晚一条）整批掉出，
       钉的是「筛的确实是同一根时间轴」，不是「查了就返回全部」。

    这条腿**不**证明的事，写在这里免得后人误读：水印早于接口返回一刻，所以「按下到
    打开列表」之间别人投的执行也会落进窗口。run_record 上没有批次列（G04 裁定 §L31），
    收窄不到「只有我这一批」是既定代价，界面因此说「之后开始或排队的执行」。
    """
    from datetime import UTC, datetime, timedelta

    _, h, pid = await _setup(client, make_user, "L1A")
    s = await _mk(client, h, pid, "甲组")
    c1 = await _case(client, h, pid, "甲一", suite_id=s["id"])
    c2 = await _case(client, h, pid, "甲二", suite_id=s["id"])

    a = (await _run(client, h, s["id"], pid)).json()
    assert a["enqueued"] == 2 and a["enqueued_from"], r"首批就该有水印"

    b = (await _run(client, h, s["id"], pid)).json()
    assert b["enqueued"] == 2
    wm = b["enqueued_from"]
    assert wm, "入队 2 条却没有水印——前端拿不到就不跳列表，L-1 整条链断在这里"
    assert wm.endswith("+00:00"), f"水印要带时区（口径见 docstring 2）：{wm}"

    born_rows = await _born_rows(conn, pid)
    assert {born_rows[i][0] for i in b["run_ids"]} == {c1["id"], c2["id"]}, \
        "回执 run_ids 和落库的 subject 对不上：水印算的不是这两条用例的账"
    born = sorted(born_rows[i][1] for i in b["run_ids"])
    assert born[1] - born[0] >= timedelta(seconds=1), \
        f"前提不成立：本批没跨秒，区分不出 MIN 与 now()（slow_send 失效？）：{born}"
    assert datetime.fromisoformat(wm) == born[0], \
        f"水印不是本批最早那条的出生时刻：{wm} vs {born[0].isoformat()}"
    assert datetime.now(UTC) > born[1], "旁证：返回时刻晚于最晚那条（now() 写法在这里会红）"

    lr = await _reports(client, h, pid, since=wm)
    assert lr.status_code == 200, lr.text
    got = {x["id"] for x in lr.json()["items"]}
    assert set(b["run_ids"]) <= got, f"水印筛不回这批，「查看这批结果」是死链：{got}"
    assert not (got & set(a["run_ids"])), "上一批还在窗口里：since 用的是项目尺，不是批内尺"

    # 反向对照：起点推过本批最晚一条 → 整批掉出。+1 秒是能越过一行的最小步长，
    # 依据同 slow_send（列精度 1 秒，更小的小数会被截成同一秒，等于没推）。
    over = (born[1] + timedelta(seconds=1)).isoformat()
    lr2 = await _reports(client, h, pid, since=over)
    assert not (set(b["run_ids"]) & {x["id"] for x in lr2.json()["items"]}), \
        "推晚了一秒这批还在：列表筛的时间列和水印不是同一根轴"


async def test_L1_enqueued_from_none_when_nothing_enqueued(client, make_user, spy_run) -> None:
    """L-1 空批腿：一条都没投出去 → 水印是 `None`，不是「现在」。

    前端按「有水印才跳列表」判断，所以这里给个假水印的代价不是显示难看，而是**失败
    之后把用户带进一张必然为空的列表**——比不跳更糟。全禁用是这个口径最踩得到的入口
    （⑪ 已钉「停用一条不进 run 表」，所以空批必然零行，MIN 无从取起）。
    """
    _, h, pid = await _setup(client, make_user, "L1B")
    s = await _mk(client, h, pid, "甲组")
    c1 = await _case(client, h, pid, "禁一", suite_id=s["id"])
    c2 = await _case(client, h, pid, "禁二", suite_id=s["id"])
    await _disable(client, h, pid, c1["id"])
    await _disable(client, h, pid, c2["id"])

    r = await _run(client, h, s["id"], pid)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["enqueued"] == 0 and len(body["failed"]) == 2, body
    assert body["enqueued_from"] is None, f"没入队却给了水印：{body['enqueued_from']}"


async def test_L1_enqueued_from_survives_partial_failure(client, make_user, conn,
                                                         spy_run) -> None:
    """L-1 半批腿：3 条里 1 条停用 → 水印照样有，且等于**入队成功那批**的最早出生时刻。

    拦的谎：水印在 failed 分支被整段跳过（半批时前端就跳不了列表，用户只能自己去报告页
    按时间找——正是 L-1 要消掉的那一步）；或水印把 failed 那条也算进「这批」。
    """
    _, h, pid = await _setup(client, make_user, "L1C")
    s = await _mk(client, h, pid, "甲组")
    c1 = await _case(client, h, pid, "健在1", suite_id=s["id"])
    c2 = await _case(client, h, pid, "停用的", suite_id=s["id"])
    c3 = await _case(client, h, pid, "健在2", suite_id=s["id"])
    await _disable(client, h, pid, c2["id"])

    body = (await _run(client, h, s["id"], pid)).json()
    assert body["enqueued"] == 2 and len(body["failed"]) == 1, body
    wm = body["enqueued_from"]
    assert wm, "半批没有水印——「已入队的 2 条照常执行」却没有任何入口去看它们"
    born_rows = await _born_rows(conn, pid)
    assert {v[0] for v in born_rows.values()} == {c1["id"], c3["id"]}, \
        "停用的那条留下了 run 行（⑪ 的口径在这儿也要成立）"
    from datetime import datetime

    assert datetime.fromisoformat(wm) == min(born_rows[i][1] for i in body["run_ids"]), \
        f"水印不吃入队成功那批的账：{wm}"
