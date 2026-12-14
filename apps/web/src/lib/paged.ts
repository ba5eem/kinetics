/** Lists loaded a page at a time with a cursor (the access audit, audit #93; choosing a play, audit #81). Pure. */

/**
 * Appends a page to a list already shown, keyed by id (audit #93): a row is never repeated, whatever order pages
 * arrive in or however often the same page is loaded, and the rows already shown keep their order.
 */
export function appendPage<T extends { id: string }>(shown: readonly T[], page: readonly T[]): T[] {
  const seen = new Set(shown.map((x) => x.id));
  const out = [...shown];
  for (const x of page) {
    if (seen.has(x.id)) continue;
    seen.add(x.id);
    out.push(x);
  }
  return out;
}

/**
 * A list loaded page by page with a cursor, for one filter at a time (the access audit; audit #93). Every request is
 * keyed by the filter and the cursor it asked for: an answer for another filter or another cursor than the one
 * awaited is ignored, only one page is awaited at a time, and rows are appended by id.
 */
export interface PagedList<T> {
  /** The filter shown. */
  key: string;
  /** null until the first page has arrived. */
  rows: T[] | null;
  /** Cursor of the next, older page; null on the last page. */
  next: string | null;
  /** The cursor being loaded ("" for the first page), or null when nothing is awaited. */
  pending: string | null;
  error: string | null;
}

/** A new filter: nothing shown, the first page awaited; the old cursor and error are gone. */
export const pagedStart = <T>(key: string): PagedList<T> => ({ key, rows: null, next: null, pending: "", error: null });

/** Asks for the next page; null when there is none or a page is already awaited (a repeated click does nothing). */
export function pagedMore<T>(s: PagedList<T>): PagedList<T> | null {
  if (s.pending !== null || s.next === null || s.rows === null) return null;
  return { ...s, pending: s.next, error: null };
}

/** Retries the first page after it failed. */
export function pagedRetryFirst<T>(s: PagedList<T>): PagedList<T> | null {
  if (s.pending !== null || s.rows !== null) return null;
  return { ...s, pending: "", error: null };
}

/** An answer arrived for `key` and `cursor`; ignored unless it is the one awaited. */
export function pagedLoaded<T extends { id: string }>(s: PagedList<T>, key: string, cursor: string, page: { rows: readonly T[]; next: string | null }): PagedList<T> {
  if (key !== s.key || cursor !== s.pending) return s;
  return { ...s, rows: cursor === "" ? appendPage([], page.rows) : appendPage(s.rows ?? [], page.rows), next: page.next, pending: null, error: null };
}

/** A request for `key` and `cursor` failed; ignored unless it is the one awaited. The cursor is kept for a retry. */
export function pagedFailed<T>(s: PagedList<T>, key: string, cursor: string, error: string): PagedList<T> {
  if (key !== s.key || cursor !== s.pending) return s;
  return { ...s, pending: null, error };
}
