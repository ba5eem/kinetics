# P08-M02 — iPhone athlete app: three design concepts

_2026-12-13 · Status: **approved.** The owner chose the recommended direction on 2026-12-13 ("Go with your
recommendation, continue") and approved the refined design (§7, working preview **`/athlete-app/refined`**, which
`/athlete-app` opens) with P08-M02 on 2026-12-13 ("Approved, continue"): [D-046](../../DECISIONS.md#d-046--p08-m02-iphone-athlete-app-design-guided-steps-with-a-pass-card-and-a-full-screen-recording-state),
[ROADMAP P08-M02](../../ROADMAP.md#p08-m02--ios-application-design). It is the design the iOS app builds on. §1–§6 are the **initial comparison** written
before that choice and are kept as history; where the previews changed since, the text says so._

The athlete app does one job: record this phone during one authorized session, and nothing else (`docs/ios/architecture.md` §2). These concepts design the whole workflow from the roadmap:

open → scan the QR code or type a code → confirm identity → read the tracking disclosure → grant location → join → record → session ends → finish uploading.

## 1. How the concepts were built

Each concept is a working preview in the coaching web app at **`/athlete-app/guided`**, **`/athlete-app/pass`** and **`/athlete-app/glance`** (sign-in required).
- The previews show a simulated iPhone (390 × 844 points) beside preview controls.
- The controls play the coach and the world:
  - the kind of code: invitation, session code, wrong, expired or used;
  - online or offline;
  - heart-rate strap or none;
  - coach approves, declines, ends the session or removes the phone;
  - location turned off;
  - the pass runs out;
  - lock the phone;
  - +1 minute.

All three concepts share one tested state machine (`apps/web/src/lib/athlete-flow.ts`, 9 unit tests). That machine mirrors the planned app:
- the enrollment steps of `docs/ios/architecture.md` §4;
- the stop reasons of KineticsCore's `RecordingGate`.

What differs between the concepts is how each screen asks and shows.

The previews are honest about what they are:
- They use no camera, location or network, and send nothing.
- The school, session and athletes are synthetic and labelled so.
- The iOS location prompt and the Lock Screen are drawn only to show the flow; on an iPhone they belong to the system.
- The disclosure text is the server's real `TRACKING_DISCLOSURE`, word for word.

**This is not the iOS app.** No Swift UI was written, and nothing here was run on an iPhone.

## 2. Research and lessons

Full research, with 44 sources checked 2026-12-13, is in [`docs/ios/athlete-design-research.md`](../ios/athlete-design-research.md). Sources include:
- Apple HIG pages on onboarding, privacy, Live Activities, workouts, accessibility, alerts and Wallet passes;
- Apple developer documentation on location and App Clips;
- Bluetooth numeric comparison;
- Zoom and TeamSnap join flows;
- WCAG 2.2;
- the UK ICO children's code (geolocation and nudge standards), used as a design benchmark, not a legal claim.

How each lesson was applied in all three concepts:

| Lesson (research §Lessons) | Applied as |
|---|---|
| One straight-line flow, no tab bar or settings | Every concept is a single path with Back where it is safe |
| Pre-permission screen: one "Continue" button, never "Allow"; the exit belongs earlier | A and C: a location screen with only **Continue**. "Not me" and "Don't join" come on the identity and disclosure steps before it. B: see §4 weaknesses |
| Disclosure on every join, in plain words; suggest asking a trusted adult | All: the server's text plus "Not sure? Ask your coach or a parent" |
| When In Use only, never Always; the system's blue indicator | All say "Kinetics never asks for Always". The status bar shows the location arrow while recording, and the blue pill on the Lock Screen |
| One unmistakable recording state; Live Activity without heart rate or location | All: a recording state with glyph and words, and a Lock Screen activity that shows only state, time and upload status |
| Stop easy, with one light confirmation; no hold-to-stop | All: a large Stop button and one "Stop sharing?" dialog with **Keep recording** and **Stop**. A hold-to-stop control was drafted for C, then removed after the research (ICO: tracking must not be left on "by mistake"; a privacy action must not be harder) |
| The 4-digit number is compared, never typed | All: "Show your coach this number", very large, with "You don't type it anywhere" and Cancel |
| Code entry: visible labels, live checking, Continue only when complete | Shared form: a server field (remembered after the first join) and a code field with labels; Continue stays inactive until the code is long enough |
| Wallet-pass identity card | B is built on it; A uses a smaller version on "Is this you?" |
| Honest status messages; unavailable is never 0 | "No strap · not measured", "Not reachable · keeping readings", "N readings kept on this phone", "All readings sent", and a summary that says tracking is off |
| Sunlight and accessibility | Default, Dark and Outdoor themes. Glyph and words with every state. Targets of at least 44 px (most 56 px). axe passes on all three concepts at five form factors in every theme |

## 3. The three concepts

### A · Guided steps
![Concept A, light theme: start, identity, disclosure, location prompt, match number, recording offline, Lock Screen, finishing the upload](../screenshots/p08-m02-a-guided.webp)

One question per screen, with a five-part step bar (Code · You · Sharing · Location · Join) and the primary action at the bottom.
- **Recording** is a calm status screen: a large timer and a list of what is working (location, heart rate, coach's server, waiting to upload). This follows the approved Direction D "Recording" mockup.
- **Stop** asks once.
- **After a stop**, "Finishing the upload" shows a progress bar.
- **Done** summarises what was recorded, uploaded and deleted.

| Strengths | Weaknesses |
|---|---|
| Easiest to follow for a first-time 14-year-old; one decision at a time. | Most screens of the three: about 7 taps from opening to recording. |
| Closest to Apple's pre-permission rules: the location screen has one Continue and no exit. | The full disclosure is long on one screen; it needs scrolling on small phones and at large text sizes. |
| Closest to the approved Direction D mockups (D6 Join, D7 Recording), so it is the least new design work. | The recording screen is readable but not striking from a distance. |
| The step bar tells the athlete how far along they are. | |

### B · Session pass
![Concept B, light theme: no pass yet, review your pass, location prompt, match number, joined pass, recording offline, Lock Screen, receipt](../screenshots/p08-m02-b-pass.webp)

The session is a pass card, like a boarding pass. The header shows the organization and session, the main field shows the athlete and number, and the card says what it is valid until.
- **One review screen** holds who, where and what is shared. Who: with an invitation the card names the athlete; with a session code the person first chooses their name from the roster list ("Choose your name. Your coach will check it before you join."). Then a checkbox "I am <name>." and a four-line summary of the disclosure, with the full text one tap away, and a checkbox "I agree to share this during this session". **Join** stays off until a name is known and both boxes are ticked; choosing another name clears both (audit #188, 2026-12-14: the first build of this preview showed an invitation's "I am" box already ticked and not changeable, and had no "I am" box after choosing a name for a session code, so only the agreement box could be ticked).
- **One button**, "Join · continue to location", opens the iOS prompt.
- **The same card** then shows Waiting for coach → Joined → Recording (with the timer on the card) → Stopped · uploading → a **receipt** once tracking is off.
- **The Lock Screen Live Activity** is designed as the main recording view: the phone is expected to stay in a pocket.

| Strengths | Weaknesses |
|---|---|
| Fewest screens: code → review → prompt → start (about 6 taps, against 7 for A and 9 for C). | The review screen holds identity, disclosure and consent together, so it is dense, and the full text is hidden by default. That is weaker as informed consent for minors. |
| One object (the pass) carries the whole session; the receipt is a clear "tracking is off" ending. | The review screen also leads into the iOS prompt while offering an exit. Apple allows an exit on a pre-permission screen only "to obtain a legal consent", which this is arguably, but it is the least clean of the three. |
| Matches the Wallet pattern people already know; easy to show a coach. | Checkboxes are small targets inside large rows. |
| The best Lock Screen design: pass-like and quiet. | The card plus status list on the recording screen is the busiest view of the three. |

### C · Glance
![Concept C, light theme: start tiles, identity with large number, disclosure card 3 of 3, location prompt, match number, recording, recording offline, stopped and uploading](../screenshots/p08-m02-c-glance.webp)

Built to be read at arm's length in sunlight, by the athlete and by a coach looking over.
- **Very large words** (40 px headings, an 88 px timer, a 120 px jersey number on "Is this you?").
- **The disclosure is three short cards** ("Your location", "Who sees it", "What it is not"), with the full text one tap away on each.
- **Recording fills the whole screen with one state**, which changes as a whole when something needs attention:
  - **● Recording** on the theme's "up" colour;
  - **! Recording · on phone** on the warning colour when the server cannot be reached, with the number of readings kept;
  - **■ Stopped** on the inverse colour while uploading;
  - **✓ Tracking off** at the end.

| Strengths | Weaknesses |
|---|---|
| Readable from a distance and in sun; a coach can see at a glance across a group whether phones are recording. | The three summary cards paraphrase the disclosure. The full text is one tap away, but the summary must be kept in step with each new disclosure version (a review burden). |
| A failure state (offline) cannot be missed: the whole screen changes. | Large type leaves little room. Long names, a second language, or Dynamic Type at 200% will need careful layout. |
| The disclosure is easier for teenagers to read than a five-item list. | Full-screen colour states depend on the theme colours. In Dark, the warning state is dark yellow on near-black; it passes contrast but is less striking than in Outdoor. |
| Glyph-first states work without colour (✓ ● ! ■). | The most visually new of the three, so it moves furthest from the approved Direction D look. |

### Recording in every theme
![Recording while offline in concepts A, B and C: Light, then Dark, then Outdoor](../screenshots/p08-m02-recording-themes.webp)

### The preview page
![The concept A preview page: simulated phone, scenario controls, coach and world controls](../screenshots/p08-m02-preview-page.webp)

## 4. Comparison

| | A · Guided steps | B · Session pass | C · Glance |
|---|---|---|---|
| Taps from open to recording (invitation, QR) | 7 | 6 | 9 (three disclosure cards) |
| Disclosure | Full text, one screen | 4-line summary + full text on tap | 3 cards + full text on tap |
| Apple pre-permission rule | Clean | Arguable (exit on the same screen) | Clean |
| Readable at arm's length / in sun | Good | Fair | Best |
| Lock Screen activity | Text card | Pass card (best) | Full-colour state |
| Closeness to approved Direction D | Closest | Medium | Furthest |
| New design and engineering work in P08-M03 | Least | Medium | Medium |

## 5. Recommendation (as presented before the owner's choice)

**A · Guided steps as the base, with two parts borrowed:**
- **C's full-screen recording state.** The whole screen changes, with glyph and words, when readings are kept on the phone. This is the most important thing for a phone in a pocket on a field.
- **B's pass card**, for "Is this you?" and the Lock Screen Live Activity.

Reasons:
- A is the cleanest on informed consent and Apple's permission rules, which matter most for minors' location.
- A is closest to the approved Direction D design.
- C and B each have one part that is clearly better than A's equivalent.

The owner may prefer otherwise: B if fewer taps matter most, or C if sideline readability matters most. *(The owner chose this recommendation on 2026-12-13; see §7 and D-046.)*

### Open items for whichever direction is chosen (as listed before the choice; their current state is at the end of §7)
- **A "waiting for GPS" state.** Research lesson 11: the phone should not claim good positions before a fix. It is not yet in any concept; it will be added in refinement.
- **Uploading after the session ends needs a server change.** Today `POST /v1/telemetry` refuses readings once a session has ended (409, `apps/server/src/app.ts`). So readings still on an offline phone when the coach ends the session would be lost. The concepts show the proposed behaviour (they upload); the server change is proposed for P08-M04 and is not built.
- **QR route.** In-app scanning needs camera permission. The system Camera can open a Universal Link without it, but that needs a domain in the app's entitlements, which conflicts with self-hosting on any domain (D-045). The concepts show in-app scanning.
- **Haptics on start and stop, Dynamic Type at 200%, VoiceOver order:** to be checked in SwiftUI on a device (P08-M03). The web preview cannot show them.
- **Heart-rate strap pairing (Bluetooth permission)** is P08-M05 and not designed here. The previews show a strap only as connected or not.

## 6. Verification (2026-12-13, this cloud container)

- Flow state machine: `apps/web/src/lib/athlete-flow.test.ts`, 9 tests passed.
- e2e: `e2e/tests/athlete-app.spec.ts`, 7 tests passed; the full suite, 55 of 55. Coverage:
  - each concept walks invitation → record → offline → Lock Screen → stop → upload → done;
  - each concept walks wrong code → session code → approximate location refused → fixed in Settings → match number → coach approves → record → coach removes the phone while offline (readings deleted, not uploaded);
  - concept switching keeps the theme.
- Accessibility: `e2e/tests/a11y.spec.ts` covers three concept screens (A at the disclosure, B at the review, C recording offline). Each was checked in three themes at five form factors: axe (WCAG 2.2 AA + best practice), touch targets of at least 44 px, no sideways scrolling, and no animation with reduced motion. 0 problems after two fixes:
  - the Stop button's text colour in Dark;
  - a hover hint left open by focus during the check.
- Screenshots were taken from the Docker stack (`docker compose up --build` images) at 2× scale.
- Not verified: anything on an iPhone, or in SwiftUI.

## 7. Refined direction (owner's choice and approval, 2026-12-13) — the current design

The owner chose the recommendation on 2026-12-13: "Go with your recommendation, continue", and approved this refined design with P08-M02 the same day ("Approved, continue", D-046). It is a working preview at **`/athlete-app/refined`**, which `/athlete-app` opens. Concepts A–C stay available as the historical comparison.

![Refined direction, light theme: the whole flow from start to the match number](../screenshots/p08-m02-refined-flow.webp)

What comes from where:

| Part | From |
|---|---|
| One question per screen, step bar, code entry, disclosure, the location pre-permission screen with a single Continue, finishing the upload | A · Guided steps |
| "Is this you?" / "Who are you?", "You're in" and the end receipt, shown on the pass card | B · Session pass |
| Lock Screen Live Activity: pass-style, state + time + upload status only | B, coloured as a whole when something needs attention (from C) |
| Recording: a full-width state band that changes as a whole, with a very large timer, above A's status list | C · Glance |

**New: waiting for GPS** (research lesson 11; missing from all three concepts):
- After Start, the phone records nothing until it has a usable position. The band reads "! Waiting for GPS · Stay outdoors, away from buildings. Nothing is recorded until the position is good."
- If the position is lost later, the band reads "Position lost. Nothing is recorded until it is back".
- Readings already on the phone still upload while it searches.
- The Lock Screen says "Nothing recorded until GPS is back".
- Preview control: GPS · Position / Searching.
- Tested in the flow model: no readings while searching.
- The rule for "usable" is KineticsCore's `FixMapping`, which refuses approximate, invalid or simulated fixes. Whether to also wait for a minimum accuracy is a P08-M03 question, to be measured on devices.

**What the coach sees before approval** (audit #198, 2026-12-14). A session-code join request already reaches the coach: the chosen name and number, a short description of the phone and the match number (`EnrollmentRequest`). So the copy separates *the coach seeing the request* from *tracking*:
- The review ("Who are you?" / "Review your pass") names the school, the team when there is one, the session and the chosen athlete. For a session code it adds, before anything is sent: "When you join, your coach gets a join request with the name and number you choose, a short description of this phone and a 4-digit number to compare. No location is recorded or sent until your coach approves and you press Start recording."
- Waiting says the coach can see the request now, and that no location is recorded or sent until approval and Start. It no longer says "Nothing is shared".
- Declined says the coach saw the request and did not approve it, and that no location was recorded or sent. Cancel withdraws the request.
- The texts live in one place (`JOIN_REQUEST_TEXT` in `apps/web/src/lib/athlete-flow.ts`) and are shared by all four previews. The SwiftUI app should use the same wording.
- Screenshots above predate this change.

Recording states, in priority order. Each has a glyph and words, and the band's colour changes with it:
1. **! Waiting for GPS** (warning colours).
2. **! Recording · on phone**, with the count of readings kept (warning colours).
3. **● Recording · ✓ Sent to your coach** ("up" colour).

![Refined recording states in Light, Dark and Outdoor: waiting for GPS, recording, recording offline, Lock Screen](../screenshots/p08-m02-refined-recording.webp)

![The refined preview page](../screenshots/p08-m02-refined-page.webp)

Unchanged from §5, still open: uploading after the session ends (server change, P08-M04); the QR route; haptics, Dynamic Type and VoiceOver order (checked in SwiftUI on a device, P08-M03); strap pairing (P08-M05).

### Verification of the refinement (2026-12-13, this cloud container)
- Flow model: 11 tests passed (2 new, for waiting for GPS).
- `e2e/tests/athlete-app.spec.ts`: 11 of 11 passed:
  - the two walks for each of the four previews;
  - a new waiting-for-GPS walk (nothing recorded while searching; the Lock Screen says so; recording resumes with a position);
  - concept switching.
- Accessibility (`a11y.spec.ts`, `A11Y_ONLY=app`): the refined preview recording while waiting for GPS, plus the three concepts, in 3 themes at 5 form factors. 0 problems.
- Full e2e suite (fresh database): 58 of 58 passed.
- Screenshots were taken from freshly built Docker images.

**Live announcements and screen-reader verification path (audit #200):**
- The elapsed timer (`aa-timer`) and changing upload/offline counts are exposed on demand (`aria-label`, `role="progressbar"`) and are intentionally kept out of `aria-live="polite"` regions so per-second ticks do not interrupt or drown out state transitions.
- A single mounted polite live region (`data-testid="aa-live-status"`, `aria-live="polite" aria-atomic="true"`, driven by `statusAnnouncement` in `apps/web/src/lib/athlete-flow.ts`) announces only meaningful state transitions: GPS loss, GPS recovery, connection loss, stop, and tracking-off completion.
- Automated regression coverage (`e2e/tests/athlete-app.spec.ts`) attaches a `MutationObserver` to every `[aria-live]` element during recording ticks (online and offline) to confirm zero live-region mutations while the timer and queue count advance, and verifies concise announcements on GPS loss, recovery, offline, and stop.
- Manual screen-reader verification path (not yet run on physical assistive hardware): open `/athlete-app/refined` and `/athlete-app/glance` with VoiceOver (macOS Safari / iOS Safari) or NVDA (Windows Firefox/Chrome), start recording, let 10 seconds pass online and 10 seconds offline (confirm no per-second timer or queue chatter is spoken), then toggle GPS to Searching and back to Position, toggle Network to Offline, and press Stop → confirm each transition produces a single concise announcement and the timer/count remain readable when focused.

