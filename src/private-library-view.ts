import { uiLanguage } from "./i18n";
import { escapeHtml as esc } from "./html";
import { normalizeNetworkRoot, rootSourceKind, sourceKindOf, type MusicSourceKind } from "./music-source.mjs";
import type { LibraryRoot, MusicAlbum, MusicTrack } from "./music-types";

const label = (zh: string, en: string) => uiLanguage() === "en" ? en : zh;

export function scanResult(roots: readonly LibraryRoot[]) {
  const failed = roots.filter(root => root.status === "offline").length;
  return failed ? label(`有 ${failed} 个目录未能读取，已保留这些目录的原索引。`,
    `${failed} ${failed === 1 ? "folder could" : "folders could"} not be read. Existing entries were kept.`)
    : label("扫描完成，目录和专辑已更新。", "Library scan complete. Albums and folders are up to date.");
}

export function sourceLabel(kind: MusicSourceKind) {
  switch (kind) {
    case "smb": return "SMB";
    case "webdav": return "WebDAV";
    case "ftp": return "FTP";
    case "online": return "ONLINE";
    default: return label("本地目录", "Local folder");
  }
}

/** The address is just a draft. Only the existing Apply & scan action may
 * contact the share; authentication stays with the Windows redirector. */
export function networkFolderForm() {
  return `<details class="network-folder" id="network-folder">
    <summary>${label("添加网络目录", "Add network folder")} <small>SMB / WebDAV</small></summary>
    <form id="network-folder-form">
      <label for="network-folder-path">${label("共享地址", "Share address")}</label>
      <input id="network-folder-path" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="32767" aria-describedby="network-folder-help network-folder-error" placeholder="smb://nas/Music  ·  https://nas.example.com/Music">
      <button type="submit">${label("加入列表", "Add to list")}</button>
      <p id="network-folder-help">${label("使用 Windows 已授权的 SMB 共享或 HTTPS WebDAV 目录，也可粘贴 UNC 路径。仅在应用并扫描后读取，网络条目只读。", "Use an SMB share or HTTPS WebDAV folder already accessible to Windows. UNC paths work too. Apply and scan to index it read-only.")}</p>
      <p id="network-folder-error" role="alert" hidden></p>
    </form>
  </details>`;
}

export function setupNetworkFolder(container: HTMLElement, add: (path: string) => void) {
  const form = container.querySelector<HTMLFormElement>("#network-folder-form")!;
  const input = form.querySelector<HTMLInputElement>("input")!;
  const error = form.querySelector<HTMLElement>("[role=alert]")!;
  const reset = () => { error.hidden = true; input.removeAttribute("aria-invalid"); };
  input.addEventListener("input", reset);
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (input.disabled) return;
    const raw = input.value.trim(), kind = rootSourceKind(raw);
    try {
      if (kind === "local") throw new TypeError("请输入 SMB 共享或 HTTPS WebDAV 地址。");
      add(normalizeNetworkRoot(kind, raw));
      input.value = "";
      reset();
      const details = form.closest("details")!;
      details.open = false;
      details.querySelector("summary")?.focus({ preventScroll: true });
    } catch (cause) {
      input.setAttribute("aria-invalid", "true");
      error.hidden = false;
      error.textContent = label((cause as Error).message, "Enter a valid SMB or HTTPS WebDAV share without credentials, parent paths or query parameters.");
      input.focus();
    }
  });
}

export function readOnlyTrackRow(row: string, track: MusicTrack, index: number) {
  const id = `indexed-track-${index}`;
  const fields = [track.codec || track.format, track.bitsPerSample && `${track.bitsPerSample} bit`,
    track.sampleRate && `${track.sampleRate / 1000} kHz`, track.bitrate && `${Math.round(track.bitrate / 1000)} kbps`,
    track.numberOfChannels && `${track.numberOfChannels} ch`].filter(Boolean);
  return `<div class="indexed-track">${row}<button type="button" class="indexed-track-info" data-action="track-details" aria-controls="${id}" aria-expanded="false" aria-label="${label("只读曲目信息", "Read-only track details")} · ${esc(track.title)}">
    <svg viewBox="0 0 20 20" stroke="currentColor" fill="none" stroke-width="1.4" aria-hidden="true"><circle cx="10" cy="10" r="7.5"/><path d="M10 9v5m0-9v2"/></svg></button>
    <div id="${id}" hidden><span>${esc(track.title)} · ${esc(track.artist)}</span><span>${esc(fields.join(" · "))}</span><code>${esc(track.relativePath || "—")}</code></div></div>`;
}

export function sourceNote(album: MusicAlbum) {
  const kind = sourceKindOf(album);
  const network = kind !== "local" && kind !== "online";
  const note = network ? label("只读", "Read only") : kind === "local" && album.editable === false
    ? label("只读 · 请重新扫描以确认来源", "Read only · Rescan to verify the source") : "";
  return `<div class="source-note" data-album-source="${kind}"><span>${sourceLabel(kind)}${note ? ` · ${note}` : ""}</span><code>${esc(album.folder)}</code></div>`;
}
