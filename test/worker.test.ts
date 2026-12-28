// Integračné testy skutočného Workera v lokálnom workerd cez Wrangler: produkčný wrangler.jsonc, skutočné D1 (lokálne)
// a migrácie. Nič sa nesťahuje zo siete a nič sa nenasadzuje. Overujú aj počty riadkov D1 z tabuľky v README.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestHarness } from 'wrangler';
import { HLAVICKY } from '../src/odpovede.ts';
import { NAJVIAC_KROKOV, NAJVIAC_TELO } from '../src/tvar.ts';
import { DEN, SLUZBA, json, noveMeno, novyKluc, obal } from './support/vymena.ts';
import type { Odpoved, Strana, Ziadost } from './support/vymena.ts';

process.env['CLOUDFLARE_CF_FETCH_ENABLED'] = 'false';
process.env['WRANGLER_SEND_METRICS'] = 'false';

const root = fileURLToPath(new URL('..', import.meta.url));
const kod = novyKluc();
const harness = createTestHarness({ root, workers: [{ configPath: './wrangler.jsonc', secrets: { ZAKLADACI_KOD: kod }, vars: { NAJVIAC_DOMACNOSTI: '10' } }] });

interface Meta {
  readonly rows_read: number;
  readonly rows_written: number;
}
interface D1 {
  prepare(sql: string): { bind(...h: unknown[]): { run(): Promise<{ meta: Meta; results: Record<string, unknown>[] }> } };
}
const databaza = async (): Promise<D1> => (await harness.getWorker<{ DB: D1 }>().getEnv()).DB;

async function ziadaj(cesta: string, z: Ziadost = {}): Promise<Odpoved> {
  const headers = { ...(z.kluc === undefined ? {} : { Authorization: `Bearer ${z.kluc}` }), ...z.hlavicky };
  const init = { method: z.metoda ?? 'GET', headers, ...(z.telo === undefined ? {} : { body: z.telo as string }) };
  const r = await harness.fetch(`${SLUZBA}${cesta}`, init);
  return { stav: r.status, hlavicky: r.headers as unknown as Headers, telo: await r.text() };
}
const zaloz = (kluc: string): Promise<Odpoved> => ziadaj('/domacnost', { metoda: 'POST', kluc, hlavicky: { 'Zakladaci-Secret': kod } });
async function domacnost(): Promise<string> {
  const kluc = novyKluc();
  const o = await zaloz(kluc);
  assert.equal(o.stav, 201, o.telo);
  return kluc;
}
const uloz = (kluc: string, meno: string, poradie: number, telo = obal()): Promise<Odpoved> =>
  ziadaj(`/zaznam/${meno}`, { metoda: 'PUT', kluc, telo, hlavicky: { Poradie: String(poradie) } });
const zmeny = async (kluc: string, od: number): Promise<Strana> => json<Strana>(await ziadaj(`/zmeny?od=${od}`, { kluc }));

before(async () => {
  await harness.listen();
  await harness.getWorker().applyD1Migrations('DB');
});
after(async () => {
  await harness.close();
});

describe('služba vo workerd so skutočným D1', () => {
  it('založí domácnosť, uloží, vydá, zmaže a zruší; veľké čísla a najväčší obal prejdú bez zmeny', async () => {
    const kluc = await domacnost();
    assert.equal((await zaloz(kluc)).stav, 409);
    const [a, b] = [noveMeno(), noveMeno()];
    const velky = obal(NAJVIAC_KROKOV);
    assert.deepEqual(json(await uloz(kluc, a, 1)), { cislo: 1 });
    assert.deepEqual(json(await uloz(kluc, a, Number.MAX_SAFE_INTEGER, velky)), { cislo: 2 });
    assert.deepEqual(json(await uloz(kluc, a, Number.MAX_SAFE_INTEGER, velky)), { cislo: 2 }, 'opakovanie');
    const stare = await uloz(kluc, a, Number.MAX_SAFE_INTEGER - 1);
    assert.deepEqual([stare.stav, json(stare)], [409, { chyba: 'stare_poradie', poradie: Number.MAX_SAFE_INTEGER }]);
    await uloz(kluc, b, 1);
    const o = await ziadaj('/zmeny?od=0', { kluc });
    for (const [meno, hodnota] of HLAVICKY) assert.equal(o.hlavicky.get(meno), hodnota, meno);
    const s = json<Strana>(o);
    assert.deepEqual([s.cislo, s.dalsie, s.zmazane], [3, false, []]);
    assert.deepEqual(s.zaznamy[0], { meno: a, poradie: Number.MAX_SAFE_INTEGER, cislo: 2, obal: velky });
    assert.equal((await ziadaj(`/zaznam/${b}`, { metoda: 'DELETE', kluc })).stav, 200);
    assert.deepEqual((await zmeny(kluc, 3)).zmazane, [{ meno: b, cislo: 4 }]);
    assert.equal((await ziadaj('/domacnost', { metoda: 'DELETE', kluc })).stav, 200);
    assert.equal((await ziadaj('/zmeny?od=0', { kluc })).stav, 410);
    assert.equal((await zaloz(kluc)).stav, 410);
  });

  it('súbežné zápisy dostanú rôzne čísla a po stranách príde presne všetko', async () => {
    const kluc = await domacnost();
    const mena = Array.from({ length: 70 }, noveMeno);
    const cisla = await Promise.all(mena.map(async (m) => json(await uloz(kluc, m, 1))['cislo'] as number));
    assert.deepEqual(cisla.sort((x, y) => x - y), Array.from({ length: 70 }, (_, i) => i + 1));
    const prva = await zmeny(kluc, 0);
    assert.deepEqual([prva.zaznamy.length, prva.dalsie], [50, true]);
    const druha = await zmeny(kluc, prva.cislo);
    assert.deepEqual([druha.zaznamy.length, druha.dalsie, druha.cislo], [20, false, 70]);
    assert.deepEqual([...prva.zaznamy, ...druha.zaznamy].map((z) => z.meno).sort(), mena.sort());
  });

  it('bez kľúča, s cudzím kľúčom a na neznámej adrese je tá istá 404; priveľké telo 413', async () => {
    const cudzi = novyKluc();
    const meno = noveMeno();
    const o = [
      await ziadaj('/'),
      await ziadaj('/zmeny?od=0'),
      await ziadaj('/zmeny?od=0', { kluc: cudzi }),
      await uloz(cudzi, meno, 1),
      await uloz(cudzi, 'zle-meno', 1),
      await ziadaj('/domacnost', { metoda: 'POST', kluc: cudzi }),
      await ziadaj('/_stav', { kluc: kod }),
    ];
    assert.deepEqual([...new Set(o.map((x) => `${x.stav} ${x.telo}`))], ['404 {"chyba":"nenajdene"}\n']);
    const kluc = await domacnost();
    assert.equal((await uloz(kluc, meno, 1, 'A'.repeat(NAJVIAC_TELO + 1))).stav, 413);
    assert.equal((await uloz(kluc, meno, 1, 'x')).stav, 400);
    assert.equal((await uloz(kluc, 'zle-meno', 1)).stav, 400);
  });

  it('jeden zápis zapíše najviac 6 riadkov D1 – s tým ráta tabuľka spotreby v README', async () => {
    const kluc = await domacnost();
    const meno = noveMeno();
    const db = await databaza();
    await uloz(kluc, meno, 1);
    const riadok = await db.prepare('SELECT domacnost, zmena FROM zaznamy WHERE meno = ?1').bind(meno).run();
    const zmena = Number(riadok.results[0]?.['zmena']);
    const prepis = await db.prepare('UPDATE zaznamy SET poradie = 2, zmena = ?2, cas = 5, velkost = 9000, obal = ?3 WHERE meno = ?1').bind(meno, zmena + 1, 'y').run();
    const pocitadlo = await db.prepare('UPDATE domacnosti SET zmena = zmena + 1, zapisov = zapisov + 1 WHERE cislo = ?1').bind(riadok.results[0]?.['domacnost']).run();
    const spolu = prepis.meta.rows_written + pocitadlo.meta.rows_written;
    assert.ok(spolu <= 6, String(spolu));
  });

  it('kontrola stropov pri 400 záznamoch prečíta riadky len raz', async () => {
    const db = await databaza();
    await domacnost();
    const cislo = Number((await db.prepare('SELECT MAX(cislo) AS n FROM domacnosti WHERE ?1 = ?1').bind(1).run()).results[0]?.['n']);
    await db.prepare("WITH RECURSIVE r (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM r WHERE i < 399) INSERT INTO zaznamy (domacnost, meno, poradie, zmena, cas, velkost, obal) SELECT ?1, printf('%022d', i), 1, i, 0, 10, 'x' FROM r").bind(cislo).run();
    await db.prepare('UPDATE domacnosti SET zmena = 399 WHERE cislo = ?1').bind(cislo).run();
    const sql = (await readFile(new URL('../src/databaza.ts', import.meta.url), 'utf8')).match(/`(INSERT INTO zaznamy[\s\S]*?RETURNING zmena)`/)?.[1] ?? '';
    const { meta } = await db.prepare(sql).bind(cislo, noveMeno(), 1, 1, 4127, 'y', 1, 1000, 400, 26_214_400).run();
    assert.ok(meta.rows_read > 300 && meta.rows_read <= 420, String(meta.rows_read));
    await db.prepare('DELETE FROM zaznamy WHERE domacnost = ?1').bind(cislo).run();
  });

  it('denný plánovač zmaže neobnovené a zabudne na staré zmazané', async () => {
    const kluc = await domacnost();
    const [stary, novy] = [noveMeno(), noveMeno()];
    for (const m of [stary, novy]) await uloz(kluc, m, 1);
    const db = await databaza();
    await db.prepare('UPDATE zaznamy SET cas = ?2 WHERE meno = ?1').bind(stary, Date.now() - 91 * DEN).run();
    const beh = (cas: number) => harness.getWorker().scheduled({ cron: '37 3 * * *', scheduledTime: new Date(cas) });
    assert.equal((await beh(Date.now())).outcome, 'ok');
    assert.deepEqual((await zmeny(kluc, 2)).zmazane.map((z) => z.meno), [stary]);
    await db.prepare('UPDATE zaznamy SET cas = ?2 WHERE meno = ?1').bind(stary, Date.now() - 91 * DEN).run();
    assert.equal((await beh(Date.now())).outcome, 'ok');
    assert.equal((await zmeny(kluc, 2)).nacitaj_vsetko, true);
    assert.deepEqual((await zmeny(kluc, 0)).zaznamy.map((z) => z.meno), [novy]);
  });

  it('do záznamu Workera ide len kód udalosti', () => {
    const zaznam = harness.getLogs().map((z) => z.message.trim());
    assert.ok(zaznam.includes('zaznam_ulozeny'), zaznam.slice(0, 5).join());
    for (const riadok of zaznam) assert.match(riadok, /^[a-z_]{1,30}$/);
  });

  it('bez zakladacieho kódu vráti 503', async () => {
    // Prázdna hodnota je pre službu to isté ako chýbajúca. Keby sa tu vynechala, Wrangler by si kód vzal zo súboru
    // .dev.vars, ktorý má v priečinku ten, kto si službu spúšťa miestne.
    await harness.update({ root, workers: [{ configPath: './wrangler.jsonc', secrets: { ZAKLADACI_KOD: '' } }] });
    assert.equal((await ziadaj('/zmeny?od=0', { kluc: novyKluc() })).stav, 503);
    assert.equal((await ziadaj('/_stav', { hlavicky: { 'Zakladaci-Secret': kod } })).stav, 503);
  });
});
