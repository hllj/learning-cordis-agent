import { z } from "zod";

export const calculatorSchema = z.object({
    a: z.number(),
    b: z.number(),
    operation: z.enum(["add", "subtract", "multiply", "divide"]),
})

export type CalculatorInput = z.infer<typeof calculatorSchema>;

export async function calculator(
    input: CalculatorInput,
): Promise<string> {
    const { a, b, operation } = input;
    let result: number;
    
    switch (operation) {
        case "add":
            result = a + b;
            break;
        case "subtract":
            result = a - b;
            break;
        case "multiply":
            result = a * b;
            break;
        case "divide":
            result = a / b;
            break;
        default:
            throw new Error("Invalid operation");
    }

    return result.toString();
}