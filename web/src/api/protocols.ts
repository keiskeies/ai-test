// D399：协议词表（后端 /api-protocols 的唯一镜像）。
// 前端不手抄协议清单：未上线协议由后端 enabled=false 下发，这里只负责取数与兜底。
import { useEffect, useState } from "react";
import { get } from "../api/client";

export interface ProtocolItem {
  value: string;
  label: string;
  enabled: boolean;
  batch: string;
}

/** 取不到词表时的兜底：只留 HTTP（旧行为），不凭空造别的协议入口。 */
const HTTP_ONLY: ProtocolItem[] = [
  { value: "http", label: "HTTP/HTTPS", enabled: true, batch: "已支持" },
];

export function useProtocols(projectId: string | undefined): {
  items: ProtocolItem[];
  batch: string;
  failed: boolean;
} {
  const [items, setItems] = useState<ProtocolItem[]>(HTTP_ONLY);
  const [batch, setBatch] = useState("D399");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    void (async () => {
      try {
        const out = await get<{ items: ProtocolItem[]; batch: string }>(
          "/api-protocols?project_id=" + encodeURIComponent(projectId), { silent: true });
        if (cancelled) return;
        setItems(out.items.length ? out.items : HTTP_ONLY);
        setBatch(out.batch || "D399");
        setFailed(false);
      } catch {
        if (cancelled) return;
        // 取不到就按旧行为只画 HTTP：不画一个无法确认可用的协议入口。
        setItems(HTTP_ONLY);
        setFailed(true);
      }
    })();
    return () => { cancelled = true; };
  }, [projectId]);
  return { items, batch, failed };
}

/** 非 HTTP 的展示标识（与后端 protocol_specs.derive_identity 同口径，只用于预览）。 */
export function protocolIdentity(protocol: string, req: Record<string, unknown> | null): string {
  const r = req ?? {};
  if (protocol === "tcp") {
    const host = String(r.host ?? "").trim();
    const port = String(r.port ?? "").trim();
    return host ? host + (port ? ":" + port : "") : "";
  }
  if (protocol === "sql") return String(r.data_source ?? "").trim();
  if (protocol === "websocket") return String(r.url ?? "").trim();
  // SSH 的投影是环境连接 id（凭据不在请求里，没有 host/user 可拼）
  if (protocol === "ssh") return String(r.connection ?? "").trim();
  // MQTT/AMQP 同口径：连接 id + 业务标识（topic / 队列或交换机+路由键）
  if (protocol === "mqtt") {
    const conn = String(r.connection ?? "").trim();
    const topic = String(r.topic ?? "").trim();
    return conn ? conn + (topic ? " " + topic : "") : "";
  }
  if (protocol === "amqp") {
    const conn = String(r.connection ?? "").trim();
    const queue = String(r.queue ?? "").trim();
    const exchange = String(r.exchange ?? "").trim();
    const routing = String(r.routing_key ?? "").trim();
    const target = queue || ((exchange || "default") + "/" + routing).replace(/\/$/, "");
    return conn ? conn + (target ? " " + target : "") : "";
  }
  return "";
}
