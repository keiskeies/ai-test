// 输入区（2026-12-04 从 bench.tsx 搬出）。
//
// 一个圆角容器把「打字的地方」和「这一轮用什么档」兜在一起：会话参数原先挂在页头那条
// 筛选条上，离发送键太远，人在按下发送之前还要回头找它。
//
// 三个选择器仍是 antd Select（不是自绘芯片）：testid、禁用口径、下拉行为都被既有测试钉着，
// 而 borderless + 芯片底就是它们在这里该有的样子。参考图上的「+ / 回形针 / 麦克风」本后端
// 没有对应的入口（不接附件、不接语音），画上去就是三个点了没反应的按钮，不画。
import { Button, Select } from "antd";
import { ArrowUpOutlined, SafetyOutlined, StopOutlined } from "../ui/icons";

export interface ComposerProps {
  draft: string;
  onDraft: (v: string) => void;
  onSend: () => void;
  onInterrupt: () => void;
  /** 锁发送的唯一口径 = running || 回放中（历史没喂完就发送 = 消息插进半截时间线）。 */
  busy: boolean;
  /** 中断钮只在真的挂着一个 run 时出现（等待审批也算挂着）。 */
  running: boolean;
  sending: boolean;
  mode: string;
  thinking: string;
  modelId: string | null;
  modeOptions: Array<{ value: string; label: string }>;
  models: Array<{ id: string; name: string; is_default: boolean; supports_tools: boolean }>;
  canModelSelect: boolean;
  /** 会话一旦建成，三个参数就锁死（它们是建会话时的入参，事后改不动）。 */
  locked: boolean;
  onMode: (v: string) => void;
  onThinking: (v: string) => void;
  onModel: (v: string) => void;
  /** 展开模型下拉前重拉一次清单：供应商页刚保存的模型不必整页刷新才能选。 */
  onRefreshModels: () => void;
}

const THINK_OPTIONS = [
  { value: "off", label: "思考：关闭" },
  { value: "low", label: "思考：低" },
  { value: "medium", label: "思考：中（默认）" },
  { value: "high", label: "思考：高" },
];

export default function Composer(p: ComposerProps) {
  return (
    <div className="tpw-composer" data-testid="bench-composer">
      <textarea
        data-testid="bench-input"
        className="tpw-composer-input"
        value={p.draft}
        onChange={(e) => p.onDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) p.onSend();
        }}
        placeholder="例如：帮我建一个查询订单接口（Ctrl+Enter 发送）"
        rows={2}
      />
      <div className="tpw-composer-bar">
        {/* 对齐参考图：左边权限档（平面文字 + 盾牌），右边「模型 · 思考档」一颗胶囊
            加圆形发送键。下拉层要抬到 Pilot 窗（z 1200）之上，否则 Select 展开的
            选项会被窗口整个盖住。 */}
        <div className="tpw-composer-left">
          <span className="tpw-mode">
            <SafetyOutlined />
            <Select
              data-testid="bench-mode-select" className="tpw-chip tpw-chip-plain"
              variant="borderless" popupMatchSelectWidth={false} value={p.mode}
              disabled={p.running || p.locked}
              classNames={{ popup: { root: "tpf-popup" } }}
              onChange={(v) => p.onMode(v)} options={p.modeOptions}
            />
          </span>
        </div>
        <div className="tpw-composer-actions">
          <div className="tpw-model-chip">
            {p.canModelSelect && (
              // D104 D 态：supports_tools=false 的模型照样可选（后端 gateway 丢 tools
              // 优雅降级，禁选/隐藏都是过度纠正），但必须明说它不带工具。
              <Select
                data-testid="bench-model-select" className="tpw-chip tpw-chip-model"
                variant="borderless" popupMatchSelectWidth={false} value={p.modelId ?? undefined}
                disabled={p.running || p.locked} placeholder="平台默认模型"
                suffixIcon={null}
                classNames={{ popup: { root: "tpf-popup" } }}
                onOpenChange={(v) => { if (v) p.onRefreshModels(); }}
                onChange={(v) => p.onModel(v)}
                showSearch optionFilterProp="label"
                options={p.models.map((m) => ({
                  value: m.id,
                  label: m.name + (m.is_default ? "（默认）" : "")
                    + (m.supports_tools === false ? "（不支持工具）" : ""),
                }))}
              />
            )}
            <Select
              data-testid="bench-thinking-select" className="tpw-chip tpw-chip-think"
              variant="borderless" popupMatchSelectWidth={false} value={p.thinking}
              disabled={p.running || p.locked}
              classNames={{ popup: { root: "tpf-popup" } }}
              // 胶囊里只留「中 / 高 / 关闭」，下拉选项仍是完整文案。
              labelRender={(o) => String(o.label).replace("思考：", "").replace("（默认）", "")}
              onChange={(v) => p.onThinking(v)} options={THINK_OPTIONS}
            />
          </div>
          {p.running && (
            <Button danger shape="circle" icon={<StopOutlined />} data-testid="bench-interrupt"
              aria-label="中断" title="中断" onClick={p.onInterrupt} />
          )}
          <Button type="primary" shape="circle" icon={<ArrowUpOutlined />} data-testid="bench-send"
            aria-label="发送" title="发送（Ctrl+Enter）"
            disabled={!p.draft.trim() || p.busy} loading={p.sending} onClick={p.onSend} />
        </div>
      </div>
    </div>
  );
}
