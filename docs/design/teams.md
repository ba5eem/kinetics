# Teams, seasons, rosters and session record screens (P07-M02)

Written 2026-12-12. Additions within the approved Direction D (D-014), like the P06 and P07-M01 screens: walking-skeleton page styling (light theme, Direction D type and colours, 44 px targets, a `data-tip` on every control), submitted for approval with P07-M02. Behaviour and data: [`../teams.md`](../teams.md).

| Screen | Path | What it does |
|---|---|---|
| Teams | `/teams` | The organization's teams (name, level, SYNTHETIC chip, number of seasons); add a team. |
| Team | `/teams/:id` | Seasons with dates, roster size and session count; add a season; rename, change level, delete (second press confirms). |
| Season | `/seasons/:id` | **Roster table**: number, name, school ID, positions, device, status; edit in the row; remove (second press). Add an athlete (school ID, name, number, positions, device); fill with synthetic athletes. **Practices and games**: kind chip (text), name, opponent, in progress or ended, attendance counts as letters (`P 1 · L 0 · E 1 · A 0`), Record and Live/Open links; start a practice or game (kind, name, opponent). Delete the season. |
| Session record | `/sessions/:id/sheet` | **Attendance**: one row per roster athlete, with the device registered for them in this session, and five choices (P Present, L Late, E Excused, A Absent, – Not recorded) as a radio group; a summary line counts each, with *Not recorded* separate. **Substitutions** (games only): time, ▲ On, ▼ Off, who recorded it; record one (on, off, optional time). **Notes**: about the whole session or one athlete, with the warning "Coaching notes only. Do not record health, injury or medical information." **Drills**: from the live page's drill events, start–end. |

Entry points: the start page links **Teams**; the session list names a session's kind, team, season and opponent, with a **Record** link; the live view's navigation has **Session record**.

**Status never by colour alone.** Attendance choices carry a letter and a word; the selected one is also bold and filled. Substitutions use ▲/▼ with the words On/Off. Inactive athletes are marked "(inactive)" or "Inactive" in text.

**Role-aware.** Viewers see the same pages without add, edit, remove, attendance or record controls; each hidden form leaves a note saying which role is needed (`ⓘ … needs the coach role`). Only administrators can delete an athlete's record (API only in this milestone; no screen).

**Synthetic notice.** Every team page carries "SYNTHETIC ROSTERS ONLY … do not enter real students' names or IDs … no email address is ever asked for."

**Accessibility.** Checked by the axe/target/overflow review at five form factors (`e2e/tests/a11y.spec.ts`: teams, team, season, session record).

**Not designed yet:** a schedule or calendar of planned practices and games; per-athlete pages joining roster, attendance and history; printing a roster; bulk import from a school's system.
