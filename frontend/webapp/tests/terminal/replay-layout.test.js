import { expect, test } from 'bun:test';
import { openFromUrl, rememberSidebar, restoreSidebar } from '../../public/terminal/js/app/replay-layout.js';

for (const review of [false, true]) {
  test('reloading a session retains the link and sidebar, review=' + review, async () => {
    const url = new URL('https://example.test/terminal/?session=abc&symbol=ignored#chart');
    if (review) url.searchParams.set('review', '1');
    const original = url.href;
    const session = { id: 'abc' };
    const panel = review ? 'objects' : 'order';
    const storage = new Map();
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
      getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value),
    } });
    try {
      for (let i = 0; i < 3; i++) {
        const app = {
          openRight(id) { this.rightOpen = id; },
          startSessionReplay(linked, opts) {
            expect(opts.review).toBe(review);
            this.replay = { session: linked, review, ticketUI: review ? null : {
              show(on) { this.visible = on; },
            } };
            restoreSidebar(this);
          },
        };
        await openFromUrl(app, session, url);
        expect(url.href).toBe(original);
        if (!i) {
          if (review) app.openRight(panel);
          else app.replay.ticketUI.show(true);
          rememberSidebar(app);
        }
        expect(app.replay.ticketUI?.visible ? 'order' : app.rightOpen).toBe(panel);
      }
    } finally {
      if (previous) Object.defineProperty(globalThis, 'sessionStorage', previous);
      else delete globalThis.sessionStorage;
    }
  });
}
