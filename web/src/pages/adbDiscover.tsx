// 执行机「发现设备清单」（D416，docs/2026-12-06-adb-device-access-plan.md §7/§8 最后一块前端面）。
//
// 挂在自检页（/adb/platform）下方：自检回答「这台执行机的 adb 本身怎么样」，
// 这一屏回答「它现在看得见哪些设备、哪些还没登记」。D403 把 GET /adb-devices/discover
// 与 POST /adb-devices/import 都落好了，但 importDevices 一直没有消费端＝孤儿能力，
// 这一屏就是它的派发端（第十三道「能力被派发」自证）。
//
// 四条画法上的硬规定（都对住 discover_services.py / schemas.py 的口径）：
// ① **两路健康各说各的话**：enumeration 与 mDNS 任一路不通时，空清单只能画成
//    「这条路没探通」，绝不能画成「这台机器上没有设备」——把「没探」画成「没有」
//    是计划 §13 纪律 1 反复点名要消灭的假阴性（§2.9：容器 NAT / 云 VPC 下 mDNS 等于不存在）。
// ② **三态不塌缩**：mdns_ok 是 null=未知（超时/读不出），与 false=不可用分开画。
// ③ **认领 ≠ 可入库**：registered_device_id（强断言「已登记」）与 likely_same_host_*
//    （弱断言「多半是那台端口漂移前的旧地址」，同主机≠同设备）是两句话，不许合并；
//    已登记的行给「打开」，不给再建一遍的「入库」。
// ④ **一键入库逐项回执**：批量端点不整批抛（3 台成 2 台是真结果），created/failed 与
//    每一项的 error_code/原话都留在页面上，不闪 toast（adbDevices.tsx 同款理由）。
//
// 不自动探测：discover 一次 = 至少两把 adb 子进程（枚举 + mDNS 各最多 8s），这页是
// 排错入口不是仪表盘，进页就烧 8 秒不划算——点「发现设备」才发。mDNS 开关给组播
// 不可达的部署省一次必失败的子进程（include_mdns=false）。
//
// 版式：AdminTable + RowActions（批量入口在行首竖排 ⋮ 菜单）；可见列 8 列（含勾选与操作）。
// 列宽全给数字，合计 = tableMinWidth 的 990（照 /settings/mcp 的「定宽 + tableMinWidth
// 保底」口径）。全自适应在这里会塌：1280 视口下内容区只有 1022，「地址」被挤到 53px、
// 一串 host:port 逐字竖排（真浏览器实测）。备注与长 serial 用单行 ellipsis + tooltip
// 收住，不靠 word-break 把一行撑成六行；全文仍在 DOM 里，悬停取得回（adbDiscover.test.tsx
// 有一条腿钉「截断只发生在视觉上」）。
// 修前先修尺子：首版正对照往格子里插 2000px 却 caught:false —— 那枚 div 自身不溢出，
// 溢出在 td 与滚动容器上（.tmp/d416-probe-signal.mjs 实测 tableOverflow 0→1446），
// 所以「零溢出」在对照能打红之前只是对尺子的假设。
import { useCallback, useState } from "react";
import { Alert, Button, Space, Switch, Tag, Typography } from "antd";
import { useNavigate } from "react-router-dom";
import AdminTable from "../ui/AdminTable";
import { SELECT_COL_WIDTH } from "../ui/useRowSelect";
import SelectScopeTitle from "../ui/SelectScopeTitle";
import type { BatchMenuSpec } from "../ui/batchMenu";
import RowActions from "../ui/RowActions";
import StateView, { LoadingBlock } from "../ui/StateView";
import { SearchOutlined } from "../ui/icons";
import { adbApi, type AdbDiscoveredItem, type AdbDiscoverOut, type AdbImportItem, type AdbImportOut } from "../api/adb";
import { ApiErr } from "../api/client";
import { AUTH_TAG_COLOR, authLabel, authStateOf } from "../adb/authState";

const { Text } = Typography;

/** 后端 AdbDeviceImportIn.items 的 max_length=20：整批 422，前端先把门讲清楚再禁按钮。 */
export const IMPORT_MAX = 20;

// ── 纯逻辑（adbDiscover.test.tsx 直接测这些）────────────────────────────────

/** mDNS 路的读数人话：「没探」是独立第四态，绝不与「不可用」共用一句（§13 纪律 1）。 */
export function mdnsHealthText(o: { mdns_probed: boolean; mdns_ok: boolean | null }): string {
  if (!o.mdns_probed) return "mDNS 没探（本次已关掉）";
  if (o.mdns_ok === true) return "mDNS 可用";
  if (o.mdns_ok === false) return "mDNS 不可用";
  return "mDNS 未知（探测超时或读不出）";
}

/** 枚举路的读数人话（两态：子进程要么成了要么没成，没有「没探」这一说——不发请求就没有这份数据）。 */
export function enumHealthText(o: { enumeration_ok: boolean; enumeration_error: string | null }): string {
  return o.enumeration_ok ? "枚举路正常" : "枚举路失败";
}

/** 发现来源三档的人话名；表外新值原样透出——来源词表由后端定义，前端不许静默丢档。 */
export function sourceText(source: string): string {
  const map: Record<string, string> = { enumerated: "枚举", mdns: "mDNS", both: "两路都见" };
  return map[source] ?? source;
}

/**
 * 认领话术。registered（唯一判据命中，强断言）与 likely_same_host（同主机名，弱断言，
 * 同主机≠同设备）必须画成两句话；弱断言句里刻意不出现「已登记」三个字，不然两格在扫读时
 * 塌成一格。没命中任何认领时返回 null，表格自己落「未登记」。
 */
export function claimText(it: AdbDiscoveredItem): string | null {
  if (it.registered_device_id) {
    return it.registered_recycled ? "已登记（在回收站里，恢复比新建更该被推荐）" : "已登记";
  }
  if (it.likely_same_host_device_id) {
    return `可能不是新设备：库里「${it.likely_same_host_serial ?? it.likely_same_host_device_id}」与它同主机，多半是那台端口漂移前的旧地址`;
  }
  return null;
}

/** 这一行现在该不该可勾去入库：不可连（未授权/离线，note 里有话）与已登记的都不该勾。 */
export function importable(it: AdbDiscoveredItem): boolean {
  return it.connectable && !it.registered_device_id;
}

/** 行主键：认领命中时是库里的设备 id（「打开」跳的就是它），否则是 serial。 */
function rowKeyOf(it: AdbDiscoveredItem): string {
  return it.registered_device_id ?? it.serial;
}

// ── 组件 ────────────────────────────────────────────────────────────────

export default function DiscoverPanel({ projectId, canCreate }: { projectId: string; canCreate: boolean }) {
  const nav = useNavigate();
  const [includeMdns, setIncludeMdns] = useState(true);
  const [data, setData] = useState<AdbDiscoverOut | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<AdbImportOut | null>(null);

  const load = useCallback(async (withMdns: boolean) => {
    setLoading(true);
    setErr("");
    setSelected([]);
    try {
      setData(await adbApi.discover(projectId, withMdns));
    } catch (e) {
      setErr(e instanceof ApiErr ? `${e.status} ${e.code}：${e.message}` : "发现请求失败");
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  const items = data?.items ?? [];
  const selectedRows = items.filter((it) => selected.includes(rowKeyOf(it)));
  const overMax = selected.length > IMPORT_MAX;

  const runImport = useCallback(async (rows: AdbDiscoveredItem[]) => {
    if (rows.length === 0 || rows.length > IMPORT_MAX) return;
    setImporting(true);
    try {
      // 名字与通路直接吃后端的建议值（suggested_*）：改名与改通路是登记之后的事，
      // 一键入库只做「看见 → 建档」这一步。transport 词表若被后端收紧，逐项 error_code 会如实回执。
      const payload: AdbImportItem[] = rows.map((it) => ({
        serial: it.serial,
        name: it.suggested_name || null,
        transport: it.suggested_transport as AdbImportItem["transport"],
      }));
      const out = await adbApi.importDevices(projectId, payload);
      setResult(out);
      setSelected([]);
      // 入库后必须重新发现：不复查的话「已登记」标记停在旧世界，人会对着刚建好的行再入一次。
      await load(includeMdns);
    } catch (e) {
      setErr(e instanceof ApiErr ? `${e.status} ${e.code}：${e.message}` : "入库请求失败");
    } finally {
      setImporting(false);
    }
  }, [projectId, includeMdns, load]);

  const health = (
    <Space direction="vertical" size={2} style={{ width: "100%" }} data-testid="adb-discover-health">
      <Space size={8} wrap>
        <Text strong>{enumHealthText(data ?? { enumeration_ok: false, enumeration_error: null })}</Text>
        {data?.enumeration_error && <Text type="danger" style={{ wordBreak: "break-all" }}>{data.enumeration_error}</Text>}
        <Text strong>{mdnsHealthText(data ?? { mdns_probed: false, mdns_ok: null })}</Text>
        {data?.mdns_error && <Text type="warning" style={{ wordBreak: "break-all" }}>{data.mdns_error}</Text>}
      </Space>
      <Text type="secondary" style={{ fontSize: 12, wordBreak: "break-all" }}>
        发现结果归属于执行机 {data?.adb_path ?? "未知"}；两路的健康度与「发现到 0 台」是两件事——路不通时看不到设备≠没有设备。
      </Text>
    </Space>
  );

  // 空态三档：判据只有「两条路是否都可信」。可信才配说「没有发现到设备」。
  // D427：四档全部挂 action，共用页头同一枚「发现设备」的同一个处理器（load(includeMdns)）——
  // 空态自己就是入口，不是拿一句话指着页头让人自己找（裁定 A）。desc 里的指路句自此是
  // 附注而非唯一指引（裁定 A′），口径句一字未动。
  const rediscover = (
    <Button type="primary" icon={<SearchOutlined />} loading={loading}
      onClick={() => void load(includeMdns)}>发现设备</Button>
  );
  const emptyView = () => {
    if (!data) return <StateView kind="empty" title="还没有发现结果" desc="点「发现设备」才起 adb 子进程，进页不自动探测。" action={rediscover} testId="adb-discover-empty" />;
    if (!data.enumeration_ok) {
      return <StateView kind="filtered" title="这条路没探通，不能断定没有设备"
        desc={data.enumeration_error || "枚举子进程失败了，先看上面的错误原话，或直接回上方「重新自检」。"}
        action={rediscover} testId="adb-discover-empty" />;
    }
    if (data.mdns_ok !== true) {
      return <StateView kind="filtered" title="枚举路没枚举到设备；mDNS 那条路没探通，无线的设备看不见"
        desc={data.mdns_error || (data.mdns_probed ? "mDNS 探活不可用或超时。" : "本次关掉了 mDNS。")}
        action={rediscover} testId="adb-discover-empty" />;
    }
    return <StateView kind="empty" title="这台执行机没有发现到设备"
      desc="两路都健康：枚举与 mDNS 都没返回任何设备。插上线或开设备端无线调试后再点一次。"
      action={rediscover} testId="adb-discover-empty" />;
  };

  // 批量入口（2026-12-11 业主口径）：不再插一条横条，收进行首竖排 ⋮ 的小弹窗。
  // 超上限时条目置灰（后端 max_length=20 会整批 422，门在前端先讲清楚），
  // 同时在表上方保留一句警示——「为什么点不了」不能只靠一个灰条猜。
  const discoverBatchMenu: BatchMenuSpec | null = !canCreate || selected.length === 0 ? null : {
    count: selected.length,
    scope: "page",
    onClear: () => setSelected([]),
    testId: "adb-discover-batch-bar",
    busy: importing,
    actions: [
      { key: "import", label: "一键入库", testId: "adb-discover-import",
        disabled: overMax, onClick: () => void runImport(selectedRows) },
    ],
  };

  return (
    <div style={{ marginTop: 20 }} data-testid="page-adb-discover">
      <Space style={{ width: "100%", justifyContent: "space-between", marginBottom: 8 }} wrap>
        <div>
          <Text strong style={{ fontSize: 15 }}>发现设备清单</Text>
          <div><Text type="secondary" style={{ fontSize: 12 }}>
            这台执行机现在看得见哪些设备、哪些还没登记入库。纯读：不自动 connect、不写库。
          </Text></div>
        </div>
        <Space>
          <Switch data-testid="adb-discover-mdns-switch" checked={includeMdns}
            checkedChildren="含 mDNS" unCheckedChildren="只枚举" onChange={setIncludeMdns} />
          <Button type="primary" icon={<SearchOutlined />} loading={loading}
            data-testid="adb-discover-run" onClick={() => void load(includeMdns)}>发现设备</Button>
        </Space>
      </Space>

      {err && (
        <StateView kind="error" title="发现失败" desc={err} testId="adb-discover-error"
          action={<Button onClick={() => void load(includeMdns)}>重试</Button>} />
      )}

      {result && (
        <Alert showIcon style={{ marginBottom: 8 }} data-testid="adb-discover-import-result"
          type={result.failed > 0 ? "warning" : "success"}
          message={`入库回执：成功 ${result.created} 台，失败 ${result.failed} 台（逐项各管各的，不整批回滚）`}
          description={(
            <Space direction="vertical" size={2}>
              {result.results.map((r, i) => (
                <div key={r.serial + i} data-testid={"adb-discover-import-row-" + r.serial} style={{ wordBreak: "break-all" }}>
                  <Text type={r.ok ? "success" : "danger"}>{r.serial}</Text>
                  {r.ok
                    ? <Text> 已建档</Text>
                    : <Text type="danger"> {r.error_code ?? "error"}：{r.error_message ?? "后端没给原因"}</Text>}
                </div>
              ))}
            </Space>)} />
      )}

      {loading && !data && <LoadingBlock label="正在让 adb 报它看见的设备…" />}

      {data && (
        <>
          {health}
          {data.hints.map((h) => (
            <Alert key={h.code} type={h.level === "warn" ? "warning" : h.level} showIcon
              style={{ marginBottom: 8 }} data-testid={"adb-discover-hint-" + h.code} message={h.text} />
          ))}
          {canCreate && selected.length > 0 && overMax && (
            <Alert type="warning" showIcon style={{ marginBottom: 8 }} data-testid="adb-discover-overmax"
              message={`一次最多入库 ${IMPORT_MAX} 台，先减到 ${IMPORT_MAX} 台以内。`} />
          )}
          <AdminTable<AdbDiscoveredItem>
            testId="adb-discover-table"
            batchMenu={discoverBatchMenu}
            rowKey={rowKeyOf}
            dataSource={items}
            locale={{ emptyText: emptyView() }}
            tableMinWidth={1001}
            // fixed：auto 布局按 max-content 摊列，写死的 width 只当建议值——有行时实测
            // 「备注」摊到 1173px、行高 258（1280 视口横向溢出 1668px），ellipsis 也跟着失效
            // （它自己就"溢出"）。与 api.tsx 同款口径，空格子时看不出问题，所以要连数据一起量。
            tableLayout="fixed"
            rowSelection={canCreate ? {
              selectedRowKeys: selected,
              // 已登记与不可连的行复选框直接禁用：勾上它们只会得到一次必然 409/422 的往返，
              // 而「为什么不能勾」在认领列与备注列里各有一句话。
              getCheckboxProps: (r: AdbDiscoveredItem) => ({ disabled: !importable(r) }),
              columnWidth: SELECT_COL_WIDTH,
              // 表头：全选框 + 批量 ⋮（单页列表没有跨页范围箭头，scope=false）。
              columnTitle: (
                <SelectScopeTitle testIdPrefix="adb-discover" scope={false}
                  allSelected={false}
                  pageAll={items.length > 0 && items.every((i) => selected.includes(rowKeyOf(i)))}
                  pageSome={items.some((i) => selected.includes(rowKeyOf(i)))}
                  visibleCount={items.length} totalCount={items.length}
                  onToggle={(on) => setSelected(on ? items.filter(importable).map(rowKeyOf) : [])}
                  onPickVisible={() => { /* 单页列表，无范围选择 */ }}
                  onSelectAll={() => { /* 同上 */ }} />
              ),
              onChange: (keys) => setSelected(keys.map(String)),
            } : undefined}
            columns={[
              // 「来源」并进设备列的副行：单列只剩 8 格（含勾选与操作），守住首屏 ≤8 的尺子；
              // 来源是 serial 的属性（这台是从哪条路认到的），不是一等筛选维度。
              { title: "设备（serial）", key: "serial", width: 175, render: (_v, r) => (
                <div>
                  <Text style={{ display: "block" }} ellipsis={{ tooltip: r.serial }}>{r.serial}</Text>
                  <Text type="secondary" style={{ fontSize: 12, display: "block" }}
                    ellipsis={{ tooltip: [sourceText(r.source), r.model, r.hw_serial].filter(Boolean).join(" · ") }}>
                    {[sourceText(r.source), r.model, r.hw_serial].filter(Boolean).join(" · ")}
                  </Text>
                </div>) },
              { title: "授权态", key: "auth", width: 125, render: (_v, r) => (
                <span>
                  {/* 文字出中文（C-2），色已经对（走 AUTH_TAG_COLOR[authStateOf(...)]，不动）。
                      查 adb/authState.ts 的 AUTH_LABELS，**归一交给 authLabel 里的 authStateOf**：
                      后端将来加一档时这里翻成「授权态未知」而不是空白或假中文。下面那行
                      raw_state 是 adb 原词，保持原样——它就是「原码留在界面上」的那一份。 */}
                  <Tag data-testid={"adb-discover-auth-" + rowKeyOf(r)} color={AUTH_TAG_COLOR[authStateOf({ auth_state: r.auth_state })]}>
                    {authLabel(r.auth_state)}
                  </Tag>
                  {r.raw_state && (
                    <Text type="secondary" style={{ fontSize: 12, display: "block" }} ellipsis={{ tooltip: r.raw_state }}>
                      {r.raw_state}
                    </Text>)}
                </span>) },
              // 通路词表直出后端原值（tcpip/wireless_tls/wireless_mdns/usb）：
              // 前端不另抄中文映射——后端加一档时映射表会把它静默画成空白（同 adbDevices 闸门直出的口径）。
              { title: "建议通路", key: "transport", width: 102, render: (_v, r) => (
                <Text style={{ wordBreak: "break-all" }}>{r.suggested_transport}</Text>) },
              { title: "认领", key: "claim", width: 155, render: (_v, r) => {
                const c = claimText(r);
                return c
                  ? (
                    <Text type="warning" ellipsis={{ tooltip: c }}
                      data-testid={"adb-discover-claim-" + rowKeyOf(r)}>
                      {c}
                    </Text>)
                  : <Text type="secondary">未登记</Text>;
              } },
              { title: "地址", key: "addr", width: 135, render: (_v, r) => {
                const addr = r.host ? `${r.host}${r.port ? ":" + r.port : ""}` : (r.source === "mdns" ? "地址随 mDNS 解析" : "—");
                return <Text style={{ display: "block" }} ellipsis={{ tooltip: addr }}>{addr}</Text>;
              } },
              { title: "备注", key: "note", width: 145, render: (_v, r) => (
                r.note
                  ? <Text type="secondary" ellipsis={{ tooltip: r.note }}>{r.note}</Text>
                  : <Text type="secondary">—</Text>) },
              ...(canCreate ? [{ title: "操作", key: "ops", width: 100, render: (_v: unknown, r: AdbDiscoveredItem) => {
                const key = rowKeyOf(r);
                if (r.registered_device_id) {
                  return <RowActions testId={"adb-discover-ops-" + key}
                    primary={{ label: "打开", testId: "adb-discover-open-" + key, onClick: () => nav("/adb/devices") }} />;
                }
                if (r.connectable) {
                  return <RowActions testId={"adb-discover-ops-" + key}
                    primary={{ label: "入库", testId: "adb-discover-import-one-" + key, onClick: () => void runImport([r]) }} />;
                }
                return null;
              } }] : []),
            ]} />
          <Text type="secondary" style={{ fontSize: 12 }}>共 {items.length} 台。入库走与「添加设备」同一套验证与冲突检测。</Text>
        </>
      )}
    </div>
  );
}
