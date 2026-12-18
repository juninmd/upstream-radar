import { env } from "./config/env.ts";
import { mapLimit } from "./concurrency.ts";
import { jaVisto, repoCache, salvarRepo } from "./db.ts";
import type { Uso } from "./inventory.ts";
import { extractArticleFromHtml } from "@juninmd/digest-kit/core";

export type Release = {
  uso: Uso;
  repo: string;
  tag: string;
  nome: string;
  url: string;
  publicado: string;
  corpo: string;
  /** true se o major da tag for maior que o da versão que você usa. */
  majorNovo: boolean;
};

/** Resolve o repo GitHub do item (com cache) e busca releases inéditas. */
export async function novidades(usos: Uso[]): Promise<Release[]> {
  const porUso = await mapLimit(usos, 5, async (uso) => {
    let repo: string;
    try {
      repo = await resolverRepo(uso);
    } catch (err) {
      console.error(`[repo] ${uso.chave}:`, (err as Error).message);
      return [];
    }
    if (!repo) return [];
    try {
      return await buscarReleases(uso, repo);
    } catch (err) {
      console.error(`[releases] ${repo}:`, (err as Error).message);
      return [];
    }
  });
  return porUso.flat().sort((a, b) => b.publicado.localeCompare(a.publicado));
}

async function resolverRepo(uso: Uso): Promise<string> {
  const cache = repoCache(uso.chave);
  if (cache !== null) return cache;
  // GitHub Action já é um repo; só pacote npm precisa de tradução.
  const repo = uso.tipo === "action" ? uso.nome : await repoDoNpm(uso.nome);
  salvarRepo(uso.chave, repo);
  return repo;
}

export async function repoDoNpm(pacote: string): Promise<string> {
  // `/latest` devolve o manifest de uma versão só: tem `repository` e evita
  // baixar o documento completo (megabytes em pacotes antigos). O accept
  // abreviado do npm NÃO traz `repository` — por isso não é usado aqui.
  // Só a barra do escopo é escapada; o "@" a rota aceita cru.
  const res = await fetch(
    `https://registry.npmjs.org/${pacote.replace("/", "%2F")}/latest`,
    { signal: AbortSignal.timeout(15000) },
  );
  // Só 404 é "pacote sem repo" (vai para o cache como ""); 429/5xx são
  // transitórios e jogam erro para não banir o pacote do radar para sempre.
  if (res.status === 404) return "";
  if (!res.ok) throw new Error(`npm registry ${res.status}`);
  const json = (await res.json()) as {
    repository?: { url?: string } | string;
    homepage?: string;
  };
  return repoGithubDe(urlDe(json.repository)) || repoGithubDe(json.homepage ?? "");
}

/**
 * "owner/repo" a partir de uma URL do GitHub ou do atalho do npm
 * ("github:owner/repo", "owner/repo"). "" quando não aponta para o GitHub.
 */
function repoGithubDe(bruto: string): string {
  const url = bruto.match(/github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git|\/|#|$)/i);
  if (url) return url[1] ?? "";
  return bruto.trim().match(/^(?:github:)?([\w.-]+\/[\w.-]+?)(?:\.git)?(?:#.*)?$/i)?.[1] ?? "";
}

const urlDe = (r: { url?: string } | string | undefined): string =>
  typeof r === "string" ? r : (r?.url ?? "");

async function buscarReleases(uso: Uso, repo: string): Promise<Release[]> {
  const res = await fetch(
    // Página cheia: em monorepo com changesets, as N mais novas podem ser todas de
    // pacotes irmãos; o limite por projeto vale depois do filtro (slice abaixo).
    `https://api.github.com/repos/${repo}/releases?per_page=100`,
    {
      headers: {
        accept: "application/vnd.github+json",
        "user-agent": "upstream-radar",
        ...(env.githubToken ? { authorization: `Bearer ${env.githubToken}` } : {}),
      },
      signal: AbortSignal.timeout(20000),
    },
  );
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`GitHub ${res.status}`);
  const lista = (await res.json()) as {
    tag_name: string;
    name: string | null;
    html_url: string;
    published_at: string;
    body: string | null;
    draft: boolean;
    prerelease: boolean;
  }[];

  const seuMajor = major(uso.versao) ?? 0;
  return lista
    .filter(
      (r) =>
        !r.draft &&
        !r.prerelease &&
        releaseDoPacote(r.tag_name, uso) &&
        // Backport de linha antiga (v3.7.0 para quem está no v4) não é novidade.
        (major(r.tag_name) ?? 0) >= seuMajor &&
        !jaVisto(uso.chave, r.tag_name),
    )
    .slice(0, env.releasesPorProjeto)
    .map((r) => ({
      uso,
      repo,
      tag: r.tag_name,
      nome: r.name || r.tag_name,
      url: r.html_url,
      publicado: r.published_at ?? "",
      corpo: cleanReleaseNotes(r.body ?? ""),
      majorNovo: majorNovo(r.tag_name, uso.versao),
    }));
}

/**
 * Monorepo com changesets publica uma release por pacote ("astro@5.1.0",
 * "@astrojs/react@4.1.0", "create-vite@6.1.0"). Tag com prefixo de pacote só
 * conta se o pacote for o que você usa; tag sem prefixo ("v6.1.0") vale para o repo.
 */
export function releaseDoPacote(tag: string, uso: Pick<Uso, "tipo" | "nome">): boolean {
  if (uso.tipo !== "npm") return true;
  const prefixo = tag.match(/^(.+)@v?\d/)?.[1]?.toLowerCase();
  if (!prefixo) return true;
  const nome = uso.nome.toLowerCase();
  return prefixo === nome || prefixo === nome.split("/").pop();
}

/** Limpa notas de release que possam conter HTML usando o parser do @juninmd/digest-kit. */
export function cleanReleaseNotes(body: string): string {
  if (!body) return "";
  if (/<\/?(?:html|body|div|p|ul|ol|li|h[1-6]|table|thead|tbody|tr|td|th|a|pre|code|blockquote|span|strong|em|br|img|details|summary)\b[^>]*>/i.test(body)) {
    const extracted = extractArticleFromHtml(body);
    if (extracted?.contentMarkdown) {
      return extracted.contentMarkdown.slice(0, 3000);
    }
  }
  return body.slice(0, 3000);
}

/** Major da string de versão (aceita ^1.2.3, v2, ~3.0). null se não for semver (branch, SHA). */
function major(v: string): number | null {
  // Tag de changesets ("astro@5.1.0", "@astrojs/react@4.1.0"): o major vem depois do último "@".
  const m = v.trim().replace(/^.+@(?=v?\d)/, "").match(/^[\^~>=<\s]*v?(\d+)(?:\.|$)/i);
  return m ? Number(m[1]) : null;
}

/** Só é "major novo" quando as duas versões são legíveis: @main ou @<sha> não têm major. */
export function majorNovo(tag: string, versaoUsada: string): boolean {
  const novo = major(tag);
  const atual = major(versaoUsada);
  return novo !== null && atual !== null && novo > atual;
}
