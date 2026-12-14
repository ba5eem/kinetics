import { CORNERS, cornerPositions, geoToField, type FieldCalibration } from "@kinetics/field";
import type { FieldCalibrationRecord } from "@kinetics/telemetry";
import { cornerKeyBox, metresText, scaleBarMetres } from "@/lib/fields";

/**
 * A calibrated field drawn north-up as it lies on the ground (P07-M03): the rectangle, corners A–D, the
 * direction of its length, and each measured corner (×) joined to where the fit puts that corner (○).
 * The residual table beside it carries the same information as text.
 */
export function FieldPlan({ lengthM, widthM, calibration, label }: { lengthM: number; widthM: number; calibration: FieldCalibrationRecord; label: string }) {
  const cal: FieldCalibration = { originLat: calibration.originLat, originLon: calibration.originLon, bearingDeg: calibration.bearingDeg };
  const north: FieldCalibration = { ...cal, bearingDeg: 0 };
  // East–north metres from corner A: with bearing 0, field x is north and y is east.
  const en = (p: { lat: number; lon: number }) => {
    const f = geoToField(p, north);
    return { e: f.y, n: f.x };
  };
  const pos = cornerPositions({ lengthM, widthM }, cal);
  const corners = CORNERS.map((c) => ({ c, ...en(pos[c]) }));
  const measured = calibration.points.map((p) => ({ ...p, ...en(p), fitted: en(pos[p.corner]) }));
  const all = [...corners, ...measured];
  const pad = Math.max(lengthM, widthM) * 0.18;
  const minE = Math.min(...all.map((p) => p.e)) - pad;
  const maxE = Math.max(...all.map((p) => p.e)) + pad;
  const minN = Math.min(...all.map((p) => p.n)) - pad;
  const maxN = Math.max(...all.map((p) => p.n)) + pad;
  const w = maxE - minE;
  const h = maxN - minN;
  const unit = Math.max(w, h) / 100; // ≈ 1 % of the drawing
  const X = (e: number) => e - minE;
  const Y = (n: number) => maxN - n;
  const mid = (a: { e: number; n: number }, b: { e: number; n: number }) => ({ e: (a.e + b.e) / 2, n: (a.n + b.n) / 2 });
  const ab = mid(corners[0]!, corners[1]!);
  const dc = mid(corners[3]!, corners[2]!);
  const centre = mid(ab, dc);
  const along = { e: Math.sin((cal.bearingDeg * Math.PI) / 180), n: Math.cos((cal.bearingDeg * Math.PI) / 180) };
  const arrowLen = lengthM * 0.3;
  // #144: a scale bar that fits the drawing (1, 2 or 5 × 10ⁿ m, at most a quarter of its width), labelled with its length.
  const bar = scaleBarMetres(w);
  const barText = `${bar >= 1 ? bar : Number(bar.toPrecision(1))} m`;
  return (
    <figure className="flex flex-col gap-1">
      {/* #144: as wide as fits, at most 28rem either way, keeping the drawing's proportions (a long, narrow plan is not taller than 28rem). */}
      <svg viewBox={`0 0 ${w} ${h}`} className="max-w-full h-auto border rounded-xl" style={{ width: `min(100%, 28rem, ${((28 * w) / h).toFixed(3)}rem)`, borderColor: "var(--border)", background: "var(--surface-2, var(--surface))" }} role="img" aria-label={label} data-testid="field-plan">
        <polygon points={corners.map((p) => `${X(p.e)},${Y(p.n)}`).join(" ")} fill="var(--field-grass, #e6efe4)" stroke="var(--text)" strokeWidth={unit * 0.5} />
        {/* Length direction: from A's end toward B's end, through the centre. */}
        <line x1={X(centre.e - (along.e * arrowLen) / 2)} y1={Y(centre.n - (along.n * arrowLen) / 2)} x2={X(centre.e + (along.e * arrowLen) / 2)} y2={Y(centre.n + (along.n * arrowLen) / 2)} stroke="var(--text-2)" strokeWidth={unit * 0.6} markerEnd="url(#plan-arrow)" />
        <defs>
          <marker id="plan-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" fill="var(--text-2)" />
          </marker>
        </defs>
        {corners.map((p) => {
          const out = { e: p.e - centre.e, n: p.n - centre.n };
          const k = (unit * 5) / Math.hypot(out.e, out.n);
          return (
            <text key={p.c} x={X(p.e + out.e * k)} y={Y(p.n + out.n * k)} fontSize={unit * 5} fontWeight={700} textAnchor="middle" dominantBaseline="middle" fill="var(--text)">
              {p.c}
            </text>
          );
        })}
        {measured.map((p) => (
          <g key={p.corner}>
            <line x1={X(p.e)} y1={Y(p.n)} x2={X(p.fitted.e)} y2={Y(p.fitted.n)} stroke="var(--down)" strokeWidth={unit * 0.5} />
            <circle cx={X(p.fitted.e)} cy={Y(p.fitted.n)} r={unit * 1.4} fill="none" stroke="var(--text)" strokeWidth={unit * 0.4} />
            <path d={`M${X(p.e) - unit * 1.4},${Y(p.n) - unit * 1.4} l${unit * 2.8},${unit * 2.8} m0,${-unit * 2.8} l${-unit * 2.8},${unit * 2.8}`} stroke="var(--down)" strokeWidth={unit * 0.5} />
          </g>
        ))}
        {/* North arrow, top left. */}
        <g transform={`translate(${unit * 7},${unit * 4})`}>
          <path d={`M0,${unit * 9} L0,${unit * 1}`} stroke="var(--text)" strokeWidth={unit * 0.6} markerEnd="url(#plan-arrow)" />
          <text x={unit * 2.5} y={unit * 4} fontSize={unit * 4.5} fontWeight={700} fill="var(--text)">N</text>
        </g>
        {/* Scale bar, bottom left. */}
        <g transform={`translate(${unit * 4},${h - unit * 5})`} data-testid="plan-scale" data-metres={bar}>
          <line x1={0} y1={0} x2={bar} y2={0} stroke="var(--text)" strokeWidth={unit * 0.6} />
          <line x1={0} y1={-unit * 1.2} x2={0} y2={unit * 1.2} stroke="var(--text)" strokeWidth={unit * 0.4} />
          <line x1={bar} y1={-unit * 1.2} x2={bar} y2={unit * 1.2} stroke="var(--text)" strokeWidth={unit * 0.4} />
          <text x={bar + unit * 2} y={unit * 1.5} fontSize={unit * 4} fill="var(--text)">{barText}</text>
        </g>
      </svg>
      <figcaption className="text-xs" style={{ color: "var(--text-2)" }}>
        North up. Arrow: the length, from A&apos;s end (corners A, D) to B&apos;s end (B, C).
        {measured.length > 0 && ` × measured corner, ○ where the fit puts it (largest gap ${metresText(Math.max(...measured.map((m) => m.residualM)))}; gaps under a metre are too small to see here).`}
      </figcaption>
    </figure>
  );
}

/** The corner key: the field as the coaching field draws it, with corners A–D, so a coach knows which corner is which. */
export function CornerKey({ lengthM, widthM }: { lengthM: number; widthM: number }) {
  // #144: bounded in both directions (at most 192 × 160 px) and proportional, whatever the field's size.
  const { W, H, pad: p, width, height } = cornerKeyBox(lengthM, widthM);
  const label = (x: number, y: number, t: string) => (
    <text x={x} y={y} fontSize={13} fontWeight={700} textAnchor="middle" dominantBaseline="middle" fill="var(--text)">{t}</text>
  );
  return (
    <svg viewBox={`0 0 ${W + 2 * p} ${H + 2 * p}`} width={width} height={height} className="max-w-full h-auto shrink-0" role="img" aria-label="Corner key: as drawn on the coaching field, A is top left, B top right, C bottom right and D bottom left; the length runs from A to B." data-testid="corner-key">
      <rect x={p} y={p} width={W} height={H} fill="var(--field-grass, #e6efe4)" stroke="var(--text)" />
      {label(p - 9, p - 9, "A")}
      {label(p + W + 9, p - 9, "B")}
      {label(p + W + 9, p + H + 9, "C")}
      {label(p - 9, p + H + 9, "D")}
      <line x1={p + W * 0.3} y1={p + H / 2} x2={p + W * 0.7} y2={p + H / 2} stroke="var(--text-2)" strokeWidth={1.5} markerEnd="url(#key-arrow)" />
      <defs>
        <marker id="key-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
          <path d="M0,0 L10,5 L0,10 z" fill="var(--text-2)" />
        </marker>
      </defs>
    </svg>
  );
}
