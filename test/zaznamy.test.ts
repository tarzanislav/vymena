import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Databaza } from '../src/databaza.ts';
import { NAJVIAC_BAJTOV, NAJVIAC_ZAPISOV_DEN, NAJVIAC_ZAZNAMOV, STRANA_BAJTOV, STRANA_RIADKOV, STRANA_ZAZNAMOV, domacnostPodlaKluca, ulozZaznam, zmenyOd } from '../src/databaza.ts';
import { upratuj } from '../src/obsluha.ts';
import { NAJVIAC_KROKOV, rozoberObal, velkostObalu } from '../src/tvar.ts';
import { Citatel, DEN, Vymena, json, noveMeno, obal, odtlacokKluca } from './support/vymena.ts';
import type { Strana } from './support/vymena.ts';

const cislo = (o: { telo: string }): number => (JSON.parse(o.telo) as { cislo: number }).cislo;

describe('zápis záznamu', () => {
  it('prijme len vyššie poradie; opakovanie toho istého zápisu je úspech s pôvodným číslom', async () => {
    const v = new Vymena();
    const kluc = await v.domacnost();
    const meno = noveMeno();
    const [prvy, druhy] = [obal(), obal()];
    assert.equal(cislo(await v.uloz(kluc, meno, 5, prvy)), 1);
    assert.equal(cislo(await v.uloz(kluc, meno, 5, prvy)), 1, 'opakovanie');
    for (const poradie of [5, 4, 1]) {
      const o = await v.uloz(kluc, meno, poradie, druhy);
      assert.deepEqual([o.stav, json(o)], [409, { chyba: 'stare_poradie', poradie: 5 }]);
    }
    assert.equal(cislo(await v.uloz(kluc, meno, Number.MAX_SAFE_INTEGER, druhy)), 2);
    assert.equal((await v.uloz(kluc, meno, 5, prvy)).stav, 409, 'staré opakovanie po novšom zápise');
    assert.deepEqual((await v.zmeny(kluc, 0)).zaznamy, [{ meno, poradie: Number.MAX_SAFE_INTEGER, cislo: 2, obal: druhy }]);
    assert.equal(v.db.pocet('zaznamy'), 1);
  });

  it('z dvoch súbežných zápisov s rovnakým poradím prejde presne jeden', async () => {
    const v = new Vymena();
    const kluc = await v.domacnost();
    const meno = noveMeno();
    const stavy = await Promise.all(Array.from({ length: 10 }, async () => (await v.uloz(kluc, meno, 1)).stav));
    assert.deepEqual(stavy.sort(), [200, ...Array<number>(9).fill(409)]);
  });

  it('súbežné zápisy dostanú rôzne čísla bez medzery', async () => {
    const v = new Vymena();
    const kluc = await v.domacnost();
    const cisla = await Promise.all(Array.from({ length: 60 }, async () => cislo(await v.uloz(kluc, noveMeno(), 1))));
    assert.deepEqual(cisla.sort((a, b) => a - b), Array.from({ length: 60 }, (_, i) => i + 1));
  });

  it('zlé poradie, meno, tvar a veľkosť odmietne a nič neuloží', async () => {
    const v = new Vymena();
    const kluc = await v.domacnost();
    const meno = noveMeno();
    for (const poradie of ['0', '-1', 'x', '']) assert.equal((await v.uloz(kluc, meno, poradie)).stav, 400, poradie);
    assert.equal((await v.ziadaj(`/zaznam/${meno}`, { metoda: 'PUT', kluc, telo: obal() })).stav, 400, 'bez poradia');
    assert.equal((await v.uloz(kluc, meno, 1, 'x')).stav, 400);
    assert.equal((await v.ziadaj(`/zaznam/${meno}`, { metoda: 'PUT', kluc, hlavicky: { Poradie: '1' } })).stav, 400, 'bez tela');
    assert.deepEqual([(await v.uloz(kluc, meno, 1, obal(NAJVIAC_KROKOV + 1))).stav, (await v.uloz(kluc, meno, 1, obal(NAJVIAC_KROKOV))).stav], [413, 200]);
    for (const zle of ['x', `${meno}A`, '']) assert.deepEqual([(await v.uloz(kluc, zle, 1)).stav, (await v.zmaz(kluc, zle)).stav], [400, 400], zle);
    assert.equal((await v.uloz(kluc, `${meno}/a`, 1)).stav, 404);
    assert.equal(v.db.pocet('zaznamy'), 1);
  });

  it('drží denný strop zápisov; zmazanie, opakovanie a nový deň prejdú', async () => {
    const v = new Vymena();
    const kluc = await v.domacnost();
    const meno = noveMeno();
    const posledny = obal();
    await v.uloz(kluc, meno, 1);
    v.db.sqlite.exec(`UPDATE domacnosti SET zapisov = ${NAJVIAC_ZAPISOV_DEN - 1}`);
    assert.equal((await v.uloz(kluc, meno, 2, posledny)).stav, 200);
    const o = await v.uloz(kluc, meno, 3);
    assert.deepEqual([o.stav, json(o), o.hlavicky.get('Retry-After')], [429, { chyba: 'denny_limit' }, String(12 * 3600)]);
    assert.equal((await v.uloz(kluc, meno, 2, posledny)).stav, 200, 'opakovanie');
    assert.equal((await v.zmaz(kluc, meno)).stav, 200);
    v.cas += DEN / 2;
    assert.equal((await v.uloz(kluc, meno, 3)).stav, 200);
    assert.equal(v.db.sqlite.prepare('SELECT zapisov FROM domacnosti').get()?.['zapisov'], 1);
  });

  it('hodiny skáčuce okolo polnoci denný strop nevynulujú', async () => {
    const v = new Vymena();
    const kluc = await v.domacnost();
    v.db.sqlite.exec(`UPDATE domacnosti SET den = ${Math.floor(v.cas / DEN)}, zapisov = ${NAJVIAC_ZAPISOV_DEN - 2}`);
    const polnoc = v.cas + DEN / 2;
    const stavy: number[] = [];
    for (const posun of [-1, 0, -1, 0, -1]) {
      v.cas = polnoc + posun;
      stavy.push((await v.uloz(kluc, noveMeno(), 1)).stav);
      if (posun === 0) v.db.sqlite.exec(`UPDATE domacnosti SET zapisov = ${NAJVIAC_ZAPISOV_DEN}`);
    }
    assert.deepEqual(stavy, [200, 200, 429, 429, 429]);
    v.db.sqlite.exec('UPDATE domacnosti SET zapisov = 5');
    for (const posun of [-1, 0]) {
      v.cas = polnoc + posun;
      await v.uloz(kluc, noveMeno(), 1);
    }
    assert.equal(v.db.sqlite.prepare('SELECT zapisov FROM domacnosti').get()?.['zapisov'], 7);
  });

  it('keď dôvod odmietnutia medzitým pominul, program má zápis zopakovať', async () => {
    const v = new Vymena();
    const kluc = await v.domacnost();
    const o = rozoberObal(new TextEncoder().encode(obal()));
    assert.ok(o);
    // Dávka, ktorá nič nezapísala, hoci stropy ani poradie zápisu nebránia.
    const db: Databaza = { prepare: (sql) => v.db.prepare(sql), batch: () => Promise.resolve([{ results: [] }, { results: [] }]) };
    assert.deepEqual(await ulozZaznam(db, 1, { meno: noveMeno(), poradie: 1, obal: o }, v.cas), { druh: 'skus_znova' });
    const meno = noveMeno();
    await v.uloz(kluc, meno, 9);
    await v.zmaz(kluc, meno);
    assert.deepEqual(await ulozZaznam(db, 1, { meno, poradie: 1, obal: o }, v.cas), { druh: 'skus_znova' }, 'zmazaný záznam nie je staré poradie');
    v.db.batch = db.batch;
    const odpoved = await v.uloz(kluc, meno, 1);
    assert.deepEqual([odpoved.stav, odpoved.hlavicky.get('Retry-After')], [503, '1']);
  });

  it('drží strop počtu záznamov; prepísať a po zmazaní pridať sa dá', async () => {
    const v = new Vymena();
    const kluc = await v.domacnost();
    v.db.sqlite.exec(`WITH RECURSIVE r (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM r WHERE i < ${NAJVIAC_ZAZNAMOV - 1})
      INSERT INTO zaznamy (domacnost, meno, poradie, zmena, cas, velkost, obal) SELECT 1, printf('%022d', i), 1, i, ${v.cas}, 10, 'x' FROM r;
      UPDATE domacnosti SET zmena = ${NAJVIAC_ZAZNAMOV - 1};`);
    const meno = noveMeno();
    assert.equal((await v.uloz(kluc, meno, 1)).stav, 200);
    const o = await v.uloz(kluc, noveMeno(), 1);
    assert.deepEqual([o.stav, json(o)], [507, { chyba: 'plna_domacnost' }]);
    // Opakovanie do plnej domácnosti je drahé, preto ho brzda zastaví už po troch pokusoch.
    assert.deepEqual([(await v.uloz(kluc, noveMeno(), 1)).stav, (await v.uloz(kluc, noveMeno(), 1)).stav, (await v.uloz(kluc, noveMeno(), 1)).stav], [507, 507, 429]);
    v.cas += 60_000;
    assert.equal((await v.uloz(kluc, meno, 2)).stav, 200);
    await v.zmaz(kluc, meno);
    assert.equal((await v.uloz(kluc, noveMeno(), 1)).stav, 200);
  });

  it('drží strop veľkosti; menší obal toho istého záznamu sa zmestí', async () => {
    const v = new Vymena();
    const kluc = await v.domacnost();
    const meno = noveMeno();
    await v.uloz(kluc, meno, 1, obal(2));
    const volne = velkostObalu(3);
    v.db.sqlite.exec(`INSERT INTO zaznamy (domacnost, meno, poradie, zmena, cas, velkost, obal) VALUES (1, '${noveMeno()}', 1, 2, 0, ${NAJVIAC_BAJTOV - volne}, 'x'); UPDATE domacnosti SET zmena = 2;`);
    assert.equal((await v.uloz(kluc, meno, 2, obal(4))).stav, 507);
    assert.equal((await v.uloz(kluc, noveMeno(), 1, obal(1))).stav, 507);
    assert.equal((await v.uloz(kluc, meno, 2, obal(3))).stav, 200, 'presne po strop');
    assert.equal((await v.uloz(kluc, meno, 3, obal(1))).stav, 200);
  });
});

describe('zmeny a zmazanie', () => {
  it('prázdna otázka stojí jediný dopyt do databázy', async () => {
    const v = new Vymena();
    const kluc = await v.domacnost();
    await v.uloz(kluc, noveMeno(), 1);
    const pred = v.db.prikazov;
    assert.deepEqual(await v.zmeny(kluc, 1), { cislo: 1, dalsie: false, nacitaj_vsetko: false, zaznamy: [], zmazane: [] });
    assert.equal(v.db.prikazov - pred, 1);
  });

  it('zmazané meno sa dozvie ten, kto záznam mohol mať; nový program nie', async () => {
    const v = new Vymena();
    const kluc = await v.domacnost();
    const [a, b] = [noveMeno(), noveMeno()];
    await v.uloz(kluc, a, 1);
    await v.uloz(kluc, b, 1);
    assert.equal((await v.zmaz(kluc, a)).stav, 200);
    assert.equal((await v.zmaz(kluc, a)).stav, 200, 'opakovanie');
    assert.equal((await v.zmaz(kluc, noveMeno())).stav, 200, 'neznáme meno');
    const s = await v.zmeny(kluc, 2);
    assert.deepEqual([s.cislo, s.zaznamy, s.zmazane], [3, [], [{ meno: a, cislo: 3 }]]);
    const novy = await v.zmeny(kluc, 0);
    assert.deepEqual([novy.cislo, novy.zaznamy.map((z) => z.meno), novy.zmazane], [3, [b], []]);
    assert.equal((await v.uloz(kluc, a, 1)).stav, 200, 'zmazané meno prijme hocijaké poradie');
  });

  it('zlé „od“ a „vsetko“ sú 400', async () => {
    const v = new Vymena();
    const kluc = await v.domacnost();
    for (const q of ['', '?od=', '?od=-1', '?od=all', '?od=1.5', '?od=0&vsetko=ano']) assert.equal((await v.ziadaj(`/zmeny${q}`, { kluc })).stav, 400, q);
  });

  it('strany dodržia počet aj veľkosť a spolu dajú presne všetko', async () => {
    const v = new Vymena();
    const kluc = await v.domacnost();
    const ocakavane = new Map<string, string>();
    for (let i = 0; i < 130; i++) {
      const [meno, telo] = [noveMeno(), obal(i % 10 === 0 ? NAJVIAC_KROKOV : 1)];
      ocakavane.set(meno, telo);
      await v.uloz(kluc, meno, 1, telo);
    }
    let od = 0;
    const prislo = new Map<string, string>();
    for (;;) {
      const s = await v.zmeny(kluc, od, true);
      assert.ok(s.zaznamy.length > 0 && s.zaznamy.length <= STRANA_ZAZNAMOV);
      const bajtov = s.zaznamy.reduce((n, z) => n + Math.floor((z.obal.length * 3) / 4), 0);
      assert.ok(bajtov <= STRANA_BAJTOV, String(bajtov));
      for (const z of s.zaznamy) prislo.set(z.meno, z.obal);
      od = s.cislo;
      if (!s.dalsie) break;
    }
    assert.deepEqual(prislo, ocakavane);
  });

  it('kto načítava všetko, prejde aj cez čísla staršie než zabudnuté mená', async () => {
    const v = new Vymena();
    const kluc = await v.domacnost();
    const zive: string[] = [];
    for (let i = 0; i < STRANA_ZAZNAMOV + 5; i++) zive.push((zive[i] = noveMeno()));
    const mena = zive.slice(0, STRANA_ZAZNAMOV + 5);
    for (const m of mena) await v.uloz(kluc, m, 1);
    const zmazane = noveMeno();
    await v.uloz(kluc, zmazane, 1);
    await v.zmaz(kluc, zmazane);
    v.cas += 91 * DEN;
    v.db.sqlite.exec(`UPDATE zaznamy SET cas = ${v.cas} WHERE velkost > 0`);
    await upratuj(v.db, v.cas);
    const c = new Citatel(v, kluc);
    await c.zosulad();
    assert.deepEqual([...c.zname.keys()].sort(), [...mena].sort());
    assert.equal(c.stran, 2);
    const stary = await v.zmeny(kluc, 10);
    assert.deepEqual([stary.nacitaj_vsetko, stary.dalsie, stary.cislo], [true, true, 0]);
  });

  it('po obnove databázy zo zálohy program s vyšším číslom načíta všetko', async () => {
    const v = new Vymena();
    const kluc = await v.domacnost();
    await v.uloz(kluc, noveMeno(), 1);
    assert.equal((await v.zmeny(kluc, 7)).nacitaj_vsetko, true);
    assert.equal((await v.zmeny(kluc, 7, true)).nacitaj_vsetko, true);
  });

  it('veľa zmazaných mien príde po stranách', async () => {
    const v = new Vymena();
    const kluc = await v.domacnost();
    const pocet = STRANA_RIADKOV * 2 + 10;
    v.db.sqlite.exec(`WITH RECURSIVE r (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM r WHERE i < ${pocet})
      INSERT INTO zaznamy (domacnost, meno, poradie, zmena, cas, velkost, obal) SELECT 1, printf('%022d', i), 1, i + 1, ${v.cas}, 0, '' FROM r;
      UPDATE domacnosti SET zmena = ${pocet + 1};`);
    const s = [await v.zmeny(kluc, 1), await v.zmeny(kluc, 1 + STRANA_RIADKOV), await v.zmeny(kluc, 1 + STRANA_RIADKOV * 2)];
    assert.deepEqual(s.map((x) => [x.zmazane.length, x.dalsie]), [[STRANA_RIADKOV, true], [STRANA_RIADKOV, true], [10, false]]);
  });
});

describe('prerušenie a súbeh pri čítaní', () => {
  // Zariadenie má záznam, ktorý sa zmazal a server naň už zabudol; ostatných je viac než na jednu stranu.
  async function dlhoVypnute(): Promise<{ v: Vymena; kluc: string; c: Citatel; mena: string[] }> {
    const v = new Vymena();
    const kluc = await v.domacnost();
    const mena = Array.from({ length: STRANA_ZAZNAMOV + 10 }, noveMeno);
    const zmazane = noveMeno();
    for (const m of [zmazane, ...mena]) await v.uloz(kluc, m, 1);
    const c = new Citatel(v, kluc);
    await c.zosulad();
    await v.zmaz(kluc, zmazane);
    v.cas += 91 * DEN;
    v.db.sqlite.exec(`UPDATE zaznamy SET cas = ${v.cas} WHERE velkost > 0`);
    await upratuj(v.db, v.cas);
    for (const m of mena) await v.uloz(kluc, m, 2);
    return { v, kluc, c, mena: mena.sort() };
  }

  for (const [ako, restart] of [['výpadku', false], ['reštarte programu', true]] as const) {
    it(`po ${ako} uprostred načítania všetkého neostane zmazaný záznam ako živý`, async () => {
      const { v, c, mena } = await dlhoVypnute();
      const zmeny = v.zmeny.bind(v);
      let volani = 0;
      v.zmeny = (...a) => (++volani === 3 ? Promise.reject(new Error('503')) : zmeny(...a));
      await assert.rejects(c.zosulad());
      assert.equal(volani, 3, 'oznam, prvá strana, výpadok');
      if (restart) c.restart();
      await c.zosulad();
      assert.deepEqual([...c.zname.keys()].sort(), mena);
      await c.zosulad();
      assert.deepEqual([...c.zname.keys()].sort(), mena);
    });
  }

  it('záznam zmazaný počas načítania všetkého v programe neostane', async () => {
    const v = new Vymena();
    const kluc = await v.domacnost();
    const mena = Array.from({ length: STRANA_ZAZNAMOV + 10 }, noveMeno);
    for (const m of mena) await v.uloz(kluc, m, 1);
    const c = new Citatel(v, kluc);
    await c.zosulad();
    const zmeny = v.zmeny.bind(v);
    const strany: Strana[] = [];
    v.zmeny = async (...a) => {
      const s = await zmeny(...a);
      if (strany.push(s) === 1) await v.zmaz(kluc, mena[0] ?? '');
      return s;
    };
    c.nacitajVsetko();
    await c.zosulad();
    assert.equal(strany[0]?.zaznamy[0]?.meno, mena[0], 'najprv prišiel');
    assert.deepEqual(strany[1]?.zmazane.map((z) => z.meno), [mena[0]], 'potom sa zmazal');
    assert.deepEqual([...c.zname.keys()].sort(), mena.slice(1).sort());
  });

  it('denné načítanie všetkého nájde, čo čísla po obnove zo zálohy neprezradia', async () => {
    const v = new Vymena();
    const kluc = await v.domacnost();
    const [stary, zmazany, cudzi] = [noveMeno(), noveMeno(), noveMeno()];
    await v.uloz(kluc, stary, 1);
    await v.uloz(kluc, zmazany, 1);
    const c = new Citatel(v, kluc);
    await c.zosulad();
    // Záloha je staršia než druhý záznam a skôr než sa program spýta, iné zariadenie zapíše dva nové.
    v.db.sqlite.exec(`DELETE FROM zaznamy WHERE meno = '${zmazany}'; UPDATE domacnosti SET zmena = 1;`);
    await v.uloz(kluc, cudzi, 1);
    const novy = noveMeno();
    await v.uloz(kluc, novy, 1);
    await c.zosulad();
    assert.deepEqual([...c.zname.keys()].sort(), [stary, zmazany, novy].sort(), 'samotné zmeny rozdiel neukážu');
    c.nacitajVsetko();
    await c.zosulad();
    assert.deepEqual([...c.zname.keys()].sort(), [stary, cudzi, novy].sort());
  });

  it('upratovanie alebo zrušenie medzi overením kľúča a čítaním strany sa nestratí', async () => {
    const v = new Vymena();
    const kluc = await v.domacnost();
    const [zmazane, zive] = [noveMeno(), noveMeno()];
    await v.uloz(kluc, zmazane, 1);
    await v.uloz(kluc, zive, 1);
    await v.zmaz(kluc, zmazane);
    v.cas += 91 * DEN;
    await v.uloz(kluc, zive, 2);
    const pred = await domacnostPodlaKluca(v.db, odtlacokKluca(kluc));
    assert.ok(pred);
    await upratuj(v.db, v.cas);
    assert.equal((await zmenyOd(v.db, pred, 2, false))?.nacitaj_vsetko, true);
    await v.ziadaj('/domacnost', { metoda: 'DELETE', kluc });
    assert.equal(await zmenyOd(v.db, pred, 2, false), null);
    v.db.sqlite.exec('UPDATE domacnosti SET zrusena = NULL');
    const batch = v.db.batch.bind(v.db);
    v.db.batch = async <T>(p: Parameters<typeof batch>[0]) => {
      v.db.sqlite.exec(`UPDATE domacnosti SET zrusena = ${v.cas}`);
      return batch<T>(p);
    };
    assert.equal((await v.ziadaj('/zmeny?od=1', { kluc })).stav, 410);
  });

  it('na zmazané meno sa zabudne až 90 dní po zmazaní, nie po zápise', async () => {
    const v = new Vymena();
    const kluc = await v.domacnost();
    const meno = noveMeno();
    await v.uloz(kluc, meno, 1);
    v.cas += 80 * DEN;
    await v.zmaz(kluc, meno);
    v.cas += 80 * DEN;
    await upratuj(v.db, v.cas);
    assert.deepEqual((await v.zmeny(kluc, 1)).zmazane.map((z) => z.meno), [meno]);
  });
});

describe('upratovanie', () => {
  it('neobnovený záznam po 90 dňoch zmaže a oznámi, po ďalších 90 naň zabudne', async () => {
    const v = new Vymena();
    const [a, b] = [await v.domacnost(), await v.domacnost()];
    const [stary, druhy, obnoveny] = [noveMeno(), noveMeno(), noveMeno()];
    for (const m of [stary, druhy, obnoveny]) await v.uloz(a, m, 1);
    await v.uloz(b, stary, 1);
    const c = new Citatel(v, a);
    await c.zosulad();
    v.cas += 60 * DEN;
    await v.uloz(a, obnoveny, 2);
    v.cas += 30 * DEN;
    await upratuj(v.db, v.cas);
    assert.equal(v.db.pocet('zaznamy'), 4, 'presne 90 dní ešte platí');
    v.cas += 1;
    await upratuj(v.db, v.cas);
    const s = await v.zmeny(a, 4);
    assert.deepEqual([s.cislo, s.zmazane], [6, [{ meno: stary, cislo: 5 }, { meno: druhy, cislo: 6 }]]);
    assert.equal((await v.zmeny(b, 1)).zmazane.length, 1);
    await c.zosulad();
    assert.deepEqual([...c.zname.keys()], [obnoveny]);
    assert.equal((await v.uloz(a, stary, 2)).stav, 200, 'zariadenie sa vrátilo');
    await v.uloz(a, obnoveny, 3);
    v.cas += 80 * DEN;
    await v.uloz(a, obnoveny, 4);
    await v.uloz(a, stary, 3);
    v.cas += 10 * DEN + 1;
    await upratuj(v.db, v.cas);
    assert.equal(v.db.sqlite.prepare('SELECT COUNT(*) AS n FROM zaznamy WHERE velkost = 0').get()?.['n'], 0);
    assert.equal((await v.zmeny(a, 5)).nacitaj_vsetko, true);
    assert.equal((await v.zmeny(a, 6)).nacitaj_vsetko, false);
  });

  it('prázdna domácnosť po upratovaní pokračuje v číslovaní', async () => {
    const v = new Vymena();
    const kluc = await v.domacnost();
    await v.uloz(kluc, noveMeno(), 1);
    for (let i = 0; i < 2; i++) await upratuj(v.db, (v.cas += 91 * DEN));
    assert.equal(v.db.pocet('zaznamy'), 0);
    assert.deepEqual(await v.zmeny(kluc, 2), { cislo: 2, dalsie: false, nacitaj_vsetko: false, zaznamy: [], zmazane: [] });
    assert.equal(cislo(await v.uloz(kluc, noveMeno(), 1)), 3);
  });

  it('porucha databázy skončí výnimkou s kódom', async () => {
    const v = new Vymena();
    v.db.porucha = new Error('tajny text');
    await assert.rejects(upratuj(v.db, v.cas), { message: 'upratovanie_zlyhalo' });
  });
});

describe('dlhodobý súlad', () => {
  // Tri domácnosti, náhodné zápisy, mazanie, upratovanie a programy, ktoré sú hocijako dlho vypnuté.
  it('každý program po zosúladení vidí presne to, čo je na serveri', async () => {
    let semeno = 20261228;
    const nahoda = (n: number): number => {
      semeno = (Math.imul(semeno, 1_103_515_245) + 12_345) >>> 0;
      return Math.floor((semeno / 2 ** 32) * n);
    };
    const v = new Vymena();
    const telo = [obal(1), obal(1), obal(2)];
    const domacnosti = await Promise.all(
      Array.from({ length: 3 }, async () => {
        const kluc = await v.domacnost();
        return { kluc, mena: Array.from({ length: 70 }, noveMeno), zive: new Map<string, { obal: string; cas: number }>(), citatelia: Array.from({ length: 4 }, () => new Citatel(v, kluc)) };
      }),
    );
    let poradie = 0;
    let uplnych = 0;
    for (let krok = 0; krok < 4000; krok++) {
      const d = domacnosti[nahoda(3)];
      if (!d) continue;
      const co = nahoda(100);
      const meno = d.mena[nahoda(70)] ?? '';
      if (co < 55) {
        const t = telo[nahoda(3)] ?? '';
        const o = await v.uloz(d.kluc, meno, ++poradie, t);
        assert.equal(o.stav, 200, o.telo);
        d.zive.set(meno, { obal: t, cas: v.cas });
      } else if (co < 70) {
        await v.zmaz(d.kluc, meno);
        d.zive.delete(meno);
      } else if (co < 90) {
        const c = d.citatelia[nahoda(4)];
        assert.ok(c);
        const pred = c.cislo;
        await c.zosulad();
        if (pred > 0 && c.stran > 1) uplnych += 1;
        assert.deepEqual(new Map([...c.zname].sort()), new Map([...d.zive].map(([m, z]) => [m, z.obal] as const).sort()), `krok ${krok}`);
      } else {
        v.cas += nahoda(3) === 0 ? nahoda(40) * DEN : nahoda(3_600_000);
        await upratuj(v.db, v.cas);
        for (const x of domacnosti) for (const [m, z] of x.zive) if (z.cas < v.cas - 90 * DEN) x.zive.delete(m);
      }
    }
    assert.ok(uplnych > 0);
  });
});
