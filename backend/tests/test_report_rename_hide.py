"""W1 判据刀：报告中心「重命名 / 删除=隐藏」写面（execution/report_services.py 的 report_update，
迁移 0113，设计 §29/§38 P1，裁定 D）。

钉的契约（形状抄 test_d210_report_rename.py 的计划报告改名，但对象是跨域 run_record）：

1. **重命名只动 title，run_record 本体不可变**（test_rename_only_touches_title）：
   改名前后 subject_name / status / stats 逐字节不动；title 落库；空串 = 清空回落快照名。
2. **删除=隐藏投影，run_record 永不物理删**（test_hide_is_projection_not_delete）：
   hidden=1 后报告中心列表与详情都 404/不可见，但 run_record 行还在（执行真相不许被抹）。
3. **已隐藏与不存在同 404**（test_hidden_same_404_as_missing）：不泄露「这条被删过」。
4. **跨项目 / 不存在同 404 同码**（test_missing_or_cross_project_same_404）。
5. **校验**（test_validation）：空 body 422、title 超 200 字 422、hidden 越界 422。
6. **权限**（test_gates）：READONLY 403 details.perm=api:run:update；MEMBER 放行；拒绝不落库。
7. **列表/详情读到新名**（test_rename_visible_everywhere）。
"""
from __future__ import annotations

from app.core.db import new_id
from app.modules.execution.models import RunRecord

_BASE = "/api/v1"


async def _run(session, pid: str, *, subject_name: str = "登录接口集",
               created_by: str | None = None) -> str:
    """直插一条 run_record（查询/写面测试不经过执行写入口）。"""
    if created_by is None:
        created_by = new_id()
    r = RunRecord(project_id=pid, subject_type="scenario", subject_id="subj-" + subject_name,
                  subject_name=subject_name, env_name="测试环境", trigger="manual",
                  status="passed", created_by=created_by)
    session.add(r)
    await session.commit()
    return r.id


async def _proj(client, user_headers: dict, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=user_headers)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _member(client, h, pid: str, uid: str, role: str) -> None:
    r = await client.put(_BASE + f"/projects/{pid}/members/{uid}",
                         json={"role_code": role}, headers=h)
    assert r.status_code == 200, r.text


async def _update(client, h, pid: str, run_id: str, **body):
    return await client.patch(_BASE + f"/reports/{run_id}",
                              json={"project_id": pid, **body}, headers=h)


# ---------- 1. 重命名只动 title，run_record 本体不可变 ----------


async def test_rename_only_touches_title(client, session, make_user) -> None:
    _, h = await make_user("rrh1")
    pid = await _proj(client, h, "RRH改名")
    rid = await _run(session, pid, subject_name="原始快照名")

    r = await _update(client, h, pid, rid, title="新报告名")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["title"] == "新报告名" and body["hidden"] == 0

    # run_record 本体不可变：subject_name 快照逐字节不动（title 是叠在上面的展示层）
    rec = (await session.execute(
        __import__("sqlalchemy").select(RunRecord).where(RunRecord.id == rid))).scalars().first()
    assert rec.subject_name == "原始快照名"
    assert rec.title == "新报告名"

    # 空串 = 清空（回落快照名由前端 ?? 处理，库里落 None）
    r2 = await _update(client, h, pid, rid, title="")
    assert r2.status_code == 200 and r2.json()["title"] is None


# ---------- 2. 删除=隐藏投影，run_record 永不物理删 ----------


async def test_hide_is_projection_not_delete(client, session, make_user) -> None:
    _, h = await make_user("rrh2")
    pid = await _proj(client, h, "RRH隐藏")
    rid = await _run(session, pid, subject_name="待隐藏报告")

    r = await _update(client, h, pid, rid, hidden=1)
    assert r.status_code == 200 and r.json()["hidden"] == 1

    # run_record 行还在（执行真相永不物理删）
    from sqlalchemy import func, select
    cnt = (await session.execute(
        select(func.count()).select_from(RunRecord).where(RunRecord.id == rid))).scalar_one()
    assert cnt == 1, "隐藏不是物理删，行必须还在"

    # 但报告中心列表看不到它
    body = (await client.get(_BASE + "/reports",
                             params={"project_id": pid, "size": 50}, headers=h)).json()
    assert all(x["id"] != rid for x in body["items"]), "隐藏报告不得出现在列表"


# ---------- 3. 已隐藏与不存在同 404 ----------


async def test_hidden_same_404_as_missing(client, session, make_user) -> None:
    _, h = await make_user("rrh3")
    pid = await _proj(client, h, "RRH404")
    rid = await _run(session, pid, subject_name="将被隐藏")
    assert (await _update(client, h, pid, rid, hidden=1)).status_code == 200

    hidden_get = await client.get(_BASE + f"/reports/{rid}",
                                  params={"project_id": pid}, headers=h)
    missing_get = await client.get(_BASE + "/reports/no-such-run",
                                   params={"project_id": pid}, headers=h)
    assert hidden_get.status_code == 404 == missing_get.status_code
    assert hidden_get.json()["message"] == missing_get.json()["message"] == "报告不存在"


# ---------- 4. 跨项目 / 不存在同 404 同码 ----------


async def test_missing_or_cross_project_same_404(client, session, make_user) -> None:
    _, h = await make_user("rrh4")
    pid_a = await _proj(client, h, "RRH项目A")
    pid_b = await _proj(client, h, "RRH项目B")
    rid_b = await _run(session, pid_b, subject_name="B项目报告")

    cross = await _update(client, h, pid_a, rid_b, title="越权改名")
    missing = await _update(client, h, pid_a, "no-such-run", title="越权改名")
    assert cross.status_code == 404 == missing.status_code


# ---------- 5. 校验：空 body / 超长 / hidden 越界 ----------


async def test_validation(client, session, make_user) -> None:
    _, h = await make_user("rrh5")
    pid = await _proj(client, h, "RRH校验")
    rid = await _run(session, pid, subject_name="校验报告")

    # 都不给 = 422（不让人「点了个寂寞」还被当成功）
    assert (await _update(client, h, pid, rid)).status_code == 422
    # title 超 200 字 = 422（pydantic max_length）
    assert (await _update(client, h, pid, rid, title="x" * 201)).status_code == 422
    # hidden 越界 = 422（ge=0 le=1）
    assert (await _update(client, h, pid, rid, hidden=2)).status_code == 422
    assert (await _update(client, h, pid, rid, hidden=-1)).status_code == 422


# ---------- 6. 权限：READONLY 403 / MEMBER 放行 / 拒绝不落库 ----------


async def test_gates(client, session, make_user) -> None:
    _, h = await make_user("rrh6a", admin=True)
    pid = await _proj(client, h, "RRH门")
    rid = await _run(session, pid, subject_name="门报告")

    ro, roh = await make_user("rrh6ro")
    await _member(client, h, pid, ro.id, "READONLY")
    r = await _update(client, roh, pid, rid, title="只读改名")
    assert r.status_code == 403
    assert r.json()["details"]["perm"] == "api:run:update"
    rec = (await session.execute(
        __import__("sqlalchemy").select(RunRecord).where(RunRecord.id == rid))).scalars().first()
    assert rec.title is None, "拒绝不得落库"

    mem, mh = await make_user("rrh6me")
    await _member(client, h, pid, mem.id, "MEMBER")
    r2 = await _update(client, mh, pid, rid, title="成员改名")
    assert r2.status_code == 200, r2.text


# ---------- 7. 列表/详情读到新名 ----------


async def test_rename_visible_everywhere(client, session, make_user) -> None:
    _, h = await make_user("rrh7")
    pid = await _proj(client, h, "RRH可见")
    rid = await _run(session, pid, subject_name="旧名报告")
    assert (await _update(client, h, pid, rid, title="列表新名")).status_code == 200

    detail = (await client.get(_BASE + f"/reports/{rid}",
                               params={"project_id": pid}, headers=h)).json()
    assert detail["title"] == "列表新名"
    lst = (await client.get(_BASE + "/reports",
                            params={"project_id": pid, "size": 50}, headers=h)).json()
    row = next(x for x in lst["items"] if x["id"] == rid)
    assert row["title"] == "列表新名"