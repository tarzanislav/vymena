# Rozhranie služby „výmena“, verzia 1

Pre programy ORCHIDEA a Večernica. Podľa schválenej verzie 3 so spresneniami a bodov P1 až P9 (28. 12. 2026). Server obsah nepozná: vidí mená záznamov, poradie, veľkosť a čas.

## Základ

- Len `https`. Adresa služby je v nastaveniach programu, nie v kóde.
- **Prihlásenie:** `Authorization: Bearer <pristup>`, 32 bajtov ako base64url bez `=`, 43 znakov. Odvodenie je vo vzoroch šifrovania.
- **Odpoveď** je vždy JSON v UTF-8. Chyba má pole `chyba` s kódom; rozhoduj podľa stavu HTTP, kód je pre denník. Neznáme polia preskoč.
- Volanie priamo z prehliadača (CORS) zatiaľ nie je povolené.

| Volanie | Úspech |
|---|---|
| `POST /domacnost` + hlavička `Zakladaci-Kod` | 201 `{"cislo":0}` |
| `PUT /zaznam/<meno>` + hlavička `Poradie`, telo = obal | 200 `{"cislo":17}` |
| `GET /zmeny?od=<N>` | 200, pozri nižšie |
| `DELETE /zaznam/<meno>` | 200, aj keď už neexistuje |
| `DELETE /domacnost` | 200, natrvalo |

## Založenie domácnosti

`Zakladaci-Kod` má 43 znakov (32 náhodných bajtov ako base64url) a pozná ho len vlastník. Program ho po použití zahodí. **409** `uz_existuje` znamená, že domácnosť s týmto prístupom už je založená; po stratenej odpovedi je to úspech. **404** = zlý kód, **507** = na serveri už je plný počet domácností (zrušené sa nerátajú).

## Zápis

- `<meno>`: 16 bajtov ako base64url bez `=`, 22 znakov.
- `Poradie`: celé číslo 1 až 2^53 − 1 bez núl na začiatku.
- **Telo je text**: obal ako base64url bez `=`, bez nového riadka, najviac **131 072 znakov**. Server ho tak aj uloží a vráti.
- Server skontroluje začiatok `OV1` a dĺžku 31 + násobok 4 096 bajtov. Obal, ktorý nie je doplnený na 4 KiB, odmietne (400). Najväčší platný obal má preto 125 652 znakov, teda 94 208 bajtov obsahu.
- Ten istý obal s tým istým poradím znova = 200 a pôvodné číslo. Program si obal uloží, kým zápis nie je potvrdený, a pri opakovaní posiela presne ten istý.

| Stav | Kód | Čo urobiť |
|---|---|---|
| 400 | `zle_meno`, `zle_poradie`, `zly_tvar` | chyba programu, neopakovať |
| 409 | `stare_poradie`, k tomu `"poradie":9` | na serveri je uvedené poradie; načítať zmeny a zapísať s vyšším |
| 413 | `privelky_zaznam` | zmenšiť dávku |
| 429 | `denny_limit` | 1 000 zápisov denne; `Retry-After` do polnoci UTC |
| 507 | `plna_domacnost` | 400 záznamov alebo 25 MB; povedať to človeku |

## Zmeny

```json
{"cislo":18,"dalsie":false,"nacitaj_vsetko":false,
 "zaznamy":[{"meno":"…","poradie":9,"cislo":17,"obal":"…"}],
 "zmazane":[{"meno":"…","cislo":18}]}
```

Horné `cislo` si program uloží a pošle ho nabudúce ako `od`. Zmeny idú od najstaršej. Jedna odpoveď má najviac 50 záznamov alebo 512 KiB (vždy aspoň jeden) a najviac 200 riadkov spolu so zmazanými.

1. **`dalsie: true`** = hneď sa pýtať znova od nového `cislo`.
2. **`zmazane`** sú záznamy, ktoré zmazal program, aj tie, ktoré server zmazal sám po 90 dňoch bez obnovenia. Vlastný záznam zmazaný serverom nahraj znova pod tým istým menom s vyšším poradím.
3. **Načítanie všetkého.** Začína sa od `od=0`, pri novom programe alebo keď príde `nacitaj_vsetko: true` (vtedy je `cislo` 0 a `dalsie` true). Ku **každej** strane načítania pridaj `vsetko=1`, teda `/zmeny?od=<N>&vsetko=1`. Mená, ktoré prídu, si zapisuj. Pri `dalsie: false` odstráň cudzie záznamy, ktoré neprišli, a ďalej sa pýtaj už bez `vsetko=1`.
   - Bez `vsetko=1` by sa načítanie domácnosti s viac ako jednou stranou mohlo začínať stále odznova.
   - Vlastný záznam, ktorý neprišiel alebo prišiel s nižším poradím, než má program, nahraj znova s vyšším. Údaje v počítači sa nikdy nemažú.
4. `nacitaj_vsetko` príde, keď je `od` staršie, než si server pamätá zmazané mená, alebo vyššie, než server pozná (databáza sa vrátila zo zálohy).

## Spoločné odpovede

| Stav | Kód | Význam |
|---|---|---|
| 404 | `nenajdene` | neplatný alebo chýbajúci prístup, neznáma adresa; vždy rovnaká odpoveď |
| 410 | `zrusena` | domácnosť bola zrušená; synchronizáciu vypnúť a povedať to človeku |
| 429 | `prirychlo` | viac než asi 300 volaní za minútu; počkať podľa `Retry-After` |
| 503 | `nedostupne` | porucha; skúsiť neskôr |
| 429 bez JSON | | minutý denný limit celého účtu, odpovedá Cloudflare; správať sa ako pri 503 |

Pri 429, 503 a bez spojenia program predlžuje odstup najviac na 30 minút. Pri žiadnej chybe nemaže údaje v počítači.

## Skúšky

- **Vzory** sú v `test/vzory/sifrovanie.json`, nezmenená kópia od ORCHIDEY. Služba prechádza časťami `odvodenie`, `sluzba` a `zapisy`; zlé obaly s dôvodom `tvar` odmietne, dôvody `znacka` a `obsah` server spoznať nemôže.
- **Vzorový čitateľ zmien** (asi 40 riadkov) je trieda `Citatel` v `test/support/vymena.ts`.
- **Miestna služba:** `pnpm exec wrangler dev` s tajomstvom `ZAKLADACI_KOD` v súbore `.dev.vars` (súbor nikdy do repozitára).
