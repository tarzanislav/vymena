// Vzory šifrovania od Orchidey: test/vzory/sifrovanie.json, nezmenená kópia z tarzanislav/orchidea (Apache-2.0),
// commit c75af4cb, vymena/tests/vzory. Služba nešifruje; overuje len odtlačok prístupu, tvary a poradie zápisov.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { klucZHlavicky, odtlacok } from '../src/kluce.ts';
import { NAJVIAC_TELO, jeMeno, rozoberObal, rozoberPoradie } from '../src/tvar.ts';
import { Vymena, json } from './support/vymena.ts';

interface Vzory {
  readonly odvodenie: { hlavicka: string; pristup: string; odtlacok_pristupu: string }[];
  readonly obaly_prijate: { popis: string; obal: string | null; obal_znakov: number; obal_bajtov: number }[];
  readonly obaly_odmietnute: { popis: string; obal: string; dovod: string }[];
  readonly sluzba: Record<'hlavicka_odmietnut' | 'meno_prijat' | 'meno_odmietnut' | 'poradie_prijat' | 'poradie_odmietnut', string[]> &
    Record<'obal_znakov_prijat' | 'obal_znakov_odmietnut', number[]> & { obal_najviac_znakov: number };
  readonly zapisy: { popis: string; hlavicka: string; meno: string; poradie: number; obal: string; vysledok: string; ulozene_poradie: number }[];
}

const subor = readFileSync(new URL('./vzory/sifrovanie.json', import.meta.url));
const vzory = JSON.parse(subor.toString('utf8')) as Vzory;
const bajty = (text: string): Uint8Array => new TextEncoder().encode(text);

describe('vzory od Orchidey', () => {
  it('súbor je nezmenený', () => {
    assert.equal(createHash('sha256').update(subor).digest('hex'), 'd16a3b029f10b23d3125d7da2b2e78506c807966c701655b2fb284fc7189391b');
  });

  it('z hlavičky vyjde kľúč aj jeho odtlačok', async () => {
    assert.equal(vzory.odvodenie.length, 3);
    for (const o of vzory.odvodenie) {
      const kluc = klucZHlavicky(o.hlavicka);
      assert.ok(kluc);
      assert.equal(Buffer.from(kluc).toString('hex'), o.pristup);
      assert.equal(await odtlacok(kluc), o.odtlacok_pristupu);
    }
  });

  it('hlavičky, mená, poradia a veľkosti prijme a odmietne podľa vzorov', () => {
    const s = vzory.sluzba;
    for (const h of s.hlavicka_odmietnut) assert.equal(klucZHlavicky(h), null, h);
    for (const m of s.meno_prijat) assert.ok(jeMeno(m), m);
    for (const m of s.meno_odmietnut) assert.ok(!jeMeno(m), m);
    for (const p of s.poradie_prijat) assert.equal(String(rozoberPoradie(p)), p);
    for (const p of s.poradie_odmietnut) assert.equal(rozoberPoradie(p), null, p);
    assert.equal(s.obal_najviac_znakov, NAJVIAC_TELO);
    for (const n of s.obal_znakov_prijat) assert.ok(n <= NAJVIAC_TELO);
    for (const n of s.obal_znakov_odmietnut) assert.ok(n > NAJVIAC_TELO);
  });

  it('dobré obaly majú dobrý tvar; zo zlých server spozná práve tie s dôvodom „tvar“', () => {
    for (const o of vzory.obaly_prijate) if (o.obal) assert.equal(rozoberObal(bajty(o.obal))?.velkost, o.obal_bajtov, o.popis);
    for (const o of vzory.obaly_odmietnute) assert.equal(rozoberObal(bajty(o.obal)) === null, o.dovod === 'tvar', o.popis);
  });

  it('jedenásť zápisov v poradí dopadne tak ako vo vzore', async () => {
    const v = new Vymena();
    for (const o of vzory.odvodenie) assert.equal((await v.zaloz(o.hlavicka.slice('Bearer '.length))).stav, 201);
    assert.equal(vzory.zapisy.length, 11);
    for (const z of vzory.zapisy) {
      const kluc = z.hlavicka.slice('Bearer '.length);
      const o = await v.uloz(kluc, z.meno, z.poradie, z.obal);
      assert.equal(o.stav, z.vysledok === 'prijat' ? 200 : 409, z.popis);
      if (o.stav === 409) assert.equal(json(o)['poradie'], z.ulozene_poradie, z.popis);
      const ulozeny = (await v.zmeny(kluc, 0)).zaznamy.find((x) => x.meno === z.meno);
      assert.equal(ulozeny?.poradie, z.ulozene_poradie, z.popis);
      if (o.stav === 200) assert.equal(ulozeny?.obal, z.obal, z.popis);
    }
  });
});
