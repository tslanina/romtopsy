// The note shown while no file is open (graphics and audio views): how to open one, and that files never leave
// the browser (they are read with the File API and processed locally; nothing is uploaded).

export const PRIVACY_NOTE = 'Files stay on your computer: they are read and processed only in this browser, never uploaded or sent anywhere.';

export const EMPTY_NOTE_HTML = `<div class="empty-note"><span>Open a file or drop it anywhere in the window</span>
  <span class="empty-privacy">${PRIVACY_NOTE}</span></div>`;
