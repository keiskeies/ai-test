"""G25 配额门 / G10 归档门在**资源池**这一腿的接线（api、performance 两域的姊妹文件）。

资源池是配额五格里最后一格没接线的：`QUOTA_KEYS` 有 `resource_pool`、配额页能改能显
用量（`_count_in_workspace` 真数 `resource_pool` 行），但全仓零调用点——那就是计划 D10
说的假门。这条腿只有 create 一个建入口（不像性能域五条），所以重点不在"漏几条路"，
在两件事：门的位置，和**不许过度拦**。

不过度拦这一半同样要钉。资源池**不在** `QUOTA_MODULES` 里（那五档是测试域模块开关，
资源池是执行资源，不是"某类测试资产"），而 `check_quota` 的 module 分支只在显式传
`module` 时才判。传错一个词表外的 module 名不会报错、只会静默放行——所以这里反过来
钉：五档模块全关 + 硬拦截，资源池照样建得出来。同理钉「默认不限」：没设过限额时
无论如何都不该拦，免得将来谁给 resource_pool 编个出厂数字把演示环境锁死。
"""
from __future__ import annotations

_B = "/api/v1"


async def _setup(make_user, client, tag: str, code: str) -> tuple[dict, dict, str, str]:
    """一个测试一套 组织+空间+项目：用量是按空间数的，共用一套会互相污染。"""
    _, admin = await make_user(tag + "root", admin=True)
    _, h = await make_user(tag + "boss")
    r = await client.post(_B + "/system/orgs", headers=admin,
                          json={"name": "资源池配额组织", "code": code})
    assert r.status_code == 201, r.text
    org = r.json()["id"]
    r = await client.post(_B + "/system/workspaces", headers=admin,
                          json={"org_id": org, "name": "资源池配额空间"})
    assert r.status_code == 201, r.text
    ws = r.json()["id"]
    # 项目由普通用户自己建（当场成为 PROJECT_ADMIN）再归档进空间：配额按项目所属空间
    # 定位，且 ensure_project_access 对系统管理员直接放行——两条都测错的话测试会假绿。
    r = await client.post(_B + "/projects", headers=h, json={"name": "资源池配额下的项目"})
    assert r.status_code == 201, r.text
    pid = r.json()["id"]
    r = await client.post(_B + "/system/workspaces/projects/assign", headers=admin,
                          json={"workspace_id": ws, "target_project_id": pid})
    assert r.status_code == 200, r.text
    return admin, h, ws, pid


async def _quota(client, admin, ws_id, body) -> None:
    r = await client.post(_B + "/system/workspaces/quota/update", headers=admin,
                          json={"workspace_id": ws_id, **body})
    assert r.status_code == 200, r.text


async def _mk_pool(client, h, pid, name, **over) -> tuple[int, dict]:
    r = await client.post(_B + "/resource-pools", headers=h,
                          json={"project_id": pid, "name": name, **over})
    return r.status_code, r.json()


async def test_pool_create_blocked_when_over_quota(client, make_user) -> None:
    """主句：限额 0 + 硬拦截 → 409 quota_exceeded；关掉硬拦截立刻恢复。

    先软后硬两头都跑：软模式那半程同时证明「201 是真的走到了落库」，而不是端点坏了
    恰好回个错码——否则后半程的 409 分不清是门给的还是路由本身的问题。
    """
    admin, h, ws, pid = await _setup(make_user, client, "g25q1", "g25qo1")
    await _quota(client, admin, ws, {"limits": {"resource_pool": 0}})
    code, body = await _mk_pool(client, h, pid, "软模式资源池")
    assert code == 201, f"软模式建资源池失败：{code} {body}"

    await _quota(client, admin, ws, {"hard_enforce": True})
    code, body = await _mk_pool(client, h, pid, "硬拦资源池")
    assert code == 409, f"超限必须 409，实际 {code}：{body}"
    assert body["code"] == "quota_exceeded", body
    assert "资源池数" in body["message"], f"文案没说是哪格配额超限：{body['message']}"

    await _quota(client, admin, ws, {"hard_enforce": False})
    code, body = await _mk_pool(client, h, pid, "关掉硬拦截后")
    assert code == 201, f"关掉硬拦截后仍被拦：{code} {body}"


async def test_pool_quota_limit_counts_exactly_one_per_pool(client, make_user) -> None:
    """`adding` 必须是 1：限额 1 时第一个建得出来，第二个建不出来。

    钉两头——写死 0 永远不拦，写死 2 会让第一个就撞墙，两个方向的错都要能红。
    """
    admin, h, ws, pid = await _setup(make_user, client, "g25q2", "g25qo2")
    await _quota(client, admin, ws, {"limits": {"resource_pool": 1}, "hard_enforce": True})
    code, body = await _mk_pool(client, h, pid, "第一个池")
    assert code == 201, f"限额 1 时第一个不该被拦：{code} {body}"
    code, body = await _mk_pool(client, h, pid, "第二个池")
    assert code == 409 and "上限 1" in body["message"], f"{code} {body}"


async def test_pool_gate_runs_before_its_own_name_check(client, make_user) -> None:
    """顺序专钉：配额门抢在「资源池名已存在」之前。

    资源池自己有一道项目内重名 409。限额压满 + 故意用已存在的名字，若门在校验之后，
    用户会先被告知"改个名"，改完再撞 409——白跑一趟还会以为 409 是改名改出来的。
    """
    admin, h, ws, pid = await _setup(make_user, client, "g25q3", "g25qo3")
    await _quota(client, admin, ws, {"limits": {"resource_pool": 1}, "hard_enforce": True})
    code, body = await _mk_pool(client, h, pid, "占住限额")
    assert code == 201, body

    r = await client.post(_B + "/resource-pools", headers=h,
                          json={"project_id": pid, "name": "占住限额"})  # 与已有的同名
    assert r.status_code == 409 and r.json()["code"] == "quota_exceeded", \
        f"门必须在校验前：{r.status_code} {r.json()}"
    assert "已存在" not in r.json()["message"] and "重名" not in r.json()["message"]


async def test_module_switch_does_not_block_pools(client, make_user) -> None:
    """反向钉：资源池不是模块开关的一档，五档全关也拦不着它。

    `check_quota` 的 module 分支只在显式传 `module` 时才判，且词表外的名字静默放行——
    传错一个词表外字符串既不会红也不会长个新开关。这条测试把"资源池没有模块开关"
    钉成契约：调用点必须传 module=None，而不是随手挂一个看着像的模块名。
    顺带钉「默认不限」：`limits` 从没设过 resource_pool 时，任何数量都不该被拦
    （QUOTA_DEFAULT_LIMITS 全 None；编个出厂限额等于把没配过配额的环境锁死）。
    """
    admin, h, ws, pid = await _setup(make_user, client, "g25q4", "g25qo4")
    await _quota(client, admin, ws, {"hard_enforce": True, "enabled_modules": {
        "api": False, "performance": False, "ui": False, "functional": False,
        "defect": False}})
    for i in range(3):
        code, body = await _mk_pool(client, h, pid, f"模块全关也能建-{i}")
        assert code == 201, f"资源池不受模块开关约束，第 {i} 个被拦了：{code} {body}"


async def test_pool_archive_gate(client, make_user) -> None:
    """归档门：归档里建不出来（403），读路径照旧，解除归档后恢复。

    限额不设（默认不限）→ 配额门全程是冷的，所以这里的 403 只可能来自归档门；
    反过来解除归档后 201，才证明资源池那条腿真的过了门（而不是端点本身有问题）。
    """
    admin, h, ws, pid = await _setup(make_user, client, "g25q5", "g25qo5")
    await _quota(client, admin, ws, {"hard_enforce": True})
    code, body = await _mk_pool(client, h, pid, "归档前建")
    assert code == 201, body

    r = await client.patch(f"{_B}/projects/{pid}", headers=h, json={"archived": True})
    assert r.status_code == 200 and r.json()["archived"] is True, r.text

    code, body = await _mk_pool(client, h, pid, "归档里建")
    assert code == 403 and body["code"] == "project_archived", f"{code} {body}"

    r = await client.get(_B + "/resource-pools", params={"project_id": pid}, headers=h)
    assert r.status_code == 200 and len(r.json()["items"]) == 1, "归档 = 只读浏览可以"

    r = await client.patch(f"{_B}/projects/{pid}", headers=h, json={"archived": False})
    assert r.status_code == 200
    code, body = await _mk_pool(client, h, pid, "解除归档后建")
    assert code == 201, f"解除归档后要放行，否则这条腿从没接通过：{code} {body}"
