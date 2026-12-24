import { processingBandQ, type EqBand, type ProcessingSettings } from "./audio-processing-model.mjs";
import { fieldPosition, limits, type BandField } from "./eq-gestures";
import { trUi, ui, uiLanguage } from "./i18n";

const en = uiLanguage() === "en";
const filters = ["低通", "高通", "带通", "峰值", "低架", "高架"].map(trUi);
const channels = ["双声道", "左声道", "右声道"].map(trUi);
const names = { frequency: en ? "Frequency" : "频率", gain: trUi("增益"), q: "Q" };
const units = { frequency: "Hz", gain: "dB", q: "" };
const number = (i: number) => String(i + 1).padStart(2, "0");
const gestureHint = en ? "Drag vertically or scroll · Shift for fine steps · Double-click to reset" : "上下拖动或滚轮调节 · Shift 精调 · 双击还原";
const lockIcon = `<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="4" y="9" width="12" height="9" rx="2"/><path d="M6 9V6a4 4 0 1 1 8 0"/><path class="eq-shackle" d="M14 6v3"/></svg>`;
// A filter symbol, not a simulated frequency response. The three boost/cut
// symbols reflect around the centre line when the sign of the gain changes.
const filterSymbols = [
  "M1 4H10Q14 4 16 8L19 14", "M1 14L4 8Q6 4 10 4H19",
  "M1 14L6 5Q10 -1 14 5L19 14", "M1 11C7 11 6 3 10 3S13 11 19 11",
  "M1 4H6C11 4 9 12 14 12H19", "M1 12H6C11 12 9 4 14 4H19",
];
const channelCode = ["LR", "L", "R"];

// Interpolated graphic gains may have many decimals. Show the precise value
// while editing, but never write a rounded display string back to the model.
export function displayValue(band: EqBand, field: BandField) {
  return field === "gain" && band.type < 2 ? "" : String(Number(band[field].toFixed(limits[field].digits)));
}

function bandGain(band: EqBand, graphic: boolean) {
  if (band.type < 2) return "—";
  const gain = Number(band.gain.toFixed(2));
  return `${gain > 0 ? "+" : ""}${graphic ? gain : gain.toFixed(2)}`;
}

function bandBank(eq: ProcessingSettings["eq"], selected: number, readOnly: boolean) {
  const graphic = eq.mode === "graphic";
  const items = eq.bands.map((band, i) => {
    const active = i === selected;
    return `<div class="eq-column${active ? " is-selected" : ""}" data-eq-band-card="${i}" style="--band-color:${band.color}">
      <button type="button" data-eq-focus-band="${i}" aria-controls="eq-inspector" aria-pressed="${active}" tabindex="${active ? 0 : -1}">
        <span class="eq-index">${number(i)}${graphic ? `<small></small>${lockIcon}` : ""}</span>
        ${graphic ? "" : `<svg class="eq-filter-symbol" viewBox="0 0 20 16" aria-hidden="true"><path d="${filterSymbols[band.type]}"/></svg>`}
        <strong>${displayValue(band, "frequency")}</strong><span class="eq-db">${bandGain(band, graphic)}</span>
        ${graphic ? "" : `<span class="eq-q">${displayValue(band, "q")}</span><span class="eq-channel">${channelCode[band.channels]}</span>${lockIcon}`}
      </button>
      ${graphic ? `<label class="eq-graphic-gain"><input type="range" min="-36" max="36" step="any" data-editable-range="false" data-processing-field="eq.bands.${i}.gain" aria-label="${band.frequency} Hz · ${trUi("增益")} / dB" value="${band.gain}" ${band.locked || readOnly ? "disabled" : ""}></label>` : ""}
    </div>`;
  }).join("");
  const navigation = en ? "Arrow keys to select a band · Enter to edit" : "方向键选择频段 · Enter 编辑";
  const list = ui`<div class="eq-columns" role="group" aria-label="频段" aria-description="${navigation}" data-eq-band-list style="--eq-count:${eq.bands.length}">${items}</div>`;
  if (graphic) return `<div class="eq-bank eq-faders">
    <div class="eq-axes" aria-hidden="true"><span>BAND</span><span>Hz</span><span>dB</span></div>${list}
  </div>`;
  const empty = en ? "No bands. Add a band to begin." : "暂无频段，添加频段后即可调节。";
  return ui`<div class="eq-bank eq-ledger">
    <div class="eq-bank-heading">
      <strong>BANDS</strong><span>${eq.bands.length} / 128</span>
      <button type="button" class="eq-add-band" data-eq-action="add-band" ${readOnly || eq.bands.length >= 128 ? "disabled" : ""}>添加频段</button>
    </div>
    ${!items ? `<p class="eq-no-bands">${empty}</p>` : `<div class="eq-axes" aria-hidden="true"><span>#</span><span></span><span>Hz</span><span>dB</span><span>Q</span><span>CH</span></div>${list}`}
  </div>`;
}

function numeric(field: BandField, value: number, index: number, readOnly: boolean) {
  const { min, max } = limits[field];
  const label = `${names[field]}${units[field] ? ` / ${units[field]}` : ""}`;
  return `<label class="eq-readout" data-eq-readout="${field}"><span>${names[field]}${units[field] ? ` <small>${units[field]}</small>` : ""}</span><span class="eq-value">
    ${readOnly ? `<output data-eq-derived="${field}">${value}</output>` : `<input type="number" step="any" min="${min}" max="${max}" required value="${value}" data-eq-adjust="${field}" data-processing-field="eq.bands.${index}.${field}" aria-label="${label}" aria-describedby="eq-edit-hint eq-field-error" title="${gestureHint}">`}
    </span></label>`;
}

function choice(field: "type" | "channels", index: number, value: number) {
  const label = trUi(field === "type" ? "滤波" : "声道");
  return `<label class="eq-readout" data-eq-readout="${field}"><span>${label}</span>
    <select data-processing-field="eq.bands.${index}.${field}" data-processing-number="true" data-eq-choice="${field}" aria-label="${label}">
      ${(field === "type" ? filters : channels).map((name, i) => `<option value="${i}" ${i === value ? "selected" : ""}>${name}</option>`).join("")}
    </select></label>`;
}

export function bandEditor(eq: ProcessingSettings["eq"], index: number, readOnly: boolean) {
  const graphic = eq.mode === "graphic", band = eq.bands[index];
  const bank = bandBank(eq, index, readOnly);
  if (!band) return bank;
  return ui`${bank}
  <div id="eq-inspector" role="group" aria-labelledby="eq-band-title">
    <label class="eq-current"><strong id="eq-band-title">BAND ${number(index)}</strong>
      <input type="checkbox" role="switch" data-processing-field="eq.bands.${index}.enabled" aria-label="${en ? "Enable selected band" : "启用选中频段"}" ${band.enabled ? "checked" : ""}>
    </label>
    ${numeric("frequency", band.frequency, index, graphic)}
    ${numeric("gain", band.gain, index, false)}
    ${numeric("q", band.q, index, graphic)}
    ${graphic ? "" : choice("type", index, band.type) + choice("channels", index, band.channels)}
    <div class="eq-actions">
      <button type="button" data-eq-action="lock-band" aria-pressed="${!!band.locked}" aria-label="锁定频段">${lockIcon}<span>锁定</span></button>
      ${graphic ? "" : ui`<button type="button" data-eq-action="remove-band" aria-label="移除" title="移除"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 5h14M7 5V2h6v3M5 5l1 12h8l1-12M8.5 8v6M11.5 8v6"/></svg><span>移除</span></button>`}
    </div>
    <p id="eq-field-error" role="alert" hidden></p>
  </div>
  <p id="eq-edit-hint">${gestureHint}</p>`;
}

function text(element: Element, value: string) {
  if (element.textContent !== value) element.textContent = value;
}

// Only one editable set exists. Rebind it in place so native number editing,
// enhanced selects and captured pointers survive the chart's animation frames.
export function syncBandEditor(root: HTMLElement, settings: ProcessingSettings, rate: number, syncSelects?: () => void) {
  const { eq } = settings;
  const selected = Number(root.dataset.eqSelectedBand);
  const band = eq.bands[selected];
  const inspector = root.querySelector<HTMLElement>("#eq-inspector");
  if (!inspector || !band) return;
  const graphic = eq.mode === "graphic";
  const changed = inspector.dataset.bandIndex !== String(selected);
  inspector.dataset.bandIndex = String(selected);
  root.querySelectorAll<HTMLElement>("[data-eq-band-card]").forEach((card, i) => {
    const item = eq.bands[i], active = i === selected;
    const button = card.querySelector("button")!;
    const key = `${active}|${JSON.stringify(item)}|${settings.bitPerfect}`;
    if (card.dataset.state === key) return;
    card.dataset.state = key;
    card.classList.toggle("is-selected", active);
    card.classList.toggle("is-muted", !item.enabled);
    card.classList.toggle("is-locked", !!item.locked);
    button.tabIndex = active ? 0 : -1;
    button.setAttribute("aria-pressed", String(active));
    if (graphic) text(button.querySelector("small")!, item.channels ? channelCode[item.channels] : "");
    else {
      const symbol = button.querySelector(".eq-filter-symbol")!;
      symbol.querySelector("path")!.setAttribute("d", filterSymbols[item.type]);
      symbol.classList.toggle("is-cut", item.type >= 3 && item.gain < 0);
      text(button.querySelector(".eq-q")!, displayValue(item, "q"));
      text(button.querySelector(".eq-channel")!, channelCode[item.channels]);
    }
    text(button.querySelector("strong")!, displayValue(item, "frequency"));
    const gain = bandGain(item, graphic);
    text(button.querySelector(".eq-db")!, gain);
    const description = [number(i), `${item.frequency} Hz`, graphic ? "" : filters[item.type], item.type >= 2 ? `${item.gain} dB` : "", graphic ? "" : `Q ${item.q}`, channels[item.channels], item.enabled ? "" : trUi("未启用"), item.locked ? trUi("已锁定") : ""].filter(Boolean).join(" · ");
    button.setAttribute("aria-label", description);
    button.title = description;
    const fader = card.querySelector("input");
    if (fader) {
      fader.disabled = !!item.locked || settings.bitPerfect;
      if (fader.valueAsNumber !== item.gain) fader.value = String(item.gain);
      fader.style.setProperty("--range-progress", `${(item.gain + 36) / 72 * 100}%`);
    }
  });
  text(inspector.querySelector("#eq-band-title")!, `BAND ${number(selected)}`);
  const enable = inspector.querySelector<HTMLInputElement>('[role="switch"]')!;
  enable.dataset.processingField = `eq.bands.${selected}.enabled`;
  enable.checked = band.enabled;
  enable.disabled = settings.bitPerfect;
  const locked = !!band.locked || settings.bitPerfect;
  const lock = inspector.querySelector<HTMLButtonElement>('[data-eq-action="lock-band"]')!;
  lock.setAttribute("aria-pressed", String(!!band.locked));
  lock.title = trUi(band.locked ? "解锁频段" : "锁定频段");
  lock.disabled = settings.bitPerfect;
  text(lock.querySelector("span")!, trUi(band.locked ? "已锁定" : "锁定"));
  const remove = inspector.querySelector<HTMLButtonElement>('[data-eq-action="remove-band"]');
  if (remove) remove.disabled = locked;
  for (const input of inspector.querySelectorAll<HTMLInputElement>("[data-eq-adjust]")) {
    const field = input.dataset.eqAdjust as BandField;
    input.dataset.processingField = `eq.bands.${selected}.${field}`;
    input.min = String(field === "q" && !band.enabled ? 0 : limits[field].min);
    const unavailable = field === "gain" && band.type < 2;
    input.disabled = locked || unavailable;
    input.title = unavailable ? trUi("此类型不使用增益") : gestureHint;
    input.parentElement!.style.setProperty("--eq-position", `${fieldPosition(field, band[field]) * 100}%`);
    if (changed || input !== root.ownerDocument.activeElement || input.disabled) {
      input.value = displayValue(band, field);
      input.placeholder = unavailable ? "—" : "";
    }
    if (changed || input.disabled) input.removeAttribute("aria-invalid");
  }
  if (changed) inspector.querySelector<HTMLElement>("#eq-field-error")!.hidden = true;
  if (graphic) {
    text(inspector.querySelector('[data-eq-derived="frequency"]')!, String(band.frequency));
    text(inspector.querySelector('[data-eq-derived="q"]')!, `${band.q ? "" : "AUTO · "}${Number(processingBandQ(settings, selected, rate).toFixed(4))}`);
  }
  let refresh = false;
  for (const select of inspector.querySelectorAll<HTMLSelectElement>("[data-eq-choice]")) {
    const field = select.dataset.eqChoice as "type" | "channels";
    select.dataset.processingField = `eq.bands.${selected}.${field}`;
    const value = String(band[field]);
    if (select.value !== value || select.disabled !== locked) refresh = true;
    select.value = value;
    select.disabled = locked;
  }
  if (refresh) syncSelects?.();
}
