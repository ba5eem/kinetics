import type { Locator, Page } from "@playwright/test";
import { bearer, expect, test } from "./auth";
import { CORNERS, cornerXY, fieldToGeo, type FieldCalibration } from "@kinetics/field";

/**
 * P07-M03 in the browser: venues and fields, calibration from measured corners (with the fit check and a
 * swapped-corner warning) and by hand, and a session started on a venue's field. The fit itself is tested
 * against GeographicLib in packages/field; organization isolation in apps/server/test.
 */

/** A fictional place for this test's synthetic pitch. */
const PITCH_CAL: FieldCalibration = { originLat: 38.95, originLon: -95.25, bearingDeg: 20 };
const PITCH = { lengthM: 105, widthM: 68 };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * A clipboard paste of `text` into a box (#140): the browser's paste event carrying the text, as a real paste
 * delivers it (Ctrl/Cmd+V, or the context menu). Typing is `fill` or `pressSequentially`, which never pastes.
 */
async function paste(box: Locator, text: string) {
  await box.focus();
  await box.evaluate((el, t) => {
    const data = new DataTransfer();
    data.setData("text/plain", t);
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
}

test("venues, fields, calibration from corners and by hand, and a session on a venue's field", async ({ page }) => {
  test.setTimeout(120_000);
  const stamp = Date.now().toString(36);

  // A demo venue: fictional, one American football field calibrated from four synthetic corners.
  await page.goto("/venues");
  await expect(page.getByTestId("venues-notice")).toContainText("WHERE YOUR FIELDS ARE");
  await page.getByRole("button", { name: "Add demo venue (synthetic)" }).click();
  await expect(page).toHaveURL(/\/venues\/ven_/);
  const venueUrl = page.url();
  const heading = page.getByRole("heading", { level: 1, name: /^Demo venue/ });
  await expect(heading).toBeVisible();
  const demoName = (await heading.textContent())!.trim();
  expect(demoName).toMatch(/^Demo venue( \d+)? \(synthetic\)$/);
  await expect(page.getByTestId("field-row")).toHaveCount(1);
  await expect(page.getByTestId("field-row")).toContainText("Main field");
  await expect(page.getByTestId("field-row")).toContainText("Consistent");
  await expect(page.getByTestId("field-row")).toContainText("Runs ENE–WSW");
  await page.getByRole("link", { name: "Main field" }).click();
  await expect(page.getByTestId("field-plan").first()).toBeVisible();
  await expect(page.getByTestId("calibration-summary").first()).toContainText("75.0° (ENE)");
  await expect(page.getByTestId("residuals").first()).toContainText("0.00 m");
  const mainFieldUrl = page.url();

  // A soccer pitch on the same venue, calibrated from corners pasted as "lat, lon" pairs.
  await page.goto(venueUrl);
  await page.getByLabel("New field name").fill(`Pitch ${stamp}`);
  await page.getByText("Soccer", { exact: true }).click();
  await page.getByRole("button", { name: "Add field" }).click();
  await expect(page).toHaveURL(/\/fields\/fld_/);
  await expect(page.getByTestId("field-facts")).toContainText("105 × 68 m");
  await expect(page.getByTestId("field-facts")).toContainText("not calibrated yet; sessions cannot use it yet");
  const geo = Object.fromEntries(CORNERS.map((c) => [c, fieldToGeo(cornerXY(c, PITCH), PITCH_CAL)]));
  for (const c of CORNERS) await paste(page.getByLabel(`Corner ${c} latitude`), `${geo[c]!.lat.toFixed(7)}, ${geo[c]!.lon.toFixed(7)}`);
  await expect(page.getByLabel("Corner B longitude")).toHaveValue(geo.B!.lon.toFixed(7));

  // Swapped B and D: the check says so before anything is saved.
  await paste(page.getByLabel("Corner B latitude"), `${geo.D!.lat.toFixed(7)}, ${geo.D!.lon.toFixed(7)}`);
  await paste(page.getByLabel("Corner D latitude"), `${geo.B!.lat.toFixed(7)}, ${geo.B!.lon.toFixed(7)}`);
  await page.getByRole("button", { name: "Check fit" }).click();
  await expect(page.getByTestId("calibration-preview")).toContainText("Check the corners");
  await expect(page.getByTestId("field-facts")).toContainText("not calibrated yet; sessions cannot use it yet");

  // Put them right, check, save.
  await paste(page.getByLabel("Corner B latitude"), `${geo.B!.lat.toFixed(7)}, ${geo.B!.lon.toFixed(7)}`);
  await paste(page.getByLabel("Corner D latitude"), `${geo.D!.lat.toFixed(7)}, ${geo.D!.lon.toFixed(7)}`);
  await page.getByRole("button", { name: "Check fit" }).click();
  await expect(page.getByTestId("calibration-preview")).toContainText("Consistent");
  await expect(page.getByTestId("calibration-preview")).toContainText("20.0° (NNE)");
  await page.getByRole("button", { name: "Save calibration" }).click();
  await expect(page.getByRole("status")).toContainText("Calibration saved");
  await expect(page.getByTestId("field-facts")).toContainText("sessions cannot use it yet");
  await page.reload();
  await expect(page.getByTestId("residuals")).toHaveCount(1);
  await expect(page.getByTestId("calibration-summary")).toContainText("Consistent");

  // A real venue's field, entered by hand: real venues take no synthetic positions.
  await page.goto("/venues");
  await page.getByLabel("Venue name").fill(`E2E test venue ${stamp} (not a real place)`);
  await page.getByLabel("Synthetic (fictional) venue").uncheck();
  await page.getByRole("button", { name: "Add venue" }).click();
  await expect(page).toHaveURL(/\/venues\/ven_/);
  await page.getByLabel("New field name").fill("North field");
  await page.getByRole("button", { name: "Add field" }).click();
  await expect(page).toHaveURL(/\/fields\/fld_/);
  await expect(page.getByLabel("Corner A source").locator("option")).toHaveText(["Surveyed", "Walked (GNSS on the corner)", "Read off a map"]);
  // "Measure here" with the browser's location (emulated): fixes are averaged into the corner.
  await page.context().grantPermissions(["geolocation"]);
  await page.context().setGeolocation({ latitude: 38.9012345, longitude: -95.3012345, accuracy: 4 });
  await page.getByTestId("corner-B").getByRole("button", { name: "Measure here" }).click();
  await expect(page.getByLabel("Corner B latitude")).toHaveValue("38.9012345", { timeout: 25_000 });
  await expect(page.getByLabel("Corner B longitude")).toHaveValue("-95.3012345");
  await expect(page.getByLabel("Corner B source")).toHaveValue("walked");
  await expect(page.getByLabel("Corner B reported accuracy in metres")).toHaveValue("4.0");
  await page.getByText("Corner A and bearing by hand").click();
  await page.getByLabel("Corner A latitude").fill("38.9");
  await page.getByLabel("Corner A longitude").fill("-95.3");
  await page.getByLabel("Bearing of the length (° true)").fill("400");
  await page.getByRole("button", { name: "Save calibration" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Bearing" })).toBeVisible();
  await page.getByLabel("Bearing of the length (° true)").fill("355");
  await page.getByRole("button", { name: "Save calibration" }).click();
  await expect(page.getByTestId("calibration-summary")).toContainText("Entered by hand");
  await expect(page.getByTestId("field-facts")).toContainText("sessions can start on it");

  // A session on the demo venue's field: the session records that field's calibration.
  await page.goto("/");
  await page.locator("#session-name").fill(`On the demo venue ${stamp}`);
  const option = page.locator("#session-field option").filter({ hasText: `“Main field” at “${demoName}”` }).first();
  await page.locator("#session-field").selectOption(await option.getAttribute("value") as string);
  await page.getByRole("button", { name: "Start session" }).click();
  await expect(page).toHaveURL(/\/sessions\/ses_/);
  const sessionId = page.url().split("/sessions/")[1]!.split(/[/?#]/)[0]!;
  const s = (await (await page.request.get(`/v1/sessions/${sessionId}`)).json()).session;
  expect(s.venueField).toMatchObject({ name: "Main field", venueName: demoName });
  expect(s.field.bearingDeg).toBeCloseTo(75, 3);
  await expect(page.getByTestId("session-venue-field")).toContainText(`Field: ${demoName} · Main field`);
  await page.getByTestId("session-venue-field").click();
  await expect(page).toHaveURL(mainFieldUrl);
  await page.goto("/");
  await expect(page.getByTestId("session-item").filter({ hasText: `On the demo venue ${stamp}` }).getByTestId("session-field")).toHaveText(`${demoName} · Main field`);
});

test("Measure here averages fixes either side of the antimeridian into the local corner (#129)", async ({ page }) => {
  test.setTimeout(120_000);
  const stamp = Date.now().toString(36);
  // A fictional field on the equator whose corner B lies on the antimeridian (fixes from the emulated location).
  const FOOTBALL = { lengthM: 109.728, widthM: 48.768 };
  const cal: FieldCalibration = { originLat: 0, originLon: 180 - 109.728 / 111_320, bearingDeg: 90 };
  const geo = Object.fromEntries(CORNERS.map((c) => [c, fieldToGeo(cornerXY(c, FOOTBALL), cal)]));
  const wrap = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180;
  // A fake watchPosition that delivers the queued fixes one by one, like a device standing on the corner.
  await page.addInitScript(() => {
    const w = window as unknown as { __fixes: { lat: number; lon: number }[] };
    w.__fixes = [];
    const fake = {
      watchPosition(ok: (p: unknown) => void) {
        const queue = [...w.__fixes];
        const id = window.setInterval(() => {
          const f = queue.shift();
          if (!f) return window.clearInterval(id);
          ok({ coords: { latitude: f.lat, longitude: f.lon, accuracy: 3 }, timestamp: Date.now() });
        }, 50);
        return id;
      },
      clearWatch(id: number) { window.clearInterval(id); },
      getCurrentPosition() {},
    };
    Object.defineProperty(navigator, "geolocation", { value: fake, configurable: true });
  });
  await page.goto("/venues");
  await page.getByLabel("Venue name").fill(`E2E antimeridian venue ${stamp} (not a real place)`);
  await page.getByLabel("Synthetic (fictional) venue").uncheck();
  await page.getByRole("button", { name: "Add venue" }).click();
  await expect(page).toHaveURL(/\/venues\/ven_/);
  await page.getByLabel("New field name").fill("Date line field");
  await page.getByRole("button", { name: "Add field" }).click();
  await expect(page).toHaveURL(/\/fields\/fld_/);
  for (const c of ["A", "C", "D"] as const) await paste(page.getByLabel(`Corner ${c} latitude`), `${geo[c]!.lat.toFixed(7)}, ${geo[c]!.lon.toFixed(7)}`);
  const b = geo.B!;
  const near = (lon: string) => Math.abs(180 - Math.abs(Number(lon))) * 111_320;
  for (const n of [2, 5]) {
    // Alternating fixes 1 m either side of the true corner, which sits on ±180°.
    const fixes = Array.from({ length: n }, (_, i) => ({ lat: b.lat, lon: wrap(b.lon + (i % 2 ? 1 : -1) / 111_320) }));
    expect(fixes.some((f) => f.lon > 0) && fixes.some((f) => f.lon < 0)).toBe(true);
    await page.evaluate((f) => { (window as unknown as { __fixes: unknown }).__fixes = f; }, fixes);
    await page.getByLabel("Corner B longitude").fill("");
    await page.getByTestId("corner-B").getByRole("button", { name: "Measure here" }).click();
    // Two fixes finish at the 15 s limit; five finish at once.
    await expect(page.getByLabel("Corner B longitude")).not.toHaveValue("", { timeout: 25_000 });
    expect(near(await page.getByLabel("Corner B longitude").inputValue())).toBeLessThan(3);
    await expect(page.getByLabel("Corner B source")).toHaveValue("walked");
    // The fit uses the measured corner where it is: every corner agrees.
    await page.getByRole("button", { name: "Check fit" }).click();
    await expect(page.getByTestId("calibration-preview")).toContainText("Consistent");
  }
});

/** A venue (real unless `synthetic`) with one field, made through the API with the coach token. */
async function venueWithField(page: Page, label: string, field: { name?: string; kind?: string; lengthM?: number; widthM?: number } = {}, synthetic = false) {
  const stamp = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
  const post = async (path: string, data: unknown) => {
    const r = await page.request.post(path, { headers: bearer(), data });
    expect(r.status(), path).toBe(201);
    return r.json();
  };
  const venue = await post("/v1/venues", { name: `E2E ${label} ${stamp}${synthetic ? "" : " (not a real place)"}`, notes: null, synthetic });
  const f = await post(`/v1/venues/${venue.id}/fields`, { name: field.name ?? "Test field", kind: field.kind ?? "custom", ...(field.lengthM ? { lengthM: field.lengthM, widthM: field.widthM } : {}) });
  return { stamp, venue, field: f, post };
}
/** Holds each server action (a POST to the page itself) at `path` for `ms`. */
async function slowActions(page: Page, path: string, ms: number) {
  const match = (u: URL) => u.pathname === path;
  await page.route(match, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await wait(ms);
    await route.continue();
  });
  return match;
}

test("a delayed fit check or save describes exactly the coordinates shown; edits clear old results (#138)", async ({ page }) => {
  test.setTimeout(90_000);
  const { field } = await venueWithField(page, "delayed fit", { kind: "custom", lengthM: 10, widthM: 10 });
  await slowActions(page, `/fields/${field.id}`, 1500);
  await page.goto(`/fields/${field.id}`);
  const bLat = page.getByLabel("Corner B latitude");
  await page.getByLabel("Corner A latitude").fill("0");
  await page.getByLabel("Corner A longitude").fill("0");
  await bLat.fill("0");
  await page.getByLabel("Corner B longitude").fill("0.00009");

  // Check fit: the draft is read-only until the answer arrives, so the preview is for what is on screen.
  await page.getByRole("button", { name: "Check fit" }).click();
  await expect(bLat).toHaveAttribute("readonly", "");
  await bLat.press("End");
  await page.keyboard.type("1");
  await expect(bLat).toHaveValue("0");
  await expect(page.getByTestId("calibration-preview")).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Fit checked, not saved yet." })).toBeVisible();
  await expect(bLat).not.toHaveAttribute("readonly", "");
  // An edit clears the preview and its notice.
  await bLat.fill("1");
  await expect(page.getByTestId("calibration-preview")).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "Fit checked" })).toHaveCount(0);
  await bLat.fill("0");
  // A method switch clears them too.
  await page.getByRole("button", { name: "Check fit" }).click();
  await expect(page.getByTestId("calibration-preview")).toBeVisible();
  await page.getByText("Corner A and bearing by hand").click();
  await expect(page.getByTestId("calibration-preview")).toHaveCount(0);
  await page.getByText("From measured corners").click();
  await expect(page.getByLabel("Corner B longitude")).toHaveValue("0.00009");

  // Save: locked while sent; what is stored is what is shown; a later edit removes the "saved" notice.
  await page.getByRole("button", { name: "Save calibration" }).click();
  await expect(page.getByLabel("Corner B longitude")).toHaveAttribute("readonly", "");
  await page.getByLabel("Corner B longitude").press("End");
  await page.keyboard.type("9");
  await expect(page.getByRole("status").filter({ hasText: "Calibration saved." })).toBeVisible();
  await expect(page.getByLabel("Corner B longitude")).toHaveValue("0.00009");
  const stored = (await (await page.request.get(`/v1/fields/${field.id}`)).json()) as { calibration: { points: { corner: string; lat: number; lon: number }[] } };
  expect(stored.calibration.points.find((p) => p.corner === "B")).toMatchObject({ lat: 0, lon: 0.00009 });
  await page.getByLabel("Corner B longitude").fill("0.0001");
  await expect(page.getByRole("status").filter({ hasText: "Calibration saved" })).toHaveCount(0);
});

test("Measure here: late readings keep other edits; a correction, Stop, a method switch or leaving cancels it; denial and timeout are reported (#139)", async ({ page }) => {
  test.setTimeout(90_000);
  // A controllable geolocation: the test delivers fixes or errors to the watch it chooses, and sees which were cleared.
  await page.addInitScript(() => {
    type Watch = { ok: (p: unknown) => void; err: (e: unknown) => void };
    const w = window as unknown as { __watches: Record<number, Watch>; __cleared: number[]; __next: number };
    w.__watches = {};
    w.__cleared = [];
    w.__next = 1;
    const fake = {
      watchPosition(ok: Watch["ok"], err: Watch["err"]) {
        const id = w.__next++;
        w.__watches[id] = { ok, err };
        return id;
      },
      clearWatch(id: number) { w.__cleared.push(id); },
      getCurrentPosition() {},
    };
    Object.defineProperty(navigator, "geolocation", { value: fake, configurable: true });
  });
  const { field, venue } = await venueWithField(page, "measuring");
  await page.goto(`/fields/${field.id}`);
  type Win = { __watches: Record<number, { ok: (p: unknown) => void; err: (e: unknown) => void }>; __cleared: number[]; __next: number };
  const lastWatch = () => page.evaluate(() => (window as unknown as Win).__next - 1);
  const cleared = () => page.evaluate(() => (window as unknown as Win).__cleared);
  const fixes = (id: number, lat: number, lon: number, n = 5) =>
    page.evaluate(([id, lat, lon, n]) => {
      for (let i = 0; i < n; i++) (window as unknown as Win).__watches[id]!.ok({ coords: { latitude: lat, longitude: lon, accuracy: 3 }, timestamp: Date.now() });
    }, [id, lat, lon, n] as const);
  const fail = (id: number, code: number, message: string) =>
    page.evaluate(([id, code, message]) => (window as unknown as Win).__watches[id]!.err({ code, message, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 }), [id, code, message] as const);
  const row = (c: string) => page.getByTestId(`corner-${c}`);

  // Success: B is typed while A is measured; A's late reading changes only A.
  await row("A").getByRole("button", { name: "Measure here" }).click();
  const first = await lastWatch();
  await expect(page.getByRole("button", { name: "Save calibration" })).toBeDisabled();
  await expect(page.getByTestId("measuring-note")).toContainText("Measuring corner A");
  await page.getByLabel("Corner B latitude").fill("1");
  await fixes(first, 38.9, -95.3);
  await expect(page.getByLabel("Corner A latitude")).toHaveValue("38.9000000");
  await expect(page.getByLabel("Corner B latitude")).toHaveValue("1");
  await expect(page.getByRole("button", { name: "Save calibration" })).toBeEnabled();

  // A correction to the measured corner cancels the measurement; its late reading is ignored.
  await row("A").getByRole("button", { name: "Measure here" }).click();
  const second = await lastWatch();
  await page.getByLabel("Corner A latitude").fill("38.95");
  await expect(page.getByRole("status").filter({ hasText: "Measuring corner A stopped because you changed it" })).toBeVisible();
  expect(await cleared()).toContain(second);
  await fixes(second, 10, 10);
  await wait(300);
  await expect(page.getByLabel("Corner A latitude")).toHaveValue("38.95");
  await expect(page.getByLabel("Corner A longitude")).toHaveValue("-95.3000000");

  // Stop.
  await row("C").getByRole("button", { name: "Measure here" }).click();
  const third = await lastWatch();
  await row("C").getByRole("button", { name: "Stop measuring corner C" }).click();
  expect(await cleared()).toContain(third);
  await fixes(third, 10, 10);
  await wait(300);
  await expect(page.getByLabel("Corner C latitude")).toHaveValue("");

  // Denial and a timeout are reported on the corner; nothing changes.
  await row("C").getByRole("button", { name: "Measure here" }).click();
  await fail(await lastWatch(), 1, "denied");
  await expect(page.getByRole("alert").filter({ hasText: "Corner C: Location permission was refused." })).toBeVisible();
  await row("C").getByRole("button", { name: "Measure here" }).click();
  await fail(await lastWatch(), 3, "Timeout expired");
  await expect(page.getByRole("alert").filter({ hasText: "Corner C: No location (Timeout expired)." })).toBeVisible();
  await expect(page.getByLabel("Corner C latitude")).toHaveValue("");

  // A method switch cancels it.
  await row("D").getByRole("button", { name: "Measure here" }).click();
  const fourth = await lastWatch();
  await page.getByText("Corner A and bearing by hand").click();
  expect(await cleared()).toContain(fourth);
  await fixes(fourth, 10, 10);
  await page.getByText("From measured corners").click();
  await expect(page.getByLabel("Corner D latitude")).toHaveValue("");

  // Leaving the page cancels it.
  await row("D").getByRole("button", { name: "Measure here" }).click();
  const fifth = await lastWatch();
  await page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: venue.name }).click();
  await expect(page).toHaveURL(new RegExp(`/venues/${venue.id}$`));
  await expect.poll(cleared).toContain(fifth);
});

test("typing stays in its box; a pasted pair fills both boxes in either method; one decimal rule everywhere (#140)", async ({ page }) => {
  test.setTimeout(90_000);
  const { field } = await venueWithField(page, "typing", { kind: "custom", lengthM: 50, widthM: 30 });
  await page.goto(`/fields/${field.id}`);
  const lat = page.getByLabel("Corner A latitude");
  const lon = page.getByLabel("Corner A longitude");
  // Key by key, with a longitude already there.
  await lon.fill("-95.6");
  await lat.pressSequentially("39,1");
  await expect(lat).toHaveValue("39,1");
  await expect(lon).toHaveValue("-95.6");
  await lat.pressSequentially("23");
  await expect(lat).toHaveValue("39,123");
  await expect(lon).toHaveValue("-95.6");
  await page.getByLabel("Corner B latitude").fill("39.1");
  await page.getByLabel("Corner B longitude").fill("-95.5994");
  await page.getByRole("button", { name: "Check fit" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Corner A latitude: use a point for decimals" })).toBeVisible();
  // Correcting it is ordinary typing.
  await lat.fill("39.1°");
  await expect(lon).toHaveValue("-95.6");

  // A pasted pair fills both boxes, from either box.
  await paste(page.getByLabel("Corner C latitude"), "39.0997, -95.5994");
  await expect(page.getByLabel("Corner C latitude")).toHaveValue("39.0997");
  await expect(page.getByLabel("Corner C longitude")).toHaveValue("-95.5994");
  await paste(page.getByLabel("Corner D longitude"), "39.0997° -95.6°");
  await expect(page.getByLabel("Corner D latitude")).toHaveValue("39.0997");
  await expect(page.getByLabel("Corner D longitude")).toHaveValue("-95.6");
  // A malformed or ambiguous pair changes nothing.
  for (const [text, why] of [["95, 39", "−90 to 90"], ["39.1, -195.6", "−180 to 180"], ["39,1", "decimal comma or a pair"], ["39 6 15", "Not a latitude, longitude pair"]] as const) {
    await paste(page.getByLabel("Corner C latitude"), text);
    await expect(page.getByRole("alert").filter({ hasText: why })).toBeVisible();
    await expect(page.getByLabel("Corner C latitude")).toHaveValue("39.0997");
    await expect(page.getByLabel("Corner C longitude")).toHaveValue("-95.5994");
  }
  // Signed decimals and degree signs are accepted.
  await page.getByRole("button", { name: "Check fit" }).click();
  await expect(page.getByTestId("calibration-preview")).toBeVisible();

  // By hand: the same paste and the same rule.
  await page.getByText("Corner A and bearing by hand").click();
  await paste(page.getByLabel("Corner A latitude"), "39.1, -95.6");
  await expect(page.locator("#manual-lat")).toHaveValue("39.1");
  await expect(page.locator("#manual-lon")).toHaveValue("-95.6");
  await page.getByLabel("Bearing of the length (° true)").fill("90°");
  await page.getByRole("button", { name: "Check fit" }).click();
  await expect(page.getByTestId("calibration-preview")).toContainText("Entered by hand");
  await page.locator("#manual-lat").fill("91");
  await page.getByRole("button", { name: "Check fit" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Corner A latitude: −90 to 90 degrees" })).toBeVisible();
  await page.locator("#manual-lat").fill("39,1");
  await page.getByRole("button", { name: "Check fit" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "use a point for decimals" })).toBeVisible();
});

/** Calibrates a field by hand through the API (a synthetic venue: synthetic source). */
async function calibrateByHand(page: Page, field: { id: string; calibrationRevision: number }, bearingDeg: number, synthetic = true) {
  const r = await page.request.put(`/v1/fields/${field.id}/calibration`, {
    headers: bearer(),
    data: { method: "manual", originLat: PITCH_CAL.originLat, originLon: PITCH_CAL.originLon, bearingDeg, source: synthetic ? "synthetic" : "map", expectedRevision: field.calibrationRevision },
  });
  expect(r.status()).toBe(200);
  return ((await r.json()) as { field: { calibrationRevision: number } }).field;
}

test("both start forms: a failed field list can be retried; a field deleted after choosing keeps the draft and is never replaced by the demo field (#141)", async ({ page }) => {
  test.setTimeout(120_000);
  const { field, stamp } = await venueWithField(page, "start forms", { kind: "american_football" }, true);
  const cal = await calibrateByHand(page, field, 90);
  const list = (u: URL) => u.pathname === "/v1/fields";

  // A failing list: an actionable error, then Retry restores the choices.
  await page.route(list, (route) => route.fulfill({ status: 503, body: "" }));
  await page.goto("/");
  await expect(page.getByTestId("field-picker-error")).toContainText("could not be loaded");
  // With the list failed, the state hint is empty (so not ":visible"): read it in the picker the visible error belongs to.
  const picker = page.getByTestId("field-picker-error").locator("xpath=..");
  await expect(picker.locator('[data-testid="field-picker-state"]')).toHaveAttribute("data-state", "error");
  await expect(picker.locator('[data-testid="field-picker-state"]')).not.toContainText("No calibrated venue fields yet");
  await page.unroute(list);
  await page.getByTestId("field-picker-error").getByRole("button", { name: "Retry" }).click();
  await expect(page.locator(`#session-field option[value="${field.id}"]`)).toHaveCount(1);
  await expect(page.getByTestId("field-picker-error")).toHaveCount(0);

  // Chosen, then deleted elsewhere: the start is refused, the name and choice stay, the field is flagged.
  await page.locator("#session-name").fill(`Kept name ${stamp}`);
  await page.locator("#session-field").selectOption(field.id);
  expect((await page.request.delete(`/v1/fields/${field.id}?revision=${cal.calibrationRevision}`, { headers: bearer() })).status()).toBe(204);
  await page.getByRole("button", { name: "Start session" }).click();
  await expect(page.getByTestId("start-error")).toBeVisible();
  await expect(page.locator("#session-name")).toHaveValue(`Kept name ${stamp}`);
  await expect(page.locator("#session-field")).toHaveValue(field.id);
  await expect(page.getByTestId("field-picker-unavailable")).toBeVisible();
  await expect(page.locator("#session-field option:checked")).toHaveText(/^Unavailable: /);
  // Pressing Start again does not start anything (in particular not on the demo field).
  const before = page.url();
  await page.getByRole("button", { name: "Start session" }).click();
  await wait(1000);
  expect(page.url()).toBe(before);
  const sessions = (await (await page.request.get("/v1/sessions")).json()) as { sessions: { name: string }[] };
  expect(sessions.sessions.some((s) => s.name === `Kept name ${stamp}`)).toBe(false);

  // The season form, the same way.
  const post = async (path: string, data: unknown) => (await page.request.post(path, { headers: bearer(), data })).json();
  const second = await venueWithField(page, "season form", { kind: "american_football" }, true);
  const cal2 = await calibrateByHand(page, second.field, 120);
  const team = await post("/v1/teams", { name: `E2E picker ${stamp}`, level: null, synthetic: true });
  const season = await post(`/v1/teams/${team.id}/seasons`, { name: "Fall", startsOn: "2026-08-10", endsOn: null });
  await page.route(list, (route) => route.fulfill({ status: 503, body: "" }));
  await page.goto(`/seasons/${season.id}`);
  await expect(page.getByTestId("field-picker-error")).toBeVisible();
  await page.unroute(list);
  await page.getByTestId("field-picker-error").getByRole("button", { name: "Retry" }).click();
  await page.getByLabel("Name (optional)").fill(`Season kept ${stamp}`);
  await page.locator("#start-field").selectOption(second.field.id);
  expect((await page.request.delete(`/v1/fields/${second.field.id}?revision=${cal2.calibrationRevision}`, { headers: bearer() })).status()).toBe(204);
  await page.getByRole("button", { name: "Start practice" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "no longer exists" })).toBeVisible();
  await expect(page.getByLabel("Name (optional)")).toHaveValue(`Season kept ${stamp}`);
  await expect(page.locator("#start-field")).toHaveValue(second.field.id);
  await expect(page.getByTestId("field-picker-unavailable")).toBeVisible();
  await page.getByRole("button", { name: "Start practice" }).click();
  await wait(1000);
  await expect(page).toHaveURL(new RegExp(`/seasons/${season.id}$`));
  const sheet = (await (await page.request.get(`/v1/seasons/${season.id}`)).json()) as { sessions: unknown[] };
  expect(sheet.sessions).toHaveLength(0);
});

test("fields with confusable venue and field names are told apart and start on the chosen calibration (#142)", async ({ page }) => {
  test.setTimeout(120_000);
  const stamp = Date.now().toString(36);
  const post = async (path: string, data: unknown) => {
    const r = await page.request.post(path, { headers: bearer(), data });
    expect(r.status(), path).toBe(201);
    return r.json();
  };
  // Venue "Choice" with field "Side · Main", and venue "Choice · Side" with field "Main": once both read "Choice · Side · Main (synthetic)".
  const v1 = await post("/v1/venues", { name: `Choice ${stamp}`, notes: null, synthetic: true });
  const f1 = await post(`/v1/venues/${v1.id}/fields`, { name: "Side · Main (synthetic)", kind: "american_football" });
  const v2 = await post("/v1/venues", { name: `Choice ${stamp} · Side`, notes: null, synthetic: true });
  const f2 = await post(`/v1/venues/${v2.id}/fields`, { name: "Main (synthetic)", kind: "american_football" });
  await calibrateByHand(page, f1, 90);
  await calibrateByHand(page, f2, 120);
  for (const [f, bearing] of [[f1, 90], [f2, 120]] as const) {
    await page.goto("/");
    const options = page.locator("#session-field option");
    await expect(page.locator(`#session-field option[value="${f1.id}"]`)).toHaveCount(1);
    const texts = await options.allTextContents();
    expect(new Set(texts).size).toBe(texts.length);
    const t1 = (await page.locator(`#session-field option[value="${f1.id}"]`).textContent())!;
    const t2 = (await page.locator(`#session-field option[value="${f2.id}"]`).textContent())!;
    expect(t1).toBe(`“Side · Main (synthetic)” at “Choice ${stamp}” — synthetic venue`);
    expect(t2).toBe(`“Main (synthetic)” at “Choice ${stamp} · Side” — synthetic venue`);
    // Grouped by venue, and reachable by their own accessible names.
    await expect(page.locator(`#session-field optgroup[label="Venue: Choice ${stamp} (synthetic venue)"] option`)).toHaveText([t1]);
    await expect(page.getByRole("option", { name: t2, exact: true })).toHaveCount(1);
    await page.locator("#session-name").fill(`Confusable ${bearing} ${stamp}`);
    await page.locator("#session-field").selectOption({ label: f === f1 ? t1 : t2 });
    await page.getByRole("button", { name: "Start session" }).click();
    await expect(page).toHaveURL(/\/sessions\/ses_/);
    const sessionId = page.url().split("/sessions/")[1]!.split(/[/?#]/)[0]!;
    const s = (await (await page.request.get(`/v1/sessions/${sessionId}`)).json()).session;
    expect(s.venueField.id).toBe(f.id);
    expect(s.field.bearingDeg).toBeCloseTo(bearing, 6);
  }
});

test("the plan's scale and the corner key fit every supported field size and bearing (#144)", async ({ browser, page }) => {
  test.setTimeout(180_000);
  const sizes = [
    { kind: "custom", lengthM: 10, widthM: 10 },
    { kind: "custom", lengthM: 10, widthM: 300 },
    { kind: "custom", lengthM: 300, widthM: 10 },
    { kind: "american_football" },
  ];
  const made: { id: string; label: string }[] = [];
  for (const [i, size] of sizes.entries()) {
    const { field } = await venueWithField(page, `plan ${i}`, size, true);
    let f = field;
    for (const bearing of [0, 45, 300]) {
      f = { ...f, ...(await calibrateByHand(page, f, bearing)) };
      const ctxs = [{ width: 1366, height: 768 }, { width: 390, height: 844 }];
      for (const viewport of ctxs) {
        const ctx = await browser.newContext({ viewport });
        const p = await ctx.newPage();
        await p.goto(`/fields/${field.id}`);
        await expect(p.getByTestId("field-plan").first()).toBeVisible({ timeout: 20_000 });
        const m = await p.evaluate(() => {
          const svg = document.querySelector<SVGSVGElement>('[data-testid="field-plan"]')!;
          const scale = svg.querySelector<SVGGElement>('[data-testid="plan-scale"]')!;
          const line = scale.querySelector("line")!;
          const box = (el: Element) => el.getBoundingClientRect().toJSON() as DOMRect;
          const key = document.querySelector<SVGSVGElement>('[data-testid="corner-key"]')!;
          return {
            plan: box(svg),
            scale: box(scale),
            text: scale.querySelector("text")!.textContent,
            metres: Number(scale.dataset.metres),
            lineUnits: Number(line.getAttribute("x2")) - Number(line.getAttribute("x1")),
            key: box(key),
            labels: Array.from(key.querySelectorAll("text")).map((t) => box(t)),
          };
        });
        const label = `${JSON.stringify(size)} at ${bearing}° in ${viewport.width}`;
        const inside = (a: DOMRect, b: DOMRect) => a.left >= b.left - 1 && a.right <= b.right + 1 && a.top >= b.top - 1 && a.bottom <= b.bottom + 1;
        expect(inside(m.scale, m.plan), `scale inside plan: ${label}`).toBe(true);
        expect(m.text, label).toBe(`${m.metres} m`);
        expect(m.lineUnits, label).toBe(m.metres); // the plan's units are metres
        expect(m.plan.right, label).toBeLessThanOrEqual(viewport.width);
        expect(m.plan.height, label).toBeLessThanOrEqual(28 * 16 + 2);
        expect(m.key.height, label).toBeLessThanOrEqual(161);
        expect(m.key.width, label).toBeLessThanOrEqual(193);
        expect(m.labels).toHaveLength(4);
        for (const l of m.labels) expect(inside(l, m.key), `corner label inside key: ${label}`).toBe(true);
        await ctx.close();
      }
    }
    made.push({ id: field.id, label: JSON.stringify(size) });
  }
  expect(made).toHaveLength(4);
});
