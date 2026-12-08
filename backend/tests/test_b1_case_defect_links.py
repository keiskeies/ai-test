"""B1 收尾补钉：用例详情「关联缺陷」读面（GET /functional-cases/{id}/defect-links）。

为什么单独一个文件：这条 GET 在本仓**原本零覆盖**——所以两个必炸的缺陷能一路混进来，
ruff 之外没有任何一道门锁住它（`ruff check` 报 F821 才算第一次被工具看见）：

1. **NameError**：出参推导式写 `... for link_id, d in ((lid, by_id[did]) for ...) if did in by_id`，
   `did` 只在内层生成器绑定，外层 `if` 取不到 → 只要这条用例**有**一条关联缺陷就 500。
   零关联的用例走上面的 early return，所以「空态能打开」完全掩盖了它。
2. **severity 不可空**：`CaseDefectOut.severity: str` 对上 defect 表的 nullable 列，
   没填严重程度的缺陷在构造出参时 ValidationError → 整条详情面板 500。

两条都是「能 import、能过类型检查，跑起来必炸」，因此这里跑真 HTTP 面而不是直接调函数。
"""
from __future__ import annotations

from app.modules.functional.models import FunctionalCase

_BASE = "/api/v1"


async def _seed_case(session, pid: str, *, case_id: str, num: int, name: str) -> None:
    session.add(
        FunctionalCase(id=case_id, project_id=pid, num=num, name=name, template_id="tpl-seed")
    )
    await session.commit()


async def _links(client, h, pid: str, case_id: str) -> dict:
    r = await client.get(
        _BASE + f"/functional-cases/{case_id}/defect-links",
        params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def test_case_defect_links_reads_back_linked_defect(client, session, make_user) -> None:
    """有至少一条关联时读面必须出 200 + 那一行（回归：推导式 NameError 让这一路必 500）。"""
    _, h = await make_user("b1a", admin=True)
    pid = (await client.post(_BASE + "/projects", json={"name": "B1关联"}, headers=h)).json()["id"]
    await _seed_case(session, pid, case_id="fc-a", num=200001, name="下单成功")

    d = (await client.post(_BASE + "/defects",
                           json={"project_id": pid, "title": "金额算错", "priority": "P1"},
                           headers=h)).json()
    add = await client.post(_BASE + "/defect-links", json={
        "project_id": pid, "defect_id": d["id"],
        "case_type": "functional_case", "case_ids": ["fc-a"]}, headers=h)
    assert add.status_code == 201, add.text

    out = await _links(client, h, pid, "fc-a")
    assert out["total"] == 1
    row = out["items"][0]
    assert row["defect_id"] == d["id"] and row["num"] == d["num"]
    assert row["status"] == "new" and row["priority"] == "P1"
    assert row["recycled"] is False, "未回收缺陷不许被标成回收态"
    # 空态与「不存在」分开：没关联的用例 total=0，不是 404
    await _seed_case(session, pid, case_id="fc-b", num=200002, name="没关联的用例")
    assert (await _links(client, h, pid, "fc-b"))["items"] == []


async def test_case_defect_links_allows_null_severity(client, session, make_user) -> None:
    """缺陷没填严重程度 → 读面必须正常出 null（回归：出参模型写死 severity: str 会炸）。"""
    _, h = await make_user("b1b", admin=True)
    pid = (await client.post(_BASE + "/projects", json={"name": "B1空严重"}, headers=h)).json()["id"]
    await _seed_case(session, pid, case_id="fc-c", num=200003, name="空严重度关联")

    d = (await client.post(_BASE + "/defects",
                           json={"project_id": pid, "title": "未定严重度"}, headers=h)).json()
    assert d["severity"] is None, "前提：缺陷确实没填严重程度"
    add = await client.post(_BASE + "/defect-links", json={
        "project_id": pid, "defect_id": d["id"],
        "case_type": "functional_case", "case_ids": ["fc-c"]}, headers=h)
    assert add.status_code == 201, add.text

    out = await _links(client, h, pid, "fc-c")
    assert out["total"] == 1
    assert out["items"][0]["severity"] is None, "null 必须原样回，不许伪造默认严重程度"
