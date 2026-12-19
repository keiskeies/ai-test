// 环境变更历史抽屉（0133，对齐 MS EnvironmentHistoryDetail）。
// 数据来自后端 GET /envs/{env_id}/history（shared.object_change 的 append-only 流水：
// 每次 env_update 落一条字段级前后值，敏感材料已由写侧脱敏不留明文/密文）。
// 三态：加载中 / 失败（带重试）/ 空（「还没有变更记录」）。不把失败画成没有历史。
import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Spin, Tag, Typography } from "antd";
import DrawerShell from "../ui/DrawerShell";
import EmptyState from "../ui/EmptyState";
import { get } from "./client";
import { fmtTime } from "../shared/timefmt";

export interface EnvHistoryChange {
  field: string;
  from?: unknown;
  to?: unknown;
}

export interface EnvHistoryRow {
  id: string;
  seq: number;
  action: string;
  entry: string;
  actor_id?: string | null;
  actor_name?: string | null;
  changes: EnvHistoryChange[];
  ts?: string | null;
}

interface EnvHistoryOut {
  items: EnvHistoryRow[];
  truncated?: boolean;
}

/** 值摘要：对象/数组 JSON 化并截断；空值画「—」。 */
function showVal(v: unknown): string {
  if (v === undefined || v === null || v === "") return "—";
  if (typeof v === "string") return v.length > 160 ? v.slice(0, 160) + "…" : v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  try {
    const s = JSON.stringify(v);
    return s.length > 160 ? s.slice(0, 160) + "…" : s;
  } catch {
    return String(v);
  }
}

const FIELD_LABEL: Record<string, string> = {
  name: "名称",
  position: "序号",
  config: "环境配置",
  secrets: "凭据（已脱敏）",
};

export default function EnvHistoryDrawer({ open, onClose, projectId, envId, envName }: {
  open: boolean;
  onClose: () => void;
  projectId: string;
  envId: string;
  envName: string;
}) {
  const [state, setState] = useState<"idle" | "loading" | "error" | "ok">("idle");
  const [rows, setRows] = useState<EnvHistoryRow[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [errText, setErrText] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  const load = useCallback(async () => {
    if (!envId) return;
    setState("loading");
    setErrText(null);
    try {
      const out = await get<EnvHistoryOut>(
        "/envs/" + encodeURIComponent(envId) + "/history?project_id="
        + encodeURIComponent(projectId), { silent: true });
      setRows(out?.items ?? []);
      setTruncated(out?.truncated === true);
      setState("ok");
    } catch (e) {
      setErrText(e instanceof Error ? e.message : "变更历史没取到");
      setState("error");
    }
  }, [projectId, envId]);

  useEffect(() => {
    if (open) void load();
  }, [open, load, nonce]);

  return (
    <DrawerShell open={open} onClose={onClose} title={"变更历史：" + envName}
      extra={<Button size="small" data-testid="env-history-refresh"
        onClick={() => setNonce((n) => n + 1)}>刷新</Button>}>
      <div data-testid="env-history">
        {state === "loading" && (
          <div data-testid="env-history-loading" style={{ padding: 24, textAlign: "center" }}><Spin /></div>
        )}
        {state === "error" && (
          <Alert type="error" showIcon data-testid="env-history-error"
            message="变更历史加载失败" description={errText ?? "请稍后重试"}
            action={<Button size="small" data-testid="env-history-retry"
              onClick={() => setNonce((n) => n + 1)}>重试</Button>} />
        )}
        {state === "ok" && rows.length === 0 && (
          <EmptyState variant="first" title="还没有变更记录"
            desc="保存环境（名称/序号/变量/域名/认证等）后，每次改动会在这里留下一条字段级记录。" />
        )}
        {state === "ok" && rows.length > 0 && (
          <div data-testid="env-history-list" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {truncated && (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="env-history-truncated">
                只显示最近 100 条变更；更早的记录仍保留在库中。
              </Typography.Text>
            )}
            {rows.map((r) => (
              <div key={r.id} data-testid={"env-history-row-" + r.seq}
                style={{ border: "1px solid var(--tp-split)", borderRadius: 8, padding: 10 }}>
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <Tag data-testid="env-history-seq">#{r.seq}</Tag>
                  <Typography.Text className="tp-text-sm" data-testid="env-history-ts">
                    {fmtTime(r.ts, { seconds: true }) ?? "—"}
                  </Typography.Text>
                  <Typography.Text className="tp-text-sm" data-testid="env-history-actor">
                    {r.actor_name ?? "—"}
                  </Typography.Text>
                  <Tag>{r.action}</Tag>
                  <Typography.Text type="secondary" className="tp-text-xs">{r.entry}</Typography.Text>
                </div>
                {r.changes.length === 0 ? (
                  <Typography.Text type="secondary" className="tp-text-sm">（无字段差异）</Typography.Text>
                ) : (
                  <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                    {r.changes.map((c, i) => (
                      <li key={i} className="tp-text-sm" data-testid="env-history-change">
                        <strong>{FIELD_LABEL[c.field] ?? c.field}</strong>
                        {"："}
                        <span title={showVal(c.from)}>{showVal(c.from)}</span>
                        {" → "}
                        <span title={showVal(c.to)}>{showVal(c.to)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </DrawerShell>
  );
}
