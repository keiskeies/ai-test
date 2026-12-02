"""D367 写侧门的行为腿（口径＝台账 §206.4，静态词法腿在 `test_d367_ident_lexeme_parity.py`）。

钉的契约：

1. **范围按「渲染器走得到」算**：`execution/core.py:115` 对整棵 request 做 `render_deep`，
   所以 url / params / headers / body.content / **断言的 path 与脚本正文** 一处不落。
   卡上那条「断言算不算在受门子树内」的待定，在这里按证据裁定：**算**（判据腿 T4/T5）。
2. **只管写入侧**（§206.4 第 1 项）：执行期语义一个字不动。库里已有的 `${a-b}`
   （经 ORM 直写、不经 schema）跑起来照旧原样发出 ⇒ T7 钉住，别把门当执行期修复。
3. **文案不撒谎**（§206.4 第 3 项）：`${{json}}` 宽尺读到的是截断串 `${{json}`，
   报错必须引用用户真写的配平串，并说清是嵌套花括号 ⇒ T2。
4. **不许例外名单**：`${__UUID}` 放行是 IDENT 词法的自然结果，不是白名单条目 ⇒ T3
   （静态反证在 `.tmp/d367_wide_probe.py`：摘掉权威核心的下划线后它必须转拦下）。
5. **字典的键不进门**：`render_deep` 只替换值 ⇒ T6 里 `${a-b}` 当键必须照旧存得下来；
   把它也拦了就是门超出了渲染器的覆盖面（假 422 比漏拦更难查）。
6. **创建口与覆盖口同门**：覆盖层按键合并进定义后走同一条执行链 ⇒ T8，否则 PATCH 是绕道。

【不证明什么】三个前端抄本（`adb/commands.ts` 等）的同步归 S3；`variables` 各层的键形归 D353。
"""
from __future__ import annotations

import httpx
from fastapi import FastAPI, Request

from app.modules.execution.core import run_api

_BASE = "/api/v1"


def _make_target():
    app = FastAPI()

    @app.api_route("/echo/{rest:path}", methods=["GET", "POST"])
    async def echo(request: Request, rest: str):
        return {"url": str(request.url), "path": rest, "query": dict(request.query_params),
                "headers": dict(request.headers)}

    return app


TR = httpx.ASGITransport(app=_make_target())


async def _def(client, h, pid: str, request: dict, *, name: str = "写侧门"):
    """原始 Response：钉 422 的腿要 status_code 与 text，不能被 json 化掉。"""
    return await client.post(_BASE + "/api-definitions", json={
        "project_id": pid, "name": name, "method": "GET", "path": "/echo/x",
        "request": {"method": "GET", **request}}, headers=h)


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


# —— T1：url / params / headers / body.content 四个落点逐个点名到字段 ——

async def test_t1_url_placeholder_rejected(client, session, make_user) -> None:
    _, h = await make_user("d367a", admin=True)
    pid = await _proj(client, h, "D367写侧")
    r = await _def(client, h, pid, {"url": "http://t/echo/x?${a-b}"})
    assert r.status_code == 422, f"`${{a-b}}` 存进 url 应 422，实得 {r.status_code}: {r.text}"
    # 点名到字段路径，而不是只说「请求不合法」：报错得让人知道改哪一格
    assert "request.url" in r.text, r.text
    assert "${a-b}" in r.text and "变量名只能是" in r.text, r.text


async def test_t1b_params_headers_body_each_named(client, session, make_user) -> None:
    _, h = await make_user("d367b", admin=True)
    pid = await _proj(client, h, "D367写侧")
    cases = [
        ({"url": "http://t/echo/x", "params": [["k", "${a.b}"]]}, "request.params[0]"),
        ({"url": "http://t/echo/x", "headers": [["X-A", "${1a}"]]}, "request.headers[0]"),
        ({"url": "http://t/echo/x", "body": {"type": "text", "content": "v=${a:-默认}"}},
         "request.body.content"),
    ]
    for req, want in cases:
        r = await _def(client, h, pid, req)
        assert r.status_code == 422, f"{req} 应 422，实得 {r.status_code}: {r.text}"
        assert want in r.text, f"报错没点到 {want}：{r.text}"


# —— T2：配平串，不是截断串 ——

async def test_t2_nested_braces_quotes_the_balanced_span(client, session, make_user) -> None:
    _, h = await make_user("d367c", admin=True)
    pid = await _proj(client, h, "D367写侧")
    r = await _def(client, h, pid, {"url": "http://t/echo/x",
                                    "body": {"type": "text", "content": '{"a": ${{json}}}'}})
    assert r.status_code == 422, r.text
    # 引用段**恰好**在 `（` 处结束 ⇒ 既是配平串（不是宽尺的截断串 `${{json}`），
    # 也不是「一路取到结尾」那种更长的切片（会带上门禁自己加的 `}'`）。一个期望一种写法。
    assert "${{json}}（" in r.text, f"引用段边界不对（既没截断也没配平）：{r.text}"
    assert "嵌套/多重花括号" in r.text, r.text


# —— T3：`${__UUID}` 放行，且放行的是词法而不是名单 ——

async def test_t3_dunder_uuid_still_storable(client, session, make_user) -> None:
    _, h = await make_user("d367d", admin=True)
    pid = await _proj(client, h, "D367写侧")
    r = await _def(client, h, pid, {"url": "http://t/echo/x?id=${__UUID}"})
    assert r.status_code == 201, f"`${{__UUID}}` 是合法 IDENT，不许拦：{r.status_code} {r.text}"
    assert r.json()["request"]["url"].endswith("id=${__UUID}"), r.text
    # D353 起：带括号的函数调用是渲染器认得的形状（注册求值 / 未注册 UnknownFunc / 参数错
    # FuncArgs，都落在渲染器接得住的范围内），写侧门放行、注册与否归运行期——与「未定义变量
    # 照存、运行期才 422」同一口径。改用独立名字，避免撞「接口名已存在」的 409 盖住形状判定。
    r2 = await _def(client, h, pid, {"url": "http://t/echo/x?id=${__uuid()}"}, name="写侧门·函数")
    assert r2.status_code == 201, f"`${{__uuid()}}` 是渲染器认得的形状，应放行：{r2.status_code} {r2.text}"
    assert r2.json()["request"]["url"].endswith("id=${__uuid()}"), r2.text


# —— T4/T5：断言在受门子树内（render_deep 走得到就算）——

async def test_t4_assertion_fields_are_in_the_gated_subtree(client, session, make_user) -> None:
    _, h = await make_user("d367e", admin=True)
    pid = await _proj(client, h, "D367写侧")
    r = await _def(client, h, pid, {
        "url": "http://t/echo/x",
        "assertions": [{"type": "json_path_equals", "path": "$.a${b-c}", "expected": 1}]})
    assert r.status_code == 422, f"断言 path 里的 `${{b-c}}` 会被渲染器原样发出，存进来＝静默错：{r.text}"
    assert "request.assertions[0]" in r.text, r.text


async def test_t5_script_body_is_in_the_gated_subtree(client, session, make_user) -> None:
    _, h = await make_user("d367f", admin=True)
    pid = await _proj(client, h, "D367写侧")
    r = await _def(client, h, pid, {
        "url": "http://t/echo/x",
        "assertions": [{"type": "script", "code": "ok = ctx['x'] == '${x-y}'"}]})
    assert r.status_code == 422, f"脚本正文同样直达 render_deep：{r.text}"
    assert "request.assertions[0]" in r.text, r.text


# —— T6：合法形状原样往返 + 字典的键不进门 ——

async def test_t6_legal_shapes_round_trip_and_dict_keys_are_out_of_scope(
    client, session, make_user
) -> None:
    _, h = await make_user("d367g", admin=True)
    pid = await _proj(client, h, "D367写侧")
    r = await _def(client, h, pid, {
        "url": "http://t/echo/x?t=${token}",
        "params": [["k", "${_priv}-${a_b9}"]],
        # 键里的 `${…}` 是字面量：render_deep 只替换值 ⇒ 拦它就是超出渲染器覆盖面的假 422
        "auth": {"type": "basic", "config": {"${a-b}": "v"}},
    })
    assert r.status_code == 201, f"合法形状被拦死：{r.status_code} {r.text}"
    got = r.json()["request"]
    assert got["url"] == "http://t/echo/x?t=${token}", got
    assert got["params"] == [["k", "${_priv}-${a_b9}"]], got
    assert got["auth"]["config"] == {"${a-b}": "v"}, "门改写了字典键（它不该碰键）"
    # 半个花括号不是占位符：宽尺抓不到它，也不该被顺带拦下（`${token}` 缺右括号那一半）
    r2 = await _def(client, h, pid, {"url": "http://t/echo/x?s=${token"}, name="写侧门2")
    assert r2.status_code == 201, f"没有右括号就不是变量：{r2.status_code} {r2.text}"


# —— T7：执行期语义一个字不动（§206.4 第 1 项的反面取证）——

async def test_t7_execution_semantics_unchanged() -> None:
    """库里已有的 `${a-b}`（不经 schema 的通道写进去）跑起来仍原样发出。

    这条腿故意绕过 pydantic 直接喂 dict 给 `run_api`：它钉的是「门只加在写入侧」。
    如果哪天有人把校验挪进 `render`，这条会红——那时该问的是「存量数据怎么办」，
    而不是把这条改成期望 422。
    """
    res = await run_api({"method": "GET", "url": "http://t/echo/x?q=${a-b}",
                         "params": [], "headers": [], "assertions": []},
                        transport=TR)
    assert res.ok, res.error
    assert "${a-b}" in (res.body_text or ""), f"执行期语义被改了（本该原样发出）：{res.body_text}"


# —— T8：覆盖口同门（PATCH 不是绕道）——

async def test_t8_case_overlay_uses_the_same_gate(client, session, make_user) -> None:
    _, h = await make_user("d367h", admin=True)
    pid = await _proj(client, h, "D367写侧")
    d = await _def(client, h, pid, {"url": "http://t/echo/x"})
    assert d.status_code == 201, d.text
    c = await client.post(_BASE + "/api-cases", json={
        "project_id": pid, "definition_id": d.json()["id"], "name": "覆盖用例"}, headers=h)
    assert c.status_code == 201, c.text
    cid = c.json()["id"]
    r = await client.patch(_BASE + "/api-cases/" + cid, json={
        "project_id": pid, "case_id": cid,
        "request": {"headers": [["X-A", "${a-b}"]]}}, headers=h)
    assert r.status_code == 422, f"覆盖层绕过写侧门：{r.status_code} {r.text}"
    assert "overlay.headers[0]" in r.text, r.text
    # 覆盖层的合法覆盖不受影响（门不是把覆盖功能一起禁了）
    r2 = await client.patch(_BASE + "/api-cases/" + cid, json={
        "project_id": pid, "case_id": cid,
        "request": {"headers": [["X-A", "${token}"]]}}, headers=h)
    assert r2.status_code == 200, f"合法覆盖被误拦：{r2.status_code} {r2.text}"


# —— T9：`Extractor.var` 用共享门之后，文案带调用方给的前缀（证明不是本地第二份实现）——

async def test_t9_extractor_var_uses_the_shared_authority(client, session, make_user) -> None:
    _, h = await make_user("d367i", admin=True)
    pid = await _proj(client, h, "D367写侧")
    d = await _def(client, h, pid, {"url": "http://t/echo/x"})
    assert d.status_code == 201, d.text
    r = await client.post(_BASE + "/api-cases", json={
        "project_id": pid, "definition_id": d.json()["id"], "name": "提取器",
        "extractors": [{"var": "a-b", "expr": "$.t"}]}, headers=h)
    assert r.status_code == 422, r.text
    # `提取器变量名` 这个前缀只在消费方出现一次：它在文案里 ⇒ 走的是 check_var_name(where=...)
    assert "提取器变量名只能是" in r.text, r.text
