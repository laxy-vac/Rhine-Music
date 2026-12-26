import { CanvasTexture, LinearFilter, SRGBColorSpace } from "three";
import type { InstrumentMode } from "./trail-hardware";

// A plate is the fixed layer of the apparatus. It is not a shader applied to
// the listener's photographs. All the glass, film and hit targets are in front.
const stock = {
  well: new URL("./assets/style/trail-print/well.webp", import.meta.url).href,
  dome: new URL("./assets/style/trail-print/dome.webp", import.meta.url).href,
  bridge: new URL("./assets/style/trail-print/threshold.webp", import.meta.url).href,
  station: new URL("./assets/style/trail/receive-day.webp", import.meta.url).href,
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

/** Reframe the plate, not the photographs on the moving rail. Keep the sky
 * and the ground continuous in short windows: only the empty middle of the
 * radar valley, or the outskirts of the night panorama, can stretch. */
function landscape(c: Ink, image: HTMLImageElement, w: number, night: boolean) {
  const sw = image.naturalWidth, sh = image.naturalHeight;
  const ph = h * (night ? 1.06 : 1.15);
  const pw = ph * sw / sh;
  if (w <= pw) { fit(c, image, w, h, night ? .5 : .13, night ? 1 : .83); return; }
  const y = (h - ph) * (night ? 1 : .83);
  // Crop at integral pixels of the target canvas to avoid one-pixel seams.
  const ratio = c.canvas.width / w;
  const snap = (x: number) => Math.round(x * ratio) / ratio;
  const a = night ? .426 : .312, b = night ? .574 : .718;
  const left = snap(night ? w / 2 - pw * (.5 - a) : pw * a);
  const right = snap(night ? w / 2 + pw * (b - .5) : w - pw * (1 - b));
  c.drawImage(image, 0, 0, sw * a, sh, 0, y, left, ph);
  c.drawImage(image, sw * a, 0, sw * (b-a), sh, left, y, right-left, ph);
  c.drawImage(image, sw * b, 0, sw * (1-b), sh, right, y, w-right, ph);
}

function printScope(c: Ink, w: number, night: boolean, image?: HTMLImageElement) {
  c.fillStyle = night ? "#0b101c" : "#d5c8ad";
  c.fillRect(0, 0, w, h);
  if (image) landscape(c, image, w, night);
  const accent = night ? "#fae5bb" : "#322b22";
  const ink = night ? "#f3ebd7" : carbon;
  const x = w / 2, y = 300;
  const r = Math.min(w * .244, 261);
  // W03: the repetition is logarithmic, slowing as it passes the aperture.
  for (let i = 0; i < 15; i++) {
    const d = r * (.44 + Math.pow(1.22, i) * .052);
    disc(c, x, y, d, i === 10 ? accent + "ab" : ink + (night ? "54" : "39"), i === 10 ? 1.2 : .72);
  }
  c.save();
  c.translate(x, y);
  c.strokeStyle = accent;
  c.lineWidth = .85;
  c.beginPath(); c.ellipse(0,0,w * .344,r * .53,-.34,0,tau); c.stroke();
  c.globalAlpha = .48;
  c.beginPath(); c.ellipse(0,0,w * .351,r * .53,-.345,0,tau); c.stroke();
  c.restore();
  for (const dir of [-1,1]) for(let i=0; i<4; i++) {
    const p = r * (1.13 + i * .048);
    lines(c, accent + "a0", .9, x - 7 + i, y + dir * p, x + 7 - i, y + dir * p);
  }
  const cap = Math.min(138, w * .108), left = Math.min(w * .035, 51);
  const upper = 39;
  lettering(c,"ORBIT",ink, left,cap*.75+upper,cap);
  if (w > 670) {
    c.font = "600 17px 'Archive Mono',monospace";
    c.fillStyle = ink;
    c.letterSpacing = "7px";
    c.fillText("RECEIVER", left + 3, cap*.75 + upper + 29);
    c.letterSpacing = "0px";
  }
  if (!night) beam(c,w,h-6,4,0);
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
      case "observatory": printScope(ctx,w,night,this.image(night ? "bridge" : "station")); break;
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

  dispose() {
    this.disposed = true;
    for (const img of this.images.values()) { img.onload = null; img.removeAttribute("src"); }
    this.images.clear();
    this.sheet?.dispose(); this.sheet = undefined;
  }
}
