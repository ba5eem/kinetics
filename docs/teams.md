# Teams, seasons, rosters and session records (P07-M02)

Written 2026-12-12. Decision record: DECISIONS.md D-042. Screens: [`design/teams.md`](design/teams.md). Security model: [`security.md`](security.md). Law notes: [`privacy-law.md`](privacy-law.md) (no compliance claim).

**Synthetic only.** Until the owner authorizes real student data, every team and roster athlete is synthetic: the API accepts `synthetic: true` only, and database CHECKs refuse anything else (migration 009). This is the same approach as session purpose (D-017). Lifting it is a separate, later migration after that authorization.

## 1. Research (checked 2026-12-12)

What the model needs to hold, and what it should not.

- **How school sport is organized (assumption, common practice, not a cited fact).** A school fields several teams per sport (varsity, junior varsity, freshman). A team has a season with a start and end date; athletes join a season's roster; practices and games happen during the season. Clubs and other sports have the same shape with other level names (U14, first team). The model therefore has organization (the school or club) → team (with an optional free-text level) → season → roster entries, and practices and games as sessions of a season. Nothing in it is specific to football except the default sport.
- **Jersey numbers (search summaries, not read at the primary source).** Search results (state association and press pages summarizing NFHS football rule changes) say NFHS Rule 1-4-3 allowed the number 0 from the 2022 season, so the legal range is 0–99, and that numbers with a leading zero such as "00" are illegal; they also say offensive formations need at least five players numbered 50–79 on the line, with exceptions for scrimmage-kick formations (Rule 7-2-5). The NFHS pages themselves could not be fetched (HTTP 403), so these are **not confirmed from the rule book**. Consequence: Kinetics stores a jersey as 1–3 digits and **does not enforce any sport's numbering rules**, and duplicate numbers on one roster are allowed (sub-varsity teams and other sports do this). Kinetics makes no claim about rules compliance; supporting official competition needs the current NFHS and state association rules first (CLAUDE.md).
- **Substitutions.** Football allows substitution between downs, so a game can have hundreds. Kinetics records a substitution as who came on, who went off, and when. It does not check substitution rules, and nothing in the system needs one to be recorded.
- **Student identifiers and FERPA (search summary of 34 CFR § 99.3 at eCFR and the 2022 govinfo edition; the Department of Education's model directory-information notice).** "Directory information" may include participation in officially recognized activities and sports, and the weight and height of members of athletic teams; it does **not** include a student identification number except in narrow cases (§ 99.3, paragraph (c)). A school's own student number is therefore more sensitive than the fact that a student is on a team. Consequence: the identifier is **chosen by the school** (`schoolRef`, 1–32 letters, digits, `.`, `_`, `-`). It can be the school's student number, but the screens suggest a code of the school's own, and the docs recommend a team-specific code where the school prefers not to store student numbers in Kinetics.
- **Minimization.** Coaching needs a name the coach recognizes, a jersey number, positions and which device the athlete wears. It does not need email, date of birth, address, phone, grade, gender, guardians or medical information, so Kinetics has no fields for them. Notes are free text: the screen tells coaches not to record health, injury or medical information.

## 2. Data model (migration 009)

| Table | Holds | Notes |
|---|---|---|
| `team` | name, level (optional), sport, synthetic | Unique name per organization. |
| `season` | team, name, start date, end date (optional) | Dates are calendar dates (no time zone). |
| `roster_athlete` | school identifier, display name, synthetic | One record per person per organization (`UNIQUE (org_id, school_ref)`), shared across teams and seasons. |
| `roster_entry` | season, athlete, jersey, positions (≤ 4), device, status (active/inactive) | One device per athlete per season, and a device is worn by at most one athlete per season. |
| `session` (+3 columns) | `season_id`, `kind` (practice/game/other), `opponent` (games only) | A season's session is a practice or a game. |
| `attendance` | session, athlete, status (present/late/excused/absent), who recorded it | **No row = not recorded**: never assumed present or absent. |
| `session_note` | session, athlete (optional), text ≤ 500, author | |
| `substitution` | session (a game), time, athlete on, athlete off (at least one), author | |
| `session_participant` (migration 012) | session, athlete, jersey and positions as they were, source (roster / late / recorded) | Who the session's record is about (audit #106). See below. |

**Positions (audit #117).** Up to 4 codes of letters, digits, `/`, `+` or `-`, stored upper-case in the order given; the first is the one a bound device gets. In the web app codes are separated by commas or spaces, and a slash belongs to a code: `WR/KR` is one combined code, `WR, KR` two positions. Saving a row whose positions field was not changed sends the stored list as it is.

**Telling athletes apart (audit #114).** Duplicate names and jersey numbers are valid, so the session record never shows two athletes the same way: where the plain label (`#8 Synthetic Twin`) is shared, it adds the athlete's positions and the shortest tail of their school ID (at least 3 characters, the rest hidden, e.g. `#8 Synthetic Twin (WR, ID …042)`) that tells them apart. The same text is the accessible name of the attendance group and of the choices for notes and substitutions, and the notes and substitutions show it after a reload. The full school ID is shown only on the season roster, where it is entered.

**Session participants (audit #106).** A session's record is about its participants, not about whoever is on the roster today. While a season's session runs, its participants follow the roster (additions and jersey or position edits). When it ends they are fixed: taking someone off the roster later keeps them, their attendance, notes, substitutions and labels in that session (the sheet marks them "no longer on the roster", and a coach can still correct their attendance), and someone who joins the roster later is not counted. A coach adds a later member to a finished session's record explicitly (`POST /v1/sessions/:id/participants/:athleteId`, audited as `participant.add`; the sheet marks them "added after the session"). Removing someone from the roster while a session runs drops them from that session only if nothing was recorded about them there. Migration 012 fills participants for existing sessions from the roster (for finished sessions, only entries added before the session ended) and from anything already recorded about an athlete in the session.

Deleting a team deletes its seasons, rosters and the attendance recorded in their sessions, in one transaction with its audit event (`team.delete` / `season.delete`, with counts; audit #107). Deleting a season directly does the same for that season. The sessions, their telemetry, notes and substitutions stay (the session simply no longer belongs to a season); the attendance of other seasons is unchanged. Migration 012 deletes attendance left behind by team or season deletions before this fix (attendance on a session with no season), which is what those deletions promised. Deleting an athlete's record (administrators only) deletes their roster places, attendance, notes about them and substitutions naming them. Telemetry recorded from their devices is not deleted by this; retention and deletion of recordings are later work (P09-M03, P10-M04).

## 3. Device assignments

A roster entry may name a device (for example `phantom-07`, or a phone's device id). When that device registers in a practice or game of the season, and the athlete is active, the server binds it to the athlete: the athlete's id, name, jersey and first position replace what the device sent, and the device's team is the season's team. Missing roster values never come from the device (audit #116): without a jersey the field marker is the athlete's initials (letters, so never mistaken for a jersey number), and without a position the position is unknown (`null`). A device that is not assigned, or assigned to an inactive athlete, registers as it was sent. This makes:

- athlete history (`/athletes`) follow the roster athlete across that season's sessions;
- team analytics (`/team`) group by the team's name;
- the phantom simulator work unchanged: "Fill with synthetic athletes" assigns `phantom-01`, `phantom-02`, … in order, which are the simulator's own device ids.

A device in a session is **not** attendance: the session record shows it separately and never fills in attendance from it.

## 4. API

Every route declares its access and, where it names a record, the record's owner (P07-M01). Another organization's team, season, athlete or session answers 404, audited.

| Route | Access | |
|---|---|---|
| `GET /v1/teams` | viewer | The organization's teams. |
| `POST /v1/teams` | coach | `{ name, level?, synthetic: true }`. |
| `GET/PUT/DELETE /v1/teams/:id` | viewer / coach / coach | Team and its seasons. Teams carry a `revision`; `DELETE ?revision=` deletes only the team as reviewed (409 `team_changed` with `current` otherwise, P08-R01 #112). |
| `POST /v1/teams/:id/seasons` | coach | `{ name, startsOn, endsOn? }`. |
| `GET/PUT/DELETE /v1/seasons/:id` | viewer / coach / coach | Season, team, roster and its sessions with attendance counts. The read is audited. `DELETE ?revision=` as for teams (409 `season_changed`). |
| `POST /v1/seasons/:id/roster` | coach | `{ schoolRef, displayName, jersey?, positions?, deviceId?, existing?, athleteVersion? }`; a known school identifier adds the same athlete. If the name differs from the one on record: 409 `athlete_name_differs` with `current` (the known athlete) unless `existing` is `keep` (their name stays) or `rename` (renamed everywhere; needs `athleteVersion`, 409 `athlete_changed` if stale). P08-R01 #111. |
| `POST /v1/seasons/:id/roster/synthetic` | coach | `{ count }`: synthetic athletes on the next free phantom devices. Past 100 athletes the numbers repeat; the generated names stay distinct (`Synthetic WR 99 (2)`, audit #114). |
| `GET /v1/seasons/:id/sessions?after=&limit=` | viewer | Older practices and games of the season (audit #119), newest first by start time then id: `{ sessions, next, total }`. `GET /v1/seasons/:id` holds the newest 100 with `sessionsTotal` and `sessionsNext` (the cursor for this route). A cursor is a session id of the season (400 `invalid_after` otherwise); sessions started between requests are newer than the cursor, so later pages neither repeat nor skip one. Attendance is counted for the page only. Measured on 501 synthetic sessions: about 23 KB per page of 100, about 0.2 ms per page query (local PostgreSQL, 2026-12-14). |
| `PUT/DELETE /v1/seasons/:id/roster/:athleteId` | coach | Change or remove a roster entry. Entries carry `version`, `athleteVersion` and `rosters` (how many rosters share the athlete's name). `PUT` needs `version` (409 `roster_changed` with `current` if stale, #109); `displayName` is optional, and a different one renames the athlete on every roster and needs `athleteVersion` (409 `shared_name_change_needs_confirmation` / `athlete_changed`, #111). `DELETE ?version=` likewise. |
| `DELETE /v1/roster-athletes/:id` | **admin** | Delete an athlete's record (see §2). |
| `POST /v1/sessions` | coach | Now also `kind`, `seasonId`, `opponent`. A new `practice` or `game` needs a `seasonId`, and a session with a season is a practice or game (400 otherwise, audit #118); `other` (the default) has no season. Practices and games detached later by a team or season deletion keep their kind and record; their sheet offers no roster-dependent forms. |
| `GET /v1/sessions/:id/sheet` | viewer | Participants (`roster`, with `onRoster` and `late`), `notInSession` (finished sessions: on the roster now, not participants), attendance, devices in the session, notes, substitutions, drills. Drills use the metrics windows' rule (audit #123): a drill ends at the next drill event or at the session's end; `end` is null only for the open drill of a running session, and `endedBy` (`drill_end`, `next_drill`, `session_end`) says what ended it, without inventing an event. The read is audited. |
| `PUT /v1/sessions/:id/attendance/:athleteId` | coach | `{ status }`, or `null` to clear. Also after the session ends. 404 `not_on_roster` if the athlete is not a participant of the session (also for notes and substitutions). |
| `POST /v1/sessions/:id/participants/:athleteId` | coach | Adds someone on the season's roster to the session's record (201; 200 if already there; 404 `not_on_roster`). |
| `POST /v1/sessions/:id/notes`, `DELETE …/notes/:noteId` | coach | |
| `POST /v1/sessions/:id/substitutions`, `DELETE …/substitutions/:subId` | coach | Games only. The time must lie within the game: not before its start, not after its end (or now while it runs), with a 5-minute clock tolerance (422 `time_before_start`, `time_after_end`, `time_in_future`, each with `startedAt`, `endedAt`, `toleranceS` and a `message`). A blank time means now while the game runs; after the end a time is required (422 `time_required`). Audit #113. |

Record limits (`TEAM_LIMITS`): 50 teams per organization, 40 seasons per team, 120 roster entries per season, 500 notes and 1,000 substitutions per session (409 `too_many_teams`, `too_many_seasons`, `roster_full`, `too_many_notes`, `too_many_substitutions`). Each limit is checked and the record written in one transaction holding an advisory lock on the owning organization, team, season or session (key 7310440, audit #120), so concurrent writers cannot pass it together; single additions and the synthetic fill share the roster bound, and writers on different parents do not wait for each other.

Audit actions added: `team.create`, `team.update`, `team.delete`, `season.create`, `season.update`, `season.delete`, `season.read`, `roster.add`, `roster.update`, `roster.remove`, `roster.synthetic_fill`, `athlete.delete`, `sheet.read`, `attendance.record`, `note.create`, `note.delete`, `substitution.create`, `substitution.delete`, `participant.add`. Audit entries hold ids, never names, school identifiers or note text (tested). Every change commits in one transaction with its audit event: if the event cannot be written, nothing changes (P08-R01 #87, tested by failure injection).

## 5. Limitations

- Synthetic only (above). Real rosters wait for the owner's authorization, and in practice for enrollment and consent records (P07-M04).
- One organization is one school or club; a district with several schools would run one organization per school (no district level).
- No per-team permissions: every coach in the organization can change every team. Per-team or per-athlete access is not built.
- No schedule: practices and games are created when they start, not planned ahead.
- No rules checks (numbering, substitution, eligibility, practice limits).
- Removing an athlete from a roster does not change sessions already recorded: their devices stay bound to them in those sessions.
- Substitution times entered by hand are clock times in the browser's time zone, placed on the game's start date or, for a game that crossed midnight, the next day, whichever lies within the game (audit #113). The sheet shows the date for times past the start date. Games longer than a day are not supported by this entry.
