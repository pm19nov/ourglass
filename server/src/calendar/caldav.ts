/**
 * Minimal CalDAV client for iCloud (works with any standard CalDAV server).
 * Discovery: principal → calendar home → calendars; then a time-range REPORT per calendar.
 * Signs in with an app-specific password, which can only reach calendars and contacts.
 */
import { XMLParser } from 'fast-xml-parser';

/** "jane.doe@icloud.com" → "ja…@icloud.com": errors end up in logs and /api/health, so never the full address. */
export function maskAccount(user: string): string {
  const at = user.indexOf('@');
  const name = at >= 0 ? user.slice(0, at) : user;
  return `${name.slice(0, 2)}…${at >= 0 ? user.slice(at) : ''}`;
}

export class CalDavAuthError extends Error {
  constructor(user: string) {
    super(`Apple rejected the app-specific password for ${maskAccount(user)}. Create a new one at account.apple.com and update .env`);
    this.name = 'CalDavAuthError';
  }
}

export interface CalendarInfo {
  url: string;
  name: string;
  color: string | null;
}

export interface CalendarClient {
  readonly username: string;
  listCalendars(): Promise<CalendarInfo[]>;
  fetchCalendarData(calendarUrl: string, start: Date, end: Date): Promise<string[]>;
}

const parser = new XMLParser({
  removeNSPrefix: true,
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: false,
  isArray: (name) => ['response', 'propstat', 'comp', 'href'].includes(name),
});

type Props = Record<string, unknown>;
interface DavResponse {
  href: string;
  props: Props;
}

const PROPFIND_PRINCIPAL = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>`;

const PROPFIND_HOME = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-home-set/></d:prop></d:propfind>`;

const PROPFIND_CALENDARS = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:ic="http://apple.com/ns/ical/">
  <d:prop><d:displayname/><d:resourcetype/><c:supported-calendar-component-set/><ic:calendar-color/></d:prop>
</d:propfind>`;

/** CalDAV time-range format: 20261124T050000Z */
export const davTime = (d: Date) =>
  d
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');

const calendarQuery = (start: Date, end: Date) => `<?xml version="1.0" encoding="utf-8"?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop><c:calendar-data/></d:prop>
  <c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT">
    <c:time-range start="${davTime(start)}" end="${davTime(end)}"/>
  </c:comp-filter></c:comp-filter></c:filter>
</c:calendar-query>`;

function textOf(v: unknown): string | null {
  if (typeof v === 'string') return v.trim();
  if (v && typeof v === 'object' && '#text' in v) return String((v as { '#text': unknown })['#text']).trim();
  return null;
}

function firstHref(v: unknown): string | null {
  if (!v || typeof v !== 'object') return null;
  const hrefs = (v as { href?: unknown[] }).href;
  return hrefs && hrefs.length ? textOf(hrefs[0]) : null;
}

/** Redirects are only followed within the same site (e.g. caldav.icloud.com → p42-caldav.icloud.com). */
function sameSite(a: URL, b: URL): boolean {
  const site = (h: string) => h.split('.').slice(-2).join('.');
  return b.protocol === 'https:' && site(a.hostname) === site(b.hostname);
}

export class CalDavClient implements CalendarClient {
  private readonly auth: string;
  private readonly fetchImpl: typeof fetch;

  constructor(
    readonly username: string,
    password: string,
    private readonly serverUrl = 'https://caldav.icloud.com/',
    fetchImpl?: typeof fetch,
  ) {
    this.auth = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
    this.fetchImpl = fetchImpl ?? fetch;
  }

  async listCalendars(): Promise<CalendarInfo[]> {
    const [me] = await this.multistatus('PROPFIND', this.serverUrl, '0', PROPFIND_PRINCIPAL);
    const principal = firstHref(me?.props['current-user-principal']);
    if (!principal) throw new Error('CalDAV: server did not return a user principal');

    const principalUrl = new URL(principal, me!.url).href;
    const [home] = await this.multistatus('PROPFIND', principalUrl, '0', PROPFIND_HOME);
    const homeHref = firstHref(home?.props['calendar-home-set']);
    if (!homeHref) throw new Error('CalDAV: server did not return a calendar home');

    const homeUrl = new URL(homeHref, home!.url).href;
    const entries = await this.multistatus('PROPFIND', homeUrl, '1', PROPFIND_CALENDARS);
    const calendars: CalendarInfo[] = [];
    for (const e of entries) {
      const type = e.props['resourcetype'];
      if (!type || typeof type !== 'object' || !('calendar' in type)) continue;
      const comps = (e.props['supported-calendar-component-set'] as { comp?: { '@_name'?: string }[] } | undefined)?.comp;
      if (comps && !comps.some((c) => c['@_name']?.toUpperCase() === 'VEVENT')) continue; // reminders-only lists
      calendars.push({
        url: new URL(e.href, e.url).href,
        name: textOf(e.props['displayname']) || 'Untitled calendar',
        color: textOf(e.props['calendar-color']),
      });
    }
    return calendars;
  }

  async fetchCalendarData(calendarUrl: string, start: Date, end: Date): Promise<string[]> {
    const entries = await this.multistatus('REPORT', calendarUrl, '1', calendarQuery(start, end));
    return entries.map((e) => textOf(e.props['calendar-data'])).filter((d): d is string => !!d);
  }

  /**
   * Creates an event (the phone app). `If-None-Match: *` means it can only ever create, never overwrite one.
   * Returns the event's address, for Undo.
   */
  async putEvent(calendarUrl: string, uid: string, ics: string): Promise<string> {
    if (!/^[A-Za-z0-9-]{8,80}$/.test(uid)) throw new Error('CalDAV: invalid event id');
    const url = new URL(`${uid}.ics`, calendarUrl.endsWith('/') ? calendarUrl : `${calendarUrl}/`);
    const res = await this.fetchImpl(url, {
      method: 'PUT',
      redirect: 'error',
      headers: { authorization: this.auth, 'content-type': 'text/calendar; charset=utf-8', 'if-none-match': '*' },
      body: ics,
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 401 || res.status === 403) throw new CalDavAuthError(this.username);
    if (res.status !== 201 && res.status !== 204) throw new Error(`CalDAV: saving the event responded ${res.status}`);
    return url.href;
  }

  /** Deletes an event this app created (Undo). Gone already counts as done. */
  async deleteEvent(eventUrl: string): Promise<void> {
    const res = await this.fetchImpl(eventUrl, {
      method: 'DELETE',
      redirect: 'error',
      headers: { authorization: this.auth },
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 401 || res.status === 403) throw new CalDavAuthError(this.username);
    if (res.status !== 200 && res.status !== 204 && res.status !== 404)
      throw new Error(`CalDAV: deleting the event responded ${res.status}`);
  }

  private async multistatus(method: string, url: string, depth: string, body: string): Promise<(DavResponse & { url: string })[]> {
    const { text, url: finalUrl } = await this.request(method, url, depth, body);
    const doc = parser.parse(text) as { multistatus?: { response?: unknown[] } };
    const responses = doc.multistatus?.response;
    if (!responses) throw new Error(`CalDAV: unexpected ${method} response`);
    return responses.map((r) => {
      const res = r as { href?: unknown[]; propstat?: { status?: unknown; prop?: Props }[] };
      const props: Props = {};
      for (const ps of res.propstat ?? []) {
        if (!/\s2\d\d\s/.test(` ${textOf(ps.status) ?? ''} `)) continue;
        Object.assign(props, ps.prop ?? {});
      }
      return { href: textOf(res.href?.[0]) ?? '', props, url: finalUrl };
    });
  }

  private async request(method: string, url: string, depth: string, body: string): Promise<{ text: string; url: string }> {
    let current = new URL(url);
    for (let hop = 0; hop < 4; hop++) {
      const res = await this.fetchImpl(current, {
        method,
        redirect: 'manual',
        headers: { authorization: this.auth, depth, 'content-type': 'application/xml; charset=utf-8' },
        body,
        signal: AbortSignal.timeout(20_000),
      });
      if (res.status >= 300 && res.status < 400) {
        const next = new URL(res.headers.get('location') ?? '', current);
        if (!sameSite(current, next)) throw new Error(`CalDAV: refusing redirect to ${next.host}`);
        current = next;
        continue;
      }
      if (res.status === 401 || res.status === 403) throw new CalDavAuthError(this.username);
      if (res.status !== 207) throw new Error(`CalDAV: ${method} responded ${res.status}`);
      return { text: await res.text(), url: current.href };
    }
    throw new Error('CalDAV: too many redirects');
  }
}
