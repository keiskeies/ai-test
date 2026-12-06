// 供应商预设：国内外主流厂商 + 本地/兼容网关的默认地址、协议与「恢复默认模型」清单。
//
// 只放**公开可查的默认值**（地址/协议/常见模型规格），密钥永远不预置。
// 规格（上下文窗口、最大输出、是否支持图片、向量维度）是保守值：拿不准就填小一点，
// 用户在模型行里能改——填大了会让请求被网关按 400 拒掉，反而更难查。
//
// key 与后端 provider_type 同一套字；新增厂商只改这张表 + 前端图标即可。
export type Protocol = "openai_chat" | "openai_responses" | "anthropic" | "gemini" | "ollama";
export type ModelKind = "CHAT" | "EMBEDDING" | "RERANK";

export interface PresetModel {
  model_id: string;
  display_name?: string;
  model_type?: ModelKind;
  context_window?: number;
  max_output?: number;
  input_modalities?: string[];
  reasoning_levels?: { label: string; api: string }[];
  embed_dimensions?: number;
}

export interface ProviderPreset {
  key: string;
  name: string;
  /** 分组：国内 / 国外 / 本地与兼容 */
  group: "cn" | "global" | "local";
  api_base: string;
  protocol: Protocol;
  /** 申请密钥的控制台，只做提示用 */
  console?: string;
  models: PresetModel[];
}

export const PROTOCOL_OPTIONS: { value: Protocol; label: string }[] = [
  { value: "openai_chat", label: "OpenAI Chat Completions" },
  { value: "openai_responses", label: "OpenAI Responses" },
  { value: "anthropic", label: "Anthropic Messages" },
  { value: "gemini", label: "Google Gemini" },
  { value: "ollama", label: "Ollama（本地）" },
];

export const RETRY_OPTIONS = [
  { value: "default", label: "默认（仅临时错误）" },
  { value: "always", label: "总是重试" },
  { value: "never", label: "不重试" },
];

const R = (pairs: [string, string][]) => pairs.map(([label, api]) => ({ label, api }));

export const PROVIDER_PRESETS: ProviderPreset[] = [
  // ── 国内 ──────────────────────────────────────────────────────────────
  {
    key: "deepseek", name: "DeepSeek", group: "cn",
    api_base: "https://api.deepseek.com/v1", protocol: "openai_chat",
    console: "platform.deepseek.com",
    models: [
      { model_id: "deepseek-chat", display_name: "DeepSeek Chat", context_window: 131072, max_output: 8192 },
      { model_id: "deepseek-reasoner", display_name: "DeepSeek Reasoner", context_window: 131072, max_output: 65536,
        reasoning_levels: R([["high", "high"], ["max", "max"]]) },
    ],
  },
  {
    key: "qwen", name: "阿里云百炼（通义千问）", group: "cn",
    api_base: "https://dashscope.aliyuncs.com/compatible-mode/v1", protocol: "openai_chat",
    console: "bailian.console.aliyun.com",
    models: [
      { model_id: "qwen-max", display_name: "Qwen Max", context_window: 131072, max_output: 8192,
        input_modalities: ["text", "image"] },
      { model_id: "qwen-plus", display_name: "Qwen Plus", context_window: 131072, max_output: 8192 },
      { model_id: "text-embedding-v4", display_name: "Embedding v4", model_type: "EMBEDDING",
        context_window: 8192, max_output: 0, embed_dimensions: 1024 },
      { model_id: "gte-rerank-v2", display_name: "GTE Rerank", model_type: "RERANK",
        context_window: 8192, max_output: 0 },
    ],
  },
  {
    key: "zhipu", name: "智谱 AI（GLM）", group: "cn",
    api_base: "https://open.bigmodel.cn/api/paas/v4", protocol: "openai_chat",
    console: "bigmodel.cn",
    models: [
      { model_id: "glm-4.6", display_name: "GLM-4.6", context_window: 204800, max_output: 131072,
        reasoning_levels: R([["high", "high"]]) },
      { model_id: "glm-4-flash", display_name: "GLM-4 Flash", context_window: 131072, max_output: 4096 },
      { model_id: "embedding-3", display_name: "Embedding-3", model_type: "EMBEDDING",
        context_window: 8192, max_output: 0, embed_dimensions: 2048 },
    ],
  },
  {
    key: "moonshot", name: "月之暗面（Kimi）", group: "cn",
    api_base: "https://api.moonshot.cn/v1", protocol: "openai_chat",
    console: "platform.moonshot.cn",
    models: [
      { model_id: "kimi-k2-0905-preview", display_name: "Kimi K2", context_window: 262144, max_output: 16384 },
      { model_id: "moonshot-v1-128k", display_name: "Moonshot 128K", context_window: 131072, max_output: 4096 },
    ],
  },
  {
    key: "volcengine", name: "火山方舟（豆包）", group: "cn",
    api_base: "https://ark.cn-beijing.volces.com/api/v3", protocol: "openai_chat",
    console: "console.volcengine.com/ark",
    models: [
      { model_id: "doubao-seed-1-6-250615", display_name: "豆包 Seed 1.6", context_window: 262144, max_output: 16384,
        input_modalities: ["text", "image"] },
      { model_id: "doubao-embedding-text-240715", display_name: "豆包 Embedding", model_type: "EMBEDDING",
        context_window: 8192, max_output: 0, embed_dimensions: 2048 },
    ],
  },
  {
    key: "qianfan", name: "百度千帆（文心）", group: "cn",
    api_base: "https://qianfan.baidubce.com/v2", protocol: "openai_chat",
    console: "console.bce.baidu.com",
    models: [
      { model_id: "ernie-4.5-turbo-128k", display_name: "文心 4.5 Turbo", context_window: 131072, max_output: 8192 },
      { model_id: "bge-large-zh", display_name: "BGE Large ZH", model_type: "EMBEDDING",
        context_window: 512, max_output: 0, embed_dimensions: 1024 },
    ],
  },
  {
    key: "hunyuan", name: "腾讯混元", group: "cn",
    api_base: "https://api.hunyuan.cloud.tencent.com/v1", protocol: "openai_chat",
    console: "console.cloud.tencent.com/hunyuan",
    models: [
      { model_id: "hunyuan-turbos-latest", display_name: "混元 TurboS", context_window: 131072, max_output: 8192 },
      { model_id: "hunyuan-embedding", display_name: "混元 Embedding", model_type: "EMBEDDING",
        context_window: 1024, max_output: 0, embed_dimensions: 1024 },
    ],
  },
  {
    key: "minimax", name: "MiniMax", group: "cn",
    api_base: "https://api.minimax.chat/v1", protocol: "openai_chat",
    console: "platform.minimaxi.com",
    models: [{ model_id: "MiniMax-M2", display_name: "MiniMax M2", context_window: 204800, max_output: 32768 }],
  },
  {
    key: "spark", name: "讯飞星火", group: "cn",
    api_base: "https://spark-api-open.xf-yun.com/v1", protocol: "openai_chat",
    console: "console.xfyun.cn",
    models: [{ model_id: "generalv3.5", display_name: "星火 3.5", context_window: 8192, max_output: 4096 }],
  },
  {
    key: "siliconflow", name: "硅基流动 SiliconFlow", group: "cn",
    api_base: "https://api.siliconflow.cn/v1", protocol: "openai_chat",
    console: "cloud.siliconflow.cn",
    models: [
      { model_id: "deepseek-ai/DeepSeek-V3", display_name: "DeepSeek V3", context_window: 65536, max_output: 8192 },
      { model_id: "Qwen/Qwen3-32B", display_name: "Qwen3 32B", context_window: 131072, max_output: 8192 },
      { model_id: "BAAI/bge-m3", display_name: "BGE-M3", model_type: "EMBEDDING",
        context_window: 8192, max_output: 0, embed_dimensions: 1024 },
      { model_id: "BAAI/bge-reranker-v2-m3", display_name: "BGE Reranker v2", model_type: "RERANK",
        context_window: 8192, max_output: 0 },
    ],
  },
  {
    key: "stepfun", name: "阶跃星辰 StepFun", group: "cn",
    api_base: "https://api.stepfun.com/v1", protocol: "openai_chat",
    console: "platform.stepfun.com",
    models: [{ model_id: "step-2-16k", display_name: "Step-2 16K", context_window: 16384, max_output: 4096 }],
  },
  // ── 国外 ──────────────────────────────────────────────────────────────
  {
    key: "openai", name: "OpenAI", group: "global",
    api_base: "https://api.openai.com/v1", protocol: "openai_chat",
    console: "platform.openai.com",
    models: [
      { model_id: "gpt-4o", display_name: "GPT-4o", context_window: 131072, max_output: 16384,
        input_modalities: ["text", "image"] },
      { model_id: "gpt-4o-mini", display_name: "GPT-4o mini", context_window: 131072, max_output: 16384,
        input_modalities: ["text", "image"] },
      { model_id: "o3-mini", display_name: "o3-mini", context_window: 204800, max_output: 100000,
        reasoning_levels: R([["low", "low"], ["medium", "medium"], ["high", "high"]]) },
      { model_id: "text-embedding-3-large", display_name: "Embedding 3 Large", model_type: "EMBEDDING",
        context_window: 8191, max_output: 0, embed_dimensions: 3072 },
    ],
  },
  {
    key: "anthropic", name: "Anthropic", group: "global",
    api_base: "https://api.anthropic.com/v1", protocol: "anthropic",
    console: "console.anthropic.com",
    models: [
      { model_id: "claude-sonnet-4-5", display_name: "Claude Sonnet 4.5", context_window: 204800, max_output: 64000,
        input_modalities: ["text", "image"] },
      { model_id: "claude-haiku-4-5", display_name: "Claude Haiku 4.5", context_window: 204800, max_output: 32000,
        input_modalities: ["text", "image"] },
    ],
  },
  {
    key: "gemini", name: "Google Gemini", group: "global",
    api_base: "https://generativelanguage.googleapis.com/v1beta/openai", protocol: "openai_chat",
    console: "aistudio.google.com",
    models: [
      { model_id: "gemini-2.5-pro", display_name: "Gemini 2.5 Pro", context_window: 1048576, max_output: 65536,
        input_modalities: ["text", "image"] },
      { model_id: "gemini-2.5-flash", display_name: "Gemini 2.5 Flash", context_window: 1048576, max_output: 65536,
        input_modalities: ["text", "image"] },
      { model_id: "text-embedding-004", display_name: "Text Embedding 004", model_type: "EMBEDDING",
        context_window: 2048, max_output: 0, embed_dimensions: 768 },
    ],
  },
  {
    key: "xai", name: "xAI（Grok）", group: "global",
    api_base: "https://api.x.ai/v1", protocol: "openai_chat",
    console: "console.x.ai",
    models: [{ model_id: "grok-4", display_name: "Grok 4", context_window: 262144, max_output: 16384 }],
  },
  {
    key: "mistral", name: "Mistral AI", group: "global",
    api_base: "https://api.mistral.ai/v1", protocol: "openai_chat",
    console: "console.mistral.ai",
    models: [
      { model_id: "mistral-large-latest", display_name: "Mistral Large", context_window: 131072, max_output: 8192 },
      { model_id: "mistral-embed", display_name: "Mistral Embed", model_type: "EMBEDDING",
        context_window: 8192, max_output: 0, embed_dimensions: 1024 },
    ],
  },
  {
    key: "groq", name: "Groq", group: "global",
    api_base: "https://api.groq.com/openai/v1", protocol: "openai_chat",
    console: "console.groq.com",
    models: [{ model_id: "llama-3.3-70b-versatile", display_name: "Llama 3.3 70B", context_window: 131072, max_output: 32768 }],
  },
  {
    key: "openrouter", name: "OpenRouter", group: "global",
    api_base: "https://openrouter.ai/api/v1", protocol: "openai_chat",
    console: "openrouter.ai/keys",
    models: [{ model_id: "deepseek/deepseek-chat", display_name: "DeepSeek Chat (OR)", context_window: 131072, max_output: 8192 }],
  },
  {
    key: "together", name: "Together AI", group: "global",
    api_base: "https://api.together.xyz/v1", protocol: "openai_chat",
    console: "api.together.ai",
    models: [{ model_id: "Qwen/Qwen2.5-72B-Instruct-Turbo", display_name: "Qwen2.5 72B", context_window: 32768, max_output: 4096 }],
  },
  // ── 本地与兼容 ────────────────────────────────────────────────────────
  {
    key: "ollama", name: "Ollama（本地）", group: "local",
    api_base: "http://127.0.0.1:11434/v1", protocol: "ollama",
    models: [
      { model_id: "qwen3:8b", display_name: "Qwen3 8B", context_window: 32768, max_output: 8192 },
      { model_id: "bge-m3", display_name: "BGE-M3", model_type: "EMBEDDING",
        context_window: 8192, max_output: 0, embed_dimensions: 1024 },
    ],
  },
  {
    key: "lmstudio", name: "LM Studio（本地）", group: "local",
    api_base: "http://127.0.0.1:1234/v1", protocol: "openai_chat",
    models: [],
  },
  {
    key: "vllm", name: "vLLM / SGLang（自建）", group: "local",
    api_base: "http://127.0.0.1:8000/v1", protocol: "openai_chat",
    models: [],
  },
  {
    key: "azure", name: "Azure OpenAI", group: "local",
    api_base: "https://{resource}.openai.azure.com/openai/v1", protocol: "openai_chat",
    models: [],
  },
  {
    key: "custom", name: "OpenAI 兼容（自定义）", group: "local",
    api_base: "", protocol: "openai_chat",
    models: [],
  },
];

export const PRESET_GROUP_LABEL: Record<ProviderPreset["group"], string> = {
  cn: "国内厂商",
  global: "国外厂商",
  local: "本地 / 兼容网关",
};

export function findPreset(key: string): ProviderPreset | undefined {
  return PROVIDER_PRESETS.find((p) => p.key === key);
}

/** 「恢复默认模型」：按预设里同类型的模型生成草稿行（不带 id，保存时新增）。 */
export function presetModels(key: string, kind: ModelKind) {
  const preset = findPreset(key);
  if (!preset) return [];
  return preset.models
    .filter((m) => (m.model_type ?? "CHAT") === kind)
    .map((m) => ({
      model_id: m.model_id,
      display_name: m.display_name ?? "",
      model_type: m.model_type ?? ("CHAT" as ModelKind),
      context_window: m.context_window ?? 262144,
      max_output: m.max_output ?? 32768,
      input_modalities: m.input_modalities ?? ["text"],
      reasoning_levels: m.reasoning_levels ?? [],
      embed_dimensions: m.embed_dimensions ?? null,
      supports_thinking: (m.reasoning_levels ?? []).length > 0,
      supports_vision: (m.input_modalities ?? []).includes("image"),
      supports_tools: (m.model_type ?? "CHAT") === "CHAT",
      enabled: true,
      id: undefined as string | undefined,
    }));
}
