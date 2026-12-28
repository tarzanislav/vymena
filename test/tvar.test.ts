import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { describe, it } from 'node:test';
import { NAJVIAC_KROKOV, NAJVIAC_TELO, jeMeno, rozoberObal, rozoberOd, rozoberPoradie, velkostObalu } from '../src/tvar.ts';
import { noveMeno, obal } from './support/vymena.ts';

const bajty = (text: string): Uint8Array => new TextEncoder().encode(text);

describe('tvar mena, poradia a obalu', () => {
  it('meno je presne 16 bajtov v jedinom zápise', () => {
    for (let i = 0; i < 100; i++) assert.ok(jeMeno(noveMeno()));
    for (const zle of ['', 'A'.repeat(21), 'A'.repeat(23), `${'A'.repeat(21)}B`, `${'A'.repeat(20)}+A`, `${'A'.repeat(20)}/A`, `${'A'.repeat(21)}A\n`, '../'.repeat(7) + 'A']) assert.ok(!jeMeno(zle), zle);
  });

  it('poradie a číslo zmeny sú celé čísla do 2^53 − 1', () => {
    assert.equal(rozoberPoradie('1'), 1);
    assert.equal(rozoberPoradie('9007199254740991'), Number.MAX_SAFE_INTEGER);
    for (const zle of [null, '', '0', '-1', '01', '1.0', '1e3', ' 1', '1 ', '9007199254740992', '99999999999999999', 'x']) assert.equal(rozoberPoradie(zle), null, String(zle));
    assert.equal(rozoberOd('0'), 0);
    assert.equal(rozoberOd('17'), 17);
    for (const zle of [null, '', '00', '-0', 'all']) assert.equal(rozoberOd(zle), null, String(zle));
  });

  it('prijme každú dovolenú veľkosť obalu a vráti jeho skutočné bajty', () => {
    for (let k = 1; k <= NAJVIAC_KROKOV; k++) {
      const text = obal(k);
      assert.deepEqual(rozoberObal(bajty(text)), { text, velkost: velkostObalu(k) });
      assert.equal(Buffer.from(text, 'base64url').length, velkostObalu(k));
    }
    assert.ok(obal(NAJVIAC_KROKOV).length <= NAJVIAC_TELO && obal(NAJVIAC_KROKOV + 1).length > NAJVIAC_TELO);
  });

  it('odmietne nedoplnený, priveľký, prázdny a poškodený obal aj inú verziu', () => {
    const dobry = obal();
    const surovy = (n: number): string => Buffer.concat([Buffer.from('OV1'), randomBytes(n - 3)]).toString('base64url');
    const zle = {
      prazdny: '',
      'bez obsahu': surovy(31),
      'o bajt menej': surovy(4126),
      'o bajt viac': surovy(4128),
      'nedoplnený': surovy(1000),
      'priveľký': obal(NAJVIAC_KROKOV + 1),
      'iná verzia': Buffer.concat([Buffer.from('OV2'), randomBytes(4124)]).toString('base64url'),
      'štandardný base64': `T1Yx+${dobry.slice(5)}`,
      'nový riadok': `${dobry}\n`,
      'nový riadok namiesto znaku': `${dobry.slice(0, -1)}\n`,
      'znak mimo ASCII': `${dobry.slice(0, -1)}á`,
      'neplatné posledné bity': `${dobry.slice(0, -1)}${'B'}`,
    };
    for (const [co, text] of Object.entries(zle)) assert.equal(rozoberObal(bajty(text)), null, co);
    for (let i = 0; i < 64; i++) {
      const upraveny = `${obal(1).slice(0, -1)}${'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'[i]}`;
      const o = rozoberObal(bajty(upraveny));
      assert.equal(o !== null, Buffer.from(upraveny, 'base64url').toString('base64url') === upraveny, upraveny.slice(-1));
    }
  });
});
