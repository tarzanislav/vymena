import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { dekodujKluc, klucZHlavicky, odtlacok, rovnake } from '../src/kluce.ts';
import { nacitajNastavenia } from '../src/nastavenia.ts';
import { novyKluc } from './support/vymena.ts';

describe('kľúče', () => {
  it('dekóduje kľúč na presne 32 bajtov a späť dá ten istý zápis', () => {
    for (let i = 0; i < 200; i++) {
      const kluc = novyKluc();
      const bajty = dekodujKluc(kluc);
      assert.equal(bajty?.length, 32);
      assert.equal(Buffer.from(bajty ?? []).toString('base64url'), kluc);
    }
  });

  it('odmietne krátky, dlhý, doplnený, nekanonický a štandardný base64 zápis', () => {
    const nuly = 'A'.repeat(43);
    assert.equal(dekodujKluc(nuly)?.length, 32);
    // „B“ na konci má nenulové nadbytočné bity – tie isté bajty, iný zápis.
    for (const zly of ['', 'A'.repeat(42), 'A'.repeat(44), `${nuly}=`, `${'A'.repeat(42)}B`, `${'A'.repeat(41)}+A`, `${'A'.repeat(41)}/A`, ` ${nuly}`, `${nuly}\n`, `${'A'.repeat(41)}áA`]) {
      assert.equal(dekodujKluc(zly), null, JSON.stringify(zly));
    }
  });

  it('z hlavičky berie len „Bearer <kľúč>“', () => {
    const kluc = novyKluc();
    assert.ok(klucZHlavicky(`Bearer ${kluc}`));
    assert.ok(klucZHlavicky(`bearer ${kluc}`), 'schéma nerozlišuje veľkosť písmen (RFC 9110)');
    for (const zla of [null, '', kluc, `Basic ${kluc}`, `Bearer  ${kluc}`, `Bearer ${kluc} `, `Bearer ${kluc}, Bearer ${kluc}`, 'Bearer ']) {
      assert.equal(klucZHlavicky(zla), null, JSON.stringify(zla));
    }
  });

  it('odtlačok je SHA-256 zo surových bajtov, nie z textu', async () => {
    const kluc = novyKluc();
    const surove = Buffer.from(kluc, 'base64url');
    assert.equal(await odtlacok(Uint8Array.from(surove)), createHash('sha256').update(surove).digest('hex'));
    assert.notEqual(await odtlacok(Uint8Array.from(surove)), createHash('sha256').update(kluc).digest('hex'));
  });

  it('porovnanie pozná rozdiel na začiatku, na konci aj v dĺžke', () => {
    const a = 'ab'.repeat(32);
    assert.ok(rovnake(a, a));
    for (const b of [`b${a.slice(1)}`, `${a.slice(0, -1)}a`, a.slice(1), `${a}a`, '']) assert.ok(!rovnake(a, b), b);
    assert.ok(!rovnake('', a));
  });
});

describe('nastavenia', () => {
  const ZAKLADACI_KOD = novyKluc();

  it('bez voľby platí najviac 5 domácností', async () => {
    assert.equal((await nacitajNastavenia({ ZAKLADACI_KOD }))?.najviacDomacnosti, 5);
    assert.equal((await nacitajNastavenia({ ZAKLADACI_KOD, NAJVIAC_DOMACNOSTI: '10' }))?.najviacDomacnosti, 10);
  });

  it('chýbajúci alebo krátky kód a zlý počet sú chyba, nie predvolená hodnota', async () => {
    const zle = [{}, { ZAKLADACI_KOD: '' }, { ZAKLADACI_KOD: 'kratky' }, { ZAKLADACI_KOD: ZAKLADACI_KOD.slice(1) }, ...['0', '11', '-1', '', '5 ', '1.5', 'vela'].map((NAJVIAC_DOMACNOSTI) => ({ ZAKLADACI_KOD, NAJVIAC_DOMACNOSTI }))];
    for (const p of zle) assert.equal(await nacitajNastavenia(p), null, JSON.stringify(Object.keys(p)));
  });
});
