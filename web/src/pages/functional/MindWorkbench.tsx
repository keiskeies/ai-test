// 1.5 功能用例脑图工作视图（B2，计划卡 G16「列表/脑图切换；脑图只读 + 编辑入口；保存回步骤」）。
//
// 自包含：给 projectId（可选 module_id 限定子树）就自取数、自渲染、自管空/错/降级态。
// 挂载点：功能用例页脑图视图的「工作视图」档（functionalCases.tsx 的 showMindWb），
// 与既有的结构画布并排两档——那份管"用例挂在哪儿"（可拖可改名、含便签），这份管"用例怎么验"。
//
// 三条硬口径：
// · **只读优先**。树由 `api/CaseMindmap` 以 canEdit=false 画（写 UI 整块不在 DOM），
//   用例叶点击 = 跳详情页（既有编辑真相）。这里唯一的就地写是「编步骤」抽屉，
//   保存复用既有 `functional-cases/{id}` PATCH 的 steps/steps_set 三态——不开第二写面。
// · **计数是服务端单一真相**（`/functional-mind/tree` 的 total_cases/total_nodes），
//   前端不对 nodes 聚合第二遍。
// · **降级有账**：节点 > MIND_DEGRADE_THRESHOLD（计划卡的 500，未实测，见 mindLayout.ts）
//   时默认只画前 2 层模块并挂横幅说明总数，「展开全部」由用户显式按下才画完整树。
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Alert, Button, Input, Typography, message } from "antd";
import { functionalApi } from "../../api/functional";
import type { CaseStep } from "../../api/functional";
import { ApiErr } from "../../api/client";
import CaseMindmap from "../../api/CaseMindmap";
import type { MinderTree } from "../../api/functional";
import { functionalMindApi } from "../../api/functionalMind";
import type { MindCase, MindWorkbenchTree } from "../../api/functionalMind";
import { patternsForProject, can } from "../../auth/perms";
import { useAuth } from "../../auth/store";
import { useAppEnabled } from "../../shared/projectApps";
import EmptyState from "../../ui/EmptyState";
import DrawerShell from "../../ui/DrawerShell";
import { LoadingBlock } from "../../ui/StateView";
import { MIND_DEGRADE_THRESHOLD, MIND_KEEP_LEVELS, pruneToLevels } from "./mindLayout";

export interface MindWorkbenchProps {
  projectId: string;
  /** 只看某模块子树；不传 = 全项目。 */
  moduleId?: string | null;
  /** 就地步骤保存成功后的回调（列表页可借此刷新行数据）。 */
  onCaseSaved?: (caseId: string) => void;
}

/** 按 id 找带步骤的用例叶（抽屉回填用；caseBadge 回调只给基础四列）。 */
function findCase(tree: MindWorkbenchTree | null, id: string): MindCase | null {
  if (!tree) return null;
  const walk = (nodes: MindWorkbenchTree["nodes"]): MindCase | null => {
    for (const n of nodes) {
      const hit = n.cases.find((c) => c.id === id);
      if (hit) return hit;
      const deep = walk(n.children);
      if (deep) return deep;
    }
    return null;
  };
  return walk(tree.nodes) ?? tree.unfiled_cases.find((c) => c.id === id) ?? null;
}

export default function MindWorkbench({ projectId, moduleId, onCaseSaved }: MindWorkbenchProps) {
  const nav = useNavigate();
  const user = useAuth((s) => s.user);
  const project = useAuth((s) => s.project);
  // 受项目开关 minder.enable 管（与计划详情页脑图签同口径）：关掉的项目里视图整块不出。
  const minderOn = useAppEnabled(projectId, "minder.enable");

  const patterns = patternsForProject(project, user?.is_system_admin);
  const canRead = can(patterns, "functional:case:read");
  const canUpdate = can(patterns, "functional:case:update");

  const [tree, setTree] = useState<MindWorkbenchTree | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState(false);
  // 步骤抽屉（唯一的就地写面）：null = 没开。
  const [editingId, setEditingId] = useState<string | null>(null);
  const [rows, setRows] = useState<CaseStep[]>([]);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    if (!canRead) return;
    setLoading(true);
    try {
      const r = await functionalMindApi.workbenchTree(projectId, moduleId ?? null);
      setTree(r);
      setErr(null);
      setExpanded(false); // 换数据回默认降级态，不残留上一次的「展开全部」
    } catch (e) {
      // 失败不装成空脑图（CaseMindmap 同尺）：空着不等于项目里没有用例。
      setErr(e instanceof ApiErr ? e.message : "脑图工作视图没取到");
      setTree(null);
    } finally {
      setLoading(false);
    }
  }, [projectId, moduleId, canRead]);

  useEffect(() => { void load(); }, [load]);

  // 降级判定只看服务端 total_nodes（单一真相）；展开态下画全树。
  const degraded = !!tree && tree.total_nodes > MIND_DEGRADE_THRESHOLD;
  const shown = useMemo<MindWorkbenchTree | null>(() => {
    if (!tree) return null;
    if (!degraded || expanded) return tree;
    return { ...tree, nodes: pruneToLevels(tree.nodes, MIND_KEEP_LEVELS) };
  }, [tree, degraded, expanded]);

  const caseBadge = (c: { id: string }) => (
    <Button size="small" type="link" data-testid={"mind-edit-" + c.id}
      onClick={(e) => { e.stopPropagation(); openEditor(c.id); }}>
      编步骤
    </Button>
  );

  function openEditor(id: string): void {
    const c = findCase(tree, id);
    if (!c) { message.warning("用例不在当前视图里，请先刷新"); return; }
    setRows(c.steps.map((s) => ({ desc: s.desc, expected: s.expected })));
    setEditingId(id);
  }

  async function saveSteps(): Promise<void> {
    if (!editingId) return;
    setSaving(true);
    try {
      // 两列全空的行不提交（详情页同口径；后端也会丢，但请求体里就不该出现空行）。
      const clean: CaseStep[] = rows
        .map(({ desc, expected }) => ({ desc: desc.trim(), expected: expected.trim() }))
        .filter((s) => s.desc || s.expected);
      await functionalApi.updateCase(editingId, {
        project_id: projectId, steps: clean, steps_set: true,
      });
      message.success("步骤已保存");
      setEditingId(null);
      await load();
      onCaseSaved?.(editingId);
    } catch { /* client 已弹错；抽屉保持打开，用户不用重填 */ } finally {
      setSaving(false);
    }
  }

  if (!minderOn) return null;

  const editing = findCase(tree, editingId ?? "");
  const treeData = shown as MinderTree | null; // 结构化兼容：MindNode 的 cases 只多步骤字段

  return (
    <div data-testid="mind-workbench" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {/* 第一行只解释"这块画布为什么不能拖"。不写 PageHead：本组件只嵌在功能用例页的脑图
          视图里，URL 不变；PageHead 的作用是把 title 登记成顶栏面包屑尾节点，同一 URL 上
          换成「脑图工作视图」会让面包屑与侧栏高亮的那一项对不上，而且本组件卸载时宿主页
          的声明不会重跑（依赖没变），面包屑会一直停在这里写的文案上。 */}
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <Typography.Text type="secondary" className="tp-text-sm" data-testid="mind-wb-hint">
          只读骨架（不含便签）：点用例叶进详情，编步骤就地保存
        </Typography.Text>
        <span style={{ flex: 1 }} />
        <Button size="small" data-testid="mind-reload" onClick={() => void load()}>重新加载</Button>
      </div>
      {!canRead ? (
        <EmptyState variant="locked" testId="mind-locked"
          title="没有「功能用例」的查看权限" desc="找项目管理员开通后重新加载。" />
      ) : loading && !tree ? (
        <LoadingBlock label="脑图加载中…" />
      ) : err ? (
        <EmptyState variant="error" testId="mind-load-error" title="脑图没取到"
          desc={`${err}——空着不等于项目里没有用例。`}
          primary={<Button type="primary" onClick={() => void load()}>重新加载</Button>} />
      ) : !tree ? (
        <LoadingBlock label="脑图加载中…" />
      ) : tree.nodes.length === 0 && tree.unfiled_cases.length === 0 ? (
        <EmptyState testId="mind-empty" title="还没有模块或用例"
          desc="新建模块/用例在列表页；刚建过就点重新加载。"
          primary={<Button type="primary" onClick={() => void load()}>重新加载</Button>} />
      ) : (
        <>
          {degraded && (
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <Alert type="warning" showIcon style={{ flex: 1 }} data-testid="mind-degraded"
                message={`共 ${tree.total_nodes} 个节点，超过 ${MIND_DEGRADE_THRESHOLD} 个已折叠低层`
                  + `（默认只画前 ${MIND_KEEP_LEVELS} 层模块），点开可看`} />
              <Button data-testid="mind-expand"
                onClick={() => setExpanded((v) => !v)}>
                {expanded ? "收回低层" : "展开全部"}
              </Button>
            </div>
          )}
          <CaseMindmap projectId={projectId} canEdit={false} data={treeData ?? undefined}
            caseBadge={canUpdate ? caseBadge : undefined}
            onOpenCase={(cid) => nav("/functional/cases/" + cid)} />
        </>
      )}

      <DrawerShell size="md" open={editingId !== null} title={`编步骤${editing ? "：" + editing.name : ""}`}
        onClose={() => setEditingId(null)}
        footer={
          <Button type="primary" data-testid="step-save" loading={saving} onClick={() => void saveSteps()}>
            保存步骤
          </Button>
        }>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {rows.map((r, i) => (
            <div key={i} style={{ display: "flex", gap: 8 }}>
              <Input aria-label={`步骤${i + 1}描述`} value={r.desc} placeholder="步骤描述"
                onChange={(e) => setRows((old) => old.map((x, j) => (j === i ? { ...x, desc: e.target.value } : x)))} />
              <Input aria-label={`步骤${i + 1}预期`} value={r.expected} placeholder="预期结果"
                onChange={(e) => setRows((old) => old.map((x, j) => (j === i ? { ...x, expected: e.target.value } : x)))} />
              <Button aria-label={`删步骤${i + 1}`} onClick={() => setRows((old) => old.filter((_, j) => j !== i))}>删</Button>
            </div>
          ))}
          <Button data-testid="step-add" onClick={() => setRows((old) => [...old, { desc: "", expected: "" }])}>
            加一行
          </Button>
        </div>
      </DrawerShell>
    </div>
  );
}
