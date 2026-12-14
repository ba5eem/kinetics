# Enrollment screens (P07-M04)

Additions within the approved Direction D (D-028), in the walking-skeleton styling of the team and venue screens (`teams.md`, `fields.md`): cards, Direction D type, 44 px targets, every control with a `data-tip`, status never by colour alone. Status: **approved by the owner with P07-M04, 2026-12-13** ([D-044](../../DECISIONS.md#d-044--p07-m04-secure-enrollment-invitations-session-codes-consent-records-disclosures-expiring-credentials), [ROADMAP P07-M04](../../ROADMAP.md#p07-m04--secure-enrollment)).

## Screens

| Screen | Path | Who | Purpose |
|---|---|---|---|
| Devices and enrollment | `/sessions/:id/enroll` | coach or administrator. Viewers have no access: the API refuses them (`GET /v1/sessions/:id/enrollment` needs the coach role, [`telemetry-schema.md`](../telemetry-schema.md) §6k), the live view shows them neither link to this screen nor the simulator command ("A coach or administrator connects devices to this session"), and opening the address explains the role needed, with no consent or device details. | The code being shown (QR code, the code in large type, time left, "single use, for this person only" or "each join waits for your approval", Cancel code, Hide). Joins waiting for approval, each with the person's name, the 4-digit number in large type, their device and time left; Approve / Refuse. "Codes work for" (5/15/60 min) and "Open a session code". The roster (a season's session): athlete, consent (● Current · who · how · since; – None on record), device in this session, and Invite / Record consent / Withdraw consent. A session without a season: "Invite a participant" (name and marker). Devices in this session: who, how it joined, the device's description and id, what was shown to the person (disclosure version, identity confirmed, time), permission (● Sending allowed until …, ◌ expired, ✕ removed, – none), Remove. Codes: kind, for whom, state, made by, Cancel. Linked from the live view for coaches and administrators ("Devices and enrollment", and in the "Waiting for devices" message). |
| Join a session | `/enroll` (no account) | the person whose device joins | Phone-first single column. Code entry (or the code from the QR code's address). Then three cards: the session (organization, session, team, when the code stops working, "if you do not recognise this, stop here"); who is joining ("This invitation is for X only" with "I am X", or a list of names to choose, or name and marker); what this device will share (the disclosure, its version, "I have read … and agree", and in an adult developer test "I am an adult, testing on myself only"). "Join this session" / "Ask to join" stays disabled until every confirmation is given; "Do not join" goes back. Waiting: the 4-digit number in very large type, "Show this number to your coach". Joined: "✓ Joined as X", until when the device may send; in a real session the same recording panel as `/publish` (Start, Stop, fix, connection, counts); in a synthetic session a note that nothing is sent. |

## Decisions

- **The person's own screen carries the consent moment,** not the coach's: the disclosure is shown and acknowledged on the device that will be tracked, and the coach sees that it was (version and time).
- **Invite is shown only for athletes with current consent.** Without consent the row offers "Record consent" instead, so the order of steps is visible in the table itself.
- **Matching numbers instead of trusting a name** for session codes: anyone with the code can ask to join as anyone on the list, so the coach approves only the person in front of them whose screen shows the same number. The number is large on both screens.
- **Codes shown once.** The page keeps the code only while it is open; the list of codes shows their state, never the code. "Hide" takes it off a projected screen without cancelling it.
- **The QR code is black on white with a quiet zone in every theme** (cameras need contrast); the code text beside it is the accessible alternative, and the QR image has a text label.
- **Removing a device keeps its data.** "Remove" (two presses, like other destructive actions) stops the permission; the device and what it sent stay in the session.
- **Narrow screens:** the roster, devices and codes tables scroll inside their cards (focusable regions); the page never scrolls sideways. The phone page is one column at every width.

## Not done

Printing a sheet of invitations for a whole roster; showing a session code full-screen for a projector; a native iOS scan-and-join flow (P08); notifications to the coach when a join arrives (the screen checks every 3 s while it is in front).

## Screenshots

`docs/screenshots/p07-m04-enroll.webp` (coach screen with a code, a waiting join and devices), `p07-m04-phone-review.webp`, `p07-m04-phone-waiting.webp`, `p07-m04-phone-joined.webp` (Docker stack, synthetic demo organization).
