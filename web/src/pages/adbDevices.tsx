// ADB 设备管理（§11.4.14 卡片墙，1D T9）。
// 契约（nav.spec.mjs 钉死）：根 testid `page-adb-devices` + PageHead「设备管理」+ ProjectGate，
// 标题只登记给页签条（当前选中项的标题），页面正文里不再画标题块。
// D47-b 步5e（后端半边 = 26f4dde）：三档筛选（state=空闲/占用/离线）与页码分页（current/size +
// 服务端 total）全部下推，本页不再「拉 200 条再本地过滤」；占用读数随行返回（一次 mget 批量读锁），
// 逐台 GET /occupation 的 N+1 退场（refreshOne 的「改动一台刷新这一台」保留，那不是 N+1）。
// 四条本页特有的判断：
// ① 卡片状态带：三档筛选词（全部/空闲/占用/离线）与后端 state 词表逐字对齐（D18：§11.4.14 mock
//    只有这三种，「异常红」不造）；另有一个**仅显示用的第四态「占用未知」**——在线但行上没有
//    占用读数（occupation=null，批量读锁故障时整页同缺）时画它，绝不塌缩回「空闲」（见 cardStateOf）。
//    它不进筛选条：后端兑现不了这个筛选项，摆了就是假按钮（§13 纪律 1）。
//    离线是**灰且安静**的，不是故障红——心跳把 online=False 的帧原样落库，卡片如实画灰。
// ② 占用徽标只显后端随行给出的真实读数（D17：「预计 3m」没有公式出处，编数字就是假数据
//    ——本页一根时间估算都不出现）。
// ③ 「测试连接/添加」的失败文案**原样回显**：后端 422 的 message 里是 adb 的 stderr/stdout
//    或安装指引（T4 的设计目的就是让操作员看到真 adb 输出排错），所以 <pre> 直出，
//    不翻译、不精简、不吞进 toast。
// ④ 编辑（D121，蓝图 :1391 的卡片「编辑」）只开浅字段弹窗：name/enabled/project_public
//    走 PATCH，且按后端 None 语义**只送改动过的字段**（device_services.py:218-234）；
//    serial 只读展示——后端对改串号直接 422（:227-230），重验唯一入口是「测试连接」。
// 按钮按权限**隐藏不是禁用**（settings.spec 钉的手感）：无 adb:device:create 不渲染「添加设备」，
// 无 :update 不渲染重连/编辑（D121 起「编辑」真渲染浅字段弹窗，此前只有本注释在空头承诺），
// 无 :manage（D159：管理员位，MEMBER 被 -*:manage 拒）不渲染强制释放，
// 无 :delete 不渲染删除。/test 是 POST 但权限是
// adb:device:read（读类动作不写库），所以「测试」按钮跟读权限走，不按「POST 即写」猜。
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Alert, Button, Card, Checkbox, Input, Segmented, Space, Switch, Tag, Tooltip, Typography, message, Modal } from "antd";
import { PlusOutlined, ReloadOutlined } from "../ui/icons";
import EmptyState from "../ui/EmptyState";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import DrawerShell from "../ui/DrawerShell";
import RowActions from "../ui/RowActions";
import { useAuth } from "../auth/store";
import { usePilot } from "../agent/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr, get } from "../api/client";
import { adbApi, type AdbDeviceOut, type AdbDevicePurgeDetails, type AdbDeviceRiskOut,
  type AdbDeviceRowOccupation, type AdbDeviceTestOut, type AdbDeviceTroubleshootOut,
  type AdbDiscoveredItem, type AdbDiscoverOut,
  type AdbTroubleshootPlanOut, type DeviceListInput } from "../api/adb";
import { reportApi } from "../api/report";
import { fmtTime } from "../shared/timefmt";
import { subjectHref, subjectReadPerm } from "../shared/subjectRoute";
import { ListPager } from "../shared/listPagination";
import { useServerList } from "../shared/useServerList";
import { ListToolbar } from "../shared/listToolbar/ListToolbar";
import ListPanel from "../ui/ListPanel";
import { emptyFilter, isFilterEmpty } from "../shared/listFilters";
import type { FilterDoc } from "../shared/listFilters";
import ModalShell from "../ui/ModalShell";
import { TRANSPORT_META, TRANSPORT_OPTIONS, transportLabel, type Transport } from "../adb/transports";
import {
  AUTH_DOT_COLOR, AUTH_GUIDE_SOURCES, AUTH_GUIDE_STEPS, AUTH_TAG_COLOR,
  authActionable, authGuideOpen, authRowText, authStateOf,
} from "../adb/authState";

// 本地别名沿用原形状（antd 的 Row 组件占值空间，import 改名会两头撞名）
type Row = AdbDeviceOut;
// D410：走 api/adb 的叠加类型而不是生成物——生成物里还没有 auth_state/auth_hint 等
// 七个诊断字段，这里引生成物的话界面就**读不到**后端已经发出来的东西（叠加上面那段说明）。
type TestOut = AdbDeviceTestOut;

// ── 纯逻辑（adbDevices.test.tsx 直接测这些，行为不靠浏览器）─────────────────────

/** 卡片状态（调度维）：占用蓝 > 空闲绿，离线灰，unknown 是仅显示态。
 *  **着色已从这张四档表搬去 adb/authState.ts 的六档表**（§8）——四档读的是 `online`，
 *  而 `online` 是 `auth_state == "ready"` 的派生，点继续读它就等于永远只有「绿/灰」两值。
 *  这里只剩标签文字：它是与筛选条、后端 state 词表逐字对齐的诚实口径，冻结不动。 */
export type DeviceCardState = "offline" | "occupied" | "idle" | "unknown";

export const CARD_LABEL: Record<DeviceCardState, string> = {
  offline: "离线", occupied: "占用", idle: "空闲", unknown: "占用未知",
};

/**
 * row + 行上的占用读数 → 卡片状态。占用判据只认**随行返回**的读数（D47-b 步 5e：
 * 一次 mget 批量读锁，occupation 随行走）：
 * - `occupation == null`（Redis 故障时后端逐行给 null，**一次影响整页**）→「占用未知」，
 *   绝不塌缩成「空闲」——旧版「读数缺失退化为在线=空闲」的兜底在批量读失败下会一次
 *   撒一页谎（加这个仅显示态是**我（本轮 Claude）按 §13 纪律 1 的裁决，不是业主裁的** ——
 *   业主在本页只裁过 §五·4「补齐后端：批量占用 + state 下推」那一条，没裁过这个；
 *   业主若要改口径，改的就是这一处。「占用未知」不进筛选条：后端兑现不了这个筛选项，
 *   摆了就是假按钮，同一纪律）。
 * - 离线优先于一切——心跳说设备不在线，锁在不在都没意义（§五·实测前提 5：离线压倒占用）。
 * - last_state 缺失 = 从没测过 = 未探测，按灰（离线）处理，与后端离线谓词 IS NOT TRUE 同尺。
 */
export function cardStateOf(row: Row, occ: AdbDeviceRowOccupation | null | undefined): DeviceCardState {
  if (row.last_state?.online !== true) return "offline";
  if (occ == null) return "unknown";
  return occ.occupied ? "occupied" : "idle";
}

/**
 * 电量徽标阈值（§11.4.14「电86%」）：<20 红、<=50 橙、其余绿。
 * **null/undefined 说「电量未知」**——建连首帧就没有电量（心跳才读 dumpsys battery），
 * 画 0% 是假数据，画「—」又会被读成设备坏了，所以明说「未知」。
 */
export function batteryBadge(level: number | null | undefined): { text: string; color: string } {
  if (level === null || level === undefined || Number.isNaN(level)) {
    return { text: "电量未知", color: "default" };
  }
  const l = Math.max(0, Math.min(100, Math.round(level)));
  const color = l < 20 ? "red" : l <= 50 ? "orange" : "green";
  return { text: `电 ${l}%`, color };
}

/**
 * 排队徽标（D17）：只显 /occupation 的真实读数 queued（持有者之后的等候人数）。
 * 措辞「排队 #n」+ tooltip 说清语义边界：这是「队列里有几个人」，不是「你排第几」
 * （个人位次要到发起执行 acquire 那一刻才有）。sketch 的「预计3m」不做——编数字是假数据。
 */
export function queueBadgeLabel(queued: number | null | undefined): string | null {
  if (!queued || queued <= 0) return null;
  return `排队 #${queued}`;
}

/** 相对时间（sketch 的「最后心跳3m前」）；now 由调用方注入（纯函数可测）。 */
export function agoLabel(iso: string | null | undefined, nowMs: number): string | null {
  if (!iso) return null;
  const s0 = iso.trim();
  const d = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(s0) ? s0 : s0 + "Z");
  if (Number.isNaN(d.getTime())) return null;
  const s = Math.max(0, Math.floor((nowMs - d.getTime()) / 1000));
  if (s < 60) return "刚刚";
  if (s < 3600) return `${Math.floor(s / 60)}m前`;
  if (s < 86400) return `${Math.floor(s / 3600)}h前`;
  return `${Math.floor(s / 86400)}d前`;
}

/**
 * D169：解析持有者 token `run:{run_id}:{attempt}:{host}:{pid}`（execution/adb_lock.py
 * make_token；host 段可带冒号，uuid 不含，故 parts[1] 即 run_id）。形状不认识返回 null，
 * 界面把原串摊到「原始持有标识」位（此刻唯一的证据），不硬凑 run id。
 */
export function parseHolder(holder: string | null | undefined): { runId: string } | null {
  const parts = (holder ?? "").split(":");
  if (parts[0] !== "run" || parts.length < 4 || !parts[1]) return null;
  return { runId: parts[1] };
}

/** 已执行时长（D169 抽屉，打开时快照）：naive UTC 补 Z 后换算差值，不实时跳动。 */
export function elapsedLabel(iso: string | null | undefined, nowMs: number): string | null {
  if (!iso) return null;
  const s0 = iso.trim();
  const d = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(s0) ? s0 : s0 + "Z");
  if (Number.isNaN(d.getTime())) return null;
  const s = Math.max(0, Math.floor((nowMs - d.getTime()) / 1000));
  for (const [div, suf] of [[86400, "d"], [3600, "h"], [60, "m"]] as [number, string][]) {
    if (s >= div) return `${Math.floor(s / div)}${suf}`;
  }
  return `${s}s`;
}

/** D169 占用详情抽屉的取数快照（打开时一次，不实时跳动；见抽屉内注释）。 */
interface OccInfo {
  row: Row; raw: string | null; runId: string | null; loading: boolean; openedAt: number;
  // D141：这条 run 走 GET /runs/{id}（RunOut.subject_name = str，列 NOT NULL 快照），
  // 旧声明 string | null 与 :652 的「…已删除」假兜底都是不可达的谎，已删。
  // 注意与 :378 区分：那里是 run_step_result.subject_name，**可空是真契约**（0015 迁移）。
  run: { subject_name: string; subject_type: string; started_at: string | null } | null;
  runFailed: boolean; steps: { n: number; last: string | null } | null; stepsFailed: boolean;
}

/** 后端 MessageIn.content 上限 20000（backend/app/modules/agent/routes.py:33），超限会被 422——预填侧先自查截断。 */
export const PILOT_DRAFT_MAX = 20000;

/**
 * 「让 Pilot 排查」的预填简报（D84 诚实切片）：只拼本页该设备卡片**实际持有**的读数——
 * 名称/序列号/卡片状态/电量/占用/心跳 + 所属项目。
 * 占用读数缺失（行上 occupation=null，批量读锁故障整页同缺）就明写「占用读数缺失」，
 * 绝不拿「空闲」顶替；
 * 缺失字段的整行省略，不编值。这只是**填进输入框的草稿**，发不发由人按发送——
 * 不建会话、不传 context 字段（协议没这东西，D29）。
 * 回收站视图没有这个出口（邻居「测试连接/重连」在那里同样隐藏），所以回收行的
 * updated_by/updated_at 是「删除人/删除时间」而不是「最后编辑」——正常视图里挂上去
 * 就是说谎（见卡片注释），这里也照同样的诚实规则不拼。
 */
export function pilotDraftFor(row: Row, occ: AdbDeviceRowOccupation | null | undefined, opts: {
  projectName: string | null | undefined; nowMs: number;
}): string {
  const st = cardStateOf(row, occ);
  const state = row.last_state ?? null;
  const lines: string[] = [
    "请帮我排查这台 ADB 设备（以下均为设备卡片墙当前读数，非推测）：",
    `- 设备：${row.name}`,
    `- 序列号：${row.serial}`,
  ];
  if (opts.projectName) lines.push(`- 项目：${opts.projectName}`);
  lines.push(`- 卡片状态：${CARD_LABEL[st]}${row.enabled ? "" : "（已停用）"}`);
  const level = state?.battery_level as number | null | undefined;
  if (level !== null && level !== undefined && !Number.isNaN(level)) {
    lines.push(`- 电量：${batteryBadge(level).text}`);
  }
  if (occ == null) {
    // 卡上此刻没有占用读数（批量读锁故障/该键读失败）——草稿如实说缺失
    lines.push("- 占用读数缺失（本次列表未随行返回占用读数，不能据此断定空闲/占用）");
  } else {
    lines.push(`- 占用：${occ.occupied ? `被 ${occ.holder ?? "未知"} 持有` : "无人持有"}`);
    if (occ.queued && occ.queued > 0) lines.push(`- 排队：${occ.queued} 人`);
  }
  const ago = agoLabel(state?.last_check_at as string | null | undefined, opts.nowMs);
  const stamp = ago && state?.last_check_at ? `（${fmtTime(state.last_check_at as string) ?? ""}）` : "";
  lines.push(`- 心跳：${ago ? `最后心跳 ${ago}${stamp}` : "尚无心跳"}`);
  const text = lines.join("\n");
  return text.length > PILOT_DRAFT_MAX ? text.slice(0, PILOT_DRAFT_MAX) : text;
}

// ── 页体 ────────────────────────────────────────────────────────────────────

// 三档筛选词与后端 state 词表逐字对齐（schemas.py AdbDeviceListIn.state 的 Literal）；
// 「全部」= 不带 state 参数。「占用未知」（读数缺失的显示态）**不在这里**：后端兑现不了
// 这个筛选项，摆了就是假按钮（§13 纪律 1），它只在卡片上出现。
const FILTERS = ["全部", "空闲", "占用", "离线"] as const;
type Filter = (typeof FILTERS)[number];
const FILTER_TO_STATE: Record<Exclude<Filter, "全部">, "idle" | "occupied" | "offline"> = {
  空闲: "idle", 占用: "occupied", 离线: "offline",
};

/**
 * 漂移回填的来源读数 → 人话（D413）。词表与后端 `pair_services.py` 的三源逐字一致：
 * mdns / usb_tls_port / manual。词表外的值（后端将来扩源）原样显示而不是画「—」，
 * 因为「后端多说了一种来源」是我们的类型没跟上，不是设备的事实。
 */
const REFRESH_SOURCE_TEXT: Record<string, string> = {
  mdns: "mDNS 自动发现",
  usb_tls_port: "USB 线上读 service.adb.tls.port",
  manual: "手填地址",
};
/** 只有这两档会端口漂移（与后端 `device_services._ADDR_TRANSPORTS` 逐字同集合）。 */
const ADDR_DRIFT_TRANSPORTS = new Set(["tcpip", "wireless_tls"]);

/** adb 原样回显：错误 message（含 stderr/stdout 或安装指引）整段 <pre> 直出。 */
function EchoBlock({ text }: { text: string }) {
  return (
    <pre data-testid="adb-echo-text" className="tp-mono" style={{ whiteSpace: "pre-wrap", wordBreak: "break-all",
      background: "var(--tp-bg-layout)", padding: 12, borderRadius: "var(--tp-radius-md)", margin: 0 }}>{text}</pre>
  );
}

/**
 * 授权引导（§8：`unauthorized` 卡片**必须有主操作**，不许只有一片灰）。
 *
 * 内容按 `auth_state` 取（词表在 adb/authState.ts），出处单独一行——官方成文与社区经验
 * 分开标，是因为「撤销 USB 调试授权入口在哪一版」官方没写（计划 §2.6），混在一起说
 * 就是拿经验冒充权威。`adb-echo-text` 复用同一套「原文直出」纪律：步骤原文一字不改。
 */
function AuthGuideModal({ name, state, onClose }: {
  name: string; state: Record<string, unknown> | null | undefined; onClose: () => void;
}) {
  const auth = authStateOf(state);
  const steps = AUTH_GUIDE_STEPS[auth];
  const hint = typeof state?.auth_hint === "string" ? state.auth_hint : null;
  return (
    <ModalShell open title={`授权引导：${name}`} size="md" centered okText="知道了"
      cancelButtonProps={{ style: { display: "none" } }}
      okButtonProps={{ "data-testid": "adb-auth-guide-close" }} onOk={onClose} onCancel={onClose}>
      <div data-testid="adb-auth-guide">
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12 }}>
          <span aria-hidden data-testid="adb-auth-guide-dot"
            style={{ width: 8, height: 8, borderRadius: "var(--tp-radius-pill)",
              background: AUTH_DOT_COLOR[auth], display: "inline-block", flex: "0 0 auto" }} />
          <Typography.Text className="tp-mono tp-text-sm">{auth}</Typography.Text>
          {typeof state?.raw_state === "string" && (
            <Typography.Text type="secondary" className="tp-mono tp-text-sm">adb 原词：{state.raw_state}</Typography.Text>
          )}
        </div>
        {hint && (
          <Alert style={{ marginBottom: 12 }} showIcon type="warning"
            data-testid="adb-auth-guide-hint" message={hint} />
        )}
        <ol data-testid="adb-auth-guide-steps" className="tp-text-sm" style={{ paddingLeft: 20, margin: 0 }}>
          {steps.map((s) => <li key={s} style={{ marginBottom: 6 }}>{s}</li>)}
        </ol>
        <Typography.Paragraph data-testid="adb-auth-guide-source" type="secondary"
          className="tp-text-sm" style={{ marginTop: 12, marginBottom: 0 }}>
          {AUTH_GUIDE_SOURCES[auth]}
        </Typography.Paragraph>
      </div>
    </ModalShell>
  );
}

/** 卡片墙上「测试连接」的成功回执：连接原话 + 机型/系统 + base64 PNG 截图内联。 */
function TestResultModal({ name, out, onClose }: { name: string; out: TestOut; onClose: () => void }) {
  // 「常见原因」那段是**网络通路**的排错话（connect / 网段 / 5555）。D410 之后同一颗按钮
  // 也服务 USB 设备——对着一根线讲「先跑 adb connect」是把人往坑里带（§13 纪律 1 的反面：
  // 不是改用户的指令，是别给驴唇不对马嘴的指引）。USB 时只说事实，不给猜的原因。
  const networkish = out.transport !== "usb";
  return (
    <ModalShell open title={`测试连接：${name}`} size="sm" centered okText="关闭"
      cancelButtonProps={{ style: { display: "none" } }}
      okButtonProps={{ "data-testid": "adb-test-close" }} onOk={onClose} onCancel={onClose}>
      <div data-testid="adb-test-result">
        <Alert style={{ marginBottom: 12 }} showIcon type={out.ok ? "success" : "error"}
          message={out.message}
          description={out.ok && (out.model || out.os_version)
            ? `机型 ${out.model ?? "未知"} · 系统 ${out.os_version ?? "未知"}` : undefined} />
        {/* 后端词表给的那句话（「去设备上点允许」)：与 adb 原话分两格，读者分得清谁说的。 */}
        {!out.ok && out.auth_hint && (
          <Alert style={{ marginBottom: 12 }} showIcon type="warning"
            data-testid="adb-test-hint" message={out.auth_hint} />
        )}
        {!out.ok && networkish && (
          <Typography.Paragraph className="tp-text-sm" type="secondary">
            以上是 adb 的原始输出（未翻译未改写）。常见原因：设备未先执行过 adb connect、
            不在同一网段、5555 端口未开无线调试。
          </Typography.Paragraph>
        )}
        {!out.ok && !networkish && (
          <Typography.Paragraph className="tp-text-sm" type="secondary">
            以上是 adb 的原始输出（未翻译未改写）。这台设备走 USB 线，不经 adb connect。
          </Typography.Paragraph>
        )}
        {out.screenshot_b64 ? (
          <img data-testid="adb-test-shot" alt="设备截屏"
            style={{ maxWidth: 220, borderRadius: "var(--tp-radius-lg)", border: "1px solid var(--tp-border)" }}
            src={"data:image/png;base64," + out.screenshot_b64} />
        ) : out.ok ? (
          <Typography.Text type="secondary">这次没截到图（screencap 未回 PNG 字节）。</Typography.Text>
        ) : null}
      </div>
    </ModalShell>
  );
}

/**
 * 添加设备弹窗（§11.4.14 + 计划 §8：通路四选 + 分通路表单，验证通过才允许保存）。
 * 计划 vs 现实的形状差异（不藏）：后端**没有**「未入库 serial 的独立预验端点」——
 * /test 只认已入库的 device_id；连新串号的唯一入口就是 create 本身（按 connect_plan 的
 * 动词先验证、失败 422 且零脏行、成功才 201）。所以这里的 [测试连接并添加] 就是
 * 「验证并添加」：失败 → 弹窗不关、adb 原话整段回显、库里没有这台设备（后端
 * test_create_connect_fail_is_loud_422 钉过零脏行）；成功 → 真入库并刷新卡片墙。
 * 「失败绝不入库、成功才允许保存」由后端保证，界面不另造一个假的分步状态机。
 *
 * D412-a 起通路（transport）是这一格唯一由人表达的意图：**人说通路，connect_type 是它的
 * 投影**，所以提交里不再出现 connect_type（后端派生；明发矛盾组合会被 422 拒）。
 * 「USB 直连一期不开放写入口（D14）」那句已删——USB 现在能建档，而且发的是 get-state
 * 不是 connect（这正是 D14 当年封锁的理由不成立的原因）。
 *
 * D413 兑现了配对码输入框：wireless_tls 格上方多出的「配对地址 + 六位码」两格**按填写分路**——
 * 两格全空 = 「已在设备上配对过，直接存连接地址」走 create；任一有值 = 先 `adb pair` 再验证
 * 建档走 pair。选「填了才配对」而不是再摆一个开关：开关是第三个要理解的状态，而这三格
 * （配对地址/码/连接地址）本来就该一起出现或一起消失，缺一个就是必填错误。pair_addr 与
 * 连接地址是**两个端口**（§2.1：配对口和连接口在设备屏幕上是两行），所以绝不合并输入格、
 * 也绝不用配对地址兜底去 connect。失败与 create 同一口径：弹窗不关、adb 原话整段回显；
 * 「已配对但没连上」那格后端额外给 refresh_hint（比原话更要紧，排在原话前面）。
 */
/**
 * 失败回执的正文拼装（添加弹窗两条通路共用）。
 *
 * 顺序是刻意的：`refresh_hint`/`hint` 是「现在该做什么」，`message` 是 adb 的原话——
 * 人要先看到能照做的动作，再看证据。两段都在，原话一个字不删（口径见 EchoBlock 与
 * §9 规则 2：装了懂比装死更贵，但也不能替 adb 转达）。
 */
function failureText(e: ApiErr): string {
  const d = (e.details ?? {}) as { hint?: string; refresh_hint?: string };
  const lead = d.refresh_hint ?? d.hint;
  return lead ? `${lead}\n\n${e.message}` : e.message;
}

function AddDeviceModal({ open, pid, onClose, onCreated }: {
  open: boolean; pid: string; onClose: () => void; onCreated: () => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [serial, setSerial] = useState("");
  const [transport, setTransport] = useState<Transport>("wireless_tls");
  // D413 配对两格：任一有值即走 pair（分路口径见组件头注）。
  const [pairAddr, setPairAddr] = useState("");
  const [pairCode, setPairCode] = useState("");
  const [pub, setPub] = useState(true);
  const [busy, setBusy] = useState(false);
  const [echo, setEcho] = useState<string | null>(null);
  // 扫描本机 ADB 设备（本会话）：复用 D403 发现层。清单 = 未登记可连的设备（可回填）；
  // 已登记 / 未授权离线禁选，但如实列出（「连不了」不画成「没有」）。四路共用这一个
  // 入口：wireless_mdns 的 serial 是实例名（mDNS 认得的那一行直接回填实例名进去），
  // 其余三路回填 ip:port / 串号——本页不再需要手动手抄。
  const [scan, setScan] = useState<AdbDiscoverOut | null>(null);
  const [loadingScan, setLoadingScan] = useState(false);

  const meta = TRANSPORT_META[transport];
  // 只有无线调试存地址这一路有「配对」这件事（wireless_mdns 的 serial 是实例名、
  // 由 adb 自己跟地址；tcpip/usb 根本没有配对码）。mdns 想配对走后端同一端点，
  // 但要把实例名一起带上——那一格现在还没有入口，如实不给（别画发不出去的路）。
  const canPair = transport === "wireless_tls";
  const pairing = canPair && (pairAddr.trim() !== "" || pairCode.trim() !== "");

  async function loadScan(): Promise<void> {
    setLoadingScan(true);
    setEcho(null);
    try {
      const out = await adbApi.discover(pid, true);
      setScan(out);
      if (out.mdns_error) setEcho(out.mdns_error);
    } catch (e) {
      setScan(null);
      if (e instanceof ApiErr) setEcho(e.message);
    } finally { setLoadingScan(false); }
  }

  /** 这一行能不能点选回填：未登记且可连（与发现页 importable() 同判据，只是不跨页 import）。 */
  function pickable(it: AdbDiscoveredItem): boolean {
    return !it.registered_device_id && it.connectable;
  }

  function pickIt(it: AdbDiscoveredItem): void {
    if (!pickable(it)) return;
    // 名字只在还没填时回填：人头一次输入的意图优先，扫描值只是缺省（suggested_name
    // 本就是「缺省名」语义，见 discover_services.py §7）。
    if (!name.trim()) setName(it.suggested_name);
    setSerial(it.serial);
    setTransport(it.suggested_transport as Transport);
    setPairAddr(""); setPairCode("");
  }

  async function submit(): Promise<void> {
    if (!name.trim()) { message.warning("设备名必填"); return; }
    if (!serial.trim()) { message.warning(meta.serialRequired); return; }
    // 前端只做「填了一半」这一件形状检查：六位码正则是后端的门（schema 的 pattern），
    // 这里再抄一份 pattern 就是第七份词表手抄（§9 的红线）。空/全填都交给后端判。
    if (pairing && (!pairAddr.trim() || !pairCode.trim())) {
      message.warning("配对地址与六位配对码要一起填（只填一个说明另一格还没看设备屏幕）");
      return;
    }
    setBusy(true);
    setEcho(null);
    try {
      if (pairing) {
        await adbApi.pairDevice({
          project_id: pid, name: name.trim(),
          pair_addr: pairAddr.trim(), pair_code: pairCode.trim(),
          connect_addr: serial.trim(), transport: "wireless_tls",
          enabled: true, project_public: pub,
        });
        message.success("配对与连接验证通过，设备已入库（首帧已落）");
      } else {
        await adbApi.createDevice({
          project_id: pid, name: name.trim(), serial: serial.trim(),
          transport, wifi_addr: null, enabled: true, project_public: pub,
        });
        message.success("连接验证通过，设备已入库（首帧已落）");
      }
      setName(""); setSerial(""); setPairAddr(""); setPairCode(""); setPub(true);
      onClose();
      await onCreated();
    } catch (e) {
      if (e instanceof ApiErr) setEcho(failureText(e)); // 422：adb 原话 / 安装指引；409：重名说法照报
    } finally { setBusy(false); }
  }

  return (
    <ModalShell open={open} title="添加设备" size="md" centered okText={pairing ? "配对并添加" : "测试连接并添加"} cancelText="取消"
      confirmLoading={busy} okButtonProps={{ "data-testid": "adb-device-add-ok" }}
      onCancel={() => { setEcho(null); onClose(); }} onOk={() => void submit()}>
      <Space direction="vertical" style={{ width: "100%" }} size={10}>
        {/* **不加 block**：四枚标签的自然宽实测 126/142/112/54，block 把它们强行等分成 137
            —— 于是 142 的「无线调试 · 自动发现」被 ellipsis 掉 9px。合计 434 < 弹窗可用 552，
            按内容排反而宽松。这类截断 jsdom 量不出来（AGENTS.md §6：布局要在真浏览器里量）。 */}
        <Segmented data-testid="adb-device-add-transport"
          options={TRANSPORT_OPTIONS.map((o) => ({ label: o.label, value: o.value }))}
          value={transport}
          onChange={(v) => { setTransport(v as Transport); setSerial(""); setPairAddr(""); setPairCode(""); setEcho(null); }} />
        <Input data-testid="adb-device-name" maxLength={200} value={name} autoFocus
          placeholder="设备名，如「Pixel6」（项目内唯一）" onChange={(e) => setName(e.target.value)} />
        {canPair && (
          /* 配对两格放在连接地址**之前**：设备屏幕上就是这个先后（先开配对对话框、
             再看另一行的连接端口），照着屏幕的顺序排，操作员不用在两行之间来回跳。 */
          <Space.Compact block>
            <Input data-testid="adb-device-add-pair-addr" maxLength={64} value={pairAddr}
              placeholder="配对地址（可选）：配对对话框里的 IP:端口"
              onChange={(e) => setPairAddr(e.target.value)} />
            <Input data-testid="adb-device-add-pair-code" maxLength={6} value={pairCode}
              placeholder="六位码" style={{ width: 120 }} inputMode="numeric"
              onChange={(e) => setPairCode(e.target.value.replace(/\D/g, ""))} />
          </Space.Compact>
        )}
        {/* 扫描本机 ADB 设备（四路共用，本会话）：D403 发现层是**纯读**（不写库不 connect），
            所以「扫描」是安全的第一步——先看执行机现在看得见哪几台，再从清单里挑一台
            回填，替代手抄名字/地址。清单在弹窗内，扫一次 = 两把 adb 子进程（枚举 + mDNS
            各最多 8s），点按钮才发、进弹窗不自动扫（同 adbDiscover.tsx 的「进页不自动探测」）。 */}
        <Space style={{ width: "100%", justifyContent: "space-between" }}>
          <Space>
            <Button size="small" icon={<ReloadOutlined />} loading={loadingScan}
              data-testid="adb-device-add-scan" onClick={() => void loadScan()}>扫描本机 ADB 设备</Button>
            {scan !== null && (
              <Typography.Text className="tp-text-sm" type="secondary"
                data-testid="adb-device-add-scan-count">扫到 {scan.items.length} 台（可回填的 {scan.items.filter((i) => pickable(i)).length} 台）</Typography.Text>
            )}
          </Space>
        </Space>
        {loadingScan && scan === null && (
          <Typography.Text type="secondary" className="tp-text-sm" data-testid="adb-device-add-scan-loading">
            扫描中…（枚举 + mDNS 各自最多 8s）
          </Typography.Text>
        )}
        {scan !== null && (
          /* 扫描清单：所有通路的设备都列（枚举 + mDNS 两路合并是 discover 的本职）。
             只列可回填的形状——已登记 / 未授权离线禁选但如实列出，note 原样给原因；
             「打开已登记的」是发现页认领话术的事，这里是添加弹窗，只做回填一件事。 */
          <div data-testid="adb-device-scan-list" style={{
            border: "1px solid var(--tp-border)", borderRadius: "var(--tp-radius-md)",
            padding: 8, maxHeight: 180, overflow: "auto", display: "flex", flexDirection: "column", gap: 4,
          }}>
            {scan.items.length === 0 ? (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="adb-device-scan-empty">
                {scan.enumeration_ok
                  ? (scan.mdns_ok === true ? "这台执行机没有发现到设备。" : "枚举路没扫到；mDNS 没探通，无线的设备看不见。")
                  : "枚举这一路没跑通，不能断定没有设备（看下面的 adb 原话）。"}
              </Typography.Text>
            ) : scan.items.map((it) => {
              const can = pickable(it);
              const reason = it.registered_device_id
                ? (it.registered_recycled ? "已登记（在回收站里）" : "已登记")
                : (it.connectable ? "" : (it.note || "未授权/离线"));
              return (
                <button
                  key={it.serial}
                  type="button"
                  data-testid={"adb-device-scan-item-" + it.serial}
                  disabled={!can}
                  onClick={() => pickIt(it)}
                  style={{
                    display: "flex", alignItems: "center", gap: 8, padding: "4px 8px",
                    border: can ? "1px solid var(--tp-border)" : "1px dashed var(--tp-border)",
                    borderRadius: "var(--tp-radius-sm)", background: "transparent", textAlign: "left",
                    cursor: can ? "pointer" : "not-allowed", opacity: can ? 1 : 0.6,
                    color: "inherit", font: "inherit",
                  }}
                  title={can ? `点选回填：${it.suggested_name} / ${it.serial}（${transportLabel(it.suggested_transport)}）` : reason}
                >
                  <span className="tp-text-sm" style={{ fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                    {it.model || it.suggested_name || it.serial}
                  </span>
                  <span className="tp-mono tp-text-sm" style={{ color: "var(--tp-text-secondary)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                    {it.serial}
                  </span>
                  <span className="tp-text-sm" style={{ flex: "0 0 auto", whiteSpace: "nowrap" }}>
                    {transportLabel(it.suggested_transport)}
                  </span>
                  {!can && <span className="tp-text-sm" style={{ flex: "0 0 auto", color: "var(--tp-text-tertiary)" }}>{reason}</span>}
                </button>
              );
            })}
          </div>
        )}
        <Input data-testid="adb-device-add-serial" maxLength={64} value={serial}
          placeholder={pairing ? "连接地址：同一屏另一行「IP 地址与端口」（不是上面那个配对口）"
            : meta.serialPlaceholder}
          onChange={(e) => setSerial(e.target.value)} onPressEnter={() => void submit()} />
        <Space>
          <Switch data-testid="adb-device-public" checked={pub} onChange={setPub} size="small" />
          <Typography.Text className="tp-text-sm" type="secondary">项目内公开（关掉后仅自己可见）</Typography.Text>
        </Space>
        <Typography.Text className="tp-text-sm" type="secondary" data-testid="adb-device-add-verify-hint">
          {/* 每个通路各说一句真话：验证动作（§5 矩阵）与「失败绝不入库」是两件事，都得说。
              填了配对两格时说的是 pair 那一趟（先 pair 再验证），不照抄通路的静态动词。 */}
          {pairing
            ? "会先 adb pair 配对，再按连接地址验证；配对要在设备上点确认，慢是正常。"
            : meta.verify} 连不上不会入库，下面是 adb 的原话。
        </Typography.Text>
        {echo !== null && (
          <div data-testid="adb-device-add-echo">
            <EchoBlock text={echo} />
          </div>
        )}
      </Space>
    </ModalShell>
  );
}

/**
 * 编辑设备弹窗（D121，蓝图 :1391 的卡片「编辑」）：只开后端 PATCH 认的浅字段
 * name/enabled/project_public（device_services.py:218-234）。三处形状差异不藏：
 * ① serial 只读展示——PATCH 改串号被后端 422 挡（:227-230「连不上的对象不该静默
 *    入库」），重验唯一入口是「测试连接」，这里就原样引用后端那句话，不自造说法；
 * ② 提交按后端 None 语义**只送改动过的字段**（:218/:231/:233 全是 `is not None` 才动），
 *    一个没改就不发请求；
 * ③ 重名 409（含回收站占位变体）的消息由 client toast 原话弹回、弹窗不关，留着重改。
 */
function EditDeviceModal({ row, open, onClose, onSaved }: {
  row: Row | null; open: boolean; onClose: () => void; onSaved: () => Promise<void>;
}) {
  // 每次打开用当前行重置（antd Modal 不 destroyOnHidden，不用 remount 就得自己同步）
  const [name, setName] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [pub, setPub] = useState(true);
  const [busy, setBusy] = useState(false);
  const [seeded, setSeeded] = useState<string | null>(null);
  if (open && row && seeded !== row.id) {
    setSeeded(row.id);
    setName(row.name); setEnabled(row.enabled === true); setPub(row.project_public === true);
  }
  const serial = row?.serial ?? "";

  // 关窗时清掉种子标记：下次打开（哪怕同一行）也按当下最新的 row 重新预填，
  // 不吃上一轮编辑后的残值。
  function close(): void {
    setSeeded(null);
    onClose();
  }

  async function submit(): Promise<void> {
    if (!row) return;
    const nm = name.trim();
    if (!nm) { message.warning("设备名必填"); return; }
    // None 语义：只有真改动的字段进 body（name 两侧空格吃掉后与原名相等 = 没改）
    const body: {
      project_id: string; name?: string; enabled?: boolean; project_public?: boolean;
    } = { project_id: row.project_id };
    if (nm !== row.name) body.name = nm;
    if (enabled !== (row.enabled === true)) body.enabled = enabled;
    if (pub !== (row.project_public === true)) body.project_public = pub;
    if (Object.keys(body).length === 1) { close(); return; } // 没改就不 PUT 一个空 PATCH 出去
    setBusy(true);
    try {
      await adbApi.updateDevice(row.id, body);
      message.success("已保存");
      close();
      await onSaved();
    } catch {
      // 409 重名（含「设备名在回收站占位」变体）：toast 已原话弹回，弹窗留着重改
    } finally { setBusy(false); }
  }

  return (
    <ModalShell open={open} title={`编辑设备：${row?.name ?? ""}`} size="sm" centered okText="保存"
      cancelText="取消" confirmLoading={busy} destroyOnHidden
      okButtonProps={{ "data-testid": "adb-device-edit-ok" }}
      onCancel={close} onOk={() => void submit()}>
      <Space direction="vertical" style={{ width: "100%" }} size={10}>
        <div>
          <Typography.Text className="tp-text-sm" type="secondary">设备名（项目内唯一）</Typography.Text>
          <Input data-testid="adb-device-edit-name" maxLength={200} value={name} autoFocus
            onChange={(e) => setName(e.target.value)} />
        </div>
        <Space>
          <Switch data-testid="adb-device-edit-enabled" checked={enabled} onChange={setEnabled} size="small" />
          <Typography.Text className="tp-text-md">启用（关掉后不再被调度选中）</Typography.Text>
        </Space>
        <Space>
          <Switch data-testid="adb-device-edit-public" checked={pub} onChange={setPub} size="small" />
          <Typography.Text className="tp-text-md">项目内公开（关掉后仅自己可见）</Typography.Text>
        </Space>
        <Typography.Paragraph className="tp-text-sm" type="secondary" style={{ marginBottom: 0 }}
          data-testid="adb-device-edit-serial-hint">
          串号只读：<Typography.Text code>{serial}</Typography.Text>
          ——改串号/连接方式请走「测试连接」重验。后端原话：改 serial/connect_type 请用设备的「测试连接」端点完成重验，不直接
          PATCH——连不上的对象不该静默入库。
        </Typography.Paragraph>
      </Space>
    </ModalShell>
  );
}

/**
 * CVE-2026-0073 黄条（D408-b）：**只有 `triggered === true` 才画**，且只画后端那一句。
 *
 * 为什么不把 `triggered === null` 也画点什么：null 是「有读数缺失、判不了」，而卡片上
 * 每台从没跑过心跳的设备都会落进这一格——给它们各挂一条「风险未知」等于用噪音教人无视黄条。
 * 诚实的做法是**沉默但不谎报**：不画黄条，也绝不画「无风险」这类反向结论（本页任何地方
 * 都不出现「这台没风险」，所以沉默自动满足 §9 规则 4 的另一半）。要说清「凭什么没提示」，
 * 那是排错抽屉的活（三枚 `*_ok` 分维读数在那里逐条列）。
 *
 * 句子取自后端常量，前端一个字不抄：卡片与抽屉各抄一份迟早漂移。
 */
export function riskBannerText(risk: AdbDeviceRiskOut | null | undefined): string | null {
  return risk?.triggered === true ? (risk.text ?? null) : null;
}

/** 能力位三态的词（「未知」必须与「不支持」是两个词，同一份三态纪律）。 */
export function capLabel(v: boolean | null | undefined): string {
  if (v === true) return "是";
  if (v === false) return "否";
  return "未知";
}

/**
 * 通路计划那一格的结论（§5 矩阵复算，一个动词都没发）。三种话分开：
 * ok / 因缺设备侧读数而拒（advisory）/ 实读到的否定闸门。**advisory 不许写成「这台不行」**
 * ——`sdk_unknown` 恰恰是「设备现在连不上所以读不到」，拿它下结论是自我拆台。
 */
export function planVerdict(plan: AdbTroubleshootPlanOut | null | undefined):
  { tone: "ok" | "advisory" | "blocked"; label: string } | null {
  if (!plan) return null;
  if (plan.ok) return { tone: "ok", label: "这条通路当前判定可以连" };
  if (plan.advisory) return { tone: "advisory", label: "只是缺设备侧读数，不是这台不行" };
  return { tone: "blocked", label: "这条通路当前判定连不上" };
}

/**
 * 排错抽屉（D415 / §8「排错抽屉」+ §9 四条规则）。
 *
 * 四段各管一件事，顺序就是排错时人眼要扫的顺序：**① 这屏是哪来的（出处时刻）→
 * ② adb 到底说了什么 + 我们据此说的那句 → ③ 这条通路本该怎么连 → ④ 能力位 → ⑤ CVE**。
 *
 * 三条贯穿全组件的口径：
 * - **原文直出**：`error.text` 走 `EchoBlock`（复用 `adb-echo-text`），不翻译不精简；
 *   分诊的 `message`/`action` 是**另两格**，与原文分开放——把我们的建议混进原文引号里，
 *   下一个人就分不清哪句是 adb 说的（§9 规则 1）。
 * - **没命中就不建议**：`message === null` 只可能是没认出来，这时明说「没有对应的处置建议」，
 *   **绝不**补一句通用安慰话（§9 规则 2：装了懂比装死更贵）。
 * - **读数都有时刻**：设备侧来自 `last_state` 帧（心跳留下的），不是实时 adb，所以每屏
 *   顶部先说「这是 X 前读到的」；主机侧另说「用的是缓存还是刚探的」（`host_readings_fresh`）。
 *
 * 取数默认 `probe=false`：打开抽屉不发子进程（冷缓存时那两个探活最坏 13s）。
 * 「重新检测」才把 `host_probe=true` 发出去——那一次是真的重探，所以按钮按下了就必须看到
 * 数字变化，比「点了没反应（拿的还是缓存）」诚实。
 */
function TroubleshootDrawer({ pid, row, onClose }: {
  pid: string; row: Row; onClose: () => void;
}) {
  const [data, setData] = useState<AdbDeviceTroubleshootOut | null>(null);
  const [loading, setLoading] = useState(true);
  const [probing, setProbing] = useState(false);
  const [err, setErr] = useState<{ code: string; message: string } | null>(null);
  // 打开抽屉那一刻的钟点：「X 前」按它算，抽屉开着不跳动（与占用详情抽屉同款快照口径，
  // 排错时数字跳动会让人分不清「变好了」还是「时间在走」）。
  const [openedAt] = useState(() => Date.now());

  // useCallback 是本页惯例（adbPlatform.tsx:108 同款带参数的 loader）：不 memo 就直接进依赖数组
  // 会每次渲染重跑＝无限循环，不进又会被 exhaustive-deps 挑出来。依赖只有 pid/row.id ——
  // 正文取数只吃这两个，行内容变了（refetch）不该自动重取，那会把「重新检测」的语义
  // （我主动点才探一次）冲成「列表一刷新就探」。
  const loadTs = useCallback(async (probe: boolean): Promise<void> => {
    if (probe) setProbing(true); else setLoading(true);
    setErr(null);
    try {
      setData(await adbApi.troubleshoot(pid, row.id, probe));
    } catch (e) {
      // silent 请求：不弹 toast，原话画在正文里（排错抽屉本身就是看原话的地方）
      const ae = e as ApiErr;
      setErr({ code: ae?.code ?? "unknown", message: ae?.message ?? String(e) });
    } finally {
      if (probe) setProbing(false); else setLoading(false);
    }
  }, [pid, row.id]);

  useEffect(() => { void loadTs(false); }, [loadTs]);

  const errOut = data?.error ?? null;
  const verdict = planVerdict(data?.plan);
  const ago = agoLabel(data?.last_check_at, openedAt);

  return (
    <DrawerShell open destroyOnHidden
      title={`排错 · ${row.name}`} data-testid="adb-ts-drawer" onClose={onClose}
      footer={(
        <>
          <Typography.Text type="secondary" className="tp-text-sm" data-testid="adb-ts-readings-fresh">
            {data === null ? "" : data.host_readings_fresh
              ? "本机读数是刚刚探的（本次真的重探了 adb）"
              : "本机读数用的是缓存（未起子进程）"}
          </Typography.Text>
          <Button data-testid="adb-ts-probe" loading={probing}
            onClick={() => void loadTs(true)}>重新检测本机 adb</Button>
          <Button type="primary" data-testid="adb-ts-close" onClick={onClose}>关闭</Button>
        </>
      )}>
      <Space direction="vertical" size={12} style={{ width: "100%" }} data-testid="adb-ts-body">
        {loading && <Typography.Text type="secondary" data-testid="adb-ts-loading">排错信息取数中…</Typography.Text>}
        {err && (
          <Alert type="error" showIcon data-testid="adb-ts-error"
            message={err.code === "not_found" ? "这台设备取不到排错信息" : "排错信息取数失败"}
            description={<EchoBlock text={err.message} />} />
        )}
        {!loading && !err && data && (
          <>
            {/* ① 出处时刻。抽屉读的是心跳留下的帧，不是实时 adb——不说这句，用户会拿它去
                解释「我刚刚明明点了允许为什么还不行」。 */}
            <Typography.Text type="secondary" className="tp-text-sm" data-testid="adb-ts-stamp">
              设备侧读数来自 {ago ? `${ago}的那次心跳/测试` : "尚无心跳记录"}，不是此刻的 adb 状态。
            </Typography.Text>

            {/* ② 状态 + adb 原话 + 分诊。auth_hint 与 error 是两套来源：前者是状态表的
                「我们能做的那句话」，后者是错误原文的病历，谁也不替谁编话。 */}
            <div data-testid="adb-ts-auth">
              <Space size={6} wrap>
                <Tag data-testid="adb-ts-auth-state">{data.auth_state}</Tag>
                {data.raw_state && (
                  <Typography.Text type="secondary" className="tp-mono tp-text-sm">
                    adb 原词：{data.raw_state}
                  </Typography.Text>
                )}
                <Typography.Text type="secondary" className="tp-text-sm">
                  SDK {data.sdk ?? "未知"} · {data.os_version ? `Android ${data.os_version}` : "系统未知"}
                </Typography.Text>
              </Space>
              {data.auth_hint && (
                <Typography.Paragraph className="tp-text-sm" style={{ marginTop: 6, marginBottom: 0 }}
                  data-testid="adb-ts-auth-hint">{data.auth_hint}</Typography.Paragraph>
              )}
            </div>

            {errOut?.text && (
              <div data-testid="adb-ts-error-text">
                <Typography.Text type="secondary" className="tp-text-sm">adb 原话（未翻译、未精简）：</Typography.Text>
                <div style={{ marginTop: 4 }}><EchoBlock text={errOut.text} /></div>
              </div>
            )}
            {errOut?.message && (
              <Alert type="warning" showIcon data-testid="adb-ts-advice"
                message={errOut.message}
                description={errOut.action ? <span data-testid="adb-ts-action">{errOut.action}</span> : undefined} />
            )}
            {/* 没命中：明说没有建议，并把「该补哪张表」指给人看。state_error_kind=other 与
                kind=unknown 是两张表各自的缺口（后端 schemas 里那段注释是本句的唯一出处）。 */}
            {errOut && errOut.message === null && (
              <Typography.Paragraph type="secondary" className="tp-text-sm" data-testid="adb-ts-unknown"
                style={{ marginBottom: 0 }}>
                这条原文我们没有对应的处置建议，只做原文照抄。
                {errOut.state_error_kind === "other" ? "（状态词也没认出来。）" : ""}
              </Typography.Paragraph>
            )}
            {/* 没有原文 ≠ 没有错误：unauthorized 在 `adb devices` 里就是裸一个词。
                这句要说出来，否则空块看着像「我们没查」。 */}
            {errOut === null && (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="adb-ts-no-error-text">
                这一轮没有记录到 adb 的错误原文（只有状态词），上面那格状态就是全部证据。
              </Typography.Text>
            )}
            {/* §9 规则 3：host / platform 两类必须明说「不是你的设备的问题」，否则人会去折腾
                一根没坏的 USB 线。这句话由后端给，前端只渲染。 */}
            {errOut?.ownership_note && (
              <Alert type="info" showIcon data-testid="adb-ts-ownership" message={errOut.ownership_note} />
            )}

            {/* ③ 通路计划复算：不发任何动词，所以这一格讲的是「本该怎样」。 */}
            {verdict && (
              <div data-testid="adb-ts-plan">
                <Space size={6} wrap>
                  <Tag color={verdict.tone === "ok" ? "green" : verdict.tone === "advisory" ? "gold" : "red"}
                    data-testid="adb-ts-plan-tone">{verdict.label}</Tag>
                  <Typography.Text className="tp-mono tp-text-sm">{data.transport}</Typography.Text>
                  {data.plan.gate && (
                    <Typography.Text type="secondary" className="tp-mono tp-text-sm">闸门 {data.plan.gate}</Typography.Text>
                  )}
                </Space>
                {data.plan.reason && (
                  <Typography.Paragraph className="tp-text-sm" style={{ marginTop: 6, marginBottom: 0 }}
                    data-testid="adb-ts-plan-reason">{data.plan.reason}</Typography.Paragraph>
                )}
                <Typography.Text type="secondary" className="tp-text-sm tp-mono" data-testid="adb-ts-plan-verbs">
                  {data.plan.verbs.length > 0
                    ? `这一步会发的动词：${data.plan.verbs.join(" → ")}（本抽屉只复算，一个都没发）`
                    : "这一步不会发任何动词"}
                  {" · 重连策略 "}{data.plan.reconnect_via}
                </Typography.Text>
              </div>
            )}

            {/* ④ 能力位分两栏，**主语不同不许合并**：左边是这台设备（按 SDK），右边是这台
                执行机（按 adb 版本与 mDNS 探活）。合成一栏就会长出「设备是 A14 所以 mDNS 可用」
                这种跨主语的假绿。 */}
            <div data-testid="adb-ts-caps">
              <Typography.Text type="secondary" className="tp-text-sm">这台设备（按 Android 版本）：</Typography.Text>
              <div style={{ marginTop: 4 }}>
                {Object.entries(data.device_caps).map(([k, v]) => (
                  <Tag key={k} data-testid={"adb-ts-cap-device-" + k}>{k} {capLabel(v)}</Tag>
                ))}
              </div>
              {/* 缓存那一代读数的**时刻**后端没给（`adb_probe` 只给新鲜/过期两态），所以这里
                  不说「X 秒前」——说得出来源、说不出时刻，就只说来源。 footer 那句同理。 */}
              <Typography.Text type="secondary" className="tp-text-sm" style={{ display: "block", marginTop: 8 }}>
                这台执行机（按 adb 版本与 mDNS 探活{data.host_readings_fresh ? "，本次实探" : "，用的是缓存读数"}）：
              </Typography.Text>
              <div style={{ marginTop: 4 }}>
                {Object.entries(data.host_caps).map(([k, v]) => (
                  <Tag key={k} data-testid={"adb-ts-cap-host-" + k}>{k} {capLabel(v)}</Tag>
                ))}
              </div>
            </div>

            {/* ⑤ CVE 黄条：卡片上那条同样的句子（同一份后端常量），这里额外把「凭什么」摊开。 */}
            {riskBannerText(data.risk) && (
              <Alert type="warning" showIcon data-testid="adb-ts-risk"
                message={riskBannerText(data.risk)} />
            )}
            {data.risk && data.risk.triggered === null && (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="adb-ts-risk-unknown">
                安全读数不全，判不了这台是否落在影响面里
                （SDK {capLabel(data.risk.sdk_ok)} · 通路 {capLabel(data.risk.transport_ok)} ·
                端口 {capLabel(data.risk.port_ok)}）。「没有提示」不等于「没有风险」。
              </Typography.Text>
            )}
          </>
        )}
      </Space>
    </DrawerShell>
  );
}

function DevicesWall() {
  const { project, user } = useAuth();
  const nav = useNavigate();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canCreate = can(perms, "adb:device:create");
  const canUpdate = can(perms, "adb:device:update");
  const canManage = can(perms, "adb:device:manage");
  const canDelete = can(perms, "adb:device:delete");

  const [filter, setFilter] = useState<Filter>("全部");
  const [inRecycled, setInRecycled] = useState(false);
  // D180：回收站模板跟「已到货的数据」而不是点击。inRecycled 在点击瞬间翻，行却要等
  // 下一次 list() 落定才换——那段窗口（和取数一直失败期间）按视图位挂回收模板，就是
  // 给活行套「删除人/彻底删除」。shownRecycled 只在 fetch 成功路径赋值，模板只认它。
  const [shownRecycled, setShownRecycled] = useState(false);
  // 503 lock_store_unavailable（占用档读不到锁）与 400 state_filter_too_broad（在线超 2000）
  // 各说自己那腿的话（title 按 code 分流）；其余失败维持通用标题 + 原话回显。
  // 文案归 useServerList，这里只留 code 供标题分流。
  const [errCode, setErrCode] = useState("");
  const [nowMs, setNowMs] = useState(() => Date.now());
  // D47-b 步5e：页码分页（current/pageSize/total）替换「拉 200 条本地过滤 + 游标 hasMore」。
  // 默认档位 20 在 ListPager 档位表（20/50/100）里、后端 size 上限（le=200）内。
  // current 只有 pager 回调与 patchFilters 写，load 永不写它（一页只许有一个「我在第几页」的真相）。
  const [current, setCurrent] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  // D224：高级搜索条件（D47-a 三件套铺到设备页）。卡片墙不是表格——没有可切列的列设置，
  // 所以不给 allColumns（组件在 allColumns 为空时不渲染那个按钮，不摆一个点了没反应的假钮）；
  // state 三档仍是页面自己的 Segmented，两条轴在服务端并行 AND。
  const [advFilter, setAdvFilter] = useState<FilterDoc>(emptyFilter());

  // 两类筛选（状态档/回收站开关）只有 patchFilters 这一个写入口，「回第 1 页」钉在唯一
  // 入口处——停在第 7 页改筛选，落的是新条件下无关的切片甚至空页（listPagination.tsx
  // 注释③同款 hazard）；各 setState 漏接一个回页没人拦得住。
  const patchFilters = useCallback((p: { filter?: Filter; inRecycled?: boolean }): void => {
    if ("filter" in p) setFilter(p.filter!);
    if ("inRecycled" in p) setInRecycled(p.inRecycled!);
    setCurrent(1);
  }, []);

  // D427：空态口径的唯一谓词（裁定 A，与 runs.tsx / uiCases.tsx 同形）——读**已提交**值。
  // 两轴与 load 的取数逐条对齐：状态档（filter，「全部」= 不带 state 参数）与高级搜索
  // 条件组（含快捷搜索落进的 advFilter.keyword）；回收站是视图轴不是筛选（裁定 B），
  // 不进谓词——回收站空了说「当前筛选下没有」同样是指着视图说谎。
  const emptyIsFiltered = filter !== "全部" || !isFilterEmpty(advFilter);

  // load 依赖 [pid, inRecycled, filter, current, pageSize]，**绝不把 rows 或 total 放进去**：
  // load 自己 setRows/setTotal(新对象)——写者进自己的依赖就是「响应→新 rows→load 换身份→
  // effect 重跑→再请求」的无限回路（uiElements 步5d 实测：症状是整份测试文件挂死而不是
  // 报红，5s 用例超时被同一条微任务链饿死；测试侧 LIST_STORM_CAP 刹车兜它）。
  type AdbDeviceQuery = {
    pid: string; inRecycled: boolean; filter: Filter; filterDoc: FilterDoc;
    current: number; pageSize: number;
  };
  const query = useMemo<AdbDeviceQuery>(() => ({
    pid, inRecycled, filter, filterDoc: advFilter, current, pageSize,
  }), [pid, inRecycled, filter, advFilter, current, pageSize]);

  const fetchPage = useCallback(async (q: AdbDeviceQuery) => {
    // 页码模式（D47-b 步5e）：current 一上线就是「这页要第几页」的唯一口径，请求永不带
    // cursor——current+cursor 同传后端直接 400，一页两把尺子正是被禁的那件事。
    const p: DeviceListInput = { project_id: q.pid, size: q.pageSize, current: q.current };
    if (q.inRecycled) p.recycled = true;
    if (q.filter !== "全部") p.state = FILTER_TO_STATE[q.filter]; // 全部 = 不带 state 参数
    // D224：空条件整个参数不上线（与 filterQuery 同口径）；qs() 负责 URL 编码。
    if (!isFilterEmpty(q.filterDoc)) p.filter = JSON.stringify(q.filterDoc);
    const r = await adbApi.listDevices(p);
    return { items: r.items, total: r.total ?? null };
  }, []);

  const { rows, total, loading, error: loadError, reload, setRows } = useServerList({
    query,
    load: fetchPage,
    errorText: (e) => {
      setErrCode(e instanceof ApiErr ? e.code : "");
      return e instanceof ApiErr ? e.message : "设备列表加载失败";
    },
    onLoaded: (q) => {
      // D180：模板只在这一行（成功路径）追平点击；失败路径不动 shownRecycled——
      // 「回收站视图」不先于到货的回收行说出口。
      setShownRecycled(q.inRecycled);
      setNowMs(Date.now());
    },
  });

  // D47-b 步5e：旧「filter 在本地按卡片状态过滤 visible」的 useMemo 已整块删除——
  // 三档筛选全部下推成 state= 参数（词表与后端逐字对齐），墙上画的就是服务端筛后的当前页；
  // 占用读数随行返回，本地 occ 映射表与逐台 GET /occupation 的 N+1 一起退场。

  const [echo, setEcho] = useState<{ title: string; text: string } | null>(null);
  const [testRes, setTestRes] = useState<{ name: string; out: TestOut } | null>(null);
  // §8：未授权卡的主操作打开的授权引导。存整行是因为正文要读 raw_state 与 auth_hint；
  // 渲染时按 id 现取（authGuideLive）——弹窗开着时列表 refetch 就跟着读最新一帧，
  // 行被筛走/删掉则退回点开那一刻的快照，不让弹窗在读到一半时凭空消失。
  const [authGuide, setAuthGuide] = useState<Row | null>(null);
  const authGuideLive = authGuide ? (rows.find((x) => x.id === authGuide.id) ?? authGuide) : null;
  const [adding, setAdding] = useState(false);
  // D121：编辑弹窗的目标行（null = 关）
  const [editing, setEditing] = useState<Row | null>(null);
  // D415 排错抽屉的目标行。这里**不**做 authGuideLive 那种「按 id 现取」：抽屉正文全部来自
  // troubleshoot 端点，行对象只出 id 和标题里的名字——把它绑成活行会让开着抽屉时的一次
  // 列表 refetch 换掉 title，而读数没变，看起来像抽屉自己跳了一下。
  const [tsRow, setTsRow] = useState<Row | null>(null);

  // 单点刷新（改动一台之后刷新这一台：重连/强制释放的收尾）——这不是 N+1，逐台 GET
  // /occupation 只留这一处按 id 取最新；读数写回该行的 occupation 键（随行读数的形状）。
  const refreshOne = useCallback(async (d: Row) => {
    try {
      const [row, o] = await Promise.all([adbApi.getDevice(pid, d.id), adbApi.occupation(pid, d.id)]);
      const merged: Row = { ...row, occupation: { occupied: o.occupied, holder: o.holder, queued: o.queued } };
      setRows((prev) => prev.map((x) => (x.id === d.id ? merged : x)));
    } catch { /* toast 已在 client 里弹 */ }
  }, [pid]);

  async function testOne(d: Row): Promise<void> {
    try {
      setTestRes({ name: d.name, out: await adbApi.testDevice(pid, d.id) });
    } catch (e) {
      // /test 对「连不上」不抛（ok=false 带原话）；抛出来的是 404/500 层故障，同样原话弹窗
      if (e instanceof ApiErr) setEcho({ title: `测试连接失败：${d.name}`, text: e.message });
    }
  }

  // D84 诚实切片：把该卡片当前读数拼成草稿带进 Pilot 悬浮窗的输入框，人过目后自己按发送。
  // 不建会话、不给协议加 context 字段——只是预填，发不发在人。
  // 2026-12-04 悬浮窗改版：原来是「跳到 /bench 路由并把草稿塞进 location.state」，现在直接
  // seedDraft——不跳页，设备墙原地留着，抽屉/弹窗/筛选都不被这次点击换掉。
  function askPilot(d: Row): void {
    const draft = pilotDraftFor(d, d.occupation, { projectName: project?.name, nowMs });
    usePilot.getState().seedDraft(draft);
  }

  // D169 占用详情抽屉（蓝图 :1391）：点占用卡的「占用」标签打开；取数是打开时一次快照
  // （活时长每秒跳位对「要不要强制释放」没有增量信息）。run 详情与报告 allSettled 互不拖累。
  const [occDetail, setOccDetail] = useState<OccInfo | null>(null);

  async function openOccDetail(d: Row): Promise<void> {
    const raw = d.occupation?.holder ?? null;
    const runId = parseHolder(raw)?.runId ?? null;
    setOccDetail({ row: d, raw, runId, loading: runId !== null, run: null, runFailed: false,
      steps: null, stepsFailed: false, openedAt: Date.now() });
    if (runId === null) return; // 形状不认识：没有 run 可查，抽屉只摊原始持有标识
    const [runRes, repRes] = await Promise.allSettled([
      get<NonNullable<OccInfo["run"]>>("/runs/" + encodeURIComponent(runId) + "?project_id=" + encodeURIComponent(pid), { silent: true }),
      reportApi.get(pid, runId),
    ]);
    const steps = repRes.status === "fulfilled" ? repRes.value.steps : null;
    const last = steps && steps.length > 0 ? steps[steps.length - 1] : null;
    // 迟到的响应只许写回它自己那次打开的抽屉（用户可能已关/已换设备）
    setOccDetail((prev) => (prev && prev.row.id === d.id && prev.runId === runId ? {
      ...prev, loading: false,
      run: runRes.status === "fulfilled" ? runRes.value : null, runFailed: runRes.status === "rejected",
      steps: steps ? { n: steps.length, last: last ? last.subject_name ?? last.kind : null } : null,
      stepsFailed: repRes.status === "rejected",
    } : prev));
  }

  async function reconnectOne(d: Row): Promise<void> {
    try {
      await adbApi.reconnectDevice(pid, d.id);
      message.success("重连成功，状态帧已刷新");
      await refreshOne(d);
    } catch (e) {
      // disconnect 后重验失败 = 422 + adb 原话——弹窗直出，不缩成一句 toast
      if (e instanceof ApiErr) setEcho({ title: `重连失败：${d.name}`, text: e.message });
    }
  }

  // D413 漂移回填：无线存地址那两档（tcpip/wireless_tls）端口会漂，其余通路没有这件事
  // （usb 串号由 USB 栈给；wireless_mdns 的地址由 adb 自己跟）。菜单按这一判据出现，
  // 后端还会再挡一道（transport 不在词表 422）——前端少挡一次就是多发一次必败请求。
  async function refreshAddrOne(d: Row): Promise<void> {
    try {
      const out = await adbApi.refreshAddr(pid, d.id);
      // changed=false 也要说清查没查过（后端把 unchanged 从 source 词表里删掉正是为了这个）：
      // 「mDNS 找到且与库里一致」是最有信息量的一格，塌成一句「没变化」就是把它抹了。
      const src = REFRESH_SOURCE_TEXT[out.source] ?? out.source;
      if (out.changed) {
        message.success(`地址已回填并复验通过：${out.old_serial} → ${out.new_serial}（来源 ${src}）`);
        await refreshOne(d);
      } else {
        setEcho({
          title: `刷新地址：${d.name}`,
          text: [`${src}没有带回一个能用的新地址，档案未改。`,
            out.note ? `后端原话：${out.note}` : "",
            out.candidates.length > 0 ? `找到的候选：${out.candidates.join("、")}` : ""].filter(Boolean).join("\n\n"),
        });
        // 没改成也要刷这一台：refresh-addr 成功腿会重验并落状态帧，读数可能已经变了
        await refreshOne(d);
      }
    } catch (e) {
      if (e instanceof ApiErr) setEcho({ title: `刷新地址失败：${d.name}`, text: failureText(e) });
    }
  }

  // 强制释放（D16 管理员逃生门）：确认弹窗点名这是越权覆盖 + 会落审计。
  // onDone：抽屉里的入口在成功后要收掉已陈旧的占用详情（卡片入口不传，行为不变）。
  function forceReleaseOne(d: Row, onDone?: () => void): void {
    const holder = d.occupation?.holder;
    Modal.confirm({
      title: `强制释放「${d.name}」的占用？`,
      width: 540,
      content: (
        <div>
          <Typography.Paragraph>
            这是<strong>项目管理员及以上</strong>的越权动作：直接删设备锁并清空整个排队队列，不需要持有者同意。
          </Typography.Paragraph>
          <Typography.Paragraph type="secondary">
            被释放的执行{holder ? `「${holder}」` : "（持有者未知）"}此后无法再续期/释放自己的锁，
            它还在跑的话会在下一步边界报错。锁泄漏通常会让 TTL（60s 无续期）自行到期——
            确定等不到再按。此动作落审计日志。
          </Typography.Paragraph>
        </div>
      ),
      okText: "确认强制释放", okButtonProps: { danger: true }, cancelText: "取消", centered: true,
      onOk: async () => {
        try {
          const r = await adbApi.forceRelease(pid, d.id);
          message.success(r.released_holder
            ? `已强制释放（原持有者 ${r.released_holder}，含排队队列已清空）`
            : "已清空占用（当时并无持有者，排队队列如有已一并清掉）");
          await refreshOne(d);
          onDone?.();
        } catch { /* toast 已在 client 里弹 */ }
      },
    });
  }

  function removeOne(d: Row): void {
    Modal.confirm({
      title: `把「${d.name}」放入回收站？`,
      // D125：引后端真话——adb_test/debug_services.py:202-204 逐字句式（who + repr(serial)
      // 前缀按这台卡的 serial 代入）。「默认设备未绑定」后端从来不发，旧文案在替后端说谎。
      content: "软删，可随时恢复。被 ADB 用例设为默认设备也能删——那些用例执行时会如实报"
        + `「默认设备 '${d.serial}' 不在本项目可用设备里（未登记 / 已停用 / 已回收）：这一步没有设备可跑」；`
        + "彻底删除才会硬拦引用。",
      okText: "放入回收站", okButtonProps: { danger: true }, cancelText: "取消", centered: true,
      onOk: async () => {
        try {
          await adbApi.removeDevice(pid, d.id);
          message.success("已放入回收站");
          await reload();
        } catch { /* toast */ }
      },
    });
  }

  // —— 回收站：恢复 + 彻底删除（输名确认；409 in_use 点名是哪几条用例） ——
  const [purge, setPurge] = useState<Row | null>(null);
  const [purgeName, setPurgeName] = useState("");
  const [detach, setDetach] = useState(false);
  const [purging, setPurging] = useState(false);
  const [purgeBlock, setPurgeBlock] = useState<{ row: Row; details: AdbDevicePurgeDetails } | null>(null);

  async function restoreOne(d: Row): Promise<void> {
    try {
      await adbApi.restoreDevice(pid, d.id);
      message.success("已恢复");
      await reload();
    } catch { /* 回收期间重名被占 409：toast 说人话，不静默改名 */ }
  }

  async function submitPurge(): Promise<void> {
    if (!purge) return;
    setPurging(true);
    try {
      await adbApi.purgeDevice(pid, purge.id, purgeName, detach);
      message.success("已彻底删除，设备名可以重新使用");
      setPurge(null); setPurgeName(""); setDetach(false);
      await reload();
    } catch (e) {
      if (e instanceof ApiErr && e.code === "in_use") {
        // 硬拦不是失败是保护：details.referring_cases 点名是哪几条，别让它只化成一句 toast
        setPurgeBlock({ row: purge, details: e.details as AdbDevicePurgeDetails });
        setPurge(null); setPurgeName(""); setDetach(false);
      } // name_mismatch 等其他错保持弹窗打开重试（toast 已弹）
    } finally { setPurging(false); }
  }

  function card(d: Row) {
    const st = cardStateOf(d, d.occupation);
    const o = d.occupation;
    const state = d.last_state ?? null;
    // §8 六档着色：点读 auth_state（不是 online —— online 是 ready 的派生，读它就退回二值），
    // Tag 的文字仍走 cardStateOf 的三档诚实口径。**两维各说各的、由 cardStateOf 的注释
    // 与 adb/authState.ts 各自交代**，这是本仓「会打架的两维分开存」口径的读侧兑现。
    const auth = authStateOf(state);
    const guide = authGuideOpen(state);
    const authText = authRowText(state);
    const bat = batteryBadge(state?.battery_level as number | null | undefined);
    const q = queueBadgeLabel(o?.queued);
    const ago = agoLabel(state?.last_check_at as string | null | undefined, nowMs);
    // 灰掉的含义是「这张卡此刻无事可做」。unauthorized 恰是反例：设备连着、只差在屏幕上
    // 点一下允许，把它压成 0.72 的灰卡就是计划 §8 点名要治的「只有一片灰」。
    const muted = st === "offline" && !authActionable(state);
    return (
      <div key={d.id} className="tp-device-cell">
        {/* 卡片是一张「设备条目」，结构固定四段（2026-11-26 重排）：
            ① 名字行：状态点 + 设备名 + 状态标签（+ 停用），名字过长省略号，不许把标签挤到第二行；
            ② 机型行：机型 · Android 版本（一行，超长省略）；
            ③ 读数行：电量 / 排队 / 最后心跳——三者都是「此刻这台机器怎样」，同一行扫读；
            ④ 底部动作条：一个文字主操作 + 一枚 ⋯（2026-12-03 交互规范 §3 的两目标行），
               回收站视图主操作换成恢复。动作条用 margin-top:auto 贴底，网格行内每张卡等高，
               此前按钮换行把同排卡片撑出三种高度（186 / 206 / 158）。
            2026-12-02：撤掉左侧 4px 状态带。它和 8px 状态点 + 状态 Tag 是同一件事说三遍，
            而彩条一上，卡片四边就不等了——一墙卡片看着像贴了贴纸的方块，是「玩具感」的
            主要来源之一。状态改由「圆点（扫读）+ Tag（读文）」两级表达，卡片回归等边矩形。
            离线卡 opacity 0.72 的弱化是「安静地灰」而不是「故障红」，保留。 */}
        <Card hoverable size="small" data-testid={"adb-device-card-" + d.id}
          className="tp-device-card"
          style={{ opacity: muted ? 0.72 : 1,
            height: "100%", borderRadius: "var(--tp-radius-lg)" }}>
          <div className="tp-device-inner">
            <div className="tp-device-head">
              {/* 状态点：整墙扫读的第一级线索（比 Tag 更早被眼睛抓到）。六档着色见 authState.ts */}
              <span aria-hidden data-testid="adb-device-dot"
                style={{ width: 8, height: 8, borderRadius: "var(--tp-radius-pill)",
                  background: AUTH_DOT_COLOR[auth], display: "inline-block", flex: "0 0 auto" }} />
              <Typography.Text strong data-testid="adb-device-name-label"
                className="tp-device-name" ellipsis={{ tooltip: d.name }}>{d.name}</Typography.Text>
              {/* D169：占用态的标签就是「占用详情」的入口（此前持有者只藏在排队徽标的
                  tooltip 里，没排队就哪儿都看不到）。沿用同一 testid，只在占用态可点；
                  标签文本保持「占用」二字（既有断言逐字比 textContent），提示走 tooltip。
                  非占用分支只把 color 换成与点同调的 auth 色，文字仍是 cardStateOf 那几个词。 */}
              {d.status === "recycled" ? (
                /* 回收卡不报「离线」：设备已从清单删除、心跳早停，写「离线」会让人以为它
                   还在网里掉线了。状态位只说明它现在是什么。 */
                <Tag data-testid="adb-device-state" style={{ marginInlineEnd: 0 }}>已回收</Tag>
              ) : st === "occupied" ? (
                <Tooltip title="点击查看占用详情（场景 / 时长 / 强制释放）">
                  <Tag color="blue" data-testid="adb-device-state" style={{ cursor: "pointer", marginInlineEnd: 0 }}
                    onClick={() => void openOccDetail(d)}>{CARD_LABEL[st]}</Tag>
                </Tooltip>
              ) : (
                /* 只有「离线族」的标签换色（今天它是死灰 default）。idle=绿 / unknown=琥珀
                   都不动：occupied 在上面一个分支，unknown 的琥珀专指「占用读数没拿到」，
                   换成 auth 色会让一台 ready 的设备看着像正常空闲——而它恰恰是读数缺失。 */
                <Tag color={st === "idle" ? "green" : st === "unknown" ? "gold" : AUTH_TAG_COLOR[auth]}
                  data-testid="adb-device-state" style={{ marginInlineEnd: 0 }}>{CARD_LABEL[st]}</Tag>
              )}
              {!d.enabled && <Tag style={{ marginInlineEnd: 0 }}>停用</Tag>}
            </div>

            {d.status !== "recycled" && (
            <div className="tp-device-meta">
              <Typography.Text className="tp-device-model" ellipsis>
                {String(state?.model ?? "机型未知")}
              </Typography.Text>
              <Typography.Text type="secondary" className="tp-text-sm tp-device-os">
                {state?.os ? `Android ${state.os}` : "系统未知"}
              </Typography.Text>
            </div>
            )}

            {d.status !== "recycled" && (
            <div className="tp-device-reads">
              <Tag data-testid="adb-device-battery" color={bat.color}
                className="tp-num" style={{ marginInlineEnd: 0 }}>{bat.text}</Tag>
              {q && (
                <Tooltip title={`当前 ${o?.queued} 个执行在排队等这台设备（真实排队人数；不提供等待时长估算——没有可靠公式就不编数字）。持有者：${o?.holder ?? "未知"}`}>
                  <Tag color="blue" data-testid="adb-device-queue" className="tp-num"
                    style={{ marginInlineEnd: 0 }}>{q}</Tag>
                </Tooltip>
              )}
              {/* 只报相对时间：绝对时间塞进 tooltip（原来括号里再带一个日期，读数行放不下，
                  被省略号截成「最后心跳 1m前（2026-...」——半截括号比不显示更难看）。 */}
              <Typography.Text className="tp-text-sm tp-tertiary tp-device-beat" data-testid="adb-device-heartbeat"
                ellipsis={{ tooltip: ago && state?.last_check_at
                  ? `最后心跳 ${ago} · ${fmtTime(state.last_check_at as string) ?? ""}`
                  : "尚无心跳" }}>
                {ago ? `最后心跳 ${ago}` : "尚无心跳"}
              </Typography.Text>
            </div>
            )}

            {/* §8 六档着色的第二级：点只说「要不要动手」，这句说「动什么」。
                文字优先用后端 auth_hint（词表在 adb_state.AUTH_HINTS，前端不另抄一份），
                后端没给的档才用 authRowText 补的那句不同源信息；两者都没有就不占行。
                回收卡不画：它的心跳早停了，那句读数讲的是历史。 */}
            {authText && d.status !== "recycled" && (
              <Typography.Text type={guide ? "danger" : "secondary"} data-testid="adb-device-auth-line"
                className="tp-text-sm tp-device-auth" ellipsis={{ tooltip: authText }}>
                {authText}
              </Typography.Text>
            )}

            {/* D408-b CVE 黄条（§9 规则 4「只提示不阻断」）：一句短话占一行 + 完整句子进
                tooltip，与上面 auth 行、「占用读数缺失」行同一套溢出纪律——后端那句 110 字
                直接铺在卡面上会把同排卡片撑高两三行，露出大片空白。句子仍逐字取自后端
                （tooltip 里就是原文，前端一个字的改写都没有），完整解释与三枚分维读数在
                抽屉里。type=warning 的琥珀色不是 error：它是建议，不是故障。 */}
            {riskBannerText(d.risk) && (
              <Tooltip title={riskBannerText(d.risk)}>
                <Typography.Text type="warning" className="tp-text-sm tp-device-risk"
                  data-testid="adb-device-risk" ellipsis>
                  {riskBannerText(d.risk)}
                </Typography.Text>
              </Tooltip>
            )}

            {/* 「占用未知」卡（在线但行上 occupation=null，批量读锁故障整页同缺）明说读数
                缺失——与「让 Pilot 排查」草稿同款话术（pilotDraftFor），不许让琥珀色标签
                单独承载「我们不知道」这句话。 */}
            {st === "unknown" && d.status !== "recycled" && (
              // 一句短话占一行（完整解释进 tooltip）：37 字的版本会折成两行，把同排的
              // 卡片整体撑高 40px，露出大片空白——「我们不知道」这件事说清即可，不必在
              // 卡面上讲原因。琥珀色标签不许单独承载这句话（§13 纪律 1）。
              <Tooltip title="本次列表未随行返回占用读数（设备锁读数故障时整页同缺）；读不到 ≠ 空闲。切到「全部」或「离线」两档可照常看设备清单，或稍后刷新。">
                <Typography.Text type="secondary" className="tp-text-sm tp-device-occ-missing"
                  data-testid="adb-device-occ-missing" ellipsis>
                  占用读数缺失（不能断定空闲/占用）
                </Typography.Text>
              </Tooltip>
            )}

            {/* 三级信息：serial——tp-tertiary + mono，扫读时让位给上面两级 */}
            <Typography.Text className="tp-text-sm tp-tertiary tp-mono tp-device-serial"
              data-testid="adb-device-serial" ellipsis={{ tooltip: d.wifi_addr ?? d.serial }}>
              {d.wifi_addr ?? d.serial}
            </Typography.Text>

            {/* §11.4.18 回收站「删除人/删除时间」，只在回收站视图出现：同一份 updated_by/
                updated_at 在正常卡上是「最后编辑人/时间」，只有回收行上那次写操作就是回收
                本身（device_services.py:290-291 写状态同写人）——挂到正常视图就是说谎。
                D180 双闸：模板跟到货数据（shownRecycled）不跟点击，身份逐行认 d.status——
                视图翻转与 refetch 之间那截窗口里，活行既不在回收模板下也没有回收身份。
                人名只认后端解析的 updated_by_name（查不到 → 「—」，不许回填 id）；
                时间换算走 fmtTime（§3.4-6 UTC 存 / Asia/Shanghai 展示）。 */}
            {shownRecycled && d.status === "recycled" && (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="adb-device-recycler">
                删除人 {d.updated_by_name ?? "—"} · 删除时间 {fmtTime(d.updated_at, { seconds: false }) ?? "—"}
              </Typography.Text>
            )}

            {/* 动作条（2026-12-03 交互规范 §3）：一张卡两个点击目标——主操作 + ⋯。
                主操作取本页唯一的高频状态动作「测试连接」（§3.1 设备页例外：主操作随状态变化，
                这页兑现的那一枚就是它）；排查/编辑/重连/强制释放/回收按 查看 → 修改 → 危险
                收进 ⋯，菜单项纯文字（图标 + tooltip 那套扫读更慢，也更难指认哪个是危险项）。
                §8 把「随状态变化」真正兑现了一枚：**未授权的卡主操作换成「去看授权引导」**，
                「测试连接」退到 ⋯ 第一项——对着未授权设备重发 connect 不解决任何事，
                要解决的问题在设备屏幕上。判别见 authGuideOpen：只有「人现在能做、做完就好」
                的档才抢主操作，authorizing/connecting 的正确处置是「等」，不给它们入口。
                权限位分工一个字不动（文件头 :21-25）：test 跟 read、编辑/重连跟 update、
                强制释放跟 manage、回收跟 delete；ask-pilot 不挂位（挂位就是发明产品合同）。
                回收站卡反过来：主操作「恢复」（跟 update 走），⋯ 里只剩彻底删除——设备没有
                另一个详情面可打开，所以这张卡不给「打开」占位。 */}
            <div className="tp-device-actions">
              {d.status === "recycled" ? (
                <RowActions testId="adb-device-row-actions"
                  primary={canUpdate
                    ? { label: "恢复", testId: "adb-device-restore", onClick: () => void restoreOne(d) }
                    : undefined}
                  items={canDelete ? [{
                    key: "purge", label: "彻底删除", danger: true, testId: "adb-device-purge",
                    onClick: () => { setPurge(d); setPurgeName(""); setDetach(false); },
                  }] : []} />
              ) : (
                <RowActions testId="adb-device-row-actions"
                  primary={guide
                    ? { label: "去看授权引导", testId: "adb-device-auth-guide", onClick: () => setAuthGuide(d) }
                    : { label: "测试连接", testId: "adb-device-test", onClick: () => void testOne(d) }}
                  items={[
                    // 未授权时「测试连接」换到 ⋯ 的第一位（查看类）：能力不撤，只是让位。
                    ...(guide ? [{ key: "test", label: "测试连接", testId: "adb-device-test",
                      onClick: () => void testOne(d) }] : []),
                    // D415 排错抽屉：与「测试连接」同权限位（后端 perm 都是 adb:device:read，
                    // 且都是只读——抽屉一个 adb 子进程都不为改动设备而发），所以也不另挂位。
                    // 放在 Pilot 之前：先看证据再喊人，顺序就是排错的实际顺序。
                    { key: "troubleshoot", label: "排错（为什么连不上）", testId: "adb-device-troubleshoot",
                      onClick: () => setTsRow(d) },
                    { key: "pilot", label: "让 Pilot 排查", testId: "adb-device-ask-pilot",
                      onClick: () => askPilot(d) },
                    ...(canUpdate ? [
                      { key: "edit", label: "编辑设备", testId: "adb-device-edit", onClick: () => setEditing(d) },
                      { key: "reconnect", label: "重连（重验并刷新心跳）", testId: "adb-device-reconnect",
                        onClick: () => void reconnectOne(d) },
                      // D413：无线存地址那两档端口会漂——「重连」是拿**库里那把**地址再连一次，
                      // 端口变了它必败；「刷新地址」是先找回此刻的地址、复验通过才改档案。
                      // 两枚都留着不是重复：漂移前后各是正解。
                      ...(ADDR_DRIFT_TRANSPORTS.has(d.transport ?? "") ? [{
                        key: "refresh-addr", label: "刷新地址（端口漂移）", testId: "adb-device-refresh-addr",
                        onClick: () => void refreshAddrOne(d),
                      }] : []),
                    ] : []),
                    ...(canManage && st === "occupied" ? [{
                      // 管理员逃生门（D16）：锁泄漏时删锁 + 清队，带审计——危险项置底加红。
                      key: "release", label: "强制释放", danger: true, separatorBefore: true,
                      testId: "adb-device-force-release", onClick: () => forceReleaseOne(d),
                    }] : []),
                    ...(canDelete ? [{
                      // 分隔线只在危险组的第一项前画（两项都带 = 危险组中间凭空一道线）。
                      key: "del", label: "放入回收站", danger: true, separatorBefore: !(canManage && st === "occupied"),
                      testId: "adb-device-delete", onClick: () => removeOne(d),
                    }] : []),
                  ]} />
              )}
            </div>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="tp-fill">
      {/* 与接口管理页同一套容器（2026-11-26 二次统一，业主点名）：工具栏 + 墙 + 卡底页码
          住进**同一张面板卡**，不再把筛选和按钮浮在页面底色上、让墙和脚注各成一个孤儿块。
          墙本身是卡片网格，所以在面板里滚（.tp-device-wall 吃剩余高度）。 */}
      <ListPanel toolbar={(<>
      {/* D224：D47-a 三件套（视图保存 / 高级搜索；卡片墙没有列设置）。
          条件变更与 state/回收站同一口径：回第 1 页——停在第 5 页套新条件，落的是
          新条件下无关的切片甚至空页（patchFilters 注释同款 hazard）。 */}
      {/* 一条工具栏：左 = 筛选（视图/高级搜索 + 状态分档），右 = 刷新/回收站/添加设备。
          此前是两行——第一行三件套、第二行左边分档右边按钮，同一件事被切成上下两半。 */}
      <ListToolbar projectId={pid} viewType="adb_device"
        filter={advFilter}
        onFilterChange={(f) => { setAdvFilter(f); setCurrent(1); }}
        quickSearch
        canSaveView canDeleteView
        filters={(
          <Segmented data-testid="adb-device-filter" options={FILTERS as unknown as string[]}
            value={filter} onChange={(v) => patchFilters({ filter: v as Filter })} />
        )}
        extra={(
        <>
          <Tooltip title="刷新"><Button icon={<ReloadOutlined />} data-testid="adb-device-reload"
            aria-label="刷新" onClick={() => void reload()} /></Tooltip>
          <Tooltip title="回收站（软删的设备在这里恢复或彻底删除）">
            <Button data-testid="adb-device-recycled" type={inRecycled ? "primary" : "default"}
              onClick={() => patchFilters({ inRecycled: !inRecycled })}>{inRecycled ? "退出回收站" : "♻ 回收站"}</Button>
          </Tooltip>
          {canCreate && !inRecycled && (
            <Button type="primary" icon={<PlusOutlined />} data-testid="adb-device-add"
              onClick={() => setAdding(true)}>添加设备</Button>
          )}
        </>
        )} />
      {/* 刻意不给 ×：空卡墙（下面的 `&& !loadError`）与脚注都读 loadError，关掉这条 =
          把「设备没取到」擦成一面空墙 + pager 的「共 0 条」——正是本页最怕被误读的现场。 */}
      {loadError && (
        <Alert type="error" showIcon style={{ marginBottom: 12 }} data-testid="adb-device-load-error"
          action={<Button size="small" onClick={() => void reload()}>重试</Button>}
          message={errCode === "lock_store_unavailable"
            ? "占用读数不可用，这一档列不出来"
            : errCode === "state_filter_too_broad"
              ? "占用/空闲这一档的筛选范围过大"
              : "设备列表加载失败"}
          description={
            <>
              <EchoBlock text={loadError} />
              {errCode === "lock_store_unavailable" && (
                <Typography.Paragraph type="secondary" className="tp-text-sm" style={{ marginBottom: 0 }}>
                  这是设备锁读数（Redis）故障：占用/空闲/全部三档里只有「全部」「离线」不依赖它——
                  切到那两档能照常看设备清单（占用读数会在卡上明说缺失），或稍后点「刷新」重试。
                </Typography.Paragraph>
              )}
            </>
          } />
      )}
      </>)}>
      {/* 卡体：墙在面板里滚（吃剩余高度）。空墙时把唯一的空态块垂直居中——
          按内容高会浮在卡顶，底下空一片（满高页最扎眼的一种空）。 */}
      <div className={rows.length === 0 ? "tp-device-wall tp-device-wall--empty" : "tp-device-wall"}
        data-testid="adb-device-wall">
      {!loading && rows.length === 0 && !loadError && (
        <div className="tp-device-empty">
          {/* D47-b 步5e：墙画的就是服务端按 state 筛后的当前页，空墙只说明「当前条件下
              后端没给行」；旧「rows.length 还有行→怪筛选」那条归因腿随本地过滤一起退役
              （rows 本身就是筛后的）。归因只读已提交的 filter，没有第四把尺子。
              空态用 StateView（不再是通用信封插画），文案逐字保留——测试按文案断言。
          D427：套 EmptyState 挂上行动把手（裁定 A）——「还没有设备。点『添加设备』…」
          此前是指路句配零把手，现在同一个 setAdding 处理器就长在空态上，那句随之
          降为附注（裁定 A′），文案仍逐字未动。筛选无结果的「（换『全部』或换个筛看看）」
          同理收到「清除筛选」钮上（裁定 C：清的是本页就地状态，不卡添加权限）；
          回收站不是筛选（裁定 B），不塞 CTA。快捷搜索/高级条件命中而状态档仍「全部」时
          补一句「当前筛选下没有设备」——这是原 ternary 没有的档，用全站统一口径家族，
          不是改写既有句子。 */}
          <EmptyState testId="adb-device-empty"
            variant={!shownRecycled && emptyIsFiltered ? "filtered" : "first"}
            title={
            shownRecycled ? "回收站是空的"
              : filter !== "全部" ? `「${filter}」这一档没有设备（换「全部」或换个筛看看）`
              : emptyIsFiltered ? "当前筛选下没有设备"
              : canCreate ? "还没有设备。点「添加设备」输入 ip:port——添加会真的 adb connect 验证，连不上不入库并原样回显 adb 输出。"
                : "还没有设备（你没有添加权限）。"
          }
            primary={shownRecycled ? undefined : emptyIsFiltered ? (
              <Button size="small" data-testid="adb-device-empty-clear"
                onClick={() => { patchFilters({ filter: "全部" }); setAdvFilter(emptyFilter()); }}>
                清除筛选
              </Button>
            ) : canCreate ? (
              <Button type="primary" icon={<PlusOutlined />} data-testid="adb-device-add-empty"
                onClick={() => setAdding(true)}>
                添加设备
              </Button>
            ) : undefined} />
          {/* D180：整条空态（含这段脚注）与回收模板同源——都读 shownRecycled。本渲染树里
              空态可见时 loading 已落且 loadError 已清空，两flag 事实上等值；选 shownRecycled
              是为了让「回收文案只认到货数据」这条不变式在本文件内可一眼审计。 */}
          {!shownRecycled && filter === "全部" && (
            <Typography.Paragraph className="tp-text-sm" type="secondary" style={{ textAlign: "center", marginBottom: 0 }}>
              若列表曾正常但设备一直「尚无心跳」，可能是后端未配置 adb 可执行（TP_ADB_PATH）或心跳未跑——
              空列表不等于一切正常，点添加试一次就能看到 adb 的原话。
            </Typography.Paragraph>
          )}
        </div>
      )}
      {rows.length > 0 && (
        // tp-wall（--tp-wall-min=276）：面板化之后可用宽度要再减面板左右内边距 24——
        // 1440 视口 → 1200 − 24 = 1176，4×276 + 3×16 = 1152 恰好 4 列（卡宽 282）。
        // 动作条最宽一行：测试连接 72 + 5×28 图标 + 6×4 gap ≈ 236，+ 卡内边距 24 = 260 < 282。
        // 旧值 376 是动作条还是 5 个文字按钮时定的（1440 只切 3 列、每列 389）。
        <div className="tp-wall" style={{ "--tp-wall-min": "276px" } as React.CSSProperties}>
          {rows.map(card)}
        </div>
      )}
      </div>
      {/* D47-b 步5e：共享页码分页器。total 缺键（后端未报总数）时 ListPager 整块不渲染，
          绝不画假「共 0 条」；「共 N 台」从此只有服务端 total 这一张嘴。 */}
      {/* 页码与脚注并成面板卡底一行（口径同 api.tsx / scenes.tsx）：脚注占左格、页码恒居中。
          此前本页没有 AdminTable 可挂卡内脚注，只好自己另穿一层 .tp-card 外壳——面板化之后
          它就是卡底那一行，不再多长出一张条。 */}
      {/* 空脚注 + 无页码（首屏未到货）时整条不画：否则卡片底部闪一条空脚注。 */}
      {(loadError !== null || shownRecycled || total !== null) && (
      <div className="tp-panel-foot">
        <div className="tp-cardfoot">
        <Typography.Text className="tp-text-sm tp-cardfoot-note" type="secondary">
        {/* D47-b 步5e：旧脚注的两条现攒腿随游标世界退役——「共 visible.length 台」
            （本地过滤的行数当总数）与「本页取到 N 台（单页上限 200，后面还有没取的）」
            （游标 hedging，页码模式下下一页永远点得到，它不再是脚注能说的事）；
            「（筛自 rows.length 台）」也是本地过滤时代的算术，同样退场。
            「共 N 条」归 ListPager 报服务端 total，这里失败时只剩一句真话。 */}
        {/* 「状态来自心跳 + 设备锁」已升为页头 desc，脚注只留随状态变化的两句（加载失败 / 回收站视图），
            不再复述固定口径。 */}
        {[loadError ? "本次设备列表加载失败，本行计数不作数" : "",
          shownRecycled ? "回收站视图" : ""].filter(Boolean).join(" · ")}
        </Typography.Text>
        <ListPager
          current={current}
          pageSize={pageSize}
          total={total}
          onPage={setCurrent}
          onPageSize={setPageSize}
        />
        </div>
      </div>
      )}
      </ListPanel>

      <AddDeviceModal open={adding} pid={pid} onClose={() => setAdding(false)} onCreated={async () => { await reload(); }} />

      {/* D121 编辑弹窗：PATCH 只送改动字段；保存成功后整墙 load() 刷新（卡片会换行，
          编辑目标随之失效，弹窗此时已关） */}
      <EditDeviceModal row={editing} open={editing !== null}
        onClose={() => setEditing(null)} onSaved={async () => { await reload(); }} />

      {/* D169 占用详情抽屉（蓝图 :1391）：实时「当前步骤」需要不存在的 REST 回放——
          如实写「已完成 N 步 · 末步」，绝不拿末行冒充当前步；run 取数失败明说取不到，
          强制释放照给（逃生门不依赖读数）。 */}
      <DrawerShell open={occDetail !== null} destroyOnHidden
        title={occDetail ? `占用详情 · ${occDetail.row.name}` : "占用详情"}
        data-testid="adb-occ-drawer" onClose={() => setOccDetail(null)}>
        {occDetail && (
          <Space direction="vertical" size={10} style={{ width: "100%" }}>
            {occDetail.loading && <Typography.Text type="secondary" data-testid="adb-occ-loading">占用信息取数中…</Typography.Text>}
            {!occDetail.loading && occDetail.run && !occDetail.runFailed && (
              <>
                <Typography.Paragraph style={{ marginBottom: 0 }} data-testid="adb-occ-scene">
                  占用场景：<Typography.Text strong>{occDetail.run.subject_name}</Typography.Text>（{occDetail.run.subject_type}）
                </Typography.Paragraph>
                <Space size={6} wrap>
                  <Typography.Text className="tp-text-sm" type="secondary" data-testid="adb-occ-run-id">run {occDetail.runId?.slice(0, 8)}</Typography.Text>
                  <Button size="small" type="link" style={{ padding: 0 }} data-testid="adb-occ-report"
                    onClick={() => nav("/reports/" + occDetail!.runId)}>报告</Button>
                </Space>
                <Typography.Text data-testid="adb-occ-elapsed">已执行时长：{elapsedLabel(occDetail.run.started_at, occDetail.openedAt) ?? "未记录开始时间"}（打开时快照，不实时跳动）</Typography.Text>
              </>
            )}
            {!occDetail.loading && occDetail.runFailed && (
              <Alert type="warning" showIcon data-testid="adb-occ-run-missing" message="占用信息没取到（run 可能已清理）"
                description="持有锁的执行记录取不到了（无权限或已清理）。若确认锁泄漏，下方仍可强制释放。" />
            )}
            {!occDetail.loading && occDetail.runId === null && (
              <Typography.Text data-testid="adb-occ-unknown">持有者标识不是可识别的 run 形状，无法查询占用场景。原始持有标识：
                <Typography.Text code>{occDetail.raw ?? "（无）"}</Typography.Text></Typography.Text>
            )}
            {!occDetail.loading && occDetail.steps && (
              <Typography.Paragraph style={{ marginBottom: 0 }} data-testid="adb-occ-steps">已完成 {occDetail.steps.n} 步{occDetail.steps.last ? ` · 末步「${occDetail.steps.last}」` : ""}</Typography.Paragraph>
            )}
            {!occDetail.loading && occDetail.stepsFailed && <Typography.Text type="secondary" data-testid="adb-occ-steps-missing">步骤读数没取到（报告可能还没生成）。</Typography.Text>}
            {!occDetail.loading && (
              <Typography.Text className="tp-text-sm" type="secondary" data-testid="adb-occ-honest">「当前步骤」需要执行中的实时回放接口（目前没有），这里只给报告里已落库的步骤行，不把末步冒充当前步。</Typography.Text>
            )}
            {/* D159 门与卡片按钮同源：只跟 adb:device:manage，隐藏不是禁用 */}
            {canManage && <Button danger data-testid="adb-occ-force-release"
              onClick={() => forceReleaseOne(occDetail.row, () => setOccDetail(null))}>强制释放</Button>}
          </Space>
        )}
      </DrawerShell>

      {/* D415 排错抽屉：与占用详情并列的第二个抽屉（互斥打开由入口决定，代码不强行互斥）。 */}
      {tsRow && (
        <TroubleshootDrawer pid={pid} row={tsRow} onClose={() => setTsRow(null)} />
      )}

      {testRes && <TestResultModal name={testRes.name} out={testRes.out} onClose={() => setTestRes(null)} />}
      {authGuideLive && (
        <AuthGuideModal name={authGuideLive.name} state={authGuideLive.last_state}
          onClose={() => setAuthGuide(null)} />
      )}
      {echo && (
        <ModalShell open title={echo.title} size="md" centered okText="知道了"
          cancelButtonProps={{ style: { display: "none" } }}
          okButtonProps={{ "data-testid": "adb-echo-ok" }}
          onOk={() => setEcho(null)} onCancel={() => setEcho(null)}>
          <Typography.Paragraph className="tp-text-sm" type="secondary">
            以下是后端/adb 的原始输出，未做翻译或改写——排错要看的就是这句原话。
          </Typography.Paragraph>
          <EchoBlock text={echo.text} />
        </ModalShell>
      )}

      {/* 彻底删除：逐字输名（后端同样硬校验）；被 default_device 引用时要显式勾选释放引用 */}
      <ModalShell open={purge !== null} onCancel={() => { setPurge(null); setPurgeName(""); setDetach(false); }}
        size="md" centered title="彻底删除设备？" okText="我已确认，彻底删除" cancelText="取消"
        okButtonProps={{ danger: true, "data-testid": "adb-device-purge-ok",
          disabled: purgeName !== (purge?.name ?? ""), loading: purging }}
        onOk={() => void submitPurge()}>
        <Typography.Paragraph>
          「{purge?.name}」将被物理删除，<Typography.Text strong>无法恢复</Typography.Text>。
        </Typography.Paragraph>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
          若仍有 ADB 用例把它设为默认设备，删除会被拒绝并点名是哪几条；届时勾选「释放引用」
          才会连同解绑一起删除——解绑后那些用例执行时按「任一空闲」挑设备，不会再因这台设备报错；
          但项目里没有任何启用且未回收的设备时，「任一空闲」自己也挑不出——解绑不等于永远有机器。
        </Typography.Paragraph>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
          输入设备名 <Typography.Text code>{purge?.name}</Typography.Text> 以确认。
        </Typography.Paragraph>
        <Input data-testid="adb-device-purge-confirm" value={purgeName} autoFocus
          placeholder={purge?.name} onChange={(e) => setPurgeName(e.target.value)} />
        <div style={{ marginTop: 12 }}>
          <Checkbox data-testid="adb-device-purge-detach" checked={detach} onChange={(e) => setDetach(e.target.checked)}>
            释放引用（连同把该设备设为默认设备的用例一起解绑）
          </Checkbox>
        </div>
      </ModalShell>

      {/* purge 被引用硬拦（409 in_use）：referring_cases 一条都不藏，点名是哪几条用例 */}
      <ModalShell open={purgeBlock !== null} title="删除被拦截：这些 ADB 用例把它设为默认设备"
        okText="知道了" cancelButtonProps={{ style: { display: "none" } }} size="md" centered
        okButtonProps={{ "data-testid": "adb-purge-block-ok" }}
        onOk={() => setPurgeBlock(null)} onCancel={() => setPurgeBlock(null)}>
        <div data-testid="adb-purge-block">
          <Typography.Paragraph>
            「{purgeBlock?.row.name}」被 <Typography.Text strong>
            {purgeBlock?.details.referring_cases.length}</Typography.Text> 条 ADB 用例设为 default_device：
          </Typography.Paragraph>
          <ul style={{ margin: 0, paddingLeft: 20 }}>
            {(purgeBlock?.details.referring_cases ?? []).map((c) => {
              // L-1：这条拦截的价值是「带你去把引用改掉」，只点名不指路等于让人回列表自己搜。
              // 前缀走 shared/subjectRoute.ts（不在这里手抄 /adb/cases/ —— 拼错过一次前缀
              // 就是一次静默 404，那张表就是为了收口这个而存在的）。
              // 无 adb:case:read 时退成纯文本：读得动设备、读不动用例的人，画一条必吃 403 的
              // 链是假门（口径：无权限的入口不渲染，不是置灰）。
              // testid 仍留在 <li> 上：adbDevices.purge.test.tsx:341 数的是「点名了几条」，
              // 换壳不换锚点，textContent 依旧是用例名。
              const href = subjectHref("adb_case", c.id);
              // 读位也从 subjectRoute 那张表要，不在这里手抄 "adb:case:read"：手抄就是
              // 第二位真相，改一位漏一位。表里认不出类型会给 null ⇒ 判不了就当没权限。
              const perm = subjectReadPerm("adb_case");
              return (
                <li key={c.id} data-testid="adb-purge-block-case">
                  {href !== null && perm !== null && can(perms, perm)
                    ? <Typography.Link href={"#" + href}>{c.name}</Typography.Link>
                    : c.name}
                </li>
              );
            })}
          </ul>
          <Typography.Paragraph type="secondary" style={{ marginTop: 12 }}>
            先改那些用例的默认设备，或回到「彻底删除」勾选「释放引用」后重试（删除时自动解绑）。
          </Typography.Paragraph>
        </div>
      </ModalShell>
    </div>
  );
}

export default function AdbDevicesPage() {
  const { project } = useAuth();
  return (
    <div data-testid="page-adb-devices" className="tp-fill-stack">
      <PageHead title="设备管理"
        desc="设备在线状态来自心跳、占用来自实时设备锁；排队数是真实等待数，不估时长。" />
      <ProjectGate>{project ? <DevicesWall /> : null}</ProjectGate>
    </div>
  );
}
