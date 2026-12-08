// 计划详情·记录结论弹窗（从 planDetail.tsx 拆出）。
// 弹窗体量小但状态自成一套（结论/备注/提交中/后端原话），留在一页里会和列表状态搅在一起。
import { useEffect, useState } from "react";
import {
  Alert, Input, Select, Space, Typography,
} from "antd";
import { ApiErr } from "../../api/client";
import { planApi, type PlanFunctionalResult, type PlanLinkRow } from "../../api/plan";
import { EchoBlock, FUNC_RESULTS } from "./cells";
import ModalShell from "../../ui/ModalShell";

export function FuncExecModal({ open, row, planId, projectId, onClose, onDone }: {
  open: boolean;
  row: PlanLinkRow | null;
  planId: string;
  projectId: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [result, setResult] = useState<PlanFunctionalResult>("pass");
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (open) { setResult("pass"); setComment(""); setErr(null); }
  }, [open]);

  async function submit(): Promise<void> {
    if (!row) return;
    setBusy(true); setErr(null);
    try {
      await planApi.executeFunctional(planId, {
        project_id: projectId, link_ids: [row.id], result,
        comment: comment.trim() || undefined,
      });
      onDone();
    } catch (e: unknown) {
      setErr(e instanceof ApiErr ? e.message : "结论没写成功");
    } finally { setBusy(false); }
  }

  return (
    <ModalShell open={open} onCancel={onClose} centered size="sm" destroyOnHidden
      data-testid="plan-func-exec-modal"
      title={`记录执行结论——${row?.subject_name ?? ""}`}
      okText="保存结论" cancelText="取消" confirmLoading={busy}
      okButtonProps={{ "data-testid": "plan-func-exec-ok" }}
      onOk={() => void submit()}>
      <Space direction="vertical" size={12} style={{ width: "100%" }}>
        <div>
          <Typography.Text strong>结论</Typography.Text>
          <Select<PlanFunctionalResult> data-testid="plan-func-exec-result"
            style={{ width: "100%" }} value={result}
            onChange={(v) => setResult(v)}
            options={(Object.keys(FUNC_RESULTS) as PlanFunctionalResult[]).map((k) => ({
              value: k, label: FUNC_RESULTS[k].label,
            }))} />
        </div>
        <div>
          <Typography.Text strong>备注（可选）</Typography.Text>
          <Input.TextArea data-testid="plan-func-exec-comment" rows={3} value={comment}
            maxLength={2000} onChange={(e) => setComment(e.target.value)}
            placeholder="失败/阻塞时写清原因与现场，例如：登录接口 500，工单 #123" />
        </div>
        <Typography.Text className="tp-text-sm" type="secondary">
          每次保存都会覆盖当前结论并追加一条历史；计划状态与通过率随之现算。
        </Typography.Text>
        {err && (
          <Alert type="error" showIcon data-testid="plan-func-exec-error"
            message="后端拒绝（原话回显）" description={<EchoBlock text={err} />} />
        )}
      </Space>
    </ModalShell>
  );
}
