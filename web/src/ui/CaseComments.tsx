import EmptyState from "./EmptyState";
// 功能用例评论卡（D197）：两层嵌套；仅创建人可编辑/删除。
import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Input, Space, Typography, message, Modal } from "antd";
import { functionalApi, type CaseComment } from "../api/functional";
import { ApiErr } from "../api/client";
import { fmtTime } from "../shared/timefmt";

function Node({ c, projectId, meId, canWrite, onReply, onChanged }: {
  c: CaseComment;
  projectId: string;
  meId: string;
  canWrite: boolean;
  onReply: (c: CaseComment) => void;
  onChanged: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(c.content);
  const mine = c.created_by === meId;
  async function save(): Promise<void> {
    if (!text.trim()) { message.warning("评论不能为空"); return; }
    try {
      await functionalApi.updateComment(projectId, c.id, text.trim());
      setEditing(false); onChanged();
    } catch { /* toast */ }
  }
  async function remove(): Promise<void> {
    try {
      await functionalApi.deleteComment(projectId, c.id);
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

export default function CaseComments({ projectId, caseId, meId, canWrite, onCount }: {
  projectId: string;
  caseId: string;
  meId: string;
  canWrite: boolean;
  // D1063：把评论总数回填给详情页的页签角标。null＝这次没取到，父级不画数字。
  onCount?: (n: number | null) => void;
}) {
  const [items, setItems] = useState<CaseComment[]>([]);
  const [total, setTotal] = useState(0);
  // err 只装「列表请求失败」这一件事，存的是服务端原话：压成「加载失败，请重试」这种套话
  // 会把后端那句真原因丢掉（同页 fcd-defects-error 的 err 也是直接进 title 的）。
  // 每次 load 开头清一次，否则重试成功后那句旧错误会一直挂着。
  const [err, setErr] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [replyTo, setReplyTo] = useState<CaseComment | null>(null);
  const [busy, setBusy] = useState(false);
  // D1063：回调放进 ref，load 的依赖仍只认 projectId/caseId——否则父级每次渲染
  // 新建的回调会让 useCallback 变脸、useEffect 跟着重发请求。
  const onCountRef = useRef(onCount);
  onCountRef.current = onCount;

  const load = useCallback(async () => {
    setErr(null);
    try {
      const r = await functionalApi.comments(projectId, caseId);
      setItems(r.items); setTotal(r.total);
      // D1063：角标用服务端 total（含回复，与标题「评论（N）」同源）。
      onCountRef.current?.(r.total);
    } catch (e) {
      // 失败不再写成 items=[] + total=0：那等于把「没取到」伪造成「取到但为空」，
      // 于是这一卡同时谎报了标题数字并教用户去写第一条评论。
      setErr(e instanceof ApiErr ? e.message : String(e));
      // D1063：没取到就不画角标——不能把失败演成「0 条」。
      onCountRef.current?.(null);
    }
  }, [projectId, caseId]);
  useEffect(() => { void load(); }, [load]);

  async function submit(): Promise<void> {
    if (!text.trim()) { message.warning("评论不能为空"); return; }
    setBusy(true);
    try {
      await functionalApi.addComment(projectId, caseId, text.trim(), replyTo?.id ?? null);
      setText(""); setReplyTo(null);
      await load();
    } catch { /* toast */ } finally { setBusy(false); }
  }

  return (
    <div data-testid="case-comments">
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
        <EmptyState variant="error" compact testId="case-comments-error" title={err}
          primary={<Button size="small" data-testid="case-comments-retry"
            onClick={() => void load()}>重试本卡片</Button>} />
      ) : items.length === 0 ? <EmptyState compact title="还没有评论" /> : (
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
