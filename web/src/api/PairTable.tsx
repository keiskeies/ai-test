// 键值表（参数 / 请求头 / REST 参数 / 环境变量 / 响应头…共用一张表）。
//
// 原来住在 RequestEditor.tsx 里，被环境、协议、场景面板四处 import。挪出来不是为了整洁：
// 请求编辑器现在要嵌一个「响应内容」页签，而响应页签也要用这张表——表留在宿主里就是
// RequestEditor ⇄ ResponseEditor 的循环依赖。
//
// 宽度口径（两元 / 四元）的权威在后端 app/shared/pairs.py：`withMeta` 打开的是**参数类**
// 字段（params / path_params / 响应头示例的文档信息），请求头这张表刻意不开——后端
// scenario/engine/handlers.py 按两位解包，四元当场 ValueError。窄不是待修的窄。
import { useState, type ReactNode } from "react";
import { Button, Checkbox, Input, Modal, Table } from "antd";
import { DeleteOutlined, PlusOutlined } from "../ui/icons";
import type { Pair } from "./req";

/** 载入时保留四元参数的必填/描述（D288）；两元/四元都归一成四元给编辑器。 */
export const copyPair = (p: Pair): Pair => (p.length >= 4
  ? [p[0] ?? "", p[1] ?? "", p[2] ?? "0", p[3] ?? ""]
  : [p[0] ?? "", p[1] ?? ""]);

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
      <Modal open={open} width={520} title="批量添加" okText="添加" cancelText="取消"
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
      </Modal>
    </>
  );
}

export function PairTable({ rows, onChange, ro, kPh, vPh, kHint, vHint, emptyText, withMeta = false, idPrefix = "pair", allowBatch = false }: {
  rows: Pair[]; onChange: (v: Pair[]) => void; ro?: boolean; kPh: string; vPh: string;
  /** 输入框内的示例（列头仍用 kPh/vPh；不给示例就沿用列头） */
  kHint?: string; vHint?: string;
  /** 空表提示：参数/请求头/环境变量的「空」含义不同，由调用点给一句话 */
  emptyText?: ReactNode;
  /** 参数类字段专有：多出「必填 / 描述」两列，写回四元 ["k","v","1|0","描述"]（D288） */
  withMeta?: boolean;
  /** 同一页面可能并存多个 pair 表（参数/请求头/环境变量…），用前缀区分避免定位歧义 */
  idPrefix?: string;
  /** 表脚多出「批量添加」：粘贴成段内容比点 N 次添加一行快，只在参数类表上开 */
  allowBatch?: boolean;
}) {
  const data = rows.map((p, i) => ({
    i, k: p[0] ?? "", v: p[1] ?? "",
    required: p[2] === "1", description: p[3] ?? "",
  }));
  const set = (i: number, side: "k" | "v", val: string) => {
    onChange(rows.map((p, j) => {
      if (j !== i) return p;
      if (withMeta) {
        const row: Pair = [p[0] ?? "", p[1] ?? "", p[2] ?? "0", p[3] ?? ""];
        row[side === "k" ? 0 : 1] = val;
        return row;
      }
      return (side === "k" ? [val, p[1] ?? ""] : [p[0] ?? "", val]) as Pair;
    }));
  };
  const setMeta = (i: number, patch: { required?: boolean; description?: string }) => {
    onChange(rows.map((p, j) => (j === i
      ? [p[0] ?? "", p[1] ?? "",
        (patch.required ?? p[2] === "1") ? "1" : "0",
        patch.description ?? p[3] ?? ""] as Pair
      : p)));
  };
  return (
    <Table className="tp-pair-table" size="small" pagination={false} rowKey="i" dataSource={data}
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
              maxLength={500} placeholder="如：页码，从 1 开始"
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
