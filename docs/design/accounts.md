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

**Phone publisher (`/publish`, audit #100).** The publisher form (create, join, location) is shown only once the account is confirmed as a coach or administrator. While the account is being checked the page says so and offers no form; a viewer reads why publishing needs the coach role, with links home and to their account, and is never asked for their location.

**When the role shown changes (audit #97).** The sign-in status (name, organization, role) is read when a page loads and read again: at once after the signed-in person changes their own account under Administration; when the tab becomes visible again (a change made in another tab or by another administrator shows up then); and when the API refuses a request (403). Re-reads caused by the last two are at least 3 s apart. A disabled account is sent to sign in at the next re-read. Until then the API's own role check applies to every request.

**Network failures (audit #98).** If the sign-in status cannot be read, the account bar says so with "Try again" (never an endless "Loading…"). A change that gets no answer is reported as of unknown outcome, never as done or as refused; busy buttons always settle. Before suggesting a retry, Administration checks the list: an account or token that the lost request did create is reported (a token's value cannot be shown again, so the page says to revoke it). Password changes keep the typed fields for a retry.

**Pending changes (audits #93, #95, #96).** The access audit asks for one page at a time per filter; a page that arrives after the filter changed is ignored, and rows are never repeated. "Set password" locks the value while it is sent and confirms exactly the value the server accepted, for that account; the value is forgotten when the confirmation is closed. "Create token" sends one request per press (a double click or Enter while sending does nothing) and cannot create another while a new token is on screen.

**Long values (audit #99).** Names, usernames, organization and token names wrap within the phone width (no sideways scrolling, no tooltip needed); definition lists stack under 640 px.

**Accessibility.** Checked by the axe/target/overflow review at five form factors (`e2e/tests/a11y.spec.ts`: account, admin, sign-in with and without an error, setup; and the longest valid values on account, admin, the filled first-run form and the team pages).

**Not designed yet:** organization switching (one account belongs to one organization), multi-factor sign-in, self-service password reset (there is no email).
