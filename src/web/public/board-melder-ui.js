/**
 * @fileoverview "Benachrichtigungen an": a quiet chip in the board's top bar (Joe direkt über BK 39216ec0).
 *
 * The server sends "Board: wartet auf dich" as Web Push (board-melder.ts) to every subscription. This chip
 * only starts the existing subscription (settings-ui.js `subscribeToPush`, which makes the browser ask for
 * permission once); it never asks on load. It is shown while this browser has no subscription and hides
 * once there is one. Where push cannot work (no service worker / PushManager, e.g. iOS outside a home-screen
 * app, or plain http) a click explains why instead. Switching off: settings → notifications.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl, the top bar calls _boardMelderKnopf), settings-ui.js (subscribeToPush,
 *   _swRegistration, _pushSubscription)
 * @loadorder after board-ui.js
 */

Object.assign(CodemanApp.prototype, {
  /** Why push cannot work in this browser, or null when it can. */
  _boardMelderGrund() {
    if (typeof window === 'undefined' || !window.isSecureContext) return 'Benachrichtigungen brauchen HTTPS.';
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || typeof Notification === 'undefined') {
      return 'Dieser Browser kann keine Benachrichtigungen empfangen (iPhone: erst „Zum Home-Bildschirm“).';
    }
    if (Notification.permission === 'denied') {
      return 'Benachrichtigungen sind für diese Seite im Browser blockiert (Website-Einstellungen).';
    }
    return null;
  },

  /** True when this browser already receives the board's notifications. */
  _boardMelderAn() {
    return !!this._pushSubscription && typeof Notification !== 'undefined' && Notification.permission === 'granted';
  },

  /** The chip for the top bar (always built; hidden while notifications are on). */
  _boardMelderKnopf() {
    const k = boardEl('button', 'pb-chip pb-melder', 'Benachrichtigungen an');
    k.type = 'button';
    k.id = 'pbMelder';
    k.title = 'Meldet neue Abnahmen und Entscheidungen, die auf dich warten (gesammelt, höchstens alle 15 Minuten)';
    k.hidden = this._boardMelderAn();
    k.onclick = () => void this._boardMelderEinschalten();
    return k;
  },

  /** Shows or hides the chip (after a subscription changed). */
  _boardMelderAktualisieren() {
    const k = document.getElementById('pbMelder');
    if (k) k.hidden = this._boardMelderAn();
  },

  async _boardMelderEinschalten() {
    const grund = this._boardMelderGrund();
    if (grund) {
      this.showToast?.(grund, 'warning');
      return;
    }
    if (!this._swRegistration) {
      this.showToast?.('Der Service Worker läuft noch nicht. Bitte die Seite neu laden.', 'warning');
      return;
    }
    await this.subscribeToPush();
    this._boardMelderAktualisieren();
  },
});
