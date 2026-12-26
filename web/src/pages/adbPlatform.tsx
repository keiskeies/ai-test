// ADB 执行机环境自检（D401，docs/2026-12-06-adb-device-access-plan.md §7 / §11 批次 A）。
//
// 这一页回答的是一个别处回答不了的问题：**执行机**上那台 adb 到底是什么状况。
// 设备列表页告诉你「这台手机连不上」，但连不上的原因如果是「执行机上根本没有 adb」
// 或「你的 TP_ADB_PATH 指错了、平台吃的是 PATH 里那份旧的」，设备页怎么点都看不出来。
//
// 三条画法上的硬规定（都对应后端口径，改之前先读 schemas.py 的 AdbPlatformStatusOut）：
// ① **三态不塌缩**：pt_gte_30 / host_caps 可能是 null=「版本读不出，所以不知道」。
//    把未知画成「不支持」，操作员会去换一台本来就没问题的手机（§13 纪律 1）。
// ② **原文照抄**：version.raw 与 mdns 的 text/error 用 <pre> 直出，不翻译不精简——
//    这页存在的目的就是让人看到 adb 自己说了什么。
// ③ **「没探」不是「探过且没事」**：probed=false（probe=false 或 adb 缺位）时能力区整体
//    画成未探测，绝不画一排「不支持」；探测开关也如实说明「关掉不起子进程」。
//
// 版式：本页没有列表，用的是 Descriptions 双列 —— 因此不受「可见列 ≤8 / 横向溢出 0」
// 那条表格尺子管，但长路径同样会撑破容器，所有值域一律 word-break（本机实测把浏览器
// 拉到 1024 宽确认无横向滚动条）。
//
// D416 起「发现设备列表」（GET /adb-devices/discover + POST /adb-devices/import）就在本页
// 下方（pages/adbDiscover.tsx）：自检回答「adb 本身怎么样」，发现清单回答「它看得见谁、
// 谁还没登记」。两屏共用一扇门（adb:device:read），入库另看 adb:device:create。
import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Descriptions, Space, Switch, Tag, Typography } from "antd";
import { ReloadOutlined } from "../ui/icons";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import StateView from "../ui/StateView";
import DiscoverPanel from "./adbDiscover";
import { adbApi, type AdbPlatformHint, type AdbPlatformStatus } from "../api/adb";
import { ApiErr } from "../api/client";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";

const { Text } = Typography;

// D1162：页头说明句只写一份——PageHead 的 desc（顶栏页签的悬停说明）与可见的说明行共用，
// 免得上屏的那句和登记的那句各漂各的。
const HEAD_DESC = (
  <>报的是<b>执行机</b>上 adb 的事实：可执行文件来自哪条配置、连的是哪台 adb server、
    版本与各能力位是否可用、mDNS 是否可达、凭据文件是否存在（只报存在性，永不读内容）。</>
);

// ── 纯逻辑（adbPlatform.test.tsx 直接测这些，不靠浏览器）─────────────────────

/** 三态读数 → 人话。null 必须说「未知」：把没读到画成不支持＝对着一台没探过的设备说瞎话。 */
export function triStateText(v: boolean | null | undefined): string {
  if (v === null || v === undefined) return "未知（没读到）";
  return v ? "支持" : "不支持";
}

/** 三态读数 → Tag 颜色（未知用中性灰，与「不支持」的橙区分开：一个是信息缺失，一个是结论）。 */
export function triStateColor(v: boolean | null | undefined): string {
  if (v === null || v === undefined) return "default";
  return v ? "success" : "warning";
}

/**
 * 后端 hint.level 词表（info/warn/error，与 schemas.py 的 Literal 逐字一致）→ antd Alert 的
 * type。必须显式映射：antd 的警告拼作 `warning`，把 `warn` 原样塞进去 antd 只会回退默认样式
 * ——错误级别的提示看起来和普通提示一样，正是这页最不该发生的事。
 */
export function hintAlertType(level: AdbPlatformHint["level"]): "info" | "warning" | "error" {
  return level === "warn" ? "warning" : level;
}

/** 主机能力位的人话名。表外新增的键按原键名显示——能力位由后端定义，前端不许静默丢列。 */
export const CAP_LABEL: Record<string, string> = {
  pair_cli: "adb pair 命令（PT 30+）",
  mdns: "mDNS 自动发现（本机可达性实测）",
  adb_wifi2_auto_reconnect: "adb Wi-Fi 2.0 自动重连（PT 37+）",
};

/**
 * 顶栏结论标：ok / probed 两个布尔 → 一句话。
 * 三种情况必须分开（这是本页最容易说谎的一格）：
 *  - probed=false：这次没起子进程，**没有资格**说「通过」——画「仅配置面」。
 *  - probed=true 且 ok：自检通过。
 *  - probed=true 且 !ok：自检发现问题（具体看下面的提示清单，这里不复述原因）。
 */
export function overallTag(s: AdbPlatformStatus): { color: string; label: string } {
  if (!s.probed) return { color: "default", label: "仅配置面（未探测）" };
  return s.ok ? { color: "success", label: "自检通过" } : { color: "error", label: "自检发现问题" };
}

/**
 * 版本行的读数：读不出的那一半说「读不出」，不许留空——留空会被读成「没有这一行」，
 * 而「读不出」还包含「有这一行但我们的解析规则没覆盖到」，排查方向完全不同。
 */
export function versionText(s: AdbPlatformStatus): string {
  const c = s.version.client ?? "读不出";
  const p = s.version.platform_tools ?? "读不出";
  return `client ${c} · platform-tools ${p}`;
}

// ── 组件 ────────────────────────────────────────────────────────────────

function Panel({ projectId }: { projectId: string }) {
  const [data, setData] = useState<AdbPlatformStatus | null>(null);
  const [probe, setProbe] = useState(true);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");
  const [rawOpen, setRawOpen] = useState(false);

  const load = useCallback(async (useProbe: boolean) => {
    setLoading(true);
    setErr("");
    try {
      setData(await adbApi.platformStatus(projectId, useProbe));
    } catch (e) {
      // 自检页是排错入口，错误原话必须留在页面上（toast 一闪而过等于没排）
      setErr(e instanceof ApiErr ? `${e.status} ${e.code}：${e.message}` : "自检请求失败");
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => { void load(probe); }, [load, probe]);

  const tag = data ? overallTag(data) : null;
  return (
    <div data-testid="page-adb-platform">
      {/* D1162：对齐 MS 设置页表头（#/setting/plugin 实测 .table-title 高 40、18px/700、
          下接工具条；同款落地见 D1114 settings/PlatformOpsTab.tsx）。此前本页没有可见标题——
          PageHead 只把 title/desc 登记给顶栏页签，正文第一行直接是右对齐的「探测 / 重新自检」，
          说明句（只报存在性，永不读内容）也不再上屏。现在标题独占一行、说明句在标题下、
          探测开关与重新自检另起一行：testid 与文案一字未动，PageHead 仍登记 title/desc。 */}
      <PageHead
        title="ADB 环境自检"
        desc={HEAD_DESC}
      />
      <div data-testid="adb-platform-head" style={{ marginBottom: 8 }}>
        <div style={{ display: "flex", alignItems: "center", height: 40 }}>
          <Typography.Title level={5} data-testid="adb-platform-head-title"
            style={{ margin: 0, fontSize: 18, fontWeight: 700, lineHeight: "20.7px" }}>
            ADB 环境自检
          </Typography.Title>
        </div>
        <Typography.Text type="secondary" className="tp-text-sm" data-testid="adb-platform-head-desc">
          {HEAD_DESC}
        </Typography.Text>
        <div data-testid="adb-platform-head-toolbar" style={{ display: "flex", alignItems: "center",
          justifyContent: "flex-end", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
          <Space>
            <Switch data-testid="adb-probe-switch" checked={probe} checkedChildren="探测"
              unCheckedChildren="只看配置" onChange={setProbe} />
            <Button type="primary" icon={<ReloadOutlined />} loading={loading}
              data-testid="adb-platform-reload" onClick={() => void load(probe)}>
              重新自检
            </Button>
          </Space>
        </div>
      </div>

      {err && (
        <StateView kind="error" title="自检失败" desc={err} testId="adb-platform-error"
          action={<Button onClick={() => void load(probe)}>重试</Button>} />
      )}

      {/* D427：空态挂页头同一枚「重新自检」的同一个 load(probe) 处理器（裁定 A）——
          此前「还没有自检结果」只能让人自己抬头找钮。 */}
      {!err && !data && !loading && <StateView kind="empty" title="还没有自检结果"
        action={<Button type="primary" icon={<ReloadOutlined />} loading={loading}
          onClick={() => void load(probe)}>重新自检</Button>} testId="adb-platform-empty" />}

      {data && (
        <>
          <div style={{ marginBottom: 12 }} data-testid="adb-platform-overall">
            <Tag color={tag!.color}>{tag!.label}</Tag>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {data.probed ? "能力位来自本次实测" : "关掉探测时不起 adb 子进程，能力位一律未知"}
            </Text>
          </div>

          {data.hints.map((h: AdbPlatformHint) => (
            <Alert key={h.code} type={hintAlertType(h.level)} showIcon style={{ marginBottom: 8 }}
              data-testid={"adb-hint-" + h.code} message={h.text} />
          ))}

          <Descriptions size="small" column={1} bordered style={{ marginBottom: 12 }}
            data-testid="adb-platform-config"
            items={[
              { key: "path", label: "adb 可执行",
                children: data.adb_path
                  ? <span style={{ wordBreak: "break-all" }}>{data.adb_path}</span>
                  : <Text type="danger">未找到</Text> },
              { key: "src", label: "路径来源", children: data.adb_path_source || "—" },
              { key: "ep", label: "adb server 端点",
                children: (
                  <span style={{ wordBreak: "break-all" }}>
                    {data.server_endpoint}
                    <Tag style={{ marginLeft: 8 }} color={data.server_endpoint_configured ? "blue" : "default"}>
                      {data.server_endpoint_configured ? "平台下发 -H/-P" : "adb 默认链"}
                    </Tag>
                  </span>) },
              { key: "ver", label: "版本", children: versionText(data) },
              { key: "p30", label: "adb pair 闸门（PT ≥ 30）",
                children: <Tag color={triStateColor(data.pt_gte_30)}>{triStateText(data.pt_gte_30)}</Tag> },
              { key: "p37", label: "adb Wi-Fi 2.0（PT ≥ 37）",
                children: <Tag color={triStateColor(data.pt_gte_37)}>{triStateText(data.pt_gte_37)}</Tag> },
              ...Object.entries(data.host_caps).map(([k, v]) => ({
                key: "cap-" + k,
                label: CAP_LABEL[k] ?? k,
                children: <Tag color={triStateColor(v)}>{triStateText(v)}</Tag>,
              })),
              { key: "mdns", label: "mDNS 探活",
                children: data.mdns_check
                  ? <Tag color={data.mdns_check.ok ? "success" : "warning"}>
                      {data.mdns_check.ok ? "可用" : "不可用"}{data.mdns_check.timed_out ? "（超时）" : ""}
                    </Tag>
                  : triStateText(null) },
              { key: "mdnssvc", label: "mDNS 已发现实例",
                children: data.mdns_check?.ok ? `${data.mdns_services_count} 个` : "未探测（mDNS 不可用时不计数）" },
              { key: "adbkey", label: "adbkey 私钥存在",
                children: <Tag color={data.credentials.adbkey ? "success" : "warning"}>
                  {data.credentials.adbkey ? "是" : "否"}</Tag> },
              { key: "known", label: "adb_known_hosts 存在",
                children: <Tag color={data.credentials.known_hosts ? "success" : "warning"}>
                  {data.credentials.known_hosts ? "是" : "否"}</Tag> },
              { key: "dir", label: "凭据目录",
                children: <span style={{ wordBreak: "break-all" }}>{data.credentials.dir || "—"}</span> },
            ]} />

          <div data-testid="adb-platform-raw">
            <Button size="small" type="link" style={{ padding: 0 }}
              data-testid="adb-platform-raw-toggle" onClick={() => setRawOpen((v) => !v)}>
              {rawOpen ? "收起 adb 原文" : "展开 adb 原文（版本 / mDNS 输出）"}
            </Button>
            {rawOpen && (
              <pre data-testid="adb-platform-raw-text" style={{ whiteSpace: "pre-wrap", wordBreak: "break-all",
                background: "var(--tp-bg-2, rgba(0,0,0,0.03))", padding: 8, marginTop: 8, maxHeight: 320,
                overflow: "auto" }}>
                {`$ adb version\n${data.version.raw}`}
                {data.mdns_check ? `\n\n$ adb mdns check\n${data.mdns_check.text}${data.mdns_check.error}` : ""}
                {data.mdns_services ? `\n\n$ adb mdns services\n${data.mdns_services.text}${data.mdns_services.error}` : ""}
              </pre>
            )}
          </div>
        </>
      )}
    </div>
  );
}

export default function AdbPlatformPage() {
  const { project, user } = useAuth();
  return (
    <ProjectGate>
      {project && (can(patternsForProject(project, user?.is_system_admin), "adb:device:read") ? (
        <>
          <Panel projectId={project.id} />
          <DiscoverPanel projectId={project.id}
            canCreate={can(patternsForProject(project, user?.is_system_admin), "adb:device:create")} />
        </>
      ) : (
        <StateView kind="locked" title="没有自检入口" testId="adb-platform-locked"
          desc="需要本项目的 adb:device:read 权限——执行机路径、版本与凭据存在性属于运维信息，不对无设备读权限的人展示。" />
      ))}
    </ProjectGate>
  );
}
