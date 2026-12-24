import { trUi, ui, uiLanguage } from "./i18n";
import type { EqBand, ProcessingSettings } from "./audio-processing-model.mjs";
import { bandEditor, displayValue, syncBandEditor } from "./eq-band-editor";
import { bandDestination, dragNode, limits, nudge, scrub, selectedBand, type BandField, type Plot } from "./eq-gestures";
import { drawResponse, hitBand, responseFigure, type EqSampleRateReference } from "./eq-response";
import { escapeHtml as esc } from "./html";
import { renderLspEqControls, setupLspEqControls } from "./lsp-eq-controls";

const defaultSampleRateReference: EqSampleRateReference = { rate: 48000, source: "default" };
const defaultGraphicFrequencies = [31, 62, 124, 249, 498, 996, 1995, 3993, 7993, 16000];
const fallbackColors = ["#8b9a9c", "#a58d84", "#9a9d81", "#8f91a2", "#9a8798", "#85999a", "#a2947c", "#8b91a0", "#9d8d80", "#879889"];
function graphicFrequencies(count: number, first: number, last: number) {
  if (count <= 1) return [first];
  return Array.from({ length: count }, (_, index) => first * (last / first) ** (index / (count - 1)));
}

function interpolateGain(bands: EqBand[], frequency: number) {
  if (!bands.length) return 0;
  const ordered = [...bands].sort((a, b) => a.frequency - b.frequency);
  if (frequency <= ordered[0].frequency) return ordered[0].gain;
  if (frequency >= ordered.at(-1)!.frequency) return ordered.at(-1)!.gain;
  const index = ordered.findIndex((band) => band.frequency >= frequency);
  const left = ordered[index - 1], right = ordered[index];
  const progress = (frequency - left.frequency) / (right.frequency - left.frequency);
  return left.gain + (right.gain - left.gain) * progress;
}

function resampleGraphic(bands: EqBand[], count: number) {
  const ordered = [...bands].sort((a, b) => a.frequency - b.frequency);
  const first = Math.round(ordered[0]?.frequency ?? defaultGraphicFrequencies[0]);
  const last = Math.round(ordered.at(-1)?.frequency ?? defaultGraphicFrequencies.at(-1)!);
  if (last - first < count - 1) throw new RangeError(trUi("首末频率之间的间隔不足以放置这些图形频段。"));
  const frequencies = graphicFrequencies(count, first, last).map((frequency, index) => {
    const minimum = first + index;
    const maximum = last - (count - 1 - index);
    return Math.min(maximum, Math.max(minimum, Math.round(frequency)));
  });
  return frequencies.map((frequency, index) => ({
    type: 2 as const,
    channels: 0 as const,
    frequency: Math.round(frequency),
    q: 0,
    gain: interpolateGain(ordered, frequency),
    color: ordered[index]?.color || fallbackColors[index % fallbackColors.length],
    enabled: ordered[index]?.enabled ?? true,
    locked: ordered[index]?.locked ?? false,
  }));
}

function freshParametricBand(bands: EqBand[]): EqBand {
  const frequency = Math.max(10, Math.min(20000, bands.length ? bands.at(-1)!.frequency : 1000));
  return {
    type: 3,
    channels: 0,
    frequency,
    q: 0.707,
    gain: 0,
    color: fallbackColors[bands.length % fallbackColors.length],
    enabled: true,
    locked: false,
  };
}

export function renderEqControls(settings: ProcessingSettings, previous?: number) {
  const eq = settings.eq;
  const engine = eq.engine ?? "standard";
  const selected = selectedBand(eq.bands, previous);
  const disabled = settings.bitPerfect ? "disabled" : "";
  const standard = engine === "standard";
  const graphic = eq.mode === "graphic";
  return ui`<div class="eq-controls" id="processing-eq-controls" data-eq-mode="${eq.mode}" data-eq-engine="${engine}" data-eq-selected-band="${selected}">
    <div class="eq-controls-main">
      <div class="eq-head-controls">
        <label class="eq-power" title="仅在原生音频输出中参与处理"><input type="checkbox" role="switch" data-processing-field="eq.enabled" ${eq.enabled ? "checked" : ""} ${disabled}>均衡器</label>
        <div class="eq-engine-choice" role="group" aria-label="均衡器模式">
          <button type="button" data-eq-engine-target="standard" aria-pressed="${standard}" ${disabled}>简单入门</button>
          <button type="button" data-eq-engine-target="lsp" aria-pressed="${!standard}" ${disabled}>LSP · ${trUi("进阶")}</button>
        </div>
        <label class="eq-preset-title-control" hidden>预设名称<input type="text" maxlength="80" data-processing-field="eq.name" value="${esc(eq.name)}" aria-label="均衡器预设名称"></label>
        ${standard ? ui`<label class="eq-mode"><select data-processing-field="eq.mode" aria-label="均衡器方式" ${disabled}><option value="graphic" ${graphic ? "selected" : ""}>图形均衡器</option><option value="parametric" ${graphic ? "" : "selected"}>参数均衡器</option></select></label>
          ${graphic ? ui`<label class="eq-count"><select data-eq-band-count aria-label="图形均衡器频段数量" ${disabled}>${Array.from({ length: 28 }, (_, i) => ui`<option value="${i + 5}" ${eq.bands.length === i + 5 ? "selected" : ""}>${i + 5} 段</option>`).join("")}</select></label>
          <label class="eq-bandwidth">${uiLanguage() === "en" ? "Bandwidth" : "带宽倍率"}<input type="range" min="0.5" max="2" step="0.05" data-range-unit="×" data-processing-field="eq.bandwidth" value="${eq.bandwidth}" aria-label="图形均衡器自动带宽倍率" ${disabled}></label>` : ""}
          <label class="eq-preamp">${uiLanguage() === "en" ? "Preamp" : "前级增益"}<span><input type="number" min="-36" max="36" step="0.1" data-processing-field="eq.preamp" value="${eq.preamp}" aria-label="均衡器前级增益" ${disabled}>dB</span></label>` : ""}
      </div>
      <p class="eq-control-error" data-eq-error role="status" aria-live="polite" hidden></p>
      ${standard ? `<div class="eq-workspace">${responseFigure(eq)}${bandEditor(eq, selected, settings.bitPerfect)}</div>` : renderLspEqControls(settings)}
    </div>
  </div>`;
}

function numericRow(path: string, label: string, value: number, min: number, max: number, step: number, unit = "") {
  return `<label class="processing-number-row"><span>${label}</span><input type="number" min="${min}" max="${max}" step="${step}" data-processing-field="${path}" aria-label="${label}" value="${value}"><small>${unit}</small></label>`;
}

function gainRow(path: string, label: string, value: number) {
  return `<label class="processing-range-row"><span>${label}</span><input type="range" min="-24" max="24" step="any" data-range-unit=" dB" data-processing-field="${path}" aria-label="${label}" value="${value}"></label>`;
}

export function renderToneControls(settings: ProcessingSettings) {
  const tone = settings.tone;
  return ui`<div class="tone-controls">
    <label class="eq-power" title="低音与高音各自使用架式滤波"><input type="checkbox" role="switch" data-processing-field="tone.enabled" ${tone.enabled ? "checked" : ""}>低音与高音</label>
    <p>独立于均衡器开关；低音和高音增益均为 0 dB 时不改变声音。</p>
    <div class="tone-filter-grid">
      ${(["bass", "treble"] as const).map((key) => {
        const filter = tone[key];
        const name = key === "bass" ? trUi("低音") : trUi("高音");
        return `<section class="tone-filter-card"><h4>${name}</h4>
          ${numericRow(`tone.${key}.frequency`, trUi("中心频率"), filter.frequency, 10, 40000, 1, "Hz")}
          ${numericRow(`tone.${key}.q`, trUi("Q / 架式斜率"), filter.q, 0.1, 18, 0.01, "")}
          ${gainRow(`tone.${key}.gain`, trUi("增益"), filter.gain)}
        </section>`;
      }).join("")}
    </div>
  </div>`;
}

export function setupEqControls(
  root: HTMLElement,
  getSettings: () => ProcessingSettings,
  onSettingsChange: (settings: ProcessingSettings, committed?: boolean) => void,
  resolveMode?: (current: ProcessingSettings, target: ProcessingSettings["eq"]["mode"]) => ProcessingSettings["eq"] | undefined,
  getSampleRate?: () => EqSampleRateReference | undefined,
  syncSelects?: () => void,
) {
  let plot: Plot | undefined;
  let resetFrequencies = getSettings().eq.bands.map(b => b.frequency);
  let drag: {
    pointer: number; index: number; x: number; y: number; dx: number; dy: number; original: EqBand;
    target: HTMLInputElement | SVGSVGElement; field?: BandField; plot?: Plot; moved: boolean;
  } | undefined;
  let drawFrame = 0;
  let resizeObserver: ResizeObserver | undefined;
  let lspEqControls: ReturnType<typeof setupLspEqControls> | undefined;
  const windowRef = root.ownerDocument.defaultView;
  let lastCurveSignature = "";
  let engineSwitchPending = false;
  const responseSampleRate = (): EqSampleRateReference => {
    try {
      const value = getSampleRate?.();
      if (value && Number.isFinite(value.rate) && value.rate > 0 && ["actual", "track", "default"].includes(value.source)) return value;
    } catch {}
    return defaultSampleRateReference;
  };
  const redraw = (force = false) => {
    const settings = getSettings();
    const reference = responseSampleRate();
    const chart = root.querySelector<SVGSVGElement>(".eq-response-chart, .lsp-eq-response-chart");
    const signature = `${JSON.stringify(settings)}|${JSON.stringify(reference)}|${root.dataset.eqSelectedBand}|${chart?.clientWidth}x${chart?.clientHeight}`;
    if (!force && signature === lastCurveSignature) return;
    if (settings.eq.engine === "lsp") {
      lspEqControls?.sync();
      lastCurveSignature = signature;
      return;
    }
    lspEqControls?.sync();
    syncBandEditor(root, settings, reference.rate, syncSelects);
    plot = drawResponse(root, settings, reference, drag?.plot);
    lastCurveSignature = signature;
  };
  const scheduleDraw = () => {
    if (drawFrame) return;
    if (!windowRef) { redraw(); return; }
    drawFrame = windowRef.requestAnimationFrame(() => { drawFrame = 0; redraw(); });
  };
  const observeWorkspace = () => {
    resizeObserver?.disconnect();
    for (const selector of [".eq-response-chart", ".eq-columns"]) {
      const element = root.querySelector(selector);
      if (element) resizeObserver?.observe(element);
    }
  };
  const reveal = () => {
    const card = root.querySelector<HTMLElement>(".eq-column.is-selected");
    const strip = card?.parentElement;
    if (!card || !strip || !strip.clientWidth) return;
    const eq = getSettings().eq;
    // Scroll the bank, never the entire Audio Lab, when a node is grabbed.
    if (eq.mode === "parametric") {
      const top = card.offsetTop, bottom = top + card.offsetHeight;
      if (top < strip.scrollTop) strip.scrollTop = top;
      else if (bottom > strip.scrollTop + strip.clientHeight) strip.scrollTop = bottom - strip.clientHeight;
      return;
    }
    // Keep ten 44px fader targets in half a short desktop, but allow extra
    // room for fractional imported centres (up to eight characters).
    const width = eq.bands.every(b => Number.isInteger(b.frequency)) ? 52 : 72;
    const columns = Math.max(1, Math.min(strip.childElementCount, Math.floor(strip.clientWidth / width)));
    strip.style.setProperty("--eq-columns", String(columns));
    const left = card.offsetLeft, right = left + card.offsetWidth;
    if (left < strip.scrollLeft) strip.scrollLeft = left;
    else if (right > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = right - strip.clientWidth;
  };
  const selectBand = (index: number, focus = false) => {
    if (!getSettings().eq.bands[index] || drag) return;
    if (index !== Number(root.dataset.eqSelectedBand)) {
      const editing = root.ownerDocument.activeElement;
      if (editing instanceof HTMLInputElement && editing.dataset.eqAdjust) editing.blur();
      root.dataset.eqSelectedBand = String(index);
      syncBandEditor(root, getSettings(), responseSampleRate().rate, syncSelects);
      scheduleDraw();
    }
    reveal();
    if (focus) root.querySelector<HTMLButtonElement>(`[data-eq-focus-band="${index}"]`)?.focus({ preventScroll: true });
  };
  const focusReadout = () => {
    const input = root.querySelector<HTMLInputElement>("#eq-inspector [data-eq-adjust]:enabled");
    input?.focus();
  };
  const render = () => {
    const scrollContainer = root.closest<HTMLElement>(".settings-page-content");
    const verticalOffset = scrollContainer?.scrollTop ?? 0;
    const settings = getSettings();
    const template = root.ownerDocument.createElement("template");
    drag = undefined;
    delete root.dataset.eqDragging;
    resetFrequencies = settings.eq.bands.map(b => b.frequency);
    const selected = selectedBand(settings.eq.bands, Number(root.dataset.eqSelectedBand));
    root.dataset.eqSelectedBand = String(selected);
    template.innerHTML = renderEqControls(settings, selected);
    root.replaceChildren(...template.content.firstElementChild!.childNodes);
    root.dataset.eqMode = settings.eq.mode;
    root.dataset.eqEngine = settings.eq.engine ?? "standard";
    if (scrollContainer) scrollContainer.scrollTop = verticalOffset;
    lastCurveSignature = "";
    redraw(true);
    observeWorkspace();
    reveal();
    const EventConstructor = root.ownerDocument.defaultView?.CustomEvent;
    root.dispatchEvent(EventConstructor
      ? new EventConstructor("eq-controls-rerender", { bubbles: true })
      : new CustomEvent("eq-controls-rerender", { bubbles: true }));
  };
  const update = (settings: ProcessingSettings, rerender = false, committed = true) => {
    onSettingsChange(settings, committed);
    if (rerender) render();
    else scheduleDraw();
    const error = root.querySelector<HTMLElement>("[data-eq-error]");
    if (error) { error.hidden = true; error.textContent = ""; }
  };
  const showError = (error: unknown) => {
    const node = root.querySelector<HTMLElement>("[data-eq-error]");
    if (node) { node.hidden = false; node.textContent = error instanceof Error ? error.message : trUi("均衡器设置未能更新。"); }
  };
  const onChangeMode = (select: HTMLSelectElement) => {
    const current = getSettings();
    if (select.value === current.eq.mode) return;
    try {
      const targetMode = select.value as ProcessingSettings["eq"]["mode"];
      const remembered = resolveMode?.(current, targetMode);
      const eq = remembered
        ? { ...remembered, mode: targetMode }
        : {
            ...current.eq,
            mode: targetMode,
            bands: targetMode === "graphic"
              ? resampleGraphic(current.eq.bands, Math.max(5, Math.min(32, current.eq.bands.length || 10)))
              : current.eq.bands.map((band, index) => ({
                  ...band,
                  type: band.type === 2 ? 3 as const : band.type,
                  q: band.q > 0 ? band.q : 0.707,
                  color: band.color || fallbackColors[index % fallbackColors.length],
                })),
          };
      update({ ...current, eq }, true);
      root.querySelector<HTMLButtonElement>(".eq-mode .settings-select-trigger")?.focus({ preventScroll: true });
    } catch (error) {
      showError(error);
      select.value = current.eq.mode;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }
  };
  const onBandCount = (select: HTMLSelectElement) => {
    const current = getSettings();
    const count = Number(select.value);
    if (!Number.isInteger(count) || count < 5 || count > 32 || count === current.eq.bands.length) return;
    try {
      update({ ...current, eq: { ...current.eq, bands: resampleGraphic(current.eq.bands, count) } }, true);
      root.querySelector<HTMLButtonElement>(".eq-count .settings-select-trigger")?.focus({ preventScroll: true });
    }
    catch (error) {
      showError(error);
      select.value = String(current.eq.bands.length);
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }
  };
  const onAction = (button: HTMLButtonElement) => {
    const current = getSettings();
    if (current.bitPerfect || button.disabled || engineSwitchPending || drag || current.eq.engine === "lsp") return;
    const index = Number(root.dataset.eqSelectedBand);
    if (button.dataset.eqAction === "add-band") {
      if (current.eq.mode === "graphic" || current.eq.bands.length >= 128) return;
      root.dataset.eqSelectedBand = String(current.eq.bands.length);
      update({ ...current, eq: { ...current.eq, bands: [...current.eq.bands, freshParametricBand(current.eq.bands)] } }, true);
      focusReadout();
      return;
    }
    if (!Number.isInteger(index) || index < 0 || index >= current.eq.bands.length) return;
    if (button.dataset.eqAction === "remove-band") {
      if (current.eq.bands[index].locked || current.eq.mode === "graphic") return;
      const bands = current.eq.bands.filter((_, bandIndex) => bandIndex !== index);
      update({ ...current, eq: { ...current.eq, bands } }, true);
      root.querySelector<HTMLButtonElement>(bands.length ? '.eq-column.is-selected button' : '.eq-add-band')?.focus({ preventScroll: true });
    } else if (button.dataset.eqAction === "lock-band") {
      const bands = current.eq.bands.map((band, bandIndex) => bandIndex === index ? { ...band, locked: !band.locked } : band);
      update({ ...current, eq: { ...current.eq, bands } });
      syncBandEditor(root, getSettings(), responseSampleRate().rate, syncSelects);
    }
  };
  const onClick = (event: Event) => {
    const engineButton = (event.target as Element | null)?.closest<HTMLButtonElement>("[data-eq-engine-target]");
    if (engineButton && root.contains(engineButton)) {
      event.preventDefault();event.stopPropagation();
      const current = getSettings(), target = engineButton.dataset.eqEngineTarget;
      if (engineButton.disabled || current.bitPerfect || (target !== "standard" && target !== "lsp") || current.eq.engine === target) return;
      if (engineSwitchPending || drag) return;
      engineSwitchPending = true;
      root.setAttribute("aria-busy", "true");
      void (async () => {
        try {
          await lspEqControls?.beforeDestroy();
          const latest = getSettings();
          update({ ...latest, eq: { ...latest.eq, engine: target } }, true);
          root.querySelector<HTMLButtonElement>(`[data-eq-engine-target="${target}"]`)?.focus({ preventScroll: true });
        } catch (error) { showError(error); }
        finally { engineSwitchPending = false; root.removeAttribute("aria-busy"); }
      })();
      return;
    }
    const focus = (event.target as Element | null)?.closest<HTMLButtonElement>("[data-eq-focus-band]");
    if (focus) { selectBand(Number(focus.dataset.eqFocusBand)); return; }
    const button = (event.target as Element | null)?.closest<HTMLButtonElement>("button[data-eq-action]");
    if (button && root.contains(button)) {
      event.preventDefault();
      onAction(button);
    }
  };
  const edit = (index: number, patch: Partial<EqBand>, committed = true) => {
    const current = getSettings(), band = current.eq.bands[index];
    if (!band || current.bitPerfect || current.eq.engine === "lsp" || engineSwitchPending) return;
    if (band.locked && patch.enabled === undefined) return;
    const bands = current.eq.bands.slice();
    bands[index] = { ...band, ...patch };
    update({ ...current, eq: { ...current.eq, bands } }, false, committed);
  };
  const fieldError = (message = "") => {
    const error = root.querySelector<HTMLElement>("#eq-field-error");
    if (!error) return;
    error.hidden = !message;
    error.textContent = message;
  };
  // Disabled parametric bands may legitimately retain exactly zero Q, but
  // the processing model rejects positive values below the minimum.
  const validInput = (input: HTMLInputElement) => input.validity.valid &&
    !(input.dataset.eqAdjust === "q" && input.valueAsNumber > 0 && input.valueAsNumber < limits.q.min);
  const setValue = (input: HTMLInputElement, value: number, committed = true) => {
    const field = input.dataset.eqAdjust as BandField;
    const index = Number(root.dataset.eqSelectedBand);
    if (input.disabled || !Number.isFinite(value) || !getSettings().eq.bands[index]) return;
    input.removeAttribute("aria-invalid");
    fieldError();
    if (value !== getSettings().eq.bands[index][field]) edit(index, { [field]: value }, committed);
    input.value = String(getSettings().eq.bands[index][field]);
  };
  const onChange = (event: Event) => {
    const target = event.target as HTMLSelectElement | HTMLInputElement | null;
    if (!target || !root.contains(target)) return;
    if (target.closest("#eq-inspector")) {
      event.stopPropagation();
      const index = Number(root.dataset.eqSelectedBand), band = getSettings().eq.bands[index];
      if (!band || target.disabled || getSettings().bitPerfect) return;
      if (target instanceof HTMLSelectElement) {
        const field = target.dataset.eqChoice as "type" | "channels";
        if (field) edit(index, { [field]: Number(target.value) });
      } else if (target.type === "checkbox") {
        if (target.checked && !band.q && getSettings().eq.mode === "parametric") {
          target.checked = false;
          fieldError(uiLanguage() === "en" ? "Set Q to at least 0.001 before enabling this band." : "请先将 Q 设为至少 0.001 再启用该频段。");
          return;
        }
        fieldError();
        edit(index, { enabled: target.checked });
      } else if (target.dataset.eqAdjust) {
        const field = target.dataset.eqAdjust as BandField;
        const value = target.valueAsNumber;
        if (!validInput(target)) {
          const range = `${field === "frequency" ? "Hz" : field === "gain" ? "dB" : "Q"} · ${target.min === "0" ? "0 / " : ""}${limits[field].min} – ${limits[field].max}`;
          fieldError(uiLanguage() === "en" ? `Value not applied. Allowed: ${range}` : `数值未应用。允许范围：${range}`);
          target.value = displayValue(band, field);
          return;
        }
        setValue(target, value);
      }
      return;
    }
    if (!(target instanceof HTMLSelectElement)) return;
    if (target.matches("[data-processing-field='eq.engine']")) {
      queueMicrotask(() => {
        if (root.isConnected && root.dataset.eqEngine !== getSettings().eq.engine) render();
      });
    } else if (target.matches("[data-processing-field='eq.mode']")) {
      event.preventDefault();
      event.stopPropagation();
      onChangeMode(target);
    } else if (target.matches("[data-eq-band-count]")) {
      event.preventDefault();
      event.stopPropagation();
      onBandCount(target);
    }
  };
  const onPointerDown = (event: PointerEvent) => {
    if (drag || event.button !== 0 || engineSwitchPending) return;
    const target = event.target as Element;
    const node = target.closest<SVGCircleElement>("[data-eq-node]");
    const input = target.closest<HTMLInputElement>("[data-eq-adjust]:enabled");
    const capture = input ?? node?.ownerSVGElement;
    if (!capture || (node && !plot)) return;
    const index = node ? hitBand(node, event) : Number(root.dataset.eqSelectedBand);
    if (node) {
      event.preventDefault();
      selectBand(index, true);
    }
    const settings = getSettings(), band = settings.eq.bands[index];
    if (!band || band.locked || settings.bitPerfect || settings.eq.engine === "lsp") return;
    drag = { index, original: band, pointer: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, dy: 0,
      field: input?.dataset.eqAdjust as BandField | undefined, target: capture, plot: node ? plot : undefined, moved: false };
    capture.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent) => {
    if (!drag || drag.pointer !== event.pointerId) return;
    const { index, field, original, target, plot: axes } = drag;
    const stepX = event.clientX - drag.x, stepY = event.clientY - drag.y;
    if (!drag.moved && Math.max(field ? 0 : Math.abs(stepX), Math.abs(stepY)) < 3) return;
    // Shift affects only subsequent travel, not the distance already covered.
    const scale = event.shiftKey ? 0.1 : 1;
    drag.dx += stepX * scale;
    drag.dy += stepY * scale;
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (axes && !field) {
      const box = target.getBoundingClientRect();
      if (!box.width || !box.height) return;
      const patch = dragNode(axes, original, getSettings().eq.mode, drag.dx * axes.width / box.width, drag.dy * axes.height / box.height);
      const frequency = patch.frequency ?? original.frequency, gain = patch.gain ?? original.gain;
      const current = getSettings().eq.bands[index];
      if (!current || (frequency === current.frequency && gain === current.gain)) return;
      edit(index, { frequency, gain }, false);
    } else if (field && target instanceof HTMLInputElement) {
      setValue(target, drag.dy ? scrub(field, original[field], -drag.dy) : original[field], false);
    }
    drag.moved = true;
    root.dataset.eqDragging = "true";
  };
  const endDrag = (cancel: boolean) => {
    if (!drag) return;
    const { original, moved, index, field, target, pointer } = drag;
    drag = undefined;
    delete root.dataset.eqDragging;
    if (target.hasPointerCapture(pointer)) target.releasePointerCapture(pointer);
    if (!moved) return;
    if (cancel) {
      edit(index, field ? { [field]: original[field] } : { frequency: original.frequency, gain: original.gain });
      if (field && target instanceof HTMLInputElement) target.value = String(original[field]);
    } else onSettingsChange(getSettings(), true);
    lastCurveSignature = "";
    scheduleDraw();
  };
  const onPointerEnd = (event: PointerEvent) => {
    if (drag?.pointer === event.pointerId) endDrag(event.type !== "pointerup");
  };
  const onAdjust = (event: WheelEvent | MouseEvent) => {
    if (drag || event.defaultPrevented || engineSwitchPending || event.ctrlKey || event.metaKey) return;
    const target = event.target as Element;
    let input = target.closest<HTMLInputElement>("input[data-eq-adjust]:enabled");
    const wheel = "deltaY" in event;
    if (wheel && (!event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY))) return;
    const node = target.closest<SVGCircleElement>("[data-eq-node]");
    if (node && wheel && getSettings().eq.mode === "parametric") {
      selectBand(hitBand(node, event), true);
      input = root.querySelector<HTMLInputElement>('[data-eq-adjust="q"]:enabled');
    }
    if (!input) return;
    event.preventDefault(); event.stopPropagation();
    const index = Number(root.dataset.eqSelectedBand), field = input.dataset.eqAdjust as BandField;
    const reset = field === "q" ? 1 : field === "gain" ? 0 : resetFrequencies[index];
    setValue(input, wheel ? nudge(field, getSettings().eq.bands[index][field], -Math.sign(event.deltaY) * (event.shiftKey ? 0.1 : 1)) : reset);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.isComposing) return;
    if (event.key === "Escape" && drag) {
      event.preventDefault(); event.stopPropagation(); endDrag(true); return;
    }
    const target = event.target as HTMLElement;
    const index = Number(root.dataset.eqSelectedBand);
    if (target.matches("[data-eq-focus-band]")) {
      const { eq } = getSettings();
      const next = bandDestination(eq.mode, index, eq.bands.length, event.key);
      if (next === undefined && event.key !== "Enter") return;
      event.preventDefault(); event.stopPropagation();
      if (next === undefined) focusReadout();
      else selectBand(next, true);
      return;
    }
    if (!(target instanceof HTMLInputElement) || !target.dataset.eqAdjust || target.disabled) return;
    // Leave caret navigation and selection to the native precise editor.
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") return;
    const direction = ["ArrowUp", "PageUp"].includes(event.key) ? 1 : ["ArrowDown", "PageDown"].includes(event.key) ? -1 : 0;
    const boundary = event.key === "Home" || event.key === "End";
    const field = target.dataset.eqAdjust as BandField;
    const current = getSettings().eq.bands[index][field];
    if (event.key === "Enter" || event.key === "Escape") {
      event.preventDefault(); event.stopPropagation();
      if (event.key === "Escape") setValue(target, current);
      target.blur();
      root.querySelector<HTMLButtonElement>(".eq-column.is-selected button")?.focus();
    } else if (direction || boundary) {
      event.preventDefault(); event.stopPropagation();
      const step = direction * (event.key.startsWith("Page") ? 10 : 1) * (event.shiftKey ? 0.1 : 1);
      setValue(target, boundary ? (event.key === "Home" ? limits[field].min : limits[field].max) : nudge(field, current, step));
    }
  };
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  // Link the index to its plotted centre without selecting a different band,
  // moving focus or invalidating the response while the pointer passes over it.
  const linkBand = (event: PointerEvent) => {
    if (root.dataset.eqMode !== "parametric" || event.pointerType === "touch") return;
    const source = (event.target as Element).closest<HTMLElement | SVGCircleElement>("[data-eq-band-card], [data-eq-node]");
    if (!source || (event.relatedTarget instanceof Node && source.contains(event.relatedTarget))) return;
    const peer = source.dataset.eqNode !== undefined
      ? root.querySelector(`[data-eq-band-card="${source.dataset.eqNode}"]`)
      : root.querySelector(`[data-eq-node="${source.dataset.eqBandCard}"]`)?.parentElement;
    peer?.toggleAttribute("data-eq-linked", event.type === "pointerover");
  };
  root.addEventListener("pointerover", linkBand, options);
  root.addEventListener("pointerout", linkBand, options);
  root.addEventListener("click", onClick, options);
  root.addEventListener("change", onChange, options);
  root.addEventListener("pointerdown", onPointerDown, options);
  root.addEventListener("pointermove", onPointerMove, options);
  root.addEventListener("pointerup", onPointerEnd, options);
  root.addEventListener("pointercancel", onPointerEnd, options);
  root.addEventListener("lostpointercapture", onPointerEnd, options);
  root.addEventListener("wheel", onAdjust, { ...options, passive: false });
  root.addEventListener("dblclick", onAdjust, options);
  root.addEventListener("keydown", onKeyDown, options);
  root.addEventListener("input", event => {
    const input = event.target as HTMLInputElement;
    if (input.dataset.eqAdjust) {
      const valid = validInput(input);
      input.setAttribute("aria-invalid", String(!valid));
      if (valid) fieldError();
    }
  }, options);
  root.addEventListener("focusin", event => {
    const target = event.target as HTMLElement;
    const card = target.closest<HTMLElement>("[data-eq-band-card]");
    if (card) selectBand(Number(card.dataset.eqBandCard));
    if (target instanceof HTMLInputElement && target.dataset.eqAdjust) {
      const band = getSettings().eq.bands[Number(root.dataset.eqSelectedBand)];
      target.value = String(band[target.dataset.eqAdjust as BandField]);
      target.select();
    }
  }, options);
  root.addEventListener("focusout", event => {
    const input = event.target as HTMLInputElement;
    if (input.dataset.eqAdjust) {
      const band = getSettings().eq.bands[Number(root.dataset.eqSelectedBand)];
      const field = input.dataset.eqAdjust as BandField;
      input.removeAttribute("aria-invalid");
      if (band) input.value = displayValue(band, field);
    }
  }, options);
  windowRef?.addEventListener("blur", () => endDrag(true), options);
  lspEqControls = setupLspEqControls(root, {
    getSettings,
    onSettingsChange,
    render,
  });
  resizeObserver = new ResizeObserver(() => { reveal(); scheduleDraw(); });
  observeWorkspace();
  redraw(true);
  reveal();
  return {
    sync() { scheduleDraw(); },
    saveState: () => lspEqControls?.saveState() ?? Promise.resolve(),
    beforeDestroy: () => lspEqControls?.beforeDestroy() ?? Promise.resolve(),
    render,
    destroy() {
      listeners.abort();
      drag = undefined;
      resizeObserver?.disconnect();
      if (drawFrame) windowRef?.cancelAnimationFrame(drawFrame);
      return lspEqControls?.destroy() ?? Promise.resolve();
    },
  };
}
