import "./music-catalog-browser.css";
import { bindAccessCarriers } from "./access-carrier";
import { uiLanguage } from "./i18n";

export type CatalogFilterDimension = "artists" | "genres" | "decades";

export type CatalogBrowserSnapshot = {
  filters: {
    artists: readonly string[];
    genres: readonly string[];
    decades: readonly string[];
    order: readonly CatalogFilterDimension[];
  };
  choices: Record<CatalogFilterDimension, { key: string; label: string; count: number }[]>;
  shelves: {
    id: string;
    name: string;
    index: number;
    entryCount: number;
    entryKey: string;
    current: boolean;
  }[];
  albumCount: number;
  trackCount: number;
  show: "albums" | "tracks";
  query?: string;
};

export type CatalogBrowserCallbacks = {
  snapshot(): CatalogBrowserSnapshot;
  change(dimension: CatalogFilterDimension, keys: string[]): { removedCount: number } | void;
  clear(): void;
  navigate(entryKey: string): void;
  mountSearch?(host: HTMLElement): void;
  refreshSearch?(): void;
};

export type CatalogBrowserTab = "search" | "shelves" | "filters";

const DIMENSIONS: readonly CatalogFilterDimension[] = ["artists", "genres", "decades"];

function text(zh: string, en: string): string {
  return uiLanguage() === "en" ? en : zh;
}

function makeElement<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  return element;
}

function makeButton(label: string, className: string, ariaLabel?: string): HTMLButtonElement {
  const button = makeElement("button", className);
  button.type = "button";
  button.textContent = label;
  if (ariaLabel) button.setAttribute("aria-label", ariaLabel);
  return button;
}

function filterTotal(snapshot: CatalogBrowserSnapshot): number {
  return DIMENSIONS.reduce((total, dimension) => total + snapshot.filters[dimension].length, 0);
}

function orderedDimensions(snapshot: CatalogBrowserSnapshot): CatalogFilterDimension[] {
  const ordered: CatalogFilterDimension[] = [];
  const visited = new Set<CatalogFilterDimension>();
  for (const dimension of [...snapshot.filters.order, ...DIMENSIONS]) {
    if (visited.has(dimension)) continue;
    visited.add(dimension);
    ordered.push(dimension);
  }
  return ordered;
}

function normalized(value: string): string {
  return value.trim().toLocaleLowerCase();
}

function focusDescriptor(element: Element | null): string | null {
  return element instanceof HTMLElement && element.dataset.catalogFocus
    ? element.dataset.catalogFocus
    : null;
}

export function setupCatalogBrowser(
  host: HTMLElement,
  callbacks: CatalogBrowserCallbacks,
  initialTab: CatalogBrowserTab = "shelves",
): { refresh(): void; destroy(): void } {
  const root = makeElement("section", "catalog-browser");
  const groups = host.ownerDocument.documentElement.dataset.theme === "lonetrail";
  const unit = groups ? "分组" : "货架";
  root.setAttribute("aria-label", text(`搜索、${unit}与筛选`, groups ? "Search, groups and filters" : "Search, shelves and filters"));
  root.lang = uiLanguage();
  host.append(root);

  let activeTab: CatalogBrowserTab = initialTab === "search" && !callbacks.mountSearch ? "shelves" : initialTab;
  let shelfQuery = "";
  let facetQueries: Record<CatalogFilterDimension, string> = { artists: "", genres: "", decades: "" };
  let statusMessage = "";
  let destroyed = false;
  const instanceId = `catalog-browser-${Math.random().toString(36).slice(2, 10)}`;
  const tabScroll = new Map<CatalogBrowserTab, number>();
  const searchPanel = callbacks.mountSearch ? makeElement("section", "catalog-browser__search-panel") : undefined;
  if (searchPanel) {
    searchPanel.id = `${instanceId}-panel-search`;
    searchPanel.setAttribute("role", "tabpanel");
    searchPanel.setAttribute("aria-labelledby", `${instanceId}-tab-search`);
    root.append(searchPanel);
    callbacks.mountSearch!(searchPanel);
    searchPanel.querySelector<HTMLInputElement>("input")?.setAttribute("data-catalog-focus", "search-input");
  }

  function activateTab(next: CatalogBrowserTab): void {
    tabScroll.set(activeTab, host.scrollTop);
    activeTab = next;
    render();
    host.scrollTop = tabScroll.get(next) ?? 0;
  }

  function captureViewState(): {
    focused: string | null;
    selectionStart: number | null;
    selectionEnd: number | null;
    scroll: Map<string, { top: number; left: number }>;
  } {
    const active = document.activeElement;
    const focused = root.contains(active) ? focusDescriptor(active) : null;
    const textInput = active instanceof HTMLInputElement ? active : null;
    const scroll = new Map<string, { top: number; left: number }>();
    scroll.set("$root", { top: root.scrollTop, left: root.scrollLeft });
    for (const element of Array.from(root.querySelectorAll<HTMLElement>("[data-catalog-scroll]"))) {
      const key = element.dataset.catalogScroll;
      if (key) scroll.set(key, { top: element.scrollTop, left: element.scrollLeft });
    }
    return {
      focused,
      selectionStart: textInput?.selectionStart ?? null,
      selectionEnd: textInput?.selectionEnd ?? null,
      scroll,
    };
  }

  function restoreViewState(state: ReturnType<typeof captureViewState>): void {
    const rootScroll = state.scroll.get("$root");
    if (rootScroll) {
      root.scrollTop = rootScroll.top;
      root.scrollLeft = rootScroll.left;
    }
    for (const element of Array.from(root.querySelectorAll<HTMLElement>("[data-catalog-scroll]"))) {
      const saved = state.scroll.get(element.dataset.catalogScroll ?? "");
      if (saved) {
        element.scrollTop = saved.top;
        element.scrollLeft = saved.left;
      }
    }
    if (!state.focused) return;
    const target = Array.from(root.querySelectorAll<HTMLElement>("[data-catalog-focus]"))
      .find((element) => element.dataset.catalogFocus === state.focused);
    if (!target || target.hidden) {
      root.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus({ preventScroll: true });
      return;
    }
    target.focus({ preventScroll: true });
    if (
      target instanceof HTMLInputElement &&
      state.selectionStart !== null &&
      state.selectionEnd !== null
    ) {
      try {
        target.setSelectionRange(state.selectionStart, state.selectionEnd);
      } catch {
        // Search inputs may not expose a selection range in every embedded browser.
      }
    }
  }

  function applyChange(dimension: CatalogFilterDimension, keys: string[]): void {
    const result = callbacks.change(dimension, keys);
    statusMessage = result && result.removedCount > 0
      ? text(
          "已移除不再匹配的选择。",
          "Removed selections that no longer match.",
        )
      : "";
    render();
  }

  function resetAll(): void {
    callbacks.clear();
    statusMessage = text("已恢复全部展示", "All items are shown again");
    render();
  }

  function buildSummary(snapshot: CatalogBrowserSnapshot): HTMLElement {
    const summary = makeElement("header", "catalog-browser__summary");
    const metrics = makeElement("div", "catalog-browser__metrics");
    metrics.setAttribute("aria-label", text("曲库摘要", "Catalog summary"));
    const albumMetric = makeElement("span", "catalog-browser__metric");
    albumMetric.append(
      document.createTextNode(text("专辑", "Albums")),
      makeElement("strong"),
    );
    albumMetric.querySelector("strong")!.textContent = String(snapshot.albumCount);
    const trackMetric = makeElement("span", "catalog-browser__metric");
    trackMetric.append(
      document.createTextNode(text("曲目", "Tracks")),
      makeElement("strong"),
    );
    trackMetric.querySelector("strong")!.textContent = String(snapshot.trackCount);
    const activeTotal = filterTotal(snapshot);
    metrics.append(albumMetric, trackMetric);

    const reset = makeButton(
      text("恢复全部展示", "Show all"),
      "catalog-browser__reset",
      text("清除全部筛选并恢复全部展示", "Clear all filters and show all items"),
    );
    reset.dataset.catalogFocus = "reset-all";
    reset.disabled = activeTotal === 0 && !snapshot.query;
    reset.addEventListener("click", (event) => {
      event.stopPropagation();
      if (!reset.disabled) resetAll();
    });
    summary.append(metrics, reset);
    if (snapshot.query) {
      const query = makeElement("p", "catalog-browser__query");
      query.textContent = text(`当前关键词：${snapshot.query}`, `Current keyword: ${snapshot.query}`);
      summary.append(query);
    }

    const selected = makeElement("div", "catalog-browser__selected");
    selected.setAttribute("aria-label", text("已选内容", "Your selections"));
    for (const dimension of orderedDimensions(snapshot)) {
      for (const key of snapshot.filters[dimension]) {
        const choice = snapshot.choices[dimension].find((item) => item.key === key);
        let fallback = key.replace(/^(?:artist|genre):value:/, "").replace(/^decade:/, "");
        try { fallback = decodeURIComponent(fallback); } catch { /* Keep a readable stored value. */ }
        const label = choice?.label ?? fallback;
        const chip = makeButton(
          `${label} ×`,
          "catalog-browser__chip",
          text(`移除筛选：${label}`, `Remove filter: ${label}`),
        );
        chip.dataset.catalogFocus = `chip:${dimension}:${key}`;
        chip.addEventListener("click", (event) => {
          event.stopPropagation();
          const keys = callbacks.snapshot().filters[dimension].filter((selectedKey) => selectedKey !== key);
          applyChange(dimension, keys);
        });
        selected.append(chip);
      }
    }
    if (activeTotal > 0) summary.append(selected);

    const status = makeElement("p", "catalog-browser__status");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    status.textContent = statusMessage;
    if (!statusMessage) status.hidden = true;
    summary.append(status);
    return summary;
  }

  function buildTabList(): HTMLElement {
    const tabList = makeElement("div", "catalog-browser__tabs");
    tabList.setAttribute("role", "tablist");
    tabList.setAttribute("aria-label", text(`${unit}浏览方式`, "Catalog view"));
    const tabs: { id: CatalogBrowserTab; label: string }[] = [
      ...(searchPanel ? [{ id: "search" as const, label: text("专辑与歌曲", "Albums and tracks") }] : []),
      { id: "shelves", label: text(`${unit}定位`, groups ? "Find a group" : "Find a shelf") },
      { id: "filters", label: text("筛选展示", "Filter the view") },
    ];
    for (const tab of tabs) {
      const button = makeButton(tab.label, "catalog-browser__tab");
      button.id = `${instanceId}-tab-${tab.id}`;
      button.setAttribute("role", "tab");
      button.dataset.catalogTab = tab.id;
      button.setAttribute("aria-controls", `${instanceId}-panel-${tab.id}`);
      button.dataset.catalogFocus = `tab:${tab.id}`;
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        activateTab(tab.id);
      });
      button.addEventListener("keydown", (event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight" && event.key !== "Home" && event.key !== "End") return;
        event.preventDefault();
        event.stopPropagation();
        const index = tabs.findIndex(item => item.id === tab.id);
        const next = tabs[event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
          : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length].id;
        activateTab(next);
        root.querySelector<HTMLElement>(`#${instanceId}-tab-${next}`)?.focus({ preventScroll: true });
      });
      tabList.append(button);
    }
    return tabList;
  }

  function addSearchControl(
    parent: HTMLElement,
    label: string,
    value: string,
    focusKey: string,
    onInput: (value: string) => void,
  ): HTMLInputElement {
    const search = makeElement("input", "catalog-browser__search");
    search.type = "search";
    search.id = `${instanceId}-${focusKey.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
    search.value = value;
    search.placeholder = label;
    search.setAttribute("aria-label", label);
    search.dataset.catalogFocus = focusKey;
    search.addEventListener("input", (event) => {
      event.stopPropagation();
      onInput(search.value);
    });
    const wrapper = makeElement("div", "catalog-browser__search-wrap");
    const caption = makeElement("label", "catalog-browser__search-caption");
    caption.htmlFor = search.id;
    caption.textContent = label;
    const clear = makeButton(text("清空", "Clear"), "catalog-browser__clear-search", text(`清空${label}`, `Clear ${label.toLowerCase()}`));
    clear.dataset.catalogFocus = `${focusKey}:clear`;
    clear.disabled = value.length === 0;
    clear.addEventListener("click", (event) => {
      event.stopPropagation();
      if (search.value) onInput("");
    });
    wrapper.append(caption, search, clear);
    parent.append(wrapper);
    return search;
  }

  function buildShelvesPanel(snapshot: CatalogBrowserSnapshot): HTMLElement {
    const panel = makeElement("div", "catalog-browser__panel");
    panel.id = `${instanceId}-panel-shelves`;
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-labelledby", `${instanceId}-tab-shelves`);
    const panelScroll = makeElement("div", "catalog-browser__panel-scroll");
    panelScroll.dataset.catalogScroll = "panel:shelves";
    const toolbar = makeElement("div", "catalog-browser__toolbar");
    addSearchControl(
      toolbar,
      text(`搜索${unit}名称`, groups ? "Search group names" : "Search shelf names"),
      shelfQuery,
      "shelf-search",
      (value) => {
        shelfQuery = value;
        render();
      },
    );
    panelScroll.append(toolbar);

    const needle = normalized(shelfQuery);
    const shelves = snapshot.shelves.filter((shelf) => !needle || normalized(shelf.name).includes(needle));
    if (shelves.length === 0) {
      const empty = makeElement("div", "catalog-browser__empty");
      const message = makeElement("p");
      message.textContent = snapshot.shelves.length === 0
        ? text(`当前没有可定位的${unit}。`, groups ? "There are no groups to browse right now." : "There are no shelves to browse right now.")
        : text(`没有匹配的${unit}名称。`, groups ? "No group names match this search." : "No shelf names match this search.");
      empty.append(message);
      if (shelfQuery) {
        const clearSearch = makeButton(text("清除搜索", "Clear search"), "catalog-browser__empty-action");
        clearSearch.dataset.catalogFocus = "shelf-empty-clear";
        clearSearch.addEventListener("click", (event) => {
          event.stopPropagation();
          shelfQuery = "";
          render();
          root.querySelector<HTMLInputElement>(".catalog-browser__search")?.focus({ preventScroll: true });
        });
        empty.append(clearSearch);
      }
      const restore = makeButton(text("恢复全部展示", "Show all items"), "catalog-browser__empty-action");
      restore.dataset.catalogFocus = "shelf-empty-reset";
      restore.disabled = filterTotal(snapshot) === 0 && !snapshot.query;
      restore.addEventListener("click", (event) => {
        event.stopPropagation();
        if (!restore.disabled) resetAll();
      });
      empty.append(restore);
      panelScroll.append(empty);
      panel.append(panelScroll);
      return panel;
    }

    const list = makeElement("div", "catalog-browser__shelf-list");
    list.setAttribute("role", "list");
    list.setAttribute("aria-label", groups ? text("曲库分组", "Library groups") : text("物理货架", "Physical shelves"));
    list.dataset.catalogScroll = "list:shelves";
    for (const shelf of shelves) {
      const listItem = makeElement("div", "catalog-browser__shelf-row");
      listItem.setAttribute("role", "listitem");
      const item = makeElement("button", "catalog-browser__shelf");
      item.type = "button";
      item.dataset.catalogFocus = `shelf:${shelf.entryKey}`;
      item.setAttribute("aria-current", shelf.current ? "location" : "false");
      item.setAttribute("aria-label", text(
        `第${shelf.index + 1}号${unit}，${shelf.name}，${shelf.entryCount}个条目${shelf.current ? "，当前" + unit : ""}`,
        `${groups ? "Group" : "Shelf"} ${shelf.index + 1}, ${shelf.name}, ${shelf.entryCount} entries${shelf.current ? ", current" : ""}`,
      ));
      const index = makeElement("span", "catalog-browser__shelf-index");
      index.textContent = `#${String(shelf.index + 1).padStart(3, "0")}`;
      const copy = makeElement("span", "catalog-browser__shelf-copy");
      const name = makeElement("strong", "catalog-browser__shelf-name");
      name.textContent = shelf.name;
      const meta = makeElement("span", "catalog-browser__shelf-meta");
      meta.textContent = text(`${shelf.entryCount} 个条目`, `${shelf.entryCount} entries`);
      copy.append(name, meta);
      const state = makeElement("span", "catalog-browser__shelf-state");
      state.textContent = shelf.current ? text("当前" + unit, "Current") : text("定位", groups ? "Go to group" : "Go to shelf");
      item.append(index, copy, state);
      item.addEventListener("click", (event) => {
        event.stopPropagation();
        callbacks.navigate(shelf.entryKey);
      });
      listItem.append(item);
      list.append(listItem);
    }
    panelScroll.append(list);
    panel.append(panelScroll);
    return panel;
  }

  function buildFacetCard(
    snapshot: CatalogBrowserSnapshot,
    dimension: CatalogFilterDimension,
  ): HTMLElement {
    const card = makeElement("section", "catalog-browser__facet");
    const selectedKeys = snapshot.filters[dimension];
    const heading = makeElement("header", "catalog-browser__facet-heading");
    const title = makeElement("h3");
    title.textContent = dimension === "artists"
      ? text("歌手", "Artists")
      : dimension === "genres" ? text("流派", "Genres") : text("年代", "Decades");
    heading.append(title);
    const selectedCount = makeElement("span", "catalog-browser__facet-count");
    selectedCount.textContent = text(`${selectedKeys.length} 项已选`, `${selectedKeys.length} selected`);
    heading.append(selectedCount);
    if (selectedKeys.length) {
      const clear = makeButton(text("清空", "Clear"), "catalog-browser__clear-facet", text(`清除${title.textContent}筛选`, `Clear ${title.textContent?.toLowerCase()} filters`));
      clear.dataset.catalogFocus = `facet-clear:${dimension}`;
      clear.addEventListener("click", event => { event.stopPropagation(); applyChange(dimension, []); });
      heading.append(clear);
    }
    card.append(heading);

    const toolbar = makeElement("div", "catalog-browser__facet-toolbar");
    addSearchControl(
      toolbar,
      dimension === "artists"
        ? text("搜索歌手", "Search artists")
        : dimension === "genres" ? text("搜索流派", "Search genres") : text("搜索年代", "Search decades"),
      facetQueries[dimension],
      `facet-search:${dimension}`,
      (value) => {
        facetQueries[dimension] = value;
        render();
      },
    );
    card.append(toolbar);

    const query = normalized(facetQueries[dimension]);
    const choices = snapshot.choices[dimension];
    const matches = choices.filter((choice) => !query || normalized(`${choice.label} ${choice.key}`).includes(query));
    const options = makeElement("div", "catalog-browser__options");
    options.setAttribute("role", "group");
    options.setAttribute("aria-label", title.textContent ?? "");
    options.dataset.catalogScroll = `options:${dimension}`;

    if (!choices.length) {
      const empty = makeElement("p", "catalog-browser__facet-empty");
      empty.textContent = text("当前条件下没有可选项。", "No options match the current conditions.");
      options.append(empty);
    } else if (!matches.length) {
      const empty = makeElement("p", "catalog-browser__facet-empty");
      empty.textContent = text("没有匹配项。", "No matching options.");
      options.append(empty);
    } else {
      for (const choice of matches) {
        const row = makeElement("label", "catalog-browser__choice");
        const checkbox = makeElement("input");
        checkbox.type = "checkbox";
        checkbox.checked = selectedKeys.includes(choice.key);
        checkbox.setAttribute("aria-label", text(
          `${choice.label}，${choice.count} 个匹配条目`,
          `${choice.label}, ${choice.count} matching items`,
        ));
        checkbox.dataset.catalogFocus = `choice:${dimension}:${choice.key}`;
        checkbox.addEventListener("change", (event) => {
          event.stopPropagation();
          const current = callbacks.snapshot().filters[dimension];
          const next = checkbox.checked
            ? current.includes(choice.key) ? [...current] : [...current, choice.key]
            : current.filter((key) => key !== choice.key);
          applyChange(dimension, next);
        });
        const label = makeElement("span", "catalog-browser__choice-label");
        label.textContent = choice.label;
        const count = makeElement("small", "catalog-browser__choice-count");
        count.textContent = String(choice.count);
        row.append(checkbox, label, count);
        options.append(row);
      }
    }
    card.append(options);

    return card;
  }

  function buildFiltersPanel(snapshot: CatalogBrowserSnapshot): HTMLElement {
    const panel = makeElement("div", "catalog-browser__panel");
    panel.id = `${instanceId}-panel-filters`;
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-labelledby", `${instanceId}-tab-filters`);
    const note = makeElement("p", "catalog-browser__filter-note");
    note.textContent = text(
      "可多选，其它选项会随选择更新。",
      "Select multiple items; available options update with your selections.",
    );
    panel.append(note);
    const grid = makeElement("div", "catalog-browser__facet-grid");
    for (const dimension of DIMENSIONS) grid.append(buildFacetCard(snapshot, dimension));
    panel.append(grid);
    return panel;
  }

  // Keep the buttons and the search field mounted when the result panes change.
  const tabs = buildTabList();
  root.prepend(tabs);
  let transient: HTMLElement[] = [];
  function render(): void {
    if (destroyed) return;
    const viewState = captureViewState();
    const snapshot = callbacks.snapshot();
    const summary = buildSummary(snapshot);
    for (const tab of tabs.querySelectorAll<HTMLButtonElement>("button")) {
      const selected = tab.dataset.catalogTab === activeTab;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
    }
    const shelvesPanel = activeTab === "shelves" ? buildShelvesPanel(snapshot) : makeElement("div", "catalog-browser__panel");
    shelvesPanel.id = `${instanceId}-panel-shelves`;
    shelvesPanel.hidden = activeTab !== "shelves";
    const filtersPanel = activeTab === "filters" ? buildFiltersPanel(snapshot) : makeElement("div", "catalog-browser__panel");
    filtersPanel.id = `${instanceId}-panel-filters`;
    filtersPanel.hidden = activeTab !== "filters";
    if (searchPanel) searchPanel.hidden = activeTab !== "search";
    transient.forEach(node => node.remove());
    transient = [summary, shelvesPanel, filtersPanel];
    tabs.before(summary);
    root.append(shelvesPanel, filtersPanel);
    callbacks.refreshSearch?.();
    restoreViewState(viewState);
  }

  root.addEventListener("click", (event) => {
    if (event.target instanceof Node && searchPanel?.contains(event.target)) return;
    if (event.target instanceof Element && event.target.closest("button, input, label")) event.stopPropagation();
  });
  root.addEventListener("keydown", (event) => {
    if (event.target instanceof Node && searchPanel?.contains(event.target)) return;
    if (event.key === "Escape" || event.key === "Tab") return;
    if (event.target instanceof Element && event.target.closest("button, input, label")) event.stopPropagation();
  });

  render();
  const releaseCarriers = bindAccessCarriers(root);

  return {
    refresh(): void {
      render();
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      releaseCarriers();
      root.remove();
    },
  };
}
