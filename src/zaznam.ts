// Jediné miesto, ktoré smie písať do záznamu. Píše len kód udalosti – nikdy meno, poradie, kľúč, IP, obsah ani text
// výnimky (mohol by ich obsahovať). Typ nedovolí nič iné a test politiky stráži, že inde `console` nie je.

export type Udalost =
  | 'zle_nastavenie'
  | 'domacnost_zalozena'
  | 'domacnost_zrusena'
  | 'domacnosti_plno'
  | 'zaznam_ulozeny'
  | 'zaznam_opakovany'
  | 'zaznam_stare_poradie'
  | 'zaznam_zly_tvar'
  | 'zaznam_privelky'
  | 'zaznam_zmazany'
  | 'plna_domacnost'
  | 'denny_limit'
  | 'prirychlo'
  | 'upratovanie_hotove'
  | 'upratovanie_zlyhalo'
  | 'vynimka';

export function zapis(udalost: Udalost): void {
  console.log(udalost);
}
