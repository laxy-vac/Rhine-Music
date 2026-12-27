import { CanvasTexture, LinearFilter, SRGBColorSpace } from "three";
import type { InstrumentMode } from "./trail-hardware";
import { meridian } from "./trail-meridian.ts";

// A plate is the fixed layer of the apparatus. It is not a shader applied to
// the listener's photographs. All the glass, film and hit targets are in front.
const stock = {
  well: new URL("./assets/style/trail-print/well.webp", import.meta.url).href,
  dome: new URL("./assets/style/trail-print/dome.webp", import.meta.url).href,
  bridge: new URL("./assets/style/trail-print/threshold.webp", import.meta.url).href,
  station: new URL("./assets/style/trail/receive-day.webp", import.meta.url).href,
  transit: new URL("./assets/style/trail-observatory/transit.svg", import.meta.url).href,
  night: new URL("./assets/style/trail/receive-night.webp", import.meta.url).href,
  grain: new URL("./assets/style/trail-print/grain.webp", import.meta.url).href,
};

type Ink = CanvasRenderingContext2D;
type ImageName = keyof typeof stock;
const paper = "#f4eedb", carbon = "#171619", cyan = "#87c0af", gold = "#ecad43", red = "#b23524";
const tau = Math.PI * 2;
const h = 600;

function lines(c: Ink, color: string, thickness: number, ...xy: number[]) {
  c.strokeStyle = color;
  c.lineWidth = thickness;
  c.beginPath();
  c.moveTo(xy[0], xy[1]);
  for (let i = 2; i < xy.length; i += 2) c.lineTo(xy[i], xy[i + 1]);
  c.stroke();
}

function disc(c: Ink, x: number, y: number, r: number, color: string, weight = 0) {
  c.beginPath();
  c.arc(x, y, r, 0, tau);
  if (weight) { c.strokeStyle = color; c.lineWidth = weight; c.stroke(); }
  else { c.fillStyle = color; c.fill(); }
}

function fit(c: Ink, image: HTMLImageElement, w: number, height: number, x = .5, y = .5) {
  const zoom = Math.max(w / image.naturalWidth, height / image.naturalHeight);
  const sw = image.naturalWidth * zoom, sh = image.naturalHeight * zoom;
  c.drawImage(image, (w - sw) * x, (height - sh) * y, sw, sh);
}

function lettering(c: Ink, text: string, ink: string, x: number, y: number, size: number, tracking = 0) {
  c.fillStyle = ink;
  c.font = `900 ${size}px "Pioneer Display", Montserrat, sans-serif`;
  c.fontKerning = "normal";
  c.letterSpacing = `${tracking}px`;
  c.fillText(text, x, y);
  c.letterSpacing = "0px";
}

// Axonometric assembly study: three annular castings share the same bolt
// circle. It remains a silhouette at distance and a real section up close.
function section(c: Ink, x: number, y: number, radius: number, ink: string) {
  c.save();
  c.translate(x, y);
  c.scale(radius / 100, radius / 100);
  c.setLineDash([6, 4]);
  lines(c, ink, 1, 0, -102, 0, 159);
  lines(c, ink, 1, -80, -35, -80, 110);
  lines(c, ink, 1, 80, -35, 80, 110);
  c.setLineDash([]);
  for (let n = 0; n < 3; n++) {
    const a = [-40, 18, 108][n];
    const r = [81, 100, 72][n];
    c.strokeStyle = ink;
    for (const o of [0, 5, 8, 14]) {
      c.lineWidth = o === 8 ? 2.2 : 1;
      c.beginPath();
      c.ellipse(0, a + o, r, r * .29, 0, 0, tau);
      c.stroke();
    }
    c.beginPath();
    c.ellipse(0, a, r * .72, r * .21, 0, 0, tau);
    c.stroke();
    for (let j = 0; j < 36; j++) {
      const angle = j * tau / 36;
      const sx = Math.sin(angle) * r, sy = Math.cos(angle) * r * .29;
      if (j % 3 === 0) lines(c, ink, .9, sx * .72, a + sy * .72, sx, a + sy);
      if (sy >= 0) lines(c, ink, 1, sx, a + sy, sx, a + sy + 14);
    }
  }
  c.restore();
}

function beam(c: Ink, w: number, y: number, weight: number, angle: number) {
  c.save();
  c.translate(w * .5, y);
  c.rotate(angle);
  for (const [index, ink] of [cyan, gold, red].entries()) {
    c.fillStyle = ink;
    c.fillRect(-w - h, (index - 1) * weight, 2 * (w + h), weight + .65);
  }
  c.restore();
}

function printVault(c: Ink, w: number, night: boolean, fusion: boolean, image?: HTMLImageElement) {
  // The 24° mechanical axis continues behind the guide rail. The plate is
  // wider on the stand-alone deck, leaving room for its exploded-view study.
  const broad = w > 940;
  const ink = night ? paper : carbon;
  const cx = w * .54;
  c.fillStyle = night ? "#1c1c20" : fusion ? "#89bbaa" : "#dd7840";
  c.fillRect(0, 0, w, h);
  if (image) {
    c.save();
    c.globalAlpha = night ? .77 : .42;
    c.globalCompositeOperation = night ? "source-over" : "multiply";
    fit(c, image, w, h, .75, .50);
    c.restore();
  }
  const shade = c.createLinearGradient(0, 0, w, 0);
  shade.addColorStop(0, night ? fusion ? "#122422ef" : "#14161bf5" : fusion ? "#96c9b5ff" : "#e0672ceb");
  shade.addColorStop(.72, night ? "#22212955" : "#f2e0b524");
  shade.addColorStop(1, night ? "#14141ad1" : "#fae7b560");
  c.fillStyle = shade;
  c.fillRect(0, 0, w, h);

  // Solid ink at the back, then a die-cut strip of photograph and a train
  // of tangents. Never shear the type or match its color to an album.
  c.save();
  c.translate(cx, h * .55);
  c.rotate(-24 * Math.PI / 180);
  const blade = w + h;
  c.fillStyle = night ? fusion ? "#a43727" : "#ca5a2b" : "#1c1b1d";
  c.fillRect(-blade, -88, blade * 2, 171);
  if (image) {
    c.save();
    c.beginPath(); c.rect(-blade, -83, blade * 2, 160); c.clip();
    c.rotate(24 * Math.PI / 180); c.translate(-cx, -h * .55);
    c.globalCompositeOperation = night ? "multiply" : "luminosity";
    c.globalAlpha = night ? .62 : .35;
    fit(c, image, w, h, .65, .5);
    c.restore();
  }
  for (let i = 0; i <= 7; i++) lines(c, ink + "8c", i === 0 ? 2 : .7, -blade, 94 + i * i, blade, 94 + i * i);
  lines(c, ink, 1, -blade, -107, blade, -107);
  for (let i = -56; i <= 56; i++) {
    const x = i * 15;
    lines(c, ink, 1, x, -107, x, i % 5 ? -114 : -125);
  }
  c.restore();

  const radius = Math.min(253, w * .31);
  disc(c, cx, 279, radius, night ? "#100e0dd6" : "#f3dfafdc");
  for (const scale of [.8, .98, 1.02, 1.075, 1.32]) disc(c, cx, 279, radius * scale, ink + "85", scale === 1.02 ? 2 : .8);
  if (broad) {
    c.save();
    c.globalAlpha = .8;
    section(c, w * .118, 298, Math.min(.082 * w, 91), ink);
    c.restore();
  }
  // A midcentury catalogue title is physically behind the crown of the
  // machine. The smaller caption bar on the desk stays wholly readable.
  const word = fusion ? "FUSION" : "VAULT";
  // Leave the last letter readable above the left shoulder even with the
  // directory open. The assembly can break the baseline, not the word.
  const size = Math.min(w / (fusion ? 8.4 : 6.45), fusion ? 153 : 191);
  const left = Math.min(34, w * .047);
  lettering(c, word, night ? paper : carbon, left, size * .75 + 51, size);
  if (w > 435) {
    c.font = "italic 700 15px Arial, sans-serif";
    c.fillStyle = ink;
    c.fillText("Rhine Lab.", left + 2, 36);
    lines(c, ink, 1.3, left + 90, 31, w * .38, 31);
    disc(c, w * .38, 31, 3, ink);
  }
  const right = w - left;
  if (w > 730) {
    // Small registration cut with a stack of perforations, not a fake meter.
    const r = 24;
    const seal = night || broad ? paper : ink;
    c.save();
    c.beginPath(); c.arc(right - r, 57, r, 0, tau); c.clip();
    c.fillStyle = seal;
    for (let i = 0; i < 11; i++) c.fillRect(right - 2*r + 5*i, 33, 3.8 - i*.22, 2*r);
    c.restore();
    lines(c, seal, 1.5, right - 62, 33, right - 62, 81);
  }
  // A second small contact print, as in a microfilm margin.
  const pad = w > 640 ? 21 : 14;
  for (let j=0; j<3; j++) for (let i=0; i<=j; i++) disc(c, right - i * 11, h - 59 + j*10, 3.85, ink);
  lines(c, ink, .9, left, h - 39, left + Math.min(w*.21, 140), h - 39);
  for (let i=0; i<5; i++) lines(c, ink, 2, left + i*7, h - 39, left + pad + i*7, h - 54);
  beam(c, w, h - 5, 3.5, 0);
}

/** Keep the bridge and the observer undistorted. Stretch only the outskirts. */
function nightHorizon(c: Ink, image: HTMLImageElement, w: number) {
  const sw = image.naturalWidth, sh = image.naturalHeight;
  const ph = h * 1.01;
  const pw = ph * sw / sh;
  if (w <= pw) { fit(c, image, w, h, .5, 1); return; }
  const y = h - ph;
  // Crop at integral pixels of the target canvas to avoid one-pixel seams.
  const ratio = c.canvas.width / w;
  const snap = (x: number) => Math.round(x * ratio) / ratio;
  const a = .426, b = .574;
  const left = snap(w / 2 - pw * (.5 - a));
  const right = snap(w / 2 + pw * (b - .5));
  c.drawImage(image, 0, 0, sw * a, sh, 0, y, left, ph);
  c.drawImage(image, sw * a, 0, sw * (b-a), sh, left, y, right-left, ph);
  c.drawImage(image, sw * b, 0, sw * (1-b), sh, right, y, w-right, ph);
}

/** Use the empty valley as a continuous background. The three dishes of the
 * receiving array stay below the moving mounts and share one horizon. */
function daylight(c: Ink, image: HTMLImageElement, w: number) {
  const sw = image.naturalWidth, sh = image.naturalHeight;
  c.drawImage(image, sw * .337, 0, sw * .415, sh, 0, 0, w, h);
  c.save();
  c.globalCompositeOperation = "darken";
  for (const [u, fraction] of [[.068, .204], [.14, .28], [.232, .425]]) {
    const ph = Math.min(h, w * .95) * fraction;
    const pw = ph * sw / sh;
    c.save(); c.translate(w * u - pw * .112, h * .975 - ph); c.scale(pw, ph);
    c.beginPath(); c.moveTo(0, .71); c.lineTo(.105, .47); c.lineTo(.264, .56);
    c.lineTo(.264, .89); c.lineTo(.344, .921); c.lineTo(.344, .979);
    c.lineTo(.182, .961); c.lineTo(0, 1); c.clip();
    c.drawImage(image, 0, 0, 1, 1);
    c.restore();
  }
  c.restore();
}

// The collimator is the one part of the station that does not advance with
// the negatives. Its engraved bezel sits just outside the four print corners.
function transitCircle(c: Ink, x: number, y: number, radius: number, night: boolean) {
  c.save();
  c.translate(x, y);
  c.scale(radius / 240, radius / 240);
  const brass = night ? "#e8b873" : "#d98a38";
  const edge = night ? "#e4d9bc" : "#191b1b";
  const rim = c.createLinearGradient(-200, -130, 210, 148);
  for (const [i, col] of ["#363432", "#ded3b0", "#987749", "#ede6cd", "#70604a", "#39352e", "#c49a58"].entries()) {
    rim.addColorStop(i / 6, col);
  }
  disc(c, 0, 5, 249, "#121517dd");
  disc(c, 0, 0, 248, "#151619");
  c.fillStyle = rim;
  c.beginPath(); c.arc(0, 0, 245, 0, tau); c.fill();
  disc(c, 0, 0, 235, "#12151a");
  const steel = c.createLinearGradient(-120, -150, 53, 220);
  steel.addColorStop(0, "#090c0f"); steel.addColorStop(.35, "#444547");
  steel.addColorStop(.7, "#1e2226"); steel.addColorStop(1, "#635b52");
  c.fillStyle = steel; c.beginPath(); c.arc(0, 0, 216, 0, tau); c.fill();
  for (let i = 0; i < 12; i++) {
    c.rotate(tau / 12);
    c.strokeStyle = i % 3 ? rim : brass;
    c.lineWidth = 8; c.beginPath(); c.arc(0, 0, 240, .025, .495); c.stroke();
    // The iris vanes sit below the square aperture and never mask the artwork.
    c.beginPath(); c.moveTo(0, -200); c.quadraticCurveTo(94, -195, 139, -74);
    c.quadraticCurveTo(106, -111, 55, -109); c.closePath();
    c.fillStyle = i % 2 ? "#191e22" : "#242829"; c.fill();
    c.strokeStyle = "#bcb5a97a"; c.lineWidth = 1; c.stroke();
  }
  for (const r of [170, 199, 213, 218, 234, 244, 251]) {
    disc(c, 0, 0, r, r > 244 ? edge + "a6" : r === 218 ? brass : "#e8dec180", r === 218 ? 2 : 1);
  }
  // Ventilation slots and the parallel flanges are physical subdivisions,
  // not degree or orbital readings. The moving index comes from the catalogue.
  for (let i = 0; i < 144; i++) {
    c.rotate(tau / 144);
    if (i % 12 === 0) {
      disc(c, 0, 226, 5, "#070808"); disc(c, 0, 226, 3.5, "#ccb992");
      lines(c, carbon, 1.25, -2, 228, 2, 224);
    } else if (i % 12 !== 1 && i % 12 !== 11) {
      lines(c, i % 3 ? "#b7b1a4" : paper, i % 3 ? 1 : 2.1, 0, 232, 0, i % 3 ? 226 : 221);
    }
  }
  for (let k = 0; k < 4; k++) {
    c.rotate(tau / 4);
    c.fillStyle = carbon; c.fillRect(-29, -250, 58, 29);
    c.fillStyle = rim; c.fillRect(-32, -252, 64, 5);
    c.fillStyle = k === 3 ? gold : paper;
    c.beginPath(); c.moveTo(-10, -246); c.lineTo(10, -246); c.lineTo(0, -232); c.fill();
    for (const d of [-1, 1]) lines(c, brass, 1.6, d * 15, -229, d * 15, -243);
    for (const d of [-1, 1]) disc(c, d * 23, -235, 2.3, "#e2d8c1");
  }
  c.restore();
}

/** A 24° track between the receiver and the spacecraft, a polar chart and
 * the local horizon. The two prints use different plates but identical optics. */
function printScope(c: Ink, w: number, night: boolean, craft?: HTMLImageElement, image?: HTMLImageElement) {
  const { origin, radius, arc } = meridian(w / h);
  const x = w * .5, y = h * origin, r = radius * h;
  const ink = night ? paper : "#1b1b20";
  c.fillStyle = night ? "#0b101c" : "#edd8a9";
  c.fillRect(0, 0, w, h);
  if (image) {
    if (night) nightHorizon(c, image, w);
    else daylight(c, image, w);
  }
  const room = x - r, left = Math.min(45, w * .031);
  const sw = Math.min(room * (night ? .68 : .8), night ? 338 : 382);
  const sx = w - room * .48;
  const sy = Math.min(136, sw * .24 + 56);
  if (!night) {
    c.save();
    c.globalCompositeOperation = "multiply";
    const emulsion = c.createLinearGradient(0, 0, 0, h);
    emulsion.addColorStop(0, "#e1c373"); emulsion.addColorStop(.49, "#f6ce87");
    emulsion.addColorStop(.88, "#fff3d9"); emulsion.addColorStop(1, "#e2dccb");
    c.fillStyle = emulsion; c.fillRect(0, 0, w, h);
    c.restore();
    // A silk-screened vermilion sun continues beyond the top edge of the sheet.
    disc(c, sx + sw * .16, sy - sw * .22, sw * .493, "#c35534");
    for (let i = 1; i <= 2; i++) disc(c, sx + sw * .16, sy - sw * .22, sw * (.493 + i * .016), "#8d361b86", 1);
  }

  // The converging lines change scale from the spread-out transit chart to
  // a machined central stop. Leave the operator and bridge visible below it.
  c.save();
  const lineFade = c.createLinearGradient(0, h * .58, 0, h * .816);
  lineFade.addColorStop(0, ink); lineFade.addColorStop(1, ink + "00");
  c.strokeStyle = lineFade;
  for (let i = 0; i < 11; i++) {
    const d = r * (1.04 + Math.pow(1.36, i) * .044);
    c.globalAlpha = i === 5 ? .48 : night ? .25 : .20;
    c.lineWidth = i === 5 ? 1.55 : .92;
    c.beginPath(); c.arc(x, y, d, 0, tau); c.stroke();
  }
  c.globalAlpha = 1;
  // The ribbon begins at the receiving array and changes direction behind the
  // instrument. The night print leaves the operator and the skyline alone.
  if (!night && w > 810) {
    const ax = w * .232 + h * .079, ay = h * .804;
    for (const [i, color] of [carbon, cyan, gold, red, carbon].entries()) {
      c.beginPath(); c.moveTo(ax, ay);
      c.lineTo(x, y - 125 + 24 * i);
      c.lineTo(x, y - 100 + 24 * i); c.closePath(); c.fillStyle = color; c.fill();
    }
    lines(c, ink, 1, ax, ay, x, y + 32);
    disc(c, ax, ay, 4.5, carbon); disc(c, ax, ay, 2.4, gold);
  }
  const slope = Math.tan(24 * Math.PI / 180);
  const path = (offset: number) => {
    c.beginPath(); c.moveTo(x, y + offset);
    c.bezierCurveTo(x + (sx - x) * .42, y + offset, sx - sw * .43, sy + sw * .43 * slope + offset, sx, sy + offset);
    c.lineTo(w + 10, sy - (w + 10 - sx) * slope + offset);
  };
  path(0); c.strokeStyle = night ? "#06070a8a" : "#262226"; c.lineWidth = night ? 22 : 62; c.stroke();
  const band = night ? 3.5 : 7;
  for (const [i, col] of [cyan, gold, red].entries()) {
    path((i - 1) * band); c.lineWidth = band + .5; c.strokeStyle = col; c.stroke();
  }
  for (let i = 0; i < 4; i++) {
    path((night ? 17 : 38) + 2 * i * i); c.strokeStyle = ink + "8c"; c.lineWidth = 1; c.stroke();
  }
  path(night ? -12 : -21); c.strokeStyle = paper; c.lineWidth = 1.6; c.stroke();

  // In the chart's upper half the paths meet the satellite's instrument axis.
  for (let i = 0; i < 3; i++) {
    c.beginPath(); c.moveTo(x, y);
    c.bezierCurveTo(x + r * .84, y - 253 + i * 34, sx - sw * .36, sy + sw * .16, sx, sy);
    c.strokeStyle = ink + (i === 0 ? "c0" : "5b"); c.lineWidth = i === 0 ? 2.5 : 1; c.stroke();
  }
  c.restore();

  if (craft) {
    // The SVG's spindle, not its rectangular bounding box, sits on the beam.
    c.drawImage(craft, sx - sw * .53, sy - sw * .306, sw, sw * .6);
  }
  const top = w < 920 ? 64 : 57;
  const font = Math.min(146, (room - left) / 4.18);
  lettering(c, "TRANSIT", ink, left, top + font * .75, font);
  if (w > 680 && c.canvas.height > 150) {
    const ty = top + font * .75 + 29;
    c.font = "bold 16px 'Archive Mono', monospace";
    c.fillStyle = ink; c.letterSpacing = "5px";
    c.fillText("MERIDIAN", left + 2, ty); c.letterSpacing = "0px";
    lines(c, ink, 1, left + 134, ty - 6, left + font * 3.7, ty - 6);
    disc(c, left + font * 3.7, ty - 6, 3, ink);
    for (let i = 0; i < 3; i++) {
      c.fillStyle = [red, gold, cyan][i]; c.fillRect(left + i * 13, top - 22, 13.3, 9);
    }
    lines(c, ink, 1.25, left + 46, top - 18, left + 2.34 * font, top - 18);
  }

  // The broad track passes through the actual centres of the moving mounts.
  // It is a fixed reference, not a repeated texture on any album image.
  c.beginPath();
  for (let i = 0; i <= 160; i++) {
    const u = i / 160 - .5;
    if (i) c.lineTo((u + .5) * w, arc(u) * h);
    else c.moveTo(0, arc(u) * h);
  }
  c.strokeStyle = night ? "#080b11db" : "#f9e6b6db"; c.lineWidth = 21; c.stroke();
  c.strokeStyle = night ? "#e4c38a" : carbon; c.lineWidth = 10; c.stroke();
  c.strokeStyle = night ? carbon : paper; c.lineWidth = 5; c.stroke();
  c.setLineDash([3, 9]); c.strokeStyle = night ? gold : carbon; c.lineWidth = 2.2; c.stroke(); c.setLineDash([]);
  transitCircle(c, x, y, r, night);
}

function printStudy(c: Ink, w: number, night: boolean, photo?: HTMLImageElement) {
  const ink = night ? "#f5ebd4" : carbon;
  c.fillStyle = night ? "#182325" : "#d7cfaa";
  c.fillRect(0,0,w,h);
  if (photo) {
    c.save();
    c.globalAlpha = night ? .27 : .55;
    fit(c,photo,w,h);
    c.restore();
  }
  c.save();
  c.translate(w*.5,h*.48); c.rotate(-24*Math.PI/180);
  c.fillStyle = night ? "#1a191bf0" : "#e8e2cfee";
  c.fillRect(-w-h,-152,(w+h)*2,304);
  for (let i=0;i<6;i++) lines(c,ink,1,-w-h,157+i*5,w+h,157+i*5);
  c.restore();
  beam(c,w,h*.39,6,-24*Math.PI/180);
  const r = Math.min(278,w*.36);
  disc(c,w/2,h/2,r,night?"#31484a":"#e2d7ae");
  for(let i=0;i<5;i++) disc(c,w/2,h/2,r+5+5*i,ink+"9e",i===1?1.7:.8);
  if (w > 845) {
    c.save();
    c.translate(w * .043,h - 31); c.rotate(-Math.PI*.5);
    const size = Math.min(w*.116, 184);
    lettering(c,"STUDY",ink,0,size*.75,size);
    c.restore();
    section(c,w*.89,311,Math.min(92,w*.065),ink);
  }
}

/** Maintain one print at the actual aperture resolution. No time or selected
 * album enters the key; turning the mechanism never repaints the back wall. */
export class TrailPress {
  private readonly images = new Map<ImageName, HTMLImageElement>();
  private readonly invalidate: () => void;
  private sheet?: CanvasTexture;
  private revision = 0;
  private key = "";
  private disposed = false;

  constructor(invalidate: () => void) {
    this.invalidate = invalidate;
    void document.fonts.load('900 64px "Pioneer Display"', "VAULT").then(this.ready, () => {});
  }

  private ready = () => {
    if (this.disposed) return;
    this.revision++;
    this.invalidate();
  };

  private image(name: ImageName) {
    let img = this.images.get(name);
    if (!img) {
      img = new Image();
      img.decoding = "async";
      img.onload = this.ready;
      img.src = stock[name];
      this.images.set(name, img);
    }
    return img.complete && img.naturalWidth ? img : undefined;
  }

  get(mode: InstrumentMode, width: number, height: number, night: boolean) {
    const key = `${mode}/${night}/${width}/${height}/${this.revision}`;
    if (this.key === key) return this.sheet;
    const canvas: HTMLCanvasElement = this.sheet?.image ?? document.createElement("canvas");
    if (canvas.width !== width || canvas.height !== height) {
      this.sheet?.dispose(); this.sheet = undefined;
      canvas.width = width; canvas.height = height;
    }
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return undefined;
    const w = h * width / height;
    ctx.save();
    ctx.scale(height / h, height / h);
    switch (mode) {
      case "observatory": printScope(ctx, w, night, this.image("transit"), this.image(night ? "bridge" : "station")); break;
      case "detail": printStudy(ctx,w,night,this.image(night ? "night" : "dome")); break;
      default: printVault(ctx,w,night,mode === "fusion",this.image(night ? "well" : "dome"));
    }
    ctx.restore();
    const grain = this.image("grain");
    const texture = grain && ctx.createPattern(grain, "repeat");
    if (texture) {
      ctx.save();
      ctx.globalAlpha = .22;
      ctx.globalCompositeOperation = "overlay";
      ctx.fillStyle = texture;
      ctx.fillRect(0, 0, width, height);
      ctx.restore();
    }
    if (!this.sheet) {
      this.sheet = new CanvasTexture(canvas);
      this.sheet.generateMipmaps = false;
      this.sheet.minFilter = LinearFilter;
      this.sheet.colorSpace = SRGBColorSpace;
    } else this.sheet.needsUpdate = true;
    this.key = key;
    return this.sheet;
  }

  /** The backing print is CPU-side input, not the old GL target. Do not
   * rasterize the SVG, hatch marks and gear teeth a second time on restore. */
  releaseDevice() {
    if (!this.sheet) return;
    this.sheet.dispose();
    this.sheet.needsUpdate = true;
  }

  dispose() {
    this.disposed = true;
    for (const img of this.images.values()) { img.onload = null; img.removeAttribute("src"); }
    this.images.clear();
    this.sheet?.dispose(); this.sheet = undefined;
  }
}
