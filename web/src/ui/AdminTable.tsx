// 列表统一用官方 **ProTable**（@ant-design/pro-components），不再手搓表格壳。
//
// 本适配层只做三件「项目约定」的事，其余全部走 ProTable：
//   ① 默认关掉搜索表单与内置工具栏（筛选由页面的后端驱动工具栏负责；要列设置/密度时
//      在调用点显式打开 options）；
//   ② 默认无分页（页面用 ListPager，服务端页码语义已在既有测试里钉死）；
//   ③ 统一白卡外壳（.tp-tablecard）与 size="middle" 密度。
// 业务列、dataSource、rowKey、onRow、locale 原样透传——ProTable 与 antd Table 的列协议一致。
import { ProTable } from "@ant-design/pro-components";
import type { ColumnsType } from "antd/es/table";
import type { ParamsType, ProTableProps } from "@ant-design/pro-components";

/**
 * ProTable 的 render 签名是 (dom, entity, index)，antd 是 (value, record, index)。
 * 业务列全按 antd 写，这里逐列包一层：把 value 还原成 record 上 dataIndex 的值。
 * 不这么做会静默出错——实测：进度环把 dom 当数值算出 NaN，null 环境名被 ProTable
 * 的默认值处理改成 "-" 而不是我们约定的 "—"。
 */
function adaptColumns<T extends object>(cols?: Array<ColumnsType<T>[number] & { hideInSetting?: boolean }>): ProTableProps<T, ParamsType>["columns"] {
  if (!cols) return undefined;
  const val = (record: T, dataIndex: unknown): unknown => {
    const path = Array.isArray(dataIndex) ? dataIndex : [dataIndex];
    return path.reduce<unknown>((acc, k) => (acc == null ? undefined : (acc as Record<string, unknown>)[String(k)]), record);
  };
  return cols.map((c) => {
    const col = c as unknown as Record<string, unknown>;
    const render = col.render as ((v: unknown, r: T, i: number) => React.ReactNode) | undefined;
    return {
      ...col,
      ...(render ? { render: (_dom: React.ReactNode, record: T, i: number) => render(val(record, col.dataIndex), record, i) } : {}),
    } as unknown as NonNullable<ProTableProps<T, ParamsType>["columns"]>[number];
  });
}

/**
 * 列宽合计够大时给表格一个保底宽度（CSS 变量，见 styles.css 的 .tp-tablecard 规则）——
 * 不设时 antd 用 auto layout 把 200px 的列硬塞进 40px：中文一字一行、表头撑成 100px 高
 * （2026-11-25 场景编排实机截图）。这是全站列表的通病，放在适配层一次修掉。
 *
 * 为什么不用官方 scroll.x：它让 rc-table 在 jsdom 下多渲染一套表头（全选 checkbox 从 2 个
 * 变 3 个），把 12 条既有测试打挂；而且有 scroll.y 的表会被迫拆成双表头。CSS 保底宽度
 * 不改 DOM 结构，列宽一样按 colgroup 生效，容器横向滚。
 *
 * 阈值 800 + 至少 3 列写了数字 width：列少的表仍自适应撑满容器，
 * 否则给一张 400px 宽的小表设保底宽度会让它缩成 400px、右边留一片空白。
 */
function tableMinWidth<T extends object>(cols: AdminTableProps<T>["columns"]): number | null {
  const widths = (cols ?? [])
    .map((c) => (c as { width?: unknown } | undefined)?.width)
    .filter((w): w is number => typeof w === "number");
  const sum = widths.reduce((a, b) => a + b, 0);
  return widths.length >= 3 && sum >= 800 ? sum : null;
}

/** columns 用 antd 的 ColumnsType（业务列都按它写）；ProTable 内部接受超集，入口处断言一次。 */
export type AdminTableProps<T extends object, U extends ParamsType = ParamsType> =
  Omit<ProTableProps<T, U>, "columns" | "footer"> & {
    className?: string;
    /** hideInSetting 是 ProColumns 的能力，antd 列类型里没有；适配层会原样透传给 ProTable。 */
    columns?: Array<ColumnsType<T>[number] & { hideInSetting?: boolean }>;
    /** 卡内脚注（页码 + 口径小字）：走 antd Table 的 footer，DOM 落在 .ant-table 里。 */
    cardFooter?: React.ReactNode;
  };

export default function AdminTable<T extends object, U extends ParamsType = ParamsType>(
  props: AdminTableProps<T, U>,
) {
  const { className, options, search, pagination, columns, cardFooter, style, size, ...rest } = props;
  const minWidth = tableMinWidth(columns);
  return (
    <ProTable<T, U>
      search={search ?? false}
      options={options ?? false}
      pagination={pagination ?? false}
      // 列表密度是**设计决定**，不是用户偏好：全站一张表只有一档（紧凑）。
      // 曾经做过「舒适/紧凑」分段开关并塞在工具栏右侧，业主 2026-12-02 直接否掉——
      // 后台列表的密度该由版式定死，让用户自己调只会让同一个系统的截图互相对不上；
      // 真要复查行高，改这里的 "small" 与 antdTheme 的 cellPaddingBlockSM 即可。
      size={size ?? "small"}
      style={minWidth ? { ...style, ["--tp-table-min" as string]: minWidth + "px" } : style}
      columns={adaptColumns(columns) as ProTableProps<T, U>["columns"]}
      className={"tp-tablecard" + (className ? " " + className : "")}
      cardProps={false}
      bordered={false}
      {...rest}
      {...(cardFooter ? { footer: () => cardFooter } : {})}
    />
  );
}