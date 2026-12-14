# Kinetics iPhone athlete app: design research

Checked: 2026-12-13. Scope: design research only (no implementation).
Method: Apple HIG and developer pages were read from the DocC JSON endpoints (`developer.apple.com/tutorials/data/...json`) and their text was extracted locally. Other pages were read with curl or WebFetch. WebFetch passes the page through a summarizing model. Its quoted strings are the tool's verbatim extracts, but they were not compared character by character against the raw HTML, and they are labelled "READ (WebFetch)". SUMMARY means I only saw the source in search-result snippets or in a search tool's synthesis, not on the page itself.
Source IDs [S#] refer to the table at the end.

---

## 1. Apple Human Interface Guidelines and platform documentation

### 1.1 Onboarding [S1]
- If onboarding is needed, make it "fast, fun, and optional". (READ)
- Prefer teaching through doing, not instructions: "Teach through interactivity." (READ)
- Keep a required flow short: "design a brief, enjoyable experience that doesn't require people to memorize a lot of information." (READ)
- Put the permission request inside onboarding when the app cannot work without it: "If your app or game needs access to private data or resources before it can function, consider integrating the permission request into your onboarding flow." (READ)
- "Postpone nonessential setup flows or customization steps." (READ)
- Keep content to your own product: "they don't need to learn how to use the system or the device." (READ)

### 1.2 Privacy, requesting permission, pre-permission screens, purpose strings [S2]
- "Request access only to data that you actually need." Also: "asking for data before a person shows interest in the feature — can make it hard for people to trust your app." (READ)
- "Request permission only when your app clearly needs access to the data or resource." "Ideally, wait to request permission until people actually use an app feature that requires access." (READ)
- Purpose strings: "Aim for a brief, complete sentence that's straightforward, specific, and easy to understand. Use sentence case, avoid passive voice, and include a period at the end." Apple's good example is "The app records during the night to detect snoring sounds." Its bad examples are "Microphone access is needed for a better experience." and "Turn on microphone access." (READ)
- Rules for a pre-alert screen (directly relevant to the Kinetics disclosure screen):
  - "Include only one button and make it clear that it opens the system alert." (READ)
  - Using "Allow" on the custom button counts as manipulation. "Use a term like 'Continue' or 'Next' to title the single button in your custom screen or window, clarifying that its action is to open the system alert." (READ)
  - "Don't include additional actions in your custom screen or window, unless needed to obtain a legal consent. For example, don't provide a way for people to leave the screen or window without viewing the system alert — like offering an option to close or cancel." (READ)
  - Tension for Kinetics: a minor may want to back out ("this is not me" or "I don't want to join"). That exit belongs on the earlier confirm-identity and disclosure step, not on the screen that leads straight into the system location alert.
- Location button: grants one-time permission. It is not suited to a session that runs for a whole practice with the screen locked. (READ)

### 1.3 Location authorization and the location indicator [S3][S4][S5][S6]
- When In Use is "the preferred choice, because it has better privacy and battery life implications." (READ [S3])
- With background location updates enabled, "an app with When in Use authorization continues to run in the background when location services are active." When the app is not running, "the system doesn't launch an app with When in Use authorization to deliver new updates." (READ [S3]) Consequence: recording with a locked screen works under When In Use if the app starts location updates in the foreground, holds a background activity session, and has the Location updates background mode. If iOS terminates the app, recording does not resume on its own.
- `CLBackgroundActivitySession` "allows a when-in-use authorized app to receive location updates" (READ [S5]). The session must be created while the app is in the foreground (READ [S4]).
- Location indicator: "The background location usage indicator is a blue bar or a blue pill in the status bar on iOS". "Users can tap the indicator to return to your app." "For apps with When In Use authorization, the system changes the appearance of the status bar when the app uses location services in the background." (READ [S6]) The athlete therefore gets a system-level sign that recording is running, independent of anything Kinetics draws.
- Apple's iPhone status-icon guide: "Location services. An app is using Location Services." (READ (WebFetch) [S7]). That page does not describe the colors. The solid versus hollow arrow distinction appeared only in a community post (SUMMARY, not authoritative).

### 1.4 Live Activities (Lock Screen and Dynamic Island) [S8][S9][S10]
- Use them for bounded tasks: "Offer Live Activities for tasks and events that have a defined beginning and end. Live Activities work best for tracking short to medium duration activities that don't exceed eight hours." (READ [S8])
- Hard limits: "A Live Activity can be active for up to eight hours unless its app or a person ends it before this limit. After the eight-hour limit, the system automatically ends the Live Activity ... the Live Activity remains on the Lock Screen until a person removes it or for up to four additional hours ... As a result, a Live Activity remains on the Lock Screen for a maximum of 12 hours." (READ [S9])
- Data size: "Static and dynamic data for a Live Activity ... can't exceed a combined size of 4 KB." (READ [S9])
- A Live Activity "can't access the network or receive location updates". The app updates it through ActivityKit (READ [S9]). "In general, your app needs to be in the foreground to start a Live Activity." Updating and ending can happen from the background (READ [S9]).
- Stale state: `staleDate` and `isStale` let the UI show that its content is outdated (READ [S9]). Kinetics can use this for "last saved 3 min ago, offline".
- Updates: "Update a Live Activity only when new content is available." "Alert people only for essential updates." (READ [S8]) Push-based updates have a per-hour budget: "The system allows for a certain budget of ActivityKit push notifications per hour." (READ [S10]) Apple gives no number. Kinetics would update the Live Activity locally from the app, so the push budget mostly does not apply.
- Content: "Focus on important information that people need to see at a glance." "Avoid displaying sensitive information. Live Activities are prominently visible and could be viewed by casual observers." (READ [S8])
- Legibility: "Use large, heavier-weight text — a medium weight or higher." (READ [S8])
- Interactivity: "prefer limiting it to a single element to help people avoid accidentally tapping the wrong control". Workouts are named as an example of pause and resume controls (READ [S8]).
- End promptly: "Always end a Live Activity immediately when the task or event ends". Dismissal time: "In most cases, 15 to 30 minutes is adequate." (READ [S8])
- Make it easy to turn off in the app. Otherwise people "may choose to turn off Live Activities in Settings altogether." (READ [S8])
- Presentations: compact, minimal, expanded, and Lock Screen are all required. A limited-width compact view must fit "a 28pt-diameter circle". The Lock Screen margin is "14 points". (READ [S8])
- Always On: "the system doesn't perform animations on Always-On displays with reduced luminance". Check contrast on Always On (READ [S8]). The Always On HIG says to "Hide sensitive information" and "Keep important content legible and dim nonessential content" (READ [S11]).

### 1.5 Dynamic Island
- There is no separate Dynamic Island HIG page (the JSON returned 404). Its guidance lives in the Live Activities page [S8]: compact leading and trailing views "read as a single piece of information", the minimal view should show "updated information rather than just a logo", and "Don't add elements to your app that draw attention to the Dynamic Island." (READ)

### 1.6 Workouts [S12]
- "Use a distinct visual appearance to indicate an active workout." (READ)
- "Provide workout controls that are easy to find and tap ... make it easy for people to pause, resume, and stop a workout, be sure to provide clear feedback that indicates when a session starts or stops." (READ)
- When a sensor is unavailable, explain it in plain language. Example from the Workout app: "water may prevent a heart-rate measurement". This matches the Kinetics rule "unknown = unavailable". (READ)
- "Provide a summary at the end of a session." "Discard extremely brief workout sessions." (READ)
- "When a session requires movement, use large font sizes, high-contrast colors, and arrange text so that the most important information is easy to read." (READ)
- "Avoid distracting people from a workout with information that's not relevant." (READ)

### 1.7 Accessibility, typography, Dark Mode, color [S13][S14][S15][S16][S17]
- Control size for iOS: "44x44 pt" by default, "28x28 pt" minimum (accessibility table). Buttons: "a button needs a hit region of at least 44x44 pt". (READ [S13][S18])
- Contrast (Accessibility Inspector, WCAG AA): text up to 17 pt needs 4.5:1. Text at 18 pt, or bold text at any size, needs 3:1. (READ [S13]) The Dark Mode page says: "For custom foreground and background colors, strive for a contrast ratio of 7:1, especially in small text." (READ [S15])
- Text size: "give people the option to enlarge text by at least 200 percent". Default body text is 17 pt and the minimum is 11 pt on iOS. "Keep text truncation to a minimum as font size increases." (READ [S13][S14])
- "Convey information with more than color alone." (READ [S13])
- Reduce Motion: reduce "automatic and repetitive animations, including zooming, scaling, and peripheral motion", for example by "Replacing transitions in x-, y-, and z-axes with fades". (READ [S13])
- VoiceOver: "Provide alternative labels for all key interface elements." (READ [S16])
- Dark Mode: people "expect all apps and games to respect their preference". Test with Increase Contrast and Reduce Transparency (READ [S15]). Color: supply light, dark, and increased-contrast variants for custom colors (READ [S17]).
- Haptics: "prefer playing short haptics that complement discrete events". Use system patterns only for their documented meanings (READ [S19]). Useful for confirming start and stop when the athlete is not looking at the screen.

### 1.8 Buttons, destructive actions, confirmations [S18][S20][S21]
- "Don't assign the primary role to a button that performs a destructive action, even if that action is the most likely choice." (READ [S18])
- "Avoid displaying alerts for common, undoable actions ... when people take an uncommon destructive action that they can't undo, it's important to display an alert". (READ [S20])
- Use specific button titles, not OK: "A specific button title like 'Erase,' 'Convert,' 'Clear,' or 'Delete'". "Always use 'Cancel' to title a button that cancels an alert's action." (READ [S20])
- Use an action sheet or confirmation dialog for choices about an intentional action. Keep it to four buttons or fewer, including Cancel (READ [S21]).
- Applied to Kinetics: stopping tracking is the privacy-protective action. Stopping cannot be undone (rejoining needs the coach), but leaving tracking on by mistake is the worse failure (ICO, §4). Confirm Stop in one light step ("Stop sharing?" with "Stop" and "Keep recording"). Do not use hold-to-stop or multi-step friction.

### 1.9 Entering data and text fields for short codes [S22][S23][S24]
- "Get information from the system whenever possible". "offer choices instead of requiring text entry". "Dynamically validate field values". "make the button available only after people enter the data you require." (READ [S22])
- "show the appropriate keyboard type". Use a number formatter or numeric-only input. Use a separate label because placeholder text disappears (READ [S23]).
- `UITextContentType.oneTimeCode` is "A property that defines the content in a text input area as a one-time code." (READ abstract [S24]) It is meant for SMS or email verification codes. Using it for a session code may cause AutoFill to offer unrelated SMS codes. This needs device testing (assumption).

### 1.10 QR scanning [S25][S26][S27]
- No dedicated HIG page on QR scanning was found. `DataScannerViewController` reads "QR codes" from live camera video. It requires `NSCameraUsageDescription` and a system camera consent (READ [S25]).
- Alternative with no camera permission in the app: encode the join URL as a Universal Link. Scanning it with the system Camera app opens Kinetics directly ("Prepare your app to respond to an incoming universal link." [S27], READ abstract only). This avoids one permission prompt for minors. It relies on Universal Links, which need an associated-domains file on a domain the school controls. That conflicts with self-hosted installs on arbitrary hosts and needs design work (unconfirmed).
- App Clips (launch from QR, no install) are not usable for tracking: "App Clips can't perform background activity", "App Clips can't request continuous location access", and When In Use authorization "resets automatically the next day at 4:00 a.m." Core Motion and HealthKit provide "no functionality at runtime". (READ [S26][S28]) Locked-screen recording therefore needs the full app.

### 1.11 Wallet passes as a compact identity card [S29]
- "Keep the pass front uncluttered. Show essential information ... in the header so people can see it when the pass is collapsed". "Primary field: Shows the most important information people need." "Make your pass instantly identifiable." (READ)
- Lesson: the "Is this you?" step and the joined-session card can borrow the pass structure. One primary field (athlete display name and number), a header (organization and session), and the rest secondary.

---

## 2. Comparable patterns

### 2.1 Apple Workout (Watch) [S30][S12]
- Pause: "To pause the workout at any time, press the side button and the Digital Crown at the same time." End: swipe right, tap End, then view a summary. (READ (WebFetch) [S30])
- Lesson: controls live off the main metrics view (swipe), so the glance view holds no accidental-tap targets. Ending leads to a summary. I did not read an Apple Support page for the iPhone Workout app (the page's content renders client-side). Not confirmed.

### 2.2 Strava / Nike Run Club [S31][S32]
- Strava Live Activity: "Live Activities display elapsed time, distance, and pace." To stop, tap the Live Activity, which opens Strava. (READ (WebFetch) [S31]) The stop control is in the app, not on the Lock Screen.
- Strava's flow per its help pages: Pause, then Finish, then Save or Discard. No hold-to-finish gesture is documented (SUMMARY [S32]). I could not confirm a "hold to stop" pattern for Strava or NRC from primary sources. It is widely reported anecdotally but unverified here.
- GPS warm-up: a Strava help page advises allowing "plenty of time (5 or 10 minutes)" for a receiver to lock on, and notes "GPS signal lost" reporting (READ (WebFetch), from support.strava.com article 216917917, which is about GPS inaccuracy, not Auto-Pause). For Kinetics this supports a "waiting for GPS" state rather than pretending to record good positions immediately.
- Auto-pause is not applicable to Kinetics. Pausing would hide data the coach expects. Standing still is a valid observation.

### 2.3 Numeric comparison (Bluetooth) [S33]
- Bluetooth SIG blog: "the two devices each compute six-digit confirmation values that are displayed to the user on their respective devices". "The user is expected to check that these six-digit values match and to confirm if there is a match." Numeric comparison "just need to two buttons, YES and NO". It "provides enhanced protection against threats like eavesdropping and MITM." (READ (WebFetch) [S33])
- Method-confusion caveat: researchers showed that attacks are possible if users type a comparison value into a passkey-entry prompt. The SIG recommends UI that keeps the two clearly distinct (SUMMARY [S34]).
- Applied to Kinetics (4-digit match for code joins): show the number large on the athlete phone with the label "Show this to your coach". The coach screen shows the number beside the athlete's name, with Approve and Reject. Never ask anyone to type the number, which keeps it a comparison and not a passkey. Four digits gives about 1 in 10,000 against guessing. That is acceptable only because the coach also checks the name and the athlete is physically present. This is my reasoning, not a sourced claim.

### 2.4 Meeting join by code (Zoom) [S35]
- "Enter your meeting ID provided by the host/organizer." Then: "You will either join the meeting automatically or be placed in the waiting room until the host admits you." (READ (WebFetch))
- Lesson: "waiting for your coach to approve" is a familiar, legible state. Show it as its own screen with a Cancel option.

### 2.5 Team apps: TeamSnap, Catapult [S36][S37]
- TeamSnap ONE: "Type in the code your coach shared with you." "If the code is valid, you'll be taken to the team join flow." On desktop, a QR code is shown "to scan with your phone". Then you pick your player from the roster. (READ (WebFetch) [S36]) This confirms the pattern of a code or QR followed by picking yourself from a roster. Note that TeamSnap requires an account; Kinetics does not.
- Catapult One: the pod records on movement, shows a GPS lock with lights ("all three lights will flash green"), and syncs after the session ("1 New Session Found", "Sync Session"). (SUMMARY [S37]; the help site returned 403 to direct fetch.) Lesson: professional systems treat "GPS locked" and "data synced" as explicit, visible states.
- Hudl: no relevant public athlete check-in documentation found (not researched further).

---

## 3. Outdoor readability and glanceable design [S38][S39][S40][S41][S13][S15]
- WCAG 2.2 SC 1.4.3: text contrast at least 4.5:1, and "Large-scale text and images of large-scale text have a contrast ratio of at least 3:1". (READ [S38])
- SC 1.4.11 Non-text contrast: UI components and graphics need a contrast ratio "of at least 3:1 against adjacent color(s)". (READ [S39])
- SC 2.5.8 Target Size (Minimum): "at least 24 by 24 CSS pixels". Apple's 44 pt is stricter and is the one to follow (READ [S40]).
- Sunlight: glare washes out displays. A patent reports a phone LCD in sunlight measuring "a contrast ratio less than 1.75". A 2026 Graphics Interface paper (Waterloo) argues for "surround-aware" contrast guidelines on mobile (SUMMARY [S41]). I found no authoritative design standard specific to sunlight. Practical inference: design to Apple's 7:1 target for key text, use large bold numerals, and do not rely on subtle tints or thin weights.
- Apple Workout HIG: large fonts and high contrast for people in motion (READ [S12]). Live Activity: medium weight or heavier (READ [S8]).

---

## 4. Trust and safety UX for minors and location sharing [S42][S43][S44][S2]
- UK ICO Age Appropriate Design Code, Standard 10 Geolocation (READ [S42]):
  - "Switch geolocation options off by default ... and provide an obvious sign for children when location tracking is active. Options which make a child's location visible to others should default back to 'off' at the end of each session."
  - "You should provide information at the point of sign-up, and each time the service is accessed that alerts the child to the use of geolocation data and prompts them to discuss this with a trusted adult if they don't understand what it means."
  - "provide a clear indication of when the child's location is and isn't being tracked (eg by use of a clear symbol visible to the user), and ensure that location tracking can't be left on inadvertently or by mistake."
  - Risk framing: tracking a child's location "can make children vulnerable to risks such as abduction, physical and mental abuse, sexual abuse and trafficking."
  - Granularity: "Do not collect more granular detail than you actually need".
- ICO Standard 13 Nudge techniques: "Do not use nudge techniques to lead or encourage children to provide unnecessary personal data or turn off privacy protections." It gives examples: a prominent "yes" button versus a small "no", positive framing for one option, and making the privacy option take more steps. (READ [S43])
- FTC "Bringing Dark Patterns to Light" (2022), press release: some dark patterns "are designed to intentionally steer consumers toward the option that gives away the most personal information". Children's apps are listed among the areas where dark patterns were found. (READ (WebFetch) press release [S44]; the full PDF was not read.)
- Apple: no "Allow"-styled buttons on pre-permission screens, and no deceptive pre-alerts (READ [S2]).
- Note: the ICO code is UK law guidance. Kinetics targets US schools first, so the code is cited as a design benchmark, not a compliance claim (consistent with CLAUDE.md). No US-specific (COPPA or FERPA) analysis was done.

---

## Lessons for Kinetics

1. **Keep one linear flow with no navigation chrome.** Scan or code, then "Is this you?", then disclosure, then system permission, then waiting for approval, then recording, then upload, then done. No tab bar or settings during the flow. Apple's App Clip guidance ("linear, easy-to-use, and focused", minimal screens and entry forms) and onboarding guidance ("fast", "doesn't require people to memorize") both point this way. [S1][S26]
2. **Make the disclosure the pre-permission screen, and follow Apple's rules for it exactly.** Use one button, titled "Continue" (never "Allow"), that opens the system location alert. Put the "Not me / Leave" exit on the identity step before it. The purpose string should be one active, specific sentence. Example: "Kinetics shares your location with your coach only during this practice session, and stops when the session ends." [S2]
3. **Show the disclosure on every join, not only the first time, and in plain words for teenagers.** State what is shared, who sees it, that sharing happens only during this session, and that it stops when the coach ends it or you tap Stop. Add a line suggesting they ask a parent or coach if unsure. [S42]
4. **Ask for When In Use only, with a background activity session. Never ask for Always.** This is Apple's "preferred choice", and iOS then shows the blue status-bar pill whenever Kinetics uses location in the background. That gives athletes a system-level recording sign. Request Bluetooth only when an HR strap is being paired. [S3][S5][S6][S2]
5. **Use one obvious recording state everywhere.** The in-app recording screen gets a distinct look (Apple: "distinct visual appearance to indicate an active workout"). Use a Live Activity on the Lock Screen and Dynamic Island that shows "Recording · [Team] · 0:42:10", a text state plus icon (not color alone), and a GPS or saved status. No sensitive data (no heart rate, no location) appears on the Lock Screen. [S12][S8][S13][S42]
6. **Design for Live Activity limits.** It must start in the foreground at join and ends at 8 hours (removed from the Lock Screen by 12 hours). Practices fit, but the app must keep recording state in-app independently and end the Live Activity immediately when the session ends, with a short dismissal (15–30 minutes, or immediate). Use `staleDate` so the activity says "not updated" when the app is offline or suspended, instead of showing a stale "Recording". Keep the payload under 4 KB. [S8][S9]
7. **Make Stop easy to reach, with one light confirmation, and never bury it.** The ICO says tracking must not be left on "inadvertently or by mistake", and ICO nudge guidance rejects making the privacy-protective option harder. Use a large, labelled Stop button (44 pt minimum, ideally much larger) and a confirmation dialog: "Stop sharing location?" with "Stop" and "Keep recording". Do not use hold-to-stop. Optionally add a single Live Activity button that opens the app to the Stop confirmation, which is Strava's pattern. [S42][S43][S20][S8][S31]
8. **Use the coach-matched number as a numeric comparison, never as passkey entry.** Show the 4 digits very large with the instruction "Show your coach this number". The coach compares and approves. The athlete never types it, which avoids the method-confusion trap. Show a Zoom-style "Waiting for coach to approve" screen with Cancel. [S33][S34][S35]
9. **For codes, use a numeric keypad, live validation, and an enabled Continue only when complete.** Use a visible label, not a placeholder. Do not tag the field `.oneTimeCode` until device testing shows that SMS AutoFill does not interfere. Prefer QR. Decide between in-app scanning (needs camera permission) and the system Camera opening a Universal Link (no camera permission, but needs a domain the school controls, which complicates self-hosting). [S22][S23][S24][S25][S27]
10. **Show the session and identity like a Wallet pass.** Organization and session go in the header. The primary field is the athlete's name and jersey number. Secondary details are optional. This gives one compact card for "Is this you?" and for the recording screen. [S29]
11. **Treat GPS readiness, offline buffering and upload as honest, visible states.** Examples: "Waiting for GPS" (Strava advises allowing time to lock on; Catapult shows a lock), "Saved on phone — will upload", "Uploading 1,240 readings", "All readings sent". If heart rate is unavailable, say why in plain words (Apple Workout pattern), never show 0. End with a short summary screen confirming that sharing has stopped. [S12][S32][S37]
12. **Make it glanceable in sunlight and accessible.** Target 7:1 contrast for primary text (minimum 4.5:1, and 3:1 for large or bold text and UI components). Use bold, large numerals and Dynamic Type up to 200% without truncating key states. VoiceOver labels on every control. Respect Reduce Motion, Dark Mode and Increase Contrast. Use short haptics to confirm start and stop when the athlete is not looking. [S13][S14][S15][S38][S39][S19][S41]

---

## Unconfirmed or open items
- Hold-to-stop in Strava or NRC: not confirmed from primary sources. Strava help describes Pause, then Finish.
- The iPhone Workout app's exact start, pause and end UI: the Apple Support page could not be read (renders client-side).
- Blue-pill appearance under When In Use plus `CLBackgroundActivitySession` on current iOS: documented [S6][S5] but not device-tested.
- `.oneTimeCode` AutoFill side effects on a session-code field: assumption, needs device testing.
- Universal Links for QR joining versus self-hosted installs on arbitrary domains: unresolved design question.
- Exact ActivityKit push budget numbers: Apple does not publish them.
- Sunlight readability: no authoritative design standard found. The guidance above is inferred from contrast standards plus secondary sources.
- Catapult and Bluetooth spec details: Catapult is SUMMARY only (403). Bluetooth is from the SIG blog, not the Core Spec text (Vol 3, Part H §2.3.5.1 not read).
- The ICO code is UK guidance and is used as a design benchmark only. It is not a claim of legal compliance.

---

## Sources (all checked 2026-12-13)

| ID | Title | URL | Status |
|---|---|---|---|
| S1 | HIG: Onboarding | https://developer.apple.com/design/human-interface-guidelines/onboarding | READ (JSON) |
| S2 | HIG: Privacy | https://developer.apple.com/design/human-interface-guidelines/privacy | READ (JSON) |
| S3 | Core Location: Requesting authorization to use location services | https://developer.apple.com/documentation/corelocation/requesting-authorization-to-use-location-services | READ (JSON) |
| S4 | Core Location: Handling location updates in the background | https://developer.apple.com/documentation/corelocation/handling-location-updates-in-the-background | READ (JSON) |
| S5 | CLBackgroundActivitySession | https://developer.apple.com/documentation/corelocation/clbackgroundactivitysession-3mzv3 | READ (JSON) |
| S6 | CLLocationManager.showsBackgroundLocationIndicator | https://developer.apple.com/documentation/corelocation/cllocationmanager/showsbackgroundlocationindicator | READ (JSON) |
| S7 | iPhone User Guide: Learn the meaning of the status icons | https://support.apple.com/en-asia/guide/iphone/iphef7bb57dc/ios | READ (WebFetch) |
| S8 | HIG: Live Activities | https://developer.apple.com/design/human-interface-guidelines/live-activities | READ (JSON) |
| S9 | ActivityKit: Displaying live data with Live Activities | https://developer.apple.com/documentation/activitykit/displaying-live-data-with-live-activities | READ (JSON) |
| S10 | ActivityKit: Starting and updating Live Activities with ActivityKit push notifications | https://developer.apple.com/documentation/activitykit/starting-and-updating-live-activities-with-activitykit-push-notifications | READ (JSON) |
| S11 | HIG: Always On | https://developer.apple.com/design/human-interface-guidelines/always-on | READ (JSON) |
| S12 | HIG: Workouts | https://developer.apple.com/design/human-interface-guidelines/workouts | READ (JSON) |
| S13 | HIG: Accessibility | https://developer.apple.com/design/human-interface-guidelines/accessibility | READ (JSON) |
| S14 | HIG: Typography | https://developer.apple.com/design/human-interface-guidelines/typography | READ (JSON) |
| S15 | HIG: Dark Mode | https://developer.apple.com/design/human-interface-guidelines/dark-mode | READ (JSON) |
| S16 | HIG: VoiceOver | https://developer.apple.com/design/human-interface-guidelines/voiceover | READ (JSON) |
| S17 | HIG: Color | https://developer.apple.com/design/human-interface-guidelines/color | READ (JSON) |
| S18 | HIG: Buttons | https://developer.apple.com/design/human-interface-guidelines/buttons | READ (JSON) |
| S19 | HIG: Playing haptics | https://developer.apple.com/design/human-interface-guidelines/playing-haptics | READ (JSON) |
| S20 | HIG: Alerts | https://developer.apple.com/design/human-interface-guidelines/alerts | READ (JSON) |
| S21 | HIG: Action sheets | https://developer.apple.com/design/human-interface-guidelines/action-sheets | READ (JSON) |
| S22 | HIG: Entering data | https://developer.apple.com/design/human-interface-guidelines/entering-data | READ (JSON) |
| S23 | HIG: Text fields | https://developer.apple.com/design/human-interface-guidelines/text-fields | READ (JSON) |
| S24 | UITextContentType.oneTimeCode | https://developer.apple.com/documentation/uikit/uitextcontenttype/onetimecode | READ (abstract) |
| S25 | VisionKit: DataScannerViewController | https://developer.apple.com/documentation/visionkit/datascannerviewcontroller | READ (JSON) |
| S26 | HIG: App Clips | https://developer.apple.com/design/human-interface-guidelines/app-clips | READ (JSON) |
| S27 | Supporting universal links in your app | https://developer.apple.com/documentation/xcode/supporting-universal-links-in-your-app | READ (abstract only) |
| S28 | App Clip: Choosing the right functionality for your App Clip | https://developer.apple.com/documentation/appclip/choosing-the-right-functionality-for-your-app-clip | READ (JSON) |
| S29 | HIG: Wallet | https://developer.apple.com/design/human-interface-guidelines/wallet | READ (JSON) |
| S30 | Apple Watch User Guide: Start a workout | https://support.apple.com/guide/watch/start-a-workout-apdd16e8761a/watchos | READ (WebFetch) |
| S31 | Strava: Live Activities on iOS | https://support.strava.com/en-us/articles/15401559-strava-live-activities-on-ios | READ (WebFetch) |
| S32 | Strava: Recording an activity (and GPS article 216917917) | https://support.strava.com/hc/en-us/articles/216917397-Recording-an-Activity | SUMMARY (recording flow); GPS article READ (WebFetch) |
| S33 | Bluetooth SIG blog: Bluetooth Pairing Part 4 (Numeric Comparison) | https://www.bluetooth.com/blog/bluetooth-pairing-part-4/ | READ (WebFetch) |
| S34 | Bluetooth SIG: Method-confusion security notice | https://www.bluetooth.com/learn-about-bluetooth/bluetooth-technology/bluetooth-security/method-vulnerability/ | SUMMARY |
| S35 | Zoom: Joining a Zoom meeting | https://support.zoom.com/hc/en/article?id=zm_kb&sysparm_article=KB0060732 | READ (WebFetch) |
| S36 | TeamSnap ONE: How to join and connect with your player's team | https://teams-help.teamsnap.com/article/3004-how-to-join-and-connect-with-your-player-s-team-in-teamsnap-one | READ (WebFetch) |
| S37 | Catapult One support (pairing, GPS lock, sync) | https://onesupport.catapultsports.com/hc/en-us/articles/7443846356367-Pairing-and-Syncing-Your-Pod-Pod-With-1-Vertical-Light | SUMMARY (403 on fetch) |
| S38 | W3C: Understanding SC 1.4.3 Contrast (Minimum), WCAG 2.2 | https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html | READ |
| S39 | W3C: Understanding SC 1.4.11 Non-text Contrast | https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html | READ |
| S40 | W3C: Understanding SC 2.5.8 Target Size (Minimum) | https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html | READ |
| S41 | Sunlight readability: GI 2026 Waterloo paper; sunlight-readable phone patent | https://cs.uwaterloo.ca/~dvogel/gi2026/papers/1075b.pdf ; https://image-ppubs.uspto.gov/dirsearch-public/print/downloadPdf/7853288 | SUMMARY |
| S42 | ICO Age Appropriate Design Code, Standard 10: Geolocation | https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/childrens-information/childrens-code-guidance-and-resources/age-appropriate-design-a-code-of-practice-for-online-services/10-geolocation/ | READ |
| S43 | ICO Age Appropriate Design Code, Standard 13: Nudge techniques | https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/childrens-information/childrens-code-guidance-and-resources/age-appropriate-design-a-code-of-practice-for-online-services/13-nudge-techniques/ | READ |
| S44 | FTC press release: report on dark patterns (Sept 2022) | https://www.ftc.gov/news-events/news/press-releases/2022/09/ftc-report-shows-rise-sophisticated-dark-patterns-designed-trick-trap-consumers | READ (WebFetch); full PDF not read |
