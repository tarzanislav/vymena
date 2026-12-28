# Výmena

Malá služba na Cloudflare (Worker a databáza D1), cez ktorú si zariadenia **jednej domácnosti** vymieňajú zašifrované záznamy, aj keď je každé v inej sieti. Prvými používateľmi sú programy **ORCHIDEA** a **Večernica**: odporúčané filmy, označené relácie, čo je pozreté a stiahnuté.

```text
ORCHIDEA ──zašifrované──▶ výmena ◀──zašifrované── Večernica
          ◀──────────────   D1   ──────────────▶
```

Záznamy sa šifrujú už v programe spoločným kľúčom domácnosti. **Server ich nečíta a nevie ich dešifrovať.** Presný opis volaní je v [docs/rozhranie.md](docs/rozhranie.md).

> **Stav:** v prevádzke od 28. 12. 2026 na účte Cloudflare **Sluzby**; programy sa pripájajú postupne.

## Čo vidí a nevidí prevádzkovateľ

| Vidí (v databáze D1) | Nevidí |
|---|---|
| koľko záznamov domácnosť má, ich veľkosť zaokrúhlenú na 4 KiB a čas zápisu | obsah – názvy filmov, stanice, čokoľvek z programov |
| náhodné mená záznamov a ich poradie | kľúč domácnosti – uložený je len odtlačok SHA-256 prístupu |
| či je domácnosť zrušená | mená ľudí a zariadení; adresu IP kód nečíta a neukladá |

**Cloudflare** ako poskytovateľ siete adresu IP a čas každého spojenia technicky vidí. Trvalé záznamy (Workers Logs) sú vypnuté; kód vypisuje len kódy udalostí, napríklad `zaznam_ulozeny`, a vidno ich iba naživo. **Živý záznam v Cloudflare (Live logs) však ukazuje aj celé požiadavky, preto jeho snímku ani výpis nikomu neposielaj.** Prístup a zakladací kód v ňom Cloudflare zakrýva. Databáza je v jurisdikcii EÚ.

**Uchovanie:** posledná verzia záznamu, kým ju program obnovuje. Záznam, ktorý 90 dní nikto neobnovil, sa zmaže a na jeho meno server po ďalších 90 dňoch zabudne. Po zrušení domácnosti ostane len odtlačok jej kľúča, aby sa pod ním už nedalo zapísať, a k nemu časy založenia a zrušenia a počítadlá. Zmazané údaje môže Cloudflare ešte 7 dní držať v zálohe databázy (Time Travel), stále zašifrované.

## Nasadenie krok po kroku (pre vlastníka)

Tlačidlá v Cloudflare a GitHube sa občas premenujú. **Kľúče nikdy neposielaj do chatu, e-mailu ani do repozitára.** Služba patrí do účtu Cloudflare **Sluzby**, nie do účtu Prometea.

1. **Účet:** prihlás sa a vľavo hore prepni na **Sluzby**.
2. **Databáza:** Storage & databases → D1 → **Create Database**, meno `vymena`, **Specify jurisdiction → European Union**. Neskôr sa to nedá zmeniť. Database ID patrí do `wrangler.jsonc` (`database_id`, cez PR).
3. **Zakladací kód** vo Windows PowerShelli. Cestu si uprav, priečinok nesmie byť synchronizovaný; existujúci súbor sa neprepíše:

   ```powershell
   $s = 'D:\KLUCE\vymena-zakladaci.txt'
   if (Test-Path $s) { 'UZ EXISTUJE' } else {
     $b = New-Object byte[] 32
     [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
     [IO.File]::WriteAllText($s, [Convert]::ToBase64String($b).TrimEnd('=').Replace('+', '-').Replace('/', '_'))
     'VYTVORENE'
   }
   ```
4. **Kľúč na nasadzovanie:** účet Sluzby → Settings → Access management → Account API tokens → **Create token**: *Workers Scripts: Edit* a *D1: Edit*, nič viac, platnosť 1 rok.
5. **GitHub:** verejný repozitár, prostredie `produkcia` (Required reviewers: ty; bez obchádzania správcom; len vetva `main`) a v ňom tajomstvá `CLOUDFLARE_API_TOKEN` a `CLOUDFLARE_ACCOUNT_ID`. Pravidlo pre `main`: len cez PR s úspešnou kontrolou **Kontroly**, bez zmazania a prepísania, prázdny zoznam výnimiek.
6. **Nasadenie:** Actions → **Nasadenie** → Run workflow → Review deployments → `produkcia` → Approve. Po každom nasadení skontroluj, že si ho spustil aj schválil ty.
7. **Tajomstvo:** Workers & Pages → `vymena` → Settings → **Add variable**, Key `ZAKLADACI_KOD`, zaškrtnúť **Secret**, hodnota zo súboru z kroku 3. Kým chýba, služba vracia 503.
8. **Skúška:**

   ```powershell
   [Net.ServicePointManager]::SecurityProtocol = 'Tls12'
   $h = @{ 'Zakladaci-Secret' = [IO.File]::ReadAllText('D:\KLUCE\vymena-zakladaci.txt').Trim() }
   Invoke-RestMethod 'https://ADRESA/_stav' -Headers $h
   ```
   Očakávaš prázdny zoznam `domacnosti`. Bez hlavičky musí prísť chyba 404.

## Prevádzka

| Čo | Ako |
|---|---|
| Založiť domácnosť | V prvom programe zadaj zakladací kód. Ďalšie zariadenia sa pripájajú kódom domácnosti. |
| Prehľad | `/_stav` ako v kroku 8: počet záznamov, veľkosť a čas posledného zápisu každej domácnosti. |
| Stratené zariadenie | V programe **Zmazať všetko zo servera** (zruší domácnosť natrvalo) a založ novú. |
| Unikol zakladací kód | Vytvor nový a vymeň `ZAKLADACI_KOD`. Založených domácností sa to nedotkne; v `/_stav` pozri, či nepribudla cudzia. |
| Zrušiť cudziu domácnosť | D1 → `vymena` → Console, `N` je číslo z `/_stav`: `UPDATE domacnosti SET zrusena = unixepoch() * 1000 WHERE cislo = N;` a `DELETE FROM zaznamy WHERE domacnost = N;` |
| Viac domácností | `NAJVIAC_DOMACNOSTI` vo `wrangler.jsonc`, najviac 10. |
| Všetko je 503 | Skontroluj `ZAKLADACI_KOD` a `NAJVIAC_DOMACNOSTI`, potom cloudflarestatus.com. |
| Beh plánovača je neúspešný | Upratovanie zlyhalo a nič nezmenilo, zajtra to skúsi znova. Keď sa to opakuje, pozri stav D1. |
| Po nasadení je horšie | Workers & Pages → `vymena` → Deployments → **Rollback**. |

**Obnova databázy zo zálohy (Time Travel).** Všetko v konzole D1:

1. **Pred obnovou** si zapíš čísla zrušených domácností: `SELECT cislo FROM domacnosti WHERE zrusena IS NOT NULL;`. Staršia záloha by ich oživila, aj s kľúčom strateného počítača.
2. Obnov databázu.
3. Pre každé zapísané číslo spusti oba príkazy z riadka „Zrušiť cudziu domácnosť“.
4. Spusti `UPDATE domacnosti SET zmena = zmena + 1000000, zabudnute = zmena + 1000000;`. Programy potom načítajú všetko nanovo. Bez toho by program, ktorý už videl vyššie čísla, mohol niektoré zmeny vynechať.

## Spotreba a limity

Bezplatný plán dovolí denne 100 000 požiadaviek, 5 miliónov prečítaných a 100 000 zapísaných riadkov D1 **spolu za celý účet**, teda aj s ostatnými službami na ňom (napríklad `orchidea-kanal`), a 10 ms procesora na požiadavku.

| Zariadení s oknom otvoreným celý deň | Požiadaviek denne | Z limitu účtu |
|---|---|---|
| 2 | asi 600 | 0,6 % |
| 12 | asi 3 500 | 3,5 % |

| Limit domácnosti | Hodnota |
|---|---|
| záznam | 131 072 znakov, v praxi 92 KiB obsahu |
| záznamov / spolu | 400 / 25 MB |
| zápisov | 1 000 za deň (UTC), presne |
| volaní | asi 300 za minútu, len približne (počíta sa v pamäti jednej inštancie) |

Prázdna otázka prečíta z databázy jeden riadok. Zápis zapíše najviac 6 riadkov a prečíta asi toľko, koľko má domácnosť záznamov (pri 400 najviac 420). Päť domácností na všetkých stropoch naraz by denne prečítalo asi 2,1 milióna riadkov, desať asi 4,2 milióna. Bežná domácnosť je hlboko pod tým. Povinné denné načítanie všetkého pridá zariadeniu niekoľko požiadaviek, pri plnej domácnosti (25 MB) asi 60.

**Známe obmedzenia.** Kto pozná adresu, vie aj bez kľúča míňať denné požiadavky účtu; uložiť ani prečítať nič nevie a programy medzitým pracujú ďalej so svojimi údajmi. Kto má kľúč domácnosti, môže v nej všetko – aj ju zrušiť. Server môže záznam zatajiť alebo novému zariadeniu dať starší; zmeniť ho nevie. Služba počíta s jednou databázou D1 bez replikácie na čítanie; nezapínaj ju.

## Vývoj

Node.js 24+ a pnpm. Za behu nie je žiadna závislosť.

```text
pnpm install --frozen-lockfile
pnpm run politika     # pravidlá repozitára, nepotrebujú inštaláciu
pnpm run typecheck
pnpm run test         # nad node:sqlite a v lokálnom workerd s D1
```

| Cesta | Účel |
|---|---|
| `src/obsluha.ts` | cesty, overenie a odpovede |
| `src/databaza.ts` | všetko SQL, stropy a strany zmien |
| `src/tvar.ts` | meno, poradie, obal |
| `src/kluce.ts`, `src/nastavenia.ts`, `src/tempo.ts` | kľúče, kontrola nastavení, brzda |
| `migrations/` | schéma databázy; hotová migrácia sa už nemení |
| `test/vzory/` | vzory šifrovania od ORCHIDEY |

Základ prevzatý z [orchidea-kanal](https://github.com/tarzanislav/orchidea-kanal). Bezpečnostnú chybu nahlás neverejne: GitHub → **Security → Report a vulnerability**.

## Licencia

[Apache License 2.0](LICENSE), rovnako ako ORCHIDEA a Večernica.
