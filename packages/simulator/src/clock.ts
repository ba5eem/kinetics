/**
 * P03-M04 — a simulated clock for the Simulation Lab.
 *
 * Simulated time runs at `rate` × wall time and can be paused. Phantom devices
 * read `now()` and wait with `sleep()`, so pausing or changing the speed takes
 * effect immediately, also for devices already waiting.
 *
 * The clock only decides WHEN a device does something, never WHAT it does: the
 * device model is a pure function of its seed and simulated time, so the same
 * run gives the same telemetry at any speed, with or without pauses.
 */
export interface Timers {
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

const realTimers: Timers = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

/** Speeds the lab offers. Below 0.5× the server would call devices stale between transmissions. */
export const SIM_RATES = [0.5, 1, 2, 4, 10] as const;
export const MIN_SIM_RATE = 0.5;
export const MAX_SIM_RATE = 10;

interface Waiter {
  target: number;
  resolve: () => void;
  handle: unknown;
  signal?: AbortSignal;
  onAbort?: () => void;
}

export class SimClock {
  private wallAnchor: number;
  private simAnchor: number;
  private _rate: number;
  private _paused = false;
  private readonly waiters = new Set<Waiter>();
  private readonly t: Timers;

  constructor(opts: { startMs: number; rate?: number; paused?: boolean; timers?: Timers }) {
    this.t = opts.timers ?? realTimers;
    this._rate = checkRate(opts.rate ?? 1);
    this.wallAnchor = this.t.now();
    this.simAnchor = opts.startMs;
    this._paused = opts.paused ?? false;
  }

  get rate() {
    return this._rate;
  }
  get paused() {
    return this._paused;
  }

  /** Simulated time, ms since epoch. */
  now = (): number => (this._paused ? this.simAnchor : this.simAnchor + (this.t.now() - this.wallAnchor) * this._rate);

  /** Waits `ms` of SIMULATED time. Resolves early (without error) when the signal aborts. */
  sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
    new Promise<void>((resolve) => {
      if (signal?.aborted) return resolve();
      const w: Waiter = { target: this.now() + Math.max(0, ms), resolve, handle: null, signal };
      if (signal) {
        w.onAbort = () => this.finish(w);
        signal.addEventListener("abort", w.onAbort, { once: true });
      }
      this.waiters.add(w);
      this.schedule(w);
    });

  setRate(rate: number) {
    this.reanchor();
    this._rate = checkRate(rate);
    this.rescheduleAll();
  }

  pause() {
    if (this._paused) return;
    this.reanchor();
    this._paused = true;
    this.rescheduleAll();
  }

  resume() {
    if (!this._paused) return;
    this.wallAnchor = this.t.now();
    this._paused = false;
    this.rescheduleAll();
  }

  /** Releases every waiter (e.g. when a run is stopped). */
  releaseAll() {
    for (const w of [...this.waiters]) this.finish(w);
  }

  private reanchor() {
    this.simAnchor = this.now();
    this.wallAnchor = this.t.now();
  }

  private schedule(w: Waiter) {
    if (w.handle !== null) this.t.clearTimeout(w.handle);
    w.handle = null;
    if (this._paused) return;
    const left = w.target - this.now();
    if (left <= 0) {
      // Resolve asynchronously, as a timer would.
      w.handle = this.t.setTimeout(() => this.finish(w), 0);
      return;
    }
    w.handle = this.t.setTimeout(() => {
      w.handle = null;
      // Timers can fire a little early; check against simulated time.
      if (this.now() >= w.target - 0.5) this.finish(w);
      else this.schedule(w);
    }, left / this._rate);
  }

  private rescheduleAll() {
    for (const w of this.waiters) this.schedule(w);
  }

  private finish(w: Waiter) {
    if (!this.waiters.delete(w)) return;
    if (w.handle !== null) this.t.clearTimeout(w.handle);
    if (w.signal && w.onAbort) w.signal.removeEventListener("abort", w.onAbort);
    w.resolve();
  }
}

function checkRate(rate: number): number {
  if (!(Number.isFinite(rate) && rate >= MIN_SIM_RATE && rate <= MAX_SIM_RATE)) {
    throw new Error(`simulation speed must be between ${MIN_SIM_RATE}× and ${MAX_SIM_RATE}×`);
  }
  return rate;
}
