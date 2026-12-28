// Odpovede služby: len JSON, vždy s tými istými hlavičkami. Žiadne CORS, žiadne HTML, nič sa neukladá do cache.

export const HLAVICKY: readonly (readonly [meno: string, hodnota: string])[] = Object.freeze([
  ['Cache-Control', 'no-store'],
  ['Content-Security-Policy', "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox"],
  ['Cross-Origin-Resource-Policy', 'same-origin'],
  ['Referrer-Policy', 'no-referrer'],
  ['Strict-Transport-Security', 'max-age=63072000'],
  ['X-Content-Type-Options', 'nosniff'],
  ['X-Frame-Options', 'DENY'],
] as const);

export const TYP_JSON = 'application/json; charset=utf-8';

function odpoved(stav: number, telo: unknown, navyse: Readonly<Record<string, string>> = {}): Response {
  const hlavicky = new Headers(navyse);
  hlavicky.set('Content-Type', TYP_JSON);
  for (const [meno, hodnota] of HLAVICKY) hlavicky.set(meno, hodnota);
  return new Response(`${JSON.stringify(telo)}\n`, { status: stav, headers: hlavicky });
}

export const json = (telo: unknown, stav = 200): Response => odpoved(stav, telo);

export const chyba = (stav: number, kod: string, navyse: Readonly<Record<string, string>> = {}): Response => odpoved(stav, { chyba: kod }, navyse);

/** Jediná odpoveď na všetko neznáme aj nepovolené – nedá sa z nej zistiť, či domácnosť existuje. */
export const nenajdene = (): Response => chyba(404, 'nenajdene');
