// books/shelf.js: the bookshelf at /books/ and the 3D book on each book's own page (#39, #44, #57).
// three.js draws the books at their physical size (inches): each spine is a canvas texture in the cover's
// colour with the title and author printed on it, the binding sets the corners and finish, and the shelf is
// lit with a room environment and a soft sun. Hover pulls a book half out; a click takes it out of the shelf
// and turns its cover to the viewer, where a drag turns it in the hand and its card links to its page. The
// list under the shelf (SiteHTML) is the same books as links, for keyboard, screen readers and no script.
// This file is embedded into the app by scripts/embed-shelf.sh (Sources/Dispatches/Site/BookshelfJS.swift).
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const DEPTH = 11;          // how deep the bottom board is, inches
const SETBACK = 1.5;      // books stand this far back from the board's front edge
const PAD = 0.9;           // margin inside the unit on each side
const PPI = 64;            // spine texture pixels per inch
const SLIDE = 0.5;        // a hovered book slides out this share of its depth (50%)
const YEAR_GAP = 1.5;     // inches of air before the first book of a new year of reading (#40)
// A clicked book leaves the shelf and turns its front cover to the viewer (#44). It is the shelf's own
// mesh that travels: out of its slot first, then forward and round.
const OPEN_W = 6.2;        // the spring that carries a book out and back: its speed (rad/s) …
const OPEN_Z = 0.72;       // … and its damping (1 = no overshoot at all)
const LIFT = 0.9;          // inches the book rises at the middle of its way
const TIP = -0.09;         // radians it tips at the middle of its way
const OPEN_CLEAR = 1.2;   // inches of air between the shelf's spines and the book before it turns
const OPEN_FILL = 0.95;   // the taken-out book and its tabs fill this share of what can be seen of the shelf
const TAB_ROOM = 0.75;    // inches kept free above the book for its sticky tabs
const VIEW_EXTRA = 400;    // screen pixels the canvas reaches above and below the stage, over the page's content (#59, #76)
const BELOW_PX = 110;      // open space under the shelf, screen pixels: room for a book that is being turned
const BOARD_T = 0.4;       // the visible thickness of the shelf board, inches
const SPINE_CLEAR = 0.8;    // inches (2 cm) next to the spine that stay free of sticky tabs
const SIDE_TABS = 0.35;    // the share of a book's sticky tabs that stick out of its long edge, not its top
const SIDE_ROOM = 0.3;     // inches kept free beside a taken-out book for them (0.6 put the card too far off: Alexis)
const ZOOM_MAX = 3;       // a pinch enlarges the taken-out book up to this many times (#55)
const CARD_H = 1.42;      // the card under a taken-out book, inches high
const CARD_SCREEN = 70;   // the card is shown at this many screen pixels per inch, whatever the book's scale
const CARD_PPI = 160;     // card texture pixels per inch
const OPEN_TURN = 0.2;    // radians short of square-on, so the spine still shows at the cover's left
const ease = (t) => t * t * (3 - 2 * t);

// Each cover is loaded ONCE, before the shelf is drawn. Its spine strip and its front face both come from
// that image, so every texture is painted a single time. Swapping textures in after the first frame
// (white spines turning into covers, covers popping in on hover) read as flicker.
function loadCover(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

// The cover's left strip: the spine's background, the cover's first 10 px (full height).
function stripOf(img) {
  try {
    const iw = img.naturalWidth, ih = img.naturalHeight;
    const sw = Math.min(STRIP_PX, iw);
    const strip = canvasOf(sw, ih);
    strip.getContext('2d').drawImage(img, 0, 0, sw, ih, 0, 0, sw, ih);
    return strip;
  } catch (err) {
    return null;   // a cover that can't be read leaves the plain spine
  }
}

// Loads every cover, reporting progress on the loading line. Never waits longer than 20 s.
async function preload(data, loading) {
  const withCover = data.map((b, i) => (b.cover && !b.marker ? i : -1)).filter((i) => i >= 0);
  const assets = new Array(data.length).fill(null);
  let done = 0;
  // The loading line and the thin bar above it (#98).
  const report = () => {
    if (loading.line) loading.line.textContent = `Loading the shelf… ${done} of ${withCover.length}`;
    if (loading.fill) loading.fill.style.width = `${withCover.length ? (100 * done) / withCover.length : 100}%`;
  };
  report();
  const job = Promise.all(withCover.map(async (i) => {
    const img = await loadCover(data[i].cover);
    done++;
    report();
    if (img) assets[i] = { img, strip: stripOf(img), emboss: data[i].emboss ? await loadCover(data[i].emboss) : null };
  }));
  await Promise.race([job, new Promise((r) => setTimeout(r, 20000))]);
  return assets;
}

const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function isDark(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 < 0.55;
}

function facts(b) {
  const approx = b.estimated ? '≈ ' : '';
  const kind = b.binding === 'hardcover' ? 'Hardcover' : 'Paperback';
  return `${kind} · ${approx}${b.pages} pages · ${approx}${fmt(b.width)} × ${fmt(b.height)} in`;
}
function fmt(x) { return (Math.round(x * 100) / 100).toString(); }

function canvasOf(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

// The spine: cover colour, cloth or paper grain, a rounded-spine shading,
// the title near the top and the author near the bottom, both reading top to
// bottom (the US convention). Hardcovers get gilt lettering and head/tail bands.
// Typefaces the spines draw in: serif, sans and display faces that ship with macOS and most systems.
const FACES = [
  'Georgia, serif', '"Times New Roman", serif', 'Baskerville, serif', 'Didot, serif',
  'Futura, "Century Gothic", sans-serif', '"Helvetica Neue", Helvetica, Arial, sans-serif',
  '"Avenir Next", Avenir, sans-serif', '"Gill Sans", "Gill Sans MT", sans-serif',
];
// No bold on a spine (Alexis, #42): light, regular and medium. A face without the weight asked for
// falls back to its nearest lighter or regular cut, so the mix only shows where the face has it.
const WEIGHTS = [300, 400, 500];

// A seeded random generator per book, so its tabs fall in the same places on every build.
function seeded(str) {
  let h = 0;
  for (const ch of str) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  h = h || 1;
  return () => {
    h ^= h << 13; h >>>= 0;
    h ^= h >>> 17;
    h ^= h << 5; h >>>= 0;
    return (h % 10000) / 10000;
  };
}

function hashOf(str) {
  let h = 0;
  for (const ch of str) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h;
}

function styleFor(id, salt) {
  const h = hashOf(id) + salt * 7919;
  return { f: FACES[h % FACES.length], w: WEIGHTS[(h >>> 3) % WEIGHTS.length] };
}

// The spine title as it is printed: before any colon, without series brackets.
function spineTitle(b) {
  return b.title.split(':')[0].replace(/\([^)]*\)/g, '').trim() || b.title;
}

// Type scales with the title's length: short titles are set large, long ones smaller, never cut.
// Width is measured at 10px and scaled, so the size fills the spine length (capped by its width:
// thicker spines take larger letters).
function titleSize(x, b, w, h, style) {
  x.font = `${style.w} 10px ${style.f}`;
  const perPx = x.measureText(spineTitle(b)).width / 10;
  return Math.max(5, Math.min(w * 0.4, (h * (b.author ? 0.66 : 0.84)) / perPx));
}

// Collection name → the title size its spines share (#42): the middle of what its members would take
// on their own. (The smallest was tried: one long title made the whole set's lettering tiny.) A member
// whose title is too long for that size is set smaller, as on a real set.
const SERIES_SIZE = new Map();
function measureSeries(data) {
  const x = canvasOf(8, 8).getContext('2d');
  const sizes = new Map();
  for (const b of data) {
    if (!b.series) continue;
    const w = Math.max(20, Math.round(b.thickness * PPI));
    const fs = titleSize(x, b, w, Math.round(b.height * PPI), styleFor(b.series, 0));
    sizes.set(b.series, (sizes.get(b.series) || []).concat(fs));
  }
  for (const [name, list] of sizes) {
    list.sort((p, q) => p - q);
    SERIES_SIZE.set(name, list[Math.floor(list.length / 2)]);
  }
}

// The spine's background is the cover's first 10 px (left edge, full height), stretched to the spine.
const STRIP_PX = 10;

function paintSpine(c, b, strip) {
  const w = c.width;
  const h = c.height;
  const x = c.getContext('2d');
  const hard = b.binding === 'hardcover';
  // The lettering colour follows the background it sits on: the cover strip once it has loaded.
  let dark = isDark(b.spine);
  if (strip) {
    const one = canvasOf(1, 1);
    const o = one.getContext('2d');
    o.drawImage(strip, 0, 0, 1, 1);
    const d = o.getImageData(0, 0, 1, 1).data;
    dark = (0.299 * d[0] + 0.587 * d[1] + 0.114 * d[2]) / 255 < 0.55;
  }
  const ink = dark ? '#f6f1e4' : '#1d1b17';
  const gilt = hard ? (dark ? '#e7d18f' : '#6b4f1c') : ink;

  if (strip) {
    x.drawImage(strip, 0, 0, w, h);
  } else {
    // Until its cover arrives a spine is plain white, so the shelf shows at once.
    x.fillStyle = b.cover ? '#f3f0e8' : b.spine;
    x.fillRect(0, 0, w, h);
  }
  for (let i = 0; i < (w * h) / 36; i++) {
    x.fillStyle = Math.random() < 0.5 ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.05)';
    x.fillRect(Math.random() * w, Math.random() * h, 1, 1);
  }
  const round = x.createLinearGradient(0, 0, w, 0);
  round.addColorStop(0, 'rgba(0,0,0,0.05)');
  round.addColorStop(0.45, 'rgba(255,255,255,0.03)');
  round.addColorStop(1, 'rgba(0,0,0,0.07)');
  x.fillStyle = round;
  x.fillRect(0, 0, w, h);
  if (hard) {
    x.fillStyle = gilt;
    x.globalAlpha = 0.55;
    x.fillRect(w * 0.12, h * 0.035, w * 0.76, Math.max(1, h * 0.006));
    x.fillRect(w * 0.12, h * 0.965, w * 0.76, Math.max(1, h * 0.006));
    x.globalAlpha = 1;
  }

  // Text runs along the spine: local x is down the spine, local y runs across it.
  x.save();
  x.translate(w, 0);
  x.rotate(Math.PI / 2);
  x.textBaseline = 'middle';
  x.fillStyle = gilt;
  // Each book gets its own face and weight for the title and the author, chosen from its id,
  // so the shelf varies but a rebuild never reshuffles it.
  // The books of a collection (#42) share one style: it is chosen from the collection's name.
  const tStyle = styleFor(b.series || b.id, 0);
  const aStyle = styleFor(b.series || b.id, 1);
  const titleX = w >= 36 ? w * 0.42 : w * 0.5;
  x.textAlign = 'left';
  // The spine carries the title before any colon, without series brackets: 'Making Money: (Discworld Novel 36)' → 'Making Money'.
  const title = spineTitle(b);
  // A collection's titles share one size; only a title too long for it is set smaller.
  const own = titleSize(x, b, w, h, tStyle);
  const fs = b.series && SERIES_SIZE.get(b.series) ? Math.min(own, SERIES_SIZE.get(b.series)) : own;
  x.font = `${tStyle.w} ${fs}px ${tStyle.f}`;
  // Lightly embossed: a pale edge up-left and a dark edge down-right, so the
  // lettering shows on white, pale or busy spines alike.
  const emboss = (text, px, py) => {
    x.save();
    x.fillStyle = 'rgba(255,255,255,0.8)';
    x.fillText(text, px - 1, py - 1);
    x.fillStyle = 'rgba(0,0,0,0.35)';
    x.fillText(text, px + 1, py + 1);
    x.restore();
    x.fillStyle = gilt;
    x.fillText(text, px, py);
  };
  // On a spine wide enough to carry the author, the title sits slightly off centre (0.58 of the
  // width), leaving the author its own lane; centring it was tried and looked worse (Alexis, #41).
  x.textAlign = 'left';
  emboss(title, h * 0.06, w - titleX);
  if (b.author && w >= 36) {
    // The author stays small and never runs into the title: it shrinks to the space left
    // below the title (the title ends by about 0.72 of the spine's length).
    const room = h * 0.94 - h * 0.74;
    let af = Math.max(5, Math.min(w * 0.2, fs * 0.5));
    x.font = `${aStyle.w} ${af}px ${aStyle.f}`;
    while (af > 5 && x.measureText(b.author).width > room) {
      af -= 0.5;
      x.font = `${aStyle.w} ${af}px ${aStyle.f}`;
    }
    x.textAlign = 'right';
    emboss(b.author, h * 0.94, w - w * 0.76);
  }
  x.restore();
  c.relief = wearSpine(x, w, h, b);   // over the lettering: creases and rubbing take the print with them
  return c;
}

// How used a book looks (#47), 0…1, from its highlights: half the books have about 20, one in ten over 120.
function wearOf(b) { return Math.min(1, Math.sqrt((b.highlights || 0) / 280)); }
const WEAR_FROM = 0.2;   // below this a book looks new
// Gloss follows use, second attempt (#49): a paperback that looks new is glossier than the old medium gloss, a
// handled one goes matte. Only the ROUGHNESS changes much. The room's reflection is turned DOWN on the glossy
// end: the first attempt turned it up, and the cover mirrored the room as a pale veil over the print.
function dullOf(b) {
  const k = wearOf(b);
  return k < WEAR_FROM ? 0 : Math.round(((k - WEAR_FROM) / (1 - WEAR_FROM)) * 10) / 10;   // 0 as printed … 1 matte, in tenths
}
const matte = (b, rough) => { const from = b.binding === 'hardcover' ? rough : Math.min(rough, 0.36); return from + (0.97 - from) * dullOf(b); };
const sheen = (b) => (b.binding === 'hardcover' ? 0.5 : 0.3 + 0.2 * dullOf(b));
const RELIEF = 6;      // how deep the creases read in the light (bump scale)

// A rubbed band along one edge of a canvas: paper showing through, strongest at the very edge.
function rub(x, x0, y0, x1, y1, rw, rh, alpha) {
  const g = x.createLinearGradient(x0, y0, x1, y1);
  g.addColorStop(0, `rgba(250,246,236,${alpha})`);
  g.addColorStop(1, 'rgba(250,246,236,0)');
  x.fillStyle = g;
  x.fillRect(Math.min(x0, x1), Math.min(y0, y1), rw, rh);
}

// The folds of a used paperback (#47), shared by the paint and the geometry so they sit in the same place.
// A fold is not a ruled line: it wanders a little on its way up the book, is deeper in some places than in
// others, and often runs only part of the height. Each is described at FOLD_STEPS + 1 heights, bottom to top:
// off = how far it has wandered sideways (inches), dep = how deep it is there (0…1).
const FOLD_STEPS = 24;
function foldPath(rnd, w, wander, partial, far) {
  const off = [], dep = [];
  const from = partial && rnd() < 0.4 ? rnd() * 0.35 : -1, to = partial && rnd() < 0.4 ? 1 - rnd() * 0.35 : 2;
  let o = 0, drift = 0, dd = 0.4 + rnd() * 0.6;
  for (let j = 0; j <= FOLD_STEPS; j++) {
    drift = drift * 0.6 + (rnd() - 0.5) * w * wander;
    o = Math.max(-w * far, Math.min(w * far, o + drift));
    dd = Math.max(0.25, Math.min(1, dd + (rnd() - 0.5) * 0.35));
    const y = j / FOLD_STEPS, fade = Math.max(0, Math.min(1, (y - from) * 9, (to - y) * 9));
    off.push(o);
    dep.push(dd * fade);
  }
  return { off, dep, reach: Math.max(...off.map(Math.abs)) };
}
const spineRadius = (b) => (b.binding === 'hardcover' ? Math.min(0.09, b.thickness * 0.4) : Math.min(0.05, b.thickness * 0.35));
// creasesOf: the reading creases down the spine that have room on its flat, each at x (inches from the
// spine's middle), w inches wide. Remembered per book: the spine's paint and the body both ask.
const CREASES = new Map();
function creasesOf(b) {
  if (CREASES.has(b.id)) return CREASES.get(b.id);
  const k = wearOf(b), out = [];
  if (k >= WEAR_FROM && b.binding !== 'hardcover') {
    const rnd = seeded(b.id + ':creases'), t = b.thickness, flat = t / 2 - spineRadius(b) - 0.005;
    const all = [];
    for (let i = 0, n = Math.round(1 + k * 5); i < n; i++) {
      const w = 0.04 + rnd() * 0.035;
      all.push({ x: (0.14 + rnd() * 0.72 - 0.5) * t, w, a: rnd(), ...foldPath(rnd, w, 0.4, true, 2.4) });
    }
    let reach = -flat;
    for (const cr of all.sort((p, q) => p.x - q.x)) {
      const half = cr.w / 2 + cr.reach;
      if (cr.x - half < reach || cr.x + half > flat) continue;   // no room for it
      out.push(cr);
      reach = cr.x + half + 0.004;
    }
  }
  CREASES.set(b.id, out);
  return out;
}
// hingeOf: where the front cover folds back, z inches from the book's middle (the spine is at +depth/2).
function hingeOf(b) {
  const rnd = seeded(b.id + ':hinge'), w = 0.06;
  return { z: b.width / 2 - (0.035 + rnd() * 0.02) * b.width, w, ...foldPath(rnd, w, 0.16, false, 1) };
}

const foldDepth = (b, w) => w * (0.26 + 0.2 * wearOf(b));

// With use the two outer corners of a paperback (top and bottom, at the edge opposite the spine) wear round
// (#47). The cover takes the knocks from outside, so it is worn further back than the page block under it,
// whose corners then show past it; and neither is a compass-drawn quarter circle: each corner has its own
// reach along the edge (z) and up the edge (y). cornerRound: those reaches in inches, for the pages and for
// the cover, bottom and top. Small: a first version three times this size read as computer graphics.
const ROUNDS = new Map();
function cornerRound(b) {
  if (!ROUNDS.has(b.id)) {
    const k = wearOf(b), rnd = seeded(b.id + ':round'), most = Math.min(b.width, b.height) * 0.07;
    const none = k < WEAR_FROM || b.binding === 'hardcover';
    const one = () => {
      if (none) return { pages: [0, 0], cover: [0, 0], spine: [0, 0] };
      const r = Math.min(most, (0.015 + 0.11 * k) * (0.7 + 0.6 * rnd())), more = 1.6 + 0.9 * rnd();
      const lop = () => 0.8 + 0.45 * rnd();
      // The spine's head and tail stay STRAIGHT: the spine is a glued block, it does not wear round (rounding
      // them was tried on Alexis's word and taken back by him as physically wrong). Only the outer corners do.
      return { pages: [r * lop(), r * lop()], cover: [(r * more + 0.015) * lop(), (r * more + 0.015) * lop()], spine: [0, 0] };
    };
    ROUNDS.set(b.id, { bottom: one(), top: one() });
  }
  return ROUNDS.get(b.id);
}
// How far an edge has drawn in at height v (0 = bottom, 1 = top): the outer edge of the 'pages' or of the
// 'cover', or the 'spine' edge:
// nothing along the edge, a quarter of an ellipse at each worn corner.
function cornerInset(b, v, part) {
  const R = cornerRound(b), y = v * b.height;
  const arc = ([az, ay], e) => (ay > 0 && e < ay ? az * (1 - Math.sqrt(Math.max(0, 1 - ((ay - e) / ay) * ((ay - e) / ay)))) : 0);
  return Math.max(arc(R.bottom[part], y), arc(R.top[part], b.height - y));
}
// The heights a used paperback is built at: the folds' even steps, and closer ones round each worn corner
// (for the pages' rounding and for the cover's).
function levelsOf(b) {
  const R = cornerRound(b), vs = [];
  for (let j = 0; j <= FOLD_STEPS; j++) vs.push(j / FOLD_STEPS);
  for (const part of ['pages', 'cover']) for (let i = 0; i <= 6; i++) {
    const c = 1 - Math.cos((i / 6) * Math.PI / 2);
    if (R.bottom[part][1]) vs.push((R.bottom[part][1] * c) / b.height);
    if (R.top[part][1]) vs.push(1 - (R.top[part][1] * c) / b.height);
  }
  vs.sort((p, q) => p - q);
  return vs.filter((v, i) => !i || v - vs[i - 1] > 1e-4);
}
// A fold's value (off or dep, given at the even steps) at any height.
function foldAt(list, v) {
  const f = Math.max(0, Math.min(FOLD_STEPS, v * FOLD_STEPS)), j = Math.min(FOLD_STEPS - 1, Math.floor(f));
  return list[j] + (list[j + 1] - list[j]) * (f - j);
}
const COVER_T = 0.028;   // a paperback's cover board, inches (a little more than real, so its edge can be seen)

// A used paperback's front cover as its own sheet (#47): it lies on the page block's +x face from the flat
// beside the spine corner to the outer edge, and dips into the hinge fold with the body under it. Its
// picture has holes where the cover is torn or ripped (alpha), so the first page really is underneath.
function coverSheet(b, r) {
  const t = b.thickness, d = b.width, h = b.height, hg = hingeOf(b);
  const hinged = hg.z + hg.w / 2 + hg.reach < d / 2 - r - 0.005;
  const pos = [], uv = [], index = [], COLS = 8;
  let cols = 0;
  const vs = levelsOf(b);
  for (const v of vs) {
    const y = -h / 2 + h * v, hz = hg.z + foldAt(hg.off, v);
    // The sheet starts exactly where the spine's rounded corner ends, at the same height: spine, corner and
    // front cover are one continuous surface, as on a real book (the page block is set back under the sheet,
    // see creasedBlock's `recess`). Standing off the body, or dipping into it, its edge read as a break.
    const row = [[d / 2 - r - cornerInset(b, v, 'spine'), 0]];
    if (hinged) row.push([hz + hg.w / 2, 0], [hz, foldDepth(b, hg.w) * 0.8 * foldAt(hg.dep, v)], [hz - hg.w / 2, 0]);
    const z0 = row[row.length - 1][0], zEnd = -d / 2 + cornerInset(b, v, 'cover');   // the outer edge, drawn in at a worn corner
    for (let i = 1; i <= COLS; i++) row.push([z0 + (zEnd - z0) * (i / COLS), 0]);
    cols = row.length;
    for (const [z, dip] of row) { pos.push(t / 2 - dip, y, z); uv.push((d / 2 - z) / d, v); }
  }
  for (let j = 0; j < vs.length - 1; j++) for (let i = 0; i < cols - 1; i++) {
    const a = j * cols + i, c = a + cols;
    index.push(a, a + 1, c, a + 1, c + 1, c);   // facing +x: z falls along a row, y rises row by row
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(index);
  geo.computeVertexNormals();
  return geo;
}

// The cover as ONE shape round the pages (#47): its cut edge, seen wherever the page block shows. On the top
// and on the bottom a band runs down the front cover, round the spine and up the back cover; on the edge
// opposite the spine a band stands at the front and at the back. Without it the pages ran from edge to edge
// and a book turned in the hand looked as if it had no back cover (Alexis). One mesh per book, a hair
// proud of the page block; it stops where an outer corner has worn round.
function coverEdges(b, r, w, rings, tears, recess = 0, tearEdges = null) {
  const t = b.thickness, d = b.width, h = b.height, eps = 0.004;
  const pos = [], nor = [], index = [];
  const quad = (p, q, n) => {   // p, q: two [outer, inner] pairs of points
    const at = pos.length / 3;
    for (const v of [p[0], p[1], q[0], q[1]]) { pos.push(...v); nor.push(...n); }
    // Wound to face the way its normal says. Left to chance, half the band faced into the book and was lit
    // from behind: that was the DARK band on a white book (Alexis).
    const [a, b2, c] = [p[0], p[1], q[0]];
    const ux = b2[0] - a[0], uy = b2[1] - a[1], uz = b2[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const facing = (uy * vz - uz * vy) * n[0] + (uz * vx - ux * vz) * n[1] + (ux * vy - uy * vx) * n[2];
    if (facing >= 0) index.push(at, at + 1, at + 2, at + 1, at + 3, at + 2);
    else index.push(at, at + 2, at + 1, at + 1, at + 2, at + 3);
  };
  if (rings) {
    // The band follows the body's own outline at the top and at the bottom, into every crease. On the spine
    // and the back the body's surface IS the cover, so the band is the cover's thickness inside it. On the
    // front of a book with a cover sheet the pages are set back by `recess` and the sheet's face stands that
    // far out: there the band is exactly that step, from the sheet's face to the pages. So it is the cover's
    // own cut edge, and where the cover is torn the SAME edge turns down along the tear as a wall (a strip
    // that merely stopped at the tear was "painted over" — Alexis).
    const R = cornerRound(b), tr = tears || { top: [0, 0], bottom: [0, 0] };
    let fore = [t / 2, -t / 2];
    for (const [ring, y, ny, end] of [[rings.top, h / 2 + eps, 1, 'top'], [rings.bottom, -h / 2 - eps, -1, 'bottom']]) {
      const n = ring.length;
      const out = ring.map((p, i) => { const q = ring[(i + 1) % n], dx = q.x - p.x, dz = q.z - p.z, l = Math.hypot(dx, dz) || 1; return [-dz / l, dx / l]; });
      const isFore = (i) => out[i][1] < -0.9 && Math.abs(ring[(i + 1) % n].x - ring[i].x) > t * 0.5;
      const inner = ring.map((p, i) => {
        const a = out[(i - 1 + n) % n], c = out[i];
        let mx = a[0] + c[0], mz = a[1] + c[1];
        const l = Math.hypot(mx, mz) || 1;
        mx /= l; mz /= l;
        const reach = w / Math.max(0.5, mx * c[0] + mz * c[1]);
        // At the two ends of the outer edge the band runs straight out to it.
        if (isFore(i) || isFore((i - 1 + n) % n)) { const s = isFore(i) ? a : c; return [p.x - s[0] * w, p.z - s[1] * w]; }
        return [p.x - mx * reach, p.z - mz * reach];
      });
      const flat = d / 2 - r + 0.001;   // the front cover begins where the spine's corner ends
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        if (isFore(i)) { fore = [ring[i].x, ring[j].x]; continue; }
        const front = out[i][0] > 0.6 && ring[i].z <= flat && ring[j].z <= flat;
        const side = (p, k, z) => (front && recess ? [[p.x + recess, y, z], [p.x, y, z]] : [[p.x, y, z], [inner[k][0], y, inner[k][1]]]);
        let A = side(ring[i], i, ring[i].z), B = side(ring[j], j, ring[j].z);
        if (front) {   // it ends where the front cover ends: at a tear, or where its corner is worn back
          const lim = -d / 2 + Math.max(tr[end][0], R[end].cover[0]);
          if (ring[i].z <= lim && ring[j].z <= lim) continue;
          const cut = (p) => (recess ? [[p.x + recess, y, lim], [p.x, y, lim]] : [[p.x, y, lim], [p.x - w, y, lim]]);
          if (ring[i].z < lim) A = cut(ring[i]);
          if (ring[j].z < lim) B = cut(ring[j]);
        }
        quad(A, B, [0, ny, 0]);
      }
    }
    // Down the outer edge: at the back the band follows the pages; at the front it is the sheet's own edge
    // and follows the sheet's (deeper) worn corners, between a torn top and a torn bottom.
    for (const xo of fore) {
      const sheet = xo > 0 && recess > 0;
      const run = levelsOf(b).map((v) => [-h / 2 + h * v, -d / 2 + cornerInset(b, v, sheet ? 'cover' : 'pages')]);
      const xa = sheet ? xo + recess : xo, xb = sheet ? xo : xo - Math.sign(xo) * w;
      const lo = xo > 0 ? -h / 2 + (sheet ? tr.bottom[1] : Math.max(tr.bottom[1], R.bottom.cover[1])) : -Infinity;
      const hi = xo > 0 ? h / 2 - (sheet ? tr.top[1] : Math.max(tr.top[1], R.top.cover[1])) : Infinity;
      for (let j = 0; j < run.length - 1; j++) {
        if (run[j + 1][0] <= lo || run[j][0] >= hi) continue;
        const a = [Math.max(lo, run[j][0]), run[j][1]], c = [Math.min(hi, run[j + 1][0]), run[j + 1][1]], dy = c[0] - a[0], dz = c[1] - a[1], l = Math.hypot(dy, dz) || 1;
        const nn = [0, dz / l, -dy / l];   // out of the edge: straight back along it, up and back round a top corner
        const at = (pt, x) => [x, pt[0] + nn[1] * eps, pt[1] + nn[2] * eps];
        quad([at(a, xa), at(a, xb)], [at(c, xa), at(c, xb)], nn);
      }
    }
    // Along each tear: the cover's thickness, from its face down to the pages, facing the missing corner.
    if (recess) for (const tear of tearEdges || []) {
      const cy = tear.sy > 0 ? h / 2 : -h / 2, cz = -d / 2;
      for (let j = 0; j < tear.pts.length - 1; j++) {
        const a = tear.pts[j], c = tear.pts[j + 1], dy = c[0] - a[0], dz = c[1] - a[1], l = Math.hypot(dy, dz) || 1;
        let nn = [0, -dz / l, dy / l];
        if (nn[1] * (cy - a[0]) + nn[2] * (cz - a[1]) < 0) nn = [0, -nn[1], -nn[2]];
        quad([[t / 2, a[0], a[1]], [t / 2 - recess, a[0], a[1]]], [[t / 2, c[0], c[1]], [t / 2 - recess, c[0], c[1]]], nn);
      }
    }
  } else {
    // A box with rounded edges: the band lies on the flat of each face, inside the rounding (on the rounding
    // it floated free, and showed as a dark line and a coloured sliver along the top edge).
    // Barely inside it (0.45 r, where the rounding has dropped by a hundredth of the radius): further in, a
    // stripe of page showed outside the band and it read as a drawn frame.
    const k = r * 0.45, T = t / 2 - k, D = d / 2 - k, c = Math.max(0.01, r - k);
    for (const [y, ny] of [[h / 2 + eps, 1], [-h / 2 - eps, -1]]) {
      const line = [[T, -D, -1, 0], [T, D - c, -1, 0]];
      for (let i = 1; i < 6; i++) { const a = (i / 6) * Math.PI / 2; line.push([T - c + c * Math.cos(a), D - c + c * Math.sin(a), -Math.cos(a), -Math.sin(a)]); }
      line.push([T - c, D, 0, -1], [-T + c, D, 0, -1]);
      for (let i = 1; i < 6; i++) { const a = (i / 6) * Math.PI / 2; line.push([-T + c - c * Math.sin(a), D - c + c * Math.cos(a), Math.sin(a), -Math.cos(a)]); }
      line.push([-T, D - c, 1, 0], [-T, -D, 1, 0]);
      const pair = ([x, z, nx, nz]) => [[x, y, z], [x + nx * w, y, z + nz * w]];
      for (let i = 0; i < line.length - 1; i++) quad(pair(line[i]), pair(line[i + 1]), [0, ny, 0]);
    }
    const z = -d / 2 - eps;
    for (const [xo, xi] of [[T, T - w], [-T, -T + w]]) quad([[xo, -h / 2 + k, z], [xi, -h / 2 + k, z]], [[xo, h / 2 - k, z], [xi, h / 2 - k, z]], [0, 0, -1]);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setIndex(index);
  return geo;
}

// The body of a creased paperback: its outline seen from above (thickness × depth, the two spine corners
// rounded) with each fold cut into it as a shallow V, built up slice by slice to the book's height, the
// folds wandering and deepening as foldPath says. So a crease is a real, irregular groove: the light shades
// its walls, it notches the top and bottom edges where it reaches them, and the page block's cut follows it.
// Faces and UVs match the box it replaces: +x front, -x back, +y, -y, +z spine, -z.
function creasedBlock(b, r, recess = 0, plain = false) {
  const t = b.thickness, d = b.width, h = b.height, k = wearOf(b);
  const depth = (w) => foldDepth(b, w);
  const creases = creasesOf(b), hg = hingeOf(b);
  const hinged = !plain && hg.z + hg.w / 2 + hg.reach < d / 2 - r - 0.005;   // a book that looks new has no fold beside its spine
  // The outline at one height (j), clockwise seen from above: along the spine, down the front cover, the outer
  // edge, up the back cover. Every height has the same points, so the slices join up. `fixed` points don't move.
  const vs = levelsOf(b), L = vs.length - 1, rounded = cornerRound(b).top.pages[1] > 0 || cornerRound(b).bottom.pages[1] > 0;
  const outline = (v) => {
    const pts = [];
    const add = (x, z, smooth, fixed) => pts.push({ x, z, smooth: !!smooth, fixed: fixed !== false });
    const sz = d / 2 - cornerInset(b, v, 'spine');   // the spine, drawn in at its worn head and tail
    add(-t / 2 + r, sz, false, !rounded);
    for (const cr of creases) {
      const cx = cr.x + foldAt(cr.off, v);
      add(cx - cr.w / 2, sz, false, false); add(cx, sz - depth(cr.w) * foldAt(cr.dep, v), false, false); add(cx + cr.w / 2, sz, false, false);
    }
    add(t / 2 - r, sz, false, !rounded);
    for (let i = 1; i < 6; i++) { const a = (i / 6) * Math.PI / 2; pts.push({ x: t / 2 - r + r * Math.sin(a), z: sz - r + r * Math.cos(a), smooth: true, fixed: !rounded }); }
    add(t / 2, sz - r, false, !rounded);
    // Under a cover sheet the page block's front is set back by the cover's thickness (`recess`), from the end
    // of the spine corner on: the sheet lies in that step, flush with the corner.
    const fx = t / 2 - recess;
    if (recess) add(fx, sz - r - 0.002, false, !rounded);
    if (hinged) {
      const hz = hg.z + foldAt(hg.off, v);
      add(fx, hz + hg.w / 2, false, false); add(fx - depth(hg.w) * 0.8 * foldAt(hg.dep, v), hz, false, false); add(fx, hz - hg.w / 2, false, false);
    }
    // The outer edge draws in where a corner has worn round (so its two ends move from height to height).
    const zEnd = -d / 2 + cornerInset(b, v, 'pages');
    add(fx, zEnd, false, !rounded);
    add(-t / 2, zEnd, false, !rounded);   // the back cover is folded back less often: it stays flat
    add(-t / 2, sz - r, false, !rounded);
    for (let i = 1; i < 6; i++) { const a = (i / 6) * Math.PI / 2; pts.push({ x: -t / 2 + r - r * Math.cos(a), z: sz - r + r * Math.sin(a), smooth: true, fixed: !rounded }); }
    return pts;
  };
  const rings = vs.map(outline);
  const base = rings[0], n = base.length;
  const yOf = (j) => -h / 2 + h * vs[j];

  const pos = [], nor = [], uv = [], tris = [[], [], [], [], [], []];
  const vert = (x, y, z, nx, ny, nz, u, v) => { pos.push(x, y, z); nor.push(nx, ny, nz); uv.push(u, v); return pos.length / 3 - 1; };
  // The way each stretch of the outline faces, taken from the outline without its folds' wandering.
  const segN = base.map((p, i) => { const q = base[(i + 1) % n], dx = q.x - p.x, dz = q.z - p.z, l = Math.hypot(dx, dz) || 1; return [-dz / l, dx / l]; });
  const faceOf = ([nx, nz]) => (Math.abs(nx) > Math.abs(nz) ? (nx > 0 ? 0 : 1) : (nz > 0 ? 4 : 5));
  const uOf = (f, p) => (f === 0 ? (d / 2 - p.z) / d : f === 1 ? (p.z + d / 2) / d : (p.x + t / 2) / t);   // spine and outer edge alike run with x: on the outer edge that is the SAME way as on the top and bottom, so each sheet's line carries on round the corner (mirrored, the stripes broke there)
  // A triangle is wound so that it faces the way its face does.
  const tri = (f, a, b2, c, out) => {
    const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
    const ux = pos[b2 * 3] - ax, uy = pos[b2 * 3 + 1] - ay, uz = pos[b2 * 3 + 2] - az;
    const vx = pos[c * 3] - ax, vy = pos[c * 3 + 1] - ay, vz = pos[c * 3 + 2] - az;
    const dot = (uy * vz - uz * vy) * out[0] + (uz * vx - ux * vz) * out[1] + (ux * vy - uy * vx) * out[2];
    if (dot >= 0) tris[f].push(a, b2, c); else tris[f].push(a, c, b2);
  };
  // The walls. A stretch between two fixed points is one quad over the whole height; a stretch that touches
  // a fold is built slice by slice, each piece flat with its own normal (the small facets are the crease).
  for (let i = 0; i < n; i++) {
    const i2 = (i + 1) % n, sn = segN[i], f = faceOf(sn);
    const still = base[i].fixed && base[i2].fixed;
    const cornerN = (j) => {
      if (!base[j].smooth) return sn;
      const o = segN[(j - 1 + n) % n], m = segN[j], l = Math.hypot(o[0] + m[0], o[1] + m[1]) || 1;
      return [(o[0] + m[0]) / l, (o[1] + m[1]) / l];
    };
    for (let j = 0; j < L; j += still ? L : 1) {
      const j2 = still ? L : j + 1;
      const p0 = rings[j][i], q0 = rings[j][i2], p1 = rings[j2][i], q1 = rings[j2][i2], y0 = yOf(j), y1 = yOf(j2);
      // Each end's normal: across the rounded spine corner the shared, smooth one; anywhere else on a
      // piece that changes with height, the piece's own (across its two diagonals, turned outward).
      let np = [cornerN(i)[0], 0, cornerN(i)[1]], nq = [cornerN(i2)[0], 0, cornerN(i2)[1]];
      if (!still) {
        const ax = q1.x - p0.x, ay = y1 - y0, az = q1.z - p0.z, bx = p1.x - q0.x, by = y1 - y0, bz = p1.z - q0.z;
        let nx = ay * bz - az * by, nyy = az * bx - ax * bz, nz = ax * by - ay * bx;
        const l = Math.hypot(nx, nyy, nz) || 1, flip = nx * sn[0] + nz * sn[1] < 0 ? -1 : 1;
        const own = [nx * flip / l, nyy * flip / l, nz * flip / l];
        if (!base[i].smooth) np = own;
        if (!base[i2].smooth) nq = own;
      }
      const a = vert(p0.x, y0, p0.z, np[0], np[1], np[2], uOf(f, p0), vs[j]), b2 = vert(q0.x, y0, q0.z, nq[0], nq[1], nq[2], uOf(f, q0), vs[j]);
      const c = vert(q1.x, y1, q1.z, nq[0], nq[1], nq[2], uOf(f, q1), vs[j2]), e = vert(p1.x, y1, p1.z, np[0], np[1], np[2], uOf(f, p1), vs[j2]);
      tri(f, a, b2, c, [sn[0], 0, sn[1]]);
      tri(f, a, c, e, [sn[0], 0, sn[1]]);
    }
  }
  // The top and the bottom: the outline at that height, so the page block's cut follows every fold that reaches it.
  for (const [f, j, ny] of [[2, L, 1], [3, 0, -1]]) {
    const ring = rings[j];
    const flat = THREE.ShapeUtils.triangulateShape(ring.map((p) => new THREE.Vector2(p.x, p.z)), []);
    const at = ring.map((p) => vert(p.x, yOf(j), p.z, 0, ny, 0, (p.x + t / 2) / t, (p.z + d / 2) / d));
    for (const [a, b2, c] of flat) tri(f, at[a], at[b2], at[c], [0, ny, 0]);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  const index = [];
  tris.forEach((list, f) => { geo.addGroup(index.length, list.length, f); index.push(...list); });
  geo.setIndex(index);
  geo.userData.rings = { top: rings[L], bottom: rings[0] };   // for the cover's edge band
  return geo;
}

// Wear on a spine: reading creases down a paperback's spine (pale cracks with a shadow beside them),
// rubbed head, tail and long edges, and scuffs. Seeded by the book, so it is the same on every build.
// A crease in the height map that goes with a painted surface (#47): a soft valley with a slight ridge
// beside it, so the light catches it as a fold in the board and not as a drawn line. Mid grey is level.
function groove(bx, pts, lw) {
  const run = (dx, width, style) => {
    bx.beginPath();
    pts.forEach(([qx, qy], j) => (j ? bx.lineTo(qx + dx, qy) : bx.moveTo(qx + dx, qy)));
    bx.strokeStyle = style;
    bx.lineWidth = width;
    bx.lineCap = 'round';
    bx.stroke();
  };
  run(0, lw * 7, 'rgba(0,0,0,0.10)');
  run(0, lw * 4, 'rgba(0,0,0,0.22)');
  run(0, lw * 2, 'rgba(0,0,0,0.45)');
  run(0, lw * 0.8, 'rgba(0,0,0,0.75)');
  run(lw * 4.5, lw * 3, 'rgba(255,255,255,0.16)');
  run(-lw * 4.5, lw * 3, 'rgba(255,255,255,0.10)');
}
function heightMap(w, h) {
  const c = canvasOf(w, h);
  const bx = c.getContext('2d');
  bx.fillStyle = '#808080';
  bx.fillRect(0, 0, w, h);
  return c;
}

// Returns the spine's height map (creases as valleys), or null for a spine without creases.
function wearSpine(x, w, h, b) {
  const k = wearOf(b);
  if (k < WEAR_FROM) return null;
  const relief = null;   // the spine's folds are geometry; nothing left for a height map
  const rnd = seeded(b.id + ':wear');
  if (b.binding !== 'hardcover') {
    // Along each fold the print has cracked off, faintly. The fold itself is cut into the book's body
    // (creasedBlock), at the same place: creasesOf gives both.
    for (const cr of creasesOf(b)) {
      for (let j = 0; j < FOLD_STEPS; j++) {
        if (cr.dep[j] + cr.dep[j + 1] <= 0) continue;
        x.beginPath();
        x.moveTo(((cr.x + cr.off[j]) / b.thickness + 0.5) * w, h * (1 - j / FOLD_STEPS));
        x.lineTo(((cr.x + cr.off[j + 1]) / b.thickness + 0.5) * w, h * (1 - (j + 1) / FOLD_STEPS));
        x.strokeStyle = `rgba(252,248,238,${(0.10 + 0.3 * k * cr.a) * (cr.dep[j] + cr.dep[j + 1]) / 2})`;
        x.lineWidth = Math.max(1, cr.w * PPI * 0.4);
        x.stroke();
      }
    }
  }
  const end = h * 0.035 * (0.5 + k), edge = w * 0.1;
  rub(x, 0, 0, 0, end, w, end, 0.55 * k);
  rub(x, 0, h, 0, h - end, w, end, 0.55 * k);
  rub(x, 0, 0, edge, 0, edge, h, 0.3 * k);
  rub(x, w, 0, w - edge, 0, edge, h, 0.3 * k);
  for (let i = 0; i < k * (w * h) / 900; i++) {
    const nearEnd = rnd() < 0.6, py = nearEnd ? (rnd() < 0.5 ? rnd() * h * 0.08 : h - rnd() * h * 0.08) : rnd() * h;
    x.fillStyle = `rgba(250,246,236,${0.25 + rnd() * 0.4})`;
    x.fillRect(rnd() * w, py, 1 + rnd() * 2, 1 + rnd() * 2);
  }
  return relief;
}

// A used book's front cover: the cover image with a hinge crease beside the spine (paperbacks), corners
// worn to the paper, rubbed edges and, on the most handled, a crease across the top outer corner.
// Returns a canvas, or null for a book that looks new (the image is then used as it is).
function wornCover(img, b) {
  const k = wearOf(b);
  if (k < WEAR_FROM) return null;
  try {
    const s = Math.min(1, 900 / img.naturalHeight);
    const W = Math.round(img.naturalWidth * s), H = Math.round(img.naturalHeight * s);
    const c = canvasOf(W, H);
    const x = c.getContext('2d');
    x.drawImage(img, 0, 0, W, H);
    const rnd = seeded(b.id + ':cover');
    // What lies under the cover: the first page, with the cover's own print only on the strip that wraps
    // the rounded spine corner (that strip of the body is not under the sheet). Paperbacks only.
    const holes = [];
    c.tearEdges = [];   // each torn edge as [y, z] points in the book's own inches, for the wall along it
    c.tears = { top: [0, 0], bottom: [0, 0] };   // how far each torn corner reaches: [along the top or bottom edge, down the outer edge], inches
    const pageC = canvasOf(W, H), page = pageC.getContext('2d');
    page.fillStyle = '#efe6d0';
    page.fillRect(0, 0, W, H);
    for (let i = 0; i < 900; i++) {
      page.fillStyle = rnd() < 0.5 ? 'rgba(255,255,255,0.05)' : 'rgba(90,70,40,0.04)';
      page.fillRect(rnd() * W, rnd() * H, 2, 2);
    }
    const wrap = Math.ceil((spineRadius(b) + 0.03) / b.width * W);
    page.drawImage(img, 0, 0, wrap / s, img.naturalHeight, 0, 0, wrap, H);
    // A fold in the cover: relief in the height map, and in the colour only a faint line of lost print.
    const line = (pts, lw, a) => {
      x.beginPath();
      pts.forEach(([qx, qy], j) => (j ? x.lineTo(qx, qy) : x.moveTo(qx, qy)));
      x.strokeStyle = `rgba(252,248,238,${a * 0.5})`;
      x.lineWidth = lw * 0.8;
      x.stroke();
      c.relief = c.relief || heightMap(W, H);
      groove(c.relief.getContext('2d'), pts, lw);
    };
    if (b.binding !== 'hardcover') {
      // The hinge: where the cover has been folded back, a little in from the spine (the left edge).
      // It is cut into the body too (creasedBlock); here only the print lost along it.
      const hg = hingeOf(b);
      for (let j = 0; j < FOLD_STEPS; j++) {
        x.beginPath();
        x.moveTo((b.width / 2 - hg.z - hg.off[j]) / b.width * W, H * (1 - j / FOLD_STEPS));
        x.lineTo((b.width / 2 - hg.z - hg.off[j + 1]) / b.width * W, H * (1 - (j + 1) / FOLD_STEPS));
        x.strokeStyle = `rgba(252,248,238,${(0.12 + 0.3 * k) * (hg.dep[j] + hg.dep[j + 1]) / 2})`;
        x.lineWidth = Math.max(1, W * 0.006);
        x.stroke();
      }
      // The two outer corners (top right, bottom right) each take their own damage, more likely and larger the
      // more the book was handled: a crease (sometimes two) or a corner torn off.
      // The cover is its own sheet above the page block (coverSheet), so what is torn or ripped away is CUT OUT
      // of this canvas (holes, applied last) and the first page shows through from underneath, with the
      // cover's shadow on it. Its own random run, so the rest of the cover's wear stays where it was.
      const cr = seeded(b.id + ':corners');
      const lw = Math.max(1, W * 0.004), inch = W / b.width;
      const path = (ctx, pts, close) => {
        ctx.beginPath();
        pts.forEach(([qx, qy], j) => (j ? ctx.lineTo(qx, qy) : ctx.moveTo(qx, qy)));
        if (close) ctx.closePath();
      };
      // Where the cover is gone: the hole, and the torn edge that throws a shadow on the page under it.
      const tearOut = (hole, edge, shade) => {
        holes.push(hole);
        page.save();
        path(page, hole, true);
        page.clip();
        path(page, edge, false);
        page.lineJoin = 'round';
        for (const [wd, a] of [[shade * 2.4, 0.10], [shade * 1.3, 0.14], [shade * 0.5, 0.2]]) {
          page.strokeStyle = `rgba(30,22,10,${a})`;
          page.lineWidth = wd;
          page.stroke();
        }
        page.restore();
      };
      // The exposed board along a torn edge: where the printed surface came away with the piece, a pale band of
      // uneven width on the cover's side of the tear.
      const boardRim = (edge, wide) => {
        for (let j = 0; j < edge.length - 1; j++) {
          path(x, [edge[j], edge[j + 1]], false);
          x.strokeStyle = 'rgba(248,244,234,0.95)';
          x.lineCap = 'round';
          x.lineWidth = wide * (0.25 + 1.9 * cr() * cr());   // the board shows in a band of very uneven width
          x.stroke();
        }
      };
      for (const [cx, cy, sy] of [[W, 0, 1], [W, H, -1]]) {
        const roll = cr();
        if (roll > 0.25 + 0.75 * k) continue;   // this corner got away
        const kind = cr(), size = W * (0.05 + 0.2 * cr() * (0.4 + 0.6 * k));
        const a = size * (0.7 + 0.6 * cr()), bb = size * (0.7 + 0.6 * cr());
        const A = [cx - a, cy], B = [cx, cy + sy * bb];
        // Only a tear is drawn. Folded-over corners (a painted flap) and corner creases (a bump-mapped line)
        // both looked fake to Alexis and were taken out; the rounding of the corner itself (cornerRound) is
        // what shows ordinary use.
        if (kind < 0.75 || k < 0.45) continue;
        {
          // Torn off. Paper tears in a sweep, not a zigzag: one bowed line from edge to edge, with the fine
          // raggedness of fibres along it.
          const s2 = Math.min(Math.max(a, bb), W * 0.14);
          const P = [cx - s2 * (0.7 + 0.5 * cr()), cy], Q = [cx, cy + sy * s2 * (0.7 + 0.5 * cr())];
          const bow = 0.3 + 0.5 * cr();   // how far the sweep bows in towards the corner
          const ph1 = cr() * 6.3, ph2 = cr() * 6.3, wav = inch * (0.02 + 0.03 * cr());
          const C = [P[0] + (cx - P[0]) * bow, Q[1] + (cy - Q[1]) * bow];
          const edge = [];
          for (let i = 0, n = 72; i <= n; i++) {
            // On the sweep: a slow waver (the tear changing its mind) and the fine raggedness of the fibres.
            const t = i / n, u = 1 - t, f = i && i < n ? wav * (Math.sin(t * 9 + ph1) + 0.6 * Math.sin(t * 21 + ph2)) * Math.sin(t * Math.PI) + (cr() - 0.5) * inch * 0.05 + (cr() < 0.2 ? (cr() - 0.5) * inch * 0.16 : 0) : 0;   // fibres, and here and there a nick or a tongue of board (messier on Alexis's word)
            edge.push([u * u * P[0] + 2 * u * t * C[0] + t * t * Q[0] + f, u * u * P[1] + 2 * u * t * C[1] + t * t * Q[1] + f]);
          }
          c.tears[sy > 0 ? 'top' : 'bottom'] = [(cx - P[0]) / W * b.width, Math.abs(Q[1] - cy) / H * b.height];
          c.tearEdges.push({ sy, pts: edge.map(([qx, qy]) => [b.height / 2 - qy / H * b.height, b.width / 2 - qx / W * b.width]) });
          boardRim(edge, inch * 0.08);
          tearOut([[cx, cy], ...edge], edge, inch * 0.06);
        }
      }
      // A rip: in from an edge, nearly straight across the grain with a slight curve, open at the edge and
      // closing to nothing. Few of them; most covers have none.
      for (let i = 0, n = k > 0.45 ? Math.floor(cr() * 2.3 * k) : 0; i < n; i++) {
        const side = cr(), len = inch * (0.18 + 0.4 * cr()), mouth = Math.max(1.6, inch * 0.016);
        const from = side < 0.6 ? [W, H * (0.15 + 0.7 * cr())] : [W * (0.3 + 0.6 * cr()), side < 0.8 ? 0 : H];
        const ang = (cr() - 0.5) * 0.5, base = side < 0.6 ? Math.PI : side < 0.8 ? Math.PI / 2 : -Math.PI / 2;
        const dx = Math.cos(base + ang), dy = Math.sin(base + ang), bend = (cr() - 0.5) * len * 0.22;
        const mid = [], left = [], right = [];
        for (let j = 0, m = 12; j <= m; j++) {
          const t = j / m, off = bend * Math.sin(t * Math.PI * 0.8) + (j ? (cr() - 0.5) * inch * 0.008 : 0), half = mouth / 2 * (1 - t);
          const px = from[0] + dx * len * t - dy * off, py = from[1] + dy * len * t + dx * off;
          mid.push([px, py]); left.push([px - dy * half, py + dx * half]); right.push([px + dy * half, py - dx * half]);
        }
        path(x, left, false);
        x.strokeStyle = 'rgba(248,244,234,0.7)';
        x.lineWidth = Math.max(1, inch * 0.01);
        x.stroke();
        tearOut([...left, ...right.reverse()], mid, inch * 0.02);
      }
    }
    const e = W * 0.03 * (0.5 + k);
    rub(x, W, 0, W - e, 0, e, H, 0.45 * k);
    rub(x, 0, 0, 0, e, W, e, 0.4 * k);
    rub(x, 0, H, 0, H - e, W, e, 0.45 * k);
    for (const [cx, cy] of [[0, 0], [W, 0], [0, H], [W, H]]) {
      const r = W * (0.03 + 0.07 * k * (0.6 + 0.4 * rnd()));
      const g = x.createRadialGradient(cx, cy, 0, cx, cy, r);
      g.addColorStop(0, `rgba(250,246,236,${0.9 * k})`);
      g.addColorStop(0.55, `rgba(250,246,236,${0.35 * k})`);
      g.addColorStop(1, 'rgba(250,246,236,0)');
      x.fillStyle = g;
      x.fillRect(cx - r, cy - r, 2 * r, 2 * r);
    }
    for (let i = 0; i < k * 260; i++) {
      const t = rnd(), along = rnd(), d = rnd() * rnd() * W * 0.06;
      const [sx, sy] = t < 0.25 ? [along * W, d] : t < 0.5 ? [along * W, H - d] : t < 0.85 ? [W - d, along * H] : [d, along * H];
      x.fillStyle = `rgba(250,246,236,${0.2 + rnd() * 0.45})`;
      x.fillRect(sx, sy, 1 + rnd() * 2.5, 1 + rnd() * 2.5);
    }
    // Last, the holes: cut out of the cover and out of the white board that shows at its torn edges.
    const boardC = canvasOf(W, H), board = boardC.getContext('2d');
    board.fillStyle = '#f4f0e6';
    board.fillRect(0, 0, W, H);
    for (const ctx of [x, board]) {
      ctx.globalCompositeOperation = 'destination-out';
      for (const hole of holes) {
        ctx.beginPath();
        hole.forEach(([qx, qy], j) => (j ? ctx.lineTo(qx, qy) : ctx.moveTo(qx, qy)));
        ctx.closePath();
        ctx.fillStyle = '#000';
        ctx.fill();
      }
      ctx.globalCompositeOperation = 'source-over';
    }
    c.page = pageC;
    c.board = boardC;
    return c;
  } catch (err) {
    return null;   // a cover that can't be read stays as it is
  }
}

// A title embossed on the cover (#51). `mask` is the lettering, white on black, cut from the cover by
// Dispatches. Two maps come of it: the letters' height (softened at their edges, so the light finds a
// slope there) and their finish (the raised foil is smoother than the board round it). Applied to the
// material that shows the cover, the title stands proud and catches the light on its own when the book turns.
const EMBOSS = 12;   // how high the letters read in the light (bump scale; 5 was too weak, 18 a third too strong — Alexis)
// The letters also STAND proud for real on the book taken off the shelf (embossRelief): seen from the side a
// bump map alone leaves the cover flat (Alexis). A little more than a real emboss, so it can be seen.
const EMBOSS_H = 0.02;   // inches
function embossOn(mat, mask, k = 1) {   // k: this book's share of the full strength (Discworld 1, other fantasy and sci-fi 2/3)
  if (!mask) return;
  try {
    const w = mask.naturalWidth, h = mask.naturalHeight;
    const height = canvasOf(w, h), hx = height.getContext('2d');
    hx.fillStyle = '#000';
    hx.fillRect(0, 0, w, h);
    hx.filter = 'blur(2.4px)';   // a broad shoulder round each letter: that slope is what the light shows
    hx.drawImage(mask, 0, 0);
    const finish = canvasOf(w, h), fx = finish.getContext('2d');
    fx.drawImage(mask, 0, 0);
    fx.globalCompositeOperation = 'difference';   // the letters black, the board white …
    fx.fillStyle = '#fff';
    fx.fillRect(0, 0, w, h);
    fx.globalCompositeOperation = 'lighten';      // … then the letters at a quarter of the board's roughness
    fx.fillStyle = 'rgb(64,64,64)';
    fx.fillRect(0, 0, w, h);
    mat.bumpMap = tex(height, false);
    mat.bumpScale = EMBOSS * k;
    mat.roughnessMap = tex(finish, false);
    mat.needsUpdate = true;
    mat.userData.emboss = { height, w, h, k };   // for the relief of the book taken out
  } catch (err) {
    // a mask that can't be read leaves the cover flat
  }
}

// The raised lettering as geometry, for ONE book (the one taken out; on the shelf the bump map is enough and
// 195 such meshes would be millions of vertices): a fine grid over the front cover, pushed out where the
// letters are, wearing the cover's own picture. Only the letters and their shoulders are drawn (alpha), so
// the cover underneath stays what it is, with its tears and worn corners.
function embossRelief(b, mat) {
  const e = mat.userData.emboss;
  if (!e) return null;
  // What is drawn: the letters with a little margin (a wider blur of the same mask, pushed to full).
  const alpha = canvasOf(e.w, e.h), ax = alpha.getContext('2d');
  ax.fillStyle = '#000';
  ax.fillRect(0, 0, e.w, e.h);
  ax.filter = 'blur(3px) contrast(8) brightness(3)';
  ax.drawImage(e.height, 0, 0);
  const nx = Math.min(360, Math.round(e.w / 1.4)), ny = Math.min(540, Math.round(e.h / 1.4));
  const geo = new THREE.PlaneGeometry(b.width, b.height, nx, ny).rotateY(Math.PI / 2);   // facing +x, its left edge at the spine
  const relief = new THREE.MeshStandardMaterial({
    map: mat.map, bumpMap: mat.bumpMap, bumpScale: EMBOSS * e.k, roughnessMap: mat.roughnessMap,
    roughness: mat.roughness, envMapIntensity: mat.envMapIntensity,
    displacementMap: mat.bumpMap, displacementScale: EMBOSS_H * e.k,
    alphaMap: tex(alpha, false), alphaTest: 0.5,
  });
  const mesh = new THREE.Mesh(geo, relief);
  mesh.position.x = b.thickness / 2 + 0.0015;
  mesh.userData.isRelief = true;
  return mesh;
}

// The spine, painted once with its cover strip (null = the plain spine colour).
function spineCanvas(b, strip) {
  const w = Math.max(20, Math.round(b.thickness * PPI));
  const h = Math.round(b.height * PPI);
  const c = canvasOf(w, h);
  paintSpine(c, b, strip || null);
  return c;
}

// The edge of a page block (#47; it was eight faint, even stripes and read as one solid block): the sheets'
// edges as fine lines of uneven tone running along the edge and stepping through the thickness (u), no two
// alike, with the darker gaps between gatherings and here and there a sheet standing proud or sitting back.
// Returned with a height map of the same lines, so the light picks the sheets out as edges, not as print.
// PAGE_LINES of them fill the texture, at PAGE_PER_INCH to the inch: each book shows its own stretch.
const PAGE_LINES = 512, PAGE_PER_INCH = 42;
function pageCanvas() {
  const W = PAGE_LINES, H = 64, rnd = seeded('page-edges');
  const c = canvasOf(W, H), x = c.getContext('2d');
  const hc = canvasOf(W, H), hx = hc.getContext('2d');
  x.fillStyle = '#f2ecdb';
  x.fillRect(0, 0, W, H);
  hx.fillStyle = '#808080';
  hx.fillRect(0, 0, W, H);
  let gather = 6 + Math.floor(rnd() * 12);
  for (let px = 0; px < W; px++) {
    // Each sheet: a shade lighter or darker, and a little higher or lower than its neighbours.
    const tone = rnd(), lift = rnd();
    x.fillStyle = tone < 0.5 ? `rgba(255,252,240,${0.1 + 0.25 * tone})` : `rgba(120,98,62,${0.05 + 0.22 * (tone - 0.5)})`;
    x.fillRect(px, 0, 1, H);
    let level = 128 + (lift - 0.5) * 90;
    if (--gather <= 0) {
      // Between two gatherings: a shadowed gap.
      gather = 6 + Math.floor(rnd() * 14);
      x.fillStyle = `rgba(70,54,30,${0.22 + 0.2 * rnd()})`;
      x.fillRect(px, 0, 1, H);
      level = 40;
    } else if (rnd() < 0.05) {
      level = 225;   // a sheet standing proud
      x.fillStyle = 'rgba(255,253,244,0.5)';
      x.fillRect(px, 0, 1, H);
    }
    hx.fillStyle = `rgb(${level | 0},${level | 0},${level | 0})`;
    hx.fillRect(px, 0, 1, H);
    // Along its length a sheet's edge is not even either: short stretches a touch darker or lighter.
    for (let k = 0; k < 3; k++) {
      x.fillStyle = rnd() < 0.5 ? 'rgba(255,255,255,0.10)' : 'rgba(90,70,40,0.08)';
      x.fillRect(px, rnd() * H, 1, 4 + rnd() * 14);
    }
  }
  c.relief = hc;
  return c;
}

// A page of the book lying open (#58): lines of SCRAMBLED text, never the author's words (the same rule as
// the unannotated highlights on a book's page). Seeded by the book and the page, so a page always looks the same.
const PAGE_PPI = 120;
// `mark`: the highlight this page carries ({ t, plain, n }): its words are set into the scrambled text at
// some place of the page's own, in full only where the site may show them (the data decides, not this
// script), and marked as Alexis marks a book, in pencil: one line is underlined, more get a line down the
// left of the text from the first line to the last.
function spreadPage(b, number, left, mark = null) {
  const w = Math.round(b.width * PAGE_PPI), h = Math.round(b.height * PAGE_PPI);
  const c = canvasOf(w, h), x = c.getContext('2d'), rnd = seeded(b.id + ':page:' + number + (left ? 'l' : 'r'));
  const tint = ['#fffef8', '#fcf7e8', '#f7efda', '#f1e6cb'][Math.round(wearOf(b) < WEAR_FROM ? 0 : wearOf(b) * 3)];
  x.fillStyle = tint;
  x.fillRect(0, 0, w, h);
  // The gutter: the page curves down into the spine, so it darkens there.
  const g = x.createLinearGradient(left ? w : 0, 0, left ? w * 0.72 : w * 0.28, 0);
  g.addColorStop(0, 'rgba(60,45,25,0.42)'); g.addColorStop(0.25, 'rgba(60,45,25,0.12)'); g.addColorStop(1, 'rgba(60,45,25,0)');
  x.fillStyle = g;
  x.fillRect(0, 0, w, h);
  const word = () => {
    let n = 2 + Math.floor(rnd() * 7), out = '';
    while (n--) out += 'etaoinshrdlucmfwypvbgk'[Math.floor(rnd() * rnd() * 22)];
    return out;
  };
  const fs = Math.max(11, Math.round(Math.min(b.width * 0.027, b.height * 0.019) * PAGE_PPI)), lh = Math.round(fs * 1.5);
  const inner = Math.round(0.7 * PAGE_PPI), outer = Math.round(0.5 * PAGE_PPI), top = Math.round(0.75 * PAGE_PPI), bottom = Math.round(0.7 * PAGE_PPI);
  const x0 = left ? outer : inner, x1 = w - (left ? inner : outer);
  x.fillStyle = '#2b2620';
  x.textBaseline = 'alphabetic';
  // Running head and page number.
  x.font = `italic ${Math.round(fs * 0.82)}px Georgia, "Times New Roman", serif`;
  x.textAlign = left ? 'left' : 'right';
  if (number !== '') x.fillText(String(number), left ? x0 : x1, top - lh);
  x.textAlign = 'center';
  x.fillText(word() + ' ' + word(), (x0 + x1) / 2, top - lh);
  // Justified paragraphs, the highlight's words among them.
  x.font = `${fs}px Georgia, "Times New Roman", serif`;
  x.textAlign = 'left';
  const space = x.measureText(' ').width;
  const lines = Math.max(1, Math.floor((h - bottom - top) / lh));
  const own = mark && mark.t ? String(mark.t).split(/\s+/).filter(Boolean) : [];
  const need = own.length ? Math.ceil(x.measureText(own.join(' ')).width / (x1 - x0)) + 1 : 0;
  const first = own.length ? Math.floor(rnd() * Math.max(1, lines - need)) : -1;   // the line the highlight begins on
  const lead = 1 + Math.floor(rnd() * 4);   // words of that line before it begins
  let next = 0, indent = rnd() < 0.5;
  const marked = [];   // the stretch of each line that is highlight: { y, from, to }
  for (let line = 0; line < lines; line++) {
    const y = top + (line + 1) * lh, start = x0 + (indent ? fs * 1.4 : 0), room = x1 - start;
    const words = [];
    let used = 0, last = false;
    for (;;) {
      const mine = line >= first && first >= 0 && next < own.length && (line > first || words.length >= lead);
      const wd = mine ? own[next] : word() + (rnd() < 0.08 ? ',' : rnd() < 0.07 ? '.' : '');
      const ww = x.measureText(wd).width;
      if (words.length && used + space + ww > room) break;
      used += ww + (words.length ? space : 0);
      words.push([wd, ww, mine]);
      if (mine) next++;
      // A paragraph ends now and then, never inside the highlight.
      if (!mine && !(next > 0 && next < own.length) && used > room * 0.3 && rnd() < 0.016) { last = true; break; }
    }
    const gap = last || words.length < 2 ? space : space + (room - used) / (words.length - 1);
    let cx = start, from = null, to = null;
    for (const [wd, ww, mine] of words) {
      x.fillText(wd, cx, y);
      if (mine) { if (from === null) from = cx; to = cx + ww; }
      cx += ww + gap;
    }
    if (from !== null) marked.push({ y, from, to });
    indent = last;
  }
  // The pencil (2HB): soft grey, not quite straight, a little uneven in weight.
  const pencil = (ax, ay, bx, by) => {
    const len = Math.hypot(bx - ax, by - ay), steps = Math.max(2, Math.round(len / (fs * 1.2)));
    const nx = -(by - ay) / len, ny = (bx - ax) / len, bow = (rnd() - 0.5) * fs * 0.22;
    for (const [alpha, width] of [[0.55, fs * 0.17], [0.5, fs * 0.09]]) {
      x.strokeStyle = `rgba(72,72,76,${alpha})`;
      x.lineWidth = width;
      x.lineCap = 'round';
      x.lineJoin = 'round';
      x.beginPath();
      for (let k = 0; k <= steps; k++) {
        const q = k / steps, off = Math.sin(q * Math.PI) * bow + (rnd() - 0.5) * fs * 0.07;
        const px = ax + (bx - ax) * q + nx * off, py = ay + (by - ay) * q + ny * off;
        if (k) x.lineTo(px, py); else x.moveTo(px, py);
      }
      x.stroke();
    }
  };
  if (marked.length) c.markTop = (marked[0].y - fs * 0.95) / h;   // where the highlight begins, down the page: its note stands level with it
  // Every line of the highlight is underlined, each stroke drawn on its own (Alexis, trying it on several
  // lines too). MARGIN_LINE brings back the line down the left of the text for highlights of several lines.
  const MARGIN_LINE = false;
  for (const m of marked) pencil(m.from - fs * 0.1, m.y + fs * (0.24 + rnd() * 0.05), m.to + fs * 0.15, m.y + fs * (0.24 + rnd() * 0.05));
  if (MARGIN_LINE && marked.length > 1) {
    const mx = x0 - fs * 0.85;
    pencil(mx, marked[0].y - fs * 0.85, mx + (rnd() - 0.5) * fs * 0.3, marked[marked.length - 1].y + fs * 0.3);
  }
  return c;
}

function tex(canvas, srgb = true) {
  const t = new THREE.CanvasTexture(canvas);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

const SCREEN_PPI = 50;    // screen pixels per inch: one long bay that scrolls sideways
const SHELF_H = 11.5;     // floor board top to the bay's open top, inches
const FLOOR_T = 1.6;      // the bottom board, thicker than a plank, inches
const TOP_DOWN = 0.2;     // a slight top-down view, as a fraction of the camera's distance, so the page edges show

// `solo` (#57): a book's own page shows that ONE book, held as a book taken off the shelf is (same body,
// cover, tabs, wear; a drag turns it, a pinch on it zooms it), with no board, no card, and no putting back.
function main(stage, data, assets, solo = false) {
  const BELOW = solo ? 0 : BELOW_PX;
  const soloH = stage.clientHeight || 420;   // the stage's height is set by the page (CSS)
  const SPPI = solo ? soloH / (SHELF_H + FLOOR_T) : SCREEN_PPI;   // screen pixels per inch of shelf
  const probe = document.createElement('canvas');
  if (!(probe.getContext('webgl2') || probe.getContext('webgl'))) throw new Error('no WebGL');   // start() shows the page without 3D

  // The stage scrolls sideways; a sticky view keeps the canvas in sight while the track sets the length.
  const view = document.createElement('div');
  view.className = 'shelf-view';
  const track = document.createElement('div');
  track.className = 'shelf-track';
  stage.replaceChildren(view, track);


  // An opaque canvas painted in the page's paper colour: a transparent canvas composited its antialiased
  // edges against the page and left dark, dashed fringes along the spines and covers.
  // The canvas is see-through where nothing is drawn (#76): it lies over the page's content.
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setClearColor(0xfffff8, 0);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  // No tone mapping: ACES desaturated every cover, so spines read darker and greyer than the book.
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;   // with shadow.radius below: soft edges
  // The canvas is taller than the stage and lies OVER the page's content (#76; behind it in #59): it reaches
  // VIEW_EXTRA above and below, so a book that is zoomed or turned is not cut off at the stage's edges and
  // stands in front of the text there. It is see-through around the book and takes no pointer events: the
  // page's links under it work, the stage takes the pointer for the book. It hangs on a holder of no height
  // just before the stage, under the sticky nav (z-index 20) and the year markers (5).
  const host = document.createElement('div');
  host.className = 'shelf-canvas';
  host.style.cssText = 'position:relative;height:0;z-index:4;pointer-events:none;';
  renderer.domElement.style.cssText = 'display:block;position:absolute;';
  host.appendChild(renderer.domElement);
  stage.parentNode.insertBefore(host, stage);

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  const camera = new THREE.PerspectiveCamera(16, 1, 1, 1000);
  scene.add(new THREE.HemisphereLight(0xfffaf0, 0xb8a98f, 0.35));
  const sun = new THREE.DirectionalLight(0xfff3df, 2.1);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  // Small offsets: with larger ones a cast shadow began a hair away from the book that throws it, and that
  // hair was lit board (the sliver along the foot of a slid-out book).
  sun.shadow.bias = -0.0003;
  sun.shadow.normalBias = 0.012;
  sun.shadow.radius = 2.5;
  scene.add(sun, sun.target);
  scene.children.forEach((o) => { if (o.isLight) o.layers.enable(1); });   // the lights also light the book taken out of the shelf (drawn on layer 1)

  // White-painted shelving.
  // A shade warmer than the page, so the board reads against the cream background.
  const paint = new THREE.MeshStandardMaterial({ color: 0xcfc8ba, roughness: 0.6, envMapIntensity: 0.5 });
  const pageEdges = pageCanvas();
  const pageMap = tex(pageEdges), pageRelief = tex(pageEdges.relief, false);
  pageMap.wrapS = pageRelief.wrapS = THREE.RepeatWrapping;
  const pages = new THREE.MeshStandardMaterial({ map: pageMap, bumpMap: pageRelief, bumpScale: 2.5, roughness: 0.9, envMapIntensity: 0.4 });
  // The page block of a used book has yellowed and greyed a little (#47): four steps, from new to well-thumbed.
  const usedPages = [0xffffff, 0xf3ead6, 0xe6dabd, 0xd9caa6].map((tint) => { const m = pages.clone(); m.color.setHex(tint); return m; });
  // Each book's own page block: the tint of its use, and its own stretch of the sheets (as many as its
  // thickness holds, starting somewhere of its own), so no two blocks show the same lines.
  const pagesOf = (b) => {
    const m = usedPages[Math.round(wearOf(b) < WEAR_FROM ? 0 : wearOf(b) * 3)].clone();
    const at = seeded(b.id + ':pages')();
    for (const key of ['map', 'bumpMap']) {
      m[key] = m[key].clone();
      m[key].repeat.set(b.thickness * PAGE_PER_INCH / PAGE_LINES, 1);
      m[key].offset.set(at, 0);
      m[key].needsUpdate = true;
    }
    return m;
  };
  const FOOT = 1.3;   // inches the contact shadow reaches in front of a book
  // The band is a picture of the board getting darker towards the book, laid over the board with "keep the
  // darker of the two" (min blending). So the bands of neighbouring books can overlap without doubling up,
  // and they do overlap: side by side with a hairline between them, each gap was a sliver of lit board
  // running forward from between two books (Alexis, #47).
  const footCanvas = canvasOf(4, 64);
  {
    const fx = footCanvas.getContext('2d');
    const g = fx.createLinearGradient(0, 0, 0, 64);   // v = 1 (top of the canvas) is the edge at the book
    g.addColorStop(0, 'rgb(146,138,121)');
    g.addColorStop(0.22, 'rgb(184,176,159)');
    g.addColorStop(0.6, 'rgb(214,206,189)');
    g.addColorStop(1, 'rgb(255,255,255)');
    fx.fillStyle = g;
    fx.fillRect(0, 0, 4, 64);
  }
  const footGeo = new THREE.PlaneGeometry(1, FOOT).rotateX(-Math.PI / 2);   // lying on the board, its far edge at the book
  const footMat = new THREE.MeshBasicMaterial({
    map: tex(footCanvas), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    blending: THREE.CustomBlending, blendEquation: THREE.MinEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
  });
  const covers = new Map();
  // The cut edge of a cover is its board: white, whatever is printed on it (Alexis asked for white; it is also
  // what a real paperback shows).
  const BOARD = '#f6f2e8';
  const edgeMats = new Map();
  const edgeMat = (hex, hard) => {
    const key = hex + (hard ? 'h' : 'p');
    if (!edgeMats.has(key)) edgeMats.set(key, new THREE.MeshStandardMaterial({ color: hex, roughness: hard ? 0.85 : 0.6, envMapIntensity: 0.5, }));
    return edgeMats.get(key);
  };
  const coverMat = (hex, hard, b) => {
    const key = hex + (hard ? 'h' : 'p') + dullOf(b);
    if (!covers.has(key)) {
      covers.set(key, new THREE.MeshStandardMaterial({
        color: hex, roughness: matte(b, hard ? 0.85 : 0.6), envMapIntensity: sheen(b),
      }));
    }
    return covers.get(key);
  };

  // One mesh per book, built once; a resize only moves them.
  // A marker card: a memo card (3 × 5 in) standing upright on the board, in front of the books,
  // with the letter large on its face. Not hoverable: it isn't a book.
  function markerCard(b, i) {
    const w = Math.round(b.cardWidth * PPI);
    const h = Math.round(b.height * PPI);
    const c = canvasOf(w, h);
    const x = c.getContext('2d');
    x.fillStyle = '#fbf8ef';
    x.fillRect(0, 0, w, h);
    x.fillStyle = '#4a3f33';
    x.font = `600 ${h * 0.7}px Georgia, "Times New Roman", serif`;
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    x.fillText(b.label, w / 2, h / 2 + h * 0.03);
    const paper = new THREE.MeshStandardMaterial({ color: 0xf6f2e6, roughness: 0.9, envMapIntensity: 0.4 });
    const front = new THREE.MeshStandardMaterial({ map: tex(c), roughness: 0.9, envMapIntensity: 0.4 });
    // Box faces: +x, -x, +y, -y, +z (the letter), -z. The card is wide in x and tall in y, thin in z.
    const card = new THREE.Mesh(new THREE.BoxGeometry(b.cardWidth, b.height, b.width), [paper, paper, paper, paper, front, paper]);
    card.receiveShadow = true;
    const group = new THREE.Group();
    group.add(card);
    group.userData = { offset: 0, target: 0, index: i, isBook: false };
    scene.add(group);
    return group;
  }

  performance.mark('shelf:scene');
  // A book is BUILT (body, cover, spine, tabs) when it is needed, not all 201 before the first frame (#65:
  // that took 1.4 s of the 2 s the shelf needed to appear with every file already cached). Until then it is
  // an empty group that has its place on the shelf. The books in view are built before the first frame, the
  // others in small batches after it, nearest first; `ensure` builds one at once (a book that is taken out).
  // A tab on a highlight with my note is GOLD (#66, Alexis: white was hard to see, off-white with an oxblood
  // edge looked odd): metal that mirrors the room, with a little light of its own so it never goes dull.
  const notedGold = new THREE.MeshStandardMaterial({ color: 0xd9a92b, metalness: 0.85, roughness: 0.28, envMapIntensity: 1.6, emissive: 0x6b4a08, emissiveIntensity: 0.55 });
  function buildBook(group, b, i) {
    const hard = b.binding === 'hardcover';
    const cover = coverMat(b.spine, hard, b);
    const asset = assets[i];   // loaded before the first frame: no texture is swapped in later
    const sc = spineCanvas(b, asset ? asset.strip : null);
    const sMap = tex(sc);
    const spine = new THREE.MeshStandardMaterial({
      map: sMap, roughness: matte(b, hard ? 0.8 : 0.45), envMapIntensity: sheen(b),
    });
    if (sc.relief) { spine.bumpMap = tex(sc.relief, false); spine.bumpScale = RELIEF; }
    // One shell per book, as on a real paperback: the spine is the front face and the covers are the
    // side faces, so the spine sits exactly on the covers. Box faces: +x, -x (covers), +y (pages), -y, +z (spine), -z.
    // Softer edges: a visible curve on the spine's corners (hardcovers round more than paperbacks).
    const radius = hard ? Math.min(0.09, b.thickness * 0.4) : Math.min(0.05, b.thickness * 0.35);
    // More segments round the corners more smoothly: with 4, each corner is a few flat facets whose
    // normals catch the light in alternating bands, which read as dashed seams while the view moves.
    // A paperback with creases gets its own body, the folds cut into it (#47); every other book is a rounded box.
    const used = !hard && wearOf(b) >= WEAR_FROM;   // a paperback that shows its use: its own body, its cover a sheet on it
    const worn = asset ? wornCover(asset.img, b) : null;
    const sheeted = used && worn && worn.page;
    // Every book has the same kind of body: the outline from above (spine corners rounded) pulled up to its
    // height, with square top and bottom edges. So the cover's edge band lies exactly ON the edge, with
    // nothing between it and the cover. (New-looking books were boxes rounded on every edge, and the band
    // could only lie inside that rounding: a stripe of page showed between cover and band — Alexis.)
    const geo = creasedBlock(b, radius, sheeted ? COVER_T : 0, !used);
    // Under a cover sheet the body's front is the first page; otherwise it carries the cover itself.
    const front = !asset ? cover : sheeted
      ? new THREE.MeshStandardMaterial({ map: tex(worn.page), roughness: 0.9, envMapIntensity: 0.4 })
      : new THREE.MeshStandardMaterial({ map: tex(worn || asset.img), roughness: matte(b, 0.6), envMapIntensity: sheen(b) });
    if (!sheeted && worn && worn.relief) { front.bumpMap = tex(worn.relief, false); front.bumpScale = RELIEF; }
    if (asset && !sheeted) { embossOn(front, asset.emboss, b.embossK || 1); group.userData.coverMat = front; }
    if (sheeted) {
      // The sheet, and under its printed face the white of its board: two layers, so a torn edge has a side.
      const sg = coverSheet(b, radius);
      const face = new THREE.MeshStandardMaterial({ map: tex(worn), alphaTest: 0.5, roughness: matte(b, 0.6), envMapIntensity: sheen(b) });
      if (worn.relief) { face.bumpMap = tex(worn.relief, false); face.bumpScale = RELIEF; }
      embossOn(face, asset.emboss, b.embossK || 1);
      group.userData.coverMat = face;
      const core = new THREE.MeshStandardMaterial({ map: tex(worn.board), alphaTest: 0.5, roughness: 0.9, envMapIntensity: 0.4 });
      for (const [mat, lift] of [[core, -COVER_T * 0.66], [core, -COVER_T * 0.33], [face, 0]]) {
        const layer = new THREE.Mesh(sg, mat);
        layer.position.x = lift;
        layer.receiveShadow = true;
        group.add(layer);
      }
    }
    const pg = pagesOf(b);
    // The top, the bottom and the edge opposite the spine show the page block (#44: taken out and turned,
    // the far edge read as a second spine while it was painted like the cover); the back is plain cover.
    const block = new THREE.Mesh(geo, [front, cover, pg, pg, spine, pg]);
    // Books cast and take shadows again (#47): without them the shelf looked sterile under a clearly
    // directed light. They had been switched off for a hard band across a slid-out book's neighbour and for
    // dashed seams (shadow acne); both came from one shadow map stretched over the whole shelf. The map now
    // covers only the stretch in view (see lightView), which is fine enough for soft, clean shadows.
    block.castShadow = true;
    block.receiveShadow = true;
    group.add(block);
    // The cover's cut edge round the page block: front, spine and back as one band.
    const edges = new THREE.Mesh(coverEdges(b, radius, hard ? 0.09 : COVER_T, geo.userData.rings, worn && worn.tears, sheeted ? COVER_T : 0, worn && worn.tearEdges), edgeMat(BOARD, hard));
    edges.raycast = () => {};
    group.add(edges);
    // Where the book stands on the board: a soft dark band at its foot, reaching forward and fading. The sun
    // comes from the front, so the cast shadows fall behind the books; this is what grounds them.
    const foot = new THREE.Mesh(footGeo, footMat);
    foot.scale.set(b.thickness + 0.08, 1, 1);   // a little wider than the book: neighbours' bands overlap
    foot.position.set(0, -b.height / 2 + 0.012, b.width / 2 + FOOT / 2 - 0.05);
    foot.raycast = () => {};   // never picked
    foot.renderOrder = 1;
    group.add(foot);
    group.userData.foot = foot;
    // Sticky tabs: one per highlight. Each stands up out of the top edge, its face
    // lying in the same plane as the pages (parallel to the covers), so it reads as a tab on the pages.
    const tabs = b.highlights || 0;   // exactly one tab per highlight
    const rnd = seeded(b.id);
    const tabColors = [0xa98bd6, 0xe76f8a, 0x7fb3d5, 0x9bc53d, 0x4fc1b0];   // no yellow, no orange: those are too near the gold of a noted tab (Alexis); violet and teal stand in their places
    const noted = new Set(b.noted || []);   // tabs on a highlight that has my note: white (Alexis)
    const flags = [];
    for (let k = 0; k < tabs; k++) {
      // Each tab differs: thickness, width and how far it sticks out all vary. They are page flags,
      // about half an inch wide (#47; they were up to 1.6 in, like notes).
      const tabT = 0.006 + rnd() * 0.004;   // about the thickness of paper
      const tabD = Math.min(0.32 + rnd() * 0.28, b.width * 0.95);
      const tabH = 0.3 + rnd() * 0.5;
      // About a third stick out of the long edge opposite the spine instead of the top (#44): the right-hand
      // side of the book once it is taken out and faces the viewer.
      const atSide = rnd() < SIDE_TABS;
      // The tab's own origin is where it leaves the book, so that it can bend there (the sway).
      const geo = atSide ? new THREE.BoxGeometry(tabT, tabD, tabH).translate(0, 0, -tabH * 0.35) : new THREE.BoxGeometry(tabT, tabH, tabD).translate(0, tabH * 0.35, 0);
      const tab = new THREE.Mesh(geo,
        new THREE.MeshStandardMaterial({ color: tabColors[Math.floor(rnd() * tabColors.length)], roughness: 0.5, envMapIntensity: 0.4 }));
      // Across the page block a tab sits where its highlight is in the book (#58: `tabs`, thousandths from the
      // front cover, which is the +x face); without that, anywhere.
      const anywhere = rnd();
      const tx = (b.tabs && b.tabs[k] != null ? 0.5 - b.tabs[k] / 1000 : anywhere - 0.5) * Math.max(0, b.thickness - 0.1);
      if (atSide) tab.position.set(tx, (rnd() - 0.5) * Math.max(0, b.height - tabD), -b.width / 2);
      else {
        // Not within SPINE_CLEAR of the spine: a paperback doesn't open far enough to stick a flag there.
        const lo = -b.width / 2 + tabD / 2, hi = Math.max(lo, b.width / 2 - SPINE_CLEAR - tabD / 2);
        tab.position.set(tx, b.height / 2, lo + rnd() * (hi - lo));
      }
      tab.rotation.x = (rnd() - 0.5) * 0.2;
      tab.castShadow = true;
      group.add(tab);
      const isNoted = noted.has(k);
      if (isNoted) { tab.material.dispose(); tab.material = notedGold; }
      const flag = { k, tab, atSide, owner: group, give: (0.6 + rnd() * 0.8) * (tabH / 0.55), sw: 0, a: 0, v: 0 };   // longer tabs bend further
      tab.userData.flag = flag;
      flags.push(flag);
    }
    group.userData.flags = flags;
    group.userData.built = true;
    if (group.userData.front) group.traverse((o) => o.layers.set(1));
  }
  const meshes = data.map((b, i) => {
    if (b.marker) return markerCard(b, i);
    const group = new THREE.Group();
    group.userData = { offset: 0, target: 0, open: 0, openTarget: 0, spin: new THREE.Quaternion(), card: null, index: 0, isBook: true, flags: [], built: false, at: i };
    scene.add(group);
    return group;
  });
  const ensure = (m) => { if (m && m.userData.isBook && !m.userData.built) buildBook(m, data[m.userData.at], m.userData.at); };

  const frame = new THREE.Group();
  scene.add(frame);
  let parts = [];
  let yearMarks = [];   // { x, el }: a year marker's place on the bay and its label (#40)
  let unit = 1, H = 1, dist = 1;
  let hovered = null;

  performance.mark('shelf:books');
  // The first book of each year of reading gets a marker and a little air before it.
  function markStarts() {
    const s = new Set();
    data.forEach((b, i) => {
      if (b.marker || !b.year) return;
      const prev = data[i - 1];
      if (i === 0 || !prev || prev.marker || prev.year !== b.year) s.add(i);
    });
    return s;
  }
  // One shelf, most recently read first (#52): each year appears once, and its marker is the year alone.
  function yearLabel(year) {
    const el = document.createElement('div');
    el.className = 'shelf-year';
    el.textContent = String(year);
    (document.getElementById('shelf-years') || view).appendChild(el);
    return el;
  }

  // Year markers stick to the left edge while their year is still on the bay: the marker of
  // the year at the left edge stays there, and the next year pushes it out (like a sticky
  // section heading). The strip above the shelf keeps them in view while the page scrolls.
  function placeYearMarks(W) {
    const EDGE = 8, PUSH = 6;
    const centre = yearMarks.map((m) => {
      const v = new THREE.Vector3(m.x, FLOOR_T, -SETBACK).project(camera);
      return (v.x + 1) / 2 * W;
    });
    const lefts = new Array(yearMarks.length);
    for (let k = yearMarks.length - 1; k >= 0; k--) {
      const w = yearMarks[k].el.offsetWidth;
      let left = Math.max(centre[k] - w / 2, EDGE);            // on its book, or stuck to the edge
      if (k + 1 < yearMarks.length) left = Math.min(left, lefts[k + 1] - w - PUSH);   // pushed by the next year
      lefts[k] = left;
    }
    yearMarks.forEach((m, k) => {
      m.el.style.left = lefts[k] + 'px';
      m.el.style.visibility = lefts[k] < EDGE ? 'hidden' : '';   // gone once the next year has pushed it out
    });
  }

  let wide = { left: 0, full: 0 };
  // The bay: one row of books on one shelf, as long as the books need.
  function layout() {
    const W = view.clientWidth;
    if (!W) return;
    const gap = 0.01;   // books stand pushed together, as on a real shelf
    // One continuous shelf, most recently read first (the data is already in that order).
    const ROW_H = SHELF_H + FLOOR_T;
    const yStarts = markStarts();
    let total = 0;
    data.forEach((b, i) => {
      if (i > 0 && yStarts.has(i)) total += YEAR_GAP;
      total += b.thickness + gap;
    });
    unit = total - gap + 2 * PAD;
    H = ROW_H;
    const Hpx = Math.round(H * SPPI);
    // The canvas reaches BELOW under the shelf (#44), so a book turned in the hand isn't cut off at the board.
    // On a book's own page the canvas is also as WIDE as the window (#69): the stage keeps its place in it,
    // and a book that is zoomed, turned or open reaches out under the sidebar and the margins.
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));   // the window may have moved to another screen
    wide = solo ? { left: stage.getBoundingClientRect().left, full: document.documentElement.clientWidth } : { left: 0, full: W };
    renderer.setSize(wide.full, Hpx + BELOW + 2 * VIEW_EXTRA);
    renderer.domElement.style.left = (solo ? -host.getBoundingClientRect().left : stage.offsetLeft - host.offsetLeft) + 'px';
    renderer.domElement.style.top = stage.offsetTop - host.offsetTop - VIEW_EXTRA + 'px';
    view.style.height = Hpx + BELOW + 'px';
    track.style.width = Math.ceil(unit * SPPI) + 'px';

    yearMarks.forEach((m) => m.el.remove());
    yearMarks = [];
    parts.forEach((p) => { frame.remove(p); p.geometry.dispose(); });
    parts = [];
    const add = (geo, mat, x, y, z) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.castShadow = true;
      m.receiveShadow = true;
      frame.add(m);
      parts.push(m);
    };
    // One board per shelf: no ends or back, so the books stand in open air.
    // The board reaches 2.5 in past the books' front edge, so the books sit well back from it.
    const BOARD_FRONT = 2.5;
    // Only the board's top BOARD_T is built: with the open space under the shelf its whole front edge is in view.
    if (!solo) add(new THREE.BoxGeometry(unit, BOARD_T, DEPTH + BOARD_FRONT), paint, 0, FLOOR_T - BOARD_T / 2, (BOARD_FRONT - DEPTH) / 2);

    let cursor = -unit / 2 + PAD;
    data.forEach((b, i) => {
      const m = meshes[i];
      if (i > 0 && yStarts.has(i)) cursor += YEAR_GAP;
      const x = cursor;
      if (!solo && yStarts.has(i)) yearMarks.push({ x: x + b.thickness / 2, el: yearLabel(b.year) });
      const boardTop = FLOOR_T;
      m.userData.index = i;
      // A marker card stands forward of the books, so you see its letter; a book sits behind the front edge.
      m.userData.base = b.marker
        ? { x: x + b.thickness / 2, y: boardTop + b.height / 2, z: -0.3 }
        : { x: x + b.thickness / 2, y: boardTop + b.height / 2, z: -(SETBACK + (seeded(b.id)() - 0.5) * 0.7) - b.width / 2 };   // each book stands a little differently back
      place(m);
      cursor += b.thickness + gap;
    });

    // Camera: the shelf's height fills the view; the distance follows from the field of view.
    const fov = camera.fov * Math.PI / 180;
    // Fit the height exactly: the visible width then matches the scroll track (a margin here shifted the left edge).
    dist = (H / 2) / Math.tan(fov / 2);
    camera.aspect = W / Hpx;
    // The shelf is framed exactly as before; the view is only continued downwards into the open space.
    camera.setViewOffset(W, Hpx, -wide.left, -VIEW_EXTRA, wide.full, Hpx + BELOW + 2 * VIEW_EXTRA);
    // A near plane at 1 in left the depth buffer too coarse at this distance: the spine and cover edges z-fought
    // (dashed seams). Nothing is closer than about dist - 3 in, so a near plane at 40% of the distance is safe.
    camera.near = dist * 0.4;
    camera.far = dist * 4;
    camera.updateProjectionMatrix();

    updateView();
  }

  // The sun: from the upper left, a little in front. Its shadow map covers only the stretch of shelf in
  // view (plus what can throw a shadow into it) and moves along with the scroll in whole texels, so the
  // shadows are fine and don't shimmer.
  const SUN = new THREE.Vector3(-0.5, 0.78, 0.5).normalize();
  function lightView(cx, W) {
    const half = W / SPPI / 2 + 12;
    const texel = 2 * half / sun.shadow.mapSize.x;
    const x = Math.round(cx / texel) * texel;
    sun.target.position.set(x, H / 2, -DEPTH / 2);
    sun.position.copy(sun.target.position).addScaledVector(SUN, 90);
    sun.target.updateMatrixWorld();
    const sc = sun.shadow.camera;
    if (sc.right !== half) {
      sc.left = -half; sc.right = half;
      sc.top = 16; sc.bottom = -16;
      sc.near = 20; sc.far = 170;
      sc.updateProjectionMatrix();
    }
  }

  // The view follows the horizontal scroll, from a fixed slight top-down angle.
  function updateView() {
    const W = view.clientWidth;
    const cx = -unit / 2 + (stage.scrollLeft + W / 2) / SPPI;
    camera.position.set(cx, H / 2 + TOP_DOWN * dist, dist);
    camera.lookAt(cx, H / 2, -DEPTH / 2);
    lightView(cx, W);
    for (const m of meshes) if (m.userData.open) place(m);   // a taken-out book is held in front of the camera
    placeYearMarks(W);   // year markers follow their books, and stick sideways
    render();
  }

  // A book out of the shelf is drawn in a second pass over a cleared depth buffer (layer 1), so it is
  // always in front: a tall book is held about as far away as the shelf itself, and the shelf's books
  // cut through it when both were drawn together.
  const fronts = new Set();
  function setFront(m, on) {
    if (!!m.userData.front === on) return;
    m.userData.front = on;
    m.traverse((o) => o.layers.set(on ? 1 : 0));
    if (on) fronts.add(m); else fronts.delete(m);
  }
  // While the landed book only drifts in the hand (#73) every second frame is drawn, and the shadow map,
  // which is most of a frame's work, only every sixteenth: the book moves a degree or two.
  let calm = false, calmN = 0;
  function render() {
    if (calm && (calmN++ & 1)) return;
    camera.layers.set(0);
    renderer.autoClear = true;
    renderer.shadowMap.autoUpdate = !calm || calmN % 16 === 1;
    renderer.render(scene, camera);
    renderer.shadowMap.autoUpdate = true;
    if (!fronts.size) return;
    renderer.autoClear = false;
    renderer.clearDepth();
    camera.layers.set(1);
    // The second pass reuses the first pass's shadow map: drawing every shadow caster a third time for one
    // book was a third of the work of each frame (the laptop ran hot with a book out).
    renderer.shadowMap.autoUpdate = false;
    renderer.render(scene, camera);
    renderer.shadowMap.autoUpdate = true;
    renderer.autoClear = true;
    camera.layers.set(0);
  }

  // Where a book is: in its slot (pushed forward by the hover), or on its way to the viewer (#44).
  // `open` runs 0 → 1: the book first slides clear of its neighbours, then travels to a spot in front of
  // the camera while it turns its front cover (the box's +x face) to it.
  const UP = new THREE.Vector3(0, 1, 0), RIGHT = new THREE.Vector3(1, 0, 0);
  const posePos = new THREE.Vector3(), poseQuat = new THREE.Quaternion(), dir = new THREE.Vector3();
  const dq = new THREE.Quaternion(), dq2 = new THREE.Quaternion();
  const turn = new THREE.Quaternion().setFromAxisAngle(UP, -Math.PI / 2 + OPEN_TURN);

  // The taken-out book is held in the middle of the shelf at one size. (It used to be fitted to the part of
  // the shelf in view below the sticky nav, growing and shrinking as the page scrolled: taken out on Alexis's
  // word, 2026-12-04, now that the canvas reaches past the stage, #59.)
  const seen = { cy: 0, share: 1 };

  // How a book arrives on its own page (#67): one of these, picked at random on each load. `turns` about its
  // upright axis, `flips` end over end, `roll` (radians) about the line of sight, `small` its size at the
  // start, `from` where it starts (view heights right and up of its place), `bow` a sideways curve on the way.
  const clamp01 = (x) => Math.max(0, Math.min(1, x)), seg = (t, a, b) => clamp01((t - a) / (b - a)), sm = (x) => x * x * (3 - 2 * x);
  const INTROS = [
    { name: 'swirl',     ms: 1500, turns: 1.25, flips: 0,    roll: 0.5,  small: 0.25, from: [0, 0],      bow: 0 },
    { name: 'pirouette', ms: 1700, turns: 2.25, flips: 0,    roll: 0,    small: 0.55, from: [0, -0.25],  bow: 0 },
    { name: 'tumble',    ms: 1600, turns: 0.25, flips: 1,    roll: -0.3, small: 0.4,  from: [0, 0.7],    bow: 0 },
    { name: 'toss',      ms: 1500, turns: 0.75, flips: 0,    roll: 0.9,  small: 0.5,  from: [0.9, 0.15], bow: -0.08 },
    { name: 'slide',     ms: 1400, turns: 0.5,  flips: 0,    roll: -0.6, small: 0.6,  from: [-0.9, -0.1], bow: 0.06 },
    { name: 'corkscrew', ms: 1800, turns: 1,    flips: 0,    roll: 3.1,  small: 0.2,  from: [0, -0.45],  bow: 0.1 },
    { name: 'far',       ms: 1900, turns: 0.5,  flips: 0.25, roll: -0.4, small: 0.08, from: [0.2, 0.2],  bow: 0 },
    // The book as a character (#68, Alexis: "like Disney would"): see `acting` in place().
    { name: 'shy', ms: 4800, act: (t) => {
      // Peeks round the edge, pulls back, peeks again a little further, then comes in with small steps and bows.
      const peek1 = sm(seg(t, 0.05, 0.18)) - sm(seg(t, 0.26, 0.34)), peek2 = sm(seg(t, 0.42, 0.54)), come = sm(seg(t, 0.6, 0.88));
      const bow = Math.sin(Math.PI * seg(t, 0.86, 1)), steps = come > 0 && come < 1 ? Math.sin(come * 5 * Math.PI) : 0;
      return { x: (1 - 0.3 * peek1 - 0.42 * peek2) * (1 - come), y: Math.abs(steps) * 0.025,
        roll: 0.26 * (peek1 + peek2) * (1 - come) + steps * 0.06, yaw: -0.55 * (1 - come), tip: 0.3 * bow, sy: 1 - 0.06 * bow, rest: sm(seg(t, 0.8, 1)) };
    } },
    // RIGID ONLY: the book never squashes or stretches (Alexis did not like that in march, sneak, double-take
    // and hops; hello, wobble, backwards and second thoughts were rigid and not liked either. All gone).
    { name: 'drunk', ms: 5800, act: (t) => {
      // Staggers in from the left: two steps on, one back, swaying off the beat; goes past its place, leans
      // much too far, catches itself, sways the other way, shuffles back, hiccups, and stands (more or less).
      const go = seg(t, 0, 0.58), e = 1 - sm(seg(t, 0.54, 0.64));
      const p = go + 0.075 * Math.sin(go * 4 * Math.PI);
      const over = sm(seg(t, 0.6, 0.69)) - sm(seg(t, 0.71, 0.77)), counter = sm(seg(t, 0.74, 0.8)) - sm(seg(t, 0.82, 0.89));
      const hic = Math.sin(Math.PI * seg(t, 0.9, 0.935));
      return { x: -1 + p * 1.12 + 0.03 * over - 0.12 * sm(seg(t, 0.76, 0.89)),
        y: Math.abs(Math.sin(go * 6 * Math.PI)) * 0.018 * e + hic * 0.03,
        roll: (Math.sin(go * 3.3 * Math.PI) * 0.24 + Math.sin(go * 7.1 * Math.PI + 1) * 0.08) * e - 0.5 * over + 0.2 * counter + 0.05 * hic,
        yaw: 0.55 * (1 - sm(seg(t, 0.6, 0.76))) + Math.sin(go * 5 * Math.PI) * 0.22 * e, tip: 0.1 * Math.sin(go * 2.3 * Math.PI) * e - 0.12 * over,
        rest: sm(seg(t, 0.88, 1)) };
    } },
  ];
  const FWD = new THREE.Vector3(0, 0, 1);
  const IDLE = 0.022;   // radians: how far the landed book drifts in the hand
  const REST_LEAN = 0.26, REST_TIP = -0.32, REST_YAW = 0.12;   // how the book on its own page comes to rest (radians)
  function place(m) {
    const u = m.userData, base = u.base;
    if (!base) return;
    setFront(m, u.open >= 0.45);   // once it has slid clear of its neighbours
    if (u.foot) u.foot.visible = u.open < 0.3;   // no shadow on a board it no longer stands on
    if (!u.open) {
      m.position.set(base.x, base.y, base.z + u.offset);
      m.quaternion.identity();
      m.scale.setScalar(1);
      u.zoom = 1;
      return;
    }
    const b = data[u.index];
    // One eased run from the slot to the hand (Alexis: two smoothsteps back to back, with a stall between
    // them, moved like a machine). The slide out of the slot decelerates as the flight and the turn pick up,
    // so the book never stops on the way.
    // `open` is driven by a spring (see tick), so it starts with a pull, eases into the hand and settles
    // with a breath of overshoot; past 1 the flight carries on a touch further before it comes back.
    const p = u.open;
    const out = 1 - Math.pow(1 - Math.min(1, p / 0.55), 3);
    const fly = p > 1 ? 1 + (p - 1) * 1.6 : ease(Math.max(0, (p - 0.12) / 0.88));
    const arc = Math.sin(Math.PI * Math.min(1, fly));   // 0 in the slot and in the hand, 1 halfway
    // What has to fit in what can be seen: the tabs standing out of the top and the book, with its card
    // beside it (bottom right, like a label) or, where the view is too narrow for that, underneath.
    // The card keeps one size on screen whatever the book's, so its text stays readable.
    const tan = 2 * Math.tan(camera.fov * Math.PI / 360);
    const Hpx = H * SPPI, Wpx = Hpx * camera.aspect, GAP_PX = 16;
    const availPx = OPEN_FILL * seen.share * Hpx;
    const cw = solo ? 0 : u.card ? u.card.userData.w : 3;
    const cardPx = Math.min(CARD_SCREEN, 0.9 * Wpx / cw);            // screen pixels per inch of card
    let ppi = availPx / (TAB_ROOM + b.height);                        // screen pixels per inch of book
    const side = solo || (b.width + SIDE_ROOM) * ppi + GAP_PX / 2 + cw * cardPx <= 0.94 * Wpx;
    // On its own page the book keeps air round it: its side tabs stand out to the right, and it is turned in this space.
    if (solo) ppi = Math.min(ppi, 0.94 * Wpx / (b.width + 2 * TAB_ROOM));
    if (!side) ppi = Math.max(20, Math.min((availPx - GAP_PX - CARD_H * cardPx) / (TAB_ROOM + b.height), 0.9 * Wpx / (b.width + SIDE_ROOM)));
    // The distance that gives that scale, never nearer than the near plane allows.
    const d = Math.max(dist * 0.5, Hpx / (ppi * tan));
    ppi = Hpx / (d * tan);
    const k = cardPx / ppi, gap = side ? GAP_PX / 2 / ppi + SIDE_ROOM : GAP_PX / ppi;   // beside the book, the card stands clear of the side tabs
    camera.getWorldDirection(dir);
    posePos.copy(camera.position).addScaledVector(dir, d);
    // Up to the centre of what can be seen, corrected for what stands above the book and hangs below it.
    posePos.addScaledVector(dir.copy(UP).applyQuaternion(camera.quaternion),
      seen.cy * d * tan / 2 + (side ? -TAB_ROOM : gap + CARD_H * k - TAB_ROOM) / 2);
    // Book and card are centred as a pair.
    if (side && !solo) posePos.addScaledVector(dir.copy(RIGHT).applyQuaternion(camera.quaternion), -(gap + cw * k) / 2);
    // A pinch enlarges the book where it is held (#55): the book itself grows by `grow`, the camera and the
    // page stay as they are. The card keeps its size on screen and its distance from the book.
    // Lying open (#58), the book is twice as wide: it is held a little smaller where the view is too narrow for that.
    const sp = u.spread ? Math.min(1, u.spread.p) : 0;
    // My note's card stands beside the right-hand page: the book makes room for it.
    const noteCard = u.spread && u.spread.note;
    const notePx = noteCard ? Math.max(0, noteCard.userData.w * cardPx - NOTE_OVER * ppi) : 0;
    const openFit = Math.min(1, Math.max(0.4, (0.94 * Wpx - notePx) / ((2 * b.width + 2 * TAB_ROOM) * ppi)));
    const z = u.zoom || 1, grow = (1 + (z - 1) * Math.min(1, Math.max(0, fly))) * (1 + (openFit - 1) * sp);
    if (u.card) {
      const ck = k / grow, cg = gap / grow;
      u.card.scale.setScalar(ck);   // the same size under the pointer: only its frame and underline change (Alexis)
      if (side) u.card.position.set(b.thickness / 2 - 0.015 * ck, -b.height / 2 + CARD_H * ck / 2, -(b.width / 2 + cg + cw * ck / 2));
      else u.card.position.set(b.thickness / 2 - 0.015 * ck, -b.height / 2 - cg - CARD_H * ck / 2, 0);
      // The card is part of the book: it turns with it under a drag (holding it still was tried; Alexis wants one object).
    }
    // `home` and `ppi` are kept for the pinch: where the book is held and its scale on screen.
    (u.home || (u.home = new THREE.Vector3())).copy(posePos);
    u.ppi = ppi;
    if (z > 1 && u.pan) {
      posePos.addScaledVector(dir.copy(RIGHT).applyQuaternion(camera.quaternion), u.pan.x);
      posePos.addScaledVector(dir.copy(UP).applyQuaternion(camera.quaternion), u.pan.y);
    }
    // Swirling in (#67): the book arrives small, spinning about its upright axis and rolled a little, and
    // comes to rest facing the reader; fast at first, slow at the end.
    const I = u.introKind, acting = !!(I && I.act && u.intro != null && u.intro < 1);
    if (acting) {
      // The book as a character (#68): it walks, sneaks, hops in on its bottom edge. The act gives, for each
      // moment, where it is (x: 0 its place, 1 just out of sight to the right; y in view heights), how it
      // leans (roll), which way it looks (yaw: 0 at us), a bow (tip), its squash and stretch along its height
      // (sy, the width makes up for it), and how far it has settled into its resting pose (rest).
      const a = I.act(u.intro), sy = a.sy || 1, sx = 1 / Math.sqrt(sy), span = d * tan;
      m.scale.set(grow * sx, grow * sy, grow * sx);
      poseQuat.copy(camera.quaternion).multiply(dq.setFromAxisAngle(FWD, a.roll || 0)).multiply(dq.setFromAxisAngle(RIGHT, a.tip || 0))
        .multiply(dq.setFromAxisAngle(UP, a.yaw || 0)).multiply(dq.identity().slerp(u.spin, a.rest || 0)).multiply(turn);
      posePos.addScaledVector(dir.copy(RIGHT).applyQuaternion(camera.quaternion), (a.x || 0) * (Wpx / 2 / ppi + b.width));
      // Squashed, it stays on its feet: the bottom edge keeps its height.
      posePos.addScaledVector(dir.copy(UP).applyQuaternion(camera.quaternion), (a.y || 0) * span + (sy - 1) * b.height * grow / 2);
    } else {
      const arrive = u.intro != null && u.intro < 1 ? 1 - Math.pow(1 - u.intro, 3) : 1;
      const left = 1 - arrive;
      m.scale.setScalar(grow * (arrive < 1 ? I.small + (1 - I.small) * arrive : 1));
      // The book faces the camera, turned further by however it has been dragged round (spin).
      poseQuat.copy(camera.quaternion);
      if (arrive < 1) {
        poseQuat.multiply(dq.setFromAxisAngle(FWD, left * I.roll)).multiply(dq.setFromAxisAngle(RIGHT, left * I.flips * 2 * Math.PI)).multiply(dq.setFromAxisAngle(UP, -left * I.turns * 2 * Math.PI));
        // It comes from somewhere: `from` is in view heights, right and up of where it will rest; on a curve, not a straight line.
        const span = d * tan, bow = Math.sin(Math.PI * arrive) * I.bow * span;
        posePos.addScaledVector(dir.copy(RIGHT).applyQuaternion(camera.quaternion), left * left * I.from[0] * span + bow);
        posePos.addScaledVector(dir.copy(UP).applyQuaternion(camera.quaternion), left * left * I.from[1] * span);
      }
      // Landed, it is never quite still (Alexis: "not so static suddenly"): held in a hand, it drifts a
      // little about all three axes at unrelated paces and rides up and down a hair. Not while it lies open.
      if (u.idle) {
        const k = Math.min(1, u.idle / 2), amp = k * k * (3 - 2 * k) * (1 - sp), ti = u.idle;
        poseQuat.multiply(dq.setFromAxisAngle(UP, IDLE * 1.6 * amp * Math.sin(ti * 0.47)))
          .multiply(dq.setFromAxisAngle(RIGHT, IDLE * amp * Math.sin(ti * 0.61 + 1)))
          .multiply(dq.setFromAxisAngle(FWD, IDLE * 0.6 * amp * Math.sin(ti * 0.83 + 2)));
        posePos.addScaledVector(dir.copy(UP).applyQuaternion(camera.quaternion), amp * Math.sin(ti * 0.71) * 0.004 * d * tan);
      }
      poseQuat.multiply(u.spin).multiply(turn);
    }
    if (sp) poseQuat.multiply(dq.setFromAxisAngle(UP, -OPEN_TURN * sp));   // open, it lies square to the viewer
    m.position.set(base.x, base.y, base.z + Math.max(u.offset, out * (b.width + OPEN_CLEAR))).lerp(posePos, fly);
    m.quaternion.identity().slerp(poseQuat, fly);
    // On the way the book is lifted in a shallow arc and tips a little, as a hand would carry it.
    m.position.y += arc * LIFT;
    camera.getWorldDirection(dir);
    m.quaternion.premultiply(dq2.setFromAxisAngle(dir, arc * TIP));
    if (u.card) for (const mat of u.card.material) mat.opacity = Math.min(1, fly) * (1 - sp);   // the card appears as the book turns, and makes room for the open book
    if (u.spread) {
      // The gutter, not the closed book's middle, is held where the book was.
      m.position.addScaledVector(dir.set(0, 0, 1).applyQuaternion(m.quaternion), (-b.width / 2 * grow + notePx / ppi / 2) * sp);
      if (noteCard) {
        const ck = k / grow, nu = noteCard.userData;
        noteCard.scale.setScalar(ck);
        // Its top is level with the highlight's first line; it floats NOTE_LIFT in front of the page and reaches
        // NOTE_OVER in over the page's outer margin, towards the highlight (Alexis).
        noteCard.position.set(u.spread.split + NOTE_LIFT, nu.top - nu.h * ck / 2, -(b.width / 2 - NOTE_OVER + nu.w * ck / 2));
        const show = sp * (u.spread.leaf ? Math.max(0, Math.min(1, u.spread.leaf.q)) : 1);
        for (const mat of noteCard.material.slice(0, 2)) mat.opacity = show;
      }
      m.updateMatrixWorld(true);
    }
  }

  // The card that comes out with a book (#44): a paper card under the cover, in the book's own space, so it
  // moves and turns with it. Title, author, the edition, and the way to its highlights (a click on the card).
  const pageFont = getComputedStyle(document.body).fontFamily || 'Georgia, serif';
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#8C4A33';
  // The link on the card: counts, not a promise to read them. On the book's page only the highlights that
  // carry a note of mine show their text (the others are scrambled), so "Read my 23 highlights" was wrong.
  function cardLink(b) {
    const n = (count, one, many) => `${count} ${count === 1 ? one : many}`;
    if (!b.highlights) return 'Open its page →';
    return n(b.highlights, 'highlight', 'highlights') + (b.notes ? ' · ' + n(b.notes, 'note', 'notes') : '') + ' →';
  }
  function makeCard(b) {
    const rows = [
      { text: spineTitle(b), size: 0.24, color: '#1d1b17', gap: 0.08 },
      b.author ? { text: b.author, size: 0.17, color: '#4a463e', gap: 0.05 } : null,
      { text: facts(b), size: 0.145, color: '#7a756a', gap: 0.1 },
      { text: cardLink(b), size: 0.18, color: accent, gap: 0 },
    ].filter(Boolean);
    const probe = canvasOf(8, 8).getContext('2d');
    let wIn = 3;
    for (const r of rows) {
      probe.font = `${r.size * CARD_PPI}px ${pageFont}`;
      r.w = probe.measureText(r.text).width / CARD_PPI;
      wIn = Math.max(wIn, r.w + 0.6);
    }
    const c = canvasOf(Math.round(wIn * CARD_PPI), Math.round(CARD_H * CARD_PPI));
    const t = tex(c);
    t.anisotropy = renderer.capabilities.getMaxAnisotropy();
    // Painted twice at most: plain, and with the pointer on it (the link underlined, an accent line round
    // the card), so it reads as something to click.
    const paint = (hot) => {
      const x = c.getContext('2d');
      x.fillStyle = '#fffdf7';
      x.fillRect(0, 0, c.width, c.height);
      if (hot) {
        x.strokeStyle = accent;
        x.lineWidth = 0.025 * CARD_PPI;
        x.strokeRect(0.06 * CARD_PPI, 0.06 * CARD_PPI, c.width - 0.12 * CARD_PPI, c.height - 0.12 * CARD_PPI);
      }
      x.textAlign = 'center';
      x.textBaseline = 'middle';
      const textH = rows.reduce((s, r) => s + r.size * 1.2 + r.gap, 0);
      let y = (CARD_H - textH) / 2;
      rows.forEach((r, i) => {
        x.font = `${r.size * CARD_PPI}px ${pageFont}`;
        x.fillStyle = r.color;
        x.fillText(r.text, c.width / 2, (y + r.size * 0.6) * CARD_PPI);
        if (hot && i === rows.length - 1) x.fillRect(c.width / 2 - r.w * CARD_PPI / 2, (y + r.size * 1.12) * CARD_PPI, r.w * CARD_PPI, Math.max(1, 0.012 * CARD_PPI));
        y += r.size * 1.2 + r.gap;
      });
      t.needsUpdate = true;
    };
    paint(false);
    const paper = new THREE.MeshStandardMaterial({ color: 0xf6f2e6, roughness: 0.9, envMapIntensity: 0.4, transparent: true, opacity: 0 });
    // Half lit by the scene, half its own paper white: turned away from the light it would go grey and hard to read.
    const face = new THREE.MeshStandardMaterial({ map: t, color: 0x999999, emissive: 0xffffff, emissiveMap: t, emissiveIntensity: 0.62, roughness: 0.9, envMapIntensity: 0.4, transparent: true, opacity: 0 });
    // A thin box, its printed face (+x) in the plane of the front cover. place() sizes it and puts it beside or under the book.
    const card = new THREE.Mesh(new THREE.BoxGeometry(0.03, CARD_H, wIn), [face, paper, paper, paper, paper, paper]);
    card.userData = { isCard: true, w: wIn, hot: false, paint };
    return card;
  }
  // My note on a highlight (#58): a card like the one that comes out with a book (same paper, same face),
  // beside the open book's right-hand page, where that card stands while the book is shut.
  const NOTE_LIFT = 0.4, NOTE_OVER = 0.38;   // inches: how far the note floats in front of the page, and reaches in over its outer margin
  const NOTE_W = 2.7, NOTE_LINES = 14;   // narrow: on a book's own page the open book gives up width for it
  function makeNote(mark) {
    const probe = canvasOf(8, 8).getContext('2d');
    const size = 0.17, lh = size * 1.42, pad = 0.26, label = 0.115;
    probe.font = `italic ${size * CARD_PPI}px ${pageFont}`;
    const lines = [];
    for (const para of String(mark.note).split(/\n+/)) {
      let line = '';
      for (const wd of para.split(/\s+/).filter(Boolean)) {
        const tryLine = line ? line + ' ' + wd : wd;
        if (line && probe.measureText(tryLine).width > (NOTE_W - 2 * pad) * CARD_PPI) { lines.push(line); line = wd; } else line = tryLine;
      }
      if (line) lines.push(line);
    }
    if (lines.length > NOTE_LINES) { lines.length = NOTE_LINES; lines[NOTE_LINES - 1] = lines[NOTE_LINES - 1].replace(/\W*\w*$/, '') + ' …'; }
    const hIn = pad + label * 1.2 + 0.12 + lines.length * lh + (mark.n ? 0.1 + 0.135 * 1.2 : 0) + pad;
    const c = canvasOf(Math.round(NOTE_W * CARD_PPI), Math.round(hIn * CARD_PPI)), x = c.getContext('2d');
    x.fillStyle = '#fffdf7';
    x.fillRect(0, 0, c.width, c.height);
    x.textAlign = 'left';
    x.textBaseline = 'alphabetic';
    let y = pad + label;
    x.fillStyle = accent;
    x.font = `600 ${label * CARD_PPI}px ${pageFont}`;
    try { x.letterSpacing = `${0.012 * CARD_PPI}px`; } catch (e) { /* older browsers: no tracking */ }
    x.fillText('MY NOTE', pad * CARD_PPI, y * CARD_PPI);
    try { x.letterSpacing = '0px'; } catch (e) { /* as above */ }
    y += 0.12 + label * 0.2;
    x.fillStyle = '#1d1b17';
    x.font = `italic ${size * CARD_PPI}px ${pageFont}`;
    for (const line of lines) { y += lh; x.fillText(line, pad * CARD_PPI, (y - lh * 0.22) * CARD_PPI); }
    if (mark.n) {
      x.fillStyle = '#7a756a';
      x.font = `${0.135 * CARD_PPI}px ${pageFont}`;
      x.fillText((/^\d+$/.test(mark.n) ? 'Location ' : '') + mark.n, pad * CARD_PPI, (y + 0.1 + 0.135) * CARD_PPI);
    }
    const t = tex(c);
    t.anisotropy = renderer.capabilities.getMaxAnisotropy();
    const paper = new THREE.MeshStandardMaterial({ color: 0xf6f2e6, roughness: 0.9, envMapIntensity: 0.4, transparent: true, opacity: 0 });
    const face = new THREE.MeshStandardMaterial({ map: t, color: 0x999999, emissive: 0xffffff, emissiveMap: t, emissiveIntensity: 0.62, roughness: 0.9, envMapIntensity: 0.4, transparent: true, opacity: 0 });
    const note = new THREE.Mesh(new THREE.BoxGeometry(0.03, hIn, NOTE_W), [face, paper, paper, paper, paper, paper]);
    note.userData = { isNote: true, w: NOTE_W, h: hIn };
    note.castShadow = true;   // it floats: its shadow falls on the page
    return note;
  }
  function dropRelief(m) {
    const r = m.userData.relief;
    if (!r) return;
    m.remove(r);
    r.geometry.dispose();
    r.material.alphaMap.dispose();
    r.material.dispose();
    m.userData.relief = null;
  }
  function dropCard(m) {
    const card = m.userData.card;
    if (!card) return;
    m.remove(card);
    card.geometry.dispose();
    for (const mat of card.material) { if (mat.map) mat.map.dispose(); mat.dispose(); }
    m.userData.card = null;
  }

  // The sticky tabs sway when their book moves (#47): each lags behind the sideways movement of the spot
  // where it leaves the book (the book's own travel plus its turning), and swings back and settles.
  // Three springs per book follow the book's speed across its covers and its two turning speeds; a
  // tab's bend is their sum at its place. Returns whether anything is still moving.
  const SWAY_K = 110, SWAY_D = 7, SWAY_GAIN = 0.0055, SWAY_MAX = 0.32;
  const invQ = new THREE.Quaternion(), relQ = new THREE.Quaternion(), moved = new THREE.Vector3();
  function sway(m, dt) {
    const u = m.userData;
    if (!u.flags || !u.flags.length || reduceMotion) return false;
    const t = Math.max(0.001, dt / 1000);
    if (!u.sway) u.sway = { pos: m.position.clone(), quat: m.quaternion.clone(), s: [0, 0, 0], v: [0, 0, 0] };
    const w = u.sway;
    // The book's speed across its covers (its own x) and how fast it turns about its own y and z.
    invQ.copy(m.quaternion).invert();
    moved.copy(m.position).sub(w.pos).applyQuaternion(invQ);
    relQ.copy(invQ).multiply(w.quat).invert();
    const sign = relQ.w < 0 ? -1 : 1;
    const drive = [moved.x / t, sign * 2 * relQ.y / t, sign * 2 * relQ.z / t];
    w.pos.copy(m.position);
    w.quat.copy(m.quaternion);
    let energy = 0;
    for (let i = 0; i < 3; i++) {
      w.v[i] += (SWAY_K * (drive[i] - w.s[i]) - SWAY_D * w.v[i]) * t;
      w.s[i] += w.v[i] * t;
      energy += Math.abs(w.s[i]) * (i ? 4 : 1) + Math.abs(w.v[i]) * (i ? 0.4 : 0.1);
    }
    const b = data[u.index], live = energy > 0.05;
    for (const f of u.flags) {
      const p = f.tab.position;
      const a = live ? SWAY_MAX * Math.tanh(SWAY_GAIN * f.give * (w.s[0] + w.s[1] * p.z - w.s[2] * p.y) / SWAY_MAX) : 0;
      f.sw = a;
      if (f.atSide) f.tab.rotation.y = a + f.a; else f.tab.rotation.z = a + f.a;
    }
    if (!live && !u.open) u.sway = null;   // settled, back in its slot
    return live;
  }

  // A pointer passing through the sticky tabs flicks them, as a finger would (#47): the tab under it and
  // its close neighbours on the same book are pushed the way the pointer is going and swing back.
  const brushed = new Set();
  const axisX = new THREE.Vector3(), camRight = new THREE.Vector3(), camUp = new THREE.Vector3();
  function brush(hits, dx, dy) {
    if (reduceMotion || (!dx && !dy)) return;
    camRight.set(1, 0, 0).applyQuaternion(camera.quaternion);
    camUp.set(0, 1, 0).applyQuaternion(camera.quaternion);
    let touched = 0;
    for (const hit of hits) {
      const f = hit.object.userData.flag;
      if (!f) { if (hit.object.userData.isCard) continue; break; }   // the pointer is on the book behind: no further
      // A tab bends across its face, along its book's thickness: how much of the pointer's move goes that way.
      axisX.set(1, 0, 0).applyQuaternion(f.owner.quaternion);
      const rx = axisX.dot(camRight), ux = axisX.dot(camUp);
      const push = Math.abs(rx) + Math.abs(ux) < 0.35 ? dx * 0.35 : dx * rx - dy * ux;
      const kick = Math.max(-5, Math.min(5, -push * 0.16));
      const p = f.tab.position;
      for (const g of f.owner.userData.flags) {
        if (g.atSide !== f.atSide) continue;
        const q = g.tab.position, far = Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z);
        if (far > 0.35) continue;
        g.v = Math.max(-6, Math.min(6, g.v + kick * (1 - far / 0.35) * Math.min(1.4, g.give)));
        brushed.add(g);
      }
      if (++touched >= 4) break;
    }
    if (brushed.size) animate();
  }
  function swing(dt) {
    const t = Math.max(0.001, dt / 1000);
    for (const f of brushed) {
      f.v += (-150 * f.a - 4.5 * f.v) * t;
      f.a = Math.max(-0.6, Math.min(0.6, f.a + f.v * t));
      if (Math.abs(f.a) < 0.004 && Math.abs(f.v) < 0.05) { f.a = 0; f.v = 0; brushed.delete(f); }
      if (f.atSide) f.tab.rotation.y = f.sw + f.a; else f.tab.rotation.z = f.sw + f.a;
    }
    return brushed.size > 0;
  }

  // The book on its own page keeps moving a little once it has landed, so frames are drawn all the time
  // there: only while the stage is in view (a hidden tab gets no frames anyway).
  let onScreen = true;
  if (solo && 'IntersectionObserver' in window) new IntersectionObserver((es) => { onScreen = es[es.length - 1].isIntersecting; if (onScreen) animate(); }).observe(stage);
  let last = 0;
  function tick(now) {
    const dt = last ? Math.min(50, now - last) : 16;
    last = now;
    let moving = false, idling = false, swaying = false;
    for (const m of meshes) {
      const u = m.userData;
      if (!u.base) continue;
      // A book on its own page swirls in when the page opens (#67).
      if (u.intro != null && u.intro < 1) { u.intro = reduceMotion ? 1 : Math.min(1, u.intro + dt / u.introKind.ms); moving = true; }
      else if (solo && u.open && u.intro != null && !reduceMotion && onScreen) { u.idle = (u.idle || 0) + dt / 1000; idling = true; }
      if (u.pendingTab && !(u.intro < 1)) { const f = u.pendingTab; u.pendingTab = null; openAt(m, f); moving = true; }
      // The hover slide is a spring: it starts gently and settles softly.
      const d = u.target - u.offset, v = u.speed || 0;
      if (Math.abs(d) > 0.004 || Math.abs(v) > 0.02) {
        if (reduceMotion) { u.offset = u.target; u.speed = 0; }
        else {
          const ts = dt / 1000, W0 = 13;
          u.speed = v + (W0 * W0 * d - 1.45 * W0 * v) * ts;   // a touch under-damped: it settles with the slightest give
          u.offset += u.speed * ts;
        }
        moving = true;
      } else {
        u.offset = u.target; u.speed = 0;
      }
      if (u.isBook && (u.open !== u.openTarget || u.openV)) {
        if (reduceMotion) { u.open = u.openTarget; u.openV = 0; }
        else {
          const ts = dt / 1000;
          u.openV = (u.openV || 0) + (OPEN_W * OPEN_W * (u.openTarget - u.open) - 2 * OPEN_Z * OPEN_W * (u.openV || 0)) * ts;
          u.open += u.openV * ts;
          if (u.open < 0) { u.open = 0; u.openV = 0; }   // home: a book doesn't go through the back of its slot
          if (Math.abs(u.openTarget - u.open) < 0.0012 && Math.abs(u.openV) < 0.015) { u.open = u.openTarget; u.openV = 0; }
        }
        if (!u.open) { dropSpread(m); dropCard(m); dropRelief(m); u.spin.identity(); }   // back in its slot: the card is gone, the book stands straight
        moving = true;
      }
      if (u.spread && (u.spread.p !== u.spread.target || u.spread.v)) {
        const s = u.spread, ts = dt / 1000;
        if (reduceMotion) { s.p = s.target; s.v = 0; }
        else {
          s.v += (SPREAD_W * SPREAD_W * (s.target - s.p) - 2 * SPREAD_Z * SPREAD_W * s.v) * ts;
          s.p += s.v * ts;
          if (s.p < 0) { s.p = 0; s.v = 0; }
          if (Math.abs(s.target - s.p) < 0.0015 && Math.abs(s.v) < 0.02) { s.p = s.target; s.v = 0; }
        }
        turnSpread(m);
        if (!s.p && !s.target) dropSpread(m);
        moving = true;
      }
      if (u.spread && u.spread.leaf) {
        const l = u.spread.leaf, ts = dt / 1000;
        if (reduceMotion) l.q = 1;
        else {
          l.v += (LEAF_W * LEAF_W * (1 - l.q) - 2 * LEAF_W * l.v) * ts;   // no overshoot: pages don't bounce
          l.q += l.v * ts;
        }
        if (l.q > 0.997) settle(m); else turnSpread(m);
        moving = true;
      }
      place(m);
      if (u.isBook && (u.open || u.sway) && sway(m, dt)) swaying = true;
    }
    if (swing(dt)) moving = true;
    // Nothing but the landed book's drift (and its tabs riding along): frames go on, but cheaply (see render).
    calm = idling && !moving && !drag;
    if (!calm) calmN = 0;
    if (idling || swaying) moving = true;
    updateView();
    if (moving) requestAnimationFrame(tick);
    else { animating = false; last = 0; }
  }
  let animating = false;
  function animate() {
    if (!animating) { animating = true; requestAnimationFrame(tick); }
  }

  // The taken-out book. While one is out, a sideways touch turns it and an up-down touch still scrolls the page.
  let opened = null, openedAt = 0;
  function setOpen(m) {
    if (m === opened || (solo && opened)) return;
    if (opened) { dropSpread(opened); opened.userData.openTarget = 0; }   // a book goes back shut
    ensure(m);
    opened = m;
    pad.style.touchAction = m ? 'pan-y' : '';
    if (m) {
      m.userData.zoom = 1;
      m.userData.pan = { x: 0, y: 0 };
      m.userData.openTarget = 1;
      openedAt = stage.scrollLeft;
      if (!solo && !m.userData.card) {
        m.userData.card = makeCard(data[m.userData.index]);
        m.add(m.userData.card);
        m.userData.card.layers.set(m.userData.front ? 1 : 0);
      }
      if (!m.userData.relief && m.userData.coverMat) {
        const relief = embossRelief(data[m.userData.index], m.userData.coverMat);
        if (relief) {
          m.userData.relief = relief;
          relief.raycast = () => {};   // hundreds of thousands of triangles, and the cover under it is hit anyway
          m.add(relief);
          relief.layers.set(m.userData.front ? 1 : 0);
        }
      }
    }
    animate();
  }

  // The book opened at a sticky tab (#58). The book's own body is drawn twice, each time cut off at the page
  // the tab marks (clipping planes), so cover, wear, page edges and tabs are the same objects as when it is
  // shut. The two halves hang on a hinge along the spine at that page: the front half swings round to the
  // left, and a page of scrambled text closes each cut. (The spine itself folds in between the halves; a
  // paperback's spine that stays whole behind the pages is not built.)
  const SPREAD_V = 0.12;   // radians each half stays short of lying flat
  const GUTTER_LAP = 0.03;  // inches a page runs on past the gutter
  const LEAF_W = 6;         // how briskly pages are turned over to another tab
  const SPREAD_W = 8.5, SPREAD_Z = 0.82;   // the opening's spring
  // `from`: the page the book is open at now, when it is leafed over to `split` (#58): the pages between the
  // two are a third part, which turns over from one side to the other while the hinge moves from the old
  // page to the new one. Without `from` the book has two parts.
  // The open halves BEND a little, as a paperback's do (#63): from the gutter each rises to a crest about a
  // third of the way out and falls back towards the outer edge. Everything of a half (body, cover, edges, page)
  // is moved by the same amount towards the reader in the vertex shader, as a function of how far it is from
  // the gutter, so the slab keeps its thickness. The cut at the open page is made in the shader too, on where
  // a point was BEFORE the bend (three's flat clipping planes would slice the curve off).
  const BEND = 0.022;        // the crest's height, as a share of the book's width
  const BEND_SLICES = 16;    // the body is cut into this many strips from spine to outer edge, so it can curve
  const bendShape = (d) => { const c = Math.max(0, Math.min(1, d)); return 6.75 * c * (1 - c) * (1 - c); };
  // A geometry with every triangle cut along `n` lines of equal z (in the book's frame), all attributes kept.
  function sliced(geo, matrix, width) {
    const key = 'sliced' + BEND_SLICES;
    if (geo.userData[key]) return geo.userData[key];
    const src = geo.index ? geo.toNonIndexed() : geo;
    const names = Object.keys(src.attributes), sizes = names.map((k) => src.attributes[k].itemSize);
    const stride = sizes.reduce((a, c) => a + c, 0), count = src.attributes.position.count;
    if (count > 60000) return (geo.userData[key] = geo);   // fine already (the raised lettering)
    const e = matrix.elements, zOf = (v) => e[2] * v[0] + e[6] * v[1] + e[10] * v[2] + e[14];
    const pOff = sizes.slice(0, names.indexOf('position')).reduce((a, c) => a + c, 0);
    const read = (i) => { const v = new Float32Array(stride + 3); let o = 0; names.forEach((k, a) => { const arr = src.attributes[k].array; for (let c = 0; c < sizes[a]; c++) v[o++] = arr[i * sizes[a] + c]; }); return v; };
    const zv = (v) => zOf([v[pOff], v[pOff + 1], v[pOff + 2]]);
    const mix = (a, c, t) => { const v = new Float32Array(stride + 3); for (let i = 0; i < stride; i++) v[i] = a[i] + (c[i] - a[i]) * t; return v; };
    const lines = []; for (let k = 1; k < BEND_SLICES; k++) lines.push(-width / 2 + width * k / BEND_SLICES);
    const out = [], groups = [];
    const one = (tri) => {
      let polys = [tri];
      const zs = tri.map(zv), lo = Math.min(...zs), hi = Math.max(...zs);
      for (const z of lines) {
        if (z <= lo + 1e-6 || z >= hi - 1e-6) continue;
        const next = [];
        for (const poly of polys) {
          const below = [], above = [];
          for (let i = 0; i < poly.length; i++) {
            const a = poly[i], c = poly[(i + 1) % poly.length], za = zv(a), zc = zv(c);
            if (za <= z) below.push(a); if (za >= z) above.push(a);
            if ((za < z && zc > z) || (za > z && zc < z)) { const x = mix(a, c, (z - za) / (zc - za)); below.push(x); above.push(x); }
          }
          if (below.length >= 3) next.push(below);
          if (above.length >= 3) next.push(above);
        }
        polys = next;
      }
      for (const poly of polys) for (let i = 1; i + 1 < poly.length; i++) out.push(poly[0], poly[i], poly[i + 1]);
    };
    const spans = src.groups.length ? src.groups : [{ start: 0, count, materialIndex: 0 }];
    for (const g of spans) {
      const start = out.length;
      for (let i = g.start; i + 2 < g.start + g.count; i += 3) one([read(i), read(i + 1), read(i + 2)]);
      groups.push([start, out.length - start, g.materialIndex]);
    }
    const res = new THREE.BufferGeometry();
    let o = 0;
    names.forEach((k, a) => {
      const arr = new Float32Array(out.length * sizes[a]);
      out.forEach((v, i) => { for (let c = 0; c < sizes[a]; c++) arr[i * sizes[a] + c] = v[o + c]; });
      res.setAttribute(k, new THREE.BufferAttribute(arr, sizes[a]));
      o += sizes[a];
    });
    if (src.groups.length) for (const g of groups) res.addGroup(g[0], g[1], g[2]);
    res.userData = Object.assign({}, geo.userData, { [key]: null });
    if (src !== geo) src.dispose();
    return (geo.userData[key] = res);
  }
  // A material that bends with its half and is cut at the open page. `h`: the half; `matrix`: the mesh's place
  // in the book.
  function bendMaterial(c, h, matrix, width) {
    const toBook = matrix.clone(), fromBook = matrix.clone().invert();
    c.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, { uBend: h.bend, uCuts: h.cuts, uHalfW: { value: width / 2 }, uToBook: { value: toBook }, uFromBook: { value: fromBook } });
      const head = 'uniform float uBend; uniform float uHalfW; uniform mat4 uToBook; uniform mat4 uFromBook; varying float vBookX;\n';
      const base = `vec4 bendP = uToBook * vec4(position, 1.0);
        float bendD = clamp((uHalfW - bendP.z) / (2.0 * uHalfW), 0.0, 1.0);
        vBookX = bendP.x;
        bendP.x += uBend * 6.75 * bendD * (1.0 - bendD) * (1.0 - bendD);`;
      let vs = sh.vertexShader.replace('void main() {', head + 'void main() {');
      if (vs.includes('#include <beginnormal_vertex>')) {
        vs = vs.replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
        ${base}
        vec3 bendN = mat3(uToBook) * objectNormal;
        bendN.z -= -uBend * 6.75 * (1.0 - bendD) * (1.0 - 3.0 * bendD) / (2.0 * uHalfW) * bendN.x;
        objectNormal = normalize(mat3(uFromBook) * bendN);`)
          .replace('#include <begin_vertex>', '#include <begin_vertex>\n transformed = (uFromBook * bendP).xyz;');
      } else vs = vs.replace('#include <begin_vertex>', `#include <begin_vertex>
        ${base}
        transformed = (uFromBook * bendP).xyz;`);
      sh.vertexShader = vs;
      sh.fragmentShader = sh.fragmentShader.replace('void main() {', 'uniform vec4 uCuts; varying float vBookX;\nvoid main() {')
        .replace('#include <clipping_planes_fragment>', 'if (uCuts.x * (vBookX - uCuts.y) < 0.0 || uCuts.z * (vBookX - uCuts.w) < 0.0) discard;\n#include <clipping_planes_fragment>');
    };
    c.customProgramCacheKey = () => 'bend';
    return c;
  }
  function buildSpread(m, split, from = null, mark = null, markFrom = null) {
    const u = m.userData, b = data[u.index];
    const leafing = from !== null && Math.abs(from - split) > 0.012;
    const lo = leafing ? Math.min(from, split) : split, hi = leafing ? Math.max(from, split) : split;
    const part = (cuts) => {   // cuts: [sign, at] pairs, the part keeps sign * (x - at) > 0
      const pivot = new THREE.Group(), hold = new THREE.Group();
      pivot.add(hold);
      const c2 = cuts[1] || [0, 0];
      return { pivot, hold, local: [], planes: [], mats: [], bend: { value: 0 }, cuts: { value: new THREE.Vector4(cuts[0][0], cuts[0][1], c2[0], c2[1]) } };
    };
    const F = part([[1, hi]]), B = part([[-1, lo]]);   // F: the front cover and the pages before; B: the rest
    const M = leafing ? part([[1, lo], [-1, hi]]) : null;   // the pages being turned over
    const parts = M ? [F, M, B] : [F, B];
    let place = null;   // the mesh being cut: its place in the book
    const cut = (mat, h) => { const c = bendMaterial(mat.clone(), h, place, b.width); h.mats.push(c); return c; };
    const cutAll = (mat, h) => (Array.isArray(mat) ? mat.map((x) => cut(x, h)) : cut(mat, h));
    // Shadows are cast by the same bent, cut shape.
    const shade = (mesh, h) => {
      const dm = bendMaterial(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }), h, place, b.width);
      h.mats.push(dm);
      mesh.customDepthMaterial = dm;
    };
    const moved = [], twins = [];
    for (const o of m.children.slice()) {
      if (o === u.card || o === u.foot) continue;
      if (o.userData.flag) { o.userData.x0 = o.position.x; (o.position.x > hi ? F : o.position.x > lo && M ? M : B).hold.add(o); moved.push(o); continue; }
      if (!o.isMesh) continue;
      o.updateMatrix();
      place = o.matrix;
      const fine = sliced(o.geometry, o.matrix, b.width);
      for (const h of parts) {
        if (h === B) continue;
        const twin = new THREE.Mesh(fine, cutAll(o.material, h));
        shade(twin, h);
        twin.position.copy(o.position); twin.quaternion.copy(o.quaternion); twin.scale.copy(o.scale);
        twin.castShadow = o.castShadow; twin.receiveShadow = o.receiveShadow;
        h.hold.add(twin);
        twins.push(twin);
      }
      o.userData.whole = o.material;
      o.userData.wholeGeo = o.geometry;
      o.material = cutAll(o.material, B);
      o.geometry = fine;
      shade(o, B);
      B.hold.add(o);
      moved.push(o);
    }
    // The pages that face the reader. A tab's page is the right-hand one.
    // The right-hand page is the tab's: it carries the highlight and its number, the Kindle location (or
    // the page); the left-hand page is the one before. Without the highlight's data, a number by position.
    const pageAt = (x) => Math.max(2, Math.round((b.thickness / 2 - x) / b.thickness * (b.pages || 300) / 2) * 2);
    const markAt = (x) => (x === split ? mark : markFrom);
    const numberAt = (x, left) => {
      const mk = markAt(x);
      if (!mk || mk.n == null) return pageAt(x) + (left ? 0 : 1);
      if (!left) return mk.n;
      return /^\d+$/.test(mk.n) && +mk.n > 1 ? String(+mk.n - 1) : '';
    };
    const sheets = [];
    let markTop = 0.5;
    const sheet = (h, x, left) => {
      // Each page runs a little PAST the gutter (there it lies behind the other page), so the two meet with no gap.
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(b.width - 0.01 + GUTTER_LAP, b.height - 0.02, 24, 1),
        new THREE.MeshStandardMaterial({ map: tex(spreadPage(b, numberAt(x, left), left, left ? null : markAt(x))), roughness: 0.92, envMapIntensity: 0.3 }));
      if (!left && x === split && mesh.material.map.image.markTop != null) markTop = mesh.material.map.image.markTop;
      // Paper facing the reader is bright: lit by the scene alone the page came out tan and the print hard to read.
      mesh.material.emissive.setHex(0x4a4a4a);
      mesh.material.emissiveMap = mesh.material.map;
      mesh.rotation.y = left ? -Math.PI / 2 : Math.PI / 2;
      mesh.position.set(x + (left ? 0.003 : -0.003), 0, (0.01 + GUTTER_LAP) / 2);
      mesh.receiveShadow = true;
      mesh.updateMatrix();
      bendMaterial(mesh.material, { bend: h.bend, cuts: { value: new THREE.Vector4() } }, mesh.matrix, b.width);
      h.hold.add(mesh);
      sheets.push(mesh);
    };
    sheet(F, hi, true);
    sheet(B, lo, false);
    if (M) { sheet(M, hi, false); sheet(M, lo, true); }
    // Behind the gutter the two halves stand apart in a narrow wedge (they stay short of flat), and the
    // spine's rounding and creases leave notches: a block of paper fills it, so nothing shows through
    // between the pages from the front, the top or the bottom (Alexis).
    const deep = Math.min(b.thickness / 2 + split, b.thickness / 2 - split, 0.6) - 0.012;
    let fill = null;
    if (deep > 0.01) {
      fill = new THREE.Mesh(new THREE.BoxGeometry(deep, b.height + 0.006, 2 * (deep * Math.tan(SPREAD_V) + 0.07)),
        new THREE.MeshStandardMaterial({ color: 0xd8ccb0, roughness: 0.95, envMapIntensity: 0.2 }));
      fill.position.set(split - 0.008 - deep / 2, 0, b.width / 2);
      fill.visible = false;
      m.add(fill);
    }
    // My note hangs on the right-hand half, so it floats over that page however the half lies.
    const note = mark && mark.note ? makeNote(mark) : null;
    if (note) { note.userData.top = (0.5 - markTop) * (b.height - 0.02); B.hold.add(note); }
    for (const h of parts) m.add(h.pivot);
    m.traverse((o) => o.layers.set(u.front ? 1 : 0));
    u.spread = { split, mark, note, parts, F, B, M, moved, twins, sheets, fill, p: 0, v: 0, target: 1,
      leaf: M ? { from, q: 0, v: 0, deeper: split < from } : null };
    turnSpread(m);
  }
  function turnSpread(m) {
    const s = m.userData.spread, b = data[m.userData.index], e = Math.max(0, Math.min(1.03, s.p));
    const aF = -(Math.PI - SPREAD_V) * e, aB = -SPREAD_V * e;   // both halves rise towards the reader from the gutter: a shallow valley
    const q = s.leaf ? ease(Math.max(0, Math.min(1, s.leaf.q))) : 1;
    const hx = s.leaf ? s.leaf.from + (s.split - s.leaf.from) * q : s.split;   // the hinge: along the spine, at the open page
    for (const h of s.parts) {
      h.pivot.position.set(hx, 0, b.width / 2);
      h.hold.position.set(-hx, 0, -b.width / 2);
    }
    s.F.pivot.rotation.y = aF;
    s.B.pivot.rotation.y = aB;
    if (s.M) s.M.pivot.rotation.y = s.leaf.deeper ? aB + (aF - aB) * q : aF + (aB - aF) * q;
    // The bend (#63): each half's page swells towards the reader; pages being turned go flat on the way over.
    const crest = BEND * b.width * Math.min(1, e);
    s.F.bend.value = -crest;
    s.B.bend.value = crest;
    if (s.M) s.M.bend.value = crest * (s.leaf.deeper ? 1 - 2 * q : 2 * q - 1);
    for (const h of s.parts) for (const o of h.hold.children) {
      if (o.userData.flag) o.position.x = o.userData.x0 + h.bend.value * bendShape((b.width / 2 - o.position.z) / b.width);   // the tabs go with their page
    }
    if (s.fill) s.fill.visible = !s.leaf && e > 0.985;   // only once the halves have closed round it
  }
  // Shut for good: the body is whole again and the halves are gone.
  function dropSpread(m) {
    const u = m.userData, s = u.spread;
    if (!s) return;
    for (const o of s.moved) {
      if (o.userData.whole) { o.material = o.userData.whole; o.userData.whole = null; o.geometry = o.userData.wholeGeo; o.userData.wholeGeo = null; o.customDepthMaterial = undefined; }
      if (o.userData.flag && o.userData.x0 != null) { o.position.x = o.userData.x0; o.userData.x0 = null; }
      m.add(o);
    }
    for (const h of s.parts) { for (const mat of h.mats) mat.dispose(); m.remove(h.pivot); }
    for (const sh of s.sheets) { sh.geometry.dispose(); sh.material.map.dispose(); sh.material.dispose(); }
    if (s.fill) { m.remove(s.fill); s.fill.geometry.dispose(); s.fill.material.dispose(); }
    if (s.note) { s.note.removeFromParent(); s.note.geometry.dispose(); s.note.material[0].map.dispose(); for (const mat of s.note.material.slice(0, 2)) mat.dispose(); }
    u.spread = null;
    m.traverse((o) => o.layers.set(u.front ? 1 : 0));
  }
  // The pages have been turned over: the book is in two parts again, open at the new page.
  function settle(m) {
    const s = m.userData.spread;
    if (!s || !s.leaf) return;
    const { split, mark, p, v, target } = s;
    dropSpread(m);
    buildSpread(m, split, null, mark);
    Object.assign(m.userData.spread, { p, v, target });
    turnSpread(m);
  }
  // What each tab's page prints (#58): the book's hl.json, fetched once, when a tab is first clicked.
  function marksOf(m) {
    const u = m.userData, b = data[u.index];
    if (!u.marks) u.marks = fetch(b.href + 'hl.json').then((r) => (r.ok ? r.json() : [])).catch(() => []);
    return u.marks;
  }
  function openAt(m, flag) {
    marksOf(m).then((marks) => {
      if (m !== opened) return;   // put back in the meantime
      const u = m.userData, b = data[u.index];
      const lim = Math.max(0, b.thickness / 2 - 0.04);
      const split = Math.max(-lim, Math.min(lim, (flag.tab.userData.x0 != null ? flag.tab.userData.x0 : flag.tab.position.x) + 0.012));   // just in front of the tab's page
      const mark = marks[flag.k] || null;
      settle(m);
      if (u.spread && (Math.abs(u.spread.split - split) > 1e-4 || u.spread.mark !== mark)) {
        // Open already, at another page: the pages between are turned over, as a hand would (Alexis); a book
        // that is still opening simply opens at the new page.
        const { p, split: from, mark: markFrom } = u.spread;
        dropSpread(m);
        buildSpread(m, split, p > 0.98 ? from : null, mark, markFrom);
        u.spread.p = p;
        turnSpread(m);
      } else if (!u.spread) buildSpread(m, split, null, mark);
      u.spread.target = 1;
      animate();
    });
  }
  function shut(m) {
    if (!m || !m.userData.spread || !m.userData.spread.target) return false;
    settle(m);
    m.userData.spread.target = 0;
    animate();
    return true;
  }

  // Pointer: hover pulls a book half out; a click takes it out of the shelf.
  const ray = new THREE.Raycaster();
  ray.layers.enable(1);
  const ndc = new THREE.Vector2();
  const canvas = renderer.domElement;
  const pad = stage;   // the canvas takes no pointer events (#76): the stage, under it, takes the pointer

  let onCard = false;   // the last pick landed on a book's card
  let under = [];       // everything the last pick's ray went through, nearest first
  function pick(ev) {
    const r = canvas.getBoundingClientRect();
    ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    // The taken-out book is drawn over everything, so it is also hit before everything.
    let hits = opened ? ray.intersectObject(opened, true) : [];
    if (!hits.length) hits = ray.intersectObjects(meshes, true);
    under = hits;
    const hit = hits[0];
    onCard = !!(hit && hit.object.userData.isCard);
    if (!hit) return null;
    let o = hit.object;
    while (o && !o.userData.isBook) o = o.parent;
    return o || null;
  }

  function hover(m, ev) {
    if (m === hovered) return;
    if (hovered) hovered.userData.target = 0;
    hovered = m;
    if (m) m.userData.target = SLIDE * data[m.userData.index].width;
    animate();
  }

  // The pointer on the taken-out book's card: the card shows that it can be clicked.
  function heat(on) {
    const card = opened && opened.userData.card;
    if (!card || card.userData.hot === on) return;
    card.userData.hot = on;
    card.userData.paint(on);
    updateView();
  }

  // A drag on the taken-out book turns it in the hand (#44): sideways about the view's upright, up and
  // down about its level, freely, so the tabs, the spine and the back can all be looked at.
  let drag = null, dragged = false;
  pad.addEventListener('pointerdown', (ev) => {
    dragged = false;
    if (!opened || ev.button > 0 || pick(ev) !== opened || onCard) return;
    drag = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, moved: 0 };
    pad.setPointerCapture(ev.pointerId);
    ev.preventDefault();
  });
  const endDrag = (ev) => {
    if (!drag || ev.pointerId !== drag.id) return;
    drag = null;
    pad.style.cursor = '';
  };
  pad.addEventListener('pointerup', endDrag);
  pad.addEventListener('pointercancel', endDrag);

  pad.addEventListener('pointermove', (ev) => {
    if (drag && ev.pointerId === drag.id) {
      const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
      drag.x = ev.clientX; drag.y = ev.clientY;
      drag.moved += Math.abs(dx) + Math.abs(dy);
      if (drag.moved > 4 && opened) {
        dragged = true;   // the click that ends a drag doesn't put the book back
        pad.style.cursor = 'grabbing';
        dq.setFromAxisAngle(UP, dx * 0.006).multiply(dq2.setFromAxisAngle(RIGHT, dy * 0.006));
        opened.userData.spin.premultiply(dq).normalize();
        animate();   // the frame loop places the book and lets its tabs sway
      }
      return;
    }
    if (ev.pointerType === 'touch') return;
    // One look under the pointer a frame, however many moves arrive in it (a ray through every book is not free).
    trail.x += ev.movementX || 0; trail.y += ev.movementY || 0; trail.ev = ev;
    if (!trail.raf) trail.raf = requestAnimationFrame(pointerMoved);
  });
  const trail = { x: 0, y: 0, ev: null, raf: 0 };
  function pointerMoved() {
    const ev = trail.ev, mx = trail.x, my = trail.y;
    trail.raf = 0; trail.x = 0; trail.y = 0;
    if (drag) return;
    // Hover holds while the pointer is still over the hovered book: a book sliding forward can bring a
    // neighbour under the pointer, and switching back and forth between them is the flicker.
    let m = pick(ev);
    brush(under, mx, my);
    const card = onCard;
    if (hovered && m !== hovered && ray.intersectObject(hovered, true).length) m = hovered;
    hover(m, ev);
    heat(card && m === opened);
    // The taken-out book can be grabbed; its card and the books on the shelf are clicked.
    const onTab = m === opened && under[0] && under[0].object.userData.flag && under[0].object.userData.flag.owner === opened;
    pad.style.cursor = !m ? '' : m === opened && !card && !onTab ? 'grab' : 'pointer';
    animate();
  }
  pad.addEventListener('pointerleave', () => { if (!drag) { hover(null, {}); heat(false); pad.style.cursor = ''; } });
  pad.addEventListener('click', (ev) => {
    if (dragged) { dragged = false; return; }
    // A click takes the book out of the shelf (#44); a click on it again, or anywhere else, puts it back.
    // A click on its card opens the book's page in a new tab, so the shelf stays where it is.
    const m = pick(ev);
    if (m && m === opened && onCard) { window.open(data[m.userData.index].href, '_blank', 'noopener'); return; }
    // A click on one of its sticky tabs opens the book there (#58); a click on the open book shuts it.
    if (m && m === opened) {
      const flag = under[0] && under[0].object.userData.flag;
      if (flag && flag.owner === opened) { openAt(opened, flag); return; }
      if (under[0] && under[0].object.userData.isNote) return;   // the note is read, not clicked
      if (shut(opened)) return;
    }
    setOpen(m && m !== opened ? m : null);
  });
  document.addEventListener('pointerdown', (ev) => { if (opened && !stage.contains(ev.target)) setOpen(null); });

  // A pinch zooms the taken-out book, and only the book (#55): the page keeps its size. The point under the
  // fingers stays where it is, so a detail can be pinched into; back at its own size the book is centred again.
  const homeNdc = new THREE.Vector3();
  function zoomTo(z, clientX, clientY) {
    if (!opened) return;
    const u = opened.userData, b = data[u.index], z0 = u.zoom || 1;
    z = Math.min(ZOOM_MAX, Math.max(1, z));
    if (z === z0 || !u.home || !u.ppi) return;
    const r = canvas.getBoundingClientRect();
    homeNdc.copy(u.home).project(camera);
    // The pinch's place, in inches right of and above where the book is held.
    const qx = (clientX - (r.left + (homeNdc.x + 1) / 2 * r.width)) / u.ppi;
    const qy = ((r.top + (1 - homeNdc.y) / 2 * r.height) - clientY) / u.ppi;
    const pan = u.pan || (u.pan = { x: 0, y: 0 });
    // The book may be moved only as far as it has grown, so it can never be pinched out of sight.
    const mx = (z - 1) * b.width / 2, my = (z - 1) * (b.height + TAB_ROOM) / 2;
    pan.x = Math.min(mx, Math.max(-mx, qx - (qx - pan.x) * z / z0));
    pan.y = Math.min(my, Math.max(-my, qy - (qy - pan.y) * z / z0));
    u.zoom = z;
    animate();
  }
  // A trackpad pinch arrives as a wheel event with ctrlKey set (Chrome, Firefox, Edge); stopping it stops
  // the browser's own zoom of the page. Taken anywhere on the page while a book is out.
  document.addEventListener('wheel', (ev) => {
    if (!opened || !ev.ctrlKey || (solo && !stage.contains(ev.target))) return;
    ev.preventDefault();
    const dy = Math.max(-60, Math.min(60, ev.deltaY * (ev.deltaMode === 1 ? 16 : 1)));
    zoomTo((opened.userData.zoom || 1) * Math.exp(-dy * 0.01), ev.clientX, ev.clientY);
  }, { passive: false });
  // Safari reports the pinch as gesture events instead (trackpad on the Mac, fingers on iOS).
  let fingers = 0, pinch = null;
  document.addEventListener('gesturestart', (ev) => {
    if (!opened || (solo && !stage.contains(ev.target))) return;
    ev.preventDefault();
    if (!fingers) pinch = { zoom: opened.userData.zoom || 1 };
  }, { passive: false });
  document.addEventListener('gesturechange', (ev) => {
    if (!opened || (solo && !stage.contains(ev.target))) return;
    ev.preventDefault();
    if (!fingers && pinch) zoomTo(pinch.zoom * ev.scale, ev.clientX, ev.clientY);
  }, { passive: false });
  document.addEventListener('gestureend', (ev) => { if (opened) ev.preventDefault(); if (!fingers) pinch = null; }, { passive: false });
  // Two fingers on a touch screen: their distance is the zoom, their midpoint the place that stays put.
  const span = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  pad.addEventListener('touchstart', (ev) => {
    fingers = ev.touches.length;
    if (!opened || fingers !== 2) return;
    ev.preventDefault();
    drag = null;
    dragged = true;   // lifting the fingers doesn't put the book back
    pinch = { zoom: opened.userData.zoom || 1, span: span(ev.touches) };
  }, { passive: false });
  pad.addEventListener('touchmove', (ev) => {
    if (!opened || ev.touches.length !== 2 || !pinch || !pinch.span) return;
    ev.preventDefault();
    drag = null;
    const t = ev.touches;
    zoomTo(pinch.zoom * span(t) / pinch.span, (t[0].clientX + t[1].clientX) / 2, (t[0].clientY + t[1].clientY) / 2);
  }, { passive: false });
  const touchEnd = (ev) => { fingers = ev.touches.length; if (fingers < 2) pinch = null; };
  pad.addEventListener('touchend', touchEnd);
  pad.addEventListener('touchcancel', touchEnd);
  // With a book taken out, ← and → put it back and take out its neighbour on the shelf (#44); the shelf
  // scrolls along when the neighbour's place is near the edge of the view or out of it.
  let following = 0;   // until this time the shelf is scrolling by itself, which doesn't put the book back
  // The shelf's own scroll for that: slow out of rest, slow into rest (the browser's smooth scroll starts at
  // full speed and is over too quickly to read as the shelf moving).
  let gliding = 0;
  function glide(to) {
    cancelAnimationFrame(gliding);
    const from = stage.scrollLeft, t0 = performance.now(), ms = reduceMotion ? 0 : Math.min(1100, 520 + Math.abs(to - from) * 0.5);
    const frame = (now) => {
      const q = ms ? Math.min(1, (now - t0) / ms) : 1;
      following = now + 150;
      stage.scrollLeft = from + (to - from) * (q < 0.5 ? 4 * q * q * q : 1 - Math.pow(-2 * q + 2, 3) / 2);
      if (q < 1) gliding = requestAnimationFrame(frame);
    };
    gliding = requestAnimationFrame(frame);
  }
  function step(by) {
    let i = opened.userData.index + by;
    while (meshes[i] && !meshes[i].userData.isBook) i += by;
    const m = meshes[i];
    if (!m) return;
    setOpen(m);
    const W = view.clientWidth, slot = (m.userData.base.x + unit / 2) * SPPI - stage.scrollLeft;
    if (slot < W * 0.2 || slot > W * 0.8) {
      glide(slot + stage.scrollLeft - W / 2);
    }
  }
  document.addEventListener('keydown', (ev) => {
    if (!opened || ev.metaKey || ev.ctrlKey || ev.altKey) return;
    if (ev.key === 'Escape') { if (!shut(opened)) setOpen(null); }
    // (Not on a book's own page: there is no neighbour to step to, and the keys belong to the page.)
    else if (!solo && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) { ev.preventDefault(); step(ev.key === 'ArrowLeft' ? -1 : 1); }
  });
  stage.addEventListener('scroll', () => {
    // Scrolling on along the shelf puts the book back (a few pixels of trackpad drift don't).
    if (performance.now() < following) openedAt = stage.scrollLeft;
    else if (opened && Math.abs(stage.scrollLeft - openedAt) > 24) setOpen(null);
    updateView();
  }, { passive: true });

  let raf = 0;
  const onResize = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(layout); };
  new ResizeObserver(onResize).observe(stage);
  // On a book's own page the canvas is as wide as the WINDOW, which can change while the stage does not.
  if (solo) window.addEventListener('resize', onResize);
  // The graphics context can be taken away (memory pressure, a sleeping laptop). three.js builds everything
  // again when it comes back, but frames are only drawn here when something moves: ask for one.
  canvas.addEventListener('webglcontextlost', (ev) => ev.preventDefault());
  // What three.js cannot bring back by itself: the paper colour behind the scene (it came back black) and the
  // room the books reflect, which was drawn into a texture that went with the context.
  canvas.addEventListener('webglcontextrestored', () => {
    renderer.setClearColor(0xfffff8, 0);
    scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
    renderer.shadowMap.needsUpdate = true;
    calm = false;
    render(); animate();
  });
  if (solo) ensure(meshes[0]);
  if (solo && meshes[0] && meshes[0].userData.isBook) { setOpen(meshes[0]); meshes[0].userData.open = 1; meshes[0].userData.intro = reduceMotion ? 1 : 0;
    // It lands as a book lying in the hand, not square to the page (Alexis): leaning to the left, its top tipped
    // away so the bottom edge shows, the spine a little towards the reader. A drag turns it on from there.
    meshes[0].userData.spin.setFromAxisAngle(FWD, REST_LEAN).multiply(dq.setFromAxisAngle(RIGHT, REST_TIP)).multiply(dq.setFromAxisAngle(UP, REST_YAW));
    meshes[0].userData.introKind = INTROS[(/[?&]intro=(\d+)/.exec(location.search) || [0, Math.floor(Math.random() * INTROS.length)])[1] % INTROS.length]; }   // in the hand from the first frame, swirling in (#67)
  layout();
  if (solo) animate();
  // The books in view (and a little to each side, for their shadows) before the first frame; the rest after
  // it, a few milliseconds' worth a frame, always those nearest to what is in view (#65).
  const viewX = () => -unit / 2 + (stage.scrollLeft + view.clientWidth / 2) / SPPI;
  const unbuilt = () => meshes.filter((m) => m.userData.isBook && !m.userData.built && m.userData.base);
  {
    const cx = viewX(), reach = view.clientWidth / SPPI / 2 + 8;
    for (const m of unbuilt()) if (Math.abs(m.userData.base.x - cx) < reach) ensure(m);
    render();
  }
  const buildRest = () => {
    const todo = unbuilt();
    if (!todo.length) { performance.mark('shelf:all'); return; }
    const cx = viewX(), t0 = performance.now();
    todo.sort((a, c) => Math.abs(a.userData.base.x - cx) - Math.abs(c.userData.base.x - cx));
    const reach = view.clientWidth / SPPI / 2 + 8;
    let k = 0, seen = false;
    do { seen = seen || Math.abs(todo[k].userData.base.x - cx) < reach; ensure(todo[k++]); } while (k < todo.length && performance.now() - t0 < 12);
    if (seen) render();   // only a book that can be seen (or throws a shadow into view) needs a new frame
    requestAnimationFrame(buildRest);
  };
  requestAnimationFrame(buildRest);
  // A link of the page that the book covers takes no click (#76): only links that can be seen work. Whether
  // the book is drawn over the point is read from the frame itself (drawn again first: the drawing buffer is
  // gone once a frame has been shown).
  const covered = (cx, cy) => {
    const r = canvas.getBoundingClientRect();
    if (cx < r.left || cx >= r.right || cy < r.top || cy >= r.bottom) return false;
    const was = calm; calm = false; render(); calm = was;
    const gl = renderer.getContext(), k = canvas.width / r.width, px = new Uint8Array(4);
    gl.readPixels(Math.floor((cx - r.left) * k), Math.floor((r.bottom - cy) * k), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return px[3] > 127;
  };
  document.addEventListener('click', (ev) => {
    const a = ev.target.closest && ev.target.closest('a, button');
    if (!a || stage.contains(a) || a.closest('nav.topnav, .shelf-years')) return;
    if (covered(ev.clientX, ev.clientY)) { ev.preventDefault(); ev.stopPropagation(); }
  }, true);
  // A book's page opened with #tab=N in its address shows the book open at its Nth highlight (#58).
  const want = solo && /[#&]tab=(\d+)/.exec(location.hash);
  // (Once it has arrived: a book that opens while it is still walking in is two things at once.)
  // The frame loop opens it when the entrance is over: a timer ran on the clock, the entrance runs on frames,
  // and in a slow or background tab the two came apart.
  if (want && opened && opened.userData.flags[+want[1]]) { opened.userData.pendingTab = opened.userData.flags[+want[1]]; animate(); }
  stage.dataset.ready = 'true';
  performance.mark('shelf:ready');
  requestAnimationFrame(() => requestAnimationFrame(() => performance.mark('shelf:drawn')));
}

function start() {
  const stage = document.getElementById('shelf');
  const el = document.getElementById('shelf-data');
  if (!stage || !el) return;
  const data = JSON.parse(el.textContent);
  if (!data.length) return;
  measureSeries(data);
  const solo = stage.dataset.solo !== undefined;   // a book's own page (#57)
  // The shelf is drawn once every cover is in (or after 20 s), so nothing is swapped in on screen later.
  const loading = document.createElement('div');
  if (!solo) {
    loading.className = 'shelf-loading';
    const bar = document.createElement('div');
    bar.className = 'shelf-bar';
    loading.fill = bar.appendChild(document.createElement('i'));
    loading.line = document.createElement('div');
    loading.append(bar, loading.line);
    stage.appendChild(loading);
  }
  performance.mark('shelf:start');
  preload(data, loading).then((assets) => {
    performance.mark('shelf:covers');
    try {
      main(stage, data, assets, solo);
    } catch (err) {
      // No WebGL: the list under the shelf still has every book (a book's page still has its cover picture).
      console.warn('bookshelf: 3D view unavailable', err);
      // data-failed (feed.css): the shelf's stage is taken away; a book's page shows its cover picture instead.
      if (!solo) { stage.replaceChildren(); for (const y of document.querySelectorAll('.shelf-years, .shelf-canvas')) y.hidden = true; }
      stage.dataset.failed = 'true';
    }
    loading.remove();
  });
}
start();