"""0132：项目设置域对齐 MS（模版 / 应用配置 / 误报库 / 消息模板 / 文件 Git）单文件用例。"""
from __future__ import annotations

import io
import shutil
import subprocess
import zipfile

import pytest
from sqlalchemy import inspect, text

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _issue(client, h, pid: str, name: str, platform: str = "Local", **kw) -> dict:
    r = await client.post(_BASE + "/issue-templates", json={
        "project_id": pid, "platform": platform, "name": name, **kw,
    }, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


# ══════════ 1. 迁移形状 ══════════
async def test_0132_migration_shape(conn) -> None:
    def _read(sync_conn) -> dict:
        insp = inspect(sync_conn)
        return {
            "tables": set(insp.get_table_names()),
            "tpl_cols": {c["name"] for c in insp.get_columns("project_template")},
            "fe_cols": {c["name"] for c in insp.get_columns("fake_error")},
            "ff_cols": {c["name"] for c in insp.get_columns("file_folder")},
            "fe_entry_cols": {c["name"] for c in insp.get_columns("file_entry")},
        }

    got = await conn.run_sync(_read)
    assert {"project_issue_template", "project_app_config", "notify_subscription_template",
            "file_commit"} <= got["tables"]
    assert {"step_model", "base_fields"} <= got["tpl_cols"]
    assert {"error_code", "status"} <= got["fe_cols"]
    assert {"module_type", "repository_path", "repository_username",
            "repository_token", "repository_desc"} <= got["ff_cols"]
    assert {"load_jar", "git_branch", "git_path", "git_commit_id",
            "git_commit_message"} <= got["fe_entry_cols"]


# ══════════ 2. 模版管理 ══════════
async def test_template_step_model_base_fields_and_duplicate(client, make_user) -> None:
    _, h = await make_user("p132tpl", admin=True)
    pid = await _proj(client, h, "0132模板")
    f = await client.post(_BASE + "/custom-fields", json={
        "project_id": pid, "scene": "functional", "name": "影响范围", "field_key": "scope",
        "type": "input",
    }, headers=h)
    assert f.status_code == 201, f.text
    fid = f.json()["id"]
    t = await client.post(_BASE + "/templates", json={
        "project_id": pid, "scene": "functional", "name": "步骤模板",
        "step_model": "TEXT", "fields": [{"field_id": fid, "required": True}],
        "base_fields": [
            {"key": "step_description", "enabled": True, "required": True},
            {"key": "name", "enabled": True, "required": True},
        ],
    }, headers=h)
    assert t.status_code == 201, t.text
    body = t.json()
    assert body["step_model"] == "TEXT"
    # 输出按词表固定顺序（name 在 step_description 前），且带 label
    assert [x["key"] for x in body["base_fields"]] == ["name", "step_description"]
    assert body["base_fields"][0]["label"] == "名称"

    # 未知基础字段 422
    bad = await client.post(_BASE + "/templates", json={
        "project_id": pid, "scene": "functional", "name": "坏模板",
        "base_fields": [{"key": "nope"}],
    }, headers=h)
    assert bad.status_code == 422 and bad.json()["code"] == "unknown_base_field"

    # 项目内复制：名撞 _copy，字段与基础配置随行
    dup = await client.post(_BASE + "/templates/" + body["id"] + "/duplicate",
                            json={"project_id": pid, "template_id": body["id"]}, headers=h)
    assert dup.status_code == 201, dup.text
    d = dup.json()
    assert d["name"] == "步骤模板_copy" and d["step_model"] == "TEXT"
    assert [x["field_id"] for x in d["fields"]] == [fid]
    again = await client.post(_BASE + "/templates/" + body["id"] + "/duplicate",
                              json={"project_id": pid, "template_id": body["id"]}, headers=h)
    assert again.json()["name"] == "步骤模板_copy2"


async def test_issue_template_crud_and_copy_modes(client, make_user) -> None:
    _, h = await make_user("p132iss", admin=True)
    pid = await _proj(client, h, "0132问题模板源")
    pid2 = await _proj(client, h, "0132问题模板目标")
    row = await _issue(client, h, pid, "Jira 缺陷单", platform="Jira", title="$title",
                       content="步骤", fields=[{"key": "priority", "label": "优先级"}])
    assert row["platform"] == "Jira" and row["fields"][0]["key"] == "priority"
    bad = await client.post(_BASE + "/issue-templates", json={
        "project_id": pid, "platform": "Jira", "name": "Jira 缺陷单"}, headers=h)
    assert bad.status_code == 409
    bad_platform = await client.post(_BASE + "/issue-templates", json={
        "project_id": pid, "platform": "Redmine", "name": "x"}, headers=h)
    assert bad_platform.status_code == 422
    dot = await client.post(_BASE + "/issue-templates", json={
        "project_id": pid, "platform": "Local", "name": "a.b"}, headers=h)
    assert dot.status_code == 422

    # append 复制到目标：目标没有 → 原名
    cp = await client.post(_BASE + "/issue-templates/" + row["id"] + "/copy", json={
        "project_id": pid, "template_id": row["id"], "copy_model": "append",
        "target_project_ids": [pid2],
    }, headers=h)
    assert cp.status_code == 201, cp.text
    assert cp.json()["results"][0]["name"] == "Jira 缺陷单"
    # 再 append：撞名 → _copy
    cp2 = await client.post(_BASE + "/issue-templates/" + row["id"] + "/copy", json={
        "project_id": pid, "template_id": row["id"], "copy_model": "append",
        "target_project_ids": [pid2],
    }, headers=h)
    assert cp2.json()["results"][0]["name"] == "Jira 缺陷单_copy"
    # 改源后 cover：目标同名被覆盖
    await client.patch(_BASE + "/issue-templates/" + row["id"], json={
        "project_id": pid, "template_id": row["id"], "content": "新的步骤"}, headers=h)
    cp3 = await client.post(_BASE + "/issue-templates/" + row["id"] + "/copy", json={
        "project_id": pid, "template_id": row["id"], "copy_model": "cover",
        "target_project_ids": [pid2],
    }, headers=h)
    assert cp3.json()["results"][0]["mode"] == "cover"
    covered = (await client.get(_BASE + "/issue-templates/" + cp3.json()["results"][0]["template_id"]
                                + "?project_id=" + pid2, headers=h)).json()
    assert covered["content"] == "新的步骤"

    # 删除非系统模板，再删不存在 404
    assert (await client.post(_BASE + "/issue-templates/" + row["id"] + "/delete",
                              json={"project_id": pid, "template_id": row["id"]},
                              headers=h)).status_code == 200
    gone = await client.get(_BASE + "/issue-templates/" + row["id"] + "?project_id=" + pid, headers=h)
    assert gone.status_code == 404


async def test_custom_field_copy_and_dot_name_validation(client, make_user) -> None:
    _, h = await make_user("p132cf", admin=True)
    pid = await _proj(client, h, "0132字段复制")
    src = await client.post(_BASE + "/custom-fields", json={
        "project_id": pid, "scene": "bug", "name": "模块", "field_key": "module",
        "type": "select", "options": [{"value": "a", "label": "A"}],
    }, headers=h)
    assert src.status_code == 201, src.text
    fid = src.json()["id"]
    cp = await client.post(_BASE + "/custom-fields/" + fid + "/copy",
                           json={"project_id": pid, "field_id": fid}, headers=h)
    assert cp.status_code == 201, cp.text
    c = cp.json()
    assert c["name"] == "模块_copy" and c["field_key"] == "module_copy"
    assert c["internal"] is False and [o["value"] for o in c["options"]] == ["a"]
    bad = await client.post(_BASE + "/custom-fields", json={
        "project_id": pid, "scene": "bug", "name": "含点.字段", "field_key": "dot",
        "type": "input"}, headers=h)
    assert bad.status_code == 422


# ══════════ 3. 应用管理（项目级配置）═════════
async def test_project_app_configs_roundtrip_and_validation(client, make_user) -> None:
    _, h = await make_user("p132app", admin=True)
    pid = await _proj(client, h, "0132应用配置")
    r = await client.get(_BASE + "/project-app-configs", params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    items = {x["key"]: x for x in r.json()["items"]}
    assert items["api.mock_tcp_port"]["value"] == 0 and items["api.mock_tcp_port"]["kind"] == "int"
    assert items["api.quick_menu"]["default"] == "api"
    assert {"track.case_public", "api.url_repeatable", "perf.script_reviewer",
            "workbench.open_update_time"} <= set(items)

    up = await client.patch(_BASE + "/project-app-configs/api.mock_tcp_port", json={
        "project_id": pid, "key": "api.mock_tcp_port", "value": 9000}, headers=h)
    assert up.status_code == 200 and up.json()["value"] == 9000
    bad_range = await client.patch(_BASE + "/project-app-configs/api.mock_tcp_port", json={
        "project_id": pid, "key": "api.mock_tcp_port", "value": 70000}, headers=h)
    assert bad_range.status_code == 422
    bad_enum = await client.patch(_BASE + "/project-app-configs/api.quick_menu", json={
        "project_id": pid, "key": "api.quick_menu", "value": "nope"}, headers=h)
    assert bad_enum.status_code == 422
    bad_type = await client.patch(_BASE + "/project-app-configs/api.pool_enable", json={
        "project_id": pid, "key": "api.pool_enable", "value": "yes"}, headers=h)
    assert bad_type.status_code == 422
    unknown = await client.patch(_BASE + "/project-app-configs/nope", json={
        "project_id": pid, "key": "nope", "value": 1}, headers=h)
    assert unknown.status_code == 422
    after = await client.get(_BASE + "/project-app-configs", params={"project_id": pid}, headers=h)
    assert {x["key"]: x for x in after.json()["items"]}["api.mock_tcp_port"]["value"] == 9000


# ══════════ 4. 误报库 ══════════
async def test_fake_error_error_code_paging_sended_and_batch_delete(client, make_user) -> None:
    _, h = await make_user("p132fe", admin=True)
    pid = await _proj(client, h, "0132误报库")
    for i in range(3):
        r = await client.post(_BASE + "/fake-errors", json={
            "project_id": pid, "name": "规则" + str(i), "pattern": "p" + str(i),
            "error_code": "E" + str(i), "match_type": "contains"}, headers=h)
        assert r.status_code == 201, r.text
    first = (await client.get(_BASE + "/fake-errors", params={"project_id": pid},
                              headers=h)).json()
    assert first["total"] == 3 and len(first["items"]) == 3
    page = (await client.get(_BASE + "/fake-errors", params={
        "project_id": pid, "current": 2, "size": 2}, headers=h)).json()
    assert page["total"] == 3 and len(page["items"]) == 1 and page["current"] == 2
    # keyword 命中 errorCode
    hit = (await client.get(_BASE + "/fake-errors", params={
        "project_id": pid, "keyword": "E1"}, headers=h)).json()
    assert [x["error_code"] for x in hit["items"]] == ["E1"]

    # SENDED 规则禁止编辑/删除
    sent = await client.post(_BASE + "/fake-errors", json={
        "project_id": pid, "name": "平台规则", "pattern": "x", "match_type": "contains",
        "status": "SENDED"}, headers=h)
    assert sent.status_code == 201, sent.text
    sid = sent.json()["id"]
    edit = await client.patch(_BASE + "/fake-errors/" + sid, json={
        "project_id": pid, "rule_id": sid, "enabled": False}, headers=h)
    assert edit.status_code == 409 and edit.json()["code"] == "sended_immutable"
    dele = await client.post(_BASE + "/fake-errors/" + sid + "/delete",
                             json={"project_id": pid, "rule_id": sid}, headers=h)
    assert dele.status_code == 409

    ids = [x["id"] for x in first["items"]]
    batch = await client.post(_BASE + "/fake-errors/batch-delete", json={
        "project_id": pid, "rule_ids": ids + [sid]}, headers=h)
    assert batch.status_code == 409 and sid in batch.json()["details"]["rule_ids"]
    # 全有或全无：上面失败后三条普通规则仍在
    assert (await client.get(_BASE + "/fake-errors", params={"project_id": pid},
                             headers=h)).json()["total"] == 4
    ok_batch = await client.post(_BASE + "/fake-errors/batch-delete", json={
        "project_id": pid, "rule_ids": ids}, headers=h)
    assert ok_batch.status_code == 200 and ok_batch.json()["affected"] == 3
    left = (await client.get(_BASE + "/fake-errors", params={"project_id": pid},
                             headers=h)).json()
    assert [x["id"] for x in left["items"]] == [sid]


# ══════════ 5. 自定义代码片段 ══════════
async def test_script_templates_and_draft_debug(client, make_user) -> None:
    _, h = await make_user("p132scr", admin=True)
    pid = await _proj(client, h, "0132脚本")
    tpl = await client.get(_BASE + "/public-script-templates", params={"project_id": pid},
                           headers=h)
    assert tpl.status_code == 200, tpl.text
    items = tpl.json()["items"]
    assert len(items) >= 4 and {"key", "content", "language"} <= set(items[0])
    content = next(x["content"] for x in items if x["key"] == "json_parse")
    ok = await client.post(_BASE + "/public-scripts/debug-draft", json={
        "project_id": pid, "language": "python", "content": content,
        "ctx_vars": {"raw": "{\"a\":1}"}}, headers=h)
    assert ok.status_code == 200, ok.text
    assert ok.json()["ok"] is True and ok.json()["vars"]["parsed"] == {"a": 1}
    bad = await client.post(_BASE + "/public-scripts/debug-draft", json={
        "project_id": pid, "language": "javascript", "content": "1+1"}, headers=h)
    assert bad.status_code == 422 and bad.json()["code"] == "unsupported_language"


# ══════════ 6. 消息设置（自定义模板）═════════
async def test_notify_custom_template_roundtrip_and_preview(client, make_user) -> None:
    _, h = await make_user("p132ntf", admin=True)
    pid = await _proj(client, h, "0132消息")
    lst = await client.get(_BASE + "/notify-subscription-templates",
                           params={"project_id": pid}, headers=h)
    assert lst.status_code == 200, lst.text
    variables = {v["key"] for v in lst.json()["variables"]}
    assert {"object_label", "event_label", "receiver_names", "title"} <= variables

    up = await client.post(_BASE + "/notify-subscription-templates", json={
        "project_id": pid, "object_type": "DEFECT", "event": "CREATE",
        "title": "[{object_label}] {event_label}",
        "content": "标题：{title}；通知给 {receiver_names}"}, headers=h)
    assert up.status_code == 201, up.text
    tid = up.json()["id"]
    preview = await client.get(_BASE + "/notify-subscriptions/template-preview", params={
        "project_id": pid, "object_type": "DEFECT", "event": "CREATE"}, headers=h)
    assert preview.status_code == 200, preview.text
    md = preview.json()["markdown"]
    assert preview.json()["custom"] is True
    assert "[缺陷] 新建缺陷" in md and "通知给 李四、王五" in md
    # 另一事件仍走内置模板
    other = await client.get(_BASE + "/notify-subscriptions/template-preview", params={
        "project_id": pid, "object_type": "DEFECT", "event": "DELETED"}, headers=h)
    assert other.json()["custom"] is False and "### TestPilot" in other.json()["markdown"]
    # 空正文 422；未知事件 422
    bad = await client.post(_BASE + "/notify-subscription-templates", json={
        "project_id": pid, "object_type": "DEFECT", "event": "CREATE",
        "content": "   "}, headers=h)
    assert bad.status_code == 422
    delete = await client.post(_BASE + "/notify-subscription-templates/" + tid + "/delete",
                               json={"project_id": pid, "template_id": tid}, headers=h)
    assert delete.status_code == 200
    after = await client.get(_BASE + "/notify-subscriptions/template-preview", params={
        "project_id": pid, "object_type": "DEFECT", "event": "CREATE"}, headers=h)
    assert after.json()["custom"] is False


# ══════════ 7. 版本管理 ══════════
async def test_version_delete_check_and_list_filter_sort(client, make_user) -> None:
    _, h = await make_user("p132ver", admin=True)
    pid = await _proj(client, h, "0132版本")
    v1 = (await client.get(_BASE + "/project-versions", params={"project_id": pid},
                           headers=h)).json()["items"][0]
    v2 = (await client.post(_BASE + "/project-versions", json={
        "project_id": pid, "name": "v2.0.0", "status": "closed"}, headers=h)).json()
    chk = await client.get(_BASE + "/project-versions/" + v1["id"] + "/delete-check",
                           params={"project_id": pid}, headers=h)
    assert chk.status_code == 200, chk.text
    assert chk.json()["can_delete"] is False and chk.json()["blockers"] == ["latest"]
    chk2 = await client.get(_BASE + "/project-versions/" + v2["id"] + "/delete-check",
                            params={"project_id": pid}, headers=h)
    assert chk2.json()["can_delete"] is True and chk2.json()["usage"]["total"] == 0
    # 状态筛选：只 open 不含 v2.0.0
    opened = (await client.get(_BASE + "/project-versions", params={
        "project_id": pid, "status": "open"}, headers=h)).json()
    assert [x["name"] for x in opened["items"]] == [v1["name"]]
    # 排序：按名称升序
    asc = (await client.get(_BASE + "/project-versions", params={
        "project_id": pid, "order_by": "name", "order_dir": "asc"}, headers=h)).json()
    names = [x["name"] for x in asc["items"]]
    assert names == sorted(names), names
    bad_sort = await client.get(_BASE + "/project-versions", params={
        "project_id": pid, "order_by": "nope"}, headers=h)
    assert bad_sort.status_code == 422


# ══════════ 8. 文件管理 ══════════
async def _upload(client, h, pid: str, name: str, content: bytes, **extra):
    data = {"project_id": pid, "name": name, **{k: str(v) for k, v in extra.items()}}
    return await client.post(_BASE + "/files/upload", data=data,
                             files={"file": (name, content, "text/plain")}, headers=h)


async def test_file_load_jar_relevance_cross_types_pull_and_zip(client, make_user) -> None:
    _, h = await make_user("p132file", admin=True)
    pid = await _proj(client, h, "0132文件")
    up = await _upload(client, h, pid, "spec.txt", b"v1")
    assert up.status_code == 200, up.text
    entry = up.json()
    assert entry["load_jar"] is False and entry["git_commit_id"] is None
    patched = await client.patch(_BASE + "/files/" + entry["id"], json={
        "project_id": pid, "load_jar": True}, headers=h)
    assert patched.status_code == 200 and patched.json()["load_jar"] is True

    # 跨用例类型关联：功能用例 + 接口用例
    fc = await client.post(_BASE + "/functional-cases", json={
        "project_id": pid, "name": "功能用例"}, headers=h)
    assert fc.status_code == 201, fc.text
    ad = await client.post(_BASE + "/api-definitions", json={
        "project_id": pid, "name": "接口定义", "method": "GET", "path": "/a",
        "request": {"method": "GET", "url": "http://target/a"}}, headers=h)
    assert ad.status_code == 201, ad.text
    ac = await client.post(_BASE + "/api-cases", json={
        "project_id": pid, "definition_id": ad.json()["id"], "name": "接口用例"}, headers=h)
    assert ac.status_code == 201, ac.text
    for ttype, tid in (("functional_case", fc.json()["id"]), ("api_case", ac.json()["id"])):
        link = await client.post(_BASE + "/attachments", json={
            "project_id": pid, "target_type": ttype, "target_id": tid,
            "blob_ids": [entry["blob"]["id"]]}, headers=h)
        assert link.status_code == 201, link.text
    rel = (await client.get(_BASE + "/files/" + entry["id"] + "/relevance",
                            params={"project_id": pid}, headers=h)).json()
    assert {(x["target_type"], x["case_name"]) for x in rel["items"]} == {
        ("functional_case", "功能用例"), ("api_case", "接口用例")}

    # 上传新版本 → PULL 把旧 blob 的关联迁到最新版本
    ver = await client.post(_BASE + "/files/upload", data={
        "project_id": pid, "file_id": entry["id"]},
        files={"file": ("spec.txt", b"v2", "text/plain")}, headers=h)
    assert ver.status_code == 200, ver.text
    assert ver.json()["version"] == 2
    pull = await client.post(_BASE + "/files/" + entry["id"] + "/relevance/pull",
                             json={"project_id": pid, "file_id": entry["id"]}, headers=h)
    assert pull.status_code == 200, pull.text
    assert pull.json()["updated"] == 2
    rel2 = (await client.get(_BASE + "/files/" + entry["id"] + "/relevance",
                             params={"project_id": pid}, headers=h)).json()
    assert all(x["file_version"] == 2 for x in rel2["items"])

    # 批量 ZIP 下载
    up2 = await _upload(client, h, pid, "note.md", b"# hi")
    assert up2.status_code == 200
    z = await client.post(_BASE + "/files/download-zip", json={
        "project_id": pid, "file_ids": [entry["id"], up2.json()["id"]]}, headers=h)
    assert z.status_code == 200, z.text
    assert z.headers["content-type"].startswith("application/zip")
    with zipfile.ZipFile(io.BytesIO(z.content)) as zf:
        assert set(zf.namelist()) == {"spec.txt", "note.md"}
        assert zf.read("note.md") == b"# hi"
    bad = await client.post(_BASE + "/files/download-zip", json={
        "project_id": pid, "file_ids": ["missing"]}, headers=h)
    assert bad.status_code == 404


async def test_file_repository_config_connect_pull_and_commits(client, make_user, tmp_path) -> None:
    if shutil.which("git") is None:
        pytest.skip("本机无 git，跳过仓库拉取链路")
    _, h = await make_user("p132git", admin=True)
    pid = await _proj(client, h, "0132仓库")
    repo = tmp_path / "repo"
    repo.mkdir()
    (repo / "hello.txt").write_text("hello git", encoding="utf-8")
    env = {"GIT_AUTHOR_NAME": "tester", "GIT_AUTHOR_EMAIL": "t@example.com",
           "GIT_COMMITTER_NAME": "tester", "GIT_COMMITTER_EMAIL": "t@example.com",
           "PATH": __import__("os").environ.get("PATH", "")}

    def git(*args):
        return subprocess.run(["git", *args], cwd=repo, capture_output=True, text=True,
                              timeout=15, env=env)

    if git("init").returncode != 0:
        pytest.skip("git init 失败")
    git("add", "hello.txt")
    assert git("commit", "-m", "first commit").returncode == 0

    created = await client.post(_BASE + "/file-folders", json={
        "project_id": pid, "name": "git仓库", "module_type": "repository",
        "repository_path": str(repo), "repository_username": "bot",
        "repository_token": "secret-token-1234", "repository_desc": "说明"}, headers=h)
    assert created.status_code == 201, created.text
    folder = created.json()
    assert folder["module_type"] == "repository" and folder["has_repository_token"] is True
    assert "repository_token" not in folder
    tree = (await client.get(_BASE + "/file-folders/tree", params={"project_id": pid},
                             headers=h)).json()
    assert tree["tree"][0]["has_repository_token"] is True
    # 缺地址的仓库模块 422
    bad = await client.post(_BASE + "/file-folders", json={
        "project_id": pid, "name": "空仓库", "module_type": "repository"}, headers=h)
    assert bad.status_code == 422

    conn = await client.post(_BASE + "/file-repositories/connect", json={
        "project_id": pid, "folder_id": folder["id"]}, headers=h)
    assert conn.status_code == 200, conn.text
    assert conn.json()["ok"] is True and len(conn.json()["branches"]) >= 1
    bad_conn = await client.post(_BASE + "/file-repositories/connect", json={
        "project_id": pid, "repository_path": str(tmp_path / "not-a-repo")}, headers=h)
    assert bad_conn.status_code == 422 and bad_conn.json()["code"] == "git_connect_failed"

    pulled = await client.post(_BASE + "/file-repositories/pull", json={
        "project_id": pid, "folder_id": folder["id"]}, headers=h)
    assert pulled.status_code == 200, pulled.text
    pj = pulled.json()
    assert pj["ok"] is True and pj["imported"] == 1 and pj["commit_id"]
    files = (await client.get(_BASE + "/files", params={"project_id": pid, "folder_id": folder["id"]},
                              headers=h)).json()
    assert files["items"][0]["name"] == "hello.txt"
    assert files["items"][0]["git_commit_id"] == pj["commit_id"]
    assert files["items"][0]["git_commit_message"] == "first commit"
    commits = (await client.get(_BASE + "/file-repositories/" + folder["id"] + "/commits",
                                params={"project_id": pid}, headers=h)).json()
    assert len(commits["items"]) == 1 and commits["items"][0]["commit_id"] == pj["commit_id"]
    # 再拉一次：同 commit 历史不重复，内容未变但按新版本记录（updated=1）
    again = await client.post(_BASE + "/file-repositories/pull", json={
        "project_id": pid, "folder_id": folder["id"]}, headers=h)
    assert again.status_code == 200 and again.json()["updated"] == 1
    commits2 = (await client.get(_BASE + "/file-repositories/" + folder["id"] + "/commits",
                                 params={"project_id": pid}, headers=h)).json()
    assert len(commits2["items"]) == 1


async def test_file_list_mine_filter(client, make_user, session) -> None:
    _, h = await make_user("p132mine", admin=True)
    pid = await _proj(client, h, "0132我的文件")
    up = await _upload(client, h, pid, "mine.txt", b"x")
    assert up.status_code == 200
    # 直接把 created_by 改成别人，验证 mine 过滤只留自己上传的
    await session.execute(text("UPDATE file_entry SET created_by = 'someone-else' WHERE id = :i"),
                          {"i": up.json()["id"]})
    await session.commit()
    r = (await client.get(_BASE + "/files", params={"project_id": pid, "mine": True},
                          headers=h)).json()
    assert r["items"] == []
    r2 = (await client.get(_BASE + "/files", params={"project_id": pid}, headers=h)).json()
    assert len(r2["items"]) == 1
