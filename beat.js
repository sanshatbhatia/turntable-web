'use strict';
/* Listening to the music, so the light can follow it. Spotify does not give its
   sound to other apps, so there are two ways round that:

   - the microphone, for music playing out loud on any device in the room. The
     browser asks once.
   - this computer's own sound, for headphones. The browser shows its sharing box
     every time; that cannot be remembered or skipped. The picture that comes
     with it is dropped.

   Only loudness is measured. Nothing is recorded, kept or sent. */
const Beat = (() => {
  const BANDS = [[35, 150], [300, 2000], [3500, 11000]];     // kick and bass, voices, cymbals
  const KICK_GAP = 340;   // ms. Never more than three pulses a second, to stay clear of strobing

  let ctx = null, stream = null, node = null, bins = null;
  let peak, level, floor, average, kick, lastKick, lastSound, lastRead, onEnd = null, room = false, loud = 0;

  const supported = !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);

  function follow(source, isRoom){
    stream = source; room = isRoom; floor = null; loud = 0;
    ctx = new AudioContext();
    ctx.resume();
    node = ctx.createAnalyser();
    node.fftSize = 2048;
    node.smoothingTimeConstant = 0;
    // Into the analyser and no further: connecting it to the speakers would echo.
    ctx.createMediaStreamSource(source).connect(node);
    bins = new Float32Array(node.frequencyBinCount);
    peak = [0, 0, 0]; level = [0, 0, 0]; average = 0; kick = 0;
    lastKick = 0; lastSound = performance.now(); lastRead = lastSound;
  }

  function keep(sound, isRoom, ended){
    stop();
    onEnd = ended;
    sound.addEventListener('ended', () => { const f = onEnd; stop(); if (f) f(); });
    follow(new MediaStream([sound]), isRoom);
    return 'on';
  }

  /** Resolves to 'on', 'none' when there is no microphone, or 'no' when declined. */
  async function microphone(ended){
    try {
      // The clean-up meant for calls would strip out exactly the music.
      const got = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
      });
      return keep(got.getAudioTracks()[0], true, ended);
    } catch (e) { return e.name === 'NotFoundError' ? 'none' : 'no'; }
  }

  /** Resolves to 'on', 'silent' when no sound was shared, or 'no' when declined. */
  async function computer(ended){
    let got;
    try {
      got = await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: 'monitor', frameRate: 1 },
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        systemAudio: 'include', monitorTypeSurfaces: 'include', selfBrowserSurface: 'exclude'
      });
    } catch { return 'no'; }
    const sound = got.getAudioTracks()[0];
    got.getVideoTracks().forEach(t => t.stop());
    if (!sound) return 'silent';
    return keep(sound, false, ended);
  }

  function stop(){
    onEnd = null;
    if (stream) stream.getTracks().forEach(t => t.stop());
    if (ctx) ctx.close();
    ctx = stream = node = bins = null;
  }

  /** Bass, voices and highs from 0 to 1, plus the kick. Null when nothing is audible. */
  function read(){
    if (!node) return null;
    const now = performance.now(), dt = Math.min(100, now - lastRead);
    lastRead = now;
    node.getFloatFrequencyData(bins);
    const hz = ctx.sampleRate / node.fftSize;
    const raw = BANDS.map(([from, to]) => {
      let sum = 0;
      const a = Math.max(1, Math.round(from / hz)), b = Math.round(to / hz);
      for (let i = a; i <= b; i++) if (bins[i] > -100) sum += Math.pow(10, bins[i] / 10);
      return Math.sqrt(sum);
    });
    let least = [0.0008, 0.0008, 0.0008];
    if (room){
      // A room is never silent. Its own hush is learned from the quietest moments
      // and taken away, or the light would flicker at a fan. It may only ever take
      // a small share of the music, since a loud song has no quiet moments either.
      floor = floor ? floor.map((f, i) => Math.min(raw[i], f * Math.exp(dt / 15000))) : raw.slice();
      least = [0.0025, 0.0025, 0.0025];
      loud += (Math.max(...raw) - loud) * (1 - Math.exp(-dt / 400));
      if (loud > 0.0014) lastSound = now;
      raw.forEach((v, i) => { raw[i] = Math.max(0, v - Math.min(floor[i] * 1.6, peak[i] * 0.15)); });
    } else if (Math.max(...raw) > 0.0004) lastSound = now;

    raw.forEach((v, i) => {
      // Measured against the song's own recent loudest, so volume does not matter.
      peak[i] = Math.max(v, peak[i] * Math.exp(-dt / 9000), least[i]);
      const want = Math.pow(v / peak[i], 1.3);
      const pace = want > level[i] ? 35 : 240;            // up at once, down gently
      level[i] += (want - level[i]) * (1 - Math.exp(-dt / pace));
    });

    // A kick is bass well above what bass has lately been.
    const bass = raw[0] / peak[0];
    if (bass > 0.42 && bass > average * 1.45 && now - lastKick > KICK_GAP){ kick = 1; lastKick = now; }
    else kick *= Math.exp(-dt / 190);
    average += (bass - average) * (1 - Math.exp(-dt / 420));

    if (now - lastSound > 2500) return null;
    return { bass: level[0], voice: level[1], high: level[2], kick };
  }

  return { supported, microphone, computer, stop, read, get on(){ return !!node; } };
})();
