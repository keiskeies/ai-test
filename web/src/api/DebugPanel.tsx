// 调试结果面板（§11.4.4 子集）：结果区形状对齐 MeterSphere——上指标行（状态码/响应时间/
// 大小/运行环境），下响应页签（响应体/响应头/控制台/断言/提取/请求内容）。缺数据整项不画；
// 「调试失败 → 让 Pilot 分析」出口保留（蓝图 :1426，只拼草稿预填，发不发由人决定）。
import { useEffect, useState } from "react";
import { Alert, Button, Card, Select, Tabs, Tag, Tooltip, Typography } from "antd";
import { CheckCircleFilled, CloseCircleFilled } from "../ui/icons";
import { usePilot } from "../agent/store";
import { assertTypeLabel, statusColor } from "./req";
import type { Assertion } from "./req";
import { MAX_DEPTH, MAX_SUGGEST, suggestAssertions } from "./suggestAssertions";
import { askPilotAboutDebug, debugFailedForPilot } from "./debugPilot";
import {
  BODY_FORMATS, detectBodyFormat, formatBodyText, formatBytes, imageSrc, toTable,
  type BodyFormat,
} from "./bodyView";


export interface DebugResult {
  run_id: string;
  ok: boolean;
  passed: boolean;
  status: number | null;
  headers: Record<string, string>;
  body_text: string | null;
  truncated: boolean;
  body_size: number;
  elapsed_ms: number;
  error: string | null;
  assertions: Array<Record<string, unknown>>;
  /**
   * D356：用例提取器取到的变量。三态必须分得开（后端 DebugOut.extracted 就按这三态给）：
   * `undefined`/`null` = 这条用例没配提取器；`{}` = 配了但任一条没取到（成套作废）；
   * 有键 = 取到了。合成一态会让「没配」与「全没取到」在界面上长得一样。
   */
  extracted?: Record<string, string> | null;
  env_name: string | null;
  /** 0127 P0-4：执行核真正发出去的请求快照（渲染后）、快照字节数、脚本控制台日志。 */
  request?: Record<string, unknown> | null;
  request_size?: number;
  console?: string[];
  run_status?: string | null;
  fake_error?: Record<string, unknown> | null;
}

/**
 * 「让 Pilot 分析」钮。单独成组件是历史形状：它曾把 useNavigate 关在这里，好让本文件被
 * AdbDebugPanel / UiDebugPanel / reportDetail 三处当作**只读断言卡**复用时，那三处不传
 * subject、这个组件不渲染，钩子也就不会被调用——AdbDebugPanel.test.tsx 那类没有 Router 的
 * 渲染面不会因为一个顶层 useNavigate 直接炸。2026-12-04 悬浮窗改版后这里不再有任何路由钩子
 * （动作是往 Pilot 的全局 store 里 seedDraft），组件留着只为了那扇「不传 subject 就不画钮」的闸。
 *
 * 原先记在这段注释里的「已知体验缺口」（挂在 D47-g / D49-e 那笔「未保存离开警告」账上）随改版
 * 消失：这里是 `seedDraft`，不改路由、不卸载页面，编辑抽屉里那份只活在 `useState` 的请求草稿
 * 原地留着。说清楚它是**怎么**没的：不是我们补了路由拦截，而是「不再跳走」顺带把丢失面拿掉了；
 * 侧边栏那条同样丢草稿的来路不在这里，那笔账仍挂着，见 1G 计划「第十一轮」第六节。
 */
function AskPilotButton({ subject, result, requestLine }: {
  subject: string; result: DebugResult; requestLine?: string | null;
}) {
  return (
    <Button size="small" type="link" data-testid="debug-ask-pilot"
      style={{ paddingInline: 0 }}
      onClick={() => askPilotAboutDebug(subject, result,
        (text) => usePilot.getState().seedDraft(text), requestLine)}>
      让 Pilot 分析
    </Button>
  );
}

export default function DebugPanel({ result, subject, requestLine, assertionsKnown = true,
  draftAssertions, onApplyAssertions, runLink = true, assertionTypeLabels }: {
  result: DebugResult | null;
  /**
   * 传了才在失败态给「让 Pilot 分析」出口（蓝图 :1426）。判定只在生产端做一次：
   * 给不出人类可读对象名的复用方（ADB/UI 的断言卡）不传，就一个钮都不画，
   * 而不是画一个点了之后草稿写「对象：undefined」的假门。
   */
  subject?: string | null;
  /** 请求行（`GET url`）：接口编辑器草稿有，运行记录抽屉没这个形状就不给。 */
  requestLine?: string | null;
  /**
   * 档案面（运行记录抽屉）专用：场景/UI/ADB 运行的逐条断言按设计只落在步骤明细里，
   * run_record.assertions 恒空（只有接口调试路径的 save_run 写它）。对这种记录，
   * 「零行」是「这块面板没拿到行」，不是「没执行断言」——传 false 时零行分支改口，
   * 不再输出「本次没有执行任何断言」这句它没资格下的结论。默认 true = 调试页现状。
   */
  assertionsKnown?: boolean;
  /**
   * D497「生成断言」的两个可选入口。**不传 onApplyAssertions 就一个钮都不画**：用例覆盖层
   * 与运行记录抽屉没有一张可当场写回的请求断言表，画个点了没处存的钮是假门（与
   * showResponse / showScripts 同一条纪律）。草稿由调用方给——面板不改值，只把
   * 「现有草稿 + 本次该补的」整体交回去，落接口定义还是落用例由外面决定。
   */
  draftAssertions?: Assertion[];
  onApplyAssertions?: (next: Assertion[]) => void;
  /**
   * L-3「查看运行记录」那一枚链接的闸。**默认 true**（调试页与运行记录抽屉都要它）。
   * 唯一传 false 的调用点是 `ui/CaseDebugPanel.tsx:147` 那层壳：它自己在头部已经画了
   * 「查看报告」（`#/reports/<run_id>`），本面板再画一枚「查看运行记录」就是**同一条运行
   * 的两个入口并排**，读者要自己猜哪个才是他要的。简报 §4 也明令「CaseDebugPanel 已有
   * 查看报告，不要重复加」。用 prop 关掉而不是在面板里判「我是不是被嵌着的」——
   * 后者要靠调用栈猜身份，那是不可靠的判据。
   */
  runLink?: boolean;
  /**
   * 断言卡「类型」那一格查哪张中文表。**不传 = 接口域**（查 `api/req.ts` 的
   * `ASSERT_TYPES` 派生表，本面板的家）。UI / ADB 的调用方必须传自己那张
   * （`ui/debugRows.ts` 的 `cmdTableFor(kind)`）：这两域的断言行带的 type 是**命令词表**
   * 的值（`execution/ui_core.py:1047,1063,1074` 与 `adb_core.py:463,474` 发的就是
   * `assert_text` / `assert_element` / `assert_title`），不在 `ASSERT_TYPES` 里，
   * 拿接口表去查会全部查不到而原样出裸码 —— 计划 C-2 的验收句点名的正是
   * 「页面不出现 `assert_text` 裸码」。
   *
   * 传了就只能用这一张：查不到退**裸码**，不再回落接口表。两张表今天没有同名键
   * （实测 ASSERT_TYPES 八个值与两张命令表零交集），但将来一旦撞名，回落就会
   * 安静地贴错名字 —— 与本文件 `subject` 那扇「给不出真对象名就一个钮都不画」同一条纪律：
   * 宁可生码，不可撒谎。
   */
  assertionTypeLabels?: Record<string, string>;
}) {
  const [bodyFormat, setBodyFormat] = useState<BodyFormat>("auto");
  // 换一条结果（换 run_id）把格式选择拨回「自动」，避免上一条手选的图片模式套到文本响应上
  useEffect(() => { setBodyFormat("auto"); }, [result?.run_id]);
  if (!result) {
    // 空态收成一行（旧版是居中大 Empty：在满屏编辑器里占出一块没有信息的白板）。
    // 说的还是同一件事：点「调试」才会发真实请求，结果落在这里。
    return (
      <Card data-testid="debug-panel" size="small" style={{ marginTop: 16 }}
        styles={{ body: { padding: 0 } }}>
        <div className="tp-debug-empty">
          <span className="tp-debug-empty__title">调试结果</span>
          <span className="tp-debug-empty__hint">点右上角「调试」发送真实请求；状态码、耗时与断言结果会显示在这里</span>
        </div>
      </Card>
    );
  }
  const badge = result.ok
    ? <Tag data-testid="debug-status" color={statusColor(result.status)}>{result.status}</Tag>
    : <Tag data-testid="debug-status" color="default">请求失败</Tag>;
  const rows = (result.assertions ?? []) as ({ type: string; path?: string; expected?: unknown; timeout_ms?: number } & Record<string, unknown>)[];
  // 断言徽标按「真跑了几条」说话，不按 passed 布尔直出：passed = ok && all(rows.passed)，
  // 而 all([]) === true——D78 之后用户可以停掉每一条断言（停用行不执行、不产结果行），
  // 于是「一条都没校验」和「全过了」在布尔上长得一模一样。画成绿色就是假门（§13 纪律 1）。
  // 零行时不猜原因：结果行里区分不出「没配断言」与「全停用」，两因一果都归「未校验」。
  // assertionsKnown=false 是第三种因：档案面的记录本来就不带断言行（见 prop 注释），
  // 「拿不到行」不是「没执行断言」，所以另走「明细在步骤里」，不套「未校验」那句。
  const assertTag = !result.ok ? null
    : rows.length === 0
      ? assertionsKnown
        ? (
          <Tooltip title="本次没有执行任何断言：要么没配，要么全部停用（停用的断言不执行、不产结果行）。请求发出去了 ≠ 校验通过。">
            <Tag data-testid="debug-assert-none">未校验</Tag>
          </Tooltip>
        )
        : (
          <Tooltip title="这条运行记录不携带断言结果行：场景/UI/ADB 运行的逐条断言落在各步骤明细里（报告详情右栏可看）。这里既不说「校验了几条」，也不说「没执行任何断言」。">
            <Tag data-testid="debug-assert-unknown">断言明细在步骤里</Tag>
          </Tooltip>
        )
      : result.passed
        ? (
          // 文案保持「断言全过」原样：e2e/api.spec.mjs:76 与 README-1a-demo.md:135 都按这四个字认，
          // 条数进 tooltip，不改既定话术。
          <Tooltip title={`本次真跑了 ${rows.length} 条断言，全部通过。`}>
            <Tag data-testid="debug-assert-pass" color="green">断言全过</Tag>
          </Tooltip>
        )
        : <Tag data-testid="debug-assert-fail" color="orange">有断言失败</Tag>;
  // D497：这次响应能补几条断言。请求没发出去（status=null）时是 0 条——异常正文不是契约。
  const suggestNext = onApplyAssertions
    ? suggestAssertions(result.ok ? result.body_text : null, result.status, draftAssertions ?? [])
    : null;
  const suggestAdded = suggestNext === null ? 0 : suggestNext.length - (draftAssertions?.length ?? 0);
  // L-3：调试完能直接回到「这次运行」。run_id 此前被整个扔掉——调试是一次真执行、
  // 后端 DebugOut.run_id（api_test/schemas.py:768）落了一条 run_record，但界面上没有任何
  // 入口，用户想看请求快照/执行明细只能自己去运行列表翻。落点 #/runs?run=<id> 的落地页
  // 已就绪（pages/runs.tsx:204 读 sp.get("run")，:454-470 是「就在下表/正在找/不在这一页」三态）。
  // **空串不画**：DebugResult.run_id 声明是 string（不是 string | null），运行时仍可能是
  // 空串——画一个点开是 `#/runs?run=` 的死链比不画更坏（同 subject 那扇「给不出真对象名
  // 就一个钮都不画」的闸，:71 注释）。编码是因为它进的是查询串而不是路径段。
  // runLink=false 时整条不画（见 prop 注释：CaseDebugPanel 壳已有「查看报告」）。
  const runHref = runLink && result.run_id && result.run_id.trim()
    ? "#/runs?run=" + encodeURIComponent(result.run_id.trim()) : null;
  const ct = (result.headers ?? {})["content-type"] ?? (result.headers ?? {})["Content-Type"];
  const eff = bodyFormat === "auto" ? detectBodyFormat(result.body_text, ct) : bodyFormat;
  const bodyText = formatBodyText(result.body_text, bodyFormat, ct);
  const table = eff === "table" ? toTable(result.body_text, ct) : null;
  const img = eff === "picture" ? imageSrc(result.body_text) : null;
  const consoleLines = result.console ?? [];
  return (
    <Card data-testid="debug-panel" size="small" style={{ marginTop: 16 }}
      title={
        <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {assertTag}
          {(runHref || onApplyAssertions || (subject && debugFailedForPilot(result))) && (
            <span style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 8 }}>
              {runHref && (
                <Typography.Link data-testid="debug-run-link" href={runHref}>查看运行记录</Typography.Link>
              )}
              {onApplyAssertions && suggestNext && (
                <Tooltip title={suggestAdded > 0
                  ? `按本次响应补 ${suggestAdded} 条：状态码取 ${result.status}，正文取 JSON 里真出现的标量值（下钻 ${MAX_DEPTH} 层、最多 ${MAX_SUGGEST} 条）。已有的条目原样留着。`
                  : result.ok
                    ? "该补的都已存在：状态码与正文里这些值都已经有断言了。"
                    : "请求没发出去：异常正文钉成期望值等于把故障现场写成契约，所以一条都不补。"}>
                  <Button size="small" data-testid="debug-suggest" disabled={suggestAdded <= 0}
                    onClick={() => onApplyAssertions(suggestNext)}>
                    生成断言{suggestAdded > 0 ? "（" + suggestAdded + "）" : ""}
                  </Button>
                </Tooltip>
              )}
              {subject && debugFailedForPilot(result) && (
                <AskPilotButton subject={subject} result={result} requestLine={requestLine} />
              )}
            </span>
          )}
        </span>
      }
    >
      {/* 结果指标行（对齐 MS 响应头的指标带）。诚实口径：MS 缺值打 0，我方缺数据整项不画——
          大小只有后端给了才画对应项，没选环境不画运行环境；MS 的「资源池」我方没有，不画。 */}
      <span style={{ display: "flex", flexWrap: "wrap", gap: 16, marginBottom: 12 }} className="tp-text-sm">
        <span>
          <Typography.Text type="secondary">状态码 </Typography.Text>
          {badge}
        </span>
        <span>
          <Typography.Text type="secondary">响应时间 </Typography.Text>
          <Typography.Text type="secondary">{result.elapsed_ms} ms</Typography.Text>
        </span>
        {typeof result.request_size === "number" && result.request_size >= 0 ? (
          <Typography.Text type="secondary" className="tp-text-sm" data-testid="debug-sizes">
            请求 {formatBytes(result.request_size)} · 响应 {formatBytes(result.body_size)}
          </Typography.Text>
        ) : result.body_text != null ? (
          <span>
            <Typography.Text type="secondary">响应大小 </Typography.Text>
            {formatBytes(result.body_size)}
          </span>
        ) : null}
        {result.env_name && (
          <span>
            <Typography.Text type="secondary">运行环境 </Typography.Text>
            <Tag>{result.env_name}</Tag>
          </span>
        )}
      </span>
      {result.error && <Alert type="error" showIcon message={result.error} style={{ marginBottom: 12 }} />}
      {/* 响应页签（MS 顺序：响应体/响应头/控制台/断言/提取/请求内容）。forceRender 全开：
          断言卡与提取回显是排障现场，切走再切回必须原样在（且折叠改页签后不能再靠展开才挂载）。 */}
      <Tabs size="small" items={[
        { key: "body", forceRender: true, label: result.truncated ? "响应体（已截断）" : "响应体", children: (
          <>
            <Select size="small" data-testid="debug-body-format" style={{ width: 110,
              marginBottom: 6 }} value={bodyFormat} onChange={setBodyFormat}
              options={BODY_FORMATS} />
            {eff === "picture" && img ? (
              <img data-testid="debug-body-img" src={img} alt="响应图片"
                style={{ maxWidth: "100%", maxHeight: 320, display: "block" }} />
            ) : eff === "picture" ? (
              <Typography.Text type="secondary" data-testid="debug-body-img-note"
                className="tp-text-sm">
                响应不是可预览的图片（需要 data:image/... 或图片 URL），已按文本显示。
              </Typography.Text>
            ) : null}
            {eff === "table" && table ? (
              <div style={{ maxHeight: 320, overflow: "auto" }}>
                <table data-testid="debug-body-table" className="tp-text-sm"
                  style={{ borderCollapse: "collapse", width: "100%" }}>
                  <thead>
                    <tr>{table.columns.map((c) => (
                      <th key={c} style={{ border: "1px solid var(--tp-border)",
                        padding: "2px 6px", textAlign: "left" }}>{c}</th>
                    ))}</tr>
                  </thead>
                  <tbody>
                    {table.rows.map((r, i) => (
                      <tr key={i}>{r.map((cell, j) => (
                        <td key={j} style={{ border: "1px solid var(--tp-border)",
                          padding: "2px 6px", wordBreak: "break-all" }}>{cell}</td>
                      ))}</tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <>
                {eff === "table" && !table && (
                  <Typography.Text type="secondary" data-testid="debug-body-table-note"
                    className="tp-text-sm" style={{ display: "block" }}>
                    正文不是 JSON 数组/对象，表格视图不适用，已按文本显示。
                  </Typography.Text>
                )}
                <pre data-testid="debug-body" className="tp-mono"
                  style={{ maxHeight: 320, overflow: "auto", margin: 0 }}>
                  {bodyText || "（无响应体）"}
                </pre>
              </>
            )}
          </>
        ) },
        { key: "headers", forceRender: true, label: "响应头", children: (
          <pre className="tp-mono" style={{ maxHeight: 200, overflow: "auto", margin: 0 }}>
            {Object.entries(result.headers ?? {}).map(([k, v]) => k + ": " + v).join("\n") || "（无）"}
          </pre>
        ) },
        { key: "console", forceRender: true, label: "控制台" + (consoleLines.length ? "（" + consoleLines.length + "）" : ""), children: (
          <pre data-testid="debug-console" className="tp-mono"
            style={{ maxHeight: 160, overflow: "auto", margin: 0 }}>
            {consoleLines.join("\n") || "（无脚本输出）"}
          </pre>
        ) },
        { key: "assert", forceRender: true, label: "断言", children: (
          rows.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 12 }}>
              {rows.map((a, i) => (
                <Card data-testid="assertion-card" key={i} size="small"
                  style={{ background: a.passed ? "var(--tp-tag-green-bg)" : "var(--tp-tag-red-bg)" }}>
                  <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
                    {a.passed
                      ? <CheckCircleFilled style={{ color: "var(--tp-func-success)" }} />
                      : <CloseCircleFilled style={{ color: "var(--tp-func-error)" }} />}
                    {/* 断言类型出中文（C-2）。这张卡是全仓复用的（接口编辑器 / 用例覆盖层 /
                        运行记录抽屉 / 报告详情 + UI·ADB 的 R108 行），以前直出 `json_path_equals`
                        这类原码。查哪张表由 assertionTypeLabels 说（见该 prop 注释）：接口域不传
                        → 查 api/req.ts 的 ASSERT_TYPES 派生表；UI/ADB 传自己那张命令表。
                        查不到一律原样出原码 + 原码留在 Tooltip —— vocabMeta 那条
                        「宁可生码，不可撒谎」，报障时原码要能抄得走。 */}
                    <Tooltip title={a.type}>
                      <Typography.Text strong>
                        {assertionTypeLabels
                          ? assertionTypeLabels[a.type] ?? a.type
                          : assertTypeLabel(a.type)}
                      </Typography.Text>
                    </Tooltip>
                    {a.path && <Typography.Text code>{a.path}</Typography.Text>}
                    <Typography.Text type="secondary">期望 {JSON.stringify(a.expected ?? null)}</Typography.Text>
                    {"actual" in a && (
                      <Typography.Text type={a.passed ? "secondary" : "danger"}>
                        实际 {JSON.stringify(a.actual ?? null)}
                      </Typography.Text>
                    )}
                    {typeof a.error === "string" && a.error && (
                      <Typography.Text type="danger">{a.error}</Typography.Text>
                    )}
                  </div>
                </Card>
              ))}
            </div>
          )
        ) },
        { key: "extract", forceRender: true, label: "提取", children: (
          /* D356 提取变量回显：「提取到了什么」必须当场看得见（台账 §165.2 的口径：回显是
             底线证据，看不见等于没执行）。三态分着说，合成一态就是把「没配」演成「全没取到」：
             null/undefined = 这条用例没配提取器（整块不画）；{} = 配了但任一条没取到 ⇒ 成套作废，
             具体差在哪一句在「断言」页签的断言卡里（提取失败行就落在那张表里）。 */
          result.extracted != null && (
            Object.keys(result.extracted).length === 0
              ? (
                <Alert type="warning" showIcon data-testid="debug-extract-empty" style={{ marginBottom: 12 }}
                  message="本次一条变量都没写回：提取器任一条取不到就成套作废（成功的几条也不写）"
                  description="原因见「断言」页签里标红的提取行。变量表保持本次执行前的值，下一步读到的还是旧值。" />
              )
              : (
                <div data-testid="debug-extract-vars" style={{ marginBottom: 12 }}>
                  <Typography.Text type="secondary" className="tp-text-sm">提取到的变量</Typography.Text>
                  {Object.entries(result.extracted).map(([k, v]) => (
                    <div className="tp-text-sm" key={k}>
                      <Typography.Text code>{"${" + k + "}"}</Typography.Text> = {String(v)}
                    </div>
                  ))}
                </div>
              )
          )
        ) },
        { key: "request", forceRender: true, label: "请求内容", children: (
          <pre data-testid="debug-request" className="tp-mono"
            style={{ maxHeight: 240, overflow: "auto", margin: 0 }}>
            {result.request ? JSON.stringify(result.request, null, 2) : "（未记录请求快照）"}
          </pre>
        ) },
      ]} />
    </Card>
  );
}
