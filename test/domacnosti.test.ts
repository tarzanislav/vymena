import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { NAJVIAC_ZA_MINUTU } from '../src/tempo.ts';
import { DEN, Vymena, json, noveMeno, novyKluc, obal } from './support/vymena.ts';

describe('domácnosti', () => {
  it('založí ju len ten, kto má zakladací kód', async () => {
    const v = new Vymena();
    const kluc = novyKluc();
    assert.equal((await v.zaloz(kluc, novyKluc())).stav, 404);
    assert.equal((await v.ziadaj('/domacnost', { metoda: 'POST', kluc })).stav, 404, 'bez kódu');
    assert.equal((await v.ziadaj('/domacnost', { metoda: 'POST', hlavicky: { 'Zakladaci-Secret': v.kod } })).stav, 400, 'bez prístupu');
    assert.equal((await v.zaloz(v.kod)).stav, 400, 'kód nesmie byť prístupom');
    assert.equal(v.db.pocet('domacnosti'), 0);
    const o = await v.zaloz(kluc);
    assert.deepEqual([o.stav, json(o)], [201, { cislo: 0 }]);
    assert.equal((await v.zaloz(kluc)).stav, 409, 'opakovanie po výpadku');
    assert.equal(v.db.pocet('domacnosti'), 1);
  });

  it('drží strop domácností aj pri súbežnom zakladaní; zrušená uvoľní miesto', async () => {
    const v = new Vymena({ NAJVIAC_DOMACNOSTI: '3' });
    const kluce = Array.from({ length: 12 }, novyKluc);
    const stavy = await Promise.all(kluce.map(async (k) => (await v.zaloz(k)).stav));
    assert.equal(stavy.filter((s) => s === 201).length, 3);
    assert.equal(stavy.filter((s) => s === 507).length, 9);
    const prva = kluce[stavy.indexOf(201)] ?? '';
    assert.equal((await v.ziadaj('/domacnost', { metoda: 'DELETE', kluc: prva })).stav, 200);
    assert.equal((await v.zaloz(novyKluc())).stav, 201);
    assert.equal((await v.zaloz(novyKluc())).stav, 507);
  });

  it('zrušenie zmaže všetko a platí natrvalo, aj pre opätovné založenie', async () => {
    const v = new Vymena();
    const [a, b] = [await v.domacnost(), await v.domacnost()];
    const meno = noveMeno();
    for (const k of [a, b]) assert.equal((await v.uloz(k, meno, 1)).stav, 200);
    assert.equal((await v.ziadaj('/domacnost', { metoda: 'DELETE', kluc: a })).stav, 200);
    assert.equal(v.db.pocet('zaznamy'), 1, 'druhej domácnosti sa to netýka');
    v.cas += 400 * DEN;
    const o = [
      await v.uloz(a, meno, 2),
      await v.zmaz(a, meno),
      await v.ziadaj('/zmeny?od=0', { kluc: a }),
      await v.ziadaj('/domacnost', { metoda: 'DELETE', kluc: a }),
      await v.zaloz(a),
    ];
    assert.deepEqual(o.map((x) => [x.stav, json(x)]), o.map(() => [410, { chyba: 'zrusena' }]));
    assert.equal((await v.zmeny(b, 0)).zaznamy.length, 1);
  });

  it('zápis, ktorý beží súbežne so zrušením, po ňom nič nenechá', async () => {
    for (let i = 0; i < 20; i++) {
      const v = new Vymena();
      const kluc = await v.domacnost();
      await Promise.all([...Array.from({ length: 5 }, () => v.uloz(kluc, noveMeno(), 1)), v.ziadaj('/domacnost', { metoda: 'DELETE', kluc }), v.uloz(kluc, noveMeno(), 1)]);
      assert.equal(v.db.pocet('zaznamy'), 0);
    }
  });

  it('prehľad pre vlastníka má len počty, veľkosti a časy', async () => {
    const v = new Vymena();
    const kluc = await v.domacnost();
    const meno = noveMeno();
    await v.uloz(kluc, meno, 1, obal(2));
    const zmazane = noveMeno();
    await v.uloz(kluc, zmazane, 1);
    await v.zmaz(kluc, zmazane);
    await v.domacnost();
    const o = await v.ziadaj('/_stav', { hlavicky: { 'Zakladaci-Secret': v.kod } });
    const cas = v.cas / 1000;
    assert.deepEqual(json(o), {
      cas,
      najviac_domacnosti: 5,
      domacnosti: [
        { cislo: 1, zalozena: cas, zaznamov: 1, bajtov: 8223, posledny_zapis: cas },
        { cislo: 2, zalozena: cas, zaznamov: 0, bajtov: 0, posledny_zapis: null },
      ],
    });
    assert.equal((await v.ziadaj('/_stav', { kluc })).stav, 404);
    assert.equal((await v.ziadaj('/_stav', { hlavicky: { 'Zakladaci-Secret': kluc } })).stav, 404);
  });

  it('priveľmi rýchle otázky zastaví do konca minúty a druhú domácnosť neobmedzí', async () => {
    const v = new Vymena();
    const [a, b] = [await v.domacnost(), await v.domacnost()];
    v.cas += 20_000;
    for (let i = 0; i < NAJVIAC_ZA_MINUTU; i++) await v.zmeny(a, 0);
    const o = await v.ziadaj('/zmeny?od=0', { kluc: a });
    assert.deepEqual([o.stav, json(o), o.hlavicky.get('Retry-After')], [429, { chyba: 'prirychlo' }, '40']);
    assert.equal((await v.ziadaj('/zmeny?od=0', { kluc: b })).stav, 200);
    const zrusenie = new Vymena();
    const ukradnuta = await zrusenie.domacnost();
    for (let i = 0; i <= NAJVIAC_ZA_MINUTU; i++) await zrusenie.ziadaj('/zmeny?od=0', { kluc: ukradnuta });
    assert.equal((await zrusenie.ziadaj('/domacnost', { metoda: 'DELETE', kluc: ukradnuta })).stav, 200, 'zrušenie brzda nezdrží');
    v.cas += 40_000;
    assert.equal((await v.ziadaj('/zmeny?od=0', { kluc: a })).stav, 200);
  });
});
