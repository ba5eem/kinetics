(() => {
  "use strict";

  // ---------------------------------------------------------------------------
  // 1. Interactive Architecture Inspector
  // ---------------------------------------------------------------------------
  const ARCH = {
    sources: {
      kicker: "Layer 01 · Edge & Sensors",
      title: "iOS Athlete App, BLE Straps, Apple Watch & Phantom Simulator",
      summary:
        "All data sources — real phones and synthetic phantom squads — speak the exact same hardware-independent HTTP telemetry schema.",
      pills: ["Swift 6 / SwiftUI", "Core Location", "Core Bluetooth HRS", "HKWorkoutSession", "TS Simulator"],
      bullets: [
        "Pure Swift domain core (KineticsCore) is Foundation-only so all recording, BLE, journal, and Watch rules run as fast unit tests on Linux.",
        "Append-only local journal (state.json + queue.jsonl) buffers up to 43,200 readings (12 h at 1 Hz) offline with torn-line recovery.",
        "Phantom simulator injects realistic football movement, packet loss, clock skew, and outages through the real production ingestion endpoint."
      ],
      why:
        "Interview talking point: Keeping the domain logic in a pure Swift package decoupled from iOS frameworks means 80+ unit tests run in seconds without Xcode, and the simulator exercises the exact same ingestion path as a real phone."
    },
    proxy: {
      kicker: "Layer 02 · Single-Origin Gateway",
      title: "Next.js Web Proxy & Optional LAN HTTPS (Caddy)",
      summary:
        "Browsers never talk to the Fastify API directly. Next.js forwards /v1/* REST requests and WebSocket upgrades over the private Docker network.",
      pills: ["Single Origin", "HttpOnly Cookie", "Origin Check", "Caddy TLS"],
      bullets: [
        "Eliminates cross-origin cookie issues and keeps auth cookies HttpOnly + SameSite=Lax.",
        "WebSocket upgrades enforce explicit Origin allowlists before binding to a session stream.",
        "Optional Caddy profile provides LAN HTTPS so phones can access browser geolocation & ATS-compliant endpoints on local Wi-Fi."
      ],
      why:
        "Interview talking point: Schools self-host Kinetics on a single machine with Docker Compose. A single-origin proxy avoids CORS sprawl and lets the whole stack run behind one port."
    },
    api: {
      kicker: "Layer 03 · Modular Monolith API",
      title: "Fastify + TypeScript + Zod + Explicit RBAC",
      summary:
        "One modular Node.js process handles auth, enrollment, telemetry ingestion, replay, playbooks, venues, and analytics — no premature microservices.",
      pills: ["Fastify", "Zod Schemas", "scrypt N=2^17", "Per-route RBAC", "Audit Log"],
      bullets: [
        "Every route explicitly declares its access level (open, viewer, coach, admin, or device credential); cross-org lookups return 404.",
        "Telemetry ingestion enforces per-device per-session expiring credentials, sequence deduplication, 5-minute clock-skew rejection, and post-session cutoff.",
        "All internal measurements stay in SI units (m, m/s, s, bpm, degrees); unit conversion happens strictly at the display edge."
      ],
      why:
        "Interview talking point: We deliberately avoided Redis, Kafka, and microservices until measured benchmarks justify them — a single Fastify + Postgres monolith is far easier for a school IT admin to run and debug."
    },
    db: {
      kicker: "Layer 04a · Durable Storage",
      title: "PostgreSQL 16 with 14 Explicit SQL Migrations",
      summary:
        "Stores organizations, accounts, rosters, venues, calibrated fields, playbooks, play reps, consent records, audit logs, and raw telemetry samples.",
      pills: ["PostgreSQL 16", "14 SQL Migrations", "Tenant org_id", "SHA-256 Codes"],
      bullets: [
        "Enrollment codes and API tokens are hashed with SHA-256 at rest and shown once.",
        "Raw samples preserve UTC timestamps, device sequence numbers, sensor provenance, reported horizontal accuracy, and synthetic flags.",
        "Replay and post-session analytics always read persisted telemetry — never in-memory caches."
      ],
      why:
        "Interview talking point: Keeping raw SQL migrations and strict schema constraints guarantees deterministic upgrades and transparent data ownership when schools export or delete records."
    },
    hub: {
      kicker: "Layer 04b · Live Streaming",
      title: "In-Process LiveHub WebSocket Fan-Out",
      summary:
        "As soon as Fastify persists a telemetry batch, LiveHub broadcasts updated athlete states to subscribed coaches for that session.",
      pills: ["WS /v1/sessions/:id/live", "Initial Snapshot", "Stale Detection", "No Redis Needed"],
      bullets: [
        "New subscribers receive an immediate snapshot of every device's latest state plus the most recent 200 session events.",
        "Separates sensor sampling rate (1–10 Hz), HTTP batch transmission rate (every 2 s), and browser SVG rendering rate.",
        "Missing or delayed packets never fabricate zeros — markers transition cleanly from live to stale/last-known."
      ],
      why:
        "Interview talking point: Using HTTP for reliable batched uplink (easy retries/offline sync) and WebSockets for low-latency downlink fan-out gives the best of both protocols without MQTT broker overhead."
    },
    web: {
      kicker: "Layer 05 · Coaching Interface",
      title: "Next.js + React + SVG Field Rendering",
      summary:
        "The football field is the central interface — built with crisp vector SVG instead of heavy WebGL, with light, dark, and sunny-sideline outdoor themes.",
      pills: ["Next.js / React", "SVG Field", "Outdoor Mode", "Playwright E2E + Axe"],
      bullets: [
        "Supports live coaching overlays (speed, heart rate, coverage, spacing), timeline replay, spatial heatmaps, and planned-vs-executed rep comparison.",
        "Every derived metric documents its formula, sampling requirements, units, and accuracy limits.",
        "Verified across 5 form factors and 3 themes with automated Playwright accessibility (axe) checks."
      ],
      why:
        "Interview talking point: SVG scales sharply on Chromebooks, iPads, and phones, stays keyboard- and screen-reader-accessible, and easily handles 22+ athletes without WebGL context fragility."
    }
  };

  const detailEl = document.getElementById("arch-detail");
  const archButtons = Array.from(document.querySelectorAll(".arch-node"));

  function renderArch(key) {
    const item = ARCH[key];
    if (!item || !detailEl) return;
    detailEl.innerHTML =
      `<p class="kicker">${item.kicker}</p>` +
      `<h3>${item.title}</h3>` +
      `<p>${item.summary}</p>` +
      `<div class="arch-pills">${item.pills.map((p) => `<span>${p}</span>`).join("")}</div>` +
      `<ul>${item.bullets.map((b) => `<li>${b}</li>`).join("")}</ul>` +
      `<div class="why-box">${item.why}</div>`;
  }

  archButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      archButtons.forEach((b) => b.classList.remove("is-active"));
      btn.classList.add("is-active");
      renderArch(btn.dataset.arch);
    });
  });
  renderArch("sources");

  // ---------------------------------------------------------------------------
  // 2. Interactive Football Field & Telemetry Sandbox
  // ---------------------------------------------------------------------------
  const svg = document.getElementById("field-svg");
  const sandboxRoot = document.getElementById("sandbox-root");
  const ctrlAcc = document.getElementById("ctrl-acc");
  const ctrlHz = document.getElementById("ctrl-hz");
  const ctrlLoss = document.getElementById("ctrl-loss");
  const ctrlTime = document.getElementById("ctrl-time");
  const valAcc = document.getElementById("val-acc");
  const valHz = document.getElementById("val-hz");
  const valLoss = document.getElementById("val-loss");
  const valTime = document.getElementById("val-time");
  const valSpeed = document.getElementById("val-speed");
  const btnPlay = document.getElementById("btn-play");
  const speedButtons = Array.from(document.querySelectorAll("[data-speed]"));
  const togPlanned = document.getElementById("tog-planned");
  const togRings = document.getElementById("tog-rings");
  const togStrap = document.getElementById("tog-strap");
  const togOutdoor = document.getElementById("tog-outdoor");
  const fieldVerdict = document.getElementById("field-verdict");
  const mAthlete = document.getElementById("m-athlete");
  const mDev = document.getElementById("m-dev");
  const mBatch = document.getElementById("m-batch");
  const mStale = document.getElementById("m-stale");
  const wireJson = document.getElementById("wire-json");

  const NS = "http://www.w3.org/2000/svg";
  const DURATION = 4.5;
  const PLAY_PLAYERS = [
    { id: "wr-x", num: 11, pos: "WR (X)", side: "off", baseHr: 158, pts: [[180, 52], [250, 52], [355, 42], [440, 38]] },
    { id: "wr-z", num: 84, pos: "WR (Z)", side: "off", baseHr: 162, pts: [[180, 268], [248, 268], [315, 224], [385, 198]] },
    { id: "te-y", num: 88, pos: "TE (Y)", side: "off", baseHr: 151, pts: [[176, 212], [235, 212], [285, 178], [340, 172]] },
    { id: "qb",   num: 7,  pos: "QB",     side: "off", baseHr: 138, pts: [[148, 160], [116, 160], [118, 152], [126, 150]] },
    { id: "rb",   num: 22, pos: "RB",     side: "off", baseHr: 154, pts: [[138, 188], [166, 228], [225, 248], [278, 254]] },
    { id: "cb1",  num: 2,  pos: "CB",     side: "def", baseHr: 164, pts: [[230, 56], [282, 54], [362, 48], [435, 46]] },
    { id: "cb2",  num: 24, pos: "CB",     side: "def", baseHr: 160, pts: [[230, 262], [268, 256], [316, 232], [374, 206]] },
    { id: "fs",   num: 31, pos: "FS",     side: "def", baseHr: 149, pts: [[318, 118], [344, 102], [386, 84], [420, 74]] },
    { id: "mlb",  num: 54, pos: "MLB",    side: "def", baseHr: 152, pts: [[232, 160], [254, 168], [286, 178], [322, 180]] },
    { id: "ss",   num: 39, pos: "SS",     side: "def", baseHr: 147, pts: [[268, 208], [292, 214], [326, 210], [356, 204]] }
  ];

  // Deterministic pseudo-random helper so slider changes feel smooth & reproducible
  function noise(seed) {
    const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453123;
    return (x - Math.floor(x)) * 2 - 1;
  }

  function samplePath(pts, tNorm) {
    const clamped = Math.max(0, Math.min(1, tNorm));
    const segs = pts.length - 1;
    const scaled = clamped * segs;
    const idx = Math.min(segs - 1, Math.floor(scaled));
    const frac = scaled - idx;
    const a = pts[idx];
    const b = pts[idx + 1];
    return {
      x: a[0] + (b[0] - a[0]) * frac,
      y: a[1] + (b[1] - a[1]) * frac,
      dx: b[0] - a[0],
      dy: b[1] - a[1]
    };
  }

  function svgEl(tag, attrs) {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    return el;
  }

  let playing = true;
  let speed = 1;
  let t = 2.2;
  let lastFrame = performance.now();

  function renderField() {
    if (!svg) return;
    const accM = parseFloat(ctrlAcc.value);
    const hz = parseInt(ctrlHz.value, 10);
    const lossPct = parseInt(ctrlLoss.value, 10);
    const outdoor = togOutdoor.checked;
    const showPlanned = togPlanned.checked;
    const showRings = togRings.checked;
    const hasStrap = togStrap.checked;

    sandboxRoot.classList.toggle("is-outdoor", outdoor);
    valAcc.textContent = `±${accM.toFixed(1)} m`;
    valHz.textContent = `${hz} Hz`;
    valLoss.textContent = `${lossPct}%`;
    valTime.textContent = `${t.toFixed(1)} s / ${DURATION.toFixed(1)} s`;
    valSpeed.textContent = `${speed.toFixed(1)}×`;

    const comparable = accM <= 5.0;
    fieldVerdict.textContent = comparable
      ? `Comparable (±${accM.toFixed(1)} m ≤ ±5.0 m gate)`
      : `Not comparable (±${accM.toFixed(1)} m > ±5.0 m gate)`;
    fieldVerdict.className = `verdict ${comparable ? "ok" : "bad"}`;

    svg.innerHTML = "";

    // Turf background
    const turf = outdoor ? "#ffffff" : "#22543d";
    const endzone = outdoor ? "#f3f4f6" : "#1a365d";
    const lineCol = outdoor ? "#111111" : "rgba(255,255,255,0.48)";
    const textCol = outdoor ? "#000000" : "rgba(255,255,255,0.65)";

    svg.appendChild(svgEl("rect", { x: 0, y: 0, width: 600, height: 320, fill: turf }));
    svg.appendChild(svgEl("rect", { x: 0, y: 0, width: 50, height: 320, fill: endzone }));
    svg.appendChild(svgEl("rect", { x: 550, y: 0, width: 50, height: 320, fill: endzone }));

    // Yard lines every 10 yd (50 px)
    for (let x = 50; x <= 550; x += 50) {
      svg.appendChild(svgEl("line", { x1: x, y1: 0, x2: x, y2: 320, stroke: lineCol, "stroke-width": x === 50 || x === 550 ? 2 : 1 }));
    }
    // Line of scrimmage
    svg.appendChild(svgEl("line", { x1: 185, y1: 0, x2: 185, y2: 320, stroke: outdoor ? "#000000" : "#fbbf24", "stroke-width": 1.6, "stroke-dasharray": "5 4" }));
    // Yard numbers
    const yards = ["10", "20", "30", "40", "50", "40", "30", "20", "10"];
    yards.forEach((lbl, i) => {
      const x = 100 + i * 50;
      const txt = svgEl("text", { x, y: 304, fill: textCol, "font-size": 12, "font-weight": 700, "text-anchor": "middle", "font-family": "monospace" });
      txt.textContent = lbl;
      svg.appendChild(txt);
    });

    // Pixels per metre (~5 px/yd = 5.47 px/m)
    const pxPerM = 5.47;
    const ringR = accM * pxPerM;
    const totalSteps = Math.max(1, Math.floor(t * hz));
    const dt = 1 / hz;

    let staleCount = 0;
    let featured = null;

    PLAY_PLAYERS.forEach((p, idx) => {
      // Planned route overlay
      if (showPlanned && p.side === "off") {
        const d = p.pts.map((pt, i) => `${i === 0 ? "M" : "L"}${pt[0]},${pt[1]}`).join(" ");
        svg.appendChild(svgEl("path", {
          d,
          fill: "none",
          stroke: outdoor ? "#000000" : "rgba(255,255,255,0.68)",
          "stroke-width": 1.8,
          "stroke-dasharray": "5 4"
        }));
      }

      // Build recorded trail at selected Hz with GPS jitter scaled by accM
      let lastKnown = null;
      let droppedLatest = false;
      const trailPts = [];

      for (let s = 0; s <= totalSteps; s++) {
        const ts = Math.min(t, s * dt);
        const dropRoll = (noise(idx * 97 + s * 13) + 1) * 50; // 0..100
        const isDropped = lossPct > 0 && s > 0 && dropRoll < lossPct;
        if (isDropped) {
          if (s === totalSteps) droppedLatest = true;
          continue;
        }
        const raw = samplePath(p.pts, ts / DURATION);
        const jitterM = accM * 0.42;
        const jx = noise(idx * 31 + s * 7.3) * jitterM * pxPerM;
        const jy = noise(idx * 53 + s * 11.1) * jitterM * pxPerM;
        const pt = { x: raw.x + jx, y: raw.y + jy, rawX: raw.x, rawY: raw.y, ts };
        trailPts.push(pt);
        lastKnown = pt;
      }

      if (!lastKnown) {
        const start = samplePath(p.pts, 0);
        lastKnown = { x: start.x, y: start.y, rawX: start.x, rawY: start.y, ts: 0 };
      }
      if (droppedLatest) staleCount++;

      // Recorded trail polyline + sample dots
      if (trailPts.length > 1) {
        const pathD = trailPts.map((pt, i) => `${i === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(" ");
        svg.appendChild(svgEl("path", {
          d: pathD,
          fill: "none",
          stroke: p.side === "off" ? (outdoor ? "#005c2b" : "#fbbf24") : (outdoor ? "#1d4ed8" : "#93c5fd"),
          "stroke-width": 2.2,
          opacity: 0.9
        }));
        trailPts.forEach((pt) => {
          svg.appendChild(svgEl("circle", {
            cx: pt.x.toFixed(1),
            cy: pt.y.toFixed(1),
            r: 2,
            fill: p.side === "off" ? (outdoor ? "#005c2b" : "#fde68a") : (outdoor ? "#1d4ed8" : "#bfdbfe")
          }));
        });
      }

      // Accuracy ring
      if (showRings) {
        svg.appendChild(svgEl("circle", {
          cx: lastKnown.x.toFixed(1),
          cy: lastKnown.y.toFixed(1),
          r: ringR.toFixed(1),
          fill: comparable ? "rgba(52, 211, 153, 0.14)" : "rgba(248, 113, 113, 0.18)",
          stroke: comparable ? (outdoor ? "#005c2b" : "#34d399") : "#f87171",
          "stroke-width": 1.2
        }));
      }

      // Athlete marker (hollow dashed when stale/dropped, filled when live)
      const fill = droppedLatest
        ? (outdoor ? "#ffffff" : "rgba(15,23,20,0.65)")
        : (p.side === "off" ? "#111827" : "#1e3a8a");
      const stroke = droppedLatest ? "#f59e0b" : "#ffffff";

      svg.appendChild(svgEl("circle", {
        cx: lastKnown.x.toFixed(1),
        cy: lastKnown.y.toFixed(1),
        r: 10.5,
        fill,
        stroke,
        "stroke-width": 2,
        "stroke-dasharray": droppedLatest ? "3 2" : "none"
      }));

      const numTxt = svgEl("text", {
        x: lastKnown.x.toFixed(1),
        y: (lastKnown.y + 3.5).toFixed(1),
        fill: droppedLatest ? (outdoor ? "#000000" : "#fcd34d") : "#ffffff",
        "font-size": 9.5,
        "font-weight": 700,
        "text-anchor": "middle",
        "font-family": "monospace"
      });
      numTxt.textContent = String(p.num);
      svg.appendChild(numTxt);

      if (idx === 0) {
        const devM = Math.hypot(lastKnown.x - lastKnown.rawX, lastKnown.y - lastKnown.rawY) / pxPerM;
        featured = { p, lastKnown, droppedLatest, devM };
      }
    });

    // Update inspector metrics & live JSON payload
    if (featured) {
      const { p, lastKnown, droppedLatest, devM } = featured;
      mAthlete.textContent = `#${p.num} ${p.pos}`;
      mDev.textContent = comparable ? `${devM.toFixed(1)} m` : "gated (>5m)";
      mBatch.textContent = `${hz * 2} samples`;
      mStale.textContent = `${staleCount} / ${PLAY_PLAYERS.length}`;

      const payload = {
        session_id: "sess_demo_01",
        device_id: "ios_wr11_sim",
        synthetic: true,
        samples: [
          {
            seq: totalSteps,
            ts_ms: 1797215400000 + Math.round(lastKnown.ts * 1000),
            lat: Number((33.4255 + (lastKnown.y - 160) * 0.000002).toFixed(6)),
            lon: Number((-111.9400 + (lastKnown.x - 185) * 0.000002).toFixed(6)),
            h_acc_m: Number(accM.toFixed(1)),
            speed_mps: Number((6.4 + noise(totalSteps) * 0.6).toFixed(2)),
            hr_bpm: hasStrap ? Math.round(p.baseHr + t * 2.4) : null,
            source: {
              pos: "simulated.gps",
              hr: hasStrap ? "simulated.hrs" : null
            },
            status: droppedLatest ? "stale_last_known" : "live"
          }
        ]
      };
      wireJson.textContent = JSON.stringify(payload, null, 2);
    }
  }

  function tick(now) {
    const dtSec = Math.min(0.1, (now - lastFrame) / 1000);
    lastFrame = now;
    if (playing) {
      t += dtSec * speed;
      if (t > DURATION) t = 0;
      ctrlTime.value = t.toFixed(2);
      renderField();
    }
    requestAnimationFrame(tick);
  }

  [ctrlAcc, ctrlHz, ctrlLoss, togPlanned, togRings, togStrap, togOutdoor].forEach((el) => {
    el.addEventListener("input", renderField);
    el.addEventListener("change", renderField);
  });
  ctrlTime.addEventListener("input", () => {
    t = parseFloat(ctrlTime.value);
    renderField();
  });
  btnPlay.addEventListener("click", () => {
    playing = !playing;
    btnPlay.textContent = playing ? "Pause" : "Play";
    btnPlay.classList.toggle("is-active", playing);
  });
  speedButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      speed = parseFloat(btn.dataset.speed);
      speedButtons.forEach((b) => b.classList.remove("is-active"));
      btn.classList.add("is-active");
      renderField();
    });
  });

  renderField();
  requestAnimationFrame(tick);

  // ---------------------------------------------------------------------------
  // 3. API Route Filter
  // ---------------------------------------------------------------------------
  const apiFilterBtns = Array.from(document.querySelectorAll("[data-api-filter]"));
  const apiRows = Array.from(document.querySelectorAll("#api-tbody tr"));
  apiFilterBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const cat = btn.dataset.apiFilter;
      apiFilterBtns.forEach((b) => b.classList.remove("is-active"));
      btn.classList.add("is-active");
      apiRows.forEach((row) => {
        row.classList.toggle("is-hidden", cat !== "all" && row.dataset.cat !== cat);
      });
    });
  });

  // ---------------------------------------------------------------------------
  // 4. Featured Real Code Tabs
  // ---------------------------------------------------------------------------
  const CODE_TABS = {
    calibration: {
      note: "Closed-form Umeyama least-squares rigid fit mapping 2–4 measured GPS corners into field metres, returning residuals and RMS without distorting field size.",
      file: "packages/field/src/calibration.ts",
      url: "https://github.com/ba5eem/kinetics/blob/claude/dreamy-brahmagupta-i1q8do/packages/field/src/calibration.ts#L120-L173",
      code: `// Maximise Σ q·M(b)p over centred points: sin b · S + cos b · C.
let S = 0;
let C = 0;
points.forEach((p, i) => {
  const x = p.x - px;
  const y = p.y - py;
  const e = q[i]!.e - qe;
  const n = q[i]!.n - qn;
  S += e * x - n * y;
  C += e * y + n * x;
});
const b = Math.atan2(S, C);
const m = fieldToEN(px, py, Math.sin(b), Math.cos(b));
const origin = fieldToGeo({ x: qn - m.n, y: qe - m.e }, { originLat: ref.lat, originLon: ref.lon, bearingDeg: 0 });

// Second pass around fitted origin matches geoToField's projection exactly.
const first = fitOnce(points, points[0]!);
const calibration = fitOnce(points, { lat: first.originLat, lon: first.originLon });
const rmsM = k > 2 ? Math.sqrt(residualsM.reduce((a, r) => a + r * r, 0) / k) : null;`
    },
    execution: {
      note: "Explicit accuracy gates and play-frame geometry before comparing recorded athlete tracks against drawn playbook routes.",
      file: "packages/metrics/src/execution.ts",
      url: "https://github.com/ba5eem/kinetics/blob/claude/dreamy-brahmagupta-i1q8do/packages/metrics/src/execution.ts#L55-L87",
      code: `export const EXECUTION_PARAMS: ExecutionParams = {
  maxAccuracyM: 10,         // drop fixes worse than ±10 m
  compareMaxAccuracyM: 5,   // refuse route comparison above ±5 m median
  stillMps: 0.5,
  movingMps: 2,
  startWindowS: 1,
  snapMinShare: 0.6,        // 60% of group starting together suggests snap
  snapMinGapS: 5,
  reachM: 3 * 0.9144,       // 3 yd arrival threshold
  assignGateM: 5 * 0.9144,  // Hungarian assignment distance gate (5 yd)
};

/** A point of the play frame on the field (all SI metres). */
export const toField = (p: PlayPoint, pl: Pick<Placement, "spot" | "dir">): PlayPoint => ({
  x: pl.spot.x + pl.dir * p.x,
  y: pl.spot.y + pl.dir * p.y,
});`
    },
    server: {
      note: "Fastify modular monolith setup: strict 1 MB body limit, explicit route access guard, OWASP scrypt, and per-device per-session credentials.",
      file: "apps/server/src/app.ts",
      url: "https://github.com/ba5eem/kinetics/blob/claude/dreamy-brahmagupta-i1q8do/apps/server/src/app.ts#L60-L99",
      code: `export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: { level: config.LOG_LEVEL }, bodyLimit: 1024 * 1024 });
  const webOrigins = config.WEB_ORIGIN.split(",").map((o) => o.trim()).filter(Boolean);

  await app.register(cors, { origin: webOrigins, methods: ["GET", "POST", "PUT", "DELETE"], credentials: false });
  await app.register(websocket);

  const authConfig: AuthConfig = { ...DEFAULT_AUTH, scrypt: OWASP_SCRYPT, setupCode: null, ...deps.auth };
  installAccess(app, { pool, idleS: authConfig.idleS, webOrigins });

  const authorizeDevice = async (req: FastifyRequest, sessionId: string, deviceId: string) => {
    const p = memberOf(req);
    const issued = await authRepo.issueDeviceCredential(pool, {
      orgId: p.orgId, sessionId, deviceId,
      issuedBy: authRepo.actorLabel(p),
      hours: enrollmentConfig.deviceCredentialHours,
    });
    await authRepo.audit(pool, { orgId: p.orgId, actor: p, action: "device.authorize", outcome: "ok", targetType: "device", targetId: \`\${sessionId}/\${deviceId}\` });
    return issued;
  };`
    },
    swift: {
      note: "Foundation-only Swift wire protocol for Apple Watch workout mirroring — strict size cap, version check, finite-number guards, and Linux-testable.",
      file: "ios/KineticsCore/Sources/KineticsCore/WatchHeartRate.swift",
      url: "https://github.com/ba5eem/kinetics/blob/claude/dreamy-brahmagupta-i1q8do/ios/KineticsCore/Sources/KineticsCore/WatchHeartRate.swift#L47-L69",
      code: `/// The message in \`data\`, or nil when it is not one this version understands.
public static func decode(_ data: Data) -> WatchMessage? {
    guard data.count <= 1024,
          let w = try? JSONDecoder().decode(Wire.self, from: data),
          w.v == version else { return nil }
    switch w.t {
    case "hr":
        guard let bpm = w.bpm, bpm.isFinite, let at = w.at, at.isFinite else { return nil }
        return .heartRate(bpm: bpm, at: Date(timeIntervalSince1970: at))
    case "started":
        guard let at = w.at, at.isFinite else { return nil }
        return .started(at: Date(timeIntervalSince1970: at), simulated: w.sim ?? false)
    case "ended":
        return .ended(w.why.flatMap(WatchWorkout.EndReason.init(rawValue:)) ?? .unknown)
    case "stop":
        return .stop
    default:
        return nil
    }
}`
    }
  };

  const codeMeta = document.getElementById("code-meta");
  const codeContent = document.getElementById("code-content");
  const codeTabs = Array.from(document.querySelectorAll(".code-tab"));

  function renderCode(key) {
    const item = CODE_TABS[key];
    if (!item || !codeMeta || !codeContent) return;
    codeMeta.innerHTML = `<span>${item.note}</span><a href="${item.url}" target="_blank" rel="noopener noreferrer">${item.file} ↗</a>`;
    codeContent.textContent = item.code;
  }

  codeTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      codeTabs.forEach((t) => {
        t.classList.remove("is-active");
        t.setAttribute("aria-selected", "false");
      });
      tab.classList.add("is-active");
      tab.setAttribute("aria-selected", "true");
      renderCode(tab.dataset.code);
    });
  });
  renderCode("calibration");
})();
