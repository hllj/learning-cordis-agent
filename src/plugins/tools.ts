import type { Plugin } from "@deepseek-ai/cordis";
import { calculator, calculatorSchema } from "../tools/calculator.js";

export interface ToolDefinition {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
    execute: (args: unknown) => Promise<string>;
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
    async execute(args: unknown) {
        const input = calculatorSchema.parse(args);
        return calculator(input);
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
        ctx.provide("tools", registry);
        // no disposer needed: provide() self-disposes with the fiber
    },
};
