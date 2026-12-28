// Služba v pamäti pre jednotkové testy: skutočný kód Workera, databáza nad node:sqlite a hodiny, ktoré riadi test.
import { createHash, randomBytes } from 'node:crypto';
import { obsluz } from '../../src/obsluha.ts';
import type { Prostredie } from '../../src/nastavenia.ts';
import { Tempo } from '../../src/tempo.ts';
import { SkusobnaD1 } from './d1.ts';

/** Všetko, čo kód zapísal do záznamu (test útokov kontroluje, že sú to len kódy udalostí). */
export const zaznamy: unknown[][] = [];
console.log = (...udaje: unknown[]): void => void zaznamy.push(udaje);

export const SLUZBA = 'https://vymena.example';
/** 2026-12-28 12:00:00 UTC */
export const POLUDNIE = Date.UTC(2026, 11, 28, 12);
export const DEN = 86_400_000;

export const novyKluc = (): string => randomBytes(32).toString('base64url');
export const odtlacokKluca = (kluc: string): string => createHash('sha256').update(Buffer.from(kluc, 'base64url')).digest('hex');
export const noveMeno = (): string => randomBytes(16).toString('base64url');
/** Obal s náhodnou „šifrou“: predpona, nonce, `krokov` × 4 KiB a značka. */
export const obal = (krokov = 1): string => Buffer.concat([Buffer.from('OV1'), randomBytes(12 + krokov * 4096 + 16)]).toString('base64url');

export interface Odpoved {
  readonly stav: number;
  readonly hlavicky: Headers;
  readonly telo: string;
}
export interface Ziadost {
  readonly kluc?: string | undefined;
  readonly metoda?: string;
  readonly telo?: string | Uint8Array<ArrayBuffer> | ReadableStream<Uint8Array>;
  readonly hlavicky?: Record<string, string>;
}
export interface Strana {
  readonly cislo: number;
  readonly dalsie: boolean;
  readonly nacitaj_vsetko: boolean;
  readonly zaznamy: { meno: string; poradie: number; cislo: number; obal: string }[];
  readonly zmazane: { meno: string; cislo: number }[];
}

export const json = <T = Record<string, unknown>>(o: Odpoved): T => JSON.parse(o.telo) as T;

export class Vymena {
  readonly db = new SkusobnaD1();
  readonly tempo = new Tempo();
  readonly kod = novyKluc();
  cas = POLUDNIE;
  prostredie: Prostredie;

  constructor(prostredie: Prostredie = {}) {
    this.prostredie = { ZAKLADACI_KOD: this.kod, ...prostredie };
  }

  async ziadaj(cesta: string, z: Ziadost = {}): Promise<Odpoved> {
    const headers: Record<string, string> = { ...(z.kluc === undefined ? {} : { Authorization: `Bearer ${z.kluc}` }), ...z.hlavicky };
    const init: RequestInit & { duplex?: 'half' } = { method: z.metoda ?? 'GET', headers };
    if (z.telo !== undefined) init.body = z.telo;
    if (z.telo instanceof ReadableStream) init.duplex = 'half';
    const adresa = cesta.startsWith('http') ? cesta : `${SLUZBA}${cesta}`;
    const r = await obsluz(new Request(adresa, init), { prostredie: this.prostredie, db: this.db, tempo: this.tempo, teraz: () => this.cas });
    return { stav: r.status, hlavicky: r.headers, telo: await r.text() };
  }

  zaloz(kluc: string, kod: string = this.kod): Promise<Odpoved> {
    return this.ziadaj('/domacnost', { metoda: 'POST', kluc, hlavicky: { 'Zakladaci-Secret': kod } });
  }

  async domacnost(): Promise<string> {
    const kluc = novyKluc();
    const o = await this.zaloz(kluc);
    if (o.stav !== 201) throw new Error(`založenie: ${o.stav} ${o.telo}`);
    return kluc;
  }

  uloz(kluc: string, meno: string, poradie: number | string, telo: string = obal()): Promise<Odpoved> {
    return this.ziadaj(`/zaznam/${meno}`, { metoda: 'PUT', kluc, telo, hlavicky: { Poradie: String(poradie) } });
  }

  zmaz(kluc: string, meno: string): Promise<Odpoved> {
    return this.ziadaj(`/zaznam/${meno}`, { metoda: 'DELETE', kluc });
  }

  async zmeny(kluc: string, od: number, vsetko = false): Promise<Strana> {
    const o = await this.ziadaj(`/zmeny?od=${od}${vsetko ? '&vsetko=1' : ''}`, { kluc });
    if (o.stav !== 200) throw new Error(`zmeny: ${o.stav} ${o.telo}`);
    return json<Strana>(o);
  }
}

/** Vzorový program: číta zmeny presne podľa docs/rozhranie.md, aj keď sa načítanie kedykoľvek preruší. */
export class Citatel {
  readonly zname = new Map<string, string>();
  /** Uložené číslo. Pri načítaní všetkého sa mení až na jeho konci. */
  cislo = 0;
  stran = 0;
  /** Rozrobené načítanie všetkého: odkiaľ pokračovať a čo už prišlo. Po reštarte programu sa stratí a začne sa znova. */
  private vsetko: { od: number; videne: Set<string> } | null = null;
  private readonly v: Vymena;
  private readonly kluc: string;

  constructor(v: Vymena, kluc: string) {
    this.v = v;
    this.kluc = kluc;
  }

  /** Program sa vypol a zapol: ostalo len to, čo si uložil. */
  restart(): void {
    this.vsetko = null;
  }

  /** Povinné denné načítanie všetkého: ďalšie zosúladenie začne od nuly. Uložené číslo sa zmení až na jeho konci. */
  nacitajVsetko(): void {
    this.vsetko = { od: 0, videne: new Set() };
  }

  async zosulad(): Promise<void> {
    if (this.cislo === 0 && !this.vsetko) this.nacitajVsetko();
    for (;;) {
      const s = await this.v.zmeny(this.kluc, this.vsetko?.od ?? this.cislo, this.vsetko !== null);
      this.stran += 1;
      if (this.stran > 10_000) throw new Error('načítavanie nekončí');
      if (s.nacitaj_vsetko) {
        this.cislo = 0;
        this.nacitajVsetko();
        continue;
      }
      for (const { meno } of s.zmazane) {
        this.zname.delete(meno);
        this.vsetko?.videne.delete(meno);
      }
      for (const z of s.zaznamy) {
        this.zname.set(z.meno, z.obal);
        this.vsetko?.videne.add(z.meno);
      }
      if (this.vsetko && s.dalsie) this.vsetko.od = s.cislo;
      else this.cislo = s.cislo;
      if (s.dalsie) continue;
      if (this.vsetko) for (const meno of [...this.zname.keys()]) if (!this.vsetko.videne.has(meno)) this.zname.delete(meno);
      this.vsetko = null;
      return;
    }
  }
}
