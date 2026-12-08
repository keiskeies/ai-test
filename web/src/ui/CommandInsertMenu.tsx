// G05 插入面板：按 COMMAND_CATEGORIES 的 7 分类分组、可折叠、可搜索的命令选择面板。
// 分类归属只读外部传入的 categories（唯一真值是 ui/commands.ts 的 COMMAND_CATEGORIES，
// 本件不许自带第二张映射表——parity 门钉这一点）。被拦类型（BLOCKED_1C → insertable
// 过滤）不进面板：插进去就是一条存不了的命令（§13 纪律 1），与工具条下拉同一张表。
// 浮层用 ui/AnchorMenu（D291：按触发按钮 rect 定位，Esc/遮罩/滚动关闭），面板自身只出
// 内容。显式滚动容器（maxHeight + overflowY）——jsdom 没有排版引擎，版式要靠这里的
// 声明读得出来，不靠「测试绿」。键盘可达性：分类头与命令行都是原生 button，
// 分类头带 aria-expanded，搜索框 autoFocus，Esc 关面板由 AnchorMenu 的 window 监听兜底。
// 空搜索结果走 ui/EmptyState（filtered + primary「清空搜索」），不裸奔 antd Empty。
import { useMemo, useState } from "react";
import { Button, Input, Typography } from "antd";
import { DownOutlined, RightOutlined, SearchOutlined } from "./icons";
import AnchorMenu from "./AnchorMenu";
import EmptyState from "./EmptyState";

export interface CommandCategory {
  key: string;
  label: string;
  types: readonly string[];
}

export interface CommandInsertMenuProps {
  open: boolean;
  /** 触发「在这一行后插入…」的那枚行菜单钮；面板从它下方展开。 */
  anchor: HTMLElement | null;
  onClose: () => void;
  onPick: (type: string) => void;
  /** 7 分类表——必须来自 ui/commands.COMMAND_CATEGORIES，不许在这里另写一份。 */
  categories: readonly CommandCategory[];
  /** type → 中文名（LABELS）。 */
  labels: Record<string, string>;
  /** type → 一句话说明（COMMAND_HINTS，缺项回落只显示命令名）。 */
  descriptions?: Record<string, string>;
  /** 可插入类型集合（与工具条同一张表；面板滤掉 categories 里不在其中的类型）。 */
  insertable: readonly string[];
  testId: string;
}

export default function CommandInsertMenu({
  open, anchor, onClose, onPick, categories, labels, descriptions, insertable, testId,
}: CommandInsertMenuProps) {
  const [q, setQ] = useState("");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const kw = q.trim().toLowerCase();

  const groups = useMemo(() => {
    const allow = new Set(insertable);
    return categories
      .map((cat) => ({
        key: cat.key,
        label: cat.label,
        types: cat.types.filter((t) => allow.has(t))
          .filter((t) => kw === ""
            || (labels[t] ?? t).toLowerCase().includes(kw)
            || t.toLowerCase().includes(kw)
            || (descriptions?.[t] ?? "").toLowerCase().includes(kw)),
      }))
      // 搜索态把零命中组整体收起（空组不可能命中，画出来是噪音）；非搜索态保留空条目
      // ——「分类存在、暂无命令」是 COMMAND_CATEGORIES 注释里的诚实口径，不许静默蒸发。
      .filter((c) => kw !== "" ? c.types.length > 0 : true);
  }, [categories, insertable, labels, descriptions, kw]);

  const matched = groups.some((g) => g.types.length > 0);

  return (
    <AnchorMenu open={open} anchor={anchor} onClose={onClose} testId={testId} minWidth={300}>
      <div style={{ width: 292 }}>
        <Input data-testid={testId + "-search"} size="small" autoFocus allowClear
          placeholder="搜命令名 / 类型 / 说明" prefix={<SearchOutlined />}
          value={q} onChange={(e) => setQ(e.target.value)} />
        {/* 显式滚动容器：面板高度封顶，分类再多也不把浮层撑出视口（jsdom 量不了排版，
            这句 style 就是排版契约的声明位）。 */}
        <div data-testid={testId + "-list"}
          style={{ maxHeight: 300, overflowY: "auto", margin: "6px -4px 0" }}>
          {kw !== "" && !matched && (
            <EmptyState variant="filtered" compact testId={testId + "-empty"}
              title={"没有匹配「" + q.trim() + "」的命令"}
              primary={<Button size="small" onClick={() => setQ("")}>清空搜索</Button>} />
          )}
          {groups.map((g) => {
            const folded = kw === "" && !!collapsed[g.key];
            return (
              <div key={g.key}>
                <button type="button" data-testid={testId + "-cat-" + g.key}
                  aria-expanded={!folded} onClick={() => setCollapsed((m) => ({ ...m, [g.key]: !m[g.key] }))}
                  style={{ display: "flex", alignItems: "center", gap: 4, width: "100%",
                    padding: "3px 6px", background: "none", border: "none", cursor: "pointer",
                    color: "var(--tp-text-3)" }}>
                  {folded
                    ? <RightOutlined className="tp-text-xs" />
                    : <DownOutlined className="tp-text-xs" />}
                  <Typography.Text className="tp-text-xs" strong>
                    {g.label}（{g.types.length}）
                  </Typography.Text>
                </button>
                {!folded && g.types.length === 0 && (
                  <Typography.Text type="secondary" className="tp-text-xs"
                    style={{ display: "block", padding: "2px 6px 4px 22px" }}>
                    暂无命令
                  </Typography.Text>
                )}
                {!folded && g.types.map((t) => (
                  <button key={t} type="button" data-testid={testId + "-cmd-" + t}
                    title={descriptions?.[t]}
                    onClick={() => { onPick(t); onClose(); }}
                    style={{ display: "flex", flexDirection: "column", alignItems: "flex-start",
                      gap: 0, width: "100%", padding: "3px 6px 3px 22px", background: "none",
                      border: "none", cursor: "pointer", textAlign: "left" }}>
                    <Typography.Text className="tp-text-sm">{labels[t] ?? t}</Typography.Text>
                    {descriptions?.[t] && (
                      <Typography.Text type="secondary" className="tp-text-xs" ellipsis>
                        {descriptions[t]}
                      </Typography.Text>
                    )}
                  </button>
                ))}
              </div>
            );
          })}
        </div>
      </div>
    </AnchorMenu>
  );
}
