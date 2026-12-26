import { ui } from "./i18n";
import { qualityMarkup, waveQualityMarkup } from "./quality-settings";
import type { RenderQuality } from "./render-quality";
import type { MusicLayout } from "./music-view-settings";
import type { CaseStructure } from "./case-settings";
import { windowAspectMarkup } from "./window-aspect";

export function displaySettingsMarkup(
  quality: RenderQuality,
  design: "rhine" | "archive" | "lonetrail",
  layout: MusicLayout,
  windowAspect: unknown,
  structure: CaseStructure,
) {
  return ui`<section id="graphics-display-settings" class="panel-section graphics-display-settings" aria-labelledby="graphics-display-title">
    <h3 id="graphics-display-title">显示与渲染</h3>
    <div class="graphics-window-settings">
      ${windowAspectMarkup(windowAspect)}
      <label class="settings-row"><span>全屏显示<small>保留当前窗口比例，退出后恢复窗口</small></span><button type="button" class="graphics-fullscreen-button" data-action="fullscreen" aria-pressed="false">进入全屏 ↗</button></label>
    </div>
    <div data-gpu-settings></div>
    ${qualityMarkup(quality, design, layout, true, structure)}
    <label class="settings-row"><span>渲染缓存<small>删除已生成的渲染缓存，后续按需重新生成。音乐库和当前设置不受影响。</small></span><button type="button" class="text-button" data-action="clear-render-cache">清空全部渲染缓存</button></label>
  </section>`;
}

export function motionSettingsMarkup(quality: RenderQuality, design: "rhine" | "archive" | "lonetrail", layout: MusicLayout, reduced: boolean) {
  return ui`<section id="motion-settings" class="panel-section graphics-motion-settings" aria-labelledby="graphics-motion-title">
    <h3 id="graphics-motion-title">动态效果</h3>
    <label class="settings-row"><span>减少动态效果<small>简化镜头、文字加载和页签过渡</small></span><input type="checkbox" role="switch" id="reduced-motion" ${reduced ? "checked" : ""}></label>
    ${waveQualityMarkup(quality, design, layout)}
  </section>`;
}
