// The help page's script (D203: moved out of help.html, so the Content-Security-Policy can allow only scripts
// from the site itself, with no inline script and no hash to keep up to date).
import { VERSION } from '../version.js';

document.getElementById('help-version').textContent = `version ${VERSION}`;

// the contents: the section in view is marked (the last heading above the top quarter of the window), and the
// list scrolls to keep it visible — the help opens at a page's section from the app's Help button
const links = [...document.querySelectorAll('nav.toc a[href^="#"]')];
const heads = links.map((a) => document.getElementById(a.getAttribute('href').slice(1))).filter(Boolean);
let current = null;
const wide = window.matchMedia('(min-width: 761px)');
function mark() {
  const line = window.innerHeight / 4;
  let h = heads[0];
  for (const x of heads) if (x.getBoundingClientRect().top <= line) h = x;
  if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) h = heads[heads.length - 1];
  if (h === current) return;
  current = h;
  for (const a of links) {
    const on = a.getAttribute('href') === `#${h.id}`;
    a.classList.toggle('on', on);
    // only while the contents stand beside the text (on a phone they are above it: no scrolling back up)
    if (on && wide.matches) a.scrollIntoView({ block: 'nearest' });
  }
}
window.addEventListener('scroll', mark, { passive: true });
window.addEventListener('hashchange', mark);
mark();

// opened at a section (the app's Help button opens the section of its page): a strip says where, and points to
// the overview at the top for someone who has not seen it. It goes on ×, at the top of the page, or once the
// reader has scrolled a screen away from where the help opened.
const bar = document.querySelector('.ctx-bar');
const start = location.hash.length > 1 ? document.getElementById(decodeURIComponent(location.hash.slice(1))) : null;
if (start && start.id !== 'overview' && /^H[23]$/.test(start.tagName)) {
  const link = links.find((a) => a.getAttribute('href') === `#${start.id}`);
  const name = start.textContent.trim();
  bar.querySelector('.ctx-where').innerHTML = link?.classList.contains('sub')
    ? 'Help for the <b></b> page' : '<b></b>';
  bar.querySelector('.ctx-where b').textContent = name;
  bar.hidden = false;
  document.documentElement.classList.add('ctx');
  start.scrollIntoView(); // again, below the strip
  const from = window.scrollY;
  const hide = () => {
    bar.hidden = true;
    document.documentElement.classList.remove('ctx');
    window.removeEventListener('scroll', onScroll);
  };
  const onScroll = () => { if (window.scrollY < 120 || Math.abs(window.scrollY - from) > window.innerHeight) hide(); };
  window.addEventListener('scroll', onScroll, { passive: true });
  bar.querySelector('.ctx-close').addEventListener('click', hide);
}
