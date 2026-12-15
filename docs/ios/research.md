# Kinetics iOS athlete app — Apple platform research

Checked: 2026-12-13. Method: Apple documentation pages read through their DocC JSON form
(`https://developer.apple.com/tutorials/data/documentation/<path>.json`, text pulled out with a script).
The other pages were read with curl/WebFetch. "READ" means I fetched the page and read the quoted text myself.
"SUMMARY" means I only saw it in a search-result summary. Source IDs [Sxx] point to the table at the end.
Some DocC paths have hash suffixes, for example `clbackgroundactivitysession-3mzv3` and `clservicesession-2ddhd`. The plain path returns 404.

---

## 1. Versions as of 2026-12-13

| Item | Fact | Source |
|---|---|---|
| Latest released iOS | **iOS 27.2.1** (24B156, Nov 9 2026). iOS 27.2 shipped Oct 26 2026 and iOS 27.0 on Sep 14 2026. **iOS 27.3 is at RC** (24C65, Dec 7 2026), not yet final. | [S40] READ (WebFetch summary of the releases list) |
| Latest released Xcode | **Xcode 27.2** (27B52, Oct 29 2026). Xcode 27.3 is RC (27C47, Dec 7 2026). | [S40] READ |
| Swift | "Xcode 27.2 includes Swift 6.4 and SDKs for iOS 27.2…". Xcode 27.3 RC also says Swift 6.4. Official Linux Docker image `swift:latest` prints `Swift version 6.4.3 (swift-6.4.3-RELEASE)`; I ran it locally. | [S41] READ, local run |
| Xcode 27.2 host | "requires a Mac running macOS Tahoe 26.6 or later"; "supports on-device debugging in iOS 17 and later". | [S41] READ |
| App Store upload minimum | "Since April 28, 2026 … must be built with Xcode 26 or later using an SDK for iOS 26". "Since September 9, 2026 … must target iOS 13 or later." | [S42] READ (WebFetch) |
| iOS 27 SDK changes that matter here | "Apps built with the latest SDK must adopt the scene-based life cycle or they fail to launch." Apps built with the 27.0 SDK "are required to include a launch screen". `canOpenURL:` is deprecated. | [S43] READ |
| `CLLocationUpdate` / `liveUpdates(_:)` | iOS **17.0** (watchOS 10, macOS 14) | [S1][S2] READ |
| `CLBackgroundActivitySession` | iOS **17.0** (watchOS 10; no macOS) | [S3] READ |
| `CLServiceSession` | iOS **18.0** (watchOS 11) | [S4] READ |
| `BGContinuedProcessingTaskRequest` | iOS 26.0 | [S20] READ |

## 2. Core Location

**liveUpdates and configurations**
- `CLLocationUpdate.LiveConfiguration` cases: `default`, `airborne`, `automotiveNavigation`, `fitness`, `maritime`, `otherNavigation` [S5 READ]. `.fitness`: "The value that configures positioning for dedicated fitness sessions." [S6 READ]
- WWDC23 10180: "LiveConfiguration enum is a collection of pre-baked configurations … If your app is already using a particular CLActivityType … choose a corresponding LiveConfiguration member" [S30 READ].
- `CLLocationUpdate` properties include `isStationary`, `location`, and diagnostics such as `accuracyLimited`, `authorizationDenied`, `authorizationDeniedGlobally`, `insufficientlyInUse`, `locationUnavailable`, `serviceSessionRequired`, `stationary` [S1 READ].
- **Stationary auto-pause (affects athletes standing still):** "once the device is in stationary state for a sufficient amount of time, CLLocationUpdate API will recognize this and trigger Automatic Pause … we will send an update with a non-nil location and isStationary flag marked as True … when the device becomes non-stationary, updates will automatically resume" [S30 READ]. An Apple engineer (forum, Dec '25) wrote: "When the stationary property is set, you will stop getting updates until the device moves again. So there is no need to stop the updates. The problem with stopping them is, if the app gets terminated while the location updates are not active, then it would never get launched again once the device starts moving." The same reply says "The API you are using is not capable of the kind of fine control you are seeking." [S31 READ]
  - Implication (my inference): a gap in samples during a session can mean "stationary", not "lost". The stream should record `isStationary` events so the server can tell a stationary gap from missing data.

**CLBackgroundActivitySession**
- Doc: "Use `CLBackgroundActivitySession` to start a background activity session that allows a when-in-use authorized app to receive location updates or monitoring events." [S3 READ]
- WWDC23: "If you don't have an outstanding session, then you must start the new session from the foreground, but you can only rejoin an existing one from the the background." [S30 READ]
- Blue indicator: "CLBackgroundActivitySession uses the same indicator [the blue background location indicator, shown when a While Using app gets updates in the background] … Just creating the session displays the indicator when your app is in the background" [S30 READ].
- "Your app still needs to have location in its UIBackgroundModes array, in order for BackgroundActivitySession to work effectively." [S30 READ]
- Keep a strong reference: "object deallocation will automatically invalidate the session" [S30 READ].
- Live Activity alternative: "LiveActivity is the best way to enable background location updates. As long as your LiveActivity remains active, your app can receive updates without any other additional setup." [S30 READ]

**CLServiceSession and authorization**
- Doc article: "Create a CLServiceSession requiring the relevant form of authorization (whenInUse or always). Create the session while your app is in the foreground. If your app terminates, you must recreate the CLServiceSession immediately upon launch in the background." Also: "Core Location sets When in Use authorization implicitly when you process events from CLMonitor, CLLocationUpdate, or use a CLBackgroundActivitySession. The exception is if you set the `NSLocationRequireExplicitServiceSession` in your app's Info.plist." [S7 READ]
- WWDC24 10212: "Core Location does not generate or deliver updates for which an app is not authorized, for example due to having .whenInUse authorization, and being backgrounded without a LiveActivity or CLBackgroundActivitySession in effect." "starting this year, Always authorization will only be effective when you hold one of these [an explicit .always CLServiceSession], and you can only start holding one when your app is in the foreground." [S32 READ]
- **Answer to "is Always needed?":** No, not for background continuation that starts in the foreground. When In Use plus a `CLBackgroundActivitySession` (or a Live Activity) started in the foreground is the documented path [S3, S30, S32]. Always is needed for features that start in the background (for example monitoring). The docs and forum threads I found do not explicitly guarantee that a When-In-Use app is relaunched after termination. WWDC23 does describe relaunch-and-rejoin for apps that held a CLBackgroundActivitySession (see "Termination" below) and does not say Always is required.
- DTS (Argun Tekant, Aug '25): "When the app is re-launched, the old CLServiceSession gets invalidated … the system expects you to immediately recreate a new CLServiceSession within a few seconds of launch. If not, you will be considered no longer wanting to continue location updates" [S33 READ].
- `CLServiceSession` can also take `fullAccuracyPurposeKey` (`init(authorization:fullAccuracyPurposeKey:)`) [S4 READ]. WWDC24 shows it as a way to ask for temporary full accuracy [S32 READ].

**Termination and relaunch**
- WWDC23: "We will recover your app as soon as location updates are available by launching it in the background … You need to restart the updates by calling liveUpdates, and if your app was previously using a background activity session then you also need to recreate a CLBackgroundActivitySession … this recreation allowed your app to rejoin that existing session from the background". The sample does this in `didFinishLaunchingWithOptions` [S30 READ].
- Doc "Supporting live updates in SwiftUI…": SwiftUI apps need a `UIApplicationDelegateAdaptor` AppDelegate so that "the delivery of events [can] resume in the event of return from background, launch of the app, or relaunch after a crash" [S8 READ].
- Doc: "Don't start these services at launch time if your app's authorization status is undetermined." [S7 READ]

**Info.plist keys**
- `NSLocationWhenInUseUsageDescription`: "This key is required if your iOS app uses APIs that access the user's location information while the app is in use." [S9 READ]
- `UIBackgroundModes` = `location` ("Location updates" capability) [S10][S11 READ]
- `NSLocationTemporaryUsageDescriptionDictionary` (iOS 14+): purpose strings for temporary full accuracy [S12 READ]
- `NSLocationRequireExplicitServiceSession`: opts out of implicit sessions [S7 READ]

**Legacy CLLocationManager (still supported)**
- `allowsBackgroundLocationUpdates` (iOS 9+): "When the value of this property is true and you start location updates while the app is in the foreground, Core Location configures the system to keep the app running … and arranges to show the background location indicator (blue bar or pill) if needed." It is a "fatal error" to set it to true without `UIBackgroundModes` `location` [S13 READ].
- `showsBackgroundLocationIndicator`: "affects only apps that received Always authorization … For apps with When In Use authorization, the system changes the appearance of the status bar when the app uses location services in the background." [S14 READ]
- `pausesLocationUpdatesAutomatically`: default `true`. "For apps that have in-use authorization, a pause to location updates ends access to location changes until the app launches again" [S15 READ]. Inference: a sports-session recorder should set it to `false`.
- `CLActivityType.fitness`: "This activity might cause the system to pause location updates when the user doesn't move a significant distance over a period of time. When activityType is fitness, the system disables indoor positioning." [S16 READ]
- `desiredAccuracy`: iOS default is `kCLLocationAccuracyBest`. If precise location isn't authorized, "the accuracy is always kCLLocationAccuracyReduced" [S17 READ]. `distanceFilter` default is `kCLDistanceFilterNone` [S18 READ].

**Precise vs approximate**
- `requestTemporaryFullAccuracyAuthorization(withPurposeKey:)` (iOS 14+): "Expiration is postponed while your app is actively in use … while a Continuous Background Location session is active with the background location indicator enabled." The request "always fails" if "The app is in the background" [S19 READ]. So ask for it in the foreground, at session join.

**What CLLocation provides (all READ)**
- `horizontalAccuracy` (m): "A negative value indicates that the latitude and longitude are invalid." [S21]
- `speed` (m/s): "A negative value indicates an invalid speed." [S22] `speedAccuracy` (m/s, iOS 10+): negative means invalid [S23]
- `course` / `courseAccuracy` (degrees, iOS 13.4+): negative means invalid [S24]
- `altitude` (m, orthometric, EGM2008 geoid): valid only when `verticalAccuracy` > 0 [S25]. `ellipsoidalAltitude` (WGS84, iOS 15+): "contains the value 0.0" when invalid [S26]. **Map these sentinels (negative or 0.0) to `null`, never to 0.**
- `timestamp` (Date). `sourceInformation` (iOS 15+) → `isSimulatedBySoftware`: "true if the system generated the location using on-device software simulation" (for example Xcode GPX) [S27][S28]
- **Update rate:** DTS (Argun Tekant, Jul '24): "The update rate of the GPS module in iOS devices is 1Hz. This is also the standard for most GPS devices." He also advises making sure data "is real and not simply oversampling of a 1Hz or similar low frequency updates" [S34 READ]. Core Location documents no guaranteed rate (not found in the docs).

**Known issues (forums)**
- Reports of background delivery stopping: "Background location deliveries stop after 2-5 minutes on iOS 27 despite guidance-compliant configuration" (thread 844579). SUMMARY only: the fetch failed with 502/429, so I could not read the content or any replies.
- DTS reply in thread 763696 (Sep '24): location background mode must not be used to keep sockets alive ("not a valid use case", citing 2.5.4) [S35 READ].
- Thread 797319: sessions lapse if the app is slow to recreate `CLServiceSession` at launch [S33 READ].

## 3. Recording while the screen is locked; uploads

- Doc: without a background mode, "the system suspends the execution of most apps shortly after they move to the background … the system enqueues location updates and delivers them when the app runs again … If your app needs updates in a more timely manner, you can ask the system to not suspend your app while location services are active." [S7 READ] With the location background mode and an active session, the app keeps running and getting updates while the screen is locked [S13 READ: "Updates continue even if the app subsequently enters the background"].
- **Network while running in background:** "You don't have to do all background network activity with background sessions … Apps that declare appropriate background modes can use default URL sessions and data tasks, just as if they were in the foreground." [S36 READ] So ordinary `URLSession` batch POSTs work while location is keeping the app alive.
- **Background URLSession** (`URLSessionConfiguration.background(withIdentifier:)`): transfers run "in a separate process … possible for transfers to continue even when the app itself is suspended or terminated". "If the user terminates the app from the multitasking screen, the system cancels all of the session's background transfers." [S37 READ] Limits: "Only upload tasks from a file are supported (uploads from data instances or a stream fail after the app exits)". A delegate is required. Only HTTP/HTTPS. A rate limiter delays tasks started from the background, and the delay grows on each resume. "In cases where the transfer is initiated while the app is in the background, the session configuration's isDiscretionary property is treated as being true." [S36 READ]
- **BGTaskScheduler**: "A class for scheduling tasks that add background support to your app's most critical work" [S38 READ]. `BGProcessingTaskRequest`: "launch your app in the background to execute a processing task that can take minutes" [S39 READ]. Not found in what I read: any timing guarantee. The system decides when tasks run, so BGTask is not reliable for finishing sync promptly. `BGContinuedProcessingTaskRequest` (iOS 26+) "submits this request from the foreground … as a result of a person's action" [S20 READ]. It could be used for a user-initiated "finish upload" after a session.
- Background mode list (Xcode doc): `location`, `bluetooth-central`, `fetch`, `processing`, and others [S11 READ].

## 4. Battery / energy

- Energy Efficiency Guide for iOS Apps (archive, "Updated: 2016-09-13"; WebFetch READ) [S44]:
  - "Requesting higher accuracy than you need causes Core Location to power up additional hardware and waste power for unnecessary precision."
  - "Unless your app really needs to know the user's position within a few meters, don't set the accuracy level to best (kCLLocationAccuracyBest) or nearest ten meters".
  - "By default, standard location updates on iOS devices run with an accuracy level of best."
  - Recommends `pausesLocationUpdatesAutomatically = YES` and `stopUpdatingLocation` when not needed. (This conflicts with sports recording needs. Mitigate by ending tracking when the session ends.)
  - **No quantitative battery figures (mAh, % per hour) found in Apple sources.**
- `desiredAccuracy` doc: "To reduce your app's impact on battery life, assign a value to this property that's appropriate for your usage." [S17 READ]
- Review Guideline 2.4.2: "Apps should not rapidly drain battery, generate excessive heat…" [S45 READ]
- **MetricKit** (iOS 13+): "The system delivers metric reports about the previous 24 hours to your app at most once per day." "In iOS 27 and later … MetricManager delivers MetricReport and DiagnosticReport values through asynchronous sequences." `MXLocationActivityMetric` and `MXCPUMetric` are marked deprecated (DocC metadata shows 27.3) in favor of `LocationActivityTimeMetric` and `MetricResult` [S46 READ]. iOS 27 release notes: "LocationActivityTimeMetric now includes a reducedAccuracy property" [S43 READ]. MetricKit reports go to the app itself, with no Apple server dependency for the app. This fits the no-third-party-analytics rule only if reports stay on the device or go to the school's own server with consent (my inference).

## 5. Core Bluetooth / Heart Rate

**Bluetooth SIG (GSS YAML and assigned numbers, bitbucket.org/bluetooth-SIG/public, READ) [S47][S48]**
- Service UUIDs: `0x180D` Heart Rate (`org.bluetooth.service.heart_rate`), `0x180F` Battery (`org.bluetooth.service.battery_service`).
- Characteristics: `0x2A37` Heart Rate Measurement, `0x2A38` Body Sensor Location, `0x2A19` Battery Level.
- 0x2A37 structure: Flags (1 byte). Then HR value as uint8 "Present if bit 0 of Flags field is set to 0", or uint16 "Present if bit 0 … is set to 1" (unit bpm). Energy Expended uint16, "Present if bit 3". RR-interval uint16[n], "Present if bit 4".
- Flag bits: 0 = HR value format (0 uint8 / 1 uint16); 1 = "Sensor Contact detected"; 2 = "Sensor Contact Supported"; 3 = "Energy Expended present"; 4 = "RR-Interval present"; 5–7 reserved.
- RR: "Each RR-Interval value is represented by a uint16 with 1/1024 second as the unit … multiple RR-Interval sub-fields can be present … RR-Interval Value 0: Oldest".
- Energy Expended unit in the GSS YAML: `org.bluetooth.unit.energy.joule`. (The older HRS spec text is commonly cited as kilojoules. I did NOT verify that, so check the HRS spec before using this field.)
- 0x2A38 values: 0x00 Other, 0x01 Chest, 0x02 Wrist, 0x03 Finger, 0x04 Hand, 0x05 Ear Lobe, 0x06 Foot.
- 0x2A19: uint8 percentage, "Allowed range is 0 to 100".
- Implication: if bit 2 (supported) is set and bit 1 (detected) is clear, there is no skin contact. Treat the HR as unavailable (`null`), not 0.

**Apple Core Bluetooth (READ)**
- `scanForPeripherals(withServices:options:)`: "Your app can scan for Bluetooth devices in the background by specifying the bluetooth-central background mode. To do this, your app must explicitly scan for one or more services by specifying them in the serviceUUIDs parameter. The CBCentralManager scan option has no effect while scanning in the background." [S49]
- Core Bluetooth overview: "In iOS 26 and later, your app can continue certain activities in the background if the app starts a Live Activity before it goes to the background … scanning without providing service UUID's and scanning with duplicates filter disabled will be allowed while in the background." Also: "Your app will crash if its Info.plist doesn't include usage description keys … include the NSBluetoothAlwaysUsageDescription key." [S50]
- `NSBluetoothAlwaysUsageDescription` (iOS 13+): "This key is required if your app uses the device's Bluetooth interface." [S51]
- State restoration: `CBCentralManagerOptionRestoreIdentifierKey`: "the UID must be identical across executions of the app. In scene-based apps that adopt UISceneDelegate, launchOptions is always nil on launch … Persist the UID yourself (for example, in UserDefaults) and pass it … on every launch." [S52] `centralManager(_:willRestoreState:)`: "The system invokes this method when relaunching your app to service active or pending connections and scans that were in progress when your app stopped." [S53] Restored keys: `CBCentralManagerRestoredStatePeripheralsKey`, `…ScanServicesKey`, `…ScanOptionsKey` [S54]. This matters because iOS 27 SDK apps must be scene-based [S43].
- The old "Core Bluetooth Programming Guide" background chapter URL now returns 404 (checked).

## 6. Data protection

- File protection classes (READ) [S55–S59]:
  - `.complete`: "cannot be read from or written to while the device is locked or booting."
  - `.completeUnlessOpen`: "Files with this type of protection can be created while the device is locked, but once closed, cannot be opened again until the device is unlocked. If the file is opened when unlocked, you may continue to access the file normally, even if the user locks the device."
  - `.completeUntilFirstUserAuthentication` (the **default**): "After the user unlocks the device for the first time, your app can access the file and continue to access it even if the user subsequently locks the device."
  - `.none`: "can be read from or written to at any time."
  - Apple's own example: "a fitness app might use the complete unless open protection level on a file that it uses to log location events in the background." [S59]
  - `UIApplication.isProtectedDataAvailable`: false while locked. Then `.complete`/`.completeUnlessOpen` files "cannot be read or written" [S60].
- **Which allows writing new data while locked:** `completeUntilFirstUserAuthentication` (after the first unlock) and `none` allow it for any file. `completeUnlessOpen` allows creating new files and writing to files already open. `complete` does not.
- SQLite / Core Data: `NSPersistentStoreFileProtectionKey` default is `completeUntilFirstUserAuthentication` [S61]. My inference, not verified: SQLite with WAL creates and reopens `-wal`/`-shm` files, so `completeUnlessOpen` on a database is risky. The default class is the safer choice for a background-written queue. No Apple doc on SwiftData file protection was found.
- Keychain: `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`: "This is recommended for items that need to be accessed by background applications. Items with this attribute do not migrate to a new device." [S62] `kSecAttrAccessibleWhenUnlockedThisDeviceOnly`: "recommended for items that need to be accessible only while the application is in the foreground." [S63] → use AfterFirstUnlockThisDeviceOnly for the session upload token.
- `isExcludedFromBackup`: "only useful for excluding cache and other application support files … Some operations commonly made to user documents will cause this property to be reset to false" [S64].

## 7. App Attest and Secure Enclave

- `DCAppAttestService` availability: iOS 14.0+ [S65]. `isSupported`: "Not all device types support the App Attest service". It is false on Mac (including iOS apps on Apple silicon) and in most extensions [S66 READ]. **Simulator: not confirmed by Apple docs.** Forum posts report `false` on the simulator (SUMMARY only).
- What it proves: "create a hardware-based, cryptographic key that uses Apple servers to certify that the key belongs to a valid instance of your app" [S67 READ].
- Requires an Apple network call on the device: `attestKey` "accesses a remote Apple server" (retry on `serverUnavailable`) [S67 READ]. Requires "an App ID that you register" [S65]. App Attest is **not available to free (Apple Developer) accounts**, only ADP/ADEP [S68 READ, parsed capability table].
- Server verification (READ [S69]) is CBOR (`fmt`, `attStmt` {`x5c`, `receipt`}, `authData`):
  1. Verify the x5c chain to Apple's App Attestation Root CA (`https://www.apple.com/certificateauthority/Apple_App_Attestation_Root_CA.pem`, HTTP 200 checked [S70]).
  2. `clientDataHash` = SHA256(challenge), appended to authData; nonce = SHA256 of that.
  3. Extension OID `1.2.840.113635.100.8.2` must equal the nonce.
  4. SHA256(public key) must equal the keyId.
  5. RP ID = SHA256(TeamID.bundleID).
  6. `counter` == 0.
  7. `aaguid` is `appattestdevelop` or `appattest`+7×0x00.
  8. credentialId == keyId.
  9. Check `apple_validation_category_01` (2 TestFlight, 3 development, 4 App Store, …) and `apple_bundle_version_01`.
  - Assertions: signature over SHA256(authData‖SHA256(clientData)), RP ID check, "counter value is greater than the value from the previous assertion", challenge match.
- **Does the school's server need to contact Apple?** Not for attestation or assertion verification. Those steps use only the bundled root CA and stored keys (inference from the listed steps, which make no network call). The **optional** fraud risk metric does need Apple: "Send the receipt from your server to an Apple server … `https://data.appattest.apple.com`", authenticated with a JWT made from a DeviceCheck private key [S71 READ]. That key belongs to the developer team, so a self-hosted school could not use it without Cyclebyte's key. Skip the metric. The device itself must still reach Apple once per key for `attestKey`.
- Caveats: the RP ID is bound to the official Team ID + bundle ID. A self-hoster would verify the official App Store build. Builds signed by a contributor or a fork would have a different App ID. Keys "don't survive app reinstallation, device migration, or restoration" [S67].
- **Secure Enclave alternative (no Apple server):** CryptoKit `SecureEnclave.P256.Signing.PrivateKey` (iOS 13+) [S72]. "Requires hardware support. Only iOS devices with an A7 or later processor … Works only with NIST P-256 … Can't encode preexisting keys." [S73 READ] This proves the device holds the key (key continuity). It does NOT prove the app is genuine (no Apple certification). For background signing, keychain or SE access control must use an AfterFirstUnlock class. The SE article notes `WhenUnlockedThisDeviceOnly` "is generally preferred unless your app operates in the background" [S73].

## 8. QR scanning and links

- `DataScannerViewController` (VisionKit, iOS 16.0+): `isSupported` requires "the A12 Bionic chip or later". You can require the `iphone-ipad-minimum-performance-a12` device capability. `NSCameraUsageDescription` is required [S74][S75 READ]. Recognized types include barcode symbologies (`VNBarcodeSymbology`), for example QR [S76 READ].
- `AVCaptureMetadataOutput` (iOS 6.0+): lower-level capture output for metadata such as barcodes. It works on older devices [S77 READ].
- `NSCameraUsageDescription`: "required if your app uses APIs that access the device's camera." [S78]
- **Universal links:** "The apps in the apple-app-site-association file on your website must have a matching com.apple.developer.associated-domains [entitlement]". Domains are fixed in the signed entitlement. "Starting with macOS 11 and iOS 14, apps no longer send requests for apple-app-site-association files directly to your web server. Instead, they send these requests to an Apple-managed content delivery network". AASA must be served "using https:// with a valid certificate and with no redirects" [S79 READ]. → Arbitrary school domains cannot be pre-declared. Only Cyclebyte-controlled domains (for example a `*.` subdomain pattern under a Cyclebyte domain) would work, and that adds a Cyclebyte dependency. Associated Domains is not available to free accounts [S68].
- **Custom URL scheme:** "acceptable form of deep linking" but "doesn't prevent other apps from registering the same scheme … If multiple apps register the same scheme, the app the system targets is undefined"; "URL schemes offer a potential attack vector … validate all URL parameters" [S80 READ]. iOS 27: `canOpenURL:` is deprecated [S43].
- Inference: the QR payload is best scanned **inside the app** (server URL + short code). That needs no universal link or URL scheme. Treat the payload as untrusted input.

## 9. App Store Review Guidelines ("Last Updated: October 16, 2026" [S45 READ])

- **2.1(a):** "include demo account info (and turn on your back-end service!) if your app includes a login. If you are unable to provide a demo account due to legal or security obligations, you may include a built-in demo mode in lieu of a demo account with prior approval by Apple." Before You Submit: provide "an active demo account or fully-featured demo mode, plus any other hardware or resources … (such as login credentials or a sample QR code)"; "Enable backend services so that they're live and accessible during review." → Reviewers need a reachable demo server with a sample QR or session code, or an Apple-approved demo mode. A demo would use synthetic data.
- **2.4.2:** battery/heat (quoted in §4).
- **2.5.4:** "Multitasking apps may only use background services for their intended purposes: VoIP, audio playback, location, task completion, local notifications, etc."
- **2.5.5:** "Apps must be fully functional on IPv6-only networks." (This applies to talking to self-hosted servers.)
- **2.5.14:** "Apps must request explicit user consent and provide a clear visual and/or audible indication when recording, logging, or otherwise making a record of user activity." (Supports the disclosure plus blue indicator design.)
- **4.2:** "Your app should include features, content, and UI that elevate it beyond a repackaged website … If your App doesn't provide some sort of lasting entertainment value or adequate utility, it may not be accepted." 4.2.3(i): "should work on its own without requiring installation of another app". Nothing specific about apps that need a self-hosted server was found.
- **5.1.1:** (i) a privacy policy link is required in App Store Connect and in the app. (ii) "Apps that collect user or usage data must secure user consent … provide … an easily accessible and understandable way to withdraw consent". (iii) data minimization. (v) "If your app doesn't include significant account-based features, let people use it without a login. If your app supports account creation, you must also offer account deletion within the app." (ix) "Apps that provide services in highly regulated fields (such as … healthcare …) or that require sensitive user information should be submitted by a legal entity … not by an individual developer."
- **5.1.2(i):** "you may not use, transmit, or share someone's personal data without first obtaining their permission … Your app may not require users to enable system functionalities (such as push notifications, location services, tracking) in order to access functionality". This wording is broad, and how it applies to an app whose core function is location recording is uncertain (my note). 5.1.4/5.1.5 apply as well.
- **5.1.3:** health/fitness data may not be used for advertising or marketing. "(ii) … may not store personal health information in iCloud". (iii)/(iv) consent and ethics board apply only to "health-related human subject research".
- **5.1.4 Kids:** "apps … that collect, transmit, or have the capability to share personal information (such as name … location …) from a minor must include a privacy policy and must comply with all applicable children's privacy statutes." 1.3: Kids Category apps are "designed for children". Using terms like "For Kids" in metadata is reserved for that category (2.3.8 via 5.1.4). → For high-school athletes, not choosing the Kids Category looks consistent (inference). Children's privacy law still applies to minors; that needs legal review and is not claimed here.
- **5.1.5 Location:** "Ensure that you notify and obtain consent before collecting, transmitting, or using location data … explain the purpose in your app".
- **Privacy manifest** `PrivacyInfo.xcprivacy`: `NSPrivacyTracking`, `NSPrivacyTrackingDomains`, `NSPrivacyCollectedDataTypes`, `NSPrivacyAccessedAPITypes` [S81 READ]. "Starting May 1, 2024, apps that don't describe their use of required reason API in their privacy manifest file aren't accepted by App Store Connect." [S82 READ] Likely categories: UserDefaults (`CA92.1`), system boot time (`systemUptime`; `35F9.1` allows sending elapsed-time info off device), file timestamps (`C617.1`), disk space [S83 READ].
- **App Privacy labels:** "'Collect' refers to transmitting data off the device in a way that allows you and/or your third-party partners to access it for a period longer than what is necessary to service the transmitted request in real time." Precise Location = "three or more decimal places". "Health" and "Fitness" are categories [S84 READ]. The page does **not** address apps that send data to a server the user's organization runs rather than the developer. How to answer for that case is unresolved (ask App Review or get legal advice).
- **ATT:** "Tracking" = linking with Third-Party Data for ads/measurement, or sharing with data brokers [S84]. ATT is not needed if the app does no tracking (5.1.2(i) requires ATT only "to track").
- **Export compliance:** `ITSAppUsesNonExemptEncryption` = NO "if your app … only uses forms of encryption that are exempt"; "Typically, the use of encryption that's built into the operating system—for example, when your app makes HTTPS connections using URLSession—is exempt". It notes you "might alternatively be required to submit a year-end self-classification report" [S85][S86 READ]. This is a release-specific determination (it depends on what cryptography each release actually uses), not a fixed value for the app; none has been made (architecture §11, P08-R01 #186). (The plist key page shows the platform as macOS 10.0. It is used for iOS uploads too.)
- **ATS:** URLSession must use HTTPS. Requirements: "TLS protocol version 1.2 or later", RSA ≥2048 or ECC ≥256, SHA-256+, PFS (ECDHE), and the chain must anchor to a CA that is "part of the client operating system … or be installed on the client by the user or a system administrator." "When ATS is enabled, you can no longer loosen trust evaluation requirements that way [e.g., trust a self-signed cert]". Exceptions like `NSAllowsArbitraryLoads` and `NSExceptionAllowsInsecureHTTPLoads` "require justification" in review [S87 READ]. `NSAllowsLocalNetworking`: "In iOS 17 … ATS no longer allows connections to IP addresses by default. Add individual IP addresses and … CIDR ranges in the NSExceptionDomains dictionary." [S88 READ] iOS 26: "the default minimum TLS version of URLSession and Network frameworks has changed from 1.0 to 1.2" [S89 READ]. `NSLocalNetworkUsageDescription`: "Any app that uses the local network, directly or indirectly, should include this description" (Local Network privacy prompt for LAN hosts) [S90 READ].
  - Platform requirement vs product policy: Apple requires the chain to anchor to an OS-trusted CA or one installed by the user or an administrator; choosing a publicly trusted certificate is Kinetics' policy (architecture §8), not an Apple requirement.
  - Implication (inference): a self-signed cert on a LAN server only works if the school installs and trusts its CA profile on each athlete phone (a privacy and admin burden). A publicly trusted cert (for example via ACME) on a real domain is the practical path. Plain HTTP or IP-literal servers would need ATS exceptions, and those are both weaker and need review justification.

## 10. Apple Developer Program

- "$99 annual membership" includes "Invite testers and manage beta builds with TestFlight". Enterprise is "$299/year" (private in-house distribution only). The free account allows "Test your apps directly on your own devices using Xcode" [S91 READ].
- TestFlight: "invite up to 10,000 external users … using just their email address or by sharing a public link." [S91 READ]
- Free Personal Team limits: "You can register up to 10 App IDs, which expire after 7 days." "You can register up to 3 devices, which expire after 7 days." "You can install up to 3 apps per device. Provisioning profiles … will expire 7 days from issuance." [S92 READ]
- Capability table: Background modes, Data protection and HealthKit are available to free "Apple Developer" accounts. **App Attest and Associated domains are ADP/ADEP only** [S68 READ, parsed check marks].
- Fee waiver eligibility: "nonprofit organization, accredited educational institution, or government entity", "Not be an individual, sole proprietor, or single-person business", and no paid apps or IAP [S93 READ]. Facts only; no recommendation.

## 11. Swift package on Linux

- **Verified by running it (2026-12-13):** `docker run swift:latest` (Swift 6.4.3) ran `swift test` on a package with `Foundation` only. It used `JSONEncoder` (`.iso8601`, Optional → key omitted), `ISO8601DateFormatter` with `.withFractionalSeconds`, `URLRequest`, `URLSession(configuration: .ephemeral)`. Results: XCTest 1/1 passed, Swift Testing 1/1 passed.
- **Verified:** without `import FoundationNetworking`, the build fails on Linux: "cannot find type 'URLRequest' in scope". Use `#if canImport(FoundationNetworking) import FoundationNetworking #endif`.
- **Verified:** `URLSessionConfiguration.background(withIdentifier:)` fails to compile on Linux with "'background(withIdentifier:)' is unavailable: Not available on non-Darwin platforms" (also in the corelibs source [S94]).
- corelibs README: "swift-corelibs-foundation builds for non-Darwin platforms only. It installs the Foundation umbrella module, FoundationXML, and FoundationNetworking." swift-foundation "provides the core implementation of many key types, including URL, Data, JSONDecoder, Locale, Calendar … Its source code is shared across all platforms." "the compatibility is best-effort only." [S95 READ] `ISO8601DateFormatter` exists in corelibs [S96 READ].
- Not available on Linux (general knowledge, not individually verified here): Core Location, Core Bluetooth, CryptoKit (swift-crypto is the cross-platform API-compatible package), Security/Keychain, DeviceCheck. Keep these behind protocols in the app target.

---

## Sources (all checked 2026-12-13)

| ID | Title | URL | Read/Summary |
|---|---|---|---|
| S1 | CLLocationUpdate | https://developer.apple.com/documentation/corelocation/cllocationupdate | READ (JSON) |
| S2 | liveUpdates(_:) | https://developer.apple.com/documentation/corelocation/cllocationupdate/liveupdates(_:) | READ |
| S3 | CLBackgroundActivitySession | https://developer.apple.com/documentation/corelocation/clbackgroundactivitysession-3mzv3 | READ |
| S4 | CLServiceSession | https://developer.apple.com/documentation/corelocation/clservicesession-2ddhd (+ -pt7n) | READ |
| S5 | CLLocationUpdate.LiveConfiguration | https://developer.apple.com/documentation/corelocation/cllocationupdate/liveconfiguration | READ |
| S6 | LiveConfiguration.fitness | https://developer.apple.com/documentation/corelocation/cllocationupdate/liveconfiguration/fitness | READ |
| S7 | Handling location updates in the background | https://developer.apple.com/documentation/corelocation/handling-location-updates-in-the-background | READ |
| S8 | Supporting live updates in SwiftUI and Mac Catalyst apps | https://developer.apple.com/documentation/corelocation/supporting-live-updates-in-swiftui-and-mac-catalyst-apps | READ |
| S9 | NSLocationWhenInUseUsageDescription | https://developer.apple.com/documentation/bundleresources/information-property-list/nslocationwheninuseusagedescription | READ |
| S10 | UIBackgroundModes | https://developer.apple.com/documentation/bundleresources/information-property-list/uibackgroundmodes | READ |
| S11 | Configuring background execution modes | https://developer.apple.com/documentation/xcode/configuring-background-execution-modes | READ |
| S12 | NSLocationTemporaryUsageDescriptionDictionary | https://developer.apple.com/documentation/bundleresources/information-property-list/nslocationtemporaryusagedescriptiondictionary | READ |
| S13 | allowsBackgroundLocationUpdates | https://developer.apple.com/documentation/corelocation/cllocationmanager/allowsbackgroundlocationupdates | READ |
| S14 | showsBackgroundLocationIndicator | https://developer.apple.com/documentation/corelocation/cllocationmanager/showsbackgroundlocationindicator | READ |
| S15 | pausesLocationUpdatesAutomatically | https://developer.apple.com/documentation/corelocation/cllocationmanager/pauseslocationupdatesautomatically | READ |
| S16 | CLActivityType.fitness | https://developer.apple.com/documentation/corelocation/clactivitytype/fitness | READ |
| S17 | desiredAccuracy | https://developer.apple.com/documentation/corelocation/cllocationmanager/desiredaccuracy | READ |
| S18 | distanceFilter | https://developer.apple.com/documentation/corelocation/cllocationmanager/distancefilter | READ |
| S19 | requestTemporaryFullAccuracyAuthorization(withPurposeKey:completion:) | https://developer.apple.com/documentation/corelocation/cllocationmanager/requesttemporaryfullaccuracyauthorization(withpurposekey:completion:) | READ |
| S20 | BGContinuedProcessingTaskRequest | https://developer.apple.com/documentation/backgroundtasks/bgcontinuedprocessingtaskrequest | READ |
| S21 | horizontalAccuracy | https://developer.apple.com/documentation/corelocation/cllocation/horizontalaccuracy | READ |
| S22 | speed | https://developer.apple.com/documentation/corelocation/cllocation/speed | READ |
| S23 | speedAccuracy | https://developer.apple.com/documentation/corelocation/cllocation/speedaccuracy | READ |
| S24 | courseAccuracy | https://developer.apple.com/documentation/corelocation/cllocation/courseaccuracy | READ |
| S25 | altitude | https://developer.apple.com/documentation/corelocation/cllocation/altitude | READ |
| S26 | ellipsoidalAltitude | https://developer.apple.com/documentation/corelocation/cllocation/ellipsoidalaltitude | READ |
| S27 | sourceInformation | https://developer.apple.com/documentation/corelocation/cllocation/sourceinformation | READ |
| S28 | isSimulatedBySoftware | https://developer.apple.com/documentation/corelocation/cllocationsourceinformation/issimulatedbysoftware | READ |
| S30 | WWDC23 10180 Discover streamlined location updates | https://developer.apple.com/videos/play/wwdc2023/10180/ | READ (WebFetch transcript) |
| S31 | Forum 810433 Stopping and Resuming Background Location Activity… (Apple Engineer, Dec '25) | https://developer.apple.com/forums/thread/810433 | READ |
| S32 | WWDC24 10212 What's new in location authorization | https://developer.apple.com/videos/play/wwdc2024/10212/ | READ (WebFetch transcript) |
| S33 | Forum 797319 Lifecycle and Usage of CLServiceSession after the app is terminated (DTS, Aug '25) | https://developer.apple.com/forums/thread/797319 | READ |
| S34 | Forum 760242 Location interval… (DTS, Jul '24) | https://developer.apple.com/forums/thread/760242 | READ |
| S35 | Forum 763696 Prevent pausing location updates… (DTS, Sep '24) | https://developer.apple.com/forums/thread/763696 | READ |
| — | Forum 844579 Background location deliveries stop after 2-5 minutes on iOS 27 | https://developer.apple.com/forums/thread/844579 | SUMMARY only (fetch 502/429) |
| S36 | Downloading files in the background | https://developer.apple.com/documentation/foundation/downloading-files-in-the-background | READ |
| S37 | URLSessionConfiguration.background(withIdentifier:) | https://developer.apple.com/documentation/foundation/urlsessionconfiguration/background(withidentifier:) | READ |
| S38 | BGTaskScheduler | https://developer.apple.com/documentation/backgroundtasks/bgtaskscheduler | READ |
| S39 | BGProcessingTaskRequest | https://developer.apple.com/documentation/backgroundtasks/bgprocessingtaskrequest | READ |
| S40 | Apple Developer News – Releases | https://developer.apple.com/news/releases/ | READ (WebFetch) |
| S41 | Xcode 27.2 / 27.3 RC / 27.1 release notes | https://developer.apple.com/documentation/xcode-release-notes/xcode-27_2-release-notes | READ |
| S42 | Upcoming Requirements | https://developer.apple.com/news/upcoming-requirements/ | READ (WebFetch) |
| S43 | iOS & iPadOS 27 release notes | https://developer.apple.com/documentation/ios-ipados-release-notes/ios-ipados-27-release-notes | READ |
| S44 | Energy Efficiency Guide for iOS Apps – Location Best Practices (archive, updated 2016-09-13) | https://developer.apple.com/library/archive/documentation/Performance/Conceptual/EnergyGuide-iOS/LocationBestPractices.html | READ (WebFetch) |
| S45 | App Review Guidelines (Last Updated Oct 16 2026) | https://developer.apple.com/app-store/review/guidelines/ | READ (full text via curl) |
| S46 | MetricKit / MXLocationActivityMetric / MXCPUMetric | https://developer.apple.com/documentation/metrickit | READ |
| S47 | Bluetooth SIG GSS YAML (heart_rate_measurement, body_sensor_location, battery_level) | https://bitbucket.org/bluetooth-SIG/public/src/main/gss/ | READ (raw files) |
| S48 | Bluetooth SIG assigned numbers (service_uuids.yaml, characteristic_uuids.yaml) | https://bitbucket.org/bluetooth-SIG/public/src/main/assigned_numbers/uuids/ | READ |
| S49 | scanForPeripherals(withServices:options:) | https://developer.apple.com/documentation/corebluetooth/cbcentralmanager/scanforperipherals(withservices:options:) | READ |
| S50 | Core Bluetooth (overview) | https://developer.apple.com/documentation/corebluetooth | READ |
| S51 | NSBluetoothAlwaysUsageDescription | https://developer.apple.com/documentation/bundleresources/information-property-list/nsbluetoothalwaysusagedescription | READ |
| S52 | CBCentralManagerOptionRestoreIdentifierKey | https://developer.apple.com/documentation/corebluetooth/cbcentralmanageroptionrestoreidentifierkey | READ |
| S53 | centralManager(_:willRestoreState:) | https://developer.apple.com/documentation/corebluetooth/cbcentralmanagerdelegate/centralmanager(_:willrestorestate:) | READ |
| S54 | Central Manager State Restoration Options | https://developer.apple.com/documentation/corebluetooth/central-manager-state-restoration-options | READ |
| S55–S58 | FileProtectionType complete / completeUnlessOpen / completeUntilFirstUserAuthentication / none | https://developer.apple.com/documentation/foundation/fileprotectiontype | READ |
| S59 | Encrypting Your App's Files | https://developer.apple.com/documentation/uikit/encrypting-your-app-s-files | READ |
| S60 | isProtectedDataAvailable | https://developer.apple.com/documentation/uikit/uiapplication/isprotecteddataavailable | READ |
| S61 | NSPersistentStoreFileProtectionKey | https://developer.apple.com/documentation/coredata/nspersistentstorefileprotectionkey | READ |
| S62 | kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly | https://developer.apple.com/documentation/security/ksecattraccessibleafterfirstunlockthisdeviceonly | READ |
| S63 | kSecAttrAccessibleWhenUnlockedThisDeviceOnly | https://developer.apple.com/documentation/security/ksecattraccessiblewhenunlockedthisdeviceonly | READ |
| S64 | isExcludedFromBackup | https://developer.apple.com/documentation/foundation/urlresourcevalues/isexcludedfrombackup | READ |
| S65 | DCAppAttestService | https://developer.apple.com/documentation/devicecheck/dcappattestservice | READ |
| S66 | DCAppAttestService.isSupported | https://developer.apple.com/documentation/devicecheck/dcappattestservice/issupported | READ |
| S67 | Establishing your app's integrity | https://developer.apple.com/documentation/devicecheck/establishing-your-app-s-integrity | READ |
| S68 | Supported capabilities (iOS) | https://developer.apple.com/help/account/reference/supported-capabilities-ios | READ (HTML table parsed) |
| S69 | Validating apps that connect to your server | https://developer.apple.com/documentation/devicecheck/validating-apps-that-connect-to-your-server | READ |
| S70 | Apple PKI – Apple App Attestation Root CA | https://www.apple.com/certificateauthority/private/ | READ (link list; .pem HTTP 200) |
| S71 | Assessing fraud risk | https://developer.apple.com/documentation/devicecheck/assessing-fraud-risk | READ |
| S72 | SecureEnclave.P256.Signing.PrivateKey | https://developer.apple.com/documentation/cryptokit/secureenclave/p256/signing/privatekey | READ |
| S73 | Protecting keys with the Secure Enclave | https://developer.apple.com/documentation/security/protecting-keys-with-the-secure-enclave | READ |
| S74 | DataScannerViewController | https://developer.apple.com/documentation/visionkit/datascannerviewcontroller | READ |
| S75 | DataScannerViewController.isSupported | https://developer.apple.com/documentation/visionkit/datascannerviewcontroller/issupported | READ |
| S76 | Scanning data with the camera | https://developer.apple.com/documentation/visionkit/scanning-data-with-the-camera | READ |
| S77 | AVCaptureMetadataOutput | https://developer.apple.com/documentation/avfoundation/avcapturemetadataoutput | READ |
| S78 | NSCameraUsageDescription | https://developer.apple.com/documentation/bundleresources/information-property-list/nscamerausagedescription | READ |
| S79 | Supporting associated domains | https://developer.apple.com/documentation/xcode/supporting-associated-domains | READ |
| S80 | Defining a custom URL scheme for your app | https://developer.apple.com/documentation/xcode/defining-a-custom-url-scheme-for-your-app | READ |
| S81 | Privacy manifest files | https://developer.apple.com/documentation/bundleresources/privacy-manifest-files | READ |
| S82 | Describing use of required reason API | https://developer.apple.com/documentation/bundleresources/describing-use-of-required-reason-api | READ |
| S83 | NSPrivacyAccessedAPIType | https://developer.apple.com/documentation/bundleresources/app-privacy-configuration/nsprivacyaccessedapitypes/nsprivacyaccessedapitype | READ |
| S84 | App Privacy Details on the App Store | https://developer.apple.com/app-store/app-privacy-details/ | READ (WebFetch) |
| S85 | ITSAppUsesNonExemptEncryption | https://developer.apple.com/documentation/bundleresources/information-property-list/itsappusesnonexemptencryption | READ |
| S86 | Complying with Encryption Export Regulations | https://developer.apple.com/documentation/security/complying-with-encryption-export-regulations | READ |
| S87 | Preventing Insecure Network Connections | https://developer.apple.com/documentation/security/preventing-insecure-network-connections | READ |
| S88 | NSAllowsLocalNetworking | https://developer.apple.com/documentation/bundleresources/information-property-list/nsapptransportsecurity/nsallowslocalnetworking | READ |
| S89 | iOS & iPadOS 26 release notes (URLSession TLS 1.2 default) | https://developer.apple.com/documentation/ios-ipados-release-notes/ios-ipados-26-release-notes | READ |
| S90 | NSLocalNetworkUsageDescription | https://developer.apple.com/documentation/bundleresources/information-property-list/nslocalnetworkusagedescription | READ |
| S91 | Apple Developer Program | https://developer.apple.com/programs/ | READ (curl text) |
| S92 | Choosing a Membership (compare memberships) | https://developer.apple.com/support/compare-memberships/ | READ (WebFetch) |
| S93 | Apple Developer Program Fee Waiver | https://developer.apple.com/support/membership-fee-waiver/ | READ (WebFetch) |
| S94 | swift-corelibs-foundation URLSessionConfiguration.swift | https://github.com/swiftlang/swift-corelibs-foundation/blob/main/Sources/FoundationNetworking/URLSession/URLSessionConfiguration.swift | READ |
| S95 | swift-corelibs-foundation README | https://github.com/swiftlang/swift-corelibs-foundation | READ |
| S96 | swift-corelibs-foundation ISO8601DateFormatter.swift | https://github.com/swiftlang/swift-corelibs-foundation/blob/main/Sources/Foundation/ISO8601DateFormatter.swift | READ |

## Not confirmed / open
- Whether DCAppAttestService and SecureEnclave are available on the Simulator (forum reports only).
- Whether a When-In-Use app holding a CLBackgroundActivitySession is relaunched after the system terminates it. WWDC23 implies yes. No explicit doc statement about When In Use vs Always for relaunch. The architecture treats relaunch as an assumption: if it does not happen, nothing is recorded until the person opens the app, which continues from the journal (architecture §5, §12). To verify on a device.
- Content of the iOS 27 forum thread on background delivery stopping after 2–5 minutes (fetch failed).
- Any quantitative battery cost from Apple.
- Energy Expended unit (GSS says joule; kJ in the older HRS spec was not verified).
- How App Privacy labels should treat data sent only to a server run by the user's organization (not addressed by Apple).
- Whether Core Data/SQLite WAL works with completeUnlessOpen (no Apple doc found).
