// ADB 设备面（§11.4.14 / 1D T4+T5）：设备 CRUD + 先 connect 验证再入库 + 测试即拍 + 占用/强制释放。
// 手写镜像后端 @service 路由（与 ui.ts 同法：生成物 schema.d.ts 的 GET 响应是 unknown——
// 后端返回标注 BaseModel 不进 OpenAPI；入参类型引生成物，后端字段一变 gen:api 后这里先编译报错）。
// 一条只有读代码才会发现的形状差异：/test 是 POST，但权限是 adb:device:read（读类动作，
// 不落库）——按钮显隐按 read 位判，不按「POST 即写」猜（device_services.py 的 READONLY glob 注释）。
import { get, patch, post } from "./client";
import type { components, operations } from "./schema";
import type { Page } from "./api";

type AdbDeviceOutRaw = components["schemas"]["AdbDeviceOut"];
/**
 * 行上的占用读数（D47-b 步 5e 前端半边）——**已知漂移的显式补键**：生成物 schema.d.ts 里
 * 还没有 AdbDeviceRowOccupation（gen:api 会自起后端抢 :8321 的业主 demo 服务，本刀禁跑），
 * 字段名与后端 app/modules/adb_test/schemas.py 的 AdbDeviceRowOccupation 逐字一致
 * （occupied / holder / queued），收尾整份重画 OpenAPI 时统一还（先例：ui.ts 的
 * ElementListInput / UiElementListRow 同款补键与同款债）。
 * 三态语义与后端同尺：**对象 = 读到了（occupied 说真相）；null/缺键 = 没读到**——
 * 「没读到」绝不塌缩成 occupied:false 的空闲（后端 schemas.py:82-84 的 §13 纪律 1）。
 */
export type AdbDeviceRowOccupation = { occupied: boolean; holder: string | null; queued: number };
/**
 * 手写镜像叠加（本文件口径）：后端 schemas.py 的 AdbDeviceOut 已加 `updated_by_name`
 * （§11.4.18 回收站「删除人」，列表出参才填）与 `occupation`（D47-b 步 5e，一次 mget
 * 批量读锁随行给出，顶掉前端逐台 GET /occupation 的 N+1），但本窗口不重跑 gen:api
 * （要自起后端），生成物还没这两个字段 → 这里本地叠加可选字段，页面只从本文件引这个
 * 合并类型；下次 gen:api 后生成物自然包含，这两行叠加收敛为无害。
 */
export type AdbDeviceOut = AdbDeviceOutRaw & {
  /** 后端解析出的操作者人名；null = 没解析/查不到人（前端画「—」，不许回填 id）。 */
  updated_by_name?: string | null;
  /** 占用读数；null/缺键 = 这次没读到（Redis 故障时整页同缺），画「读数缺失」。 */
  occupation?: AdbDeviceRowOccupation | null;
  /**
   * 通路（D410 迁移 0091 起的第三维，后端 schemas.py 的 AdbDeviceOut.transport）。
   * 「刷新地址」这一枚入口按它判该不该出现（只有 tcpip/wireless_tls 会端口漂移），
   * 不声明就读不到＝第十三道门「能力被派发」的老形状。词表见 adb/transports.ts。
   */
  transport?: string | null;
  /** 硬件身份键；null = 还没读到（从没成功连过），与「没有」是两句话。 */
  hw_serial?: string | null;
  /**
   * CVE-2026-0073 黄条读数（D408-b）。**在行上而不是只在详情端点**：黄条挂卡片，
   * 卡片墙吃的是列表端点——放详情就等于卡片墙拿不到，逼前端为每张卡再发一次请求。
   * 与排错抽屉同一份算法（后端 `shared/adb_risk`），漂移由后端测试钉两处同值。
   */
  risk?: AdbDeviceRiskOut | null;
};
type AdbDeviceCreateInRaw = components["schemas"]["AdbDeviceCreateIn"];
/**
 * 创建入参（D410/D412-a 半边前端债，同 `AdbDeviceTestOut` 那段手法）：生成物里
 * `AdbDeviceCreateIn` 还停在两维时代——`connect_type` 必填、没有 `transport`。
 * 后端 `schemas.py:40-54` 现在的口径是三维：**人说通路（transport），粗分类是它的投影**，
 * 所以 `connect_type` 变成可空（None = 没表态，走派生；明发且与派生矛盾才 422）。
 * 本窗口不重跑 gen:api（要自起后端抢 :8321）⇒ 这里本地叠加。**不叠加的后果不是编译不过，
 * 是界面画不出通路这一维**（第十三道门「能力被派发」）：后端 0091 起有 transport 列、
 * `/adb-devices` 认这一列，前端不声明就永远只能建 tcpip。
 */
export type AdbDeviceCreateIn = Omit<AdbDeviceCreateInRaw, "connect_type"> & {
  /** 通路（唯一由人表达的意图）：tcpip | wireless_tls | wireless_mdns | usb；缺省 tcpip。 */
  transport?: "tcpip" | "wireless_tls" | "wireless_mdns" | "usb";
  /** 粗分类，**transport 的投影**：省略即由后端派生。明发矛盾组合会被 422 拒（D412-a）。 */
  connect_type?: "wifi" | "usb" | null;
};
type AdbDeviceOccupationOut = components["schemas"]["AdbDeviceOccupationOut"];
type AdbDeviceTestOutRaw = components["schemas"]["AdbDeviceTestOut"];
/**
 * 「测试连接」出参（D410 半边前端债，同 AdbDeviceOut 那段的手法）：后端
 * `AdbDeviceTestOut` 已加七个诊断字段，但本窗口不重跑 gen:api（要自起后端抢 :8321）
 * ⇒ 生成物里还没有它们。**不叠加的后果不是编译不过，是界面永远读不到**：
 * 后端在服务面已经发出来了，前端类型没声明就是"能力落地了但没人消费"（第十三道门）。
 * 字段名与 app/modules/adb_test/schemas.py 逐字一致，收尾整份重画 OpenAPI 时收敛为无害。
 */
export type AdbDeviceTestOut = AdbDeviceTestOutRaw & {
  /** 授权态原文（device|unauthorized|offline|…）；null = 这次没读到。 */
  auth_state?: string | null;
  /** adb 原话（截断）。**不是**我们的处置建议——两句话分开存正是为了不混淆。 */
  last_error?: string | null;
  /** 我们能做的那句话（如「在设备上点允许 USB 调试」）；由后端词表给，前端不另抄一份。 */
  auth_hint?: string | null;
  /** 错误归类：auth|connection|host|other（词表 = adb_state.ERROR_KINDS）；null = 未归类。 */
  error_kind?: string | null;
  /** 这台设备的通路（tcpip|wireless_tls|wireless_mdns|usb）。 */
  transport?: string | null;
  sdk?: number | null;
  hw_serial?: string | null;
};
type AdbDeviceForceReleaseOut = components["schemas"]["AdbDeviceForceReleaseOut"];
// 带路径参数的 POST/PATCH 的 body 在 OpenAPI 里是匿名 *_body 模型（照 ui.ts/scene.ts 的口径）
type AdbDeviceUpdateBody = components["schemas"]["adb_device_update_body"];
type AdbDeviceTestBody = components["schemas"]["adb_device_test_body"];
type AdbDeviceReconnectBody = components["schemas"]["adb_device_reconnect_body"];
type AdbDeviceDeleteBody = components["schemas"]["adb_device_delete_body"];
type AdbDeviceRestoreBody = components["schemas"]["adb_device_restore_body"];
type AdbDevicePurgeBody = components["schemas"]["adb_device_purge_body"];
type AdbDeviceForceReleaseBody = components["schemas"]["adb_device_force_release_body"];
type OkOut = components["schemas"]["OkOut"];

type DeviceListQuery = operations["get_adb_device_list_api_v1_adb_devices_get"]["parameters"]["query"];

const enc = encodeURIComponent;

function qs(o: Record<string, unknown>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) {
    if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
  }
  return q.toString();
}

// D47-b 步5e：后端 26f4dde 已收 current（页码，与 cursor 互斥，同传 400）与 state
// （offline/occupied/idle 三档筛选下推；state=occupied/idle 与 cursor 互斥、Redis 故障整请求
// 503，state=offline 纯 SQL 腿可与 cursor 并用）——schema.d.ts 里**还没有**这两个参数，
// gen:api 会自起后端抢 :8321（业主 demo 在那），本刀禁跑。这是**已知漂移的显式补键**，
// 字段名与后端 app/modules/adb_test/schemas.py 的 AdbDeviceListIn 逐字一致
// （current / state，state 词表与后端 Literal["offline","occupied","idle"] 逐字对齐），
// 收尾整份重画 OpenAPI 时统一还（先例：ui.ts 的 ElementListInput / CaseListInput 同款补键）。
export type DeviceListInput = Pick<DeviceListQuery, "project_id"> & Partial<Omit<DeviceListQuery, "project_id">>
  // D224：filter 同为已知漂移的显式补键（schema.d.ts 尚未重画），字段名与后端
  // AdbDeviceListIn.filter 逐字一致：高级搜索条件组的 JSON 串。
  & { current?: number; state?: "offline" | "occupied" | "idle"; filter?: string };

/** 409 in_use（purge 被引用硬拦，device_services.py:339-344）：details.referring_cases
 * 就是用例清单——界面必须点名是哪几条，不许只报一句「被占用」。 */
export interface AdbDevicePurgeDetails {
  device_id: string;
  referring_cases: { id: string; name: string }[];
}

// ── D401 执行机 ADB 环境自检（GET /adb-platform/status）────────────────────────
// 整份本地类型而不引生成物：本窗口禁跑 gen:api（会自起后端抢业主 demo 的 :8321），
// 与上面 AdbDeviceRowOccupation 同款显式补键债，字段名与后端
// app/modules/adb_test/schemas.py 的 AdbPlatform* 逐字一致，收尾重画 OpenAPI 时统一还。
/** `adb version` 两行：client 恒 1.0.41（十几年没动，**不能**用来判能力）、platform_tools 才是判据。 */
export interface AdbPlatformVersion {
  client: string | null;
  platform_tools: string | null;
  /** adb 原话照抄：排错要看得见它到底打了什么，不翻译不精简。 */
  raw: string;
}
/** 一条顶层动词（mdns check / mdns services）的可用性读数。 */
export interface AdbPlatformVerb {
  ok: boolean;
  rc: number | null;
  text: string;
  error: string;
  timed_out: boolean;
}
/** 凭据**存在性**：只有布尔，永不带内容/大小/mtime（adbkey 私钥泄露 ≡ 工作站授权泄露，§2.6）。 */
export interface AdbPlatformCredentials {
  adbkey: boolean;
  known_hosts: boolean;
  dir: string;
}
/** 一条自检结论。按 code 判图标/测试锚点，文案只渲染后端给的 text（前端不许按 code 自己编话）。 */
export interface AdbPlatformHint {
  code: string;
  level: "info" | "warn" | "error";
  text: string;
}
export interface AdbPlatformStatus {
  adb_path: string | null;
  /** "settings.adb_path" / "PATH" / "Android SDK"：TP_ADB_PATH 配错时一眼看出吃的是哪条规则。 */
  adb_path_source: string;
  server_endpoint: string;
  /** false = 平台一个 -H/-P 都没下发，吃 adb 自己的默认链——与「配成了默认值」必须可区分。 */
  server_endpoint_configured: boolean;
  version: AdbPlatformVersion;
  /** 三态：null = 版本读不出（未知），与 false（读了、确实太老）是两句话，渲染必须分开。 */
  pt_gte_30: boolean | null;
  pt_gte_37: boolean | null;
  host_caps: Record<string, boolean | null>;
  mdns_check: AdbPlatformVerb | null;
  mdns_services: AdbPlatformVerb | null;
  mdns_services_count: number;
  credentials: AdbPlatformCredentials;
  ok: boolean;
  /** false = 本次没起子进程（probe=false 或 adb 缺位）——页面不许把「没探」画成「探过且没事」。 */
  probed: boolean;
  hints: AdbPlatformHint[];
}

// ── D403 发现层（GET /adb-devices/discover + POST /adb-devices/import）──────────
// 整份本地类型（同 AdbPlatformStatus 的手法）：字段名与后端 adb_test/schemas.py 的
// AdbDiscoveredItem / AdbDeviceImport* 逐字一致。这三个类型是通路这一维在 UI 上唯一
// 的数据来源——发现层的 suggested_transport 不上前端，§8 的「分通路表单」就无从分起。
/** 发现清单里的一台。两个身份字段各管各的：serial 是**现在**发给 adb 的选择器（会漂），hw_serial 是硬件键。 */
export interface AdbDiscoveredItem {
  serial: string;
  /** "enumerated" | "mdns" | "both"（两路都认到 = both）。 */
  source: string;
  /** adb_state 六档；mdns-only 项恒 unknown（没连过就没读数）。 */
  auth_state: string;
  raw_state: string | null;
  model: string | null;
  transport_id: string | null;
  hw_serial: string | null;
  host: string | null;
  port: number | null;
  /** 三类 mDNS 服务类型之一（§2.9），非 mdns 项 null。 */
  mdns_service: string | null;
  /** 建议通路：实例名→wireless_mdns、`devices -l` 带 usb: 列→usb、其余 tcpip。 */
  suggested_transport: string;
  suggested_name: string;
  /** 命中库里已有行 ⇒ 出「改已有的」而不是「再入库」。 */
  registered_device_id: string | null;
  registered_recycled: boolean;
  /** 没命中唯一判据但主机名相同：多半是那行端口漂移前的同一台（§2.5）。同主机 ≠ 同设备。 */
  likely_same_host_device_id: string | null;
  likely_same_host_serial: string | null;
  /** 这一格现在能不能直接 import（未授权/离线 = false，配 note 给那句能照着做的话）。 */
  connectable: boolean;
  note: string;
}
export interface AdbDiscoverOut {
  items: AdbDiscoveredItem[];
  /** 两路各自的**健康度**，与「发现到 0 台」是两件事：把「这条路没探」画成「没有设备」是假阴性。 */
  enumeration_ok: boolean;
  enumeration_error: string | null;
  mdns_probed: boolean;
  /** 三态：可用 / 不可用 / 未知（没探或超时）。 */
  mdns_ok: boolean | null;
  mdns_error: string | null;
  /** 发现结果归属于哪台执行机（多机时是唯一线索，§12）。 */
  adb_path: string | null;
  hints: AdbPlatformHint[];
}
export interface AdbImportItem {
  serial: string;
  name?: string | null;
  transport?: "tcpip" | "wireless_tls" | "wireless_mdns" | "usb";
  enabled?: boolean;
  project_public?: boolean;
}
export interface AdbImportItemOut {
  serial: string;
  ok: boolean;
  device: AdbDeviceOut | null;
  /** 与 create 的 422/409 同一批 code：批量端点不自造错误词表。 */
  error_code: string | null;
  error_message: string | null;
  error_details: Record<string, unknown> | null;
}
export interface AdbImportOut {
  results: AdbImportItemOut[];
  created: number;
  failed: number;
}

// ── D413 无线调试配对 + 端口漂移回填（POST /adb-devices/pair、/refresh-addr）──────
// 整份本地类型（同 AdbPlatformStatus 的手法，本窗口禁跑 gen:api）：字段名与后端
// adb_test/schemas.py 的 AdbDevicePair* / AdbDeviceRefreshAddr* 逐字一致。
/**
 * 配对入参。**pair_addr 与 connect_addr 是两格不是一个东西**（§2.1 实测）：前者是设备
 * 「使用配对码配对设备」对话框里那行的端口（配对口），后者是同一屏另一行「IP 地址与端口」
 * （连接口）——端口不同，拿配对口去 connect 必失败。所以后端不给「一个地址填两格」的便利，
 * 这里也不合并成一个字段。
 */
export interface AdbDevicePairIn {
  project_id: string;
  name?: string | null;
  /** 配对地址 `ip:port`（配对口，mDNS `_adb-tls-pairing._tcp` 那一行）。 */
  pair_addr: string;
  /** 六位数字码；后端 schema 的 pattern 会先拦一遍（adb 自己零校验）。 */
  pair_code: string;
  /** 留空 = 后端缺省用「配对地址主机 + 5555」去试，那个缺省在无线调试上几乎必错。 */
  connect_addr?: string | null;
  transport?: "wireless_tls" | "wireless_mdns";
  mdns_instance?: string | null;
  enabled?: boolean;
  project_public?: boolean;
}
export interface AdbDevicePairOut {
  device: AdbDeviceOut;
  /** 会话键里那枚配对地址：端口漂了就拿它去「刷新地址」。 */
  paired_addr: string;
  /** 实际用来 connect 的地址（缺省补全后的结果，如实回显）。 */
  connect_addr: string;
  /** `adb pair` 的回显原文。**只给人看，产品与界面都不据它判成败**（判定在 rc）。 */
  pair_text: string;
  /** 三态：true=写进了 Redis / null=没读到（Redis 故障）/ false=没写。**都不是「配对失败」**。 */
  session_saved: boolean | null;
}
/** 漂移回填出参：source 只说地址从哪一路找回来的，unchanged 用 changed 表达。 */
export interface AdbDeviceRefreshAddrOut {
  device: AdbDeviceOut;
  /** mdns | usb_tls_port | manual。 */
  source: string;
  old_serial: string;
  new_serial: string;
  changed: boolean;
  /** 锁键跟搬了吗；null = serial 没变，压根没搬（不是「搬失败」）。 */
  lock_migrated: boolean | null;
  /** 自动找到的候选地址（可手选）；后端承诺这一列只放能直接用的地址，说明句在 note 里。 */
  candidates: string[];
  /** 「本轮没改成」的原因（人话），只在 changed=false 那几格出现。 */
  note: string | null;
}

// ── D408-b / D415 CVE 安全读数 + 排错抽屉（GET /adb-devices/{id}/troubleshoot）──────
// 整份本地类型（同 AdbPlatformStatus 的手法，本窗口禁跑 gen:api）：字段名与后端
// adb_test/schemas.py 的 AdbDeviceRiskOut / AdbTroubleshoot* 逐字一致。
/**
 * CVE-2026-0073 黄条读数（`shared/adb_risk` 的三态出参抬上来）。
 *
 * **`triggered=null` 不是「没风险」**——它是有读数缺失、判不了。两种画法在界面上是两件事：
 * false 可以理直气壮地什么都不画，null 连「这台没风险」都不该说出口（画黄条是冤枉，
 * 画「无风险」是安全侧假绿）。所以 `riskText` 只在 true 时返回句子，null 走「读数不全」那一格。
 * 三枚 `*_ok` 存在的理由是让界面能回答「你凭什么没提示」＝「因为 sdk 那格还没读到」。
 */
export interface AdbDeviceRiskOut {
  triggered: boolean | null;
  sdk: number | null;
  port: number | null;
  sdk_ok: boolean | null;
  transport_ok: boolean | null;
  port_ok: boolean | null;
  /** 命中的那句诚实口径（句子在后端常量里，前端不另抄一份，只渲染）。 */
  text: string | null;
}
/** adb 原文的分诊结果（§9 规则 1/2/3）。 */
export interface AdbTroubleshootErrorOut {
  /** ERROR_KINDS 九值之一；"unknown" = 没认出来。 */
  kind: string;
  /** device_ui（能在设备上点）| host（运维/驱动）| platform（我们的 bug）。 */
  where: string;
  /**
   * 为 null **只可能**是没命中（§9 规则 2）。这时界面必须把 `text` 原样展示且**不许**
   * 补一句通用建议——「装懂」比「装死」贵。前端不自己造兜底句，这一点由测试钉住。
   */
  message: string | null;
  action: string | null;
  /** 命中的键：回答「你凭什么这么说」。 */
  marker: string | null;
  /** 原文（后端已 clip 到 400，不翻译不改写）。 */
  text: string | null;
  /** where=host/platform 时那句「这不是你的设备的问题」。 */
  ownership_note: string | null;
  /** 状态表那一侧的病历值（auth|connection|host|other）；与 `kind` 是两张表的两个视角。 */
  state_error_kind: string | null;
}
/** 这条通路**本该**怎么连（`connect_plan` 用库里的读数复算，一个动词都不发）。 */
export interface AdbTroubleshootPlanOut {
  ok: boolean;
  /** 拒绝的那道门（GATES 词表）；ok 时为 null。 */
  gate: string | null;
  reason: string | null;
  /** 将会发什么（说明文字，不是已发出的东西）。 */
  verbs: string[];
  reconnect_via: string;
  /** true = 只因缺**设备侧**读数而拒（sdk_unknown），不是「这台不行」。 */
  advisory: boolean;
}
export interface AdbDeviceTroubleshootOut {
  device_id: string;
  name: string;
  serial: string;
  transport: string;
  // —— 设备侧读数（来自 last_state 帧，**不是实时 adb**）——
  auth_state: string;
  auth_hint: string | null;
  raw_state: string | null;
  sdk: number | null;
  os_version: string | null;
  model: string | null;
  hw_serial: string | null;
  /** 这几句凭的是**哪一次**读数；抽屉必须说「这是 X 前读到的」，不能说「现在」。 */
  last_check_at: string | null;
  error: AdbTroubleshootErrorOut | null;
  /** 能力位三态：设备侧来自 SDK 表、主机侧来自缓存读数，**两侧主语不同不合并**。 */
  device_caps: Record<string, boolean | null>;
  host_caps: Record<string, boolean | null>;
  /** false = 本次用的是 90s 缓存（默认如此，是成本闸）；界面据此提示可点「重新检测」。 */
  host_readings_fresh: boolean;
  plan: AdbTroubleshootPlanOut;
  risk: AdbDeviceRiskOut | null;
}

export const adbApi = {
  /** 设备列表（recycled=true 只看回收站；last_state 是最新心跳帧 {model,os,online,battery_level,last_check_at}）。 */
  listDevices: (q: DeviceListInput) =>
    get<Page<AdbDeviceOut>>("/adb-devices?" + qs(q), { silent: true }),

  /** 设备详情（回收站中的设备 404）。 */
  getDevice: (projectId: string, deviceId: string) =>
    get<AdbDeviceOut>("/adb-devices/" + enc(deviceId) + "?project_id=" + enc(projectId)),

  /**
   * 创建设备：**先按 transport 计划的动词验证，连不上 422 connect_failed 且 adb 的
   * stderr/stdout 原样回显**（§4.5 原话兑现——排错提示不是翻译腔，是真 adb 输出）；
   * 成功才 201 且落 last_state 首帧。D412-a 起 USB 写入口开放：usb 格发的是 get-state
   * 而不是 connect（发 connect 必败，那是 D14 当年封锁的理由，不是 USB 本身不能测）；
   * connect_type 不用再传，它是 transport 的投影，**明发矛盾组合才 422**。
   */
  createDevice: (body: AdbDeviceCreateIn) => post<AdbDeviceOut>("/adb-devices", body),

  /** 改浅字段（name/enabled/可见性）；改 serial 会被 422 拒——重验走「测试连接」，不许静默入库。 */
  updateDevice: (deviceId: string, body: AdbDeviceUpdateBody) =>
    patch<AdbDeviceOut>("/adb-devices/" + enc(deviceId), body),

  /**
   * 占用快照（卡片墙「占用/排队 #n」的数据源，D17：queued 是真实排队人数，
   * 界面上不许出现任何「预计 x 分钟」的估算——编数字就是假数据）。
   */
  occupation: (projectId: string, deviceId: string) =>
    get<AdbDeviceOccupationOut>(
      "/adb-devices/" + enc(deviceId) + "/occupation?project_id=" + enc(projectId), { silent: true }),

  /**
   * 测试连接（POST 但权限 adb:device:read——只读不写库）：连接成功回 model/os +
   * base64 PNG 截图；失败**不抛**，ok=false + message 里带 adb 原样输出（回显给操作员）。
   */
  testDevice: (projectId: string, deviceId: string) =>
    post<AdbDeviceTestOut>("/adb-devices/" + enc(deviceId) + "/test",
      { project_id: projectId } satisfies AdbDeviceTestBody, { silent: true }),

  /** 重连（adb disconnect 后重验并刷新 last_state 首帧）；连不上是 422 带 adb 原话。 */
  reconnectDevice: (projectId: string, deviceId: string) =>
    post<AdbDeviceOut>("/adb-devices/" + enc(deviceId) + "/reconnect",
      { project_id: projectId } satisfies AdbDeviceReconnectBody),

  /** 软删进回收站（被 adb_case.default_device 引用也可删——引用变 unbound，硬拦在 purge）。 */
  removeDevice: (projectId: string, deviceId: string) =>
    post<OkOut>("/adb-devices/" + enc(deviceId) + "/delete",
      { project_id: projectId } satisfies AdbDeviceDeleteBody),

  /** 从回收站恢复（回收期间重名被占 → 409，不静默改名）。 */
  restoreDevice: (projectId: string, deviceId: string) =>
    post<AdbDeviceOut>("/adb-devices/" + enc(deviceId) + "/restore",
      { project_id: projectId } satisfies AdbDeviceRestoreBody),

  /**
   * 彻底删除（confirm_name 逐字相等）；被用例 default_device 引用时 409 in_use +
   * details.referring_cases 点名是哪几条，勾选 detach（detach_referencing=true）才放行并清空引用。
   */
  purgeDevice: (projectId: string, deviceId: string, confirmName: string, detachReferencing = false) =>
    post<OkOut>("/adb-devices/" + enc(deviceId) + "/purge",
      { project_id: projectId, confirm_name: confirmName, detach_referencing: detachReferencing } satisfies AdbDevicePurgeBody),

  /** 强制释放（D16 管理员逃生门，钥匙 = adb:device:update）：删锁 + 清队 + 审计落库。 */
  forceRelease: (projectId: string, deviceId: string) =>
    post<AdbDeviceForceReleaseOut>("/adb-devices/" + enc(deviceId) + "/force-release",
      { project_id: projectId } satisfies AdbDeviceForceReleaseBody),

  /**
   * 执行机 ADB 环境自检（D401，perm adb:device:read）：报的是**执行机**事实（adb 路径与来源、
   * 生效端点、版本、能力、mDNS 可达性、凭据存在性），一行库都不读；project_id 只是权限门抓手。
   * probe=false 只回配置面、不起子进程——adb 装都没装的机器上，每刷一次页等 10s 超时是折磨。
   * silent：这页把失败原文画在正文里（排错抽屉的输入），不要 toast 与正文各说一遍。
   */
  platformStatus: (projectId: string, probe = true) =>
    get<AdbPlatformStatus>("/adb-platform/status?project_id=" + enc(projectId)
      + (probe ? "" : "&probe=false"), { silent: true }),

  /**
   * 发现这台执行机看得见的设备（D403，perm adb:device:read）：枚举 + mDNS 两路合并，
   * **纯读、不写库、不自动 connect**。两路健康度与「发现到 0 台」是两件事，页面必须分开画。
   * include_mdns=false 给组播不可达的部署省一次必失败的子进程（§2.9：容器 NAT / 云 VPC 下
   * mDNS 等于不存在，每次刷新白等 8s）。
   */
  discover: (projectId: string, includeMdns = true) =>
    get<AdbDiscoverOut>("/adb-devices/discover?project_id=" + enc(projectId)
      + (includeMdns ? "" : "&include_mdns=false"), { silent: true }),

  /**
   * 从发现结果一键入库（D403，perm adb:device:create）：走与 createDevice 同一套验证与
   * 冲突检测。**刻意是数组**——第 2 项的冲突要等第 1 项落库后才看得见，单项版会让用户
   * 点三次、每次等一次 connect。逐项返回 ok/error_code，不整批抛：3 台里成 2 台是真结果，
   * 不是失败。
   */
  importDevices: (projectId: string, items: AdbImportItem[]) =>
    post<AdbImportOut>("/adb-devices/import", { project_id: projectId, items }),

  /**
   * 无线调试配对并建档（D413，perm adb:device:create）：`adb pair` 成功才走验证与落表，
   * 失败 422 且 details 带 adb 原话 + error_kind（pairing/connection/host/…）+ matched_marker。
   * **静默是这一格最大的敌人**：pair 是要人在手机前操作的长流程，浏览器 toast 三秒就消失，
   * 所以调用方用 silent 把原话留在弹窗正文里自己画。
   */
  pairDevice: (body: AdbDevicePairIn) => post<AdbDevicePairOut>("/adb-devices/pair", body, { silent: true }),

  /**
   * 无线端口漂移刷新（D413，perm adb:device:update）：mDNS → USB getprop
   * service.adb.tls.port → 手填三源自动找回此刻的地址，**重验通过才改 serial** 并搬执行锁键。
   * changed=false 也照样回 source/note——「查过了、还是它」与「根本没查」必须是两句话。
   */
  refreshAddr: (projectId: string, deviceId: string, newAddr?: string | null) =>
    post<AdbDeviceRefreshAddrOut>("/adb-devices/" + enc(deviceId) + "/refresh-addr",
      { project_id: projectId, new_addr: newAddr ?? null }),

  /**
   * 排错抽屉（D415，perm adb:device:read，**只读**）：adb 原文分诊 + 设备/主机能力位
   * + 通路计划复算 + CVE 黄条，四件事一次给齐。**不为「改动设备」发任何 adb 子进程**
   * （复算计划是纯函数；真发 connect/disconnect 会把一次在跑的 run 挤掉）。
   *
   * `probe`（默认 false）是这唯一可能起子进程的一格：true 那次是真的重探宿主机
   * （`adb version` + `adb mdns check`，最坏 13s），对应界面上的「重新检测」按钮；
   * false 只吃 90s 缓存、**缓存不在就报未知**，所以出参带 `host_readings_fresh` 说明
   * 这屏数字是哪来的。默认不探是有意的：打开一屏排错不该让人干等十几秒，
   * 而把「没探」画成「不支持」又是纪律 1 明令禁止的。
   * silent：这屏把失败原文画在正文里，不要 toast 与正文各说一遍。
   */
  troubleshoot: (projectId: string, deviceId: string, probe = false) =>
    get<AdbDeviceTroubleshootOut>("/adb-devices/" + enc(deviceId) + "/troubleshoot?project_id="
      + enc(projectId) + (probe ? "&host_probe=true" : ""), { silent: true }),
};
