"""D327 判据刀（审计 A8）：缺陷 Excel 模板下载 / 导入 / xlsx 导出的 HTTP 面。

纯函数层的判据在 test_d327_defect_exchange.py；这里只钉「接起来之后」才成立的事：

1. **模板列头随模板走**：自定义字段出现在列头里、必填带 `*`，说明页里的状态词表是
   **本项目生效的那份**（定制过状态图的项目不能拿到默认五态的模板）。
2. **导入落库的是一条真缺陷**：状态留空 → 落生效图的起始态（自定义图 ⇒ 自定义起始 key）；
   处理人按姓名解析成 user_id；编号连续取号；自定义字段值读得回来。
3. **全有或全无**：任一行错 → 整批 422 带行号，**一行都不落库**（这是导入最容易偷偷部分成功的
   地方：半途 commit 会留下「导入了 3 条，报了错」的现场）。
4. **导出→改→导入回环**：xlsx 导出用模板列头，导回来不新增行也不丢词表。
5. **权限位**：READONLY 能拿模板/导出，导入 403 且 details.perm 指名。
6. **坏文件**：非 xlsx 字节 → 422 `import_invalid`，不是 500。
"""

from __future__ import annotations

from io import BytesIO

import openpyxl

_BASE = "/api/v1"
_XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _field(client, h, pid: str, name: str, key: str, ftype: str = "input",
                 options: list[dict] | None = None) -> dict:
    r = await client.post(_BASE + "/custom-fields", json={
        "project_id": pid, "scene": "bug", "name": name, "field_key": key,
        "type": ftype, "options": options or []}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _template(client, h, pid: str, fields: list[dict]) -> dict:
    r = await client.post(_BASE + "/templates", json={
        "project_id": pid, "scene": "bug", "name": "导入模板", "fields": fields}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _seed(client, h, pid: str) -> dict:
    """一个必填下拉 + 一个多选，挂进 bug 场景模板。"""
    f1 = await _field(client, h, pid, "复现概率", "prob", "select",
                      [{"label": "高", "value": "high"}, {"label": "低", "value": "low"}])
    f2 = await _field(client, h, pid, "影响面", "impact", "multiple_select",
                      [{"label": "线上", "value": "online"}, {"label": "回归", "value": "regress"}])
    tpl = await _template(client, h, pid, [
        {"field_id": f1["id"], "required": True, "sort": 1},
        {"field_id": f2["id"], "required": False, "sort": 2}])
    return {"tpl": tpl, "f1": f1, "f2": f2}


def _workbook(headers: list[str], rows: list[list]) -> bytes:
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "缺陷"
    ws.append(headers)
    for r in rows:
        ws.append(r)
    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _load(data: bytes) -> openpyxl.Workbook:
    return openpyxl.load_workbook(BytesIO(data), data_only=True)


async def _template_headers(client, h, pid: str, tpl_id: str) -> list[str]:
    r = await client.get(_BASE + "/defects/import-template",
                         params={"project_id": pid, "template_id": tpl_id}, headers=h)
    assert r.status_code == 200, r.text
    assert r.headers["content-type"].startswith(_XLSX)
    return [str(c.value) for c in _load(r.content)["缺陷"][1]]


async def _import(client, h, pid: str, tpl_id: str, data: bytes):
    return await client.post(_BASE + "/defects/import",
                             data={"project_id": pid, "template_id": tpl_id},
                             files={"file": ("defects.xlsx", data, _XLSX)}, headers=h)


async def _list(client, h, pid: str, keyword: str = "") -> list[dict]:
    r = await client.get(_BASE + "/defects", params={"project_id": pid, "current": 1, "size": 200,
                                                     "keyword": keyword}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()["items"]


async def _custom_flow(client, h, pid: str) -> str:
    """把状态图换成三态自定义图，返回起始 key——证明「模板/导入用的是生效图」。"""
    r = await client.post(_BASE + "/defect-statuses", json={
        "project_id": pid,
        "statuses": [{"key": "triaged", "name": "已分诊", "is_start": True, "is_end": False},
                     {"key": "fixing", "name": "修复中", "is_start": False, "is_end": False},
                     {"key": "verified", "name": "已验证", "is_start": False, "is_end": True}],
        "transitions": [{"from_key": "triaged", "to_key": "fixing"},
                        {"from_key": "fixing", "to_key": "verified"}]}, headers=h)
    assert r.status_code == 200, r.text
    return "triaged"


async def test_template_headers_follow_project_template_and_flow(client, make_user) -> None:
    _, h = await make_user("d327a", admin=True)
    pid = await _proj(client, h, "d327tpl")
    seed = await _seed(client, h, pid)
    assert await _template_headers(client, h, pid, seed["tpl"]["id"]) == [
        "编号", "标题*", "描述", "优先级", "严重程度", "状态", "处理人", "标签",
        "复现概率*", "影响面"]

    # 定制状态图之后，说明页的状态词表必须是新图那份
    await _custom_flow(client, h, pid)
    r = await client.get(_BASE + "/defects/import-template",
                         params={"project_id": pid, "template_id": seed["tpl"]["id"]}, headers=h)
    help_rows = [[c.value for c in row] for row in _load(r.content)["填写说明"].iter_rows()]
    status_row = next(r_ for r_ in help_rows if r_[0] == "状态")
    assert "已分诊" in str(status_row[3]) and "修复中" in str(status_row[3]), status_row
    assert "新建" not in str(status_row[3]), "说明页还在写默认五态 = 定制过的项目拿错模板"


async def test_import_creates_real_defects(client, make_user) -> None:
    boss, h = await make_user("d327b", admin=True)
    pid = await _proj(client, h, "d327imp")
    seed = await _seed(client, h, pid)
    start = await _custom_flow(client, h, pid)
    headers = await _template_headers(client, h, pid, seed["tpl"]["id"])
    data = _workbook(headers, [
        ["", "登录 500", "步骤", "P0", "致命", "修复中", boss.name, "线上, 紧急", "高", "线上, 回归"],
        ["", "只有标题的一行", "", "", "", "", "", "", "低", ""],
    ])
    r = await _import(client, h, pid, seed["tpl"]["id"], data)
    assert r.status_code == 200, r.text
    assert r.json() == {"created": 2, "rows": 2}

    a = (await _list(client, h, pid, "登录 500"))[0]
    b = (await _list(client, h, pid, "只有标题的一行"))[0]
    assert a["status"] == "fixing", a["status"]
    assert a["severity"] == "critical" and a["priority"] == "P0"
    assert a["handle_user_id"] == boss.id, "处理人姓名要解析成 user_id"
    assert a["tags"] == ["线上", "紧急"]
    assert a["custom_fields"] == {seed["f1"]["id"]: "high", seed["f2"]["id"]: ["online", "regress"]}, \
        a["custom_fields"]
    # 第二行：词表列全空 = 不编默认值 + 落生效图起始态
    assert b["status"] == start, "状态留空必须落「本项目生效图」的起始态，不是写死 new"
    assert b["severity"] is None and b["priority"] == "P2" and b["handle_user_id"] is None
    assert b["num"] == a["num"] + 1, "同批导入编号连续"


async def test_import_is_all_or_nothing(client, make_user) -> None:
    _, h = await make_user("d327c", admin=True)
    pid = await _proj(client, h, "d327aon")
    seed = await _seed(client, h, pid)
    headers = await _template_headers(client, h, pid, seed["tpl"]["id"])
    # 第 3 行缺必填自定义字段「复现概率」；前两行本身是好的
    data = _workbook(headers, [
        ["", "好行1", "", "", "", "", "", "", "高", ""],
        ["", "好行2", "", "", "", "", "", "", "低", ""],
        ["", "坏行", "", "", "", "", "", "", "", ""],
    ])
    r = await _import(client, h, pid, seed["tpl"]["id"], data)
    assert r.status_code == 422, r.text
    body = r.json()
    assert body["code"] == "import_invalid", body
    assert [e["row"] for e in body["details"]["errors"]] == [4], body
    assert await _list(client, h, pid) == [], "全有或全无：好的两行也不能落库"


async def test_bad_rows_are_reported_row_by_row_within_each_round(client, make_user) -> None:
    """两轮校验的错误计数不一样，这是设计而不是漏：

    - 第一轮（词表/格式）在流式解析里，**遇到第一条就停**并带行号——与功能用例导入同形
      （`functional/exchange.py` 的 parse_workbook 也是首错即停）；
    - 第二轮（缺陷域规则：必填自定义字段）把整表跑完，**逐行汇总**——因为它要报的是
      「这一批里有哪几行不行」，让人一次改完。

    把两轮的差别钉住，是为了下次有人「统一成逐行」时能看到这是口径变更，不是顺手修 bug。
    """
    _, h = await make_user("d327d", admin=True)
    pid = await _proj(client, h, "d327rows")
    seed = await _seed(client, h, pid)
    headers = await _template_headers(client, h, pid, seed["tpl"]["id"])
    one = await _import(client, h, pid, seed["tpl"]["id"], _workbook(headers, [
        ["", "词表错", "", "", "阻塞", "", "", "", "高", ""],
        ["", "处理人也错", "", "", "", "", "查无此人", "", "高", ""],
    ]))
    assert one.status_code == 422, one.text
    errs = one.json()["details"]["errors"]
    assert len(errs) == 1 and errs[0]["row"] == 2, errs
    assert "严重程度" in errs[0]["message"], errs

    many = await _import(client, h, pid, seed["tpl"]["id"], _workbook(headers, [
        ["", "缺必填1", "", "", "", "", "", "", "", ""],
        ["", "好的", "", "", "", "", "", "", "高", ""],
        ["", "缺必填2", "", "", "", "", "", "", "", ""],
    ]))
    assert many.status_code == 422, many.text
    body = many.json()
    assert [e["row"] for e in body["details"]["errors"]] == [2, 4], body
    assert body["details"]["rows"] == 3, "rows 是解析出的总行数，不是错误行数"
    assert await _list(client, h, pid) == [], "第二轮的错也不能让部分行落库"


async def test_export_round_trips_into_import(client, make_user) -> None:
    boss, h = await make_user("d327e", admin=True)
    pid = await _proj(client, h, "d327rt")
    seed = await _seed(client, h, pid)
    headers = await _template_headers(client, h, pid, seed["tpl"]["id"])
    first = await _import(client, h, pid, seed["tpl"]["id"], _workbook(headers, [
        ["", "原有缺陷", "描述", "P1", "一般", "", boss.name, "线上", "高", "回归"]]))
    assert first.status_code == 200, first.text

    r = await client.get(_BASE + "/defects/export-xlsx",
                         params={"project_id": pid, "template_id": seed["tpl"]["id"]}, headers=h)
    assert r.status_code == 200, r.text
    ws = _load(r.content)["缺陷"]
    exported = [[c.value for c in row] for row in ws.iter_rows()]
    assert [str(x) for x in exported[0]] == headers, "导出列头必须与模板一致，否则改完导不回来"
    assert exported[1][4] == "一般" and exported[1][7] == "线上"

    # 不传 template_id 时按默认模板出列头 ⇒ 别的模板那套自定义字段列**不出现**。
    # 这是 exchange 层「多模板字段不合并」的边界（合并会造出半数列、导入时又对不上模板），
    # 钉在这里是为了让它是一条说得出的口径，而不是某天被当成 bug「顺手修掉」。
    plain = await client.get(_BASE + "/defects/export-xlsx", params={"project_id": pid}, headers=h)
    assert [str(c.value) for c in _load(plain.content)["缺陷"][1]] != headers

    # 原样导回：词表列必须能回到码，且不因为「编号」列有值而试图复用旧编号
    again = await _import(client, h, pid, seed["tpl"]["id"], r.content)
    assert again.status_code == 200, again.text
    assert again.json() == {"created": 1, "rows": 1}
    items = await _list(client, h, pid, "原有缺陷")
    assert len(items) == 2
    nums = sorted(i["num"] for i in items)
    assert nums[1] == nums[0] + 1, "导入重新取号，不沿用 Excel 里的编号"
    # 中文标签导出去、导回来还是同一份码——词表在回环里断一次，用户就看到「导出能用导入猜谜」
    for it in items:
        assert it["severity"] == "minor", it
        assert it["custom_fields"][seed["f1"]["id"]] == "high", it
        assert it["custom_fields"][seed["f2"]["id"]] == ["regress"], it
        assert it["handle_user_id"] == boss.id, it


async def test_duplicate_handler_names_only_resolve_by_account(client, make_user) -> None:
    """`app_user.name` 没有 unique 约束 ⇒ 重名的姓名整条不进映射。

    静默把缺陷派给同名的另一个人，比让人在 Excel 里改填账号贵得多（错派的处理人会漏修，
    而漏修的缺陷在报告里是一条「已解决」的假绿）。
    """
    # 显示名单独给：make_user 默认 name=account，若沿用会让「填姓名」撞上另一个人的账号，
    # 测的就不是姓名这条歧义路了（实测：填 "d327g" 会因为账号键命中而指派成功）
    boss, h = await make_user("d327g", admin=True, name="张三")
    pid = await _proj(client, h, "d327dup")
    seed = await _seed(client, h, pid)
    other, _ = await make_user("d327g2", name="张三")  # 同名不同账号
    headers = await _template_headers(client, h, pid, seed["tpl"]["id"])

    by_name = await _import(client, h, pid, seed["tpl"]["id"],
                            _workbook(headers, [["", "重名指派", "", "", "", "", boss.name, "", "高", ""]]))
    assert by_name.status_code == 422, by_name.text
    assert "处理人" in by_name.json()["details"]["errors"][0]["message"], by_name.text
    assert await _list(client, h, pid) == []

    by_account = await _import(client, h, pid, seed["tpl"]["id"],
                               _workbook(headers, [["", "按账号指派", "", "", "", "", "d327g", "", "高", ""]]))
    assert by_account.status_code == 200, by_account.text
    got = (await _list(client, h, pid, "按账号指派"))[0]
    assert got["handle_user_id"] == boss.id
    assert other.id != boss.id


async def test_import_emits_one_event_for_the_whole_batch(client, make_user, monkeypatch) -> None:
    """批量导入的通知语义是「有一批新缺陷」：一条事件、objects 带全部行。

    每行一条事件会让「导入 500 条」变成给全项目刷 500 条站内信——通知被关掉比没有通知更糟。
    """
    from app.modules.defect import routes as defect_routes

    boss, h = await make_user("d327hh", admin=True)
    pid = await _proj(client, h, "d327evt")
    seed = await _seed(client, h, pid)
    headers = await _template_headers(client, h, pid, seed["tpl"]["id"])

    calls: list[dict] = []

    async def _spy(db, **kwargs):
        calls.append(kwargs)
        return []

    monkeypatch.setattr(defect_routes, "object_event", _spy)
    r = await _import(client, h, pid, seed["tpl"]["id"], _workbook(headers, [
        ["", "甲", "", "", "", "", "", "", "高", ""],
        ["", "乙", "", "", "", "", "", "", "低", ""],
        ["", "丙", "", "", "", "", "", "", "高", ""],
    ]))
    assert r.status_code == 200, r.text
    assert len(calls) == 1, "整批只该发一条事件"
    assert calls[0]["event"] == "CREATE" and calls[0]["object_type"] == "DEFECT"
    objs = calls[0]["objects"]
    assert [o["title"] for o in objs] == ["甲", "乙", "丙"]
    assert all(o["status_name"] for o in objs), "事件正文要带状态显示名（缺字段就不显是模板的口径，不是发射点漏带）"

    # 零行导入不该发事件（没有事实发生）
    calls.clear()
    empty = await _import(client, h, pid, seed["tpl"]["id"],
                          _workbook(headers, [["", "坏行", "", "", "不存在", "", "", "", "高", ""]]))
    assert empty.status_code == 422, empty.text
    assert calls == [], "校验失败的一批不能发通知"


async def test_tag_limits_are_the_same_ruler_as_the_ui(client, make_user) -> None:
    """标签上限在导入这条路上也要判（schemas.MAX_TAGS / MAX_TAG_LEN）。

    不判的后果是两套口径：Excel 能写 60 个标签进 `tags` 列，而 UI 建单被 pydantic 拦在 20 个，
    列表读出来又是裁过的——同一份数据三处不一致。
    """
    _, h = await make_user("d327i", admin=True)
    pid = await _proj(client, h, "d327tags")
    seed = await _seed(client, h, pid)
    headers = await _template_headers(client, h, pid, seed["tpl"]["id"])

    too_many = await _import(client, h, pid, seed["tpl"]["id"], _workbook(headers, [
        ["", "标签洪水", "", "", "", "", "", ", ".join("t" + str(i) for i in range(21)), "高", ""]]))
    assert too_many.status_code == 422, too_many.text
    errs = too_many.json()["details"]["errors"]
    assert errs[0]["row"] == 2 and "20" in errs[0]["message"], errs

    too_long = await _import(client, h, pid, seed["tpl"]["id"], _workbook(headers, [
        ["", "长标签", "", "", "", "", "", "标" * 33, "高", ""]]))
    assert too_long.status_code == 422, too_long.text
    assert "32" in too_long.json()["details"]["errors"][0]["message"]
    assert await _list(client, h, pid) == []


async def test_permissions_and_bad_file(client, make_user) -> None:
    _, h = await make_user("d327f", admin=True)
    pid = await _proj(client, h, "d327perm")
    seed = await _seed(client, h, pid)
    ro, hr = await make_user("d327freadonly")
    m = await client.put(_BASE + f"/projects/{pid}/members/{ro.id}",
                         json={"role_code": "READONLY"}, headers=h)
    assert m.status_code == 200, m.text

    assert (await client.get(_BASE + "/defects/import-template",
                             params={"project_id": pid, "template_id": seed["tpl"]["id"]},
                             headers=hr)).status_code == 200
    assert (await client.get(_BASE + "/defects/export-xlsx",
                             params={"project_id": pid}, headers=hr)).status_code == 200

    headers = await _template_headers(client, h, pid, seed["tpl"]["id"])
    denied = await _import(client, hr, pid, seed["tpl"]["id"],
                           _workbook(headers, [["", "无权导入"]]))
    assert denied.status_code == 403, denied.text
    assert denied.json()["details"]["perm"] == "defect:defect:create"

    junk = await _import(client, h, pid, seed["tpl"]["id"], b"not an xlsx")
    assert junk.status_code == 422, junk.text
    assert junk.json()["code"] == "import_invalid"
    empty = await client.post(_BASE + "/defects/import",
                              data={"project_id": pid, "template_id": seed["tpl"]["id"]},
                              files={"file": ("e.xlsx", b"", _XLSX)}, headers=h)
    assert empty.status_code == 422 and empty.json()["code"] == "empty_file", empty.text
