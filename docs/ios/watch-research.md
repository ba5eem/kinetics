# Apple Watch: research for P08-M07

_Sources checked 2026-12-13 (forum quotes W5, W23, W25 re-read independently). Apple documentation was read through its JSON endpoint; forum answers are quoted with the poster's role. Nothing here has been tried on a real iPhone or Apple Watch._

## Sources

| ID | Source | URL |
|---|---|---|
| W1 | HKWorkoutSession | https://developer.apple.com/documentation/healthkit/hkworkoutsession |
| W2 | Running workout sessions | https://developer.apple.com/documentation/healthkit/running-workout-sessions |
| W3 | HKStatistics mostRecentQuantity() | https://developer.apple.com/documentation/healthkit/hkstatistics/mostrecentquantity() |
| W4 | HKLiveWorkoutBuilder | https://developer.apple.com/documentation/healthkit/hkliveworkoutbuilder |
| W5 | Developer Forums 855185 (Apple DTS engineer, heart-rate frequency) | https://developer.apple.com/forums/thread/855185 |
| W6 | startMirroringToCompanionDevice | https://developer.apple.com/documentation/healthkit/hkworkoutsession/startmirroringtocompaniondevice(completion:) |
| W7 | workoutSessionMirroringStartHandler | https://developer.apple.com/documentation/healthkit/hkhealthstore/workoutsessionmirroringstarthandler |
| W8 | WWDC23 session 10023, "Build a multi-device workout app" | https://developer.apple.com/videos/play/wwdc2023/10023/ |
| W9 | sendToRemoteWorkoutSession(data:) | https://developer.apple.com/documentation/healthkit/hkworkoutsession/sendtoremoteworkoutsession(data:completion:) |
| W10 | workoutSession(_:didReceiveDataFromRemoteWorkoutSession:) | https://developer.apple.com/documentation/healthkit/hkworkoutsessiondelegate/workoutsession(_:didreceivedatafromremoteworkoutsession:) |
| W11 | workoutSession(_:didDisconnectFromRemoteDeviceWithError:) | https://developer.apple.com/documentation/healthkit/hkworkoutsessiondelegate/workoutsession(_:diddisconnectfromremotedevicewitherror:) |
| W12 | startWatchApp(with:completion:) | https://developer.apple.com/documentation/healthkit/hkhealthstore/startwatchapp(with:completion:) |
| W13 | WKApplicationDelegate handle(_:) | https://developer.apple.com/documentation/watchkit/wkapplicationdelegate/handle(_:)-1pfoc |
| W14 | Building a multidevice workout app (sample) | https://developer.apple.com/documentation/healthkit/building-a-multidevice-workout-app |
| W15 | HKWorkoutActivityType.americanFootball | https://developer.apple.com/documentation/healthkit/hkworkoutactivitytype/americanfootball |
| W16 | HKWorkoutBuilder discardWorkout() | https://developer.apple.com/documentation/healthkit/hkworkoutbuilder/discardworkout() |
| W17 | HealthKit entitlement | https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.developer.healthkit |
| W18 | NSHealthShareUsageDescription / NSHealthUpdateUsageDescription | https://developer.apple.com/documentation/bundleresources/information-property-list/nshealthshareusagedescription |
| W19 | Protecting user privacy (HealthKit) | https://developer.apple.com/documentation/healthkit/protecting-user-privacy |
| W20 | WKBackgroundModes | https://developer.apple.com/documentation/bundleresources/information-property-list/wkbackgroundmodes |
| W21 | WKCompanionAppBundleIdentifier | https://developer.apple.com/documentation/bundleresources/information-property-list/wkcompanionappbundleidentifier |
| W22 | WCSession sendMessage / isReachable / transferUserInfo | https://developer.apple.com/documentation/watchconnectivity/wcsession |
| W23 | Developer Forums 774953 (Apple DTS, Health sync not real time) | https://developer.apple.com/forums/thread/774953 |
| W24 | Developer Forums 24582 (Apple Frameworks Engineer, sync does not stream) | https://developer.apple.com/forums/thread/24582 |
| W25 | Developer Forums 765469 (Apple DTS, mirroring not in simulators) | https://developer.apple.com/forums/thread/765469 |
| W26 | App Review Guidelines (updated 2026-10-16) | https://developer.apple.com/app-store/review/guidelines/ |
| W27 | Get the most accurate measurements using your Apple Watch (2026-03-10) | https://support.apple.com/en-us/105002 |
| W28 | Important safety information for Apple Watch | https://support.apple.com/guide/watch/apdcf2ff54e9/watchos |

## Findings

### Live heart rate comes from a workout session on the watch
- "All workout sessions generate high-frequency heart rate samples" [W1]. A live builder reports new samples to `workoutBuilder(_:didCollectDataOf:)`, and `statistics(for:)` gives the most recent value [W2][W3].
- How often: an Apple DTS engineer wrote, "With the latest system and devices, you can expect that the heart rate measurement happens every five seconds", and that there is no API to go faster [W5]. The same engineer's accepted answer in that thread says heart rate is written "roughly 5hz", which conflicts; this is guidance, not a documented specification. Older watches are unconfirmed.
- A workout session needs the `workout-processing` background mode [W2][W20], the HealthKit entitlement [W17], usage descriptions [W18], and permission to share workouts [W2].
- `americanFootball` is a workout type [W15].

### Live versus historical data
- **Historical:** heart-rate samples the watch saves reach the iPhone's Health store by sync. Apple: "HealthKit store synchronization between an iPhone and its paired Apple Watch is not real-time, and there is no API that can speed up the pace" [W23]; "It does not stream" [W24]. Querying the iPhone's Health store is therefore **not** live telemetry, and Kinetics does not do it.
- **Live:** the watch app must run a workout session and send values itself.

### Two ways to send live values to the iPhone
1. **Workout mirroring** (watchOS 10 / iOS 17): the watch calls `startMirroringToCompanionDevice()`; HealthKit launches the iPhone app in the background if needed, which must set `workoutSessionMirroringStartHandler` "as soon as your app launches" [W6][W7]. Either side can then `sendToRemoteWorkoutSession(data:)` [W9]. The session reconnects by itself after a loss [W7][W11]. Data delivered while the iPhone app is suspended is gathered and delivered later, and "there might be several minutes between delegate calls" [W10]. No size limit for a message is documented.
2. **WatchConnectivity**: `sendMessage` needs the other side reachable; the iPhone side "does not wake up the corresponding WatchKit extension" [W22]. Apple DTS suggests mirroring for workout apps [W23].
- An iPhone app can ask HealthKit to launch its watch app into a workout with `startWatchApp(with:)`; the watch app's delegate receives the configuration in `handle(_:)` [W12][W13]. It needs a paired watch with the app installed and `WKCompanionAppBundleIdentifier` set to the iPhone app's identifier [W21][W14].
- Whether ending the mirrored session on the iPhone ends the watch's workout is not stated explicitly; WWDC23 shows control from iPhone [W8], while older guidance asks apps to end on the watch [W2].

### Saving the workout
- `discardWorkout()` ends without saving the workout [W16], but samples the watch saved during the session may remain. Apple asks workout apps to "either automatically save workout data for the user, or provide a clear option to explicitly save or discard" [W2]. Kinetics saves the workout to the athlete's own Health app and does not read it back.

### Simulator
- Apple DTS (October 2024): "as of today, workout mirroring is not supported in simulators" [W25] — not confirmed for current Xcode; the sample "needs to run on physical devices" [W14]. Whether the watchOS Simulator produces heart-rate values in a workout is not documented by Apple; CI records what it does.

### Rules for HealthKit data
- 5.1.3(i): health data may not be used or disclosed to third parties for advertising or data mining, and only with permission; apps "must disclose the specific health data" collected [W26].
- "You must not disclose any information gained through HealthKit to a third party without express permission from the user. Even with permission, you can only share information to a third party if they also provide a health or fitness service to the user." A privacy policy is required [W19].
- 5.1.3(ii): no personal health information in iCloud [W26]. 1.4.1: accuracy claims need disclosed data and methodology [W26].

### Accuracy and safety
- "Rhythmic movements, such as running or cycling, give better results compared to irregular movements, like tennis or boxing"; fit, tattoos and cold affect readings; external Bluetooth chest straps are supported [W27].
- "Apple Watch is not a medical device" [W28]. No Apple statement on contact sport was found. Kinetics' rule stands: never recommend a consumer watch for contact or collision drills.

## Consequences for Kinetics (D-051)
- Live watch heart rate needs a Kinetics watch app running a workout, mirrored to the iPhone app, which adds the value to its readings. Health-store queries are not used.
- Watch values are kept for 12 s (measured every ~5 s) and only while fresh; a value that arrives late is not attached to a later reading.
- A strap's value is preferred when both exist.
- The athlete gives express permission in the app before the watch is used; the heart rate goes only to the school's Kinetics server for the session.
- Only the watch app's own workout can be tested in the Simulator; the iPhone link needs real devices.
