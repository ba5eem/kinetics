"use client";

import { useCallback, useEffect, useState } from "react";
import { getJson, sendJson } from "@/lib/api";
import { AUDIT_ACTIONS, AUDIT_FILTERS, auditDetail, authErrorText, ROLE_TEXT, temporaryPassword, type Role } from "@/lib/account";
import { useAccount } from "./AccountProvider";
import { cardCls, cardStyle, Field, FormError, inputCls, inputStyle, PASSWORD_HINT, primaryCls, primaryStyle, secondaryCls, secondaryStyle } from "./forms";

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
}
type TokenState = "active" | "expired" | "revoked";
interface TokenPage {
  tokens: Token[];
  /** Pass as `after` for the next page; null on the last page. */
  next: string | null;
  counts: Record<TokenState, number>;
}
const TOKEN_FILTERS: { id: TokenState | "all"; label: string }[] = [
  { id: "active", label: "Active" },
  { id: "expired", label: "Expired" },
  { id: "revoked", label: "Revoked" },
  { id: "all", label: "All" },
];
const TOKEN_STATE_TEXT: Record<TokenState, string> = { active: "✓ Active", expired: "⊘ Expired", revoked: "⊘ Revoked" };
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
  if (status !== "ready" || !account) return <p>Loading…</p>;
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
      <Accounts selfId={account.id} />
      <Tokens />
      <Audit />
    </div>
  );
}

function Accounts({ selfId }: { selfId: string }) {
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resetFor, setResetFor] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    const ac = new AbortController();
    getJson<{ accounts: Account[] }>("/v1/admin/accounts", ac.signal)
      .then((r) => setAccounts(r.accounts))
      .catch((e: Error) => !ac.signal.aborted && setError(`Cannot load accounts (${e.message}).`));
    return () => ac.abort();
  }, [tick]);

  const update = async (a: Account, patch: Partial<Pick<Account, "role" | "disabled">>) => {
    setError(null);
    const r = await sendJson<{ error?: string }>("PUT", `/v1/admin/accounts/${a.id}`, patch);
    if (r.status !== 200) setError(`${a.displayName}: ${authErrorText(r.status, r.data)}`);
    reload();
  };

  return (
    <section id="accounts" aria-labelledby="accounts-title" className="flex flex-col gap-3 scroll-mt-4">
      <h2 id="accounts-title" className="text-xl font-semibold">Accounts and roles</h2>
      <p className="text-sm" style={{ color: "var(--text-2)" }}>
        {ROLES.map((r) => (
          <span key={r} className="block"><b>{ROLE_TEXT[r].name}</b>: {ROLE_TEXT[r].can}.</span>
        ))}
      </p>
      <FormError text={error} />
      {!accounts ? (
        <p>Loading accounts…</p>
      ) : (
        <ul className="flex flex-col gap-2" data-testid="accounts">
          {accounts.map((a) => (
            <li key={a.id} data-testid="account-row" className="rounded-2xl border p-3 flex flex-wrap items-center gap-3" style={{ ...cardStyle, opacity: a.disabled ? 0.75 : 1 }}>
              <span className="flex flex-col min-w-[12rem] flex-1">
                <b>{a.displayName}{a.id === selfId ? " (you)" : ""}</b>
                <span className="num text-sm" style={{ color: "var(--text-2)" }}>{a.username}</span>
              </span>
              <span className="text-sm font-semibold" data-testid="account-status">{a.disabled ? "⊘ Disabled" : "✓ Active"}</span>
              <label className="flex items-center gap-2 text-sm">
                <span>Role</span>
                <select value={a.role} onChange={(e) => update(a, { role: e.target.value as Role })} className={selectCls} style={inputStyle} data-testid="account-role" aria-label={`Role of ${a.displayName}`} data-tip={`Role: change what ${a.displayName} may do`}>
                  {ROLES.map((r) => <option key={r} value={r}>{ROLE_TEXT[r].name}</option>)}
                </select>
              </label>
              <button type="button" className={secondaryCls} style={secondaryStyle} onClick={() => update(a, { disabled: !a.disabled })} data-testid="account-toggle" data-tip={a.disabled ? `Enable: let ${a.displayName} sign in again` : `Disable: sign ${a.displayName} out everywhere and stop their sign-ins and tokens`}>
                {a.disabled ? "Enable" : "Disable"}
              </button>
              <button type="button" className={secondaryCls} style={secondaryStyle} onClick={() => setResetFor(resetFor === a.id ? null : a.id)} aria-expanded={resetFor === a.id} data-testid="account-reset" data-tip={`Set password: give ${a.displayName} a new temporary password and sign them out everywhere`}>
                Set password
              </button>
              {resetFor === a.id && <ResetPassword account={a} onDone={() => setResetFor(null)} />}
            </li>
          ))}
        </ul>
      )}
      <CreateAccount onCreated={reload} />
    </section>
  );
}

function ResetPassword({ account, onDone }: { account: Account; onDone: () => void }) {
  const [password, setPassword] = useState(() => temporaryPassword());
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await sendJson<{ error?: string; message?: string }>("POST", `/v1/admin/accounts/${account.id}/password`, { password });
    if (r.status === 204) setDone(true);
    else setError(authErrorText(r.status, r.data));
  };
  if (done) {
    return (
      <div className="w-full text-sm flex flex-wrap items-center gap-2" role="status">
        ✓ New password for {account.displayName}: <code className="num font-semibold" data-testid="reset-password-value">{password}</code>. Give it to them in person; they should change it under Account.
        <button type="button" className={secondaryCls} style={secondaryStyle} onClick={onDone} data-tip="Done: close this message">Done</button>
      </div>
    );
  }
  return (
    <form onSubmit={submit} className="w-full flex flex-wrap items-end gap-2">
      <Field id={`reset-${account.id}`} label={`New password for ${account.displayName}`} hint={PASSWORD_HINT}>
        <input id={`reset-${account.id}`} required minLength={15} maxLength={512} autoComplete="off" className={`${inputCls} num`} style={inputStyle} value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      <button type="submit" className={primaryCls} style={primaryStyle} data-tip="Set password: save this password; their sign-ins end">Set password</button>
      <FormError text={error} />
    </form>
  );
}

function CreateAccount({ onCreated }: { onCreated: () => void }) {
  const empty = () => ({ displayName: "", username: "", role: "coach" as Role, password: temporaryPassword() });
  const [f, setF] = useState(empty);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ name: string; username: string; password: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = await sendJson<{ error?: string; message?: string }>("POST", "/v1/admin/accounts", f);
    setBusy(false);
    if (r.status === 201) {
      setCreated({ name: f.displayName, username: f.username.trim().toLowerCase(), password: f.password });
      setF(empty());
      onCreated();
    } else setError(authErrorText(r.status, r.data));
  };
  return (
    <form onSubmit={submit} className={cardCls} style={cardStyle} aria-labelledby="new-account-title" data-testid="new-account">
      <h3 id="new-account-title" className="font-semibold">Add an account</h3>
      <div className="grid gap-3 md:grid-cols-2">
        <Field id="na-name" label="Name">
          <input id="na-name" required maxLength={80} className={inputCls} style={inputStyle} value={f.displayName} onChange={(e) => setF({ ...f, displayName: e.target.value })} />
        </Field>
        <Field id="na-username" label="Username" hint="3–40: letters, digits, dot, dash or underscore. No email address is needed.">
          <input id="na-username" required maxLength={40} autoCapitalize="none" spellCheck={false} autoComplete="off" className={inputCls} style={inputStyle} value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} />
        </Field>
        <Field id="na-role" label="Role">
          <select id="na-role" className={selectCls} style={inputStyle} value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as Role })}>
            {ROLES.map((r) => <option key={r} value={r}>{ROLE_TEXT[r].name}</option>)}
          </select>
        </Field>
        <Field id="na-password" label="Temporary password" hint="Generated for you; change it if you like. They should change it after signing in.">
          <input id="na-password" required minLength={15} maxLength={512} autoComplete="off" className={`${inputCls} num`} style={inputStyle} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />
        </Field>
      </div>
      <FormError text={error} />
      {created && (
        <p role="status" className="text-sm" data-testid="account-created">
          ✓ {created.name} can sign in as <b className="num">{created.username}</b> with <code className="num font-semibold">{created.password}</code>. Give it to them in person.
        </p>
      )}
      <button type="submit" disabled={busy} className={primaryCls + " self-start"} style={primaryStyle} data-testid="new-account-submit" data-tip="Add account: create this account in your organization">
        {busy ? "Adding…" : "Add account"}
      </button>
    </form>
  );
}

function Tokens() {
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

  const pageUrl = (after: string | null) => `/v1/admin/tokens?${new URLSearchParams({ state: filter, ...(after ? { after } : {}) })}`;
  useEffect(() => {
    const ac = new AbortController();
    getJson<TokenPage>(pageUrl(null), ac.signal)
      .then((r) => {
        setTokens(r.tokens);
        setNext(r.next);
        setCounts(r.counts);
      })
      .catch((e: Error) => !ac.signal.aborted && setError(`Cannot load tokens (${e.message}).`));
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- pageUrl depends only on filter
  }, [tick, filter]);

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

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setCopied(false);
    const r = await sendJson<{ secret?: string; error?: string }>("POST", "/v1/admin/tokens", {
      name: f.name, role: f.role, expiresInDays: f.expiresInDays === "never" ? null : Number(f.expiresInDays),
    });
    if (r.status === 201 && r.data?.secret) setSecret({ name: f.name, value: r.data.secret });
    else setError(authErrorText(r.status, r.data));
    setTick((t) => t + 1);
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
    <section id="tokens" aria-labelledby="tokens-title" className="flex flex-col gap-3 scroll-mt-4">
      <h2 id="tokens-title" className="text-xl font-semibold">API tokens</h2>
      <p className="text-sm" style={{ color: "var(--text-2)" }}>
        For tools that talk to Kinetics without a browser, such as the phantom simulator: put the token in the <code>.env</code> file next to <code>docker-compose.yml</code> as <code>KINETICS_API_TOKEN=…</code>, then run <code>docker compose run --rm simulator</code> (or <code>pnpm simulate</code> without Docker). A token acts as
        your account with at most the role you give it. It is shown once; Kinetics keeps only a fingerprint of it. Devices never use these tokens: each
        device gets its own credential for one session when it is registered.
      </p>
      <FormError text={error} />
      {secret && (
        <div role="status" className={cardCls} style={{ ...cardStyle, borderColor: "var(--accent)" }} data-testid="token-secret">
          <p className="text-sm font-semibold">Token “{secret.name}”: copy it now. It will not be shown again.</p>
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
            const state = TOKEN_STATE_TEXT[t.state];
            const expired = t.state === "expired";
            return (
              <li key={t.id} data-testid="token-row" data-token={t.id} data-state={t.state} className="rounded-2xl border p-3 flex flex-wrap items-center gap-3 text-sm" style={{ ...cardStyle, opacity: t.state !== "active" ? 0.7 : 1 }}>
                <span className="flex flex-col flex-1 min-w-[12rem]">
                  <b>{t.name}</b>
                  <span style={{ color: "var(--text-2)" }}>
                    <span className="num">…{t.hint}</span> · {ROLE_TEXT[t.role].name} · by {t.account.username} · created {when(t.createdAt)} · expires {t.expiresAt ? when(t.expiresAt) : "never"} · last used {when(t.lastUsedAt)}
                  </span>
                </span>
                <span className="font-semibold">{state}</span>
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
      <form onSubmit={create} className={cardCls} style={cardStyle} aria-labelledby="new-token-title" data-testid="new-token">
        <h3 id="new-token-title" className="font-semibold">Create a token</h3>
        <div className="grid gap-3 md:grid-cols-3">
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
        <button type="submit" className={primaryCls + " self-start"} style={primaryStyle} data-testid="new-token-submit" data-tip="Create token: make a token and show it once">Create token</button>
      </form>
    </section>
  );
}

function Audit() {
  const [filter, setFilter] = useState("");
  const [events, setEvents] = useState<AuditEvent[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fetchPage = useCallback((before: string | null, signal?: AbortSignal) => {
    const q = new URLSearchParams({ limit: "50", ...(filter ? { action: filter } : {}), ...(before ? { before } : {}) });
    return getJson<{ events: AuditEvent[]; next: string | null }>(`/v1/admin/audit?${q}`, signal);
  }, [filter]);
  const load = useCallback(async (before: string | null) => {
    const r = await fetchPage(before);
    setEvents((cur) => (before && cur ? [...cur, ...r.events] : r.events));
    setNext(r.next);
  }, [fetchPage]);

  useEffect(() => {
    const ac = new AbortController();
    fetchPage(null, ac.signal).then(
      (r) => { setEvents(r.events); setNext(r.next); },
      (e: Error) => !ac.signal.aborted && setError(`Cannot load the audit (${e.message}).`),
    );
    return () => ac.abort();
  }, [fetchPage]);

  return (
    <section id="audit" aria-labelledby="audit-title" className="flex flex-col gap-3 scroll-mt-4">
      <h2 id="audit-title" className="text-xl font-semibold">Access audit</h2>
      <p className="text-sm" style={{ color: "var(--text-2)" }}>
        Sign-ins, account and token changes, device authorizations, sessions, exports, views of an athlete&apos;s history and refused requests in
        your organization, newest first. It never holds a password or token.
      </p>
      <label className="flex items-center gap-2 text-sm self-start">
        <span>Show</span>
        <select value={filter} onChange={(e) => { setEvents(null); setFilter(e.target.value); }} className={selectCls} style={inputStyle} data-testid="audit-filter" data-tip="Show: only one kind of audit event">
          {AUDIT_FILTERS.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
        </select>
      </label>
      <FormError text={error} />
      {!events ? (
        <p>Loading the audit…</p>
      ) : events.length === 0 ? (
        <p className="text-sm">Nothing recorded yet.</p>
      ) : (
        <ol className="flex flex-col divide-y rounded-2xl border" style={{ ...cardStyle }} data-testid="audit">
          {events.map((e) => (
            <li key={e.id} data-testid="audit-row" className="p-3 grid gap-1 md:grid-cols-[11rem_9rem_1fr] md:gap-3 text-sm" style={{ borderColor: "var(--border)" }}>
              <span className="num" style={{ color: "var(--text-2)" }}>{when(e.at)}</span>
              <span className="num truncate" title={e.actor}>{e.actor}</span>
              <span>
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
      {next && (
        <button type="button" className={secondaryCls + " self-start"} style={secondaryStyle} onClick={() => load(next).catch((e: Error) => setError(e.message))} data-testid="audit-more" data-tip="Older: load the next 50 older events">
          Load older events
        </button>
      )}
    </section>
  );
}
