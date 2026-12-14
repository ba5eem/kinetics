import { expect, test } from "./auth";
import { CORNERS, cornerXY, fieldToGeo, type FieldCalibration } from "@kinetics/field";

/**
 * P07-M03 in the browser: venues and fields, calibration from measured corners (with the fit check and a
 * swapped-corner warning) and by hand, and a session started on a venue's field. The fit itself is tested
 * against GeographicLib in packages/field; organization isolation in apps/server/test.
 */

/** A fictional place for this test's synthetic pitch. */
const PITCH_CAL: FieldCalibration = { originLat: 38.95, originLon: -95.25, bearingDeg: 20 };
const PITCH = { lengthM: 105, widthM: 68 };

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
  await expect(page.getByTestId("field-facts")).toContainText("calibrate it before sessions can use it");
  const geo = Object.fromEntries(CORNERS.map((c) => [c, fieldToGeo(cornerXY(c, PITCH), PITCH_CAL)]));
  for (const c of CORNERS) await page.getByLabel(`Corner ${c} latitude`).fill(`${geo[c]!.lat.toFixed(7)}, ${geo[c]!.lon.toFixed(7)}`);
  await expect(page.getByLabel("Corner B longitude")).toHaveValue(geo.B!.lon.toFixed(7));

  // Swapped B and D: the check says so before anything is saved.
  await page.getByLabel("Corner B latitude").fill(`${geo.D!.lat.toFixed(7)}, ${geo.D!.lon.toFixed(7)}`);
  await page.getByLabel("Corner D latitude").fill(`${geo.B!.lat.toFixed(7)}, ${geo.B!.lon.toFixed(7)}`);
  await page.getByRole("button", { name: "Check fit" }).click();
  await expect(page.getByTestId("calibration-preview")).toContainText("Check the corners");
  await expect(page.getByTestId("field-facts")).toContainText("calibrate it before");

  // Put them right, check, save.
  await page.getByLabel("Corner B latitude").fill(`${geo.B!.lat.toFixed(7)}, ${geo.B!.lon.toFixed(7)}`);
  await page.getByLabel("Corner D latitude").fill(`${geo.D!.lat.toFixed(7)}, ${geo.D!.lon.toFixed(7)}`);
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
  const option = page.locator("#session-field option").filter({ hasText: `${demoName} · Main field` }).first();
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
  for (const c of ["A", "C", "D"] as const) await page.getByLabel(`Corner ${c} latitude`).fill(`${geo[c]!.lat.toFixed(7)}, ${geo[c]!.lon.toFixed(7)}`);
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
