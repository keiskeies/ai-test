// D682 ⑤「上次成功对照」——这一步**上一次通过**时与这次的三栏对照。
//
// 形状：`项` / `上次成功` / `这次` / `差异` 四列。「三栏」指的是两栏正文 + 一栏差异，
// 第四列「项」只是行标签 —— 没有它，两侧正文会读成同一份报文被切成两半。
//
// 为什么是**弹窗**而不是把三栏塞进右侧那张卡：那一列是 `width: 420, flex: "0 0 420px"`
// （reportDetail.tsx:904），真浏览器量过它连一栏 JSON 都要靠 152px 高的编辑器滚动才看完，
// 并排三栏必然横向溢出。宽弹窗的家是 `ModalShell size="lg"`（840；`xl` 960 留给左右分栏的
// 向导/配置中心，`ui/ModalShell.tsx` 的档位注释钉着这条）。
//
// 为什么是一张 antd `Table`：先前这里手搭「标题行 + 两栏 flex」，实测（2026-12-15）表头与正文
// 各算一套宽度 —— 标题在滚动容器外、报文在容器内，容器那条滚动条占 10px，「这次」的标题就比它的
// 正文左移 74px，指到左边那栏上去了。表格的表头与单元格共用同一套 `<colgroup>`，这类漂移不可能再出现；
// 形状照 `settings/AuditDiffModal.tsx`（同仓已有的双栏对照弹窗，`scroll={{ y: 420 }}` 且跑过
// zLayer / scrollX 门 —— 我曾以为 `scroll.y` 的 sticky 表头会被 `zLayer.contract.test.ts` 绊红，
// 那个担心是错的，那张表数的是手写固定层，不含 antd 内建的）。
//
// 为什么取数在**本组件**里、不由报告页预取：对照是"点一次看一次"的补充信息，
// 预取等于每换一次选中步骤就多打一次接口。而且四种状态（可比 / 没有可比记录 / 不产明细 /
// 已过保留期）**各有各的话**，都要能上屏 —— 按"没有基线就藏起入口"办的话，
// 「往前找 10 次这一步从没通过过」这条最有用的信息就永远没人看见。
// 判断全在 `./stepCompare`（纯模块、有单测），本文件只画。
import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Space, Table, Tag, Tooltip, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { HistoryOutlined } from "../ui/icons";
import ModalShell from "../ui/ModalShell";
import EmptyState from "../ui/EmptyState";
import { ApiErr } from "../api/client";
import { reportApi, type CompareSide, type RunStepCompare } from "../api/report";
import { fmtTime } from "../shared/timefmt";
import { STEP_STATUSES, TRIGGERS, vocabMeta } from "../shared/runVocab";
import { tpv } from "../theme";
import {
  NO_CONTENT, OFFLOAD_NOTE, assertRowsWithKeys, assertRowStruck, assertTypeOf, buildCompareRows, elapsedCell,
  jsonCellText, noStepExtra, reasonText, verdictOf, type CompareRow,
} from "./stepCompare";

/** 对照取数的四态。`error` 与 `idle` 必须可分辨：取不到时画「没有可比记录」
 *  就是把三态里最坏的一种画成第二种（口径纪律），而重试钮只在真值得重试时出现。 */
type CompareLoad =
  | { kind: "loading" }
  | { kind: "ok"; data: RunStepCompare }
  | { kind: "error"; text: string; retry: boolean };

/** 后端这几种码之后重试都不会变好：报告不在了 / 这一步本来不产明细 / 明细已过保留期。
 *  认的是错误信封的 `code`，不正则匹配中文 message（同 reportDetail.tsx:93 的 `stepFailureOf` 口径：
 *  只认状态码与 details，中文句子改一个字就让「永远不变好」退化成「再试十次」）。 */
const NO_RETRY_CODES = new Set(["not_found", "gone", "forbidden", "insufficient_permission"]);

/** 触发钮 + 弹窗一体：开合是它自己的事，宿主页面不必为此加一个 useState 与一处渲染分支。
 *  `isCmdRow` 是宿主才知道的事实（命令行不落步骤明细），传进来只用来把 no_step 那句话说准。 */
export default function StepCompareModal({ projectId, runId, stepKey, rowNo, isCmdRow }: {
  projectId: string; runId: string; stepKey: string; rowNo?: number; isCmdRow?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {/* Tooltip 说清"比的是什么"：不点的人也要能判断这块对他有没有用（同页「提缺陷」那颗钮同理由）。 */}
      <Tooltip title="拿这一步上一次通过时的报文、断言与耗时，和这次并排比一遍">
        {/* 外层 span：antd 5.29.3 的 disabled <button> 不吃 mouseEnter，裸 disabled 时 Tooltip
            永远不出来（同 reportDetail.tsx:915 那条注释）。本颗钮现在不会 disabled，
            留着是为了以后给它加门时不重踩同一个坑。 */}
        <span style={{ display: "inline-block" }}>
          <Button size="small" icon={<HistoryOutlined />} data-testid="report-step-compare-open"
            onClick={() => setOpen(true)}>
            上次成功对照
          </Button>
        </span>
      </Tooltip>
      {open && (
        <Body projectId={projectId} runId={runId} stepKey={stepKey} rowNo={rowNo}
          isCmdRow={!!isCmdRow} onClose={() => setOpen(false)} />
      )}
    </>
  );
}

function Body({ projectId, runId, stepKey, rowNo, isCmdRow, onClose }: {
  projectId: string; runId: string; stepKey: string; rowNo?: number; isCmdRow: boolean; onClose: () => void;
}) {
  const [load, setLoad] = useState<CompareLoad>({ kind: "loading" });

  const fetchOnce = useCallback(async () => {
    setLoad({ kind: "loading" });
    try {
      const data = await reportApi.stepCompare(
        { project_id: projectId, run_id: runId, step_key: stepKey, row_no: rowNo });
      setLoad({ kind: "ok", data });
    } catch (e) {
      setLoad({
        kind: "error",
        text: e instanceof ApiErr ? e.message : "对照取不到（网络或服务问题）",
        retry: !(e instanceof ApiErr) || !NO_RETRY_CODES.has(e.code),
      });
    }
  }, [projectId, runId, stepKey, rowNo]);

  // 只在挂载时取一次：外层带 destroyOnHidden，每次打开都是一次新挂载，不会留上一次的数据。
  useEffect(() => { void fetchOnce(); }, [fetchOnce]);

  let body: React.ReactNode;
  if (load.kind === "loading") {
    body = <Typography.Text type="secondary" data-testid="step-compare-loading">对照取数中…</Typography.Text>;
  } else if (load.kind === "error") {
    body = (
      // 「没取到」与「没有可比记录」是两句话（口径纪律）：这里说取不到 + 给重试。
      <EmptyState variant="error" testId="step-compare-error" title="对照没取到" desc={load.text}
        primary={load.retry
          ? <Button size="small" data-testid="step-compare-retry" onClick={() => void fetchOnce()}>重试</Button>
          : undefined} />
    );
  } else {
    body = <CompareBody data={load.data} isCmdRow={isCmdRow} projectId={projectId} />;
  }

  return (
    // centered：antd 默认 top:100，840 宽的对照面在 768 高屏上底部会顶出视口（同 AuditDiffModal 那条实测）。
    <ModalShell open onCancel={onClose} size="lg" centered destroyOnHidden
      title={"上次成功对照 · " + stepKey} data-testid="step-compare-modal"
      footer={<Typography.Text className="tp-text-sm" type="secondary" data-testid="step-compare-foot">
        比的是同一步骤在上一次通过时的记录；完整报文在那一次报告的步骤详情里。
      </Typography.Text>}
    >
      {body}
    </ModalShell>
  );
}

function CompareBody({ data, isCmdRow, projectId }: {
  data: RunStepCompare; isCmdRow: boolean; projectId: string;
}) {
  // 只有「这一步本来不产明细」才需要补那半句；其余状态的原因后端已经说完（见 stepCompare.reasonText）。
  const rows = buildCompareRows(data);
  // 「没什么可比」与「比完了没问题」是两句话：非 ok 时一律不报「没有差异」（口径纪律）。
  const ok = data.compare_status === "ok";
  // 后端在 ok 下恒发「耗时」那一行（`compare_services._fields` 末尾的恒出行），所以 ok 而行集为空
  // 只能是回的内容不完整 —— 归进「没取到」那一族，与空态（查完了、答案是空）是两件事。
  const incomplete = !ok || rows.length === 0;
  const reason = incomplete ? reasonText(data, noStepExtra(isCmdRow)) : null;
  const changedCount = ok ? rows.filter((r) => r.changed === true).length : 0;
  const stuckCount = ok ? rows.filter((r) => r.changed === null).length : 0;

  return (
    <Space direction="vertical" size={12} style={{ width: "100%" }} data-testid="step-compare-body"
      data-status={data.compare_status}>
      {reason && (
        // 标题分两种：非 ok 是「没有可比的记录」，ok 而行集为空是「结果不完整」（基线明明找到了）。
        // 两者共用那句后端原文当描述，前端不另写一份原因（两处各说各话迟早分叉）。
        <Alert type="info" showIcon data-testid="step-compare-reason"
          message={ok ? "对照结果不完整" : "这次没有可比的记录"} description={reason} />
      )}
      {ok && rows.length > 0 && changedCount === 0 && stuckCount === 0 && (
        // 「全绿」也要给下一步：这一步跟上一次一模一样，那问题多半在喂给它的数据或上游那一步。
        <Alert type="success" showIcon data-testid="step-compare-clean"
          message="每一项都比过了，没有差异"
          description="这一步上一次通过时的报文、断言与耗时和这次一致 —— 要查的方向是喂给它的数据和上游那一步。" />
      )}
      {/* 配对区只在 ok 时画。三种"没有可比记录"都不画，各有各的理由：
          · `no_baseline`：逐行画会让每一行都挂上「只有一侧落了这项内容」这句**逐行**原因，
            而真相是全局的（往前压根没有一次通过的同一步）——把全局缺失摊成每行一个局部缺口，
            读起来像数据掉了，这是假话。加上左栏整列空着 + 五排「没法比」，说同一件事说五遍；
            上面那条 Alert 已经带上了扫了几次、各卡在哪道门，那才是这句话的正确粒度。
            「这次」的报文也不必在这里重画一遍：弹窗背后就是这一格的步骤详情。
          · `archived` / `no_step`：这一步压根没有正文，Alert 也已说完（过了保留期 / 不产步骤明细）。
          · `ok` 而行集为空（后端 ok 下恒发「耗时」那一行，见 `compare_services._fields` 末尾的
            恒出行注释）= 回的内容不完整，由上面那条 Alert 兜住，不是一块白板。 */}
      {ok && rows.length > 0 && (
        <CompareTable data={data} rows={rows} projectId={projectId} />
      )}
    </Space>
  );
}

/** 对照表本体：`项 / 上次成功 / 这次 / 差异` 四列，表头与正文同一个 `<table>`。
 *
 *  为什么是一张真表而不是「标题行 + 两栏 flex」：手搭的两套 flex 各自算宽度，表头在滚动容器外、
 *  正文在容器内，容器那条滚动条占掉 10px（`.tp-scroll` 752 / `.tp-scroll-view` clientWidth 742，
 *  2026-12-15 真浏览器实测），于是「这次」的标题落在 x=765 而它的正文落在 x=839 —— 差 74px，
 *  标题指着左边那栏的报文。表格的表头与单元格由同一套 `<colgroup>` 定宽（`scroll.y` 让 rc-table
 *  走 `tableLayout: fixed`），物理上不可能再各算一套。
 *  形状照 `settings/AuditDiffModal.tsx`（同仓已有的双栏对照弹窗，同样 `scroll={{ y: 420 }}`、
 *  同样跑过 zLayer / scrollX 门），不是新发明。 */
function CompareTable({ data, rows, projectId }: {
  data: RunStepCompare; rows: CompareRow[]; projectId: string;
}) {
  const cols: ColumnsType<CompareRow> = [
    {
      title: "项",
      dataIndex: "label",
      width: ITEM_COL_W,
      render: (_: unknown, r: CompareRow) => (
        <Typography.Text strong className="tp-text-sm" data-testid="step-compare-item">
          {r.label}
        </Typography.Text>
      ),
    },
    {
      title: <SideHead side={data.baseline} baselineAt={data.baseline_at} title="上次成功"
        runHref={data.baseline
          ? "#/reports/" + encodeURIComponent(data.baseline.run_id) + "?project_id=" + encodeURIComponent(projectId)
          : undefined} />,
      key: "base",
      render: (_: unknown, r: CompareRow) => (
        <div data-testid={"step-compare-base-" + r.key} style={cellTint(r)}>
          <SideBody side={data.baseline} row={r} missing={r.baseMissing} delta={null} />
        </div>
      ),
    },
    {
      title: <SideHead side={data.current} title="这次" />,
      key: "cur",
      render: (_: unknown, r: CompareRow) => (
        // 差值只出现在「这次」这一格：两栏各带一次差值，人要先分辨哪边是基准才能读，
        // 而基准就是左栏那一个数。
        <div data-testid={"step-compare-cur-" + r.key} style={cellTint(r)}>
          <SideBody side={data.current} row={r} missing={r.curMissing} delta={data.elapsed_delta_ms} />
        </div>
      ),
    },
    {
      title: <Typography.Text strong>差异</Typography.Text>,
      key: "diff",
      width: DIFF_COL_W,
      render: (_: unknown, r: CompareRow) => <Verdict row={r} />,
    },
  ];
  return (
    <div data-testid="step-compare-rows">
      <Table<CompareRow> rowKey="key" size="small" columns={cols} dataSource={rows} pagination={false}
        scroll={{ y: SCROLL_Y }}
        onHeaderRow={() => ({ "data-testid": "step-compare-head" } as React.HTMLAttributes<HTMLTableRowElement>)}
        onRow={(r) => ({ "data-testid": "step-compare-pair", "data-key": r.key,
          "data-changed": String(r.changed) } as React.HTMLAttributes<HTMLTableRowElement>)} />
    </div>
  );
}

/** 有差异的那两格上底色，让「扫一眼就找到变了的那一项」成立（同 AuditDiffModal 的行内底色）。
 *  只给 `changed === true` 上：`null`（没法比）上底色会被读成"这里改过"，而它其实是"这里不知道"。 */
function cellTint(r: CompareRow): React.CSSProperties | undefined {
  return r.changed === true ? { background: tpv.tag.orange.bg } : undefined;
}

/** 「项」列宽。依据：最长项名是「响应体」（3 字 × 14px ≈ 42px）加 small 档左右内边距 16px，
 *  96 留出的余量刚好放下一条两字项名（「操作」「断言」）与「耗时」的折行余量，不再宽 ——
 *  这一列每多 1px 都从两栏报文身上扣（真浏览器量：96 下无折行）。 */
const ITEM_COL_W = 96;

/** 差异列宽。依据：能放下「3 条断言有出入」这句结论（8 字 × 12px ≈ 96px 加 Tag 内边距）
 *  再加一条键名，真浏览器量过 120 会把这句折成两行。 */
const DIFF_COL_W = 150;

/** 正文区高度。依据：`ModalShell` 的 body 上限是 `calc(100dvh - 240px)`（header 56 + footer 64 +
 *  留白 120），768 高的屏上剩约 300px 给整块 body；这里取 420 与 `AuditDiffModal` 同值 ——
 *  它是同仓唯一一张双栏 JSON 对照表量出来的值：低于它一屏里看不到一份完整报文，高于它整块 body
 *  自己也要滚（两层滚动条互相抢，实测比单层难受）。 */
const SCROLL_Y = 420;

/** 列标题：项名 + 那一次执行的时间 / 触发方式 / 这一步的状态（+ 基线那侧的执行入口）。
 *  非 ok 时不画空栏 —— 空白会被读成"上次什么都没发生"。 */
function SideHead({ side, title, baselineAt, runHref }: {
  side: CompareSide | null | undefined; title: string; baselineAt?: number | null; runHref?: string;
}) {
  return (
    <Space direction="vertical" size={2} style={{ width: "100%" }}
      data-testid={"step-compare-head-" + (title === "上次成功" ? "base" : "cur")}>
      <Typography.Text strong>{title}</Typography.Text>
      {!side ? (
        <Typography.Text className="tp-text-sm" type="secondary" data-testid="step-compare-head-empty">
          没有可比的记录
        </Typography.Text>
      ) : (
        <>
          <Space wrap size={4}>
            {side.trigger && (() => {
              const trig = vocabMeta(TRIGGERS, side.trigger);
              return trig ? <Tag color={trig.color}>{trig.label}</Tag> : null;
            })()}
            {(() => {
              const st = vocabMeta(STEP_STATUSES, side.step_status);
              return <Tag color={st.color}>{st.label}</Tag>;
            })()}
            {typeof baselineAt === "number" && baselineAt > 1 && (
              // 「往前找了 N 次才找到」要说出来：命中在第 4 次意味着中间那 3 次这一步都没过，
              // 这条决定人是先修这一步还是先查上游。
              <Typography.Text className="tp-text-xs" type="secondary">往前第 {baselineAt} 次</Typography.Text>
            )}
          </Space>
          <Typography.Text className="tp-text-xs" type="secondary">
            {fmtTime(side.started_at) ?? NO_CONTENT}{side.subject_name ? " · " + side.subject_name : ""}
          </Typography.Text>
          {runHref && (
            /* 基线是**另一次执行**：不给入口的话，人想看那次的全貌只能去报告列表里翻 run id。
               当前这一侧不给入口（见上面调用处）—— 人正站在这份报告里，链接指向自己只会多开一个同样的页。
               新页签（同 ReferencesDrawer 的「打开」）：对照面还得留着看，不能把人从这里带走。 */
            <Typography.Link className="tp-text-xs" target="_blank" rel="noopener noreferrer" href={runHref}
              data-testid="step-compare-side-run">
              打开这次执行
            </Typography.Link>
          )}
        </>
      )}
    </Space>
  );
}

/** 差异列的结论 + 差异点。三态分开画：「没法比」用中性灰 + Tooltip 给原因，
 *  **绝不用绿色** —— 绿色在这里会被读成"这一项没问题"，而它其实是"这一项不知道"。 */
function Verdict({ row }: { row: CompareRow }) {
  const v = verdictOf(row);
  if (v.tone === "unknown") {
    return (
      <Tooltip title={row.note ?? "没有可比对的另一半"}>
        <Typography.Text className="tp-text-xs" type="secondary" data-testid="step-compare-verdict">
          {v.text}
        </Typography.Text>
      </Tooltip>
    );
  }
  return (
    <Space size={4} wrap style={{ justifyContent: "flex-end" }}>
      <Tag color={v.tone === "changed" ? "orange" : "default"} data-testid="step-compare-verdict">{v.text}</Tag>
      {row.diffKeys.slice(0, DIFF_KEYS_SHOWN).map((k) => (
        // 差异点是后端原码（顶层键名 / 断言行对齐键），不做中文映射：后端没约定过它的形状，
        // 映射表一漂就把"改了哪个键"翻译成另一个键（宁可生码，不可撒谎）。
        <Typography.Text key={k} className="tp-text-xs tp-mono" style={{ wordBreak: "break-all" }}>
          {k}
        </Typography.Text>
      ))}
      {row.diffKeys.length > DIFF_KEYS_SHOWN && (
        <Tooltip title={row.diffKeys.join("、")}>
          <Typography.Text className="tp-text-xs" type="secondary" data-testid="step-compare-diff-more">
            还有 {row.diffKeys.length - DIFF_KEYS_SHOWN} 处
          </Typography.Text>
        </Tooltip>
      )}
    </Space>
  );
}

/** 差异点最多直接列几条。依据：这一列 150px、一条键名平均占一行，5 条已经把标题行撑得比
 *  左右两栏的标题还高；剩下的收进 Tooltip（全文在悬停里，不丢信息）。 */
const DIFF_KEYS_SHOWN = 5;

function SideBody({ side, row, missing, delta }: {
  side: CompareSide | null | undefined; row: CompareRow; missing: boolean; delta: number | null;
}) {
  // 缺侧 / 这一格没内容：说清是「这一侧没有这项」，不画空白、也不画 `{}`
  // （空白读成"上次是空的"，`{}` 读成"上次发了一个空报文"，两句都不是事实）。
  if (!side || missing) {
    return (
      <Typography.Text className="tp-text-sm" type="secondary" data-empty="1"
        data-testid="step-compare-empty-cell">
        这一侧没有这项内容
      </Typography.Text>
    );
  }
  if (row.key === "elapsed") {
    // changed === null 时后端已经说过"没法比"，这时不许拿 null 去算一句「持平」。
    return (
      <Typography.Text className="tp-text-sm" data-testid="step-compare-elapsed">
        {elapsedCell(side, row.changed === null ? null : delta, delta !== null)}
      </Typography.Text>
    );
  }
  if (row.key === "assertions") return <AssertBody side={side} row={row} />;
  // 被裁过：正文换成一句说明。拿 2KB 预览当全文比就是假差异 —— 人会去查一段根本不存在的改动。
  if (row.offloaded) {
    return (
      <Typography.Text className="tp-text-sm" type="secondary" data-testid="step-compare-offloaded">
        {OFFLOAD_NOTE}
      </Typography.Text>
    );
  }
  const value = row.key === "message" ? side.message : row.key === "request" ? side.request : side.response;
  if (row.key === "message") {
    // 「这一步做了什么」是一句话，不是 JSON：stringify 会给它套上引号，读起来像回执里的代码。
    return (
      <Typography.Paragraph className="tp-text-sm tp-mono" style={{ marginBottom: 0, wordBreak: "break-all" }}>
        {String(value)}
      </Typography.Paragraph>
    );
  }
  const t = jsonCellText(value);
  return (
    <>
      <pre className="tp-text-xs tp-mono" data-testid="step-compare-json"
        style={{ margin: 0, whiteSpace: "pre-wrap", wordBreak: "break-all" }}>
        {t.text}
      </pre>
      {t.hiddenLines > 0 && (
        // 只画前几行而不说「还有几行」，人读到的是「报文就这么长」。
        <Typography.Text className="tp-text-xs" type="secondary" data-testid="step-compare-json-more">
          … 还有 {t.hiddenLines} 行
        </Typography.Text>
      )}
    </>
  );
}

/** 断言那一项：逐条列出，差异列点到的那几条上底色。
 *  为什么整列都画而不是只画差异行里那几条：差异列说的是"哪几条有出入"，而人要判断的是
 *  "出入的那条这次实际是什么"——只画差异条就把上下文（一共四条断言、只有这条没过）藏了。 */
function AssertBody({ side, row }: { side: CompareSide; row: CompareRow }) {
  return (
    <Space direction="vertical" size={2} style={{ width: "100%" }}>
      {assertRowsWithKeys(side).map(({ key, row: a }) => {
        const struck = assertRowStruck(row.diffKeys, key);
        const type = typeof a.type === "string" ? a.type : "?";
        const path = typeof a.path === "string" && a.path !== "" ? a.path : null;
        // 只有 passed === true 算通过：缺这个键（提取证据行就没有）不等于没通过，
        // 但也不能画成通过 —— 后端「缺 passed 不参与全绿判定」同一条口径，这里画「未判定」。
        const mark = a.passed === true
          ? { text: "通过", tone: "success" as const }
          : a.passed === false ? { text: "未通过", tone: "danger" as const } : { text: "未判定", tone: "secondary" as const };
        const detail = [path, detailText(a)].filter((x) => !!x).join(" · ");
        return (
          <div key={key} data-testid="step-compare-assert" data-key={key} data-struck={String(struck)}
            style={{ background: struck ? tpv.tag.orange.bg : undefined, padding: struck ? "1px 4px" : undefined }}>
            <Space wrap size={4}>
              {/* 原码同时留在 Tooltip 里：差异列给的就是原码键，人要靠它对上号（词表翻译替代不了原码）。 */}
              <Tooltip title={path ? type + " · " + path : type}>
                <Typography.Text className="tp-text-xs tp-mono">{assertTypeOf(side.step_kind, type)}</Typography.Text>
              </Tooltip>
              <Typography.Text className="tp-text-xs" type={mark.tone === "secondary" ? undefined : mark.tone}>
                {mark.text}
              </Typography.Text>
            </Space>
            {detail !== "" && (
              <Typography.Text className="tp-text-xs tp-mono" type="secondary"
                style={{ wordBreak: "break-all", display: "block" }}>
                {detail}
              </Typography.Text>
            )}
          </div>
        );
      })}
    </Space>
  );
}

/** 期望/实际拼成一行。缺键就整段不拼（同后端「缺键不参与判定」：硬画会出一堆「期望 undefined」）。
 *  取不到实际值时后端把原因放在 error 里（assertions.py `_row` 的第四参），
 *  只画 actual 会把「响应不是合法 JSON」这类结论说成"没有实际值"，等于吞掉唯一那句解释。 */
function detailText(a: Record<string, unknown>): string {
  const parts: string[] = [];
  if (a.expected !== undefined) parts.push("期望 " + oneLine(a.expected));
  if (a.actual !== undefined) parts.push("实际 " + oneLine(a.actual));
  else if (typeof a.error === "string" && a.error !== "") parts.push(a.error);
  return parts.join(" / ");
}

function oneLine(v: unknown): string {
  if (typeof v === "string") return v;
  try { return JSON.stringify(v) ?? String(v); } catch { return String(v); }
}
