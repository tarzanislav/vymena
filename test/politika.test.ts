// Politika repozitára: závislosti, zakázané súbory, zdrojový kód, nastavenie Workera a workflowy. V CI beží ešte pred
// inštaláciou, preto smie používať len Node.js. Keď niečo z toho treba zmeniť, mení sa test – a to schvaľuje vlastník.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { zJsonc } from '../scripts/over-databazu.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const citaj = (subor: string): string => readFileSync(`${root}${subor}`, 'utf8');
const subory = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);

// Nástroje si správcu balíkov vyberajú podľa súborov, ktoré nájdu. Iný než pnpm by nečítal pnpm-workspace.yaml: neplatil
// by zákaz inštalačných skriptov ani odklad nových verzií a jeho lockfile smie ukazovať na ľubovoľnú adresu.
const inySpravca = (cesta: string): boolean =>
  /(^|\/)(yarn\.lock|package-lock\.json|npm-shrinkwrap\.json|bun\.lockb?|bunfig\.toml|deno\.jsonc?|deno\.lock)$/i.test(cesta);

describe('politika repozitára', () => {
  it('za behu niet závislostí; vývojové sú tri, v presných verziách a rovnaké v lockfile', () => {
    const balik = JSON.parse(citaj('package.json')) as Record<string, Record<string, string>>;
    const verzie = { '@types/node': '24.19.2', typescript: '7.0.2', wrangler: '4.167.0' };
    assert.deepEqual(balik['devDependencies'], verzie);
    assert.deepEqual(Object.keys(balik['scripts'] ?? {}), ['politika', 'typecheck', 'test']);
    for (const pole of ['dependencies', 'optionalDependencies', 'peerDependencies', 'bundledDependencies', 'bundleDependencies', 'pnpm']) assert.equal(balik[pole], undefined, pole);
    const hlavny = citaj('pnpm-lock.yaml').split('\n---\n').at(-1) ?? '';
    const importery = hlavny.slice(hlavny.indexOf('\nimporters:'), hlavny.indexOf('\npackages:'));
    assert.deepEqual([...importery.matchAll(/^ {2}(\S+):/gm)].map((m) => m[1]), ['.']);
    for (const [meno, verzia] of Object.entries(verzie)) assert.ok(importery.includes(`${meno}'`.replace(/^(\w+)'$/, '$1') + `:\n        specifier: ${verzia}\n`), meno);
    assert.doesNotMatch(hlavny, /\b(link|file|git\+|tarball):/);
  });

  it('v repozitári nie sú nastavenia nástrojov, tajomstvá ani odkazy – len bežné súbory', () => {
    const povoleneBodky = ['.editorconfig', '.gitattributes', '.gitignore', '.github/dependabot.yml', '.github/workflows/ci.yml', '.github/workflows/nasadenie.yml'];
    for (const s of subory) {
      if (/(^|\/)\./.test(s)) assert.ok(povoleneBodky.includes(s), s);
      assert.doesNotMatch(s, /pnpmfile|\.gypi?$|\.(pem|key|p12)$|tajn|^AGENTS?\.md$|^GEMINI\.md$/i, s);
      assert.ok(!inySpravca(s), `${s}: súbor iného správcu balíkov`);
      assert.ok(lstatSync(`${root}${s}`).isFile(), s);
    }
  });

  it('súbory iných správcov balíkov spozná v koreni, v priečinku aj inou veľkosťou písmen; pnpm nechá', () => {
    for (const meno of ['yarn.lock', 'package-lock.json', 'npm-shrinkwrap.json', 'bun.lock', 'bun.lockb', 'bunfig.toml', 'deno.json', 'deno.jsonc', 'deno.lock']) {
      for (const cesta of [meno, `src/${meno}`, `a/b/${meno.toUpperCase()}`]) assert.ok(inySpravca(cesta), cesta);
    }
    for (const cesta of ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'docs/deno.json.md']) assert.ok(!inySpravca(cesta), cesta);
  });

  it('kód Workera neposiela nič von, nič neinterpretuje a do záznamu píše len zaznam.ts', () => {
    const zdroje = subory.filter((s) => s.startsWith('src/'));
    assert.ok(zdroje.length >= 9);
    for (const s of zdroje) {
      const kod = citaj(s).replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/[^\n]*/g, '');
      assert.doesNotMatch(kod, /\beval\b|\bFunction\s*\(|\bfetch\s*\(|innerHTML|text\/html|Access-Control|cloudflare:|node:|@ts-|\bimport\s*\(/, s);
      if (s !== 'src/zaznam.ts') assert.doesNotMatch(kod, /\bconsole\b/, s);
      if (s !== 'src/databaza.ts') assert.doesNotMatch(kod, /\.(prepare|batch|dump)\s*\(/, s);
      for (const [, cesta = ''] of kod.matchAll(/from '([^']+)'/g)) assert.match(cesta, /^\.\/[a-z]+\.ts$/, s);
    }
    // Do textu SQL sa smie vložiť len pevná konštanta. / Hodnoty idú vždy cez bind().
    const sql = citaj('src/databaza.ts');
    assert.deepEqual([...new Set([...sql.matchAll(/\$\{([^}]*)\}/g)].map((m) => m[1]))], ['DOMACNOST']);
    assert.doesNotMatch(sql, /prepare\([^)]*'\s*\+|\+\s*'/);
  });

  it('wrangler.jsonc: len väzba DB v EÚ, bez náhľadov, bez záznamov a bez tajomstiev', () => {
    const w = zJsonc(citaj('wrangler.jsonc')) as Record<string, unknown>;
    const { database_id: _, ...db } = (w['d1_databases'] as Record<string, unknown>[])[0] ?? {};
    assert.deepEqual(Object.keys(w).sort(), ['$schema', 'compatibility_date', 'd1_databases', 'dev', 'main', 'name', 'observability', 'preview_urls', 'send_metrics', 'triggers', 'vars', 'workers_dev']);
    assert.equal((w['d1_databases'] as unknown[]).length, 1);
    assert.deepEqual(db, { binding: 'DB', database_name: 'vymena', jurisdiction: 'eu', migrations_dir: 'migrations' });
    assert.equal(w['preview_urls'], false);
    assert.equal(w['send_metrics'], false);
    assert.deepEqual(w['observability'], { enabled: false, redact_query_string: true, logs: { enabled: false, invocation_logs: false }, traces: { enabled: false } });
    assert.deepEqual(w['vars'], { NAJVIAC_DOMACNOSTI: '5' });
  });

  it('workflowy: akcie pripnuté na SHA, len čítanie, tajomstvá len v schvaľovanom prostredí', () => {
    const ci = citaj('.github/workflows/ci.yml');
    const nasadenie = citaj('.github/workflows/nasadenie.yml');
    for (const w of [ci, nasadenie]) {
      const akcie = [...w.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1] ?? '');
      assert.ok(akcie.length > 0);
      for (const a of akcie) assert.match(a, /^(actions\/checkout|actions\/setup-node|pnpm\/action-setup)@[0-9a-f]{40}$/);
      assert.equal(w.match(/actions\/checkout@/g)?.length, w.match(/persist-credentials: false/g)?.length);
      assert.deepEqual([...w.matchAll(/permissions:\n((?: {2}.*\n)+)/g)].map((m) => m[1]), ['  contents: read\n']);
      assert.doesNotMatch(w, /pull_request_target|workflow_run|repository_dispatch|write-all|: write\b/);
      for (const [riadok] of w.matchAll(/^.*\$\{\{.*$/gm)) assert.match(riadok, /^\s+(group|CLOUDFLARE_API_TOKEN|CLOUDFLARE_ACCOUNT_ID): /);
    }
    assert.doesNotMatch(ci, /secrets\.|environment:/);
    assert.match(nasadenie, /^on:\n {2}workflow_dispatch:\n\n/m);
    const [pred = '', po = ''] = nasadenie.split('    environment: produkcia\n');
    assert.doesNotMatch(pred, /secrets\./);
    assert.equal(po.match(/secrets\./g)?.length, 6);
    assert.equal(nasadenie.match(/if: github\.ref == 'refs\/heads\/main'/g)?.length, 2);
  });

  it('pnpm-workspace.yaml drží prísnu politiku', () => {
    const text = citaj('pnpm-workspace.yaml');
    for (const riadok of ['minimumReleaseAge: 10080', 'trustPolicy: no-downgrade', 'strictDepBuilds: true', 'ignoreScripts: true', 'blockExoticSubdeps: true', 'engineStrict: true']) assert.match(text, new RegExp(`^${riadok}$`, 'm'));
    const kluce = [...text.matchAll(/^( *)([A-Za-z]+):/gm)].map((m) => `${m[1]}${m[2]}`);
    assert.deepEqual(kluce, ['minimumReleaseAge', 'trustPolicy', 'strictDepBuilds', 'ignoreScripts', 'blockExoticSubdeps', 'savePrefix', 'engineStrict', 'allowBuilds', '  esbuild', '  workerd']);
    assert.doesNotMatch(text, /\$\{|^ .*: true/m);
  });
});
