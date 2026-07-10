import Anthropic from "@anthropic-ai/sdk";
import { GoogleGenAI } from "@google/genai";
import OpenAI from "openai";
import { safeStorage } from "electron";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { AiProvider } from "./contracts";

type SecretFile = Partial<Record<AiProvider, string>>;
export type AiExtractionRequest = { provider: AiProvider; model: string; cropBase64: string; mimeType: "image/png" | "image/jpeg"; prompt: string; consent: { approved: true; crop: { x: number; y: number; w: number; h: number } } };
export type AiExtractionResult = { text: string; usage: Record<string, number>; latencyMs: number };
export type AiAttempt = { provider: AiProvider; model: string; latencyMs: number; usage?: Record<string, number>; error?: string };

export class SecretStore {
  constructor(private readonly path: string) {}
  set(provider: AiProvider, apiKey: string): void { if (!safeStorage.isEncryptionAvailable()) throw new Error("OSキーチェーン暗号化を利用できません。"); const current = this.read(); current[provider] = safeStorage.encryptString(apiKey).toString("base64"); writeFileSync(this.path, JSON.stringify(current), { encoding: "utf8", mode: 0o600 }); }
  has(provider: AiProvider): boolean { return Boolean(this.read()[provider]); }
  get(provider: AiProvider): string { const encoded = this.read()[provider]; if (!encoded) throw new Error(`${provider}のAPIキーが設定されていません。`); return safeStorage.decryptString(Buffer.from(encoded, "base64")); }
  private read(): SecretFile { if (!existsSync(this.path)) return {}; try { return JSON.parse(readFileSync(this.path, "utf8")) as SecretFile; } catch { throw new Error("暗号化されたAPIキー設定を読み込めません。"); } }
}

export class AiService {
  constructor(private readonly secrets: SecretStore) {}
  async extract(request: AiExtractionRequest): Promise<AiExtractionResult> {
    if (request.consent.approved !== true) throw new Error("クラウド送信には対象領域の明示許可が必要です。");
    const started = performance.now(); const key = this.secrets.get(request.provider);
    if (request.provider === "openai") { const client = new OpenAI({ apiKey: key }); const response = await client.responses.create({ model: request.model, input: [{ role: "user", content: [{ type: "input_text", text: request.prompt }, { type: "input_image", image_url: `data:${request.mimeType};base64,${request.cropBase64}`, detail: "high" }] }] }); return { text: response.output_text.trim(), usage: { inputTokens: response.usage?.input_tokens ?? 0, outputTokens: response.usage?.output_tokens ?? 0 }, latencyMs: Math.round(performance.now() - started) }; }
    if (request.provider === "gemini") { const client = new GoogleGenAI({ apiKey: key }); const response = await client.models.generateContent({ model: request.model, contents: [{ inlineData: { mimeType: request.mimeType, data: request.cropBase64 } }, { text: request.prompt }] }); return { text: (response.text ?? "").trim(), usage: { inputTokens: response.usageMetadata?.promptTokenCount ?? 0, outputTokens: response.usageMetadata?.candidatesTokenCount ?? 0 }, latencyMs: Math.round(performance.now() - started) }; }
    const client = new Anthropic({ apiKey: key }); const response = await client.messages.create({ model: request.model, max_tokens: 1024, messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: request.mimeType, data: request.cropBase64 } }, { type: "text", text: request.prompt }] }] }); const text = response.content.filter((item): item is Anthropic.TextBlock => item.type === "text").map((item) => item.text).join("\n").trim(); return { text, usage: { inputTokens: response.usage.input_tokens, outputTokens: response.usage.output_tokens }, latencyMs: Math.round(performance.now() - started) };
  }
  async extractWithFallback(request: AiExtractionRequest, fallback: { enabled: boolean; provider?: AiProvider; model?: string }, timeoutMs: number): Promise<{ result: AiExtractionResult; attempts: AiAttempt[] }> {
    const attempts: AiAttempt[] = [];
    const candidates = [request, ...(fallback.enabled && fallback.provider && fallback.model ? [{ ...request, provider: fallback.provider, model: fallback.model }] : [])];
    for (const candidate of candidates) {
      const started = performance.now();
      try {
        const result = await Promise.race([this.extract(candidate), new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error("生成AIリクエストがタイムアウトしました。")), timeoutMs))]);
        attempts.push({ provider: candidate.provider, model: candidate.model, latencyMs: result.latencyMs, usage: result.usage });
        return { result, attempts };
      } catch (error) {
        attempts.push({ provider: candidate.provider, model: candidate.model, latencyMs: Math.round(performance.now() - started), error: error instanceof Error ? error.message.slice(0, 500) : "生成AIエラー" });
      }
    }
    const failure = new Error(attempts.at(-1)?.error ?? "生成AI抽出に失敗しました。");
    Object.assign(failure, { attempts });
    throw failure;
  }
}
