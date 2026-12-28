// Vstupný bod Workera: požiadavky a denný plánovač. Typ Env generuje `wrangler types` (worker-configuration.d.ts);
// tajomstvo v ňom zámerne nie je – môže chýbať a kód s tým počíta (503).
import { obsluz, upratuj } from './obsluha.ts';
import { Tempo } from './tempo.ts';

interface Tajomstva {
  readonly ZAKLADACI_KOD?: string;
}

const tempo = new Tempo();

export default {
  fetch: (ziadost, env) => obsluz(ziadost, { prostredie: env, db: env.DB, tempo, teraz: () => Date.now() }),
  scheduled: (udalost, env) => upratuj(env.DB, udalost.scheduledTime),
} satisfies ExportedHandler<Env & Tajomstva>;
