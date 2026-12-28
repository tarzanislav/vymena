// Pokusy obísť pravidlá: cudzie kľúče, metódy, nešifrované spojenie, nekonečné telo, poruchy a úniky do záznamu.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as d1 from '../src/databaza.ts';
import { HLAVICKY } from '../src/odpovede.ts';
import { NAJVIAC_ZA_MINUTU } from '../src/tempo.ts';
import { NAJVIAC_TELO } from '../src/tvar.ts';
import { Vymena, json, noveMeno, novyKluc, obal, zaznamy } from './support/vymena.ts';
import type { Odpoved } from './support/vymena.ts';

const NENAJDENE = '{"chyba":"nenajdene"}\n';

describe('útoky', () => {
  it('dohodnuté čísla a hlavičky sa nemenia omylom', () => {
    assert.deepEqual(
      [d1.NAJVIAC_ZAZNAMOV, d1.NAJVIAC_BAJTOV, d1.NAJVIAC_ZAPISOV_DEN, d1.UCHOVANIE_DNI, d1.STRANA_ZAZNAMOV, d1.STRANA_BAJTOV, d1.STRANA_RIADKOV, NAJVIAC_ZA_MINUTU, NAJVIAC_TELO],
      [400, 26_214_400, 1000, 90, 50, 524_288, 200, 300, 131_072],
    );
    assert.deepEqual(HLAVICKY, [
      ['Cache-Control', 'no-store'],
      ['Content-Security-Policy', "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox"],
      ['Cross-Origin-Resource-Policy', 'same-origin'],
      ['Referrer-Policy', 'no-referrer'],
      ['Strict-Transport-Security', 'max-age=63072000'],
      ['X-Content-Type-Options', 'nosniff'],
      ['X-Frame-Options', 'DENY'],
    ]);
  });

  it('bez platného kľúča je každá odpoveď rovnaká a databázu nezmení', async () => {
    const v = new Vymena();
    const kluc = await v.domacnost();
    const meno = noveMeno();
    await v.uloz(kluc, meno, 1);
    const pred = await v.zmeny(kluc, 0);
    const o: Odpoved[] = [];
    for (const k of [undefined, novyKluc(), v.kod, kluc.slice(1), `${kluc}A`]) {
      for (const m of [meno, noveMeno(), 'zle']) {
        o.push(await v.ziadaj(`/zaznam/${m}`, { metoda: 'PUT', kluc: k, telo: obal(), hlavicky: { Poradie: '9' } }), await v.ziadaj(`/zaznam/${m}`, { metoda: 'DELETE', kluc: k }));
      }
      o.push(await v.ziadaj('/zmeny?od=0', { kluc: k }), await v.ziadaj('/zmeny', { kluc: k }), await v.ziadaj('/domacnost', { metoda: 'DELETE', kluc: k }), await v.ziadaj('/domacnost', { metoda: 'POST', kluc: k }), await v.ziadaj('/_stav', { kluc: k }));
    }
    for (const cesta of ['/', '/zaznam', '/zmeny/', '/domacnost/', '/ZMENY', '//zmeny', `/zaznam/${meno}/`, '/robots.txt']) o.push(await v.ziadaj(cesta, { kluc }));
    assert.deepEqual([...new Set(o.map((x) => `${x.stav} ${x.telo}`))], [`404 ${NENAJDENE}`]);
    assert.deepEqual(await v.zmeny(kluc, 0), pred);
  });

  it('domácnosti sa navzájom nevidia ani pri rovnakom mene záznamu', async () => {
    const v = new Vymena();
    const [a, b] = [await v.domacnost(), await v.domacnost()];
    const meno = noveMeno();
    const [oa, ob] = [obal(), obal()];
    await v.uloz(a, meno, 5, oa);
    await v.uloz(b, meno, 1, ob);
    await v.zmaz(b, meno);
    assert.deepEqual((await v.zmeny(a, 0)).zaznamy.map((z) => z.obal), [oa]);
    assert.deepEqual((await v.zmeny(b, 0)).zaznamy, []);
  });

  it('iná metóda je 405 s výpočtom dovolených; mená z prototypu nič neotvoria', async () => {
    const v = new Vymena();
    const o = await v.ziadaj('/domacnost', { metoda: 'PUT', telo: 'x' });
    assert.deepEqual([o.stav, o.hlavicky.get('Allow')], [405, 'POST, DELETE']);
    for (const metoda of ['HEAD', 'OPTIONS', 'POST', 'toString', 'constructor']) assert.equal((await v.ziadaj('/zmeny?od=0', { metoda })).stav, 405, metoda);
  });

  it('nešifrovaným spojením neprejde nič a CORS nie je povolený', async () => {
    const v = new Vymena();
    const kluc = await v.domacnost();
    assert.equal((await v.ziadaj('http://vymena.example/zmeny?od=0', { kluc })).stav, 404);
    const o = await v.ziadaj('/zmeny?od=0', { kluc, hlavicky: { Origin: 'https://zla.example' } });
    assert.equal([...o.hlavicky.keys()].filter((k) => k.startsWith('access-control')).length, 0);
    for (const [meno, hodnota] of HLAVICKY) assert.equal(o.hlavicky.get(meno), hodnota, meno);
  });

  it('priveľké telo sa prestane čítať a telo neprihláseného sa nečíta vôbec', async () => {
    const v = new Vymena();
    const kluc = await v.domacnost();
    let kusov = 0;
    const nekonecne = (): ReadableStream<Uint8Array> =>
      new ReadableStream({
        pull(c) {
          kusov += 1;
          c.enqueue(new Uint8Array(16_384).fill(65));
        },
      });
    const poslat = (k: string): Promise<Odpoved> => v.ziadaj(`/zaznam/${noveMeno()}`, { metoda: 'PUT', kluc: k, telo: nekonecne(), hlavicky: { Poradie: '1' } });
    assert.equal((await poslat(kluc)).stav, 413);
    assert.ok(kusov <= 11, String(kusov));
    kusov = 0;
    assert.equal((await poslat(novyKluc())).stav, 404);
    assert.ok(kusov <= 1, String(kusov));
  });

  it('bez nastavenia je 503; porucha databázy je 503 bez podrobností', async () => {
    const kluc = novyKluc();
    const v = new Vymena();
    v.prostredie = {};
    assert.equal((await v.ziadaj('/zmeny?od=0', { kluc })).stav, 503);
    v.prostredie = { ZAKLADACI_KOD: v.kod, NAJVIAC_DOMACNOSTI: '0' };
    assert.equal((await v.zaloz(kluc)).stav, 503);
    v.prostredie = { ZAKLADACI_KOD: v.kod };
    v.db.porucha = new Error('SQLITE_ERROR tajny text');
    const o = await v.ziadaj('/zmeny?od=0', { kluc });
    assert.deepEqual([o.stav, json(o), o.hlavicky.get('Retry-After')], [503, { chyba: 'nedostupne' }, '300']);
  });

  it('pri poruche uprostred dávky sa nezmení nič', async () => {
    const v = new Vymena();
    const kluc = await v.domacnost();
    const meno = noveMeno();
    await v.uloz(kluc, meno, 1);
    const pred = await v.zmeny(kluc, 0);
    v.db.sqlite.exec("CREATE TRIGGER porucha BEFORE UPDATE ON domacnosti BEGIN SELECT RAISE(ABORT, 'x'); END");
    assert.deepEqual([(await v.uloz(kluc, meno, 2)).stav, (await v.uloz(kluc, noveMeno(), 1)).stav, (await v.zmaz(kluc, meno)).stav, (await v.ziadaj('/domacnost', { metoda: 'DELETE', kluc })).stav], [503, 503, 503, 503]);
    v.db.sqlite.exec('DROP TRIGGER porucha');
    assert.deepEqual(await v.zmeny(kluc, 0), pred);
  });

  it('do záznamu idú len kódy udalostí', () => {
    assert.ok(zaznamy.length > 0);
    for (const z of zaznamy) {
      assert.equal(z.length, 1);
      assert.match(String(z[0]), /^[a-z_]{1,30}$/);
    }
  });
});
