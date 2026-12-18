import EmptyState from "./EmptyState";
// 计划评论卡（缺口②，2026-12-17）：两层嵌套；仅创建人可编辑/删除。
// 形状与 ui/CaseComments.tsx 同族（仓里第二份评论卡）——差别只有数据源是 planApi、
// 父指针是 plan_id。两层嵌套、所有权口径、错误态、空态全部照搬那张卡，不另起口径。
import { useCallback, useEffect, useState } from "react";
import { Button, Input, Space, Typography, message, Modal } from "antd";
import { planApi, type PlanComment } from "../api/plan";
import { ApiErr } from "../api/client";
import { fmtTime } from "../shared/timefmt";

function Node({ c, projectId, meId, canWrite, onReply, onChanged }: {
  c: PlanComment;
  projectId: string;
  meId: string;
  canWrite: boolean;
  onReply: (c: PlanComment) => void;
  onChanged: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(c.content);
  const mine = c.created_by === meId;
  async function save(): Promise<void> {
    if (!text.trim()) { message.warning("评论不能为空"); return; }
    try {
      await planApi.updateComment(projectId, c.id, text.trim());
      setEditing(false); onChanged();
    } catch { /* toast */ }
  }
  async function remove(): Promise<void> {
    try {
      await planApi.deleteComment(projectId, c.id);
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

export default function PlanComments({ projectId, planId, meId, canWrite }: {
  projectId: string;
  planId: string;
  meId: string;
  canWrite: boolean;
}) {
  const [items, setItems] = useState<PlanComment[]>([]);
  const [total, setTotal] = useState(0);
  // err 只装「列表请求失败」这一件事，存的是服务端原话（与 CaseComments 同口径）：
  // 压成套话会把后端那句真原因丢掉。每次 load 开头清一次，否则重试成功后旧错误一直挂着。
  const [err, setErr] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [replyTo, setReplyTo] = useState<PlanComment | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setErr(null);
    try {
      const r = await planApi.comments(projectId, planId);
      setItems(r.items); setTotal(r.total);
    } catch (e) {
      // 失败不写成 items=[] + total=0：那等于把「没取到」伪造成「取到但为空」。
      setErr(e instanceof ApiErr ? e.message : String(e));
    }
  }, [projectId, planId]);
  useEffect(() => { void load(); }, [load]);

  async function submit(): Promise<void> {
    if (!text.trim()) { message.warning("评论不能为空"); return; }
    setBusy(true);
    try {
      await planApi.addComment(projectId, planId, text.trim(), replyTo?.id ?? null);
      setText(""); setReplyTo(null);
      await load();
    } catch { /* toast */ } finally { setBusy(false); }
  }

  return (
    <div data-testid="plan-comments">
      {/* 拿不到总数不画数字：失败时 total 是上一次的值或初始 0，画「评论（0）」就是
          报出一个没取到的数（口径纪律：缺失画 —，与「一条都没有」区分开）。 */}
      <Typography.Title level={5} style={{ marginTop: 0 }}>
        {err ? "评论（—）" : `评论（${total}）`}
      </Typography.Title>
      {replyTo && (
        <Typography.Text type="secondary" className="tp-text-sm">
          正在回复 @{replyTo.created_by_name ?? replyTo.created_by}
          <Button size="small" type="link" onClick={() => setReplyTo(null)}>取消</Button>
        </Typography.Text>
      )}
      {err ? (
        <EmptyState variant="error" compact testId="plan-comments-error" title={err}
          primary={<Button size="small" data-testid="plan-comments-retry"
            onClick={() => void load()}>重试本卡片</Button>} />
      ) : items.length === 0 ? (
        /* D417 无把手空态（缺口②）：「还没有评论」是**取到但为空**的那一格，不是「没取到」
           （没取到走上面的 error + 重试）。评论只能由「发表评论」那个 TextArea + 按钮产生，
           那一格在 canWrite=true 时常驻在卡片底部——空态本身再摆一个「写第一条评论」的钮
           就是同一动作的第二个入口（假门），与 defectDetail.tsx:555 的评论卡空态同类同形，
           所以这里不摆 primary，只记进 emptyStateActions 基线。 */
        <EmptyState compact title="还没有评论" />
      ) : (
        <div>{items.map((c) => (
          <Node key={c.id} c={c} projectId={projectId} meId={meId} canWrite={canWrite}
            onReply={setReplyTo} onChanged={() => void load()} />
        ))}</div>
      )}
      {canWrite && (
        <Space direction="vertical" size={6} style={{ width: "100%", marginTop: 12 }}>
          <Input.TextArea rows={3} value={text} placeholder={replyTo ? "回复" : "写评论"}
            onChange={(e) => setText(e.target.value)} />
          <Button type="primary" loading={busy} onClick={() => void submit()}>发表评论</Button>
        </Space>
      )}
    </div>
  );
}
