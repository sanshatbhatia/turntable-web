'use strict';
/* Synced lyrics: finding them, reading them, and three ways of drawing them.

   Every scene is a pure function of the playback position, so pausing, seeking
   and skipping need no special handling: whatever the clock says, that is the
   picture. The Android app's Lyrics.kt and LyricScenes.kt follow this file. */
const Lyrics = (() => {

  /* ------------------------------------------------------------ finding */

  const HOST = 'https://lrclib.net';
  const HEADERS = { 'Lrclib-Client': 'vinyl-lyrics-display/1.0' };
  const TOLERANCE = 2.5;      // seconds; further out is a different recording

  // "(feat. X)", '(From "Film")', "- 2011 Remaster": true of the release, not the song.
  const NOISE = '(?:feat\\.?|ft\\.?|with|from|remaster(?:ed)?|version|edit|live|mono|stereo|deluxe|bonus|explicit|original)';
  const cleanTitle = t => t
    .replace(new RegExp(`\\s*[(\\[][^)\\]]*\\b${NOISE}(?![\\p{L}])[^)\\]]*[)\\]]`, 'giu'), '')
    .replace(new RegExp(`\\s+-\\s+.*\\b${NOISE}(?![\\p{L}]).*$`, 'iu'), '')
    .trim() || t;

  const norm = s => (s || '').normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const splitArtists = s => (s || '').split(/\s*(?:,|;|&|\bfeat\.?|\bft\.?|\sx\s)\s*/i).filter(Boolean);

  class Busy extends Error {
    constructor(seconds){ super('busy'); this.seconds = seconds; }
  }

  async function ask(path, params){
    const url = HOST + path + (params ? '?' + new URLSearchParams(params) : '');
    const r = await fetch(url, { headers: HEADERS, referrerPolicy: 'no-referrer' });
    if (r.status === 404 || r.status === 400) return null;
    if (!r.ok) throw new Busy(Number(r.headers.get('retry-after')) || 30);
    return r.json();
  }

  function pick(list, track){
    const title = norm(cleanTitle(track.title));
    const artists = (track.artists || splitArtists(track.artist)).map(norm).filter(Boolean);
    return (list || [])
      .filter(x => x.hasSyncedLyrics || x.hasWordSync)
      .filter(x => Math.abs(x.duration - track.ms / 1000) <= TOLERANCE)
      .filter(x => norm(cleanTitle(x.trackName)) === title)
      .filter(x => { const a = norm(x.artistName); return artists.some(b => a.includes(b) || b.includes(a)); })
      .sort((x, y) => (y.hasWordSync - x.hasWordSync) ||
        Math.abs(x.duration - track.ms / 1000) - Math.abs(y.duration - track.ms / 1000))[0];
  }

  /** Resolves to an array of lines, or null when the song has no timed lyrics. */
  async function find(track){
    const artists = track.artists || splitArtists(track.artist);
    const exact = await ask('/api/get', {
      track_name: track.title, artist_name: artists[0] || track.artist,
      album_name: track.album || '', duration: Math.round(track.ms / 1000)
    });
    if (exact && exact.hasWordSync) return read(exact);

    // Somebody may have timed another copy of the same recording word by word. And
    // a copy marked instrumental is not the last word: film songs are often listed
    // under the composer first, with the words filed under the singer.
    const title = cleanTitle(track.title);
    let best = pick(await ask('/api/v2/search', { track_name: title, artist_name: artists[0] || '' }), track);
    if (!best && !(exact && exact.syncedLyrics))
      best = pick(await ask('/api/v2/search', { track_name: title }), track);

    if (best && (best.hasWordSync || !(exact && exact.syncedLyrics))){
      const full = await ask('/api/get/' + best.id);
      const lines = full && read(full);
      if (lines) return lines;
    }
    return exact ? read(exact) : null;
  }

  /* ------------------------------------------------------------ reading */

  const CJK = /[\u3040-\u30ff\u3400-\u9fff]/;
  const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/;

  function read(record){
    const lines = tidy(record.hasWordSync ? parseLyricsfile(record.lyricsfile || '') : []);
    if (lines.length) return lines;
    const plain = tidy(parseLrc(record.syncedLyrics || ''));
    return plain.length ? plain : null;
  }

  function unquote(v){
    v = v.trim();
    if (v.length > 1 && v[0] === "'" && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'");
    if (v.length > 1 && v[0] === '"' && v.endsWith('"')){ try { return JSON.parse(v); } catch { return v.slice(1, -1); } }
    return v;
  }

  /** The one corner of YAML a lyricsfile uses: a list of lines, each with a list of words. */
  function parseLyricsfile(text){
    const lines = [];
    let inside = false, line = null, word = null;
    for (const raw of text.split(/\r?\n/)){
      if (/^lines:/.test(raw)){ inside = true; continue; }
      if (!inside) continue;
      if (/^[^\s-]/.test(raw)) break;                  // the next top-level section
      const m = /^(\s*)(- )?([a-z_]+):(?:\s(.*))?$/.exec(raw);
      if (!m) continue;
      const depth = m[1].length + (m[2] ? 2 : 0);
      if (m[2] && depth === 2){ line = { text:'', start:NaN, end:NaN, words:[] }; lines.push(line); word = null; }
      else if (m[2] && depth === 4 && line){ word = { text:'', start:NaN, end:NaN }; line.words.push(word); }
      const target = depth === 4 ? word : line;
      if (!target) continue;
      if (m[3] === 'text') target.text = unquote(m[4] || '');
      else if (m[3] === 'start_ms') target.start = Number(m[4]);
      else if (m[3] === 'end_ms') target.end = Number(m[4]);
    }
    return lines;
  }

  function parseLrc(text){
    const lines = [];
    for (const raw of text.split(/\r?\n/)){
      const stamps = [...raw.matchAll(/\[(\d+):(\d+(?:[.:]\d+)?)\]/g)];
      if (!stamps.length) continue;
      const body = raw.replace(/\[[^\]]*\]/g, '').replace(/<\d+:\d+(?:\.\d+)?>/g, '').trim();
      for (const s of stamps)
        lines.push({ text: body, start: Math.round((+s[1] * 60 + parseFloat(s[2].replace(':', '.'))) * 1000), end: NaN, words: [] });
    }
    return lines;
  }

  /** Orders the lines, closes their ends, and makes sure every word has a time. */
  function tidy(raw){
    const all = raw.filter(l => Number.isFinite(l.start)).sort((a, b) => a.start - b.start);
    const out = [];
    all.forEach((l, i) => {
      const text = l.text.trim().replace(/\s+/g, ' ');
      if (!/[\p{L}\p{N}]/u.test(text)) return;          // a rest, or a lone ♪
      const next = i + 1 < all.length ? all[i + 1].start : l.start + 6000;
      const end = Math.max(l.start + 200, Math.min(Number.isFinite(l.end) && l.end > l.start ? l.end : next, next));
      const words = timedWords(l, text, end) || guessWords(text, l.start, end);
      out.push({ text, start: l.start, end, words, rtl: RTL.test(text) });
    });
    return out;
  }

  function timedWords(l, text, end){
    const parts = l.words.filter(w => Number.isFinite(w.start) && w.text.trim());
    if (!parts.length) return null;
    const flat = s => s.replace(/\s+/g, '');
    if (flat(parts.map(p => p.text).join('')) !== flat(text)) return null;    // misread: do not trust it
    // Some files time syllables. Join them back up, unless the script has no spaces.
    const spaced = parts.map(p => p.text).join('').trim().replace(/\s+/g, ' ') === text;
    const words = [];
    let open = false;
    for (const p of parts){
      if (open) words[words.length - 1].text += p.text.trim();
      else words.push({ text: p.text.trim(), start: p.start, end: NaN });
      open = spaced && !CJK.test(text) && !/\s$/.test(p.text);
    }
    words.forEach((w, i) => {
      if (i) w.start = Math.max(w.start, words[i - 1].start + 1);
    });
    words.forEach((w, i) => { w.end = i + 1 < words.length ? words[i + 1].start : Math.max(end, w.start + 120); });
    return words;
  }

  /** Only the line is timed, so spread its words over it by length: an estimate. */
  function guessWords(text, start, end){
    let parts = text.split(' ');
    if (CJK.test(text)) parts = parts.flatMap(p => CJK.test(p) ? p.match(/.{1,3}/gu) : [p]);
    const weight = parts.map(p => 2 + p.length);
    const total = weight.reduce((a, b) => a + b, 0);
    const span = Math.min((end - start) * 0.92, total * 95);     // a long gap is a rest, not a slow line
    let at = start;
    return parts.map((p, i) => {
      const from = at;
      at += span * weight[i] / total;
      return { text: p, start: from, end: at };
    });
  }

  /* ------------------------------------------------------------ no words */

  /** For a song without lyrics: lines of empty words, so the scenes have something
      to grow. The same song always gives the same picture. */
  function silent(track){
    let seed = 7;
    for (const ch of track.title + track.ms) seed = (Math.imul(seed, 31) + ch.codePointAt(0)) | 0;
    const rnd = random(seed), until = track.ms || 600000, lines = [];
    for (let at = 500; at < until; at += 1500){
      const start = at, words = [];
      for (let n = 6 + Math.floor(rnd() * 4); n; n--){
        const from = at;
        at += 420 + 560 * rnd();
        words.push({ text: '', size: rnd(), start: from, end: at });
      }
      lines.push({ text: '', start, end: at, words, rtl: false, seed: Math.floor(rnd() * 1e9) });
    }
    return lines;
  }

  /* ------------------------------------------------------------ drawing */

  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const ease = x => 1 - Math.pow(1 - clamp(x), 3);
  const FACE = "Archivo,'Helvetica Neue',Arial,'Nirmala UI','Segoe UI',sans-serif";

  /** Beside the deck the type stops at a set size; with the screen to itself it may grow. */
  const roomy = (w, h, size) => Math.max(size, Math.min(w / 26, h / 12));

  /** The same number for the same line every time, so nothing jumps on a redraw. */
  function random(seed){
    let a = (seed * 2654435761 + 1013904223) >>> 0;
    return () => {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** Index of the last entry that has started, or -1. */
  function current(list, pos){
    let lo = 0, hi = list.length - 1, at = -1;
    while (lo <= hi){
      const mid = (lo + hi) >> 1;
      if (list[mid].start <= pos){ at = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return at;
  }

  function glow(c, x, y, r, rgb, alpha){
    const g = c.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(${rgb},${alpha})`);
    g.addColorStop(0.35, `rgba(${rgb},${alpha * 0.32})`);
    g.addColorStop(1, `rgba(${rgb},0)`);
    c.fillStyle = g;
    c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill();
  }

  /** A four-pointed star with waisted sides. */
  function sparkle(c, x, y, r){
    const k = r * 0.16;
    c.beginPath();
    c.moveTo(x, y - r);
    c.quadraticCurveTo(x + k, y - k, x + r, y);
    c.quadraticCurveTo(x + k, y + k, x, y + r);
    c.quadraticCurveTo(x - k, y + k, x - r, y);
    c.quadraticCurveTo(x - k, y - k, x, y - r);
    c.fill();
  }

  /* --- constellation: each line is a chart, each word a star on it --- */

  /* Real constellations as they look from the ground, flattened from star positions and
     brightness (J2000): name | x,y,magnitude x 10, in the order they light | links. */
  const SKY = `
Triangulum|962,1000,34 303,0,30 0,207,40|0-1 1-2 0-2
Aries|0,0,36 746,321,20 976,524,26 1000,643,39|0-1 1-2 2-3
Crux|347,0,16 437,1000,8 0,443,13 694,283,28|0-1 2-3
Libra|0,345,39 280,0,26 676,422,28 470,1000,33|0-1 1-2 2-3 0-2
Cassiopeia|0,0,34 224,314,27 513,288,22 695,616,22 1000,366,23|0-1 1-2 2-3 3-4
Lyra|726,0,0 479,197,43 304,894,35 0,1000,32 162,313,43|0-1 1-2 2-3 3-4 1-4
Delphinus|677,1000,40 452,316,36 347,45,38 0,0,39 158,219,44|0-1 1-2 2-3 3-4 1-4
Corvus|722,1000,40 678,742,30 524,122,26 113,0,29 0,840,26|0-1 1-2 2-3 3-4 1-4
Auriga|470,0,1 37,52,19 0,494,26 387,1000,17 735,720,27|0-1 1-2 2-3 3-4 0-4
Cancer|155,0,40 192,375,47 174,545,39 0,865,43 531,1000,35|0-1 1-2 2-3 2-4
Andromeda|1000,602,21 702,547,33 425,341,21 0,0,21 539,218,39 597,105,45|0-1 1-2 2-3 2-4 4-5
Canis Major|1000,102,20 622,0,-15 322,504,30 239,687,18 0,903,24 395,868,15|0-1 1-2 2-3 3-4 3-5
Corona Borealis|840,0,41 1000,304,37 802,637,22 556,696,38 345,726,46 102,611,41 0,201,50|0-1 1-2 2-3 3-4 4-5 5-6
The Plough|0,480,19 201,296,22 377,282,18 593,248,33 726,374,24 1000,206,24 926,0,18|0-1 1-2 2-3 3-4 4-5 5-6 3-6
Ursa Minor|97,0,20 28,201,44 0,448,42 114,688,43 308,858,21 214,1000,30 6,789,50|0-1 1-2 2-3 3-4 4-5 5-6 3-6
Bootes|830,1000,27 598,976,0 286,617,24 0,315,35 151,0,35 413,104,30 418,467,36|0-1 1-2 2-3 3-4 4-5 5-6 1-6
Pegasus|1000,531,24 826,644,35 610,523,34 454,404,25 463,53,24 72,0,21 0,383,28|0-1 1-2 2-3 3-4 4-5 5-6 3-6
Virgo|1000,352,36 718,447,39 509,477,27 95,853,10 375,291,34 314,0,28 0,444,34|0-1 1-2 2-3 2-4 4-5 4-6
Aquila|865,0,30 335,177,27 276,269,8 215,399,37 0,783,32 608,575,34 866,1000,34|0-1 1-2 2-3 3-4 2-5 5-6
Orion|253,0,34 0,128,5 380,183,16 294,522,22 239,567,17 182,605,18 94,1000,21 515,925,1|0-1 0-2 1-2 2-3 3-4 4-5 1-5 5-6 6-7 3-7
Taurus|0,317,30 625,543,9 701,570,34 794,579,37 1000,708,35 759,497,38 699,427,35 140,0,17|0-1 1-2 2-3 3-4 3-5 5-6 6-7
Cygnus|334,285,13 472,503,22 690,718,39 943,1000,31 752,290,29 828,0,38 257,757,25 0,887,32|0-1 1-2 2-3 1-4 4-5 1-6 6-7
Sagittarius|1000,392,30 756,334,27 651,0,28 353,116,32 191,68,20 0,180,33 80,342,26 694,673,18|0-1 1-2 2-3 1-3 3-4 4-5 5-6 3-6 6-7 1-7 0-7
Leo|1000,73,30 941,0,39 759,97,34 736,219,20 841,322,35 837,485,14 293,361,33 0,368,21 304,187,26|0-1 1-2 2-3 3-4 4-5 5-6 6-7 7-8 6-8 3-8
Capricornus|1000,0,36 961,103,31 667,577,41 605,652,41 237,446,37 0,165,29 79,186,37 277,186,43 457,203,41|0-1 1-2 2-3 3-4 4-5 5-6 6-7 7-8 1-8
Gemini|1000,447,33 908,454,29 667,338,30 370,91,44 128,0,16 0,181,11 98,244,41 263,492,35 444,564,38 753,763,19|0-1 1-2 2-3 3-4 4-5 5-6 6-7 7-8 8-9
Perseus|479,0,38 405,108,29 286,264,18 158,347,30 25,660,29 0,834,40 29,1000,29 396,467,38 415,627,21 445,714,34|0-1 1-2 2-3 3-4 4-5 5-6 2-7 7-8 8-9
Draco|1000,0,38 916,139,39 843,433,37 656,687,33 524,725,40 438,647,27 302,520,32 184,277,36 0,337,31 96,733,38 36,878,22 155,886,28 166,802,49|0-1 1-2 2-3 3-4 4-5 5-6 6-7 7-8 8-9 9-10 10-11 11-12 9-12
Scorpius|962,279,29 963,127,23 923,0,26 748,238,29 667,270,10 602,345,28 469,602,23 455,763,30 435,948,36 298,991,33 100,1000,19 0,889,30 35,836,24 99,744,16|0-1 1-2 1-3 3-4 4-5 5-6 6-7 7-8 8-9 9-10 10-11 11-12 12-13`.trim().split('\n').map(row => {
    const [name, stars, links] = row.split('|');
    return {
      name, links: links.split(' ').map(l => l.split('-').map(Number)),
      stars: stars.split(' ').map(s => { const [x, y, m] = s.split(',').map(Number); return { x, y, m: m / 10 }; })
    };
  });

  /** The figure turned by [tilt] degrees and fitted to a box, as the night turns it: never mirrored. */
  function turn(figure, tilt, w, h, mx, my){
    const s = Math.sin(tilt * Math.PI / 180), k = Math.cos(tilt * Math.PI / 180);
    const p = figure.stars.map(a => ({ x: a.x * k - a.y * s, y: a.x * s + a.y * k }));
    const xs = p.map(a => a.x), ys = p.map(a => a.y);
    const l = Math.min(...xs), r = Math.max(...xs), t = Math.min(...ys), b = Math.max(...ys);
    const scale = Math.min((w - 2 * mx) / (r - l), (h - 2 * my) / (b - t));
    return { scale, at: p.map(a => ({ x: w / 2 + (a.x - (l + r) / 2) * scale, y: h / 2 + (a.y - (t + b) / 2) * scale })) };
  }

  const bright = (fs, m) => fs * clamp(0.74 - 0.09 * m, 0.34, 0.85);

  /** With no words, a real constellation as large as it goes, close to upright. */
  function bareSky(line, rnd, pool, fs, w, h){
    const figure = pool[Math.floor(rnd() * pool.length)], n = figure.stars.length;
    let best = null;
    for (let tilt = -30; tilt <= 30; tilt += 10){
      const t = turn(figure, tilt, w, h, w * 0.14, h * 0.13);
      t.score = t.scale * (1 - Math.abs(tilt) / 200);
      if (!best || t.score > best.score) best = t;
    }
    const step = (line.end - line.start) / n;
    return { fs, figure, lit: n, stars: best.at.map((p, i) => ({
      ...p, r: bright(fs, figure.stars[i].m), sway: rnd() * 6.28, words: [],
      start: line.start + step * i, end: line.start + step * (i + 1)
    })) };
  }

  const meet = (a, b, pad) => a.l < b.r + pad && b.l < a.r + pad && a.t < b.b + pad && b.t < a.b + pad;
  /** Does the segment p-q touch the box? */
  function crosses(p, q, a){
    let from = 0, to = 1;
    for (const [s, d, lo, hi] of [[p.x, q.x - p.x, a.l, a.r], [p.y, q.y - p.y, a.t, a.b]]){
      if (!d){ if (s < lo || s > hi) return false; continue; }
      const u = (lo - s) / d, v = (hi - s) / d;
      from = Math.max(from, Math.min(u, v)); to = Math.min(to, Math.max(u, v));
    }
    return from < to;
  }

  /** A place beside each star for its words, clear of the others; null if there is none. */
  function label(at, widths, links, fs, w, h, rtl){
    const boxes = [];
    let cost = 0;
    for (let k = 0; k < widths.length; k++){
      const { x, y } = at[k], half = widths[k] / 2, far = fs * 0.8;
      let best = null;
      for (const [cx, cy, bias] of [[x, y - fs * 1.2, 0], [x, y + fs * 1.2, 0.1], [x + far + half, y, 0.3], [x - far - half, y, 0.4]]){
        const box = { l: cx - half, r: cx + half, t: cy - fs * 0.5, b: cy + fs * 0.5, cx, cy };
        if (box.l < 0 || box.r > w || box.t < h * 0.06 || box.b > h * 0.94) continue;
        if (boxes.some(b => meet(box, b, fs * 0.3))) continue;
        if (at.some((s, i) => i !== k && meet(box, { l: s.x, r: s.x, t: s.y, b: s.y }, fs * 0.45))) continue;
        const price = bias + links.filter(([a, b]) => crosses(at[a], at[b], box)).length;
        if (!best || price < best.price) best = { ...box, price };
      }
      if (!best) return null;
      boxes.push(best);
      cost += best.price;
      if (!k) continue;
      // Easier to follow the way it is read, and downwards rather than up.
      const dx = (x - at[k - 1].x) * (rtl ? -1 : 1), dy = y - at[k - 1].y;
      if (dx < 0) cost += 2;
      if (dy < -Math.abs(dx)) cost += 1;
    }
    return { boxes, cost };
  }

  /** A line of words on a real constellation, or null when they do not fit on one. */
  function wordSky(c, line, rnd, pool, size, w, h){
    const count = line.words.length;
    const near = pool.map(figure => ({ figure, off: Math.abs(figure.stars.length - count) + rnd() * 5 }))
      .sort((a, b) => a.off - b.off).slice(0, 6).map(x => x.figure);
    for (const fs of [size, size * 0.86, size * 0.74]){
      if (fs < 11) break;
      c.font = `600 ${fs}px ${FACE}`;
      const space = c.measureText(' ').width, wide = line.words.map(x => c.measureText(x.text).width);
      let best = null;
      for (const figure of near){
        if (best && best.cost < 0.75) break;           // good enough, and keeps them varied
        // More words than stars: neighbours share one.
        const lit = Math.min(count, figure.stars.length);
        if (count > lit * 2) continue;
        const cut = k => Math.round(k * count / lit);
        const widths = [...Array(lit)].map((_, k) => {
          const own = wide.slice(cut(k), cut(k + 1));
          return own.reduce((a, x) => a + x, 0) + space * (own.length - 1);
        });
        for (let tilt = -180; tilt < 180; tilt += 20){
          const t = turn(figure, tilt, w, h, w * 0.12, h * 0.07 + fs * 1.8);
          const placed = label(t.at, widths, figure.links, fs, w, h, line.rtl);
          if (!placed) continue;
          const cost = placed.cost / lit + Math.abs(tilt) / 240;
          if (!best || cost < best.cost) best = { cost, figure, lit, at: t.at, boxes: placed.boxes, widths, cut };
        }
      }
      if (!best) continue;
      const { figure, lit, boxes, widths, cut } = best;
      const last = line.words[count - 1].start;
      return { fs, figure, lit, stars: best.at.map((p, k) => {
        const star = { ...p, r: bright(fs, figure.stars[k].m), sway: rnd() * 6.28, words: [] };
        // Stars left over finish the figure once the words are done.
        if (k >= lit) return { ...star, start: last + 250 + 110 * (k - lit + 1), end: 0 };
        let x = boxes[k].cx - widths[k] / 2;
        for (let i = cut(k); i < cut(k + 1); i++){
          const dx = x + wide[i] / 2 - p.x;
          star.words.push({ ...line.words[i], dx: line.rtl ? 2 * (boxes[k].cx - p.x) - dx : dx, dy: boxes[k].cy - p.y });
          x += wide[i] + space;
        }
        return { ...star, start: star.words[0].start, end: star.words[star.words.length - 1].end };
      }) };
    }
    return null;
  }

  function drawSky(c, { fs, figure, lit, stars }, pos, t, show, rise, ink, tint){
    const p = stars.map(s => ({
      x: s.x + Math.sin(t / 2300 + s.sway) * 1.6, y: s.y + rise + Math.cos(t / 2900 + s.sway) * 1.6
    }));
    c.lineCap = 'round'; c.lineWidth = Math.max(1, fs * 0.055);
    const line = (a, b, f, alpha) => {
      c.strokeStyle = `rgba(${ink},${alpha * show})`;
      c.beginPath(); c.moveTo(a.x, a.y); c.lineTo(a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f); c.stroke();
    };
    for (const [a, b] of figure.links){
      if (stars[a].words.length) line(p[a], p[b], 1, 0.09);         // the shape to come, just visible
      const from = stars[b - 1].start, f = clamp((pos - from) / Math.max(60, stars[b].start - from));
      if (f > 0) line(p[a], p[b], f, b < lit ? 0.40 : 0.20);
    }
    c.font = `600 ${fs}px ${FACE}`; c.textAlign = 'center'; c.textBaseline = 'middle';
    stars.forEach((s, k) => {
      const { x, y } = p[k], strength = k < lit ? 1 : 0.5;
      if (pos < s.start){
        c.fillStyle = `rgba(${ink},${0.22 * show})`;
        c.beginPath(); c.arc(x, y, fs * 0.09, 0, 6.29); c.fill();
        return;
      }
      const on = ease((pos - s.start) / 220), now = pos < s.end, fresh = 1 - clamp((pos - s.start) / 900);
      glow(c, x, y, s.r * (3.2 + 2.2 * fresh), tint, (0.30 + 0.55 * fresh) * show * on * strength);
      c.fillStyle = `rgba(${ink},${(now ? 1 : 0.70) * show * on * strength})`;
      sparkle(c, x, y, s.r * (0.4 + 0.6 * on) * (now ? 1.25 : 1));
      for (const word of s.words){
        const seen = ease((pos - word.start) / 220);
        if (seen <= 0) continue;
        c.fillStyle = `rgba(${ink},${(pos < word.end ? 1 : 0.62) * show * seen})`;
        c.fillText(word.text, x + word.dx, y + word.dy);
      }
    });
  }

  /** With no words to leave room for, a chart can wander over the whole sky. */
  function scatter(line, rnd, fs, w, h){
    const total = line.words.reduce((a, x) => a + 0.5 + x.size, 0) - 0.5 - line.words[0].size;
    const back = rnd() < 0.5;
    let x = 0, side = rnd() < 0.5 ? 1 : -1;
    return line.words.map((word, k) => {
      if (k) x += (0.5 + word.size) / total;
      side = rnd() < 0.75 ? -side : side;
      return {
        x: w * (0.14 + 0.72 * (back ? 1 - x : x)), y: h * (0.5 + side * (0.04 + 0.27 * rnd())),
        r: fs * (0.4 + 0.4 * rnd()), sway: rnd() * 6.28, under: false
      };
    });
  }

  /** Real constellations take turns with invented ones, which also step in when a line
      is too long for a real one. Laid out as they are needed. */
  function layConstellation(c, lines, w, h){
    const done = [];
    return index => done[index] = done[index] || layChart(c, lines[index], index, w, h);
  }

  function layChart(c, line, index, w, h){
    if (index % 2 === 0){
      let seed = line.seed || index + 1;
      for (const ch of line.text) seed = (Math.imul(seed, 31) + ch.codePointAt(0)) | 0;
      const rnd = random(seed), size = clamp(Math.min(w / 17, h / 15), 13, roomy(w, h, 30));
      // Every other real one comes from the other half of the list, so none repeats straight away.
      const pool = SKY.filter((_, k) => k % 2 === index / 2 % 2);
      const real = line.text ? wordSky(c, line, rnd, pool, size, w, h) : bareSky(line, rnd, pool, size, w, h);
      if (real) return real;
    }
    const rnd = random(line.seed || index + 1);
    let fs = clamp(Math.min(w / 17, h / 15), 13, roomy(w, h, 30)), rows, widths;
    if (!line.text) return { fs, stars: scatter(line, rnd, fs, w, h) };
    for (;;){
      c.font = `600 ${fs}px ${FACE}`;
      widths = line.words.map(x => c.measureText(x.text).width);
      rows = []; let row = [], used = 0;
      widths.forEach((ww, i) => {
        const need = ww + fs * 1.7;
        if (row.length && used + need > w * 0.96){ rows.push(row); row = []; used = 0; }
        row.push(i); used += need;
      });
      rows.push(row);
      const fits = rows.length * fs * 4.1 <= h * 0.94 && Math.max(...widths) <= w * 0.9;
      if (fits || fs <= 9) break;
      fs *= 0.9;
    }
    const rowH = Math.min(h * 0.30, h * 0.94 / rows.length);
    const stars = [];
    rows.forEach((ids, r) => {
      const text = ids.reduce((a, i) => a + widths[i], 0);
      const air = Math.min((w * 0.96 - text) / ids.length, fs * 4.2);
      const wide = text + air * ids.length;
      let x = (w - wide) * (r ? 0.4 * rnd() : 0.25 + 0.5 * rnd());
      ids.forEach((i, k) => {
        const cx = x + air / 2 + widths[i] / 2;
        x += widths[i] + air;
        const lift = (k % 2 ? 1 : -1) * rowH * (0.09 + 0.14 * rnd());
        stars.push({
          x: line.rtl ? w - cx : cx,
          y: h / 2 + (r - (rows.length - 1) / 2) * rowH + lift + fs * 0.5,
          r: fs * (0.42 + 0.22 * rnd()), sway: rnd() * 6.28,
          // A wrapped line's link comes down from above, where the word would be.
          under: r > 0 && k === 0
        });
      });
    });
    return { fs, stars };
  }

  function drawConstellation(c, lay, lines, pos, t, ink, tint){
    const at = current(lines, pos + 350);
    if (at + 1 < lines.length) lay(at + 1);        // ready before it is due
    for (const i of [at - 1, at]){
      if (i < 0) continue;
      const line = lines[i], chart = lay(i), { fs, stars } = chart;
      const next = i + 1 < lines.length ? lines[i + 1].start : Infinity;
      const away = clamp((pos - (Math.min(next, line.end + 5000) - 350)) / 500);
      const show = ease((pos - (line.start - 350)) / 500) * (1 - away);
      if (show <= 0) continue;

      const rise = -fs * 1.2 * ease(away);
      if (chart.figure){ drawSky(c, chart, pos, t, show, rise, ink, tint); continue; }
      const p = stars.map(s => ({
        x: s.x + Math.sin(t / 2300 + s.sway) * 1.6,
        y: s.y + rise + Math.cos(t / 2900 + s.sway) * 1.6
      }));
      c.lineCap = 'round';
      c.lineWidth = Math.max(1, fs * 0.055);

      line.words.forEach((word, k) => {
        const on = pos >= word.start;
        const lit = ease((pos - word.start) / 220);
        const now = on && pos < word.end;

        if (k){   // the link reaches this star exactly as its word is sung
          const from = line.words[k - 1].start;
          const f = clamp((pos - from) / Math.max(60, word.start - from));
          if (f > 0){
            const a = p[k - 1], b = p[k];
            c.strokeStyle = `rgba(${ink},${(stars[k].under ? 0.18 : 0.40) * show})`;
            c.beginPath(); c.moveTo(a.x, a.y);
            c.lineTo(a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f); c.stroke();
          }
        }
        if (!on){
          c.fillStyle = `rgba(${ink},${0.22 * show})`;
          c.beginPath(); c.arc(p[k].x, p[k].y, fs * 0.09, 0, 6.29); c.fill();
          return;
        }
        const fresh = 1 - clamp((pos - word.start) / 900);
        glow(c, p[k].x, p[k].y, stars[k].r * (3.2 + 2.2 * fresh), tint, (0.30 + 0.55 * fresh) * show * lit);
        c.fillStyle = `rgba(${ink},${(now ? 1 : 0.70) * show * lit})`;
        sparkle(c, p[k].x, p[k].y, stars[k].r * (0.4 + 0.6 * lit) * (now ? 1.25 : 1));
        c.font = `600 ${fs}px ${FACE}`; c.textAlign = 'center'; c.textBaseline = 'alphabetic';
        c.fillStyle = `rgba(${ink},${(now ? 1 : 0.62) * show * lit})`;
        const drop = fs * 0.3 * (1 - lit);
        c.fillText(word.text, p[k].x, p[k].y + (stars[k].under ? fs * 1.6 - drop : drop - fs * 0.95));
      });
    }
  }

  /* --- branches: one line grows through the song, words sprout from it --- */

  function layBranches(c, lines, w, h){
    const fs = clamp(Math.min(w / 18, h / 16), 13, roomy(w, h, 28));
    c.font = `600 ${fs}px ${FACE}`;
    const nodes = [];
    lines.forEach((line, i) => {
      const rnd = random(line.seed || i + 77), bare = !line.text;
      line.words.forEach((word, k) => {
        const n = nodes.length, width = bare ? fs * 1.6 * word.size : c.measureText(word.text).width;
        // Neighbours sit on opposite sides, so a word only has to clear the one before last.
        let x = n ? nodes[n - 1].x + (bare ? fs * 1.5 + width : fs * 2.5 + (k ? 0 : fs * 2.6)) : 0;
        if (n > 1 && !bare) x = Math.max(x, nodes[n - 2].x + (nodes[n - 2].width + width) / 2 + fs * 1.1);
        nodes.push({
          x, width, text: word.text, start: word.start, end: word.end,
          side: n % 2 ? 1 : -1, reach: h * (0.13 + (bare ? 0.24 : 0.15) * rnd()), lean: (rnd() - 0.5) * fs * 1.4
        });
      });
    });
    return { fs, nodes, w, h };
  }

  function headAt(nodes, pos, w){
    const i = current(nodes, pos);
    const a = i < 0 ? { x: nodes[0].x - w * 0.6, start: Math.min(0, nodes[0].start - 1) } : nodes[i];
    const b = nodes[i + 1];
    if (!b) return a.x + (a.end ? Math.min(w * 0.3, (pos - a.start) * 0.02) : 0);
    return a.x + (b.x - a.x) * clamp((pos - a.start) / Math.max(1, b.start - a.start));
  }

  function drawBranches(c, lay, lines, pos, t, ink, tint){
    const { fs, nodes, w, h } = lay;
    const head = headAt(nodes, pos, w);
    // The camera follows the average of where the tip has been and is going, so
    // it glides even though the tip moves at the speed of the singing.
    let sum = 0;
    for (let d = -900; d <= 900; d += 150) sum += headAt(nodes, pos + d, w);
    const cam = sum / 13 - w * 0.68;
    const bend = x => h * 0.5 + h * 0.065 * (0.6 * Math.sin(x / (fs * 7.3) + t / 6000) + 0.4 * Math.sin(x / (fs * 4.1) + 1.7 - t / 7900));

    c.lineCap = 'round';
    c.strokeStyle = `rgba(${ink},0.72)`; c.lineWidth = Math.max(1.4, fs * 0.09);
    c.beginPath();
    const tip = Math.min(head, cam + w + 20);
    for (let x = cam - 10; x < tip; x += 6) x === cam - 10 ? c.moveTo(x - cam, bend(x)) : c.lineTo(x - cam, bend(x));
    c.lineTo(tip - cam, bend(tip)); c.stroke();

    for (const n of nodes){
      if (n.x < cam - n.width || n.x > cam + w + n.width) continue;
      const grow = ease((pos - (n.start - 160)) / 320);
      if (grow <= 0) continue;
      const lit = ease((pos - n.start) / 200), now = pos >= n.start && pos < n.end;
      const strength = now ? 1 : 0.62;
      const x0 = n.x - cam, y0 = bend(n.x);
      const x1 = x0 + n.lean * grow, y1 = y0 + n.side * n.reach * grow;
      c.strokeStyle = `rgba(${ink},${0.40 * grow})`; c.lineWidth = Math.max(1, fs * 0.055);
      c.beginPath(); c.moveTo(x0, y0);
      c.quadraticCurveTo(x0, y0 + (y1 - y0) * 0.55, x1, y1); c.stroke();
      if (lit <= 0) continue;
      const fresh = 1 - clamp((pos - n.start) / 900);
      glow(c, x1, y1, fs * (1.2 + 0.9 * fresh), tint, (0.32 + 0.5 * fresh) * lit);
      c.fillStyle = `rgba(${ink},${strength * lit})`;
      c.beginPath(); c.arc(x1, y1, fs * (now ? 0.24 : 0.17), 0, 6.29); c.fill();
      c.font = `600 ${fs}px ${FACE}`; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText(n.text, x1, y1 + n.side * fs * 1.05);
    }
    const hx = head - cam, hy = bend(head);
    glow(c, hx, hy, fs * 2.1, tint, 0.85);
    c.fillStyle = `rgba(${ink},1)`;
    c.beginPath(); c.arc(hx, hy, fs * 0.24, 0, 6.29); c.fill();
  }

  /* --- wall: the whole song set as one block of capitals, rising --- */

  function layWall(c, lines, w, h){
    const fs = clamp(Math.min(w / 19, h / 13), 13, roomy(w, h, 32)), lead = fs * 1.32;
    c.font = `700 ${fs}px ${FACE}`;
    const space = c.measureText(' ').width * 1.15;
    const rows = [];
    let y = 0;
    lines.forEach((line, i) => {
      const rnd = random(i + 401);
      let row = [], used = 0;
      const flush = () => {
        if (!row.length) return;
        const natural = used - space, dice = rnd();
        const spread = row.length > 2 && natural > w * 0.42 && dice < 0.5;
        const gap = spread ? space + (w - natural) / (row.length - 1) : space;
        let x = spread || dice < 0.78 ? 0 : w - natural;
        for (const word of row){ word.x = line.rtl ? w - x - word.width : x; x += word.width + gap; }
        rows.push({ y, start: row[0].start, words: row });
        y += lead;
        row = []; used = 0;
      };
      for (const word of line.words){
        const text = word.text.toLocaleUpperCase();
        const squeeze = Math.min(1, w / c.measureText(text).width);
        const width = c.measureText(text).width * squeeze;
        if (row.length && used + width > w) flush();
        // Joined scripts cannot be drawn a letter at a time without falling apart.
        const loose = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{N}\p{P}\p{S}]+$/u.test(text);
        const chars = loose ? [...text] : null;
        row.push({
          text, width, squeeze, start: word.start, end: word.end, chars,
          offsets: chars && chars.map((_, k) => c.measureText(chars.slice(0, k).join('')).width)
        });
        used += width + space;
      }
      flush();
      y += lead * 0.28;                               // a breath between lines
    });
    return { fs, lead, rows, h };
  }

  function drawWall(c, lay, lines, pos, t, ink, tint){
    const { fs, lead, rows, h } = lay;
    const soon = clamp(current(rows, pos + 300), 0, rows.length - 1);
    const before = rows[Math.max(0, soon - 1)], row = rows[soon];
    const pace = clamp((row.start - before.start) * 0.9, 80, 520);
    const f = clamp((pos - (row.start - 300)) / pace);
    const cam = before.y + (row.y - before.y) * (f * f * (3 - 2 * f)) - h * 0.52;

    c.textAlign = 'left'; c.textBaseline = 'middle';
    for (const r of rows){
      const y = r.y - cam;
      if (y < -lead || y > h + lead) continue;
      const age = clamp((pos - r.start) / 14000);
      for (const word of r.words){
        const heard = clamp((pos - word.start) / Math.max(90, Math.min(word.end - word.start, 900)));
        const now = pos >= word.start && pos < word.end;
        const bright = now ? 1 : 0.94 - 0.42 * age;
        c.save();
        c.translate(word.x, y); c.scale(word.squeeze, 1);
        if (now) glow(c, word.width / 2, 0, Math.max(word.width * 0.75, fs * 1.6), tint, 0.34);

        if (heard <= 0){
          c.font = `400 ${fs}px ${FACE}`;
          c.fillStyle = `rgba(${ink},0.24)`; c.fillText(word.text, 0, 0);
        } else if (word.chars && heard < 1){
          word.chars.forEach((ch, k) => {
            const on = clamp(heard * (word.chars.length + 1.5) - k, 0, 1);
            c.font = `${on > 0 ? 700 : 400} ${fs}px ${FACE}`;
            c.fillStyle = `rgba(${ink},${0.24 + (bright - 0.24) * on})`;
            c.fillText(ch, word.offsets[k], on > 0 ? fs * 0.16 * (1 - ease(on)) : 0);
          });
        } else {
          c.font = `700 ${fs}px ${FACE}`;
          if (heard < 1){
            c.fillStyle = `rgba(${ink},0.24)`; c.fillText(word.text, 0, 0);
            c.beginPath();
            const cut = word.width * heard, rtl = RTL.test(word.text);
            c.rect(rtl ? word.width - cut : 0, -lead, cut, lead * 2); c.clip();
          }
          c.fillStyle = `rgba(${ink},${bright})`; c.fillText(word.text, 0, 0);
        }
        c.restore();
      }
    }
  }

  const SCENES = {
    constellation: { lay: layConstellation, draw: drawConstellation },
    branches:      { lay: layBranches,      draw: drawBranches },
    wall:          { lay: layWall,          draw: drawWall }
  };

  /** Keeps a layout until the song, the style or the size changes. */
  function painter(canvas){
    const c = canvas.getContext('2d');
    let key = null, lay = null;
    return (style, lines, pos, ink, tint) => {
      const w = canvas.clientWidth, h = canvas.clientHeight;
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      if (!w || !h) return;
      if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)){
        canvas.width = Math.round(w * ratio); canvas.height = Math.round(h * ratio);
        key = null;
      }
      c.setTransform(ratio, 0, 0, ratio, 0, 0);
      c.clearRect(0, 0, w, h);
      if (!lines || !lines.length) return;
      if (!key || key.lines !== lines || key.style !== style){
        key = { lines, style };
        lay = SCENES[style].lay(c, lines, w, h);
      }
      SCENES[style].draw(c, lay, lines, pos, performance.now(), ink, tint);
    };
  }

  return { find, read, silent, painter, layConstellation, SKY, styles: Object.keys(SCENES), cleanTitle, splitArtists, pick, Busy };
})();

if (typeof module !== 'undefined') module.exports = Lyrics;
