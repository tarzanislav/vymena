// Tenká náhrada D1 nad node:sqlite s tou istou schémou (všetky migrácie). Pred každým príkazom pustí na rad ostatné
// čakajúce požiadavky, aby sa súbežné zápisy naozaj prepletali – samotný príkaz je nedeliteľný ako v D1.
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { SQLOutputValue } from 'node:sqlite';
import type { Databaza, Prikaz, Vysledok } from '../../src/databaza.ts';

const MIGRACIE = new URL('../../migrations/', import.meta.url);

interface SkusobnyPrikaz extends Prikaz {
  readonly vykonaj: () => Record<string, SQLOutputValue>[];
}

export class SkusobnaD1 implements Databaza {
  readonly sqlite = new DatabaseSync(':memory:');
  /** Koľko príkazov sa vykonalo. */
  prikazov = 0;
  /** Keď je nastavené, každý príkaz zlyhá touto chybou. */
  porucha: Error | null = null;

  constructor() {
    for (const subor of readdirSync(MIGRACIE).sort()) this.sqlite.exec(readFileSync(new URL(subor, MIGRACIE), 'utf8'));
  }

  prepare(sql: string): Prikaz {
    return this.prikaz(sql, {});
  }

  /** Dávka je transakcia: vykoná sa celá bez prerušenia, alebo sa celá vráti. */
  async batch<T>(prikazy: Prikaz[]): Promise<Vysledok<T>[]> {
    await this.naRade();
    this.sqlite.exec('BEGIN');
    try {
      const vysledky = prikazy.map((p) => ({ results: (p as SkusobnyPrikaz).vykonaj() as T[] }));
      this.sqlite.exec('COMMIT');
      return vysledky;
    } catch (chyba) {
      this.sqlite.exec('ROLLBACK');
      throw chyba;
    }
  }

  private async naRade(): Promise<void> {
    await new Promise((hotovo) => setImmediate(hotovo));
  }

  private prikaz(sql: string, hodnoty: Record<string, string | number>): SkusobnyPrikaz {
    const vykonaj = (): Record<string, SQLOutputValue>[] => {
      this.prikazov += 1;
      if (this.porucha) throw this.porucha;
      return this.sqlite.prepare(sql).all(hodnoty);
    };
    return {
      vykonaj,
      bind: (...h) => this.prikaz(sql, Object.fromEntries(h.map((x, i) => [`?${i + 1}`, x]))),
      first: async <T>() => {
        await this.naRade();
        return (vykonaj()[0] ?? null) as T | null;
      },
      all: async <T>() => {
        await this.naRade();
        return { results: vykonaj() as T[] };
      },
    };
  }

  pocet(tabulka: 'zaznamy' | 'domacnosti'): number {
    return Number(this.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${tabulka}`).get()?.['n']);
  }
}
