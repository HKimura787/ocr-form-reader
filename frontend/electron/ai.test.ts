import { describe, expect, it, vi } from "vitest";
import { AiService } from "./ai";

describe("AiService fallback provenance", () => {
  it("uses fallback only after primary fails and records both attempts", async () => {
    const service = new AiService({} as never);
    service.extract = vi.fn().mockRejectedValueOnce(new Error("primary failed")).mockResolvedValueOnce({ text: "42", usage: { inputTokens: 10, outputTokens: 2 }, latencyMs: 12 });
    const result = await service.extractWithFallback({ provider: "openai", model: "primary", cropBase64: "x", mimeType: "image/png", prompt: "value", consent: { approved: true, crop: { x: 0, y: 0, w: 1, h: 1 } } }, { enabled: true, provider: "gemini", model: "fallback" }, 1000);
    expect(result.result.text).toBe("42"); expect(result.attempts).toHaveLength(2); expect(result.attempts[0].error).toContain("primary failed"); expect(result.attempts[1]).toMatchObject({ provider: "gemini", model: "fallback", usage: { inputTokens: 10, outputTokens: 2 } });
  });
  it("does not call fallback when opt-in is disabled", async () => {
    const service = new AiService({} as never); service.extract = vi.fn().mockRejectedValue(new Error("failed"));
    await expect(service.extractWithFallback({ provider: "openai", model: "primary", cropBase64: "x", mimeType: "image/png", prompt: "value", consent: { approved: true, crop: { x: 0, y: 0, w: 1, h: 1 } } }, { enabled: false, provider: "gemini", model: "fallback" }, 1000)).rejects.toMatchObject({ attempts: [{ provider: "openai" }] }); expect(service.extract).toHaveBeenCalledTimes(1);
  });
});
