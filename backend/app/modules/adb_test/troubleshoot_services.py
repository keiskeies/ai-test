"""排错抽屉的服务面（D415 / 计划 §8「排错抽屉」+ §9 四条规则）。

`GET /adb-devices/{device_id}/troubleshoot` 把「这台为什么连不上」所需的四件事一次给齐：

1. **adb 原话 + 分诊**（§9 规则 1/2/3）：`last_state.last_error` 原文照抄，病历与处置来自
   `shared/adb_errors`（唯一一份知识库，本文件不另抄一张表）。
2. **能力位**（§8 那行的「该设备能力位」）：设备侧从 SDK 查 `SDK_CAPABILITY_ROWS`，
   主机侧从 `adb_probe` 的读数查 `host_capabilities`——两侧分开，理由见 adb_flavor 模块头
   （混主语会造出「设备是 A14 所以 mDNS 可用」这种跨主语的假绿）。
3. **这条通路本该怎么连**（§5 矩阵）：用库里的读数**复算** `connect_plan`。
4. **CVE-2026-0073 黄条**（§9 规则 4 / D408-b）：`shared/adb_risk` 的三态读数。

三条贯穿本文件的口径：

**只读，而且真的一个 adb 子进程都不为"改动设备"而发。** 复算计划用的是纯函数
`connect_plan`；如果这里改调 `ensure_transport`，用户点开一张卡就会发出 connect/disconnect，
把一次在跑的 run 挤掉——排错动作不该改变被排错的对象。唯一可能起的子进程是
`host_probe=True` 那一下的 `adb version` + `adb mdns check`（两台宿主机只读探活，
不碰任何 transport），默认 False 时连这两个都不发（`cached_readings()`，见 adb_probe 模块头）。

**一次动作只认一代主机读数。** `connect_plan`（看 `pt_gte_30`/`mdns_ok`）与 `host_caps`
（看三枚）用的是**同一个** `HostReadings` 对象。如果分两次调用现取，90s TTL 到期夹在两次中间
就会给出自相矛盾的一屏：计划说「PT 够」而能力位说「PT 未知」。

**每张卡上的读数都标了出处时刻。** 本端点读的是 `last_state` 帧（心跳/测试连接留下的），
**不是实时 adb**，所以出参带 `last_check_at`，抽屉正文必须说"这是 X 秒前那次读到的"，
不能说"现在"。这条是 §13 纪律 1（不装懂）在文案层的落点：一屏排错信息如果冒充实时，
用户就会拿它去解释"我刚刚明明点允许了为什么还不行"。

契约 1：本模块在 `adb_test` 内（`pyproject.toml` 契约 1 清单里），可以正向 import `execution`
与 `app.shared`；跨领域模块的信息一个都不 import（本端点也确实不需要）。
"""
from __future__ import annotations

from app.core.errors import ApiError
from app.core.service import ensure_project_access, service
from app.modules.adb_test import schemas
from app.modules.adb_test.device_services import (
    _device,
    _frame_sdk,
    _frame_str,
    _risk_of,
)
from app.modules.adb_test.models import STATUS_RECYCLED, AdbDevice
from app.modules.execution.adb_connect import Plan, advisory_only, connect_plan
from app.modules.execution.adb_probe import HostReadings, cached_readings, host_readings
from app.modules.execution.adb_state import AUTH_STATES, clip_error
from app.shared.adb_errors import classify_error, ownership_note
from app.shared.adb_flavor import device_sdk_capabilities, host_capabilities
from app.shared.visibility import assert_row_visible

# 缓存没读到时的占位读数：三枚全 None = 「宿主机这边我们什么都不知道」。
# 为什么要显式造一个对象而不是让下游各处判 None：判 None 会散成三处 `if readings is not None`，
# 而其中任何一处漏判就变成「None 当 False」。一个全未知的对象让下游无条件读字段，天然安全。
_UNKNOWN_HOST = HostReadings(pt_gte_30=None, mdns_ok=None, pt_gte_37=None)


def _plan_out(plan: Plan) -> schemas.AdbTroubleshootPlanOut:
    return schemas.AdbTroubleshootPlanOut(
        ok=plan.ok, gate=plan.gate, reason=plan.reason,
        verbs=list(plan.verbs), reconnect_via=plan.reconnect_via,
        advisory=advisory_only(plan) is not None)


def _error_out(d: AdbDevice) -> schemas.AdbTroubleshootErrorOut | None:
    """分诊那格。**没原文时返回 None**，而不是拿状态词硬凑一句病历。

    为什么不凑：`last_error` 按 §4.2 是 adb 的原话，而枚举那一列只给状态词不给原话
    （unauthorized 在 `adb devices` 里就是裸一个词）。这时我们**知道**它未授权
    （`auth_state` + `auth_hint` 那两格会照样出去），但不知道 adb 打了什么——
    凑一句就是把状态词翻译成了"adb 说的原话"，§9 规则 1 的红线。
    """
    text = clip_error(_frame_str(d, "last_error"))
    if text is None:
        return None
    know = classify_error(text)
    return schemas.AdbTroubleshootErrorOut(
        kind=know.kind, where=know.where, message=know.message, action=know.action,
        marker=know.marker, text=know.text,
        ownership_note=ownership_note(know.where),
        state_error_kind=_frame_str(d, "error_kind"))


@service(
    perm="adb:device:read", effect="read", name="adb_device_troubleshoot",
    description="设备排错抽屉：adb 原文分诊 + 设备/主机能力位 + 通路计划复算 + CVE 黄条（只读，不改 transport）",
    http={"method": "GET", "path": "/adb-devices/{device_id}/troubleshoot", "tags": ["adb"]},
    resident=False,
)
async def adb_device_troubleshoot(
    payload: schemas.AdbDeviceTroubleshootIn, ctx,
) -> schemas.AdbDeviceTroubleshootOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("adb:device:read")
    assert ctx.db is not None
    d = await _device(ctx.db, payload.project_id, payload.device_id)
    assert_row_visible(d, ctx, what="ADB 设备不存在")
    # 回收站行不给排错：卡片墙与抽屉的入口都不在回收站里，能给读数就会让人拿一个
    # 已经 purge 流程走了一半的行去"修"它（device_services.adb_device_get 同款拦截）。
    if d.status == STATUS_RECYCLED:
        raise ApiError("not_found", "ADB 设备不存在（在回收站）", 404, {"device_id": d.id})

    # 帧的读法一律走 device_services 的 `_frame_*`（那里写明 §4.2 的「一律 .get()」铁律）：
    # 卡片与抽屉如果各写一套读法，一个容忍坏键另一个不容忍，就会出现"卡片正常、抽屉 500"。
    sdk = _frame_sdk(d)
    auth_state = _frame_str(d, "auth_state")
    host = await host_readings(fresh=True) if payload.host_probe else cached_readings()
    readings = host if host is not None else _UNKNOWN_HOST

    plan = connect_plan(d.transport, d.serial, sdk,
                        pt_gte_30=readings.pt_gte_30, mdns_ok=readings.mdns_ok)

    return schemas.AdbDeviceTroubleshootOut(
        device_id=d.id, name=d.name, serial=d.serial, transport=d.transport,
        # 缺 auth_state 降 `unknown`（词表的兜底档），不降 `offline`：后者是一句结论，
        # 前者是明说"这次没读到"。前端 authStateOf 同款兜底，两侧不会各猜一套。
        auth_state=auth_state if auth_state in AUTH_STATES else "unknown",
        auth_hint=_frame_str(d, "auth_hint"),
        raw_state=_frame_str(d, "raw_state"),
        sdk=sdk,
        os_version=_frame_str(d, "os"),
        model=_frame_str(d, "model"),
        hw_serial=_frame_str(d, "hw_serial") or d.hw_serial,
        last_check_at=_frame_str(d, "last_check_at"),
        error=_error_out(d),
        device_caps=device_sdk_capabilities(sdk),
        host_caps=host_capabilities(readings.pt_gte_30, readings.pt_gte_37, readings.mdns_ok),
        # 诚实口径：False 说"这是缓存里的读数"，前端要据此提示可点「重新检测」，
        # 而不是让用户以为这屏数字是刚刚探的。
        host_readings_fresh=payload.host_probe,
        plan=_plan_out(plan),
        risk=_risk_of(d),
    )


__all__ = ["adb_device_troubleshoot"]
