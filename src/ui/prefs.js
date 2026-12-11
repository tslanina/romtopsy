// The user's preferences (D139): small settings of the person, not of the work on a file, so they are not in the
// state file or in bookmarks. Kept in localStorage under dview.* (the app's name before D127; the keys stay);
// without localStorage (a private window, blocked site data) the defaults apply and changes last until a reload.

const PREFIX = 'dview.';
const memory = new Map(); // when localStorage throws

export function getPref(name, fallback) {
  try {
    const v = localStorage.getItem(PREFIX + name);
    if (v !== null) return JSON.parse(v);
  } catch {
    if (memory.has(name)) return memory.get(name);
  }
  return memory.has(name) ? memory.get(name) : fallback;
}

export function setPref(name, value) {
  memory.set(name, value);
  try {
    localStorage.setItem(PREFIX + name, JSON.stringify(value));
  } catch {
    // kept in memory only
  }
}

/** Identify runs by itself on new data while its page is shown (D139); the splash and the Identify page share it. */
export const identifyAutorun = () => getPref('identify-autorun', true) === true;
export const setIdentifyAutorun = (on) => setPref('identify-autorun', !!on);
