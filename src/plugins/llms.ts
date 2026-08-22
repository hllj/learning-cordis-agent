import OpenAI from "openai";
import { getLLMConfig, type LLMConfig } from "../config.js";

export class LLMService {
    private client: OpenAI;

    constructor(private config: LLMConfig = getLLMConfig()) {
        this.client = new OpenAI({
            apiKey: config.apiKey,
            baseURL: config.baseUrl,
        });
    }

    async chat(
        messages: OpenAI.Chat.ChatCompletionMessageParam[],
        tools?: OpenAI.Chat.ChatCompletionTool[],
    ) {
        return this.client.chat.completions.create({
            model: this.config.model,
            messages,
            tools,
            tool_choice: "auto",
        });
    }
}
