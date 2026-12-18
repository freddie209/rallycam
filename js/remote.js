// Scoring from an Apple Watch, AirPods or a Bluetooth remote.
// The iPhone shows "Now Playing" controls for whatever app is playing audio, so during a
// match we play silence and treat the back / forward / play-pause buttons as score buttons.
// The watch then shows the score where the song title normally goes.

let audio = null;
let active = false;
let H = null; // { prev, next, toggle }

// A few seconds of silence as a WAV file, made here so nothing has to be downloaded.
function silence(sec = 5, rate = 8000) {
  const n = sec * rate, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const s = (o, t) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  s(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); s(8, 'WAVE'); s(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  s(36, 'data'); v.setUint32(40, n * 2, true);
  return new Blob([buf], { type: 'audio/wav' });
}

const ms = () => ('mediaSession' in navigator ? navigator.mediaSession : null);
function setHandler(action, fn) { try { ms()?.setActionHandler(action, fn); } catch { } }
const keepPlaying = () => { if (active) audio?.play().catch(() => { }); };

export const remote = {
  supported: !!ms(),
  get active() { return active; },

  // Must be called straight from a tap: iPhones only start sound after one.
  prime() {
    if (!this.supported) return;
    if (!audio) {
      audio = new Audio(URL.createObjectURL(silence()));
      audio.loop = true;
      audio.setAttribute('playsinline', '');
      // Starting the camera or the voice can interrupt the silence; start it again.
      audio.addEventListener('pause', () => setTimeout(keepPlaying, 300));
    }
    audio.play().catch(() => { });
  },

  start(handlers) {
    if (!this.supported) return;
    H = handlers;
    active = true;
    keepPlaying();
    setHandler('previoustrack', () => H?.prev());
    setHandler('nexttrack', () => H?.next());
    // Play and pause both mean "undo"; the silence keeps playing either way.
    setHandler('play', () => { keepPlaying(); H?.toggle(); });
    setHandler('pause', () => { keepPlaying(); H?.toggle(); });
    // Without these the watch can show "skip 10 seconds" instead of back / forward.
    for (const a of ['seekbackward', 'seekforward', 'seekto']) setHandler(a, null);
    try { ms().playbackState = 'playing'; } catch { }
  },

  show(title, artist, album) {
    if (!active || !window.MediaMetadata) return;
    ms().metadata = new MediaMetadata({
      title, artist, album,
      artwork: [{ src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' }],
    });
  },

  stop() {
    active = false;
    H = null;
    audio?.pause();
    for (const a of ['previoustrack', 'nexttrack', 'play', 'pause']) setHandler(a, null);
    try { ms().metadata = null; ms().playbackState = 'none'; } catch { }
  },

  // For testing on a computer, where there is no watch to press.
  press(action) { ({ previoustrack: H?.prev, nexttrack: H?.next, play: H?.toggle, pause: H?.toggle })[action]?.(); },
};
