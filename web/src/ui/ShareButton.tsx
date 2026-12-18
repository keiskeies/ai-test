// 分享按钮（D202）：创建/列出/吊销公开链接，复制完整 URL。
//
// D318：项目应用开关 share.enable 关掉时整颗钮不画（不是禁用）——口径同 D165 的权限位。
// 后端 share_link_create 同时拒 application_disabled，所以这里藏的不是唯一防线，
// 而是「按钮摆着、点了必失败」这种假门。
import { useCallback, useState } from "react";
import {
  Button, Input, Space, Table, Tag, Typography, message,
} from "antd";
import { shareApi, shareUrl, type ShareLink } from "../api/share";
import { ApiErr } from "../api/client";
import { useAppEnabled } from "../shared/projectApps";
import EmptyState from "./EmptyState";
import ModalShell from "./ModalShell";

export default function ShareButton({ projectId, targetType, targetId, title }: {
  projectId: string;
  targetType: "report" | "plan_report" | "api_doc" | "perf_report";
  targetId: string;
  title: string;
}) {
  const [open, setOpen] = useState(false);
  const [links, setLinks] = useState<ShareLink[] | null>(null);
  // D620（随号）：读失败要说出来，不许吞成「还没有分享链接」——「加载失败」和「没权限/没建过」
  // 是两句不同的话（台账 E §4 K2）。null=没取到，[]=真没有。
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [expires, setExpires] = useState("");
  const [busy, setBusy] = useState(false);
  const enabled = useAppEnabled(projectId, "share.enable");

  const load = useCallback(async () => {
    try {
      const r = await shareApi.list(projectId, targetType, targetId);
      setLinks(r.items); setLoadErr(null);
    } catch (e) {
      setLinks(null);
      setLoadErr(e instanceof ApiErr ? e.message : "分享链接读取失败");
    }
  }, [projectId, targetType, targetId]);

  async function create(): Promise<void> {
    setBusy(true);
    try {
      const out = await shareApi.create({
        project_id: projectId, target_type: targetType, target_id: targetId, title,
        password: password || undefined,
        expires_at: expires ? new Date(expires).toISOString() : null,
      });
      setPassword(""); setExpires("");
      const url = shareUrl(out.token);
      void navigator.clipboard?.writeText(url);
      message.success("分享链接已创建并复制：" + url);
      await load();
    } catch (e) {
      message.error(e instanceof ApiErr ? e.message : "创建失败");
    } finally { setBusy(false); }
  }

  // 开关关 → 整颗钮不画。放在所有 hook 之后（早退不能把 hook 留在后面）。
  if (!enabled) return null;

  return (
    <>
      <Button size="small" data-testid="share-open" onClick={() => { setOpen(true); void load(); }}>
        分享
      </Button>
      <ModalShell open={open} onCancel={() => setOpen(false)} centered size="lg"
        title={"分享：" + title} footer={null}>
        <Space direction="vertical" size={10} style={{ width: "100%" }}>
          <Space wrap>
            <Input placeholder="访问密码（可选）" value={password} style={{ width: 200 }}
              onChange={(e) => setPassword(e.target.value)} />
            <Input type="datetime-local" value={expires} style={{ width: 220 }}
              onChange={(e) => setExpires(e.target.value)} />
            <Button type="primary" loading={busy} data-testid="share-create" onClick={() => void create()}>
              创建链接
            </Button>
          </Space>
          {loadErr ? (
            <EmptyState compact variant="error" title="分享链接读取失败" desc={loadErr}
              primary={<Button size="small" data-testid="share-retry" onClick={() => void load()}>重试</Button>}
              testId="share-load-error" />
          ) : (
          <Table rowKey="id" size="small" pagination={false} dataSource={links ?? []}
            locale={{ emptyText: "还没有分享链接" }}
            columns={[
              { title: "链接", key: "url", render: (_, r) => (
                <Typography.Text code className="tp-text-sm" copyable={{ text: shareUrl(r.token) }}>
                  {r.share_path}
                </Typography.Text>) },
              { title: "密码", dataIndex: "has_password", width: 70, render: (v: boolean) => v ? <Tag>有</Tag> : "—" },
              { title: "过期", key: "exp", width: 150, render: (_, r) => r.expires_at ?? "永不过期" },
              { title: "访问", dataIndex: "view_count", width: 70 },
              { title: "状态", key: "st", width: 80, render: (_, r) => r.revoked_at
                ? <Tag>已吊销</Tag> : <Tag color="green">有效</Tag> },
              { title: "", key: "ops", width: 80, render: (_, r) => !r.revoked_at && (
                <Button size="small" danger onClick={async () => {
                  await shareApi.revoke(projectId, r.id);
                  message.success("已吊销");
                  await load();
                }}>吊销</Button>) },
            ]} />
          )}
        </Space>
      </ModalShell>
    </>
  );
}
