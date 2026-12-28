// Brzda proti pokazenému programu, ktorý sa pýta dookola. Počíta v pamäti jednej inštancie Workera, teda len
// približne: presný počet by znamenal zápis do databázy pri každej otázke. Denný strop zápisov je presný (databaza.ts).

/** Najviac požiadaviek domácnosti za minútu; prvé načítanie 25 MB po stranách je asi 60. */
export const NAJVIAC_ZA_MINUTU = 300;
const MINUTA_MS = 60_000;

export class Tempo {
  private minuta = 0;
  private readonly pocty = new Map<number, number>();

  /** Započíta požiadavku. Vráti 0, keď je v poriadku, inak o koľko sekúnd skúsiť znova. */
  pocitaj(domacnost: number, teraz: number): number {
    const minuta = Math.floor(teraz / MINUTA_MS);
    if (minuta !== this.minuta) {
      this.minuta = minuta;
      this.pocty.clear();
    }
    const pocet = (this.pocty.get(domacnost) ?? 0) + 1;
    this.pocty.set(domacnost, pocet);
    return pocet <= NAJVIAC_ZA_MINUTU ? 0 : Math.ceil(((minuta + 1) * MINUTA_MS - teraz) / 1000);
  }
}
