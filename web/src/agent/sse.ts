// Agent SSE 订阅：fetch + Authorization 头（EventSource 不能带 header），断线自动续传 Last-Event-ID。
import { getToken } from "../api/client";

export interface AgentEvent {
  seq: number;
  ts: string | null;
  type: string;
  run_id: string | null;
  payload: Record<string, unknown>;
}

export interface SseHandle { close: () => void; }

export function openAgentStream(
  sessionId: string,
  handlers: {
    onEvent: (ev: AgentEvent) => void;
    onOpen?: () => void;
    onDown?: () => void;
  },
): SseHandle {
  let closed = false;
  let lastSeq = 0;
  let controller: AbortController | null = null;

  async function pump() {
    while (!closed) {
      try {
        const res = await fetch("/api/v1/events/agent/" + sessionId, {
          headers: {
            Accept: "text/event-stream",
            Authorization: "Bearer " + (getToken() ?? ""),
            ...(lastSeq > 0 ? { "Last-Event-ID": String(lastSeq) } : {}),
          },
          signal: controller?.signal,
        });
        if (!res.ok || !res.body) throw new Error("sse http " + res.status);
        handlers.onOpen?.();
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let idx;
          while ((idx = buf.indexOf("\n\n")) >= 0) {
            const block = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            const line = block.split("\n").find((x) => x.startsWith("data: "));
            if (!line) continue;
            try {
              const ev = JSON.parse(line.slice(6)) as AgentEvent;
              if (ev.seq > lastSeq) {
                lastSeq = ev.seq;
                handlers.onEvent(ev);
              }
            } catch {
              /* 坏帧丢弃，等待直播补齐 */
            }
          }
        }
      } catch {
        if (closed) return;
      }
      if (closed) return;
      handlers.onDown?.();
      await new Promise((r) => setTimeout(r, 1500));
    }
  }

  controller = new AbortController();
  void pump();
  return {
    close: () => {
      closed = true;
      controller?.abort();
    },
  };
}
