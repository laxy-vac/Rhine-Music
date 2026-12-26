import { trUi, ui, uiLanguage } from "./i18n.ts";
import type { MusicLayout } from "./music-view-settings";
import type { CaseStructure } from "./case-settings";
import {
  frameRateLimits,
  matchingPreset,
  presetLabels,
  resolutions,
  type renderDimensions,
  type QualityPreset,
  type RenderQuality,
} from "./render-quality.ts";

function select(
  quality: RenderQuality,
  key: keyof RenderQuality,
  label: string,
  hint: string,
  choices: (readonly [string | number, string])[],
) {
  return `<label class="quality-control"><span>${label}<small>${hint}</small></span><select data-quality="${key}" aria-label="${label}">${choices.map(([value, text]) => `<option value="${value}" ${quality[key] === value ? "selected" : ""}>${text}</option>`).join("")}</select></label>`;
}
function range(
  quality: RenderQuality,
  key: "depthOfField",
  label: string,
  hint: string,
  min: number,
  max: number,
) {
  return `<label class="quality-control quality-range"><span>${label}<small>${hint}</small></span><div><input type="range" data-quality="${key}" aria-label="${label}" min="${min}" max="${max}" step="5" value="${quality[key]}"/><output data-quality-output="${key}">${quality[key]}%</output></div></label>`;
}
export function waveQualityMarkup(
  quality: RenderQuality,
  design?: "rhine" | "archive" | "lonetrail",
  layout?: MusicLayout,
) {
  if (design === "lonetrail") return "";
  const archiveWave = design === "archive";
  const shelfArray = layout === "shelf";
  const english = uiLanguage() === "en";
  const waveLabel = shelfArray
    ? trUi("水波强度")
    : trUi(archiveWave ? "水波强度" : "波动效果");
  const waveHint = shelfArray
    ? english
      ? "Controls how many albums rise around the selection; hover has its own gentle lift."
      : "调整选中项带起的前后专辑数量；悬停轻抬独立生效。"
    : trUi(archiveWave ? "阵列仅当前排起伏，矩阵保留连续波动。" : "调整唱片的传播和待机起伏");
  const waveChoices: (readonly [string, string])[] = shelfArray
    ? [
        ["off", english ? "Selected only" : "仅抬起"],
        ["basic", trUi("轻柔")],
        ["reduced", trUi("适中")],
        ["full", trUi("强烈")],
      ]
    : [
        ["off", trUi("关闭")],
        ["basic", trUi(archiveWave ? "轻柔" : "近邻")],
        ["reduced", trUi(archiveWave ? "适中" : "平衡")],
        ["full", trUi(archiveWave ? "强烈" : "完整")],
      ];
  return select(quality, "wave", waveLabel, waveHint, waveChoices);
}

export function resolutionSummary(size: ReturnType<typeof renderDimensions>) {
  const english = uiLanguage() === "en";
  return `${english ? "Render" : "渲染"} ${size.width} × ${size.height} → ${english ? "Display" : "显示"} ${size.displayWidth} × ${size.displayHeight}`;
}

export function qualityMarkup(
  quality: RenderQuality,
  design?: "rhine" | "archive" | "lonetrail",
  layout?: MusicLayout,
  separateMotion = false,
  structure?: CaseStructure,
) {
  const preset = matchingPreset(quality, separateMotion);
  const english = uiLanguage() === "en";
  const sizes = resolutions.map(id => [id, id.replace("x", " × ")] as const);
  return ui`<section class="quality-settings" aria-label="画质设置">
    <div class="quality-heading"><h3>RENDER QUALITY <span>渲染画质</span></h3><select id="quality-preset" aria-label="画质预设">${(Object.keys(presetLabels) as QualityPreset[]).map((key) => `<option value="${key}" ${preset === key ? "selected" : ""}>${presetLabels[key]}</option>`).join("")}<option value="custom" disabled ${preset === "custom" ? "selected" : ""}>自定义</option></select></div>
    <p class="quality-summary" id="quality-summary" aria-live="polite"></p>
    <div class="quality-grid quality-resolutions">
      ${select(quality, "renderResolution", trUi("渲染分辨率"), trUi("3D 场景的绘制尺寸，可以高于显示分辨率。"),
        [["auto", trUi("跟随显示")], ...sizes])}
      ${select(quality, "displayResolution", trUi("显示分辨率"), trUi("3D 画面的输出尺寸，不改变窗口或界面文字。"),
        [["auto", trUi("跟随窗口")], ...sizes])}
    </div>
    ${design ? `<div class="quality-grid quality-core-grid">
    ${separateMotion ? "" : waveQualityMarkup(quality, design, layout)}
    ${select(
      quality,
      "maxFps",
      english ? "Maximum frame rate" : "最高帧率",
      english ? "Applies to 3D views, including album details." : "限制三维视图和专辑详情的帧率。",
      frameRateLimits.map((fps) => [fps, fps ? `${fps} FPS` : english ? "Unlimited" : "不限"]),
    )}
    ${design === "rhine" ? select(
      quality,
      "terminalLight",
      english ? "Interface lighting" : "界面受光",
      english ? "Light around active controls and panels." : "控制按钮与面板周围的光晕。",
      [
        ["off", trUi("关闭")],
        ["local", trUi("局部")],
        ["full", trUi("完整")],
      ],
    ) : ""}
    </div>` : ""}
    ${separateMotion ? `<p class="quality-note">${english ? "Presets only change the 3D effects below." : "画质预设只更改下方的三维效果。"}</p>` : ""}
    <details class="quality-advanced"><summary>精细设置 <span>${design === "lonetrail" ? (english ? "Case / edges / shadows" : "盒体 / 边缘 / 阴影") : (english ? "Glass / shadows / focus" : "玻璃 / 阴影 / 景深")}</span></summary><div class="quality-grid">
    ${design && structure !== "minimal" ? select(quality, "modelDetail", trUi("盒体细节"),
      english ? "Inlays, engraving and raised lettering." : "控制嵌饰、刻线和浮雕文字。",
      [["low", trUi("简洁")], ["medium", trUi("标准")], ["high", trUi("精细")]]) : ""}
    ${design ? select(quality, "lighting", trUi("盒体光影"),
      english ? "Rim light and reflected light on the selected case." : "调整选中盒体的边缘散射和反射补光。",
      [["basic", trUi("基础")], ["high", trUi("增强")], ["full", trUi("完整")]]) : ""}
    ${design === "lonetrail" ? select(instrumentQuality(quality), "antialias", english ? "Edge smoothing" : "边缘平滑",
      english ? "Smooths the instrument and case silhouettes." : "平滑机械装置与盒体的轮廓。",
      [["off", trUi("关闭")], ["msaa", trUi("开启")]]) : select(quality, "antialias", english ? "Glass and edges" : "玻璃与边缘",
      english ? "Clear keeps cover detail. Smooth also softens jagged fine lines." : "清晰保留玻璃后的封面细节，平滑进一步减少细线锯齿。",
      [["off", english ? "Lightweight" : "轻量"], ["msaa", english ? "Clear" : "清晰"], ["smaa", english ? "Smooth" : "平滑"]])}
    ${select(quality, "shadowStyle", english ? "Shadows" : "空间阴影",
      design === "lonetrail" ? (english ? "Contact grounds the reader. Cast follows the main light." : "接触阴影位于检阅机底部，投影随主光方向延伸。") :
        english ? "Contact darkens seams. Cast follows the main light." : "接触阴影加深缝隙，投影随主光方向延伸。",
      [["off", trUi("关闭")], ["contact", english ? "Contact" : "仅接触阴影"], ["cast", english ? "Cast" : "仅投影"],
        ["full", english ? "Contact + cast" : "接触阴影与投影"]])}
    ${design === "lonetrail" ? "" : range(quality, "depthOfField", trUi("景深强度 · 阵列"), trUi("调整远处景物的虚化程度，设为 0% 可关闭"), 0, 100)}
    </div></details><p class="quality-note">${trUi("分辨率独立保存，不随画质预设改变。窗口比例不同时，画面会在所选尺寸内等比适配。")}</p>
    ${design === "lonetrail" ? `<p class="quality-note">${english ? "Presets are shared. Hardware detection measures MATRIX and ARRAY, not the Lone Trail instruments. Case settings apply to album inspection and the Audio Lab DETAILS preview." : "两主题共用画质预设。性能检测基于 MATRIX 与 ARRAY，不代表孤星设备的帧率。盒体设置用于专辑详情和音频实验室的 DETAILS 预览。"}</p>` : ""}
  </section>`;
}

// The instrument aperture has MSAA but no extra SMAA pass. Project the
// shared value without replacing the user's more specific Access preference.
function instrumentQuality(quality: RenderQuality): RenderQuality {
  return quality.antialias === "smaa" ? { ...quality, antialias: "msaa" } : quality;
}

export function syncQualityUI(quality: RenderQuality, independentMotion = false) {
  const preset = document.querySelector<HTMLSelectElement>("#quality-preset");
  if (!preset) return;
  preset.value = matchingPreset(quality, independentMotion);
  const visible = document.documentElement.dataset.theme === "lonetrail" ? instrumentQuality(quality) : quality;
  document
    .querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-quality]")
    .forEach((control) => {
      const key = control.dataset.quality as keyof RenderQuality;
      control.value = String(visible[key]);
    });
  document
    .querySelectorAll<HTMLOutputElement>("[data-quality-output]")
    .forEach((output) => {
      output.value = `${quality[output.dataset.qualityOutput as keyof RenderQuality]}%`;
    });
}
