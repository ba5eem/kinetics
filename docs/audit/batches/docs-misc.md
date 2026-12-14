# Audit batch docs-misc (P08-R01)

Six documentation-alignment findings, two of which also needed small web changes. Checked 2026-12-14 on top of
`76afd2c`. Web unit tests, lint, typecheck and the full `pnpm test` (all packages, local PostgreSQL) were run here. The
Playwright tests added or changed below were type-checked but **not run here** (the e2e suite is not run in parallel
batches); they need CI verification. The Docker Compose form of the admin command could not be run here (no Docker
daemon in this container); it needs verification in CI or on a machine with Docker. Every relative link and `#anchor`
in the edited documents was checked with a script that applies GitHub's heading-slug rules.

| Issue | Severity | Outcome | What was done | Tests |
|---|---|---|---|---|
| #14 | Low | fixed | `docs/architecture.md` header now dates the document as the 2026-12-11 P00-M01 proposal, links the approval (ROADMAP P00-M01, D-003, D-004) and the implemented walking skeleton (ROADMAP P01-M01, D-016), and says which parts remain unverified assumptions; present-tense "to be created / moves here / to be pinned" lines in §6.2 and §7 now say what happened. No status changed. | link/anchor check |
| #15 | Low | fixed | `docs/design/concepts.md` is marked as the historical comparison, links D-022 and D-023 (no further approval implied), and documents the current path: home page → in-progress session → **Design preview** → refined A + B → footer links to A, B, C and back. The "Design preview" tooltips on the home page and in the live view no longer call the concepts "P02-M03". | e2e `concepts.spec.ts` now starts from the home page, clicks Design preview, checks `/concepts/<id>` too, and returns to the refined preview from concept C (type-checked, needs CI) |
| #103 | Low | fixed | README: intro no longer says "no accounts"; diagram drops the removed `/api/publish` forwarder and shows `/v1` forwarding; Docker Quick start now covers first-run setup (setup code from `docker compose logs server` or `KINETICS_SETUP_CODE`), a coach API token in `.env` as `KINETICS_API_TOKEN` (placeholder only, kept out of shell history), then session + simulator; new "Administration from the command line" with host and Compose invocations; ports note no longer claims anonymous reads, keeps the no-exposure/no-real-data warning. `docs/iphone-testing.md`: tunnel note no longer says "no login until P07", tells to finish setup first; first-run step before LAN exposure; native app is P08. `docs/security.md`: where the admin CLI runs. Live view waiting card and Administration → API tokens explain how to give the simulator its token. | `live-view.test.ts` (3 new: coach/admin get command + token note, viewer gets none, unknown role gets nothing); e2e `replay.spec.ts` asserts the token note; `pnpm --filter @kinetics/server admin list-orgs` run from the repository root against a fresh database (works); root `pnpm admin list-orgs` confirmed to fail ("Command admin not found") |
| #148 | Low | already fixed (in part) + fixed | Both field documents already said "approved by the owner 2026-12-13" (changed in the #130/#133 commits); they now also link D-043 and ROADMAP P07-M03. | link/anchor check |
| #168 | Low | fixed | `docs/enrollment.md` and `docs/design/enrollment.md` reference D-044 / ROADMAP P07-M04 as approved; the screen guide no longer promises viewers a read-only screen: coach or administrator only, like `GET /v1/sessions/:id/enrollment`; `telemetry-schema.md` §6k says "(coach)" means coach or administrator and viewers are refused. Live view: the "Devices and enrollment" link, the "Invite athletes' devices" link and the simulator command are shown only to coaches and administrators (nothing while the role is loading); a viewer reads "A coach or administrator connects devices to this session". Opening `/sessions/:id/enroll` as a viewer explains the role needed (no consent or device detail) with a link back to the session. | `live-view.test.ts` (`showsEnrollment`, `waitingHelp` by role), `enrollment.test.ts` (1 new: 403/404/other texts); e2e `accounts.spec.ts` viewer: empty session has no enrollment link, no command, no invite link, still has Replay; enroll page shows the role message and Back link; e2e `replay.spec.ts`: administrator sees the enrollment link (needs CI). Populated sessions use the same role check (the nav link is outside the empty/populated branch). |
| #201 | Low | fixed | `docs/design/athlete-app-concepts.md` status: approved (D-046, ROADMAP P08-M02), `/athlete-app/refined` is the current design, §1–§6 labelled as the initial comparison; §5 and its open items labelled as written before the choice; §7 titled as the current design. Session pass description now matches `Pass.tsx` after #188: roster choice for a session code, "I am <name>" checkbox, agreement checkbox, Join off until both, changing the name clears both. `docs/design/README.md` names the approved direction and links its preview and D-046. `Pass.tsx` needed no change (#188 already made the controls match). | link/anchor check; the documented interaction is covered by the #188 e2e tests in `athlete-app.spec.ts` |

## Decisions taken in this batch (conservative options)

- #168: viewers get **no** access to Devices and enrollment (no read-only view), matching the API and D-044's privacy
  intent (consent records and device details stay with coaches and administrators). The link is hidden rather than
  shown with an explanation; a viewer who opens the address gets the explanation.
- #103: the simulator token goes in `.env` (git-ignored, read by Compose and by `pnpm simulate`), not on the command
  line. The documented Compose form of the admin CLI is `docker compose exec server node_modules/.bin/tsx
  src/admin-cli.ts <command>` (the image's own start command uses that `tsx`); `docker compose exec server pnpm admin`
  was not documented because pnpm in the image runs through Corepack for the root user only and was not verifiable here.
  Both forms need a Docker check (not possible in this container).

## Suggested ROADMAP/DECISIONS edits

These files were not edited (lead only). Exact suggested text:

1. **DECISIONS.md, D-022** (#15), replace the bullet
   `- **Preview routes, not production UI.** \`/concepts/<session>/<concept>\`, reached from "Design concepts" on in-progress sessions. Every page is labelled PREVIEW and SYNTHETIC DATA. Per the design approval process, none of this becomes production UI until the owner selects and approves a direction (P02-M03).`
   with
   `- **Preview routes, not production UI.** \`/concepts/<session>/<concept>\`, reached in P02-M02 from "Design concepts" on in-progress sessions; since P02-M03 the home-page button is "Design preview", which opens the refined A + B preview (\`/concepts/<session>/live\`) whose footer links to the three concepts. Every page is labelled PREVIEW and SYNTHETIC DATA. Per the design approval process, none of this became production UI until the owner selected (A + B, above) and approved a direction (P02-M03, D-023).`
2. **DECISIONS.md, D-046** (#201), replace
   `- **Recommendation:** A as the base, with C's full-screen recording state and B's pass card for identity and the Lock Screen. The owner decides.`
   with
   `- **Recommendation:** A as the base, with C's full-screen recording state and B's pass card for identity and the Lock Screen. The owner chose this recommendation on 2026-12-13 (see Status).`
   and optionally add after "Three working previews": `- **Session pass review (B), as built after audit #188:** a roster choice for a session code, then "I am <name>" and "I agree" checkboxes; Join stays off until both; changing the name clears both.`
3. **NEXT.md, P07-M01 summary line** (#103), replace `CLI \`pnpm admin create-org|reset-password|list-orgs\`.` with `CLI \`create-org|claim-org|reset-password|list-orgs\` (\`pnpm --filter @kinetics/server admin …\` from the repository root, \`docker compose exec server node_modules/.bin/tsx src/admin-cli.ts …\` with Compose; README "Administration from the command line").`
4. **ROADMAP.md, P00-M01** (#14, optional; no status change), replace `*(Checked by the implementing agent; pending owner verification.)*` with `*(Checked by the implementing agent; the owner approved the milestone 2026-12-11.)*`

## Not changed / out of scope

- The README status paragraph ("P05-M02, awaiting approval") is older than this batch's issues and was left for the lead.
