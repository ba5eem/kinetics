"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getJson, sendJson, trySendJson } from "@/lib/api";
import { AUDIT_ACTIONS, AUDIT_FILTERS, auditDetail, authErrorText, nextTokenExpiry, NO_ANSWER, pagedFailed, pagedLoaded, pagedMore, pagedRetryFirst, pagedStart, ROLE_TEXT, temporaryPassword, tokensFromLostCreation, tokenStatus, type PagedList, type Role } from "@/lib/account";
import { useAccount } from "./AccountProvider";
import { cardCls, cardStyle, Field, FormError, inputCls, inputStyle, PASSWORD_HINT, primaryCls, primaryStyle, secondaryCls, secondaryStyle, USERNAME_HINT } from "./forms";

/**
 * Administration (P07-M01): the organization's accounts and roles, API tokens for tools such as the
 * phantom simulator, and the access audit. Administrators only; the API enforces it as well.
 */

interface Account {
  id: string;
  username: string;
  displayName: string;
  role: Role;
  disabled: boolean;
  createdAt: string;
}
interface Token {
  id: string;
  name: string;
  role: Role;
  hint: string;
  account: { username: string };
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  state: TokenState;
  /** What the server would allow now (audit #101). */
  ownerDisabled: boolean;
  effectiveRole: Role;
  usable: boolean;
}
type TokenState = "active" | "expired" | "revoked";
interface TokenPage {
  tokens: Token[];
  /** Pass as `after` for the next page; null on the last page. */
  next: string | null;
  counts: Record<TokenState, number>;
  /** The server's clock when the states were judged (audit #101). */
  serverTime: string;
}
const TOKEN_FILTERS: { id: TokenState | "all"; label: string }[] = [
  { id: "active", label: "Active" },
  { id: "expired", label: "Expired" },
  { id: "revoked", label: "Revoked" },
  { id: "all", label: "All" },
];
interface AuditEvent {
  id: string;
  at: string;
  actor: string;
  action: string;
  outcome: "ok" | "denied" | "failed";
  targetType: string | null;
  targetId: string | null;
  detail: Record<string, unknown>;
}

const ROLES: Role[] = ["viewer", "coach", "admin"];
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "—");
const selectCls = "min-h-11 rounded-xl border px-2";

export function AdminView() {
  const { account, status } = useAccount();
  // An account change (disable, enable, role) changes what its tokens can do: the inventory is read again (audit #101).
  const [accountsVersion, setAccountsVersion] = useState(0);
  const bumpAccounts = useCallback(() => setAccountsVersion((v) => v + 1), []);
  // #98: when the sign-in status could not be read, the account bar says so with a retry.
  if (!account) return <p role="status">{status === "error" ? "Your account could not be loaded: see the message at the top of the page." : "Loading…"}</p>;
  if (account.role !== "admin") {
    return <p role="alert">Administration is for administrators. Your role is {ROLE_TEXT[account.role].name.toLowerCase()}.</p>;
  }
  return (
    <div className="flex flex-col gap-6">
      <nav aria-label="Administration sections" className="flex flex-wrap gap-2">
        <a href="#accounts" className={secondaryCls + " inline-flex items-center no-underline"} style={secondaryStyle} data-tip="Accounts: jump to accounts and roles">Accounts</a>
        <a href="#tokens" className={secondaryCls + " inline-flex items-center no-underline"} style={secondaryStyle} data-tip="API tokens: jump to tokens for tools such as the phantom simulator">API tokens</a>
        <a href="#audit" className={secondaryCls + " inline-flex items-center no-underline"} style={secondaryStyle} data-tip="Access audit: jump to the record of sign-ins, changes, exports and refused requests">Access audit</a>
      </nav>
      <Accounts selfId={account.id} onChanged={bumpAccounts} />
      <Tokens accountsVersion={accountsVersion} />
      <Audit />
    </div>
  );
}

function Accounts({ selfId, onChanged }: { selfId: string; onChanged: () => void }) {
  const { refresh } = useAccount();
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resetFor, setResetFor] = useState<string | null>(null);
  // #95: while a password is being set, no other reset can be opened (one result, for the account it was sent for).
  const [resetPending, setResetPending] = useState(false);
  // #98: the account whose change is in flight; its controls are disabled until the answer (or its absence) is known.
  const [busyId, setBusyId] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    const ac = new AbortController();
    getJson<{ accounts: Account[] }>("/v1/admin/accounts", ac.signal)
      .then((r) => {
        setAccounts(r.accounts);
        setLoadError(null);
      })
      .catch((e: Error) => !ac.signal.aborted && setLoadError(`Cannot load accounts (${e.message}).`));
    return () => ac.abort();
  }, [tick]);

  const update = async (a: Account, patch: Partial<Pick<Account, "role" | "disabled">>) => {
    if (busyId) return;
    setError(null);
    setBusyId(a.id);
    try {
      const r = await trySendJson<{ error?: string }>("PUT", `/v1/admin/accounts/${a.id}`, patch);
      if (r.status === null) setError(`${a.displayName}: ${NO_ANSWER} The list below shows what is saved now.`);
      else if (r.status !== 200) setError(`${a.displayName}: ${authErrorText(r.status, r.data)}`);
    } finally {
      setBusyId(null);
      // The list is read again either way, so it shows what the server holds.
      reload();
      onChanged();
      // #97: a change to the signed-in account updates the account bar and every role-aware control.
      if (a.id === selfId) refresh();
    }
  };

  return (
    <section id="accounts" aria-labelledby="accounts-title" className="flex flex-col gap-3 scroll-mt-4 min-w-0">
      <h2 id="accounts-title" className="text-xl font-semibold">Accounts and roles</h2>
      <p className="text-sm" style={{ color: "var(--text-2)" }}>
        {ROLES.map((r) => (
          <span key={r} className="block"><b>{ROLE_TEXT[r].name}</b>: {ROLE_TEXT[r].can}.</span>
        ))}
      </p>
      <FormError text={error} />
      {loadError && (
        <div className="flex flex-wrap items-center gap-2">
          <FormError text={loadError} />
          <button type="button" className={secondaryCls} style={secondaryStyle} onClick={reload} data-testid="accounts-retry" data-tip="Try again: load the accounts again">Try again</button>
        </div>
      )}
      {!accounts ? (
        !loadError && <p>Loading accounts…</p>
      ) : (
        <ul className="flex flex-col gap-2" data-testid="accounts">
          {accounts.map((a) => (
            <li key={a.id} data-testid="account-row" className="rounded-2xl border p-3 flex flex-wrap items-center gap-3 min-w-0" style={{ ...cardStyle, opacity: a.disabled ? 0.75 : 1 }}>
              <span className="flex flex-col min-w-0 basis-48 grow [overflow-wrap:anywhere]">
                <b>{a.displayName}{a.id === selfId ? " (you)" : ""}</b>
                <span className="num text-sm" style={{ color: "var(--text-2)" }}>{a.username}</span>
              </span>
              <span className="text-sm font-semibold" data-testid="account-status">{busyId === a.id ? "Saving…" : a.disabled ? "⊘ Disabled" : "✓ Active"}</span>
              <label className="flex items-center gap-2 text-sm">
                <span>Role</span>
                <select value={a.role} disabled={busyId !== null} onChange={(e) => void update(a, { role: e.target.value as Role })} className={selectCls} style={inputStyle} data-testid="account-role" aria-label={`Role of ${a.displayName}`} data-tip={`Role: change what ${a.displayName} may do`}>
                  {ROLES.map((r) => <option key={r} value={r}>{ROLE_TEXT[r].name}</option>)}
                </select>
              </label>
              <button type="button" className={secondaryCls} style={secondaryStyle} disabled={busyId !== null} onClick={() => void update(a, { disabled: !a.disabled })} data-testid="account-toggle" data-tip={a.disabled ? `Enable: let ${a.displayName} sign in again` : `Disable: sign ${a.displayName} out everywhere and stop their sign-ins and tokens`}>
                {a.disabled ? "Enable" : "Disable"}
              </button>
              <button type="button" className={secondaryCls} style={secondaryStyle} disabled={resetPending} onClick={() => setResetFor(resetFor === a.id ? null : a.id)} aria-expanded={resetFor === a.id} data-testid="account-reset" data-tip={`Set password: give ${a.displayName} a new temporary password and sign them out everywhere`}>
                Set password
              </button>
              {resetFor === a.id && <ResetPassword account={a} onPending={setResetPending} onDone={() => setResetFor(null)} />}
            </li>
          ))}
        </ul>
      )}
      <CreateAccount onCreated={reload} known={accounts?.map((a) => a.username) ?? null} />
    </section>
  );
}

/**
 * Sets a temporary password for one account (#95). The confirmation shows the value that was SENT and accepted
 * for that account: the field is read-only while the request is in flight, a second submit is ignored, and the
 * value is forgotten when the confirmation closes (the form unmounts).
 */
function ResetPassword({ account, onPending, onDone }: { account: Account; onPending: (pending: boolean) => void; onDone: () => void }) {
  const [password, setPassword] = useState(() => temporaryPassword());
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const [done, setDone] = useState<{ accountId: string; name: string; password: string } | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    const sent = { accountId: account.id, name: account.displayName, password };
    setPending(true);
    onPending(true);
    setError(null);
    try {
      const r = await trySendJson<{ error?: string; message?: string }>("POST", `/v1/admin/accounts/${sent.accountId}/password`, { password: sent.password });
      if (r.status === 204) setDone(sent);
      else if (r.status === null) setError(`${NO_ANSWER} Set this password again to be sure it is the one in use.`);
      else setError(authErrorText(r.status, r.data));
    } finally {
      inFlight.current = false;
      setPending(false);
      onPending(false);
    }
  };
  if (done) {
    return (
      <div className="w-full text-sm flex flex-wrap items-center gap-2 [overflow-wrap:anywhere]" role="status" data-testid="reset-done">
        ✓ New password for {done.name}: <code className="num font-semibold" data-testid="reset-password-value">{done.password}</code>. Give it to them in person; they should change it under Account.
        <button type="button" className={secondaryCls} style={secondaryStyle} onClick={onDone} data-tip="Done: close this message">Done</button>
      </div>
    );
  }
  return (
    <form onSubmit={submit} className="w-full flex flex-wrap items-end gap-2 min-w-0" aria-busy={pending}>
      <div className="min-w-0 grow basis-64">
        <Field id={`reset-${account.id}`} label={`New password for ${account.displayName}`} hint={PASSWORD_HINT}>
          <input id={`reset-${account.id}`} required minLength={15} maxLength={512} autoComplete="off" readOnly={pending} className={`${inputCls} num`} style={inputStyle} value={password} onChange={(e) => setPassword(e.target.value)} aria-describedby={`reset-${account.id}-hint`} data-testid="reset-input" />
        </Field>
      </div>
      <button type="submit" disabled={pending} className={primaryCls} style={primaryStyle} data-testid="reset-submit" data-tip="Set password: save this password; their sign-ins end">{pending ? "Setting…" : "Set password"}</button>
      <FormError text={error} />
    </form>
  );
}

/**
 * Adds an account (#98). A lost answer is checked against the account list before anything else is said: an
 * account with that username that was not there before was created by this request, so adding it again is not
 * suggested (it would be refused as a taken username).
 */
function CreateAccount({ onCreated, known }: { onCreated: () => void; known: string[] | null }) {
  const empty = () => ({ displayName: "", username: "", role: "coach" as Role, password: temporaryPassword() });
  const [f, setF] = useState(empty);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ name: string; username: string; password: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    const sent = { ...f };
    const username = sent.username.trim().toLowerCase();
    const before = known;
    setBusy(true);
    setError(null);
    setCreated(null);
    try {
      const r = await trySendJson<{ error?: string; message?: string }>("POST", "/v1/admin/accounts", sent);
      let ok = r.status === 201;
      if (r.status === null) {
        // Unknown outcome: read the list to find out.
        try {
          const now = (await getJson<{ accounts: Account[] }>("/v1/admin/accounts")).accounts;
          const there = now.some((a) => a.username === username);
          if (there && before && !before.includes(username)) ok = true;
          else if (there) setError(`${NO_ANSWER} An account named ${username} exists; check the list above before adding it again.`);
          else setError(`${NO_ANSWER} The list shows no account ${username}, so it was not added: add it again.`);
        } catch {
          setError(`${NO_ANSWER} Reload the account list and check for ${username} before adding it again.`);
        }
      } else if (!ok) setError(authErrorText(r.status, r.data));
      if (ok) {
        setCreated({ name: sent.displayName, username, password: sent.password });
        setF(empty());
        onCreated();
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className={cardCls + " min-w-0"} style={cardStyle} aria-labelledby="new-account-title" data-testid="new-account">
      <h3 id="new-account-title" className="font-semibold">Add an account</h3>
      <div className="grid gap-3 md:grid-cols-2 [&>*]:min-w-0">
        <Field id="na-name" label="Name">
          <input id="na-name" required maxLength={80} className={inputCls} style={inputStyle} value={f.displayName} onChange={(e) => setF({ ...f, displayName: e.target.value })} />
        </Field>
        <Field id="na-username" label="Username" hint={USERNAME_HINT}>
          <input id="na-username" required maxLength={40} autoCapitalize="none" spellCheck={false} autoComplete="off" className={inputCls} style={inputStyle} value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} aria-describedby="na-username-hint" />
        </Field>
        <Field id="na-role" label="Role">
          <select id="na-role" className={selectCls} style={inputStyle} value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as Role })}>
            {ROLES.map((r) => <option key={r} value={r}>{ROLE_TEXT[r].name}</option>)}
          </select>
        </Field>
        <Field id="na-password" label="Temporary password" hint={`Generated for you; they should change it after signing in. ${PASSWORD_HINT}`}>
          <input id="na-password" required minLength={15} maxLength={512} autoComplete="off" className={`${inputCls} num`} style={inputStyle} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} aria-describedby="na-password-hint" />
        </Field>
      </div>
      <FormError text={error} />
      {created && (
        <p role="status" className="text-sm [overflow-wrap:anywhere]" data-testid="account-created">
          ✓ {created.name} can sign in as <b className="num">{created.username}</b> with <code className="num font-semibold">{created.password}</code>. Give it to them in person.
        </p>
      )}
      <button type="submit" disabled={busy} className={primaryCls + " self-start"} style={primaryStyle} data-testid="new-account-submit" data-tip="Add account: create this account in your organization">
        {busy ? "Adding…" : "Add account"}
      </button>
    </form>
  );
}

function Tokens({ accountsVersion }: { accountsVersion: number }) {
  // The inventory is paged (audit #88): every token can be reached with "Show more", whatever the number.
  const [filter, setFilter] = useState<TokenState | "all">("active");
  const [tokens, setTokens] = useState<Token[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [counts, setCounts] = useState<Record<TokenState, number> | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<{ name: string; value: string } | null>(null);
  const [f, setF] = useState({ name: "Phantom simulator", role: "coach" as Role, expiresInDays: "90" });
  const [confirm, setConfirm] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [tick, setTick] = useState(0);
  // The server clock minus this browser's, from the last page read: states are judged on the server's clock (audit #101).
  const [clockOffset, setClockOffset] = useState(0);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const serverNow = nowTick + clockOffset;

  const pageUrl = (after: string | null) => `/v1/admin/tokens?${new URLSearchParams({ state: filter, ...(after ? { after } : {}) })}`;
  useEffect(() => {
    const ac = new AbortController();
    getJson<TokenPage>(pageUrl(null), ac.signal)
      .then((r) => {
        setTokens(r.tokens);
        setNext(r.next);
        setCounts(r.counts);
        const local = Date.now();
        setClockOffset(Date.parse(r.serverTime) - local);
        setNowTick(local);
      })
      .catch((e: Error) => !ac.signal.aborted && setError(`Cannot load tokens (${e.message}).`));
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- pageUrl depends only on filter
  }, [tick, filter, accountsVersion]);

  // A listed token that expires while the page is open stops reading as active at its expiry (audit #101).
  useEffect(() => {
    if (!tokens) return;
    const wait = nextTokenExpiry(tokens, serverNow);
    if (wait === null) return;
    const id = setTimeout(() => setNowTick(Date.now()), Math.min(wait + 50, 2 ** 31 - 1));
    return () => clearTimeout(id);
  }, [tokens, serverNow]);

  const showMore = async () => {
    if (!next) return;
    setMore(true);
    try {
      const r = await getJson<TokenPage>(pageUrl(next));
      // Keyed by id: a page never repeats a token, even if one was revoked meanwhile.
      setTokens((ts) => [...(ts ?? []), ...r.tokens.filter((t) => !(ts ?? []).some((x) => x.id === t.id))]);
      setNext(r.next);
      setCounts(r.counts);
    } catch (e) {
      setError(`Cannot load more tokens (${(e as Error).message}).`);
    } finally {
      setMore(false);
    }
  };

  // #96: one creation at a time, guarded synchronously (a double-click or a repeated Enter sends one request), and
  // no new one while a token is on screen: its value is shown once and must not be replaced unseen.
  const creating = useRef(false);
  const [busy, setBusy] = useState(false);
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creating.current || secret) return;
    creating.current = true;
    const sent = { name: f.name, role: f.role, expiresInDays: f.expiresInDays === "never" ? null : Number(f.expiresInDays) };
    // The newest active tokens this page knows, to recognise one created by a request whose answer is lost.
    const known = filter === "active" || filter === "all" ? new Set((tokens ?? []).map((t) => t.id)) : null;
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      const r = await trySendJson<{ secret?: string; error?: string }>("POST", "/v1/admin/tokens", sent);
      if (r.status === 201 && r.data?.secret) setSecret({ name: sent.name, value: r.data.secret });
      else if (r.status !== null) setError(authErrorText(r.status, r.data));
      else {
        let made: Token[] | null = null;
        try {
          made = tokensFromLostCreation((await getJson<TokenPage>("/v1/admin/tokens?state=active")).tokens, known, sent.name);
        } catch {
          made = null;
        }
        setError(
          made === null
            ? `${NO_ANSWER} Show the active tokens and look for “${sent.name}” at the top before creating another: if it is there, revoke it, since its value cannot be shown again.`
            : made.length > 0
              ? `Kinetics did not answer, but the token list shows the token was created: “${sent.name}” (…${made[0]!.hint}). Its value cannot be shown again, so revoke it, then create a new one.`
              : `Kinetics did not answer, and the token list shows no new token “${sent.name}”: none was created, so you can create it again.`,
        );
      }
    } finally {
      creating.current = false;
      setBusy(false);
      setTick((t) => t + 1);
    }
  };
  const revoke = async (t: Token) => {
    if (confirm !== t.id) return setConfirm(t.id);
    setConfirm(null);
    const r = await sendJson<{ error?: string }>("DELETE", `/v1/admin/tokens/${t.id}`);
    if (r.status !== 204) return setError(authErrorText(r.status, r.data));
    // Marked where it is, so the pages already shown stay in place.
    setTokens((ts) => ts?.map((x) => (x.id === t.id ? { ...x, state: "revoked", revokedAt: new Date().toISOString() } : x)) ?? null);
    setCounts((c) => (c && t.state !== "revoked" ? { ...c, [t.state]: c[t.state] - 1, revoked: c.revoked + 1 } : c));
  };

  return (
    <section id="tokens" aria-labelledby="tokens-title" className="flex flex-col gap-3 scroll-mt-4 min-w-0">
      <h2 id="tokens-title" className="text-xl font-semibold">API tokens</h2>
      <p className="text-sm" style={{ color: "var(--text-2)" }}>
        For tools that talk to Kinetics without a browser, such as the phantom simulator: put the token in the <code>.env</code> file next to <code>docker-compose.yml</code> as <code>KINETICS_API_TOKEN=…</code>, then run <code>docker compose run --rm simulator</code> (or <code>pnpm simulate</code> without Docker). A token acts as
        your account with at most the role you give it. It is shown once; Kinetics keeps only a fingerprint of it. Devices never use these tokens: each
        device gets its own credential for one session when it is registered.
      </p>
      <FormError text={error} />
      {secret && (
        <div role="status" className={cardCls} style={{ ...cardStyle, borderColor: "var(--accent)" }} data-testid="token-secret">
          <p className="text-sm font-semibold [overflow-wrap:anywhere]">Token “{secret.name}”: copy it now. It will not be shown again.</p>
          <code className="num break-all text-sm" data-testid="token-secret-value">{secret.value}</code>
          <div className="flex gap-2">
            <button type="button" className={secondaryCls} style={secondaryStyle} onClick={() => navigator.clipboard?.writeText(secret.value).then(() => setCopied(true), () => setCopied(false))} data-tip="Copy: copy the token to the clipboard">
              {copied ? "✓ Copied" : "Copy"}
            </button>
            <button type="button" className={secondaryCls} style={secondaryStyle} onClick={() => setSecret(null)} data-tip="Done: hide the token">Done</button>
          </div>
        </div>
      )}
      <label className="flex flex-wrap items-center gap-2 text-sm">
        <span>Show</span>
        <select
          className={inputCls + " w-auto"}
          style={inputStyle}
          value={filter}
          onChange={(e) => {
            setTokens(null);
            setFilter(e.target.value as TokenState | "all");
          }}
          data-testid="token-filter"
          data-tip="Show: which tokens to list"
        >
          {TOKEN_FILTERS.map((x) => (
            <option key={x.id} value={x.id}>
              {x.label}
              {counts ? ` (${x.id === "all" ? counts.active + counts.expired + counts.revoked : counts[x.id]})` : ""}
            </option>
          ))}
        </select>
      </label>
      {!tokens ? (
        <p>Loading tokens…</p>
      ) : tokens.length === 0 ? (
        <p className="text-sm">{filter === "all" ? "No tokens yet." : `No ${filter} tokens.`}</p>
      ) : (
        <ul className="flex flex-col gap-2" data-testid="tokens">
          {tokens.map((t) => {
            const st = tokenStatus(t, serverNow);
            const expired = st.state === "expired";
            return (
              <li key={t.id} data-testid="token-row" data-token={t.id} data-state={st.state} className="rounded-2xl border p-3 flex flex-wrap items-center gap-3 text-sm min-w-0" style={{ ...cardStyle, opacity: st.usable ? 1 : 0.7 }}>
                <span className="flex flex-col grow basis-48 min-w-0 [overflow-wrap:anywhere]">
                  <b>{t.name}</b>
                  <span style={{ color: "var(--text-2)" }}>
                    <span className="num">…{t.hint}</span> · <span data-testid="token-role">{st.roleText}</span> · by {t.account.username}{t.ownerDisabled ? " (account disabled)" : ""} · created {when(t.createdAt)} · expires {t.expiresAt ? when(t.expiresAt) : "never"} · last used {when(t.lastUsedAt)}
                  </span>
                </span>
                <span className="font-semibold" data-testid="token-state">{st.text}</span>
                {t.state !== "revoked" && (
                  <button type="button" className={secondaryCls} style={{ ...secondaryStyle, ...(confirm === t.id ? { borderColor: "var(--down)", color: "var(--down)" } : {}) }} onClick={() => revoke(t)} data-testid="token-revoke" data-tip={`Revoke: stop ${t.name} from working (press twice)`}>
                    {confirm === t.id ? "Press again to revoke" : expired ? "Revoke (expired)" : "Revoke"}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {tokens && next && (
        <button type="button" className={secondaryCls + " self-start"} style={secondaryStyle} onClick={showMore} disabled={more} data-testid="tokens-more" data-tip="Show more: the next, older tokens">
          {more ? "Loading…" : `Show more (${tokens.length} shown)`}
        </button>
      )}
      <form onSubmit={create} className={cardCls + " min-w-0"} style={cardStyle} aria-labelledby="new-token-title" data-testid="new-token">
        <h3 id="new-token-title" className="font-semibold">Create a token</h3>
        <div className="grid gap-3 md:grid-cols-3 [&>*]:min-w-0">
          <Field id="nt-name" label="Name">
            <input id="nt-name" required maxLength={80} className={inputCls} style={inputStyle} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          </Field>
          <Field id="nt-role" label="Role">
            <select id="nt-role" className={selectCls} style={inputStyle} value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as Role })}>
              {ROLES.map((r) => <option key={r} value={r}>{ROLE_TEXT[r].name}</option>)}
            </select>
          </Field>
          <Field id="nt-expiry" label="Expires after">
            <select id="nt-expiry" className={selectCls} style={inputStyle} value={f.expiresInDays} onChange={(e) => setF({ ...f, expiresInDays: e.target.value })}>
              <option value="30">30 days</option>
              <option value="90">90 days</option>
              <option value="365">1 year</option>
              <option value="never">Never</option>
            </select>
          </Field>
        </div>
        {secret && <p className="text-sm" data-testid="token-secret-pending">Copy the token shown above and choose Done before creating another.</p>}
        <button type="submit" disabled={busy || secret !== null} className={primaryCls + " self-start"} style={primaryStyle} data-testid="new-token-submit" data-tip="Create token: make a token and show it once">{busy ? "Creating…" : "Create token"}</button>
      </form>
    </section>
  );
}

/**
 * The access audit, 50 events at a time (#93). Every request is keyed by filter and cursor (`PagedList`): a page that
 * arrives after the filter changed is ignored, "Load older events" is disabled while a page is awaited, rows are
 * appended by id, and a failure keeps the cursor so the same page can be asked for again.
 */
function Audit() {
  const [list, setList] = useState<PagedList<AuditEvent>>(() => pagedStart(""));
  const listRef = useRef(list);
  const set = useCallback((s: PagedList<AuditEvent>) => {
    listRef.current = s;
    setList(s);
  }, []);
  const apply = useCallback((f: (s: PagedList<AuditEvent>) => PagedList<AuditEvent>) => set(f(listRef.current)), [set]);

  const fetchPage = useCallback((key: string, cursor: string, signal?: AbortSignal) => {
    const q = new URLSearchParams({ limit: "50", ...(key ? { action: key } : {}), ...(cursor ? { before: cursor } : {}) });
    getJson<{ events: AuditEvent[]; next: string | null }>(`/v1/admin/audit?${q}`, signal).then(
      (r) => apply((s) => pagedLoaded(s, key, cursor, { rows: r.events, next: r.next })),
      (e: Error) => !signal?.aborted && apply((s) => pagedFailed(s, key, cursor, cursor ? `Cannot load older events (${e.message}).` : `Cannot load the audit (${e.message}).`)),
    );
  }, [apply]);

  // The first page of the filter shown; a change of filter aborts it (and any later answer is ignored anyway).
  const filter = list.key;
  const [firstTry, setFirstTry] = useState(0);
  useEffect(() => {
    const ac = new AbortController();
    fetchPage(filter, "", ac.signal);
    return () => ac.abort();
  }, [filter, firstTry, fetchPage]);

  const more = () => {
    const s = pagedMore(listRef.current);
    if (!s) return; // nothing more, or already loading: a repeated click does nothing
    set(s);
    fetchPage(s.key, s.pending!);
  };
  const retryFirst = () => {
    const s = pagedRetryFirst(listRef.current);
    if (!s) return;
    set(s);
    setFirstTry((n) => n + 1);
  };
  const events = list.rows;

  return (
    <section id="audit" aria-labelledby="audit-title" className="flex flex-col gap-3 scroll-mt-4 min-w-0">
      <h2 id="audit-title" className="text-xl font-semibold">Access audit</h2>
      <p className="text-sm" style={{ color: "var(--text-2)" }}>
        Sign-ins, account and token changes, device authorizations, sessions, exports, views of an athlete&apos;s history and refused requests in
        your organization, newest first. It never holds a password or token.
      </p>
      <label className="flex items-center gap-2 text-sm self-start">
        <span>Show</span>
        <select value={filter} onChange={(e) => set(pagedStart(e.target.value))} className={selectCls} style={inputStyle} data-testid="audit-filter" data-tip="Show: only one kind of audit event">
          {AUDIT_FILTERS.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
        </select>
      </label>
      <FormError text={list.error} />
      {!events ? (
        list.pending !== null ? (
          <p>Loading the audit…</p>
        ) : (
          <button type="button" className={secondaryCls + " self-start"} style={secondaryStyle} onClick={retryFirst} data-testid="audit-retry" data-tip="Try again: load the audit again">Try again</button>
        )
      ) : events.length === 0 ? (
        <p className="text-sm">Nothing recorded yet.</p>
      ) : (
        <ol className="flex flex-col divide-y rounded-2xl border min-w-0" style={{ ...cardStyle }} data-testid="audit" aria-busy={list.pending !== null}>
          {events.map((e) => (
            <li key={e.id} data-testid="audit-row" data-event={e.id} className="p-3 grid gap-1 md:grid-cols-[11rem_9rem_minmax(0,1fr)] md:gap-3 text-sm min-w-0 [overflow-wrap:anywhere]" style={{ borderColor: "var(--border)" }}>
              <span className="num" style={{ color: "var(--text-2)" }}>{when(e.at)}</span>
              <span className="num md:truncate" title={e.actor}>{e.actor}</span>
              <span className="min-w-0">
                <b data-testid="audit-action">{AUDIT_ACTIONS[e.action] ?? e.action}</b>{" "}
                <span className="font-semibold" style={{ color: e.outcome === "ok" ? "var(--text-2)" : "var(--down)" }}>
                  {e.outcome === "ok" ? "✓ ok" : e.outcome === "denied" ? "⊘ refused" : "✗ failed"}
                </span>
                {e.targetId && <span className="num" style={{ color: "var(--text-2)" }}> · {e.targetType}: {e.targetId}</span>}
                {Object.keys(e.detail).length > 0 && <span className="block text-xs" style={{ color: "var(--text-2)" }}>{auditDetail(e.detail)}</span>}
              </span>
            </li>
          ))}
        </ol>
      )}
      {events && list.next && (
        <button type="button" className={secondaryCls + " self-start"} style={secondaryStyle} onClick={more} disabled={list.pending !== null} data-testid="audit-more" data-tip="Older: load the next 50 older events">
          {list.pending !== null ? "Loading…" : list.error ? "Try loading older events again" : "Load older events"}
        </button>
      )}
    </section>
  );
}
