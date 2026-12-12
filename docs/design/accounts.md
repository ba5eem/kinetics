# Sign-in, first-run setup, account and administration screens (P07-M01)

Written 2026-12-12. Additions within the approved Direction D (D-014), in the same way as the P06 screens: they use the walking-skeleton page styling (light theme, Direction D type, colours and 44 px targets) and are submitted for approval with P07-M01. Behaviour and security rules: [`../security.md`](../security.md).

| Screen | Path | What it does |
|---|---|---|
| Sign in | `/signin` | Username and password; one error for any wrong pair; returns to the page that was asked for. Follows D3 (coach sign-in) without the "continue with" options: Kinetics has no third-party sign-in. |
| First-run setup | `/setup` | Only while no account exists: setup code, organization, first administrator. Afterwards it says setup is done and links to sign-in. |
| Account bar | every signed-in page | Organization · name · role chip (text, not colour alone) · Account · Administration (administrators only) · Sign out. |
| Account | `/account` | Name, username, role and what the role allows; change password (current, new, again) with the length rule shown before typing. |
| Administration | `/admin` | Accounts (role, disable/enable, set a temporary password, add an account with a generated temporary password shown once); API tokens (create, secret shown once with Copy, revoke with a second press); access audit (filter by kind, newest first, 50 more at a time). |

**Role-aware pages.** A viewer does not see controls that change data (start or end a session, marks and drills, Lab runs and teams, playbook changes, comparisons). Where a whole form is hidden, a short note says which role is needed (`ⓘ … needs the coach role`). The API checks the role on every request regardless.

**Accessibility.** Checked by the axe/target/overflow review at five form factors (`e2e/tests/a11y.spec.ts`: account, admin, sign-in with and without an error, setup).

**Not designed yet:** organization switching (one account belongs to one organization), multi-factor sign-in, self-service password reset (there is no email).
