"""D639 ⑥a：文件版本历史（同根多版本 + 上传新版本 + 反查引用）。

形状对齐 MS FileRepositoryController：版本列表 = 同根（root_id）全部版本倒序；
新版本 = 同根插新条目（version+1）、旧条目 is_latest=False；同名不拦（同根本来同名）。
"""
from __future__ import annotations

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _upload(client, h, pid: str, name: str, content: bytes):
    return await client.post(_BASE + "/files/upload",
                             data={"project_id": pid, "name": name},
                             files={"file": (name, content, "text/plain")}, headers=h)


async def _upload_version(client, h, pid: str, file_id: str, content: bytes, filename: str):
    return await client.post(_BASE + "/files/upload",
                             data={"project_id": pid, "file_id": file_id},
                             files={"file": (filename, content, "text/plain")}, headers=h)


async def test_version_upload_and_list(client, make_user) -> None:
    """上传新版本：version+1、旧条目 is_latest=False、版本列表倒序含两版。"""
    _, h = await make_user("d639va", admin=True)
    pid = await _proj(client, h, "D639版本")
    up = await _upload(client, h, pid, "接口文档.txt", b"v1 content")
    assert up.status_code == 200, up.text
    fid = up.json()["id"]
    assert up.json()["version"] == 1
    assert up.json()["is_latest"] is True

    up2 = await _upload_version(client, h, pid, fid, b"v2 content longer", "接口文档.txt")
    assert up2.status_code == 200, up2.text
    assert up2.json()["version"] == 2
    assert up2.json()["is_latest"] is True
    assert up2.json()["id"] != fid

    # 旧条目摘掉 is_latest
    old = await client.get(_BASE + f"/files/{fid}",
                          params={"project_id": pid}, headers=h)
    assert old.status_code == 200, old.text
    assert old.json()["is_latest"] is False
    assert old.json()["version"] == 1

    # 版本列表：两版、倒序（version desc）
    vs = await client.get(_BASE + f"/files/{fid}/versions",
                          params={"project_id": pid}, headers=h)
    assert vs.status_code == 200, vs.text
    items = vs.json()["items"]
    assert len(items) == 2
    assert [i["version"] for i in items] == [2, 1]
    assert items[0]["is_latest"] is True
    assert items[1]["is_latest"] is False
    assert items[0]["size"] == len(b"v2 content longer")
    assert items[1]["size"] == len(b"v1 content")


async def test_version_list_same_name_not_blocked(client, make_user) -> None:
    """新版本同名不拦（同根本来同名）；普通上传同名仍 409（既有契约不变）。"""
    _, h = await make_user("d639vb", admin=True)
    pid = await _proj(client, h, "D639同名")
    up = await _upload(client, h, pid, "报告.txt", b"first")
    fid = up.json()["id"]
    # 普通上传同名 → 409（重名是用户错误，不静默变版本）
    dup = await _upload(client, h, pid, "报告.txt", b"second")
    assert dup.status_code == 409, dup.text
    # 显式新版本同名 → 200，version=2
    up2 = await _upload_version(client, h, pid, fid, b"second", "报告.txt")
    assert up2.status_code == 200, up2.text
    assert up2.json()["version"] == 2


async def test_version_cross_project_404(client, make_user) -> None:
    """跨项目的 file_id 取不到（与不存在同码 404，不越权）。"""
    _, h = await make_user("d639vd", admin=True)
    pid1 = await _proj(client, h, "D639项目一")
    pid2 = await _proj(client, h, "D639项目二")
    up = await _upload(client, h, pid1, "a.txt", b"x")
    fid = up.json()["id"]
    vs = await client.get(_BASE + f"/files/{fid}/versions",
                          params={"project_id": pid2}, headers=h)
    assert vs.status_code == 404, vs.text

