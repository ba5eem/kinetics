import { describe, expect, it } from "vitest";
import type { SessionEvent } from "@kinetics/telemetry";
import { windowsOf } from "./session";

const ev = (id: string, kind: SessionEvent["kind"], t: string, label: string | null = null): SessionEvent => ({
  id, sessionId: "s", kind, t, label, deviceId: null, source: "coach", createdAt: t,
});

describe("metric windows (P05-M01)", () => {
  it("the whole session, then each drill, ending at its drill_end, the next drill_start, or the session end", () => {
    const w = windowsOf(
      { startedAt: "2026-09-04T18:00:00.000Z", endedAt: "2026-09-04T19:00:00.000Z" },
      [
        ev("d2", "drill_start", "2026-09-04T18:30:00.000Z", "Team"),
        ev("m", "mark", "2026-09-04T18:05:00.000Z"),
        ev("d1", "drill_start", "2026-09-04T18:10:00.000Z", "Routes"),
        ev("e1", "drill_end", "2026-09-04T18:20:00.000Z", "Routes"),
        ev("d3", "drill_start", "2026-09-04T18:40:00.000Z", "Scrimmage"),
      ],
      Date.parse("2026-09-04T20:00:00Z"),
    );
    expect(w.map((x) => [x.id, x.from.slice(11, 16), x.to.slice(11, 16), x.open])).toEqual([
      ["session", "18:00", "19:00", false],
      ["d1", "18:10", "18:20", false],
      ["d2", "18:30", "18:40", false],
      ["d3", "18:40", "19:00", false],
    ]);
  });

  it("a running session and drill end now, and are marked open", () => {
    const now = Date.parse("2026-09-04T18:15:00Z");
    const w = windowsOf({ startedAt: "2026-09-04T18:00:00.000Z", endedAt: null }, [ev("d1", "drill_start", "2026-09-04T18:10:00.000Z", "Routes")], now);
    expect(w[0]).toMatchObject({ to: "2026-09-04T18:15:00.000Z", open: true });
    expect(w[1]).toMatchObject({ to: "2026-09-04T18:15:00.000Z", open: true, label: "Routes" });
  });
});
