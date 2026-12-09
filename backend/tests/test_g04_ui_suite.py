"""G04 §L17 补账：ui_suite（UI 测试套件）七端点的首批后端测试。

这一族端点此前全仓零测试（tests/ 下 grep ui_suite / ui-suites / suite_services 无命中）。
文件名按 §L15 的 G 编号惯例。每条腿在 docstring 里说清「它在拦什么谎」：

① CRUD 往返 + (sort, name) 排序 + PATCH 语义（None=不改；description_set 才是清空声明位）。
② 项目内重名：create 与 update 两路都拦（回收站墓碑同样占名，话术点名「先恢复或彻底删除」）；
   跨项目同名放行——dup 的尺子量的是项目，不是全库。
③ update 的重名查必须排除自己：测试库 collation 是 utf8mb4_0900_ai_ci（不判大小写），
   「Smoke A」改名「SMOKE A」在 Python 字符串上不等、在 SQL 相等——exclude 摘掉就会
   自己撞上自己（「改个大小写改不动」的假冲突）。这条腿是 exclude=s.id 唯一的活体证据。
④ 跨项目隔离：取不到、改不动、删不掉、purge 不动手（与不存在同 404，不向探测者确认
   「别处存在」）；非成员整个项目 403 forbidden。
⑤ 回收站语义：delete 软删（默认列表藏、include_recycled 才给 recycled 附加数组）；
   重复 delete 404；正常态 restore 404、正常态 purge 409 not_recycled——拒绝，不静默成功。
⑥ purge：confirm_name 逐字（name_mismatch 409）；物理删除不陪葬——组内用例（含回收态
   用例）只摘 suite_id，detached_cases 回执真数；墓碑随物理删除消失，名字释放。
⑦ case_count 口径 = project + visible_clause(UiCase) + status != recycled 三条谓词，
   与 GET /ui-cases?suite_id= 同源：徽标和列表在项目管理员与受限成员两副透镜下都数同一个数。
   回收的用例不进徽标；别的套件的用例不进本套件徽标。
⑧ 套件删除没有「还有用例」拦截轴（suite_id 是归属指针不是引用，suite_services.delete 的
   docstring 点名这条判断）：delete 200、用例一条不动、suite_id 筛选照常筛得到、
   restore 后编组原样回来。这是钉现状——哪天加保护，这条腿先红。
⑨ 回收站「删除人」：delete 把 updated_by 落成回收者、列表回填 updated_by_name 给人名
   不给 id；restore 刻意不写 updated_by（谁删的这条可追责的写不许被恢复动作抹掉）。
⑩ 只读成员：读 200；create/update/delete/restore/purge 五条写路径 403
   insufficient_permission（details.perm 点名缺哪位）；工具面 ui_suite_purge 缺席
   （tool=False 漏进工具面=权限绕过），五个常驻在位、effect 各归各位。

发现（不迁就、只钉现状，细节见卡片报告）：restore 的「回收期间名字被占 → 409」分支在
当前 schema 下不可达——uq_ui_suite_project_name 不含 status，墓碑占名时根本建不出同名
正常行（create 会被 _dup_check 的墓碑分支先 409 拦死），那段 409 是结构上走不到的防御
代码，所以这里不写它的断言（写了只会「永远绿」，没有正向对照可讲）。
"""
from __future__ import annotations

from typing import Any

from httpx import AsyncClient

_STEPS = [{"id": "open1", "type": "open", "input": "/ui/home"}]


async def _setup(client: AsyncClient, make_user, tag: str):
    boss, hb = await make_user("uitboss" + tag, name="赵老板")
    pid = (await client.post("/api/v1/projects", json={"name": "uits" + tag}, headers=hb)).json()["id"]
    return boss, hb, pid


async def _mk(client: AsyncClient, h, pid, name, **kw) -> dict[str, Any]:
    r = await client.post("/api/v1/ui-suites", json={"project_id": pid, "name": name, **kw}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _list(client: AsyncClient, h, pid, **params) -> dict[str, Any]:
    r = await client.get("/api/v1/ui-suites", params={"project_id": pid, **params}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def _patch(client: AsyncClient, h, pid, sid, **body):
    return await client.patch("/api/v1/ui-suites/" + sid, json={"project_id": pid, **body}, headers=h)


async def _verb(client: AsyncClient, h, pid, sid, verb, **body):
    return await client.post("/api/v1/ui-suites/" + sid + "/" + verb,
                             json={"project_id": pid, **body}, headers=h)


async def _case(client: AsyncClient, h, pid, name, **kw) -> dict[str, Any]:
    r = await client.post("/api/v1/ui-cases",
                          json={"project_id": pid, "name": name, "steps": list(_STEPS), **kw}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _case_delete(client: AsyncClient, h, pid, cid):
    return await client.post("/api/v1/ui-cases/" + cid + "/delete", json={"project_id": pid}, headers=h)


async def _case_rows(client: AsyncClient, h, pid, **params) -> list[dict[str, Any]]:
    r = await client.get("/api/v1/ui-cases", params={"project_id": pid, **params}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()["items"]


async def test_create_update_roundtrip_and_sort_order(client: AsyncClient, make_user) -> None:
    """① 创建出参、(sort, name) 排序、PATCH 的 None=不改与 description_set 清空声明位。

    拦的谎：PATCH 把「没传」当「清空」（改个排序就把描述洗掉）；sort 列没生效
    （前端拖拽排序存了个寂寞）。
    """
    boss, h, pid = await _setup(client, make_user, "RT")
    s = await _mk(client, h, pid, "AAA", sort=10, description="甲描述")
    assert s["name"] == "AAA" and s["sort"] == 10 and s["description"] == "甲描述"
    assert s["status"] == "normal" and s["case_count"] == 0
    assert s["created_by"] == boss.id and s["updated_by"] == boss.id
    assert s["created_at"] and s["created_at"].endswith("+00:00"), "naive 时间串到前端按本地时区解析差 8 小时"
    await _mk(client, h, pid, "BBB", sort=5)
    await _mk(client, h, pid, "CCC", sort=5)

    # 排序键是 (sort, name)：5 排在 10 前，同 sort 按名
    assert [i["name"] for i in (await _list(client, h, pid))["items"]] == ["BBB", "CCC", "AAA"]

    r = await _patch(client, h, pid, s["id"], name="AAA2")
    assert r.status_code == 200 and r.json()["name"] == "AAA2", r.text
    assert r.json()["description"] == "甲描述", "PATCH 不带 description = 一个字都不改"
    assert r.json()["updated_by"] == boss.id
    assert r.json()["updated_by_name"] is None, "单行出口不回填人名（列表侧才补名字，与 ui_case 同尺）"
    r2 = await _patch(client, h, pid, s["id"], sort=7)
    assert r2.status_code == 200 and r2.json()["sort"] == 7, r2.text
    assert [i["name"] for i in (await _list(client, h, pid))["items"]] == ["BBB", "CCC", "AAA2"]
    # 清空描述必须走 description_set 声明位；不带声明的 description=None 是「没传」
    r3 = await _patch(client, h, pid, s["id"], description=None, sort=7)
    assert r3.status_code == 200 and r3.json()["description"] == "甲描述", r3.text
    r4 = await _patch(client, h, pid, s["id"], description_set=True, description=None)
    assert r4.status_code == 200 and r4.json()["description"] is None, r4.text


async def test_duplicate_name_on_create_update_and_tombstone(client: AsyncClient, make_user) -> None:
    """② 重名门：create/update 两路都拦、墓碑占名单独一句话、跨项目同名放行。

    拦的谎：update 路漏了 _dup_check（两个套件同名进编组界面，按名筛选就歧义）；
    墓碑分支被摘（用户撞上的是数据库唯一键错误，读不出「先恢复它」）。
    """
    _, h, pid = await _setup(client, make_user, "DUP")
    await _mk(client, h, pid, "冒烟套件")
    # create 重名：服务层先于唯一键给出可读文案
    r = await client.post("/api/v1/ui-suites", json={"project_id": pid, "name": "冒烟套件"}, headers=h)
    assert r.status_code == 409 and r.json()["code"] == "conflict", r.text
    assert r.json()["details"]["name_exists"] is True
    # update 撞别人的名字：同样 409，且失败是干净的（b 的名字没被改走）
    b = await _mk(client, h, pid, "回归套件")
    r2 = await _patch(client, h, pid, b["id"], name="冒烟套件")
    assert r2.status_code == 409 and r2.json()["code"] == "conflict", r2.text
    assert [i["name"] for i in (await _list(client, h, pid))["items"]] == ["冒烟套件", "回归套件"]
    # 原样 PATCH 自己（name 未变）根本不进 dup 查：200
    assert (await _patch(client, h, pid, b["id"], name="回归套件")).status_code == 200

    # 墓碑占名：回收后同名 create 409，文案必须点名「回收站」（否则用户读不出所以然）
    assert (await _verb(client, h, pid, b["id"], "delete")).status_code == 200
    r3 = await client.post("/api/v1/ui-suites", json={"project_id": pid, "name": "回归套件"}, headers=h)
    assert r3.status_code == 409 and "回收站" in r3.json()["message"], r3.text
    assert r3.json()["details"].get("recycled") is True

    # 跨项目同名放行：dup 的尺子量的是项目，不是全库
    _, h2, pid2 = await _setup(client, make_user, "DUP2")
    assert (await client.post("/api/v1/ui-suites",
                              json={"project_id": pid2, "name": "冒烟套件"}, headers=h2)).status_code == 201


async def test_rename_case_insensitive_dup_excludes_self(client: AsyncClient, make_user) -> None:
    """③ exclude=s.id 的唯一活体证据：不判大小写的 collation 下「改个大小写」也走 dup 查。

    「Smoke A」→「SMOKE A」：Python 里两个串不等，守卫放行、真的去查库；库里
    utf8mb4_0900_ai_ci 判等，唯一能查到的是自己。exclude=s.id 摘掉，这条 PATCH 就
    变成 409「UI 套件名已存在」——用户视角是「我就改个大小写，它说名字被占」。
    """
    _, h, pid = await _setup(client, make_user, "CASE")
    s = await _mk(client, h, pid, "Smoke A")
    r = await _patch(client, h, pid, s["id"], name="SMOKE A")
    assert r.status_code == 200, r.text
    assert r.json()["name"] == "SMOKE A", "改名要真的落库，不是原样回显"
    listing = await _list(client, h, pid)
    assert [i["name"] for i in listing["items"]] == ["SMOKE A"], "还是那一条，不是多出一条"
    # 排除的是「自己这一行」而不是「同名豁免」：换个真名字撞别人依旧 409（②已钉）；
    # 同项目再建不同名套件不受影响
    assert (await client.post("/api/v1/ui-suites",
                              json={"project_id": pid, "name": "smoke b"}, headers=h)).status_code == 201


async def test_cross_project_isolation(client: AsyncClient, make_user) -> None:
    """④ A 项目的套件，B 项目成员取不到、改不动、删不掉、purge 不动手；非成员 403。

    拦的谎：_ui_suite 漏了 project_id 谓词（跨项目越权，比泄露更糟的是能删）；
    跨项目回 403（那等于向探测者确认「这个 id 在别处存在」——本仓口径是与不存在同 404）。
    """
    _, ha, pid_a = await _setup(client, make_user, "ISOA")
    _, hb, pid_b = await _setup(client, make_user, "ISOB")
    s = await _mk(client, ha, pid_a, "私密套件")

    # B 管理员（对项目 B 是 admin，对项目 A 是外人）碰 A 的套件：与不存在同 404
    r = await client.get("/api/v1/ui-suites",
                         params={"project_id": pid_b, "include_recycled": True}, headers=hb)
    assert r.status_code == 200 and r.json()["items"] == [], "列表按项目过滤，B 看不到 A 的套件"
    r2 = await _patch(client, hb, pid_b, s["id"], name="劫持")
    assert r2.status_code == 404 and r2.json()["code"] == "not_found", r2.text
    r3 = await _verb(client, hb, pid_b, s["id"], "delete")
    assert r3.status_code == 404 and r3.json()["code"] == "not_found", r3.text
    r4 = await _verb(client, hb, pid_b, s["id"], "purge", confirm_name="私密套件")
    assert r4.status_code == 404 and r4.json()["code"] == "not_found", r4.text
    # 什么都没发生：A 的套件还在、名字没被改走
    assert [i["name"] for i in (await _list(client, ha, pid_a))["items"]] == ["私密套件"]

    # 非成员在项目门上就被拦（403 forbidden，与不存在项目同码）：读写都不放行
    stranger, hs = await make_user("uitstranger")
    r5 = await client.get("/api/v1/ui-suites", params={"project_id": pid_a}, headers=hs)
    assert r5.status_code == 403 and r5.json()["code"] == "forbidden", r5.text
    r6 = await client.post("/api/v1/ui-suites", json={"project_id": pid_a, "name": "塞一个"}, headers=hs)
    assert r6.status_code == 403 and r6.json()["code"] == "forbidden", r6.text


async def test_recycle_bin_lifecycle(client: AsyncClient, make_user) -> None:
    """⑤ 软删/隐藏/显形/恢复/拒绝静默成功：回收站状态机的每一条边。

    拦的谎：delete 改真删（数据没了）；include_recycled 语义反了；restore 对正常态
    套件静默 200（前端「恢复」按钮点了个空）；purge 对正常态套件直接物理删除
    （少一步确认就能丢数据）；重复 delete 静默 200。
    """
    _, h, pid = await _setup(client, make_user, "RCY")
    s = await _mk(client, h, pid, "待回收")

    # delete = 软删：200，默认列表消失，recycled 也是空（默认口径不给回收站）
    r = await _verb(client, h, pid, s["id"], "delete")
    assert r.status_code == 200, r.text
    assert r.json()["ok"] is True
    default = await _list(client, h, pid)
    assert default["items"] == [] and default["recycled"] == [], "默认口径连回收站数组都是空的"

    # include_recycled=True：items 仍只给正常态，回收件走 recycled 附加数组
    both = await _list(client, h, pid, include_recycled=True)
    assert both["items"] == [], "回收件不混进 items——混进去前端列表就见了"
    assert [i["name"] for i in both["recycled"]] == ["待回收"]
    assert both["recycled"][0]["status"] == "recycled"

    # 重复 delete：回收站里没有第二次——404，不是幂等 200
    r2 = await _verb(client, h, pid, s["id"], "delete")
    assert r2.status_code == 404 and r2.json()["code"] == "not_found", r2.text

    # restore 回来：正常态重现 items，recycled 清空
    r3 = await _verb(client, h, pid, s["id"], "restore")
    assert r3.status_code == 200, r3.text
    back = await _list(client, h, pid, include_recycled=True)
    assert [i["name"] for i in back["items"]] == ["待回收"] and back["recycled"] == []

    # 对正常态 restore：404「不在回收站」——拒绝，不是静默成功
    r4 = await _verb(client, h, pid, s["id"], "restore")
    assert r4.status_code == 404 and "回收站" in r4.json()["message"], r4.text
    # 对正常态 purge：409 not_recycled——必须先回收再彻底删除，两步确认不可跳
    r5 = await _verb(client, h, pid, s["id"], "purge", confirm_name="待回收")
    assert r5.status_code == 409 and r5.json()["code"] == "not_recycled", r5.text
    assert (await _list(client, h, pid))["items"], "被拒绝的 purge 之后套件必须还活着"


async def test_purge_detaches_cases_and_frees_name(client: AsyncClient, make_user) -> None:
    """⑥ purge 三件事：confirm_name 逐字、物理删除不陪葬用例、名字随墓碑释放。

    拦的谎：confirm_name 不做逐字比对（手滑删错）；级联删掉组内用例（用例是无辜的）；
    detached_cases 回执是编的；purge 后墓碑还在、同名永远建不出来。
    """
    _, h, pid = await _setup(client, make_user, "PRG")
    s = await _mk(client, h, pid, "解散组")
    c1 = await _case(client, h, pid, "组内活用例", suite_id=s["id"])
    c2 = await _case(client, h, pid, "组内回收用例", suite_id=s["id"])
    # 把 c2 放进用例回收站：purge 摘 suite_id 不区分用例状态，detach 计数含它
    assert (await _case_delete(client, h, pid, c2["id"])).status_code == 200

    assert (await _verb(client, h, pid, s["id"], "delete")).status_code == 200
    # 确认名逐字：差一个字都不删
    r = await _verb(client, h, pid, s["id"], "purge", confirm_name="解散")
    assert r.status_code == 409 and r.json()["code"] == "name_mismatch", r.text
    assert (await _list(client, h, pid, include_recycled=True))["recycled"], "被拒的 purge 之后墓碑还在"

    r2 = await _verb(client, h, pid, s["id"], "purge", confirm_name="解散组")
    assert r2.status_code == 200, r2.text
    body = r2.json()
    assert body["ok"] is True and body["purged_suites"] == 1
    assert body["detached_cases"] == 2, "回执必须真数：活用例 + 回收用例都被摘了组"

    # 用例无陪葬：两条都在，只是组归属没了
    assert (await _case_rows(client, h, pid, suite_id=s["id"])) == [], "套件没了，按旧 suite_id 不再筛得到"
    assert {c["id"] for c in await _case_rows(client, h, pid)} == {c1["id"]}, "活用例还在，只是不属于任何组"
    assert {c["id"] for c in await _case_rows(client, h, pid, recycled=True)} == {c2["id"]}, "回收用例也无辜生还"
    for row in await _case_rows(client, h, pid, recycled=True):
        assert row["suite_id"] is None, "detach 要落到每一行"

    # 名字释放：purge 删掉的是墓碑本身，同名可以重新注册
    assert (await client.post("/api/v1/ui-suites",
                              json={"project_id": pid, "name": "解散组"}, headers=h)).status_code == 201


async def test_case_count_matches_case_list(client: AsyncClient, make_user) -> None:
    """⑦ _case_counts 口径：project + visible_clause + 排除回收态，与用例列表同源同数。

    两副透镜各数一遍：项目创建者是 PROJECT_ADMIN（visible_clause 全见）；补一个 MEMBER
    成员，用 project_public=False 的私有用例造出可见性差异——徽标和
    GET /ui-cases?suite_id= 行数必须一致。
    拦的谎：徽标把回收用例算进去（点开列表却少一条）；计数没按 visible 过滤
    （徽标给成员看了他点不开的私有用例）；忘了套件谓词数成全项目。
    """
    _, h, pid = await _setup(client, make_user, "CNT")
    s1 = await _mk(client, h, pid, "甲组")
    s2 = await _mk(client, h, pid, "乙组")
    await _case(client, h, pid, "甲-1", suite_id=s1["id"])
    await _case(client, h, pid, "甲-2", suite_id=s1["id"])
    c3 = await _case(client, h, pid, "甲-回收", suite_id=s1["id"])
    await _case(client, h, pid, "乙-1", suite_id=s2["id"])
    assert (await _case_delete(client, h, pid, c3["id"])).status_code == 200

    items = {i["name"]: i for i in (await _list(client, h, pid))["items"]}
    assert items["甲组"]["case_count"] == 2, "回收用例不进徽标（甲组挂 3 条只算 2 条）"
    assert items["乙组"]["case_count"] == 1, "计数按套件谓词，不是全项目 4"
    # 徽标 = 列表行数，同口径两侧对齐（管理员透镜）
    assert len(await _case_rows(client, h, pid, suite_id=s1["id"])) == items["甲组"]["case_count"]

    # 回收态套件走 recycled 数组时，case_count 同口径可算（徽标不是只给正常行算）
    assert (await _verb(client, h, pid, s2["id"], "delete")).status_code == 200
    both = await _list(client, h, pid, include_recycled=True)
    assert [i["case_count"] for i in both["recycled"]] == [1]

    # 受限透镜：MEMBER 只看得见 project_public 或自己的用例；别人藏的私有用例
    # 既不进他的列表行、也不进他的徽标（两边同数才不许「徽标虚高」）
    member, hm = await make_user("uitmember", name="钱成员")
    assert (await client.put(f"/api/v1/projects/{pid}/members/{member.id}",
                             json={"role_code": "MEMBER"}, headers=h)).status_code == 200
    await _case(client, h, pid, "甲-私有", suite_id=s1["id"], project_public=False)
    admin_items = {i["name"]: i for i in (await _list(client, h, pid))["items"]}
    assert admin_items["甲组"]["case_count"] == 3, "管理员全见：私有用例进他的徽标"
    assert len(await _case_rows(client, h, pid, suite_id=s1["id"])) == 3
    mem_items = {i["name"]: i for i in (await _list(client, hm, pid))["items"]}
    assert set(mem_items) == {"甲组"}, "套件全员可见（UiSuite 无可见性列）；乙组已回收，不进正常列表"
    assert mem_items["甲组"]["case_count"] == 2, "成员徽标不许把他点不开的私有用例算进去"
    mem_rows = await _case_rows(client, hm, pid, suite_id=s1["id"])
    assert len(mem_rows) == 2 == mem_items["甲组"]["case_count"], "徽标与列表两副口径必须数同一个数"


async def test_delete_suite_keeps_cases_and_groups(client: AsyncClient, make_user) -> None:
    """⑧ 钉现状：delete 没有「还有用例」保护轴。

    suite_services.delete 不数用例（源码判断：套件是用例的归属指针不是被引用对象，
    用例不陪葬、也不拦删）。这条腿钉住现状——用例一条不少、按旧 suite_id 筛选照常、
    restore 后编组原样。哪天加了保护或级联删除，这条先红，逼改动者来对账。
    """
    _, h, pid = await _setup(client, make_user, "KEEPC")
    s = await _mk(client, h, pid, "有货的组")
    c1 = await _case(client, h, pid, "遗珠一号", suite_id=s["id"])
    c2 = await _case(client, h, pid, "遗珠二号", suite_id=s["id"])

    # 组里有两条用例，delete 依然 200：没有 case-count 保护
    r = await _verb(client, h, pid, s["id"], "delete")
    assert r.status_code == 200, r.text
    # 用例纹丝不动，且仍按旧 suite_id 筛得到（归属指针还在，列表不 join 套件状态）
    rows = await _case_rows(client, h, pid, suite_id=s["id"])
    assert {c["id"] for c in rows} == {c1["id"], c2["id"]}, "delete 不 detach 也不级联——那是 purge 的活"
    # restore 后编组天然是原样（不用重新编组）
    assert (await _verb(client, h, pid, s["id"], "restore")).status_code == 200
    after = {i["name"]: i for i in (await _list(client, h, pid))["items"]}
    assert after["有货的组"]["case_count"] == 2, "恢复即恢复编组，徽标跟着回来"


async def test_recycle_bin_deleter_identity(client: AsyncClient, make_user) -> None:
    """⑨ 回收站「删除人」列的数据来源：updated_by 落回收者、出参回人名；restore 不抹痕。

    回收站界面要说「谁、什么时候删的」。delete 把 updated_by/updated_at 写成回收动作；
    列表回填 updated_by_name（给人名，不给 id）。restore 刻意不回写 updated_by——
    否则「谁删的」被恢复动作洗掉，追责链断。
    """
    _, h, pid = await _setup(client, make_user, "DLTR")
    deleter, hd = await make_user("uitdeleter", name="钱回收")
    assert (await client.put(f"/api/v1/projects/{pid}/members/{deleter.id}",
                             json={"role_code": "PROJECT_ADMIN"}, headers=h)).status_code == 200
    s = await _mk(client, h, pid, "被人删的组")

    r = await _verb(client, hd, pid, s["id"], "delete")
    assert r.status_code == 200, r.text
    row = (await _list(client, h, pid, include_recycled=True))["recycled"][0]
    assert row["updated_by"] == deleter.id, "回收站里的 updated_by 必须是回收者，不是创建者"
    assert row["updated_by_name"] == "钱回收", "出参给人名不给 id（前端直接渲染）"
    assert s["id"] == row["id"] and "created_by_name" not in row, "单行/列表都只回填删除人（模型没这列）"

    assert (await _verb(client, h, pid, s["id"], "restore")).status_code == 200
    # restore 不写 updated_by：恢复后这一列仍是「最后删它的人」
    row2 = (await _list(client, h, pid))["items"][0]
    assert row2["updated_by"] == deleter.id, "restore 把删除人洗掉=追责链断，这里是防它的闸"


async def test_readonly_member_and_tool_surface(client: AsyncClient, make_user) -> None:
    """⑩ 只读成员：读放行、五条写路径全 403 且 details.perm 点名；工具面收口。

    ui_suite_purge 是 tool=False：漏进 /agent/tools 等于给了 agent 一条绕过两步确认
    的物理删除通道。delete/purge 是 destructive、restore 是 write——effect 说错，
    agent 侧的确认策略就配反。
    """
    _, h, pid = await _setup(client, make_user, "RO")
    s = await _mk(client, h, pid, "只读看组")
    ro, hr = await make_user("uitreadonly", name="孙观察")
    assert (await client.put(f"/api/v1/projects/{pid}/members/{ro.id}",
                             json={"role_code": "READONLY"}, headers=h)).status_code == 200

    r = await client.get("/api/v1/ui-suites", params={"project_id": pid}, headers=hr)
    assert r.status_code == 200 and len(r.json()["items"]) == 1, "读门不误伤"

    rr = await client.post("/api/v1/ui-suites", json={"project_id": pid, "name": "写不动"}, headers=hr)
    assert rr.status_code == 403, rr.text
    assert rr.json()["code"] == "insufficient_permission" and rr.json()["details"]["perm"] == "ui:suite:create"
    for r2, want in ((await _patch(client, hr, pid, s["id"], name="改不动"), "ui:suite:update"),
                     (await _verb(client, hr, pid, s["id"], "delete"), "ui:suite:delete"),
                     (await _verb(client, hr, pid, s["id"], "restore"), "ui:suite:update"),
                     (await _verb(client, hr, pid, s["id"], "purge", confirm_name="只读看组"), "ui:suite:delete")):
        assert r2.status_code == 403, r2.text
        assert r2.json()["code"] == "insufficient_permission", r2.text
        assert r2.json()["details"]["perm"] == want, f"details.perm 该点名 {want}，实际 {r2.json()['details']}"
    # 403 之后数据无损
    assert [i["name"] for i in (await _list(client, h, pid))["items"]] == ["只读看组"]

    tools = (await client.get("/api/v1/agent/tools", params={"project_id": pid}, headers=h)).json()["items"]
    by_name = {t["name"]: t for t in tools}
    assert "ui_suite_purge" not in by_name, "tool=False 的 purge 漏进工具面 = 物理删除的后门"
    for name_, effect in (("ui_suite_list", "read"), ("ui_suite_create", "write"),
                          ("ui_suite_update", "write"), ("ui_suite_delete", "destructive"),
                          ("ui_suite_restore", "write")):
        assert name_ in by_name, f"{name_} 该在工具面"
        assert by_name[name_]["effect"] == effect, f"{name_} effect 说错，确认策略会配反"
    # READONLY 的工具面：读工具在、写工具整体消失（服务端 perm 过滤，不是前端藏）
    ro_names = {t["name"] for t in
                (await client.get("/api/v1/agent/tools", params={"project_id": pid}, headers=hr)).json()["items"]}
    assert "ui_suite_list" in ro_names
    for w in ("ui_suite_create", "ui_suite_update", "ui_suite_delete", "ui_suite_restore"):
        assert w not in ro_names, f"READONLY 工具面漏出 {w}"
