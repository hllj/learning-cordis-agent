import "dotenv/config";
// pi-lens-ignore: ts:2591
import process from "node:process";

// LLM provider settings live here — override via env (see .env.example).
export interface LLMConfig {
    apiKey: string;
    baseUrl: string;
    model: string;
}

const DEFAULTS = {
    baseUrl: "https://openrouter.ai/api/v1",
    model: "openai/gpt-oss-120b",
} as const;

/**
 * Load LLM configuration from the environment.
 * Fail-fast when the API key is missing, so misconfiguration
 * surfaces at startup instead of at the first API call.
 */
export function getLLMConfig(): LLMConfig {
    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) {
        throw new Error(
            "OPENROUTER_API_KEY is not set — add it to .env or export it",
        );
    }
    return {
        apiKey,
        baseUrl: process.env.OPENROUTER_BASE_URL ?? DEFAULTS.baseUrl,
        model: process.env.OPENROUTER_MODEL ?? DEFAULTS.model,
    };
}
