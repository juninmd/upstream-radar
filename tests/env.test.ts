import { describe, expect, it } from "bun:test";
import { numEnv } from "../src/config/env.ts";

describe("numEnv", () => {
  it("usa o padrão quando ausente, vazio ou não numérico", () => {
    expect(numEnv(undefined, 3)).toBe(3);
    expect(numEnv("", 3)).toBe(3);
    expect(numEnv("  ", 3)).toBe(3);
    expect(numEnv("abc", 3)).toBe(3);
    expect(numEnv("Infinity", 3)).toBe(3);
  });

  it("rejeita negativos abaixo do mínimo", () => {
    expect(numEnv("-1", 3, 0)).toBe(3);
    expect(numEnv("0", 5, 1)).toBe(5);
    expect(numEnv("0", 3, 0)).toBe(0);
  });

  it("converte inteiros válidos e trunca decimais", () => {
    expect(numEnv("25", 5)).toBe(25);
    expect(numEnv("2.9", 3)).toBe(2);
  });
});
