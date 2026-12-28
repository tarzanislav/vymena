// Všetko SQL služby je tu, vždy s parametrami (?1, ?2 …). Každé pravidlo, ktoré musí platiť aj pri súbežných
// požiadavkách (poradie, stropy, čísla zmien), je v jedinom príkaze alebo v jednej dávke – dávka D1 je transakcia.

import type { Obal } from './tvar.ts';

/** Časť rozhrania D1, ktorú služba používa; v testoch ju nahrádza node:sqlite. */
export interface Vysledok<T> {
  readonly results: T[];
}
export interface Prikaz {
  bind(...hodnoty: (string | number)[]): Prikaz;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<Vysledok<T>>;
}
export interface Databaza {
  prepare(sql: string): Prikaz;
  batch<T>(prikazy: Prikaz[]): Promise<Vysledok<T>[]>;
}

export const DEN_MS = 86_400_000;
/** Neobnovený záznam sa zmaže po toľkých dňoch a na zmazané meno server po ďalších toľkých zabudne. */
export const UCHOVANIE_DNI = 90;
/** Stropy jednej domácnosti. */
export const NAJVIAC_ZAZNAMOV = 400;
export const NAJVIAC_BAJTOV = 25 * 1024 * 1024;
export const NAJVIAC_ZAPISOV_DEN = 1000;
/** Jedna strana zmien: najviac 50 záznamov alebo 512 KiB, vždy aspoň jeden; zmazaných mien najviac 200. */
export const STRANA_ZAZNAMOV = 50;
export const STRANA_BAJTOV = 512 * 1024;
export const STRANA_RIADKOV = 200;

export const den = (teraz: number): number => Math.floor(teraz / DEN_MS);

export interface Domacnost {
  readonly cislo: number;
  readonly zrusena: number | null;
  readonly zmena: number;
  readonly zabudnute: number;
}

const DOMACNOST = 'SELECT cislo, zrusena, zmena, zabudnute FROM domacnosti';

export const domacnostPodlaKluca = (db: Databaza, odtlacok: string): Promise<Domacnost | null> =>
  db.prepare(`${DOMACNOST} WHERE odtlacok = ?1`).bind(odtlacok).first<Domacnost>();

export type Zalozenie = 'zalozena' | 'existuje' | 'zrusena' | 'plno';

/** Založí domácnosť. Zrušené sa do stropu nerátajú, ale ich kľúč sa už nikdy nedá použiť znova. */
export async function zalozDomacnost(db: Databaza, odtlacok: string, najviac: number, teraz: number): Promise<Zalozenie> {
  const nova = await db
    .prepare(
      `INSERT INTO domacnosti (odtlacok, zalozena)
       SELECT ?1, ?2 WHERE (SELECT COUNT(*) FROM domacnosti WHERE zrusena IS NULL) < ?3
       ON CONFLICT DO NOTHING RETURNING cislo`,
    )
    .bind(odtlacok, teraz, najviac)
    .first();
  if (nova) return 'zalozena';
  const stara = await domacnostPodlaKluca(db, odtlacok);
  if (!stara) return 'plno';
  return stara.zrusena === null ? 'existuje' : 'zrusena';
}

/** Zruší domácnosť natrvalo a zmaže všetky jej záznamy; ostane len odtlačok kľúča. */
export async function zrusDomacnost(db: Databaza, domacnost: number, teraz: number): Promise<void> {
  await db.batch([
    db.prepare('UPDATE domacnosti SET zrusena = ?2 WHERE cislo = ?1 AND zrusena IS NULL').bind(domacnost, teraz),
    db.prepare('DELETE FROM zaznamy WHERE domacnost = ?1').bind(domacnost),
  ]);
}

export type Zapis =
  | { readonly druh: 'ulozeny' | 'opakovany'; readonly zmena: number }
  | { readonly druh: 'stare_poradie'; readonly poradie: number }
  | { readonly druh: 'denny_limit' | 'plna' | 'zrusena' | 'skus_znova' };

export interface NovyZaznam {
  readonly meno: string;
  readonly poradie: number;
  readonly obal: Obal;
}

/**
 * Uloží záznam s novým číslom zmeny. Živý záznam prepíše len vyššie poradie; zmazaný alebo nový prijme hocijaké.
 * Druhý príkaz dávky posunie číslo zmeny a denné počítadlo len vtedy, keď prvý naozaj niečo zapísal.
 */
export async function ulozZaznam(db: Databaza, domacnost: number, z: NovyZaznam, teraz: number): Promise<Zapis> {
  const [zapis] = await db.batch<{ zmena: number }>([
    db
      .prepare(
        `INSERT INTO zaznamy (domacnost, meno, poradie, zmena, cas, velkost, obal)
         SELECT d.cislo, ?2, ?3, d.zmena + 1, ?4, ?5, ?6
         FROM domacnosti AS d
         WHERE d.cislo = ?1 AND d.zrusena IS NULL
           AND (d.den < ?7 OR d.zapisov < ?8)
           AND NOT EXISTS (SELECT 1 FROM zaznamy AS s WHERE s.domacnost = ?1 AND s.meno = ?2 AND s.velkost > 0 AND s.poradie >= ?3)
           AND (SELECT COUNT(*) < ?9 AND COALESCE(SUM(v.velkost), 0) + ?5 <= ?10 FROM zaznamy AS v WHERE v.domacnost = ?1 AND v.velkost > 0 AND v.meno <> ?2)
         ON CONFLICT (domacnost, meno) DO UPDATE SET
           poradie = excluded.poradie, zmena = excluded.zmena, cas = excluded.cas, velkost = excluded.velkost, obal = excluded.obal
         RETURNING zmena`,
      )
      .bind(domacnost, z.meno, z.poradie, teraz, z.obal.velkost, z.obal.text, den(teraz), NAJVIAC_ZAPISOV_DEN, NAJVIAC_ZAZNAMOV, NAJVIAC_BAJTOV),
    db
      .prepare(
        `UPDATE domacnosti SET zmena = zmena + 1, zapisov = CASE WHEN den >= ?2 THEN zapisov + 1 ELSE 1 END, den = MAX(den, ?2)
         WHERE cislo = ?1 AND EXISTS (SELECT 1 FROM zaznamy AS z WHERE z.domacnost = ?1 AND z.zmena = domacnosti.zmena + 1)`,
      )
      .bind(domacnost, den(teraz)),
  ]);
  const ulozeny = zapis?.results[0];
  return ulozeny ? { druh: 'ulozeny', zmena: ulozeny.zmena } : preco(db, domacnost, z, teraz);
}

/** Prečo sa záznam neuložil. Opakovaný zápis má prednosť pred stropmi: program po výpadku musí dostať úspech. */
async function preco(db: Databaza, domacnost: number, z: NovyZaznam, teraz: number): Promise<Zapis> {
  const stary = await db
    .prepare('SELECT poradie, zmena, obal = ?3 AS rovnaky FROM zaznamy WHERE domacnost = ?1 AND meno = ?2 AND velkost > 0')
    .bind(domacnost, z.meno, z.obal.text)
    .first<{ poradie: number; zmena: number; rovnaky: number }>();
  if (stary && stary.poradie === z.poradie && stary.rovnaky === 1) return { druh: 'opakovany', zmena: stary.zmena };
  if (stary && stary.poradie >= z.poradie) return { druh: 'stare_poradie', poradie: stary.poradie };
  const d = await db
    .prepare(
      `SELECT zrusena IS NULL AS plati, den >= ?2 AND zapisov >= ?3 AS limit_dna,
         (SELECT COUNT(*) >= ?4 OR COALESCE(SUM(v.velkost), 0) + ?5 > ?6 FROM zaznamy AS v WHERE v.domacnost = ?1 AND v.velkost > 0 AND v.meno <> ?7) AS plna
       FROM domacnosti WHERE cislo = ?1`,
    )
    .bind(domacnost, den(teraz), NAJVIAC_ZAPISOV_DEN, NAJVIAC_ZAZNAMOV, z.obal.velkost, NAJVIAC_BAJTOV, z.meno)
    .first<{ plati: number; limit_dna: number; plna: number }>();
  if (d?.plati !== 1) return { druh: 'zrusena' };
  if (d.limit_dna === 1) return { druh: 'denny_limit' };
  // Dôvod medzitým pominul (polnoc, súbežné zmazanie) – program má zápis jednoducho zopakovať.
  return { druh: d.plna === 1 ? 'plna' : 'skus_znova' };
}

/** Zmaže záznam a jeho meno si nechá ako zmazané. `false` = živý záznam s takým menom nie je. */
export async function zmazZaznam(db: Databaza, domacnost: number, meno: string, teraz: number): Promise<boolean> {
  const [zmazany] = await db.batch([
    db
      .prepare(
        `UPDATE zaznamy SET obal = '', velkost = 0, cas = ?3, zmena = (SELECT d.zmena + 1 FROM domacnosti AS d WHERE d.cislo = ?1)
         WHERE domacnost = ?1 AND meno = ?2 AND velkost > 0 RETURNING zmena`,
      )
      .bind(domacnost, meno, teraz),
    db
      .prepare('UPDATE domacnosti SET zmena = zmena + 1 WHERE cislo = ?1 AND EXISTS (SELECT 1 FROM zaznamy AS z WHERE z.domacnost = ?1 AND z.zmena = domacnosti.zmena + 1)')
      .bind(domacnost),
  ]);
  return (zmazany?.results.length ?? 0) > 0;
}

export interface Zaznam {
  readonly meno: string;
  readonly poradie: number;
  /** Číslo poslednej zmeny záznamu v domácnosti. */
  readonly cislo: number;
  readonly obal: string;
}

export interface Zmeny {
  /** Od tohto čísla sa má program pýtať nabudúce. */
  readonly cislo: number;
  readonly dalsie: boolean;
  /** Program má zabudnúť, čo vie, a začať od nuly. */
  readonly nacitaj_vsetko: boolean;
  readonly zaznamy: readonly Zaznam[];
  readonly zmazane: readonly { readonly meno: string; readonly cislo: number }[];
}

/**
 * Jedna strana zmien po čísle `od`, od najstaršej; `null` = domácnosť medzitým zrušili. Domácnosť a zoznam strany sa
 * čítajú v jednej dávke, aby medzi nimi nemohlo prebehnúť upratovanie. Podľa veľkostí sa vyberie, čo sa zmestí, a až
 * potom sa čítajú obaly: záznam, ktorý sa medzitým zmení, dostane vyššie číslo a príde na ďalšej strane.
 */
export async function zmenyOd(db: Databaza, znama: Domacnost, od: number, vsetko: boolean): Promise<Zmeny | null> {
  const prazdne = { zaznamy: [], zmazane: [] };
  if (od === znama.zmena) return { cislo: od, dalsie: false, nacitaj_vsetko: false, ...prazdne };

  // Kto začína od nuly, zmazané mená nepotrebuje. Na ďalších stranách áno: záznam sa mohol zmazať počas načítavania.
  const [domacnosti, zoznam] = await db.batch<unknown>([
    db.prepare(`${DOMACNOST} WHERE cislo = ?1`).bind(znama.cislo),
    db
      .prepare('SELECT meno, zmena, velkost FROM zaznamy WHERE domacnost = ?1 AND zmena > ?2 AND (?2 > 0 OR velkost > 0) ORDER BY zmena LIMIT ?3')
      .bind(znama.cislo, od, STRANA_RIADKOV),
  ]);
  const d = domacnosti?.results[0] as Domacnost | undefined;
  const riadky = (zoznam?.results ?? []) as { meno: string; zmena: number; velkost: number }[];
  if (!d || d.zrusena !== null) return null;
  // Zabudnuté mená prekážajú len tomu, kto dopĺňa staršie údaje. Kto práve načítava všetko, prechádza aj cez staré
  // čísla živých záznamov. Vyššie číslo, než server pozná, má program len po obnove databázy zo zálohy.
  if (od > d.zmena || (od > 0 && od < d.zabudnute && !vsetko)) return { cislo: 0, dalsie: true, nacitaj_vsetko: true, ...prazdne };
  let zivych = 0;
  let bajtov = 0;
  const strana = [...riadky];
  const koniec = riadky.findIndex((r) => {
    if (r.velkost === 0) return false;
    zivych += 1;
    bajtov += r.velkost;
    return zivych > STRANA_ZAZNAMOV || (zivych > 1 && bajtov > STRANA_BAJTOV);
  });
  if (koniec >= 0) strana.length = koniec;
  const posledna = strana.at(-1)?.zmena ?? od;
  const dalsie = koniec >= 0 || riadky.length === STRANA_RIADKOV;

  const zive = strana.some((r) => r.velkost > 0)
    ? await db
        .prepare('SELECT meno, poradie, zmena AS cislo, obal FROM zaznamy WHERE domacnost = ?1 AND zmena > ?2 AND zmena <= ?3 AND velkost > 0 ORDER BY zmena')
        .bind(d.cislo, od, posledna)
        .all<Zaznam>()
    : { results: [] };
  return {
    cislo: dalsie ? posledna : Math.max(d.zmena, posledna),
    dalsie,
    nacitaj_vsetko: false,
    zaznamy: zive.results,
    zmazane: strana.filter((r) => r.velkost === 0).map((r) => ({ meno: r.meno, cislo: r.zmena })),
  };
}

export interface StavDomacnosti {
  readonly cislo: number;
  readonly zalozena: number;
  readonly zaznamov: number;
  readonly bajtov: number;
  readonly posledny: number | null;
}

/** Prehľad platných domácností pre vlastníka – len počty, veľkosti a časy. */
export async function stavDomacnosti(db: Databaza): Promise<StavDomacnosti[]> {
  const { results } = await db
    .prepare(
      `SELECT d.cislo, d.zalozena, COUNT(z.id) AS zaznamov, COALESCE(SUM(z.velkost), 0) AS bajtov, MAX(z.cas) AS posledny
       FROM domacnosti AS d LEFT JOIN zaznamy AS z ON z.domacnost = d.cislo AND z.velkost > 0
       WHERE d.zrusena IS NULL GROUP BY d.cislo ORDER BY d.cislo`,
    )
    .all<StavDomacnosti>();
  return results;
}

/**
 * Denné upratovanie v jednej transakcii: 1. neobnovené záznamy sa zmenia na zmazané (každý s vlastným číslom zmeny, aby
 * sa to ostatné zariadenia dozvedeli), 2. domácnosti sa posunie číslo zmeny, 3. a 4. na staré zmazané mená sa zabudne.
 */
export async function uprac(db: Databaza, teraz: number): Promise<void> {
  const hranica = teraz - UCHOVANIE_DNI * DEN_MS;
  await db.batch([
    db
      .prepare(
        `UPDATE zaznamy SET obal = '', velkost = 0, cas = ?1, zmena = n.nova
         FROM (SELECT z.id, d.zmena + ROW_NUMBER() OVER (PARTITION BY z.domacnost ORDER BY z.zmena) AS nova
               FROM zaznamy AS z JOIN domacnosti AS d ON d.cislo = z.domacnost WHERE z.velkost > 0 AND z.cas < ?2) AS n
         WHERE zaznamy.id = n.id`,
      )
      .bind(teraz, hranica),
    db.prepare(
      `UPDATE domacnosti SET zmena = (SELECT MAX(z.zmena) FROM zaznamy AS z WHERE z.domacnost = domacnosti.cislo)
       WHERE zmena < (SELECT MAX(z.zmena) FROM zaznamy AS z WHERE z.domacnost = domacnosti.cislo)`,
    ),
    db
      .prepare(
        `UPDATE domacnosti SET zabudnute = MAX(zabudnute, (SELECT MAX(z.zmena) FROM zaznamy AS z WHERE z.domacnost = domacnosti.cislo AND z.velkost = 0 AND z.cas < ?1))
         WHERE EXISTS (SELECT 1 FROM zaznamy AS z WHERE z.domacnost = domacnosti.cislo AND z.velkost = 0 AND z.cas < ?1)`,
      )
      .bind(hranica),
    db.prepare('DELETE FROM zaznamy WHERE velkost = 0 AND cas < ?1').bind(hranica),
  ]);
}
