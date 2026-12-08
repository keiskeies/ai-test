"""G2（6.3 / G10）：项目软删、回收站、恢复、彻底删除、归档只读门。

顶层 import 生命周期模块是本仓通行的防御写法（确保 @service 在 create_app() 投影路由前
注册）。需勘误：原注释写「main.py 的 _SERVICE_MODULES 不含本模块，接线说明已发给
team-lead」——这是假话，`iam.project_lifecycle_services` 早在 main.py:65 登记（HEAD 即如此），
本文件是纯增测、不欠任何接线。

工作台（/personal/recent-projects）的软删过滤落在 H1 的 personal_services.py，
已实测在盘上（那行的 `deleted_at.is_(None)` 是 H1 落的地基）；归属所限本文件不代测
H1 的端点，只在注释里留锚点。
"""
from __future__ import annotations

import app.modules.iam.project_lifecycle_services  # noqa: F401  顶层触发注册


async def _mk_project(client, headers, name):
    r = await client.post("/api/v1/projects", json={"name": name}, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()


async def _delete(client, headers, pid, name):
    return await client.post(f"/api/v1/projects/{pid}/delete",
                             json={"confirm_name": name}, headers=headers)


async def test_delete_requires_typing_the_name(client, make_user) -> None:
    """逐字确认在后端硬闸（前端禁用只是体验，不是门）。"""
    _, h = await make_user("boss1")
    proj = await _mk_project(client, h, "支付网关")
    r = await client.post(f"/api/v1/projects/{proj['id']}/delete",
                          json={"confirm_name": "支付关刚"}, headers=h)
    assert r.status_code == 409 and r.json()["code"] == "name_mismatch", r.text
    # 名字不匹配 = 什么都没发生，项目还在列表里
    r2 = await client.get("/api/v1/projects", headers=h)
    assert [p["id"] for p in r2.json()["items"]] == [proj["id"]]


async def test_soft_delete_hides_everywhere_and_restore_recovers(client, make_user) -> None:
    _, h = await make_user("boss2")
    proj = await _mk_project(client, h, "交易中台")
    pid = proj["id"]

    assert (await _delete(client, h, pid, "交易中台")).status_code == 200

    # 列表消失（deleted_at IS NULL）
    r = await client.get("/api/v1/projects", headers=h)
    assert r.json()["items"] == []
    # 详情/更新经 ensure_member 与「不存在」逐字节同码同文案（不泄露存在性口径不破坏）
    ghost = "00000000-0000-0000-0000-000000000000"
    r1 = await client.get(f"/api/v1/projects/{pid}", headers=h)
    r2 = await client.get(f"/api/v1/projects/{ghost}", headers=h)
    assert r1.status_code == 403 and r1.json() == r2.json()
    assert r1.json()["code"] == "forbidden"
    # 回收站看得见（按删除时间倒序，带总数与删除人姓名）
    r3 = await client.get("/api/v1/project-recycle", headers=h)
    assert r3.status_code == 200, r3.text
    body = r3.json()
    assert body["total"] == 1
    assert body["items"][0]["id"] == pid
    assert body["items"][0]["deleted_by_name"]  # 删除人 = boss2 自己
    assert body["items"][0]["my_role"] == "PROJECT_ADMIN"

    # 恢复 = deleted_at 置回 NULL：列表回来、详情通、回收站清空
    r4 = await client.post(f"/api/v1/projects/{pid}/restore", json={}, headers=h)
    assert r4.status_code == 200, r4.text
    assert (await client.get(f"/api/v1/projects/{pid}", headers=h)).status_code == 200
    assert (await client.get("/api/v1/project-recycle", headers=h)).json()["total"] == 0
    # 不在回收站的项目不能重复恢复 / 不能再软删（状态机没有静默通过）
    assert (await client.post(f"/api/v1/projects/{pid}/restore", json={}, headers=h)
            ).status_code == 409
    assert (await _delete(client, h, pid, "交易中台")).status_code == 200  # 但可再次软删


async def test_member_cannot_delete_but_can_restore(client, make_user) -> None:
    """权限边界（L5 裁定不开新动词）的实际形状：删除/彻底删除吃 `-*:delete`，恢复挂 update 位。"""
    _, h_boss = await make_user("boss3")
    worker, h_worker = await make_user("worker3")
    proj = await _mk_project(client, h_boss, "库存中心")
    pid = proj["id"]
    r = await client.put(f"/api/v1/projects/{pid}/members/{worker.id}",
                         json={"role_code": "MEMBER"}, headers=h_boss)
    assert r.status_code == 200, r.text

    r = await _delete(client, h_worker, pid, "库存中心")
    assert r.status_code == 403 and r.json()["code"] == "insufficient_permission", r.text

    assert (await _delete(client, h_boss, pid, "库存中心")).status_code == 200
    # MEMBER 能救回误删的项目（restore 挂 project:update，不在 MEMBER 的 deny 罩里）
    r = await client.post(f"/api/v1/projects/{pid}/restore", json={}, headers=h_worker)
    assert r.status_code == 200, r.text


async def test_recycle_list_scoped_to_person(client, make_user) -> None:
    """回收站是人面的：非成员看不见（也不许知道有这个东西），系统管理员见全部。"""
    _, h_boss = await make_user("boss4")
    _, h_outsider = await make_user("outsider4")
    proj = await _mk_project(client, h_boss, "风控引擎")
    await _delete(client, h_boss, proj["id"], "风控引擎")

    assert (await client.get("/api/v1/project-recycle", headers=h_boss)).json()["total"] == 1
    assert (await client.get("/api/v1/project-recycle", headers=h_outsider)).json()["items"] == []
    _, h_root = await make_user("root4", admin=True)
    r = await client.get("/api/v1/project-recycle", headers=h_root)
    assert r.json()["total"] == 1
    assert r.json()["items"][0]["my_role"] == "SYSTEM_ADMIN"  # 无成员行也如实给角色口径


async def test_purge_only_from_recycle_bin_and_needs_name(client, make_user, session) -> None:
    """彻底删除：只有回收站里的能到这一步；逐字确认；删后成员行不留孤儿（iam 自家的表）。"""
    from sqlalchemy import select as sa_select

    from app.modules.iam.models import ProjectMember

    _, h = await make_user("boss5")
    proj = await _mk_project(client, h, "老系统下线")
    pid = proj["id"]
    r = await client.post(f"/api/v1/projects/{pid}/purge",
                          json={"confirm_name": "老系统下线"}, headers=h)
    assert r.status_code == 409 and r.json()["code"] == "not_recycled", r.text

    await _delete(client, h, pid, "老系统下线")
    r = await client.post(f"/api/v1/projects/{pid}/purge",
                          json={"confirm_name": "差一个字"}, headers=h)
    assert r.status_code == 409 and r.json()["code"] == "name_mismatch", r.text
    r = await client.post(f"/api/v1/projects/{pid}/purge",
                          json={"confirm_name": "老系统下线"}, headers=h)
    assert r.status_code == 200, r.text

    # 真删了：详情 403、回收站空、成员行也清了（project↔project_member 无库级外键，靠显式删）
    assert (await client.get(f"/api/v1/projects/{pid}", headers=h)).status_code == 403
    assert (await client.get("/api/v1/project-recycle", headers=h)).json()["total"] == 0
    left = (await session.execute(
        sa_select(ProjectMember).where(ProjectMember.project_id == pid))).scalars().all()
    assert list(left) == []


async def test_restore_conflicts_with_same_name_taken(client, make_user) -> None:
    """回收期间同名新项目能建出来（名字唯一性是应用层查重），恢复时 409 说清楚，不静默改名。"""
    _, h = await make_user("boss6")
    proj = await _mk_project(client, h, "同名项目")
    await _delete(client, h, proj["id"], "同名项目")
    other = await _mk_project(client, h, "同名项目")  # 软删后让名（create_project 的查重口径）
    assert other["id"] != proj["id"]
    r = await client.post(f"/api/v1/projects/{proj['id']}/restore", json={}, headers=h)
    assert r.status_code == 409 and r.json()["code"] == "conflict", r.text
    assert r.json()["details"]["name_exists"] is True


async def test_archived_toggle_roundtrip_on_list_and_detail(client, make_user) -> None:
    """归档轴：PATCH 翻列，列表/详情/字段如实回；翻列本身不受归档拦（不然归档成死门）。"""
    _, h = await make_user("boss7")
    proj = await _mk_project(client, h, "归档试验田")
    pid = proj["id"]
    assert (await client.get(f"/api/v1/projects/{pid}", headers=h)).json()["archived"] is False

    r = await client.patch(f"/api/v1/projects/{pid}", json={"archived": True}, headers=h)
    assert r.status_code == 200 and r.json()["archived"] is True, r.text
    assert (await client.get(f"/api/v1/projects/{pid}", headers=h)).json()["archived"] is True
    listed = (await client.get("/api/v1/projects", headers=h)).json()["items"][0]
    assert listed["archived"] is True
    assert listed["member_count"] == 1  # 列表补充列：成员数（一次 GROUP BY，不是 N+1）
    assert listed["created_by_name"]
    r = await client.patch(f"/api/v1/projects/{pid}", json={"archived": False}, headers=h)
    assert r.status_code == 200 and r.json()["archived"] is False, r.text


async def test_archive_gate_rejects_new_assets_reads_and_unarchive_pass(client, session,
                                                                        make_user) -> None:
    """ensure_project_writable 的正身（shared/project_gate）：归档拦新增、软删同拦、
    查无此项目放行（存在性门是调用方的）、只读浏览与解除归档不拦。走真函数不复制实现。

    各域创建路径（B1–G10 其他 agent 的文件）经 leader 在 ensure_project_access 之后
    接这一行；本测试钉的是「门本身的行为」，插入点接线由点名回归负责。
    """
    import pytest

    from app.core.errors import ApiError
    from app.core.service import ServiceCtx
    from app.modules.iam import schemas
    from app.modules.iam.models import Project
    from app.modules.iam.project_lifecycle_services import _now_naive
    from app.modules.iam.project_services import create_project
    from app.shared.project_gate import ensure_project_writable

    user, h = await make_user("boss8")
    ctx = ServiceCtx(entry="http", user_id=user.id, db=session, perms={"*"})
    proj = await create_project(session, user, schemas.ProjectIn(name="闸口试验"))
    pid = proj.id

    await ensure_project_writable(ctx, pid)   # 活项目放行（只读浏览可以）
    await ensure_project_writable(ctx, None)  # 不挂项目的服务不归本门管
    await ensure_project_writable(ctx, "00000000-0000-0000-0000-000000000000")  # 查无 → 调用方的门

    row = (await session.get(Project, pid))
    row.archived = True
    await session.commit()
    with pytest.raises(ApiError) as ei:
        await ensure_project_writable(ctx, pid)
    assert ei.value.code == "project_archived" and ei.value.http_status == 403
    assert ei.value.details["archived"] is True

    # 软删的项目同样长不出新资产：403 与 ensure_member 的 forbidden 同码同文案
    row.archived = False
    row.deleted_at = _now_naive()
    await session.commit()
    with pytest.raises(ApiError) as ei:
        await ensure_project_writable(ctx, pid)
    assert ei.value.code == "forbidden" and ei.value.http_status == 403

    # 解除归档（翻列本身不经这道门，见 project_update）→ 门重新放行
    row.deleted_at = None
    await session.commit()
    await ensure_project_writable(ctx, pid)
    r = await client.patch(f"/api/v1/projects/{pid}", json={"archived": False}, headers=h)
    assert r.status_code == 200  # 活项目 PATCH 也照常通（归档门不拦项目自身的更新）
