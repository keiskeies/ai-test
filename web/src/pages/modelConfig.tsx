// 模型配置（2026-11-26 重构）：供应商 → 模型目录，两层结构。
//
// 版式对齐主流客户端的「供应商卡片」：一家厂商一张卡（密钥 / 地址 / 协议 / 重试策略），
// 展开后是它的模型目录——每个模型自己的上下文窗口、最大输出、输入类型、推理档位；
// 向量与重排模型单独一档（RAG 要按 type 找模型，不能和对话模型混在一张清单里）。
//
// 三条约束：
//   · 密钥只进不回：接口只给打码串，留空保存 = 沿用旧值；
//   · 预设只是**默认值**，落库前都能改；「恢复默认模型」只补缺，不覆盖已改过的行；
//   · 模型行草稿带 id 的是原地更新，不带 id 的是新增，保存时整表提交（后端做新增/改/删）。
import { useCallback, useEffect, useMemo, useState } from "react";
import { Button, Checkbox, Divider, Input, InputNumber, Popconfirm, Segmented, Select, Space, Switch, Tag, Tooltip, Typography, message } from "antd";
import {
  ArrowDownOutlined, ArrowUpOutlined, DeleteOutlined, MenuOutlined, PlusOutlined,
  ReloadOutlined, RightOutlined, SearchOutlined,
} from "../ui/icons";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import ScrollArea from "../ui/ScrollArea";
import EmptyState from "../ui/EmptyState";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import StateView from "../ui/StateView";
import {
  modelProviderApi, type ModelKind, type Provider, type ProviderModel, type ProviderProtocol,
  type ReasoningLevel,
} from "../api/modelProvider";
import {
  PRESET_GROUP_LABEL, PROVIDER_PRESETS, PROTOCOL_OPTIONS, RETRY_OPTIONS,
  findPreset, presetModels,
} from "../shared/modelPresets";
// D387：逐模型能力三态（✓/✗/? + [连通性测试] + 维度探测 + 默认★）的卡墙。供应商化重构
// （2026-11-26）拆成「一家厂商一张卡」后这份能力随老设置页 Tab 丢了——活页只剩手动勾选，
// 后端 probe_result 仍照写（_model_out 塞进出参）但无人消费。挂回 /models 第二个视图。
import ModelTab from "../settings/ModelTab";
import ModalShell from "../ui/ModalShell";

const KIND_LABEL: Record<ModelKind, string> = { CHAT: "对话", EMBEDDING: "向量", RERANK: "重排" };
const KIND_TAG: Record<ModelKind, string> = { CHAT: "blue", EMBEDDING: "green", RERANK: "purple" };

/** 131072 → "128K"；不是整 K 的原样显示。读入时反向解析（"128K" → 131072）。 */
function tokensText(n: number): string {
  if (!n) return "";
  if (n % 1024 === 0) return n / 1024 + "K";
  return String(n);
}

function parseTokens(text: string): number {
  const t = text.trim().toUpperCase();
  if (!t) return 0;
  const m = /^(\d+(?:\.\d+)?)\s*K$/.exec(t);
  if (m) return Math.round(Number(m[1]) * 1024);
  const n = Number(t.replace(/[,\s]/g, ""));
  return Number.isFinite(n) ? Math.round(n) : 0;
}

/** 打开「推理等级」时预置的常用档位：label 给人看，api 是发给网关的值。
 *  与模型预设（modelPresets.ts）和卡片墙 Select 用同一套 low / medium / high。 */
const DEFAULT_REASONING_LEVELS: ReasoningLevel[] = [
  { label: "low", api: "low" },
  { label: "medium", api: "medium" },
  { label: "high", api: "high" },
];

/** 添加档位时优先补一个还没用过的常用档，都用过了才给空行让用户自己填。 */
function nextReasoningLevel(levels: ReasoningLevel[]): ReasoningLevel {
  const used = new Set(levels.map((lv) => lv.label));
  return DEFAULT_REASONING_LEVELS.find((lv) => !used.has(lv.label)) ?? { label: "", api: "" };
}

function defaultReasoningLevels(): ReasoningLevel[] {
  return DEFAULT_REASONING_LEVELS.map((lv) => ({ ...lv }));
}

function emptyModel(kind: ModelKind): ProviderModel {
  return {
    model_id: "", display_name: "", model_type: kind,
    // 对话模型默认 256K 上下文 / 32K 输出（供应商预设里写了更具体规格时以预设为准）。
    context_window: kind === "CHAT" ? 262144 : 8192,
    max_output: kind === "CHAT" ? 32768 : 0,
    input_modalities: ["text"], reasoning_levels: [],
    supports_thinking: false, supports_vision: false, supports_tools: kind === "CHAT",
    embed_dimensions: kind === "EMBEDDING" ? 1024 : null, enabled: true,
  };
}

function draftFromProvider(p: Provider): Provider {
  return {
    ...p,
    models: p.models.map((m) => ({
      ...m,
      input_modalities: m.input_modalities ?? ["text"],
      reasoning_levels: m.reasoning_levels ?? [],
    })),
  };
}

/** 一条模型行。只画「这个模型自己」的字段——密钥/地址在供应商那一层。 */
function ModelRow({ m, onChange, onRemove, kind }: {
  m: ProviderModel;
  onChange: (next: ProviderModel) => void;
  onRemove: () => void;
  kind: ModelKind;
}) {
  const [open, setOpen] = useState(true);
  const patch = (v: Partial<ProviderModel>) => onChange({ ...m, ...v });
  const isChat = kind === "CHAT";
  return (
    <div className="tp-model-row" data-testid="model-row">
      <div className="tp-model-row-head">
        <MenuOutlined className="tp-model-drag" />
        <label className="tp-field tp-model-field">
          <span className="tp-field-label">模型 ID</span>
          <Input value={m.model_id} placeholder="发给网关的名字"
            data-testid="model-row-id" onChange={(e) => patch({ model_id: e.target.value })} />
        </label>
        <label className="tp-field tp-model-field">
          <span className="tp-field-label">显示名称</span>
          <Input value={m.display_name ?? ""} placeholder="可空，默认同模型 ID"
            data-testid="model-row-name" onChange={(e) => patch({ display_name: e.target.value })} />
        </label>
        <Button type="text" size="small" onClick={() => setOpen((v) => !v)}
          icon={open ? <ArrowUpOutlined /> : <ArrowDownOutlined />} />
        <Tooltip title="从这份目录里移除">
          <Button type="text" size="small" danger icon={<DeleteOutlined />}
            data-testid="model-row-del" onClick={onRemove} />
        </Tooltip>
      </div>
      {open && (
        <div className="tp-model-row-body">
          <div className="tp-model-grid">
            <label className="tp-field">
              <div className="tp-field-label">上下文窗口</div>
              <Input value={tokensText(m.context_window)} placeholder="256K" data-testid="model-row-ctx"
                onChange={(e) => patch({ context_window: parseTokens(e.target.value) })} />
            </label>
            <label className="tp-field">
              <div className="tp-field-label">最大输出 token 数</div>
              <Input value={tokensText(m.max_output)} placeholder="32K" data-testid="model-row-out"
                onChange={(e) => patch({ max_output: parseTokens(e.target.value) })} />
            </label>
          </div>

          {isChat && (
            <div className="tp-field">
              <div className="tp-field-label">输入类型</div>
              <Space size={16}>
                <Checkbox checked={m.input_modalities.includes("text")} disabled>文本</Checkbox>
                <Checkbox checked={m.input_modalities.includes("image")}
                  data-testid="model-row-image"
                  onChange={(e) => patch({
                    input_modalities: e.target.checked
                      ? [...new Set([...m.input_modalities, "image"])]
                      : m.input_modalities.filter((x) => x !== "image"),
                    supports_vision: e.target.checked,
                  })}>图片</Checkbox>
              </Space>
            </div>
          )}

          {kind === "EMBEDDING" && (
            <div className="tp-model-grid">
              <label className="tp-field">
                <div className="tp-field-label">向量维度</div>
                <InputNumber value={m.embed_dimensions ?? undefined} min={1} max={100000}
                  style={{ width: "100%" }} data-testid="model-row-dims"
                  onChange={(v) => patch({ embed_dimensions: v ?? null })} />
              </label>
              <div className="tp-field-hint">维度由网关决定，填错会让写入向量的那一步失败</div>
            </div>
          )}

          {isChat && (
            <div className="tp-reason">
              <div className="tp-reason-head">
                <span className="tp-field-label">
                  推理等级
                  <Tooltip title="有些模型按 reasoning_effort 收档位；这里配「显示名 → 发给网关的值」">
                    <span className="tp-help">?</span>
                  </Tooltip>
                </span>
                <Switch size="small" checked={m.supports_thinking} data-testid="model-row-thinking"
                  onChange={(v) => patch({
                    supports_thinking: v,
                    // 打开时把常用三档直接填好，不再是「空行 + 占位符」；已有档位不覆盖。
                    ...(v && m.reasoning_levels.length === 0
                      ? { reasoning_levels: defaultReasoningLevels() } : {}),
                  })} />
              </div>
              {m.supports_thinking ? (
                <>
                  {m.reasoning_levels.length === 0 && (
                    <div className="tp-field-hint">还没有档位：可以点下面按钮预置 low / medium / high。</div>
                  )}
                  {m.reasoning_levels.length > 0 && (
                    <div className="tp-level-head">
                      <span>档位</span><span>发给网关的值</span><span />
                    </div>
                  )}
                  {m.reasoning_levels.map((lv, i) => (
                    <div className="tp-level-row" key={i}>
                      <Input value={lv.label} placeholder="high" data-testid="model-level-label"
                        onChange={(e) => {
                          const next = [...m.reasoning_levels];
                          next[i] = { ...lv, label: e.target.value };
                          patch({ reasoning_levels: next });
                        }} />
                      <Input value={lv.api} placeholder="high" data-testid="model-level-api"
                        onChange={(e) => {
                          const next = [...m.reasoning_levels];
                          next[i] = { ...lv, api: e.target.value };
                          patch({ reasoning_levels: next });
                        }} />
                      <Button type="text" size="small" danger icon={<DeleteOutlined />}
                        aria-label="删除档位"
                        onClick={() => patch({ reasoning_levels: m.reasoning_levels.filter((_, j) => j !== i) })} />
                    </div>
                  ))}
                  <Button size="small" icon={<PlusOutlined />} data-testid="model-level-add"
                    onClick={() => patch({
                      reasoning_levels: m.reasoning_levels.length
                        ? [...m.reasoning_levels, nextReasoningLevel(m.reasoning_levels)]
                        : defaultReasoningLevels(),
                    })}>
                    {m.reasoning_levels.length ? "添加档位" : "预置常用档位"}
                  </Button>
                </>
              ) : (
                <div className="tp-field-hint">关闭时不发送推理参数；打开会预置 low / medium / high，可改。</div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ProviderEditor({ draft, setDraft, kind, onSaved, onCancel, canManage }: {
  draft: Provider;
  setDraft: (p: Provider) => void;
  kind: ModelKind;
  onSaved: (p: Provider) => void;
  onCancel: () => void;
  canManage: boolean;
}) {
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [fetching, setFetching] = useState(false);
  const [fetched, setFetched] = useState<{ id: string; owned_by?: string | null }[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [showAdvanced, setShowAdvanced] = useState(true);
  const preset = findPreset(draft.provider_type);

  const rows = draft.models.filter((m) => m.model_type === kind);
  const patchDraft = (v: Partial<Provider>) => setDraft({ ...draft, ...v });
  const setRows = (next: ProviderModel[]) => {
    const others = draft.models.filter((m) => m.model_type !== kind);
    setDraft({ ...draft, models: [...others, ...next] });
  };

  async function save() {
    if (!draft.name.trim()) { message.warning("供应商名称必填"); return; }
    const bad = rows.find((m) => !m.model_id.trim());
    if (bad) { message.warning("有模型还没填模型 ID"); return; }
    setSaving(true);
    try {
      const body = {
        name: draft.name.trim(), provider_type: draft.provider_type, api_base: draft.api_base.trim(),
        protocol: draft.protocol, retry_policy: draft.retry_policy, enabled: draft.enabled,
        models: draft.models
          .filter((m) => m.model_id.trim())
          .map((m) => ({ ...m, model_id: m.model_id.trim(), display_name: m.display_name || null })),
        ...(key ? { api_key: key } : {}),
      };
      const out = draft.id
        ? await modelProviderApi.update(draft.id, body)
        : await modelProviderApi.create(body);
      message.success("已保存");
      onSaved(out);
    } catch {
      // client 已 toast
    } finally {
      setSaving(false);
    }
  }

  async function fetchModels() {
    setFetching(true);
    try {
      const out = await modelProviderApi.fetchModels({
        provider_id: draft.id, api_base: draft.api_base, api_key: key || undefined,
        protocol: draft.protocol,
      });
      if (out.error) { message.warning("拉取失败：" + out.error); return; }
      if (!out.items.length) { message.info("网关没返回任何模型"); return; }
      setFetched(out.items);
      setPicked(out.items.map((x) => x.id));
    } catch {
      // client 已 toast
    } finally {
      setFetching(false);
    }
  }

  function addPicked() {
    const exist = new Set(draft.models.map((m) => m.model_id));
    const add = (fetched ?? []).filter((f) => picked.includes(f.id) && !exist.has(f.id))
      .map((f) => ({ ...emptyModel(kind), model_id: f.id, display_name: f.id }));
    setDraft({ ...draft, models: [...draft.models, ...add] });
    setFetched(null);
    message.success("已加入 " + add.length + " 个模型，记得点保存");
  }

  function restoreDefaults() {
    const presetRows = presetModels(draft.provider_type, kind).map((m) => ({
      ...m, model_type: kind as ModelKind,
    })) as ProviderModel[];
    if (!presetRows.length) { message.info("这个预设没有内置模型，用「获取可用模型」拉一下"); return; }
    const exist = new Set(rows.map((m) => m.model_id));
    const add = presetRows.filter((m) => !exist.has(m.model_id));
    if (!add.length) { message.info("默认模型都已在目录里"); return; }
    setRows([...rows, ...add]);
  }

  const fetchedItems = fetched ?? [];
  const pickedCount = fetchedItems.filter((f) => picked.includes(f.id)).length;

  return (
    <div className="tp-prov-body" data-testid="provider-editor">
      <div className="tp-field">
        <div className="tp-field-label">
          API 密钥
          <Tooltip title="密钥加密保存在后端，界面只回显打码串；留空保存表示沿用旧值">
            <span className="tp-help">?</span>
          </Tooltip>
        </div>
        <Input.Password value={key} data-testid="provider-key"
          placeholder={draft.has_key ? draft.api_key_masked : "sk-…"}
          onChange={(e) => setKey(e.target.value)} disabled={!canManage} />
        {draft.has_key && !key
          ? <div className="tp-field-ok">使用已保存的 API key。</div>
          : <div className="tp-field-hint">{preset?.console ? "密钥在 " + preset.console + " 申请" : "填写厂商控制台生成的密钥"}</div>}
      </div>

      <Divider style={{ margin: "12px 0" }} />

      <div className="tp-prov-section" onClick={() => setShowAdvanced((v) => !v)}>
        <RightOutlined className={"tp-caret" + (showAdvanced ? " tp-caret-open" : "")} />
        <span>自定义设置</span>
      </div>
      {showAdvanced && (
        <div className="tp-prov-advanced">
          <label className="tp-field">
            <div className="tp-field-label">显示名称</div>
            <Input value={draft.name} data-testid="provider-name"
              onChange={(e) => patchDraft({ name: e.target.value })} />
          </label>
          <label className="tp-field">
            <div className="tp-field-label">API 地址</div>
            <Input value={draft.api_base} data-testid="provider-base"
              placeholder="https://host/v1" onChange={(e) => patchDraft({ api_base: e.target.value })} />
          </label>
          <label className="tp-field">
            <div className="tp-field-label">API 协议</div>
            <Select value={draft.protocol} style={{ width: "100%" }} data-testid="provider-protocol"
              options={PROTOCOL_OPTIONS as { value: ProviderProtocol; label: string }[]}
              onChange={(v) => patchDraft({ protocol: v })} />
          </label>
          <label className="tp-field">
            <div className="tp-field-label">重试策略</div>
            <Select value={draft.retry_policy} style={{ width: "100%" }} data-testid="provider-retry"
              options={RETRY_OPTIONS} onChange={(v) => patchDraft({ retry_policy: v })} />
          </label>
        </div>
      )}

      <Divider style={{ margin: "12px 0" }} />

      <div className="tp-models-head">
        <div>
          <div className="tp-field-label" style={{ margin: 0 }}>模型目录</div>
          <div className="tp-field-hint">已自定义模型目录 · {KIND_LABEL[kind]}模型 {rows.length} 个</div>
        </div>
        <Space size={12}>
          <Button type="link" size="small" onClick={restoreDefaults} data-testid="provider-restore">
            恢复默认模型
          </Button>
          <Button type="link" size="small" loading={fetching} onClick={() => void fetchModels()}
            data-testid="provider-fetch">
            获取可用模型
          </Button>
        </Space>
      </div>

      <div className="tp-model-list">
        {rows.length === 0 && (
          // D417：「：加一行，或用「获取可用模型」从网关拉」是指路句——那个「加一行」
          // 就是正下方常驻的 provider-add-model（同一个 setRows 处理器），空态不该拿
          // 一句话指着它让人自己找。口径句只留事实，主行动直接挂同一个钮（同一个
          // 处理函数，不是第二扇门）；「获取可用模型」仍在其上方的目录头，不搬。
          <EmptyState compact title={"还没有" + KIND_LABEL[kind] + "模型"}
            primary={(
              <Button size="small" type="primary" icon={<PlusOutlined />}
                data-testid="provider-add-model-empty"
                onClick={() => setRows([...rows, emptyModel(kind)])}>添加模型</Button>
            )} />
        )}
        {rows.map((m, i) => (
          <ModelRow key={m.id ?? "new-" + i} m={m} kind={kind}
            onChange={(next) => setRows(rows.map((x, j) => (j === i ? next : x)))}
            onRemove={() => setRows(rows.filter((_, j) => j !== i))} />
        ))}
        <Button icon={<PlusOutlined />} data-testid="provider-add-model"
          onClick={() => setRows([...rows, emptyModel(kind)])}>添加模型</Button>
      </div>

      <div className="tp-prov-foot">
        <Button onClick={onCancel} data-testid="provider-cancel">取消</Button>
        <Button type="primary" loading={saving} onClick={() => void save()} data-testid="provider-save">
          保存
        </Button>
      </div>

      <ModalShell open={fetched !== null} centered size="md" title="可用模型"
        okText={"添加选中（" + pickedCount + "）"} cancelText="取消"
        onCancel={() => setFetched(null)} onOk={addPicked}>
        <div className="tp-fetched-all">
          <Checkbox checked={pickedCount > 0 && pickedCount === fetchedItems.length}
            indeterminate={pickedCount > 0 && pickedCount < fetchedItems.length}
            data-testid="fetched-select-all"
            onChange={(e) => setPicked(e.target.checked ? fetchedItems.map((f) => f.id) : [])}>
            {pickedCount > 0 && pickedCount === fetchedItems.length ? "取消全选" : "全选"}
          </Checkbox>
          <span className="tp-text-sm tp-secondary">已选 {pickedCount} / 共 {fetchedItems.length}</span>
        </div>
        <ScrollArea maxHeight={420} label="可用模型清单" className="tp-modal-list">
          {fetchedItems.map((f) => (
            <label key={f.id} className="tp-fetched-row">
              <Checkbox checked={picked.includes(f.id)}
                onChange={(e) => setPicked(e.target.checked
                  ? [...picked, f.id]
                  : picked.filter((x) => x !== f.id))} />
              <span className="tp-mono">{f.id}</span>
              {f.owned_by ? <Typography.Text type="secondary" className="tp-text-sm">{f.owned_by}</Typography.Text> : null}
            </label>
          ))}
        </ScrollArea>
      </ModalShell>
    </div>
  );
}

function PresetPicker({ open, onPick, onClose }: {
  open: boolean;
  onPick: (key: string) => void;
  onClose: () => void;
}) {
  const [kw, setKw] = useState("");
  const groups = useMemo(() => {
    const q = kw.trim().toLowerCase();
    return (["cn", "global", "local"] as const).map((g) => ({
      g, items: PROVIDER_PRESETS.filter((p) => p.group === g
        && (!q || p.name.toLowerCase().includes(q) || p.key.includes(q))),
    })).filter((x) => x.items.length);
  }, [kw]);
  return (
    <ModalShell open={open} centered size="lg" footer={null} title="添加供应商" onCancel={onClose}>
      <Input prefix={<SearchOutlined />} allowClear placeholder="搜厂商名（deepseek / qwen / ollama…）"
        value={kw} onChange={(e) => setKw(e.target.value)} style={{ marginBottom: 12 }} />
      <ScrollArea maxHeight={460} label="供应商预设清单" className="tp-modal-list">
        {groups.map(({ g, items }) => (
          <div key={g} style={{ marginBottom: 12 }}>
            <div className="tp-field-label">{PRESET_GROUP_LABEL[g]}</div>
            <div className="tp-preset-grid">
              {items.map((p) => (
                <button key={p.key} type="button" className="tp-preset-item"
                  data-testid={"preset-" + p.key} onClick={() => onPick(p.key)}>
                  <span>{p.name}</span>
                  <span className="tp-text-sm tp-secondary">{p.api_base || "自填地址"}</span>
                </button>
              ))}
            </div>
          </div>
        ))}
        {!groups.length && (
          // D417：筛不到厂商时的「用『OpenAI 兼容（自定义）』自己填」指着的正是那个
          // 被搜索词筛出清单的预设钮——主行动直接就是它本尊：点它走和点预设卡完全
          // 相同的 onPick("custom")（startCreate → findPreset("custom")），不是第二扇门。
          <EmptyState compact variant="filtered" title="没有匹配的厂商"
            primary={(
              <Button size="small" type="primary" data-testid="preset-pick-custom"
                onClick={() => onPick("custom")}>OpenAI 兼容（自定义）</Button>
            )} />
        )}
      </ScrollArea>
    </ModalShell>
  );
}

function Workbench({ canManage, canCreate, canDelete }: {
  canManage: boolean; canCreate: boolean; canDelete: boolean;
}) {
  const [providers, setProviders] = useState<Provider[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [kind, setKind] = useState<ModelKind>("CHAT");
  const [draft, setDraft] = useState<Provider | null>(null);
  const [picking, setPicking] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setProviders(await modelProviderApi.list());
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  function startCreate(key: string) {
    const preset = findPreset(key);
    const models = presetModels(key, kind) as ProviderModel[];
    setDraft({
      id: "", name: preset?.name ?? "自定义供应商", provider_type: key,
      api_base: preset?.api_base ?? "", api_key_masked: "", has_key: false,
      protocol: (preset?.protocol ?? "openai_chat") as ProviderProtocol,
      retry_policy: "default", enabled: true, sort_order: 0, models,
    });
    setPicking(false);
  }

  async function removeProvider(p: Provider) {
    try {
      await modelProviderApi.remove(p.id);
      message.success("已删除");
      await load();
    } catch {
      // client 已 toast
    }
  }

  const shown = (p: Provider) => p.models.filter((m) => m.model_type === kind);
  // 每个类型只展示「名下有该类型模型」的供应商：同一家厂商可以同时出现在对话/向量/重排
  // 三个页签（比如通义千问），但只有对话模型的厂商不该串进向量/重排页签。
  const visible = providers.filter((p) => shown(p).length > 0);

  return (
    <>
      <div className="tp-modelcfg-top">
        <Segmented value={kind} data-testid="model-kind"
          onChange={(v) => {
            const next = v as ModelKind;
            if (next === kind) return;
            // 编辑/新建草稿是按类型算行的（rows = draft.models 里当前 kind 的那些），
            // 切页签必须收掉，否则上一个类型的草稿会跟着渲染到新页签里。
            setDraft(null);
            setPicking(false);
            setKind(next);
          }}
          options={[
            { value: "CHAT", label: "对话模型" },
            { value: "EMBEDDING", label: "向量模型" },
            { value: "RERANK", label: "重排模型" },
          ]} />
        <div style={{ display: "flex", gap: 8 }}>
          <Tooltip title="刷新"><Button icon={<ReloadOutlined />} aria-label="刷新"
            onClick={() => void load()} data-testid="provider-reload" /></Tooltip>
          <Button type="primary" icon={<PlusOutlined />} disabled={!canCreate}
            data-testid="provider-add" onClick={() => setPicking(true)}>添加供应商</Button>
        </div>
      </div>

      {kind !== "CHAT" && (
        <div className="tp-kind-note">
          {kind === "EMBEDDING"
            ? "向量模型用于知识库入库与语义检索：维度必须与写入端一致，换模型等于换向量空间（旧数据要重建）。"
            : "重排模型用于检索后的二次排序：不产出向量，只吃「查询 + 候选段落」返回打分。"}
        </div>
      )}

      <div className="tp-prov-list">
        {failed && <StateView kind="error" title="供应商列表没取到" desc="可能是网络或后端故障，点右上「刷新」重试。" />}
        {!failed && !loading && visible.length === 0 && !draft && (
          // D427：两句 desc 里的「点『添加供应商』」原是指路句——入口就是工具栏同一枚
          // provider-add（同一个 setPicking 处理器），空态直接挂同一个钮（裁定 A）；
          // 权限门外不摆假把手，按钮与工具栏同用 canCreate 门。desc 口径句逐字未动，
          // 指路句自此是附注（裁定 A′）。error 那句「点右上『刷新』重试」按裁定 L 不扫。
          providers.length === 0
            ? <StateView title="还没有供应商"
                desc="点「添加供应商」从预设里挑一家（DeepSeek / 通义千问 / OpenAI / Ollama…），填上密钥即可。"
                action={canCreate ? (
                  <Button type="primary" icon={<PlusOutlined />} onClick={() => setPicking(true)}>添加供应商</Button>
                ) : undefined} />
            : <StateView title={"还没有" + KIND_LABEL[kind] + "模型的供应商"}
                desc={"每个类型只展示名下有" + KIND_LABEL[kind] + "模型的供应商。点「添加供应商」新建一家，预设里的"
                  + KIND_LABEL[kind] + "模型会一起带入。"}
                action={canCreate ? (
                  <Button type="primary" icon={<PlusOutlined />} onClick={() => setPicking(true)}>添加供应商</Button>
                ) : undefined} />
        )}
        {visible.map((p) => {
          const editing = draft?.id === p.id;
          return (
            <div className="tp-prov-card" key={p.id} data-testid="provider-card">
              <div className="tp-prov-head">
                <div className="tp-prov-head-main">
                  <span className="tp-prov-dot" data-on={p.enabled ? "1" : "0"} />
                  <span className="tp-prov-name">{p.name}</span>
                  <Tag>{findPreset(p.provider_type)?.name ?? "自定义"}</Tag>
                  <span className="tp-prov-count">{shown(p).length} 个{KIND_LABEL[kind]}模型</span>
                </div>
                <Space size={4}>
                  <Button size="small" onClick={() => setDraft(editing ? null : draftFromProvider(p))}
                    data-testid="provider-edit">{editing ? "收起" : "编辑"}</Button>
                  {canDelete && (
                    <Popconfirm title="删除后不可恢复，确定？" okText="删除" cancelText="取消"
                      onConfirm={() => void removeProvider(p)}>
                      <Button size="small" danger data-testid="provider-del">删除</Button>
                    </Popconfirm>
                  )}
                </Space>
              </div>
              {editing && draft && (
                <ProviderEditor draft={draft} setDraft={setDraft} kind={kind}
                  canManage={canManage}
                  onCancel={() => setDraft(null)}
                  onSaved={() => { setDraft(null); void load(); }} />
              )}
              {!editing && shown(p).length > 0 && (
                <div className="tp-prov-models">
                  {shown(p).slice(0, 8).map((m) => (
                    <Tag key={m.id ?? m.model_id} color={KIND_TAG[m.model_type]}>{m.model_id}</Tag>
                  ))}
                  {shown(p).length > 8 ? <Tag>+{shown(p).length - 8}</Tag> : null}
                </div>
              )}
            </div>
          );
        })}

        {draft && !draft.id && (
          <div className="tp-prov-card" data-testid="provider-card-new">
            <div className="tp-prov-head">
              <div className="tp-prov-head-main">
                <span className="tp-prov-dot" data-on="1" />
                <span className="tp-prov-name">{draft.name}</span>
                <Tag color="gold">新建</Tag>
              </div>
            </div>
            <ProviderEditor draft={draft} setDraft={setDraft} kind={kind} canManage={canManage}
              onCancel={() => setDraft(null)} onSaved={() => { setDraft(null); void load(); }} />
          </div>
        )}
      </div>

      <PresetPicker open={picking} onPick={startCreate} onClose={() => setPicking(false)} />
    </>
  );
}

function ModelConfigBody() {
  const { project, user } = useAuth();
  const perms = patternsForProject(project!, user?.is_system_admin);
  const isSysAdmin = Boolean(user?.is_system_admin);
  // D387：两个视图同读 model_config 一份存储。供应商目录（2026-11-26 供应商化，默认首屏）
  // 按厂商管目录；模型卡片墙是逐模型那一面（能力三态 ✓/✗/? + [连通性测试] + 维度探测 +
  // 默认★）——供应商化后它随老设置页 Tab 丢了，挂在活页把「后端 probe_result 照写、前端没人读」
  // 的能力派回界面，但不把模型 Tab 加回 settings（settings.tsx:6 特意摘掉，只读 403 门也在那）。
  const [view, setView] = useState<"providers" | "cardwall">("providers");
  if (!(isSysAdmin && can(perms, "model:cfg:read"))) {
    return (
      <div className="tp-fill" style={{ padding: "var(--tp-gap-lg)" }}>
        {/* D427：同 auditLogs——权限门该画 locked（锁），不是默认 empty（信封）。文案逐字未动。 */}
        <StateView kind="locked" title="没有模型治理权限"
          desc="模型配置只对平台管理员开放；需要开通请联系平台管理员。" />
      </div>
    );
  }
  const canManage = can(perms, "model:cfg:update");
  const canCreate = can(perms, "model:cfg:create");
  const canDelete = isSysAdmin && can(perms, "model:cfg:delete");
  return (
    <div className="tp-modelcfg-viewswitch">
      <Segmented value={view} data-testid="model-view-switch"
        onChange={(v) => setView(v as "providers" | "cardwall")}
        options={[
          { value: "providers", label: "供应商目录" },
          { value: "cardwall", label: "模型卡片墙" },
        ]} style={{ marginBottom: 12 }} />
      {view === "providers" ? (
        <Workbench canManage={canManage} canCreate={canCreate} canDelete={canDelete} />
      ) : (
        <ModelTab canManage={canManage} canCreate={canCreate} canDelete={canDelete} />
      )}
    </div>
  );
}

export default function ModelConfigPage() {
  return (
    <div data-testid="page-model-config" className="tp-fill-stack">
      <PageHead title="模型配置"
        desc="平台级配置：供应商（地址/密钥/协议）+ 名下模型目录（上下文/输出/推理档位/向量维度），对话与向量重排分档管理。" />
      <ProjectGate>
        <div className="tp-fill tp-fill-body">
          <ModelConfigBody />
        </div>
      </ProjectGate>
    </div>
  );
}
