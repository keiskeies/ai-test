"""D320 消息设置服务面判据（notify_subscription_{list,create,update,delete}）。

六组断言各钉一条「松了没人会发现」的口径：

1. **一个事件一条订阅**（409 duplicate_event）。MS 的 message_task 建表没这个键，同事件能存
   多行，而发射点按行遍历 = 用户订一次收三条。库侧另有 uq 键兜并发（见
   test_d320_subscription_models），这里钉的是应用层那条要给出「去改哪一条」的指路。
2. **接收人在保存时就校验**（MS 放发送侧 NoticeMessageTaskService:239-284）。发送发生在缺陷
   保存的尾巴上，那时已经没法告诉任何人「你填的人不在这个项目」，只能静默跳过；静默跳过的
   通知等于没通知，而用户以为订上了。
3. **事件词表不收 UPDATE**。MS 的 BUG_TASK 订阅面是 CREATE/UPDATE/DELETE/COMMENT，UPDATE 涵盖
   任何字段改动；本仓只在状态真变时发。把窄语义挂到 UPDATE 这个名字上，存下来的订阅行就在说谎
   （用户以为改标题也发）——所以「传 UPDATE 必须被拒」是这条裁定的可执行版本。
   D321 补齐了 COMMENT 并有意比 MS 宽一档加了 ASSIGN，因此这条腿同时钉「新词建得出来」。
4. **地址字段是死的**（开放中继那条）。本仓所有 payload 都不开 extra="forbid"（既有契约，
   不为这一处开特例），所以多带 to_addr 不会 422。这里钉的是「**无效**」而不是「被拒」——
   钉成「被拒」会让下一个人以为已经有防线了。
5. 权限位各管各的入口，403 的 details.perm 指名缺的那位（D38 契约字段）。
6. 跨项目隔离：别的项目的订阅读不到也改不动（404 不泄露存在性），非成员 403。
"""
from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import select

from app.modules.notify.models import (
    SUBSCRIPTION_EVENTS,
    SUBSCRIPTION_OBJECT_TYPES,
    NotifyChannel,
    NotifySubscription,
)

_BASE = "/api/v1"
_SUBS = _BASE + "/notify-subscriptions"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _member(client, h, pid: str, uid: str, role: str = "MEMBER") -> None:
    r = await client.put(f"{_BASE}/projects/{pid}/members/{uid}",
                         json={"role_code": role}, headers=h)
    assert r.status_code == 200, r.text


async def _chan(session, cid: str, name: str = "研发群") -> str:
    """渠道直接落库：渠道自己的权限位与本域无关，混着走 API 会让下面的 403 断言语义不清。"""
    now = datetime.now(UTC).replace(microsecond=0)
    session.add(NotifyChannel(id=cid, name=name, type="WEBHOOK", config={},
                              created_at=now, updated_at=now))
    await session.commit()
    return cid


async def _create(client, h, pid: str, **kw) -> dict:
    body = {"project_id": pid, "event": "CREATE", "channel_ids": ["c-d320"],
            "receivers": ["CREATE_USER"], **kw}
    r = await client.post(_SUBS, json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _items(client, h, pid: str) -> list[dict]:
    r = await client.get(_SUBS, params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()["items"]


async def _role_headers(client, make_user, h_boss, pid: str, tag: str, perms: list[str]):
    """真实自定义角色 → 真成员（照 test_d164 的口径：不自造 ctx.perms，权限由 resolver 读库）。"""
    r = await client.post(f"{_BASE}/custom-roles", json={
        "project_id": pid, "name": "D320角色" + tag, "template_code": "READONLY",
        "perms": perms}, headers=h_boss)
    assert r.status_code == 201, r.text
    u, h = await make_user("d320u" + tag)
    await _member(client, h_boss, pid, u.id, r.json()["code"])
    return u, h


async def test_crud_roundtrip_with_bool_enabled(client, session, make_user) -> None:
    """enabled 在 API 边是 bool：本页唯一的写入口是一枚 Switch（两态）。

    schedule_task 露的是 int(0/1)，这里刻意不同——int 边缘会欢迎 enabled:7，而「7 算不算
    启用」这种问题不该存在（subscription_schemas 口径 ①）。
    """
    _u, h = await make_user("d320a", admin=True)
    pid = await _proj(client, h, "D320往返")
    await _chan(session, "c-d320")

    row = await _create(client, h, pid, receivers=["CREATE_USER", "PROCESSOR"])
    assert row["event"] == "CREATE" and row["object_type"] == "DEFECT"
    assert row["enabled"] is True, "手动建的订阅默认生效（建一条不生效的是假门）"
    assert row["channel_ids"] == ["c-d320"]
    assert row["receivers"] == ["CREATE_USER", "PROCESSOR"], "顺序即保存顺序"
    assert "created_by" not in row, "行里没有创建人列（操作人追溯归审计流水）"
    assert row["created_at"] is not None, "时间戳如实回显（前端不显示也要有，别静默丢）"

    r = await client.patch(f"{_SUBS}/{row['id']}", json={
        "project_id": pid, "subscription_id": row["id"], "enabled": False}, headers=h)
    assert r.status_code == 200 and r.json()["enabled"] is False, r.text
    assert (await _items(client, h, pid))[0]["enabled"] is False, "停用真的落库"

    r = await client.post(f"{_SUBS}/{row['id']}/delete",
                          json={"project_id": pid, "subscription_id": row["id"]}, headers=h)
    assert r.status_code == 200 and r.json() == {"ok": True}, r.text
    assert await _items(client, h, pid) == []


async def test_enabled_rejects_non_boolean(client, session, make_user) -> None:
    """enabled:7 必须 422。bool 边缘换来的就是这条：int(0/1) 形状会把 7 收下来当「启用」。"""
    _u, h = await make_user("d320ab", admin=True)
    pid = await _proj(client, h, "D320开关")
    await _chan(session, "c-d320")
    row = await _create(client, h, pid)
    r = await client.patch(f"{_SUBS}/{row['id']}", json={
        "project_id": pid, "subscription_id": row["id"], "enabled": 7}, headers=h)
    assert r.status_code == 422, r.text


async def test_one_row_per_event_and_event_is_immutable(client, session, make_user) -> None:
    """同事件第二条 409 并指路到已有那条；换事件 201；PATCH 改不动事件。

    改事件=换一条订阅：SubscriptionUpdateIn 没有 event 字段，所以 extra 被丢——这里如实钉
    「改了等于没改」，不假装会 422（那与口径 ④ 是同一类「字段是死的」的形状）。
    """
    _u, h = await make_user("d320b", admin=True)
    pid = await _proj(client, h, "D320判重")
    await _chan(session, "c-d320")
    first = await _create(client, h, pid)

    dup = await client.post(_SUBS, json={"project_id": pid, "event": "CREATE",
                                         "channel_ids": ["c-d320"], "receivers": ["OPERATOR"]},
                            headers=h)
    assert dup.status_code == 409, dup.text
    assert dup.json()["code"] == "duplicate_event"
    assert dup.json()["details"]["subscription_id"] == first["id"], "指到已有那条：让用户去改而不是猜"
    assert len(await _items(client, h, pid)) == 1, "判重不许留下第二行"

    other = await _create(client, h, pid, event="STATUS_CHANGED")
    assert len(await _items(client, h, pid)) == 2

    r = await client.patch(f"{_SUBS}/{other['id']}", json={
        "project_id": pid, "subscription_id": other["id"], "event": "DELETED"}, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["event"] == "STATUS_CHANGED"


async def test_event_vocabulary_rejects_ms_update(client, session, make_user) -> None:
    """MS 的 UPDATE 词在这里是枚外值——本仓不发「任何字段改动」的通知（口径 ③）。

    D321 之后 `ASSIGN` / `COMMENT` 已是合法词，所以这两个词从「必须被拒」挪到了下面的
    「必须建得出来」这一腿。留一份只会红的旧名单，和留一份永远绿的名单一样没用。
    `REPLY` / `AT` 留在拒绝名单里是有意的：MS 的回复走站内信喂被回复者本人、不进订阅面，
    `AT` 的前置（`notifier` 列）本仓有意不建——裁不做就要钉住它确实建不出来。
    """
    _u, h = await make_user("d320d", admin=True)
    pid = await _proj(client, h, "D320词表")
    await _chan(session, "c-d320")
    for bad in ("UPDATE", "REPLY", "AT", "create"):
        r = await client.post(_SUBS, json={"project_id": pid, "event": bad,
                                           "channel_ids": ["c-d320"], "receivers": ["OPERATOR"]},
                              headers=h)
        assert r.status_code == 422, f"event={bad} 竟被接受：" + r.text
        assert sorted(r.json()["details"]["allowed"]) == sorted(SUBSCRIPTION_EVENTS), \
            "拒绝要给出可填清单，否则调用方只能猜词表"
    # 反向对照：上面那一串 422 只有在「换成真词就 201」时才是词表在起作用，
    # 而不是任何串都被拒。D321 新增的两个词是这一腿唯一的读者。
    for ok in ("COMMENT", "ASSIGN"):
        r = await client.post(_SUBS, json={"project_id": pid, "event": ok,
                                           "channel_ids": ["c-d320"], "receivers": ["OPERATOR"]},
                              headers=h)
        assert r.status_code == 201, f"event={ok} 已入词表却建不出来：" + r.text
        assert r.json()["event"] == ok
    assert len(await _items(client, h, pid)) == 2, "被拒的四条不许留下一行"
    # D322 开对象轴用的是同一套「枚外值 422 + 给出可填清单」：CASE 是 MS 那边的词，
    # FUNCTIONAL 是我们真值少写一段的近似值——两个都是人真会填错的形状，所以都钉。
    # 正向对照（FUNCTIONAL_CASE 建得出来且真能送达）在 test_d322_object_axis.py：
    # 这里只钉拒绝面，那边钉送达面，缺一半都看不出词表有没有接上。
    for bad_obj in ("CASE", "FUNCTIONAL"):
        r = await client.post(_SUBS, json={"project_id": pid, "object_type": bad_obj,
                                           "event": "CREATE",
                                           "channel_ids": ["c-d320"], "receivers": ["OPERATOR"]},
                              headers=h)
        assert r.status_code == 422, f"object_type={bad_obj} 竟被接受：" + r.text
        assert r.json()["details"]["allowed"] == list(SUBSCRIPTION_OBJECT_TYPES), r.text


async def test_receivers_validated_at_save_time(client, session, make_user) -> None:
    """非成员 422 且点名；挂上成员位后**同一条请求**就通过。

    反向对照（成员位补上 → 通过）不是锦上添花：只钉「非成员被拒」会放过「谁都算非成员」的
    实现——比如那条成员 SQL 绑定写坏（变异实测：去掉 expanding 后 asyncmy 抛 → 接口 500）。
    """
    _u, h = await make_user("d320c", admin=True)
    pid = await _proj(client, h, "D320接收人")
    await _chan(session, "c-d320")
    outsider, _ho = await make_user("d320-outsider")
    # 先取 id：请求体内的 commit 会让测试 session 里的这个 User 过期，之后再碰属性会触发
    # session 外的同步懒加载（MissingGreenlet）——那是夹具串场，不是被测代码的缺陷。
    outsider_id = outsider.id

    r = await client.post(_SUBS, json={"project_id": pid, "event": "CREATE",
                                       "channel_ids": ["c-d320"], "receivers": [outsider_id]},
                          headers=h)
    assert r.status_code == 422, r.text
    assert r.json()["details"]["receivers"] == [outsider_id], "要点名是哪几个，不能只说「不合法」"

    await _member(client, h, pid, outsider_id)
    ok = await _create(client, h, pid, receivers=[outsider_id])
    assert ok["receivers"] == [outsider_id]


async def test_placeholder_receivers_need_no_membership(client, session, make_user) -> None:
    """四个占位符保存时不校验（值在事件上下文里，保存时无从得知）；枚外 token 才当用户 id 查。"""
    _u, h = await make_user("d320e", admin=True)
    pid = await _proj(client, h, "D320占位符")
    await _chan(session, "c-d320")
    row = await _create(client, h, pid,
                        receivers=["CREATE_USER", "OPERATOR", "PROCESSOR", "FOLLOW_PEOPLE"])
    assert len(row["receivers"]) == 4


async def test_channel_must_exist_but_empties_are_rejected(client, session, make_user) -> None:
    """渠道不存在 422；空渠道/空接收人 422（假门：行存在、开关亮着，但一条也不会发）。

    渠道只校验存在、不校验可读（notify_channel_delete 不 require schedule:read 的同款判断：
    拦不拦由数据决定）。拼错一个字母的渠道 id 会让这条订阅永远静默不发。
    """
    _u, h = await make_user("d320f", admin=True)
    pid = await _proj(client, h, "D320渠道门")
    await _chan(session, "c-d320")

    r = await client.post(_SUBS, json={"project_id": pid, "event": "CREATE",
                                       "channel_ids": ["c-d320", "c-typo"],
                                       "receivers": ["OPERATOR"]}, headers=h)
    assert r.status_code == 422 and r.json()["details"]["channel_ids"] == ["c-typo"], r.text

    for body in ({"channel_ids": [], "receivers": ["OPERATOR"]},
                 {"channel_ids": ["c-d320"], "receivers": []},
                 {"channel_ids": [], "receivers": []}):
        r = await client.post(_SUBS, json={"project_id": pid, "event": "CREATE", **body}, headers=h)
        assert r.status_code == 422, f"空订阅被收下（假门）：{body} → {r.text}"

    # 更新侧同样不许把自己掏空（否则一条正常订阅能被 PATCH 成假门）
    row = await _create(client, h, pid)
    for body in ({"channel_ids": []}, {"receivers": []}):
        r = await client.patch(f"{_SUBS}/{row['id']}", json={
            "project_id": pid, "subscription_id": row["id"], **body}, headers=h)
        assert r.status_code == 422, f"{body} 竟能把已有订阅掏空：" + r.text
    assert (await _items(client, h, pid))[0]["channel_ids"] == ["c-d320"], "被拒的 PATCH 不许留下半改状态"


async def test_address_fields_are_dead_not_rejected(client, session, make_user) -> None:
    """口径 ④：请求体多带地址字段不会报错，但**必然无效**——库里、响应里都不许留下它。

    钉「无效」而不是钉「被拒」：本仓 payload 一律 extra=ignore（既有契约），若这里断言 422
    就是拿不存在的防线当防线。真正要守的是：地址进不了行，因此也进不了解析器与发送器。
    """
    _u, h = await make_user("d320g", admin=True)
    pid = await _proj(client, h, "D320地址")
    await _chan(session, "c-d320")
    evil = "attacker@evil.example"
    r = await client.post(_SUBS, json={
        "project_id": pid, "event": "CREATE", "channel_ids": ["c-d320"],
        "receivers": ["CREATE_USER", evil], "to_addr": evil, "emails": [evil],
        "receivers_email": evil}, headers=h)
    # evil 被当成「用户 id」→ 非成员 422（这正是 receivers 只有两种形状的证据）
    assert r.status_code == 422, "地址串被静默收下 = 界面迟早给个填地址的框：" + r.text
    assert evil in r.json()["details"]["receivers"]

    ok = await _create(client, h, pid)
    stored = (await session.execute(select(NotifySubscription).where(
        NotifySubscription.id == ok["id"]))).scalar_one()
    dumped = str(stored.channel_ids) + str(stored.receivers)
    assert evil not in dumped, "行里留下了地址"
    assert evil not in str(ok), "响应里留下了地址"


async def test_perm_bits_gate_their_own_entry(client, session, make_user) -> None:
    """权限位各管各的：读位只给列表，写位各管各的动作，403 的 details.perm 指名缺的那位。

    用自定义角色而不是内置角色：内置 READONLY=["*:read"] 一条 glob 就把三位读位全给了，
    照不出「有读位没写位」这批真实存在的人（test_d164 同款理由）。
    """
    boss, h_boss = await make_user("d320boss")
    pid = await _proj(client, h_boss, "D320权限")
    await _chan(session, "c-d320")

    _r, h_ro = await _role_headers(client, make_user, h_boss, pid, "-ro",
                                   ["notify:subscription:read"])
    assert await _items(client, h_ro, pid) == [], "读位要能列表"
    r = await client.post(_SUBS, json={"project_id": pid, "event": "CREATE",
                                       "channel_ids": ["c-d320"], "receivers": ["OPERATOR"]},
                          headers=h_ro)
    assert r.status_code == 403, r.text
    assert r.json()["details"]["perm"] == "notify:subscription:create", r.json()

    _m, h_cr = await _role_headers(client, make_user, h_boss, pid, "-cr",
                                   ["notify:subscription:read", "notify:subscription:create"])
    row = await _create(client, h_cr, pid)
    # 有 create 没 update/delete：自己的行也改不动、删不掉（缺哪位就是缺哪位，不看归属）
    r = await client.patch(f"{_SUBS}/{row['id']}", json={
        "project_id": pid, "subscription_id": row["id"], "enabled": False}, headers=h_cr)
    assert r.status_code == 403 and r.json()["details"]["perm"] == "notify:subscription:update", r.text
    r = await client.post(f"{_SUBS}/{row['id']}/delete",
                          json={"project_id": pid, "subscription_id": row["id"]}, headers=h_cr)
    assert r.status_code == 403 and r.json()["details"]["perm"] == "notify:subscription:delete", r.text

    # 只有 delete 位的角色：删得掉（先补一条由 boss 建的）
    _d, h_del = await _role_headers(client, make_user, h_boss, pid, "-del",
                                    ["notify:subscription:read", "notify:subscription:delete"])
    r = await client.post(f"{_SUBS}/{row['id']}/delete",
                          json={"project_id": pid, "subscription_id": row["id"]}, headers=h_del)
    assert r.status_code == 200, r.text
    assert await _items(client, h_boss, pid) == []


async def test_cross_project_and_non_member(client, session, make_user) -> None:
    """别的项目的订阅：列表里没有、按 id 改/删 404（不泄露存在性）；非成员任何入口 403。"""
    boss, h_boss = await make_user("d320own")
    pid_a = await _proj(client, h_boss, "D320项目A")
    pid_b = await _proj(client, h_boss, "D320项目B")
    await _chan(session, "c-d320")
    row = await _create(client, h_boss, pid_a)

    # 同一批人在 B 也是管理员（boss 建的项目），所以这里的 404 是「A 的行不在 B 的作用域」，
    # 不是「没权限」——两者必须是不同答案，否则权限失效会伪装成找不到。
    assert await _items(client, h_boss, pid_b) == []
    r = await client.patch(f"{_SUBS}/{row['id']}", json={
        "project_id": pid_b, "subscription_id": row["id"], "enabled": False}, headers=h_boss)
    assert r.status_code == 404 and r.json()["code"] == "not_found", r.text
    r = await client.get(_SUBS, params={"project_id": pid_b, "subscription_id": row["id"]},
                         headers=h_boss)
    assert r.status_code == 200 and r.json()["items"] == [], "GET 只按 project_id 过滤，不许顺带捞别的项目"

    stranger, h_st = await make_user("d320-stranger")
    r = await client.get(_SUBS, params={"project_id": pid_a}, headers=h_st)
    assert r.status_code == 403 and r.json()["code"] == "forbidden", r.text
    r = await client.post(_SUBS, json={"project_id": pid_a, "event": "DELETED",
                                       "channel_ids": ["c-d320"], "receivers": ["OPERATOR"]},
                          headers=h_st)
    assert r.status_code == 403, r.text
    assert len(await _items(client, h_boss, pid_a)) == 1, "被拒的写不许留下行"


async def test_list_returns_all_three_events_unpaged(client, session, make_user) -> None:
    """列表不分页：订阅总数天然小（当前 3 条事件），要一次看全才知道哪个事件还没订。

    响应形状是 {items: [...]}，没有 next_cursor——出现分页键就等于承诺「还有下一页」，
    而界面按「全量」渲染，翻页会把已订阅的事件藏起来。
    """
    _u, h = await make_user("d320h", admin=True)
    pid = await _proj(client, h, "D320全量")
    await _chan(session, "c-d320")
    for ev in SUBSCRIPTION_EVENTS:
        await _create(client, h, pid, event=ev)
    r = await client.get(_SUBS, params={"project_id": pid}, headers=h)
    body = r.json()
    assert [x["event"] for x in body["items"]] == sorted(SUBSCRIPTION_EVENTS), "按事件排序，界面顺序稳定"
    assert set(body.keys()) == {"items"}, f"列表响应多了分页键：{sorted(body)}"
