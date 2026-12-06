"""adb_test schemas（§4.5 / §11.4.14 / §11.5.4 扩展三件 + 第四棵模块树 + 设备测试即拍）。

一条贯穿本模块的口径与 ui_test 同源：**`used_by`/`occupation` 是安全数字，不是浏览清单**。
设备卡片的「占用」徽标与列表的「关联用例数」必须与删除拦截同一次扫描——徽标说 0 而删除
弹 409 是界面能造成的最坏误导（ui_test/schemas.py:3-8 为同一道判断题写过注释）。
"""
from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, Literal

from pydantic import BaseModel, Field

from app.modules.adb_test.models import CONNECT_TYPES, TRANSPORTS

# 词表唯一来源是 models.CONNECT_TYPES（wifi/usb 两值）。join 生成 pattern，
# 加类型只改模型文件一处。D412-a 起这一列**由 transport 派生**，客户端明发矛盾组合才 422。
_CONNECT_PATTERN = "^(" + "|".join(CONNECT_TYPES) + ")$"
# D410：transport 词表同源（models.TRANSPORTS）。非法写法在 schema 门就 422，不进服务层、
# 更不进库——库里躺一行 `bluetooth` 会让执行核拿到 unknown_transport 计划，那是**运行期**才炸。
_TRANSPORT_PATTERN = "^(" + "|".join(TRANSPORTS) + ")$"
# §4.5 serial：WiFi 通路是 host:port，USB 是设备串号，wireless_mdns 是 dns-sd 实例名
# （§4.1 取值域三形态）。校验在这里**故意宽松**——放行三种形态，真正的可达性由服务层
# 按 connect_plan 的动词实发验证（连不上 422），不在 schema 层猜形状。
PRESET_STATUS_RECYCLED = "recycled"


def iso(dt: datetime | None) -> str | None:
    """datetime → 带时区偏移的 ISO；None 透传（ui_test/schemas.iso 同款）。"""
    if dt is None:
        return None
    return (dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt).isoformat()


class OkOut(BaseModel):
    ok: bool = True


# ── CVE-2026-0073 安全读数（D408-b，计划 §3 D408-b + §9 规则 4）──────────────────
# 判据住在 `app/shared/adb_risk.py`（纯函数），本模型只是它的出参形状。
# 为什么进 `AdbDeviceOut` 而不只进排错抽屉：D408-b 的原文是「给一条**卡片**黄条」，
# 卡片的数据来自列表行；只在抽屉里给就等于把这一条口径的实现做半（第十三道门：能力被声明
# 但没派发）。放列表行是零成本的——三个输入（transport / serial / last_state.sdk）全在行上，
# 纯函数、不起子进程，所以每台设备不会多付一次 adb 调用。
# **只提示不阻断**由形状本身兜着：这里没有任何 allow/blocked 字段可让调用方拿去拦连接。
class AdbDeviceRiskOut(BaseModel):
    """一台设备是否落在 CVE-2026-0073 影响面里（三态，None = 没读到，不是「没风险」）。"""

    triggered: bool | None = None
    sdk: int | None = None
    port: int | None = None
    # 三枚分维读数：让界面能回答「你凭什么没提示」＝「因为 sdk 那格还没读到」，
    # 而不是让人以为我们没查端口（§13 纪律 1：没读到的事要明说）。
    sdk_ok: bool | None = None
    transport_ok: bool | None = None
    port_ok: bool | None = None
    text: str | None = None       # 命中的那句诚实口径（句子在 adb_risk 常量里，此处不重抄）


# ══════════════════════════════════ 设备（§4.5 / §11.4.14 卡片墙）══════════════════════════════════
class AdbDeviceCreateIn(BaseModel):
    project_id: str
    name: str = Field(min_length=1, max_length=200)
    serial: str = Field(min_length=1, max_length=64)  # 192.168.1.50:5555 / USB 串号
    # D412-a：这一列是 transport 的**投影**，所以缺省必须是「没表态」而不是「表态成 wifi」。
    # 写成 `default="wifi"` 会让没发这一列的请求看起来像明发了 wifi（服务包装层把 payload
    # 过一遍 dict(model)，默认值会被重新灌进 model_fields_set，靠它分不出两者），
    # 于是 transport=usb 的老请求会被自己的缺省判成自相矛盾。None 才是能表达"没说过"的值。
    connect_type: str | None = Field(default=None, pattern=_CONNECT_PATTERN)
    # D410：第三维（通路）。缺省 tcpip = 现存数据的真实接入方式，老请求零改动同义（D410-b）。
    transport: str = Field(default="tcpip", pattern=_TRANSPORT_PATTERN)
    wifi_addr: str | None = Field(default=None, max_length=64)
    enabled: bool = True
    project_public: bool = True


class AdbDeviceUpdateIn(BaseModel):
    """PATCH 语义：None = 不改。connect_type/wifi 修改走「测试连接再保存」的独立验证端点。"""

    project_id: str
    device_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    serial: str | None = Field(default=None, min_length=1, max_length=64)
    # connect_type 改值要重新验证可连；UI 走「测试连接」端点批量改，这里只允许 name/enabled 等浅字段
    enabled: bool | None = None
    project_public: bool | None = None
    # D410：**故意声明**成可收但不许改（与 serial 同款：见 device_services.adb_device_update 的 422）。
    # 为什么不靠「不声明就被 pydantic 丢掉」：那条路是静默 200——调用方以为改了、库里没改，
    # 比响亮拒绝更坏。hw_serial 是硬件身份键（§2.5），能随手 PATCH 就等于能伪造冲突判定的依据。
    transport: str | None = None
    hw_serial: str | None = None


class AdbDeviceGetIn(BaseModel):
    project_id: str
    device_id: str


# —— 设备锁占用（§6.4/§8.7 + T5）：卡片墙「占用/排队」与强制释放 ——
class AdbDeviceOccupationIn(BaseModel):
    """读取设备占用快照：{holder, queued}。只读路径，不触碰锁本身。"""

    project_id: str
    device_id: str


class AdbDeviceOccupationOut(BaseModel):
    device_id: str
    occupied: bool  # 当前是否有持有者（卡片「占用」蓝色态）
    holder: str | None  # 持有者 token（run:{run_id}:{attempt}…，卡片解析 run 名）
    queued: int  # 排队人数（D17：真实位次，非估算）


class AdbDeviceRowOccupation(BaseModel):
    """列表行上的占用读数（D47-b 步 5e）：字段口径与 AdbDeviceOccupationOut 的三件一致
    （occupied/holder/queued，单条端点继续用它，详情页与执行前判空还依赖那个形状）。

    **行上的 null 与 occupied=false 是两回事**（§13 纪律 1：读不到 ≠ 空闲）：
    AdbDeviceOut.occupation=None 说「这次没读到」（Redis 故障，整页同缺），卡片不许据此画
    空闲；occupied=False + holder=None 说「读到了，真空闲」。前端拿 None 画「读数缺失」。
    """

    occupied: bool  # 当前是否有持有者（与单条端点同尺：holder is not None）
    holder: str | None  # 持有者 token（run:{run_id}:{attempt}…，卡片解析 run 名）
    queued: int  # 排队人数（D17：真实数字，非估算；只有持锁的行才会去读队列键）


class AdbDeviceForceReleaseIn(BaseModel):
    """管理员强制释放（D16：adb:device:update 即钥匙）：删锁 + 清队 + 审计。"""

    project_id: str
    device_id: str


class AdbDeviceForceReleaseOut(BaseModel):
    ok: bool = True
    device_id: str
    released_holder: str | None  # 强制释放前占用它的持有者（供审计/回显）


class AdbDeviceListIn(BaseModel):
    project_id: str
    recycled: bool = False
    cursor: str | None = None
    # state（D47-b 步 5e）：卡片墙三档筛选下推（业主裁定 5·4「三个筛选项都兑现、total 说真话」）。
    # 判据 = 前端唯一真值 adbDevices.tsx cardStateOf（:58-62）：**离线压倒占用**，在线判据
    # last_state?.online !== true（严格不等）。三档谓词逐字对齐（§五·实测前提 1/3 + 并行评审补刀）：
    # - offline  = (json_extract(last_state,'$.online') = true) IS NOT TRUE —— 纯 SQL 下推。
    #   必须 IS NOT TRUE 而不是 = false：NULL 列/空对象/缺 online 键对 = true 交出 SQL NULL，
    #   直接取反会把这批行整批漏掉（七行真值表现跑过）；数字 1 也不算在线（与前端严格 !== 同尺）。
    # - occupied = **在线** 且 锁持有；idle = **在线** 且 锁未持有。
    #   「先 AND 在线」不是修饰：锁键对离线设备照样占位（adb_lock 模块 docstring），若 occupied
    #   只查锁，一台界面上写着「离线」的掉线设备会被选进「占用」——筛选与卡片各说一套。
    #   后两档的锁读数不在 MySQL（occupied/idle 不可能是 SQL 谓词），走两阶段：在线全集 →
    #   occupation_batch 批量读锁 → Python 筛 → 切页 + 数 total（超 _STATE_SCAN_CAP 大声报错，
    #   绝不「只数这一页」冒充「共 N 台」）。offline 对 cursor 模式也可用（纯 SQL 谓词，
    #   游标语义不被破坏）；occupied/idle 与 cursor 互斥（400，见 handler 注释）。
    state: Literal["offline", "occupied", "idle"] | None = None
    # D224：高级搜索条件组（JSON 串，形状见 shared/filter_registry）。None / 空串 = 没筛选。
    # 与上面两条轴（state 三档 / recycled 视图）并行 AND；白名单不含它们，理由见登记处。
    filter: str | None = None
    # current（D47-b 步 5e）：页码分页入口，MS {current, pageSize, total} 口径（姊妹刀 5a/5c 同款）。
    # None = 键集/游标路径；与 cursor 互斥，两者同时到场在 handler 里大声 400。
    current: int | None = None
    size: int = Field(default=50, ge=1, le=200)


class AdbDevicePurgeIn(BaseModel):
    project_id: str
    device_id: str
    confirm_name: str = Field(min_length=1, max_length=200)
    # 设备被 adb_case.default_device 引用时，purge 必须确认「释放引用」
    detach_referencing: bool = False


class AdbDeviceOut(BaseModel):
    id: str
    project_id: str
    name: str
    serial: str
    connect_type: str = "wifi"
    # D410：通路（第三维）与硬件身份键。hw_serial=None 说「还没读到」（设备从没成功连过），
    # 不是「这台设备没有序列号」——§2.5 的 `????????????` 就是这个读数。
    transport: str = "tcpip"
    hw_serial: str | None = None
    wifi_addr: str | None = None
    enabled: bool = True
    last_state: dict[str, Any] | None = None  # {model, os, battery_level, online, last_check_at}
    owner_id: str | None = None
    project_public: bool = True
    status: str = "normal"
    updated_by: str | None = None
    # §11.4.18 回收站「删除人」列：列表出参把 updated_by 解析成 app_user.name（各 service
    # 文件自带表名 join，契约 1 不 import iam）。查不到人留 None → 前端画「—」，绝不拿
    # id 冒充人名；单条出参不跑这次解析（None = 没查过，消费方回收站只读列表）。
    updated_by_name: str | None = None
    created_at: str | None = None
    updated_at: str | None = None
    # §11.4.14 卡片墙「占用墙」的字段：当前锁状态（T5 填），这里先给出字段形状
    occupied_by: str | None = None  # 当前持有锁的 run_id / 排队者 id；T5 实现
    # D47-b 步 5e：列表行自带占用读数（一次 mget 批量读锁，顶掉前端逐台 GET /occupation 的
    # N+1；单条端点没删，详情页/执行前判空仍在用）。语义三态要分清：
    # dict = 读到（occupied 字段给真相）；None = 没读到（Redis 故障，整页缺失）——
    # 「没读到」绝不塌缩成 occupied:false 的空闲态（说谎页脚同款纪律）。
    occupation: AdbDeviceRowOccupation | None = None
    # D408-b：安全读数（卡片黄条）。声明而不赋值 = 孤儿能力（第十三道门）：pydantic 会把
    # 服务面多给的这个键**静默丢掉**，前端拿到的永远是 undefined，所以这行不是装饰。
    risk: AdbDeviceRiskOut | None = None


# —— 测试即拍（§11.4.14：读设备信息 + 截屏缩略图）——
class AdbDeviceTestIn(BaseModel):
    project_id: str
    device_id: str


class AdbDeviceTestOut(BaseModel):
    ok: bool
    connected: bool  # adb connect 是否成功
    message: str  # 人话回显（getprop 细节或排错提示）
    model: str | None = None
    os_version: str | None = None
    battery_level: int | None = None
    screenshot_b64: str | None = None  # 截图缩略（exec-out screencap bytes → base64）
    # ↓ D410（§4.2/§5）：「测试连接」按钮是用户排查一台连不上的设备时唯一当场会点的动作，
    # 所以六档状态、通路、能力读数都要从这里出去。**声明而不赋值 = 孤儿能力**（第十三道门）：
    # 服务面已经在传这五个键，本模型未声明时 pydantic 会**静默丢掉**它们，前端拿到的永远
    # 是 undefined——所以这几行不是装饰，缺一个键就等于那个排错分支没接上。
    auth_state: str | None = None
    last_error: str | None = None      # adb 原话（截断），不是我们的处置建议
    auth_hint: str | None = None       # 「去设备上点允许」那句——我们说的话
    error_kind: str | None = None      # auth|connection|host|other，抽屉按它选处置清单
    transport: str | None = None
    sdk: int | None = None
    hw_serial: str | None = None


# —— 重连 / 断开（§6.4）——
class AdbDeviceReconnectIn(BaseModel):
    project_id: str
    device_id: str


# ══════════════ 执行机自检（D401 / §7 `GET /adb-platform/status`）══════════════
# 三态贯穿本组出参：`bool | None` 的 None 一律是「没读到」，不是「不支持」。
# 把未知画成 False，自检页就会对一台从没探过的机器说"你这台不能用无线调试"——
# 那是把探测能力不足说成客户环境不行（计划 §13 纪律 1 同一条口径）。
class AdbPlatformVersionOut(BaseModel):
    """`adb version` 两行的解析结果（唯一解析点 shared/adb_flavor，展示与闸门同源）。"""

    client: str | None = None            # 恒 1.0.41 那行——**不能**用来判能力，只作展示
    platform_tools: str | None = None    # `Version 37.0.0-14910828` 里的 37.0.0，判能力靠它
    raw: str = ""                        # 原文照抄（排错要看得见 adb 到底打了什么）


class AdbPlatformVerbOut(BaseModel):
    """一条顶层动词（mdns check / mdns services）的可用性读数。"""

    ok: bool
    rc: int | None = None
    text: str = ""          # 原文（失败时是人话排错的输入，不许被我们改写）
    error: str = ""         # adb_cli 收集的错误面原文
    timed_out: bool = False


class AdbPlatformCredentialsOut(BaseModel):
    """凭据**存在性**（D408-a）：两个布尔，永不带内容、大小、mtime。

    adbkey 私钥泄露 ≡ 工作站授权泄露（§2.6 挑战-应答），本模型的字段设计就是它的
    护栏：要往这里塞内容必须先改模型，评审看得见。
    """

    adbkey: bool = False
    known_hosts: bool = False
    dir: str = ""           # 目录路径（不是密钥）：给运维定位"我配的是哪台机器的家目录"


class AdbPlatformHintOut(BaseModel):
    """一条自检结论。`code` 是给测试与 UI 图标用的稳定标识，`text` 才是给人看的话。

    为什么不只给 text：测试若断言中文整句，改一个标点就红；只给 code 又会让 UI 按 code
    自己编文案——那正好绕过「原文照抄、不装懂」的口径。两句都要，且 code 词表在此冻结。
    """

    code: str
    level: Literal["info", "warn", "error"] = "info"
    text: str


class AdbPlatformStatusIn(BaseModel):
    """自检入参。

    project_id 不是本端点的数据范围（它一行库都不读），它是**数据权限门的抓手**：
    build_ctx 只有在 payload 带 project_id 时才会把 ctx.perms 解析成该项目位，否则只有
    `auth:*`，`adb:device:read` 永远 403。带它同时也保证「只有看得懂设备页的人才会关心
    执行机环境」——非成员拿不到执行机路径、版本、凭据存在性这些运维信息。

    probe=False 时只回配置面（路径 / 端点 / 凭据存在性），不起任何 adb 子进程——
    给"adb 装都没装"的机器一个不会每刷一次页就超时 10s 的自检页。
    """

    project_id: str
    probe: bool = True


class AdbPlatformStatusOut(BaseModel):
    # —— 配置面（不起子进程就能知道的事实）——
    adb_path: str | None = None      # None = 没找到可执行（此时 ok=false + 安装指引）
    adb_path_source: str = ""        # "settings.adb_path" / "PATH" / "SDK"（配错时能一眼看出吃的哪条）
    server_endpoint: str = ""        # 实际生效的 adb server 端点人话串（D409-b）
    server_endpoint_configured: bool = False  # False = 我们一个 -H/-P 都没下发（与"配成默认值"必须可区分）
    # —— 能力面 ——
    version: AdbPlatformVersionOut = AdbPlatformVersionOut()
    pt_gte_30: bool | None = None    # `adb pair` 的最低闸门（§2.8 PT 30.0.0）
    pt_gte_37: bool | None = None    # adb Wi-Fi 2.0 / libadbmdns 默认（§2.8）
    host_caps: dict[str, bool | None] = Field(default_factory=dict)
    mdns_check: AdbPlatformVerbOut | None = None
    mdns_services: AdbPlatformVerbOut | None = None
    mdns_services_count: int = 0
    # —— 资产面 ——
    credentials: AdbPlatformCredentialsOut = AdbPlatformCredentialsOut()
    # —— 人话 ——
    ok: bool = False
    probed: bool = False             # False = 本次没起子进程（probe=false 或 adb 缺位）
    hints: list[AdbPlatformHintOut] = Field(default_factory=list)


# ── 发现层（D403 §7：`GET /adb-devices/discover` + `POST /adb-devices/import`）──────
class AdbDiscoverIn(BaseModel):
    """发现入参。project_id 同 AdbPlatformStatusIn：它是数据权限门的抓手，不是数据范围。

    `include_mdns=False` 给「组播在本部署不可达」的机器省一次必失败的子进程
    （§2.9：容器 NAT / 云 VPC 下 mDNS 等于不存在，每次刷新白等 8s）。
    """

    project_id: str
    include_mdns: bool = True


class AdbDiscoveredItem(BaseModel):
    """发现清单里的一台。

    两个身份字段各管各的（§4.1/§4.3）：`serial` 是**现在**发给 adb 的选择器，会漂；
    `hw_serial` 是硬件键，认领与冲突检测靠它。两者都给，前端才能解释"这台和库里那台是同一台"。
    """

    serial: str                                  # 可直接入库的 serial（mdns 项是实例名）
    source: str                                  # "enumerated" | "mdns" | "both"
    auth_state: str                              # adb_state 六档；mdns-only 项恒 unknown（没连过就没读数）
    raw_state: str | None = None                 # adb 原话（"device" / "unauthorized" / …）
    model: str | None = None                     # devices -l 的 model 列（没有就是没有，不给空串）
    transport_id: str | None = None
    hw_serial: str | None = None                 # 只有已连接的才读得到；None = 还没读到
    host: str | None = None                      # mdns 项的当前解析地址（会漂，只作展示）
    port: int | None = None
    mdns_service: str | None = None              # 三类服务类型之一（§2.9），非 mdns 项 None
    suggested_transport: str = "tcpip"           # 建议通路：实例名→wireless_mdns，其余 tcpip
    suggested_name: str = ""                     # 一键入库的缺省设备名（可空则前端自己填）
    registered_device_id: str | None = None      # 命中库里已有行 ⇒ 前端出"改已有的"而不是"入库"
    registered_recycled: bool = False            # 命中的是回收站行（恢复比新建更该被推荐）
    # 没命中唯一判据、但**主机名**与某行相同：多半是那行端口漂移前的同一台（§2.5）。
    # 刻意与 registered_device_id 分开：同主机≠同设备（NAT / 一机双通路），合并成一枚
    # 布尔会让人以为发现层把一台好设备判成了重复。
    likely_same_host_device_id: str | None = None
    likely_same_host_serial: str | None = None
    connectable: bool = False                    # 这一格现在能不能直接 import（授权/离线 = False）
    note: str = ""                               # 不能入库时那句能照着做的话


class AdbDiscoverOut(BaseModel):
    items: list[AdbDiscoveredItem] = Field(default_factory=list)
    # 两路各自的**健康度**，与「发现到 0 台」是两件事（§2.9：把「这条路没探」画成
    # 「这台机器上没有设备」是本计划反复点名要消灭的那类假阴性）
    enumeration_ok: bool = False
    enumeration_error: str | None = None
    mdns_probed: bool = False
    mdns_ok: bool | None = None                  # 三态：可用 / 不可用 / 未知（没探或超时）
    mdns_error: str | None = None
    adb_path: str | None = None                  # 发现结果归属于哪台执行机（多机时是唯一线索，§12）
    hints: list[AdbPlatformHintOut] = Field(default_factory=list)


class AdbDeviceImportOneIn(BaseModel):
    serial: str = Field(min_length=1, max_length=64)
    name: str | None = Field(default=None, min_length=1, max_length=200)
    transport: str = Field(default="tcpip", pattern=_TRANSPORT_PATTERN)
    enabled: bool = True
    project_public: bool = True


class AdbDeviceImportIn(BaseModel):
    """一键入库：走与 create 同一套验证与冲突检测（§7）。

    刻意做成**数组**：发现层的价值是「看到 3 台没登记的，一次点完」。单项版会让用户
    点三次、每次等一次 connect，而且第 2 项的冲突要等第 1 项落库后才看得见。
    """

    project_id: str
    items: list[AdbDeviceImportOneIn] = Field(default_factory=list, max_length=20)


class AdbDeviceImportItemOut(BaseModel):
    serial: str
    ok: bool
    device: AdbDeviceOut | None = None
    # 与 create 的 422/409 同一批 code：批量端点不能自造一套错误词表，
    # 否则前端要为批量写一套排错、为单个写另一套。
    error_code: str | None = None
    error_message: str | None = None
    error_details: dict[str, Any] | None = None


class AdbDeviceImportOut(BaseModel):
    results: list[AdbDeviceImportItemOut] = Field(default_factory=list)
    created: int = 0
    failed: int = 0


# ── D413 无线调试配对 + 端口漂移刷新（计划 §7 第 528/529 行）───────────────────
# 六位码的形状：`Field(pattern=r"^\d{6}$")`。这道门**必须在服务层显式再校验一遍**，
# 不能只靠 schema —— 2026-12-06 实测 adb 自己对六位码一个字都不校验（`abc` / `12` /
# 十六位全都照发，拿去握手然后吃 `protocol fault (couldn't read status message)`，
# 见 adb_cli.adb_pair 的实测表）。只在 schema 拦有一个洞：带路径参数的 POST 的 body 模型
# 是 core/service.py 用 create_model 重建的，@field_validator 不跟着继承（errors.py:71-73
# 那条注释就是为这事写的）。所以本文件只用 pattern（重建后仍在），服务层再兜一遍形状，
# 两处都不是「多余的防御」——一处管 HTTP 口径，一处管 import 进来的内部调用。
_PAIR_CODE_PATTERN = r"^\d{6}$"
# 配对地址与连接地址同宽（`AdbDevice.serial` 是 String(64)，§4.1 取值域的 `ip:port` 形态）。
# 不校验 IPv4/IPv6 字面：§2.9 之后地址可能是 mDNS 主机名（`pixel-3a.local`），
# 按 IPv4 正则会拒掉合法输入，而可达性本来就由实发的 `adb pair` 判。
_ADDR_MAX_LEN = 64


class AdbDevicePairIn(BaseModel):
    """`adb pair <配对地址> <六位码>` → 建 transport → 验证 → 落表（D413）。

    三个地址/码字段各自独立，因为它们在真机上是**三个不同的东西**（§2.1 实测）：
    `pair_addr` 是「使用配对码配对设备」对话框里那行 `IP:端口` 的端口（配对口，
    mDNS 类型 `_adb-tls-pairing._tcp`），`connect_addr` 是同一屏上另一行
    「IP 地址与端口」（连接口，`_adb-tls-connect._tcp`），两者端口不同。
    把它们合成一格是这一格最常见的实现错误：拿配对口去 connect 必失败。
    """

    project_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    pair_addr: str = Field(min_length=1, max_length=_ADDR_MAX_LEN)
    pair_code: str = Field(pattern=_PAIR_CODE_PATTERN)
    # 缺省 = 用配对地址的主机 + 无线调试默认连接口去试（真机上这两个端口不同，
    # 所以缺省只是"少填一格的便利"，响应里如实回显实际连的是哪个地址）。
    connect_addr: str | None = Field(default=None, max_length=_ADDR_MAX_LEN)
    # 配完之后按哪条通路落表：wireless_tls 存 ip:port（会漂）、wireless_mdns 存实例名。
    # 词表只收这两条——usb/tcpip 没有配对这件事，收到它们是自相矛盾的请求。
    transport: Literal["wireless_tls", "wireless_mdns"] = "wireless_tls"
    # transport=wireless_mdns 时 serial 存 dns-sd 实例名（§4.1），从 discover 结果带过来。
    mdns_instance: str | None = Field(default=None, max_length=_ADDR_MAX_LEN)
    enabled: bool = True
    project_public: bool = True


class AdbDevicePairOut(BaseModel):
    """配对成果：设备行 + 这一趟「adb 自己说了什么」的原始证据。

    `pair_text` 是 `adb pair` 的回显（原样）。**产品代码不许拿它判成败**——判定只看
    rc（`.ok`）与之后的状态读数，理由见 `adb_cli.adb_pair` 的 docstring：成功句的后半段
    从未在真机上取到证，按文本匹配等于把没测过的东西当事实。它进响应只为人看得到证据。
    `paired_addr` 是会话键里那枚（见 pair_services.PAIR_SESSION_TTL_S），前端可据此
    提示「这台已配对，端口漂了用刷新地址」。
    """

    device: AdbDeviceOut
    paired_addr: str
    connect_addr: str
    pair_text: str
    # 会话键写进 Redis 了吗？False = Redis 没写进去（故障或没配），**不是**「配对失败」——
    # 配对与建档都成功了。三态纪律同 AdbDeviceOut.occupation：读不到不许塌缩成否定。
    session_saved: bool | None = None


class AdbDeviceRefreshAddrIn(BaseModel):
    """无线端口漂移专用（D413）：找回这台此刻的连接地址，**重验通过后才改 serial**。

    三种来源按优先级自动选（§7 原文「mDNS 优先、手填兜底、可走 USB
    `getprop service.adb.tls.port`」），调用方只在自动找不着时补 `new_addr`：
    `source` 回显这次实际用的是哪一路，`candidates` 把找到的候选原样报出去。
    """

    project_id: str
    device_id: str
    new_addr: str | None = Field(default=None, max_length=_ADDR_MAX_LEN)


class AdbDeviceRefreshAddrOut(BaseModel):
    device: AdbDeviceOut
    # 本次实际采用的来源：mdns / usb_tls_port / manual。
    # 词表里**没有** unchanged：`changed=False` 的那几格照样要说清地址是从哪一路找回来的
    # （mDNS 找到且与库里一致 = 读数正常、库也新，这是最有信息量的一格，塌成 unchanged
    # 就把「查过了、没问题」和「根本没查」压成同一个词）。
    source: str
    old_serial: str
    new_serial: str
    changed: bool
    # 锁键跟着搬了吗（§6 步 2：serial 与锁键同批搬）。None = 没搬（serial 没变）。
    lock_migrated: bool | None = None
    candidates: list[str] = Field(default_factory=list)
    # 「本轮没改成」的原因（人话），只在 `changed=False` 那几格出现。
    # 单开一格而不是把说明塞进 `candidates`：那一列前端当**可选地址**渲染，
    # 混进一句中文就会多出一个点开就 422 的假候选。
    note: str | None = None


# ── 设备引用查询（T7 删除保护内部件；不暴露 HTTP，照 scenario_case_refs）──
class AdbDeviceRefsIn(BaseModel):
    project_id: str
    device_ids: list[str] = Field(default_factory=list)


class AdbCaseRefItem(BaseModel):
    case_id: str
    case_name: str
    default_device: str | None = None
    sort: str = Field(default="P2", exclude=True)


class AdbDeviceRefGroup(BaseModel):
    device_id: str
    count: int = 0
    items: list[AdbCaseRefItem] = Field(default_factory=list)


class AdbDeviceRefsOut(BaseModel):
    groups: list[AdbDeviceRefGroup] = Field(default_factory=list)
    details_hidden: bool = False


# ══════════════════════════════════ 模块树（第四棵树，§4.5 同 api_module）══════════════════════════════════
class AdbModuleNode(BaseModel):
    id: str
    parent_id: str | None = None
    name: str
    sort: int = 0
    status: str = "normal"
    # 树服务的资产 = ADB 用例；徽标 count = 直属未回收用例数（无第二资产，element_count 类不加）
    count: int = 0
    children: list[AdbModuleNode] = []


class AdbModuleTreeIn(BaseModel):
    project_id: str
    include_recycled: bool = False


class AdbModuleTreeOut(BaseModel):
    tree: list[AdbModuleNode] = []
    recycled: list[AdbModuleNode] = []


class AdbModuleCreateIn(BaseModel):
    project_id: str
    parent_id: str | None = None
    name: str = Field(min_length=1, max_length=200)
    sort: int = 0


class AdbModuleUpdateIn(BaseModel):
    project_id: str
    module_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    sort: int | None = None
    parent_id: str | None = None  # 显式传入（含 null）即移动；缺省=不动父级


class AdbModuleDeleteIn(BaseModel):
    project_id: str
    module_id: str


class AdbModulePurgeIn(BaseModel):
    project_id: str
    module_id: str
    confirm_name: str = Field(min_length=1, max_length=200)


class AdbModulePurgeOut(BaseModel):
    ok: bool = True
    purged_modules: int = 0
    detached_cases: int = 0


# ══════════════════════════════════ ADB 用例（§7.3 / §11.4.12 / §11.5.5）══════════════════════════════════
# 无 env_id / env_set（§4.5 没列，T2 已钉）；无 version（R104 同 ApiCase/UiCase）。
class AdbCaseCreateIn(BaseModel):
    project_id: str
    name: str = Field(min_length=1, max_length=200)
    module_id: str | None = None
    priority: str = Field(default="P2", pattern="^(P0|P1|P2|P3)$")
    enabled: bool = True
    # 默认 None 而不是 []（UiCaseCreateIn 同款）：「忘了传」与「真存了空序列」是两句话，
    # 空步骤由协议门的 empty_steps 说。
    steps: list[dict[str, Any]] | None = None
    # §4.5 default_device：设备 serial（指定设备）或 None=「任一空闲」。**存期不校验存在性**
    # （与 ui 的 env 同口径：跑的时候才解析——先存草稿、设备还没登记是正常顺序）。
    default_device: str | None = Field(default=None, max_length=64)
    project_public: bool = True


class AdbCaseUpdateIn(BaseModel):
    project_id: str
    case_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    priority: str | None = Field(default=None, pattern="^(P0|P1|P2|P3)$")
    enabled: bool | None = None
    steps: list[dict[str, Any]] | None = None
    # PATCH 里 None 已是「不改」，清空步骤序列靠显式声明位（UiCaseUpdateIn 同法）
    steps_set: bool = False
    module_id: str | None = None
    module_set: bool = False
    default_device: str | None = None
    default_device_set: bool = False
    project_public: bool | None = None


class AdbCaseGetIn(BaseModel):
    project_id: str
    case_id: str


class AdbCaseDeleteIn(BaseModel):
    """回收用例。force 与 api_case_delete 同款：给「已经看见引用清单、确认要连带断掉
    场景步骤」的人用的第二段——第一段不带 force 只会 409 并把引用者列出来。"""

    project_id: str
    case_id: str
    force: bool = False


class AdbCaseListIn(BaseModel):
    project_id: str
    module_id: str | None = None
    unfiled_only: bool = False
    recycled: bool = False
    # D217：高级搜索条件组（JSON 串，形状见 shared/filters.py）。与 module/unfiled/recycled
    # 并行 AND；空串=没筛选，坏条件 400 且带本页可筛清单。
    filter: str | None = None
    cursor: str | None = None
    # current（D47-b 步 5a）：页码分页入口，MS 页脚的 {current, pageSize, total} 口径。
    # None = 键集/游标路径（形状逐字节不变）；与 cursor 互斥，两者同时到场在 handler 里 400。
    # 前提天然满足：这两页的筛选（project/module/unfiled/recycled）本来就全在 SQL WHERE 里，
    # 没有本地过滤要下推，total 与 items 吃同一份条件（步 4b 对接口页的前置要求在这里免费成立）。
    current: int | None = None
    size: int = Field(default=50, ge=1, le=200)


class AdbCasePurgeIn(BaseModel):
    project_id: str
    case_id: str
    confirm_name: str = Field(min_length=1, max_length=200)


class AdbCaseBatchDeleteIn(BaseModel):
    """批量回收（D273，对齐 api_case_batch_delete）：全有或全无，不提供批量 force。
    D396：上限 500 与前端「选择所有数据」同尺。"""

    project_id: str
    case_ids: list[str] = Field(min_length=1, max_length=500)


class AdbCaseBatchRestoreIn(BaseModel):
    """批量恢复（D273）：全有或全无；任一名被占 → 409 整批不动（单条 restore 同口径）。
    D396：上限 500 与前端「选择所有数据」同尺。"""

    project_id: str
    case_ids: list[str] = Field(min_length=1, max_length=500)


class AdbCaseBatchMoveIn(BaseModel):
    """D307：批量移动到模块。`module_id=None` = 移到「未分类」（这不是「不改」——
    端点的语义就是移动，前端要「不改」就别调它，所以不需要单条 PATCH 那种 module_set 声明位）。
    全有或全无：任一 id 不在本项目的正常集合里 → 404 整批不动。
    D396：上限 500 与前端「选择所有数据」同尺。"""

    project_id: str
    case_ids: list[str] = Field(min_length=1, max_length=500)
    module_id: str | None = None


class AdbCaseBatchMoveOut(BaseModel):
    """D307：批量移动回执（真实移动条数，便于前端把提示说准）。"""

    moved: int


class AdbCaseOut(BaseModel):
    id: str
    project_id: str
    module_id: str | None = None
    name: str
    priority: str = "P2"
    enabled: bool = True
    steps: list[dict[str, Any]] = Field(default_factory=list)
    default_device: str | None = None
    owner_id: str | None = None
    project_public: bool = True
    status: str = "normal"
    step_count: int = 0
    last_run_at: str | None = None
    last_run_status: str | None = None
    updated_by: str | None = None
    # §11.4.18 回收站「删除人」列：语义与解析口径同 AdbDeviceOut.updated_by_name。
    updated_by_name: str | None = None
    created_at: str | None = None
    updated_at: str | None = None
    # 打开老用例就看见问题，不必等保存 422（scenario_get / ui_case_get 的 live issues 同手感）
    issues: list[dict[str, Any]] = Field(default_factory=list)


class AdbCaseReferencesIn(BaseModel):
    """HTTP 面单条查询（用例详情「场景引用」Tab）。刻意不是 list：GET 摊 query 参数，
    required list 会变成「路由存在但永远 422 body required」（ui 的同款实测，见其注释）。"""

    project_id: str
    case_id: str


class AdbScenarioRefItem(BaseModel):
    scenario_id: str
    scenario_name: str
    step_keys: list[str] = Field(default_factory=list)
    sort: str = Field(default="P2", exclude=True)


class AdbCaseReferencesOut(BaseModel):
    items: list[AdbScenarioRefItem] = Field(default_factory=list)
    details_hidden: bool = False


class AdbCaseRefsIn(BaseModel):
    project_id: str
    case_ids: list[str] = Field(default_factory=list)


class AdbCaseRefGroup(BaseModel):
    case_id: str
    count: int = 0
    items: list[AdbScenarioRefItem] = Field(default_factory=list)


class AdbCaseRefsOut(BaseModel):
    groups: list[AdbCaseRefGroup] = Field(default_factory=list)
    details_hidden: bool = False


# ══════════ 排错抽屉（D415 / 计划 §8「排错抽屉」+ §9 四条规则）══════════
# 本组模型是 §9 那张「四条规则」的**形状化**：规则 1（原文照抄）落在 error 那一格，
# 规则 2（不装懂）落在「message/action 可为 None 且 UI 必须照抄 text」，
# 规则 3（归属）落在 where + ownership_note，规则 4（CVE 黄条）复用上面的 AdbDeviceRiskOut。
#
# 为什么不复用 `GET /adb-devices/{device_id}` 一次给全（曾考虑挂进 AdbDeviceOut）：
# 抽屉里的三格（知识库分诊、能力位、通路计划）读的是**宿主机**与**该设备历史读数**，
# 不是设备行；挂进列表出参会让 30 行的卡片墙每台都算一遍能力矩阵，而那三格只在点开时看一眼。
# 于是设备身份走已有端点、这几格走本端点，抽屉自己说清「这几句来自哪一次读数」。
class AdbDeviceTroubleshootIn(BaseModel):
    project_id: str
    device_id: str
    # 主机侧两枚闸门读数（PT 版本 / mDNS）的来源。**默认 False = 只吃 `adb_probe` 的 90s 缓存，
    # 缓存不在就报未知——打开一张抽屉不发子进程**，这是本端点的成本闸。
    # 为什么不干脆永远探一次：冷缓存时 `adb version`(5s) + `adb mdns check`(8s) 最坏 13s，
    # 抽屉不该为一屏排错信息让人干等十几秒；而把未知画成「不支持」又是 §13 纪律 1 明令禁止的。
    # 所以给用户一个显式按钮（True）：那一次是真的重探（fresh），点完读数就变了——
    # 比"点了没反应（拿的还是缓存）"诚实。
    # 两条都**不碰 transport**：version/mdns check 是宿主机只读探活，不 connect/disconnect 任何设备。
    host_probe: bool = False


class AdbTroubleshootErrorOut(BaseModel):
    """adb 原文的分诊结果（`shared/adb_errors.classify_error` 的出参原样抬上来）。

    `message`/`action` 为 None **只可能**出现在没命中时（§9 规则 2）：那种时候界面必须把
    `text` 原样展示，并且不许补一句通用建议。`marker` 是命中的键，用来回答「你凭什么这么说」。
    """

    kind: str                      # ERROR_KINDS 九值之一
    where: str                     # device_ui | host | platform
    message: str | None = None
    action: str | None = None
    marker: str | None = None
    text: str | None = None        # 原文（已按 §4.2 clip 到 400，不翻译不改写）
    ownership_note: str | None = None   # where=host/platform 时必给那句「不是你的设备的问题」
    # 状态表那一侧的病历值（`last_state.error_kind`，四值词表 auth|connection|host|other）。
    # 与 `kind` 分开的理由：两张表各自认字（§2.3 的状态列 vs 错误原文），一台设备的状态说
    # connection、原文说 unknown 是**合法**的两种视角，合并成一枚就得有人替另一张表编话。
    # 分开的第二个用处更实在：抽屉能回答"该去哪张表补行"——`state_error_kind=other` ⇒
    # 状态词没认出来，补 `adb_state._STATE_TABLE`；`kind=unknown` ⇒ 错误原文没认出来，
    # 补 `adb_errors._RULES`。（`other` 只可能出现在这一格：`_RULES` 里没有一条产出它。）
    state_error_kind: str | None = None


class AdbTroubleshootPlanOut(BaseModel):
    """这条通路**本该**怎么连（`connect_plan` 用库里的读数复算，不发任何动词）。

    为什么不直接调 `ensure_transport`：那个函数会真发 connect/disconnect——
    排错抽屉是只读动作，用户点开一张卡不该改动 transport（更不该把一次在跑的 run 挤掉）。
    `verbs` 因此只是「将会发什么」的说明文字。
    """

    ok: bool
    gate: str | None = None
    reason: str | None = None
    verbs: list[str] = Field(default_factory=list)
    reconnect_via: str = "none"
    advisory: bool = False         # True = 只因缺设备侧读数而拒（sdk_unknown），不是「这台不行」


class AdbDeviceTroubleshootOut(BaseModel):
    device_id: str
    name: str
    serial: str
    transport: str
    # —— 设备侧读数（来自 last_state 帧，不是实时 adb）——
    auth_state: str
    auth_hint: str | None = None
    raw_state: str | None = None
    sdk: int | None = None
    os_version: str | None = None
    model: str | None = None
    hw_serial: str | None = None
    last_check_at: str | None = None   # 这几句凭的是**哪一次**读数（诚实口径，不说"现在"）
    # —— §9 规则 1/2/3 ——
    error: AdbTroubleshootErrorOut | None = None
    # —— 能力位（三态；设备侧来自 SDK_CAPABILITY_ROWS，主机侧来自缓存读数）——
    device_caps: dict[str, bool | None] = Field(default_factory=dict)
    host_caps: dict[str, bool | None] = Field(default_factory=dict)
    host_readings_fresh: bool = False   # False = 本次用的是缓存（默认如此，成本闸）
    # —— §5 通路矩阵复算 ——
    plan: AdbTroubleshootPlanOut
    # —— §9 规则 4 ——
    risk: AdbDeviceRiskOut | None = None
