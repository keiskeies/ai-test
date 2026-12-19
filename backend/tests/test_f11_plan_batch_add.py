"""F-11 后端：`POST /plans/{plan_id}/case-links/batch-create`（四站列表「添加到测试计划」的写面）。

钉的契约一条对应简报 §6 的一条，命名即判据。**每条都看可观察后果**：回执里的 created 是
服务自己数的，所以「建成了几条」一律回查 `plan_link_list`（关联行的真相来源）或用 raw SQL
数行；回执只用来钉 `reason` 这套对外字符串。

夹具照 `tests/test_d183_plan_links.py`（同一条链的既有测试）：被挂的 subject 与环境直插
ORM（它们不是本刀的写入方，本刀的写入方只有两个 link 服务，全部走真 HTTP），
计划走 `POST /plans`（`repeat_case` 是它的入参字段，`schemas.PlanCreateIn:42`，所以不必直插）。

简报说「夹具含 repeat_case 的两种计划」指的是**这条链**的夹具形状 —— 实测
`grep -n repeat_case tests/test_d183_plan_links.py` 零命中（2026-12-13），该文件根本不碰
这个开关；带两种计划的那份是新测试自带的 `_plan` 参数。
"""
from __future__ import annotations

from app.modules.adb_test.models import AdbCase
from app.modules.api_test.models import ApiCase
from app.modules.env.models import Environment
from app.modules.functional.models import FunctionalCase
from app.modules.performance.models import PerfCase
from app.modules.scenario.models import Scenario
from app.modules.testplan.schemas import PLAN_LINK_SKIP_REASONS
from app.modules.ui_test.models import UiCase, UiScenario

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _member(client, h, pid: str, uid: str, role: str) -> None:
    r = await client.put(_BASE + f"/projects/{pid}/members/{uid}",
                         json={"role_code": role}, headers=h)
    assert r.status_code == 200, r.text


async def _plan(client, h, pid: str, name: str, *, repeat_case: bool = False) -> dict:
    r = await client.post(_BASE + "/plans",
                          json={"project_id": pid, "name": name, "repeat_case": repeat_case}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _archive(client, h, pid: str, plan_id: str) -> None:
    """归档走 testplan:plan:manage（MEMBER 被 -*:manage 拒），所以只有 admin 头能用。"""
    r = await client.post(_BASE + f"/plans/{plan_id}/archive", json={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text


async def _batch(client, h, pid: str, plan_id: str, subject_type: str, subject_ids: list[str], **kw):
    return await client.post(_BASE + f"/plans/{plan_id}/case-links/batch-create",
                             json={"project_id": pid, "subject_type": subject_type,
                                   "subject_ids": subject_ids, **kw}, headers=h)


async def _single(client, h, pid: str, plan_id: str, subject_type: str, subject_id: str, **kw):
    return await client.post(_BASE + f"/plans/{plan_id}/case-links",
                             json={"project_id": pid, "subject_type": subject_type,
                                   "subject_id": subject_id, **kw}, headers=h)


async def _links(client, h, pid: str, plan_id: str, **params) -> dict:
    r = await client.get(_BASE + f"/plans/{plan_id}/case-links",
                         params=[("project_id", pid)] + [(k, str(v)) for k, v in params.items()],
                         headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def _seed_subject(session, subject_type: str, pid: str, *, row_id: str, name: str,
                        env_id: str | None = None, enabled: int = 1, status: str = "normal",
                        num: int = 1) -> None:
    """直插一行被挂对象（六类 subject 的最小合法形状，同 test_d183_plan_links.py:89；
    functional_case / perf_case 那两支照 test_d300_plan_link_filter.py:59-73 的既有夹具）。"""
    if subject_type == "api_case":
        s = ApiCase(id=row_id, project_id=pid, definition_id="seed-def", name=name, status=status)
    elif subject_type == "scenario":
        s = Scenario(id=row_id, project_id=pid, name=name,
                     step_graph={"version": 1, "nodes": []}, env_id=env_id, status=status)
    elif subject_type == "ui_case":
        s = UiCase(id=row_id, project_id=pid, name=name, steps=[], env_id=env_id,
                   enabled=enabled, status=status)
    elif subject_type == "ui_scenario":
        s = UiScenario(id=row_id, project_id=pid, name=name, steps=[], env_id=env_id,
                       enabled=enabled, status=status)
    elif subject_type == "adb_case":
        s = AdbCase(id=row_id, project_id=pid, name=name, steps=[], enabled=enabled, status=status)
    elif subject_type == "functional_case":
        s = FunctionalCase(id=row_id, project_id=pid, num=num, name=name,
                           template_id="tpl-seed", status=status)
    elif subject_type == "perf_case":
        s = PerfCase(id=row_id, project_id=pid, name=name, url="https://f11.example/perf", status=status)
    else:
        # 词表外的类型不许被悄悄当成 adb_case 种下去：那会让「这一类挂得上」的断言
        # 其实是拿另一张表验的（假绿的形状 = 夹具比被测代码更宽松）。
        raise AssertionError("夹具不认识这个 subject_type：" + subject_type)
    session.add(s)
    await session.commit()


async def _seed_env(session, pid: str, *, row_id: str, name: str) -> None:
    session.add(Environment(id=row_id, project_id=pid, name=name))
    await session.commit()


async def _count_links(conn, where: str, **params) -> int:
    from sqlalchemy import text

    r = await conn.execute(text("SELECT COUNT(*) FROM plan_case_link WHERE " + where), params)
    return int(r.scalar_one())


def _skipped_map(body: dict) -> dict[str, str]:
    """{subject_id: reason}。重复的 id 出现多次就在断言里炸出来（键相同 → 长度不等）。"""
    out: dict[str, str] = {}
    for s in body["skipped"]:
        assert s["subject_id"] not in out, "同一 subject_id 被报了两条 skipped：" + s["subject_id"]
        out[s["subject_id"]] = s["reason"]
    return out


# ══════════ 1. 勾 5 条其中 2 条已挂（未开 repeat_case）→ 部分成功 ══════════

async def test_batch_add_partial_success_creates_only_the_missing_ones(
    client, session, conn, make_user
) -> None:
    """5 条里 2 条已在计划中 → created == 3、skipped 恰是那 2 条且 reason == already_linked，
    并且**列表端点真的多出 3 行**（回执是自己算的，库里多几行才算数）。

    已挂的 2 条用单条版挂进去（`plan_link_create`），这样「单条建的那 2 行」与「批量建的
    3 行」是同一条规则的两个入口——两边共用 `_plan_link_plan`，任一边漂了这条就红。
    """
    boss, hb = await make_user("f11p1", admin=True)
    pid = await _proj(client, hb, "F11部分成功")
    pl = await _plan(client, hb, pid, "部分成功计划")
    ids = [f"sc-{i}" for i in range(5)]
    for i, sid in enumerate(ids):
        await _seed_subject(session, "scenario", pid, row_id=sid, name=f"场景{i}")
    for sid in ids[:2]:
        assert (await _single(client, hb, pid, pl["id"], "scenario", sid)).status_code == 201

    r = await _batch(client, hb, pid, pl["id"], "scenario", ids)
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["created"] == 3, r.text
    assert _skipped_map(body) == {ids[0]: "already_linked", ids[1]: "already_linked"}, r.text
    # 对账式（按请求原文计）：created + len(skipped) == len(subject_ids)
    assert body["created"] + len(body["skipped"]) == len(ids)
    # 库里真多出 3 行，且是「没挂过的那 3 条」——不是回执里那三个数自己圆自己
    g = await _links(client, hb, pid, pl["id"], size=50)
    assert g["total"] == 5, "列表端点数出来 " + str(g["total"]) + " 行，回执说建了 3"
    assert sorted(i["subject_id"] for i in g["items"]) == sorted(ids)
    assert await _count_links(conn, "plan_id=:p", p=pl["id"]) == 5
    # 已挂的那 2 条不许被再插一遍（repeat_case=false 时 seq 恒 0，插两条会撞 uq）
    seqs = sorted(i["seq"] for i in g["items"] if i["subject_id"] == ids[0])
    assert seqs == [0], "already_linked 那条被又插了一行，seq=" + str(seqs)


# ══════════ 2. 同 5 条挂到开了 repeat_case 的计划 → 5 条全建，已挂的拿 seq 1 ══════════

async def test_batch_add_with_repeat_case_creates_second_seq_not_error(
    client, session, conn, make_user
) -> None:
    """开了「允许关联重复用例」：5 条全建，已存在的 2 条拿到 **seq = 1**。

    这是 §4 第 4 点的靶：写错的表现是「开了允许重复却仍然报已在计划中」——
    那条分支一旦写反，本例的 created 会从 5 掉到 3 且 skipped 冒出 already_linked。
    """
    boss, hb = await make_user("f11p2", admin=True)
    pid = await _proj(client, hb, "F11允许重复")
    pl = await _plan(client, hb, pid, "允许重复计划", repeat_case=True)
    assert (await client.get(_BASE + "/plans/" + pl["id"], params={"project_id": pid},
                             headers=hb)).json()["repeat_case"] is True, "前置：开关没开上"
    ids = [f"sc-r-{i}" for i in range(5)]
    for i, sid in enumerate(ids):
        await _seed_subject(session, "scenario", pid, row_id=sid, name=f"重复场景{i}")
    for sid in ids[:2]:
        assert (await _single(client, hb, pid, pl["id"], "scenario", sid)).status_code == 201

    r = await _batch(client, hb, pid, pl["id"], "scenario", ids)
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["created"] == 5, "开了允许重复却少建：created=" + str(body["created"]) + " " + r.text
    assert body["skipped"] == [], "开了允许重复却报 skipped：" + str(body["skipped"])
    assert await _count_links(conn, "plan_id=:p", p=pl["id"]) == 7, "库里应是 2（单条）+5（批量）"
    g = await _links(client, hb, pid, pl["id"], size=50)
    by_id: dict[str, list[int]] = {}
    for it in g["items"]:
        by_id.setdefault(it["subject_id"], []).append(it["seq"])
    assert sorted(by_id[ids[0]]) == [0, 1], "已挂的那条第二次关联没拿到 seq 1：" + str(by_id[ids[0]])
    assert sorted(by_id[ids[1]]) == [0, 1], "同上，第二条：" + str(by_id[ids[1]])
    for sid in ids[2:]:
        assert by_id[sid] == [0], "没挂过的对象不该占到 seq>0：" + sid


# ══════════ 3. 请求里同一 id 写两遍（repeat_case=false）→ 建 1 + duplicate_in_request ══════════

async def test_batch_add_dedups_within_request_without_hitting_ddl_unique_key(
    client, session, conn, make_user
) -> None:
    """同一 id 在**同一次请求**里写两遍：建 1 条 + 1 条 duplicate_in_request。

    关键不是回执而是「不许撞 DDL 唯一键」：repeat_case=false 时 seq 恒 0，插两条相同
    唯一键会在 flush 时报「数据唯一性冲突」（不是业务话）。所以断言里有 500 一票否决，
    以及库里恰好 1 行。理由逐字见 `app/modules/defect/services.py` 的 `defect_link_add`
    （2026-12-13 在 :947-948）。

    与 `plan_link_batch_delete` 的分工：那条对重复是**整批 422**（删的口径，
    `services.py:1859`），这里按裁定 3 进 skipped —— 别照抄它的 422，所以码也钉住 201。
    """
    boss, hb = await make_user("f11p3", admin=True)
    pid = await _proj(client, hb, "F11请求内重复")
    pl = await _plan(client, hb, pid, "请求内重复计划")
    await _seed_subject(session, "ui_case", pid, row_id="ui-a", name="甲")
    await _seed_subject(session, "ui_case", pid, row_id="ui-b", name="乙")

    r = await _batch(client, hb, pid, pl["id"], "ui_case", ["ui-a", "ui-a", "ui-b"])
    assert r.status_code == 201, "请求内重复被整批拒了（那是删的口径）：" + str(r.status_code) + r.text
    body = r.json()
    assert body["created"] == 2, r.text
    assert _skipped_map(body) == {"ui-a": "duplicate_in_request"}, r.text
    assert body["created"] + len(body["skipped"]) == 3, "对账式（按原文计）不成立"
    assert await _count_links(conn, "plan_id=:p", p=pl["id"]) == 2, "重复项被真插了两遍"
    g = await _links(client, hb, pid, pl["id"], size=50)
    assert sorted(i["subject_id"] for i in g["items"]) == ["ui-a", "ui-b"]
    assert [i["seq"] for i in g["items"] if i["subject_id"] == "ui-a"] == [0]


# ══════════ 4. 一条 subject_id 不存在 → 那条进 skipped，其余照建（不整批 422/404） ══════════

async def test_batch_add_missing_subject_skips_that_row_only(
    client, session, conn, make_user
) -> None:
    """一条 id 不存在 → 那条 `subject_missing`，**其余照常建**，不许整批 404/422。

    「在别的项目」与「不存在」逐字同一个 reason（`_subject` 那层的 404 同款纪律：不泄露
    存在性），所以这里两种都造：一条根本不存在的 id + 一条属于别的项目的真实 subject。
    """
    boss, hb = await make_user("f11p4", admin=True)
    pid = await _proj(client, hb, "F11缺对象")
    p2 = await _proj(client, hb, "F11缺对象隔壁")
    pl = await _plan(client, hb, pid, "缺对象计划")
    await _seed_subject(session, "api_case", pid, row_id="ap-1", name="本项目接口用例")
    await _seed_subject(session, "api_case", p2, row_id="ap-theirs", name="别项目接口用例")

    r = await _batch(client, hb, pid, pl["id"], "api_case", ["ap-1", "ap-不存在", "ap-theirs"])
    assert r.status_code == 201, "行级问题整批拒了：" + str(r.status_code) + r.text
    body = r.json()
    assert body["created"] == 1, r.text
    assert _skipped_map(body) == {"ap-不存在": "subject_missing", "ap-theirs": "subject_missing"}, r.text
    # 跨项目与不存在同 reason 且不回名字 —— 回了名字就泄露了「这条在别处存在」
    assert all(s["detail"] is None for s in body["skipped"]), \
        "subject_missing 的 detail 不许带名字（泄露存在性）：" + str(body["skipped"])
    assert await _count_links(conn, "plan_id=:p", p=pl["id"]) == 1
    assert await _count_links(conn, "subject_id=:s", s="ap-theirs") == 0, "跨项目的那条被挂进了本项目的计划"


# ══════════ 5. 已归档计划 → 409 already_archived，一条都没建 ══════════

async def test_batch_add_rejects_archived_plan_and_writes_nothing(
    client, session, conn, make_user
) -> None:
    """归档计划整批 409 且码为 already_archived，**列表端点数出来零行**。

    裁定 4：仓里已有「归档是终态、不再执行」的既定说法（plan_functional_case_execute 的
    409、plan_archive 的 409、plan_case_refs 只数未归档计划），这一发照抄不新造码。
    「一条都没建」查的是读端点而不是回执 —— 409 之后回执根本没有 created 可看。
    """
    boss, hb = await make_user("f11p5", admin=True)
    pid = await _proj(client, hb, "F11归档")
    pl = await _plan(client, hb, pid, "归档计划")
    await _seed_subject(session, "scenario", pid, row_id="sc-arch", name="被归档的场景")
    await _archive(client, hb, pid, pl["id"])

    r = await _batch(client, hb, pid, pl["id"], "scenario", ["sc-arch"])
    assert r.status_code == 409, r.text
    assert r.json()["code"] == "already_archived", r.text
    assert r.json()["details"]["plan_id"] == pl["id"]
    assert await _count_links(conn, "plan_id=:p", p=pl["id"]) == 0, "409 的批量建落库了"
    g = await _links(client, hb, pid, pl["id"], size=50)
    assert g["total"] == 0, "归档计划的批量建写进了库（列表端点数得出 " + str(g["total"]) + " 行）"


# ══════════ 6. env_id 属于别的项目 → _env 的既有码，且不建任何行 ══════════

async def test_batch_add_cross_project_env_uses_existing_env_error_and_creates_nothing(
    client, session, conn, make_user
) -> None:
    """env_id 跨项目 → 走 `_env` 既有码文（404「环境不存在」），**一行都不建**。

    这是「计划级/请求级前置错误」的一支（裁定 3）：环境不属本项目时整批拒，不是逐条跳——
    逐条跳会造出 500 条环境口径不明的关联行。跨项目与不存在**同码同文案**（D181 形状），
    两种都造出来逐字比一次。
    """
    boss, hb = await make_user("f11p6", admin=True)
    pid = await _proj(client, hb, "F11环境")
    p2 = await _proj(client, hb, "F11环境隔壁")
    pl = await _plan(client, hb, pid, "环境计划")
    await _seed_subject(session, "api_case", pid, row_id="ap-env", name="接口用例")
    await _seed_env(session, p2, row_id="env-theirs", name="别项目环境")

    cross = await _batch(client, hb, pid, pl["id"], "api_case", ["ap-env"], env_id="env-theirs")
    absent = await _batch(client, hb, pid, pl["id"], "api_case", ["ap-env"], env_id="env-不存在")
    assert cross.status_code == 404 and absent.status_code == 404
    assert cross.json()["message"] == absent.json()["message"] == "环境不存在", \
        "跨项目 env 与不存在文案有别（_env 的 D181 口径）"
    assert cross.json()["code"] == absent.json()["code"] == "not_found"
    assert set(cross.json()["details"]) == set(absent.json()["details"]) == {"env_id"}
    assert await _count_links(conn, "plan_id=:p", p=pl["id"]) == 0, "环境被拒的批量建落库了"


# ══════════ 7. env_id 不传：scenario/ui_case 抄自己的，api_case/adb_case 留空 ══════════

async def test_batch_add_env_copy_is_per_subject_type(client, session, make_user) -> None:
    """env 抄口径分域（§4 第 3 点，两种 subject 各一条断言）。

    scenario/ui_case 有 env_id 列 → 抄它自己的；api_case/adb_case **没有这一列**
    （`services.py` 的 SUBJECT_TABLES 注释：api 的环境由执行请求体带、adb 的 §4.5 刻意不列）
    → 留空 = 执行时沿用该 subject 自己的默认口径。断的是**库里那一行**的 env_id，
    所以走列表端点而不是回执（回执不建行，见 schemas.PlanLinkBatchCreateOut 的理由）。
    """
    boss, hb = await make_user("f11p7", admin=True)
    pid = await _proj(client, hb, "F11抄环境")
    pl = await _plan(client, hb, pid, "抄环境计划")
    await _seed_env(session, pid, row_id="env-copy", name="被抄的环境")
    await _seed_subject(session, "scenario", pid, row_id="sc-env", name="带环境场景", env_id="env-copy")
    await _seed_subject(session, "ui_case", pid, row_id="ui-env", name="带环境UI", env_id="env-copy")
    await _seed_subject(session, "api_case", pid, row_id="ap-env2", name="接口用例")
    await _seed_subject(session, "adb_case", pid, row_id="adb-env", name="ADB用例")

    for st, sid in (("scenario", "sc-env"), ("ui_case", "ui-env"),
                    ("api_case", "ap-env2"), ("adb_case", "adb-env")):
        r = await _batch(client, hb, pid, pl["id"], st, [sid])
        assert r.status_code == 201 and r.json()["created"] == 1, st + "：" + r.text

    g = await _links(client, hb, pid, pl["id"], size=50)
    env_of = {i["subject_id"]: i["env_id"] for i in g["items"]}
    assert env_of["sc-env"] == "env-copy", "scenario 没抄到自己的环境"
    assert env_of["ui-env"] == "env-copy", "ui_case 没抄到自己的环境"
    assert env_of["ap-env2"] is None, "api_case 没有 env 列，留空才是对的"
    assert env_of["adb-env"] is None, "adb_case 同上"


# ══════════ 8. 缺 testplan:link:create 的账号 → 403 且 details.perm 指名这一位 ══════════

async def test_batch_add_perm_gate_denies_readonly_real_role(client, session, conn, make_user) -> None:
    """READONLY 真角色跑真拒绝：403 + code insufficient_permission + details.perm == 位名。

    `details.perm` 是契约字段（`ctx.require` 的统一出口）。位名从 REGISTRY 现读而不是
    写死字面量：写死的话有人把装饰器上的位改名（比如改成 `testplan:link:update`），
    这条照样绿 —— 而那时前端按 `link:create` 置灰的逻辑就骗人了。
    拒绝不许落库（门在写之前）。
    """
    from app.core.registry import REGISTRY

    declared = REGISTRY.get("plan_link_batch_create").perm
    assert declared == "testplan:link:create", "装饰器上的位被改了：" + declared

    boss, hb = await make_user("f11p8", admin=True)
    pid = await _proj(client, hb, "F11门禁")
    pl = await _plan(client, hb, pid, "门禁计划")
    await _seed_subject(session, "scenario", pid, row_id="sc-gate", name="门禁场景")
    ro, hr = await make_user("f11p8ro")
    await _member(client, hb, pid, ro.id, "READONLY")

    r = await _batch(client, hr, pid, pl["id"], "scenario", ["sc-gate"])
    assert r.status_code == 403, "READONLY 竟然建得成：" + r.text
    assert r.json()["code"] == "insufficient_permission", r.text
    assert r.json()["details"]["perm"] == "testplan:link:create"
    assert await _count_links(conn, "plan_id=:p", p=pl["id"]) == 0, "被 403 拒掉的批量建落库了"

    # 放行面同时钉：MEMBER 建得成（同 test_d183_plan_links.py 的 gate 口径）
    mem, hm = await make_user("f11p8me")
    await _member(client, hb, pid, mem.id, "MEMBER")
    ok = await _batch(client, hm, pid, pl["id"], "scenario", ["sc-gate"])
    assert ok.status_code == 201, "MEMBER 该拿得到 link:create：" + ok.text


# ══════════ 9. subject_type 不认识 → 与单条版同码同文案（逐字比一次） ══════════

async def test_batch_add_unknown_subject_type_matches_single_endpoint_verbatim(
    client, session, make_user
) -> None:
    """两个端点对同一个坏 subject_type 的响应**逐字相同**（code / message / details）。

    这是「两套真相」最直接的测法：批量版走的是单条版同一个 `_reject_subject_type`，
    有人给批量版另写一句 422 文案，这条当场红。三个词表外的值逐个比（同 d183 那条的用值）。
    """
    boss, hb = await make_user("f11p9", admin=True)
    pid = await _proj(client, hb, "F11词表")
    pl = await _plan(client, hb, pid, "词表计划")
    for bad in ("inline", "nonsense", "api_definition"):
        single = await _single(client, hb, pid, pl["id"], bad, "whatever")
        batch = await _batch(client, hb, pid, pl["id"], bad, ["whatever"])
        assert single.status_code == 422, bad + " 单条竟然没拒：" + str(single.status_code)
        assert batch.status_code == 422, bad + " 批量竟然没拒：" + str(batch.status_code)
        assert batch.json() == single.json(), bad + " 两个端点说法不一：\n" \
            + str(single.json()) + "\n" + str(batch.json())
        assert batch.json()["details"]["subject_type"] == bad


# ══════════ 10.（裁定 4 之外的第四处冲突）停用用例 → 第四支 reason，不谎报成 subject_missing ══════════

async def test_batch_add_disabled_subject_gets_its_own_reason_not_subject_missing(
    client, session, conn, make_user
) -> None:
    """停用的 UI/ADB 用例 → `subject_disabled` + detail.name，**不是** subject_missing。

    简报只给三值，但盘上单条版对停用说的是一句独立的话：409 `subject_disabled` 且
    details.name 回名字（`services.py:1361`，测试 `test_d183_plan_links.py:667` 钉着）——
    因为「已停用」是可修复的状态，把它报成「这条没了」会让人去找一条明明还在的用例。
    批量只有三值可塞就只能撒谎，所以补第四支。这条钉住「没撒谎」这个可观察后果。
    """
    assert "subject_disabled" in PLAN_LINK_SKIP_REASONS, "词表没带第四支"

    boss, hb = await make_user("f11p10", admin=True)
    pid = await _proj(client, hb, "F11停用")
    pl = await _plan(client, hb, pid, "停用计划")
    await _seed_subject(session, "ui_case", pid, row_id="ui-off", name="停用的UI用例", enabled=0)
    await _seed_subject(session, "ui_case", pid, row_id="ui-on", name="启用的UI用例")

    r = await _batch(client, hb, pid, pl["id"], "ui_case", ["ui-off", "ui-on"])
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["created"] == 1, "启用的那条也被挡了：" + r.text
    assert _skipped_map(body) == {"ui-off": "subject_disabled"}, r.text
    skipped = {s["subject_id"]: s for s in body["skipped"]}
    assert skipped["ui-off"]["detail"] == {"name": "停用的UI用例"}, \
        "停用原因必须回名字，前端要说「「停用的UI用例」已停用」：" + str(skipped["ui-off"])
    assert await _count_links(conn, "plan_id=:p", p=pl["id"]) == 1


# ══════════ 11. 回收站的 subject → subject_missing + detail.recycled（与「查无此 id」可分） ══════════

async def test_batch_add_recycled_subject_is_distinguishable_from_absent(
    client, session, conn, make_user
) -> None:
    """回收站的 subject 与根本不存在的 id 同 reason（单条版两者共用同一个 404 码），
    但 `detail.recycled` 让界面能说出「请先恢复」而不是「这条用例不存在」。

    单条版的原话本来就分两句（「场景不存在」/「场景不存在（在回收站）」，
    `test_d183_plan_links.py:648` 钉第二句），批量共用一个 reason 后这个区分只剩 detail
    一个承载点 —— 摘掉它，界面就会把「恢复一下就行」说成「数据没了」。
    """
    boss, hb = await make_user("f11p11", admin=True)
    pid = await _proj(client, hb, "F11回收站")
    pl = await _plan(client, hb, pid, "回收站计划")
    await _seed_subject(session, "scenario", pid, row_id="sc-bin", name="回收站场景", status="recycled")

    r = await _batch(client, hb, pid, pl["id"], "scenario", ["sc-bin", "sc-根本没有"])
    assert r.status_code == 201 and r.json()["created"] == 0, r.text
    body = r.json()
    assert _skipped_map(body) == {"sc-bin": "subject_missing", "sc-根本没有": "subject_missing"}
    by_id = {s["subject_id"]: s for s in body["skipped"]}
    assert by_id["sc-bin"]["detail"] == {"recycled": True}, "回收站这条丢了区分位：" + str(by_id["sc-bin"])
    assert by_id["sc-根本没有"]["detail"] is None, "不存在的不许带 recycled"
    assert await _count_links(conn, "plan_id=:p", p=pl["id"]) == 0


# ══════════ 12. 取数不随勾选条数长查询（§4 批量取数的可观察钉法） ══════════

async def test_batch_add_issues_a_fixed_number_of_queries_not_one_per_row(
    client, session, make_user
) -> None:
    """勾 5 条与勾 40 条发出的 SQL 条数**相同** ⇒ subject 与已占用 seq 各一趟取全批。

    「不许在循环里一条条 `_subject`」在行为层永远看不出来（500 次查询与 1 次查询返回一样
    多），只有数实际发往 MySQL 的 SQL 能作证 —— 挂钩子的取法照同仓
    `tests/test_d47b_page_paging.py:63-76`（before_cursor_execute）。

    只数 SELECT：INSERT 条数天然随建成条数变（那是应然的），把它算进来这条就自证不了什么。
    两次请求的 SELECT 里都必然含 `_plan`/列表之外的批量查询，所以断的是「相等」而不是
    「恰好 N 条」——N 会长到几个是重构的事，相等才是「不随 N 增长」这句话的形状。
    """
    from sqlalchemy import event

    boss, hb = await make_user("f11p12", admin=True)
    pid = await _proj(client, hb, "F11批量取数")
    pl = await _plan(client, hb, pid, "批量取数计划")
    small = [f"sc-q-{i}" for i in range(5)]
    big = small + [f"sc-q-{i}" for i in range(5, 40)]
    for sid in big:
        await _seed_subject(session, "scenario", pid, row_id=sid, name="查询数" + sid)

    captured: list[str] = []

    def _hook(conn, cursor, statement, parameters, context, executemany) -> None:
        captured.append(statement)

    bind = session.get_bind()
    sync = getattr(bind, "sync_connection", bind)
    engine = getattr(getattr(sync, "engine", sync), "sync_engine", sync)
    event.listen(engine, "before_cursor_execute", _hook)
    try:
        await _batch(client, hb, pid, pl["id"], "scenario", small)
        n_small = len([s for s in captured if s.lstrip().upper().startswith("SELECT")])
        captured.clear()
        await _batch(client, hb, pid, pl["id"], "scenario", big)
        n_big = len([s for s in captured if s.lstrip().upper().startswith("SELECT")])
    finally:
        event.remove(engine, "before_cursor_execute", _hook)

    assert n_small > 0, "一条 SELECT 都没抓到：钩子没挂上，本例在证空气"
    assert n_small == n_big, (
        f"勾 {len(small)} 条发 {n_small} 条 SELECT、勾 {len(big)} 条发 {n_big} 条 —— "
        "subject 名/环境或已占用 seq 退化成了逐条查询（§4 批量取数）"
    )


# ══════════ 13. 空数组 / 超限 → 422（pydantic 的 min_length/max_length，不是服务层） ══════════

async def test_batch_add_empty_list_is_422_from_schema(client, session, conn, make_user) -> None:
    """`subject_ids: []` → 422 且不建任何行；上限 500 与 `PlanLinkBatchDeleteIn` 同尺。

    空数组不许退化成一个「成功但建了 0 条」的 201：那会让前端把「你一个都没勾」显示成
    「已加入 0 条」，是一句没有信息量的谎。501 个 id 同样 422（上限的出处写在
    `schemas.PlanLinkBatchCreateIn` 的注释里，不在这儿复述）。
    """
    boss, hb = await make_user("f11p13", admin=True)
    pid = await _proj(client, hb, "F11入参")
    pl = await _plan(client, hb, pid, "入参计划")

    empty = await _batch(client, hb, pid, pl["id"], "scenario", [])
    assert empty.status_code == 422, "空数组竟然不是 422：" + str(empty.status_code) + empty.text
    assert await _count_links(conn, "plan_id=:p", p=pl["id"]) == 0

    over = await _batch(client, hb, pid, pl["id"], "scenario", [f"x{i}" for i in range(501)])
    assert over.status_code == 422, "501 个竟然放行：" + str(over.status_code)
    ok = await _batch(client, hb, pid, pl["id"], "scenario", [f"x{i}" for i in range(500)])
    # 500 条全是不存在的 id：整批 201 + 500 条 subject_missing，一条不建 —— 上限放行且零副作用
    assert ok.status_code == 201, "500 个被拒了，上限和删的那头不同尺：" + str(ok.status_code)
    assert ok.json()["created"] == 0 and len(ok.json()["skipped"]) == 500, "对账式在满批上不成立"
    assert await _count_links(conn, "plan_id=:p", p=pl["id"]) == 0


# ══════════ 14. created 不谎报：坏 id 写两遍 = subject_missing + duplicate_in_request，created 0 ══════════

async def test_batch_add_created_never_lies_about_a_duplicated_bad_id(
    client, session, conn, make_user
) -> None:
    """不存在的 id 在同一次请求里写两遍 → 第一条 `subject_missing`、第二条
    `duplicate_in_request`、created 仍是 **0**（skipped 两条都不许被读成「建成了」）。

    钉的是实现的取数顺序：判定在前、去重在后的写法会把第二条算成建成（created=1）——
    那时界面会说「已加入 1 条」而库里零行。顺带钉住两个形状决定：
    - 单条版 `subject_id` 有 `max_length=36`，批量版**元素级刻意不加上限**：一条写长的 id
      是行级问题，该进 skipped 而不是把整批 500 条连坐 422（裁定 3）。超长那条在这里就按
      subject_missing 走，不炸整批。
    - `duplicate_in_request` 不承诺「那一条建成了」，所以它出现在任何第一次判定之后都成立。
    """
    boss, hb = await make_user("f11p14", admin=True)
    pid = await _proj(client, hb, "F11不谎报")
    pl = await _plan(client, hb, pid, "不谎报计划")
    long_id = "x" * 200  # 超过列宽 String(36)；单条版会在 pydantic 层 422，批量版不许连坐

    r = await _batch(client, hb, pid, pl["id"], "scenario", ["nope", "nope", long_id])
    assert r.status_code == 201, "超长 id 或重复项把整批 422 了：" + str(r.status_code) + r.text
    body = r.json()
    assert body["created"] == 0, "created 谎报了：" + r.text
    reasons = [s["reason"] for s in body["skipped"]]
    assert reasons == ["subject_missing", "duplicate_in_request", "subject_missing"], r.text
    assert body["created"] + len(body["skipped"]) == 3
    assert await _count_links(conn, "plan_id=:p", p=pl["id"]) == 0
    g = await _links(client, hb, pid, pl["id"], size=50)
    assert g["total"] == 0, "回执说建了 0 条，列表却数得出行"


# ══════════ 15. 单条版真的改走了共用的 helper（简报 §4 的「不许两份规则」） ══════════

def test_single_and_batch_share_one_rule_not_two_lookalikes() -> None:
    """两个端点的函数体都必须调 `_plan_link_plan`，且**都不许**自己 new `PlanCaseLink(`。

    为什么这条要看源码而不是行为：「一份规则」这件事在行为层照不出来 —— 只要两份实现
    此刻恰好等价，所有行为用例都绿，漂移发生在下一个人只改其中一份的时候（本仓 §六 3
    反复记的就是这个形状）。读源码文本的钉法在本仓有先例（`tests/routing_probe.py` 扫的
    就是 `@service` 的源码字面量），失效方式是「有人把 helper 调用抄回两份」→ 本例红。

    同时钉 `_subject` 与 `_subject_map` 共用 `_subject_query`：反射取数一旦分两份，
    「单条挂得上、批量说它不存在」这种分叉行为用例同样照不出来（同一列序、同一判定函数
    才是它不发生的结构保证）。
    """
    import inspect

    from app.modules.testplan import services

    for fn in (services.plan_link_create, services.plan_link_batch_create):
        src = inspect.getsource(fn)
        assert "_plan_link_plan(" in src, fn.__name__ + " 没走共用的建形函数"
        assert "PlanCaseLink(" not in src, fn.__name__ + " 自己 new 关联行 = 规则长出第二份"
    for fn in (services._subject, services._subject_map):  # noqa: SLF001
        src = inspect.getsource(fn)
        assert "_subject_query(" in src, fn.__name__ + " 没走共用的批量取数语句"
        assert "SUBJECT_TABLES[" not in src, fn.__name__ + " 自己拼反射表 = 取法长出第二份"


# ══════════ 16. 词表六类里剩下的 functional_case / perf_case 也真走通批量端点 ══════════

async def test_batch_add_covers_the_remaining_two_subject_types(
    client, session, conn, make_user
) -> None:
    """`functional_case` 与 `perf_case` 各真建出一行，且**去 plan_link_list 读得到**。

    为什么单独立一条：`PLAN_LINK_SUBJECT_TYPES` 承诺六类可挂（`schemas.py:290`），而本文件
    此前只执行过 scenario / ui_case / api_case / adb_case 四类 —— 六个承诺里有两个从没被
    跑过一次。最坏情况不会静默造脏数据（`SUBJECT_TABLES` 反射六张表，`services.py:326` 有
    条 import 期断言把键锁在词表上，两类的 `status` 默认 "normal"），但「结构上不该坏」
    不等于「执行过」：反射少一列、判定少一支，只有真调一次才现形。
    断言不看回执自算的数，一律回查读端点 + raw SQL 数行（文件头那条纪律）。
    """
    boss, hb = await make_user("f11p16", admin=True)
    pid = await _proj(client, hb, "F11剩余两类")
    pl = await _plan(client, hb, pid, "剩余两类计划")
    await _seed_subject(session, "functional_case", pid, row_id="fn-1", name="功能用例甲", num=1)
    await _seed_subject(session, "perf_case", pid, row_id="pf-1", name="性能用例甲")

    for st, sid, label in (("functional_case", "fn-1", "功能用例甲"), ("perf_case", "pf-1", "性能用例甲")):
        r = await _batch(client, hb, pid, pl["id"], st, [sid])
        assert r.status_code == 201, st + " 批量挂入被拒：" + str(r.status_code) + r.text
        body = r.json()
        assert body["created"] == 1 and body["skipped"] == [], st + " 没建成：" + r.text
        g = await _links(client, hb, pid, pl["id"], size=50, subject_type=st)
        assert g["total"] == 1, st + " 建完了但列表端点读不到：" + str(g["total"])
        row = g["items"][0]
        assert row["subject_id"] == sid and row["subject_name"] == label, st + " 行不对：" + str(row)
        assert row["seq"] == 0, st + " 首次关联的 seq 该是 0：" + str(row["seq"])
        # env 留空：这两类的反射表都没带 env_id 列（services.py 的 SUBJECT_TABLES：
        # functional_case 只四列、perf_case 按 D340 注释刻意不列 env/enabled），
        # 「没值就留空」与 api_case/adb_case 同一口径（测试 7 钉过那两支）。
        assert row["env_id"] is None, st + " 没有 env 列却抄出了值：" + str(row["env_id"])
        assert await _count_links(conn, "plan_id=:p AND subject_type=:t", p=pl["id"], t=st) == 1

    # 两类各建一条后，不带过滤的列表读得出两行（回执自算的 created 加起来是 2，
    # 这里要的是库里真的有两行、且两类各在一条）。
    g_all = await _links(client, hb, pid, pl["id"], size=50)
    assert g_all["total"] == 2, "库里行数与两类各建一条不符：" + str(g_all["total"])
    assert sorted(i["subject_type"] for i in g_all["items"]) == ["functional_case", "perf_case"]
