// 模型供应商 API（2026-11-26）：一家厂商一条记录，模型挂在它下面。
// 密钥只进不回：接口只给 api_key_masked / has_key，保存时留空表示沿用旧值。
import { del, get, post, put } from "./client";

export type ModelKind = "CHAT" | "EMBEDDING" | "RERANK";
export type ProviderProtocol = "openai_chat" | "openai_responses" | "anthropic" | "gemini" | "ollama";

export interface ReasoningLevel {
  label: string;
  api: string;
}

export interface ProviderModel {
  id?: string;
  model_id: string;
  display_name?: string | null;
  model_type: ModelKind;
  context_window: number;
  max_output: number;
  input_modalities: string[];
  reasoning_levels: ReasoningLevel[];
  supports_thinking: boolean;
  supports_vision: boolean;
  supports_tools: boolean;
  embed_dimensions?: number | null;
  enabled: boolean;
  probe_result?: Record<string, unknown> | null;
}

export interface Provider {
  id: string;
  name: string;
  provider_type: string;
  api_base: string;
  api_key_masked: string;
  has_key: boolean;
  protocol: ProviderProtocol;
  retry_policy: string;
  enabled: boolean;
  sort_order: number;
  models: ProviderModel[];
}

export interface ProviderSaveBody {
  name: string;
  provider_type: string;
  api_base: string;
  api_key?: string;
  protocol: ProviderProtocol;
  retry_policy: string;
  enabled: boolean;
  models: ProviderModel[];
}

export interface FetchedModel {
  id: string;
  owned_by?: string | null;
}

export const modelProviderApi = {
  list: () => get<Provider[]>("/model-providers"),
  create: (body: ProviderSaveBody) => post<Provider>("/model-providers", body),
  update: (id: string, body: ProviderSaveBody) => put<Provider>("/model-providers/" + id, body),
  remove: (id: string) => del<{ ok: boolean }>("/model-providers/" + id),
  fetchModels: (body: { provider_id?: string; api_base: string; api_key?: string; protocol: string }) =>
    post<{ items: FetchedModel[]; error: string | null }>("/model-providers/fetch-models", body),
};
