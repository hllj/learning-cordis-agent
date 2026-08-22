import type { Plugin } from "@deepseek-ai/cordis";
import { calculator, calculatorSchema } from "../tools/calculator.js";
import { weather, weatherSchema } from "../tools/weather.js";
import { flaky, flakySchema } from "../tools/flaky.js";

export interface ToolDefinition {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
    execute: (args: unknown) => Promise<string>;
    isConcurrencySafe?: boolean;
}

export const calculatorTool: ToolDefinition = {
    name: "calculator",
    description: "Perform basic arithmetic operations on two numbers.",
    parameters: {
        type: "object",
        properties: {
            a: {
                type: "number",
                description: "First number",
            },
            b: {
                type: "number",
                description: "Second number",
            },
            operation: {
                type: "string",
                enum: ["add", "subtract", "multiply", "divide"],
                description: "Arithmetic operation",
            },
        },
        required: ["a", "b", "operation"],
    },
    isConcurrencySafe: false,
    async execute(args: unknown) {
        const input = calculatorSchema.parse(args);
        return calculator(input);
    },
};

export const weatherTool: ToolDefinition = {
    name: "weather",
    description: "Get the current temperature in Celsius for a city.",
    parameters: {
        type: "object",
        properties: {
            city: { type: "string", description: "City name" },
        },
        required: ["city"],
    },
    isConcurrencySafe: true, // reads no shared state → may overlap
    async execute(args: unknown) {
        return weather(weatherSchema.parse(args));
    },
};

export const flakyTool: ToolDefinition = {
    name: "flaky",
    description:
        "Deliberately flaky demo tool: fails periodically to exercise retry logic. Returns an ok message on success.",
    parameters: {
        type: "object",
        properties: {
            shouldFail: {
                type: "boolean",
                description: "Force a failure (default false)",
            },
        },
        required: [],
    },
    isConcurrencySafe: false, // mutates module counter → must run alone
    async execute(args: unknown) {
        return flaky(flakySchema.parse(args));
    },
};

/** Contract for the tool registry — resolved at runtime via `ctx.tools`. */
export interface ToolRegistry {
    register(tool: ToolDefinition): void;

    get(name: string): ToolDefinition | undefined;

    getAll(): ToolDefinition[];
}

export class DefaultToolRegistry implements ToolRegistry {
    private tools = new Map<string, ToolDefinition>();

    register(tool: ToolDefinition): void {
        this.tools.set(tool.name, tool);
    }

    get(name: string): ToolDefinition | undefined {
        return this.tools.get(name);
    }

    getAll(): ToolDefinition[] {
        return Array.from(this.tools.values());
    }
}

export function toLLMToolDefinition(tool: ToolDefinition) {
    return {
        type: "function" as const,
        function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
        },
    };
}

// Object-form plugin: { apply(ctx, config) }
export const ToolPlugin: Plugin.Object = {
    apply(ctx) {
        const registry = new DefaultToolRegistry();
        registry.register(calculatorTool);
        registry.register(weatherTool);
        registry.register(flakyTool);
        ctx.provide("tools", registry);
        // no disposer needed: provide() self-disposes with the fiber
    },
};
