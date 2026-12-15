"""D681 刀：文件库批量操作（移动 / 回收 / 彻底删除 / 目录回收）。

四个口都钉同一组契约，逐个服务对号：

1. **全有或全无**：批次里任一条不合格 → 整批一条都不动。用「失败后重新读每一行」钉死，
   不靠返回值（MS 的 deleteBatch 就是个没有事务的 forEach，第 k 条炸了前 k-1 条已没了）。
2. **跨项目的 id 必须 404 并把 id 带进 details**：这是数据越权，最严重的一类。
   WHERE 里 project_id 与 id IN 是同一个条件，所以跨项目与不存在同码。
3. **重复 id 422、空列表 422、缺 folder_id 轴 422**：不静默去重、不静默空转、不猜落点。
4. **移动落点重名 409**（含批内互撞：两个同名文件一起搬进同一目录，单条口永远造不出这个形状）。
5. **彻底删除**：`effect="destructive"`、只删回收站里的、确认名逐位比对，
   且同批共享同一份内容的两条一起删时盘上字节要真的回收（一次 flush 后再算引用计数）。
6. **目录批量回收**沿用单条的「空目录才能回收」，所以父与子一起勾必然 409（口径而非缺陷）。
7. **权限位复用各单条动作**：`file:file:update` / `file:file:delete` / `file:folder:delete`。

**为什么本文件几乎全走 HTTP 读、不用 `conn` 裸 SELECT**：本仓 conftest 把 app 的
AsyncSession 直接绑在 `conn` 那条连接上（`tests/conftest.py:232` + `:239-252`），
所以用例中途插一句 `conn.execute(SELECT)` 会在那条连接上 autobegin 一个事务，
之后的 `session.commit()` 退化成 savepoint、而 ApiError 路径的 `db.rollback()`
会把先前**已经 200 的行**一起卷掉。实测症状：两条正常上传的文件在一条 409 之后凭空消失
（`GET /files/{id}` 404、按目录列也是空），看起来完全像「409 把数据删了」这个最吓人的
产品 bug。写在这里是为了让下一个人在同一个坑上少花半小时：**要中途看状态就走 API**，
`conn` 只在用例最后一步用来查 API 看不见的东西（blob 行是否回收）。

MS 侧的批量动作清单（决定了上面为什么只有这四个）写在 schemas.py 的批量段注释里。
"""
from __future__ import annotations

from sqlalchemy import text

from app.core.config import get_settings

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _member(client, hb, pid: str, uid: str, role: str = "MEMBER") -> None:
    r = await client.put(_BASE + f"/projects/{pid}/members/{uid}", json={"role_code": role}, headers=hb)
    assert r.status_code == 200, r.text


async def _folder(client, h, pid: str, name: str, parent: str | None = None) -> dict:
    body = {"project_id": pid, "name": name}
    if parent:
        body["parent_id"] = parent
    r = await client.post(_BASE + "/file-folders", json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _upload(client, h, pid: str, name: str, content: bytes = b"x",
                  folder: str | None = None) -> dict:
    data = {"project_id": pid, "name": name}
    if folder:
        data["folder_id"] = folder
    r = await client.post(_BASE + "/files/upload", data=data,
                          files={"file": (name, content, "text/plain")}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def _file(client, h, pid: str, fid: str) -> dict | None:
    """条目详情；已被回收/删除 → None（详情口对回收站是 404，与单条语义一致）。"""
    r = await client.get(_BASE + f"/files/{fid}", params={"project_id": pid}, headers=h)
    assert r.status_code in (200, 404), r.text
    return r.json() if r.status_code == 200 else None


async def _folder_of(client, h, pid: str, fid: str) -> str | None:
    """落点：未分类给 ""（不是 None——None 留给「看不见」，两者必须分得开）。"""
    f = await _file(client, h, pid, fid)
    assert f is not None, f"file {fid} 不该消失"
    return f["folder_id"] or ""


async def _names_in(client, h, pid: str, folder: str | None) -> list[str]:
    params = {"project_id": pid}
    if folder:
        params["folder_id"] = folder
    else:
        params["unfiled_only"] = True
    r = await client.get(_BASE + "/files", params=params, headers=h)
    assert r.status_code == 200, r.text
    return sorted(x["name"] for x in r.json()["items"])


async def _recycled_names(client, h, pid: str) -> list[str]:
    r = await client.get(_BASE + "/files", params={"project_id": pid, "recycled": True}, headers=h)
    assert r.status_code == 200, r.text
    return sorted(x["name"] for x in r.json()["items"])


async def _folder_status(client, h, pid: str) -> dict[str, str]:
    """目录名 → normal/recycled（回收站里的目录在 recycled 分支，不混进 tree）。"""
    r = await client.get(_BASE + "/file-folders/tree",
                         params={"project_id": pid, "include_recycled": True}, headers=h)
    assert r.status_code == 200, r.text

    out: dict[str, str] = {}

    def walk(nodes: list[dict], state: str) -> None:
        for n in nodes:
            out[n["name"]] = state
            walk(n.get("children") or [], state)

    walk(r.json()["tree"], "normal")
    walk(r.json()["recycled"], "recycled")
    return out


# ══════════ 批量移动 ══════════
async def test_batch_move_happy_unfiled_and_missing_axis(client, make_user) -> None:
    _, h = await make_user("d681a", admin=True)
    pid = await _proj(client, h, "D681移动")
    dst = await _folder(client, h, pid, "目标目录")
    a = await _upload(client, h, pid, "a.txt")
    b = await _upload(client, h, pid, "b.txt")

    r = await client.post(_BASE + "/files/batch-move", headers=h, json={
        "project_id": pid, "file_ids": [a["id"], b["id"]], "folder_id": dst["id"]})
    assert r.status_code == 200, r.text
    assert r.json() == {"ok": True, "affected": 2}
    assert await _folder_of(client, h, pid, a["id"]) == dst["id"]
    assert await _folder_of(client, h, pid, b["id"]) == dst["id"]
    assert await _names_in(client, h, pid, dst["id"]) == ["a.txt", "b.txt"]

    # 移到未分类：显式传 null 是表达「搬到未分类」的唯一写法
    back = await client.post(_BASE + "/files/batch-move", headers=h, json={
        "project_id": pid, "file_ids": [a["id"]], "folder_id": None})
    assert back.status_code == 200, back.text
    assert await _folder_of(client, h, pid, a["id"]) == ""

    # 整根轴都不传 = 入参错，422 而不是「一次什么都没搬的 200」。
    # 这条钉必填形状本身：这里若放过，实现层就得靠默认值猜「没出现」是未分类还是不动，
    # 而默认 None 配一句赋值 = 整批文件静默搬到未分类（本仓最讨厌的静默改动）。
    missing_axis = await client.post(_BASE + "/files/batch-move", headers=h, json={
        "project_id": pid, "file_ids": [b["id"]]})
    assert missing_axis.status_code == 422, missing_axis.text
    assert missing_axis.json()["code"] == "validation_failed", missing_axis.text
    assert await _folder_of(client, h, pid, b["id"]) == dst["id"], "422 那次不许已经搬走"


async def test_batch_move_is_all_or_nothing(client, make_user) -> None:
    """一个跨项目的 id 让整批不动，且 details 把它点名带回来。"""
    _, hb = await make_user("d681b", admin=True)
    pid_a = await _proj(client, hb, "D681甲")
    pid_b = await _proj(client, hb, "D681乙")
    own = await _upload(client, hb, pid_a, "自己的.txt")
    other = await _upload(client, hb, pid_b, "别人的.txt")

    r = await client.post(_BASE + "/files/batch-move", headers=hb, json={
        "project_id": pid_a, "file_ids": [own["id"], other["id"]], "folder_id": None})
    assert r.status_code == 404, r.text
    assert r.json()["code"] == "not_found"
    assert r.json()["details"]["file_ids"] == [other["id"]]
    # 整批没动：连那个合法 id 也还在原处（未分类）
    assert await _folder_of(client, hb, pid_a, own["id"]) == ""

    # 已在回收站的文件同样算「取不到」：正常态与回收态不许混在一批里移动
    await client.post(_BASE + f"/files/{own['id']}/delete",
                      json={"project_id": pid_a, "file_id": own["id"]}, headers=hb)
    keep = await _upload(client, hb, pid_a, "还在的.txt")
    r2 = await client.post(_BASE + "/files/batch-move", headers=hb, json={
        "project_id": pid_a, "file_ids": [keep["id"], own["id"]], "folder_id": None})
    assert r2.status_code == 404, r2.text
    assert r2.json()["details"]["file_ids"] == [own["id"]]
    assert await _folder_of(client, hb, pid_a, keep["id"]) == ""


async def test_batch_move_empty_and_duplicate_ids_are_422(client, make_user) -> None:
    _, h = await make_user("d681c", admin=True)
    pid = await _proj(client, h, "D681入参")
    a = await _upload(client, h, pid, "a.txt")

    empty = await client.post(_BASE + "/files/batch-move", headers=h, json={
        "project_id": pid, "file_ids": [], "folder_id": None})
    assert empty.status_code == 422, empty.text
    assert empty.json()["code"] == "validation_failed"

    dup = await client.post(_BASE + "/files/batch-move", headers=h, json={
        "project_id": pid, "file_ids": [a["id"], a["id"]], "folder_id": None})
    assert dup.status_code == 422, dup.text
    assert dup.json()["details"]["duplicated"] == [a["id"]]
    # 422 之后文件仍在原处、仍可见
    assert await _file(client, h, pid, a["id"]) is not None


async def test_batch_move_target_folder_states(client, make_user) -> None:
    _, h = await make_user("d681d", admin=True)
    _, hb2 = await make_user("d681d2", admin=True)
    pid = await _proj(client, h, "D681落点")
    other_pid = await _proj(client, hb2, "D681落点别家")
    other_folder = await _folder(client, hb2, other_pid, "别家目录")
    a = await _upload(client, h, pid, "a.txt")

    missing = await client.post(_BASE + "/files/batch-move", headers=h, json={
        "project_id": pid, "file_ids": [a["id"]], "folder_id": "no-such-folder"})
    assert missing.status_code == 404, missing.text
    assert missing.json()["details"]["folder_id"] == "no-such-folder"

    # 别家的目录：同样 404。放过它 = 「批量移动」成了往别人项目塞文件的后门
    cross = await client.post(_BASE + "/files/batch-move", headers=h, json={
        "project_id": pid, "file_ids": [a["id"]], "folder_id": other_folder["id"]})
    assert cross.status_code == 404, cross.text
    assert await _folder_of(client, h, pid, a["id"]) == ""

    # 回收站里的目录不能当落点（与单条 `_folder` 同口径）
    gone_folder = await _folder(client, h, pid, "要回收的")
    await client.post(_BASE + f"/file-folders/{gone_folder['id']}/delete",
                      json={"project_id": pid, "folder_id": gone_folder["id"]}, headers=h)
    rec = await client.post(_BASE + "/files/batch-move", headers=h, json={
        "project_id": pid, "file_ids": [a["id"]], "folder_id": gone_folder["id"]})
    assert rec.status_code == 404, rec.text
    assert await _folder_of(client, h, pid, a["id"]) == ""


async def test_batch_move_name_clash_409_including_within_batch(client, make_user) -> None:
    """落点重名 409，含**批内互撞**——单条口永远造不出这个形状，批量能。"""
    _, h = await make_user("d681e", admin=True)
    pid = await _proj(client, h, "D681重名")
    dst = await _folder(client, h, pid, "目标")
    taken = await _upload(client, h, pid, "撞名.txt", folder=dst["id"])
    mover = await _upload(client, h, pid, "撞名.txt")  # 未分类里同名，合法（不同目录）

    clash = await client.post(_BASE + "/files/batch-move", headers=h, json={
        "project_id": pid, "file_ids": [mover["id"]], "folder_id": dst["id"]})
    assert clash.status_code == 409, clash.text
    assert clash.json()["code"] == "conflict"
    assert clash.json()["details"]["names"] == ["撞名.txt"]
    assert await _folder_of(client, h, pid, mover["id"]) == "", "409 之后不许已经搬过去"
    # 目录里原本那一行也没被顶掉（批量口不许有「后来者赢」这种行为）
    assert await _folder_of(client, h, pid, taken["id"]) == dst["id"]

    # 批内互撞：两个**同名**文件（各自在别的目录里合法存在）一起搬进同一个空目录。
    # 单条查库谁都合法（`_name_taken` 排除自己），合起来才违规。
    dst2 = await _folder(client, h, pid, "空目标")
    src1 = await _folder(client, h, pid, "源一")
    src2 = await _folder(client, h, pid, "源二")
    twin1 = await _upload(client, h, pid, "同一次搬.txt", folder=src1["id"])
    twin2 = await _upload(client, h, pid, "同一次搬.txt", folder=src2["id"])
    both = await client.post(_BASE + "/files/batch-move", headers=h, json={
        "project_id": pid, "file_ids": [twin1["id"], twin2["id"]], "folder_id": dst2["id"]})
    assert both.status_code == 409, both.text
    assert both.json()["details"]["names"] == ["同一次搬.txt"]
    # 一个都没搬：两条还各自在原目录
    assert await _folder_of(client, h, pid, twin1["id"]) == src1["id"]
    assert await _folder_of(client, h, pid, twin2["id"]) == src2["id"]
    assert await _names_in(client, h, pid, dst2["id"]) == []


# ══════════ 批量回收 ══════════
async def test_batch_delete_recycles_all_and_rejects_poisoned_batch(client, make_user) -> None:
    _, h = await make_user("d681f", admin=True)
    _, hb2 = await make_user("d681f2", admin=True)
    pid = await _proj(client, h, "D681回收")
    other = await _proj(client, hb2, "D681回收别家")
    a = await _upload(client, h, pid, "a.txt")
    b = await _upload(client, h, pid, "b.txt")
    foreign = await _upload(client, hb2, other, "外面来的.txt")

    poisoned = await client.post(_BASE + "/files/batch-delete", headers=h, json={
        "project_id": pid, "file_ids": [a["id"], foreign["id"]]})
    assert poisoned.status_code == 404, poisoned.text
    assert poisoned.json()["details"]["file_ids"] == [foreign["id"]]
    # 跨项目那条不该连累本批：a 还在正常列表里
    assert "a.txt" in await _names_in(client, h, pid, None)
    assert await _recycled_names(client, h, pid) == []

    ok = await client.post(_BASE + "/files/batch-delete", headers=h, json={
        "project_id": pid, "file_ids": [a["id"], b["id"]]})
    assert ok.status_code == 200, ok.text
    assert ok.json()["affected"] == 2
    assert await _recycled_names(client, h, pid) == ["a.txt", "b.txt"]
    assert await _names_in(client, h, pid, None) == []
    # 回收是可逆的：详情口看不见它们（404），但条目仍在回收站里
    assert await _file(client, h, pid, a["id"]) is None

    # 已回收的再回收一次 = 404（它对这批而言与不存在等价），不许算成一次成功
    again = await client.post(_BASE + "/files/batch-delete", headers=h, json={
        "project_id": pid, "file_ids": [a["id"]]})
    assert again.status_code == 404, again.text


# ══════════ 批量彻底删除 ══════════
async def test_batch_purge_deletes_rows_and_shared_blob(client, conn, make_user,
                                                        monkeypatch, tmp_path) -> None:
    monkeypatch.setattr(get_settings(), "files_dir", str(tmp_path / "files"))
    _, h = await make_user("d681g", admin=True)
    pid = await _proj(client, h, "D681彻删")
    # 同字节不同名 → 同一个 blob（内容寻址去重，test_d195 钉过这条）
    a = await _upload(client, h, pid, "一份.txt", b"same bytes")
    b = await _upload(client, h, pid, "二份.txt", b"same bytes")
    assert a["blob"]["id"] == b["blob"]["id"]
    blob_id = a["blob"]["id"]
    for f in (a, b):
        await client.post(_BASE + f"/files/{f['id']}/delete",
                          json={"project_id": pid, "file_id": f["id"]}, headers=h)
    assert await _recycled_names(client, h, pid) == ["一份.txt", "二份.txt"]
    # 引用还在：内容此刻必须能取到
    assert (await client.get(_BASE + f"/files/{blob_id}/content",
                             params={"project_id": pid}, headers=h)).status_code == 200

    r = await client.post(_BASE + "/files/batch-purge", headers=h, json={
        "project_id": pid, "file_ids": [a["id"], b["id"]],
        "confirm_names": ["一份.txt", "二份.txt"]})
    assert r.status_code == 200, r.text
    assert r.json()["affected"] == 2
    assert await _recycled_names(client, h, pid) == []
    gone = await client.get(_BASE + f"/files/{blob_id}/content",
                            params={"project_id": pid}, headers=h)
    assert gone.status_code == 404, gone.text
    # 这一步才碰 conn：引用计数要到 0 才删字节，而两条同 blob 的条目一起删完才是 0
    # （逐条 flush 会让第一条删完时计数剩 1，字节留在盘上变孤儿）。
    left = int((await conn.execute(text("SELECT COUNT(*) FROM file_blob WHERE id=:i"),
                                   {"i": blob_id})).scalar_one())
    assert left == 0, "两条同 blob 的条目一起彻删后，blob 行必须一起回收"


async def test_batch_purge_refuses_mixed_batch_entirely(client, make_user) -> None:
    _, h = await make_user("d681h", admin=True)
    _, hb2 = await make_user("d681h2", admin=True)
    pid = await _proj(client, h, "D681彻删拒绝")
    other = await _proj(client, hb2, "D681彻删别家")
    recycled = await _upload(client, h, pid, "已回收.txt")
    keep = await _upload(client, h, pid, "另一个已回收.txt")
    normal = await _upload(client, h, pid, "还在用.txt")
    foreign = await _upload(client, hb2, other, "外面来的.txt")
    for f in (recycled, keep):
        await client.post(_BASE + f"/files/{f['id']}/delete",
                          json={"project_id": pid, "file_id": f["id"]}, headers=h)

    # 跨项目 → 404，一个都不删
    cross = await client.post(_BASE + "/files/batch-purge", headers=h, json={
        "project_id": pid, "file_ids": [recycled["id"], foreign["id"]],
        "confirm_names": ["已回收.txt", "外面来的.txt"]})
    assert cross.status_code == 404, cross.text
    assert cross.json()["details"]["file_ids"] == [foreign["id"]]

    # 正常态混在批里 → 409 not_recycled，且那条已回收的也还活着
    mixed = await client.post(_BASE + "/files/batch-purge", headers=h, json={
        "project_id": pid, "file_ids": [recycled["id"], normal["id"]],
        "confirm_names": ["已回收.txt", "还在用.txt"]})
    assert mixed.status_code == 409, mixed.text
    assert mixed.json()["code"] == "not_recycled"
    assert mixed.json()["details"]["file_ids"] == [normal["id"]]
    assert await _recycled_names(client, h, pid) == ["另一个已回收.txt", "已回收.txt"]
    assert await _names_in(client, h, pid, None) == ["还在用.txt"]

    # 确认名逐位比对：第二位的名字对不上，点名是哪一位
    wrong = await client.post(_BASE + "/files/batch-purge", headers=h, json={
        "project_id": pid, "file_ids": [recycled["id"], keep["id"]],
        "confirm_names": ["已回收.txt", "我瞎敲的"]})
    assert wrong.status_code == 409, wrong.text
    assert wrong.json()["code"] == "name_mismatch"
    assert wrong.json()["details"]["file_ids"] == [keep["id"]]
    assert await _recycled_names(client, h, pid) == ["另一个已回收.txt", "已回收.txt"]

    # 两个数组长度不一致 = 配对关系不成立，422 而不是「多出来的当没有」
    short = await client.post(_BASE + "/files/batch-purge", headers=h, json={
        "project_id": pid, "file_ids": [recycled["id"], keep["id"]],
        "confirm_names": ["已回收.txt"]})
    assert short.status_code == 422, short.text
    assert short.json()["details"] == {"file_ids": 2, "confirm_names": 1}

    # 全对上才真删
    ok = await client.post(_BASE + "/files/batch-purge", headers=h, json={
        "project_id": pid, "file_ids": [recycled["id"], keep["id"]],
        "confirm_names": ["已回收.txt", "另一个已回收.txt"]})
    assert ok.status_code == 200, ok.text
    assert ok.json()["affected"] == 2
    assert await _recycled_names(client, h, pid) == []
    assert await _names_in(client, h, pid, None) == ["还在用.txt"]  # 只有它活着


# ══════════ 目录批量回收 ══════════
async def test_folder_batch_delete_empty_ok_and_parent_with_child_409(client, make_user) -> None:
    _, h = await make_user("d681i", admin=True)
    pid = await _proj(client, h, "D681目录批删")
    p1 = await _folder(client, h, pid, "空的甲")
    p2 = await _folder(client, h, pid, "空的乙")
    parent = await _folder(client, h, pid, "有孩子的")
    child = await _folder(client, h, pid, "孩子", parent=parent["id"])

    ok = await client.post(_BASE + "/file-folders/batch-delete", headers=h, json={
        "project_id": pid, "folder_ids": [p1["id"], p2["id"]]})
    assert ok.status_code == 200, ok.text
    assert ok.json()["affected"] == 2
    st = await _folder_status(client, h, pid)
    assert st["空的甲"] == "recycled" and st["空的乙"] == "recycled"
    assert st["有孩子的"] == "normal"

    # 父与子一起勾：父还有 1 个正常子目录 → 整批 409，一个都不回收（口径，不是缺陷）
    both = await client.post(_BASE + "/file-folders/batch-delete", headers=h, json={
        "project_id": pid, "folder_ids": [parent["id"], child["id"]]})
    assert both.status_code == 409, both.text
    assert both.json()["code"] == "folder_not_empty"
    blocked = both.json()["details"]["folders"]
    assert [x["name"] for x in blocked] == ["有孩子的"]
    assert blocked[0]["children"] == 1 and blocked[0]["files"] == 0
    again = await _folder_status(client, h, pid)
    assert again["有孩子的"] == "normal" and again["孩子"] == "normal"

    # 目录里有正常文件同样拦住；先把文件回收掉，目录才空得出来
    fdir = await _folder(client, h, pid, "有文件的")
    f = await _upload(client, h, pid, "里面的.txt", folder=fdir["id"])
    busy = await client.post(_BASE + "/file-folders/batch-delete", headers=h, json={
        "project_id": pid, "folder_ids": [fdir["id"]]})
    assert busy.status_code == 409, busy.text
    assert busy.json()["details"]["folders"][0]["files"] == 1
    assert (await _folder_status(client, h, pid))["有文件的"] == "normal"

    await client.post(_BASE + "/files/batch-delete", headers=h,
                      json={"project_id": pid, "file_ids": [f["id"]]})
    free = await client.post(_BASE + "/file-folders/batch-delete", headers=h, json={
        "project_id": pid, "folder_ids": [fdir["id"]]})
    assert free.status_code == 200, free.text
    assert (await _folder_status(client, h, pid))["有文件的"] == "recycled"


async def test_folder_batch_delete_cross_project_and_bad_input(client, make_user) -> None:
    _, hb = await make_user("d681j", admin=True)
    pid_a = await _proj(client, hb, "D681目录甲")
    pid_b = await _proj(client, hb, "D681目录乙")
    own = await _folder(client, hb, pid_a, "自己的目录")
    foreign = await _folder(client, hb, pid_b, "别家的目录")

    cross = await client.post(_BASE + "/file-folders/batch-delete", headers=hb, json={
        "project_id": pid_a, "folder_ids": [own["id"], foreign["id"]]})
    assert cross.status_code == 404, cross.text
    assert cross.json()["details"]["folder_ids"] == [foreign["id"]]
    assert (await _folder_status(client, hb, pid_a))["自己的目录"] == "normal"

    dup = await client.post(_BASE + "/file-folders/batch-delete", headers=hb, json={
        "project_id": pid_a, "folder_ids": [own["id"], own["id"]]})
    assert dup.status_code == 422, dup.text
    empty = await client.post(_BASE + "/file-folders/batch-delete", headers=hb, json={
        "project_id": pid_a, "folder_ids": []})
    assert empty.status_code == 422, empty.text
    assert (await _folder_status(client, hb, pid_a))["自己的目录"] == "normal"


# ══════════ 权限位复用各单条动作 ══════════
async def test_readonly_member_denied_with_each_single_action_perm(client, make_user) -> None:
    """四个口的权限位与对应单条动作一字不差（批量不是升权的地方）。"""
    boss, hb = await make_user("d681k", admin=True)
    ro, hr = await make_user("d681k2")
    pid = await _proj(client, hb, "D681权限")
    await _member(client, hb, pid, ro.id, "READONLY")
    f = await _upload(client, hb, pid, "a.txt")
    d = await _folder(client, hb, pid, "空目录")

    cases = [
        ("/files/batch-move", {"project_id": pid, "file_ids": [f["id"]],
                               "folder_id": None}, "file:file:update"),
        ("/files/batch-delete", {"project_id": pid, "file_ids": [f["id"]]}, "file:file:delete"),
        ("/files/batch-purge", {"project_id": pid, "file_ids": [f["id"]],
                                "confirm_names": ["a.txt"]}, "file:file:delete"),
        ("/file-folders/batch-delete", {"project_id": pid, "folder_ids": [d["id"]]},
         "file:folder:delete"),
    ]
    for path, body, perm in cases:
        r = await client.post(_BASE + path, json=body, headers=hr)
        assert r.status_code == 403, (path, r.text)
        assert r.json()["code"] == "insufficient_permission", (path, r.text)
        assert r.json()["details"]["perm"] == perm, (path, r.text)
    # 四次 403 一根毫毛没动
    assert await _folder_of(client, hb, pid, f["id"]) == ""
    assert (await _folder_status(client, hb, pid))["空目录"] == "normal"
