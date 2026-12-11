// Splash (D139): shown on the first start, and again from the logo in the top bar. The logo tile with the version,
// what romtopsy is, a text of the author (placeholder for now), that files never leave the browser, the shared
// "Run Identify automatically" choice, Help and Continue, the license. Esc, a click outside and Continue close it;
// opening a file closes it too. D223: shown at every start, with what's new in this version; the choice "Show only
// when there's a new version" makes it show once per version (the version it was last closed at is kept).

import { logoSvg } from './logo.js';
import { PRIVACY_NOTE } from './empty-note.js';
import { WHATS_NEW } from './whatsnew.js';
import { getPref, setPref, identifyAutorun, setIdentifyAutorun } from './prefs.js';

const SEEN = 'splash-seen';
const SEEN_VERSION = 'splash-version'; // the version the splash was last closed at (D223)
const ONLY_NEW = 'splash-only-new'; // show at the start only after a new version (D223)

/** opts: { version, onClose() } -> { open(), close(), openFirstTime() } */
export function createSplash({ version, onClose }) {
  let el = null;
  let lastFocus = null;

  function close() {
    if (!el) return;
    el.remove();
    el = null;
    setPref(SEEN, true);
    setPref(SEEN_VERSION, version);
    document.removeEventListener('keydown', onKey, true);
    lastFocus?.focus?.();
    onClose?.();
  }

  function onKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  }

  function open() {
    if (el) return;
    lastFocus = document.activeElement;
    el = document.createElement('div');
    el.id = 'splash';
    el.innerHTML = `<div class="splash-card" role="dialog" aria-modal="true" aria-labelledby="splash-title">
      <div class="splash-head">${logoSvg(112, version)}
        <div><h1 id="splash-title">rom<b>topsy</b></h1>
          <p class="splash-tag">A look inside ROMs and other binary data: graphics, code, sound and text, and the tools to
          unscramble, identify and take them apart.</p></div></div>
      <div class="splash-new"><div class="splash-new-head"><b>New in ${WHATS_NEW.version}</b>
        <a href="help.html#changes" target="_blank" rel="noopener" title="Everything each version added (help, opens in a new tab)">All changes →</a></div>
        <ul>${WHATS_NEW.items.map((t) => `<li>${t}</li>`).join('')}</ul></div>
      <p class="splash-text">romtopsy grew out of years of looking at ROMs no emulator could run yet — scrambled arcade
        chips, unknown CPUs, packed graphics. It is the tool I wanted for that work, and it is for anyone who opens a dump
        and asks what is inside: emulator authors, translators, people who repair boards or keep old hardware alive.
        Every way of looking at the data at once, in the browser, with nothing to install.</p>
      <p class="splash-privacy">${PRIVACY_NOTE}</p>
      <label class="splash-auto"><input type="checkbox" class="splash-autorun"><span>Run <b>Identify</b> automatically when a file is opened</span></label>
      <label class="splash-auto"><input type="checkbox" class="splash-onlynew"><span>Show this only when there's a new version</span></label>
      <div class="splash-acts">
        <a class="button" href="help.html" target="_blank" rel="noopener" title="What romtopsy does and how to use it (opens in a new tab)">Help</a>
        <button type="button" class="primary splash-go">Continue</button>
      </div>
      <p class="splash-license muted">Free for any use, personal or commercial: <a href="LICENSE" target="_blank" rel="noopener">Apache License 2.0</a>.
        If you build on romtopsy, keep its <a href="NOTICE" target="_blank" rel="noopener">NOTICE</a>.<br>
        By&nbsp;Tomasz 'dox' Slanina · <a href="https://doxdev.com" target="_blank" rel="noopener">doxdev.com</a> · <a href="https://github.com/tslanina/romtopsy" target="_blank" rel="noopener">source on GitHub</a></p>
    </div>`;
    const auto = el.querySelector('.splash-autorun');
    auto.checked = identifyAutorun();
    auto.addEventListener('change', () => setIdentifyAutorun(auto.checked));
    const onlyNew = el.querySelector('.splash-onlynew');
    onlyNew.checked = getPref(ONLY_NEW, false) === true;
    onlyNew.addEventListener('change', () => setPref(ONLY_NEW, onlyNew.checked));
    el.querySelector('.splash-go').addEventListener('click', close);
    el.addEventListener('pointerdown', (e) => { if (e.target === el) close(); }); // the backdrop
    document.addEventListener('keydown', onKey, true);
    document.body.append(el);
    el.querySelector('.splash-go').focus();
  }

  return {
    open,
    close,
    /** at the start: always, or with "only when there's a new version" once per version (D223) */
    openAtStart() {
      if (getPref(ONLY_NEW, false) !== true || getPref(SEEN_VERSION, '') !== version) open();
    },
    isOpen: () => !!el,
  };
}
