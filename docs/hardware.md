# Affordable hardware for Kinetics (P08-M06)

_Research first checked 2026-12-13 (P08-M06, D-050 Accepted by the owner 2026-12-13; no purchase approved). Revised 2026-12-14 for audit findings #253–#267 (P08-R01): sources re-opened on 2026-12-14 are dated as such. No device has been bought or handled. Nothing here is an endorsement; there are no affiliate links._

Cyclebyte builds software, not hardware (CLAUDE.md). This page lists off-the-shelf devices a school could already own or buy, what Kinetics can read from them, and how sure we are. Prices are prices seen on the named page on the stated date; they change, and they are not a quote. **No purchase has been approved**; the test proposal in §6 needs separate owner approval before anything is bought.

## How to read this page

**Verification status** (one per device):

| Status | Meaning |
|---|---|
| Physically verified | Tested by the project with the real device. **No device has this status.** |
| Simulator tested | The software path is tested with a simulated device. This is never a property of a physical model: the simulated strap (`simulated.hrs`) is not any product below. **No listed product has this status.** |
| Documented candidate | A manufacturer document for **this model** names the open protocol Kinetics reads (for heart rate: the Bluetooth **Heart Rate Service**, 0x180D). Expected to work; untested. |
| Unknown (lead) | The maker says only "Bluetooth", "Bluetooth Smart" or lists third-party apps. Promising, but the standard service is not established. The first step of any test (§6) answers it: the Kinetics strap list shows only devices that advertise 0x180D. |
| Experimental | Could work with extra software or set-up; not a recommended path. |
| Unsupported | No open way for Kinetics to get the data (closed app or cloud, or a radio the iPhone lacks). |
| Unknown | Not enough documentation found. |

**Source strength:** "page" = the manufacturer's page, manual or data sheet was opened and read; "spot-checked" = a second, independent read confirmed the figure; "summary only" = the fact came from a search-result summary because the page did not load — treat as weak; "estimate" = our own arithmetic or currency conversion, shown with its inputs. A claim with no recoverable source is marked **not confirmed**.

**Catalog counts** (reproduce by counting the rows of §2–§3; see the checklist in §9):

| Category | Specific products | Vendor-level or generic entries (not counted as products) |
|---|---|---|
| Heart-rate sensors (§2) | 13 | 1 generic exclusion (ANT+-only sensors) |
| Bluetooth GPS receivers (§3.1) | 4 | — |
| Team tracking systems (§3.2) | 5 | 1 vendor family (Kinexon) |
| Open GPS / RTK hardware (§3.3) | 5 | — |
| **Total** | **27** | **2** |

Of the 13 heart-rate sensors, 3 are documented candidates (all Polar), 8 are Unknown (lead), and 2 are Unknown (no manufacturer page). Prices: 21 of the 27 products have a dated numeric price or fee (11 heart-rate, 3 receivers, 3 team systems, 4 open GPS); for Catapult One that is a membership fee only, and two prices are in non-USD currencies (Decathlon, ArduSimple). 6 have none: Wahoo TICKR (2020), Magene H64, Bad Elf GPS Pro+ (discontinued), Polar Team Pro, Hudl Titan, Emlid Reach RX (discontinued). Every product has a status; most rates and accuracy figures are documented unknowns (§2.1, §3, §4.2). Unknown is written as unknown, never as a number.

## 1. What Kinetics can read today

Reviewed against the code at commit 052e36a (2026-12-14).

- **Heart rate:** any strap or arm band that advertises and implements the Bluetooth SIG **Heart Rate Service** (0x180D) and notifies the Heart Rate Measurement characteristic (0x2A37). The iOS scan asks only for devices advertising 0x180D (`ios/KineticsAthlete/App/Platform/StrapRadio.swift`, `scanForPeripherals(withServices: [heartRateService])`). Battery (0x180F) and Device Information (0x180A) are read if present and are optional (P08-M05, D-049). The path is tested in the iOS Simulator with a simulated strap only. One strap is connected at a time; choosing another disconnects the first (`HeartRateStrap.choose`).
- **Position:** the iPhone's own Core Location fix (P08-M03). Core Location can also deliver fixes from an external accessory, marked by `CLLocationSourceInformation.isProducedByAccessory` (iOS 15+; Apple developer documentation — the page renders by script and its text could not be re-read on 2026-12-13). Kinetics labels every position `ios.corelocation` and does not yet record that flag.
- **Not readable:** ANT+ (iPhone has no ANT+ radio), vendor-proprietary Bluetooth services (for example Polar's PMD service that carries H10 ECG), vendor clouds.

### 1.1 From strap notification to what is stored (heart rate)

1. **Device:** the strap measures internally (ECG or optical) at a rate the maker may or may not publish (§2.1).
2. **Notification:** the strap sends 0x2A37 notifications. Their cadence is set by the strap's firmware; for most models it is not published.
3. **Decoding (KineticsCore `HeartRateMeasurement.parse`):** bpm, the skin-contact flags, energy expended and RR intervals are decoded. RR intervals are used only to set a capability flag (`capabilities.rrIntervals`); they are **not displayed, not stored and not sent**. Energy expended is not displayed or stored.
4. **On screen (`StrapText`, `StrapViews.swift`):** the athlete sees one status line — bpm, or "No skin contact", "No reading for N s", "Reading out of range" — and a details line with body location, strap battery, maker and model where the strap reports them. **There is no RR-interval or HRV display.**
5. **Stored:** a heart-rate value is attached to a recorded position sample (§1.2), so at most about one per second, only if the latest notification is at most 3 s old, contact is not reported missing, and the value is 20–260 bpm; otherwise it is `null`. The sample carries `source.hr = "ble.hrs"` (or `simulated.hrs`). Nothing else from the strap is stored.

### 1.2 Position rate: what the receiver gives versus what Kinetics keeps

Several limits apply in turn; the lowest wins:

| Stage | Limit | Source |
|---|---|---|
| Receiver | The model's maximum navigation rate (e.g. 10 Hz for Garmin GLO 2, per its manual) | §3 tables |
| Transport | What the receiver sends over Bluetooth (e.g. SparkFun RTK products send NMEA over Bluetooth SPP at 4 Hz) | §3.3 |
| iOS | Whether and how fast Core Location passes accessory fixes to apps — **unknown for every listed receiver**; Garmin's manual says "not all mobile devices support a 10 Hz update rate" | §3.1 |
| Kinetics recording | `RecordingEngine.Config.minSampleInterval = 1` s; a fix is thinned when it comes less than `minSampleInterval − 0.05` s (0.95 s) after the last recorded fix (`ios/KineticsCore/Sources/KineticsCore/RecordingEngine.swift`, `ingest`) | code, commit 052e36a |

**Worked example** (unchanged client, an ideal 10 Hz accessory feed reaching the app): fixes at 0.0, 0.1, … 0.9, 1.0, 1.1 … s. 0.0 is recorded; 0.1–0.9 are thinned (less than 0.95 s after 0.0); 1.0 is recorded; 1.1–1.9 are thinned; 2.0 is recorded. **The stored trajectory stays at about 1 Hz.** A faster receiver could only change *which* fix is kept and its precision, not the temporal resolution. Raising the rate would need a separate, approved change to the client and the declared `expectedIntervalS`. No receiver figure on this page is measured Kinetics throughput.

## 2. Heart-rate sensors

Prices: manufacturer store, USD, read 2026-12-13 unless stated. "Bluetooth wording" quotes the manufacturer; only a statement that names the Heart Rate Service makes a model a documented candidate.

| Device | Type | Price (USD) | Bluetooth wording (manufacturer) | Simultaneous Bluetooth | RR / HRV claim | Battery level over Bluetooth | Battery | Water | Status |
|---|---|---|---|---|---|---|---|---|---|
| **Polar H10** | Chest strap (ECG) | $104.95 regular, polar.com, sensor + Pro Strap (spot-checked 2026-12-14) | Manual: "Bluetooth® Heart Rate Service" (spot-checked 2026-12-14) | 2 (manual) | RR: yes (Polar SDK docs) | Not listed in the manual | CR2025, 400 h | WR30 | **Documented candidate** |
| **Polar H9** | Chest strap (ECG) | $69.90, polar.com (page, 2026-12-14) | Manual: "Bluetooth® Heart Rate Service" (page, 2026-12-14); product page says "Bluetooth® LE" | Not stated; comparison table shows no "Dual Bluetooth" | RR: yes (Polar SDK docs) | Not stated | CR2025, 400 h (manual) | WR30 | **Documented candidate** |
| **Polar Verity Sense** | Optical arm band | $104.95, polar.com (page, 2026-12-14) | Manual: "HRS (Heart Rate Service)", "BAS (Battery Service)", "DIS (Device Information Service)" (spot-checked 2026-12-14) | 2 (page: "2 simultaneous Bluetooth channels") | RR not over the standard service; PPI only via Polar SDK | **Yes** (Battery Service) | Rechargeable, 30 h | 50 m | **Documented candidate** — see §2.2 caveats |
| Garmin HRM 200 | Chest strap (ECG) | $79.99, garmin.com (page data 2026-12-13; the 2026-12-14 re-read showed no price — not confirmed) | Manual: "secure and open connection types"; open is "recommended for Bluetooth pairing with third-party smartwatches, tablets, or fitness equipment". Service not named | 3 (page 2026-12-13; not spot-checked) | Not stated over Bluetooth | Not stated | CR2032 | 3 ATM | Unknown (lead) — see §2.3 on pairing modes |
| Wahoo TRACKR Heart Rate | Chest strap | $99.99, wahoofitness.com (page, 2026-12-14) | "Bluetooth and ANT+, up to 3 simultaneous Bluetooth connections"; "Syncs with Apple Watch, Strava, …" | 3 (page) | "HRV with a compatible app" | Not stated | Rechargeable, >100 h | IPX7 | Unknown (lead) |
| Wahoo TICKR FIT | Optical arm band | $89.99, wahoofitness.com (spot-checked 2026-12-14) | "Bluetooth and ANT+, one Bluetooth connection" | **1** per specs and FAQ; the page's comparison list says 3 — page inconsistent | Not stated | Not stated | Rechargeable, 30 h | IPX7 | Unknown (lead) — if it allows one connection, it cannot share with a watch while Kinetics is connected |
| CooSpo H6 | Chest strap | $35.09 sale, $43.89 regular, coospo.com, sensor + strap (spot-checked 2026-12-14) | "compatible with the standard ANT+ protocol and Bluetooth connection mode"; lists third-party apps (Wahoo Fitness, Strava, Zwift, …) | Not stated | "HRV" label in spec table, no value | Not stated | CR2032; page says 300 h in specs and 400 h in comparison data — inconsistent | IP67 | Unknown (lead) — shortlisted for the test, see §6 |
| CooSpo H808S | Chest strap | $40.59 sale, $54.89 regular, coospo.com (page, 2026-12-14) | "Bluetooth & ANT+"; lists third-party apps | Not stated | "HRV: Yes" | Not stated | CR2032, 300 h | Not stated on 2026-12-14 (IP67 recorded 2026-12-13) | Unknown (lead) |
| CooSpo HW807 | Optical arm band | $50.49 sale, $65.89 regular, coospo.com (page, 2026-12-14) | "Bluetooth5.0, ANT+"; FAQ (all CooSpo belts) "standard ANT+ protocol and Bluetooth connection" | Not stated | "HRV: Yes" | Not stated | Rechargeable, 15–20 h | IP67 | Unknown (lead) |
| Scosche Rhythm+ 2.0 | Optical arm band | $49.99 sale, $89.99 regular, scosche.com (page, 2026-12-14) | "Works with All Bluetooth Smart™ and ANT+ enabled devices" | Not stated by Scosche | "HRV mode" (not described as standard-service RR) | Not stated | 24 h | Page inconsistent (IP67 / IP68) | Unknown (lead) |
| Decathlon HRM belt (ref 8801209) | Chest strap | $39.99 on decathlon.ca, **currency code not shown (likely CAD)**; no USD price found (page, 2026-12-14) | "Bluetooth Smart (4.0) and ANT+"; lists iOS apps | Not stated | Not stated | Not stated | CR2032 | 1 ATM (splash) | Unknown (lead) |
| Wahoo TICKR (2020) | Chest strap | Not found — the US store now redirects to TRACKR | — | — | — | — | — | — | Unknown |
| Magene H64 | Chest strap | Not found — no manufacturer page located | **Not confirmed** (no traceable source) | — | — | — | — | — | Unknown |
| _Generic: any ANT+-only sensor_ | — | — | — | — | — | — | — | — | Unsupported (no ANT+ on iPhone) |

### 2.1 Rates and measurements per model

"Device" = what the maker or its SDK documentation says the device produces. "Standard-service delivery" = the 0x2A37 notification cadence an app receives; **no manufacturer publishes it as a measured iPhone rate**. "Kinetics records" is the same for every model (§1.1): bpm, at most about one per recorded position sample, with source `ble.hrs`.

| Device | Internal sampling (maker) | Vendor SDK / proprietary outputs (not read by Kinetics) | Standard-service delivery | Source |
|---|---|---|---|---|
| Polar H10 | Not stated | HR (bpm) and RR (ms) at 1 Hz; ECG in µV at 130 Hz; accelerometer 25/50/100/200 Hz, mG — via the Polar BLE SDK / PMD service | Unknown (the SDK's 1 Hz figure is an SDK output, not a measured iPhone delivery rate) | Polar BLE SDK `documentation/products/PolarH10.md` (page, 2026-12-14). **Kinetics does not read ECG or accelerometer data.** |
| Polar H9 | Not stated | HR (bpm) and RR (ms), no rate stated; "doesn't support any streaming over BLE Polar Measurement Data (PMD) service" | Unknown | Polar BLE SDK `PolarH9.md` (page, 2026-12-14) |
| Polar Verity Sense | Not stated for HR | PPG 28/44/55 Hz (also 135/176 Hz online) in SDK mode; accelerometer 52 Hz; PPI. With PPI recording enabled, "HR is only updated every 5 seconds" | Unknown | Polar BLE SDK `PolarVeritySense.md` (page, 2026-12-14). Kinetics never enables PPI recording |
| Garmin HRM 200, Wahoo TRACKR, TICKR FIT, CooSpo H6, H808S, HW807, Scosche Rhythm+ 2.0, Decathlon belt | Not stated | Not stated | Unknown | Pages and manual listed in §8 (2026-12-14) |
| Wahoo TICKR (2020), Magene H64 | Unknown | Unknown | Unknown | No manufacturer page |

Kinetics treats a notification older than 3 s as no reading (`HeartRateStrap.Config.staleAfter`). Whether each strap notifies often enough is one of the things the §6 test would observe; it is not known today.

### 2.2 Polar Verity Sense: wear and motion caveats

Polar's own SDK documentation ("Important considerations", `PolarVeritySense.md`, read 2026-12-14) warns:
- "it might be possible for the device to output a heart rate that is not 0 even the device is not worn" — stated without restriction to a mode.
- "Skin contact detection is very unreliable in Polar Verity Sense"; PPI skin-contact flags should not be trusted.
- In the PPI warning: "When PPI recording is enabled, HR is only updated every 5 seconds", and "If movement is detected, the heart rate is fixed to the last reliable value". The second sentence is placed in the PPI warning; the page does not say whether it also applies without PPI.

What this means for Kinetics: Kinetics accepts an in-range bpm unless the strap reports contact as missing (`HeartRateMeasurement.usableBPM`). With Verity Sense, a plausible number therefore cannot confirm that the band is worn or that the value is fresh. Kinetics does not enable PPI, so the 5 s and held-value behaviour is documented for a mode Kinetics does not use; their effect on the ordinary 0x180D path is **untested**. The Polar OH1 study in §4 concerns a different model and does not describe Verity Sense in Kinetics. A future approved adult, non-contact test should include removal, movement and recovery checks (§6).

### 2.3 Garmin HRM 200: pairing modes

From the HRM 200 owner's manual (PDF, read 2026-12-14): the strap "supports both secure and open connections types". "The secure Bluetooth connection type is encrypted and authenticated"; Garmin lists the devices that support it. "The open connection type is also recommended for Bluetooth pairing with third-party smartwatches, tablets, or fitness equipment." Pressing the button twice quickly toggles between them (the LED flashes twice every 5 s for secure, three times for open). The manual's troubleshooting table suggests switching to open after a connection error.

- **Scope:** this applies to the HRM 200 only. Nothing here is evidence about other Garmin straps.
- **Tradeoff:** the manual describes only the secure type as encrypted and authenticated; it does not say what protection the open type has or who else can connect to it. A reader should assume open mode offers less protection than secure mode.
- **Unknown for Kinetics:** whether the HRM 200 appears in Kinetics in secure mode, and whether open mode is needed at all, are **untested**.
- **Choice:** keep the current mode by default. Only if the strap does not appear in Kinetics might a school decide to switch to open mode for the session, and it can switch back to secure afterwards with the same double press — or decline to use this strap with Kinetics.

### 2.4 What this means for Kinetics

- Three models (Polar H10, H9, Verity Sense) have a manufacturer statement naming the Heart Rate Service. The other eight named Bluetooth models are leads: their makers' wording ("Bluetooth", "Bluetooth Smart", app lists) does not establish the 0x180D path Kinetics uses, and does not prove them incompatible either.
- Battery level over Bluetooth is documented only for Polar Verity Sense. The app already treats battery as optional; for most straps it will show nothing.
- RR intervals are documented for Polar H10 and H9 (via Polar's SDK documentation). Kinetics decodes RR intervals only to note that a strap sends them; it does not display, store or send them (D-049).
- Until a strap is tested, "works" is an expectation, not a fact.

## 3. Positioning hardware

### 3.1 External Bluetooth GPS receivers for iPhone

| Device | Price (USD) | Systems | Receiver rate (maker) | Stated accuracy | How iPhone gets the data | Status |
|---|---|---|---|---|---|---|
| Garmin GLO 2 | $119.99, garmin.com (summary only, 2026-12-13) | GPS + GLONASS, WAAS | Manual: "10 Hz, but not all mobile devices support a 10 Hz update rate" (page, 2026-12-14). A search summary attributes "iOS devices will not support a 10 Hz update rate" to Garmin (summary only) | 3 m (summary only) | Pairs with iPhone; mechanism not documented. Likely through Core Location as an accessory (inference) | Experimental |
| Bad Elf Flex Mini (Standard) | $499.99 (summary only, 2026-12-13) | GPS, GLONASS, BeiDou, Galileo, QZSS, SBAS (page) | 1 Hz default (page). A higher rate is **not confirmed** (the earlier "blog says 10 Hz" had no recoverable source and is withdrawn) | 1.5–2 m with SBAS (page) | Works with "location-aware apps on iOS" (page); an open-source SDK (BSD) exists for raw data | Experimental — not affordable per athlete |
| Dual XGPS160 | $169.99 at Pilot Mall, **out of stock** (page, 2026-12-13) | GPS + GLONASS, WAAS | 10 Hz (page) | Not stated | Not documented on the page | Unknown |
| Bad Elf GPS Pro+ | Discontinued; no price | — | — | — | — | Unknown |

Notes:
- If a receiver feeds Core Location, Kinetics could use its fixes without new code, but would still keep about one per second (§1.2), and does not yet record the accessory flag as provenance. Whether that gives better positions than the phone's own receiver on a sports field is **unmeasured**.
- One user report describes iOS switching between the external and internal receiver (summary only; Esri community thread). That would make provenance per reading essential.
- These receivers are hard plastic boxes; they are not designed to be worn in sport.

### 3.2 Team tracking systems

All five are closed systems. "Vendor live" = live view in the vendor's own app; "third-party live" = a documented live interface another app such as Kinetics could read; "post-session" = export or API after the session. Kinetics has **no confirmed live feed** from any of them.

| Manufacturer and product | Cost (as published) | Measurements and rate | Radio / gateway | Vendor live | Third-party live | Post-session | Accuracy evidence | Status |
|---|---|---|---|---|---|---|---|---|
| STATSports APEX Athlete Series | Hardware: $299.99, from $239.99 each for 3+ (summary only, 2026-12-13); EU shop: €220 sale / €280 regular "Academy" pack, "No Subscription" (page, 2026-12-14). One-time hardware price; EUR and USD not comparable without conversion | GNSS 10 Hz, accelerometer 100 Hz, gyroscope 100 Hz, magnetometer 10 Hz (summary only, 2026-12-14) | Bluetooth to a phone app (summary only); no gateway documented | "Live Data through phone app" (summary only) | None documented | Vendor app | Related device only (§4: Beato 2018 tested APEX 10 Hz and 18 Hz units, not the Athlete Series as priced) | Unsupported |
| Catapult One | Pod price not published; **membership** $14.99/month or $179.99/year, "required to record and sync" (page, 2026-12-13) — subscription, not hardware | 10 Hz GPS (summary only, 2026-12-14) | Phone app sync | Not live: support FAQ says data is seen after syncing (summary only) | None documented | Vendor cloud | None for this product found; Hoppe 2018 tested an older Catapult unit (MinimaxX S4), not Catapult One | Unsupported |
| Polar Team Pro (sensor + coach iPad app) | Not found (support page shows sold out / wait list — summary only) | Heart rate (chest strap), GNSS at 10 Hz, IMU (accelerometer, gyroscope, magnetometer) (Polar white paper, March 2022, page 2026-12-14) | Bluetooth to the coach's iPad, "range of up to 200 meters" (white paper); data then to Polar's web service | **Yes**, on the coach's iPad (white paper; `docs/architecture.md` [S11]) | None documented | **Documented REST API** (OAuth2) with per-player samples including position, speed, heart rate, RR (page, 2026-12-13) | Not mapped to an independent study here | Experimental — a future post-session import only |
| PlayerData EDGE (EDGE Air trackers) | SimpliFaster store, 2026-12-14 (page): "$195.00" (currency code not shown); "Pricing is annual, rather than a single payment covering both years"; "A two-year lease is required"; renewal is another two-year lease. Whether $195 is per unit is **not stated** on that page. **If** it is per unit per year, the minimum is $195 × 2 = **$390 per unit** over the lease (estimate), before a Live package (price not published; includes "one Connect Gateway for every 20 Live units") | Not stated | Gateway ("Connect Gateway") needed for live; "does not include a Connect Gateway" | Only with the Live package and gateway | None documented | Vendor platform; read-only access for 12 months after the subscription ends | None found | Unsupported |
| Hudl Titan | No price; contact sales; Hudl subscription required (page, 2026-12-13) | GPS; rate not stated (page, 2026-12-14) | Not stated | Not stated | None documented | Vendor platform | None found | Unsupported |

PlayerData's own page (`docs/architecture.md` [S10]) describes per-unit annual pricing; the SimpliFaster reseller offer above may be a different package and the two are not assumed identical.

**Excluded vendor family (not counted as a product):** Kinexon — a company offering a radio (UWB) local positioning system with fixed anchors, not a wearable pod; no specific product or price was identified. Studies have used its earlier KINEXON ONE LPS at 20 Hz (Hoppe 2018, §4). Unsupported.

Finding: none of the five team systems exposes live data through a documented open interface. These products conflict with Kinetics' no-lock-in principle and are listed so schools know why Kinetics does not integrate them.

### 3.3 Open GPS hardware (u-blox based)

Rates are maximum navigation update rates from the maker; they are not delivered rates, and none is physically verified.

| Product | Kind | Price (USD) | Rate | Accuracy (maker; conditions) | Notes | Status |
|---|---|---|---|---|---|---|
| SparkFun GNSS Receiver Breakout — MAX-M10S (Qwiic), SKU GPS-18037 | Bare board, no Bluetooth | $45.95, in stock (page, 2026-12-14) | "10Hz Max Update Rate" | "1.5m Horizontal Accuracy" | NMEA/UBX over I2C or UART; needs a builder | Experimental (hardware building is out of scope) |
| SparkFun GPS-RTK2 Board — ZED-F9P (Qwiic), SKU GPS-15136 | Bare board, no Bluetooth, no antenna or enclosure | $259.95, in stock (page, 2026-12-14) | Module ZED-F9P-02B per the linked data sheet (UBX-21023276 R03). Data sheet Table 2: with GPS+GLO+GAL+BDS, **RTK 8 Hz, PVT 10 Hz, RAW 20 Hz**; GPS only: RTK 20 Hz, PVT/RAW 25 Hz. SparkFun's page states "RTK - 20Hz", "PVT … 25Hz", which apply only with fewer constellations | RTK 0.01 m + 1 ppm CEP (data sheet; 1 km baseline, good antennas, 24 h static; depends on atmosphere, baseline, antenna, multipath and satellite visibility); PVT 1.5 m CEP | Needs a base station or correction service | Experimental |
| SparkFun RTK Facet, SKU GPS-19984 | Ready-made, IP53, open-source firmware, internal L1/L2 antenna | $739.95; page shows both "In stock" and "Backorder" (page, 2026-12-14) | ZED-F9P; firmware docs: "up to 20Hz with RTK enabled", **1 Hz in base mode**; NMEA over Bluetooth SPP sent at **4 Hz** | 0.010 m with RTK (page), requires corrections; 2.5 m without | Bluetooth Classic SPP, BLE or Wi-Fi/TCP. SparkFun: "Apple products do not support Bluetooth SPP"; iOS apps use BLE (SW Maps, "Generic NMEA (Bluetooth LE)") or TCP (QField, ArcGIS QuickCapture/Survey123). These are GIS apps; neither path feeds Core Location or Kinetics, and Kinetics support is **not claimed** | Experimental — survey tool, not a wearable |
| ArduSimple RTK Calibrated Surveyor kit | Ready-made kit | €444 (summary only, 2026-12-13; page refused access 2026-12-14); "$511" was our conversion (estimate) | per ZED-F9P (variant not identified) | Not confirmed | Bluetooth "to work with iOS" (summary only); needs corrections | Experimental |
| Emlid Reach RX | Ready-made RTK rover | Discontinued (page); no price | 5 Hz | — | — | Unknown |

Finding: open, centimetre-class positioning exists. Checked list prices run from **$259.95** (GPS-RTK2 bare board, excluding antenna, enclosure, battery and radio) to **$739.95** (RTK Facet, ready-made with antenna), USD on sparkfun.com, 2026-12-14; ArduSimple's kit (€444, summary only) sits between them. These exclude a correction service or base station. No $1,500 configuration was identified; the earlier "$500–$1,500" range is withdrawn. Centimetre accuracy needs RTK corrections and a short baseline; none is wearable. A plausible use is **surveying field corners** for P07-M03 calibration, not tracking athletes. That idea is untested.

## 4. Evidence on accuracy

### 4.1 Studies opened

| Study | Device actually tested | Finding | Population, activity, limits |
|---|---|---|---|
| Gilgen-Ammann et al., Eur J Appl Physiol 2019, doi:10.1007/s00421-019-04142-5 (abstract) | Polar H10 | RR signal quality 99.6 % overall vs 94.6 % for an ECG Holter | n = 10 adults; RR detection, not HR agreement |
| Schaffarczyk et al., Sensors 2022, doi:10.3390/s22176536 | Polar H10 | HR and RR agree closely with ECG; bias in a derived HRV index rises with intensity | n = 25 adults, cycling |
| Schweizer, Gilgen-Ammann, JMIR Cardio 2025, doi:10.2196/67110 (page, 2026-12-14) | Polar Verity Sense (firmware 2.0.3), upper arm and forearm | Upper arm: bias −0.05 bpm, limits of agreement −5.84 to 5.74 bpm; forearm: limits −14.64 to 12.83 bpm | n = 16 healthy adults (18–40), gym activities incl. HIIT; criterion was a Polar H10, not clinical ECG; authors: not conclusive of interchangeability |
| Navalta et al., Sci Rep 2023, doi:10.1038/s41598-023-38329-w (page, 2026-12-14) | Polar Verity Sense and OH1, biceps | Verity Sense met validity thresholds over the whole run but **not in the first 5 minutes** | n = 17 adults, outdoor trail run; criterion Polar H10 |
| Hettiarachchi et al., PLoS ONE 2019, doi:10.1371/journal.pone.0217288 (page, 2026-12-14) | Polar OH1 (optical; **not in the catalog**) | ICC ≈ 0.99, limits of agreement about ±5 bpm vs ECG; about 5 % data lost to poor skin contact or Bluetooth drops; the OH1 sent zero during contact loss | n = 24 adults, treadmill and spin bike; arm movement not restricted but most held handrails |
| Hoppe et al., PLoS ONE 2018, doi:10.1371/journal.pone.0192708 (page, 2026-12-14) | Catapult MinimaxX S4 10 Hz GPS; GPEXE PRO 18 Hz GPS; KINEXON ONE 20 Hz LPS | Peak speed valid for all; 5–10 m sprint distance underestimated by about 12–13 % (10 Hz GPS); the LPS did better | n = 6 non-elite men, outdoor circuit on artificial turf |
| Beato et al., Front Physiol 2018, doi:10.3389/fphys.2018.01288 (page, 2026-12-14) | STATSports Apex 10 Hz (multi-GNSS) and 18 Hz (GPS-only) units | Distance bias about 1–2.3 %; peak-speed bias about 2–2.4 % | n = 20 university students, open athletics track (optimal conditions) |

No peer-reviewed comparison of an iPhone with a team GPS pod was found. No validation of any device in collision sport was found. None of these studies involved high-school athletes; adult results may not transfer. Precision does not transfer between metrics: RR detection, HR agreement, sprint distance and position error are different measurements.

### 4.2 Evidence per product

"Model-specific" = an independent study of this model and metric; "related device" = a different model or variant; "maker only" = an advertised specification; "none found" = no evidence located (searches were not exhaustive).

| Product | HR or position evidence | Class |
|---|---|---|
| Polar H10 | RR detection (Gilgen-Ammann 2019); HR and RR vs ECG in cycling (Schaffarczyk 2022) | Model-specific (adults, cycling/lab) |
| Polar Verity Sense | HR vs Polar H10 (Schweizer 2025; Navalta 2023) | Model-specific, but against a chest strap, not ECG; first minutes weaker; manufacturer warnings in §2.2 |
| Polar H9 | — | None found |
| CooSpo H6 | — (search 2026-12-14 found no peer-reviewed study) | Maker only ("accurate readings") |
| Garmin HRM 200, Wahoo TRACKR, TICKR FIT, CooSpo H808S, HW807, Scosche Rhythm+ 2.0, Decathlon belt, Wahoo TICKR (2020), Magene H64 | — | None found |
| Polar OH1 | Hettiarachchi 2019 | Not in the catalog; related device for optical arm bands only |
| STATSports APEX Athlete Series | Beato 2018 tested Apex 10/18 Hz units | Related device; equivalence to the priced product not established |
| Catapult One | Hoppe 2018 tested MinimaxX S4 | Related device (older Catapult); not established for Catapult One |
| Polar Team Pro, PlayerData EDGE, Hudl Titan | — | None found |
| GPS receivers and RTK hardware (§3.1, §3.3) | — | Maker only |

H6 versus H10 on this basis: the H10 has model-specific evidence; the H6 has none.

## 5. Safety and rules

- **Contact sports.** No manufacturer page or manual read here gives guidance for tackling or collision. A chest-strap module and an arm band are hard items. Kinetics' rule stands: **real-world testing is non-contact outdoor training only, with adult testers**, and phones and consumer watches are never recommended for contact sports.
- **NFHS Statement on Medical Devices** (dated May 2026, read 2026-12-13 and re-read 2026-12-14 from the PDF). Three separate questions:
  1. *Software.* The statement says "software that monitors general fitness, health or wellbeing (as opposed to a specific disease) … [is] not classified as a medical device". This addresses software only.
  2. *Wearable hardware.* The statement does not say whether a fitness heart-rate strap is a medical device; it lists "heart monitoring equipment" among examples of medical devices in the context of student-athletes with health conditions. The classification of a fitness strap under this statement is **unresolved**.
  3. *Use in competition.* For a medical device worn in competition, the statement requires it to be "padded and securely attached to the player's body, underneath the uniform"; "No medical device shall pose any risk of injury"; the official may disallow it; the coach notifies the official before each contest; "State Association approval may be required". Whether any strap may be worn in a game is **not established**.
- **NFHS football rules 2025** (via a state association's reprint; the NFHS page refused automated access): players may not wear equipment that records or transmits audio or video. Nothing found on location-only or heart-rate wearables.
- **Kansas (KSHSAA) protective-equipment summary** (2016): hard items on the hand, wrist, forearm, elbow or upper arm must be padded with at least ½ inch of foam in football. An arm band worn on the forearm or upper arm would plausibly fall under this (inference).
- **Before any use in games,** a school must confirm with its state association. Kinetics makes no claim that any device is legal in competition. The project's own policy (non-contact, adult, outdoor testing only) is separate from, and stricter than, anything these documents say.

## 6. Recommendations

1. **First physical test — a proposal; buying needs separate owner approval, which has not been given.** One CooSpo H6 (about $35 sale price at coospo.com) and one Polar H10 (about $105), one adult tester, non-contact outdoor training, one iPhone. No change to the client is needed.
   - **One device at a time** (the client connects one strap; switching disconnects the other): does the strap appear in Kinetics (i.e. advertise 0x180D — for the H6 this is what remains to be established before relying on it), connection time, notification cadence and gaps, behaviour with the screen locked, reconnection after walking out of range, phone battery effect. For each, record the strap's contact flags.
   - **Removal, movement and recovery** (also for any later Verity Sense test): take the strap off and check that Kinetics stops recording a value (stale or no contact) rather than keeping a plausible number; arm and trunk movement; reconnection and recovery time.
   - **Agreement between straps: deferred.** Kinetics cannot record two straps at once, and comparing separate bouts would confuse sensor differences with changing physiology. A quantitative comparison would need a separately authorized protocol: two independent simultaneous streams (e.g. Kinetics for one strap and an independent reference recorder for the other), a common UTC time base, comparable averaging intervals, a rule for missing and stale values, and a stated metric (e.g. bias and limits of agreement). Not part of the proposal.
2. **Record position provenance:** store whether a fix came from an accessory (`isProducedByAccessory`) so that a later receiver test can be analysed honestly. Small, safe change; would belong to a future milestone.
3. **Do not integrate team systems** that lock data in a vendor cloud. Revisit Polar Team Pro's post-session API only if a school already owns it.
4. **Consider RTK only for field surveying** (corner calibration), not athlete tracking.
5. **Garmin HRM 200 only:** keep the strap's current connection mode. If it does not appear in Kinetics, a school may choose to switch to open mode as a compatibility step and switch back afterwards, knowing the manual describes only secure mode as encrypted and authenticated (§2.3). Not a default instruction, and untested.

### 6.1 Retail check for the shortlisted models (2026-12-14)

The requirement names Amazon and other accessible retailers. Automated checks could not read them:

| Model | Manufacturer store | Amazon (amazon.com) | Other retailers tried | Result |
|---|---|---|---|---|
| CooSpo H6 (sensor + strap) | $35.09 sale / $43.89 regular, USD, coospo.com | Product and search pages returned HTTP 503 to an automated request | Newegg (HTTP 403) | Not verified. Search-engine summaries quote older Amazon deal prices (about $25–30) with no date; not used for comparison |
| Polar H10 (sensor + Pro Strap) | $104.95 regular, USD, polar.com | Product page returned HTTP 503 | REI, Scheels, Newegg (HTTP 403); Walmart (bot check) | Not verified. Search summaries quote undated Amazon prices ($76.99 sale, $104.95 regular); not used |

Comparison scope: manufacturer list prices in USD for a complete sensor with strap — not replacement straps or accessories; sale and regular prices are kept apart. An owner or contributor checking by hand should record the seller, locale, currency, exact package, date, stock and whether the price is a sale, and use links without affiliate or tracking parameters. No buying or ordering is part of this research.

## 7. Not confirmed / open questions

- Whether any listed strap other than Polar H10, H9 and Verity Sense implements the standard Heart Rate Service (answerable in the first test).
- Notification cadence over the standard service for every model.
- Garmin HRM 200 connection count and price (the page could not be re-read), and whether secure mode works with Kinetics.
- Whether Garmin GLO 2 and Dual XGPS160 feed Core Location on current iOS, and at what rate.
- Bad Elf Flex Mini's real update rate on iOS.
- PlayerData EDGE: whether $195 is per unit; Live package and gateway prices.
- Amazon and other retail prices (§6.1). Prices marked "summary only".
- Whether a fitness strap is a medical device under the NFHS statement, and practice-time rules (the documents found cover competition).

## 8. Sources

Opened 2026-12-13 unless a date is given; "summary only" = not opened.

- Polar H10: https://www.polar.com/us-en/sensors/h10-heart-rate-sensor (2026-12-14) ; manual specs https://support.polar.com/e_manuals/h10-heart-rate-sensor/polar-h10-user-manual-english/technical-specifications.htm (2026-12-14) ; introduction (two connections) https://support.polar.com/e_manuals/h10-heart-rate-sensor/polar-h10-user-manual-english/introduction.htm
- Polar H9: https://www.polar.com/us-en/sensors/h9-heart-rate-sensor (2026-12-14) ; manual specs https://support.polar.com/e_manuals/h9-heart-rate-sensor/polar-h9-user-manual-english/technical-specifications.htm (2026-12-14)
- Polar Verity Sense: https://www.polar.com/us-en/verity-sense (2026-12-14) ; specs https://support.polar.com/e_manuals/verity-sense/polar-verity-sense-user-manual-english/technical-specifications.htm (2026-12-14)
- Polar BLE SDK device docs (2026-12-14): https://github.com/polarofficial/polar-ble-sdk/blob/master/documentation/products/PolarH10.md ; …/PolarH9.md ; …/PolarVeritySense.md (the audit cited commit 191a7ad9)
- Garmin HRM 200: https://www.garmin.com/en-US/p/1530957/ (2026-12-14: no price rendered) ; manual https://www8.garmin.com/manuals/webhelp/GUID-0051374C-9A59-48A9-9E6F-ED99E5B0EF39/EN-US/HRM_200_OM_EN-US.pdf (2026-12-14)
- Wahoo TRACKR: https://www.wahoofitness.com/devices/running/heart-rate-monitors/trackr-heart-rate-buy (2026-12-14) ; TICKR FIT https://www.wahoofitness.com/devices/running/heart-rate-monitors/tickr-fit-optical-heart-rate-monitor (2026-12-14)
- CooSpo (2026-12-14): H6 https://www.coospo.com/products/h6-chest-strap-heart-rate-monitor ; H808S https://www.coospo.com/products/h808s-chest-strap-heart-rate-monitor ; HW807 https://www.coospo.com/products/hw807-armband-heart-rate-monitor
- Scosche Rhythm+ 2.0: https://www.scosche.com/products/scosche-rhythm-plus-2-0-heart-rate-monitor-armband (2026-12-14)
- Decathlon belt: https://www.decathlon.ca/en/p/8801209/heart-rate-monitor-belt-ant-bluetooth (2026-12-14)
- Garmin GLO 2: https://www.garmin.com/en-US/p/645104/ (summary only); manual https://static.garmin.com/pumac/GLO_2_Instruc_Web_ML.pdf (2026-12-14)
- Bad Elf: https://bad-elf.com/mini ; https://bad-elf.com/collections/bad-elf-flex-mini (summary only); SDK https://github.com/BadElf/gps-sdk
- Dual XGPS160: https://pilotmall.com/products/dual-skypro-gps-receiver
- Apple: https://developer.apple.com/documentation/corelocation/cllocationsourceinformation
- Esri community thread (summary only): https://community.esri.com/discussion/66992/how-to-use-external-gps-location-data
- STATSports: https://statsports.com/us/apex-athlete-series (prices summary only) ; EU shop https://eu.shop.statsports.com/products/apex-athlete-series (2026-12-14) ; sensor rates (summary only, 2026-12-14) https://pro.statsports.com/?p=32186
- Catapult: https://www.catapult.com/pricing ; https://us-store.catapultsports.com/pages/subscribe ; 10 Hz and after-session sync (summary only, 2026-12-14) https://www.catapult.com/blog/sample-rate-satellite-athlete-tracking-technologies
- Polar Team Pro API: https://polar.com/teampro-api ; white paper (March 2022, opened 2026-12-14) https://polar.com/img/static/whitepapers/pdf/polar-team-pro-white-paper.pdf
- PlayerData via SimpliFaster: https://store.simplifaster.com/product/playerdata-gps/ (2026-12-14)
- Hudl Titan: https://www.hudl.com/products/titan (2026-12-14) ; FAQ https://www.hudl.com/products/titan/faq
- SparkFun (2026-12-14): RTK Facet https://www.sparkfun.com/sparkfun-rtk-facet.html ; GPS-RTK2 https://www.sparkfun.com/sparkfun-gps-rtk2-board-zed-f9p-qwiic-gps-15136.html ; MAX-M10S https://www.sparkfun.com/sparkfun-gnss-receiver-breakout-max-m10s-qwiic.html ; ZED-F9P-02B data sheet https://cdn.sparkfun.com/assets/f/8/d/6/d/ZED-F9P-02B_DataSheet_UBX-21023276.pdf ; RTK firmware docs https://github.com/sparkfun/SparkFun_RTK_Firmware/blob/main/docs/menu_gnss.md , …/connecting_bluetooth.md , …/gis_software_ios.md
- ArduSimple (summary only; HTTP 403 on 2026-12-14): https://www.ardusimple.com/?p=9305
- Emlid Reach RX: http://emlid.com/reachrx/
- Retail checks that failed (2026-12-14): amazon.com (HTTP 503), rei.com, scheels.com, newegg.com (HTTP 403), walmart.com (bot check)
- Studies: https://pmc.ncbi.nlm.nih.gov/articles/PMC9459793/ ; https://pmc.ncbi.nlm.nih.gov/articles/PMC6532910/ ; https://pmc.ncbi.nlm.nih.gov/articles/PMC5805339 ; https://pmc.ncbi.nlm.nih.gov/articles/PMC6161633/ ; https://pmc.ncbi.nlm.nih.gov/articles/PMC11951816/ ; https://pmc.ncbi.nlm.nih.gov/articles/PMC10359261/ ; Gilgen-Ammann 2019 (Europe PMC, PMID 31004219)
- NFHS medical devices statement: https://a-us.storyblok.com/f/1022696/x/67cf631af4/nfhs-statement-on-medical-devices-final-5-4-26.pdf (2026-12-14)
- NFHS 2025 football changes (via TSSAA): https://tssaa.org/article/eight-football-rule-changes-approved-for-2025-four-focus-on-player-equipment
- KSHSAA protective equipment summary: https://www.kshsaa.org/Public/PDF/ProtectiveEquipmentRulesSummary.pdf

## 9. Review checklist (run when this page is refreshed)

1. **Statuses:** every row has exactly one status from the table at the top. "Documented candidate" only with a quoted manufacturer statement for that model naming the protocol Kinetics reads. "Simulator tested" and "Physically verified" are never given to a model the project has not run.
2. **Counts:** recount the rows of §2–§3; specific products, vendor families and generic exclusions are counted separately; update the counts table, then the ROADMAP P08-M06 entry and D-050 to match.
3. **Known versus unknown:** every price, rate, accuracy and connection figure has a source and date, or says "Not stated", "Not found" or "not confirmed". Never 0 for unknown. Subscriptions, leases and hardware prices are labelled as such; currencies are not mixed without a labelled estimate.
4. **Evidence:** §4.2 maps each product to model-specific, related-device, maker-only or none. A study result is never attributed to a different model.
5. **Rates:** maker rates, SDK outputs, standard-service delivery and what Kinetics records (§1.1–§1.2) are kept apart; re-check the code references against the current `RecordingEngine` and `HeartRate` sources.
6. **Links:** each claim links to the decision (D-050) and to a source in §8; no affiliate or tracking parameters.
7. **Approval wording:** D-050 is Accepted (owner, 2026-12-13); no purchase is approved; milestone statuses are changed only by the owner.
