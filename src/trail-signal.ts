// Playback prints, not a second analyser. The caller owns sampling, the clock,
// the visible canvas and the single reusable full-size backing store.
type Pen = CanvasRenderingContext2D;
type Paint = string | CanvasGradient;
type Plate = {
  mode: "2d" | "3d" | "classic";
  width: number;
  height: number;
  dpr: number;
  night: boolean;
  preview: boolean;
};
type Playback = Plate & {
  elapsed?: number;
  duration?: number;
  clock: (seconds: number) => string;
  reduced: boolean;
  signal?: { bands: Float32Array; energy: number };
  sleeve?: {
    image: HTMLImageElement;
    missing: string;
    format: string;
    rate: string;
    nextLabel: string;
    nextTitle: string;
  };
};

const art = {
  grain: () => new URL("./assets/style/trail-print/grain.webp", import.meta.url).href,
  well: () => new URL("./assets/style/trail-print/well.webp", import.meta.url).href,
  dome: () => new URL("./assets/style/trail-print/dome.webp", import.meta.url).href,
  orrery: () => new URL("./assets/style/trail-print/orrery.webp", import.meta.url).href,
  flight: () => new URL("./assets/style/trail-print/flight.webp", import.meta.url).href,
};
type ImageFor = (name: keyof typeof art) => HTMLImageElement | undefined;
const tau = 2 * Math.PI, slant = 24 * Math.PI / 180;
const paper = "#f4eedb", ink = "#1e191c", gold = "#eca93b", sage = "#87c0af", rust = "#9a2d28";
const poster = '900 100px "Pioneer Display", Montserrat, sans-serif';
const mono = '"Archive Mono", Consolas, MiSans, monospace';
const small = (p: Plate) => p.preview || p.width < 530 || p.height < 230;
const clamp = (v: number) => Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
const ready = (im: HTMLImageElement) => im.complete && im.naturalWidth > 0 && im.naturalHeight > 0;

function path(c: Pen, xy: number[]) {
  c.beginPath();
  c.moveTo(xy[0], xy[1]);
  for (let i = 2; i < xy.length; i += 2) c.lineTo(xy[i], xy[i + 1]);
}
function rule(c: Pen, color: Paint, width: number, ...xy: number[]) {
  path(c, xy);
  c.strokeStyle = color;
  c.lineWidth = width;
  c.stroke();
}
function shape(c: Pen, color: Paint, ...xy: number[]) {
  path(c, xy);
  c.fillStyle = color;
  c.fill();
}
function disc(c: Pen, x: number, y: number, r: number, color: Paint, stroke = 0) {
  c.beginPath();
  c.arc(x, y, r, 0, tau);
  if (stroke) { c.strokeStyle = color; c.lineWidth = stroke; c.stroke(); }
  else { c.fillStyle = color; c.fill(); }
}
function label(c: Pen, value: string, x: number, y: number, size: number, color: string, align: CanvasTextAlign = "left") {
  c.font = `600 ${size}px ${mono}`;
  c.textBaseline = "middle";
  c.textAlign = align;
  c.fillStyle = color;
  c.fillText(value, x, y);
}
// Fit by cap height, never negative tracking. Pioneer is the display face only;
// the actual title/artist remain DOM strings in the shared UI font.
function caps(c: Pen, value: string, x: number, top: number, cap: number, width: number, color: string, center = false) {
  c.save();
  c.font = poster;
  c.fontKerning = "normal";
  c.textAlign = center ? "center" : "left";
  c.textBaseline = "alphabetic";
  const k = Math.min(width / Math.max(1, c.measureText(value).width), cap / 75);
  c.translate(x, top + 75 * k);
  c.scale(k, k);
  c.fillStyle = color;
  c.fillText(value, 0, 0);
  c.restore();
}
function plateMark(c: Pen, p: Plate, text: string, fg: string, bg: string) {
  if (small(p)) return;
  const x = .035 * p.width, y = Math.min(.055 * p.height, .146 * p.height - 27), s = Math.max(10, Math.min(p.height * .025, p.width * .012));
  c.fillStyle = fg;
  c.fillRect(x, y, s * 3.35, s * 2.1);
  caps(c, p.mode.toUpperCase(), x + s * .54, y + s * .41, s * 1.27, s * 2.3, bg);
  label(c, text, x + 4.2 * s, y + 1.08 * s, s, fg);
}

// Only measured sound adds height. The carriage indicates progress; don't
// repeat the transport's two digital clocks directly above it.
function strip(c: Pen, p: Playback) {
  const {width: w, height: h, signal} = p;
  const miniature = small(p), columns = miniature ? 32 : 80;
  const step = w * .9 / columns, unit = h * .009;
  for (let i = 0; i < columns; i++) {
    const a = Math.abs((i + .5) * 2 / columns - 1);
    const level = signal ? clamp(signal.bands[Math.floor(a * signal.bands.length)]) : 0;
    c.fillStyle = level ? (a < .17 ? gold : paper) : "#f4eedb70";
    const x = w / 2 + (i - columns / 2 + .35) * step;
    for (let j = 0; j <= Math.round(Math.sqrt(level) * 7); j++) {
      c.fillRect(x, h * .958 - unit * j, .3 * step, Math.max(1, .6 * unit));
    }
  }
}

// 2D / ASCENT. All beam edges, station leaders and the carriage use the same
// ground/orbit section. The print tapers in perspective, the time scale doesn't.
function route({width: w, height: h}: Plate, t: number) {
  return {x: w * (.165 + .635 * t), y: h * (.803 - .64 * t)};
}

function station(c: Pen, x: number, y: number, scale: number, night: boolean) {
  c.save();
  c.translate(x, y);
  c.scale(scale, scale);
  // Survey dish, pivot, ladder and open truss of the launch gantry.
  c.save();
  c.translate(-70, -18);
  c.rotate(.56);
  c.fillStyle = ink;
  c.beginPath(); c.ellipse(0, 0, 29, 14, 0, 0, Math.PI); c.fill();
  rule(c, ink, 1, -29, 0, 0, -21, 29, 0);
  rule(c, ink, 1.5, 0, -24, 0, 0);
  disc(c, 0, -21, 2.2, ink);
  if (night) rule(c, paper, 1, -29, 0, 29, 0);
  c.restore();
  shape(c, ink, -74, -13, -68, -13, -61, 6, -82, 6);
  rule(c, ink, 1.7, -29, 0, -20, -78, -16, -78, -8, 0);
  rule(c, ink, 1, -18, -94, -18, -78, -48, 3);
  if (night) {
    rule(c, "#f4eedbba", 1, -30, 0, -21, -78, -17, -78, -9, 0);
    disc(c, -18, -94, 1.8, gold);
  }
  for (let i = 0; i < 7; i++) {
    const z = -10 * i;
    rule(c, ink, 1, -29 + i, z, -8 - i, z, -28 + i, z - 10, -9 - i, z - 10, -29 + i, z);
    if (i % 2 === 1) rule(c, ink, 2.4, -31 + i, z, -3, z);
  }
  shape(c, ink, -6, 0, -3, -47, 0, -58, 3, -47, 6, 0);
  rule(c, paper, 1.2, 0, -43, 0, -21);
  c.restore();
}

function ascent(c: Pen, p: Plate) {
  const {width: w, height: h, night} = p;
  const fg = night ? paper : ink, sky = night ? "#18181e" : "#efe8cb";
  const u = Math.min(w * .48, h), hair = Math.max(.65, u / 670);
  c.fillStyle = sky;
  c.fillRect(0, 0, w, h);
  const end = route(p, 1), start = route(p, 0), r = Math.min(.31 * w, .625 * h);
  if (night) {
    c.save(); c.translate(start.x - .054 * u, start.y); c.scale(1.86, 1);
    const dawn = c.createRadialGradient(0, 0, 0, 0, 0, .287 * u);
    dawn.addColorStop(0, "#edb96b"); dawn.addColorStop(.45, "#a36141"); dawn.addColorStop(1, "#703b2600");
    disc(c, 0, 0, .287 * u, dawn); c.restore();
  }
  // Offset lithographic plate: a cut sun with a second, hatched exposure.
  disc(c, end.x, end.y, r, night ? "#a13c29" : "#c3482c");
  c.save();
  c.clip();
  disc(c, end.x + r * .35, end.y - r * .23, r * .96, night ? "#211e24" : "#923029");
  c.clip();
  const pitch = r / (small(p) ? 20 : 74);
  for (let i = -65; i < 110; i++) {
    const y = end.y + pitch * i;
    rule(c, "#f4eedb30", pitch * .32, end.x - r, y, end.x + r, y - r * .89);
  }
  c.restore();
  for (const k of [1.02, 1.135, 1.16]) disc(c, end.x, end.y, r * k, night ? "#e7d6b774" : "#3a251e75", hair);
  // Deep space beyond the survey arc. A single, very small distant body.
  disc(c, .532 * w, .108 * h, .026 * u, fg);
  disc(c, .532 * w, .108 * h, .037 * u, fg, hair);
  const fan = (v: number) => end.y + (start.y - end.y + v * h) / .635 * .8;
  shape(c, ink, 0, fan(-.123), end.x, end.y, 0, fan(.235));
  // Lay down the inks back to front so that anti-aliasing can't split them.
  for (const [top, color] of [[-.095, sage], [.002, gold], [.099, rust]] as const) {
    shape(c, color, 0, fan(top), end.x, end.y, 0, fan(.196));
  }
  for (const a of [-.15, -.138, .255, .298, .31, .32]) rule(c, fg, hair, 0, fan(a), end.x, end.y);
  rule(c, ink, u * .016, start.x, start.y, end.x, end.y);
  rule(c, paper, hair, start.x, start.y, end.x, end.y);
  disc(c, end.x, end.y, u * .059, paper, hair * 1.8);
  disc(c, end.x, end.y, u * .042, paper);
  disc(c, end.x, end.y, u * .025, ink);
  rule(c, paper, hair, end.x, 0, end.x, end.y - .036 * u);
  rule(c, paper, hair, end.x + .036 * u, end.y, w, end.y);
  // Unequal hangars, the range office and a tracking dome disappear behind
  // the limb. They are part of the print, not a second set of signal bars.
  const apron = .815 * h;
  for (const [left, span, height] of [[0, 13, 45], [13, 25, 31], [39, 10, 67], [49, 31, 33],
    [81, 24, 24], [105, 32, 19], [137, 22, 25], [168, 34, 26], [203, 11, 40], [214, 45, 28],
    [259, 20, 38], [279, 9, 67], [288, 17, 27], [306, 34, 23], [341, 24, 19]]) {
    const x = left * w / 1000, width = span * w / 1000, top = apron - height * u / 1000;
    c.fillStyle = "#161419"; c.fillRect(x, top, width, .055 * h + apron - top);
    if (night) {
      rule(c, "#f1c07bb0", hair, x, top, x + width, top);
      for (let z = top + 4 * hair; z < apron - .012 * h; z += 6 * hair) {
        c.fillStyle = left % 3 ? "#dab8789e" : "#c2e4d485";
        c.fillRect(x + width * .14, z, width * .57, hair * 1.3);
      }
    }
  }
  disc(c, .236 * w, apron - .025 * u, .019 * u, "#161419");
  station(c, start.x, start.y, u / 500, night);
  c.fillStyle = "#151418";
  c.beginPath(); c.moveTo(0, .807 * h); c.quadraticCurveTo(.4 * w, .782 * h, w, .88 * h);
  if (night) { c.lineWidth = hair; c.strokeStyle = "#e7d6b76b"; c.stroke(); }
  c.lineTo(w, h); c.lineTo(0, h); c.fill();
  const cap = Math.min(.218 * h, .09 * w);
  caps(c, "ASCENT", .033 * w, .147 * h, cap, .46 * w, fg);
  plateMark(c, p, "SURFACE TO ORBIT", fg, sky);
}

function climb(c: Pen, p: Playback, duration: number, progress: number | undefined) {
  const {width: w, height: h, night} = p;
  const u = Math.min(w * .48, h), a = route(p, 0), b = route(p, 1);
  const size = Math.max(11, .022 * u);
  if (!small(p)) for (let i = 1; i <= 4; i++) {
    const q = route(p, i / 4), y = q.y + (.113 + .009 * (4 - i)) * h;
    const x = q.x + .075 * w, color = i > 2 || night ? paper : ink;
    rule(c, color, Math.max(1, u / 525), q.x, q.y, q.x, y - .035 * h, x - .043 * w, y - .035 * h, x - .043 * w, y, x, y);
    disc(c, q.x, q.y, u * .007, color);
    const value = duration ? p.clock(duration * i / 4) : "--:--";
    c.fillStyle = ink;
    c.fillRect(x, y - size * .86, (value.length * .63 + 1.2) * size, size * 1.72);
    label(c, value, x + .54 * size, y, size, paper);
  }
  if (progress == null) return;
  const current = route(p, progress), energy = p.reduced ? 0 : clamp(p.signal?.energy ?? 0);
  rule(c, ink, .018 * u, a.x, a.y, current.x, current.y);
  rule(c, paper, .008 * u, a.x, a.y, current.x, current.y);
  c.save();
  c.translate(current.x, current.y);
  c.rotate(Math.atan2(b.y - a.y, b.x - a.x));
  c.scale(u / 500, u / 500);
  for (const direction of [-1, 1]) {
    rule(c, ink, 2.8, -36 - energy * 85, direction * 16, 0, 0, 6, direction * 16);
    rule(c, paper, 1.1, -36 - energy * 85, direction * 16, 0, 0, 6, direction * 16);
  }
  disc(c, 0, 0, 15 + 7 * energy, ink);
  disc(c, 0, 0, 12 + 7 * energy, paper);
  shape(c, rust, -6, -8, 10, 0, -6, 8, -3, 0);
  c.restore();
}

// 3D / PARALLAX. The well, photo cut-out and projected orbit share an optical
// centre. The camera sees the rear half of the guide through the cage.
function instrument(p: Plate) {
  // Leave the outer limb of the *projected* orbit, including the near-side
  // carriage, inside the plate even in a tall window or thumbnail.
  const side = Math.min(p.height * .938, p.width * .486);
  const x = Math.min(p.width * .716, p.width - side * .656);
  const y = p.height * (.449 + .056 * clamp(1.68 - p.width / p.height));
  return {x, y, side};
}

// Hand-cut mattes in the original 1672 × 941 dome negative. In particular,
// remove the old armature *between* the legs, not just the sky above it.
// The holes expose the current sky and the guide lines without a pixel
// readback, an extra canvas, or a second set of night/thumbnail bitmaps.
const platform = [
  [0,678, 104,709, 207,729, 280,739, 284,725, 305,725, 337,733, 338,742,
    383,731, 383,718, 405,714, 422,720, 550,696, 556,678, 562,666, 586,654,
    637,648, 746,639, 897,635, 1018,636, 1150,642, 1223,652, 1264,663,
    1282,676, 1287,696, 1378,706, 1379,696, 1385,693, 1414,693, 1421,696,
    1421,709, 1447,710, 1447,686, 1433,686, 1433,668, 1456,662, 1456,645,
    1462,642, 1488,640, 1515,642, 1519,646, 1519,663, 1548,663, 1548,609,
    1554,606, 1578,602, 1621,602, 1642,606, 1643,658, 1672,656, 1672,941, 0,941],
  [458,740, 544,718, 526,774, 502,774, 499,769, 458,765],
  [639,703, 664,703, 664,691, 720,694, 712,767, 637,769],
  [832,690, 847,689, 847,678, 1007,676, 1025,683, 1021,765, 838,765],
  [1106,686, 1140,687, 1140,702, 1154,704, 1155,767, 1120,766],
  [1197,699, 1213,698, 1219,774, 1210,772],
  [1299,716, 1378,727, 1378,774, 1351,775, 1350,742, 1325,741, 1324,772, 1316,773],
  [1423,732, 1452,734, 1453,762, 1423,770], [1525,685, 1548,685, 1548,723, 1526,726],
];
const tower = [6,676, 59,332, 30,315, 35,254, 68,249, 73,209, 161,194, 201,225,
  221,227, 324,311, 325,328, 316,325, 316,348, 321,354, 321,369, 286,373, 282,727, 6,727];

function observatory(c: Pen, p: Plate, dome: HTMLImageElement) {
  const {width: w, height: h, night} = p;
  const dh = Math.min(w * 941 / 1672, h * 1.266), bottom = .965 * h;
  function expose(outlines: number[][]) {
    c.save(); c.beginPath();
    for (const xy of outlines) {
      c.moveTo(xy[0], xy[1]);
      for (let i = 2; i < xy.length; i += 2) c.lineTo(xy[i], xy[i + 1]);
    }
    c.clip("evenodd");
    c.drawImage(dome, 0, 0, 1672, 941);
    if (night) { c.fillStyle = "#10211c64"; c.fillRect(0, 0, 1672, 941); }
    c.restore();
  }
  // A separate, more distant control tower, planted behind the bridge. Its
  // mast ends below the title rather than being sheared off by the page.
  const k = Math.min(h * .398 / 710, w * .134 / 326);
  c.save(); c.translate(.35 * w - 161 * k, bottom - dh * 146 / 941 - 726 * k); c.scale(k, k);
  const wire = night ? "#e3d8b6" : ink;
  rule(c, wire, 4, 172, 207, 194, 13, 194, 233);
  for (let i = 0; i < 7; i++) rule(c, wire, 2.5, 195, i * 24 + 34, 191 - i * 3, i * 24 + 57, 195, i * 24 + 57);
  disc(c, 194, 13, 6, night ? gold : rust);
  expose([tower]);
  c.restore();
  c.save(); c.translate(0, bottom - dh); c.scale(w / 1672, dh / 941);
  expose(platform);
  c.restore();
}

function parallax(c: Pen, p: Plate, image: ImageFor) {
  const {width: w, height: h, night} = p;
  const {x, y, side} = instrument(p);
  const sky = night ? "#132725" : "#8abda7", fg = night ? paper : ink;
  const dome = image("dome"), well = image("well");
  c.fillStyle = sky; c.fillRect(0, 0, w, h);
  // Diagonal section through the launch chamber; the far opening matches
  // the black sphere at 50% / 47% of the foreground image.
  c.save();
  c.translate(x, y); c.rotate(-slant);
  c.fillStyle = night ? "#407568" : "#6fa08b";
  c.fillRect(-w, -.056 * side, 2 * w, side * .13);
  for (let i = 0; i < 10; i++) {
    const dy = (.084 + .009 * i) * side;
    rule(c, night ? "#9bcbad70" : "#25342c66", .0018 * side, -w, dy, w, dy);
  }
  c.restore();
  disc(c, x, y, side * .378, night ? "#a6bba7" : "#eae4c9");
  disc(c, x, y, side * .359, "#272322");
  if (well) {
    c.save(); c.clip();
    const dw = 1.56 * side, dh = dw * well.naturalHeight / well.naturalWidth;
    c.drawImage(well, x - dw * .75, y - dh * .45, dw, dh);
    c.fillStyle = "#15131566"; c.fillRect(x - side / 2, y - side / 2, side, side);
    c.restore();
  }
  for (const radius of [.391, .422, .429, .554, .57]) disc(c, x, y, radius * side, night ? "#c7f5d477" : "#1e191c7a", side * .0015);
  c.save(); c.translate(x, y);
  for (let i = 0; i < 144; i++) {
    c.rotate(tau / 144);
    c.fillStyle = fg;
    c.fillRect(-side * .001, side * .394, .002 * side, side * (i % 6 ? .008 : .024));
  }
  c.restore();
  if (dome) observatory(c, p, dome);
  const floor = c.createLinearGradient(0, h * .78, 0, h * .95);
  floor.addColorStop(0, "#12131300"); floor.addColorStop(.75, "#121313b0"); floor.addColorStop(1, "#121313");
  c.fillStyle = floor; c.fillRect(0, .78 * h, w, h * .22);
  c.save(); c.translate(x, .896 * h); c.scale(1, .145);
  const shadow = c.createRadialGradient(0, 0, 0, 0, 0, side * .41);
  shadow.addColorStop(0, "#080808cf"); shadow.addColorStop(1, "#08080800");
  disc(c, 0, 0, side * .41, shadow); c.restore();
  // Two cut beams diverge from the pivot and continue off the page.
  shape(c, gold, x, y, w, y - .61 * side, w, y - .515 * side);
  shape(c, paper, x, y, w, y - .472 * side, w, y - .446 * side);
  const cap = Math.min(.208 * h, .082 * w);
  caps(c, "PARALLAX", .033 * w, .152 * h, cap, Math.min(.55 * w, x - .033 * w - .344 * side), fg);
  plateMark(c, p, "THREE AXES  /  ONE FOCUS", fg, sky);
  if (small(p)) return;
  // Three orthographic studies of the same frame, not instrument readings.
  const size = Math.min(.033 * h, .017 * w), cy = .586 * h;
  for (let i = 0; i < 3; i++) {
    const cx = (.054 + i * .077) * w;
    disc(c, cx, cy, size, fg, Math.max(.75, size * .05));
    c.strokeStyle = fg; c.lineWidth = Math.max(1.2, size * .11);
    c.beginPath(); c.ellipse(cx, cy, size * 1.23, size * .32, -i * Math.PI / 4, 0, tau); c.stroke();
    rule(c, fg, Math.max(.65, size * .035), cx - size * 1.33, cy, cx + size * 1.38, cy);
    disc(c, cx, cy, size * .21, night ? gold : rust);
    label(c, "XYZ"[i], cx + size * 1.64, cy, Math.max(10, size * .66), fg);
  }
}

function orrery(c: Pen, p: Playback, image: ImageFor, progress: number | undefined) {
  const {x, y, side} = instrument(p);
  const machine = image("orrery");
  const energy = p.reduced ? 0 : clamp(p.signal?.energy ?? 0);
  const roll = p.reduced ? 0 : ((progress ?? .5) - .5) * .52;
  const marker = progress == null ? undefined : (progress * tau + Math.PI * 1.5) % tau;
  c.save();
  c.translate(x, y); c.scale(side, side);
  // A tilted unit circle projected from four radii away. Split at z = 0
  // so the probe passes behind metal instead of floating on the photograph.
  const project = (angle: number) => {
    const z = Math.sin(angle), radius = .61 / (1 - z * .242);
    return {x: radius * Math.cos(angle), y: radius * z * .245};
  };
  function sweep(near: boolean) {
    c.save(); c.rotate(-slant + roll * .34);
    c.beginPath();
    for (let i = 0; i <= 72; i++) {
      const pt = project((near ? 0 : Math.PI) + Math.PI * i / 72);
      if (!i) c.moveTo(pt.x, pt.y); else c.lineTo(pt.x, pt.y);
    }
    c.strokeStyle = "#151419bd"; c.lineWidth = near ? .009 : .005; c.stroke();
    c.strokeStyle = near ? paper : gold; c.lineWidth = near ? .0035 : .002; c.stroke();
    if (marker != null && near === (marker <= Math.PI)) {
      const pt = project(marker), r = near ? .019 : .013;
      rule(c, "#141315", .006, 0, 0, pt.x, pt.y);
      rule(c, gold, .003 + .004 * energy, 0, 0, pt.x, pt.y);
      disc(c, pt.x, pt.y, r * 1.6, ink);
      disc(c, pt.x, pt.y, r, paper);
      disc(c, pt.x, pt.y, r * .57, rust);
    }
    c.restore();
  }
  sweep(false);
  c.rotate(roll);
  if (machine) c.drawImage(machine, -.5, -.47, 1, 1);
  else {
    // A readable wire-frame elevation while the local cut-out is decoding,
    // or if the image is unavailable. Never draw an unrelated Access ring.
    for (const angle of [0, -Math.PI / 4, Math.PI / 2]) {
      c.beginPath(); c.ellipse(0, 0, .46, .17, angle, 0, tau);
      c.strokeStyle = ink; c.lineWidth = .026; c.stroke();
      c.strokeStyle = paper; c.lineWidth = .016; c.stroke();
    }
    disc(c, 0, 0, .1, gold); disc(c, -.01, 0, .1, "#141315");
  }
  c.rotate(-roll);
  sweep(true);
  if (energy) {
    disc(c, 0, 0, .009 + .013 * energy, paper);
    disc(c, 0, 0, .025 + .052 * energy, gold, .0025);
  }
  c.restore();
}

// CLASSIC / STASIS. All the floor courses converge on the horizon, behind
// the sleeve; the four clock positions remain independent of that perspective.
function dial(p: Plate) {
  return {x: p.width / 2, y: p.height * (p.preview ? .474 : .41), r: Math.min(p.width * .173, p.height * (p.preview ? .356 : .303))};
}

function stasis(c: Pen, p: Plate, image: ImageFor) {
  const {width: w, height: h, night} = p;
  const {x, y, r} = dial(p), horizon = .616 * h;
  const fg = night ? paper : ink, skyColor = night ? "#0b0c10" : "#e2e3d1";
  const sky = c.createLinearGradient(0, 0, 0, horizon);
  sky.addColorStop(0, night ? "#07070a" : "#f4eedb"); sky.addColorStop(.77, skyColor);
  sky.addColorStop(1, night ? "#433930" : "#f9dfb4");
  c.fillStyle = sky; c.fillRect(0, 0, w, h);
  const vista = image("flight");
  if (vista) {
    // Only the far city, not the printed title, goes through the optical fade.
    const sw = .585 * vista.naturalWidth, dh = w * vista.naturalHeight / sw;
    c.save(); c.beginPath(); c.rect(0, .48 * h, w, .15 * h); c.clip();
    c.globalCompositeOperation = night ? "screen" : "multiply";
    c.globalAlpha = night ? .86 : .34;
    c.drawImage(vista, 0, 0, sw, vista.naturalHeight, 0, horizon - .84 * dh, w, dh);
    c.restore();
    const fade = c.createLinearGradient(0, .48 * h, 0, horizon);
    fade.addColorStop(0, skyColor); fade.addColorStop(1, skyColor + "00");
    c.fillStyle = fade; c.fillRect(0, .48 * h, w, horizon - .48 * h);
  }
  c.fillStyle = "#111216"; c.fillRect(0, horizon, w, h - horizon);
  // Receding, staggered concrete forms. Leave the central aisle open.
  for (const sign of [-1, 1]) {
    for (let column = 0; column < 13; column++) {
      const edge = sign * (.108 + column * .162) * w;
      for (let row = 0; row < 7; row++) {
        const far = .059 * 1.54 ** row, near = far * 1.48;
        const a = edge, b = edge + sign * (column % 3 ? .135 : .15) * w;
        const lift = (column + row * 2) % 4 * .016;
        const top = horizon + h * far * (.41 - lift), front = horizon + h * near * (.41 - lift);
        const color = (column + row) % 3 ? "#766e5c" : "#514e46";
        shape(c, color, x + a * far, top, x + b * far, top, x + b * near, front, x + a * near, front);
        shape(c, "#28272a", x + a * far, top, x + a * near, front, x + a * near, front + h * near * .07);
        rule(c, "#e8d7b884", Math.max(.6, near * 1.5), x + a * far, top, x + b * far, top);
      }
    }
    for (const edge of [.085, .091, .51, .515]) rule(c, "#c8b897c9", Math.max(1, h * .002), x, horizon, x + sign * w * edge, h);
  }
  const shade = c.createLinearGradient(0, horizon, 0, h);
  shade.addColorStop(0, "#15141700"); shade.addColorStop(.46, "#0a0906a3"); shade.addColorStop(1, "#0a0906ee");
  c.fillStyle = shade; c.fillRect(0, horizon, w, h - horizon);
  rule(c, "#f5dfab", Math.max(1, h * .0025), 0, horizon, w, horizon);

  // Occultation: local light behind the limb. The exposed sky to either
  // side is reserved for metadata, outside of every bright gradient stop.
  const sun = c.createRadialGradient(x - r, y, 0, x - r, y, r * .55);
  sun.addColorStop(0, "#ffffff"); sun.addColorStop(.15, "#fff5d9");
  sun.addColorStop(.37, "#f2bf71a8"); sun.addColorStop(1, "#e1814200");
  c.fillStyle = sun; c.fillRect(x - 1.6 * r, y - r, r * 1.2, 2 * r);
  const planet = c.createRadialGradient(x + .08 * r, y, .73 * r, x, y, 1.013 * r);
  planet.addColorStop(0, "#08080a"); planet.addColorStop(.95, night ? "#191b23" : "#302e2e");
  planet.addColorStop(1, "#b7a791");
  disc(c, x, y, r * 1.012, planet);
  for (let i = 0; i < 17; i++) {
    const k = .59 + .81 * Math.pow(i / 16, 1.76);
    disc(c, x, y, k * r, k > 1.04 && !night ? "#201d223e" : "#ede5ce40", Math.max(.5, r / 220));
  }
  const narrow = p.preview || w < 780 || w < h * 1.6;
  const field = x - 1.53 * r - .027 * w, spacing = field / 3 * (narrow ? .85 : 1);
  const capHeight = Math.min(.14 * h, field * .25);
  for (let i = 0; i < 6; i++) {
    const px = x + Math.sign(i - 2.5) * 1.53 * r + (i - 2.5) * spacing;
    caps(c, "STASIS"[i], px, y - Math.min(.122 * h, 1.4 * capHeight), capHeight, spacing * .96, fg, true);
  }
  if (!small(p)) {
    const cap = Math.min(.041 * h, .019 * w);
    caps(c, "CLASSIC", .035 * w, .06 * h, cap, cap * 5.6, fg);
    [rust, gold, sage].forEach((color, i) => {
      c.fillStyle = color; c.fillRect(.035 * w + i * cap * 1.67, .06 * h + 1.14 * cap, cap * 1.67 + .25, cap * .145);
    });
  }
}

function sleeve(c: Pen, p: Playback) {
  const {x, y, r} = dial(p), image = p.sleeve?.image;
  if (image && ready(image)) {
    // Grain and exposure belong to the set, never to the user's artwork.
    const scale = 1.285 * r / Math.max(image.naturalWidth, image.naturalHeight);
    const w = image.naturalWidth * scale, h = image.naturalHeight * scale;
    c.strokeStyle = "#f4eedb9e"; c.lineWidth = Math.max(.65, r * .006);
    c.strokeRect(x - w / 2 - .026 * r, y - h / 2 - .026 * r, w + .052 * r, h + .052 * r);
    c.drawImage(image, x - w / 2, y - h / 2, w, h);
  } else {
    // No cover: leave the optical axis open to a distant radio beacon.
    disc(c, x, y, .098 * r, paper); disc(c, x + r * .026, y, .094 * r, ink);
    rule(c, paper, r * .014, x - r * .26, y, x + r * .26, y);
    rule(c, paper, r * .009, x, y - r * .26, x, y + r * .26);
    if (p.sleeve && !small(p)) label(c, p.sleeve.missing, x, y + r * .41, Math.max(10, r * .081), paper, "center");
  }
}

// The next-track caption is right-aligned on the dial. Clip at the end of
// the title, not the beginning, and never split a grapheme at the fold.
function fitTitle(c: Pen, title: string, width: number) {
  if (c.measureText(title).width <= width) return title;
  const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  let line = "";
  for (const { segment } of segments.segment(title)) {
    if (c.measureText(line + segment + "…").width > width) break;
    line += segment;
  }
  return line.trimEnd() + "…";
}

function chronograph(c: Pen, p: Playback, duration: number, progress: number | undefined, fit: typeof fitTitle) {
  const {width: w, height: h, signal, night, sleeve} = p, {x, y, r} = dial(p);
  const zero = -tau / 4, fg = night ? paper : ink;
  c.save(); c.translate(x, y);
  for (let i = 0; i < 72; i++) {
    const band = Math.floor(Math.abs(i - 36) * 31 / 36);
    const value = signal ? clamp(signal.bands[band]) : 0;
    c.fillStyle = value ? (night ? gold : rust) : night ? "#ebdfc999" : "#221e2399";
    c.fillRect(-.005 * r, 1.026 * r, .01 * r, r * ((i % 6 ? .022 : .048) + value * .083));
    c.rotate(tau / 72);
  }
  if (progress != null) {
    const hand = zero + tau * progress;
    c.strokeStyle = gold; c.lineWidth = Math.max(1.5, .02 * r);
    c.beginPath(); c.arc(0, 0, r, zero, hand); c.stroke();
    c.rotate(hand);
    disc(c, r, 0, .048 * r, ink);
    disc(c, r, 0, .032 * r, paper);
  }
  c.restore();
  if (small(p)) return;
  const size = Math.max(11, Math.min(.023 * h, .015 * w));
  for (let i = 0; i < 4; i++) {
    const angle = zero + tau * i / 4, value = duration ? p.clock(duration * i / 4) : "--:--";
    const bw = (value.length * .63 + .85) * size;
    const tx = x + Math.cos(angle) * Math.max(r * 1.314, r * 1.06 + bw / 2);
    const ty = y + Math.sin(angle) * Math.min(r * 1.196, y - size * 1.08);
    c.fillStyle = "#151417"; c.fillRect(tx - bw / 2, ty - size * .84, bw, size * 1.68);
    label(c, value, tx, ty, size, paper, "center");
  }
  if (sleeve && w >= 600) {
    const right = w * .965, field = Math.min(w * .25, x - 1.5 * r - .04 * w);
    c.save(); c.beginPath(); c.rect(.03 * w, .45 * h, field, .132 * h); c.clip();
    label(c, sleeve.format, w * .035, h * .489, size, fg);
    label(c, sleeve.rate, w * .035, h * .537, size, fg);
    c.restore();
    c.save(); c.beginPath(); c.rect(.97 * w - field, .45 * h, field, .132 * h); c.clip();
    label(c, sleeve.nextLabel, right, h * .489, size, fg, "right");
    label(c, fit(c, sleeve.nextTitle, field - .006 * w), right, h * .537, size, fg, "right");
    c.restore();
  }
}

export function createTrailSignal(invalidate: () => void) {
  const images = new Map<keyof typeof art, HTMLImageElement>();
  let disposed = false, plateKey = "";
  let next: { title: string; font: string; width: number; line: string } | undefined;
  const fitNext: typeof fitTitle = (c, title, width) => {
    if (!next || next.title !== title || next.width !== width || next.font !== c.font) {
      next = { title, font: c.font, width, line: fitTitle(c, title, width) };
    }
    return next.line;
  };
  const refresh = () => {
    if (disposed) return;
    next = undefined;
    plateKey = "";
    invalidate();
  };
  // Local plates are requested only on first use. A broken image stays on its
  // vector fallback; repainting the player must never start a request loop.
  const image: ImageFor = name => {
    let im = images.get(name);
    if (!im) {
      im = new Image();
      images.set(name, im);
      im.onload = refresh;
      im.src = art[name]();
    }
    return ready(im) ? im : undefined;
  };
  if (document.fonts) void Promise.allSettled([
    document.fonts.load(poster, "ASCENT"), document.fonts.load(`600 16px ${mono}`, "00:00"),
  ]).then(refresh);

  function print(c: Pen, p: Playback) {
    c.save();
    if (p.mode === "2d") ascent(c, p);
    else if (p.mode === "3d") parallax(c, p, image);
    else stasis(c, p, image);
    const grain = image("grain"), pattern = grain && c.createPattern(grain, "repeat");
    if (pattern) {
      c.save(); c.globalAlpha = .154; c.globalCompositeOperation = "overlay";
      c.fillStyle = pattern;
      c.fillRect(0, 0, p.width, p.height); c.restore();
    }
    if (p.mode === "classic") sleeve(c, p);
    c.restore();
  }

  return {
    paint(c: Pen, p: Playback, backing: Pen) {
      if (disposed || p.width <= 0 || p.height <= 0) return;
      c.save();
      if (p.preview) {
        // Snapshot only. Never replace the live plate with a thumbnail.
        print(c, p);
      } else {
        const key = `${p.mode}/${p.width}/${p.height}/${p.dpr}/${p.night}`;
        if (key !== plateKey) {
          const w = Math.max(1, Math.round(p.width * p.dpr)), h = Math.max(1, Math.round(p.height * p.dpr));
          if (backing.canvas.width !== w) backing.canvas.width = w;
          if (backing.canvas.height !== h) backing.canvas.height = h;
          backing.setTransform(p.dpr, 0, 0, p.dpr, 0, 0);
          print(backing, p);
          plateKey = key;
        }
        c.drawImage(backing.canvas, 0, 0, p.width, p.height);
      }
      const duration = p.duration != null && Number.isFinite(p.duration) && p.duration > 0 ? p.duration : 0;
      const elapsed = p.elapsed != null && Number.isFinite(p.elapsed) ? Math.max(0, p.elapsed) : undefined;
      const progress = duration && elapsed != null ? clamp(elapsed / duration) : undefined;
      if (p.mode === "classic") chronograph(c, p, duration, progress, fitNext);
      else {
        if (p.mode === "2d") climb(c, p, duration, progress);
        else orrery(c, p, image, progress);
        strip(c, p);
      }
      c.restore();
    },
    coverChanged() { if (plateKey.startsWith("classic/")) plateKey = ""; },
    dispose() {
      disposed = true;
      for (const im of images.values()) im.onload = null;
      images.clear();
    },
  };
}
