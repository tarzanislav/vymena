// Poistka nasadenia: bez doplneného ID, bez tajomstiev alebo s databázou mimo EÚ sa nenasadí nič.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
import { overDatabazu, zJsonc } from '../scripts/over-databazu.ts';

const ID = '01234567-89ab-cdef-0123-456789abcdef';
const UCET = '0'.repeat(32);
const TOKEN = 'skusobny-token';
const jsonc = (id: string): string => `{ // poznámka "https://x"\n "d1_databases": [{ "database_id": "${id}", "database_name": "vymena" }] /* koniec */ }`;

describe('overenie databázy pred nasadením', () => {
  const volania: [string, RequestInit | undefined][] = [];
  const cloudflare = (stav: number, result: unknown): typeof fetch => async (adresa, init) => {
    volania.push([String(adresa), init]);
    return Response.json({ success: stav === 200, result }, { status: stav });
  };
  const over = (id: string, result: unknown, stav = 200, ucet = UCET, token = TOKEN) => overDatabazu(jsonc(id), ucet, token, cloudflare(stav, result));

  it('pustí len databázu so správnym menom v jurisdikcii EÚ', async () => {
    assert.equal(await over(ID, { name: 'vymena', jurisdiction: 'eu' }), null);
    const [adresa, init] = volania.at(-1) ?? [];
    assert.equal(adresa, `https://api.cloudflare.com/client/v4/accounts/${UCET}/d1/database/${ID}`);
    assert.deepEqual(init, { headers: { Authorization: `Bearer ${TOKEN}` }, redirect: 'error' });
    for (const zla of [{ name: 'vymena' }, { name: 'vymena', jurisdiction: 'us' }, { name: 'vymena', jurisdiction: null }, { name: 'ina', jurisdiction: 'eu' }, undefined]) {
      assert.notEqual(await over(ID, zla), null, JSON.stringify(zla));
    }
    assert.match((await over(ID, {}, 403)) ?? '', /stav 403/);
  });

  it('bez ID alebo tajomstiev sa Cloudflare ani nepýta a dôvod neprezradí tajomstvo', async () => {
    volania.length = 0;
    const dovody = [await over('DOPLNIT-ID-DATABAZY-D1', {}), await over(ID, {}, 200, ''), await over(ID, {}, 200, UCET, '')];
    assert.ok(dovody.every((d) => d !== null && !d.includes(TOKEN) && !d.includes(UCET)));
    assert.equal(volania.length, 0);
  });

  it('skutočný wrangler.jsonc sa dá prečítať a kým nie je ID doplnené, nasadenie stojí', async () => {
    const text = await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
    const { d1_databases: [db] } = zJsonc(text) as { d1_databases: { database_id: string }[] };
    const dovod = await overDatabazu(text, UCET, TOKEN, cloudflare(200, { name: 'vymena', jurisdiction: 'eu' }));
    if (db?.database_id === 'DOPLNIT-ID-DATABAZY-D1') assert.match(dovod ?? '', /database_id/);
    else assert.equal(dovod, null);
  });
});
