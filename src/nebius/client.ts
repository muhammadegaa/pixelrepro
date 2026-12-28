/**
 * Nebius Token Factory Dual-Model Client (src/nebius/client.ts)
 *
 * - Primary Multimodal VL: nvidia/Nemotron-3.5-Super-VL (native video_url + 1M context + code/GUI reasoning)
 * - Fast Execution Triage: nvidia/Nemotron-3_5-Lightning (fast traceback & selector triage)
 */

import fs from "node:fs";
import path from "node:path";
import type { TokenUsage } from "../types.ts";

export const DEFAULT_NEBIUS_BASE_URL = "https://api.tokenfactory.nebius.com/v1/";
export const DEFAULT_VL_MODEL_ID = "nvidia/Nemotron-3.5-Super-VL";
export const DEFAULT_FAST_MODEL_ID = "nvidia/Nemotron-3_5-Lightning";

export class MissingNebiusApiKeyError extends Error {
  constructor() {
    super("NEBIUS_API_KEY is not set. Add NEBIUS_API_KEY=... to your local .env file.");
    this.name = "MissingNebiusApiKeyError";
  }
}

export interface NebiusConfig {
  apiKey: string;
  baseUrl: string;
  vlModelId: string;
  fastModelId: string;
  timeoutMs: number;
}

export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } }
  | { type: "video_url"; video_url: { url: string } };

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string | ContentPart[];
}

export interface ChatCompletionResponse {
  id: string;
  model: string;
  content: string;
  reasoningContent?: string;
  finishReason?: string;
  usage: TokenUsage;
}

let envLoaded = false;

export function loadLocalDotEnv(cwd = process.cwd()): void {
  if (envLoaded) return;
  envLoaded = true;
  const envPath = path.join(cwd, ".env");
  if (!fs.existsSync(envPath)) return;

  for (const rawLine of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

export function emptyUsage(): TokenUsage {
  return { promptTokens: 0, completionTokens: 0, reasoningTokens: 0, videoTokens: 0, totalTokens: 0 };
}

export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    promptTokens: a.promptTokens + b.promptTokens,
    completionTokens: a.completionTokens + b.completionTokens,
    reasoningTokens: a.reasoningTokens + b.reasoningTokens,
    videoTokens: a.videoTokens + b.videoTokens,
    totalTokens: a.totalTokens + b.totalTokens,
  };
}

export function getNebiusConfig(overrides?: Partial<NebiusConfig>): NebiusConfig {
  loadLocalDotEnv();
  const apiKey = overrides?.apiKey ?? process.env.NEBIUS_API_KEY ?? "";
  if (!apiKey.trim()) throw new MissingNebiusApiKeyError();
  const baseUrlRaw = overrides?.baseUrl ?? process.env.NEBIUS_BASE_URL ?? DEFAULT_NEBIUS_BASE_URL;
  const baseUrl = baseUrlRaw.endsWith("/") ? baseUrlRaw : `${baseUrlRaw}/`;
  return {
    apiKey,
    baseUrl,
    vlModelId: overrides?.vlModelId ?? process.env.NEBIUS_VL_MODEL_ID ?? process.env.NEBIUS_MODEL_ID ?? DEFAULT_VL_MODEL_ID,
    fastModelId: overrides?.fastModelId ?? process.env.NEBIUS_FAST_MODEL_ID ?? DEFAULT_FAST_MODEL_ID,
    timeoutMs: overrides?.timeoutMs ?? 120_000,
  };
}

export function fileToDataUrl(filePath: string, mimeType: string): string {
  return `data:${mimeType};base64,${fs.readFileSync(filePath).toString("base64")}`;
}

export function extractJsonObject<T = Record<string, unknown>>(rawText: string): T {
  const withoutThink = rawText.trim().replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const fenceMatch = withoutThink.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : withoutThink;
  try {
    return JSON.parse(candidate) as T;
  } catch {
    const firstBrace = candidate.indexOf("{");
    const lastBrace = candidate.lastIndexOf("}");
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      return JSON.parse(candidate.slice(firstBrace, lastBrace + 1)) as T;
    }
    throw new Error(`Model response did not contain valid JSON. Snippet: ${candidate.slice(0, 240)}`);
  }
}

export function resolveModelMatch(targetId: string, availableIds: string[]): string | null {
  if (availableIds.includes(targetId)) return targetId;
  const lower = targetId.toLowerCase();
  const ci = availableIds.find((id) => id.toLowerCase() === lower);
  return ci ?? null;
}

export class NebiusClient {
  private readonly cfg: NebiusConfig;
  private resolvedVlModel: string;
  private resolvedFastModel: string;

  constructor(overrides?: Partial<NebiusConfig>) {
    this.cfg = getNebiusConfig(overrides);
    this.resolvedVlModel = this.cfg.vlModelId;
    this.resolvedFastModel = this.cfg.fastModelId;
  }

  get vlModelId(): string {
    return this.resolvedVlModel;
  }

  get fastModelId(): string {
    return this.resolvedFastModel;
  }

  async listModels(signal?: AbortSignal): Promise<{ id: string }[]> {
    const reqSignal = signal
      ? AbortSignal.any([AbortSignal.timeout(this.cfg.timeoutMs), signal])
      : AbortSignal.timeout(this.cfg.timeoutMs);
    const res = await fetch(`${this.cfg.baseUrl}models`, {
      method: "GET",
      headers: { Authorization: `Bearer ${this.cfg.apiKey}` },
      signal: reqSignal,
    });
    if (!res.ok) {
      throw new Error(`Nebius GET /models failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
    }
    const json = (await res.json()) as { data?: { id: string }[] };
    return json.data ?? [];
  }

  async resolveLiveModels(signal?: AbortSignal): Promise<{ vlModel: string | null; fastModel: string | null; totalModels: number }> {
    const models = await this.listModels(signal);
    const ids = models.map((m) => m.id);
    const vl = resolveModelMatch(this.cfg.vlModelId, ids);
    const fast = resolveModelMatch(this.cfg.fastModelId, ids);
    if (vl) this.resolvedVlModel = vl;
    if (fast) this.resolvedFastModel = fast;
    return { vlModel: vl, fastModel: fast, totalModels: ids.length };
  }

  async chatCompletion(
    messages: ChatMessage[],
    options?: {
      model?: string;
      temperature?: number;
      maxTokens?: number;
      retries?: number;
      jsonObject?: boolean;
      enableThinking?: boolean;
      signal?: AbortSignal;
    },
  ): Promise<ChatCompletionResponse> {
    const url = `${this.cfg.baseUrl}chat/completions`;
    const model = options?.model ?? this.resolvedVlModel;
    const retries = options?.retries ?? 2;

    const payload: Record<string, unknown> = {
      model,
      messages,
      temperature: options?.temperature ?? 0.0,
      max_tokens: options?.maxTokens ?? 4096,
    };
    if (options?.jsonObject) {
      payload.response_format = { type: "json_object" };
    }
    if (options?.enableThinking !== undefined) {
      payload.chat_template_kwargs = { enable_thinking: options.enableThinking };
    }

    let lastErr: unknown = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (options?.signal?.aborted) {
        const abortErr = new Error("Run cancelled by user.");
        abortErr.name = "AbortError";
        throw abortErr;
      }
      try {
        const reqSignal = options?.signal
          ? AbortSignal.any([AbortSignal.timeout(this.cfg.timeoutMs), options.signal])
          : AbortSignal.timeout(this.cfg.timeoutMs);
        const res = await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${this.cfg.apiKey}`,
          },
          body: JSON.stringify(payload),
          signal: reqSignal,
        });

        if (!res.ok) {
          const text = await res.text();
          if (res.status === 400 && payload.response_format && /response_format/i.test(text)) {
            delete payload.response_format;
            continue;
          }
          if ((res.status === 429 || res.status >= 500) && attempt < retries) {
            await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
            continue;
          }
          throw new Error(`Nebius chat/completions failed (${res.status}): ${text.slice(0, 400)}`);
        }

        const data = (await res.json()) as {
          id?: string;
          model?: string;
          choices?: Array<{
            finish_reason?: string;
            message?: {
              content?: string | Array<{ type?: string; text?: string }> | null;
              reasoning_content?: string | null;
              reasoning?: string | null;
            };
          }>;
          usage?: {
            prompt_tokens?: number;
            completion_tokens?: number;
            total_tokens?: number;
            completion_tokens_details?: { reasoning_tokens?: number | null };
            prompt_tokens_details?: { multimodal_tokens?: { video?: number } | null };
          };
        };

        const choice = data.choices?.[0];
        const rawContent = choice?.message?.content;
        const content =
          typeof rawContent === "string"
            ? rawContent
            : Array.isArray(rawContent)
              ? rawContent.map((p) => p.text ?? "").join("\n")
              : "";
        const reasoningContent = choice?.message?.reasoning_content ?? choice?.message?.reasoning ?? undefined;

        if (choice?.finish_reason === "length" && attempt < retries && (!content.trim() || options?.jsonObject)) {
          payload.max_tokens = Math.min(12288, Math.max(4096, Number(payload.max_tokens) * 2));
          continue;
        }

        const usage: TokenUsage = {
          promptTokens: data.usage?.prompt_tokens ?? 0,
          completionTokens: data.usage?.completion_tokens ?? 0,
          reasoningTokens: data.usage?.completion_tokens_details?.reasoning_tokens ?? 0,
          videoTokens: data.usage?.prompt_tokens_details?.multimodal_tokens?.video ?? 0,
          totalTokens: data.usage?.total_tokens ?? 0,
        };

        return {
          id: data.id ?? "unknown",
          model: data.model ?? model,
          content,
          reasoningContent,
          finishReason: choice?.finish_reason,
          usage,
        };
      } catch (err) {
        if (options?.signal?.aborted) {
          const abortErr = new Error("Run cancelled by user.");
          abortErr.name = "AbortError";
          throw abortErr;
        }
        lastErr = err;
        if (attempt < retries) {
          await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
          continue;
        }
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
  }

  async chatCompletionJson<T = Record<string, unknown>>(
    messages: ChatMessage[],
    options?: {
      model?: string;
      temperature?: number;
      maxTokens?: number;
      retries?: number;
      enableThinking?: boolean;
      signal?: AbortSignal;
    },
  ): Promise<{ parsed: T; response: ChatCompletionResponse; apiCalls: number; totalUsage: TokenUsage }> {
    let apiCalls = 0;
    let totalUsage = emptyUsage();
    let lastError: unknown = null;

    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await this.chatCompletion(messages, {
        ...options,
        jsonObject: true,
        temperature: attempt === 0 ? (options?.temperature ?? 0.0) : 0.1,
        // If attempt 0 exhausted reasoning tokens with empty/truncated JSON, disable thinking on fallback attempt
        enableThinking: attempt === 0 ? options?.enableThinking : false,
      });
      apiCalls++;
      totalUsage = addUsage(totalUsage, response.usage);
      try {
        const parsed = extractJsonObject<T>(response.content);
        return { parsed, response, apiCalls, totalUsage };
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }
}
