/** Choose a compact measure only when the copy changes, never by forcing a
 * layout read during playback. CSS sets the actual width, line count and fit.
 * The full original stays in the accessible DOM and the native tooltip. */
export function setPlaybackCaption(element: HTMLElement, text: string, trail: boolean, measure?: number) {
  if (element.textContent !== text) element.textContent = text;
  if (!trail) {
    if (element.dataset.trailCopy) {
      delete element.dataset.trailCopy;
      element.removeAttribute("title");
    }
    return;
  }
  if (element.dataset.trailCopy && element.title === text) return;
  element.title = text;
  let units = 0;
  if (measure) {
    for (const letter of text) {
      units += letter.charCodeAt(0) < 256 ? .6 : 1;
      if (units > measure) break;
    }
  }
  element.dataset.trailCopy = measure && units > measure ? "long" : "regular";
}
