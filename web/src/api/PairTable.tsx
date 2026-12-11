// 键值表（参数 / 请求头 / REST 参数 / 环境变量 / 响应头…共用一张表）。
//
// 原来住在 RequestEditor.tsx 里，被环境、协议、场景面板四处 import。挪出来不是为了整洁：
// 请求编辑器现在要嵌一个「响应内容」页签，而响应页签也要用这张表——表留在宿主里就是
// RequestEditor ⇄ ResponseEditor 的循环依赖。
//
// 宽度口径（两元 / 四元 / 五元）的权威在后端 app/shared/pairs.py，读写两向都镜像在
// req.ts 的 `pairCells` / `writePair`（这一张表不许自己判宽度）。四元的「必填/描述」开在
// `withMeta`，五元的启用开关开在 `withEnable`——两者都是**按字段**放行，不是按模块：
// 只有执行层真消费的字段才配有一列（后端把没消费方的宽度挡在写入门外，D378 那条路线）。
import { useState, type ReactNode } from "react";
import { Button, Checkbox, Input, Table } from "antd";
import { DeleteOutlined, PlusOutlined } from "../ui/icons";
import ModalShell from "../ui/ModalShell";
import { pairCells, writePair, type Pair, type PairRow } from "./req";

/**
 * 载入时保留已有的元信息与启用开关（D288 / D491）。
 *
 * **不许把两元行升级成四元**：`toDraft` 的结果会直接进草稿并参与往返比对（D400 那条
 * `path_params` 腿就钉着历史行的形状）。这里只做"逐位规范化"，不做加宽。
 */
export const copyPair = (p: Pair): Pair => {
  const out: string[] = [p[0] ?? "", p[1] ?? ""];
  if (p.length >= 4) {
    out.push(p[2] ?? "0", p[3] ?? "");
    if (p.length >= 5) out.push(p[4] ?? "1");
  }
  return out as Pair;
};

/** 键值表空态：只说这一张表是什么、下一步点哪里（默认的「暂无」在满宽表格里像加载失败）。 */
export function PairEmpty({ title, hint }: { title: string; hint: string }) {
  return (
    <div className="tp-pair-empty">
      <div className="tp-pair-empty__title">{title}</div>
      <div className="tp-pair-empty__hint">{hint}</div>
    </div>
  );
}

/**
 * 批量添加的解析（MS 的「批量添加」对位）：每行 `名=值`，或整段 JSON 对象。
 *
 * 按第一个 `=` 切：头的值里全是 `=`（`a=b; c=d`），按最后一个切就把值切坏了。
 * 解析不出来的行返回 problems 而不是静默丢掉——「粘了 20 行只进去 12 行且没人说」
 * 正是本仓反复登记的静默丢失形状。
 */
export function parseBulkPairs(text: string): { pairs: [string, string][]; problems: string[] } {
  const raw = text.trim();
  if (!raw) return { pairs: [], problems: [] };
  if (raw.startsWith("{")) {
    try {
      const obj = JSON.parse(raw) as Record<string, unknown>;
      const pairs = Object.entries(obj)
        .filter(([k]) => k.trim() !== "")
        .map(([k, v]) => [k.trim(), typeof v === "string" ? v : JSON.stringify(v)] as [string, string]);
      // 数组/标量顶层不是键值表：整段拒掉比挑能用的部分诚实
      if (pairs.length === 0) return { pairs: [], problems: ["JSON 里没有非空的键"] };
      return { pairs, problems: [] };
    } catch (e) {
      return { pairs: [], problems: ["JSON 解析失败：" + (e as Error).message] };
    }
  }
  const pairs: [string, string][] = [];
  const problems: string[] = [];
  raw.split(/\r?\n/).forEach((line, i) => {
    const t = line.trim();
    if (!t) return;
    const at = t.indexOf("=");
    if (at <= 0) { problems.push("第 " + (i + 1) + " 行缺 `=`：" + t.slice(0, 40)); return; }
    const k = t.slice(0, at).trim();
    if (!k) { problems.push("第 " + (i + 1) + " 行名为空"); return; }
    pairs.push([k, t.slice(at + 1).trim()]);
  });
  return { pairs, problems };
}

function BatchAdd({ idPrefix, withMeta, onAppend }: {
  idPrefix: string; withMeta: boolean; onAppend: (pairs: Pair[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const parsed = parseBulkPairs(text);

  function submit(): void {
    onAppend(parsed.pairs.map(([k, v]) => (withMeta ? [k, v, "0", ""] : [k, v]) as Pair));
    setOpen(false);
    setText("");
  }

  return (
    <>
      <Button size="small" type="text" style={{ paddingInline: 4 }} data-testid={idPrefix + "-batch"}
        onClick={() => setOpen(true)}>
        批量添加
      </Button>
      <ModalShell open={open} size="sm" title="批量添加" okText="添加" cancelText="取消"
        okButtonProps={{ disabled: parsed.pairs.length === 0 }}
        onOk={submit} onCancel={() => { setOpen(false); setText(""); }}>
        {/* rc-dialog 不透传未知 props（CaseList.tsx 同口径），定位符只能落在正文包裹层上 */}
        <div data-testid={idPrefix + "-batch-modal"}>
          <Input.TextArea data-testid={idPrefix + "-batch-input"} rows={8} value={text}
            placeholder={"每行一条，名=值：\npage=1\nsize=20\n\n也可以整段粘 JSON：{\"page\": 1}"}
            onChange={(e) => setText(e.target.value)} />
          {text.trim() !== "" && (
            <div className="tp-batch-parse" data-testid={idPrefix + "-batch-parse"}>
              {parsed.problems.length === 0
                ? <span>识别出 {parsed.pairs.length} 条</span>
                : (
                  <div>
                    <div>识别出 {parsed.pairs.length} 条，{parsed.problems.length} 行有问题：</div>
                    {parsed.problems.slice(0, 5).map((p, i) => <div key={i}>{p}</div>)}
                    {parsed.problems.length > 5 && <div>…还有 {parsed.problems.length - 5} 行</div>}
                  </div>
                )}
            </div>
          )}
        </div>
      </ModalShell>
    </>
  );
}

/**
 * 列宽保底：走 antd 自己的 `scroll.x`（等价于 AdminTable 的 `--tp-table-min`，只是这张表
 * 不是 AdminTable）。容器比它窄时表格横向滚，而不是让定宽列被挤瘪。
 *
 * 【两档都是实测出来的，不是拍的】抽屉里的键值表只有 372px 可用（1124 视口下：70% 抽屉
 * 785 − 档案栏 340 − 内边距），所以"不滚"与"够用"在这里不能同时要：
 * - `MIN_W_META = 520`（参数 / 请求头 / REST 参数，六列）：同一个 372 容器里不封顶时描述列
 *   的输入框实测 **16px**（名 65 / 值 80）——打不进一个词，等于画了一列没用的。封顶后按
 *   520 摊成 101 / 122 / 66，代价是容器里出现 148px 横向滚动。视口再宽就不一样：1282 时容器
 *   482，不封顶的描述也只有 47px（封顶后 66，滚动 38）；1442 时容器 596 > 520，一档都不变、
 *   溢出为 0（`scroll.x` 只是 min-width，宽容器下表格照铺满）。
 * - `MIN_W_PLAIN = 420`（form-data 字段 / 环境变量 / 协议头，三～四列）：名与值都是比例列，
 *   窄容器下两列一起瘪到没法输入，才需要保底。
 *
 * 为什么这里允许横向溢出而列表页不许（AGENTS §6 的「横向溢出必须为 0」）：列表页那把尺管的是
 * 「首屏可见列 ≤ 8」的浏览型表格，藏列能解决；这里的表是**输入型**的，把输入框压到十几像素
 * 才是缺陷，滚一下不是。两档都写死成常量而不是按容器算，是因为 jsdom 不排版、算不出来
 * （AGENTS §6），常量能在浏览器里一眼对账。
 */
const MIN_W_PLAIN = 420;
const MIN_W_META = 520;

export function PairTable({ rows, onChange, ro, kPh, vPh, kHint, vHint, descHint, emptyText, withMeta = false, withEnable = false, idPrefix = "pair", allowBatch = false }: {
  rows: Pair[]; onChange: (v: Pair[]) => void; ro?: boolean; kPh: string; vPh: string;
  /** 输入框内的示例（列头仍用 kPh/vPh；不给示例就沿用列头） */
  kHint?: string; vHint?: string;
  /** 描述列的示例：请求头与查询参数的「该写什么」不一样，各调用点自己给一句 */
  descHint?: string;
  /** 空表提示：参数/请求头/环境变量的「空」含义不同，由调用点给一句话 */
  emptyText?: ReactNode;
  /** 参数类字段专有：多出「必填 / 描述」两列，写回四元 ["k","v","1|0","描述"]（D288） */
  withMeta?: boolean;
  /**
   * 执行层真按第五位决定"这一行发不发"的字段才开这一列（D491）。
   * 与环境/协议那几张表的区别不是模块，是**有没有消费方**：开关在那儿点了没东西读，
   * 就是 D378 登记的「填了、被丢掉」，所以宁可不画。
   */
  withEnable?: boolean;
  /** 同一页面可能并存多个 pair 表（参数/请求头/环境变量…），用前缀区分避免定位歧义 */
  idPrefix?: string;
  /** 表脚多出「批量添加」：粘贴成段内容比点 N 次添加一行快，只在参数类表上开 */
  allowBatch?: boolean;
}) {
  const data: (PairRow & { i: number })[] = rows.map((p, i) => ({ i, ...pairCells(p) }));
  // 每一次改写都过同一个 `writePair`：宽度的加与删只有一处口径，别在这里判 `p.length`。
  // 只有被点那一行重算，其余行原样交回——否则改一个名会把整表的历史形状全洗一遍。
  const patchRow = (i: number, patch: Partial<PairRow>) => {
    onChange(rows.map((p, j) => (j === i ? writePair({ ...pairCells(p), ...patch }, withMeta) : p)));
  };
  const set = (i: number, side: "k" | "v", val: string) => patchRow(i, side === "k" ? { k: val } : { v: val });
  const setMeta = (i: number, patch: { required?: boolean; description?: string }) => patchRow(i, patch);
  return (
    <Table className="tp-pair-table" size="small" pagination={false} rowKey="i" dataSource={data}
      scroll={{ x: withMeta ? MIN_W_META : MIN_W_PLAIN }}
      locale={{ emptyText: emptyText ?? "暂无" }}
      footer={ro ? undefined : () => (
        // 表脚而不是整条虚线块：1500 宽的编辑器里一条横贯全宽的「添加一行」像占位条
        <div className="tp-pair-foot">
          <Button size="small" type="text" icon={<PlusOutlined />} style={{ paddingInline: 4 }}
            data-testid={idPrefix + "-add"}
            onClick={() => onChange([...rows, withMeta ? ["", "", "0", ""] : ["", ""]])}>
            添加一行
          </Button>
          {allowBatch && (
            <BatchAdd idPrefix={idPrefix} withMeta={withMeta} onAppend={(add) => onChange([...rows, ...add])} />
          )}
        </div>
      )}
      columns={[
        // 启用开关排在最左（MS 的参数表就是这个位置）：它管的是"这一整行发不发"，
        // 比名与值更先决定这行的存在，放最后会让人以为它只管值。
        ...(withEnable ? [
          { title: "启用", width: 48, render: (_: unknown, r: { i: number; enabled: boolean }) => (
            <Checkbox data-testid={idPrefix + "-enabled-" + r.i} checked={r.enabled} disabled={ro}
              aria-label={"启用第 " + (r.i + 1) + " 行"}
              onChange={(e) => patchRow(r.i, { enabled: e.target.checked })} />
          ) },
        ] : []),
        { title: kPh, width: withMeta ? "24%" : "42%", render: (_, r) => (
          <Input data-testid={idPrefix + "-key-" + r.i} size="small" value={r.k} disabled={ro}
            placeholder={kHint ?? kPh} onChange={(e) => set(r.i, "k", e.target.value)} />
        ) },
        { title: vPh, width: withMeta ? "28%" : undefined, render: (_, r) => (
          <Input data-testid={idPrefix + "-val-" + r.i} size="small" value={r.v} disabled={ro}
            placeholder={vHint ?? vPh}
            onChange={(e) => set(r.i, "v", e.target.value)} />
        ) },
        ...(withMeta ? [
          { title: "必填", width: 64, render: (_: unknown, r: { i: number; required: boolean }) => (
            <Checkbox data-testid={idPrefix + "-required-" + r.i} checked={r.required} disabled={ro}
              aria-label={"参数必填" + r.i}
              onChange={(e) => setMeta(r.i, { required: e.target.checked })} />
          ) },
          { title: "描述", render: (_: unknown, r: { i: number; description: string }) => (
            <Input data-testid={idPrefix + "-desc-" + r.i} size="small" value={r.description} disabled={ro}
              maxLength={500} placeholder={descHint ?? "如：页码，从 1 开始"}
              onChange={(e) => setMeta(r.i, { description: e.target.value })} />
          ) },
        ] : []),
        ...(ro ? [] : [{ title: "", width: 44, render: (_: unknown, r: { i: number }) => (
          <Button size="small" type="text" danger icon={<DeleteOutlined />} aria-label={"删行" + r.i}
            onClick={() => onChange(rows.filter((_, j) => j !== r.i))} />
        ) }]),
      ]}
    />
  );
}

export default PairTable;
