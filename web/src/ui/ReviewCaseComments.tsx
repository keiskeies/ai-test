import EmptyState from "./EmptyState";
// 评审用例评论卡（D675）：两层嵌套；仅创建人可编辑/删除。
// 形状与 ui/CaseComments.tsx、ui/PlanComments.tsx 同族（仓里第三份评论卡）——差别只有
// 数据源是 reviewApi、父指针是 (review_id, case_id)。比那两张多一条 locked 腿：列表
// 读面 403（无权限）时画 variant="locked" 且不给重试——与 pages/caseReview/
// ReviewWorkbench.tsx 的 AxisFail 同口径，重试救不回「服务端拒了你」。
import { useCallback, useEffect, useState } from "react";
import { Button, Input, Space, Typography, message, Modal } from "antd";
import { reviewApi, type ReviewCaseComment } from "../api/review";
import { ApiErr } from "../api/client";
import { fmtTime } from "../shared/timefmt";

function Node({ c, projectId, meId, canWrite, onReply, onChanged }: {
  c: ReviewCaseComment;
  projectId: string;
  meId: string;
  canWrite: boolean;
  onReply: (c: ReviewCaseComment) => void;
  onChanged: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(c.content);
  const mine = c.created_by === meId;
  async function save(): Promise<void> {
    if (!text.trim()) { message.warning("评论不能为空"); return; }
    try {
      await reviewApi.updateCaseComment(projectId, c.id, text.trim());
      setEditing(false); onChanged();
    } catch { /* toast */ }
  }
  async function remove(): Promise<void> {
    try {
      await reviewApi.deleteCaseComment(projectId, c.id);
      message.success("评论已删除");
      onChanged();
    } catch { /* toast */ }
  }
  return (
    <div style={{ padding: "8px 0", borderBottom: "1px solid var(--tp-border-color, #eee)" }}>
      <Space size={8} wrap>
        <Typography.Text strong>{c.created_by_name ?? c.created_by}</Typography.Text>
        {c.parent_id && c.reply_user_name && (
          <Typography.Text type="secondary" className="tp-text-sm">回复 @{c.reply_user_name}</Typography.Text>
        )}
        <Typography.Text type="secondary" className="tp-text-sm">{fmtTime(c.created_at) ?? "—"}</Typography.Text>
      </Space>
      {editing ? (
        <Space direction="vertical" size={6} style={{ width: "100%", marginTop: 6 }}>
          <Input.TextArea rows={3} value={text} onChange={(e) => setText(e.target.value)} />
          <Space>
            <Button size="small" type="primary" onClick={() => void save()}>保存</Button>
            <Button size="small" onClick={() => { setEditing(false); setText(c.content); }}>取消</Button>
          </Space>
        </Space>
      ) : (
        <>
          <Typography.Paragraph style={{ margin: "6px 0", whiteSpace: "pre-wrap" }}>{c.content}</Typography.Paragraph>
          <Space size={4}>
            {canWrite && !c.parent_id && (
              <Button size="small" type="link" onClick={() => onReply(c)}>回复</Button>
            )}
            {mine && canWrite && (
              <>
                <Button size="small" type="link" onClick={() => setEditing(true)}>编辑</Button>
                <Button size="small" type="link" danger onClick={() => {
                  Modal.confirm({
                    centered: true, title: "删除这条评论？",
                    content: c.children.length ? "它的回复会一并删除。" : "删除后无法恢复。",
                    okText: "删除", okButtonProps: { danger: true }, cancelText: "取消",
                    onOk: () => void remove(),
                  });
                }}>删除</Button>
              </>
            )}
          </Space>
        </>
      )}
      {c.children.length > 0 && (
        <div style={{ marginLeft: 24, marginTop: 4 }}>
          {c.children.map((child) => (
            <Node key={child.id} c={child} projectId={projectId} meId={meId} canWrite={canWrite}
              onReply={onReply} onChanged={onChanged} />
          ))}
        </div>
      )}
    </div>
  );
}

export default function ReviewCaseComments({ projectId, reviewId, caseId, meId, canWrite }: {
  projectId: string;
  reviewId: string;
  caseId: string;
  meId: string;
  canWrite: boolean;
}) {
  const [items, setItems] = useState<ReviewCaseComment[]>([]);
  const [total, setTotal] = useState(0);
  // err 只装「列表请求失败且不是 403」这件事，存服务端原话（与 CaseComments 同口径）：
  // 压成套话会把后端那句真原因丢掉。locked 单独装 403（无权限）——那是另一句话，
  // 重试救不回来，所以它走 locked 变体、不摆重试钮。每次 load 开头两个都清。
  const [err, setErr] = useState<string | null>(null);
  const [locked, setLocked] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [replyTo, setReplyTo] = useState<ReviewCaseComment | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setErr(null);
    setLocked(null);
    try {
      const r = await reviewApi.caseComments(projectId, reviewId, caseId);
      setItems(r.items); setTotal(r.total);
    } catch (e) {
      // 403 = 服务端拒了你（无权限）：画 locked、不给重试（重试也救不回来）；
      // 其余失败 = 没取到：画 error + 重试。两句不同的话，不混成一个「暂无」。
      if (e instanceof ApiErr && e.status === 403) {
        setLocked(e.message);
      } else {
        setErr(e instanceof ApiErr ? e.message : String(e));
      }
    }
  }, [projectId, reviewId, caseId]);
  useEffect(() => { void load(); }, [load]);

  async function submit(): Promise<void> {
    if (!text.trim()) { message.warning("评论不能为空"); return; }
    setBusy(true);
    try {
      await reviewApi.addCaseComment(projectId, reviewId, caseId, text.trim(), replyTo?.id ?? null);
      setText(""); setReplyTo(null);
      await load();
    } catch { /* toast */ } finally { setBusy(false); }
  }

  return (
    <div data-testid="review-case-comments">
      {/* 拿不到总数不画数字：失败/无权限时 total 没取到，画「评论（0）」就是报一个没取到的数
          （口径纪律：缺失画 —，与「一条都没有」区分开）。 */}
      <Typography.Title level={5} style={{ marginTop: 0 }}>
        {err || locked ? "评论（—）" : `评论（${total}）`}
      </Typography.Title>
      {replyTo && (
        <Typography.Text type="secondary" className="tp-text-sm">
          正在回复 @{replyTo.created_by_name ?? replyTo.created_by}
          <Button size="small" type="link" onClick={() => setReplyTo(null)}>取消</Button>
        </Typography.Text>
      )}
      {locked ? (
        <EmptyState variant="locked" compact testId="review-case-comments-locked" title={locked} />
      ) : err ? (
        <EmptyState variant="error" compact testId="review-case-comments-error" title={err}
          primary={<Button size="small" data-testid="review-case-comments-retry"
            onClick={() => void load()}>重试本卡片</Button>} />
      ) : items.length === 0 ? (
        /* D417 无把手空态（D675）：「还没有评论」是**取到但为空**的那一格，不是「没取到」
           （没取到走 error + 重试，无权限走 locked）。评论只能由「发表评论」那个 TextArea +
           按钮产生，那一格在 canWrite=true 时常驻在卡片底部——空态本身再摆一个「写第一条
           评论」的钮就是同一动作的第二个入口（假门），与 CaseComments/PlanComments/
           defectDetail 的评论卡空态同类同形，所以这里不摆 primary，只记进基线。 */
        <EmptyState compact title="还没有评论" />
      ) : (
        <div>{items.map((c) => (
          <Node key={c.id} c={c} projectId={projectId} meId={meId} canWrite={canWrite}
            onReply={setReplyTo} onChanged={() => void load()} />
        ))}</div>
      )}
      {/* 写区跟 canWrite 走；但 locked（403）腿连写区都不画——服务端已明说没权限，
          再摆一枚写钮就是假门（与行内入口「无权限不渲染」同一口径）。 */}
      {canWrite && !locked && (
        <Space direction="vertical" size={6} style={{ width: "100%", marginTop: 12 }}>
          <Input.TextArea rows={3} value={text} placeholder={replyTo ? "回复" : "写评论"}
            onChange={(e) => setText(e.target.value)} />
          <Button type="primary" loading={busy} onClick={() => void submit()}>发表评论</Button>
        </Space>
      )}
    </div>
  );
}