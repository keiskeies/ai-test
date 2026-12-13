"""F-16 判据刀：性能用例列表的「报告数」（`PerfCaseOut.run_count`）。

被钉的是这一列的**三态**，不是「有没有这个数字」：

| 情形 | run_count | HTTP | 前端画什么 |
| --- | --- | --- | --- |
| 跑过 N 次 | N（真行数） | 200 | 数字 |
| 跑过零次 | 0 | 200 | `0` |
| 缺 `performance:report:read` | null | **200**（整页照常） | NO_DATA |
| 不是列表读面（get/create/…） | null | 200 | —— 这一列本来不在那些页上 |

第 2、3 行是这条钉的全部价值所在：`0` 与 `null` 是两句话——「查过，确实一份没有」与
「这一份读面没算它」。把它们塌成同一个值就是本仓三态口径反复禁止的那类谎
（CLAUDE.md「拿不到总数不画数字」；同族判据见 `test_f10_defect_review_refs.py` 的
details_hidden 那张表）。第 3 行还钉住实现上最容易做错的一处：判位必须用
`match_perm(ctx.perms, ...)`，写成 `ctx.require(...)` 的话缺位抛 403，整页打死，
而本列缺位只该让这一列为空。

第 4 行钉的是「不填」的范围：`_case_out` 被 get / create / update / copy / convert 等
五个以上读面复用，它们**都不该**给这个数（给了就等于绕开 report:read 那枚位白拿）。

成本这一头不在本文件断（jsdom 之外也没有别的地方能量 SQL 条数），但实现纪律写在
`services._run_counts` 的 docstring：一页一次 GROUP BY，不许在既有 `_last_run` 的
N+1 上再叠第二笔。

角色/成员的小工具抄 `test_f10_defect_review_refs.py`（自定义角色怎么挖位、成员怎么挂角色
都写好了）；种子直插 ORM 的理由与它相同——perf_run 行不是本刀的写入方，本刀验的是
HTTP 派发 + 权限分层，全部走真 HTTP。每用例 conftest 已 TRUNCATE 全表。
"""
from __future__ import annotations

from app.core.db import new_id
from app.modules.performance.models import PerfRun

_BASE = "/api/v1"


# ══════════════════ 种子与角色小工具 ══════════════════
async def _project(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _case(client, h, pid: str, name: str) -> dict:
    r = await client.post(_BASE + "/performance-cases", json={
        "project_id": pid, "name": name, "method": "GET", "url": "http://perf.test/ping",
        "concurrency": 4, "duration_seconds": 1,
    }, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _seed_runs(session, pid: str, case_id: str, *, n: int, status: str = "passed") -> None:
    """直插 n 行 perf_run。只填必填列 + status：本刀只数行数，指标与结论无关。

    id 用 new_id()（String(36) 主键，别拿 `run-{case_id}-{i}` 这种 43 字符的拼串去撞列宽）。
    """
    for _ in range(n):
        session.add(PerfRun(id=new_id(), project_id=pid, case_id=case_id,
                            case_name="种子用例", status=status))
    await session.commit()


async def _member(client, h, pid: str, uid: str, role: str = "MEMBER") -> None:
    r = await client.put(f"{_BASE}/projects/{pid}/members/{uid}",
                         json={"role_code": role}, headers=h)
    assert r.status_code == 200, r.text


async def _no_report_read_role(client, h, pid: str, label: str) -> str:
    """自定义角色：项目管理员的全部位，唯独挖掉 `performance:report:*`。

    为什么是「管理员 − 一条 deny」而不是「READONLY − 一条 deny」：两个都能造出
    「有 case 读位、没有 report 读位」这一格（`-performance:report:*` 的否决由
    match_perm 的第一循环执行，先拒后允），但后者会撞上一颗**与本任务无关的既有雷**——
    `shared/visibility.visible_clause` 要求 model 有 `owner_id` 列，而 `perf_case` 没有
    （`home_services._case_visible` 的注释记着这颗雷，并写明「E1 的 perf_case_list 同一
    潜在雷，已作为跨 agent 需求上报」）。非项目管理员走到那里是 AttributeError → 500，
    本刀要钉的那一格（列表照回 200、只这一列为空）根本到不了。管理员那一支
    `visible_clause` 恒真，所以绕开雷区、只留我要测的那一道位差。

    也正因为如此，本例的判位差是**干净**的：403 与 200 的差别只能来自
    `match_perm(ctx.perms, "performance:report:read")` 那一行，而不是别的门。
    """
    r = await client.post(_BASE + "/custom-roles", json={
        "project_id": pid, "name": label, "template_code": "MEMBER",
        "perms": ["*", "-performance:report:*"]}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["code"]


# ══════════════════ 判据 ①：数字是真行数 ══════════════════
async def test_list_run_count_equals_real_run_rows(client, session, make_user) -> None:
    """造 2 条报告 → 列表这一格是 2（读的是 perf_run 真行数，不是快照也不是现算）。"""
    _, h = await make_user("f16boss", admin=True)
    pid = await _project(client, h, "F-16 报告数")
    c = await _case(client, h, pid, "压测首页")
    await _seed_runs(session, pid, c["id"], n=2)

    r = await client.get(_BASE + f"/performance-cases?project_id={pid}", headers=h)
    assert r.status_code == 200, r.text
    row = next(x for x in r.json()["items"] if x["id"] == c["id"])
    assert row["run_count"] == 2


# ══════════════════ 判据 ②：真零 ≠ 没算 ══════════════════
async def test_list_run_count_zero_is_zero_not_null(client, session, make_user) -> None:
    """一条报告都没跑过的用例：`0` 而不是 `null`。

    这一条钉的是「缺席即 0」那一半实现（`run_counts.get(c.id, 0)`）：GROUP BY 的结果里
    压根没有这个 case_id 那一行，若实现写成 `.get(c.id)`（默认 None），这一格会画成
    NO_DATA —— 把「确实一份没有」说成「我们没查」，用户会以为是取数坏了。
    """
    _, h = await make_user("f16zero", admin=True)
    pid = await _project(client, h, "F-16 真零")
    c = await _case(client, h, pid, "从没跑过")

    r = await client.get(_BASE + f"/performance-cases?project_id={pid}", headers=h)
    assert r.status_code == 200, r.text
    row = next(x for x in r.json()["items"] if x["id"] == c["id"])
    assert row["run_count"] == 0, "跑过零次必须报 0；null 是「没算」那一格的话"


# ══════════════════ 判据 ③：缺报告读位 ⇒ null，且整页照常 200 ══════════════════
async def test_list_run_count_null_without_report_read_perm(client, session, make_user) -> None:
    """缺 `performance:report:read`：这一格是 null，**响应仍是 200、其余字段照常**。

    本任务的核心钉。同一行数据、同一个端点、同一个 case 读位，唯一的差别是报告读位；
    于是「报告数 7」不能画出来（这位成员点不进任何报告），而列表本身必须照常 ——
    实现若把判位写成 ctx.require("performance:report:read")，这一条当场红（403）。
    """
    _, hb = await make_user("f16boss3", admin=True)
    pid = await _project(client, hb, "F-16 缺报告位")
    c = await _case(client, hb, pid, "压测首页")
    await _seed_runs(session, pid, c["id"], n=3, status="failed")

    code = await _no_report_read_role(client, hb, pid, "无报告读位")
    mate, hm = await make_user("f16mate")
    await _member(client, hb, pid, mate.id, code)

    r = await client.get(_BASE + "/performance-cases",
                         params={"project_id": pid, "current": 1, "size": 20}, headers=hm)
    assert r.status_code == 200, "缺报告读位只该让这一列为空，不该打死整页：" + r.text
    row = next(x for x in r.json()["items"] if x["id"] == c["id"])
    assert row["run_count"] is None, "无权限不许塌成 0（那是把「看不见」说成「没有」）"
    # 其余字段照常：这一列降级不许顺带把别的列一起清空。
    # 「最近结果」的门是 performance:case:read（`_last_run` 在读面里没有第二道位），
    # 所以缺报告读位的人**仍然**看得见那一列 —— 两列的门不同这件事由这两行摆在一起说话。
    # 不 assert last_run_id：种子行 created_at 同秒时 `_last_run` 靠 id 兜底，而 id 是 uuid。
    assert row["name"] == "压测首页"
    assert row["status"] == "normal"
    assert row["last_run_status"] == "failed"
    assert row["last_run_id"] is not None
    assert r.json()["total"] == 1


# ══════════════════ 判据 ④：不是列表的读面不填 ══════════════════
async def test_case_get_run_count_is_null(client, session, make_user) -> None:
    """`perf_case_get` 带着报告读位、也真有三份报告，这一格仍是 null。

    钉的是「不填」的范围而不是权限：详情弹窗上没有这一列，`_case_out` 在那里没拿到
    run_counts 就是没算过。补查一次能让它变成真数字，但那是**多付一条 SQL 换一格没人看的字**，
    而且会把「这一列属于列表读面」这条归属悄悄抹掉（下一个复用 _case_out 的端点就会以为
    这一列天然是真的）。
    """
    _, h = await make_user("f16boss4", admin=True)
    pid = await _project(client, h, "F-16 详情不填")
    c = await _case(client, h, pid, "压测首页")
    await _seed_runs(session, pid, c["id"], n=3)

    r = await client.get(_BASE + f"/performance-cases/{c['id']}?project_id={pid}", headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["run_count"] is None
    # 同一条用例走列表就是 3 —— 差别只在读面，不在数据
    lst = await client.get(_BASE + f"/performance-cases?project_id={pid}", headers=h)
    assert next(x for x in lst.json()["items"] if x["id"] == c["id"])["run_count"] == 3
