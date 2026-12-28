// Poistka nasadenia: databáza z wrangler.jsonc musí existovať, mať správne meno a byť v jurisdikcii EÚ. Jurisdikcia sa
// určuje len pri vytvorení a neskôr sa nedá zmeniť, preto sa overuje pred prvou migráciou. Pri pochybnosti nasadenie
// stojí. Spúšťa ju workflow nasadenia s tajomstvami prostredia „produkcia“; tajomstvá ani ID nikdy nevypisuje.
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

/** Prečíta JSONC: odstráni komentáre mimo reťazcov. Čiarky navyše nedovolí. */
export const zJsonc = (text: string): unknown =>
  JSON.parse(text.replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, retazec: string | undefined) => retazec ?? ''));

interface Konfiguracia {
  readonly d1_databases: readonly { readonly database_id: string; readonly database_name: string }[];
}

/** Vráti `null`, keď je databáza v poriadku, inak dôvod po slovensky. */
export async function overDatabazu(jsonc: string, ucet: string, token: string, stiahni: typeof fetch): Promise<string | null> {
  const db = (zJsonc(jsonc) as Konfiguracia).d1_databases[0];
  if (!db || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(db.database_id)) return 'Vo wrangler.jsonc doplň "database_id" (README, krok 2).';
  if (!/^[0-9a-f]{32}$/.test(ucet) || token === '') return 'V prostredí „produkcia“ chýba CLOUDFLARE_ACCOUNT_ID alebo CLOUDFLARE_API_TOKEN (README, krok 5).';
  const adresa = `https://api.cloudflare.com/client/v4/accounts/${ucet}/d1/database/${db.database_id}`;
  const o = await stiahni(adresa, { headers: { Authorization: `Bearer ${token}` }, redirect: 'error' });
  if (!o.ok) return `Cloudflare databázu nevydal (stav ${o.status}) – over ID, účet a práva kľúča.`;
  const { result } = (await o.json()) as { result?: { name?: unknown; jurisdiction?: unknown } };
  if (result?.name !== db.database_name) return `Databáza má iné meno než „${db.database_name}“.`;
  return result.jurisdiction === 'eu' ? null : 'Databáza NIE JE v jurisdikcii EÚ. Nedá sa to zmeniť – vytvor novú (README, krok 2).';
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const jsonc = await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
  const dovod = await overDatabazu(jsonc, process.env['CLOUDFLARE_ACCOUNT_ID'] ?? '', process.env['CLOUDFLARE_API_TOKEN'] ?? '', fetch);
  if (dovod !== null) {
    console.error(`Nasadenie zastavené: ${dovod}`);
    process.exit(1);
  }
  console.log('Databáza je v EÚ.');
}
