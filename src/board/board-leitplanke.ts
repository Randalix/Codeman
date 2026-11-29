/**
 * @fileoverview Which way a board click came in (downstream, Randalix fork; src/board/).
 *
 * A weak hint, never proof: Codeman answers local calls without a login, so a `curl` to
 * 127.0.0.1 can set every header the board UI sets. The one thing it cannot fake the same way
 * is the peer: through the domain the call comes from the reverse proxy on the Docker bridge,
 * a direct call from loopback. `weg` stores that next to `quelle`; the evening list names it.
 *
 *   peer on the Docker bridge + Host is a domain name  -> 'domain'
 *   anything else (loopback, unknown peer, odd Host)   -> 'lokal' (the weaker side)
 */

export type KlickWeg = 'domain' | 'lokal';

/** `::ffff:172.18.0.3` -> `172.18.0.3`; lowercase; empty for nothing. */
function plainPeer(ip: string | undefined): string {
  const s = (ip ?? '').trim().toLowerCase();
  return s.startsWith('::ffff:') ? s.slice(7) : s;
}

/** 172.16.0.0/12: the range Docker hands its bridge networks (the reverse proxy sits there). */
export function isDockerBridgePeer(ip: string | undefined): boolean {
  const m = /^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(plainPeer(ip));
  if (!m) return false;
  const second = Number(m[1]);
  return second >= 16 && second <= 31;
}

/** A host name with a dot that is not an IP literal and not localhost. Port and brackets ignored. */
export function isDomainHost(host: string | undefined): boolean {
  let h = (host ?? '').trim().toLowerCase();
  if (!h) return false;
  if (h.startsWith('[')) return false; // IPv6 literal
  h = h.replace(/:\d+$/, '');
  if (h === 'localhost' || h.endsWith('.localhost')) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return false;
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(h);
}

/** The click's way in from the socket's real peer and the Host header (not X-Forwarded-*). */
export function klickWeg(peer: string | undefined, host: string | undefined): KlickWeg {
  return isDockerBridgePeer(peer) && isDomainHost(host) ? 'domain' : 'lokal';
}

/** The wording for a click's origin; `rot` marks what Joe should look at twice. */
export function herkunftText(quelle: 'browser-ui' | 'api', weg: KlickWeg | undefined): { text: string; rot: boolean } {
  if (quelle === 'api') return { text: 'direkter API-Aufruf (ohne Board-Kennung)', rot: true };
  if (weg === 'domain') return { text: 'Oberfläche über Domain (Angabe, kein Beweis)', rot: false };
  if (weg === 'lokal') return { text: 'Oberfläche, lokal (Angabe, kein Beweis)', rot: true };
  return { text: 'Board im Browser (Angabe, kein Beweis)', rot: false };
}

/**
 * The rate-limit bucket of a click. Joe's clicks through the domain have a bucket of their own,
 * so a caller on the machine (who can set the board header but not the proxy's peer address)
 * can never use up the budget of Joe's approvals.
 */
export function klickSchluessel(quelle: 'browser-ui' | 'api', weg: KlickWeg): string {
  return `klick:${quelle}:${weg}`;
}
