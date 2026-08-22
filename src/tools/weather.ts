import { z } from "zod";

export const weatherSchema = z.object({
    city: z.string(),
});

export type WeatherInput = z.infer<typeof weatherSchema>;

const TEMPERATURES = { tokyo: 21, paris: 16, london: 13, "new york": 18 };

export async function weather(input: WeatherInput): Promise<string> {
    const key = input.city.trim().toLowerCase() as keyof typeof TEMPERATURES;
    const temp = TEMPERATURES[key];
    if (temp === undefined) {
        throw new Error(`No weather data for ${input.city}`);
    }
    return `${input.city}: ${temp}°C, clear skies`;
}