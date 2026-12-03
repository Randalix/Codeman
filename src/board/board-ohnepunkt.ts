/**
 * @fileoverview Cards that hang at no point (Paket D3, downstream, Randalix fork): a card has a point when its milestone is known
 * (the map's assignment, else its newest `meilenstein` entry) or a VALID relation names a point (`karte:<uuid> bezieht_sich_auf
 * punkt:<key>`, either direction: the one rule `punkteDerKarten` of the history and of "Arbeit jetzt"). Pure; the CLI feeds it the
 * answers of the existing GETs, nothing is linked automatically.
 */

import { punkteDerKarten } from './board-verlauf.js';
import type { Beziehung } from './board-punkte.js';

export interface OhnePunktKarte {
  task: string;
  meilensteinEintrag?: { key: string } | null;
}

/** The tasks of `karten` that hang at no point. `zuordnung`: the project map's task → milestone assignment. */
export function ohnePunkt(
  karten: readonly OhnePunktKarte[],
  zuordnung: Readonly<Record<string, { meilenstein?: string | null } | undefined>>,
  beziehungen: readonly Pick<Beziehung, 'von' | 'nach' | 'herkunft' | 'bestaetigt'>[]
): Set<string> {
  const an = punkteDerKarten(
    beziehungen as Beziehung[],
    karten.map((k) => ({
      task: k.task,
      meilenstein: zuordnung[k.task]?.meilenstein ?? k.meilensteinEintrag?.key ?? null,
    }))
  );
  return new Set(karten.filter((k) => !an.get(k.task)?.size).map((k) => k.task));
}
