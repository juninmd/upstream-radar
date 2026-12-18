import { describe, expect, it } from "bun:test";
import { mapLimit } from "../src/concurrency.ts";

describe("mapLimit", () => {
  it("preserva a ordem de entrada mesmo resolvendo fora de ordem", async () => {
    const out = await mapLimit([30, 10, 20], 2, async (ms) => {
      await new Promise((r) => setTimeout(r, ms));
      return ms / 10;
    });
    expect(out).toEqual([3, 1, 2]);
  });

  it("respeita o limite de concorrência e lida com lista vazia", async () => {
    let ativos = 0;
    let pico = 0;
    const out = await mapLimit(Array.from({ length: 10 }, (_, i) => i), 3, async (n) => {
      ativos++;
      pico = Math.max(pico, ativos);
      await new Promise((r) => setTimeout(r, 2));
      ativos--;
      return n * 2;
    });
    expect(out).toEqual([0, 2, 4, 6, 8, 10, 12, 14, 16, 18]);
    expect(pico).toBe(3);
    expect(await mapLimit([], 4, async () => 1)).toEqual([]);
  });
});
