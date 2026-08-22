import { z } from "zod";

export const flakySchema = z.object({
    shouldFail: z.boolean().default(false),
});

export type FlakyInput = z.infer<typeof flakySchema>;

let calls = 0;

export async function flaky(input: FlakyInput): Promise<string> {
    calls += 1;
    if (input.shouldFail) {
        throw new Error("flaky tool failed: injected failure");
    }
    // The first call in the process always fails, so you can observe a retry.
    if (calls === 1) {
        throw new Error("flaky tool failed: the first call always fails");
    }
    return `flaky ok (call #${calls})`;
}