/** Mapeia com concorrência limitada, preservando a ordem de entrada. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let proximo = 0;
  const trabalhador = async () => {
    for (;;) {
      const i = proximo++;
      if (i >= items.length) return;
      out[i] = await fn(items[i] as T, i);
    }
  };
  const n = Math.min(Math.max(1, Math.floor(limit)), items.length);
  await Promise.all(Array.from({ length: n }, trabalhador));
  return out;
}
