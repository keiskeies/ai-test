// 查看引用（F-10）：资产行菜单「查看引用」的抽屉。回答一句话——"删了它，谁会被牵连"。
//
// 宽度不自己定：一律走 DrawerShell 的 70%（计划写的 720 是 DrawerShell 统一宽度裁定
// 之前的口径，2026-12-11 业主「右侧抽屉都做成页面 70% 宽度」已覆盖它）。
//
// 数据来自 `api/references.ts` 的**前端编排**（N 条请求，不是一个聚合端点；为什么没有
// 聚合端点见那个文件的头注与 dispatch §附 A 裁定 1）。本组件因此只认一种形状：
// `ReferenceGroup[]`，每轴一条，四条句子互斥 —— 见下面的 renderGroup。
//
// 界面口径（四条，逐条对应一句真话，不许互相冒充）：
//  ① 每一轴都是**独立请求**，各自有「取到了吗」：一轴失败**不能**把整个抽屉变成 error，
//     也不能被画成「这一类没人引用它」——那是两轴里最坏的一种假话（§13.0 失败 ≠ 空）。
//     所以失败只让**那一页签**变红字，别处照常显示。
//  ② 全部适用的轴都取到了、且每一轴都是零 → 「没有被任何对象引用」（诚实口径，整句冻结）。
//     「适用的轴一条都没有」（objectType 不在词表里）说的是**我们的能力边界**，
//     走 unsupported 分支，绝不复用①那句 —— 断言「没人引用它」需要真的查过。
//  ③ 某轴 readable=false → 只报数量不报名字：后端没回的字段前端猜不出来，报名字=替人撒谎。
//     数量都没有时（total_known=false，UI/ADB 轴明细被隐瞒时后端一个数字都不给）
//     **连数字都不画**（§13.0「拿不到总数不画数字」），这时说「有引用，但你没有读权限」。
//  ④ 拿不到的轴（缺陷/评审：后端今天没有反查面）**不画页签**，也不画恒空页签。
//     「不画」是编排表决定的（`AXES` 里根本没有那两行），不是这里过滤掉空数组滤出来的。
//
// 还有一条**兜底** error 态（references-error / references-retry）：编排层自己抛了
// （不是某一轴失败 —— 那种在 `api/references.ts` 里就被包成 `fetched=false` 的组了）。
// 正常情况下到不了这里，留着是因为删掉它就只能拿一句成功的话去盖一次编程错误。
//
// data-testid 锚点（冻结）：references-empty / references-unsupported /
// references-unreadable / references-unreadable-unknown / references-axis-failed /
// references-axis-retry / references-error / references-retry /
// references-row-open / references-tab-<kind>。
// （页签上的**数字**改为可缺席：旧版恒有「（N）」，但 UI/ADB 轴的明细被后端隐瞒时
//   响应体里一个计数字段都没有，硬画就是画 0 = 谎称「没人引用」。见 tabText。）
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, Spin, Table, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import DrawerShell from "./DrawerShell";
import EmptyState from "./EmptyState";
import { fetchReferences } from "../api/references";
import type { ReferenceGroup, ReferenceItem } from "../api/references";
import { NO_DATA } from "../shared/numfmt";

/** 页签固定顺序 + 中文名。表里只列**今天真有反查面**的两轴
 *  （`api/references.ts` 的 `AXES` 同源；缺陷/评审今天没有 HTTP 反查面，
 *  等后端端点落地时同时加这里和那边的轴表，两处一起漏才是问题）。
 *  后端冒出未知 kind 时排在末尾、页签直接用原始 code（宁可生码，不可撒谎）。 */
const KIND_TABS: Array<{ kind: string; label: string }> = [
  { kind: "plan", label: "计划" },
  { kind: "scenario", label: "场景" },
];

/**
 * kind → 详情 hash 路由（「打开」新页签用，createHashRouter 下 # 前缀，
 * 先例 CaseDebugPanel.tsx 的 `href={"#/reports/" + id}`）。
 * 读权限不在这判断（subjectRoute.ts 同款边界：只管"类型→路由"）。
 * 后端将来加轴时若给不出可信的详情路由，就**不要**往这里加条目 —— 没有条目 = 不渲染
 * 「打开」，这比猜一条会 404 的路由好（宁缺毋假门，同 auto_case 当年的处置）。
 */
const HASH_BY_KIND: Record<string, string> = {
  plan: "#/plans/",
  scenario: "#/scene/",
};

function tabLabel(kind: string): string {
  return KIND_TABS.find((t) => t.kind === kind)?.label ?? kind;
}

/** 页签序：固定序在前、未知 kind 垫后。**不过滤 total** —— 与旧版的关键差别：
 *  「取到了但是零」要显示页签（那句零是后端答的真数，是有内容的回答），
 *  「没取到」也要显示（否则用户以为这一类查过了、没人引用）。
 *  只有 `total_known=false` 时页签上不带数字（拿不到总数不画数字）。 */
function orderedGroups(groups: ReferenceGroup[]): ReferenceGroup[] {
  const order = new Map(KIND_TABS.map((t, i) => [t.kind, i]));
  return groups.slice().sort(
    (a, b) => (order.get(a.kind) ?? KIND_TABS.length) - (order.get(b.kind) ?? KIND_TABS.length));
}

/** 页签上的计数：拿不到就不带括号（画 0 会说成「没人引用」，画 — 会像个坏字段，
 *  两者都不如画一个光秃秃的页签名 —— 数字缺席本身就是「我们没拿到数」的口径）。 */
function tabText(g: ReferenceGroup): string {
  const base = tabLabel(g.kind);
  if (!g.fetched || !g.total_known || g.total === null) return base;
  return `${base}（${g.total}）`;
}

/**
 * 列 = 后端**真的返回**的字段。计划 F-10 设想的「状态 / 所属项目 / 最近执行」三列，
 * 三条端点一个都不返回（`scenario/schemas.py` `ScenarioReferenceItem`、
 * `ui_test/schemas.py` `ScenarioRefItem`、`testplan/schemas.py` `PlanRefItem` 逐字核对：
 * 只有 id / name / step_keys）⇒ 一列都不编，也不在前端填假值。
 * 「命中步骤」是场景轴唯一的附加信息：step_keys 是画布节点 key（uuid 形状，
 * `scenario/services.py:_scan_refs` 取的是 `node.key`），摊给用户看是噪音，
 * 所以只报**命中几步**——这个数来自响应里那个数组本身，不是编的计数。
 */
function columnsFor(kind: string): ColumnsType<ReferenceItem> {
  const prefix = HASH_BY_KIND[kind];
  const cols: ColumnsType<ReferenceItem> = [
    // 名称列 ellipsis：70% 抽屉里名字长起来没边，挤爆比省略更糟（§13.0 列宽条）。
    { title: "名称", dataIndex: "name", key: "name", ellipsis: true },
    {
      title: "命中步骤", key: "steps", width: 110,
      render: (_: unknown, r: ReferenceItem) => (r.step_keys.length
        ? `命中 ${r.step_keys.length} 步`
        : <Typography.Text type="secondary">{NO_DATA}</Typography.Text>),
    },
  ];
  if (!prefix) return cols;
  // 操作列 96（§13.0 key:"ops" ≤120）：只有一个「打开」，没有第二按钮，所以不进 ⋯。
  cols.push({
    title: "", key: "ops", width: 96,
    render: (_: unknown, r: ReferenceItem) => (
      <Button type="link" size="small" data-testid="references-row-open"
        // 新页签打开（F-10「操作（"打开"新页签）」）；rel=noopener 防新页 reverse-tabnabbing。
        href={prefix + encodeURIComponent(r.id)} target="_blank" rel="noopener noreferrer">
        打开
      </Button>
    ),
  });
  return cols;
}

export interface ReferencesDrawerProps {
  open: boolean;
  onClose: () => void;
  /** 被查询对象的类型/id（后端 subject_type 口径，抽屉不解释它的含义）。 */
  objectType: string;
  objectId: string;
  /** 引用查询全部按项目查（六条端点的 In 模型第一个字段都是 project_id）。
   *  由调用方从项目上下文取 —— 编排层不猜「当前项目」，抽屉也不越界去读全局状态。 */
  projectId: string;
  /** 可选：标题下补一句"看的是谁"，用户在多个抽屉间切换时不至于是盲的。 */
  objectName?: string;
}

type Phase =
  | { st: "loading" }
  /** 编排层**自己**抛了（不是某一轴请求失败 —— 那种已经被包成 `fetched=false` 的组）。
   *  到这层的只有编排表自相矛盾之类的编程错误；那时「没加载出来」才是诚实的一句话，
   *  所以这条分支留着，不因为「正常情况下到不了」就删掉 —— 删了就只能拿一句假话说成功。 */
  | { st: "error" }
  | { st: "ok"; groups: ReferenceGroup[]; unsupported: boolean };

export default function ReferencesDrawer({ open, onClose, objectType, objectId, projectId, objectName }: ReferencesDrawerProps) {
  const [phase, setPhase] = useState<Phase>({ st: "loading" });
  const [activeKind, setActiveKind] = useState<string | null>(null);
  // 自增序号：快速切换对象（A 的请求还在飞就点开 B）时，A 的回包必须作废，
  // 否则 B 的抽屉里装的是 A 的引用——数据串页比加载慢恶劣得多。
  const seq = useRef(0);

  const load = useCallback(() => {
    const my = ++seq.current;
    setPhase({ st: "loading" });
    fetchReferences(objectType, objectId, projectId)
      .then((out) => {
        if (my !== seq.current) return;
        const groups = Array.isArray(out?.groups) ? out.groups : [];
        setPhase({ st: "ok", groups, unsupported: out?.unsupported === true });
        // 打开时停在第一个页签（F-10 流程条）；之后的手动切换不被回包打断。
        const first = orderedGroups(groups)[0];
        setActiveKind(first ? first.kind : null);
      })
      // 编排层已把每一轴包成 group（单轴失败带 fetched=false），到这里还抛只可能是
      // 编排表自相矛盾之类的编程错误 —— 那时说「没加载出来」才是诚实的。
      .catch(() => { if (my === seq.current) setPhase({ st: "error" }); });
  }, [objectType, objectId, projectId]);

  useEffect(() => {
    if (!open) return;
    load();
  }, [open, load]);

  const shown = phase.st === "ok" ? orderedGroups(phase.groups) : [];
  // 一条可查的轴都没有 = 和「objectType 不在词表里」同一句真话（我们没问过任何人），
  // 所以共用 unsupported 分支，不复用②那句「没有被任何对象引用」。
  const cannotAsk = phase.st === "ok" && (phase.unsupported || shown.length === 0);
  // 「一条引用都没有」= 真的发过请求 且 每一轴都取到了 且 **每一轴都报得出零**。
  // 两个条件缺一不可：
  //  · 任一轴没取到时不成立 —— 那时说「这一轴没取到」，不说「没人引用它」。
  //  · 任一轴**报不出数**时也不成立（total_known=false 只出现在明细被隐瞒时，
  //    而后端的条件是「确实有引用才隐瞒」—— `testplan/services.py:_plan_ref_groups`
  //    的 `details_hidden = not may_see and any(g.count ...)`，UI 轴同理）。
  //    把「不知道」算进「是零」，就会对着一个正被引用的对象说「没有被任何对象引用」，
  //    正是本批要治的那种病。
  const allZero = shown.length > 0 && shown.every((g) => g.fetched && g.total_known && g.total === 0);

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
      ) : cannotAsk ? (
        // 与「没有被任何对象引用」严格分开：这句说的是**我们查不了这类对象**。
        // 两种成因同一个结论：一条请求都没发过（objectType 不在后端 subject_type 词表里，
        // 见 `api/references.ts` 的六值；或轴表里这一类压根没有适用的轴），
        // 所以没有资格对这批数据下「没人引用」的结论。
        // 用 Alert 而不是 EmptyState：这不是「一个还没装数据的空视图」，而是「这一块
        // 的能力边界声明」——它没有任何后续动作可给，而 EmptyState 的规范恰恰要求把手
        // （emptyStateActions 门），硬套就是往 55 的棘轮上添一笔真债。
        <Alert type="info" showIcon data-testid="references-unsupported"
          message="暂不支持查询这类对象的引用"
          description="引用关系要由被引用的那一侧回答。这类对象目前没有可查询的反查面，我们没有替它下结论。" />
      ) : allZero ? (
        // 诚实口径整句冻结：它说的是数据口径（真的零引用），不是引导话术。
        //
        // 这一站**不带把手，是明知故犯**，理由要写在这里（门的账：`emptyStateActions`
        // 基线，基线只准由人改）：EmptyState 的规范是「空态自带主行动」，而这一格给不出
        // 任何动作 —— 「没有被任何对象引用」是反查的**结论**，世界上不存在「补一条引用」
        // 这个按钮。与本文件 :196 的 `cannotAsk` 不同：那一格连请求都没发过，说的是**我们
        // 能不能查**，所以它走 Alert（不是空视图）；这一格是查完之后的答案，EmptyState 的
        // `empty`（真的没有数据）才是语义正确的壳。**把它改成 Alert 去过棘轮是化妆改动**
        // ——债还在盘上，只是扫描器看不见了，正是门自己的注释点名要防的那件事。
        <EmptyState variant="first" testId="references-empty" title="没有被任何对象引用" />
      ) : (
        <div data-testid="references-tabs">
          {/* Tabs 手工画按钮条而不是 antd Tabs：页签是死数据（两轴），antd Tabs 的
              ink-bar 动画与滚动条在 jsdom 里量不到、在生产里对这两行毫无增益。 */}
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
                {tabText(g)}
              </button>
            ))}
          </div>
          {shown.filter((g) => g.kind === activeKind).map((g) => renderGroup(g, load))}
        </div>
      )}
    </DrawerShell>
  );
}

/** 一个页签的内容。四个分支按「这一轴的请求成功没有」优先分叉：
 *  失败/无权限/无数/有数 是四句不同的话，任何两句都不许合并成一句含糊的「暂无」。 */
function renderGroup(g: ReferenceGroup, retry: () => void) {
  if (!g.fetched) {
    // 单轴失败：只说这一轴没取到，并给重试。绝不写「没有被引用」。
    // 缺位名只有后端答了才说（details.perm 是契约字段），没答就不部位名。
    const permSentence = g.failure === "perm"
      ? (g.perm ? `这一轴需要「${g.perm}」权限，你当前没有这个位。` : "这一轴你没有查看权限。")
      : "网络或服务异常。";
    return (
      <Alert key={g.kind} type="error" showIcon
        data-testid="references-axis-failed"
        message={`${tabLabel(g.kind)}这一轴没取到`}
        description={permSentence + " 没取到不等于没有引用——点「重试」再取一次。"}
        action={<Button size="small" data-testid="references-axis-retry" onClick={retry}>重试</Button>} />
    );
  }
  if (!g.readable) {
    // 明细被隐瞒：名字一个都不出现（后端没给，出现哪个都是编的）。
    if (g.total_known && g.total !== null) {
      // N 来自后端 total（服务端真数，§13.0 数字口径）。
      return <EmptyState key={g.kind} variant="locked" testId="references-unreadable"
        title={`有 ${g.total} 个对象引用它，你没有读权限`} />;
    }
    // 连数都没有（UI/ADB 轴的响应体里根本没有计数字段，只有内部批量件才有）：
    // 一个数字都不画 —— 「拿不到总数不画数字」。
    return <EmptyState key={g.kind} variant="locked" testId="references-unreadable-unknown"
      title="有对象引用它，你没有读权限"
      desc="这一轴只在我们能说出名字时给出数量；你看不见名字时它一个数字都不报，我们也不猜。" />;
  }
  if ((g.total ?? 0) === 0) {
    // 这一轴取到了、可读、答案是零：说清是**哪一类**没有，而不是笼统一句「没被引用」。
    // 用一行结果文字而不是 EmptyState：这是**后端答出来的结果**，不是「视图还空着」。
    // EmptyState 的规范要它自带把手（emptyStateActions 门 + 55 的棘轮），而"没有计划
    // 引用它"确实没有任何后续动作 —— 造一个把手才是给门交税、给用户添噪音。
    return (
      <Typography.Text key={g.kind} type="secondary"
        data-testid={"references-axis-empty-" + g.kind}>
        没有{tabLabel(g.kind)}引用它
      </Typography.Text>
    );
  }
  return (
    <Table<ReferenceItem>
      key={g.kind}
      size="small"
      rowKey="id"
      columns={columnsFor(g.kind)}
      dataSource={g.items ?? []}
      pagination={false}
    />
  );
}
