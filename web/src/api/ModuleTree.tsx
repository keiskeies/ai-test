// 接口模块树（§11.4.2 左栏 208）：树 + 计数 + 悬停动作 + 回收站切换。
// 数据由父组件加载（列表要共用同一棵树做子树过滤）；这里只管展示与变更动作。
//
// 2026-12-02 按 MeterSphere 的模块面板整体复刻：
//   · 顶栏三件：协议标识（HTTP）/ 搜索 + 更多操作（连体）；D732 起去掉「接口模块」分区标签，
//     更多操作是「更多操作 + 尖角 chevron」的文字钮（与 MS ApiModuleHeader 同形）；
//   · 回收站是树外的第一行（垃圾桶图标 + 计数），不再是标题栏里的一枚图标钮；
//   · 模块行 = 文件夹图标 + 名称 + 右对齐紫色计数，悬停时右侧长出「重命名 / 新建子模块 /
//     删除」三枚蓝色动作（MS 就是这样，计数被三枚钮顶到左边）；
//   · 选中行只铺一层 --tp-bg-hover 底色，不做绿色选中态——这是 MS 的读法。
// 不做的（不是漏）：「未分组接口」没有线协议入口（api_test/schemas.py:240 明确不为
// module_id IS NULL 造哨兵）。D399 起协议下拉由父页传 onProtocolChange 才出现；
// 未上线协议从 /api-protocols 拿到 enabled=false，置灰并显示批次——不画假控件。
import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { Button, Dropdown, Input, Modal, Select, Tag, Tooltip, Tree, Typography, message } from "antd";
import {
  ArrowDownOutlined, ArrowUpOutlined, BoxesOutlined, DeleteOutlined, DownOutlined, EditOutlined, FolderClosedOutlined,
  MoreOutlined, PlusCircleOutlined, PlusOutlined, SearchOutlined, UndoOutlined,
} from "../ui/icons";
import { patch, post } from "../api/client";
import { purgeDetachedClauses, type PurgeReceipt } from "../shared/moduleTree";
import ModalShell from "../ui/ModalShell";
import EmptyState from "../ui/EmptyState";
import ScrollArea from "../ui/ScrollArea";

export interface ModNode {
  id: string; parent_id: string | null; name: string; sort: number;
  status: string; count: number; children: ModNode[];
  // D423：UI 模块树独有的分项计数（schema.d.ts UiModuleNode 同名字段，后端把
  // count = element_count + case_count 合成好后一并下发）。可选——其余调用方的
  // 归一函数不产出这两项；只有 UI 两页（uiCases/uiElements）的本地包装会带上。
  element_count?: number;
  case_count?: number;
}

/** 徽标可读的计数键（D423）：默认 count（合成口径），也可选分项键。 */
export type ModCountKey = "count" | "element_count" | "case_count";

interface Props {
  projectId: string;
  tree: ModNode[];
  recycled: ModNode[];
  inRecycled: boolean;
  onToggleRecycled: (v: boolean) => void;
  selected: string | null;       // null = 全部
  onSelect: (id: string | null) => void;
  onChanged: () => void;         // 变更后父组件重拉树 + 列表
  canManage: boolean;            // api:def:delete 同位（MEMBER 无 *:delete 天然禁）
  canCreate: boolean;
  // 场景模块树（1B T17）复用本组件：交互约定完全一致，只有端点前缀与文案名词不同。
  // 全部可选且默认 = 接口模块原行为，api.tsx 一行不用改。
  apiBase?: string;              // 默认 "/api-modules"；场景传 "/scenario-modules"
  allLabel?: string;             // 默认「全部接口」
  noun?: string;                 // 删除/彻底删除文案里的资产名词，默认「接口」
  // 徽标数字口径的悬停说明（R122）。三棵树的 count 都是 group_by(module_id) 的**直属**
  // 计数，而 UI 树那份还把「用例」也算进去（ui_test/module_services.py:100）——于是元素库
  // 里出现过「徽标写 5、列表只有 4 行」的真冲突（演示项目：4 元素 + 1 用例）。
  // D423 之后这类冲突的**修法**是 countKey（各页读本页资产的键），tooltip 只负责说清
  // "这个数数的是什么"，不再负责替自相矛盾的数字打圆场——业主裁定「解释不等于修好」。
  countTip?: string;
  // D423：徽标读哪个计数键。默认 "count"（合成口径 = 后端算好的总数），所有既有
  // 调用方（api/scenes/adbCases/files/caseReviews/functionalCases）一字不改。
  // UI 用例页传 "case_count"、UI 元素库页传 "element_count"：UI 树的 count 是
  // 「元素+用例」合成数，而这两页的列表各只有一种资产——父行「全部」读列表 total
  // （纯本页资产数）、子行读合成数，同一棵树两把尺子（业主实测：根行 3、子行 12）。
  // 业主裁定「tooltip 解释不算修」，父子必须同键、且键必须是本页资产。
  // 选了这个键后，徽标、sumCount、「全部」行的自算合计三处同源（见下 total 的 ?? 链），
  // 缺键节点按 0 算（ModNode 的可选字段；不造假数据，后端没给就是 0）。
  countKey?: ModCountKey;
  // 可选：本页模块回收是「非空拒绝」而不是「资产转未分类」时，用这句话替换默认承诺，
  // 免得确认框说「资产不会删」而后端回 409（假承诺）。默认 undefined = 沿用原行为。
  deleteHint?: string;
  // 回执里的计数键（文件库目录回执叫 purged_folders；其余树叫 purged_modules）
  purgeCountKey?: "purged_modules" | "purged_folders";
  // 第二十六轮：父页取树失败时把错传进来。三棵树的数据都由父组件加载，失败时
  // recycled 停在初始 [] —— 空回收站那一句「回收站是空的」于是是**故障**说的，
  // 不是数据库说的（父页刷新失败刻意不清行，但首屏就挂时无行可清，只剩这句假话）。
  // 可选且默认 undefined = 沿用原行为，没传的调用方一字不改。
  loadError?: string | null;
  // D303：「未分类」入口。后端列表早有 unfiled_only（ui_test/adb_test 的 *CaseListIn），
  // 前端此前零使用=端点存在而界面没有入口。传了才画这一行（默认不画，老调用方一字不改）；
  // 计数由父页给（只有它知道「未分类」这个视图的 total），不知道就传 null 不画徽标。
  unfiledLabel?: string;
  unfiledCount?: number | null;
  unfiledSelected?: boolean;
  onSelectUnfiled?: () => void;
  // 「全部」行右侧的计数。默认 = 树内直属计数之和（+ 未分类计数，如果父页给了）；
  // 父页有更准的 total（例如列表未筛选时的 total）时传进来覆盖它。
  // D423 注意：countKey 生效时这条覆盖链被跳过（见 render 里 total 的 ?? 链）——
  // 树自算才能保住「根 = Σ子（同键）+ 未分类」的同口径不变量。
  totalCount?: number | null;
  // D399：协议筛选。只有传了 onProtocolChange 的接口页才画协议控件——
  // 场景/UI/功能用例/文件等复用方跟 HTTP 协议毫无关系，画一个静态「HTTP」框
  // 在那儿是硬塞的接口域概念（业主点名）。没传 = 顶栏不出现这一格。
  // protocolOptions 由父页从 /api-protocols 取，enabled=false 的项置灰并显示批次。
  protocol?: string | null;
  protocolOptions?: { value: string; label: string; enabled: boolean; batch: string }[];
  onProtocolChange?: (v: string | null) => void;
  /** 0134：模块移动（改父级，PATCH parent_id）与同级排序（POST {apiBase}/sort）。
   *  默认关——只有后端真有 /sort 与业务确需的两棵树（UI 模块树）打开，老调用方零变化。 */
  allowMove?: boolean;
  allowSort?: boolean;
  // D1062：功能用例左树顶部的「公共用例库 (N)」入口（对齐 MS TestCaseNodeTree 的
  // module-public-button）。只有传了 onPublic 的调用方才画——老调用方一字不改。
  // 计数由父页给（它才知道公共库列表的 total）；拿不到/未取到传 null，不画数字。
  publicLabel?: string;
  publicCount?: number | null;
  onPublic?: () => void;
}

/** 树内按父级找兄弟（排序用）：返回兄弟数组与命中下标；找不到 = null。 */
function siblingsOf(ns: ModNode[], id: string): { sibs: ModNode[]; idx: number } | null {
  const walk = (list: ModNode[]): { sibs: ModNode[]; idx: number } | null => {
    const i = list.findIndex((n) => n.id === id);
    if (i >= 0) return { sibs: list, idx: i };
    for (const n of list) {
      const hit = walk(n.children);
      if (hit) return hit;
    }
    return null;
  };
  return walk(ns);
}

/** 树 → 下拉候选（全路径 A / B），跳过 exclude 节点的整棵子树（移动时不能选自己/子孙）。 */
function parentOptions(ns: ModNode[], excludeId: string | null): { value: string; label: string }[] {
  const skip = new Set<string>();
  const collect = (n: ModNode): void => { skip.add(n.id); n.children.forEach(collect); };
  const find = (list: ModNode[]): ModNode | null => {
    for (const n of list) {
      if (n.id === excludeId) return n;
      const hit = find(n.children);
      if (hit) return hit;
    }
    return null;
  };
  if (excludeId) {
    const hit = find(ns);
    if (hit) collect(hit);
  }
  const out: { value: string; label: string }[] = [{ value: "__root__", label: "根目录" }];
  const walk = (list: ModNode[], prefix: string): void => {
    for (const n of list) {
      if (skip.has(n.id)) continue;
      const label = prefix ? prefix + " / " + n.name : n.name;
      out.push({ value: n.id, label });
      walk(n.children, label);
    }
  };
  walk(ns, "");
  return out;
}

type Prompt = { kind: "root" | "child" | "rename"; parent: string | null; name: string; id?: string };

interface TreeNode { key: string; title: ReactNode; children?: TreeNode[] }

/** 整棵树的 key 集合（首次自动展开用）。 */
function allKeys(ns: ModNode[]): string[] {
  return ns.flatMap((n) => [n.id, ...allKeys(n.children)]);
}

/** 节点在指定口径键上的计数；缺键（非 UI 树 / 后端没给）按 0 算，不造假数据。 */
function nodeCount(n: ModNode, key: ModCountKey): number {
  return n[key] ?? 0;
}

/** 树内直属计数之和：与徽标同一口径同键（D423——sumCount 必须跟着 countKey 走，
 *  否则「全部」行按 A 键、子行徽标按 B 键，就又是业主点名要修的「一棵树两把尺子」）。
 *  不含未分类，未分类由父页单独给。 */
function sumCount(ns: ModNode[], key: ModCountKey): number {
  return ns.reduce((acc, n) => acc + nodeCount(n, key) + sumCount(n.children, key), 0);
}

/** 搜索过滤：名字命中就整棵留下；否则只留下有命中的子孙（祖先必须留，否则匹配行无处可挂）。 */
function filterTree(ns: ModNode[], kw: string): ModNode[] {
  if (!kw) return ns;
  const out: ModNode[] = [];
  for (const n of ns) {
    const kids = filterTree(n.children, kw);
    if (n.name.toLowerCase().includes(kw) || kids.length) out.push({ ...n, children: kids });
  }
  return out;
}

export default function ModuleTree(p: Props) {
  const base = p.apiBase ?? "/api-modules";
  const noun = p.noun ?? "接口";
  // D423：徽标口径键。默认 "count" = 既有全部调用方的行为一字不变。
  const countKey: ModCountKey = p.countKey ?? "count";
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  // 彻底删除（§11.4.18）：不可逆，必须手输模块名；模块删了接口不陪葬，只是变未分类
  const [purge, setPurge] = useState<{ id: string; name: string } | null>(null);
  const [purgeName, setPurgeName] = useState("");
  const [purging, setPurging] = useState(false);
  // 0134：移动模块（选父级 → PATCH parent_id）
  const [move, setMove] = useState<{ id: string; name: string; parent: string | null } | null>(null);
  const [moveTo, setMoveTo] = useState("__root__");
  // 展开态受控：`defaultExpandAll` 只在**首次挂载**生效，而本组件的 treeData 是父组件
  // 异步 load 后才到货的（首帧 nodes=[]）——那一下 defaultExpandAll 展开的是空树，
  // 数据一到全折叠，子模块根本看不见（D303 落测试时实测）。null = 用户还没动过，
  // 按「全展开」画；用户一旦手动折/展就交给他。切回收站视图时重置（另一棵树的 key 不同）。
  const [expanded, setExpanded] = useState<string[] | null>(null);
  useEffect(() => { setExpanded(null); }, [p.inRecycled]);
  // 搜索只过滤已加载的树（不请求后端）：模块树本来就是一次拉全量，本地过滤是零延迟的那条路。
  const [keyword, setKeyword] = useState("");
  useEffect(() => { setKeyword(""); }, [p.inRecycled]);

  async function submitPrompt() {
    if (!prompt || saving) return;
    const v = name.trim();
    if (!v) { message.warning("名称不能为空"); return; }
    setSaving(true);
    try {
      if (prompt.kind === "rename" && prompt.id) {
        await patch(base + "/" + prompt.id, { project_id: p.projectId, name: v });
        message.success("已重命名");
      } else {
        await post(base, { project_id: p.projectId, parent_id: prompt.parent, name: v });
        message.success("模块已创建");
      }
      setPrompt(null); setName(""); p.onChanged();
    } catch { /* toast 已由 client 弹出 */ } finally { setSaving(false); }
  }

  function remove(id: string, label: string) {
    Modal.confirm({
      centered: true,
      title: "模块进回收站？",
      content: p.deleteHint ?? ("「" + label + "」连子孙一起进回收站；" + noun + "不会被删，恢复后原样回归。"),
      okText: "放入回收站", okButtonProps: { danger: true }, cancelText: "取消",
      onOk: async () => {
        try {
          await post(base + "/" + id + "/delete", { project_id: p.projectId });
          message.success("已放入回收站");
          if (p.selected === id) p.onSelect(null);
          p.onChanged();
        } catch { /* toast */ }
      },
    });
  }

  async function restore(id: string) {
    try {
      await post(base + "/" + id + "/restore", { project_id: p.projectId });
      message.success("已恢复");
      p.onChanged();
    } catch { /* toast */ }
  }

  async function submitMove(): Promise<void> {
    if (!move) return;
    const parentId = moveTo === "__root__" ? null : moveTo;
    if (parentId === (move.parent ?? "__root__")) { setMove(null); return; }
    try {
      await patch(base + "/" + move.id, { project_id: p.projectId, parent_id: parentId });
      message.success("模块已移动");
      setMove(null);
      p.onChanged();
    } catch { /* toast 已由 client 弹（成环 400 / 重名 409 原话） */ }
  }

  /** 0134：同级上移/下移一位（POST {base}/sort：ids 的先后即新顺序）。 */
  async function shiftSibling(id: string, dir: -1 | 1): Promise<void> {
    const hit = siblingsOf(nodes, id);
    if (!hit) return;
    const next = hit.idx + dir;
    if (next < 0 || next >= hit.sibs.length) return;
    const ids = hit.sibs.map((n) => n.id);
    ids.splice(next, 0, ids.splice(hit.idx, 1)[0]);
    try {
      await post(base + "/sort", { project_id: p.projectId, ids });
      message.success("顺序已保存");
      p.onChanged();
    } catch { /* toast */ }
  }

  async function submitPurge(): Promise<void> {
    if (!purge) return;
    setPurging(true);
    try {
      const r = await post<PurgeReceipt>(
        base + "/" + purge.id + "/purge", { project_id: p.projectId, confirm_name: purge.name });
      // 回执键名三棵树各不同（definitions/scenarios/elements），全部接住——只认前两把
      // 时 UI 树的「N 个元素转为未分类」会被静默算成 0（moduleTree.ts 有钉死的单测）。
      const detached = purgeDetachedClauses(r, noun);
      const purged = (r as unknown as Record<string, number>)[p.purgeCountKey ?? "purged_modules"]
        ?? r.purged_modules ?? 0;
      message.success("已彻底删除 " + purged
        + (p.purgeCountKey === "purged_folders" ? " 个目录" : " 个模块")
        + (detached.length ? "，" + detached.join("，") : ""));
      setPurge(null); setPurgeName("");
      if (p.selected === purge.id) p.onSelect(null);
      p.onChanged();
    } catch { /* toast；保持弹窗打开，改名重试或取消 */ } finally { setPurging(false); }
  }

  const nodes = p.inRecycled ? p.recycled : p.tree;
  const kw = keyword.trim().toLowerCase();
  const shown = useMemo(() => filterTree(nodes, kw), [nodes, kw]);
  // D423：默认键（"count"）下沿用旧链——父页的 totalCount 覆盖优先，行为一字不改。
  // 显式选了分项键时改为**自算**（Σ子行同键 + 未分类），并跳过 totalCount：
  // 父页的 total 是列表口径（还随模块筛选漂移——选中模块后它变成该模块的行数），
  // 拿它当根行数字就重新制造「根 ≠ Σ子」的两把尺子。根行与子行同源同键，
  // 「根 = 直属之和（同键）+ 未分类」才是业主裁要的同一把尺。
  const total = countKey === "count"
    ? (p.totalCount ?? (sumCount(nodes, countKey) + (p.unfiledCount ?? 0)))
    : (sumCount(nodes, countKey) + (p.unfiledCount ?? 0));
  // 搜索时强制全展开命中的路径：否则「匹配到了但藏在折叠的父模块里」等于没搜到。
  // 「全部」是树根：模块挂在它下面（MS 的层级就是 全部接口 > 模块 > 子模块），
  // 所以默认展开集必须带上 "__all"，否则首屏只看得见光秃秃一行「全部接口」。
  const expandKeys = kw
    ? ["__all", ...allKeys(shown)]
    : (expanded ?? (p.inRecycled ? allKeys(nodes) : ["__all", ...allKeys(nodes)]));

  /** 行内动作：MS 的三枚图标（重命名 / 新建子模块 / 删除），只在悬停时显形。 */
  const rowActions = (m: ModNode): ReactNode => (
    <span className="tp-modtree-actions" onClick={(e) => e.stopPropagation()}>
      {p.allowSort && p.canManage && !p.inRecycled && (
        <Tooltip title="上移">
          <Button className="tp-modtree-act" type="text" size="small" aria-label={"上移-" + m.name}
            data-testid={"module-up-" + m.name} icon={<ArrowUpOutlined />}
            onClick={(e) => { e.stopPropagation(); void shiftSibling(m.id, -1); }} />
        </Tooltip>
      )}
      {p.allowSort && p.canManage && !p.inRecycled && (
        <Tooltip title="下移">
          <Button className="tp-modtree-act" type="text" size="small" aria-label={"下移-" + m.name}
            data-testid={"module-down-" + m.name} icon={<ArrowDownOutlined />}
            onClick={(e) => { e.stopPropagation(); void shiftSibling(m.id, 1); }} />
        </Tooltip>
      )}
      {p.allowMove && p.canManage && !p.inRecycled && (
        <Tooltip title="移动到">
          <Button className="tp-modtree-act" type="text" size="small" aria-label={"移动-" + m.name}
            data-testid={"module-move-" + m.name} icon={<MoreOutlined />}
            onClick={(e) => {
              e.stopPropagation();
              setMove({ id: m.id, name: m.name, parent: m.parent_id });
              setMoveTo(m.parent_id ?? "__root__");
            }} />
        </Tooltip>
      )}
      {p.canManage && (
        <Tooltip title="重命名">
          <Button className="tp-modtree-act" type="text" size="small" aria-label={"重命名-" + m.name}
            data-testid={"module-rename-" + m.name}
            icon={<EditOutlined />}
            onClick={(e) => { e.stopPropagation(); setPrompt({ kind: "rename", parent: m.parent_id, name: m.name, id: m.id }); setName(m.name); }} />
        </Tooltip>
      )}
      {p.canCreate && (
        <Tooltip title="新建子模块">
          <Button className="tp-modtree-act" type="text" size="small" aria-label={"新建子模块-" + m.name}
            data-testid={"module-add-child-" + m.name}
            icon={<PlusCircleOutlined />}
            onClick={(e) => { e.stopPropagation(); setPrompt({ kind: "child", parent: m.id, name: "" }); setName(""); }} />
        </Tooltip>
      )}
      {p.canManage && (
        <Tooltip title="放入回收站">
          <Button className="tp-modtree-act" type="text" size="small" aria-label={"删除-" + m.name}
            data-testid={"module-remove-" + m.name}
            icon={<DeleteOutlined />}
            onClick={(e) => { e.stopPropagation(); remove(m.id, m.name); }} />
        </Tooltip>
      )}
    </span>
  );

  /** 行内计数：用 Tag 承载是为了保留既有测试钩子（module-count-<name>）与 antd 的排版重置。 */
  const countTag = (v: number, nameForTip?: string) => {
    const tag = (
      <Tag className="tp-modtree-count" data-testid={nameForTip ? "module-count-" + nameForTip : undefined}
        style={{ marginInlineEnd: 0 }}>{v}</Tag>
    );
    return p.countTip && nameForTip ? <Tooltip title={p.countTip}>{tag}</Tooltip> : tag;
  };

  const row = (opts: { icon: ReactNode; label: ReactNode; count: ReactNode; actions?: ReactNode; name?: string }) => (
    <span className="tp-modtree-row">
      <span className="tp-modtree-folder">{opts.icon}</span>
      <span className="tp-modtree-name" title={opts.name}>{opts.label}</span>
      {opts.count}
      {opts.actions}
    </span>
  );

  const toNode = (m: ModNode): TreeNode => ({
    key: m.id,
    title: row({
      icon: <FolderClosedOutlined />,
      label: m.name,
      name: m.name,
      count: p.inRecycled ? null : countTag(nodeCount(m, countKey), m.name),
      actions: p.inRecycled ? (
        <span className="tp-modtree-actions" onClick={(e) => e.stopPropagation()}>
          {p.canManage && (
            <Tooltip title="恢复">
              <Button className="tp-modtree-act" type="text" size="small" icon={<UndoOutlined />}
                aria-label={"恢复-" + m.name} onClick={(e) => { e.stopPropagation(); void restore(m.id); }} />
            </Tooltip>
          )}
          {p.canManage && (
            <Tooltip title="彻底删除">
              <Button className="tp-modtree-act" type="text" size="small" icon={<DeleteOutlined />}
                data-testid={"module-purge-" + m.name} aria-label={"彻底删除-" + m.name}
                onClick={(e) => { e.stopPropagation(); setPurge({ id: m.id, name: m.name }); setPurgeName(""); }} />
            </Tooltip>
          )}
        </span>
      ) : (p.canCreate || p.canManage ? rowActions(m) : undefined),
    }),
    children: m.children.length ? m.children.map(toNode) : undefined,
  });

  // 树底常驻「新建模块」入口，更多菜单不再重复同一动作（2026-12-05）：
  // 菜单只收「展开全部 / 收起全部」这两件和树底无关的视图操作。
  const moreItems = [
    { key: "expand", label: "展开全部" },
    { key: "collapse", label: "收起全部" },
  ];

  return (
    <div data-testid="module-tree" className="tp-modtree tp-modtree--sections">
      <div className="tp-modtree-header">
      {/* 顶栏：协议 | 搜索 + 更多操作（MS 里搜索与「更多」是一段连体控件，D732 把边框/圆角
          画在 .tp-modtree-searchgroup 整体上，里面两件只留分隔线） */}
      <div className="tp-modtree-toolbar" data-testid="module-toolbar">
        {/* 协议筛选只属于接口域：只有父页传了 onProtocolChange（api.tsx）才有这一格。
            场景/UI/功能用例/文件等复用方不传 → 顶栏从两行收成一行，也不再出现
            与它们无关的「HTTP」框。 */}
        {p.onProtocolChange ? (
          <Select
            size="small"
            data-testid="module-protocol"
            className="tp-modtree-proto"
            style={{ width: 80 }}
            allowClear
            placeholder="协议"
            value={p.protocol ?? undefined}
            popupMatchSelectWidth={false}
            options={(p.protocolOptions ?? []).map((x) => ({
              value: x.value,
              // D732：顶栏这格与 MS 一致只写「HTTP」（词表里它是 HTTP/HTTPS 的全称）；
              // 未上线协议置灰并写明批次：看得见「以后会有」，但点不动
              label: x.enabled
                ? (x.value === "http" ? "HTTP" : x.label)
                : x.label + "（" + x.batch + "）",
              disabled: !x.enabled,
            }))}
            onChange={(v) => p.onProtocolChange?.(v ?? null)}
          />
        ) : null}
        <div className="tp-modtree-searchgroup">
          <Input allowClear size="small" data-testid="module-search" placeholder="搜索"
            prefix={<SearchOutlined />} value={keyword}
            onChange={(e) => setKeyword(e.target.value)} />
          <Dropdown trigger={["click"]} menu={{
            items: moreItems,
            onClick: ({ key }) => {
              // 「展开全部」必须带上树根 "__all"：只给模块 key 的话根仍折叠，
              // 一级行看着一个不少（其实一个都没出来），用户点了像没反应。
              if (key === "expand") {
                setExpanded(p.inRecycled ? allKeys(nodes) : ["__all", ...allKeys(nodes)]);
              }
              if (key === "collapse") setExpanded([]);
            },
          }}>
            <Tooltip title="更多操作：
             展开全部 / 收起全部">
              <Button size="small" className="tp-modtree-more" data-testid="module-more"
                aria-label="更多操作" icon={<DownOutlined />} iconPosition="end">更多操作</Button>
            </Tooltip>
          </Dropdown>
        </div>
      </div>

      {/* D732：去掉「接口模块」分区标签——MS 顶栏下面直接就是「回收站」行，
          多一行标题只把树往下顶。回收站以下就是目录本体，层级靠行本身读。 */}
      {p.onPublic && (
        <button type="button" className="tp-modtree-recycled tp-modtree-public"
          data-testid="module-public-cases" onClick={() => p.onPublic?.()}>
          <span className="tp-modtree-folder"><BoxesOutlined /></span>
          <strong className="tp-modtree-name">{p.publicLabel ?? "公共用例库"}</strong>
          {p.publicCount === null || p.publicCount === undefined ? null : (
            <Tag className="tp-modtree-count" data-testid="module-public-count"
              style={{ marginInlineEnd: 0 }}>{`(${p.publicCount})`}</Tag>
          )}
        </button>
      )}
      {p.canManage && (
        <button type="button" className="tp-modtree-recycled" data-testid="module-recycled-toggle"
          aria-label={p.inRecycled ? "退出回收站" : "回收站"}
          aria-pressed={p.inRecycled}
          onClick={() => { p.onToggleRecycled(!p.inRecycled); p.onSelect(null); }}>
          <span className="tp-modtree-folder"><DeleteOutlined /></span>
          <strong className="tp-modtree-name">回收站</strong>
          <Tag className="tp-modtree-count" style={{ marginInlineEnd: 0 }}>{p.recycled.length}</Tag>
        </button>
      )}

      </div>

      <ScrollArea fill label="模块目录，可滚动" className="tp-modtree-scroll">
      {p.loadError && (
        // 失败不摊成空栏（CaseList.tsx:360「回收站没取到」同尺）：首屏就挂时 recycled
        // 停在初始 []，只画一句「回收站是空的」等于把故障演成实测零条；刷新才挂时下面
        // 还是上次取到的行，那更得说清这一栏现在不作数。
        <Typography.Text className="tp-text-sm" type="secondary" data-testid="module-tree-load-error">
          {p.inRecycled ? "回收站" : "模块树"}没取到（最近一次加载失败）——这一栏现在不作数
          {shown.length ? "，下面是上次取到的" : "，空着不等于真的没有"}
        </Typography.Text>
      )}

      {shown.length === 0 && kw ? (
        // 搜索无命中优先于「回收站是空的」：搜索是用户当下的动作，空回收站是背景状态。
        // D417：筛选就地清得掉 ⇒ 挂「清除搜索」（口径同 CaseList.tsx:804、OrgTab.tsx:289——
        // 清筛选是读动作，不看 canCreate/canManage）。清空走 setKeyword("")，与输入框
        // allowClear 同一个状态、同一个落点，不另造第二条清除路径。
        <EmptyState compact variant="filtered" title="没有匹配的模块"
          primary={<Button size="small" data-testid="module-empty-clear"
            onClick={() => setKeyword("")}>清除搜索</Button>} />
      ) : shown.length === 0 && p.inRecycled && !p.loadError ? (
        <EmptyState compact title="回收站是空的" />
      ) : (
        <Tree
          blockNode
          key={p.inRecycled ? "recycled" : "normal"}
          selectedKeys={p.inRecycled ? []
            : p.unfiledSelected && p.unfiledLabel ? ["__unfiled"]
            // 「全部」也是一种选中态（selected === null 表示范围就是全部）：
            // 此前这里给空数组，于是默认进页面时树上**一行高亮都没有**，
            // 用户看不出「现在看的是全部还是某个模块」。2026-12-04 业主追问界线时一并补上。
            : p.selected ? [p.selected] : ["__all"]}
          expandedKeys={expandKeys}
          onExpand={(ks) => setExpanded(ks.map(String))}
          switcherIcon={({ expanded: isOpen }) => (
            <span className={"tp-modtree-caret" + (isOpen ? "" : " tp-modtree-caret--closed")} />
          )}
          treeData={p.inRecycled ? shown.map(toNode) : [{
            key: "__all",
            title: row({
              icon: <FolderClosedOutlined />,
              label: <span data-testid="module-all">{p.allLabel ?? "全部接口"}</span>,
              name: p.allLabel ?? "全部接口",
              count: (
                <Tag className="tp-modtree-count" data-testid="module-total" style={{ marginInlineEnd: 0 }}>
                  {total}
                </Tag>
              ),
            }),
            children: [
              // 未分类：与模块同级的视图入口，不是模块节点（不能往里建子模块、不能重命名/回收）
              ...(!p.unfiledLabel ? [] : [{
                key: "__unfiled",
                title: row({
                  icon: <FolderClosedOutlined />,
                  label: <span data-testid="module-unfiled">{p.unfiledLabel}</span>,
                  name: p.unfiledLabel,
                  count: p.unfiledCount === null || p.unfiledCount === undefined
                    ? null : countTag(p.unfiledCount),
                }),
              }]),
              ...shown.map(toNode),
            ],
          }]}
          onSelect={(keys) => {
            const k = keys[0] as string | undefined;
            if (k === "__unfiled") { p.onSelectUnfiled?.(); return; }
            p.onSelect(!k || k === "__all" ? null : k);
          }}
        />
      )}
      </ScrollArea>

      {/* 新建模块挂在树底、带文字（2026-12-02）：此前是标题行右侧一颗裸 `+`，
          与页面主按钮「新建接口」同为图标+号，读起来像同一个动作摆了两处。
          这里改成左对齐的整行文本钮：既说清对象是「模块」，又落在扫完列表之后
          最自然的位置（Finder/Notion 同款），标题行只留「回收站」这一个视图切换。
          上方一条分隔线是必需的——否则它跟紧挨着的「全部接口」长成同一种树行。 */}
      {p.canCreate && !p.inRecycled && (
        <div className="tp-modtree-new">
          {/* 虚线整行按钮，不再是无边框的一行灰字——实机截图里它像一段说明文字，不像入口。 */}
          <Button block size="small" icon={<PlusOutlined />} className="tp-modtree-new-btn"
            data-testid="module-create"
            onClick={() => { setPrompt({ kind: "root", parent: null, name: "" }); setName(""); }}>
            新建模块
          </Button>
        </div>
      )}
      <Modal centered open={prompt !== null} title={
        prompt?.kind === "rename" ? "重命名模块" : prompt?.kind === "child" ? "新建子模块" : "新建模块"
      } okText="保存" cancelText="取消" confirmLoading={saving}
      onOk={() => void submitPrompt()} onCancel={() => { setPrompt(null); setName(""); }}>
        <Input data-testid="module-name" value={name} autoFocus maxLength={200}
          placeholder="模块名" onChange={(e) => setName(e.target.value)}
          onPressEnter={() => void submitPrompt()} />
      </Modal>

      {/* 彻底删除：§11.4.18 要求「输名称确认」；服务端同样硬校验，不靠前端拦 */}
      <ModalShell centered
        open={purge !== null} onCancel={() => { setPurge(null); setPurgeName(""); }}
        destroyOnHidden size="sm"
        title="彻底删除模块？" okText="我已确认，彻底删除" cancelText="取消"
        okButtonProps={{ danger: true, "data-testid": "module-purge-ok",
          disabled: purgeName !== (purge?.name ?? ""), loading: purging }}
        onOk={() => void submitPurge()}
      >
        <Typography.Paragraph>
          「{purge?.name}」及其
          <Typography.Text strong>全部子模块</Typography.Text>将被物理删除，
          <Typography.Text strong>无法恢复</Typography.Text>。
        </Typography.Paragraph>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
          模块下的{noun}不会被删，会变成「未分类」，仍然可以在列表里找到。
        </Typography.Paragraph>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
          输入模块名 <Typography.Text code>{purge?.name}</Typography.Text> 以确认。
        </Typography.Paragraph>
        <Input data-testid="module-purge-confirm" value={purgeName} autoFocus
          placeholder={purge?.name} onChange={(e) => setPurgeName(e.target.value)} />
      </ModalShell>

      {/* 0134：移动模块（改父级；成环 400 / 同层级重名 409 原话由 client 弹） */}
      <Modal centered open={move !== null} title={"移动模块「" + (move?.name ?? "") + "」"}
        okText="移动" cancelText="取消" destroyOnHidden
        okButtonProps={{ "data-testid": "module-move-ok" }}
        onOk={() => void submitMove()} onCancel={() => setMove(null)}>
        <Select data-testid="module-move-parent" style={{ width: "100%" }}
          showSearch optionFilterProp="label" value={moveTo} onChange={setMoveTo}
          options={parentOptions(p.inRecycled ? p.recycled : p.tree, move?.id ?? null)} />
      </Modal>
    </div>
  );
}
