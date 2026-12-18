"""D612 判据刀：工作台「我创建的」从 2 类补到 4 类（+ 场景 / + 性能用例）。

钉四件事（前两件是 D238 既有语义不许被本刀改坏，后两件是本刀的新增）：

1. 既有两桶不变：功能用例（normal，不含回收站）、近 7 天缺陷（不含回收站）。
2. 新两桶的判据 = `created_by == 我 AND status == normal`，且回收/别项目/别人的都不串入；
   `PerfRun.created_by`（执行/报告的创建者）不许冒充用例创建者。
3. **跨项目隔离 + 成员视角**：四桶都只算自己的、只算本项目的。
4. **另四类（接口定义/接口用例/UI 用例/ADB 用例）不出现在响应里**——那四张表没有
   created_by 列（逐域证据抄在 follow_queries 模块注）。断言的是「键不存在」而不是
   「键等于 0」：给一个恒 0 的字段等于把「算不出来」谎报成「一个都没建」。

列表端点 /workbench-created 的同源另钉一条（test_created_page_parity）：卡上的数必须
能在创建页逐桶对上——这是 7.1 验收「计数与对应列表一致」的落点。
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

from app.modules.defect.models import Defect
from app.modules.functional.models import (
    STATUS_NORMAL,
    STATUS_RECYCLED,
    FunctionalCase,
)
from app.modules.performance.models import PerfCase, PerfRun
from app.modules.scenario.models import STATUS_NORMAL as SC_NORMAL
from app.modules.scenario.models import STATUS_RECYCLED as SC_RECYCLED
from app.modules.scenario.models import Scenario

_BASE = "/api/v1"

# 四桶的「我创建的」读数键，与 WorkbenchContribution 的字段逐字一致：这张表就是
# 「有哪几桶」的单一真相，加桶时这里少一行，下面的全量断言就会红。
_CREATED_KEYS = ("functional_case_created", "defect_created_7d",
                 "scenario_created", "perf_case_created")


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _member(client, h, pid: str, uid: str, role: str = "MEMBER") -> None:
    r = await client.put(_BASE + f"/projects/{pid}/members/{uid}",
                         json={"role_code": role}, headers=h)
    assert r.status_code == 200, r.text


async def _stats(client, h, pid: str) -> dict:
    r = await client.get(_BASE + f"/workbench-stats?project_id={pid}", headers=h)
    assert r.status_code == 200, r.text
    return r.json()["contribution"]


def _case(session, pid: str, uid: str, num: int, *, status: str = STATUS_NORMAL) -> FunctionalCase:
    c = FunctionalCase(id=f"fc-d612-{num}-{uid[:6]}", project_id=pid, num=num,
                       template_id="tpl-d612", name="功能用例" + str(num),
                       priority="P2", status=status, created_by=uid)
    session.add(c)
    return c


def _defect(session, pid: str, uid: str, num: int, *, days_ago: int = 0,
            recycled: bool = False) -> Defect:
    d = Defect(id=f"df-d612-{num}-{uid[:6]}", project_id=pid, num=num,
               template_id="tpl-d612", title="缺陷" + str(num), priority="P2",
               status="new", recycled=recycled, created_by=uid,
               created_at=datetime.now(UTC) - timedelta(days=days_ago))
    session.add(d)
    return d


def _scenario(session, pid: str, uid: str, num: int,
              *, status: str = SC_NORMAL) -> Scenario:
    # step_graph 是 nullable=False 的 JSON（scenario/models.py:29）——空图 {"nodes": [],
    # "edges": []} 是合法形状，本刀不跑场景，只造行验计数，不编步骤。
    s = Scenario(id=f"sc-d612-{num}-{uid[:6]}", project_id=pid,
                 name="场景" + str(num), status=status, created_by=uid,
                 step_graph={"nodes": [], "edges": []})
    session.add(s)
    return s


def _perf(session, pid: str, uid: str, num: int, *, status: str = "normal") -> PerfCase:
    # performance/models.py 不导出状态常量（只有 default="normal"，:49），所以这里
    # 与生产代码一样写字面量，不凭空造一个上游没有的常量名。
    p = PerfCase(id=f"pc-d612-{num}-{uid[:6]}", project_id=pid,
                 name="压测" + str(num), method="GET", url="http://x/d612",
                 status=status, created_by=uid)
    session.add(p)
    return p

async def test_created_four_buckets(client, session, make_user) -> None:
    """四桶逐桶对得上；回收 / 别项目 / 别人的都不串入。"""
    boss, hb = await make_user("d612a", admin=True)
    member, hm = await make_user("d612a_m")
    pid = await _proj(client, hb, "D612贡献")
    pid_b = await _proj(client, hb, "D612别项目")
    await _member(client, hb, pid, member.id)

    # 我创建的：功能用例 2 正常 + 1 回收；缺陷 1 近 7 天 + 1 窗外 + 1 回收；
    # 场景 1 正常 + 1 回收；性能用例 1 正常 + 1 回收。
    _case(session, pid, boss.id, 1)
    _case(session, pid, boss.id, 2)
    _case(session, pid, boss.id, 3, status=STATUS_RECYCLED)
    _defect(session, pid, boss.id, 1)
    _defect(session, pid, boss.id, 2, days_ago=30)
    _defect(session, pid, boss.id, 3, recycled=True)
    _scenario(session, pid, boss.id, 1)
    _scenario(session, pid, boss.id, 2, status=SC_RECYCLED)
    _perf(session, pid, boss.id, 1)
    _perf(session, pid, boss.id, 2, status="recycled")
    # 别人的 / 别项目的：四桶各一条，全都不许算进我的。
    _case(session, pid, member.id, 4)
    _defect(session, pid, member.id, 4)
    _scenario(session, pid, member.id, 4)
    _perf(session, pid, member.id, 4)
    _case(session, pid_b, boss.id, 5)
    _defect(session, pid_b, boss.id, 5)
    _scenario(session, pid_b, boss.id, 5)
    _perf(session, pid_b, boss.id, 5)
    await session.commit()

    mine = await _stats(client, hb, pid)
    assert {k: mine[k] for k in _CREATED_KEYS} == {
        "functional_case_created": 2,
        "defect_created_7d": 1,
        "scenario_created": 1,
        "perf_case_created": 1,
    }
    # 关注三桶在本用例里没造行 ⇒ 仍是 0，D238 的既有语义没被本刀带动。
    assert mine["followed_total"] == 0

    theirs = await _stats(client, hm, pid)
    assert {k: theirs[k] for k in _CREATED_KEYS} == {
        "functional_case_created": 1,
        "defect_created_7d": 1,
        "scenario_created": 1,
        "perf_case_created": 1,
    }


async def test_created_missing_column_domains_absent(client, make_user) -> None:
    """接口定义/接口用例/UI 用例/ADB 用例：表里没有 created_by ⇒ 响应里**不给键**。

    断言「键不存在」而不是「等于 0」：0 是一句关于事实的谎（本项目可能真建过接口，
    只是没人记得是谁建的），缺键才是诚实的「这一类算不出来」。前端据此画「—」并
    说明原因，不是画 0（口径纪律：分母/来源不存在时不编数字）。
    """
    _, h = await make_user("d612b", admin=True)
    pid = await _proj(client, h, "D612缺列")
    body = await _stats(client, h, pid)
    for ghost in ("api_definition_created", "api_case_created",
                   "ui_case_created", "adb_case_created"):
        assert ghost not in body, ghost + " 不该出现：那几张表没有 created_by 列"
    # 空项目的四桶是真 0（不是「缺」）——两种 0 必须能分开，所以正面断言一次。
    assert {k: body[k] for k in _CREATED_KEYS} == dict.fromkeys(_CREATED_KEYS, 0)


async def test_perf_run_creator_does_not_count_as_case_creator(
        client, session, make_user) -> None:
    """PerfRun.created_by 是**执行**的创建者，不许冒充「我创建的压测用例」。

    performance/models.py:128 那个 created_by 属 PerfRun。本刀问的是谁建的用例，
    所以「我跑了别人的用例」= perf_case_created 0。
    """
    boss, hb = await make_user("d612c", admin=True)
    pid = await _proj(client, hb, "D612执行者")
    p = _perf(session, pid, "someone-else", 1)
    await session.flush()
    run = PerfRun(id="pr-d612-1", project_id=pid, case_id=p.id,
                  case_name="压测1", status="passed", created_by=boss.id)
    session.add(run)
    await session.commit()

    body = await _stats(client, hb, pid)
    assert body["perf_case_created"] == 0
    assert body["scenario_created"] == 0


async def test_created_page_parity(client, session, make_user) -> None:
    """卡上的四桶数 = 创建页 /workbench-created 的四个 total（同一对谓词）。

    两处各自拼 WHERE 就会漂，同吃 follow_queries 的 Select 才不会。
    """
    boss, hb = await make_user("d612d", admin=True)
    pid = await _proj(client, hb, "D612同源")
    _case(session, pid, boss.id, 1)
    _case(session, pid, boss.id, 2)
    _defect(session, pid, boss.id, 1)
    _defect(session, pid, boss.id, 2, days_ago=30)
    _scenario(session, pid, boss.id, 1)
    _perf(session, pid, boss.id, 1)
    _perf(session, pid, boss.id, 2)
    await session.commit()

    contrib = await _stats(client, hb, pid)
    r = await client.get(_BASE + f"/workbench-created?project_id={pid}", headers=hb)
    assert r.status_code == 200, r.text
    page = r.json()
    assert page["case_total"] == contrib["functional_case_created"] == 2
    assert page["defect_total"] == 2  # 列表是全部非回收；卡上那个是近 7 天
    assert page["defect_total_7d"] == contrib["defect_created_7d"] == 1
    assert page["scenario_total"] == contrib["scenario_created"] == 1
    assert page["perf_case_total"] == contrib["perf_case_created"] == 2
    # 行级也对得上：id 前缀在造行工具里钉死，所以这里能点名期望的那一条。
    assert [i["scenario_id"] for i in page["scenarios"]] == [f"sc-d612-1-{boss.id[:6]}"]
    # 只钉「是哪两条」，不钉先后：created_at 由 TimestampMixin 各自取当前时刻，两条可能
    # 差几微秒，点名顺序等于写一条与时钟赛跑的假红。排序本身由谓词的 order_by 保证。
    assert sorted(i["case_id"] for i in page["perf_cases"]) == sorted(
        [f"pc-d612-1-{boss.id[:6]}", f"pc-d612-2-{boss.id[:6]}"])
    for ghost in ("api_definition_total", "api_case_total", "ui_case_total",
                   "adb_case_total"):
        assert ghost not in page, ghost
