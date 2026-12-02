"""D330 判据刀：功能用例的「需求单号」绑定（审计 A9）。

钉的契约（每条都能在 services.py 指到实现，测绘与裁定见台账 §121/§122）：

1. **一列的形状**：可空、`varchar(120)`、有索引。三个数各有理由——可空＝「没绑需求」是
   真实常态不是漏填；120 与 MS 同宽（`V78__v1.8_release.sql:78`），因为这列装的是**别家
   系统的单号**，长度不归我们定；索引是因为它进了高级搜索白名单（MS 同法，
   `ExtTestCaseMapper.xml:112-120`）。纯加列在门禁 ⑧ 的整库快照差集里是「没有新表」，
   看不见——所以这一条就是 0074 的真断言（与 0073 同一个道理，见 `test_d329_inbox.py` 第 11 段）。
2. **空串/纯空白在门口就拒**：可空列的「空」是 None，空串是它的错误编码（缺陷 tags 同法，
   用 `field_validator`）。不拦的话 `EQUALS ""` 会筛出一批画着空链接的行。
3. **`demand_id` 是自由文本，没有哨兵**：`"other"` 在这里是一个**合法单号**。
   ⚠ MS 的 `"other"` 之所以特殊，是因为它的自由文本存在**另一列** `demand_name`
   （`batchRelateDemand:3527-3531`：非 other 时把 demandName 清空）。本仓只有一列，
   哨兵没有另一半可指——照搬会把一个正常单号判成脏数据。台账 §122.2 记这次推翻。
4. **三态哨兵**：不带 `demand_id_set` = 不改、带 null = 清空、带值 = 改（`owner_set`
   / `module_set` 同尺，更新与批量两条路都要有）。清空是能力，不是副作用。
5. **`empty_update` 认得新字段**：只给「清空」是一次真更新，不许被 422 拦住。
   这是加字段时最容易漏的一处（判据是手写的「一个字段都没给」）。
6. **复制随抄**：副本带源用例的单号。⚠ 这里推翻了我原先记的「需求不随抄」——那条把
   **用例版本**轴（A10：`ref_id`/用例 `version_id` 不建，故复制无版本可抄）当成了
   **项目版本**轴（D295：`functional_case.version_id` 是真实列且复制随抄）。
   本仓 `demand_id` 是真实列 ⇒ 与 version_id 同侧，随抄。MS 亦随抄
   （`copyTestCaseBath:3354-3400` 整行搬）。
7. **「不动」这一格真不动**：改优先级/改模块/回收都不清单号（四个写口共用 ORM 赋值，
   任何一处顺带写 payload 默认值都会把别的操作变成清空，而这种洞在「就地测那一列」的用例里看不见）。

【不证明什么】权限位不测：更新与批量都走既有的 `functional:case:update`，
`test_d232_functional_case_batch_update.py::test_readonly_cannot_batch_update` 已钉过那条腿，
换一列不换判据。
"""
from __future__ import annotations

import json

from sqlalchemy import inspect, text

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _case(client, h, pid: str, name: str, **kw):
    """原始 Response：钉 422 的那几条要 status_code 与 text，不能被 json 化掉。"""
    return await client.post(_BASE + "/functional-cases",
                             json={"project_id": pid, "name": name, **kw}, headers=h)


async def _mk(client, h, pid: str, name: str, **kw) -> dict:
    """成功路径专用：断言 201 并回 body。**这些用例的正对照**——创建坏了会红在这里，
    而不是在下一行以 `'Response' object is not subscriptable` 的形式红。"""
    r = await _case(client, h, pid, name, **kw)
    assert r.status_code == 201, f"创建「{name}」失败 {r.status_code}: {r.text}"
    return r.json()


async def _get(client, h, pid: str, cid: str) -> dict:
    r = await client.get(_BASE + f"/functional-cases/{cid}",
                         params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def _names(client, h, pid: str, **params) -> set[str]:
    r = await client.get(_BASE + "/functional-cases",
                         params={"project_id": pid, "current": 1, "size": 50, **params},
                         headers=h)
    assert r.status_code == 200, r.text
    return {i["name"] for i in r.json()["items"]}


def _filter(field: str, op: str, value: str) -> str:
    """D47-a 条件组：字段白名单来自 FUNCTIONAL_CASE_LIST_FILTER（D281 同法）。"""
    return json.dumps({"search_mode": "AND", "conditions": [
        {"field": field, "operator": op, "value": value},
    ]})


async def _batch(client, h, pid: str, ids: list[str], **kw):
    return await client.post(_BASE + "/functional-cases/batch-update",
                             json={"project_id": pid, "case_ids": ids, **kw}, headers=h)


async def _patch(client, h, pid: str, cid: str, **kw):
    return await client.patch(_BASE + f"/functional-cases/{cid}",
                              json={"project_id": pid, **kw}, headers=h)


# ══════════════════ 1. 迁移形状：0074 的真断言 ══════════════════

async def test_demand_column_shape_in_the_migrated_db(conn) -> None:
    """列 + 可空 + 宽度 + 索引逐个点名。

    宽度为什么钉数而不是只钉「有这一列」：收窄到 64（本仓 id 列的惯用宽度）在本文件
    **所有其他断言里都是绿的**——我用的单号都是十来个字。而线上第 65 个字符那一刻
    要么静默截断（非严格模式）要么 1406（严格模式），两种都不是查得动的坏法。
    """

    def _read(sync_conn) -> dict:
        insp = inspect(sync_conn)
        return {
            "cols": {c["name"]: c for c in insp.get_columns("functional_case")},
            "idx": {i["name"] for i in insp.get_indexes("functional_case")},
        }

    got = await conn.run_sync(_read)
    assert "demand_id" in got["cols"], (
        f"库里没有 demand_id（alembic 没升到 0074？）：{sorted(got['cols'])}")
    assert got["cols"]["demand_id"]["nullable"] is True, \
        "没绑需求是常态，列必须可空（空串不是它的替身，见第 2 段）"
    assert got["cols"]["demand_id"]["type"].length == 120, (
        f"宽度应与 MS 同宽 120（装的是别家系统的单号）：实际 {got['cols']['demand_id']['type'].length}")
    assert "ix_functional_case_demand_id" in got["idx"], (
        f"进了高级搜索却没索引 = 每次筛选全表扫：{sorted(got['idx'])}")


# ══════════════════ 2. 写入、读出与筛选 ══════════════════

async def test_create_binds_and_reads_back_everywhere(client, make_user) -> None:
    """创建时给单号 ⇒ 回执、列表、详情三处都有，且高级搜索筛得出。

    列表出参单独钉一次：漏了它，前端只能在详情页看见单号，列表页的「按需求筛」会筛出
    一批看不出绑了什么的行——**筛得出生不了**比筛不出更难查。
    """
    _, h = await make_user("d330a", admin=True)
    pid = await _proj(client, h, "D330绑定")
    r = await _case(client, h, pid, "登录成功", demand_id="REQ-1024")
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["demand_id"] == "REQ-1024"
    assert (await _get(client, h, pid, body["id"]))["demand_id"] == "REQ-1024"

    r = await client.get(_BASE + "/functional-cases",
                         params={"project_id": pid, "current": 1, "size": 50}, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["items"][0]["demand_id"] == "REQ-1024", "列表出参漏了这一列"

    # EQUALS = 按单号找用例；CONTAINS = 只记得单号的一段（MS 两路都开：
    # ExtTestCaseMapper.xml:113 in(...) / :117 like）。
    assert await _names(client, h, pid,
                        filter=_filter("demand_id", "EQUALS", "REQ-1024")) == {"登录成功"}
    assert await _names(client, h, pid,
                        filter=_filter("demand_id", "CONTAINS", "1024")) == {"登录成功"}
    assert await _names(client, h, pid,
                        filter=_filter("demand_id", "EQUALS", "REQ-1025")) == set()


async def test_unbound_reads_none_not_empty_string(client, make_user) -> None:
    """没给单号 ⇒ None（不是空串）。"""
    _, h = await make_user("d330b", admin=True)
    pid = await _proj(client, h, "D330未绑")
    r = await _case(client, h, pid, "没绑需求")
    assert r.status_code == 201, r.text
    assert r.json()["demand_id"] is None
    assert (await _get(client, h, pid, r.json()["id"]))["demand_id"] is None


async def test_blank_is_rejected_on_all_three_write_paths(client, make_user) -> None:
    """空串与纯空白：创建 / 更新 / 批量三个口都 422，且库里的值一动不动。

    「一动不动」那半句是这条的正对照：只断言 422 的话，「先写空串再报错」也算过。
    """
    _, h = await make_user("d330c", admin=True)
    pid = await _proj(client, h, "D330空白")
    c = await _mk(client, h, pid, "甲", demand_id="REQ-KEEP")

    for raw in ("", "   "):
        r = await _case(client, h, pid, f"新建-{raw}", demand_id=raw)
        assert r.status_code == 422, f"创建吃下空串：{raw!r} → {r.status_code}"
        r = await _patch(client, h, pid, c["id"], demand_id=raw, demand_id_set=True)
        assert r.status_code == 422, f"更新吃下空串：{raw!r} → {r.status_code}"
        r = await _batch(client, h, pid, [c["id"]], demand_id=raw, demand_id_set=True)
        assert r.status_code == 422, f"批量吃下空串：{raw!r} → {r.status_code}"
        assert (await _get(client, h, pid, c["id"]))["demand_id"] == "REQ-KEEP", raw


async def test_edges_are_stripped_and_a_value_without_the_sentinel_is_ignored(
    client, make_user) -> None:
    """两个边界：首尾空格存之前去掉；只给值不给哨兵 = 不改（哨兵说了算）。

    - 为什么 strip：单号是**对外检索键**。「`REQ-1 `」（尾巴一个空格）在库里是另一个值，
      `EQUALS "REQ-1"` 再也筛不到它，而界面上两条一模一样。缺陷 tags 同法先 strip
      （`defect/schemas.py:53`）。
    - 为什么不改成 422：「只给值没给哨兵」在表单语义里是「这一栏没提交」，与
      `owner_id`/`module_id` 完全同形；给它一个特例等于让三态哨兵里的一哨三种尺。
      但这条**要有测试**，否则它是「约定」而不是行为。
    """
    _, h = await make_user("d330k", admin=True)
    pid = await _proj(client, h, "D330边界")
    r = await _case(client, h, pid, "带空格", demand_id="  REQ-7  ")
    assert r.status_code == 201, r.text
    cid = r.json()["id"]
    assert r.json()["demand_id"] == "REQ-7"
    assert await _names(client, h, pid,
                        filter=_filter("demand_id", "EQUALS", "REQ-7")) == {"带空格"}

    r = await _patch(client, h, pid, cid, demand_id="REQ-8")  # 少 demand_id_set
    assert r.status_code == 200, r.text
    assert (await _get(client, h, pid, cid))["demand_id"] == "REQ-7", "无哨兵却改了值"

    r = await _batch(client, h, pid, [cid], demand_id="REQ-8")  # 同样少哨兵
    assert r.status_code == 422, r.text  # 只剩 priority=None → empty_update
    assert (await _get(client, h, pid, cid))["demand_id"] == "REQ-7"


async def test_other_is_a_legal_demand_number(client, make_user) -> None:
    """`"other"` 在单列模型里就是一个正常单号——不照搬 MS 的哨兵。

    这条是**反 MS** 的有意分歧，所以值得单独钉：MS 的 `batchRelateDemand:3527` 把
    `demandId=="other"` 当「自由文本」的标志、文本存在**另一列** `demand_name`。
    本仓没有那一列（§121.2），单号本身就是显示文本 ⇒ 如果照抄这条特判，用户手打
    「other」这个单号会被静默当成「没绑」，而它凭什么不是单号？
    没有消费方的哨兵就是 bug，同 §4-① 否掉 EXECUTOR 的理由。
    """
    _, h = await make_user("d330d", admin=True)
    pid = await _proj(client, h, "D330other")
    r = await _case(client, h, pid, "单号就叫 other", demand_id="other")
    assert r.status_code == 201, r.text
    cid = r.json()["id"]
    assert r.json()["demand_id"] == "other"
    assert (await _get(client, h, pid, cid))["demand_id"] == "other"
    assert await _names(client, h, pid,
                        filter=_filter("demand_id", "EQUALS", "other")) == {"单号就叫 other"}


async def test_width_120_fits_and_121_is_rejected(client, make_user) -> None:
    """120 存得下、121 被 schema 拦在门口（422），不走到 DB 的截断/1406。

    与第 1 段是同一件事的两半：那条钉「列够宽」，这条钉「写不下的进不来」。
    只有第一条时，服务层放到 200 字而库里静默截断，两边都绿。
    """
    _, h = await make_user("d330e", admin=True)
    pid = await _proj(client, h, "D330宽度")
    ok = await _case(client, h, pid, "刚好 120", demand_id="X" * 120)
    assert ok.status_code == 201, ok.text
    assert ok.json()["demand_id"] == "X" * 120

    bad = await _case(client, h, pid, "超长", demand_id="X" * 121)
    assert bad.status_code == 422, bad.text


def test_every_write_dto_validates_the_demand() -> None:
    """每个能**写** `demand_id` 的入参类都必须挂 `_check_demand`（源码门，不用起服务）。

    为什么钉这个形状而不是只靠行为测试：批量那一路漏挂时行为测试确实抓到了，但那是因为我
    **正好**给它写了三路循环。真正的重复风险是「以后再加一个能改单号的入参类」——那时没人
    的三路循环会覆盖它。分母从源码现算（哪些类声明了 `demand_id`），不是手抄名单。

    分母口径是「入参类」而不是「所有声明该字段的类」：`CaseOut` 是出参，它只需要把已有的值
    搬出去，挂载点在那儿没有意义（校验器在写入口，出参拦一条已经进库的脏值救不了任何人）。
    本仓 `*In`/`*Out` 是全局命名约定，用它划边界比维护一份类名名单更不容易腐烂。
    ⚠ 这条口径**自己要有正对照**：所以下面同时断言 `CaseOut` 确实在「声明了 demand_id 的类」
    里——如果哪天解析看不见它了（比如有人把出参拆到别的文件），这条会红，而不是让本门
    悄悄缩掉一个类。

    口径与本仓其它源码门一致：解析不出分母就抛（空分母与全绿是同一件事）。
    """
    import pathlib
    import re

    src = (pathlib.Path(__file__).resolve().parents[1] / "app" / "modules"
           / "functional" / "schemas.py").read_text(encoding="utf-8")
    blocks = re.split(r"\nclass ", src)[1:]
    declares = {b.split("(")[0] for b in blocks if re.search(r"^\s+demand_id:", b, re.M)}
    writers = {n for n in declares if n.endswith("In")}
    assert len(writers) >= 3, f"只解析出入参类 {sorted(writers)}，不像解析成功的样子（本门此刻什么都没钉）"
    # 分母自己的正对照：出参类必须在「声明了该字段的类」里，否则说明解析漏了一整个类。
    assert "CaseOut" in declares, f"解析看不见出参 CaseOut（分母漏类）：{sorted(declares)}"
    no_check = sorted(n for n in writers
                      if "_check_demand" not in next(b for b in blocks if b.split("(")[0] == n))
    assert not no_check, (
        f"这些入参类能写 demand_id 却没挂 _check_demand：{no_check}"
        "（空串会绕过门口直接进库）")


# ══════════════════ 3. 三态哨兵：更新 ══════════════════

async def test_update_three_states(client, make_user) -> None:
    """不带 = 不改、带 null = 清空、带值 = 改（`owner_set`/`module_set` 同尺）。"""
    _, h = await make_user("d330f", admin=True)
    pid = await _proj(client, h, "D330三态")
    cid = (await _mk(client, h, pid, "甲", demand_id="REQ-1"))["id"]

    # ① 不带哨兵：只改标题不该把单号一起清掉（表单把整个对象原样送回时最容易犯）。
    r = await _patch(client, h, pid, cid, name="甲改")
    assert r.status_code == 200, r.text
    assert r.json()["demand_id"] == "REQ-1"
    assert (await _get(client, h, pid, cid))["demand_id"] == "REQ-1"

    # ② 带值 = 改
    r = await _patch(client, h, pid, cid, demand_id="REQ-2", demand_id_set=True)
    assert r.status_code == 200, r.text
    assert (await _get(client, h, pid, cid))["demand_id"] == "REQ-2"

    # ③ 带 null = 清空
    r = await _patch(client, h, pid, cid, demand_id=None, demand_id_set=True)
    assert r.status_code == 200, r.text
    assert (await _get(client, h, pid, cid))["demand_id"] is None


# ══════════════════ 4. 批量编辑：三态 + empty_update ══════════════════

async def test_batch_update_binds_and_clears_without_touching_others(client, make_user) -> None:
    _, h = await make_user("d330g", admin=True)
    pid = await _proj(client, h, "D330批量")
    a = await _mk(client, h, pid, "甲", demand_id="REQ-A", priority="P0")
    b = await _mk(client, h, pid, "乙")

    r = await _batch(client, h, pid, [a["id"], b["id"]], demand_id="REQ-9", demand_id_set=True)
    assert r.status_code == 200, r.text
    assert r.json() == {"ok": True, "affected": 2}
    assert (await _get(client, h, pid, a["id"]))["demand_id"] == "REQ-9"
    assert (await _get(client, h, pid, b["id"]))["demand_id"] == "REQ-9"
    # 只改指定的列：优先级不在请求里 → 原样（批量编辑不是覆盖内容）。
    assert (await _get(client, h, pid, a["id"]))["priority"] == "P0"

    # 清空只作用在选中的行上。
    r = await _batch(client, h, pid, [a["id"]], demand_id=None, demand_id_set=True)
    assert r.status_code == 200, r.text
    assert r.json()["affected"] == 1
    assert (await _get(client, h, pid, a["id"]))["demand_id"] is None
    assert (await _get(client, h, pid, b["id"]))["demand_id"] == "REQ-9"

    # 只给 priority（不带 demand 哨兵）不动单号。
    r = await _batch(client, h, pid, [b["id"]], priority="P3")
    assert r.status_code == 200, r.text
    assert (await _get(client, h, pid, b["id"]))["priority"] == "P3"
    assert (await _get(client, h, pid, b["id"]))["demand_id"] == "REQ-9"


async def test_clearing_alone_is_not_an_empty_update(client, make_user) -> None:
    """只给 `demand_id_set=true + demand_id=null` 是一次真更新，不是 422 `empty_update`。

    加字段时最容易漏的一处：那条判据是手写的「一个字段都没给」，新字段不进去就会出现
    「界面点清空 → 422」，而 422 的文案还在说「至少指定优先级或模块」（对用户是假话）。
    后半段把门钉回去：真的什么都没给时**仍然** 422——新哨兵不许把空更新门顶穿。
    """
    _, h = await make_user("d330h", admin=True)
    pid = await _proj(client, h, "D330清空")
    c = await _mk(client, h, pid, "甲", demand_id="REQ-1")

    r = await _batch(client, h, pid, [c["id"]], demand_id=None, demand_id_set=True)
    assert r.status_code == 200, r.text
    assert r.json()["affected"] == 1
    assert (await _get(client, h, pid, c["id"]))["demand_id"] is None

    r = await _batch(client, h, pid, [c["id"]])
    assert r.status_code == 422, r.text
    assert r.json()["code"] == "empty_update"


# ══════════════════ 5. 批量复制随抄 ══════════════════

async def test_copy_carries_the_demand(client, make_user) -> None:
    """复制 = 新建，内容全抄 ⇒ 单号随抄（与 D281 责任人、D295 版本同一口径）。"""
    _, h = await make_user("d330i", admin=True)
    pid = await _proj(client, h, "D330随抄")
    src = await _mk(client, h, pid, "甲", demand_id="REQ-1")
    r = await client.post(_BASE + "/functional-cases/batch-copy",
                          json={"project_id": pid, "case_ids": [src["id"]]}, headers=h)
    assert r.status_code == 200, r.text
    got = r.json()["case_ids"]
    assert len(got) == 1
    assert (await _get(client, h, pid, got[0]))["demand_id"] == "REQ-1"


# ══════════════════ 6. 「不动」这一格必须真不动 ══════════════════

async def test_unrelated_writes_never_clear_it(client, conn, make_user) -> None:
    """改优先级 / 改模块 / 回收，之后单号还在。

    为什么单独一条：`demand_id` 的写入口有四个（create / update / batch_update / batch_copy），
    每个都是 ORM 逐列赋值；任何一处写成「顺带带上 payload 的默认 None」都会把**别的操作**
    变成清空。这类洞在就地测那一列的用例里看不见（那条本来就带着值传），只在别的操作之后现形。
    """
    _, h = await make_user("d330j", admin=True)
    pid = await _proj(client, h, "D330不动")
    c = await _mk(client, h, pid, "甲", demand_id="REQ-KEEP")

    r = await _batch(client, h, pid, [c["id"]], priority="P1")
    assert r.status_code == 200, r.text
    assert (await _get(client, h, pid, c["id"]))["demand_id"] == "REQ-KEEP"

    r = await _patch(client, h, pid, c["id"], module_set=True, module_id=None)
    assert r.status_code == 200, r.text
    assert (await _get(client, h, pid, c["id"]))["demand_id"] == "REQ-KEEP"

    r = await _patch(client, h, pid, c["id"], tags=[])
    assert r.status_code == 200, r.text
    assert (await _get(client, h, pid, c["id"]))["demand_id"] == "REQ-KEEP"

    # 回收站不动内容列（回收/恢复只动 status 位）。
    r = await client.post(_BASE + f"/functional-cases/{c['id']}/delete",
                          json={"project_id": pid, "case_id": c["id"]}, headers=h)
    assert r.status_code == 200, r.text
    row = await conn.execute(
        text("SELECT demand_id, status FROM functional_case WHERE id=:i"), {"i": c["id"]})
    demand, status = row.one()
    assert status == "recycled", "没进回收站，后半句断言就是空的"
    assert demand == "REQ-KEEP", "回收把单号一起清了"
