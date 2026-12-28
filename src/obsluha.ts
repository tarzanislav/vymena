// Obsluha požiadaviek. Poradie je vždy rovnaké: cesta a metóda → nastavenia → kľúč → až potom telo a zápis.
// Kto nemá platný kľúč, dostane na každú cestu aj neexistujúcu adresu tú istú odpoveď 404.
import * as d1 from './databaza.ts';
import type { Databaza, Domacnost } from './databaza.ts';
import { dekodujKluc, klucZHlavicky, odtlacok, rovnake } from './kluce.ts';
import { nacitajNastavenia } from './nastavenia.ts';
import type { Nastavenia, Prostredie } from './nastavenia.ts';
import { chyba, json, nenajdene } from './odpovede.ts';
import { citajTelo } from './telo.ts';
import { VAHA_PLNEJ } from './tempo.ts';
import type { Tempo } from './tempo.ts';
import { NAJVIAC_TELO, jeMeno, rozoberObal, rozoberOd, rozoberPoradie } from './tvar.ts';
import { zapis } from './zaznam.ts';

export interface Kontext {
  readonly prostredie: Prostredie;
  readonly db: Databaza;
  readonly tempo: Tempo;
  /** Čas v milisekundách (v testoch pevný). */
  readonly teraz: () => number;
}

type Obsluha = (ziadost: Request, k: Kontext, n: Nastavenia, meno: string) => Promise<Response>;
type Metody = Readonly<Record<string, Obsluha>>;

/** Priradí ceste jej metódy – len podľa tvaru, bez pohľadu do databázy. */
function najdiCestu(cesta: string): { readonly metody: Metody; readonly meno: string } | null {
  switch (cesta) {
    case '/domacnost':
      return { metody: { POST: zaloz, DELETE: prihlaseny(zrus, false) }, meno: '' };
    case '/zmeny':
      return { metody: { GET: prihlaseny(zmeny) }, meno: '' };
    case '/_stav':
      return { metody: { GET: stav }, meno: '' };
  }
  // Tvar mena sa kontroluje až po overení kľúča, aby neprihlásený dostal vždy 404.
  const meno = cesta.startsWith('/zaznam/') ? cesta.slice('/zaznam/'.length) : '/';
  return meno.includes('/') ? null : { metody: { PUT: prihlaseny(uloz), DELETE: prihlaseny(zmaz) }, meno };
}

export async function obsluz(ziadost: Request, k: Kontext): Promise<Response> {
  try {
    const url = new URL(ziadost.url);
    // Kľúč nikdy nesmie ísť nešifrovaným spojením; zle nastavený program to zistí hneď.
    const ciel = url.protocol === 'https:' ? najdiCestu(url.pathname) : null;
    if (!ciel) return nenajdene();
    const obsluha = Object.hasOwn(ciel.metody, ziadost.method) ? ciel.metody[ziadost.method] : undefined;
    if (!obsluha) return chyba(405, 'zla_metoda', { Allow: Object.keys(ciel.metody).join(', ') });
    const nastavenia = await nacitajNastavenia(k.prostredie);
    if (!nastavenia) {
      zapis('zle_nastavenie');
      return chyba(503, 'nedostupne');
    }
    return await obsluha(ziadost, k, nastavenia, ciel.meno);
  } catch {
    // Bez textu výnimky: mohol by obsahovať údaje. Program to skúsi neskôr a svoje údaje nemaže.
    zapis('vynimka');
    return chyba(503, 'nedostupne', { 'Retry-After': '300' });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Vlastník: zakladací kód
// ---------------------------------------------------------------------------------------------------------------

/** Slovo „Secret“ v mene je zámer: Cloudflare hodnotu takej hlavičky v živom zázname zakryje. */
const HLAVICKA_KODU = 'Zakladaci-Secret';

async function maKod(ziadost: Request, n: Nastavenia): Promise<boolean> {
  const kod = dekodujKluc(ziadost.headers.get(HLAVICKA_KODU) ?? '');
  return kod !== null && rovnake(await odtlacok(kod), n.odtlacokKodu);
}

const zaloz: Obsluha = async (ziadost, k, n) => {
  if (!(await maKod(ziadost, n))) return nenajdene();
  const pristup = klucZHlavicky(ziadost.headers.get('Authorization'));
  const kluc = pristup && (await odtlacok(pristup));
  // Zakladací kód nesmie byť zároveň kľúčom domácnosti: poznal by ho každý jej počítač.
  if (!kluc || rovnake(kluc, n.odtlacokKodu)) return chyba(400, 'zly_pristup');
  switch (await d1.zalozDomacnost(k.db, kluc, n.najviacDomacnosti, k.teraz())) {
    case 'zalozena':
      zapis('domacnost_zalozena');
      return json({ cislo: 0 }, 201);
    case 'existuje':
      return chyba(409, 'uz_existuje');
    case 'zrusena':
      return zrusena();
    case 'plno':
      zapis('domacnosti_plno');
      return chyba(507, 'plno');
  }
};

const sekundy = (ms: number): number => Math.floor(ms / 1000);

const stav: Obsluha = async (ziadost, k, n) => {
  if (!(await maKod(ziadost, n))) return nenajdene();
  const domacnosti = await d1.stavDomacnosti(k.db);
  return json({
    cas: sekundy(k.teraz()),
    najviac_domacnosti: n.najviacDomacnosti,
    domacnosti: domacnosti.map((d) => ({
      cislo: d.cislo,
      zalozena: sekundy(d.zalozena),
      zaznamov: d.zaznamov,
      bajtov: d.bajtov,
      posledny_zapis: d.posledny === null ? null : sekundy(d.posledny),
    })),
  });
};

// ---------------------------------------------------------------------------------------------------------------
// Program domácnosti: kľúč `pristup`
// ---------------------------------------------------------------------------------------------------------------

const zrusena = (): Response => chyba(410, 'zrusena');

type ObsluhaDomacnosti = (ziadost: Request, k: Kontext, d: Domacnost, meno: string) => Promise<Response>;

/** Pustí ďalej len požiadavku s kľúčom platnej domácnosti. Zrušenie brzda nezdrží: môže ísť o ukradnuté zariadenie. */
const prihlaseny =
  (obsluha: ObsluhaDomacnosti, brzdit = true): Obsluha =>
  async (ziadost, k, _, meno) => {
    const pristup = klucZHlavicky(ziadost.headers.get('Authorization'));
    const domacnost = pristup && (await d1.domacnostPodlaKluca(k.db, await odtlacok(pristup)));
    if (!domacnost) return nenajdene();
    if (domacnost.zrusena !== null) return zrusena();
    const cakat = brzdit ? k.tempo.pocitaj(domacnost.cislo, k.teraz()) : 0;
    if (cakat > 0) {
      zapis('prirychlo');
      return chyba(429, 'prirychlo', { 'Retry-After': String(cakat) });
    }
    return obsluha(ziadost, k, domacnost, meno);
  };

async function uloz(ziadost: Request, k: Kontext, d: Domacnost, meno: string): Promise<Response> {
  if (!jeMeno(meno)) return chyba(400, 'zle_meno');
  const poradie = rozoberPoradie(ziadost.headers.get('Poradie'));
  if (poradie === null) return chyba(400, 'zle_poradie');
  const telo = await citajTelo(ziadost, NAJVIAC_TELO);
  if (!telo) {
    zapis('zaznam_privelky');
    return chyba(413, 'privelky_zaznam');
  }
  const obal = rozoberObal(telo);
  if (!obal) {
    zapis('zaznam_zly_tvar');
    return chyba(400, 'zly_tvar');
  }
  const teraz = k.teraz();
  const vysledok = await d1.ulozZaznam(k.db, d.cislo, { meno, poradie, obal }, teraz);
  switch (vysledok.druh) {
    case 'ulozeny':
    case 'opakovany':
      zapis(vysledok.druh === 'ulozeny' ? 'zaznam_ulozeny' : 'zaznam_opakovany');
      return json({ cislo: vysledok.zmena });
    case 'stare_poradie':
      zapis('zaznam_stare_poradie');
      return json({ chyba: 'stare_poradie', poradie: vysledok.poradie }, 409);
    case 'denny_limit':
      zapis('denny_limit');
      return chyba(429, 'denny_limit', { 'Retry-After': String(Math.ceil(((d1.den(teraz) + 1) * d1.DEN_MS - teraz) / 1000)) });
    case 'plna':
      zapis('plna_domacnost');
      k.tempo.pocitaj(d.cislo, teraz, VAHA_PLNEJ);
      return chyba(507, 'plna_domacnost');
    case 'skus_znova':
      return chyba(503, 'nedostupne', { 'Retry-After': '1' });
    case 'zrusena':
      return zrusena();
  }
}

async function zmaz(_: Request, k: Kontext, d: Domacnost, meno: string): Promise<Response> {
  if (!jeMeno(meno)) return chyba(400, 'zle_meno');
  if (await d1.zmazZaznam(k.db, d.cislo, meno, k.teraz())) zapis('zaznam_zmazany');
  return json({ vysledok: 'zmazany' });
}

async function zmeny(ziadost: Request, k: Kontext, d: Domacnost): Promise<Response> {
  const { searchParams } = new URL(ziadost.url);
  const od = rozoberOd(searchParams.get('od'));
  const vsetko = searchParams.get('vsetko') ?? '0';
  if (od === null || !['0', '1'].includes(vsetko)) return chyba(400, 'zle_od');
  const strana = await d1.zmenyOd(k.db, d, od, vsetko === '1');
  return strana ? json(strana) : zrusena();
}

async function zrus(_: Request, k: Kontext, d: Domacnost): Promise<Response> {
  await d1.zrusDomacnost(k.db, d.cislo, k.teraz());
  zapis('domacnost_zrusena');
  return json({ vysledok: 'zrusena' });
}

// ---------------------------------------------------------------------------------------------------------------
// Plánovač
// ---------------------------------------------------------------------------------------------------------------

/** Porucha skončí výnimkou (len s kódom), aby bol beh plánovača v Cloudflare označený ako neúspešný. */
export async function upratuj(db: Databaza, teraz: number): Promise<void> {
  try {
    await d1.uprac(db, teraz);
  } catch {
    zapis('upratovanie_zlyhalo');
    throw new Error('upratovanie_zlyhalo');
  }
  zapis('upratovanie_hotove');
}
