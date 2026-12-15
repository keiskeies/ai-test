"""S-1（D682）：缺陷带「执行现场」—— 缺陷行能指回是哪一次执行的哪一步。

为什么要这条边：报告页看到失败步、建了缺陷，之后就再也回不到那个现场（`defect` 全模块
grep `run_id` 零命中，关联只有 `(case_type, case_id)` 这条「对象轴」）。缺陷说的是「这个
用例有问题」，而人要知道的是「**这一次**、**这一步**、期望 X 实得 Y」。

钉六条：
① 迁移 0106 给 `defect` 加三列（可空 + 零回填 + 零外键 + **不建索引**），真库反射对账；
② 创建可写、详情/列表可读（出参同形，列表不 N+1）；没带指针就是 null，不编假值；
③ 更新三态：不带 = 不改、带 null+`_set` = 清、带值 = 改（`*_set` 哨兵，同 D280）；
   换 run 时校验的是**换完以后那根完整指针**；
④ 指针校验的两种错误码分开：形状不成话 ⇒ 422 `invalid_pointer`；指不到东西 ⇒ **404**
   （跨项目 / 已删 / 步骤不存在），尺子来自 `report_step_detail`「不泄露存在性」；
⑤ 详情侧的执行现场：取到该步 detail（断言期望/实际）；四种取不到各有各的 scene_status
   （none / archived / missing / no_perm），**一律 200、都不画假空**；
⑥ 制品只带这一步 + run 级，同 run 另一步的截图不混进来。

不在本刀范围内、后来各自有家的三条（原话写「不钉」时它们确实还没做，别照抄这句去找空气）：
三栏对照 = `run_step_compare`（execution/compare_services.py，测试
tests/test_d682_step_compare.py）；「标记为已知问题」= `run_step_known_issue_mark` /
`_clear`（同一文件，测试 tests/test_d682_step_known_issue.py，业主裁定「只记录、不改口径」）；
「重跑这一条 / 重跑本次全部失败」**本来就有服务**（`run_rerun_step` / `run_rerun_failed`，
scenario/services.py:1498,1598），所以本刀不新建，只在前端接上入口。
"""
from __future__ import annotations

from datetime import datetime

from sqlalchemy import delete, inspect

from app.modules.execution.models import RunArchive, RunArtifact, RunRecord, RunStepResult

_BASE = "/api/v1"
_TABLE = "defect"
# 0106 加的三列（金线：多一列少一列都算分叉）。宽度依据见迁移 0106 的 docstring。
_NEW_COLS = {"source_run_id": 36, "source_step_key": 64, "source_row_no": None}


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _create(client, h, pid: str, title: str, **extra) -> dict:
    r = await client.post(_BASE + "/defects", headers=h,
                          json={"project_id": pid, "title": title, **extra})
    assert r.status_code == 201, r.text
    return r.json()


async def _add_run(session, pid: str, *, subject_name: str = "下单场景") -> RunRecord:
    """落一条 run 并返回它。

    那个 `flush()` 不是装饰：`run.id` 由 `default=new_id` 在 **flush 时**生成，
    构造完直接读 `run.id` 是 None，步骤行的 run_id 就撞 NOT NULL
    （本仓先例 tests/test_d2_ui_reports.py:169 同款 add → flush → 用 id）。
    """
    run = RunRecord(project_id=pid, subject_type="scenario", subject_id="scn-1",
                    subject_name=subject_name, trigger="manual", status="failed",
                    started_at=datetime(2026, 12, 15, 3, 0, 0),
                    finished_at=datetime(2026, 12, 15, 3, 0, 7))
    session.add(run)
    await session.flush()
    await session.commit()
    return run


async def _run_with_step(session, pid: str, *, subject_name: str = "下单场景",
                         step_key: str = "step-a", row_no: int = 0) -> RunRecord:
    run = await _add_run(session, pid, subject_name=subject_name)
    session.add(_step(run.id, step_key=step_key, row_no=row_no))
    await session.commit()
    return run


def _step(run_id: str, *, step_key: str = "step-a", row_no: int = 0) -> RunStepResult:
    return RunStepResult(
        run_id=run_id, step_key=step_key, row_no=row_no, kind="h_api_case", status="fail",
        subject_name="创建订单", elapsed_ms=1234,
        detail={
            "request": {"method": "POST", "url": "http://t/orders", "body": {"sku": "A1"}},
            "response": {"status_code": 500, "body": {"msg": "库存服务超时"}},
            "assertions": [{"expr": "$.code", "expected": "0", "actual": "500", "pass": False}],
        },
    )


async def _scene(client, h, pid: str, defect_id: str) -> dict:
    r = await client.get(_BASE + f"/defects/{defect_id}/scene", headers=h,
                         params={"project_id": pid})
    assert r.status_code == 200, r.text
    return r.json()


# ═══════════════ ① 迁移形状：真库反射，不读源码文本 ═══════════════
async def test_0106_columns_exist_on_real_db(conn) -> None:
    """三列在真库里长这样：可空、无外键、**不带索引**。

    用 `conn` 而不是 `session`：`inspect()` 要的是 DBAPI 连接/引擎，AsyncSession 不是
    可反射对象（实测抛 NoInspectionAvailable）。本仓每条「真库反射」的用例都收 `conn`
    （test_d187 / test_d675 同款）。

    索引为什么不建（依据写在 0106 的 docstring，这里钉住结果）：唯一读路径是按 `defect.id`
    取到这一行之后再顺指针读现场，全仓零条「按 source_run_id 反查缺陷」的查询 ——
    与 `run_record.plan_id`（0085）同一判法：无读收益的索引只付写代价。哪天要做
    「缺陷列表按来自哪次执行筛」，那是新增读面时的决定，随那条查询一起加。
    """
    def _read(sync_conn) -> dict:
        insp = inspect(sync_conn)
        return {
            "cols": {c["name"]: c for c in insp.get_columns(_TABLE)},
            "idx": {i["name"] for i in insp.get_indexes(_TABLE)
                    if set(i["column_names"] or []) & set(_NEW_COLS)},
            "fks": list(insp.get_foreign_keys(_TABLE)),
        }

    got = await conn.run_sync(_read)
    for name, width in _NEW_COLS.items():
        col = got["cols"].get(name)
        assert col is not None, f"0106 没给 defect 加 {name}：pytest 建库时 upgrade head 没吃到它"
        assert col["nullable"] is True, f"{name} 必须可空：绝大多数缺陷没有执行现场"
        if width is not None:
            assert col["type"].length == width, f"{name} 长度应为 {width}，实际 {col['type']}"
    assert got["idx"] == set(), f"这三列不该带索引：{got['idx']}"
    assert got["fks"] == [], "全库零外键纪律：级联必须写在 services 里"


# ═══════════════ ② 读写同形 ═══════════════
async def test_create_writes_and_detail_reads_back(client, make_user, session) -> None:
    _, h = await make_user("d682a")
    pid = await _proj(client, h, "D682 现场")
    run = await _run_with_step(session, pid)

    d = await _create(client, h, pid, "下单 500",
                      source_run_id=run.id, source_step_key="step-a", source_row_no=0)
    assert d["source_run_id"] == run.id
    assert d["source_step_key"] == "step-a"
    assert d["source_row_no"] == 0

    got = await client.get(_BASE + "/defects/" + d["id"], headers=h, params={"project_id": pid})
    assert got.status_code == 200, got.text
    assert got.json()["source_run_id"] == run.id

    # 列表同形（同一投影，不为详情单开一份形状）
    lst = await client.get(_BASE + "/defects", headers=h,
                           params=[("project_id", pid), ("current", "1"), ("size", "20")])
    assert lst.status_code == 200, lst.text
    assert lst.json()["items"][0]["source_run_id"] == run.id


async def test_no_pointer_is_null_not_a_fake_value(client, make_user) -> None:
    """没带指针的缺陷三列都是 null —— 不是空串、不是 "0"、不是指向自己。"""
    _, h = await make_user("d682b")
    pid = await _proj(client, h, "D682 空现场")
    d = await _create(client, h, pid, "手工建的缺陷")
    assert d["source_run_id"] is None and d["source_step_key"] is None
    assert d["source_row_no"] is None


# ═══════════════ ③ 更新三态 ═══════════════
async def test_update_three_states(client, make_user, session) -> None:
    """不带 = 不改；带 null + `_set` = 清；带值 = 改。三列各自独立。"""
    _, h = await make_user("d682c")
    pid = await _proj(client, h, "D682 三态")
    run_a = await _run_with_step(session, pid, subject_name="A")
    # run_b 也有 step-a：单步重跑（run_rerun_step）产的新 run 走同一张 step_graph，
    # 节点 key 不变 —— 「改指重跑后的那一次」就是这个形状。
    run_b = await _run_with_step(session, pid, subject_name="B")

    d = await _create(client, h, pid, "三态缺陷",
                      source_run_id=run_a.id, source_step_key="step-a", source_row_no=0)

    # 不带这三个键：一个都不许动（这是 `*_set` 存在的全部理由）
    r = await client.patch(_BASE + "/defects/" + d["id"], headers=h,
                           json={"project_id": pid, "priority": "P0"})
    assert r.status_code == 200, r.text
    assert r.json()["source_run_id"] == run_a.id and r.json()["source_step_key"] == "step-a"

    # 换指针：只换 run，step_key 保持。带上 `source_run_set` 与本模块既有三态同尺
    # （`source` / `severity` / `handle_user_id` 都是「设值也要声明位」）——
    # 少了它就变成「什么都没改」的 200，正是这个哨兵存在的全部理由。
    r = await client.patch(_BASE + "/defects/" + d["id"], headers=h,
                           json={"project_id": pid, "source_run_id": run_b.id,
                                 "source_run_set": True})
    assert r.status_code == 200, r.text
    assert r.json()["source_run_id"] == run_b.id and r.json()["source_step_key"] == "step-a"

    # 清空现场：三列一起清（现场是一个整体，清一半会留下「有 run 没步骤」的半截指针）
    r = await client.patch(_BASE + "/defects/" + d["id"], headers=h, json={
        "project_id": pid,
        "source_run_id": None, "source_run_set": True,
        "source_step_key": None, "source_step_set": True,
        "source_row_no": None, "source_row_no_set": True,
    })
    assert r.status_code == 200, r.text
    assert r.json()["source_run_id"] is None
    assert r.json()["source_step_key"] is None and r.json()["source_row_no"] is None


async def test_swapping_run_revalidates_the_composed_pointer(client, make_user, session) -> None:
    """只换 run 时校验的是**换完以后那根完整指针**，不是「新 run 存不存在」。

    为什么单独钉：缺陷原来指 run_a/step-a，PATCH 把 run 换成一个没有 step-a 的 run。
    只校验 run 存在的话，库里就留下一根「run 在、步骤不在」的半截指针，而它会在列表里
    渲染成可点的「来自某次执行」—— 点了 404 就是假入口。逐列各校各的是最容易写对的版本，
    也是错的版本。
    """
    _, h = await make_user("d682m")
    pid = await _proj(client, h, "D682 换 run 复校")
    run_a = await _run_with_step(session, pid, subject_name="A")
    run_c = await _run_with_step(session, pid, subject_name="C 没有那一步", step_key="别的步")
    run_a_id, run_c_id = run_a.id, run_c.id  # 先取走，理由见 test_cross_project_run_pointer_is_404
    d = await _create(client, h, pid, "改指到没有那一步的 run",
                      source_run_id=run_a_id, source_step_key="step-a", source_row_no=0)

    r = await client.patch(_BASE + "/defects/" + d["id"], headers=h,
                           json={"project_id": pid, "source_run_id": run_c_id,
                                 "source_run_set": True})
    assert r.status_code == 404, r.text
    got = await client.get(_BASE + "/defects/" + d["id"], headers=h, params={"project_id": pid})
    assert got.json()["source_run_id"] == run_a_id, "校验失败的那次 PATCH 一行都不许落"


async def test_clear_requires_the_set_bit(client, make_user, session) -> None:
    """`source_run_id: null` **不带** `_set` 时必须什么都不做。

    本刀最容易写错的一条：如果服务层只看「传了 null 就清」，那么任何一次只想改标题的
    PATCH（前端把整个表单连 source_run_id 一起回传、而它是 null）都会顺手抹掉现场。
    D679 那个假门就是这么来的。
    """
    _, h = await make_user("d682d")
    pid = await _proj(client, h, "D682 声明位")
    run = await _run_with_step(session, pid)
    d = await _create(client, h, pid, "别抹我现场", source_run_id=run.id)

    r = await client.patch(_BASE + "/defects/" + d["id"], headers=h,
                           json={"project_id": pid, "title": "改个标题", "source_run_id": None})
    assert r.status_code == 200, r.text
    assert r.json()["source_run_id"] == run.id, "没带 source_run_set 的 null 不许清掉现场"


# ═══════════════ ④ 两种错误码 ═══════════════
async def test_cross_project_run_pointer_is_404(client, make_user, session) -> None:
    """指向别的项目的 run = 404，且**不是** 422/403。

    尺子来自 `report_step_detail`（execution/report_services.py:421）：跨项目 run_id 一律
    404「不泄露存在性」。这里若回 422「run 不属于本项目」，等于把「那条 run 存在、且在别的
    项目」告诉了一个连它都看不见的调用方 —— 缺陷域不该比执行域更漏。
    """
    _, h = await make_user("d682e")
    pid_a = await _proj(client, h, "D682 A 项目")
    pid_b = await _proj(client, h, "D682 B 项目")
    other = await _add_run(session, pid_b, subject_name="B 项目的执行")
    # 先把 id 取成局部字符串再用，**不许**在发过请求之后才读 `other.id`：
    # 那次 404 的请求会 db.rollback()，回卷会把同一个 session 里先前落的东西一起冲掉并把
    # ORM 对象标成过期，之后再读属性 = 同步刷新 = MissingGreenlet（本仓踩过，见记忆
    # 「test harness 一个 session 跑多个请求」）。
    other_id = other.id

    for body in (
        {"project_id": pid_a, "title": "越权指针", "source_run_id": other_id},
        {"project_id": pid_a, "title": "不存在的指针", "source_run_id": "run-不存在"},
    ):
        r = await client.post(_BASE + "/defects", headers=h, json=body)
        assert r.status_code == 404, f"{body['title']} 应 404，实际 {r.status_code}：{r.text}"
        assert r.json()["code"] == "not_found", r.text

    # PATCH 同尺：换个项目的 run 也 404
    d = await _create(client, h, pid_a, "本项目缺陷")
    defect_id = d["id"]
    r = await client.patch(_BASE + "/defects/" + defect_id, headers=h,
                           json={"project_id": pid_a, "source_run_id": other_id,
                                 "source_run_set": True})
    assert r.status_code == 404, r.text
    # 且失败的那次 PATCH 没把行改成半截状态
    got = await client.get(_BASE + "/defects/" + defect_id, headers=h, params={"project_id": pid_a})
    assert got.json()["source_run_id"] is None


async def test_step_key_must_exist_on_that_run(client, make_user, session) -> None:
    """指针要指得准：run 在本项目，但 step_key 不是它的一步 → 404。

    为什么不是「先收下、读的时候再说拿不到」：写进去的指针会在缺陷列表里渲染成「来自
    某次执行」并可点，点了 404 的入口就是假入口（AGENTS.md 的假入口铁律）。写入时校验一次，
    代价是一条 SELECT，收益是所有读取方都不必再防半截指针。
    """
    _, h = await make_user("d682f")
    pid = await _proj(client, h, "D682 步骤校验")
    run = await _run_with_step(session, pid, step_key="step-a")

    r = await client.post(_BASE + "/defects", headers=h, json={
        "project_id": pid, "title": "指错步骤", "source_run_id": run.id,
        "source_step_key": "step-不存在", "source_row_no": 0})
    assert r.status_code == 404, r.text
    assert r.json()["details"]["step_key"] == "step-不存在", r.text


async def test_archived_step_is_still_a_valid_pointer(client, make_user, session) -> None:
    """指针可以指向一个**已归档**的步骤（冷表里有就算指到了），不能判成 404。

    否则一份过了保留期的报告就提不了缺陷 —— 而归档后才被发现的缺陷恰恰最常见
    （回归窗口长、客户先发现）。判法与读腿的冷表回落是同一条。
    """
    _, h = await make_user("d682o")
    pid = await _proj(client, h, "D682 归档指针")
    run = await _add_run(session, pid)
    session.add(RunArchive(run_id=run.id, step_key="step-a", row_no=0, kind="h_api_case",
                           status="fail", subject_name="创建订单"))
    await session.commit()

    r = await client.post(_BASE + "/defects", headers=h, json={
        "project_id": pid, "title": "归档后提的缺陷", "source_run_id": run.id,
        "source_step_key": "step-a", "source_row_no": 0})
    assert r.status_code == 201, r.text
    assert r.json()["source_step_key"] == "step-a"


async def test_step_and_row_must_come_as_a_pair(client, make_user, session) -> None:
    """只给 step_key 不给 row_no ⇒ **422**（形状不成话），与「指不到东西」的 404 分开。

    为什么不替调用方补 row_no=0：0 在 run_step_result 里是「非数据集展开的那一行」这个
    **断言**，不是「没说」的缺省值。数据集步骤的 row_no=0 那行是节点汇总行，它没有
    request/response —— 拿它当现场就是一张「有现场但什么都没有」的假空卡，
    比一句「你没说清是哪一行」难查得多。
    """
    _, h = await make_user("d682n")
    pid = await _proj(client, h, "D682 成对校验")
    run = await _run_with_step(session, pid)
    run_id = run.id  # 先取走：下面每次 422 都会回卷共享 session，之后再读属性就撞 MissingGreenlet

    r = await client.post(_BASE + "/defects", headers=h, json={
        "project_id": pid, "title": "没说哪一行", "source_run_id": run_id,
        "source_step_key": "step-a"})
    assert r.status_code == 422, f"形状错误该 422，实际 {r.status_code}：{r.text}"
    assert r.json()["code"] == "invalid_pointer", r.text

    # 反过来（只给 row_no）同尺
    r2 = await client.post(_BASE + "/defects", headers=h, json={
        "project_id": pid, "title": "没说哪一步", "source_run_id": run_id, "source_row_no": 3})
    assert r2.status_code == 422, r2.text

    # 有步骤没 run：形状错误，同样 422（与库里有没有那条 run 无关）
    r3 = await client.post(_BASE + "/defects", headers=h, json={
        "project_id": pid, "title": "没说是哪次执行", "source_step_key": "step-a",
        "source_row_no": 0})
    assert r3.status_code == 422, r3.text

    # 只给 run 是合法的：「知道是这次执行挂的，没细到某一步」
    r4 = await client.post(_BASE + "/defects", headers=h, json={
        "project_id": pid, "title": "只指到执行", "source_run_id": run_id})
    assert r4.status_code == 201, r4.text


# ═══════════════ ⑤ 执行现场卡：五种状态 ═══════════════
async def test_scene_card_returns_step_detail(client, make_user, session) -> None:
    """有指针 + run 在 + 有读位 ⇒ 出该步 detail（断言期望/实际原样带出）。"""
    _, h = await make_user("d682g")
    pid = await _proj(client, h, "D682 现场卡")
    run = await _run_with_step(session, pid)
    d = await _create(client, h, pid, "现场在的缺陷",
                      source_run_id=run.id, source_step_key="step-a", source_row_no=0)

    body = await _scene(client, h, pid, d["id"])
    assert body["scene_status"] == "ok", body
    assert body["run"]["id"] == run.id
    assert body["run"]["subject_name"] == "下单场景", "run 名走快照列，不依赖场景还在"
    assert body["step"]["step_key"] == "step-a"
    # detail 必须是 dict：反射表里 detail 那列**带 JSON 类型**才成立（不带类型时 MySQL 的
    # JSON 列以 str 回来，前端 .assertions 直接 undefined —— 这条断言就是那枚类型标注的门）。
    detail = body["step"]["detail"]
    assert isinstance(detail, dict), f"detail 该是对象，拿到 {type(detail).__name__}"
    a = detail["assertions"][0]
    assert (a["expected"], a["actual"]) == ("0", "500"), "断言差异是这张卡的主内容"
    assert body["artifacts"] == []


async def test_scene_card_artifacts_scoped_to_the_step(client, make_user, session) -> None:
    """截图只带这一步的 + run 级的 —— 同 run 另一步的制品不许混进来。

    「执行现场」这张卡答的是「这一步的现场」，把整份报告的截图都倒进来，用户就得在几张图里
    猜哪张是这一步 —— 省下的功夫挪到了人身上。run 级制品（step_key 为 NULL）随现场一起给：
    它就是这一次执行留下的。
    """
    _, h = await make_user("d682l")
    pid = await _proj(client, h, "D682 制品")
    run = await _run_with_step(session, pid, step_key="step-a")
    session.add(_step(run.id, step_key="step-b"))
    await session.commit()
    session.add_all([
        RunArtifact(run_id=run.id, step_key="step-a", kind="SCREENSHOT", ref="a.png", bytes=10),
        RunArtifact(run_id=run.id, step_key="step-b", kind="SCREENSHOT", ref="b.png", bytes=10),
        RunArtifact(run_id=run.id, step_key=None, kind="LOG", ref="run.log", bytes=10),
    ])
    await session.commit()
    d = await _create(client, h, pid, "只看这一步",
                      source_run_id=run.id, source_step_key="step-a", source_row_no=0)

    body = await _scene(client, h, pid, d["id"])
    refs = [a["ref"] for a in body["artifacts"]]
    assert "a.png" in refs, body
    assert "b.png" not in refs, f"串了别步的制品：{refs}"
    assert "run.log" in refs, body


async def test_scene_artifacts_for_ui_case_summary_node(client, make_user, session) -> None:
    """UI/ADB 汇总节点的截图住在 detail 摘要里 —— 表按节点 key 筛是空的，必须补这一腿。

    真走查量到的形状（不是假想）：独立跑一条 UI 用例，报告落 `case` 汇总节点 + 每条命令一行，
    截图是**命令失败时**落的 ⇒ `run_artifact.step_key = 's4'`（命令 id），而缺陷指针指的是
    画布上那个节点（`case`）。只按 `step_key == 指针` 筛表 ⇒ 这张卡对 UI/ADB 缺陷永远是空图，
    而 S-1 的验收口径明写「详情能看到该步断言差异与截图」。
    """
    _, h = await make_user("d682ui")
    pid = await _proj(client, h, "D682 UI 现场")
    run = await _add_run(session, pid, subject_name="未登录访问 /home")
    session.add(RunStepResult(
        run_id=run.id, step_key="case", row_no=0, kind="ui_case", status="error",
        subject_name="未登录访问 /home", elapsed_ms=14055,
        # 真库那一行的形状（实测）：节点自己的 assertions 恒空，断言在 commands 各条里，
        # 制品摘要带 ref + reason，且 ref 与 run_artifact.ref 逐字相同。
        detail={
            "vars": {}, "error": None, "assertions": [],
            "commands": [
                {"id": "s2", "type": "assert_element", "status": "pass", "message": "",
                 "elapsed_ms": 120, "assertions": [{"type": "assert_element", "passed": True,
                                                    "expected": "存在", "actual": "可见"}]},
                {"id": "s4", "type": "assert_text", "status": "error", "elapsed_ms": 10013,
                 "assertions": [], "message": "RuntimeError: 定位器 忘记密码 没找到，超时 10s"},
            ],
            "artifacts": [
                {"kind": "SCREENSHOT", "step_key": "s4", "ref": "r-s4.png", "bytes": 270469,
                 "reason": "命令失败自动截图"},
                {"kind": "DOM", "step_key": "s4", "ref": "r-s4.bin", "bytes": 27029,
                 "reason": "命令失败自动 DOM 快照"},
            ],
        }))
    await session.commit()
    # 表里那两条挂在**命令行** key 上（s4），另有兄弟命令 s9 的一条 —— 后者不该进来。
    session.add_all([
        RunArtifact(run_id=run.id, step_key="s4", kind="SCREENSHOT", ref="r-s4.png", bytes=270469),
        RunArtifact(run_id=run.id, step_key="s9", kind="SCREENSHOT", ref="r-s9.png", bytes=1),
    ])
    await session.commit()
    d = await _create(client, h, pid, "UI 用例的现场",
                      source_run_id=run.id, source_step_key="case", source_row_no=0)

    body = await _scene(client, h, pid, d["id"])
    assert body["scene_status"] == "ok", body
    arts = body["artifacts"]
    refs = [a["ref"] for a in arts]
    assert "r-s4.png" in refs, f"汇总节点的截图没从 detail 摘要补进来：{refs}"
    assert "r-s4.bin" in refs, f"DOM 快照也该在场（不是图，但也是这一步的制品）：{refs}"
    assert "r-s9.png" not in refs, f"兄弟命令的制品混进来了：{refs}"
    # reason 只有摘要那一路有（表里没这一列）⇒ 它是否带出来，就是「留的是哪一路」的判据。
    by_ref = {a["ref"]: a for a in arts}
    assert by_ref["r-s4.png"]["reason"] == "命令失败自动截图", by_ref
    # 同 ref 只出现一次：两路都有同一份字节时不能画两张一模一样的图。
    assert len(refs) == len(set(refs)), f"同一份制品重复了：{refs}"


async def test_scene_card_when_run_deleted(client, make_user, session) -> None:
    """run 被删 ⇒ scene_status="missing"（字段存在但为空 = 取到过、确认没有了）。"""
    _, h = await make_user("d682h")
    pid = await _proj(client, h, "D682 run没了")
    run = await _run_with_step(session, pid)
    run_id = run.id  # **必须**先取走成局部字符串：delete 会把命中那行标成过期，
                     # 之后再读 run.id 是同步刷新，而那一行已经不在了（本仓 harness 的坑）
    d = await _create(client, h, pid, "现场随 run 一起没了",
                      source_run_id=run_id, source_step_key="step-a", source_row_no=0)
    # 硬删 run 行（零 FK：defect 上那三列不会被回头清，这正是 missing 存在的理由）
    await session.execute(delete(RunRecord).where(RunRecord.id == run_id))
    await session.commit()

    body = await _scene(client, h, pid, d["id"])
    assert body["scene_status"] == "missing", body
    assert body["run"] is None and body["step"] is None
    # 指针本身照原样回显 —— 界面要能说「曾经指向 run xxxx」，不能把证据一起藏了
    assert body["source_run_id"] == run.id


async def test_scene_card_when_archived(client, make_user, session) -> None:
    """run 已转冷表（保留期）⇒ "archived" + 步骤引用面在、detail 为 null。

    「现场已过保留期」和「现场取不到」是两句话：归档是真实发生过、被有意清理，引用面
    （步骤名、状态、耗时）冷表里还有，就该继续显示；只有 body 没了。判法与
    `report_step_detail` 的冷表回落同一条（execution/report_services.py:436）。

    这里的形状是真的：保留期清理会**搬走**热表步骤行（taskcenter 的 retention_cleanup），
    所以热表没有、冷表有。
    """
    _, h = await make_user("d682i")
    pid = await _proj(client, h, "D682 归档")
    run = await _add_run(session, pid)
    session.add(RunArchive(run_id=run.id, step_key="step-a", row_no=0, kind="h_api_case",
                           status="fail", subject_name="创建订单", elapsed_ms=1234))
    await session.commit()
    d = await _create(client, h, pid, "现场过了保留期",
                      source_run_id=run.id, source_step_key="step-a", source_row_no=0)

    body = await _scene(client, h, pid, d["id"])
    assert body["scene_status"] == "archived", body
    assert body["step"]["subject_name"] == "创建订单", "引用面还在，就继续显示"
    assert body["step"]["detail"] is None, "body 已随保留期 shed，不许拿热表的空当没有"


async def test_scene_card_without_pointer(client, make_user) -> None:
    """没有指针 ⇒ "none"（不是 missing —— 「本来就没有现场」与「有现场但取不到」是两句话）。"""
    _, h = await make_user("d682k")
    pid = await _proj(client, h, "D682 无指针")
    d = await _create(client, h, pid, "手工缺陷")
    body = await _scene(client, h, pid, d["id"])
    assert body["scene_status"] == "none", body
    assert body["run"] is None


async def test_scene_card_without_run_read_perm(client, make_user, session) -> None:
    """无 api:run:read ⇒ "no_perm"，且**不 403**。

    为什么不 403：这一页的主内容（缺陷本身）是这个人有权看的，`defect:defect:read` 已经过了；
    一张附属卡片没有读位，不该把整页挡掉。前端按 no_perm **不渲染**这张卡（无权限的内容
    不渲染，不是置灰、也不是空态 —— 「没权限」和「没有数据」是两句话）。

    为什么直接调服务而不走 HTTP：造「项目成员但恰好没有 api:run:read」要摆一整套装配
    （Workspace / WorkspaceMember / ProjectMember / 角色码），而这一条要钉的**只有权限降级**
    这一个分支。手搓 ctx（先例 tests/test_agent_metatools_read.py:46）。
    `is_system_admin=True` 只用来绕过**项目成员门**（`ensure_project_access` 对系统管理员
    直接 return，且**不改** ctx.perms —— core/service.py:403），要测的那道 `match_perm`
    仍然真跑：它读的就是我手工给的那一小撮 perms。
    """
    from app.core.registry import REGISTRY
    from app.core.service import ServiceCtx

    _, h = await make_user("d682j")
    pid = await _proj(client, h, "D682 无读位")
    run = await _run_with_step(session, pid)
    d = await _create(client, h, pid, "别人看得见的现场",
                      source_run_id=run.id, source_step_key="step-a", source_row_no=0)

    spec = REGISTRY.get("defect_scene")
    assert spec is not None, "defect_scene 没注册（新 service 没被 import？）"
    observer = ServiceCtx(entry="http", user_id="obs-user", db=session, is_system_admin=True,
                          perms={"defect:defect:read", "project:project:read"})
    out = await spec.handler(spec.model.model_validate(
        {"project_id": pid, "defect_id": d["id"]}), observer)
    assert out.scene_status == "no_perm", out
    assert out.run is None and out.step is None, "没权限就连 run 的名字都不该先给出去"
    # 指针本身仍然回显：缺陷是这个人有权看的，「它指向哪次执行」是缺陷自己的事实
    assert out.source_run_id == run.id


async def test_scene_card_for_recycled_defect(client, make_user, session) -> None:
    """回收站里的缺陷照样读得到现场。

    回收站是「先收起来」不是「不存在」，而人翻回收站恰恰是为了追溯。
    （`defect_get` 对回收站报 404 是对的：那里是在告诉调用方「先去恢复」。
    这张卡是附属信息，报「缺陷不存在」等于把追溯的路断了。）
    """
    _, h = await make_user("d682p")
    pid = await _proj(client, h, "D682 回收站")
    run = await _run_with_step(session, pid)
    d = await _create(client, h, pid, "回收了的缺陷还认得现场",
                      source_run_id=run.id, source_step_key="step-a", source_row_no=0)
    r = await client.post(_BASE + f"/defects/{d['id']}/delete", headers=h,
                          json={"project_id": pid})
    assert r.status_code == 200, r.text

    body = await _scene(client, h, pid, d["id"])
    assert body["scene_status"] == "ok", body
