import { trUi, uiLanguage } from "./i18n";
import { trailViews } from "./trail-layout";
import { escapeHtml } from "./html";
import { availableMusicSorts, musicGridPageSizes, type MusicViewSettings } from "./music-view-settings";
import {
  musicCountLabel,
  musicInterfaceLabels,
  type MusicBrowseChoice,
  type MusicBrowseField,
} from "./music-interface-labels";

type BrowseField = MusicBrowseField;

function browseButtonsMarkup(
  field: BrowseField,
  current: string,
  choices: readonly MusicBrowseChoice[],
  availableSorts: ReadonlySet<MusicViewSettings["sort"]>,
): string {
  return choices.map((choice) => {
    const selected = current === choice.value;
    const hidden = field === "sort" && !availableSorts.has(choice.value as MusicViewSettings["sort"]);
    const attribute = field === "layout"
      ? `data-music-layout="${escapeHtml(choice.value)}"`
      : `data-music-browse-field="${field}" data-value="${escapeHtml(choice.value)}"`;
    return `<button type="button" ${attribute}${hidden ? " hidden" : ""} aria-pressed="${selected}">${escapeHtml(choice.label)}</button>`;
  }).join("");
}

export function musicBrowseControlsMarkup(view: MusicViewSettings): string {
  const availableSorts = new Set(availableMusicSorts(view.group));
  const { fields, choices } = musicInterfaceLabels.browse;
  const trail = `<label class="trail-selector"><select data-trail-layout aria-label="${uiLanguage() === "en" ? "Lone Trail layout" : "孤星曲库布局"}">
    ${[...trailViews, "grid"].map(value => `<option value="${value}">${value.toUpperCase()}</option>`).join("")}
  </select></label>`;
  const group = (field: BrowseField, index: string) => `
    <div class="music-browse-tools__group" data-field="${field}" role="group" aria-label="${escapeHtml(trUi(fields[field].ariaKey))}">
      <small aria-hidden="true"><i></i><span>${escapeHtml(index)}</span><b>${escapeHtml(fields[field].tag)}</b></small>
      <div class="music-browse-tools__options">${browseButtonsMarkup(field, view[field], choices[field], availableSorts)}</div>
      ${field === "layout" ? trail : ""}
    </div>`;
  const pageSize = fields.perPage;
  const perPage = `
    <div class="music-browse-tools__group music-grid-page-size" data-field="pageSize" role="group" aria-label="${escapeHtml(trUi(pageSize.ariaKey))}">
      <small aria-hidden="true"><i></i><b>${escapeHtml(pageSize.tag)}</b></small>
      <div class="music-browse-tools__options">${musicGridPageSizes.map(size => `<button type="button" data-music-grid-size="${size}" aria-pressed="${view.gridPageSize === size}">${size}</button>`).join("")}</div>
    </div>`;
  return `<section class="music-browse-tools" aria-label="${escapeHtml(trUi("浏览选项"))}">
    <div class="music-browse-tools__row">${group("show", "01")}${perPage}${group("layout", "02")}</div>
    <div class="music-browse-tools__row">${group("group", "03")}${group("sort", "04")}</div>
    <output class="music-grid-total" data-music-grid-total>0 ${musicCountLabel(view.show === "tracks" ? "track" : "album", 0)}</output>
  </section>`;
}

export function syncMusicViewControls(root: HTMLElement, view: MusicViewSettings, total?: number): void {
  const availableSorts = new Set(availableMusicSorts(view.group));
  if (total !== undefined) root.querySelectorAll<HTMLOutputElement>("[data-music-grid-total]").forEach(output => {
    output.textContent = `${total} ${musicCountLabel(view.show === "tracks" ? "track" : "album", total)}`;
  });
  root.querySelectorAll<HTMLButtonElement>("[data-music-grid-size]").forEach(button => {
    button.setAttribute("aria-pressed", String(Number(button.dataset.musicGridSize) === view.gridPageSize));
  });
  root.querySelectorAll<HTMLButtonElement>("[data-music-layout]").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.musicLayout === view.layout));
  });

  root.querySelectorAll<HTMLButtonElement>("[data-music-browse-field][data-value]").forEach((button) => {
    const field = button.dataset.musicBrowseField;
    if (field === "show" || field === "group" || field === "sort") {
      button.setAttribute("aria-pressed", String(view[field] === button.dataset.value));
      if (field === "sort") button.hidden = !availableSorts.has(button.dataset.value as MusicViewSettings["sort"]);
    }
  });
}
