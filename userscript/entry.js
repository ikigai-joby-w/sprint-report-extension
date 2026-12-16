import { mount } from './mount.js';

GM_registerMenuCommand('Sprint Test Report — open panel', () => {
  const host = document.getElementById('sprint-report-ux-host');
  if (host?.shadowRoot) {
    host.shadowRoot.getElementById('panel')?.classList.add('open');
    return;
  }
  mount();
});

mount().catch((e) => console.error('[Sprint Test Report]', e));