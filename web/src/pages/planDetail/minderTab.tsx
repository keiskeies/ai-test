// 计划详情·功能脑图页签（C1c：从 planDetail.tsx 抽出，自带取数）。
//
// D342 的作用域树：只画本计划挂进的功能用例与用到的模块子树，只读结构
// （canEdit=false，不画模块/便签把手、不拖拽），树上只批执行结论。
// 树数据、批结论的弹层、结论徽标都在这一节里——它们只被这一节用。
import { useCallback, useEffect, useState } from "react";
import { Alert, Modal, Select, Tag, message } from "antd";
import { useNavigate } from "react-router-dom";
import { can } from "../../auth/perms";
import { ApiErr } from "../../api/client";
import { planApi, type PlanMinderCase, type PlanMinderTree, type PlanFunctionalResult } from "../../api/plan";
import type { MinderCase } from "../../api/functional";
import CaseMindmap from "../../api/CaseMindmap";
import { useAppEnabled } from "../../shared/projectApps";
import SectionCard from "../../ui/SectionCard";
import { EchoBlock, FUNC_RESULTS } from "./cells";

export default function MinderTab({
  planId, projectId, perms, archived, onStatusChanged,
}: {
  planId: string;
  projectId: string;
  perms: string[];
  archived: boolean;
  /** 批一条结论会改变两个率：状态卡必须同源重取（页级回调）。 */
  onStatusChanged: () => void;
}) {
  const nav = useNavigate();
  // 受项目开关 minder.enable 管：关掉的项目里这一节整块不出现（页签也不出）。
  const minderOn = useAppEnabled(projectId, "minder.enable");
  const canFuncExec = can(perms, "testplan:functional:execute");

  const [minder, setMinder] = useState<PlanMinderTree | null>(null);
  const [minderError, setMinderError] = useState<string | null>(null);

  const loadMinder = useCallback(async (): Promise<void> => {
    if (!minderOn) return;
    try {
      const t = await planApi.planMinder(projectId, planId);
      setMinder(t); setMinderError(null);
    } catch (e: unknown) {
      setMinder(null);
      setMinderError(e instanceof ApiErr ? e.message : "计划脑图没取到");
    }
  }, [planId, projectId, minderOn]);
  useEffect(() => { void loadMinder(); }, [loadMinder]);

  /** 树上批一条功能用例结论（link_id 是写键）；成功后重取脑图与状态两数同源。 */
  function markPlanCase(raw: MinderCase): void {
    const c = raw as PlanMinderCase;
    const action = (
      <Select data-testid={"plan-minder-mark-" + c.link_id} style={{ width: 160 }}
        placeholder="结论…"
        options={(Object.keys(FUNC_RESULTS) as PlanFunctionalResult[]).map((k) => ({
          value: k, label: FUNC_RESULTS[k].label,
        }))}
        onChange={(v: PlanFunctionalResult) => void (async () => {
          try {
            await planApi.executeFunctional(planId, {
              project_id: projectId, link_ids: [c.link_id], result: v,
            });
            message.success("结论已记录");
            void loadMinder(); onStatusChanged();
          } catch { /* toast 已在 client 弹 */ }
        })()} />
    );
    Modal.confirm({
      title: `记录结论——${c.name}`,
      content: action,
      okText: "知道了", cancelText: "取消",
      onOk: () => undefined,
    });
  }
  function planCaseBadge(raw: MinderCase): React.ReactNode {
    const c = raw as PlanMinderCase;
    if (!c.executed) return <Tag data-testid={"plan-minder-badge-" + c.link_id}>未执行</Tag>;
    const m = FUNC_RESULTS[c.result as PlanFunctionalResult];
    return <Tag color={m?.color ?? "default"} data-testid={"plan-minder-badge-" + c.link_id}>
      {m?.label ?? c.result}</Tag>;
  }

  return (
    <SectionCard title="功能脑图" testId="plan-detail-minder">
      {minderError && (
        <Alert type="error" showIcon style={{ marginBottom: 8 }} data-testid="plan-detail-minder-error"
          message="计划脑图加载失败" description={<EchoBlock text={minderError} />} />
      )}
      <CaseMindmap projectId={projectId} canEdit={false}
        data={minder ?? undefined}
        caseBadge={(c) => planCaseBadge(c)}
        onMarkResult={canFuncExec && !archived ? (c) => markPlanCase(c) : undefined}
        onOpenCase={(cid) => nav("/functional/cases/" + cid)} />
    </SectionCard>
  );
}
