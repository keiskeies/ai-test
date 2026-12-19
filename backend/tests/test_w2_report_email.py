"""G30 企业邮件报告（stub 形态）判据刀：预览 / 测试发送 / 定时发送的诚实口径。

设计依据：docs/2026-12-17-ms-parity-design.md §2.1——G30 以 stub 形态落地，真实 SMTP
发送可一键关闭（env 开关，缺省 stub），邮件合规由部署方 SMTP 配置承担。旧台账（2026-12-14 /
plan §12 不做）已被该设计覆盖，不再重开辩论。

钉的契约（stub 诚实是核心）：

1. **stub 不谎称发了**：缺省（TP_REPORT_EMAIL_STUB 未设 = "1"）下，测试发送/定时发送的每条
   回执 sent=False、error=「stub 模式未真实发送」，top-line 不出现「发送成功」。
2. **一键关闭开关**：TP_REPORT_EMAIL_STUB="0" 才走真发腿；此时 monkeypatch senders.send
   替身（CI 无外网），回执 sent=True 由替身决定——证明开关真的换了一条腿，而不是摆设。
3. **预览是镜子不是嘴**：GET preview 只渲染、零副作用；缺内容位降级 200+note（与 /data 同口径），
   不 403——真发/测试发才 403（外发是生成类动作，同本目录导出/快照）。
4. **正文只能服务端拼**：preview 返回的 markdown 按已存定义现算现渲染，调用方递不进正文。
5. **口径诚实**：率分母 0 → 「算不出」不画 0%；「共 N 行」只在 N 来自服务端 scanned 时出现。
6. **权限**：进门 analysis:read/update；非成员 403；定义不存在 404；渠道点名才发。

CI 无外网：真发腿一律 monkeypatch app.modules.notify.senders.send 替身，绝不真打 SMTP。
只跑本文件：pytest tests/test_w2_report_email.py -q。
"""
from __future__ import annotations

import pytest

import app.main as _main

# leader 还没把本模块挂进 _SERVICE_MODULES（那是 leader 的交付项，见派发单 NEEDS SHARED ①）。
# 测试自己补齐注册——create_app() 每次调用时读该全局，追加后 routes 即投影出来。
_NAME = "app.modules.analysis.report_email_services"
if _NAME not in _main._SERVICE_MODULES:
    _main._SERVICE_MODULES = _main._SERVICE_MODULES + (_NAME,)

from app.modules.analysis import report_email_services as svc  # noqa: E402
from app.modules.analysis.models import ReportDefinition  # noqa: E402
from app.modules.functional.models import FunctionalCase  # noqa: E402
from app.modules.notify import senders  # noqa: E402
from app.modules.notify.senders import SendResult  # noqa: E402

_BASE = "/api/v1"


# ── 造数工具：与 test_f_report_definition / test_d229 同形 ──────────────────────────


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _mk_def(client, h, pid: str, *, name="模块用例数", dataset="cases",
                   dimensions=None, measures=None, filters=None) -> str:
    body = {"project_id": pid, "name": name, "dataset": dataset,
            "dimensions": dimensions or [{"field": "module"}],
            "measures": measures or ["case_count", "completed_rate"],
            "chart_type": "bar",
            "filters": filters if filters is not None
                     else [{"field": "time", "op": "days", "value": 30}]}
    r = await client.post(_BASE + "/analysis/report-definitions", json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _mk_channel(client, h, name: str, *, ctype="WEBHOOK", config=None) -> str:
    r = await client.post(_BASE + "/notify-channels",
                          json={"name": name, "type": ctype,
                                "config": config if config is not None
                                else {"url": "http://example.invalid/hook"}}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _seed_case(session, pid: str, cid: str, *, num: int,
                      case_status: str = "completed") -> None:
    from datetime import UTC, datetime

    now = datetime.now(UTC)
    session.add(FunctionalCase(id=cid, project_id=pid, num=num, name="c" + cid,
                               module_id=None, template_id="tpl-f", priority="P1",
                               case_status=case_status, status="normal",
                               created_at=now, updated_at=now))


# ── ① 预览：镜子不是嘴（只渲染、零副作用；缺内容位降级 200+note）──────────────────


async def test_preview_renders_digest_from_stored_definition(client, make_user, session) -> None:
    """预览正文按已存定义现算现渲染：含报表名、统计窗口、口径版本、相对路径链接。"""
    _, h = await make_user("w2-prev", admin=True)
    pid = await _proj(client, h, "W2预览")
    await _seed_case(session, pid, "fc-p1", num=1, case_status="completed")
    await _seed_case(session, pid, "fc-p2", num=2, case_status="prepare")
    await session.commit()
    did = await _mk_def(client, h, pid, name="模块用例数")
    r = await client.get(
        _BASE + f"/analysis/report-definitions/{did}/email-preview",
        params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["definition_id"] == did
    assert body["days"] == 30
    assert body["scanned"] == 2, body  # 「共 N 行」的 N 来自服务端 scanned
    assert body["caliber_version"] == "f2"  # D606 bump（created_by 轴）；邮件口径同目录版本号
    md = body["markdown"]
    assert "模块用例数" in md, md
    assert "统计窗口：近 30 天" in md, md
    assert "[打开分析](/analysis)" in md, md
    assert "口径版本：f2" in md, md  # D606 bump：邮件正文口径版本随目录版本号走
    assert "共 2 行" in md, md
    # 正文只能服务端拼：调用方递不进正文（schema 里根本没有 markdown 入参位）。
    assert body["note"] == "", body


async def test_preview_empty_window_has_no_percent(client, make_user) -> None:
    """空窗口 → rows 为空，正文不该出现任何百分数（没有行就没有 0%）。"""
    _, h = await make_user("w2-empty", admin=True)
    pid = await _proj(client, h, "W2空窗口")
    did = await _mk_def(client, h, pid, name="空窗口", measures=["completed_rate"],
                        dimensions=[])
    r = await client.get(
        _BASE + f"/analysis/report-definitions/{did}/email-preview",
        params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    assert "%" not in r.json()["markdown"], r.json()["markdown"]


def _digest_data(rate_value) -> dict:
    """构造一份 compute_report 形状出参，率值可控（None=分母0，0.0=真0%）。"""
    return {
        "scanned": 5,
        "measures": [
            {"key": "completed_rate", "label": "完成率", "kind": "rate",
             "denominator_label": "全部未回收用例"},
            {"key": "case_count", "label": "用例数", "kind": "count",
             "denominator_label": "（计数指标，无分母）"},
        ],
        "rows": [
            {"key": "m", "label": "模块A",
             "values": {"completed_rate": rate_value, "case_count": 5}},
        ],
    }


def test_render_rate_none_is_suanbuclai_not_zero_percent() -> None:
    """率值 None（分母 0 的空值语义）→ 「算不出」，绝不画 0%。"""
    md = svc.render_email_digest(_digest_data(None), definition_name="D", days=7)
    assert "算不出" in md, md
    assert "0.0%" not in md and "0%" not in md, md


def test_render_rate_zero_is_real_zero_percent() -> None:
    """真 0.0（分母 1、分子 0）才画 0.0%——与 None 分支分开钉。"""
    md = svc.render_email_digest(_digest_data(0.0), definition_name="D", days=7)
    assert "0.0%" in md, md
    assert "算不出" not in md, md


def test_render_truncates_over_max_rows_with_honest_count() -> None:
    """桶数超 MAX_DIGEST_ROWS → 截断并如实报「仅展示前 N 桶，共 M 桶」，不静默丢行。"""
    rows = [
        {"key": "m" + str(i), "label": "模块" + str(i),
         "values": {"case_count": 1}}
        for i in range(svc.MAX_DIGEST_ROWS + 7)
    ]
    data = {"scanned": len(rows),
            "measures": [{"key": "case_count", "label": "用例数", "kind": "count",
                          "denominator_label": "（计数指标，无分母）"}],
            "rows": rows}
    md = svc.render_email_digest(data, definition_name="D", days=7)
    assert ("仅展示前 " + str(svc.MAX_DIGEST_ROWS) + " 桶") in md, md
    assert ("共 " + str(len(rows)) + " 桶") in md, md


async def test_preview_definition_missing_404(client, make_user) -> None:
    """定义不存在 → 404（与 report_definition_services._get_def 同口径）。"""
    _, h = await make_user("w2-404", admin=True)
    pid = await _proj(client, h, "W2四零四")
    r = await client.get(
        _BASE + "/analysis/report-definitions/does-not-exist/email-preview",
        params={"project_id": pid}, headers=h)
    assert r.status_code == 404, r.text


async def test_preview_non_member_403(client, make_user) -> None:
    """非成员 → 403（ensure_project_access：非成员与不存在同 403）。"""
    boss, h = await make_user("w2-boss", admin=True)
    pid = await _proj(client, h, "W2非成员")
    did = await _mk_def(client, h, pid)
    outsider, oh = await make_user("w2-outsider")
    r = await client.get(
        _BASE + f"/analysis/report-definitions/{did}/email-preview",
        params={"project_id": pid}, headers=oh)
    assert r.status_code == 403, r.text
    assert boss  # 管理员兜底路径在别处覆盖


async def test_preview_content_perm_missing_degrades_200_note(session, monkeypatch) -> None:
    """缺内容位：预览是只读动作，降级 200+note（与 /data 同口径），不 403。

    MEMBER 角色 perms=["*"]，HTTP 腿造不出「有 analysis:read 却缺 functional:case:read」
    的人，故在服务层手搭一个缺内容位的 ctx 直接调服务函数验证降级分支。
    """
    from app.core.service import ServiceCtx
    from app.modules.analysis import report_email_schemas as re_schemas

    definition = ReportDefinition(
        id="def-degrade", project_id="p1", scope="project", name="降级报表",
        dataset="cases", dimensions=[{"field": "module"}],
        measures=["case_count"], chart_type="bar",
        filters=[{"field": "time", "op": "days", "value": 30}])

    async def fake_get_def(db, project_id, definition_id):
        return definition

    monkeypatch.setattr(svc, "_get_def", fake_get_def)

    # is_system_admin=True 只为绕过 ensure_project_access 的成员校验（手搭 ctx 没有真实
    # ProjectMember 行）；perms 不给 "*"，才能真走到缺 functional:case:read 的内容位门。
    ctx = ServiceCtx(entry="http", user_id="u1", db=session, is_system_admin=True,
                     perms={"analysis:read"})  # 有 analysis:read，缺 functional:case:read
    out = await svc.analysis_report_email_preview(
        re_schemas.ReportEmailPreviewIn(project_id="p1", definition_id="def-degrade"), ctx)
    assert out.note, out  # 缺内容位 → 有降级说明
    assert "functional:case:read" in out.note, out
    assert "该报表未出数（非 0）" in out.note, out
    assert out.markdown == "", out  # 没出数就不渲染正文（拿缺权限冒充空集比 403 更坏）


# ── ② 测试发送：stub 诚实是核心（缺省不真发，回执 sent=False，绝不谎称发了）──────────


async def test_test_send_stub_default_does_not_claim_sent(client, make_user, monkeypatch) -> None:
    """缺省（TP_REPORT_EMAIL_STUB 未设）= stub：真发腿一次都不打，回执 sent=False。

    monkeypatch 把 senders.send 换成会记账的替身：stub 下它必须**零调用**——
    「stub 不真发」不能靠回执文案自证，要靠发送器真的没被碰过。
    """
    calls = []

    async def fake_send(channel, markdown, to_addrs=None):
        calls.append(channel)
        return SendResult(ok=True)

    monkeypatch.setattr(senders, "send", fake_send)
    monkeypatch.delenv("TP_REPORT_EMAIL_STUB", raising=False)  # 缺省态

    _, h = await make_user("w2-stub", admin=True)
    pid = await _proj(client, h, "W2stub")
    did = await _mk_def(client, h, pid)
    ch = await _mk_channel(client, h, "W2渠道")
    r = await client.post(
        _BASE + f"/analysis/report-definitions/{did}/email-test-send",
        json={"project_id": pid, "definition_id": did, "channel_ids": [ch]}, headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["stub"] is True, body
    assert len(body["results"]) == 1, body
    res = body["results"][0]
    assert res["sent"] is False, res        # stub 下 sent 恒 False
    assert res["ok"] is False, res           # 没发就不许 ok=True
    assert "stub" in (res["error"] or ""), res  # 回执如实说「stub 模式未真实发送」
    assert calls == [], calls                # 真发腿零调用
    # 正文不许出现「发送成功」四个字（stub 下没有真凭据）。
    assert "发送成功" not in r.text, r.text


async def test_test_send_no_channel_named_honest_receipt(client, make_user, monkeypatch) -> None:
    """未点名渠道 → 一条如实回执（未点名，未发送），不发空消息、不打发送器。"""
    calls = []

    async def fake_send(channel, markdown, to_addrs=None):
        calls.append(channel)
        return SendResult(ok=True)

    monkeypatch.setattr(senders, "send", fake_send)
    _, h = await make_user("w2-nochan", admin=True)
    pid = await _proj(client, h, "W2无名渠道")
    did = await _mk_def(client, h, pid)
    r = await client.post(
        _BASE + f"/analysis/report-definitions/{did}/email-test-send",
        json={"project_id": pid, "definition_id": did, "channel_ids": []}, headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert len(body["results"]) == 1, body
    assert body["results"][0]["sent"] is False, body
    assert "未点名" in (body["results"][0]["error"] or ""), body
    assert calls == [], calls


async def test_test_send_real_leg_when_stub_off(client, make_user, monkeypatch) -> None:
    """一键关闭开关：TP_REPORT_EMAIL_STUB="0" 才走真发腿，回执 sent=True 由替身决定。

    证明开关真的换了一条腿（stub 下零调用、真发腿一次调用），而不是摆设。
    真发腿仍 monkeypatch senders.send（CI 无外网，绝不真打 SMTP）。
    """
    calls = []

    async def fake_send(channel, markdown, to_addrs=None):
        calls.append((channel, markdown))
        return SendResult(ok=True, latency_ms=12)

    monkeypatch.setattr(senders, "send", fake_send)
    monkeypatch.setenv("TP_REPORT_EMAIL_STUB", "0")  # 真发档

    _, h = await make_user("w2-real", admin=True)
    pid = await _proj(client, h, "W2真发")
    did = await _mk_def(client, h, pid)
    ch = await _mk_channel(client, h, "W2真发渠道")
    r = await client.post(
        _BASE + f"/analysis/report-definitions/{did}/email-test-send",
        json={"project_id": pid, "definition_id": did, "channel_ids": [ch]}, headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["stub"] is False, body
    assert len(calls) == 1, calls            # 真发腿一次
    res = body["results"][0]
    assert res["sent"] is True, res          # 真发档 sent=True
    assert res["ok"] is True, res
    # 测试发送的正文必须自带「这是测试」横幅（真发到群里不能冒充真实事件）。
    assert "测试发送" in calls[0][1], calls[0][1]


async def test_test_send_missing_channel_honest_receipt(client, make_user, monkeypatch) -> None:
    """点名的渠道不存在 → 该渠道一条如实回执（渠道不存在），其余照常。"""
    async def fake_send(channel, markdown, to_addrs=None):
        return SendResult(ok=True)

    monkeypatch.setattr(senders, "send", fake_send)
    # 本腿钉的是「点名渠道查无此 id」的回执诚实，与 stub 无关：显式切真发档，
    # 让「在的那条」真的走发送器（替身），sent=True 才是这条腿要钉的对照。
    monkeypatch.setenv("TP_REPORT_EMAIL_STUB", "0")
    _, h = await make_user("w2-miss", admin=True)
    pid = await _proj(client, h, "W2缺渠道")
    did = await _mk_def(client, h, pid)
    ch = await _mk_channel(client, h, "W2在的渠道")
    r = await client.post(
        _BASE + f"/analysis/report-definitions/{did}/email-test-send",
        json={"project_id": pid, "definition_id": did,
              "channel_ids": [ch, "ghost-channel"]}, headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    by_id = {x["channel_id"]: x for x in body["results"]}
    assert by_id["ghost-channel"]["sent"] is False, by_id
    assert "渠道不存在" in (by_id["ghost-channel"]["error"] or ""), by_id
    assert by_id[ch]["sent"] is True, by_id  # 在的那条照常发


async def test_test_send_definition_missing_404(client, make_user) -> None:
    """定义不存在 → 404（外发腿同样先过 _get_def）。"""
    _, h = await make_user("w2-send404", admin=True)
    pid = await _proj(client, h, "W2发四零四")
    r = await client.post(
        _BASE + "/analysis/report-definitions/does-not-exist/email-test-send",
        json={"project_id": pid, "definition_id": "does-not-exist",
              "channel_ids": []}, headers=h)
    assert r.status_code == 404, r.text


async def test_test_send_non_member_403(client, make_user) -> None:
    """非成员 → 403（外发腿同样过 ensure_project_access）。"""
    boss, h = await make_user("w2-sendboss", admin=True)
    pid = await _proj(client, h, "W2发非成员")
    did = await _mk_def(client, h, pid)
    outsider, oh = await make_user("w2-sendoutsider")
    r = await client.post(
        _BASE + f"/analysis/report-definitions/{did}/email-test-send",
        json={"project_id": pid, "definition_id": did, "channel_ids": []}, headers=oh)
    assert r.status_code == 403, r.text
    assert boss


# ── ③ 定时发送（http=None，只经 REGISTRY 派发——与 schedule._fire_report 同形）───────


def _admin_ctx(session):
    """手搭系统管理员 ctx（fire 的 actor 快照在 schedule 侧构造，这里直接给等价 ctx）。"""
    from app.core.service import ServiceCtx

    return ServiceCtx(entry="schedule", user_id="u-admin", db=session,
                     is_system_admin=True, perms={"*"})


async def test_fire_stub_no_channel_honest_receipt(session) -> None:
    """未绑定渠道 → 回执 reason=「未绑定通知渠道」，results 空，不谎称发了。"""
    from app.core.registry import REGISTRY
    from app.modules.analysis import report_email_schemas as re_schemas

    did = "def-fire-1"
    definition = ReportDefinition(
        id=did, project_id="p1", scope="project", name="定时报表",
        dataset="cases", dimensions=[{"field": "module"}],
        measures=["case_count"], chart_type="bar",
        filters=[{"field": "time", "op": "days", "value": 30}])
    session.add(definition)
    await session.commit()

    async def fake_get_def(db, project_id, definition_id):
        return definition

    import pytest as _pt
    monkey = _pt.MonkeyPatch()
    monkey.setattr(svc, "_get_def", fake_get_def)
    try:
        spec = REGISTRY.get("analysis_report_email_send")
        assert spec is not None, "fire 服务未注册（main._SERVICE_MODULES 缺登记？）"
        out = await spec.handler(
            re_schemas.ReportEmailSendIn(
                project_id="p1", definition_id=did, channel_ids=[]), _admin_ctx(session))
    finally:
        monkey.undo()
    assert out.ok is True, out          # 动作跑完了（没发任何渠道）
    assert out.results == [], out
    assert out.reason == "未绑定通知渠道", out
    assert out.stub is True, out


async def test_fire_stub_with_channel_does_not_claim_sent(session, monkeypatch) -> None:
    """定时发送 stub 档：渠道碰过（last_send 落账）但 sent=False、error=stub 文案。

    真发腿零调用——「发送成功」不许在 stub 下出现。
    """
    from app.core.registry import REGISTRY
    from app.modules.analysis import report_email_schemas as re_schemas
    from app.modules.notify.models import NotifyChannel

    calls = []

    async def fake_send(channel, markdown, to_addrs=None):
        calls.append(channel)
        return SendResult(ok=True)

    monkeypatch.setattr(senders, "send", fake_send)
    monkeypatch.delenv("TP_REPORT_EMAIL_STUB", raising=False)

    definition = ReportDefinition(
        id="def-fire-2", project_id="p1", scope="project", name="定时报表2",
        dataset="cases", dimensions=[{"field": "module"}],
        measures=["case_count"], chart_type="bar",
        filters=[{"field": "time", "op": "days", "value": 30}])
    chan = NotifyChannel(name="W2定时渠道", type="WEBHOOK",
                         config={"url": "http://example.invalid/hook"})
    session.add(definition)
    session.add(chan)
    await session.commit()

    async def fake_get_def(db, project_id, definition_id):
        return definition

    monkeypatch.setattr(svc, "_get_def", fake_get_def)
    spec = REGISTRY.get("analysis_report_email_send")
    assert spec is not None
    out = await spec.handler(
        re_schemas.ReportEmailSendIn(
            project_id="p1", definition_id="def-fire-2", channel_ids=[chan.id]),
        _admin_ctx(session))
    assert out.stub is True, out
    assert len(out.results) == 1, out
    assert out.results[0].sent is False, out.results[0]
    assert out.results[0].ok is False, out.results[0]
    assert "stub" in (out.results[0].error or ""), out.results[0]
    assert calls == [], calls
    assert out.ok is True, out  # top-line 只表示「动作跑完」，发没发在 results 里


async def test_fire_content_perm_missing_raises_403(session) -> None:
    """缺内容位：外发腿抛 ApiError(403)，不降级——与预览的只读降级相反。

    schedule 的 try/except 会把这个 ApiError 收成 reason（_fire_report 同口径）。
    """
    from app.core.errors import ApiError
    from app.core.registry import REGISTRY
    from app.core.service import ServiceCtx
    from app.modules.analysis import report_email_schemas as re_schemas

    definition = ReportDefinition(
        id="def-fire-3", project_id="p1", scope="project", name="缺位报表",
        dataset="cases", dimensions=[{"field": "module"}],
        measures=["case_count"], chart_type="bar",
        filters=[{"field": "time", "op": "days", "value": 30}])

    async def fake_get_def(db, project_id, definition_id):
        return definition

    monkey = __import__("pytest").MonkeyPatch()
    monkey.setattr(svc, "_get_def", fake_get_def)
    try:
        spec = REGISTRY.get("analysis_report_email_send")
        # is_system_admin=True 绕过成员校验；perms 不给 "*" 才能真走到内容位门。
        ctx = ServiceCtx(entry="schedule", user_id="u1", db=session, is_system_admin=True,
                         perms={"analysis:update"})  # 有 update，缺 functional:case:read
        with pytest.raises(ApiError) as ei:
            await spec.handler(
                re_schemas.ReportEmailSendIn(
                    project_id="p1", definition_id="def-fire-3", channel_ids=[]), ctx)
    finally:
        monkey.undo()
    assert ei.value.http_status == 403, ei.value
    assert "functional:case:read" in ei.value.message, ei.value


# ── ④ stub 开关本体：_is_stub 只认 "0" 为真发，其余一律 stub ──────────────────────────


def test_is_stub_env_flips(monkeypatch) -> None:
    """缺省/任意非 "0" 值 = stub；仅显式 "0" 走真发腿。"""
    monkeypatch.delenv("TP_REPORT_EMAIL_STUB", raising=False)
    assert svc._is_stub() is True          # 缺省 stub
    monkeypatch.setenv("TP_REPORT_EMAIL_STUB", "1")
    assert svc._is_stub() is True
    monkeypatch.setenv("TP_REPORT_EMAIL_STUB", "yes")
    assert svc._is_stub() is True          # 非 "0" 一律 stub（防手滑写错档）
    monkeypatch.setenv("TP_REPORT_EMAIL_STUB", "0")
    assert svc._is_stub() is False         # 唯一真发档


def test_fmt_rate_and_count_honesty() -> None:
    """_fmt_rate/_fmt_count 的诚实口径：None→算不出、bool 不当数、缺值不显。"""
    assert svc._fmt_rate(None) == "算不出"
    assert svc._fmt_rate(0.0) == "0.0%"
    assert svc._fmt_rate(0.5) == "50.0%"
    assert svc._fmt_count(True) == "1"     # bool 是 int 子类，显式钉住
    assert svc._fmt_count(3) == "3"
    assert svc._fmt_count(2.0) == "2"      # 浮点去尾
    assert svc._fmt_count(2.5) == "2.5"
    assert svc._fmt_count(None) == ""      # 缺值不显


# ── ⑤ D693（缺口 A7）：按报告配置收件人/抄送 ────────────────────────────────────


async def test_recipients_set_then_get_roundtrip(client, make_user) -> None:
    """配置收件人/抄送 → 读回逐字一致；空列表 = 清除（回落渠道 to_addr）。"""
    _, h = await make_user("w2-rcpt", admin=True)
    pid = await _proj(client, h, "W2收件人")
    did = await _mk_def(client, h, pid, name="收件人报表")
    body = {"project_id": pid, "definition_id": did,
            "recipients": ["a@example.com", "b@example.com"], "cc": ["c@example.com"]}
    r = await client.put(
        _BASE + f"/analysis/report-definitions/{did}/email-recipients",
        json=body, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["recipients"] == ["a@example.com", "b@example.com"]
    assert r.json()["cc"] == ["c@example.com"]
    g = await client.get(
        _BASE + f"/analysis/report-definitions/{did}/email-recipients",
        params={"project_id": pid}, headers=h)
    assert g.status_code == 200, g.text
    assert g.json()["recipients"] == ["a@example.com", "b@example.com"]
    assert g.json()["cc"] == ["c@example.com"]
    # 空列表 = 清除
    r2 = await client.put(
        _BASE + f"/analysis/report-definitions/{did}/email-recipients",
        json={"project_id": pid, "definition_id": did, "recipients": [], "cc": []},
        headers=h)
    assert r2.json()["recipients"] == [] and r2.json()["cc"] == []


async def test_recipients_bad_email_422(client, make_user) -> None:
    """坏邮箱在写入口 422 拦下（不等 SMTP 打开后才报错）。"""
    _, h = await make_user("w2-rcpt-bad", admin=True)
    pid = await _proj(client, h, "W2收件人坏")
    did = await _mk_def(client, h, pid, name="坏邮箱报表")
    r = await client.put(
        _BASE + f"/analysis/report-definitions/{did}/email-recipients",
        json={"project_id": pid, "definition_id": did,
              "recipients": ["not-an-email"], "cc": []},
        headers=h)
    assert r.status_code == 422, r.text


async def test_recipients_dedupe_and_trim(client, make_user) -> None:
    """收件人去重（保序）+ 裁空白。"""
    _, h = await make_user("w2-rcpt-dedupe", admin=True)
    pid = await _proj(client, h, "W2收件人去重")
    did = await _mk_def(client, h, pid, name="去重报表")
    r = await client.put(
        _BASE + f"/analysis/report-definitions/{did}/email-recipients",
        json={"project_id": pid, "definition_id": did,
              "recipients": [" a@example.com ", "a@example.com", "b@example.com"], "cc": []},
        headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["recipients"] == ["a@example.com", "b@example.com"]


async def test_fire_injects_recipients_to_addrs(session, monkeypatch) -> None:
    """定时发送把按报告配置的收件人注入 senders.send 的 to_addrs（覆盖渠道 to_addr）。"""
    from app.core.registry import REGISTRY
    from app.modules.analysis import report_email_schemas as re_schemas
    from app.modules.notify.models import NotifyChannel

    did = "def-fire-rcpt"
    definition = ReportDefinition(
        id=did, project_id="p1", scope="project", name="收件人定时报表",
        dataset="cases", dimensions=[{"field": "module"}],
        measures=["case_count"], chart_type="bar",
        filters=[{"field": "time", "op": "days", "value": 30}])
    chan = NotifyChannel(id="ch-rcpt", name="邮箱渠道", type="EMAIL",
                         config={"to_addr": "default@example.com"})
    session.add_all([definition, chan])
    # 预置收件人配置（kv_setting）——Insert 走 execute 不是 session.add
    from datetime import UTC, datetime
    now = datetime.now(UTC).replace(tzinfo=None)
    await session.execute(svc.KV_SETTING.insert().values(
        id="kv-rcpt", key=svc._recipients_key(did),
        value={"recipients": ["to1@example.com"], "cc": ["cc1@example.com"]},
        created_at=now, updated_at=now))
    await session.commit()

    captured: dict = {}

    async def fake_send(channel, markdown, to_addrs=None):
        captured["to_addrs"] = to_addrs
        return SendResult(ok=True)

    monkeypatch.setenv("TP_REPORT_EMAIL_STUB", "0")  # 走真发腿才调 send
    monkeypatch.setattr(senders, "send", fake_send)

    async def fake_get_def(db, project_id, definition_id):
        return definition

    monkey2 = __import__("pytest").MonkeyPatch()
    monkey2.setattr(svc, "_get_def", fake_get_def)
    try:
        spec = REGISTRY.get("analysis_report_email_send")
        assert spec is not None
        out = await spec.handler(
            re_schemas.ReportEmailSendIn(
                project_id="p1", definition_id=did, channel_ids=["ch-rcpt"]),
            _admin_ctx(session))
    finally:
        monkey2.undo()
    assert captured["to_addrs"] == ["to1@example.com", "cc1@example.com"], captured
    assert out.ok is True
