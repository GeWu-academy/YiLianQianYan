/** Windows reports one detent as 120 units; high-resolution wheels split that amount. */
export class PageWheel {
  private remainder = 0;
  private previous = -Infinity;

  reset() {
    this.remainder = 0;
    this.previous = -Infinity;
  }

  consume(units: number, now: number) {
    if (!Number.isFinite(units) || units === 0) return 0;
    if (now - this.previous > 250 || Math.sign(units) !== Math.sign(this.remainder)) this.remainder = 0;
    this.previous = now;
    this.remainder += units;
    const pages = Math.trunc(this.remainder / 120);
    this.remainder -= pages * 120;
    return pages;
  }
}

export function domWheelUnits(delta: number, mode: number) {
  if (mode === 2) return delta * 120;
  if (mode === 1) return delta * 40;
  // Chromium exposes mouse detents as CSS pixels, while a touchpad sends smaller deltas.
  if (Math.abs(delta) >= 48) return Math.sign(delta) * Math.max(1, Math.round(Math.abs(delta) / 100)) * 120;
  return delta * 2.5;
}
