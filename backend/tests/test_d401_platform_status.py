"""D401 执行机自检端点 `GET /adb-platform/status`（假 adb，不碰真机）。

这个端点是"坏消息通道"，所以测试的重心不在顺利路径，而在**每种坏情况各说一句不同的话**：
adb 没装、TP_ADB_PATH 指错、mdns 不通、版本读不出——四种都必须能区分。全绿路径反而只有一条
断言（无 error 级 hint）。理由：自检页唯一被使用的时刻就是环境坏了的时候，说不出差别等于没做。

每条阴性都配同命名空间的阳性对照（本仓红线）：断言"没有 adbkey_missing"之前，先在同一份
桩上证明"桩关掉它就确实出现"。

密钥口径（D408-a）用两条钉：整份响应里 grep 不到 `PRIVATE KEY` 这类密钥字节，
且出参模型压根没有能装内容的字段（只两个布尔 + 目录路径）。护栏在数据结构上，不在小心上。
"""
from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from app.core.config import get_settings

_VERSION_37 = {"client": "1.0.41", "platform_tools": "37.0.0-14910828"}
_VERSION_29 = {"client": "1.0.41", "platform_tools": "29.0.6-5928212"}
_MDNS_OK = {"check_ok": True, "services": [{"instance": "Pixel-7", "host": "192.168.1.23", "port": 42611}]}
_MDNS_DOWN = {"check_ok": False, "services": []}


@pytest.fixture()
def fake_adb(request):
    """假 adb + 可注入的凭据桩；参数化传 mdns 形状。"""
    import app.shared.adb_host as adb_host
    from scripts.fake_device import FakeDeviceManager

    mgr = FakeDeviceManager()
    mgr.with_device(serial="192.168.1.50:5555")
    s = get_settings()
    old = (s.adb_path, s.adb_server_host, s.adb_server_port)
    s.adb_path, s.adb_server_host, s.adb_server_port = str(mgr.adb()), "", 0
    os.environ["FAKE_ADB_STATE"] = str(mgr.state_path)
    mdns = getattr(request, "param", _MDNS_OK)
    mgr.set_state({"version": _VERSION_37, "mdns": mdns})
    mgr.clear_calls()

    # 凭据存在性打桩（默认两个都在）。不在 fake_adb 里造真文件：往业主机器的 ~/.android
    # 写文件是改别人的环境，而门禁不该依赖它。桩只覆盖布尔来源，路径仍走真实解析。
    real_exists = adb_host.file_exists
    present = {"adbkey", "adb_known_hosts.pb"}

    def _stub(name: str) -> bool:
        return name in present

    adb_host.file_exists = _stub
    try:
        yield _Ctx(mgr, present)
    finally:
        adb_host.file_exists = real_exists
        s.adb_path, s.adb_server_host, s.adb_server_port = old


class _Ctx:
    """把"凭据在不在"做成可拨开关，测试里一行就能翻面做阳性对照。"""

    def __init__(self, mgr, present: set[str]) -> None:
        self.mgr = mgr
        self.present = present

    def without(self, *names: str) -> None:
        self.present -= set(names)

    def state(self, **kw) -> None:
        self.mgr.set_state(kw)


async def _status(client, h, pid, **params):
    r = await client.get("/api/v1/adb-platform/status",
                         params={"project_id": pid, **params}, headers=h)
    return r


async def _pid(client, make_user, tag: str):
    _, h = await make_user("pfadmin" + tag)
    pid = (await client.post("/api/v1/projects", json={"name": "pfp" + tag}, headers=h)).json()["id"]
    return h, pid


def _codes(body: dict) -> set[str]:
    return {x["code"] for x in body["hints"]}


# ── 顺利路径：本机实测三个值都能从假机复现 ────────────────────────────────

async def test_status_reports_versions_and_caps(client, make_user, fake_adb) -> None:
    """37.0.0 → pt_gte_30/37 真、pair_cli 可用、mDNS 可用、无 error 级结论。

    计划 §11 批 A 的验收判据就是这三个读数（本机真 adb 恰好是 1.0.41 / 37.0.0），
    假机把同一份版本喂进来，读数必须一致——否则自检页在真机上说的话没人验证过。
    """
    h, pid = await _pid(client, make_user, "A")
    r = await _status(client, h, pid)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["probed"] is True
    assert body["version"]["client"] == "1.0.41"
    assert body["version"]["platform_tools"] == "37.0.0"
    assert body["pt_gte_30"] is True
    assert body["host_caps"]["pair_cli"] is True
    assert body["host_caps"]["mdns"] is True
    assert body["host_caps"]["adb_wifi2_auto_reconnect"] is True
    assert body["mdns_services_count"] == 1, "清单里那一台要数得出来"
    assert body["ok"] is True
    assert "adb_missing" not in _codes(body)


async def test_status_pt_below_30_says_pair_unavailable(client, make_user, fake_adb) -> None:
    """PT 29 → pt_gte_30=False 且给 pair_cli_unavailable：这是"知道它老"，不是"读不出"。

    与下一条（版本读不出 → None）是两条不同的话。合成一条会让自检页对读不出的机器
    说"你的版本太老"，那是冤枉。
    """
    fake_adb.state(version=_VERSION_29, mdns=_MDNS_OK)
    h, pid = await _pid(client, make_user, "B")
    body = (await _status(client, h, pid)).json()
    assert body["pt_gte_30"] is False
    assert body["host_caps"]["pair_cli"] is False
    assert "pair_cli_unavailable" in _codes(body)


async def test_status_unreadable_version_is_unknown_not_false(client, make_user, fake_adb) -> None:
    """`adb version` 只给第一行 → 三态 None + version_unreadable，且**不**报 pair_cli_unavailable。

    桩刻意写 `"platform_tools": None`（显式缺行）而不是省略键：省略键在 fake 里是"用默认值"，
    测的就不是读不出了。这一层区别在上一条红过——第一版这里写的正是省略键，
    `pt_gte_30 is None` 因此是**恒真断言**（服务当时压根没赋值），绿得毫无意义。
    """
    fake_adb.state(version={"client": "1.0.41", "platform_tools": None}, mdns=_MDNS_OK)
    h, pid = await _pid(client, make_user, "C")
    body = (await _status(client, h, pid)).json()
    assert body["version"]["platform_tools"] is None
    assert body["pt_gte_30"] is None, "读不出必须 None，塌成 False 就是替机器编结论"
    assert "version_unreadable" in _codes(body)
    assert "pair_cli_unavailable" not in _codes(body)


@pytest.mark.parametrize("fake_adb", [_MDNS_DOWN], indirect=True)
async def test_status_mdns_down_says_unavailable(client, make_user, fake_adb) -> None:
    """mdns check rc=1 → mdns_unavailable + host_caps.mdns=False，且条数不报（噪声）。"""
    h, pid = await _pid(client, make_user, "D")
    body = (await _status(client, h, pid)).json()
    assert body["mdns_check"]["ok"] is False
    assert body["host_caps"]["mdns"] is False
    assert "mdns_unavailable" in _codes(body)
    assert "mdns_available_no_services" not in _codes(body)
    assert body["mdns_services_count"] == 0


@pytest.mark.parametrize("fake_adb", [{"check_ok": True, "services": []}], indirect=True)
async def test_status_mdns_up_but_empty(client, make_user, fake_adb) -> None:
    """发现层通但零服务 → info 级 mdns_available_no_services。

    数数的域是"数据行"：fake 空清单也给表头 + 空行，按非空行计数会恒得 1，
    界面就成了"发现到 1 台"——这条钉住的是那个 off-by-one。
    """
    h, pid = await _pid(client, make_user, "E")
    body = (await _status(client, h, pid)).json()
    assert body["mdns_services_count"] == 0, "表头与空行不算服务"
    assert "mdns_available_no_services" in _codes(body)
    assert "mdns_unavailable" not in _codes(body)


# ── 坏配置：各说一句不同的话，都不许 500 ─────────────────────────────────

async def test_status_explicit_adb_path_broken_is_hint_not_500(client, make_user, fake_adb) -> None:
    """TP_ADB_PATH 指到不存在的文件 → 200 + adb_path_config_broken(error)，不是 500。

    resolver 对显式配置失效是响亮抛 RuntimeError（D158 的口径），自检页 catch 它转成结论：
    「这台机器要管设备却配错 adb」正是自检页存在的意义，抛成 500 就白做了。
    """
    get_settings().adb_path = "definitely/not/here/adb.exe"
    h, pid = await _pid(client, make_user, "F")
    r = await _status(client, h, pid)
    assert r.status_code == 200, r.text
    body = r.json()
    assert "adb_path_config_broken" in _codes(body)
    assert body["ok"] is False
    assert body["probed"] is False, "没起子进程就别自称探过"


async def test_status_adb_missing_is_hint_not_500(client, make_user, fake_adb, monkeypatch) -> None:
    """adb 完全找不到（PATH/SDK 全空）→ adb_missing + 安装指引。

    与上一条的区别必须存在：配置指错要说"你配的路径不存在"，没装要说"去装 platform-tools"。
    合成一句，运维就分不清是改配置还是装东西。
    """
    get_settings().adb_path = ""
    monkeypatch.setenv("PATH", "")
    monkeypatch.delenv("ANDROID_HOME", raising=False)
    monkeypatch.delenv("ANDROID_SDK_ROOT", raising=False)
    monkeypatch.setenv("ProgramFiles", str(fake_adb.mgr.root / "nope"))
    monkeypatch.setenv("LOCALAPPDATA", str(fake_adb.mgr.root / "nope"))
    monkeypatch.setenv("USERPROFILE", str(fake_adb.mgr.root / "nope"))
    monkeypatch.setenv("HOME", str(fake_adb.mgr.root / "nope"))
    h, pid = await _pid(client, make_user, "G")
    body = (await _status(client, h, pid)).json()
    assert "adb_missing" in _codes(body)
    assert body["adb_path"] is None
    assert body["ok"] is False


async def test_status_probe_false_starts_no_subprocess(client, make_user, fake_adb) -> None:
    """probe=false → 零次 adb 调用，能力位保持未知。

    这条是"页面别把机器拖死"的门：adb 卡住的机器上，自检页每次刷新都起三个子进程会越刷越糟。
    """
    h, pid = await _pid(client, make_user, "H")
    fake_adb.mgr.clear_calls()
    body = (await _status(client, h, pid, probe="false")).json()
    assert fake_adb.mgr.calls() == [], "probe=false 不该起任何 adb 子进程"
    assert body["probed"] is False
    assert body["pt_gte_30"] is None
    assert body["mdns_check"] is None
    # 配置面照样给（这三项不需要子进程）：路径、端点、凭据存在性。
    assert body["adb_path"]
    assert body["credentials"]["adbkey"] is True


# ── D408-a：凭据只报存在性 ───────────────────────────────────────────────

async def test_status_credentials_are_booleans_only(client, make_user, fake_adb) -> None:
    """两个布尔都在，且整份响应里没有任何密钥字节。

    正向对照在下一条（关掉桩 → 布尔翻 false + 出 hint）。这一条只钉"结构上装不下内容"：
    credentials 只有 adbkey/known_hosts/dir 三个键，dir 是目录不是密钥。
    """
    h, pid = await _pid(client, make_user, "I")
    body = (await _status(client, h, pid)).json()
    assert set(body["credentials"]) == {"adbkey", "known_hosts", "dir"}
    assert body["credentials"]["adbkey"] is True
    assert body["credentials"]["known_hosts"] is True
    blob = str(body)
    for leak in ("PRIVATE KEY", "BEGIN ", "adbkey="):
        assert leak not in blob, f"响应里出现可疑片段 {leak!r}"


async def test_status_missing_adbkey_hint(client, make_user, fake_adb) -> None:
    """桩关掉 adbkey → 布尔 false + adbkey_missing（上一条的阳性对照）。"""
    fake_adb.without("adbkey")
    h, pid = await _pid(client, make_user, "J")
    body = (await _status(client, h, pid)).json()
    assert body["credentials"]["adbkey"] is False
    assert body["credentials"]["known_hosts"] is True
    assert "adbkey_missing" in _codes(body)
    assert "known_hosts_missing" not in _codes(body)


async def test_status_missing_known_hosts_hint(client, make_user, fake_adb) -> None:
    """只有配对台账缺 → 只说 known_hosts_missing。

    两个布尔各说一件事：没私钥＝这台机器从没跑过 adb；没台账＝跑过但没配过 Android 11+ 设备。
    混成"凭据缺失"会让人去查错的东西。
    """
    fake_adb.without("adb_known_hosts.pb")
    h, pid = await _pid(client, make_user, "K")
    body = (await _status(client, h, pid)).json()
    assert body["credentials"]["known_hosts"] is False
    assert "known_hosts_missing" in _codes(body)
    assert "adbkey_missing" not in _codes(body)


# ── D409-b：端点回显 ─────────────────────────────────────────────────────

async def test_status_echoes_effective_endpoint(client, make_user, fake_adb) -> None:
    """未配置说"未配置"，配置后回显真实端点且 configured=true。

    两半在同一测试里是有意的：只测配置态，实现把"未配置"谎报成 127.0.0.1:5037 也不会红。
    """
    h, pid = await _pid(client, make_user, "L")
    body = (await _status(client, h, pid)).json()
    assert body["server_endpoint_configured"] is False
    assert "5037" not in body["server_endpoint"]
    assert "server_endpoint_default" in _codes(body)
    assert fake_adb.mgr.calls(), "默认态也该探过（有调用可查）"
    for c in fake_adb.mgr.calls():
        assert c["server"] is None, "未配置时不该下发端点"

    get_settings().adb_server_port = 5038
    fake_adb.mgr.clear_calls()
    body2 = (await _status(client, h, pid)).json()
    assert body2["server_endpoint_configured"] is True
    assert body2["server_endpoint"] == "127.0.0.1:5038"
    assert "server_endpoint_configured" in _codes(body2)
    for c in fake_adb.mgr.calls():
        assert c["server"] == {"host": "127.0.0.1", "port": "5038"}, c["argv"]


# ── 权限面 ───────────────────────────────────────────────────────────────

async def test_status_requires_project_membership(client, make_user) -> None:
    """非成员带别人的 project_id → 403（执行机信息不给无关的人）。

    这条不需要 adb：门的判定点在取数之前，所以它同时钉住"门在探活之前"——
    非成员不该用一次请求换来三个子进程。
    """
    _, h_outsider = await make_user("pfout")
    h_owner, pid = await _pid(client, make_user, "M")
    assert (await _status(client, h_owner, pid)).status_code == 200
    r = await _status(client, h_outsider, pid)
    assert r.status_code == 403
    assert r.json()["code"] == "forbidden"


async def test_status_readonly_role_can_read_and_route_is_get_only(client, app, make_user, fake_adb) -> None:
    """只读角色能读自检，且这个端点只有 GET 一条路。

    两条断言各挡一种走样：① 权限位挂错（比如误用 create 位）时只读角色会 403，设备页的
    自检入口对普通成员就成了死链；② 若日后有人给它加 POST 写入口，它就不再是"只读自检"，
    而 D408-a 的"不回显内容"承诺是靠只读撑着的。
    """
    h, pid = await _pid(client, make_user, "N")
    member, hm = await make_user("pfmember")
    r = await client.put(f"/api/v1/projects/{pid}/members/{member.id}",
                         json={"role_code": "READONLY"}, headers=h)
    assert r.status_code in (200, 201), r.text
    got = await client.get("/api/v1/adb-platform/status", params={"project_id": pid}, headers=hm)
    assert got.status_code == 200, got.text

    paths = app.openapi()["paths"]
    item = paths.get("/api/v1/adb-platform/status")
    assert item is not None, sorted(p for p in paths if "adb" in p)
    assert list(item) == ["get"], f"自检端点只能有 GET：{list(item)}"


# ── 真机一致性（计划 §11 批次 A 的验收句：本机实测可复现）────────────────────
# 上面的全绿路径吃的是假 adb，它证明的是"我们会说这句话"；这一条证明的是
# "这台机器上这句话是真的"。判据不能由被检方提供：测试自己跑一次 `adb version`
# 并用**独立写法的正则**读数，再断言端点报的结构化字段与之一致。
# 没有真 adb 的机器（CI 容器）跳过，而不是放宽成"随便报什么都算对"。

_REAL_ADB_RE = re.compile(r"^Version\s+(\d+)\.", re.M)


def _real_adb() -> str | None:
    """真实 adb：优先 PATH，其次本机 SDK 常见落点（与 adb_path 的规则同集但独立实现）。"""
    found = shutil.which("adb")
    if found:
        return found
    roots = []
    for var in ("ANDROID_HOME", "ANDROID_SDK_ROOT"):
        if os.environ.get(var):
            roots.append(Path(os.environ[var]))
    local = os.environ.get("LOCALAPPDATA")
    if sys.platform == "win32" and local:
        roots.append(Path(local) / "Android" / "Sdk")
    roots.append(Path.home() / "Android" / "Sdk")
    for root in roots:
        for rel in ("platform-tools/adb.exe", "platform-tools/adb"):
            p = root / rel
            if p.is_file():
                return str(p)
    return None


@pytest.mark.skipif(_real_adb() is None, reason="这台机器没有真 adb，一致性无从对照")
async def test_status_agrees_with_real_adb(client, make_user, monkeypatch) -> None:
    """端点报的版本/闸门/凭据 = 真机事实（不是假 adb 剧本，也不是前端自己脑补）。

    本机 2026-12-06 实测：`1.0.41` / `37.0.0-14910828`、`mdns check` rc=0、
    `~/.android/` 下 adbkey 与 adb_known_hosts.pb 都在——这正是计划 §11 那句验收的出处。
    """
    exe = _real_adb()
    assert exe
    # 关键：这条**不挂 fake_adb fixture**，且把配置面清空让 resolver 走 PATH/SDK 自动查找
    # （= 用户"什么都没配"的真实形态）。settings 是 lru_cache 单例，必须还原，
    # 否则泄漏的 adb_path 会让后面每条测试都打到真机。
    s = get_settings()
    monkeypatch.setattr(s, "adb_path", "")
    monkeypatch.setattr(s, "adb_server_host", "")
    monkeypatch.setattr(s, "adb_server_port", 0)
    raw = subprocess.run([exe, "version"], capture_output=True, text=True, timeout=15).stdout
    real_pt = _REAL_ADB_RE.search(raw)
    assert real_pt, raw
    h, pid = await _pid(client, make_user, "REAL")
    body = (await _status(client, h, pid)).json()

    assert body["probed"] is True, body
    assert body["adb_path"] and Path(body["adb_path"]).is_file(), body["adb_path"]
    assert body["adb_path_source"] in ("PATH", "Android SDK"), body["adb_path_source"]
    # 结构化字段必须与独立读数一致：闸门不是我们对着版本号猜的漂亮话
    assert body["version"]["platform_tools"].startswith(real_pt.group(1) + "."), body["version"]
    assert body["pt_gte_30"] is (int(real_pt.group(1)) >= 30), body
    assert body["host_caps"]["pair_cli"] is body["pt_gte_30"]
    # mDNS 只要求"报了"：可达性是环境事实，容器里不可达是正常事实，不许为此撒谎
    assert body["mdns_check"] is not None
    if not body["mdns_check"]["ok"]:
        assert body["mdns_services_count"] == 0
        assert "mdns_unavailable" in _codes(body)
    # 凭据：报的必须是**这个目录**的真实存在性（路径与文件都独立核对）
    assert Path(body["credentials"]["dir"]) == Path.home() / ".android"
    for key, fname in (("adbkey", "adbkey"), ("known_hosts", "adb_known_hosts.pb")):
        assert body["credentials"][key] == (Path.home() / ".android" / fname).is_file()
    assert "PRIVATE KEY" not in str(body)
