"""D400 基础信息补齐：接口定义的「状态」与「责任人」可写（对齐 MS 的创建/编辑页）。

这两个字段在库里早就是真列，缺的只有写侧——列表页能按 status/owner 筛、能显示负责人名字，
但用户没有任何办法改它们。这类「读侧齐全、写侧缺失」的洞有个共同表现：**页面画得很像
MS，点进去却只能看**，用户填完发现没地方存，比字段不存在更容易被当成 bug。

钉的四条：

1. **创建可指派责任人**，且必须是本项目成员（422 `invalid_owner`，与 functional D281 同码）。
   不传就是创建人——那是既有行为，老客户端一个键都不发也不许变。
2. **`owner_set` 三态**：不带 = 不改、带 null = 取消指派、带值 = 改。少了「不带」这条，
   一次只改名字的保存会把负责人擦成空（缺陷轴登记过同一洞）。
3. **status 可显式改，但 `complete` 必须有请求**。没有请求配置的接口亮绿色「完整」是假状态；
   反过来有请求但标 draft 合法（这版还没写完）。
4. **status 只收 draft/complete**：`recycled` 落在同一列，放开成 str 等于给编辑接口开一条
   不走走回收服务的旁路（那条要级联用例、要出账）。
"""
from __future__ import annotations

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _member(client, h, pid: str, uid: str, role: str = "MEMBER") -> None:
    r = await client.put(_BASE + f"/projects/{pid}/members/{uid}",
                         json={"role_code": role}, headers=h)
    assert r.status_code == 200, r.text


async def _def(client, h, pid: str, name: str, **kw):
    body = {"project_id": pid, "name": name, "method": "GET", "path": "/x", **kw}
    return await client.post(_BASE + "/api-definitions", json=body, headers=h)


async def _patch(client, h, pid: str, did: str, version: int, **kw):
    return await client.patch(_BASE + f"/api-definitions/{did}",
                              json={"project_id": pid, "definition_id": did,
                                    "version": version, **kw}, headers=h)


async def _get(client, h, pid: str, did: str):
    return await client.get(_BASE + f"/api-definitions/{did}",
                            params={"project_id": pid}, headers=h)


async def test_create_can_assign_owner_and_defaults_to_creator(client, make_user) -> None:
    """指派走成员校验；不传仍是创建人——老客户端零字节变化。"""
    boss, h = await make_user("d400s_a", admin=True)
    owner, _ = await make_user("d400s_a_o")
    # 先取 id/name 再发 HTTP：后面的请求会 commit，ORM 实例随之过期（再读属性就是同步 IO）
    boss_id, oid, oname = boss.id, owner.id, owner.name
    pid = await _proj(client, h, "D400状态责任人")
    await _member(client, h, pid, oid)

    r = await _def(client, h, pid, "带负责人", owner_id=oid)
    assert r.status_code == 201, r.text
    assert r.json()["owner_id"] == oid and r.json()["owner_name"] == oname

    # 不传 owner_id → 仍是创建人本人（既有行为，一个键都不发的老客户端不许看到变化）
    r = await _def(client, h, pid, "不传负责人")
    assert r.status_code == 201, r.text
    assert r.json()["owner_id"] == boss_id


async def test_owner_must_be_project_member(client, make_user) -> None:
    """项目外的人既不能创建时指派，也不能改派时指派。"""
    boss, h = await make_user("d400s_b", admin=True)
    stranger, _ = await make_user("d400s_b_stranger")
    boss_id, sid = boss.id, stranger.id
    pid = await _proj(client, h, "D400非成员")

    r = await _def(client, h, pid, "指派外人", owner_id=sid)
    assert r.status_code == 422 and r.json()["code"] == "invalid_owner", r.text

    ok = await _def(client, h, pid, "正常一条")
    did, ver = ok.json()["id"], ok.json()["version"]
    r = await _patch(client, h, pid, did, ver, owner_id=sid, owner_set=True)
    assert r.status_code == 422 and r.json()["code"] == "invalid_owner", r.text
    # 被拒之后库里那条没被动过（422 不许留下半个写）
    again = await _get(client, h, pid, did)
    assert again.json()["owner_id"] == boss_id


async def test_owner_three_states(client, make_user) -> None:
    """不带 = 不改；带 null = 取消指派；带值 = 改。三态缺一态就会静默擦人。"""
    boss, h = await make_user("d400s_c", admin=True)
    other, _ = await make_user("d400s_c_o")
    boss_id, boss_name, other_id = boss.id, boss.name, other.id
    pid = await _proj(client, h, "D400三态")
    await _member(client, h, pid, other_id)

    r = await _def(client, h, pid, "三态样本", owner_id=other_id)
    did, ver = r.json()["id"], r.json()["version"]
    assert r.json()["owner_id"] == other_id

    # ① 不带 owner_set：只改名字，负责人必须还在
    r = await _patch(client, h, pid, did, ver, name="改了名")
    assert r.status_code == 200, r.text
    assert r.json()["owner_id"] == other_id, "只改名字把负责人擦了"
    ver = r.json()["version"]

    # ② 带 null：取消指派
    r = await _patch(client, h, pid, did, ver, owner_id=None, owner_set=True)
    assert r.status_code == 200, r.text
    assert r.json()["owner_id"] is None
    ver = r.json()["version"]

    # ③ 带值：改派，且出参名字回填（不是裸 UUID）
    r = await _patch(client, h, pid, did, ver, owner_id=boss_id, owner_set=True)
    assert r.status_code == 200, r.text
    assert r.json()["owner_id"] == boss_id and r.json()["owner_name"] == boss_name


async def test_status_writable_but_complete_needs_a_request(client, make_user) -> None:
    """状态可改；但「完整」必须真的有请求配置——否则绿色状态点在骗人。"""
    _, h = await make_user("d400s_d", admin=True)
    pid = await _proj(client, h, "D400状态")

    full = await _def(client, h, pid, "有请求", request={"method": "GET", "url": "http://svc/x"})
    assert full.json()["status"] == "complete", "有请求就该是 complete"
    did, ver = full.json()["id"], full.json()["version"]

    # 有请求 → 标 draft 合法（这版还没写完）
    r = await _patch(client, h, pid, did, ver, status="draft")
    assert r.status_code == 200 and r.json()["status"] == "draft", r.text

    # 草稿态（无请求）→ 标 complete 必须被拒
    draft = await _def(client, h, pid, "纯草稿", request=None)
    assert draft.json()["status"] == "draft"
    d2, v2 = draft.json()["id"], draft.json()["version"]
    r = await _patch(client, h, pid, d2, v2, status="complete")
    assert r.status_code == 422, r.text
    back = await _get(client, h, pid, d2)
    assert back.json()["status"] == "draft", "被拒的状态不许进库"


async def test_create_status_follows_one_rule(client, make_user) -> None:
    """创建的 status：不指定=按有无请求推导；指定 draft 有请求也照收；指定 complete 必须有请求。

    这三条是同一根判据的三个面。少了「不指定就推导」，老客户端（一个键都不发）会看到
    新建接口的状态从绿点变黄点；少了「draft 有请求也收」，用户只能把没写完的版本谎报成完整；
    少了「complete 要有请求」，绿色状态点就又回到骗人。
    """
    _, h = await make_user("d400s_f", admin=True)
    pid = await _proj(client, h, "D400创建状态")

    # ① 不指定 + 有请求 → complete（既有行为）
    r = await _def(client, h, pid, "不指定有请求", request={"method": "GET", "url": "http://svc/x"})
    assert r.status_code == 201 and r.json()["status"] == "complete", r.text

    # ② 显式 draft + 有请求 → 仍是 draft（这版还没写完，是真意图）
    r = await _def(client, h, pid, "显式草稿", status="draft",
                   request={"method": "GET", "url": "http://svc/x"})
    assert r.status_code == 201 and r.json()["status"] == "draft", r.text

    # ③ 显式 complete + 无请求 → 422，且库里不留这条假状态
    r = await _def(client, h, pid, "空想完整", status="complete")
    assert r.status_code == 422, r.text
    got = await client.get(_BASE + "/api-definitions", params={"project_id": pid, "keyword": "空想完整"},
                           headers=h)
    assert got.status_code == 200, got.text
    assert got.json()["items"] == [], "被拒的创建不许留下记录"

    # ④ 不指定 + 无请求 → draft
    r = await _def(client, h, pid, "不指定无请求")
    assert r.status_code == 201 and r.json()["status"] == "draft", r.text


async def test_recycled_is_not_a_writable_status(client, make_user) -> None:
    """`recycled` 与 draft/complete 同列，但只能由回收服务写（那条要级联用例、要出账）。"""
    _, h = await make_user("d400s_e", admin=True)
    pid = await _proj(client, h, "D400回收旁路")
    r = await _def(client, h, pid, "一条", request={"method": "GET", "url": "http://svc/x"})
    did, ver = r.json()["id"], r.json()["version"]
    got = await _patch(client, h, pid, did, ver, status="recycled")
    assert got.status_code == 422, "能这么进回收站就绕过了回收服务的级联与出账"
    # 创建侧同一扇窗：Literal 收窄在写入口就拦住，不靠服务层兜
    got = await _def(client, h, pid, "直接建回收", status="recycled",
                     request={"method": "GET", "url": "http://svc/x"})
    assert got.status_code == 422, got.text
