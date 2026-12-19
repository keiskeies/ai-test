// 计划详情·功能用例步骤级执行抽屉（0126，对位 MS FunctionalTestCaseEdit.vue）。
//
// 与「记录结论」快捷弹窗（execModal.tsx）并存：快捷弹窗只记总体四值结论；本抽屉是
// 步骤级执行页——步骤四态结果 + 每步实际结果（≤500 字）+ 总体实际结果 + 上一条/下一条 +
// 保存 / 保存并下一条 + 执行时提交缺陷与备注。数据源：
//   GET  /plans/{id}/functional-cases/{link_id}  详情（步骤/前置条件/已存步骤现场）
//   POST /plans/{id}/functional-cases/execute    写总体结论 + 步骤现场
//   POST /defects                                执行时提交缺陷（defect:defect:create）
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert, Button, Input, Select, Space, Table, Tag, Typography, message,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import { ApiErr } from "../../api/client";
import { defectApi } from "../../api/defect";
import {
  planApi, type PlanFunctionalDetail, type PlanFunctionalResult,
} from "../../api/plan";
import { can } from "../../auth/perms";
import DrawerShell from "../../ui/DrawerShell";
import { EchoBlock, FUNC_RESULTS } from "./cells";

const RESULT_KEYS: PlanFunctionalResult[] = ["pass", "fail", "blocked", "skip"];
const MAX_ACTUAL = 500;

export type FunctionalExecItem = { link_id: string; name: string };

type StepDraft = { result: PlanFunctionalResult; actual_result: string };

export function FunctionalExecDrawer({
  target, list, planId, projectId, perms, archived, onClose, onSaved,
}: {
  target: FunctionalExecItem | null;
  /** 当前页的功能用例列表（上一条/下一条在本页范围内切换，越界禁用，不伪称全量） */
  list: FunctionalExecItem[];
  planId: string;
  projectId: string;
  perms: string[];
  archived: boolean;
  onClose: () => void;
  /** 保存成功后回调（父级重取列表/状态与执行结论） */
  onSaved: () => void;
}) {
  const canCreateDefect = can(perms, "defect:defect:create");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [detail, setDetail] = useState<PlanFunctionalDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [result, setResult] = useState<PlanFunctionalResult>("pass");
  const [comment, setComment] = useState("");
  const [actualResult, setActualResult] = useState("");
  const [stepDrafts, setStepDrafts] = useState<Record<number, StepDraft>>({});
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const [defectTitle, setDefectTitle] = useState("");
  const [defectDesc, setDefectDesc] = useState("");
  const [defectBusy, setDefectBusy] = useState(false);
  const [defectError, setDefectError] = useState<string | null>(null);
  const [defectInfo, setDefectInfo] = useState<string | null>(null);

  // 打开/切换目标时重置活动 link（父级换 target 时跟过去）
  useEffect(() => {
    if (target) setActiveId(target.link_id);
    else setActiveId(null);
  }, [target]);

  const activeItem = useMemo(
    () => list.find((x) => x.link_id === activeId) ?? (target && target.link_id === activeId ? target : null),
    [list, activeId, target],
  );
  const activeIndex = useMemo(
    () => list.findIndex((x) => x.link_id === activeId),
    [list, activeId],
  );
  const prevItem = activeIndex > 0 ? list[activeIndex - 1] : null;
  const nextItem = activeIndex >= 0 && activeIndex < list.length - 1 ? list[activeIndex + 1] : null;

  const loadDetail = useCallback(async (linkId: string): Promise<void> => {
    setLoading(true);
    setLoadError(null);
    try {
      const d = await planApi.functionalCaseDetail(planId, linkId, projectId);
      setDetail(d);
      setResult(d.result === "none" ? "pass" : d.result);
      setComment(d.comment ?? "");
      setActualResult(d.actual_result ?? "");
      const drafts: Record<number, StepDraft> = {};
      for (const s of d.steps ?? []) {
        const saved = (d.step_results ?? []).find((r) => r.index === s.index);
        drafts[s.index] = {
          result: saved && saved.result !== "none" ? saved.result : "pass",
          actual_result: saved?.actual_result ?? "",
        };
      }
      setStepDrafts(drafts);
      setSaveError(null);
      setDefectError(null); setDefectInfo(null);
      setDefectTitle(`[${d.name}] 执行失败`);
      setDefectDesc("");
    } catch (e: unknown) {
      setDetail(null);
      setLoadError(e instanceof ApiErr ? e.message : "用例详情没取到");
    } finally { setLoading(false); }
  }, [planId, projectId]);

  useEffect(() => {
    if (!activeId) { setDetail(null); return; }
    void loadDetail(activeId);
  }, [activeId, loadDetail]);

  function switchTo(linkId: string): void {
    setActiveId(linkId);
  }

  function buildStepsPayload(d: PlanFunctionalDetail): {
    index: number; result: PlanFunctionalResult; actual_result?: string;
  }[] {
    return (d.steps ?? []).map((s) => {
      const dr = stepDrafts[s.index] ?? { result: "pass" as PlanFunctionalResult, actual_result: "" };
      return {
        index: s.index,
        result: dr.result,
        ...(dr.actual_result.trim() ? { actual_result: dr.actual_result.trim() } : {}),
      };
    });
  }

  async function save(moveNext: boolean): Promise<void> {
    if (!activeId) return;
    if (result === "pass") {
      const blocked = Object.values(stepDrafts).filter((s) => s.result === "fail" || s.result === "blocked");
      if (blocked.length > 0) {
        setSaveError("存在失败或阻塞的步骤时，用例总体结论不能是通过");
        return;
      }
    }
    setBusy(true); setSaveError(null);
    const stepsPayload = detail ? buildStepsPayload(detail) : undefined;
    try {
      await planApi.executeFunctional(planId, {
        project_id: projectId,
        link_ids: [activeId],
        result,
        ...(comment.trim() ? { comment: comment.trim() } : {}),
        ...(actualResult.trim() ? { actual_result: actualResult.trim() } : {}),
        ...(stepsPayload && stepsPayload.length > 0 ? { steps: stepsPayload } : {}),
      });
      onSaved();
      if (moveNext && nextItem) {
        message.success("已保存，切到下一条");
        switchTo(nextItem.link_id);
      } else {
        message.success("执行结论已保存");
        onClose();
      }
    } catch (e: unknown) {
      setSaveError(e instanceof ApiErr ? e.message : "结论没写成功");
    } finally { setBusy(false); }
  }

  async function submitDefect(): Promise<void> {
    if (!defectTitle.trim()) { setDefectError("缺陷标题不能为空"); return; }
    setDefectBusy(true); setDefectError(null); setDefectInfo(null);
    try {
      const out = await defectApi.create({
        project_id: projectId,
        title: defectTitle.trim(),
        ...(defectDesc.trim() ? { description: defectDesc.trim() } : {}),
      });
      setDefectInfo(`已提交缺陷 #${out.num}：${out.title}`);
      setDefectDesc("");
    } catch (e: unknown) {
      setDefectError(e instanceof ApiErr ? e.message : "缺陷没提交成功");
    } finally { setDefectBusy(false); }
  }

  const stepCols: ColumnsType<{ index: number; desc: string; expected: string }> = [
    { title: "#", dataIndex: "index", key: "index", width: 48,
      render: (v: number) => v + 1 },
    { title: "操作步骤", dataIndex: "desc", key: "desc",
      render: (v: string) => v || "—" },
    { title: "预期结果", dataIndex: "expected", key: "expected",
      render: (v: string) => v || "—" },
    { title: "执行结果", key: "result", width: 130,
      render: (_: unknown, s) => (
        <Select<PlanFunctionalResult>
          style={{ width: "100%" }}
          data-testid={`plan-func-step-result-${s.index}`}
          value={stepDrafts[s.index]?.result ?? "pass"}
          options={RESULT_KEYS.map((k) => ({ value: k, label: FUNC_RESULTS[k].label }))}
          onChange={(v) => setStepDrafts((prev) => ({
            ...prev,
            [s.index]: { result: v, actual_result: prev[s.index]?.actual_result ?? "" },
          }))}
        />
      ) },
    { title: "实际结果", key: "actual", width: 260,
      render: (_: unknown, s) => (
        <Input.TextArea
          rows={1} maxLength={MAX_ACTUAL}
          data-testid={`plan-func-step-actual-${s.index}`}
          value={stepDrafts[s.index]?.actual_result ?? ""}
          placeholder="实际结果（≤500 字）"
          onChange={(e) => {
            const v = e.target.value;
            setStepDrafts((prev) => ({
              ...prev,
              [s.index]: { result: prev[s.index]?.result ?? "pass", actual_result: v },
            }));
          }}
        />
      ) },
  ];

  return (
    <DrawerShell
      open={target !== null}
      onClose={onClose}
      destroyOnHidden
      title={activeItem ? `用例执行——${activeItem.name}` : "用例执行"}
      desc={list.length > 0 ? `上一条/下一条在当前页 ${list.length} 条内切换` : undefined}
      data-testid="plan-func-step-drawer"
      footer={(
        <Space>
          <Button data-testid="plan-func-step-prev" disabled={!prevItem || busy}
            onClick={() => prevItem && switchTo(prevItem.link_id)}>上一条</Button>
          <Button data-testid="plan-func-step-next" disabled={!nextItem || busy}
            onClick={() => nextItem && switchTo(nextItem.link_id)}>下一条</Button>
          <Button data-testid="plan-func-step-cancel" onClick={onClose}>关闭</Button>
          <Button loading={busy} data-testid="plan-func-step-save"
            onClick={() => void save(false)}>保存</Button>
          <Button type="primary" loading={busy} disabled={!nextItem}
            data-testid="plan-func-step-save-next"
            onClick={() => void save(true)}>保存并下一条</Button>
        </Space>
      )}
    >
      {loadError && (
        <Alert type="error" showIcon style={{ marginBottom: 12 }}
          data-testid="plan-func-step-load-error"
          message="用例详情没取到" description={<EchoBlock text={loadError} />} />
      )}
      {archived && (
        <Alert type="warning" showIcon style={{ marginBottom: 12 }}
          data-testid="plan-func-step-archived"
          message="计划已归档，不能记录执行结论（归档是终态）" />
      )}
      {detail && (
        <Space direction="vertical" size={12} style={{ width: "100%" }}>
          <div>
            <Typography.Text strong>用例 #{detail.num} {detail.name}</Typography.Text>
            {detail.priority && <Tag style={{ marginLeft: 8 }}>{detail.priority}</Tag>}
          </div>
          {detail.precondition && (
            <div data-testid="plan-func-step-precondition">
              <Typography.Text strong>前置条件</Typography.Text>
              <div><Typography.Text>{detail.precondition}</Typography.Text></div>
            </div>
          )}
          {detail.description && (
            <div data-testid="plan-func-step-description">
              <Typography.Text strong>描述</Typography.Text>
              <div><Typography.Text>{detail.description}</Typography.Text></div>
            </div>
          )}
          {(detail.steps ?? []).length > 0 ? (
            <Table
              rowKey="index"
              size="small"
              pagination={false}
              loading={loading}
              columns={stepCols}
              dataSource={detail.steps}
              data-testid="plan-func-step-table"
            />
          ) : (
            <div data-testid="plan-func-step-text">
              {detail.step_description || detail.expected_result ? (
                <>
                  <Typography.Text strong>步骤描述</Typography.Text>
                  <div><Typography.Text>{detail.step_description || "—"}</Typography.Text></div>
                  <Typography.Text strong>预期结果</Typography.Text>
                  <div><Typography.Text>{detail.expected_result || "—"}</Typography.Text></div>
                </>
              ) : (
                <Typography.Text type="secondary">该用例未维护分步步骤（可直接记录总体结论）</Typography.Text>
              )}
            </div>
          )}
          <div>
            <Typography.Text strong>总体执行结果</Typography.Text>
            <Select<PlanFunctionalResult> style={{ width: 200, marginLeft: 8 }}
              data-testid="plan-func-step-overall-result"
              value={result} onChange={setResult}
              options={RESULT_KEYS.map((k) => ({ value: k, label: FUNC_RESULTS[k].label }))} />
          </div>
          <div>
            <Typography.Text strong>实际结果</Typography.Text>
            <Input.TextArea rows={2} maxLength={MAX_ACTUAL} showCount
              data-testid="plan-func-step-actual-result"
              value={actualResult} onChange={(e) => setActualResult(e.target.value)}
              placeholder="整体实际结果（≤500 字）" />
          </div>
          <div>
            <Typography.Text strong>执行备注</Typography.Text>
            <Input.TextArea rows={2} maxLength={2000}
              data-testid="plan-func-step-comment"
              value={comment} onChange={(e) => setComment(e.target.value)}
              placeholder="失败/阻塞时写清原因与现场" />
          </div>
          {saveError && (
            <Alert type="error" showIcon data-testid="plan-func-step-error"
              message="后端拒绝（原话回显）" description={<EchoBlock text={saveError} />} />
          )}
          <div data-testid="plan-func-step-defect">
            <Typography.Text strong>提交缺陷</Typography.Text>
            {!canCreateDefect ? (
              <Typography.Text type="secondary" className="tp-text-sm" style={{ display: "block" }}>
                当前项目没有 defect:defect:create 权限，不能在这里提交缺陷。
              </Typography.Text>
            ) : (
              <Space direction="vertical" size={8} style={{ width: "100%", marginTop: 8 }}>
                <Input data-testid="plan-func-defect-title" value={defectTitle}
                  maxLength={255} onChange={(e) => setDefectTitle(e.target.value)}
                  placeholder="缺陷标题" />
                <Input.TextArea rows={2} data-testid="plan-func-defect-desc"
                  value={defectDesc} onChange={(e) => setDefectDesc(e.target.value)}
                  placeholder="缺陷描述（可选）" />
                <Space>
                  <Button loading={defectBusy} data-testid="plan-func-defect-submit"
                    onClick={() => void submitDefect()}>提交缺陷</Button>
                  {defectInfo && (
                    <Typography.Text type="success" data-testid="plan-func-defect-ok">
                      {defectInfo}
                    </Typography.Text>
                  )}
                </Space>
                {defectError && (
                  <Alert type="error" showIcon data-testid="plan-func-defect-error"
                    message="缺陷没提交成功" description={<EchoBlock text={defectError} />} />
                )}
              </Space>
            )}
          </div>
        </Space>
      )}
      {!detail && !loadError && loading && (
        <Typography.Text type="secondary">正在加载用例详情…</Typography.Text>
      )}
    </DrawerShell>
  );
}
