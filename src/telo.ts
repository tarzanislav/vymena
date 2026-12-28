// Čítanie tela s limitom: nikdy sa nenačíta celé telo len preto, aby sa zistilo, že je priveľké.

/** Telo do `najviac` bajtov; dlhšie je `null` a zvyšok sa už nečíta. */
export async function citajTelo(ziadost: Request, najviac: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (Number(ziadost.headers.get('Content-Length') ?? 0) > najviac) return null;
  const telo = new Uint8Array(najviac);
  let dlzka = 0;
  if (ziadost.body) {
    const citac: ReadableStreamDefaultReader<Uint8Array> = ziadost.body.getReader();
    for (;;) {
      const { done, value } = await citac.read();
      if (done) break;
      if (dlzka + value.length > najviac) {
        await citac.cancel();
        return null;
      }
      telo.set(value, dlzka);
      dlzka += value.length;
    }
  }
  return telo.slice(0, dlzka);
}
