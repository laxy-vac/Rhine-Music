/** The printed sky and the moving plates use the same focal plane. X is a
 * signed fraction of the aperture width; Y increases down from the zenith. */
export function meridian(aspect: number, compact = false) {
  // Reserve a whole 35 mm-style negative in the centre. Divide the remaining
  // span, not the entire screen, between four increasingly distant exposures.
  const centre = Math.min(.229, .52 / aspect);
  const wing = .49 - centre / 2;
  const origin = .5 - Math.min(.09, centre * aspect * .19);
  const radius = centre * aspect * .702;
  const drop = Math.min(.238, aspect * .126);
  const arc = (x: number) => origin + drop * (Math.sqrt(1 + x * x * 99) - 1) / 3.62;
  // A short landscape aperture gets two full negatives on either side, not
  // four tiny strips. The next mount starts beyond the edge in either case.
  const stations = compact ? [.35, .77, 1.27] : [.282, .539, .748, .916, 1.185];
  const sizes = compact ? [.367, .316, .20] : [.246, .195, .164, .135, .103];
  const points = [0, ...stations.map(value => centre / 2 + value * wing)];
  const widths = [centre, ...sizes.map(size => Math.min(size * wing, size * (compact ? 1.04 : 1.19) / aspect))];
  const exit = stations.length;
  return {
    aspect, origin, radius, arc, compact, exit,
    // The same fraction interpolates both edges of a plate. Unlike a set of
    // independent scale tweens this preserves the air gap even at half steps.
    station(distance: number) {
      const k = Math.min(Math.abs(distance), exit), i = Math.min(exit - 1, Math.floor(k));
      const f = k - i;
      const x = Math.sign(distance) * (points[i] + f * (points[i + 1] - points[i]));
      const size = widths[i] + f * (widths[i + 1] - widths[i]);
      return { x, y: arc(x), size };
    },
  };
}

/** Position is relative to the latest accepted catalogue address, not a
 * second selection or queued sequence of old animations. A critically damped
 * step can be interrupted and becomes exactly still after docking. */
export class TransitDrive {
  position = 0;
  private velocity = 0;
  private key?: string;

  advance(key: string | undefined, shift: number, dt: number, snap: boolean) {
    const reset = !key || !this.key || (!shift && key !== this.key) || snap;
    this.key = key;
    if (reset) return this.stop();
    if (this.position) {
      const t = Math.min(.05, Math.max(0, dt));
      const spring = 49 + 15 * Math.min(3, Math.abs(this.position));
      const decay = Math.exp(-spring * t), delta = this.velocity + spring * this.position;
      this.position = (this.position + t * delta) * decay;
      this.velocity = (this.velocity - spring * t * delta) * decay;
    }
    // A reversal must never coast toward a discarded target. A large seek is
    // a direct re-index: those intervening covers have no live texture leases.
    if (shift * this.position < 0) this.velocity = 0;
    this.position += shift;
    if (Math.abs(this.position) < .0005 || Math.abs(this.position) > 4 || Math.abs(shift) > 4) this.stop();
    return this.position;
  }

  private stop() { return this.position = this.velocity = 0; }
}
