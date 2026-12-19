// §11.4.12「UI 用例 / ADB 用例共用一个组件」的共用件（1D T9）：步骤列表编辑器的骨架——
// 工具条（添加/搜索/剪贴板/dirty）、本地预检与 422 issues 的展示、行摘要 + 展开参数、
// 拖拽重排、行菜单（插入/复制/剪贴板/粘贴/删除）。骨架只有一份；两家的差异全部经
// descriptor 注入：词表、可添加类型、草稿形状、id 前缀、行摘要、校验、参数面板。
//
// 从 pages/uiCaseDetail.tsx 原样搬出（testid 一字不改：cmd-toolbar/cmd-add/cmd-search/
// cmd-paste/cmd-dirty/cmd-row/cmd-more-N/cmd-add-end/case-save-issues/case-local-issues，
// uiCase.spec.mjs 钉的是这些，重构门禁 = 它全绿）。**这里只有列表**；元信息条、保存/
// 调试动作、路由都留在页面里——ADB 用例的元信息（默认设备等）与 UI 的不同，骨架共用、
// 页头各自，是蓝图 mock 的实际形状。
import { useMemo, useRef, useState, type ReactNode } from "react";
import {
  Alert, Button, Checkbox, Dropdown, Input, Select, Space, Switch, Tooltip, Typography,
  message, type SelectProps,
} from "antd";
import { DeleteOutlined, DownOutlined, PlusOutlined, RightOutlined } from "../ui/icons";
import CommandInsertMenu, { type CommandCategory } from "../ui/CommandInsertMenu";
import {
  duplicateRowAt, insertAfterRow, moveRow, nextRowId, removeRowAt, updateRowAt,
  type StepRowLike,
} from "./stepList";

export interface StepIssue { index: number; code: string; message: string }

/** 两家步骤协议的共用形状：id + type，其余字段各家自己的接口兼容它即可。 */
export interface StepLike extends StepRowLike { type: string }

export interface StepDescriptor<T extends StepLike> {
  labels: Record<string, string>;
  /** 可添加类型清单（被拦类型不进——插进去就是一条存不了的命令，§13 纪律 1）。 */
  insertable: readonly string[];
  /** G05：7 分类表（唯一真值 = ui/commands.COMMAND_CATEGORIES）。给了它，行菜单的
   *  「在这一行后插入…」从平铺子菜单换成分类面板，工具条下拉按分类分组；
   *  不给（ADB 现状）两处都保持平铺——两家差异仍走 descriptor 注入。 */
  categories?: readonly CommandCategory[];
  /** G05：type → 一句话说明（面板行副标题 + 下拉 searchText）。配合 categories 用。 */
  descriptions?: Record<string, string>;
  /** 末尾「添加命令」按钮用的类型（UI=open 的浏览链首步；ADB=connect 的设备链首步）。 */
  defaultAppendType: string;
  /** 草稿（id 留空，由本件按 max+1 分配，R102）。 */
  makeRow: (type: string) => T;
  /** 行 id 前缀（UI "u" / ADB "a"，§7.2/§7.3 示例各自的字面）。 */
  idPrefix: string;
  /** 复制/粘贴时的脱离引用方式：UI 浅拷贝即原型行为；ADB 行带 config 嵌套对象，
   *  必须深一层（副本改参数不许写穿原件）。默认浅拷贝。 */
  cloneRow?: (src: T) => T;
  summary: (row: T) => string;
  validate: (rows: unknown) => StepIssue[];
  /** 展开行参数面板；testIdPrefix 沿用 cmdp-N（e2e 钉点）。 */
  renderParams: (row: T, ctx: { testIdPrefix: string; onChange: (next: T) => void }) => ReactNode;
  /** 2026-12：步骤级启停（enabled=false 执行核落 skip 行）+ 批量步骤操作（批量启用/
   *  禁用/删除所选）。默认 false —— ADB 侧零变化（它的执行核没有 per-step disable 语义）。 */
  toggleable?: boolean;
}

export interface StepListEditorProps<T extends StepLike> {
  descriptor: StepDescriptor<T>;
  steps: T[];
  onChange: (next: T[]) => void;
  canUpdate: boolean;
  /** 422 回传的 issues（库里没动）；本地预检本件自算，两者都不藏。 */
  saveIssues?: StepIssue[] | null;
  dirty: boolean;
}

export default function StepListEditor<T extends StepLike>({
  descriptor, steps, onChange, canUpdate, saveIssues, dirty,
}: StepListEditorProps<T>) {
  const [expanded, setExpanded] = useState<number | null>(null);
  const [q, setQ] = useState("");
  const [clipboard, setClipboard] = useState<T[]>([]);
  // 步骤批量操作（2026-12）：按行 id 记勾选（不按索引——重排/删除后索引会漂）。
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const pickOn = descriptor.toggleable === true && canUpdate;
  const pickedIds = steps.filter((s) => picked.has(s.id)).map((s) => s.id);
  function togglePick(id: string, on: boolean): void {
    setPicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id); else next.delete(id);
      return next;
    });
  }
  function batchSetEnabled(on: boolean): void {
    const ids = new Set(pickedIds);
    onChange(steps.map((s) => (ids.has(s.id) ? ({ ...s, enabled: on } as T) : s)));
    setPicked(new Set());
  }
  function batchDelete(): void {
    const ids = new Set(pickedIds);
    onChange(steps.filter((s) => !ids.has(s.id)));
    setPicked(new Set());
    setExpanded(null);
  }
  function toggleRowEnabled(i: number, on: boolean): void {
    const next = { ...steps[i], enabled: on } as T;
    onChange(updateRowAt(steps, i, next));
  }
  // G05 分类面板的开关状态：记「插在第几行之后 + 锚在哪枚行菜单钮上」。
  // 面板只在 descriptor.categories 给了的情况下存在（UI 侧）；ADB 侧永远 null。
  const [insertPanel, setInsertPanel] = useState<{ after: number; anchor: HTMLElement | null } | null>(null);
  /** 行菜单钮的 DOM 引用：面板经 AnchorMenu 钉在这枚钮下方（rect 定位，D291 口径）。 */
  const moreRefs = useRef<Record<number, HTMLElement | null>>({});

  const filtered = useMemo(() => {
    const kw = q.trim().toLowerCase();
    if (!kw) return steps.map((s, i) => ({ s, i }));
    return steps.map((s, i) => ({ s, i })).filter(({ s }) =>
      (descriptor.labels[s.type] ?? s.type).toLowerCase().includes(kw)
      || s.type.toLowerCase().includes(kw));
  }, [steps, q, descriptor]);

  const localIssues = useMemo(() => descriptor.validate(steps), [steps, descriptor]);

  // G05 工具条下拉消费同一张分类表：给了 categories 就按分类分组（antd 组头渲染成
  // .ant-select-item-group，与 .ant-select-item-option 不同 class——e2e 的 pickOption
  // 只点 option，不会把组头当选项）。searchText 额外带上说明文字，按说明搜也命中。
  // 没给 categories（ADB）→ 逐字保持原平铺形状，⑥ 的隔离契约不受影响。
  // 未被任何分类覆盖的 insertable 类型垫在末尾「未分类」组：表漂了也插得进去，不静默丢。
  const toolbarOptions = useMemo<SelectProps["options"]>(() => {
    const leaf = (t: string) => ({
      value: t, label: descriptor.labels[t],
      searchText: descriptor.labels[t] + " " + t
        + (descriptor.descriptions?.[t] ? " " + descriptor.descriptions[t] : ""),
    });
    if (!descriptor.categories) {
      return descriptor.insertable.map((t) => ({
        value: t, label: descriptor.labels[t], searchText: descriptor.labels[t] + " " + t,
      }));
    }
    const cover = new Set<string>();
    const groups = descriptor.categories
      .map((c) => {
        const opts = c.types.filter((t) => descriptor.insertable.includes(t));
        opts.forEach((t) => cover.add(t));
        return { label: c.label, options: opts.map(leaf) };
      })
      .filter((g) => g.options.length > 0);
    const rest = descriptor.insertable.filter((t) => !cover.has(t));
    if (rest.length > 0) groups.push({ label: "未分类", options: rest.map(leaf) });
    return groups;
  }, [descriptor]);

  const insertRow = (after: number, type: string) => {
    const row = { ...descriptor.makeRow(type), id: nextRowId(descriptor.idPrefix, steps) };
    onChange(insertAfterRow(steps, after, row));
    setExpanded(after + 1);
  };

  function pasteAfter(i: number) {
    if (clipboard.length === 0) return;
    const clone = descriptor.cloneRow ?? ((c: T): T => ({ ...c }));
    let list = steps.slice();
    // 粘贴件换新 id：id 是历史步骤行的行键（R102），同一用例内不许复用
    clipboard.forEach((c, k) => {
      list = insertAfterRow(list, i + k, { ...clone(c), id: nextRowId(descriptor.idPrefix, list) });
    });
    onChange(list);
  }

  function rowMenu(i: number) {
    // G05：descriptor 给了 categories（UI 侧）→「在这一行后插入…」不再是平铺子菜单，
    // 点开分类面板（折叠/搜索/说明都在面板里）。插入位置语义一字不动：面板选中后
    // 仍走 insertRow(i, type)。ADB 没给 categories，保持原平铺子菜单（⑥ 的隔离契约）。
    const insertItem = descriptor.categories ? (
      { key: "insert", label: "在这一行后插入…", onClick: () => {
        setInsertPanel({ after: i, anchor: moreRefs.current[i] ?? null });
      } }
    ) : (
      { key: "insert", label: "在这一行后插入…", children: descriptor.insertable.map((t) => ({
        key: "ins-" + t, label: descriptor.labels[t], onClick: () => insertRow(i, t),
      })) }
    );
    return { items: [
      insertItem,
      { key: "dup", label: "复制（duplicate）", onClick: () => {
        const [next, copy] = duplicateRowAt(steps, i, descriptor.idPrefix, descriptor.cloneRow);
        onChange(next);
        if (copy) message.success("已复制为 " + copy.id);
      } },
      { key: "clip", label: "复制到剪贴板", onClick: () => {
        // 页内剪贴板：入板的是快照（后续改动不回写剪贴板）
        setClipboard((c) => [...c, { ...steps[i] }]);
      } },
      { key: "paste", label: clipboard.length ? "粘贴到后面（" + clipboard.length + "）"
        : "粘贴到后面（剪贴板为空）",
        disabled: clipboard.length === 0, onClick: () => pasteAfter(i) },
      { key: "del", label: "删除该行", danger: true, onClick: () => {
        onChange(removeRowAt(steps, i));
        setExpanded(null);
      } },
    ] };
  }

  // —— 原生 HTML5 拖拽（scene/ListMode.tsx 同款；筛选态禁用：过滤后行序不代表真实顺序）——
  const dragFrom = useRef<number | null>(null);
  const dragDisabled = q.trim() !== "";

  return (
    <>
      <div data-testid="cmd-toolbar" style={{ display: "flex", gap: 8, alignItems: "center",
        flexWrap: "wrap", marginBottom: 8 }}>
        {canUpdate && (
          <Select data-testid="cmd-add" style={{ width: 220 }} showSearch optionFilterProp="searchText"
            placeholder="+ 添加命令" value={null}
            options={toolbarOptions}
            onChange={(t: string) => insertRow(steps.length - 1, t)}
            suffixIcon={<PlusOutlined />}
          />
        )}
        <Input data-testid="cmd-search" allowClear style={{ width: 200 }}
          placeholder="按命令名筛选（筛选态禁拖）"
          value={q} onChange={(e) => setQ(e.target.value)} />
        {canUpdate && clipboard.length > 0 && (
          <Space size={4}>
            <Typography.Text type="secondary" className="tp-text-sm">剪贴板:</Typography.Text>
            <Button size="small" data-testid="cmd-paste" onClick={() => pasteAfter(steps.length - 1)}>
              {"粘贴(" + clipboard.length + ")"}
            </Button>
            <Tooltip title="清空页内剪贴板（刷新页面也会清空，它不是系统剪贴板）">
              <Button size="small" type="text" danger icon={<DeleteOutlined />}
                onClick={() => setClipboard([])} />
            </Tooltip>
          </Space>
        )}
        <Typography.Text type="secondary" data-testid="cmd-dirty"
          className="tp-text-sm" style={{ marginLeft: "auto" }}>
          {dirty ? "有未保存修改" : "与库一致"}
        </Typography.Text>
      </div>

      {pickOn && pickedIds.length > 0 && (
        <Space size={6} style={{ marginBottom: 8 }} data-testid="cmd-batch-bar">
          <Typography.Text className="tp-text-sm" type="secondary">
            已选 {pickedIds.length} 步
          </Typography.Text>
          <Button size="small" data-testid="cmd-batch-enable" onClick={() => batchSetEnabled(true)}>
            批量启用
          </Button>
          <Button size="small" data-testid="cmd-batch-disable" onClick={() => batchSetEnabled(false)}>
            批量禁用
          </Button>
          <Button size="small" danger data-testid="cmd-batch-delete" onClick={batchDelete}>
            删除所选
          </Button>
          <Button size="small" type="text" onClick={() => setPicked(new Set())}>取消选择</Button>
        </Space>
      )}

      {saveIssues && saveIssues.length > 0 && (
        <Alert type="error" showIcon data-testid="case-save-issues" style={{ marginBottom: 8 }}
          message={"保存被拒绝：共 " + saveIssues.length + " 个命令问题（库里没动）"}
          description={
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {saveIssues.map((it, i) => (
                <li key={i} data-testid="case-save-issue">
                  <Typography.Text code>{it.code}</Typography.Text> {it.message}
                </li>
              ))}
            </ul>
          } />
      )}
      {!saveIssues && localIssues.length > 0 && (
        <Alert type="warning" showIcon data-testid="case-local-issues" style={{ marginBottom: 8 }}
          message={"本地预检发现 " + localIssues.length + " 个问题（保存会被拒）"}
          description={
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {localIssues.slice(0, 6).map((it, i) => (
                <li key={i}>第 {it.index >= 0 ? it.index + 1 : "-"} 行{" "}
                  <Typography.Text code>{it.code}</Typography.Text> {it.message}</li>
              ))}
              {localIssues.length > 6 && <li>……共 {localIssues.length} 条</li>}
            </ul>
          } />
      )}

      {/* 内滚封顶：flex:1 在页面级滚动容器里不约束高度，长列表会把整页撑高、
          把停靠调试台卷出屏幕。480 ≈ 17 行（行高约 28px），与调试台 45vh 上限同屏共存。 */}
      <div style={{ flex: 1, maxHeight: 480, overflowY: "auto", border: "1px solid var(--tp-split)", borderRadius: 6, background: "var(--tp-bg-container)" }}>
        {steps.length === 0 && (
          <Typography.Text type="secondary" style={{ display: "block", padding: 24 }}>
            还没有命令。{canUpdate ? "点「+ 添加命令」加第一条——空用例保存会被拒（零步全绿是假绿）。"
              : "这条用例还没有命令。"}
          </Typography.Text>
        )}
        {filtered.map(({ s, i }) => {
          const open = expanded === i;
          const rowIssue = localIssues.find((it) => it.index === i);
          return (
            <div key={s.id || "row" + i}>
              <div data-testid="cmd-row" data-id={s.id} data-type={s.type}
                draggable={!dragDisabled && canUpdate}
                onDragStart={(e) => { dragFrom.current = i; e.dataTransfer.effectAllowed = "move"; }}
                onDragOver={(e) => { if (dragFrom.current !== null) e.preventDefault(); }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (dragFrom.current === null || dragFrom.current === i) return;
                  // move 的 toIndex 语义（graphOps.reorder 同法）：先删后插
                  const from = dragFrom.current;
                  onChange(moveRow(steps, from, from < i ? i - 1 : i));
                  dragFrom.current = null;
                }}
                onDragEnd={() => { dragFrom.current = null; }}
                onClick={() => canUpdate && setExpanded(open ? null : i)}
                style={{ display: "flex", gap: 8, alignItems: "center", padding: "4px 10px",
                  borderBottom: "1px solid var(--tp-split)", cursor: canUpdate ? "pointer" : "default",
                  background: open ? "var(--tp-bg-hover)" : undefined,
                  opacity: rowIssue ? 0.85 : 1 }}>
                {canUpdate
                  ? (open ? <DownOutlined className="tp-text-xs" style={{ color: "var(--tp-text-3)" }} />
                    : <RightOutlined className="tp-text-xs" style={{ color: "var(--tp-text-3)" }} />)
                  : <span style={{ width: 10 }} />}
                {pickOn && (
                  <Checkbox data-testid={"cmd-select-" + s.id} checked={picked.has(s.id)}
                    onClick={(ev) => ev.stopPropagation()}
                    onChange={(ev) => togglePick(s.id, ev.target.checked)} />
                )}
                <span className="tp-text-sm" style={{ width: 28, color: "var(--tp-text-3)",
                  fontVariantNumeric: "tabular-nums" }}>
                  {i + 1}
                </span>
                <Typography.Text className="tp-text-sm" style={{ width: 80, flexShrink: 0 }}>
                  {descriptor.labels[s.type] ?? s.type}
                </Typography.Text>
                <Typography.Text className="tp-text-sm" style={{ flex: 1, minWidth: 0 }}
                  ellipsis={{ tooltip: descriptor.summary(s) }}>
                  {descriptor.summary(s)}
                </Typography.Text>
                {descriptor.toggleable && (
                  canUpdate ? (
                    <Tooltip title="步骤启停：禁用后执行时落 skip 行、不执行本步（控制命令禁用会连同其后作用域一起跳过）">
                      <Switch size="small" data-testid={"cmd-enabled-" + s.id}
                        checked={(s as unknown as { enabled?: boolean }).enabled !== false}
                        onClick={(_checked, ev) => ev.stopPropagation()}
                        onChange={(v) => toggleRowEnabled(i, v)} />
                    </Tooltip>
                  ) : ((s as unknown as { enabled?: boolean }).enabled === false) ? (
                    <Typography.Text className="tp-text-xs" type="secondary"
                      data-testid={"cmd-enabled-off-" + s.id}>已禁用</Typography.Text>
                  ) : null
                )}
                {rowIssue && (
                  <Tooltip title={rowIssue.message}>
                    <Typography.Text type="danger" className="tp-text-sm" data-testid="cmd-row-issue">
                      {rowIssue.code}
                    </Typography.Text>
                  </Tooltip>
                )}
                {canUpdate && (
                  <Dropdown menu={rowMenu(i)} trigger={["click"]}>
                    <Button size="small" type="text" data-testid={"cmd-more-" + i}
                      ref={(el) => { moreRefs.current[i] = el as HTMLElement | null; }}
                      onClick={(e) => e.stopPropagation()}>···</Button>
                  </Dropdown>
                )}
              </div>
              {open && canUpdate && (
                <div style={{ padding: "8px 12px 12px 32px", borderBottom: "1px solid var(--tp-split)",
                  background: "var(--tp-bg-hover)" }}>
                  {descriptor.renderParams(s, {
                    testIdPrefix: "cmdp-" + i,
                    onChange: (next) => onChange(updateRowAt(steps, i, next)),
                  })}
                </div>
              )}
            </div>
          );
        })}
        {canUpdate && filtered.length > 0 && (
          <Button type="dashed" block icon={<PlusOutlined />} data-testid="cmd-add-end"
            style={{ margin: 8, width: "calc(100% - 16px)" }}
            onClick={() => insertRow(steps.length - 1, descriptor.defaultAppendType)}>
            在末尾添加命令
          </Button>
        )}
      </div>

      {/* G05 分类插入面板（锚在打开它的那枚 cmd-more-N 钮下方）。挂在列表容器**外面**：
          面板里的点击沿 React 树冒泡只到本组件顶层，不会再触发行 onClick 把展开态翻掉。
          onPick 走的仍是同一个 insertRow(after, type)——「插在第 N 行后」语义零改动。 */}
      {descriptor.categories && (
        <CommandInsertMenu
          open={insertPanel !== null}
          anchor={insertPanel?.anchor ?? null}
          onClose={() => setInsertPanel(null)}
          onPick={(t) => { if (insertPanel) insertRow(insertPanel.after, t); }}
          categories={descriptor.categories}
          labels={descriptor.labels}
          descriptions={descriptor.descriptions}
          insertable={descriptor.insertable}
          testId="cmd-insert-panel"
        />
      )}
    </>
  );
}
