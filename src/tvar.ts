// Jediné miesto, ktoré pozná tvar mien, poradia a obalu. Obal je šifra: server vidí len predponu verzie a dĺžku.

/** Predpona obalu `OV1` a za ňou nonce (12 B), šifra a značka (16 B). */
const REZIA_B = 3 + 12 + 16;
/** Obsah je doplnený na násobok 4 KiB, aby sa z dĺžky dalo zistiť čo najmenej. */
export const KROK_B = 4096;
/** Najdlhšie telo zápisu v znakoch base64url (dohoda s Orchideou, P1). */
export const NAJVIAC_TELO = 128 * 1024;

/** Dĺžka base64url bez „=“ pre `bajtov` bajtov. */
export const dlzkaZapisu = (bajtov: number): number => Math.ceil((bajtov * 4) / 3);
export const velkostObalu = (krokov: number): number => REZIA_B + krokov * KROK_B;
/** Koľko krokov po 4 KiB sa do stropu zmestí: 23, teda 92 KiB obsahu v 125 652 znakoch. */
export const NAJVIAC_KROKOV = Math.floor(((NAJVIAC_TELO * 3) / 4 - REZIA_B) / KROK_B);

/** 16 bajtov ako base64url bez „=“; posledný znak nesie len 2 bity, iný zápis tých istých bajtov sa odmietne. */
export const jeMeno = (text: string): boolean => /^[A-Za-z0-9_-]{21}[AQgw]$/.test(text);

/** Celé číslo 1 až 2^53 − 1 bez núl na začiatku; čokoľvek iné je `null`. */
export function rozoberPoradie(text: string | null): number | null {
  if (!/^[1-9]\d{0,15}$/.test(text ?? '')) return null;
  const cislo = Number(text);
  return Number.isSafeInteger(cislo) ? cislo : null;
}

/** Číslo zmeny z `?od=`: 0 = od začiatku. Chýbajúce alebo iné je `null`. */
export const rozoberOd = (text: string | null): number | null => (text === '0' ? 0 : rozoberPoradie(text));

export interface Obal {
  readonly text: string;
  /** Skutočná veľkosť v bajtoch. */
  readonly velkost: number;
}

// Posledný znak base64url podľa zvyšku dĺžky po delení tromi: nadbytočné bity musia byť nula.
const KONIEC: readonly RegExp[] = [/[A-Za-z0-9_-]$/, /[AQgw]$/, /[AEIMQUYcgkosw048]$/];

/**
 * Skontroluje obal: predpona `OV1`, len znaky base64url a dĺžka presne na celé kroky. Obal, ktorý program zabudol
 * doplniť, by prezrádzal skutočnú veľkosť obsahu, preto sa odmietne. Obsah sa nedekóduje.
 */
export function rozoberObal(bajty: Uint8Array): Obal | null {
  const text = new TextDecoder('latin1').decode(bajty);
  const velkost = Math.floor((text.length * 3) / 4);
  const krokov = (velkost - REZIA_B) / KROK_B;
  if (!Number.isInteger(krokov) || krokov < 1 || krokov > NAJVIAC_KROKOV || dlzkaZapisu(velkost) !== text.length) return null;
  if (!text.startsWith('T1Yx') || !/^[A-Za-z0-9_-]+$/.test(text) || KONIEC[velkost % 3]?.test(text) !== true) return null;
  return { text, velkost };
}
