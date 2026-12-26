/** These are projections of the real catalog, not additional queue/shelf IDs. */
export const trailViews = ["index", "vault", "observatory", "fusion"] as const;
export type TrailView = typeof trailViews[number];

export function isTrailView(value: unknown): value is TrailView {
  return trailViews.some(view => view === value);
}

export function trailView(value: unknown): TrailView {
  return isTrailView(value) ? value : "fusion";
}

/** A numbered register stays still until its page boundary. The moving film
 * gate instead needs neighbors on both sides, without duplicating a short rack. */
export function registerWindow(length: number, cursor: number, rows: number) {
  const size = Math.max(1, Math.trunc(rows));
  const start = Math.floor(cursor / size) * size;
  return { start, end: Math.min(length, start + size) };
}

export function instrumentWindow(keys: readonly string[], cursor: number, loop: boolean) {
  const slots: { key: string; ordinal: number; offset: number }[] = [];
  if (cursor < 0 || cursor >= keys.length) return slots;
  const left = Math.min(5, loop ? Math.floor((keys.length - 1) / 2) : cursor);
  const right = Math.min(5, keys.length - 1 - (loop ? left : cursor));
  for (let offset = -left; offset <= right; offset++) {
    const index = (keys.length + cursor + offset) % keys.length;
    slots.push({ key: keys[index], ordinal: index + 1, offset });
  }
  return slots;
}

export function selectionTravel(previous: number, current: number, count: number, loop: boolean): number {
  let delta = current - previous;
  if (loop && Math.abs(delta) > count / 2) delta -= Math.sign(delta) * count;
  return delta;
}
