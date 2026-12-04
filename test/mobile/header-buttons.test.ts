// Ephemeral port - Header button visibility (real-browser E2E).
//
// Companion to the CI static guard (test/mobile-header-buttons-policy.test.ts).
// Renders the real app and asserts ACTUAL computed visibility, catching CSS/layout
// regressions the static parser can't see. Two behaviours are covered:
//   1. The minimal phone header hides the settings gear + lifecycle log.
//   2. The attachments button (COD-39) is OPT-IN — default-hidden everywhere, shown
//      only when App Settings → Display → "Attachments Button" is enabled. It first
//      shipped always-visible (mobile, then desktop), which is the regression here.
import { describe, it, beforeAll, afterAll } from 'vitest';
import type { WebServer } from '../../src/web/server.js';
import { createTestServer, stopTestServer } from './helpers/server.js';
import { createDevicePage, closeAllBrowsers } from './helpers/browser.js';
import { assertHidden, assertVisible } from './helpers/assertions.js';
import { DEVICE_REGISTRY, REPRESENTATIVE_DEVICES } from './devices.js';
import { createDeviceContext } from './helpers/browser.js';
import { WAIT } from './helpers/constants.js';

let baseUrl: string;

describe('Header button visibility (E2E)', () => {
  let server: WebServer;

  beforeAll(async () => {
    server = await createTestServer();
    baseUrl = `http://localhost:${server.boundPort}`;
  });

  afterAll(async () => {
    await closeAllBrowsers();
    await stopTestServer(server);
  });

  it('hides the settings gear + lifecycle log on a standard phone (iPhone 14 Pro)', async () => {
    const { page } = await createDevicePage(REPRESENTATIVE_DEVICES['standard-phone'], baseUrl);
    await page.waitForTimeout(WAIT.PAGE_SETTLE);
    await assertHidden(page, '.btn-icon-header.btn-settings');
    await assertHidden(page, '.btn-icon-header.btn-lifecycle-log');
  });

  it('keeps the opt-in attachments button HIDDEN by default on a desktop-class viewport', async () => {
    const { page } = await createDevicePage(REPRESENTATIVE_DEVICES['large-tablet'], baseUrl);
    await page.waitForTimeout(WAIT.PAGE_SETTLE);
    await assertHidden(page, '#attachmentsHistoryBtn');
  });

  it('shows the attachments button once the setting is enabled', async () => {
    const { page } = await createDevicePage(REPRESENTATIVE_DEVICES['large-tablet'], baseUrl);
    // Desktop-class devices use the non-mobile settings blob.
    await page.evaluate(() => {
      const cur = JSON.parse(localStorage.getItem('codeman-app-settings') || '{}');
      cur.showAttachmentsButton = true;
      localStorage.setItem('codeman-app-settings', JSON.stringify(cur));
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(WAIT.PAGE_SETTLE);
    await assertVisible(page, '#attachmentsHistoryBtn');
  });

  // Q1 (9), variant c: the Plan Board button is on the phone header while the board is on. jsdom has no layout, so the room at 360 px is
  // proved here, in a real browser (Regel 18: no weaker test): the button is shown, nothing overflows, the header does not wrap.
  describe('Plan Board button on a 360 px phone', () => {
    const phone360 = DEVICE_REGISTRY.find((d) => d.name === 'Galaxy S20')!;

    async function mass(eintrag: string | null) {
      const context = await createDeviceContext(phone360);
      const page = await context.newPage();
      if (eintrag !== null) await page.addInitScript((v) => localStorage.setItem('codeman-board-enabled', v), eintrag);
      await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(WAIT.PAGE_SETTLE);
      const m = await page.evaluate(() => {
        const kopf = document.querySelector('header.header') as HTMLElement;
        const rechts = document.getElementById('headerRight') as HTMLElement;
        const knopf = document.getElementById('problemBoardBtn') as HTMLElement;
        const sichtbar = [...kopf.querySelectorAll<HTMLElement>('*')].filter((e) => {
          const s = getComputedStyle(e);
          const r = e.getBoundingClientRect();
          return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0;
        });
        const r = knopf.getBoundingClientRect();
        const hr = rechts.getBoundingClientRect();
        const kr = kopf.getBoundingClientRect();
        return {
          breite: window.innerWidth,
          knopfAn: getComputedStyle(knopf).display !== 'none' && r.width > 0,
          knopf: { links: r.left, rechts: r.right, oben: r.top, unten: r.bottom },
          kopfHoehe: kr.height,
          kopfUeberlauf: kopf.scrollWidth > kopf.clientWidth,
          seitenUeberlauf: document.documentElement.scrollWidth > document.documentElement.clientWidth,
          rechtsUeberlauf: rechts.scrollWidth > rechts.clientWidth,
          // Every visible control of the head's right side sits in ONE row: the same vertical centre (a break would stack them).
          zeilen: new Set(
            [...rechts.children]
              .filter((e) => {
                const rr = (e as HTMLElement).getBoundingClientRect();
                return getComputedStyle(e).display !== 'none' && rr.width > 0 && rr.height > 0;
              })
              .map((e) =>
                Math.round(
                  (e as HTMLElement).getBoundingClientRect().top + (e as HTMLElement).getBoundingClientRect().height / 2
                )
              )
          ).size,
          weiteste: Math.max(...sichtbar.map((e) => e.getBoundingClientRect().right)),
          rechterRandRechts: hr.right,
        };
      });
      await context.close();
      return m;
    }

    it('the viewport really is 360 px wide', async () => {
      expect((await mass(null)).breite).toBe(360);
    });

    it('no entry (board on by default): the button is shown, inside the screen, and the head does not wrap or overflow', async () => {
      const m = await mass(null);
      expect(m.knopfAn).toBe(true);
      expect(m.knopf.links).toBeGreaterThanOrEqual(0);
      expect(m.knopf.rechts).toBeLessThanOrEqual(m.breite);
      expect(m.knopf.unten - m.knopf.oben).toBeGreaterThan(0);
      expect(m.kopfUeberlauf).toBe(false);
      expect(m.rechtsUeberlauf).toBe(false);
      expect(m.seitenUeberlauf).toBe(false);
      expect(m.zeilen).toBe(1);
      expect(m.weiteste).toBeLessThanOrEqual(m.breite);
    });

    it('"1": the same; the head is exactly as high as with the board off ("0"): the button costs no row', async () => {
      const an = await mass('1');
      const aus = await mass('0');
      expect(an.knopfAn).toBe(true);
      expect(an.kopfUeberlauf).toBe(false);
      expect(an.seitenUeberlauf).toBe(false);
      expect(an.zeilen).toBe(1);
      expect(an.kopfHoehe).toBe(aus.kopfHoehe);
    });

    it('"0": hidden on the phone too', async () => {
      const m = await mass('0');
      expect(m.knopfAn).toBe(false);
      expect(m.kopfUeberlauf).toBe(false);
      expect(m.zeilen).toBeLessThanOrEqual(1); // nothing else is left in the right of the head: no row at all
    });

    it('the desktop-class viewport: shown by default as well, hidden for "0"', async () => {
      const { page: standard } = await createDevicePage(REPRESENTATIVE_DEVICES['large-tablet'], baseUrl);
      await standard.waitForTimeout(WAIT.PAGE_SETTLE);
      await assertVisible(standard, '#problemBoardBtn');
      const context = await createDeviceContext(REPRESENTATIVE_DEVICES['large-tablet']);
      const page = await context.newPage();
      await page.addInitScript(() => localStorage.setItem('codeman-board-enabled', '0'));
      await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(WAIT.PAGE_SETTLE);
      await assertHidden(page, '#problemBoardBtn');
      await context.close();
    });
  });
});
