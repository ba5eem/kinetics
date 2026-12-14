# Bluetooth heart-rate straps on iPhone: primary sources (P08-M05)

Checked 2026-12-13. Read directly unless marked; Apple pages were read through their JSON documentation endpoints.
Wording is paraphrased except in quotation marks.

## Sources
- [B1] Bluetooth SIG assigned numbers, services: https://bitbucket.org/bluetooth-SIG/public/raw/main/assigned_numbers/uuids/service_uuids.yaml (linked from https://www.bluetooth.com/specifications/gss/)
- [B2] Assigned numbers, characteristics: https://bitbucket.org/bluetooth-SIG/public/raw/main/assigned_numbers/uuids/characteristic_uuids.yaml
- [B3] Heart Rate Service v1.0: https://www.bluetooth.com/specifications/specs/html/?src=HRS_v1.0/out/en/index-en.html (Errata 23224 mandatory, per https://www.bluetooth.com/specifications/specs/heart-rate-service-1-0/)
- [B4] GATT Specification Supplement, Heart Rate Measurement: https://bitbucket.org/bluetooth-SIG/public/raw/main/gss/org.bluetooth.characteristic.heart_rate_measurement.yaml
- [B5] GSS, Body Sensor Location: https://bitbucket.org/bluetooth-SIG/public/raw/main/gss/org.bluetooth.characteristic.body_sensor_location.yaml
- [B6] GSS, Battery Level: https://bitbucket.org/bluetooth-SIG/public/raw/main/gss/org.bluetooth.characteristic.battery_level.yaml
- [B7] Battery Service v1.1: https://www.bluetooth.com/specifications/specs/html/?src=BAS_v1.1/out/en/index-en.html
- [A1] Core Bluetooth Programming Guide (archived), background processing: https://developer.apple.com/library/archive/documentation/NetworkingInternetWeb/Conceptual/CoreBluetooth_concepts/CoreBluetoothBackgroundProcessingForIOSApps/PerformingTasksWhileYourAppIsInTheBackground.html
- [A2] `connect(_:options:)`: https://developer.apple.com/documentation/corebluetooth/cbcentralmanager/connect(_:options:)
- [A3] `scanForPeripherals(withServices:options:)`: https://developer.apple.com/documentation/corebluetooth/cbcentralmanager/scanforperipherals(withservices:options:)
- [A4] `retrievePeripherals(withIdentifiers:)`: https://developer.apple.com/documentation/corebluetooth/cbcentralmanager/retrieveperipherals(withidentifiers:)
- [A5] `retrieveConnectedPeripherals(withServices:)`: https://developer.apple.com/documentation/corebluetooth/cbcentralmanager/retrieveconnectedperipherals(withservices:)
- [A6] Technical Q&A QA1962 (archived), relaunch conditions: https://developer.apple.com/library/archive/qa/qa1962/_index.html
- [A7] `NSBluetoothAlwaysUsageDescription`: https://developer.apple.com/documentation/bundleresources/information-property-list/nsbluetoothalwaysusagedescription
- [A8] `CBManagerAuthorization`: https://developer.apple.com/documentation/corebluetooth/cbmanagerauthorization
- [A9] Simulator Help, unsupported hardware: https://help.apple.com/simulator/mac/current/en.lproj/devb0244142d.html
- [A10] App Review Guidelines: https://developer.apple.com/app-store/review/guidelines/

## Findings
1. **UUIDs** [B1, B2]: Heart Rate service 0x180D, Battery 0x180F, Device Information 0x180A. Heart Rate Measurement 0x2A37, Body Sensor Location 0x2A38, Heart Rate Control Point 0x2A39, Battery Level 0x2A19, Manufacturer Name 0x2A29, Model Number 0x2A24.
2. **Properties** [B3 Table 3.1]: Measurement is Notify (mandatory); Body Sensor Location Read (optional); Control Point Write, required only if Energy Expended is supported (0x01 = reset energy expended). Battery Level Read mandatory, Notify optional [B7] (table read flattened; column mapping inferred).
3. **Measurement format** [B4]: flags bit 0 value format (0 uint8, 1 uint16, bpm); bit 1 sensor contact detected; bit 2 sensor contact supported; bit 3 energy expended present (uint16); bit 4 RR intervals present (uint16 each, 1/1024 s, oldest first, count from the length); bits 5–7 reserved [B3]. If contact is not supported, bit 2 is 0 [B3].
4. **RR intervals can be lost** [B3]: values that do not fit "should be included in the next available" notification; a full buffer "may discard the oldest". Kinetics does not store RR intervals yet.
5. **Energy expended unit**: kJ in HRS [B3], joule in the GSS YAML [B4]. Kinetics only notes its presence.
6. **Body Sensor Location** [B5]: 0 Other, 1 Chest, 2 Wrist, 3 Finger, 4 Hand, 5 Ear Lobe, 6 Foot; 7–255 reserved. **Battery Level** [B6]: uint8 percent, "Allowed range is 0 to 100."
7. **Background** [A1]: `bluetooth-central` lets the app connect and receive characteristic updates in the background; background scanning must name service UUIDs and coalesces discoveries; the allow-duplicates option is ignored [A1, A3].
8. **Connect does not time out** [A2]: "Attempts to connect to a peripheral don't time out." Kinetics uses a pending connect to reconnect when the strap returns.
9. **Known peripherals** [A4, A5]: retrieve by identifier; already-connected peripherals (possibly by other apps) must be connected locally.
10. **State restoration** [A1, A6]: opt in with `CBCentralManagerOptionRestoreIdentifierKey`; `willRestoreState` is called first. Relaunch only for a pending Bluetooth event; not after the person force-quits the app or toggles Bluetooth; after a restart only once the phone is unlocked.
11. **Permission** [A7, A8]: `NSBluetoothAlwaysUsageDescription` is required (iOS 13+); authorization is notDetermined, restricted, denied or allowedAlways.
12. **Simulator** [A9]: Bluetooth is not supported in the Simulator. The Simulator build therefore uses a simulated strap (labelled synthetic) that produces standard Heart Rate Measurement bytes.
13. **App Review** [A10]: 2.5.4 background modes only for their purpose; 5.1.3 health data disclosure and no advertising use; 1.4.1 disclose methodology for accuracy claims; purpose strings must describe the use.

## Not confirmed
- Byte order of the fields (little-endian is the Bluetooth Core convention; the parts of [B3]/[B4] read did not state it). Kinetics decodes little-endian.
- The value of bit 1 when contact detection is unsupported (Kinetics ignores bit 1 then).
- Device Information characteristic properties (Kinetics reads them only if readable).
