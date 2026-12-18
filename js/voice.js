// Reads the score out loud with the phone's built-in voice.
const synth = window.speechSynthesis;

export const voice = {
  enabled: true,
  rate: 1,
  voiceURI: '',
  unlocked: false,

  // iPhones only allow speech after a tap, so call this from a button press.
  unlock() {
    if (!synth || this.unlocked) return;
    const u = new SpeechSynthesisUtterance(' ');
    u.volume = 0;
    synth.speak(u);
    this.unlocked = true;
  },

  voices() {
    if (!synth) return [];
    return synth.getVoices().filter(v => v.lang.startsWith('en'));
  },

  say(text, force = false) {
    if (!synth || (!this.enabled && !force) || !text) return;
    synth.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.rate = this.rate;
    const v = this.voices().find(v => v.voiceURI === this.voiceURI);
    if (v) u.voice = v;
    synth.speak(u);
  },
};
