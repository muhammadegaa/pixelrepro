/**
 * Nebius Token Factory OpenAI-Compatible Client (src/pipeline/nebius-client.ts)
 *
 * Targets: https://api.tokenfactory.nebius.com/v1/
 * Primary model: nvidia/Nemotron-3.5-Super-VL
 *
 * Security:
 * - Reads NEBIUS_API_KEY only from process.env or local .env file.
 * - Never prints, serializes, or includes the API key in error messages or logs.
 */

import fs from "node:fs";
import path from "node:path";

export const DEFAULT_NEBIUS_BASE_URL = "https://api.tokenfactory.nebius.com/v1/";
export const DEFAULT_NEMOTRON_MODEL_ID = "nvidia/Nemotron-3.5-Super-VL";

export class MissingNebiusApiKeyError extends Error {
  constructor() {
    super(
      "NEBIUS_API_KEY is not set. Add NEBIUS_API_KEY=... to your local .env file (keep .env out of git).",
    );
    this.name = "MissingNebiusApiKeyError";
  }
}

export interface NebiusConfig {
  apiKey: string;
  baseUrl: string;
  modelId: string;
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
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

let envLoaded = false;

export function loadLocalDotEnv(cwd = process.cwd()): void {
  if (envLoaded) return;
  envLoaded = true;
  const envPath = path.join(cwd, ".env");
  if (!fs.existsSync(envPath)) return;

  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const rawLine of lines) {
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

export function getNebiusConfig(overrides?: Partial<NebiusConfig>): NebiusConfig {
  loadLocalDotEnv();
  const apiKey = overrides?.apiKey ?? process.env.NEBIUS_API_KEY ?? "";
  if (!apiKey.trim()) {
    throw new MissingNebiusApiKeyError();
  }
  const baseUrlRaw = overrides?.baseUrl ?? process.env.NEBIUS_BASE_URL ?? DEFAULT_NEBIUS_BASE_URL;
  const baseUrl = baseUrlRaw.endsWith("/") ? baseUrlRaw : `${baseUrlRaw}/`;
  const modelId = overrides?.modelId ?? process.env.NEBIUS_MODEL_ID ?? DEFAULT_NEMOTRON_MODEL_ID;
  const timeoutMs = overrides?.timeoutMs ?? 90_000;
  return { apiKey, baseUrl, modelId, timeoutMs };
}

export function fileToDataUrl(filePath: string, mimeType: string): string {
  const bytes = fs.readFileSync(filePath);
  return `data:${mimeType};base64,${bytes.toString("base64")}`;
}

export function extractJsonObject<T = Record<string, unknown>>(rawText: string): T {
  const trimmed = rawText.trim();
  // Strip optional markdown fences or reasoning tags (e.g., <think>...</think>)
  const withoutThink = trimmed.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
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
    throw new Error(`Model response did not contain valid JSON object. Snippet: ${candidate.slice(0, 240)}`);
  }
}

export function resolveMatchingModelId(
  configuredId: string,
  availableIds: string[],
): { resolvedId: string | null; matchType: "exact" | "case_insensitive" | "nemotron_vl_fallback" | "none" } {
  if (availableIds.includes(configuredId)) {
    return { resolvedId: configuredId, matchType: "exact" };
  }
  const lower = configuredId.toLowerCase();
  const ci = availableIds.find((id) => id.toLowerCase() === lower);
  if (ci) {
    return { resolvedId: ci, matchType: "case_insensitive" };
  }
  const fallback = availableIds.find(
    (id) => /nemotron/i.test(id) && /3\.5/i.test(id) && /vl/i.test(id),
  );
  if (fallback) {
    return { resolvedId: fallback, matchType: "nemotron_vl_fallback" };
  }
  return { resolvedId: null, matchType: "none" };
}

export class NebiusClient {
  private readonly cfg: NebiusConfig;
  private resolvedModelId: string;

  constructor(overrides?: Partial<NebiusConfig>) {
    this.cfg = getNebiusConfig(overrides);
    this.resolvedModelId = this.cfg.modelId;
  }

  get modelId(): string {
    return this.resolvedModelId;
  }

  async resolveLiveModelId(): Promise<{
    resolvedId: string | null;
    matchType: "exact" | "case_insensitive" | "nemotron_vl_fallback" | "none";
    availableModels: { id: string; owned_by?: string }[];
  }> {
    const availableModels = await this.listModels();
    const res = resolveMatchingModelId(
      this.cfg.modelId,
      availableModels.map((m) => m.id),
    );
    if (res.resolvedId) {
      this.resolvedModelId = res.resolvedId;
    }
    return { ...res, availableModels };
  }

  async listModels(): Promise<{ id: string; owned_by?: string }[]> {
    const url = `${this.cfg.baseUrl}models`;
    const res = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${this.cfg.apiKey}`,
      },
      signal: AbortSignal.timeout(this.cfg.timeoutMs),
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Nebius GET /models failed (${res.status}): ${body.slice(0, 300)}`);
    }
    const json = (await res.json()) as { data?: { id: string; owned_by?: string }[] };
    return json.data ?? [];
  }

  async chatCompletion(
    messages: ChatMessage[],
    options?: {
      model?: string;
      temperature?: number;
      maxTokens?: number;
      retries?: number;
      enableThinking?: boolean;
      jsonObject?: boolean;
    },
  ): Promise<ChatCompletionResponse> {
    const url = `${this.cfg.baseUrl}chat/completions`;
    const model = options?.model ?? this.resolvedModelId;
    const retries = options?.retries ?? 2;

    const payload: Record<string, unknown> = {
      model,
      messages,
      temperature: options?.temperature ?? 0.0,
      max_tokens: options?.maxTokens ?? 4096,
    };
    if (options?.enableThinking !== undefined) {
      payload.chat_template_kwargs = { enable_thinking: options.enableThinking };
    }
    if (options?.jsonObject) {
      payload.response_format = { type: "json_object" };
    }

    let lastErr: unknown = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${this.cfg.apiKey}`,
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(this.cfg.timeoutMs),
        });

        if (!res.ok) {
          const text = await res.text();
          // If an endpoint rejects response_format, gracefully drop it and retry immediately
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
          usage?: ChatCompletionResponse["usage"];
        };

        const choice = data.choices?.[0];
        const rawContent = choice?.message?.content;
        const content =
          typeof rawContent === "string"
            ? rawContent
            : Array.isArray(rawContent)
              ? rawContent.map((p) => p.text ?? "").join("\n")
              : "";
        const reasoningContent =
          choice?.message?.reasoning_content ?? choice?.message?.reasoning ?? undefined;

        if (!content.trim() && choice?.finish_reason === "length" && attempt < retries) {
          payload.max_tokens = Math.min(8192, Number(payload.max_tokens) * 2);
          continue;
        }

        return {
          id: data.id ?? "unknown",
          model: data.model ?? model,
          content,
          reasoningContent: reasoningContent ?? undefined,
          finishReason: choice?.finish_reason,
          usage: data.usage,
        };
      } catch (err) {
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
    },
  ): Promise<{ parsed: T; response: ChatCompletionResponse; apiCalls: number }> {
    let apiCalls = 0;
    let lastError: unknown = null;
    const maxAttempts = 2;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const response = await this.chatCompletion(messages, {
        ...options,
        jsonObject: true,
        temperature: attempt === 0 ? (options?.temperature ?? 0.0) : 0.1,
      });
      apiCalls++;
      try {
        const parsed = extractJsonObject<T>(response.content);
        return { parsed, response, apiCalls };
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }
}
