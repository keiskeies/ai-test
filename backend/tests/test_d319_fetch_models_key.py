"""D319：fetch-models 的密钥只跟着它自己的地址走（凭据外送实测）+ 三处写类声明的可达面。

来历：D318 门禁跑 `test_d110_read_perm_write_sentinel` 时照出一条名单外的新增红
（model_provider_fetch_models：POST 形状却声明 `model:cfg:read`）。读函数体时发现的
不是「只读接口用了 POST」，而是一条凭据外送路径：

    # 修之前（逐字）
    if payload.provider_id and not key:
        key = dec_key(库里的 api_key_enc)      # 拿的是 provider_id 那条的密钥
    base = payload.api_base or stored_base     # 地址用的却是调用者传的那个

于是「provider_id 指 A、api_base 指我自己的主机」这一发请求会把 A 的明文密钥送到
攻击者主机上（Authorization: Bearer <明文>）。接口本身还声明成 `:read`。

为什么必须有实测（而不是改完就算）：这条路径此前**零覆盖**——全仓 `grep fetch-models`
只命中前端一个 api 封装。没有测试的凭据路径，和没有这条路径，在证据上是两回事。

变异自证口径（每条都在文件里写明怎么做）：
- 摘掉 `base == stored_base` 这道同主机判定 ⇒ 例 ① 红（外送发生）；
- 把判定写死成 `False`（谁都不给密钥）⇒ 例 ② 红（正当路径也得不到密钥 = 假安全）；
  例 ② 是**正对照**：没有它，「攻击者没收到」可能只是因为我根本没发过请求。
- 把三处 perm 退回 `:read` ⇒ test_d110 的 D319 反向钉红。

可达面如实登记（别把没验证的严重性写进台账）：notify_channel / model_cfg 两张表都没有
project_id，HTTP 侧走 `build_ctx` 的平台分支（非系统管理员只有 auth:*），所以项目角色
今天根本调不到这三条口——本次改动兑现的是**声明诚实**（审计通路 + PLAN 模式门 + 工具面）
与「系统管理员把地址填错也不会把密钥寄出去」，不是「挡住了一个只读角色的越权」。
这条口径由例 ⑤ 钉住：今天打不到，将来有人加了 project_id 载体它就会红。
"""
from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

BASE = "/api/v1"
SECRET = "sk-supersecret-9f3a4b7c"


class ModelHost:
    """假供应商：GET /v1/models 记下 Authorization 并回两份清单（按 host 不同给不同模型 id）。"""

    def __init__(self, model_id: str) -> None:
        self.model_id = model_id
        self.hits: list[dict] = []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):  # noqa: N802
                outer.hits.append({"path": self.path, "auth": self.headers.get("Authorization") or ""})
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps({"data": [{"id": outer.model_id, "owned_by": "x"}]}).encode())

            def log_message(self, *_a):  # 静音
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    @property
    def base(self) -> str:
        return "http://127.0.0.1:" + str(self.server.server_address[1]) + "/v1"

    def stop(self) -> None:
        self.server.shutdown()
        self.server.server_close()


async def _admin(client, make_user, tag):
    _, h = await make_user("d319_" + tag, admin=True)
    return h


async def _provider(client, h, api_base, api_key=SECRET):
    r = await client.post(BASE + "/model-providers",
                          json={"name": "D319 供应商 " + api_base[-6:], "api_base": api_base,
                                "api_key": api_key}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _fetch(client, h, body):
    r = await client.post(BASE + "/model-providers/fetch-models", json=body, headers=h)
    assert r.status_code == 200, r.text   # 拉不到也用 200 + error 字段回话（接口既有口径）
    return r.json()


async def test_off_host_base_does_not_carry_the_stored_key(client, make_user) -> None:
    """① 主案：provider_id 指 A、api_base 指 B ⇒ B 收不到 A 的密钥。变异：删掉同主机判定 ⇒ 本例红。"""
    host_a, host_b = ModelHost("model-from-a"), ModelHost("model-from-b")
    try:
        h = await _admin(client, make_user, "off")
        pid = await _provider(client, h, host_a.base)
        out = await _fetch(client, h, {"provider_id": pid, "api_base": host_b.base})
        assert [i["id"] for i in out["items"]] == ["model-from-b"], out  # 确实打的是 B
        assert host_a.hits == [], "顺带打了 A：外送没修，只是换了个头"
        assert host_b.hits, "B 一次都没收到 = 本例什么都没测"
        auth = host_b.hits[0]["auth"]
        assert SECRET not in auth, "把 A 的密钥寄到了 B：" + auth
        assert auth == "Bearer EMPTY", "不带密钥时按既有口径发 EMPTY，实际 " + repr(auth)
    finally:
        host_a.stop() and host_b.stop()


async def test_same_host_still_gets_the_key_positive_control(client, make_user) -> None:
    """② 正对照：只给 provider_id（地址来自库）⇒ 密钥照发。

    为什么这条必须和 ① 同批写：没有它，① 的「B 没收到」可能只是因为我压根没发请求、
    或捕获写错了。0 未命中与 0 调用点是两份不同的证据。变异：把同主机判定写死成
    False（谁都不给）⇒ 本例红，那叫假安全不叫修好。
    """
    host = ModelHost("model-a")
    try:
        h = await _admin(client, make_user, "pc")
        pid = await _provider(client, h, host.base)
        out = await _fetch(client, h, {"provider_id": pid})
        assert [i["id"] for i in out["items"]] == ["model-a"], out
        assert host.hits[0]["auth"] == "Bearer " + SECRET, host.hits
    finally:
        host.stop()


async def test_trailing_slash_still_counts_as_same_host(client, make_user) -> None:
    """③ 归一化宽容：库里 .../v1、入参 .../v1/ ⇒ 仍是同一主机，密钥照发。

    钉这个不是为了好看：写成 `base == p.api_base` 的「严格版」会把正当编辑路径打断，
    下一个改它的人只会把整道判定删掉——判定得先是可用的，才谈得上在位。
    """
    host = ModelHost("model-a")
    try:
        h = await _admin(client, make_user, "slash")
        pid = await _provider(client, h, host.base)
        await _fetch(client, h, {"provider_id": pid, "api_base": host.base + "/"})
        assert host.hits[0]["auth"] == "Bearer " + SECRET, host.hits
    finally:
        host.stop()


async def test_unknown_provider_id_sends_no_stored_key(client, make_user) -> None:
    """④ provider_id 查不到 ⇒ 没有任何库里密钥可发；显式 api_key 仍按入参走（编辑未存盘的场景）。"""
    host = ModelHost("model-b")
    try:
        h = await _admin(client, make_user, "miss")
        out = await _fetch(client, h, {"provider_id": "no-such-provider", "api_base": host.base})
        assert host.hits[0]["auth"] == "Bearer EMPTY", host.hits
        assert out["items"], "没密钥也要把结果回给人，不许静默空清单"
        out2 = await _fetch(client, h, {"provider_id": "no-such-provider", "api_base": host.base,
                                        "api_key": "sk-form-draft"})
        assert out2["items"] and host.hits[1]["auth"] == "Bearer sk-form-draft", host.hits
    finally:
        host.stop()


async def test_three_endpoints_are_reachable_only_by_platform_admins(client, make_user) -> None:
    """⑤ 可达面如实钉：这三条口的表都没有 project_id ⇒ 平台位（非系统管理员只有 auth:*）。

    这条**不是**「改完才成立」的门禁：改之前项目角色同样是 403（perm 先于查库挡下）。
    它钉的是另一件事——D109/D319 的严重性口径。哪天有人给这些 payload 加了 project_id
    载体（于是项目角色进得来），本例红，就得重新判一次「只读角色能不能触发外呼」。
    """
    from tests.test_registry import make_user_named

    h = await _admin(client, make_user, "reach")
    pid = (await client.post(BASE + "/projects", json={"name": "d319_reach"}, headers=h)).json()["id"]
    hs = await make_user_named(client, h, pid, "d319_ro", "READONLY")
    _u, h_plain = await make_user("d319_plain")
    calls = [
        (BASE + "/notify-channels/whatever/test", {}),
        (BASE + "/model-cfgs/whatever/probe", {}),
        (BASE + "/model-providers/fetch-models", {"api_base": "http://127.0.0.1:9/v1"}),
    ]
    for hh, label in ((hs, "项目 READONLY"), (h_plain, "无角色登录用户")):
        for url, body in calls:
            r = await client.post(url, json=body, headers=hh)
            assert r.status_code == 403 and r.json()["code"] == "insufficient_permission", (
                label + " 打 " + url + " 回了 " + str(r.status_code) + "："
                "平台级资源的项目载体若被打开，只读角色的外呼面就得重新裁决")
    # 系统管理员三条都打得通（否则上面的 403 只是「全都打不通」的同义反复）
    assert (await client.post(calls[2][0], json=calls[2][1], headers=h)).status_code == 200

async def test_get_route_that_seeds_a_row_actually_writes(client, make_user) -> None:
    """⑥ D319 第四道闸的证据：GET /templates 挂着 :read + effect=read，却真会插一行。

    为什么单独立一条：D110 原有三闸都从「HTTP 形状」或「effect 声明」出发，
    GET + effect=read 这个组合两条都不查——而 GET 的路由投影恰恰**不落审计**
    （core/service.py 只对 body 方法落行）。所以这类口是闸的结构性盲区，
    要钉住就得先看函数体。本例把「读口会写库」从代码判断升级成实测：
    READONLY 成员一次 GET 之后，project_template 多出一行 internal=True。

    裁定（写进 D110 白名单，不是豁免而是如实登记）：这是「首次访问自动补系统默认模板」
    的懒建引导（description 自述），挡住它等于让只读角色连模板列表都打不开。
    引导行不是用户动作，因此不落审计这条可接受；但**必须可见**——闸的名单里要有名字。
    """
    from sqlalchemy import func, select

    from app.modules.project_meta.models import ProjectTemplate
    from tests.test_registry import make_user_named

    h = await _admin(client, make_user, "seed")
    pid = (await client.post(BASE + "/projects", json={"name": "d319_seed"}, headers=h)).json()["id"]
    hs = await make_user_named(client, h, pid, "d319_seed_ro", "READONLY")

    async def count() -> int:
        from app.core.db import get_sessionmaker

        async with get_sessionmaker()() as s:
            return int((await s.execute(
                select(func.count()).select_from(ProjectTemplate)
                .where(ProjectTemplate.project_id == pid))).scalar_one())

    assert await count() == 0, "起点必须干净：这条断言就是「后来那行是这次 GET 写的」的分母"
    r = await client.get(BASE + "/templates", params={"project_id": pid, "scene": "bug"}, headers=hs)
    assert r.status_code == 200, r.text
    assert r.json()["items"][0]["internal"] is True
    assert await count() == 1, (
        "只读角色的 GET 之后没多出行：要么懒建已被改成别处，要么本例什么都没测——"
        "请回 D110 白名单摘掉 project_template_list 并说明现在由谁建默认模板")
