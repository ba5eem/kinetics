# Affordable hardware for Kinetics (P08-M06)

_Research checked 2026-12-13. No device has been bought or handled. Nothing here is an endorsement; there are no affiliate links._

Cyclebyte builds software, not hardware (CLAUDE.md). This page lists off-the-shelf devices a school could already own or buy, what Kinetics can read from them, and how sure we are. Prices are list prices seen on the named page on 2026-12-13; they change, and they are not a quote.

## How to read this page

**Verification status** (one per device):

| Status | Meaning |
|---|---|
| Physically verified | Tested by the project with the real device. **No device has this status yet.** |
| Simulator tested | The software path is tested with a simulated device, not this device. |
| Documented candidate | The manufacturer documents an open protocol Kinetics already reads. Expected to work; untested. |
| Experimental | Could work with extra software or set-up; not a recommended path. |
| Unsupported | No open way for Kinetics to get the data (closed app or cloud, or a radio iPhone lacks). |
| Unknown | Not enough documentation found. |

**Source strength:** "page" = the manufacturer's page or manual was opened and read; "spot-checked" = a second, independent read on 2026-12-13 confirmed the quoted figure; "summary only" = the fact came from a search-result summary because the page did not load. Treat "summary only" facts as weak.

## 1. What Kinetics can read today

- **Heart rate:** any strap or arm band that implements the Bluetooth SIG **Heart Rate Service** (0x180D). Battery (0x180F) and device information (0x180A) are read if present and are optional (P08-M05, D-049). The path is tested in the iOS Simulator with a simulated strap only.
- **Position:** the iPhone's own Core Location fix (P08-M03). Core Location can also deliver fixes from an external accessory, marked by `CLLocationSourceInformation.isProducedByAccessory` (iOS 15+; Apple developer documentation — the page renders by script and its text could not be re-read on 2026-12-13). Kinetics does not yet record that flag.
- **Not readable:** ANT+ (iPhone has no ANT+ radio), vendor-proprietary Bluetooth services, vendor clouds.

## 2. Heart-rate sensors

| Device | Type | Price (USD) | Standard HR service | Simultaneous Bluetooth | RR intervals | Battery level over Bluetooth | Battery | Water | Status |
|---|---|---|---|---|---|---|---|---|---|
| **Polar H10** | Chest strap (ECG) | $104.95, polar.com (spot-checked) | **Named** in the manual (spot-checked) | 2 (manual) | Yes (Polar SDK docs) | Not listed in the manual (spot-checked) | CR2025, 400 h | WR30 | Documented candidate |
| **Polar H9** | Chest strap (ECG) | $69.90, polar.com (page) | "Bluetooth LE" only | Not stated (likely 1) | Yes (Polar SDK docs) | Not stated | Coin cell, 400 h | WR30 | Documented candidate |
| **Polar Verity Sense** | Optical arm band | $104.95, polar.com (page) | **Named**, with Battery and Device Information services (spot-checked) | 2 (page) | No over the standard service | **Yes** (Battery Service listed) | Rechargeable, 30 h | WR50 | Documented candidate |
| **Garmin HRM 200** | Chest strap (ECG) | $79.99, garmin.com (page data; spot-check could not read the page) | Not named | 3 (page; not spot-checked) | Not stated over Bluetooth | Not stated | CR2032 | 3 ATM | Documented candidate — the manual's **open** pairing mode is "recommended for … third-party" devices; its secure mode may refuse other apps |
| **Wahoo TRACKR Heart Rate** | Chest strap | $99.99, wahoofitness.com (page) | Not named | 3 (page) | "HRV with a compatible app" | Not stated | Rechargeable, >100 h | IPX7 | Documented candidate |
| **Wahoo TICKR FIT** | Optical arm band | $89.99, wahoofitness.com (spot-checked) | Not named | **1** (spot-checked: "only … one connection at a time") | Not stated | Not stated | Rechargeable, 30 h | IPX7 | Documented candidate — cannot share with a watch while Kinetics is connected |
| **CooSpo H6** | Chest strap | $35.09 sale, $43.89 regular, coospo.com (spot-checked) | "standard Bluetooth"; FAQ says third-party apps can connect | Not stated | Page mentions HRV | Not stated | CR2032, 400 h | IP67 | Documented candidate |
| **CooSpo H808S** | Chest strap | $40.59, coospo.com (page) | Not named | Not stated | Not stated | Not stated | CR2032, 300 h | IP67 | Documented candidate |
| **CooSpo HW807** | Optical arm band | $50.49, coospo.com (page) | "standard Bluetooth" | Not stated | Page mentions HRV | Not stated | Rechargeable, 15–20 h | IP67 | Documented candidate |
| **Scosche Rhythm+ 2.0** | Optical arm band | $49.99 sale, scosche.com (page) | "Bluetooth Smart" | Not stated by Scosche | Not stated | Not stated | 24 h | Page inconsistent (IP67 / IP68) | Documented candidate |
| Decathlon HRM belt (ref 8801209) | Chest strap | $39.99 on decathlon.ca, **currency not shown (likely CAD)**; no USD price found | "Bluetooth Smart (4.0)" | Not stated | Not stated | Not stated | CR2032 | Splash only | Documented candidate |
| Wahoo TICKR (2020) | Chest strap | Not found — the US store now redirects to TRACKR | — | — | — | — | — | — | Unknown |
| Magene H64 | Chest strap | Not found — no manufacturer page located | Retailers say Bluetooth | — | — | — | — | — | Unknown |
| Any ANT+-only sensor | — | — | — | — | — | — | — | — | Unsupported (no ANT+ on iPhone) |

**What this means for Kinetics**
- Every device above that claims third-party Bluetooth heart rate should work with the P08-M05 client; only Polar names the standard service explicitly. Until a strap is tested, "works" is an expectation, not a fact.
- Battery level over Bluetooth is documented only for Polar Verity Sense. The app already treats battery as optional; for most straps it will show nothing.
- RR intervals are documented only for Polar H10 and H9. Kinetics shows them on the phone but does not yet store them (D-049).
- Garmin HRM 200: onboarding text should tell the athlete to switch the strap to open mode (two presses of the button, per the manual) if the strap does not appear.
- Optical arm bands lose data when skin contact is lost; the one study found (below) did not test free arm movement.

**Lowest-cost path for a first real test (owner approval needed before any purchase):** one CooSpo H6 (about $35) as the cheapest strap that states third-party Bluetooth support, and one Polar H10 (about $105) as the best-documented and best-validated strap. Two straps let us test two vendors' firmware.

## 3. Positioning hardware

### 3.1 External Bluetooth GPS receivers for iPhone

| Device | Price (USD) | Systems | Rate | Stated accuracy | How iPhone gets the data | Status |
|---|---|---|---|---|---|---|
| **Garmin GLO 2** | $119.99, garmin.com (summary only) | GPS + GLONASS, WAAS | 10 Hz, but Garmin states "iOS devices will not support a 10 Hz update rate" (summary only; the manual says not all devices support 10 Hz) | 3 m (summary only) | Pairs with iPhone; mechanism not documented. Likely through Core Location as an accessory (inference) | Experimental |
| Bad Elf Flex Mini (Standard) | $499.99 (summary only) | GPS, GLONASS, BeiDou, Galileo, QZSS, SBAS (page) | 1 Hz default (page); a blog says 10 Hz — unresolved | 1.5–2 m with SBAS (page) | Works with "location-aware apps on iOS" (page); an open-source SDK (BSD) exists for raw data | Experimental — not affordable per athlete |
| Dual XGPS160 | $169.99 at Pilot Mall, **out of stock** (page) | GPS + GLONASS, WAAS | 10 Hz | Not stated | Not documented on the page | Unknown |
| Bad Elf GPS Pro+ | Discontinued | — | — | — | — | Unknown |

Notes:
- If a receiver feeds Core Location, Kinetics needs no new code, and could record the accessory flag as provenance. Whether that gives better positions than the phone's own receiver on a sports field is **unmeasured**. Garmin's statement suggests the faster rate does not reach iOS apps.
- One user report describes iOS switching between the external and internal receiver (summary only; Esri community thread). That would make provenance per reading essential.
- These receivers are hard plastic boxes; they are not designed to be worn in sport.

### 3.2 Team GPS pods

| Product | Price | Live data for other software | After-session data | Status |
|---|---|---|---|---|
| STATSports APEX Athlete Series | $299.99, from $239.99 each for 3+ (summary only) | None documented; vendor app only | Vendor app | Unsupported |
| Catapult One | Pod price not published; membership $14.99/month or $179.99/year, **required to record and sync** (page) | None documented | Vendor cloud | Unsupported |
| Polar Team Pro | Not found (support page shows sold out / wait list — summary only) | None documented | **Documented REST API** (OAuth2) with per-player samples including position, speed, heart rate, RR (page) | Experimental — a future post-session import is possible |
| PlayerData EDGE | $195 per unit with a **required 2-year lease** (page) | Only with a separate Live package and gateway | Vendor app | Unsupported |
| Hudl Titan | Contact sales; Hudl subscription required (page) | None documented | Vendor platform | Unsupported |
| Kinexon | No price; a radio (UWB) anchor system, not a pod | — | — | Unsupported |

Finding: no team pod found exposes live data through an open protocol. These products conflict with Kinetics' no-lock-in principle and are listed so schools know why Kinetics does not integrate them.

### 3.3 Open GPS hardware (u-blox based)

| Product | Kind | Price (USD) | Rate | Notes | Status |
|---|---|---|---|---|---|
| SparkFun MAX-M10S breakout | Bare board, no Bluetooth | $45.95, backordered (summary only) | 10 Hz | Open NMEA/UBX output; needs a builder | Experimental (hardware building is out of scope) |
| SparkFun GPS-RTK2 (ZED-F9P) | Bare board | $259.95 (summary only) | up to 20–25 Hz | RTK needs a base station or correction service | Experimental |
| SparkFun RTK Facet | Ready-made, IP53, open-source firmware | $739.95, backordered (page) | 20 Hz | NMEA over Bluetooth; iOS over Bluetooth not confirmed (iOS list cites TCP) | Experimental — survey tool, not a wearable |
| ArduSimple RTK Calibrated Surveyor kit | Ready-made kit | €444 / $511 (summary only) | per ZED-F9P | Bluetooth "to work with iOS"; needs corrections | Experimental |
| Emlid Reach RX | Ready-made RTK rover | Discontinued (page) | 5 Hz | — | Unknown |

Finding: open, centimetre-class positioning exists, but costs $500–$1,500 per unit, needs correction data, and is not wearable. A plausible use is **surveying field corners** for P07-M03 calibration, not tracking athletes. That idea is untested.

## 4. Evidence on accuracy (studies opened)

| Study | Device | Finding | Limits |
|---|---|---|---|
| Gilgen-Ammann et al., Eur J Appl Physiol 2019, doi:10.1007/s00421-019-04142-5 (abstract) | Polar H10 | RR signal quality 99.6 % overall vs 94.6 % for an ECG Holter | n = 10 adults |
| Schaffarczyk et al., Sensors 2022, doi:10.3390/s22176536 | Polar H10 | HR and RR agree closely with ECG; bias in a derived HRV index rises with intensity | n = 25, cycling |
| Hettiarachchi et al., PLoS ONE 2019, doi:10.1371/journal.pone.0217288 | Polar OH1 (optical arm band) | ICC 0.99, limits of agreement about ±5 bpm; ~5 % data lost on contact loss | n = 24, arms mostly still |
| Hoppe et al., PLoS ONE 2018, doi:10.1371/journal.pone.0192708 | 10 Hz team GPS (Catapult) | Peak speed good; 5–10 m sprint distance underestimated by about 12–13 %; a local radio system did better | Lab sprint protocol |
| Beato et al., Front Physiol 2018, doi:10.3389/fphys.2018.01288 | STATSports Apex 10/18 Hz | Distance bias 1–2.3 %; peak speed bias about 2.4 % | n = 20 students |

No peer-reviewed comparison of an iPhone with a team GPS pod was found. No validation of any device in collision sport was found. None of these studies involved high-school athletes; adult results may not transfer.

## 5. Safety and rules

- **Contact sports.** No manufacturer page or manual read here gives guidance for tackling or collision. A chest-strap module and an arm band are hard items. Kinetics' rule stands: **real-world testing is non-contact training only**, and phones and consumer watches are never recommended for contact sports.
- **NFHS, medical devices** (statement dated May 2026, read 2026-12-13 from the PDF): a medical device worn in competition "shall be padded and securely attached to the player's body, underneath the uniform"; "No medical device shall pose any risk of injury"; the official has jurisdiction; the coach notifies the official before each contest; "State Association approval may be required". The same statement says software monitoring general fitness is not classified as a medical device. A fitness heart-rate strap is therefore **not covered** by this statement; its status in games is unresolved.
- **NFHS football rules 2025** (via a state association's reprint; the NFHS page refused automated access): players may not wear equipment that records or transmits audio or video. Nothing found on location-only or heart-rate wearables.
- **Kansas (KSHSAA) protective-equipment summary** (2016): hard items on the hand, wrist, forearm, elbow or upper arm must be padded with at least ½ inch of foam in football. An arm band worn on the forearm or upper arm would plausibly fall under this (inference).
- **Before any use in games,** a school must confirm with its state association. Kinetics makes no claim that any device is legal in competition.

## 6. Recommendations

1. **First physical test (needs owner approval to buy):** CooSpo H6 and Polar H10, non-contact outdoor training, an adult tester, one iPhone. Measure: discovery, connection time, reading rate, behaviour with the screen locked, reconnection after walking out of range, battery effect, agreement between the two straps.
2. **Record position provenance:** store whether a fix came from an accessory (`isProducedByAccessory`) so that a later receiver test can be analysed honestly. Small, safe change; would belong to a future milestone.
3. **Do not integrate team pods** that lock data in a vendor cloud. Revisit Polar Team Pro's post-session API only if a school already owns it.
4. **Consider RTK only for field surveying** (corner calibration), not athlete tracking.
5. **Onboarding text** for Garmin straps: switch to open mode.

## 7. Not confirmed / open questions

- Whether any listed strap other than Polar documents the standard Heart Rate Service by name.
- Garmin HRM 200 connection count and price (the page could not be re-read).
- Whether Garmin GLO 2 and Dual XGPS160 feed Core Location on current iOS, and at what rate.
- Bad Elf Flex Mini's real update rate on iOS (1 Hz vs 10 Hz).
- Prices marked "summary only".
- Practice-time rules (the documents found cover competition).

## 8. Sources (opened 2026-12-13 unless marked "summary only")

- Polar H10: https://www.polar.com/us-en/sensors/h10-heart-rate-sensor ; manual specs https://support.polar.com/e_manuals/h10-heart-rate-sensor/polar-h10-user-manual-english/technical-specifications.htm ; introduction (two connections) https://support.polar.com/e_manuals/h10-heart-rate-sensor/polar-h10-user-manual-english/introduction.htm
- Polar H9: https://www.polar.com/us-en/sensors/h9-heart-rate-sensor
- Polar Verity Sense: https://www.polar.com/us-en/verity-sense ; specs https://support.polar.com/e_manuals/verity-sense/polar-verity-sense-user-manual-english/technical-specifications.htm
- Polar BLE SDK device docs: https://github.com/polarofficial/polar-ble-sdk (documentation/products)
- Garmin HRM 200: https://www.garmin.com/en-US/p/1530957/ ; manual https://www8.garmin.com/manuals/webhelp/GUID-0051374C-9A59-48A9-9E6F-ED99E5B0EF39/EN-US/HRM_200_OM_EN-US.pdf
- Wahoo TRACKR: https://www.wahoofitness.com/devices/running/heart-rate-monitors/trackr-heart-rate-buy ; TICKR FIT https://www.wahoofitness.com/devices/running/heart-rate-monitors/tickr-fit-optical-heart-rate-monitor
- CooSpo H6 https://www.coospo.com/products/h6-chest-strap-heart-rate-monitor ; H808S https://www.coospo.com/products/h808s-chest-strap-heart-rate-monitor ; HW807 https://www.coospo.com/products/hw807-armband-heart-rate-monitor
- Scosche Rhythm+ 2.0: https://www.scosche.com/products/scosche-rhythm-plus-2-0-heart-rate-monitor-armband
- Decathlon belt: https://www.decathlon.ca/en/p/8801209/heart-rate-monitor-belt-ant-bluetooth
- Garmin GLO 2: https://www.garmin.com/en-US/p/645104/ (summary only); manual https://static.garmin.com/pumac/GLO_2_Instruc_Web_ML.pdf
- Bad Elf: https://bad-elf.com/mini ; https://bad-elf.com/collections/bad-elf-flex-mini (summary only); SDK https://github.com/BadElf/gps-sdk
- Dual XGPS160: https://pilotmall.com/products/dual-skypro-gps-receiver
- Apple: https://developer.apple.com/documentation/corelocation/cllocationsourceinformation
- Esri community thread (summary only): https://community.esri.com/discussion/66992/how-to-use-external-gps-location-data
- STATSports: https://statsports.com/us/apex-athlete-series (prices summary only)
- Catapult: https://www.catapult.com/pricing ; https://us-store.catapultsports.com/pages/subscribe
- Polar Team Pro API: https://polar.com/teampro-api
- PlayerData: https://store.simplifaster.com/product/playerdata-gps/
- Hudl Titan: https://www.hudl.com/products/titan ; FAQ https://www.hudl.com/products/titan/faq
- SparkFun: https://www.sparkfun.com/sparkfun-rtk-facet.html ; MAX-M10S and ZED-F9P product pages (summary only)
- ArduSimple (summary only): https://www.ardusimple.com/?p=9305
- Emlid Reach RX: http://emlid.com/reachrx/
- Studies: https://pmc.ncbi.nlm.nih.gov/articles/PMC9459793/ ; https://pmc.ncbi.nlm.nih.gov/articles/PMC6532910/ ; https://pmc.ncbi.nlm.nih.gov/articles/PMC5805339 ; https://pmc.ncbi.nlm.nih.gov/articles/PMC6161633/ ; Gilgen-Ammann 2019 (Europe PMC, PMID 31004219)
- NFHS medical devices statement: https://a-us.storyblok.com/f/1022696/x/67cf631af4/nfhs-statement-on-medical-devices-final-5-4-26.pdf
- NFHS 2025 football changes (via TSSAA): https://tssaa.org/article/eight-football-rule-changes-approved-for-2025-four-focus-on-player-equipment
- KSHSAA protective equipment summary: https://www.kshsaa.org/Public/PDF/ProtectiveEquipmentRulesSummary.pdf
