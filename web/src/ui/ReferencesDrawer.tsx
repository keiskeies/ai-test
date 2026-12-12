// 查看引用（F-10）：资产行菜单「查看引用」的抽屉。回答一句话——"删了它，谁会被牵连"。
//
// 宽度不自己定：一律走 DrawerShell 的 70%（计划写的 720 是 DrawerShell 统一宽度裁定
// 之前的口径，2026-12-11 业主「右侧抽屉都做成页面 70% 宽度」已覆盖它）。
//
// 三态口径（互斥，不许混）：
//  ① 全组皆空 → 「没有被任何对象引用」（诚实口径，一字不动）；
//  ② 某组 readable=false → 只报数量不报名字：「有 N 个对象引用它，你没有读权限」——
//     后端不回的字段前端猜不出来，报名字等于替人撒谎；
//  ③ 请求失败 → EmptyState variant="error" + 重试（§13.0 空态三态，失败≠空）。
//
// data-testid 锚点（冻结）：references-empty / references-unreadable /
// references-error / references-retry / references-row-open / references-tab-<kind>。
import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Spin, Table, Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import DrawerShell from "./DrawerShell";
import EmptyState from "./EmptyState";
import { fetchReferences } from "../api/references";
import type { ReferenceGroup, ReferenceItem } from "../api/references";
import { vocabMeta, STATUSES } from "../shared/runVocab";
import { fmtTime } from "../shared/timefmt";
import { NO_DATA } from "../shared/numfmt";

/** 页签固定顺序 + 中文名（计划 F-10 原文的五类）。后端冒出未知 kind 时排在末尾、
 *  页签直接用原始 code（宁可生码，不可撒谎）。 */
const KIND_TABS: Array<{ kind: string; label: string }> = [
  { kind: "plan", label: "计划" },
  { kind: "scenario", label: "场景" },
  { kind: "auto_case", label: "自动化用例" },
  { kind: "review", label: "评审" },
  { kind: "defect", label: "缺陷" },
];

/**
 * kind → 详情 hash 路由（「打开」新页签用，createHashRouter 下 # 前缀，
 * 先例 CaseDebugPanel.tsx 的 `href={"#/reports/" + id}`）。
 * auto_case **不在表里**：契约的 items 没有 ui/adb 子类型字段，链接指向哪条路由
 * 是猜——猜错的门比没有门更糟，这一类的「打开」整个不渲染。
 * 读权限不在这判断（subjectRoute.ts 同款边界：只管"类型→路由"）。
 */
const HASH_BY_KIND: Record<string, string> = {
  plan: "#/plans/",
  scenario: "#/scene/",
  review: "#/reviews/",
  defect: "#/defects/",
};

function tabLabel(kind: string): string {
  return KIND_TABS.find((t) => t.kind === kind)?.label ?? kind;
}

/** 固定五类在前、未知 kind 垫后，同序过滤空组（total=0 的页签不显示）。 */
function visibleGroups(groups: ReferenceGroup[]): ReferenceGroup[] {
  const order = new Map(KIND_TABS.map((t, i) => [t.kind, i]));
  return groups
    .filter((g) => g.total > 0)
    .slice()
    .sort((a, b) => (order.get(a.kind) ?? KIND_TABS.length) - (order.get(b.kind) ?? KIND_TABS.length));
}

const COLUMNS: ColumnsType<ReferenceItem> = [
  // 名称列 ellipsis：70% 抽屉里项目名长起来没边，挤爆比省略更糟（§13.0 列宽条）。
  { title: "名称", dataIndex: "name", key: "name", ellipsis: true, width: 220 },
  { title: "状态", dataIndex: "status", key: "status", width: 96, render: (v: string) => {
      // 引用方跨五个域，状态词表并不全同（执行域七态之外一律生码，不加私表）。
      const m = vocabMeta(STATUSES, v);
      return <Tag color={m.color}>{m.label}</Tag>;
    } },
  { title: "所属项目", dataIndex: "project_name", key: "project", ellipsis: true, width: 150,
    render: (v: string | null) => v ?? NO_DATA },
  { title: "最近执行", key: "lastRun", width: 150, render: (_, r) => {
      if (!r.last_run) return <Typography.Text type="secondary">{NO_DATA}</Typography.Text>;
      const m = vocabMeta(STATUSES, r.last_run.status);
      const at = fmtTime(r.last_run.at, { seconds: false });
      // 「没跑过」与「跑过但时刻没带回来」是两句真话，各自有哨兵，不合并成 —。
      return <span>{m.label}{at ? <Typography.Text type="secondary"> · {at}</Typography.Text> : ""}</span>;
    } },
];

/** 数据列 + 操作列。操作列的「打开」要按组现绑：items 契约里没有子类型字段，
 *  能不能给链接只取决于**这一组**的 kind（auto_case 无链，见 HASH_BY_KIND 注释）。 */
function columnsFor(kind: string): ColumnsType<ReferenceItem> {
  const prefix = HASH_BY_KIND[kind];
  return [
    ...COLUMNS,
    // 操作列 96（§13.0）：只有一个「打开」，没有第二按钮，所以不进 ⋯。
    { title: "", key: "ops", width: 96, render: (_: unknown, r: ReferenceItem) => (
      !prefix ? null : (
        <Button type="link" size="small" data-testid="references-row-open"
          // 新页签打开（F-10「操作（"打开"新页签）」）；rel=noopener 防新页 reverse-tabnabbing。
          href={prefix + encodeURIComponent(r.id)} target="_blank" rel="noopener noreferrer">
          打开
        </Button>
      )
    ) },
  ];
}

export interface ReferencesDrawerProps {
  open: boolean;
  onClose: () => void;
  /** 被查询对象的类型/id（后端 object_type 口径，抽屉不解释它的含义）。 */
  objectType: string;
  objectId: string;
  /** 可选：标题下补一句"看的是谁"，用户在多个抽屉间切换时不至于是盲的。 */
  objectName?: string;
}

type Phase = { st: "loading" } | { st: "error" } | { st: "ok"; groups: ReferenceGroup[] };

export default function ReferencesDrawer({ open, onClose, objectType, objectId, objectName }: ReferencesDrawerProps) {
  const [phase, setPhase] = useState<Phase>({ st: "loading" });
  const [activeKind, setActiveKind] = useState<string | null>(null);
  // 自增序号：快速切换对象（A 的请求还在飞就点开 B）时，A 的回包必须作废，
  // 否则 B 的抽屉里装的是 A 的引用——数据串页比加载慢恶劣得多。
  const seq = useRef(0);

  const load = useCallback(() => {
    const my = ++seq.current;
    setPhase({ st: "loading" });
    fetchReferences(objectType, objectId)
      .then((out) => {
        if (my !== seq.current) return;
        const groups = Array.isArray(out?.groups) ? out.groups : [];
        setPhase({ st: "ok", groups });
        // 打开时停在第一个有内容的页签（F-10 流程条）；之后的手动切换不被回包打断。
        const first = visibleGroups(groups)[0];
        setActiveKind(first ? first.kind : null);
      })
      .catch(() => { if (my === seq.current) setPhase({ st: "error" }); });
  }, [objectType, objectId]);

  useEffect(() => {
    if (!open) return;
    load();
  }, [open, load]);

  const shown = phase.st === "ok" ? visibleGroups(phase.groups) : [];

  return (
    <DrawerShell open={open} onClose={onClose} title="查看引用"
      desc={objectName ? `对象「${objectName}」正被谁引用；关闭后回到列表，筛选与页码不变。` : undefined}>
      {phase.st === "loading" ? (
        <div style={{ padding: 40, textAlign: "center" }} data-testid="references-loading">
          <Spin />
        </div>
      ) : phase.st === "error" ? (
        // 诚实条款：这句必须含「下一步能做什么」（§13.0 文案条）。
        <EmptyState variant="error" testId="references-error"
          title="引用信息没加载出来"
          desc="网络或服务异常。点「重试」再取一次；持续失败请刷新页面，确认登录没有过期。"
          primary={<Button type="primary" data-testid="references-retry" onClick={load}>重试</Button>} />
      ) : shown.length === 0 ? (
        // 诚实口径整句冻结：它说的是数据口径（真的零引用），不是引导话术。
        <EmptyState variant="first" testId="references-empty" title="没有被任何对象引用" />
      ) : (
        <div data-testid="references-tabs">
          {/* Tabs 手工画按钮条而不是 antd Tabs：五个页签是死数据，antd Tabs 的
              ink-bar 动画与滚动条在 jsdom 里量不到、在生产里对这五行毫无增益。 */}
          <div role="tablist" style={{ display: "flex", gap: 4, borderBottom: "1px solid var(--tp-border-default, #e5e6eb)", marginBottom: 12 }}>
            {shown.map((g) => (
              <button
                key={g.kind}
                role="tab"
                type="button"
                aria-selected={activeKind === g.kind}
                data-testid={"references-tab-" + g.kind}
                onClick={() => setActiveKind(g.kind)}
                style={{
                  border: 0, background: "none", cursor: "pointer", padding: "6px 12px",
                  fontWeight: activeKind === g.kind ? 600 : 400,
                  color: activeKind === g.kind ? "var(--tp-brand, #1664ff)" : undefined,
                  borderBottom: activeKind === g.kind ? "2px solid var(--tp-brand, #1664ff)" : "2px solid transparent",
                }}
              >
                {tabLabel(g.kind)}（{g.total}）
              </button>
            ))}
          </div>
          {shown.filter((g) => g.kind === activeKind).map((g) => (
            g.readable ? (
              <Table<ReferenceItem>
                key={g.kind}
                size="small"
                rowKey="id"
                columns={columnsFor(g.kind)}
                dataSource={g.items ?? []}
                pagination={false}
              />
            ) : (
              // 不可读组：只报数量。句子里 N 来自后端 total（服务端真数，§13.0 数字口径），
              // 名字一个都不出现——后端没给，出现哪个都是编的。
              <EmptyState key={g.kind} variant="locked" testId="references-unreadable"
                title={`有 ${g.total} 个对象引用它，你没有读权限`} />
            )
          ))}
        </div>
      )}
    </DrawerShell>
  );
}
