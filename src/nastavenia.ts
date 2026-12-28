// Nastavenia Workera. Predvolene je všetko zakázané: čo chýba alebo má zlý tvar, službu zastaví (503), nikdy neotvorí.
import { dekodujKluc, odtlacok } from './kluce.ts';

export interface Prostredie {
  /** Tajomstvo: kód, bez ktorého sa nedá založiť domácnosť (má ho len vlastník). */
  readonly ZAKLADACI_KOD?: string | undefined;
  readonly NAJVIAC_DOMACNOSTI?: string | undefined;
}

export interface Nastavenia {
  readonly odtlacokKodu: string;
  readonly najviacDomacnosti: number;
}

export const PREDVOLENE_DOMACNOSTI = 5;

/** `null` = nastavenie je neúplné alebo chybné a služba nesmie nič obslúžiť. */
export async function nacitajNastavenia(p: Prostredie): Promise<Nastavenia | null> {
  const kod = dekodujKluc(p.ZAKLADACI_KOD ?? '');
  const najviac = p.NAJVIAC_DOMACNOSTI ?? String(PREDVOLENE_DOMACNOSTI);
  // Desať plných domácností zaberie asi 350 MB; bezplatná databáza má strop 500 MB.
  if (!kod || !/^([1-9]|10)$/.test(najviac)) return null;
  return { odtlacokKodu: await odtlacok(kod), najviacDomacnosti: Number(najviac) };
}
