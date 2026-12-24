import { calcEqBandResponseSamples, calcEqResponseSamples, type ProcessingSettings } from "./audio-processing-model.mjs";
import { dbScale, dbY, hzX, plotBounds, type Plot } from "./eq-gestures";
import { trUi, ui, uiLanguage } from "./i18n";

export type EqSampleRateReference = { rate: number; source: "actual" | "track" | "default" };
const en = uiLanguage() === "en";

export function responseFigure(eq: ProcessingSettings["eq"]) {
  const hint = eq.mode === "graphic"
    ? (en ? "Drag vertically to adjust gain" : "上下拖动节点调增益")
    : (en ? "Drag for Hz / dB · Scroll for Q · Shift for fine steps" : "拖动调频率与增益 · 滚轮调 Q · Shift 精调");
  return ui`<figure class="eq-response-figure">
    <figcaption>
      <strong>RESPONSE</strong>
      <span data-eq-preview>${en ? "Preview" : "仅预览"}</span>
      <span class="eq-plot-hint">${hint}</span>
      <span class="eq-response-key" title="当前设置的参考频响；彩色曲线为各频段，总曲线包含前级与已开启的音调。">总响应</span>
      <span data-eq-rate></span>
    </figcaption>
    <svg class="eq-response-chart" preserveAspectRatio="none" role="img" aria-label="EQ 频响预览">
      <g class="eq-chart-grid" aria-hidden="true"></g>
      <g data-eq-band-curves aria-hidden="true">${eq.bands.map(() => '<path class="eq-response-band-line"/>').join("")}</g>
      <path class="eq-response-band-fill"/>
      <path class="eq-response-left" data-eq-response="left"/>
      <path class="eq-response-right" data-eq-response="right"/>
      ${eq.bands.length ? '<line class="eq-guide"/><g class="eq-coordinate" aria-hidden="true"><path d="M-3 -4L0 0L3 -4Z"/><text y="-13"/><circle r="10"/></g>' : ""}
      <g data-eq-nodes>${eq.bands.map((_, i) => `<g class="eq-handle">
        <title></title><circle class="eq-response-node" r="4"/><circle data-eq-node="${i}" r="14" fill="transparent"/>
      </g>`).join("")}</g>
    </svg>
  </figure>`;
}

function grid(p: Plot) {
  const ticks = p.width < 500 ? [20, 100, 1000, 10000, 20000] : [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
  if (p.minHz < 20) ticks.unshift(p.minHz);
  if (p.maxHz > 20000) ticks.push(p.maxHz);
  const lines = [`<text class="eq-axis-unit" x="${p.left - 10}" y="${p.top - 13}" text-anchor="end">dB</text>`,
    `<text class="eq-axis-unit" x="${p.width - 1}" y="${p.bottom + 18}" text-anchor="end">Hz</text>`];
  let last = -100;
  for (const decade of [10, 100, 1000, 10000]) {
    for (let i = 1; i < 10; i++) {
      const hz = decade * i;
      if (hz <= p.minHz || hz >= p.maxHz || ticks.includes(hz)) continue;
      const x = hzX(p, hz);
      // Keep the logarithmic ruler, not a full-height cage of minor lines.
      lines.push(`<line class="eq-grid-minor" x1="${x}" x2="${x}" y1="${p.bottom - (i === 5 ? 8 : 4)}" y2="${p.bottom}"/>`);
    }
  }
  for (const hz of ticks) {
    const x = hzX(p, hz);
    lines.push(`<line x1="${x}" x2="${x}" y1="${p.top}" y2="${p.bottom}"/>`);
    if (hz !== p.maxHz && (x - last < 34 || p.right - x < 34)) continue;
    lines.push(`<text x="${x}" y="${p.bottom + 18}" text-anchor="middle">${hz >= 1000 ? hz / 1000 + "k" : hz}</text>`);
    last = x;
  }
  const divisions = p.height >= 225 ? 4 : 2;
  for (let i = -divisions; i <= divisions; i++) {
    const db = i * p.db / divisions, y = dbY(p, db);
    lines.push(`<line x1="${p.left}" x2="${p.right}" y1="${y}" y2="${y}" class="${db === 0 ? "is-zero" : ""}"/><text x="${p.left - 10}" y="${y + 4}" text-anchor="end">${db > 0 ? "+" : ""}${db}</text>`);
  }
  return lines.join("");
}

export function drawResponse(root: HTMLElement, settings: ProcessingSettings, reference: EqSampleRateReference, frozen?: Plot) {
  const svg = root.querySelector<SVGSVGElement>(".eq-response-chart");
  if (!svg || !svg.clientWidth || !svg.clientHeight) return;
  const { eq } = settings;
  const p = frozen ?? plotBounds(svg.clientWidth, svg.clientHeight, eq.bands, eq.preamp);
  svg.toggleAttribute("data-eq-dense", (p.right - p.left) < eq.bands.length * 16);
  const rate = reference.rate;
  const label = `${Number((rate / 1000).toFixed(1))} kHz`;
  const context = reference.source === "actual" ? ui`本次滤波输入 ${label}`
    : reference.source === "track" ? ui`当前音源 ${label} 参考` : ui`${label} 默认参考`;
  root.querySelector("[data-eq-rate]")!.textContent = context;
  root.querySelector<HTMLElement>("[data-eq-preview]")!.hidden = eq.enabled;
  svg.setAttribute("aria-label", `${trUi("EQ 频响预览")} · ${context} · dB / Hz`);

  // Stop the trace at Nyquist; the model's out-of-domain zero is not measured response.
  const preview = { ...settings, eq: { ...eq, enabled: true } };
  const upper = Math.min(p.maxHz, rate / 2 * 0.99999);
  const frequencies = Array.from({ length: 321 }, (_, i) => p.minHz * (upper / p.minHz) ** (i / 320));
  const xs = frequencies.map(hz => hzX(p, hz).toFixed(2));
  const path = (values: number[]) => values.map((v, i) => `${i ? "L" : "M"}${xs[i]},${dbY(p, v).toFixed(2)}`).join("");
  const stereo = eq.bands.some(band => band.enabled && band.channels !== 0);
  const leftDb = calcEqResponseSamples(preview, frequencies, rate, 0);
  const rightDb = stereo ? calcEqResponseSamples(preview, frequencies, rate, 1) : [];
  if (!frozen) {
    // Include overlapping boosts and the tone stage, but don't let a filter's
    // deep stopband make the audible part of the trace unreadably small.
    const cutoff = eq.mode === "parametric" && eq.bands.some(b => b.enabled && b.type < 3);
    const attenuation = -Math.min(...leftDb, ...rightDb);
    p.db = Math.max(p.db, dbScale(Math.max(...leftDb, ...rightDb, cutoff ? Math.min(24, attenuation) : attenuation)));
  }
  const signature = JSON.stringify(p);
  if (svg.dataset.grid !== signature) {
    svg.dataset.grid = signature;
    svg.setAttribute("viewBox", `0 0 ${p.width} ${p.height}`);
    svg.querySelector(".eq-chart-grid")!.innerHTML = grid(p);
  }
  const right = svg.querySelector("[data-eq-response=right]")!;
  svg.querySelector("[data-eq-response=left]")!.setAttribute("d", path(leftDb));
  right.classList.toggle("is-visible", stereo);
  if (stereo) right.setAttribute("d", path(rightDb));
  root.querySelector(".eq-response-key")!.textContent = stereo ? "L ─  R ┄" : trUi("总响应");

  const selected = Number(root.dataset.eqSelectedBand);
  const fill = svg.querySelector(".eq-response-band-fill")!;
  const lines = svg.querySelectorAll<SVGPathElement>(".eq-response-band-line");
  const nodes = svg.querySelectorAll<SVGCircleElement>("[data-eq-node]");
  const frequencyKey = eq.mode === "graphic" ? `${eq.bandwidth}|${eq.bands.map(b => b.frequency).join()}` : "";
  for (const node of nodes) {
    const i = Number(node.dataset.eqNode), band = eq.bands[i];
    const active = i === selected;
    const line = lines[i];
    // A drag changes one band's contribution. Only the total depends on all of them.
    const key = `${signature}|${rate}|${frequencyKey}|${JSON.stringify(band)}`;
    if (line.dataset.key !== key) {
      line.dataset.key = key;
      line.style.setProperty("--band-color", band.color);
      line.setAttribute("d", band.enabled ? path(calcEqBandResponseSamples(preview, i, frequencies, rate, band.channels === 2 ? 1 : 0)) : "");
    }
    line.classList.toggle("is-selected", active);
    const x = hzX(p, band.frequency);
    const y = dbY(p, eq.preamp + (band.type >= 2 ? band.gain : 0));
    const handle = node.parentElement!;
    handle.setAttribute("transform", `translate(${x} ${y})`);
    handle.setAttribute("class", `eq-handle${active ? " is-selected" : ""}${band.locked || settings.bitPerfect ? " is-locked" : ""}${band.enabled ? "" : " is-inactive"}`);
    handle.style.setProperty("--band-color", band.color);
    handle.querySelector("title")!.textContent = `${String(i + 1).padStart(2, "0")} · ${band.frequency} Hz${band.type >= 2 ? ` · ${band.gain} dB` : ""}${band.locked ? ` · ${trUi("已锁定")}` : ""}`;
    if (!active) continue;
    const guide = svg.querySelector(".eq-guide")!;
    guide.setAttribute("x1", String(x)); guide.setAttribute("x2", String(x));
    guide.setAttribute("y1", String(p.top)); guide.setAttribute("y2", String(p.bottom));
    const coordinate = svg.querySelector(".eq-coordinate")!;
    // The readout lives on the top ruler, not over the curve. Only the text
    // shifts at the two ends: the fiducial stays exactly above the handle.
    const gain = Number(band.gain.toFixed(2));
    const readout = `${String(i + 1).padStart(2, "0")} · ${Number(band.frequency.toFixed(2))} Hz${band.type >= 2 ? ` · ${gain > 0 ? "+" : ""}${gain.toFixed(2)} dB` : ""}`;
    const half = readout.length * 3.55;
    const centre = Math.max(p.left + half, Math.min(p.right - half, x));
    coordinate.setAttribute("transform", `translate(${x} ${p.top})`);
    coordinate.querySelector("circle")!.setAttribute("cy", String(y - p.top));
    coordinate.querySelector("text")!.setAttribute("x", String(centre - x));
    coordinate.querySelector("text")!.textContent = readout;
    const zero = dbY(p, 0);
    fill.setAttribute("d", band.enabled ? `${line.getAttribute("d")}L${xs.at(-1)},${zero}L${p.left},${zero}Z` : "");
    // A newly added band can coincide with the previous one. The selected handle wins.
    if (handle.nextElementSibling) handle.parentNode!.appendChild(handle);
  }
  return p;
}

// At high band counts hit discs overlap. Pick the closest plotted centre,
// with paint order (selected last) breaking exact ties only.
export function hitBand(node: SVGCircleElement, event: MouseEvent) {
  const svg = node.ownerSVGElement!;
  const matrix = svg.getScreenCTM();
  if (!matrix) return Number(node.dataset.eqNode);
  const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
  let nearest = node, distance = Infinity;
  for (const target of svg.querySelectorAll<SVGCircleElement>("[data-eq-node]")) {
    const centre = (target.parentNode as SVGGElement).transform.baseVal.getItem(0).matrix;
    const d = (centre.e - point.x) ** 2 + (centre.f - point.y) ** 2;
    if (d <= distance) { nearest = target; distance = d; }
  }
  return Number(nearest.dataset.eqNode);
}
