import { afterEach, describe, expect, it } from "bun:test";
import { cleanReleaseNotes, majorNovo, novidades, releaseDoPacote, repoDoNpm } from "../src/releases.ts";

describe("cleanReleaseNotes", () => {
  it("converte notas com HTML para Markdown limpo", () => {
    const raw = `
      <div>
        <h3>v2.0.0 Release Notes</h3>
        <p>This release introduces breaking changes to the auth module.</p>
        <ul>
          <li>Fix memory leak in websocket connection</li>
          <li>Support custom headers in HTTP client</li>
        </ul>
      </div>
    `;
    const res = cleanReleaseNotes(raw);
    expect(res).toContain("v2.0.0 Release Notes");
    expect(res).toContain("breaking changes");
    expect(res).toContain("websocket");
  });

  it("preserva texto simples sem alteração", () => {
    const text = "Fix #123 and update dependencies.";
    expect(cleanReleaseNotes(text)).toBe(text);
  });

  it("converte HTML em maiúsculas e listas sem tag de bloco", () => {
    const p = cleanReleaseNotes("<P>Hello <B>world</B></P>");
    expect(p).toContain("Hello");
    expect(p).not.toContain("<P>");
    const ul = cleanReleaseNotes("<UL><LI>Fix A</LI><LI>Fix B</LI></UL>");
    expect(ul).toContain("Fix A");
    expect(ul).toContain("Fix B");
    expect(ul).not.toContain("<LI>");
  });
});

describe("repoDoNpm", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  const respondWith = (status: number, body: unknown = {}) => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  };

  it("extrai o repo GitHub do manifest", async () => {
    respondWith(200, { repository: { url: "git+https://github.com/honojs/hono.git" } });
    expect(await repoDoNpm("hono")).toBe("honojs/hono");
  });

  it("aceita o atalho do npm (github:owner/repo e owner/repo)", async () => {
    respondWith(200, { repository: "github:colinhacks/zod" });
    expect(await repoDoNpm("zod")).toBe("colinhacks/zod");
    respondWith(200, { repository: "sindresorhus/ky" });
    expect(await repoDoNpm("ky")).toBe("sindresorhus/ky");
  });

  it("cai para a homepage quando o repository não é do GitHub", async () => {
    respondWith(200, { repository: "gitlab:org/pkg", homepage: "https://github.com/org/pkg#readme" });
    expect(await repoDoNpm("pkg")).toBe("org/pkg");
    respondWith(200, { repository: "gitlab:org/pkg" });
    expect(await repoDoNpm("pkg")).toBe("");
  });

  it("404 vira string vazia (pacote sem repo, pode ir para o cache)", async () => {
    respondWith(404);
    expect(await repoDoNpm("nao-existe-xyz")).toBe("");
  });

  it("429 e 5xx jogam erro em vez de virar \"\" e banir o pacote do cache", async () => {
    respondWith(429);
    await expect(repoDoNpm("hono")).rejects.toThrow("npm registry 429");
    respondWith(503);
    await expect(repoDoNpm("hono")).rejects.toThrow("npm registry 503");
  });
});

describe("releaseDoPacote", () => {
  const npm = (nome: string) => ({ tipo: "npm" as const, nome });

  it("tag sem prefixo de pacote vale para o repo", () => {
    expect(releaseDoPacote("v6.1.0", npm("vite"))).toBe(true);
    expect(releaseDoPacote("6.1.0", npm("vite"))).toBe(true);
  });

  it("descarta release de outro pacote do mesmo monorepo", () => {
    expect(releaseDoPacote("create-vite@6.1.0", npm("vite"))).toBe(false);
    expect(releaseDoPacote("@astrojs/react@4.1.0", npm("astro"))).toBe(false);
  });

  it("mantém a release do pacote usado, com ou sem escopo", () => {
    expect(releaseDoPacote("astro@5.1.0", npm("astro"))).toBe(true);
    expect(releaseDoPacote("@astrojs/react@4.1.0", npm("@astrojs/react"))).toBe(true);
    expect(releaseDoPacote("plugin-react@4.3.4", npm("@vitejs/plugin-react"))).toBe(true);
  });

  it("GitHub Action nunca é filtrada", () => {
    expect(releaseDoPacote("checkout@v4", { tipo: "action", nome: "actions/checkout" })).toBe(true);
  });
});

describe("majorNovo", () => {
  it("compara majors de versões semver", () => {
    expect(majorNovo("v5.0.0", "^4.2.1")).toBe(true);
    expect(majorNovo("v4.3.0", "~4.2")).toBe(false);
    expect(majorNovo("v3", "v2")).toBe(true);
  });

  it("action fixada em branch ou SHA não vira major novo em toda release", () => {
    expect(majorNovo("v3.7.0", "main")).toBe(false);
    expect(majorNovo("v4.0.0", "a1b2c3d4e5f6")).toBe(false);
  });

  it("lê o major de tag com prefixo de pacote (changesets)", () => {
    expect(majorNovo("astro@6.0.0", "^5.1.0")).toBe(true);
    expect(majorNovo("@astrojs/react@4.1.0", "^4.0.0")).toBe(false);
  });

  it("tag sem versão legível não é major novo", () => {
    expect(majorNovo("nightly", "1.0.0")).toBe(false);
  });
});

describe("novidades", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("acha a release do pacote usado mesmo atrás de várias releases de outros pacotes do monorepo", async () => {
    // Changesets: as 6 releases mais novas são de pacotes irmãos; a do pacote usado vem depois.
    const rel = (tag: string, dia: number) => ({
      tag_name: tag, name: tag, html_url: `https://x/${tag}`, body: "", draft: false, prerelease: false,
      published_at: `2026-11-${String(dia).padStart(2, "0")}T00:00:00Z`,
    });
    // Nome único evita cache/vistos de outras execuções no SQLite local.
    const nome = `astro-teste-${Date.now()}`;
    const todas = [
      ...["create-astro@4.11.1", "@astrojs/react@4.1.0", "@astrojs/vue@5.0.1", "@astrojs/mdx@4.0.3",
        "@astrojs/node@9.0.1", "@astrojs/svelte@7.0.2"].map((t, i) => rel(t, 20 - i)),
      rel(`${nome}@5.1.0`, 10),
    ];
    globalThis.fetch = (async (url: string | URL) => {
      const u = String(url);
      if (u.startsWith("https://registry.npmjs.org/")) {
        return new Response(JSON.stringify({ repository: "github:withastro/astro" }));
      }
      const perPage = Number(new URL(u).searchParams.get("per_page") ?? 30);
      return new Response(JSON.stringify(todas.slice(0, perPage)));
    }) as unknown as typeof fetch;

    const uso = { chave: `npm:${nome}`, tipo: "npm" as const, nome, repos: 1, versao: "^5.0.0" };
    const lista = await novidades([uso]);
    expect(lista.map((r) => r.tag)).toEqual([`${nome}@5.1.0`]);
  });
});
