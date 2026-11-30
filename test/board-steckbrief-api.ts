/**
 * @fileoverview Test helper (G0d, review G0d-1): the profile is read through `_api` (it needs the status), while the
 * older UI tests fake only `_apiJson`. This answers the profile's URL on `_api` from that fake: an answer is status 200,
 * no answer is status 400 (the error line at once, no automatic retry: what the tests meant before). Other URLs
 * still go to the `_api` the test defined, if any.
 */
import { vi } from 'vitest';

export function steckbriefUeberApi(app: any): void {
  const vorher = app._api;
  app._api = vi.fn(async (u: string, o?: unknown) => {
    if (!/\/meilenstein\/[^/?]+$/.test(u)) return vorher ? vorher(u, o) : null;
    const d = await app._apiJson(u, o);
    return d ? { ok: true, status: 200, json: async () => d } : { ok: false, status: 400, json: async () => ({}) };
  });
}
