"""D639 ⑥b：文件被哪些用例引用（file_link 反查 functional_case）。

形状对齐 MS FileRepositoryController.getFileRelevanceCase：给一个文件反查挂它的用例。
MS 按 refId 聚合全部版本再查 FileAssociation；本仓 file_link 挂 blob 上，所以「这个文件」
= 同根全部版本的所有 blob（版本升级换新 blob，旧版本引用不断链）。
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


async def _make_case(client, h, pid: str, name: str) -> str:
    r = await client.post(_BASE + "/functional-cases",
                          json={"project_id": pid, "name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _attach_blob(client, h, pid: str, blob_id: str, target_type: str,
                       target_id: str) -> None:
    """附件链接挂 blob（AttachmentLinkIn 收 blob_ids，不是 file_id）。"""
    r = await client.post(_BASE + "/attachments",
                          json={"project_id": pid, "blob_ids": [blob_id],
                                "target_type": target_type, "target_id": target_id},
                          headers=h)
    assert r.status_code == 201, r.text


async def test_relevance_case_lists_attached_case(client, make_user) -> None:
    """文件挂了用例 → 反查返回该用例（num/name/status 如实带出）。"""
    _, h = await make_user("d639ra", admin=True)
    pid = await _proj(client, h, "D639反查")
    up = await _upload(client, h, pid, "需求说明.txt", b"doc")
    fid = up.json()["id"]
    blob_id = up.json()["blob"]["id"]
    cid = await _make_case(client, h, pid, "登录用例")
    await _attach_blob(client, h, pid, blob_id, "functional_case", cid)

    rel = await client.get(_BASE + f"/files/{fid}/relevance",
                           params={"project_id": pid}, headers=h)
    assert rel.status_code == 200, rel.text
    items = rel.json()["items"]
    assert len(items) == 1
    assert items[0]["case_id"] == cid
    assert items[0]["case_name"] == "登录用例"
    assert items[0]["file_version"] == 1
    assert items[0]["case_num"] is not None


async def test_relevance_case_empty_when_no_attachment(client, make_user) -> None:
    """没挂任何用例的文件 → 反查返回空列表（不是报错，也不是假数据）。"""
    _, h = await make_user("d639rb", admin=True)
    pid = await _proj(client, h, "D639空反查")
    up = await _upload(client, h, pid, "孤儿.txt", b"x")
    fid = up.json()["id"]
    rel = await client.get(_BASE + f"/files/{fid}/relevance",
                           params={"project_id": pid}, headers=h)
    assert rel.status_code == 200, rel.text
    assert rel.json()["items"] == []


async def test_relevance_case_cross_project_404(client, make_user) -> None:
    """跨项目的 file_id 取不到（与不存在同码 404，不越权）。"""
    _, h = await make_user("d639rc", admin=True)
    pid1 = await _proj(client, h, "D639反查一")
    pid2 = await _proj(client, h, "D639反查二")
    up = await _upload(client, h, pid1, "a.txt", b"x")
    fid = up.json()["id"]
    rel = await client.get(_BASE + f"/files/{fid}/relevance",
                           params={"project_id": pid2}, headers=h)
    assert rel.status_code == 404, rel.text


async def test_relevance_case_bug_target_not_listed(client, make_user) -> None:
    """挂的是缺陷不是用例 → 反查用例面不返回它（target_type 隔离）。"""
    _, h = await make_user("d639rd", admin=True)
    pid = await _proj(client, h, "D639缺陷隔离")
    up = await _upload(client, h, pid, "a.txt", b"x")
    fid = up.json()["id"]
    blob_id = up.json()["blob"]["id"]
    bug = await client.post(_BASE + "/defects",
                            json={"project_id": pid, "title": "一个缺陷"}, headers=h)
    assert bug.status_code == 201, bug.text
    bid = bug.json()["id"]
    await _attach_blob(client, h, pid, blob_id, "bug", bid)
    rel = await client.get(_BASE + f"/files/{fid}/relevance",
                           params={"project_id": pid}, headers=h)
    assert rel.status_code == 200, rel.text
    assert rel.json()["items"] == []

