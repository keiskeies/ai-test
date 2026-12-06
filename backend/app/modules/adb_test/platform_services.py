"""执行机 ADB 环境自检（D401 / §7 `GET /adb-platform/status`）。

这块存在的理由不是"再给一个只读接口"。设备建档失败里有一整类比用户和他的设备都更靠前：
adb 没装、`TP_ADB_PATH` 指错、platform-tools 太老没有 `adb pair`、执行机在 Docker/云 VPC 里
组播不可达所以 mDNS 全瞎、和 IDE 自带的 adb 抢同一台 server 把设备踢下线。这些情况过去只会
变成设备卡片上一句 `connect_failed`——**用户在错误的层排查**（去翻手机设置，而问题在服务器上）。
自检页把那层的真相一次摊开。

三条硬口径：

1. **只报存在性，永不碰密钥内容**（D408-a）。`~/.android/adbkey` 是工作站私钥，
   泄露 ≡ 授权泄露（§2.6 挑战-应答）。shared/adb_host.py 里根本没有任何 read，
   本模块因此也无法泄密——护栏在数据来源处，不在这里的小心。
2. **未知不是不支持**。版本读不出 → `pt_gte_30=None`，UI 说"读不出"；
   mDNS 没探 → 相应字段为 null。给一个"看着对"的默认值，自检页就变成假绿源。
3. **探活失败不许 500**。这是自检页，它的第一职责是把坏情况说清楚；adb 缺位、
   显式配置指错、子进程超时，全部转成 hint 正常返回（`ok=false`）。
   只有编程错误才该是 500。

权限与数据权限：本端点报的是**执行机**事实（不是某个项目的行），但权限位沿用
`adb:device:read` —— 它正是"会在设备页用到这些能力位"的人。为此入参要一个 project_id
走 `ensure_project_access` 把 ctx.perms 换成本项目位（照 device_services 全部端点的同款）；
不带 project_id 时 build_ctx 只给 `auth:*`，require 必然 403，非成员摸不到执行机信息。
"""
from __future__ import annotations

from app.core.service import ensure_project_access, service
from app.modules.adb_test import schemas
from app.modules.execution.adb_cli import adb_mdns_check, adb_mdns_services, adb_version
from app.modules.execution.adb_path import (
    ADB_INSTALL_HINT,
    adb_server_endpoint,
    adb_server_endpoint_display,
    resolve_adb_source,
)
from app.shared import adb_host
from app.shared.adb_flavor import host_capabilities, parse_adb_version

# 自检页是「人点一下等结果」的读接口，不是执行链：默认 10s 太宽（三条子命令串起来 30s
# 会让人觉得页面挂了）。version 本机实测是瞬时的，mdns services 要等组播应答所以放宽些。
_VERSION_TIMEOUT_S = 5.0
_MDNS_TIMEOUT_S = 8.0

_MDNS_SERVICES_HEADER = "List of discovered mdns services"

# hint 的 code 词表（测试与 UI 图标认它，句子可改、code 不改）：
#   adb_path_config_broken / adb_missing / version_unreadable / pair_cli_unavailable /
#   mdns_unavailable / mdns_available_no_services / adbkey_missing / known_hosts_missing /
#   server_endpoint_default / server_endpoint_configured
# 刻意**不**设"一切正常"的兜底 hint：全绿时 hints 为空数组，由 UI 自己画通过态。
# 塞一句"环境正常"会让它和真结论混在一起，测试也分不清「没探」与「探了没问题」。


def _verb_out(res, *, text_limit: int = 2000) -> schemas.AdbPlatformVerbOut:
    """AdbResult → 出参。原文截断但不改写（排错抽屉要的是 adb 打过的那句话）。"""
    text = (res.text or "").strip()
    return schemas.AdbPlatformVerbOut(
        ok=res.ok,
        rc=res.rc,
        text=text[:text_limit],
        error=(res.error or "").strip()[:text_limit],
        timed_out=res.timed_out,
    )


def _mdns_service_count(text: str) -> int:
    """数 `mdns services` 清单里的服务条数（首行表头与空行不算）。

    数的是「数据行」这一个域：真机空清单也会给表头 + 一个空行，直接数非空行会恒得 1，
    "发现到 1 台"就是这么来的。
    """
    n = 0
    for ln in (text or "").splitlines():
        s = ln.strip()
        if not s or s == _MDNS_SERVICES_HEADER:
            continue
        n += 1
    return n


@service(
    perm="adb:device:read", effect="read", name="adb_platform_status",
    description="执行机 ADB 环境自检：adb 可执行与来源、实际生效的 adb server 端点、"
                "platform-tools 版本与能力位（pair/mDNS/adb Wi-Fi 2.0）、凭据文件存在性"
                "（只报有无，绝不回显内容）与逐条人话结论",
    http={"method": "GET", "path": "/adb-platform/status", "tags": ["adb"]},
)
async def adb_platform_status(payload: schemas.AdbPlatformStatusIn, ctx) -> schemas.AdbPlatformStatusOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("adb:device:read")

    out = schemas.AdbPlatformStatusOut(
        server_endpoint=adb_server_endpoint_display(),
        server_endpoint_configured=adb_server_endpoint() is not None,
        credentials=schemas.AdbPlatformCredentialsOut(
            adbkey=adb_host.file_exists(adb_host.ADBKEY),
            known_hosts=adb_host.file_exists(adb_host.ADB_KNOWN_HOSTS),
            dir=str(adb_host.android_host_dir()),
        ),
    )

    # ── 配置面：不起子进程就能知道的事实 ──────────────────────────────
    # RuntimeError 是这里的**正常分支**：TP_ADB_PATH 配了指错的绝对路径时 resolver 响亮报错，
    # 而"我配了路径为什么没生效"正是自检页要回答的问题之一 → 转 hint，不转 500。
    try:
        exe, source = resolve_adb_source()
    except RuntimeError as exc:
        out.hints.append(schemas.AdbPlatformHintOut(
            code="adb_path_config_broken", level="error", text=str(exc)))
        _endpoint_hints(out)
        return out
    out.adb_path = exe
    out.adb_path_source = source
    if exe is None:
        out.hints.append(schemas.AdbPlatformHintOut(
            code="adb_missing", level="error", text=ADB_INSTALL_HINT))
        _endpoint_hints(out)
        return out

    if not payload.probe:
        # 没探就是没探：能力位保持 None、mdns 两项保持 null，UI 据此画"未检测"。
        _endpoint_hints(out)
        return out
    out.probed = True

    # ── 版本 → 主机侧能力位（解析只有 shared/adb_flavor 一处）──────────
    ver_res = await adb_version(timeout=_VERSION_TIMEOUT_S)
    parsed = parse_adb_version(ver_res.text)
    out.version = schemas.AdbPlatformVersionOut(
        client=parsed.client, platform_tools=parsed.platform_tools, raw=(ver_res.text or "").strip())
    pt30, pt37 = parsed.pt_gte_30, parsed.pt_gte(37)
    # 能力位同时进顶层：UI 的闸门（比如"无线调试"选项灰不灰）读的是这两枚，
    # 只塞进 host_caps 会让页面去猜 host_caps 的键名（键名一改，灰掉的就是所有人）。
    out.pt_gte_30 = pt30
    out.pt_gte_37 = pt37

    # ── mDNS 发现层：运行时探活，不用版本号推断 ────────────────────────
    check = await adb_mdns_check(timeout=_MDNS_TIMEOUT_S)
    out.mdns_check = _verb_out(check)
    services = await adb_mdns_services(timeout=_MDNS_TIMEOUT_S)
    out.mdns_services = _verb_out(services)
    # 清单条数只在 check 通时才有意义：check 不通时 services 的输出是噪声（真机上
    # 探活失败的机器，services 常常也给个空表头，数出个 0 反而像"发现层健康只是没设备"）。
    if check.ok:
        out.mdns_services_count = _mdns_service_count(services.text)
    # 三态：rc=0 → 可用；确实失败 → 不可用；**超时 → 未知**。超时不是"不可用"——
    # 组播拥塞与发现层压根没起是两件事，判成不可用会让运维去装 platform-tools。
    mdns_ok: bool | None = True if check.ok else (None if check.timed_out else False)
    out.host_caps = host_capabilities(pt30, pt37, mdns_ok)

    # ── 结论 ──────────────────────────────────────────────────────────
    if not ver_res.ok or parsed.platform_tools is None:
        out.hints.append(schemas.AdbPlatformHintOut(
            code="version_unreadable", level="warn",
            # `verbatim`：rc≠0 时 adb 的原话可能在 stdout（`error` 只会给一句我们编的退出码）；
            # rc=0 但解析不出版本号时它就是那两行没认出来的原文——两种情况都是运维要看的字。
            text="读不出 platform-tools 版本，能力闸门按「未知」处理（不是「不支持」）："
                 + (ver_res.verbatim or "adb version 无输出")))
    elif pt30 is False:
        out.hints.append(schemas.AdbPlatformHintOut(
            code="pair_cli_unavailable", level="warn",
            text=f"platform-tools {parsed.platform_tools} 早于 30.0.0，没有 adb pair："
                 "Android 11+ 的无线调试配对不可用，经典 adb tcpip 仍可用；升级 platform-tools 即可。"))
    if not check.ok:
        if check.timed_out:
            # 超时单独一句话：把"没答上来"说成"发现层不可用"会指挥运维去重装 platform-tools。
            out.hints.append(schemas.AdbPlatformHintOut(
                code="mdns_probe_timeout", level="warn",
                text=f"mDNS 探活超时（>{_MDNS_TIMEOUT_S:.0f}s）：结果按「未知」处理。组播拥塞、"
                     "防火墙丢包或 adb server 正被其它进程占住都可能，先重探一次再下结论。"))
        else:
            out.hints.append(schemas.AdbPlatformHintOut(
                code="mdns_unavailable", level="warn",
                text="本机 mDNS 发现层不可用（容器 NAT、云 VPC、多网卡常见）。通路 wireless_mdns "
                     "不可用，请改用无线调试并把连接地址存成 ip:port；经典 adb tcpip 不受影响。"
                     # 走到这一格必然 rc≠0（超时在上面已分流），verbatim 不会为空，不必再兜一句
                     + "｜原文：" + check.verbatim))
    elif out.mdns_services_count == 0:
        out.hints.append(schemas.AdbPlatformHintOut(
            code="mdns_available_no_services", level="info",
            text="mDNS 发现层可用，但当前没发现到任何服务：网段内可能没有开启无线调试的设备，"
                 "或设备刚重启还没重新广播（端口每次重启会变，这正是用自动发现的意义）。"))
    if not out.credentials.adbkey:
        out.hints.append(schemas.AdbPlatformHintOut(
            code="adbkey_missing", level="warn",
            text=f"未找到工作站授权私钥 {adb_host.ADBKEY}（目录 {out.credentials.dir}）："
                 "执行首次 adb 命令时会自动生成；已配对的设备需要它才能重连。"))
    if not out.credentials.known_hosts:
        out.hints.append(schemas.AdbPlatformHintOut(
            code="known_hosts_missing", level="info",
            text=f"没有 {adb_host.ADB_KNOWN_HOSTS}：这台执行机还没有成功配对过任何 Android 11+ 设备"
                 "（配对成功才会写这份台账）。"))
    _endpoint_hints(out)

    out.ok = not any(h.level == "error" for h in out.hints)
    return out


def _endpoint_hints(out: schemas.AdbPlatformStatusOut) -> None:
    """D409-b 的可执行结论：专属 server 端口配没配，各自说清代价。

    未配置时的措辞刻意是"可能与 IDE 互踢"而不是"一定互踢"——只有同机存在第二个不同版本
    的 adb 才会踢，把它说成必然就是编造因果。
    """
    if out.server_endpoint_configured:
        out.hints.append(schemas.AdbPlatformHintOut(
            code="server_endpoint_configured", level="info",
            text=f"平台使用专属 adb server {out.server_endpoint}："
                 "`adb -P <端口> kill-server` 只影响这一台，与 IDE 自带的 adb 互不干涉。"))
    else:
        out.hints.append(schemas.AdbPlatformHintOut(
            code="server_endpoint_default", level="info",
            text="未配置 TP_ADB_SERVER_HOST/PORT，平台不下发任何端点参数、沿用 adb 自己的默认解析链"
                 "（`ADB_SERVER_SOCKET` > `ANDROID_ADB_SERVER_ADDRESS/PORT` > localhost:5037）。"
                 "同机 IDE 自带不同版本 adb 时会互踢设备（`adb server version doesn't match ... killing`），"
                 "这时给平台配一枚专属端口即可。"))
