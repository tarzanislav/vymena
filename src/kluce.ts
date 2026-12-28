// Kľúče: 32 náhodných bajtov zapísaných ako base64url bez „=“ (43 znakov). Služba si pamätá len SHA-256 zo surových
// bajtov. Kľúč má 256 bitov náhody, preto stačí obyčajný odtlačok – hádať sa nedá ani pri úniku databázy.

// Posledný znak nesie len 4 bity; ostatné dva musia byť nula. Iný zápis tých istých bajtov sa odmietne.
const KLUC = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

/** Prísne dekóduje kľúč na presne 32 bajtov; krátky, dlhý alebo nekanonický zápis je `null`. */
export function dekodujKluc(text: string): Uint8Array<ArrayBuffer> | null {
  if (!KLUC.test(text)) return null;
  const binarne = atob(`${text.replaceAll('-', '+').replaceAll('_', '/')}=`);
  return Uint8Array.from(binarne, (znak) => znak.charCodeAt(0));
}

/** Kľúč z hlavičky `Authorization: Bearer <kľúč>`; čokoľvek iné je `null`. */
export function klucZHlavicky(hlavicka: string | null): Uint8Array<ArrayBuffer> | null {
  const zhoda = /^Bearer ([^\s,]{43})$/i.exec(hlavicka ?? '');
  return zhoda?.[1] === undefined ? null : dekodujKluc(zhoda[1]);
}

/** SHA-256 ako 64 malých šestnástkových číslic. */
export async function odtlacok(bajty: Uint8Array<ArrayBuffer>): Promise<string> {
  const suma = new Uint8Array(await crypto.subtle.digest('SHA-256', bajty));
  return Array.from(suma, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Porovná dva odtlačky v čase, ktorý nezávisí od miesta prvého rozdielu. */
export function rovnake(a: string, b: string): boolean {
  let rozdiel = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) rozdiel |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return rozdiel === 0;
}
