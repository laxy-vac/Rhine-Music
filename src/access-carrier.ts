/** Selection and focus belong to the existing controller. Only move the glass.
 * Local offsets survive scrolling, scaled windows and multi-line filters. */
export function bindAccessCarriers(root: HTMLElement) {
  const rails = root.querySelectorAll<HTMLElement>(
    ".music-topnav, .music-browse-tools__options, .audio-lab-tabs, .audio-info-view-controls, .catalog-browser__tabs, .genre-filters",
  );
  const measure = (rail: HTMLElement) => {
    const button = rail.querySelector<HTMLButtonElement>(
      ':scope > button:not([hidden]):is([aria-pressed="true"], [aria-selected="true"])',
    );
    if (!button?.offsetWidth) return { rail };
    const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = button;
    return { rail, box: [offsetLeft, offsetTop, offsetWidth, offsetHeight] };
  };
  const refresh = (entries: readonly { target: Node }[]) => {
    const changed = new Set<HTMLElement>();
    for (const { target } of entries) {
      const rail = target instanceof Element && target.closest<HTMLElement>(".optic-rail");
      if (rail) changed.add(rail);
    }
    // Read the full group before writing; a sort change can reflow several rails.
    for (const { rail, box } of Array.from(changed, measure)) {
      rail.toggleAttribute("data-carrier", !!box);
      if (!box) continue;
      const [x, y, width, height] = box;
      rail.style.setProperty("--carrier-x", `${x}px`);
      rail.style.setProperty("--carrier-y", `${y}px`);
      rail.style.setProperty("--carrier-w", `${width}px`);
      rail.style.setProperty("--carrier-h", `${height}px`);
    }
  };
  const resize = new ResizeObserver(refresh);
  const selection = new MutationObserver(records => refresh(records.filter(record =>
    record.target instanceof Element && record.target.getAttribute(record.attributeName!) !== record.oldValue,
  )));
  for (const rail of rails) {
    rail.classList.add("optic-rail");
    resize.observe(rail);
    // Never observe the stage, playback ticks or the result rows.
    for (const button of rail.querySelectorAll(":scope > button")) {
      resize.observe(button);
      selection.observe(button, { attributeOldValue: true, attributeFilter: ["aria-pressed", "aria-selected", "hidden"] });
    }
  }
  return () => { resize.disconnect(); selection.disconnect(); };
}
