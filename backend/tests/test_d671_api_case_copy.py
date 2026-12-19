"""D671 刀：接口用例复制（`api_case_copy`）。

钉的契约（逐条对应 case_services.api_case_copy）：

1. **副本复制的是「覆盖层」那一层，不是合并后的请求**。已覆盖的键逐键带走、未覆盖的键
   **不进**副本的 request，于是副本与源在今天这份定义上跑出同一个 `effective_request`；
   改了定义之后两者又一起变。拍平（把合并结果当副本的全量覆盖层）在这里会红两次：
   一次是 request 里多出 body，一次是改定义后源变了、副本不动。
2. **不随抄的是源那一行的身份**：`owner_id`（谁复制谁负责）、`sort`（与新建同一条落法，
   取 `CaseCreateIn` 缺省的 0，不去占源在人工序列里的那一格）。
   随抄的是内容与归属：priority / dataset / project_public / version_id / status。
   执行历史与通过率**不在 api_case 表上**（run_record 聚合），所以没有「不复制历史」的
   代码可写——副本没跑过，列表那几个字段天然是 `—`（这条在这里钉一句，防止有人去补
   一段「清空 last_run_*」的假代码）。
3. **JSON 列互不影响**：复制之后改副本的覆盖层/断言不许牵动源行。
4. **名字三态**：默认名「源名 - 副本」；**同一接口下**默认名撞车 409（连点两次行内复制
   不产出两行一模一样的东西）；纯空白 422；**显式给了名字就不查重名**——本表没有项目级
   名字唯一性（`api_case_create` 从不查重名），造一条项目级 409 是新写规则。
5. **落点是定义、两态，刻意没有 module_set**：`api_case` 没有 module 列，用例的模块归属
   是它所属定义的属性（见 schemas.CaseCopyIn 的类注释）。换定义要过目标定义的
   存在 / 可见 / 未回收 三道，外加**协议必须相同**（409）。
6. **副本重过创建期的全部门**（复制不是绕门的侧门）：覆盖层按**目标定义**的协议重新校验、
   断言与提取器过写入层那两个模型、绑定的数据集当场核存在、合并后跑不动则 422。
   每条都验「报错且零新行」。
7. **回收站**：源用例已回收 404；源定义已回收 404；目标定义已回收 404。
8. **归档门 / 配额门 / 权限位**：归档项目 403 `project_archived`；只读角色 403
   `details.perm="api:case:create"`；配额硬拦截今天**不拦用例**（`kind="api"` 数的是
   定义条数）——这条是如实记录今天的真实作用，补上「接口用例数」那一格时它会红，
   那是**要求的红**，不是测试写坏了。

harness 形状（不是被测行为，别按它改代码）：本目录一整场测试共用**一个** AsyncSession，
绑在 `conn` 的外层事务上（conftest.py:234）。app 在请求结尾打的 `commit()` 因此只是挂在
那个外层事务里的提交，而某条**失败**请求在 `core/service.py:536` 的异常分支里
`db.rollback()`，退的就是那个共用事务——同一测试里前面请求「已提交」的写会被整体撤回。
生产每请求各自开会话（core/db.py:87），没有这形状。
对策：**成功请求之后立刻把它的写落到自己的事务**（下面的 `_ok`），前置的删除/回收同样要
先 commit 再打失败请求，否则「报错且零新行」会绿得毫无意义（前面所有行都被 rollback 抹了，
当然零行）。方向是**假红 → 假绿**这一侧，所以这一步不能省。反向要知道：本服务所有报错都
发生在 `db.add()` 之前，所以这族「零新行」断言是真有牙的。
"""
from __future__ import annotations

from typing import Any

from httpx import AsyncClient
from sqlalchemy import text

_BASE = "/api/v1"


async def _ok(conn, r):
    """成功请求之后把它的写落到自己的事务；失败请求原样返回（app 已自行 rollback）。"""
    if r.status_code < 300:
        await conn.commit()
    return r


async def _proj(client: AsyncClient, h: dict, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _member(client: AsyncClient, conn, h: dict, pid: str, uid: str, role: str) -> None:
    """set_member 自行 commit 后还会查询分组，共用 session 上留有活动事务；
    此时再直接 conn.commit() 会把 session 事务解绑，后续写请求会炸 inactive。"""
    r = await client.put(_BASE + f"/projects/{pid}/members/{uid}",
                         json={"role_code": role}, headers=h)
    assert r.status_code == 200, r.text


def _req(raw: str = '{"a":1}') -> dict:
    """HTTP 定义请求对象的合法形状（protocol_schemas.RequestObject）：headers 是 **pair
    列表**、文本体字段叫 `content`。形状写错会以「夹具红」出现，看着像复制坏了。"""
    return {"method": "POST", "url": "http://svc/login",
            "headers": [["X-T", "1"]], "body": {"type": "json", "content": raw}}


def _tcp_req(payload: str = "ping") -> dict:
    return {"host": "10.0.0.1", "port": 9000, "payload": payload}


async def _def(client: AsyncClient, conn, h: dict, pid: str, name: str, **kw: Any) -> dict:
    """建定义。默认带 HTTP 请求对象（= complete）；`request=None` 用来造草稿定义。"""
    body: dict[str, Any] = {"project_id": pid, "name": name, "method": "POST",
                            "path": "/login", "request": _req(), **kw}
    if "request" in kw and kw["request"] is None:
        body.pop("request")
    r = await _ok(conn, await client.post(_BASE + "/api-definitions", json=body, headers=h))
    assert r.status_code == 201, r.text
    return r.json()


async def _case(client: AsyncClient, conn, h: dict, pid: str, did: str, name: str,
                **kw: Any) -> dict:
    body: dict[str, Any] = {"project_id": pid, "definition_id": did, "name": name, **kw}
    r = await _ok(conn, await client.post(_BASE + "/api-cases", json=body, headers=h))
    assert r.status_code == 201, r.text
    return r.json()


async def _get_case(client: AsyncClient, h: dict, pid: str, cid: str):
    return await client.get(_BASE + f"/api-cases/{cid}", params={"project_id": pid}, headers=h)


async def _copy(client: AsyncClient, conn, h: dict, pid: str, cid: str, **kw: Any):
    return await _ok(conn, await client.post(_BASE + f"/api-cases/{cid}/copy",
                                             json={"project_id": pid, **kw}, headers=h))


async def _rows(conn, pid: str, name: str) -> int:
    """按名字数 api_case 的行数（绕开列表接口：这里要的是**库里有没有**，不是看不看得见）。"""
    n = (await conn.execute(text("SELECT COUNT(*) FROM api_case WHERE project_id=:p AND name=:n"),
                            {"p": pid, "n": name})).scalar_one()
    return int(n)


async def test_copy_carries_overlay_not_merged_request(client, conn, make_user) -> None:
    """契约 1 + 3：已覆盖的键逐键带走，未覆盖的键**不写进**副本，两者跑出同一个有效请求。

    这条是本刀唯一会影响执行结果的裁定。源用例只覆盖了 url；定义还有 body。
    如果实现把 effective_request 拍平成副本的覆盖层，副本的 request 就会多出 body，
    而且从此定义一改、副本纹丝不动——两条看着一样的用例分叉，界面上看不出原因。
    """
    _, h = await make_user("d671a", admin=True)
    pid = await _proj(client, h, "D671覆盖")
    d = await _def(client, conn, h, pid, "登录接口")
    src = await _case(client, conn, h, pid, d["id"], "正常下单",
                      request={"url": "http://svc/login-v2"}, priority="P0")

    r = await _copy(client, conn, h, pid, src["id"])
    assert r.status_code == 201, r.text
    cp = r.json()

    assert cp["id"] != src["id"]
    assert cp["definition_id"] == d["id"] and cp["project_id"] == pid
    assert cp["name"] == "正常下单 - 副本" and cp["priority"] == "P0"
    # ① 覆盖层逐键带走：只有源覆盖过的那一枚键
    assert cp["request"] == {"url": "http://svc/login-v2"}
    # ② body 没有因为「复制请求」而被写进副本——它仍然来自定义
    assert "body" not in (cp["request"] or {}), "副本被拍平了：从此定义改了副本不跟着变"
    # ③ 与源跑出同一个有效请求
    assert cp["effective_request"] == src["effective_request"]
    assert cp["effective_request"]["url"] == "http://svc/login-v2"
    assert cp["effective_request"]["body"]["content"] == '{"a":1}'

    # ④ 改定义之后，源与副本的有效请求**一起**变（未覆盖的键仍然跟随定义）
    patched = await _ok(conn, await client.patch(_BASE + f"/api-definitions/{d['id']}", headers=h,
                                                 json={"project_id": pid, "version": d["version"],
                                                       "request": _req('{"a":2}')}) )
    assert patched.status_code == 200, patched.text
    again_src = (await _get_case(client, h, pid, src["id"])).json()
    again_cp = (await _get_case(client, h, pid, cp["id"])).json()
    assert again_src["effective_request"]["body"]["content"] == '{"a":2}'
    assert again_cp["effective_request"] == again_src["effective_request"], \
        "副本的有效请求与源分叉了——覆盖层被复制成了快照"

    # ⑤ JSON 列互不影响：改副本的覆盖层与断言不许牵动源行。
    # 说清这条证明了什么：本仓的更新是「赋新对象」而不是原地 mutate，所以即使不 deepcopy
    # 今天这条路也恰好是绿的；这条钉的是**用户可见的保证**（复制之后两份互不影响），
    # deepcopy 是它的实现手段之一（见服务里那段分开写的注释）。
    add = await _ok(conn, await client.patch(_BASE + f"/api-cases/{cp['id']}", headers=h, json={
        "project_id": pid, "request": {"url": "http://svc/login-v3"},
        "assertions": [{"type": "status_code", "expected": 200}]}))
    assert add.status_code == 200, add.text
    again_src = (await _get_case(client, h, pid, src["id"])).json()
    again_cp = (await _get_case(client, h, pid, cp["id"])).json()
    assert again_src["request"] == {"url": "http://svc/login-v2"}
    assert again_src["assertions"] == []
    assert again_cp["request"]["url"] == "http://svc/login-v3"


async def test_copy_resets_identity_and_carries_content(client, conn, make_user) -> None:
    """契约 2：随抄内容、不随抄身份。责任人与排序位是**身份**，不是内容。"""
    boss, hb = await make_user("d671b1", admin=True)
    peer, hp = await make_user("d671b2")
    pid = await _proj(client, hb, "D671身份")
    await _member(client, conn, hb, pid, peer.id, "MEMBER")
    d = await _def(client, conn, hb, pid, "带数据集的接口")
    ds = await _ok(conn, await client.post(_BASE + "/datasets", headers=hb, json={
        "project_id": pid, "name": "登录数据", "columns": ["u", "p"],
        "rows": [["a", "1"], ["b", "2"]]}))
    assert ds.status_code == 201, ds.text
    dsid = ds.json()["id"]
    src = await _case(client, conn, hb, pid, d["id"], "数据驱动用例", dataset_id=dsid,
                      extractors=[{"var": "tok", "expr": "$.token"}], sort=7)

    # 由 peer 复制：责任人归操作者，不归源用例的作者
    r = await _copy(client, conn, hp, pid, src["id"], name="数据驱动用例B")
    assert r.status_code == 201, r.text
    cp = r.json()

    # 责任人归操作者（谁复制谁负责），排序位与新建同一条落法（CaseCreateIn.sort 缺省 0）：
    # 复制是创建路径，位置也按创建口径走，不去占源在人工序列里的那一格。
    # 这里刻意**不**断副本会排在列表哪一头 —— 接口用例列表今天排的是裸
    # `ORDER BY sort, id`，没接 `shared/reorder.sort_key`（那条说法只对已接 sort_key 的
    # 页面成立），而这一列今天全表都是 0，平手由 uuid4 主键兜底 → 位置等价于随机。
    # 断言「排在最前 / 排在最后」都会把 api_case_list 的既有缺口（R159）钉成期望行为。
    assert cp["owner_id"] == peer.id, "谁复制谁负责：副本不许替别人认领新资产"
    assert cp["sort"] == 0, "副本与新建同一条落法，不占源的人工序号位"
    # 随抄的四样
    assert cp["dataset_id"] == dsid, "数据集是这条用例的内容（行即变量层），随抄"
    # 创建路径落库走 `model_dump(exclude_none=True, by_alias=True)`，所以源行里就没有
    # `from` 这枚键（缺省 = last_response）；副本原样搬运，不许在这里被改写或补出键来。
    assert cp["extractors"] == [{"var": "tok", "expr": "$.token"}]
    assert cp["project_public"] == src["project_public"]
    assert cp["version_id"] == src["version_id"], "版本随抄（源为 NULL 才落项目默认版本）"
    assert cp["status"] == "normal"
    # 执行历史天然不在表上：副本没跑过，写回执（CaseOut）一个 run 字段都没有
    assert "last_run_status" not in cp and "pass_rate" not in cp, \
        "CaseOut 不该出现执行结果字段——那是列表行（CaseListRowOut）现算的"


async def test_copy_name_rules(client, conn, make_user) -> None:
    """契约 4：默认名撞车 409、空白 422、**显式重名不拦**。"""
    _, h = await make_user("d671c", admin=True)
    pid = await _proj(client, h, "D671名字")
    d = await _def(client, conn, h, pid, "下单接口")
    src = await _case(client, conn, h, pid, d["id"], "正常下单")

    first = await _copy(client, conn, h, pid, src["id"])
    assert first.status_code == 201, first.text
    assert first.json()["name"] == "正常下单 - 副本"

    # 连点两次行内复制 = 误触，不产出第二行一模一样的东西
    second = await _copy(client, conn, h, pid, src["id"])
    assert second.status_code == 409, second.text
    assert second.json()["details"]["name"] == "正常下单 - 副本"
    await conn.commit()  # 前置的「第一次复制」先落，这条零新行才有牙
    assert await _rows(conn, pid, "正常下单 - 副本") == 1, "409 那次不许留下行"

    # 显式给了名字就照收，哪怕撞名：本表没有项目级名字唯一性，新建同名用例今天也允许
    named = await _copy(client, conn, h, pid, src["id"], name="正常下单 - 副本")
    assert named.status_code == 201, named.text
    # 空白名 422（strip 之后为空也算空白）
    blank = await _copy(client, conn, h, pid, src["id"], name="   ")
    assert blank.status_code == 422, blank.text
    assert blank.json()["code"] == "validation_failed", blank.text


async def test_target_definition_two_states_and_protocol_gate(client, conn, make_user) -> None:
    """契约 5：落点是**定义**、两态（不给=留在源定义下 / 给了=去那个定义）。

    刻意没有 `module_set`：`api_case` 没有 module 列（列集见 models.py::ApiCase），
    「复制到哪个模块」等价于「搬源定义的模块」，那是定义侧的动作，不归复制。
    换定义要多走一道协议门：TCP 用例的 payload 覆盖层挂到 SQL 定义上会安静地留下一个
    永不生效的覆盖层——跑得通、界面上什么也没覆盖，那种洞查不出来。
    """
    _, h = await make_user("d671d", admin=True)
    pid = await _proj(client, h, "D671落点")
    d1 = await _def(client, conn, h, pid, "TCP甲", protocol="tcp", request=_tcp_req())
    d2 = await _def(client, conn, h, pid, "TCP乙", protocol="tcp", request=_tcp_req("other"))
    d3 = await _def(client, conn, h, pid, "HTTP丙")
    recycled_def = await _def(client, conn, h, pid, "已回收的接口")
    src = await _case(client, conn, h, pid, d1["id"], "TCP用例", request={"payload": "pong"})

    # ① 不给 definition_id = 留在源定义下
    stayed = await _copy(client, conn, h, pid, src["id"], name="留在原处")
    assert stayed.status_code == 201, stayed.text
    assert stayed.json()["definition_id"] == d1["id"]
    assert stayed.json()["request"] == {"payload": "pong"}

    # ② 给了 = 去那个定义（同协议），覆盖层按目标定义的协议重过一遍门
    moved = await _copy(client, conn, h, pid, src["id"], name="搬到TCP乙",
                        definition_id=d2["id"])
    assert moved.status_code == 201, moved.text
    assert moved.json()["definition_id"] == d2["id"]
    assert moved.json()["request"] == {"payload": "pong"}
    # 有效请求按**目标**定义合并：payload 来自副本自己，host/port 来自 TCP乙
    assert moved.json()["effective_request"]["payload"] == "pong"
    assert moved.json()["effective_request"]["host"] == "10.0.0.1"

    # ③ 跨协议 409，且零新行
    across = await _copy(client, conn, h, pid, src["id"], name="跨协议",
                         definition_id=d3["id"])
    assert across.status_code == 409, across.text
    assert across.json()["details"]["target_protocol"] == "http"
    await conn.commit()
    assert await _rows(conn, pid, "跨协议") == 0

    # ④ 目标定义不存在 / 已回收 → 404 且零新行
    missing = await _copy(client, conn, h, pid, src["id"], name="悬空目标",
                          definition_id="no-such-definition")
    assert missing.status_code == 404, missing.text
    dr = await _ok(conn, await client.post(_BASE + f"/api-definitions/{recycled_def['id']}/delete",
                                           headers=h, json={"project_id": pid}))
    assert dr.status_code == 200, dr.text
    onto_recycled = await _copy(client, conn, h, pid, src["id"], name="挂到回收定义",
                                definition_id=recycled_def["id"])
    assert onto_recycled.status_code == 404, onto_recycled.text
    await conn.commit()
    assert await _rows(conn, pid, "悬空目标") == 0
    assert await _rows(conn, pid, "挂到回收定义") == 0


async def test_recycled_source_and_definition_are_404(client, conn, make_user) -> None:
    """契约 7：回收站里的用例复制不出来；源定义已回收时用例整条不可达（同 _visible_case 口径）。"""
    _, h = await make_user("d671e", admin=True)
    pid = await _proj(client, h, "D671回收")
    d = await _def(client, conn, h, pid, "要回收的接口")
    d2 = await _def(client, conn, h, pid, "整个接口都回收了")
    c1 = await _case(client, conn, h, pid, d["id"], "回收掉的用例")
    c2 = await _case(client, conn, h, pid, d2["id"], "定义被回收的用例")

    gone = await _ok(conn, await client.post(_BASE + f"/api-cases/{c1['id']}/delete", headers=h,
                                             json={"project_id": pid}))
    assert gone.status_code == 200, gone.text
    r = await _copy(client, conn, h, pid, c1["id"])
    assert r.status_code == 404, r.text

    dd = await _ok(conn, await client.post(_BASE + f"/api-definitions/{d2['id']}/delete", headers=h,
                                           json={"project_id": pid}))
    assert dd.status_code == 200, dd.text
    r = await _copy(client, conn, h, pid, c2["id"])
    assert r.status_code == 404, r.text

    await conn.commit()  # 两次回收先落到自己的事务，再断零新行（见文件头的 harness 说明）
    assert await _rows(conn, pid, "回收掉的用例 - 副本") == 0
    assert await _rows(conn, pid, "定义被回收的用例 - 副本") == 0


async def test_copy_reruns_create_time_gates(client, conn, make_user) -> None:
    """契约 6：三条创建期的门在复制上重跑一遍，每条都验「报错且零新行」。

    三条前置都用**裸 SQL 造**，因为它们代表的是「今天接口已经存不进来、但库里存在」的
    老数据形状（数据集被彻底删掉、断言词表收紧前存的坏形状、草稿定义下没有 url 的用例）：
    用 API 造不出这些前置，用 API 造就等于没测到这一族。
    """
    _, h = await make_user("d671f", admin=True)
    pid = await _proj(client, h, "D671门")
    d = await _def(client, conn, h, pid, "有数据集的接口")

    # —— 门 A：绑定的数据集已经不在了 ——
    # 回收期数据集可以被硬删（data_set_delete 只拦未回收用例），api_case_restore 为此
    # 专门 409（R82）。副本不许成为第二条绕过那条检查的路。
    ds = await _ok(conn, await client.post(_BASE + "/datasets", headers=h, json={
        "project_id": pid, "name": "会被删掉的数据集", "columns": ["u"], "rows": [["a"]]}) )
    assert ds.status_code == 201, ds.text
    dsid = ds.json()["id"]
    c1 = await _case(client, conn, h, pid, d["id"], "绑数据集的用例", dataset_id=dsid)
    # 硬删数据集行（走 SQL：接口那条路被引用检查拦着，正是为了这一刻才用 SQL 模拟
    # 「用例还在回收期时数据集被删」这个真实发生过的时序）
    await conn.execute(text("DELETE FROM data_set WHERE id=:i"), {"i": dsid})
    await conn.commit()  # ← 前置必须落地，否则失败请求的 rollback 会把它撤回来，零新行就是假的
    a = await _copy(client, conn, h, pid, c1["id"], name="绑丢了的数据集")
    assert a.status_code == 404 and a.json()["details"]["dataset_id"] == dsid, a.text

    # —— 门 B：断言形状过写入层词表（script 断言缺正文，D78 之后存不进来的形状）——
    # 前置用裸 INSERT 造一行、**不用 UPDATE**：一整场共用一个 session，被 app 加载过的行
    # 停在 identity map 里，SQLAlchemy 对已存在的行会直接返回那个旧实例而不刷新属性，
    # 于是 UPDATE 进去的坏断言服务根本读不到（表现是「422 没出现」的假红，长得像我的门没写）。
    # 插一行 app 从没见过的行就没这个问题（同 D678 的同一手）。
    await conn.execute(text(
        "INSERT INTO api_case (id, project_id, definition_id, name, priority, assertions, "
        "sort, project_public, status, created_at, updated_at) "
        "VALUES (:id,:p,:d,:n,'P2',CAST(:a AS JSON),0,1,'normal',NOW(),NOW())"),
        {"id": "d671-bad-assert", "p": pid, "d": d["id"], "n": "历史坏断言用例",
         "a": '[{"type": "status_code", "expected": 200}, {"type": "script"}]'})
    await conn.commit()
    assert await _rows(conn, pid, "历史坏断言用例") == 1

    # 夹具自验：这份断言今天确实存不进来，否则本条测不到门（422 来自 pydantic 层，
    # 与复制里那道逐条校验是同一判据、不同入口）
    same = await client.post(_BASE + "/api-cases", headers=h, json={
        "project_id": pid, "definition_id": d["id"], "name": "同样的内容新建",
        "assertions": [{"type": "status_code", "expected": 200}, {"type": "script"}]})
    assert same.status_code == 422, "夹具失效：这份断言今天存得进来：" + same.text

    b = await _copy(client, conn, h, pid, "d671-bad-assert", name="繁殖坏断言")
    assert b.status_code == 422, b.text
    # 点名是第几条：整列一次校验只会报 `1.type`，用户对着自己第 2 条断言看到一个数字
    assert "第 2 条断言" in b.json()["message"], b.text
    assert b.json()["details"]["index"] == 1, b.text

    # —— 门 C：换定义后合并结果跑不动 → 422 ——
    # 草稿定义（无请求配置）+ 没覆盖 url 的用例 = merge_request 返回 None。
    # 源在 complete 定义下本来是跑得动的，所以这条只能靠**换定义**触达：
    # 它钉的是「可执行性按目标定义重算」，不是「源存在就免检」。
    draft = await _def(client, conn, h, pid, "草稿接口", request=None)
    assert draft["status"] == "draft", draft
    c3 = await _case(client, conn, h, pid, d["id"], "只覆盖了 header 的用例",
                     request={"headers": [["X-A", "1"]]})
    c = await _copy(client, conn, h, pid, c3["id"], name="搬到草稿", definition_id=draft["id"])
    assert c.status_code == 422, c.text

    await conn.commit()
    for nm in ("绑丢了的数据集", "繁殖坏断言", "搬到草稿"):
        assert await _rows(conn, pid, nm) == 0, f"{nm} 被拦下了却不干净：库里留了行"


async def test_retarget_onto_draft_definition_with_url_overlay_still_works(
        client, conn, make_user) -> None:
    """门 C 的反面：覆盖层自带 url 时，搬到草稿定义是**合法**的，不许顺手拦。

    和草稿定义 + 草稿用例那对判据逐字同源（api_case_create 末尾那句 merge 检查）：
    拦的是「跑不动」，不是「目标是草稿」。这条防的是把上一条的实现顺手改成
    「目标是草稿就 422」——那会拦掉一半本来能跑的复制。
    """
    _, h = await make_user("d671g", admin=True)
    pid = await _proj(client, h, "D671草稿")
    d = await _def(client, conn, h, pid, "完整接口")
    draft = await _def(client, conn, h, pid, "另一个草稿接口", request=None)
    src = await _case(client, conn, h, pid, d["id"], "自带 url 的用例",
                      request={"url": "http://svc/other"})

    r = await _copy(client, conn, h, pid, src["id"], name="搬到草稿但带url",
                    definition_id=draft["id"])
    assert r.status_code == 201, r.text
    cp = r.json()
    assert cp["definition_id"] == draft["id"]
    assert cp["effective_request"]["url"] == "http://svc/other"


async def test_archived_and_quota_and_permission_gates(client, conn, make_user) -> None:
    """契约 8 的三道门，逐条按**今天的真实作用**钉（别把注释写成比它做到的更大）。"""
    root, hb = await make_user("d671h1", admin=True)
    _, hm = await make_user("d671h2")  # 项目负责人（建项目当场把自己加成 PROJECT_ADMIN）
    pid = await _proj(client, hm, "D671门控")
    d = await _def(client, conn, hm, pid, "归档前的接口")
    src = await _case(client, conn, hm, pid, d["id"], "要被门拦住的用例")

    # 先归档进一个空间：配额按「项目所属空间」定位，没归档进空间的项目不受约束。
    # 顺序刻意是「配额 → 归档 → 权限」：配额那段必须在**没归档**的项目上量，否则看到的
    # 403 是归档门给的，测不到配额那一格。反过来「归档抢在配额前面」本身也是口径
    # （409 的原因必须是真凶，见 g25 同一判据），但那条由 g25 自己钉，这里不重复。
    org = await _ok(conn, await client.post(_BASE + "/system/orgs", headers=hb,
                                            json={"name": "D671组织", "code": "d671o"}))
    assert org.status_code == 201, org.text
    ws = await _ok(conn, await client.post(_BASE + "/system/workspaces", headers=hb, json={
        "org_id": org.json()["id"], "name": "D671空间"}))
    assert ws.status_code == 201, ws.text
    wsid = ws.json()["id"]
    asg = await _ok(conn, await client.post(_BASE + "/system/workspaces/projects/assign", headers=hb,
                                            json={"workspace_id": wsid, "target_project_id": pid}))
    assert asg.status_code == 200, asg.text

    # ② 配额门：kind="api" 数的是**定义**条数，所以硬拦截下「建定义」被拦而「复制用例」
    #    今天照样过（QUOTA_KEYS 五格里没有「接口用例数」，本刀也刻意不借 api 那一格——
    #    借了就会拿「接口数已达上限」去拦一次复制用例，见服务里那段）。
    #    这条绿是在**记录今天的真实缺口**：业主补上那一格时它会红，那是要求的红，
    #    届时把期望改成 409 quota_exceeded，并把 create / 批量 / 导入一起接上。
    q = await _ok(conn, await client.post(_BASE + "/system/workspaces/quota/update", headers=hb,
                                          json={"workspace_id": wsid, "limits": {"api": 0},
                                                "hard_enforce": True}))
    assert q.status_code == 200, q.text
    blocked = await client.post(_BASE + "/api-definitions", headers=hm, json={
        "project_id": pid, "name": "配额里建不出来的接口", "method": "GET", "path": "/x",
        "request": _req()})
    assert blocked.status_code == 409 and blocked.json()["code"] == "quota_exceeded", blocked.text
    passed = await _copy(client, conn, hm, pid, src["id"], name="配额下照样复制")
    assert passed.status_code == 201, \
        f"今天「接口用例数」没有配额格，用例复制不该被 api 那一格拦住：{passed.text}"

    # ① 归档门是**真门**：403 且零新行
    ar = await _ok(conn, await client.patch(_BASE + f"/projects/{pid}", headers=hm,
                                            json={"archived": True}))
    assert ar.status_code == 200, ar.text
    r = await _copy(client, conn, hm, pid, src["id"], name="归档里的副本")
    assert r.status_code == 403 and r.json()["code"] == "project_archived", r.text
    # 读路径照旧（归档 = 只读浏览可以）
    assert (await _get_case(client, hm, pid, src["id"])).status_code == 200

    # ③ 权限位复用 :create（不新造 :copy）；只读角色 403 且 details.perm 点名缺哪一位
    assert (await _ok(conn, await client.patch(_BASE + f"/projects/{pid}", headers=hm,
                                               json={"archived": False}))).status_code == 200
    ro, hr = await make_user("d671h3")
    await _member(client, conn, hb, pid, ro.id, "READONLY")
    assert (await _get_case(client, hr, pid, src["id"])).status_code == 200, "读得到才谈得上被拒"
    denied = await _copy(client, conn, hr, pid, src["id"], name="只读的副本")
    assert denied.status_code == 403, denied.text
    assert denied.json()["code"] == "insufficient_permission", denied.text
    assert denied.json()["details"]["perm"] == "api:case:create", denied.text

    await conn.commit()
    assert await _rows(conn, pid, "归档里的副本") == 0
    assert await _rows(conn, pid, "只读的副本") == 0


async def test_private_case_visibility(client, conn, make_user) -> None:
    """契约 7 的另一半：别人的私有用例 404（不泄露存在性），自己的私有随源不放开。"""
    boss, hb = await make_user("d671i1", admin=True)
    owner, ho = await make_user("d671i2")
    peer, hp = await make_user("d671i3")
    pid = await _proj(client, hb, "D671私有")
    await _member(client, conn, hb, pid, owner.id, "MEMBER")
    await _member(client, conn, hb, pid, peer.id, "MEMBER")
    d = await _def(client, conn, hb, pid, "公开接口")
    mine = await _case(client, conn, ho, pid, d["id"], "我的私有用例", project_public=False)

    # 普通成员复制别人的私有用例：404（同「不存在」，不额外确认它存在）
    r = await _copy(client, conn, hp, pid, mine["id"], name="别人的私有")
    assert r.status_code == 404, r.text

    # 自己的私有能复制，而且副本**仍然私有**：复制的人无权替内容作者把内容公开
    ok = await _copy(client, conn, ho, pid, mine["id"], name="我的私有副本")
    assert ok.status_code == 201, ok.text
    assert ok.json()["project_public"] is False

    await conn.commit()
    assert await _rows(conn, pid, "别人的私有") == 0
