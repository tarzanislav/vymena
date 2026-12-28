-- Služba „výmena“ – základná schéma. Hotovú migráciu už nikdy nemeň, pridaj ďalšiu.
-- Neukladá sa prístupový kľúč domácnosti (len jeho SHA-256), adresa IP ani nič z obsahu okrem samotnej šifry.

CREATE TABLE domacnosti (
  cislo INTEGER NOT NULL PRIMARY KEY,
  -- SHA-256 zo surových 32 bajtov kľúča `pristup`, 64 malých šestnástkových číslic
  odtlacok TEXT NOT NULL UNIQUE CHECK (length(odtlacok) = 64),
  -- časy sú milisekundy od 1970
  zalozena INTEGER NOT NULL,
  -- čas zrušenia; zrušená domácnosť tu ostáva natrvalo, aby sa pod jej kľúčom už nikdy nedalo zapísať
  zrusena INTEGER,
  -- číslo poslednej zmeny; stále rastie a nikdy sa neopakuje
  zmena INTEGER NOT NULL DEFAULT 0 CHECK (zmena >= 0),
  -- najvyššie číslo zmazaného záznamu, na ktorý server už zabudol; kto sa pýta od staršieho, musí načítať všetko
  zabudnute INTEGER NOT NULL DEFAULT 0 CHECK (zabudnute >= 0),
  -- denný strop zápisov: číslo dňa (UTC) a počet zápisov v ňom
  den INTEGER NOT NULL DEFAULT 0,
  zapisov INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE zaznamy (
  id INTEGER NOT NULL PRIMARY KEY,
  domacnost INTEGER NOT NULL REFERENCES domacnosti (cislo),
  meno TEXT NOT NULL CHECK (length(meno) = 22),
  poradie INTEGER NOT NULL CHECK (poradie >= 1),
  -- číslo zmeny, ktorou záznam vznikol, zmenil sa alebo bol zmazaný
  zmena INTEGER NOT NULL,
  -- čas posledného zápisu alebo zmazania
  cas INTEGER NOT NULL,
  -- veľkosť obalu v bajtoch; 0 = zmazaný záznam, ostáva po ňom len meno
  velkost INTEGER NOT NULL CHECK (velkost >= 0),
  -- obal ako base64url; pri zmazanom zázname prázdny
  obal TEXT NOT NULL CHECK ((velkost = 0) = (obal = ''))
) STRICT;

CREATE UNIQUE INDEX zaznamy_meno ON zaznamy (domacnost, meno);
-- Čítanie zmien od čísla N.
CREATE UNIQUE INDEX zaznamy_zmena ON zaznamy (domacnost, zmena);
-- Počet a veľkosť živých záznamov domácnosti bez čítania obalov.
CREATE INDEX zaznamy_miesto ON zaznamy (domacnost, velkost, meno) WHERE velkost > 0;
