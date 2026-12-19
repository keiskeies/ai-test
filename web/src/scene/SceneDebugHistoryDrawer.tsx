// 场景调试历史抽屉（0133，对齐 MS 场景编辑器 debug_history 入口）。
// 打开时按 (project, subject_id=scenario, include_debug=true) 查最近 10 次调试运行。
// 三态纪律：取数中/失败（带重试）/取到但为空（说明如何产生：点顶栏「调试」）——
// 不把失败画成「没有调试记录」。状态词表复用 shared/runVocab.STATUSES，未收录原样输出原码。
import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Spin, Table, Tag, Typography } from "antd";
import DrawerShell from "../ui/DrawerShell";
import EmptyState from "../ui/EmptyState";
import { sceneApi } from "../api/scene";
import { STATUSES } from "../shared/runVocab";
import { fmtTime } from "../shared/timefmt";

export interface DebugRunRow {
  id: string;
  subject_name: string;
  title?: string | null;
  status: string;
  trigger: string;
  created_at: string | null;
  started_at?: string | null;
  finished_at?: string | null;
  pass_rate?: number | null;
}

export default function SceneDebugHistoryDrawer({ open, onClose, projectId, scenarioId }: {
  open: boolean;
  onClose: () => void;
  projectId: string;
  scenarioId: string;
}) {
  const [state, setState] = useState<"idle" | "loading" | "error" | "ok">("idle");
  const [rows, setRows] = useState<DebugRunRow[]>([]);
  const [errText, setErrText] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  const load = useCallback(async () => {
    setState("loading");
    setErrText(null);
    try {
      const page = await sceneApi.debugRuns(projectId, scenarioId, 10);
      setRows(page.items ?? []);
      setState("ok");
    } catch (e) {
      setErrText(e instanceof Error ? e.message : "调试历史没取到");
      setState("error");
    }
  }, [projectId, scenarioId]);

  useEffect(() => {
    if (open) void load();
  }, [open, load, nonce]);

  return (
    <DrawerShell open={open} onClose={onClose} title="调试历史"
      extra={<Button size="small" data-testid="debug-history-refresh"
        onClick={() => setNonce((n) => n + 1)}>刷新</Button>}>
      <div data-testid="scene-debug-history">
        {state === "loading" && (
          <div data-testid="debug-history-loading" style={{ padding: 24, textAlign: "center" }}>
            <Spin />
          </div>
        )}
        {state === "error" && (
          <Alert type="error" showIcon data-testid="debug-history-error"
            message="调试历史加载失败" description={errText ?? "请稍后重试"}
            action={<Button size="small" data-testid="debug-history-retry"
              onClick={() => setNonce((n) => n + 1)}>重试</Button>} />
        )}
        {state === "ok" && rows.length === 0 && (
          <EmptyState variant="first" title="还没有调试记录"
            desc="点顶栏「调试」会跑当前未保存草稿并在这里留下一条记录。" />
        )}
        {state === "ok" && rows.length > 0 && (
          <Table<DebugRunRow> size="small" rowKey="id" pagination={false}
            data-testid="debug-history-table" dataSource={rows}
            columns={[
              {
                title: "时间", key: "at", width: 160,
                render: (_, r) => (
                  <Typography.Text className="tp-text-sm" data-testid="debug-history-at">
                    {fmtTime(r.started_at ?? r.created_at, { seconds: true }) ?? "—"}
                  </Typography.Text>
                ),
              },
              {
                title: "结果", key: "status", width: 110,
                render: (_, r) => {
                  const known = STATUSES[r.status];
                  return <Tag data-testid="debug-history-status">{known ? known.label : r.status}</Tag>;
                },
              },
              {
                title: "对象", key: "name",
                render: (_, r) => <span>{r.title ?? r.subject_name}</span>,
              },
              {
                title: "报告", key: "link", width: 100,
                render: (_, r) => (
                  <a href={"#/reports/" + r.id} data-testid={"debug-history-link-" + r.id}
                    onClick={onClose}>查看</a>
                ),
              },
            ]} />
        )}
      </div>
    </DrawerShell>
  );
}
