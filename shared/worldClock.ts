/**
 * World clocks (WORLD_CLOCKS): family elsewhere, shown on the clock's full-screen card. Pure: parsed on the
 * server, compared and labelled on the display, both tested without a browser.
 */

export interface WorldClock {
  /** What the card calls it: "Mumbai". */
  label: string;
  /** IANA time zone: "Asia/Kolkata". */
  timeZone: string;
}

export const MAX_WORLD_CLOCKS = 6;

/**
 * "Mumbai=Asia/Kolkata, London=Europe/London". A bare zone ("Europe/London") is labelled by its city ("London").
 * Throws on a zone the runtime does not know, or on too many clocks.
 */
export function parseWorldClocks(value: string, isZone: (tz: string) => boolean): WorldClock[] {
  const clocks = value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const eq = entry.indexOf('=');
      const timeZone = (eq === -1 ? entry : entry.slice(eq + 1)).trim();
      if (!isZone(timeZone)) throw new Error(`"${timeZone}" is not a time zone (e.g. Asia/Kolkata)`);
      const label = eq === -1 ? cityOf(timeZone) : entry.slice(0, eq).trim() || cityOf(timeZone);
      return { label: label.slice(0, 24), timeZone };
    });
  if (clocks.length > MAX_WORLD_CLOCKS) throw new Error(`at most ${MAX_WORLD_CLOCKS} clocks`);
  return clocks;
}

/** "America/New_York" → "New York". */
function cityOf(timeZone: string): string {
  return (timeZone.split('/').pop() ?? timeZone).replace(/_/g, ' ');
}

/** The wall clock in `timeZone` read as if it were UTC, in ms: differences between zones fall out of it. */
function wallMs(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
  }).formatToParts(date);
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'));
}

/**
 * How a clock elsewhere differs from home at `now`: "Tomorrow" or "Yesterday" when the date differs, and the
 * time difference ("+10h 30m", "−5h", "Same time").
 */
export function compareZones(now: Date, home: string, other: string): { day: 'Tomorrow' | 'Yesterday' | null; offset: string } {
  const a = wallMs(now, home);
  const b = wallMs(now, other);
  const minutes = Math.round((b - a) / 60_000);
  const dayDiff = Math.floor(b / 86_400_000) - Math.floor(a / 86_400_000);
  const day = dayDiff > 0 ? 'Tomorrow' : dayDiff < 0 ? 'Yesterday' : null;
  if (minutes === 0) return { day, offset: 'Same time' };
  const abs = Math.abs(minutes);
  const hm = `${Math.floor(abs / 60)}h${abs % 60 ? ` ${abs % 60}m` : ''}`;
  return { day, offset: `${minutes > 0 ? '+' : '−'}${hm}` };
}
