/* Two tones for every cover.

   The light is only ever two colours, and they have to be different colours, not
   two shades of one. The first is whatever the cover has most of. The second is the
   strongest colour on it that is clearly something else; when there is none, a
   partner is chosen to suit the first. A black and white cover gets lamplight and
   moonlight.

   Tones.kt in the phone app chooses the same way. */
const Tones = (() => {
  const APART = 60;            // degrees of hue before two colours count as different
  const ENOUGH = 0.05;         // how much of it there must be, against the main colour

  const PARTNER = [            // hue up to → the partner's hue
    [20, 235], [70, 188], [165, 225], [255, 320], [300, 25], [340, 215], [360, 235]
  ];

  const between = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

  function hsv(r, g, b){
    const hi = Math.max(r, g, b), d = hi - Math.min(r, g, b);
    let h = 0;
    if (d) h = hi === r ? ((g - b) / d) % 6 : hi === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [(h * 60 + 360) % 360, hi ? d / hi : 0, hi / 255];
  }
  function rgb(h, s, v){
    const f = n => { const k = (n + h / 60) % 6; return Math.round(255 * v * (1 - s * Math.max(0, Math.min(k, 4 - k, 1)))); };
    return { r: f(5), g: f(3), b: f(1) };
  }
  /** Rich and deep enough to read as light, whatever the cover's own shade was. */
  function light(h, s, v){
    // The eye takes blue and violet for darker than they are, so they get more.
    const low = h > 215 && h < 295 ? 0.76 : 0.64, high = h > 215 && h < 295 ? 0.92 : 0.86;
    return rgb(h, Math.max(s, 0.80), Math.min(high, Math.max(low, v)));
  }

  /** [d] is RGBA bytes, as a canvas hands them over. */
  function pair(d){
    const bins = Array.from({ length: 36 }, () => [0, 0, 0, 0]);     // weight, r, g, b
    let total = 0;
    for (let i = 0; i < d.length; i += 4){
      const [h, s, v] = hsv(d[i], d[i + 1], d[i + 2]);
      if (v < 0.12 || s < 0.15) continue;
      const w = s * Math.sqrt(v), bin = bins[Math.floor(h / 10) % 36];
      bin[0] += w; bin[1] += w * d[i]; bin[2] += w * d[i + 1]; bin[3] += w * d[i + 2];
      total += w;
    }
    // A few stray warm pixels do not make a grey cover a red one.
    if (total < d.length / 4 * 0.012) return [light(34, 0.8, 0.8), light(222, 0.8, 0.8)];

    /** The strongest stretch of colour, three bins wide, that [ok] will have. */
    const strongest = ok => {
      let best = null;
      for (let i = 0; i < 36; i++){
        const near = [bins[(i + 35) % 36], bins[i], bins[(i + 1) % 36]];
        const w = near[0][0] + near[1][0] + near[2][0];
        if (!w || (best && w <= best.w)) continue;
        const [h, s, v] = hsv(...[1, 2, 3].map(k => (near[0][k] + near[1][k] + near[2][k]) / w));
        if (ok(h)) best = { w, h, s, v };
      }
      return best;
    };
    const a = strongest(() => true);
    const b = strongest(h => between(h, a.h) >= APART);
    return [
      light(a.h, a.s, a.v),
      b && b.w >= a.w * ENOUGH ? light(b.h, b.s, b.v)
        : light(PARTNER.find(p => a.h <= p[0])[1], 0.8, 0.76)
    ];
  }
  return { pair, hsv, between };
})();
if (typeof module !== 'undefined') module.exports = Tones;
