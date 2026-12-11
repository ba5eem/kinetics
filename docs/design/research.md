# Visual research for the coaching interface (P02-M01)

_Written 2026-12-11. All sources were checked on that date. Status: for owner review._

This document collects references from professional sports, broadcast, motorsport, aviation, mapping, science and Apple's own guidance, and turns them into lessons for the Kinetics coaching interface. It feeds P02-M02, where three working concepts are built on the real telemetry pipeline.

## How to read this

**Evidence labels.** Every claim carries one:
- **[doc]**: official documentation or a standard.
- **[vendor]**: a company describing its own product. These are claims, not independent tests.
- **[users]**: App Store reviews or public user feedback. These are anecdotes, not measurements.
- **[analysis]**: my own reasoning from the sources, or from building the walking skeleton.

**What I could and could not study.**
- I had no hands-on access to paid products (Catapult, STATSports, Hudl Sportscode, VALD) or to broadcast tools. Their interaction patterns come from manuals, release notes, product pages and reviews, not from using them.
- The interaction patterns I observed directly are from our own walking skeleton (live field, stale markers, replay scrubbing) and from public pages.
- Screenshots of other products are linked, not copied into this repository.

**Context.** The owner already approved the Direction D screens (D-013, D-014; `docs/design/README.md`). This research tests that direction against the wider field. It also gives P02-M02 real alternatives to compare it with, so the approval of Direction D is not reopened here.

---

## 1. References

### 1.1 Professional athlete monitoring: Catapult Vector Live, STATSports Sonra Live, VALD Hub

**What they are.**
- **Catapult Vector Live:** an iPad app for watching GPS/IMU metrics during training. [vendor]
- **STATSports Sonra Live:** an iPad and Watch app, which the vendor says monitors "up to 96 players live across 70+ metrics". [vendor]
- **VALD Hub:** dashboards for force-plate and other test results. [vendor]

**Patterns worth learning.**
- **The session is the unit of work.**
  - Sessions are split into drills ("segment any session into unlimited drills"). [vendor]
  - Coaches then compare across drills (Sonra's "Drill Comparison Table with player group filtering"). [vendor]
  - Lesson: drills, not only whole sessions, are the natural unit for coaches. This matches P04 period/drill segmentation. [analysis]
- **Groups and targets.**
  - Athletes can be grouped by position or training group. [vendor]
  - Coaches set individual targets and see "under or over" during the session; Sonra adds threshold alerts on iPad and Watch. [vendor]
  - Lesson: a live view is mostly about exceptions against a plan. [analysis]
- **Compare an athlete with their own history.**
  - A published VALD dashboard flags athletes who fall more than 10% below their own 90-day rolling average, instead of comparing them with population norms. That is one practitioner's setup, not a product default. [vendor, practitioner article]
  - This supports our guardrail: compare an athlete only with their own history, with no leaderboards of minors. [analysis]
- **Limited chart slots.** Vector Live shows "up to two charts at a time". [vendor] Professional tools limit simultaneous charts rather than tiling everything. [analysis]

**What not to copy.**
- **Metric overload.** 70+ metrics suit a sports scientist, not a volunteer high-school coach. [analysis]
- **Live leaderboards.** VALD advertises "live leaderboards". [vendor] Ranking minors is against our guardrails (design guide §8).
- **"Flag risk" language.** Sonra's "flag risk in real time" is injury-adjacent framing. We use neutral threshold language and make no injury or medical claims.
- **Accuracy claims.** We cannot reproduce "centimetre-level GPS" claims [vendor] with phones. Accuracy must stay visible.

Sources: [Catapult – Vector Live features](https://www.catapult.com/blog/vector-live-real-time-faster-decision-making) · [Vector Live (App Store)](https://apps.apple.com/us/app/vector-live/id1470010422) · [Catapult – Vector 8](https://www.catapult.com/blog/vector-8-introduction) · [STATSports Sonra](https://statsports.com/sonra) · [Sonra Live (App Store)](https://apps.apple.com/us/app/id1519024765) · [VALD – My Dashboard: Sean Baker](https://valdperformance.com/news/my-dashboard-sean-baker) · [VALD Hub](https://valdperformance.com/vald-hub/)

### 1.2 Live broadcast tracking: NFL Next Gen Stats

**What it is.**
- League-wide player tracking from RFID tags in shoulder pads, made by Zebra Technologies. [doc]
- The data feeds broadcast graphics: telestrators, the ESPN/Disney augmented-reality overlays on Monday Night Football since 2022, and Prime Video's alternate "Prime Vision" stream. [doc / trade press]

**Patterns worth learning.**
- **One clear message at a time.** Broadcast graphics pick one player or one number and attach it to the play (AR highlights "based on the player's position"). [trade press] For a coach glancing up from practice, the same discipline applies: one highlighted thing at a time. [analysis]
- **Two audiences.** Prime Video offers a separate data-heavy stream next to the standard broadcast. This is the progressive-disclosure pattern: a simple default plus an opt-in analytical view. [trade press, analysis]

**What not to copy.**
- **3D and AR spectacle.** It depends on camera telemetry and broadcast crews. It also conflicts with "SVG first, no WebGL without justification".
- **Machine-learning outputs presented as facts** (for example catch probability). This is not our domain, and we do not invent sports science.

Sources: [NFL Operations – Next Gen Stats](https://operations.nfl.com/gameday/technology/nfl-next-gen-stats/) · [SVG – ESPN/DMED real-time AR on MNF (2022)](https://www.sportsvideo.org/2022/10/03/espn-dmed-break-new-ar-ground-with-real-time-data-visualization-on-monday-night-football/) · [Amazon – Prime Vision with Next Gen Stats](https://aboutamazon.com/news/aws/prime-video-thursday-night-football-next-gen-stats-ai-features)

### 1.3 Formula One timing and telemetry

**What it is.** The F1 Live Timing app, TV graphics (the timing tower and tyre graphics), and unofficial telemetry apps.

**Patterns worth learning.**
- **The timing tower.** A dense, ordered list beside the main picture: one row per competitor, fixed columns, tabular figures. This is the closest analogue to our roster column next to the field. [analysis]
- **Measured update rhythm.**
  - F1 changed gap timings to update per track segment (about every 200 m), not continuously. [doc]
  - It also **removed a fade animation** because fans reported "visual overload". [doc]
  - Lesson: update numbers in steps and do not animate every change. This supports our decision not to interpolate and keeps motion minimal. [analysis]
- **Precision is a design decision.**
  - The 2026 tower cut gaps to one decimal place. Fans objected, especially because values were said to be truncated rather than rounded. [press]
  - Lesson: choose precision per metric from its real accuracy, round (never truncate), and document it. That fits our ±accuracy display. [analysis]
- **Density versus polish.**
  - Reviews of the official app's redesign complain it became "graphically prettier" while showing fewer drivers, which forces scrolling. [users]
  - Lesson: on an iPad, a full roster of 22 must fit without scrolling in the live view. [analysis]
- **Explaining derived numbers.** F1 had to explain its tyre "performance" graphic, which is easily misread as wear. [doc, press] Lesson: every derived number needs a one-tap definition and its limits (CLAUDE.md metric rules). [analysis]

**What not to copy.**
- **Team livery colours as identity.** We have up to ~100 athletes; identity must be the number or label, not the colour.
- **Spoilers and unexpected reveals.** One review complains that results were shown on opening. [users] For us, that means not jumping a coach to "end of session" states unexpectedly.

Sources: [F1 – Live Timing improvements](https://www.formula1.com/en/latest/article/you-speak-we-listen-the-latest-f1-live-timing-improvements.G9HzG04abEZ7wSosVjUfg) · [F1 – Live Timing bigger and better](https://www.formula1.com/en/latest/article/f1-live-timing-bigger-and-better-than-ever.3wTlvar6VFvyDbm8GWnyMM) · [F1 – explaining the tyre performance graphic](https://www.formula1.com/en/latest/article/explaining-the-new-tyre-performance-graphics-seen-on-tv.21CVJlHg0St8zrzaaVbU4L) · [GPFans – 2026 timing tower](https://www.gpfans.com/en/f1-news/1078428/f1-2026-tv-broadcast-new-timing-tower-graphic/) · [Autosport – 2022 TV graphics](https://www.autosport.com/f1/news/first-look-at-f1s-fresher-new-tv-graphics-for-2022-season/9098634/) · [Formula 1 app (App Store, user reviews)](https://apps.apple.com/au/app/formula-1/id835022598) · [F1 Telemetry (unofficial, App Store)](https://apps.apple.com/us/app/f1-telemetry/id6452589420)

### 1.4 Aviation instruments and alerting

**What it is.** FAA human-factors guidance for flight-deck and air-traffic displays, and the "dark cockpit" alerting philosophy.

**Patterns worth learning.**
- **Dark cockpit.**
  - When everything is normal, annunciators are off. Only abnormal states light up, so "nothing lit" means "nothing wrong". [doc: NASA-hosted Douglas paper]
  - Lesson for a live practice view: healthy, live athletes should be visually quiet. Stale, offline, no-fix and over-target states should be what stands out. Our status semantics already do this in part. [analysis]
- **Few alert levels with fixed meanings.**
  - Red is for "immediate action", amber for faults or cautions. [doc]
  - Conditions that do not require awareness should not alert. [doc: FAA general guidance]
  - Lesson: keep strong colours for the two or three states that need a coach's action, and never use red decoratively. [analysis]
- **Limit the colour code set.** FAA standards (HF-STD-001 §8.6, HF-STD-002 "Baseline Requirements for Color Use") address complexity and "excessive coding sets". [doc] I have not read the full standards yet; this is an open item.
- **Ambiguity of "dark".** A dark indicator can mean normal, no power or a failed lamp. [secondary] Our equivalent is that "no marker" could mean off-field, no data or not registered. Every absence needs a labelled reason. We found exactly this in P01-M04: a phone outside the calibrated field simply disappears. [analysis]

**What not to copy.** Instrument skeuomorphism (round gauges, tapes) and cockpit-level information density.

Sources: [NASA NTRS – Douglas flight deck design (dark cockpit)](https://ntrs.nasa.gov/citations/19910001626) · [FAA general guidance, ch. 4 (alerting)](https://hfcc.dot.gov/publications/docs/GeneralGuidance/zz_FAA_GeneralGuidanceDoc_Chapter_04_Section_01.html) · [FAA – Human factors (design approvals)](https://www.faa.gov/aircraft/air_cert/design_approvals/dah/human_factors) · [Volpe – Human Factors Considerations for Flight Deck Displays and Controls](https://www.volpe.dot.gov/sites/volpe.dot.gov/files/docs/Human_Factors_Considerations_in_the_Design_and_Evaluation_of_Flight_Deck_Displays_and_Controls_V2.pdf) · [NASA Ames – Color usage guidelines](https://colorusage.arc.nasa.gov/guidelines_specific.php) · [Annunciator explainer (secondary)](https://flyawaysimulation.com/ask/answers/annunciator-lights-cockpit-backlighting/)

### 1.5 Video analysis and timelines: Hudl Sportscode

**What it is.** The standard video-coding tool in football analysis. A "code window" of buttons tags moments into a timeline of rows, with separate rows per code and a "Coach Review" row for tags added by coaches. [doc, vendor]

**Patterns worth learning.**
- **A timeline of labelled instances, one row per category.** Instances can be trimmed and extended in the timeline. [doc, vendor] This is the right model for our replay timeline once periods and events exist (P04, P06-M01): drills as bands, events as ticks, rows per group. [analysis]
- **Tagging during the session with big buttons, synced later** ("tags made while offline sync back once it reconnects"). [vendor] Sideline tagging must work with flaky connectivity. [analysis]

**What not to copy.** The analyst-grade complexity (code windows with modes and hotkeys) and the desktop-first assumptions.

Sources: [Sportscode – Code window](https://www.hudl.com/support/manuals/sportscode/code/code-window) · [Sportscode – The timeline](https://www.hudl.com/support/manuals/sportscode/code/the-timeline) · [Hudl – coach tagging in Replay](https://www.hudl.com/blog/new-coach-tagging-feature-enhances-hudl-replay) · [Sportscode tiers](https://hudl.com/products/sportscode/tiers)

### 1.6 Tactical planning apps: TacticalPad, Coach Tactic Board and others

**What they are.** iPad whiteboards: a pitch template, draggable players, drawn arrows and animated plays. [vendor]

**Patterns worth learning.**
- **The "magnetic board" metaphor is instantly understood** ("as intuitive as a classic tactical magnetic board"). [vendor] A coach already knows how to read a field with numbered discs. That supports numbered markers on a plain field. [analysis]
- **Reviews show where these tools fail:** no way to edit a drawn line after placing it, no undo, and plays locked to one device. [users] Any planning features (P06) need undo, editable objects and export from the start. [analysis]

**What not to copy.**
- **Subscriptions and paywalls** (one app's "year subscription" is listed at $39.99). [vendor] Kinetics has no premium features.
- **3D pitch views.**

Sources: [TacticalPad (App Store)](https://apps.apple.com/app/id512949303) · [Coach Tactic Board: Football (App Store)](https://apps.apple.com/us/app/id834813357) · [Pocket Tactic Board (App Store)](https://apps.apple.com/app/id6753349705)

### 1.7 Maps and GIS: Mapbox, Felt, Ordnance Survey

**Patterns worth learning.**
- **The base recedes and the data leads.**
  - "The basemap should recede into the background and your data overlays should stand out." [doc: Ordnance Survey]
  - Felt describes three layers: a soft basemap, data on top, and annotation tools in the foreground. [doc]
  - Lesson: the field drawing is our basemap. Turf, yard lines and numbers must be lower contrast than athlete markers and alerts. The current NFL-style field (D-014) is rich; P02-M02 must check that markers still win. [analysis]
- **Limit simultaneous colours.** Felt advises a neutral light or dark base once more than seven colours are in use. [doc]
- **Label hierarchy by class** (city, town, village). [doc] For us, that means jersey number always, name on selection, and metric values in the roster rather than on the field. [analysis]

Sources: [Ordnance Survey – Effective basemaps](https://www.ordnancesurvey.co.uk/blog/effective-basemaps) · [Felt – Cartography tips for web maps](https://felt.com/blog/cartography-tips-for-designing-web-maps) · [Felt – Basemaps](https://help.felt.com/layers/basemaps) · [Mapbox – Guide to map design (PDF)](https://go.mapbox.com/rs/117-NXK-490/images/the-guide-to-map-design.pdf) · [Mapbox – Light style](https://docs.mapbox.com/map-styles/reference/light/)

### 1.8 Scientific visualisation and colour

**Patterns worth learning.**
- **Perceptually uniform, colour-vision-deficiency-safe colour maps.**
  - Rainbow maps such as "jet" distort data and exclude colour-blind readers; about 8% of men and 0.5% of women have a colour-vision deficiency. [doc: Crameri et al. 2020]
  - Use perceptually uniform maps (Crameri's Scientific colour maps, or cividis) for any heatmap or intensity scale. [doc]
- **Sparklines and small multiples.**
  - Sparklines are "data-intense, design-simple, word-sized graphics". [doc: Tufte]
  - Small multiples are the same chart repeated per item on shared axes.
  - Lesson: a speed sparkline per athlete row beats one tangled multi-line chart. "Design minimization, not data minimization." [doc, analysis]

Sources: [Crameri, Shephard & Heron, *The misuse of colour in science communication*, Nature Communications 11, 5444 (2020)](https://www.nature.com/articles/s41467-020-19160-7) · [Nuñez et al., cividis, PLOS ONE (2018)](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC6070163/) · [Tufte – Sparkline theory and practice](https://www.edwardtufte.com/notebook/sparkline-theory-and-practice-edward-tufte/)

### 1.9 Design systems and dashboards: Carbon, Grafana

**Patterns worth learning.**
- **Carbon (IBM):**
  - The data-visualisation palette is a curated subset of the UI palette, chosen for accessibility. [doc]
  - Sequential palettes are mono- or duo-chrome. [doc]
  - Gradients must not stand in for a sequential palette. [doc]
  - UI components and chart marks need 3:1 contrast. [doc]
- **Grafana:**
  - "Blue means it's good, red means it's bad", applied through thresholds. [doc]
  - Don't place red next to green, because of colour blindness. [doc]
  - Keep bright colours for errors and threshold breaches. [doc]
  - Give every dashboard a goal: "if the dashboard doesn't have a goal, ask yourself if you really need it". [doc]
  - Lesson: each Kinetics screen states the one coaching question it answers (design guide §2 already does this per screen). [analysis]

**What not to copy.** Generic tiled-panel dashboards. Those are the "generic SaaS template" CLAUDE.md warns against.

Sources: [Carbon – Data visualisation colour palettes](https://carbondesignsystem.com/data-visualization/color-palettes/) · [Carbon – colour and accessibility](https://carbondesignsystem.com/guidelines/accessibility/color) · [Grafana – Dashboard best practices](https://grafana.com/docs/grafana/latest/visualizations/dashboards/build-dashboards/best-practices/) · [Grafana – 3 tips for dashboard design](https://grafana.com/blog/3-tips-to-improve-your-grafana-dashboard-design)

### 1.10 Apple platform guidance: HIG Charts, Swift Charts accessibility

**Patterns worth learning.**
- **Charts need accessibility labels for values and components, plus elements people can navigate.** A descriptive headline does not replace them. [doc]
- **Use one chart type and consistent colours** across charts of the same data. [doc]
- **Audio graphs.** Swift Charts provides audio graphs and mark labels automatically. [doc] The native iOS app (P05) gets this almost for free; the web app must provide data tables as the accessible equivalent. [analysis]

Sources: [Apple HIG – Charts](https://developer.apple.com/design/human-interface-guidelines/charts) · [Apple HIG – Charting data](https://developer.apple.com/design/human-interface-guidelines/charting-data) · [WWDC22 – Design an effective chart](https://developer.apple.com/videos/play/wwdc2022/110340) · [WWDC21 – Bring accessibility to charts in your app](https://developer.apple.com/videos/play/wwdc2021/10122/)

### 1.11 Outdoor readability and accessibility standards

**Findings.**
- **Sunlight washes out the screen.**
  - Ambient light reflecting off the screen dominates under sunlight. One patent test measured a phone's sunlit contrast below 1.75:1. [doc: patent]
  - Display brightness and reflectance made large readability differences between tablets up to about 40 000 lux (2011 devices). [doc: DisplayMate]
  - A 2026 study found colour-discrimination thresholds grew by about 60% from the dimmest to the brightest surround. [doc: Waterloo GI 2026 paper]
  - Lesson: in the Outdoor theme, colour differences shrink. Rely on luminance contrast, shape and text, not hue. That supports D-014's Outdoor theme (2 px black borders, 7:1 text), which is still untested in real sun. [analysis]
- **WCAG 2.2:**
  - non-text contrast of 3:1 for meaningful graphics and controls (1.4.11);
  - colour never the only cue (1.4.1);
  - target size of at least 24×24 CSS px (2.5.8), while Apple's own guideline is 44×44 pt, which we already use. [doc]
  - I could not verify the 2.3.3 (Animation from Interactions) wording from the search results; read the W3C page before citing it.

Sources: [DisplayMate – Tablet brightness shoot-out](https://displaymate.com/Tablet_Brightness_ShootOut_1.htm) · [Surround-aware colour legibility (GI 2026, PDF)](https://cs.uwaterloo.ca/~dvogel/gi2026/papers/1075b.pdf) · [GSMArena – sunlight legibility test](https://www.gsmarena.com/gsmarena_labs_announces_sunlit_legibility_display_test-news-4105.php) · [W3C – Understanding 1.4.11 Non-text Contrast](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast) · [W3C – WCAG 2.2 quick reference](https://www.w3.org/WAI/WCAG22/quickref/)

---

## 2. Lessons for Kinetics, by topic

| Topic | Lesson | From |
|---|---|---|
| **Hierarchy** | The field is the base and recedes; markers and exceptions lead. Healthy athletes are quiet; stale, offline, no-fix and over-target states stand out ("dark cockpit"). | 1.4, 1.7 |
| **Density** | A full roster (22, ideally 30+) fits beside the field on an iPad without scrolling, like a timing tower. Detail goes into one selected athlete, not into every row. | 1.3, 1.1 |
| **Typography** | Tabular mono figures for live numbers (already in the design guide). Precision per metric from its real accuracy; round, never truncate; units always shown. | 1.3, 1.11 |
| **Colour semantics** | At most 3 alert colours with fixed meanings; red only for "needs action"; never red next to green as the only cue; perceptually uniform scales for intensity; identity by number, never by colour. | 1.4, 1.8, 1.9 |
| **Motion** | Update in steps, no fades on every change (F1 removed its fade for "visual overload"); animate only state changes that need attention, and respect reduced motion. | 1.3 |
| **Spatial awareness** | Numbered discs on a plain field are universally understood (the magnetic board). Show trails and heatmaps on request, not by default. | 1.6, 1.7 |
| **Charts** | Sparklines per athlete (small multiples) instead of one tangled multi-line chart; one chart type per question; a data table as the accessible equivalent. | 1.8, 1.10 |
| **Comparison** | Each athlete against their own baseline (rolling average), never a leaderboard of minors. | 1.1 |
| **Progressive disclosure** | A simple default view with an opt-in analytical view; a one-tap definition for every derived number. | 1.2, 1.3 |
| **Timelines** | Replay timeline with drill bands and event ticks in rows (later, P04/P06); sideline tagging that survives going offline. | 1.5 |
| **Outdoor and touch** | Under sun, hue differences collapse: use luminance, shape and text. Targets ≥ 44 pt. Outdoor theme to be tested in real sunlight. | 1.11 |
| **Absence is information** | Every missing marker or value says why (off-field, no fix, offline, not capable). | 1.4, our P01-M04 finding |

## 3. Directions that suit the mission (input to P02-M02)

P02-M02 asks for three substantially different working concepts. From this research, three directions are worth building on the live pipeline:

1. **Coaching instrument** (aviation and timing tower).
   - A quiet field plus a dense roster "tower"; dark-cockpit alerting; one selected athlete in detail.
   - Best for a single coach glancing during practice.
   - Risk: it can feel sparse to analysts.
2. **Tactical board** (magnetic board and broadcast).
   - The field fills the screen; markers carry the story; trails and drill overlays on demand; numbers appear on tap.
   - Best for spatial teaching and replay with players.
   - Risk: weaker for comparing many athletes' numbers at once.
3. **Session lab** (sports science and small multiples).
   - Per-athlete sparklines and drill comparison as the main view; the field is secondary.
   - Best for after-practice review.
   - Risk: too analytical during live practice, and it must avoid leaderboard framing.

**Direction D**, the approved "market board" (D-013/D-014), sits between 1 and 2. P02-M02 can use it as the baseline for comparison.

## 4. What not to copy (summary)
- Leaderboards or rankings of minors.
- Injury or "risk" language.
- Probabilities or predictions.
- Accuracy claims we cannot meet.
- Livery-style identity colours.
- Rainbow colour maps.
- 3D, AR or WebGL spectacle.
- Animation on every update.
- Tiled generic dashboards.
- Analyst-grade complexity on the default screen.
- Subscriptions or paywalled features.

## 5. Gaps and next steps
- **Paid products not used hands-on.** The interaction details of Catapult, STATSports, Hudl and VALD come from documentation and reviews. Validating them with real coaches is an open item (P08).
- **FAA standards not read in full.** HF-STD-001 §8.6 and HF-STD-002 are cited from their tables of contents. Read them before quoting specific rules.
- **WCAG 2.3.3 wording not verified.**
- **No real sunlight test** of the Outdoor theme or the concepts yet. P02-M02 should include a simple outdoor iPad check if the owner can do one.
- **Coaching needs are inferred, not validated** (carried over).
