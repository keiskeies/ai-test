// Pilot 试验台（§11.3/§11.4.30 简化版）：项目→会话→消息→SSE 事件流；模式/思考/模型选择器；发送/中断。
// 产品决策（R23）：会话在首次发送时惰性创建（放弃草稿不留垃圾会话）；S0 无页面审批（二期），审批卡提示可中断。
import { useEffect, useRef, useState } from "react";
import { Button, Card, Empty, Select, Space, Tag, Typography, message } from "antd";
import { PauseCircleOutlined, SendOutlined } from "@ant-design/icons";
import { get, getToken, post } from "../api/client";
import { useAuth } from "../auth/store";
import type { ProjectOut } from "../auth/store";
import { openAgentStream } from "../agent/sse";
import type { AgentEvent, SseHandle } from "../agent/sse";
import EventCard from "../agent/EventCard";
import type { EffectMap } from "../agent/EventCard";

type Mode = "PLAN" | "ASK" | "FULL";
type Think = "off" | "low" | "medium" | "high";
type Status = "未开始" | "空闲" | "运行中" | "等待审批";

interface ModelOut { id: string; name: string; model_type: string; enabled: boolean; is_default: boolean; }

export default function Bench() {
  const authProject = useAuth((s) => s.project);
  const [projects, setProjects] = useState<ProjectOut[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [models, setModels] = useState<ModelOut[]>([]);
  const [modelId, setModelId] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("FULL");
  const [thinking, setThinking] = useState<Think>("medium");
  const [armed, setArmed] = useState(false); // 已「开始会话」（会话本体惰性到首条消息）
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>("未开始");
  const [events, setEvents] = useState<AgentEvent[]>([]);
  const [effects, setEffects] = useState<EffectMap>({});
  const [draft, setDraft] = useState("");
  const streamRef = useRef<SseHandle | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    get<{ items: ProjectOut[] }>("/projects?size=200").then((r) => setProjects(r.items)).catch(() => undefined);
    if (authProject) setProjectId(authProject.id);
    // 模型列表：model:cfg:* 仅系统管理员（R19）→ 403 时隐藏选择器，用后端默认模型
    get<{ items: ModelOut[] }>("/model-cfgs?size=200", { silent: true })
      .then((r) => {
        const chat = r.items.filter((m) => m.enabled && m.model_type === "CHAT");
        setModels(chat);
        const d = chat.find((m) => m.is_default);
        if (d) setModelId(d.id);
      })
      .catch(() => setModels([]));
    return () => streamRef.current?.close();
  }, []);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
  }, [events.length]);

  function applyEvent(ev: AgentEvent) {
    if (ev.type === "RUN_END") {
      // 终态事件携带最终状态：WAIT_APPROVAL 表示挂起（S0 无页面审批，可中断）
      const st = String((ev.payload as { status?: string }).status ?? "");
      if (st === "WAIT_APPROVAL") {
        setStatus("等待审批");
      } else {
        setStatus("空闲");
        setRunId(null);
      }
      return;
    }
    if (ev.type === "APPROVAL_REQ") setStatus("等待审批");
    setEvents((old) => (old.some((e) => e.seq === ev.seq) ? old : [...old, ev]));
  }

  function start() {
    if (!projectId) {
      message.warning("请先选择项目");
      return;
    }
    streamRef.current?.close();
    streamRef.current = null;
    setEvents([]);
    setSessionId(null);
    setRunId(null);
    setStatus("空闲");
    setArmed(true);
    void get<{ items: { name: string; effect: "read" | "write" | "destructive" }[] }>(
      "/agent/tools?project_id=" + encodeURIComponent(projectId))
      .then((r) => {
        const m: EffectMap = {};
        for (const t of r.items) m[t.name] = t.effect;
        setEffects(m);
      })
      .catch(() => setEffects({}));
  }

  async function send() {
    const text = draft.trim();
    if (!text || !projectId || status === "运行中") return;
    try {
      let sid = sessionId;
      if (!sid) {
        const s = await post<{ id: string }>("/agent/sessions", {
          project_id: projectId, model_id: modelId ?? undefined, thinking, mode,
        });
        sid = s.id;
        setSessionId(sid);
        streamRef.current = openAgentStream(sid, { onEvent: applyEvent });
      }
      setStatus("运行中");
      const r = await post<{ run_id: string }>("/agent/sessions/" + sid + "/messages", { content: text });
      setRunId(r.run_id);
      setDraft("");
    } catch (e) {
      setStatus(sessionId ? "空闲" : "未开始");
      void e;
    }
  }

  async function interrupt() {
    if (!sessionId || !runId) return;
    try {
      await post("/agent/sessions/" + sessionId + "/interrupt", { run_id: runId }, { silent: true });
    } catch {
      /* 已结束 */
    }
  }

  const running = status === "运行中" || status === "等待审批";
  const canModelSelect = models.length > 0;

  return (
    <div data-testid="bench">
      <div className="tp-page-head">
        <span className="tp-page-title">Pilot 试验台</span>
        <Space>
          <span data-testid="bench-status-tag">
            <Tag color={status === "空闲" ? "green" : status === "运行中" ? "processing" : status === "等待审批" ? "orange" : "default"}>
              状态：<span data-testid="bench-status">{status}</span>
            </Tag>
          </span>
        </Space>
      </div>
      <Card styles={{ body: { padding: 16 } }}>
        <Space wrap size={12} style={{ marginBottom: 12 }}>
          <Select
            data-testid="bench-project-select"
            placeholder="选择项目"
            style={{ minWidth: 220 }}
            value={projectId}
            disabled={armed}
            options={projects.map((p) => ({ value: p.id, label: p.name }))}
            onChange={(v) => setProjectId(v)}
          />
          <Button type="primary" data-testid="bench-start" disabled={!projectId || running} onClick={start}>
            {armed ? "重新开始" : "开始新会话"}
          </Button>
        </Space>
        {armed && (
          <div style={{ display: "flex", gap: 16, alignItems: "flex-start" }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div
                ref={listRef}
                style={{ height: "calc(100vh - 330px)", minHeight: 320, overflowY: "auto", paddingRight: 8 }}>
                {events.length === 0 && (
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="发一条消息，看 Pilot 一步步干活" style={{ marginTop: 48 }} />
                )}
                {events.map((ev) => (
                  <EventCard key={ev.seq} ev={ev} effects={effects} />
                ))}
              </div>
              <div style={{ borderTop: "1px solid #EBEEF0", paddingTop: 12, marginTop: 4 }}>
                <Space.Compact style={{ width: "100%" }}>
                  <textarea
                    data-testid="bench-input"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void send();
                    }}
                    placeholder="例如：帮我建一个查询订单接口（Ctrl+Enter 发送）"
                    rows={2}
                    style={{
                      flex: 1, resize: "none", borderRadius: "6px 0 0 6px", border: "1px solid #E2E6E9",
                      padding: "8px 12px", fontSize: 14, outline: "none", fontFamily: "inherit",
                    }}
                  />
                  <Button
                    type="primary" icon={<SendOutlined />} data-testid="bench-send"
                    disabled={!draft.trim() || running} loading={status === "运行中"} onClick={() => void send()}>
                    发送
                  </Button>
                  {running && (
                    <Button danger icon={<PauseCircleOutlined />} data-testid="bench-interrupt" onClick={() => void interrupt()}>
                      中断
                    </Button>
                  )}
                </Space.Compact>
              </div>
            </div>
            <div style={{ width: 200, flexShrink: 0, borderLeft: "1px solid #EBEEF0", paddingLeft: 16 }}>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>运行配置</Typography.Text>
              <div style={{ marginTop: 8 }}>
                <Typography.Text style={{ fontSize: 12 }}>权限模式</Typography.Text>
                <Select
                  data-testid="bench-mode-select" style={{ width: "100%", marginTop: 4 }} value={mode}
                  disabled={running || sessionId !== null}
                  onChange={(v) => setMode(v)}
                  options={[
                    { value: "PLAN", label: "只读（PLAN）" },
                    { value: "ASK", label: "询问（ASK）" },
                    { value: "FULL", label: "全自动（FULL）" },
                  ]}
                />
              </div>
              <div style={{ marginTop: 12 }}>
                <Typography.Text style={{ fontSize: 12 }}>思考强度</Typography.Text>
                <Select
                  data-testid="bench-thinking-select" style={{ width: "100%", marginTop: 4 }} value={thinking}
                  disabled={running || sessionId !== null}
                  onChange={(v) => setThinking(v)}
                  options={[
                    { value: "off", label: "关闭" },
                    { value: "low", label: "低" },
                    { value: "medium", label: "中（默认）" },
                    { value: "high", label: "高" },
                  ]}
                />
              </div>
              {canModelSelect && (
                <div style={{ marginTop: 12 }}>
                  <Typography.Text style={{ fontSize: 12 }}>模型</Typography.Text>
                  <Select
                    data-testid="bench-model-select" style={{ width: "100%", marginTop: 4 }} value={modelId ?? undefined}
                    disabled={running || sessionId !== null} placeholder="平台默认模型"
                    onChange={(v) => setModelId(v)}
                    options={models.map((m) => ({ value: m.id, label: m.name + (m.is_default ? "（默认）" : "") }))}
                  />
                </div>
              )}
              {getToken() && (
                <Typography.Text type="secondary" style={{ fontSize: 12, display: "block", marginTop: 12 }}>
                  提示：写类操作会真实落库，试验请用演示项目。
                </Typography.Text>
              )}
            </div>
          </div>
        )}
        {!armed && (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="选择项目并点「开始新会话」" style={{ margin: "40px 0" }} />
        )}
      </Card>
    </div>
  );
}
