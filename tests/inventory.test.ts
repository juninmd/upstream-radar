import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { env } from "../src/config/env.ts";
import { actionsDoWorkflow, inventariar } from "../src/inventory.ts";

describe("actionsDoWorkflow", () => {
  it("lê owner/repo e ref de uma action simples", () => {
    expect(actionsDoWorkflow("      - uses: actions/checkout@v4")).toEqual([["actions/checkout", "v4"]]);
  });

  it("action em subpasta conta para o repo dela", () => {
    expect(actionsDoWorkflow("uses: github/codeql-action/init@v3")).toEqual([["github/codeql-action", "v3"]]);
    expect(actionsDoWorkflow("uses: actions/cache/restore@v4")).toEqual([["actions/cache", "v4"]]);
  });

  it("workflow reutilizável conta para o repo que o hospeda", () => {
    expect(
      actionsDoWorkflow("    uses: juninmd/base-actions/.github/workflows/reusable-pages.yml@main"),
    ).toEqual([["juninmd/base-actions", "main"]]);
  });

  it("aceita uses entre aspas e ignora action local e docker", () => {
    const wf = `
      - uses: "actions/setup-node@v4"
      - uses: ./.github/actions/local
      - uses: docker://alpine:3.20`;
    expect(actionsDoWorkflow(wf)).toEqual([["actions/setup-node", "v4"]]);
  });
});

describe("inventariar", () => {
  it("ignora package.json com JSON não-objeto sem derrubar os outros repos", () => {
    const raiz = mkdtempSync(join(tmpdir(), "upstream-radar-"));
    const salvo = { watchDir: env.watchDir, scanDepth: env.scanDepth, watchTop: env.watchTop };
    try {
      for (const nome of ["quebrado", "valido"]) {
        mkdirSync(join(raiz, nome, ".git"), { recursive: true });
      }
      writeFileSync(join(raiz, "quebrado", "package.json"), "null");
      writeFileSync(
        join(raiz, "valido", "package.json"),
        JSON.stringify({ dependencies: { hono: "^4.0.0" } }),
      );
      env.watchDir = raiz;
      env.scanDepth = 3;
      env.watchTop = 25;
      expect(inventariar().map((u) => u.chave)).toEqual(["npm:hono"]);
    } finally {
      env.watchDir = salvo.watchDir;
      env.scanDepth = salvo.scanDepth;
      env.watchTop = salvo.watchTop;
      rmSync(raiz, { recursive: true, force: true });
    }
  });
});
