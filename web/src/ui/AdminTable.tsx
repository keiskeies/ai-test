// 列表统一用官方 **ProTable**（@ant-design/pro-components），不再手搓表格壳。
//
// 本适配层只做三件「项目约定」的事，其余全部走 ProTable：
//   ① 默认关掉搜索表单与内置工具栏（筛选由页面的后端驱动工具栏负责；要列设置/密度时
//      在调用点显式打开 options）；
//   ② 默认无分页（页面用 ListPager，服务端页码语义已在既有测试里钉死）；
//   ③ 统一白卡外壳（.tp-tablecard）与 size="middle" 密度。
// 业务列、dataSource、rowKey、onRow、locale 原样透传——ProTable 与 antd Table 的列协议一致。
import { useEffect, useRef, useState } from "react";
import { ProTable } from "@ant-design/pro-components";
import type { ColumnsType } from "antd/es/table";
import type { ParamsType, ProTableProps } from "@ant-design/pro-components";
import { GripVertical } from "lucide-react";
import { BatchMenuProvider } from "./batchMenu";
import type { BatchMenuSpec } from "./batchMenu";

/** 列表拖拽排序（2026-12-11，铺到各列表页）。
 *
 * 组件自己管理「正被拖的是哪一行」，把六点把手画成**第一列**（勾选列之后），
 * 行上的 drop 也只认这个状态——dataTransfer 在 jsdom 里不存在，靠它判断会让
 * 单测里的拖拽永远不发生。`onReorder(from, to)` 由页面按自己的接口整批提交。 */
export type DragSortSpec<T> = {
  /** 行 id（拖拽与回执都用它；不用 rowKey 是因为 ProTable 允许函数式 rowKey）。 */
  rowId: (row: T) => string;
  /** 把 fromId 挪到 toId 的位置；页面负责调后端并重取列表。 */
  onReorder: (fromId: string, toId: string) => void;
  /** 把手 testid 前缀：`<prefix>-drag-<id>`。 */
  testIdPrefix: string;
};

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
    columns?: Array<ColumnsType<T>[number] & { hideInSetting?: boolean; defaultHidden?: boolean }>;
    /** 卡内脚注（页码 + 口径小字）：走 antd Table 的 footer，DOM 落在 .ant-table 里。 */
    cardFooter?: React.ReactNode;
    /** 显式列宽保底（px）。默认按列宽合计算（≥3 列写数字 width 且合计 ≥800 才给），
     *  页面有自己的口径时覆盖——MCP / Skills 这类「名称列自适应 + 其余定宽」的表，
     *  合计不到 800 却仍需保底（2026-12-05 并层时保留原 980/900）。 */
    tableMinWidth?: number;
    /** 表锚点：落在本适配层的**外层 div**（display:contents）上，不依赖 ProTable 是否
     *  把未知属性透到 DOM——测试与 e2e 的 find/getByTestId 都指向这里。 */
    testId?: string;
    /** 批量动作（2026-12-11）：勾选后进每一行的 ⋯ 菜单，页面不再插一条批量横条。
     *  传 null/不传 = 这张表没有批量能力（菜单里也就没有「批量处理」那段）。 */
    batchMenu?: BatchMenuSpec | null;
    /** 拖拽排序（2026-12-11）：传了才画六点把手列，并把行变成可放下的目标。
     *  页面只在「现在这一摞行真的能重排」时传（有写权限、非回收站视图等）。 */
    dragSort?: DragSortSpec<T>;
  };

export default function AdminTable<T extends object, U extends ParamsType = ParamsType>(
  props: AdminTableProps<T, U>,
) {
  const { className, options, search, pagination, columns, cardFooter, style, size,
    tableMinWidth: minWidthProp, testId, batchMenu, dragSort, ...rest } = props;
  /** 正在拖的行 id（六点把手与行 drop 共用的唯一状态；拖完清空）。 */
  const [dragId, setDragId] = useState<string | null>(null);
  /** 鼠标当前悬停在哪一行上方（画插入位置的高亮；null = 不在任何行上）。 */
  const [overId, setOverId] = useState<string | null>(null);
  /** 六点把手的渲染（勾选列里与独立列共用同一份，样式与 testid 不分叉）。 */
  const renderDrag = (record: T) => {
    if (!dragSort) return null;
    const id = dragSort.rowId(record);
    return (
      <span className={"tp-draghandle" + (dragId === id ? " tp-draghandle--active" : "")}
        draggable title="拖动调整顺序" data-testid={dragSort.testIdPrefix + "-drag-" + id}
        onDragStart={(e) => {
          setDragId(id);
          // MS 的手感：浮起来的是**整行**，不是那枚小图标。原生拖拽把 <tr> 当拖影，
          // 偏移按鼠标在行内的落点算，所以抓手在哪一按，行就从哪一按的位置飘起来。
          const tr = (e.currentTarget as HTMLElement).closest("tr");
          if (tr && e.dataTransfer) {
            const r = tr.getBoundingClientRect();
            e.dataTransfer.setDragImage(tr, e.clientX - r.left, e.clientY - r.top);
            e.dataTransfer.effectAllowed = "move";
          }
        }}
        onDragEnd={() => { setDragId(null); setOverId(null); }}>
        <GripVertical size={14} strokeWidth={2} />
      </span>
    );
  };
  const rowSel = (rest as { rowSelection?: ProTableProps<T, U>["rowSelection"] }).rowSelection;
  // 有勾选列时，把手放进**勾选列**（MS 的设计：两枚 icon 同列、列宽早已预留）；
  // 没有勾选列才退到一枚 32px 的独立列——这样常走路径的列宽合计一个像素都不加。
  const dragCols: Array<ColumnsType<T>[number] & { defaultHidden?: boolean }> =
    dragSort && !rowSel ? [{
      title: "", key: "__drag", width: 32,
      render: (_: unknown, record: T) => renderDrag(record),
    }] : [];
  const allColumns = dragCols.length ? [...dragCols, ...(columns ?? [])] : columns;
  const mergedRowSelection = dragSort && rowSel ? {
    ...rowSel,
    renderCell: (checked: boolean, record: T, index: number, node: React.ReactElement) => (
      <span className="tp-drag-sel-cell">
        {(rowSel.renderCell ? rowSel.renderCell(checked, record, index, node) : node) as React.ReactNode}
        {renderDrag(record)}
      </span>
    ),
  } : rowSel;
  const minWidth = minWidthProp ?? tableMinWidth(allColumns);
  // 网格键盘（交互规范 §9）：行可聚焦；↑↓/Home/End 移动，Space 勾选，Enter 打开。
  // 只接管这五个键，输入框/菜单里的按键原样透传（行内没有输入框时也安全）。
  const wrapRef = useRef<HTMLDivElement | null>(null);
  // 空态对齐（2026-12-05）：空表的占位格宽度 = 全部列之和。列宽保底一旦大过可视区，
  // antd 的居中就把整段话推到屏幕外（18 列 2714px / 可视 1058，居中后文字落在 x≈1882）。
  // 但「有保底宽度」不等于「居中放不下」：场景列表 872px 保底装在 878px 容器里，一像素没溢出；
  // 计划表 812px 保底装在 534px 可视区里，居中后文字仍然完整落在视野内。
  // 所以判据只看几何：居中后的**文字块**右缘越过可视右缘，才改为左贴。
  // 文字块宽度取 .tp-empty 的直接子项（图标/标题/说明）里最宽的那个——
  // 块本身在居中态是撑满 td 的，量它等于量 td，判据会退化成「一溢出就左贴」。
  const naturalWidth = (block: HTMLElement | null): number => {
    if (!block) return 0;
    const kids = Array.from(block.children)
      .map((c) => c.getBoundingClientRect().width)
      .filter((w) => w > 0);
    // 上限 560 是 .tp-empty 的既有视觉上限（说明行 max-width 460 + 内边距），超过它没有意义
    return kids.length ? Math.min(560, Math.max(...kids)) : 0;
  };
  const markEmptyPin = () => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const el = wrap.querySelector<HTMLElement>(".ant-table-content");
    if (!el || !wrap.querySelector(".ant-table-placeholder")) {
      wrap.removeAttribute("data-emptypin");
      return;
    }
    const block = el.querySelector<HTMLElement>(".ant-table-placeholder .tp-empty, .ant-table-placeholder .ant-empty");
    const blockW = naturalWidth(block);
    const over = el.scrollWidth - el.clientWidth;
    const centeredRight = el.scrollWidth / 2 + blockW / 2;
    if (over > 1 && centeredRight > el.clientWidth) wrap.setAttribute("data-emptypin", "1");
    else wrap.removeAttribute("data-emptypin");
  };
  // 返回列表时恢复滚动位置（交互规范 §12）：按 path+query 分桶，筛选变了就不串。
  // 不依赖 useLocation：AdminTable 也被不挂 Router 的组件测试直接渲染；key 在读写时现取。
  useEffect(() => {
    const listKey = () => "tp.listScroll." + window.location.pathname + window.location.search + window.location.hash;
    const key = listKey();
    const el = wrapRef.current?.querySelector<HTMLElement>(".ant-table-content");
    if (!el) return undefined;
    let saved = 0;
    try { saved = Number(sessionStorage.getItem(key) ?? 0) || 0; } catch { saved = 0; }
    let restored = false;
    const tryRestore = () => {
      if (restored || saved <= 0) return;
      const max = el.scrollHeight - el.clientHeight;
      if (max <= 0) return;
      el.scrollTop = Math.min(saved, max);
      restored = true;
    };
    tryRestore();
    // 空态对齐与数据同批更新：行集一变（筛选到 0 行 / 清空筛选），表格宽与占位格宽都变。
    markEmptyPin();
    const mo = new MutationObserver(() => { tryRestore(); markEmptyPin(); });
    mo.observe(el, { childList: true, subtree: true });
    // 视口/侧栏折叠都会改可视宽，居中判据要重算（ResizeObserver 在 jsdom 里可能没有）。
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => markEmptyPin());
    ro?.observe(el);
    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        try { sessionStorage.setItem(key, String(el.scrollTop)); } catch { /* 隐私模式忽略 */ }
      });
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf);
      mo.disconnect();
      ro?.disconnect();
      try { sessionStorage.setItem(listKey(), String(el.scrollTop)); } catch { /* 隐私模式忽略 */ }
    };
  }, []);
  const origOnRow = (rest as { onRow?: (r: T, i?: number) => React.HTMLAttributes<HTMLElement> }).onRow;
  const gridOnRow = (record: T, index?: number): React.HTMLAttributes<HTMLElement> => {
    const orig = origOnRow?.(record, index) ?? {};
    const prevKey = orig.onKeyDown;
    const merged: React.HTMLAttributes<HTMLElement> = {
      ...orig,
      tabIndex: orig.tabIndex ?? 0,
    };
    if (dragSort) {
      // 行是放下目标：拖到哪一行，就把 from 插到那一行的位置（页面整批提交）。
      const id = dragSort.rowId(record);
      // 拖起来之后：被拖的行压暗（整行拖影由 setDragImage 负责），悬停目标画一条插入位。
      const cls = [merged.className, dragId === id ? "tp-row-dragging" : "",
        dragId && dragId !== id && overId === id ? "tp-row-drop-target" : ""]
        .filter(Boolean).join(" ");
      if (cls) merged.className = cls;
      merged.onDragOver = (e) => {
        orig.onDragOver?.(e);
        if (!dragId) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
        if (overId !== id) setOverId(id);
      };
      merged.onDragLeave = (e) => {
        orig.onDragLeave?.(e);
        // 只在真正离开这一行（不是从行内子元素之间穿行）时清掉悬停态。
        if ((e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) return;
        if (overId === id) setOverId(null);
      };
      merged.onDrop = (e) => {
        orig.onDrop?.(e);
        e.preventDefault();
        const from = dragId;
        setDragId(null);
        setOverId(null);
        if (from && from !== id) dragSort.onReorder(from, id);
      };
    }
    merged.onKeyDown = (e) => {
        prevKey?.(e);
        if (e.defaultPrevented) return;
        const tr = e.currentTarget as HTMLElement;
        const rows = Array.from(tr.parentElement?.querySelectorAll<HTMLElement>("tr.ant-table-row") ?? []);
        const idx = rows.indexOf(tr);
        if (e.key === "ArrowDown") { e.preventDefault(); rows[Math.min(idx + 1, rows.length - 1)]?.focus(); return; }
        if (e.key === "ArrowUp") { e.preventDefault(); rows[Math.max(idx - 1, 0)]?.focus(); return; }
        if (e.key === "Home") { e.preventDefault(); rows[0]?.focus(); return; }
        if (e.key === "End") { e.preventDefault(); rows[rows.length - 1]?.focus(); return; }
        if (e.key === " ") {
          const cb = tr.querySelector<HTMLInputElement>(".ant-table-selection-column input[type=checkbox]");
          if (cb) { e.preventDefault(); cb.click(); }
          return;
        }
        if (e.key === "Enter") {
          const target = tr.querySelector<HTMLElement>("a, [data-testid$='-row-open'], button");
          if (target) { e.preventDefault(); target.click(); }
        }
      };
    return merged;
  };
  return (
    <div ref={wrapRef} style={{ display: "contents" }} data-testid={testId}>
    <BatchMenuProvider value={batchMenu ?? null}>
    <ProTable<T, U>
      search={search ?? false}
      options={options ?? false}
      pagination={pagination ?? false}
      // ProTable 自带的「已选择 N 项 / 取消选择」灰条与我们的批量入口是同一件事的第二个说法
      // （业主截图里两层同时出现）。批量入口统一收进行首竖排 ⋮ 的菜单，这里把自带的那条关掉。
      tableAlertRender={false}
      tableAlertOptionRender={false}
      // 列表密度是**设计决定**，不是用户偏好：2026-12-03 产品化改版把默认从 small 提到
      // middle——单行 40（13/20 + 10×2），双行单元格由 CSS 收到 48。需要日志密度时页面显式传 small。
      // 曾经做过「舒适/紧凑」分段开关并塞在工具栏右侧，业主 2026-12-02 直接否掉——
      // 后台列表的密度该由版式定死，让用户自己调只会让同一个系统的截图互相对不上。
      size={size ?? "middle"}
      style={minWidth ? { ...style, ["--tp-table-min" as string]: minWidth + "px" } : style}
      columns={adaptColumns(allColumns) as ProTableProps<T, U>["columns"]}
      className={"tp-tablecard" + (className ? " " + className : "")}
      cardProps={false}
      bordered={false}
      {...rest}
      rowSelection={mergedRowSelection as ProTableProps<T, U>["rowSelection"]}
      onRow={gridOnRow as never}
      {...(cardFooter ? { footer: () => cardFooter } : {})}
    />
    </BatchMenuProvider>
    </div>
  );
}