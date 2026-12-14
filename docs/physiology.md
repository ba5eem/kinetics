# Synthetic physiology (P03-M03)

_Written 2026-12-11. Sources checked 2026-12-11._

> **SYNTHETIC AND UNVALIDATED.** Every heart rate a phantom device sends is produced by the model described here. No heart rate was measured from anyone. The model is built from published group averages, mostly of other sports and age groups, plus stated assumptions. It has not been validated against real athletes. **It must never be used for medical, clinical or safety decisions, or presented as a measurement.** Kinetics makes no injury, illness, concussion or medical claims.

P03-M03 replaces the phantom heart-rate *test signal* with a synthetic physiology model:
- an individual set of characteristics for each synthetic athlete;
- heart rate that responds to the athlete's own simulated movement and recovers during rest;
- fatigue that gradually lowers top speed during hard running and returns with rest.

- **Code:** `packages/simulator/src/physiology/`
  - `params.ts`: sourced values and assumptions;
  - `model.ts`: oxygen demand, `Heart`, `DPrimeBalance`, `heartRateSignal`.
  - Fatigue feeds back into the movement model in `football/world.ts`.
- **Tests:**
  - `physiology/physiology.test.ts` (15 unit tests);
  - `e2e/tests/physiology.spec.ts`: stored, streamed and displayed through the real API and PostgreSQL;
  - an API test of provenance in `apps/server/test/api.test.ts`.

## Contents
1. How synthetic heart rate is labelled
2. Individual characteristics
3. From movement to oxygen demand
4. Heart-rate response
5. Recovery
6. Fatigue: gradual change in physical output
7. Results compared with the sources
8. Limitations
9. Sources

## 1. How synthetic heart rate is labelled

The label is kept at every stage:

| Where | How it is marked |
|---|---|
| Device sample | `hr` with `source.hr = "synthetic.hr-model/1"`, and `synthetic: true` on every phantom sample. The server refuses a sample whose `synthetic` flag differs from its session's. |
| Database | `telemetry_sample.source` (JSON) keeps `hr: "synthetic.hr-model/1"`, and `synthetic` is true |
| API | The trajectory and live (WebSocket) samples carry `hrSource`. `hrProvenance()` in `@kinetics/telemetry` classifies a value as `synthetic`, `test-signal` or `measured`. A value from a synthetic sample is never `measured`. |
| Display | Every heart-rate value carries a **"sim"** tag (text, not only colour, with a screen-reader description). A **SIMULATED HEART RATE** notice appears under the header of the live view, the replay and the design previews whenever a synthetic session has heart-rate devices. |
| CLI | Prints "Heart rate (N devices): SIMULATED by a model … not for medical, clinical or safety use." |

Values from the earlier P01 test signal (`phantom.test-signal`), in sessions recorded before this milestone, are tagged "test".

## 2. Individual characteristics

Each synthetic athlete gets its own values, drawn within ±1.5 SD of the source mean (**assumption**, as for movement). They come from a random stream of their own, seeded from the scenario seed.

| Characteristic | Distribution | Source and population |
|---|---|---|
| Maximal HR | 200.1 ± 6.8 bpm | Cicone et al. 2019: measured in athletic males aged 16.3 ± 0.8 y (n = 57). The meta-analysis found Tanaka's equation within −2.7 bpm in youth |
| Resting HR | 72 ± 12 bpm, at most HRmax − 80 | Ostchega et al. 2011 (NHANES): US males aged 16–19, mean 72, 5th–95th percentile 52–92. **The SD is derived** from that range; the report gives the SE. General population, not athletes |
| VO2max | Linemen 32.8 ± 6.4, others 41.8 ± 7.9 ml/kg/min | Boden et al. 2022: VO2peak of high school football players |
| On-kinetics time constant | Moderate 45 ± 20 s; heavy 30 ± 8 s (one draw for both) | Lai et al. 2016: adolescent males |
| Slow component | Amplitude 20 ± 9 bpm, τ 245 ± 115 s | Lai et al. 2016. Values of 21 ± 9 and 18 ± 9 were reported; which sex each belongs to is unclear |
| Recovery time constant | 70 ± 20 s | **Assumption** combining Buchheit et al. 2011 (soccer players, post-growth-spurt, 73 ± 5 s, SE) and Bonato et al. 2018 (adult intermittent-sport players, 65–71 ± 21–34 s) |
| Critical speed (CS) | 3.87 ± 0.55 m/s | Kramer et al. 2018: high-level male rugby players. Abstract only |
| D′ | 288.2 ± 49.1 m | Kramer et al. 2018 |

The movement characteristics (top speed, acceleration) are unchanged from P03-M02 (`docs/football-movement.md` §2).

## 3. From movement to oxygen demand

**Speed.** The ACSM walking and running equations, from the ACSM Guidelines as given in R. Robergs' course notes:

- walking: VO2 = 3.5 + 0.1 · v;
- running: VO2 = 3.5 + 0.2 · v;
- v is in m/min and VO2 in ml/kg/min.
- **Assumption:** walking below 1.67 m/s (100 m/min), running above 2.23 m/s (134 m/min), and a linear blend between. We saw these limits only in search snippets.

**Acceleration** is costed with the equivalent-slope method (Minetti & Pavei 2018):

- running while accelerating forward at a costs the same as running up a slope ES = a/g;
- with an equivalent mass EM = √(ES² + 1);
- slope cost C(i) = 155.4i⁵ − 30.4i⁴ − 43.3i³ + 46.3i² + 19.5i + 3.6 J/kg/m (Minetti et al. 2002), valid for −0.45 < i < 0.45.
- The running term is multiplied by C(ES) · EM / C(0). ES is clamped to the valid range, so deceleration costs less than steady running and very hard braking costs more again.
- **Not modelled:** grass versus track (the terrain factor often quoted as 1.29 was not confirmed), changes of direction, or any work that is not running (blocking, tackling, carrying equipment).

**Demand** is the fraction of VO2 reserve: d = (VO2 − 3.5) / (VO2max − 3.5). It can exceed 1 during sprints.

## 4. Heart-rate response

- **Target.** The %HR reserve equals the %VO2 reserve (Dalleck & Kravitz 2006: in 48 adults the mean individual relation did not differ from the line of identity; Swain & Leutholtz 1997 via that paper). So target = HRrest + min(d, 1) · (HRmax − HRrest).
- **Fast component.** The heart rate moves toward the target exponentially:
  - rising, with the heavy time constant when d ≥ 0.6 and the moderate one below that (**assumption** for the 0.6 boundary; Lai et al. used intensities relative to the gas-exchange threshold, which we do not model);
  - falling, with the recovery time constant.
- **Slow component.** It builds toward its amplitude during heavy work (d ≥ 0.6) with τ ≈ 245 s and fades with the same τ (**assumption** for the fade). This gives the gradual upward drift during repeated hard work, and the slower final part of recovery.
- **Limits.** Heart rate never exceeds HRmax and never falls below HRrest. Devices report whole bpm, computed every 0.1 s.
- **Generic phantoms** without a football scenario (the P01 ovals and shuttles) get the same model, driven by their own motion.

## 5. Recovery

- After work, the fast component returns toward the resting heart rate with τ ≈ 70 s, while the slow component fades over minutes.
- Standing, walking and jogging between drills are costed by the same equations, so recovery is slower when the athlete keeps moving.

## 6. Fatigue: gradual change in physical output

- **D′ balance** (the critical-speed model):
  - running above critical speed uses D′ at (v − CS) metres per second;
  - below CS, the used part recovers exponentially.
- **Recovery time constants** were measured in team-sport players during over-ground intermittent running (Vassallo et al. 2020): 119 s for light, 190 s for moderate and 336 s for heavy recovery intensity. **Assumption:** these correspond to recovery speeds of ≤ 40%, 75% and 100% of CS, interpolated between.
- **Effect on movement.** The athlete's top speed is multiplied by 1 − 0.45 · (fraction of D′ used). The acceleration time constant is unchanged, so peak acceleration falls too.
  - The 0.45 is **calibrated (assumption)**: 8 × 40 m sprints with 20 s rests then give a sprint decrement of 4.70%. Glaister et al. 2009 reported 4.66 ± 2.09% for 8 × 40 m shuttles with 20 s rests in sport students; their shuttle had turns and ours is straight.
  - With D′ empty, top speed would be 55% of fresh, which is still above critical speed for nearly every athlete.
- **The scenarios** keep their P03-M02 orders. A tired athlete simply cannot reach the speed it is asked for.

## 7. Results compared with the sources

Measured 2026-12-11, seed 1, default scenario lengths.

| Check | Model | Source |
|---|---|---|
| Sprint decrement, 8 × 40 m with 20 s rest (mean athlete) | 4.70% (tested: within 4.66 ± 2.09) | Glaister et al. 2009: 4.66 ± 2.09% |
| 60 s HR recovery after each athlete's hardest effort in conditioning | median about 54 bpm, range 37–91 (tested: median within the source mean ± 2 SD) | Bonato et al. 2018: 41.2 ± 12.4 to 46.3 ± 11.5 bpm, adults after repeated sprints |
| Lowest top-speed output in conditioning | 0.78 | No direct source |
| Scrimmage HR, whole session | mean 112, median 116, 90th percentile 139, max 181 bpm | — |
| Scrimmage HR, during plays | mean 119 bpm | Early et al. 2021: 157 ± 12 bpm during activity bursts, peak 182 ± 11, in Division I pre-season scrimmages in heat (WBGT 92.7 °F) |

**The model underestimates football heart rate during play by about 40 bpm** compared with Early et al. Plausible reasons, none of which is modelled:
- blocking, tackling and carrying equipment are not running;
- heat (their wet-bulb globe temperature was 92.7 °F);
- arousal;
- that study was college, and their %HRmax was relative to the scrimmage maximum.

We did not invent a factor to close this gap. It is recorded as a limitation.

### Figures (synthetic)

![Conditioning: speed, simulated heart rate and fatigue of a receiver and a lineman](screenshots/p03-m03-hr-conditioning.webp)

![Scrimmage: speed, simulated heart rate and fatigue of a corner and a defensive lineman](screenshots/p03-m03-hr-scrimmage.webp)

### Screenshots (real pipeline, synthetic data)

These come from the conditioning scenario with the `watch-gnss-hr` profile, through the real ingestion API.

The refined live preview (iPad emulation, about 70 s into the drill, between gassers). The bpm column carries the "sim" tag and the notice is under the header:

![Live preview with simulated heart rate](screenshots/p03-m03-live-refined-hr.webp)

The walking-skeleton live view at 130 s, during a rest:

![Live view table with simulated heart rate](screenshots/p03-m03-live-hr-table.webp)

## 8. Limitations

- **Not validated.** The model has not been compared with heart-rate recordings of real athletes. Its parameters mix adolescent, adult, soccer, rugby and general-population data. No source covers high school football players for most values.
- **Only running drives the heart.** Contact, lifting, equipment, heat, hydration, altitude, emotion and illness are not modelled. In-play heart rate is about 40 bpm below the college scrimmage data (§7).
- **Resting HR is from the general population**, seated. Real athletes on a practice field usually stand at a higher heart rate between drills.
- **Recovery** is faster than the adult repeated-sprint data, by a median of about 8–13 bpm at 60 s. The off-kinetics are mono-exponential plus the fading slow component.
- **Critical speed and D′ come from elite rugby players** (abstract only). They may not be consistent with the high school VO2 values used for heart rate.
- **No sensor model for heart rate.** Device heart rate equals the model value, rounded to whole bpm, apart from the profile's missing-sample probability. Real optical and chest sensors have their own error, lag and dropouts.
- **No day-to-day change:** no training effect, no sleep, no fatigue carried between sessions.
- **The fatigue loss factor is calibrated**, not measured.

## 9. Sources

All checked 2026-12-11. Whether we read the full text or the abstract only is noted.

1. Cicone et al. (2019). Age-based prediction of maximal heart rate in children and adolescents. *Res Q Exerc Sport*. doi:10.1080/02701367.2019.1615605. Author version: https://www.fisiologiadelejercicio.com/wp-content/uploads/2019/06/Age-Based-Prediction-of-Maximal-Heart-Rate-in.pdf (full text).
2. Ostchega et al. (2011). Resting pulse rate reference data for children, adolescents, and adults: United States, 1999–2008. *National Health Statistics Reports* No. 41. https://www.cdc.gov/nchs/data/nhsr/nhsr041.pdf (full text, Table 2).
3. Boden et al. (2022). *Sports Health* 14(4):490–499. doi:10.1177/19417381211058458. https://pmc.ncbi.nlm.nih.gov/articles/PMC9214909 (full text). VO2peak of high school football linemen and non-linemen.
4. Lai et al. (2016). *Physiol Rep* 4(18):e12970. doi:10.14814/phy2.12970. https://pmc.ncbi.nlm.nih.gov/articles/PMC5037918/ (full text). HR kinetics in adolescents.
5. Trounson et al. (2017). *Physiol Rep* 5(12):e13312. doi:10.14814/phy2.13312. https://pmc.ncbi.nlm.nih.gov/articles/PMC5492202 (full text). Supporting adult on-kinetics; not used for a parameter.
6. Buchheit et al. (2011). *Front Physiol* 2:69. doi:10.3389/fphys.2011.00069. https://pmc.ncbi.nlm.nih.gov/articles/PMC3189602 (full text, partly read). HR recovery in young soccer players by maturity.
7. Bonato et al. (2018). *PLoS One* 13(2):e0192231. doi:10.1371/journal.pone.0192231. https://pmc.ncbi.nlm.nih.gov/articles/PMC5800600/ (full text). HR recovery after repeated sprints.
8. Dalleck & Kravitz (2006). *J Sports Sci Med* 5:662–671. https://www.jssm.org/jssm-05-662.xml-Fulltext (full text). %HRR vs %VO2R. Swain & Leutholtz 1997 (MSSE 29:410–414) was not opened.
9. ACSM metabolic equations, as given in R. Robergs, "Steady state VO2 prediction equations" (course document): https://www.unm.edu/~rrobergs/478Steady%20State%20VO2%20Prediction%20Equations.doc. The ACSM Guidelines themselves were not opened.
10. Minetti & Pavei (2018). *J Exp Biol* 221:jeb182303. doi:10.1242/jeb.182303. https://air.unimi.it/bitstream/2434/590382/2/ (full text). It gives the Minetti et al. 2002 slope polynomial and the equivalent-slope method; di Prampero 2005 and Osgnach 2010 were not opened.
11. Kramer et al. (2018). *J Strength Cond Res* 32(3):783–789. https://read.qxmd.com/read/28542091/ (abstract only). CS and D′ of rugby players.
12. Vassallo et al. (2020). *Eur J Appl Physiol* 120(1):219–230. doi:10.1007/s00421-019-04266-8. https://pmc.ncbi.nlm.nih.gov/articles/PMC6969867 (full text). W′/D′ recovery in team-sport players.
13. Glaister et al. (2009). *J Sports Sci Med* 8(1):77–82. https://pmc.ncbi.nlm.nih.gov/articles/PMC3737779 (full text). Repeated-sprint decrement.
14. Early et al. (2021). *Sensors* 21(3):769. doi:10.3390/s21030769. https://pmc.ncbi.nlm.nih.gov/articles/PMC7865881/ (full text). HR in NCAA Division I pre-season scrimmages.
15. Teso et al. (2022). *Med Sci Sports Exerc* 54(4):655–664. doi:10.1249/MSS.0000000000002835. https://pmc.ncbi.nlm.nih.gov/articles/PMC8920010 (full text). Read as background on HR drift; its population (postmenopausal women) did not suit our model, so no value from it is used.

**Searched for but not found in an open source:** heart-rate recovery at 60 s in adolescents; a verified HR drift over 30–60 min in young males; heart rate in high school football practices or games; the decline in maximum speed over a football game.
