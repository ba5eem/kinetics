# iPhone physical test — phone publisher (P01-M04)

This test checks that an iPhone's Safari can send its location to Kinetics. It is for **one adult developer testing on themselves**. You do it on your own computer and phone; nobody else's data is involved.

> **Safety and scope**
> - Adult developer only. Never give the phone to an athlete or a student, and never collect anyone else's location.
> - Outdoors, walking or jogging, **non-contact**. Do not carry a phone during contact or collision activity.
> - Phone GPS is consumer-grade (typically a few metres of error, worse near buildings and trees). Do not expect professional tactical accuracy, and do not test indoors.
> - Safari tracks only while the page is open, **in front, with the screen on**. Locking the phone or switching apps pauses it; the page tells you how long it was paused. Background tracking is not supported.

## What you need
- The computer that runs Kinetics with Docker, and the iPhone, on the **same Wi-Fi network**. The network must allow devices to reach each other (many guest or school networks block this).
- About 15 minutes outdoors, ideally on or beside an open field.

## 1. Start Kinetics with HTTPS on your network
Browsers only give a page your location over HTTPS. The optional `https` service (Caddy) adds HTTPS with a private certificate authority that exists only on your computer.

Find your computer's address on the Wi-Fi network:
- macOS: System Settings → Wi-Fi → Details → IP address (for example `192.168.1.20`), or run `ipconfig getifaddr en0`.

Then start Kinetics with that address:

```bash
KINETICS_HTTPS_HOST=192.168.1.20 docker compose --profile https up --build
```

This publishes the web app at `https://192.168.1.20:8443` on your local network (the other ports stay on `127.0.0.1`). Anyone on the same network can reach the sign-in page, but only someone who signs in as a coach can create a session or register a device. Use a home network you trust, and stop it when you are done (`docker compose --profile https down`). On a new install, do the first-run setup on the computer first ([README](../README.md#quick-start-docker), Quick start step 1: setup code from `docker compose logs server`, then your organization and administrator), so nobody else on the network reaches an unclaimed setup page.

If you change `KINETICS_HTTPS_HOST`, run the same command again; Caddy issues a new certificate for the new address.

## 2. Trust the certificate authority on the iPhone (once)
Copy Caddy's root certificate out of the container:

```bash
docker compose cp https:/data/caddy/pki/authorities/local/root.crt ./kinetics-local-ca.crt
```

This file is not secret, but don't commit it (it's specific to your computer). Send it to the iPhone with AirDrop (or email it to yourself), then on the iPhone:
1. Open the file. iOS says "Profile Downloaded".
2. Settings → General → VPN & Device Management → "Caddy Local Authority" → **Install**.
3. Settings → General → About → **Certificate Trust Settings** → turn on full trust for "Caddy Local Authority".

To undo this after testing, remove the profile in Settings → General → VPN & Device Management. If you run `docker compose down -v`, the authority is deleted and a new one is created next time: install the new file.

## 3. Sign in (P07-M01)
The phone signs in to Kinetics like any browser, with a **coach** or **administrator** account of your organization (create one under **Administration** on the computer). When the phone registers itself in a session, the server issues it a **device credential** that works for that one device in that one session; the page keeps it in memory only and the server refuses it once the session ends.

## 4. Allow Safari to use location
On the iPhone: Settings → Privacy & Security → Location Services → On. Then Location Services → **Safari Websites** → "While Using the App", with **Precise Location** on.

## 5. Run the test
1. On the iPhone, open `https://192.168.1.20:8443/publish` in Safari (your address). There must be no certificate warning; if there is, repeat step 2.
2. Sign in with your coach account; Kinetics returns you to the publisher page.
3. Go outdoors. Stand at the spot you want to be the field's **back-left corner** (the left end of the far sideline, looking from where you will watch), and tap **Use my current location**. Allow location when Safari asks. Wait until the accuracy shown is 10 m or better; tap again if it isn't.
4. Enter the **field direction**: the compass bearing, in degrees, of the sideline as you walk from that corner toward the other end zone (the iPhone Compass app shows it; 0 = north, 90 = east). It is fine to approximate for this test.
5. Tick the adult-developer box and tap **Create session and continue**, then **Start sending my location**.
6. Keep the page open and the screen on. Walk a simple, known route, for example: along the sideline for 50 m, across the field, back to the start. Pause at each corner for 10 seconds.
7. On the computer, open http://localhost:3000. The session is listed with a **DEVELOPER TEST** label; open it to watch the "D" marker move.
8. Try the failure cases: lock the phone for 20 seconds and unlock it (the page should report the paused period); turn Wi-Fi off for 20 seconds and back on (the page should show "retrying" and then send what it queued).
9. Tap **Stop**, then **End the session on the server**.
10. On the computer, open the session's **Replay** and play it back.

## 6. What to record and send back
Please write down (a short note is fine):
- iPhone model and iOS version.
- Did the page load over HTTPS without warnings? Did the location prompt appear?
- Accuracy values you saw (typical and worst).
- Whether **Speed** and **Heading** showed values while walking, or stayed "— not provided".
- Whether the "D" marker followed your route on the live view and in replay, roughly (it will not be exact).
- Samples taken / sent / queued at the end, and whether any were rejected.
- What happened when the phone was locked and when Wi-Fi was off.
- Whether the screen stayed awake ("kept awake" or "may sleep").
- Anything confusing or broken, with screenshots if you can.

Do not send the stored location data itself; the notes are enough. Afterwards you can delete everything with `docker compose down -v`.

## Alternative: a tunnel instead of the local certificate
A tunnelling service (for example Cloudflare Tunnel or Tailscale Funnel) can give the web app a public HTTPS address with a normal certificate, which avoids step 2. That **exposes your local Kinetics to the internet**, which counts as a public deployment under the project rules: ask the owner for approval first and use it only for the duration of the test. Since P07-M01 every page and API call needs a sign-in, except sign-in, first-run setup and the device enrollment page, but Kinetics has had no security review for internet exposure: finish first-run setup before the tunnel is opened (until an administrator exists, anyone holding the setup code could create one), use synthetic data and your own location only, and close the tunnel afterwards.

## What this test does not show
- It does not test background tracking, Apple Watch, heart rate or the native iOS app (P08).
- One phone on one person cannot show accuracy relative to a reference; it is a working-path check, not a validation of tracking accuracy.
