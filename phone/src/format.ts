/** Dates and times in the household's zone and clock style (Me.timezone, Me.clock). */
import type { Me, PhoneEvent } from '../../shared/phone.js';

export function time(iso: string, me: Pick<Me, 'timezone' | 'clock'>): string {
  return new Intl.DateTimeFormat(me.clock === '24h' ? 'en-GB' : 'en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: me.clock !== '24h',
    timeZone: me.timezone,
  })
    .format(new Date(iso))
    .replace(':00', me.clock === '24h' ? ':00' : '')
    .replace(' ', ' ');
}

export function eventWhen(e: PhoneEvent, me: Pick<Me, 'timezone' | 'clock'>): string {
  if (e.allDay) return 'All day';
  return time(e.start, me);
}

/** Today's date as YYYY-MM-DD in the household zone. */
export function todayKey(timezone: string, offsetDays = 0): string {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  return p;
}

/** "Thu 17 Dec" for a YYYY-MM-DD key. */
export function dayLabel(key: string, timezone: string): string {
  if (key === todayKey(timezone)) return 'Today';
  if (key === todayKey(timezone, 1)) return 'Tomorrow';
  const [y, m, d] = key.split('-').map(Number) as [number, number, number];
  return new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(
    new Date(Date.UTC(y, m - 1, d)),
  );
}

/** Weather code (WMO) → a friendly emoji. */
export function weatherEmoji(code: number, isDay: boolean): string {
  if (code === 0) return isDay ? '☀️' : '🌙';
  if (code <= 2) return isDay ? '🌤️' : '☁️';
  if (code === 3) return '☁️';
  if (code <= 48) return '🌫️';
  if (code <= 67 || (code >= 80 && code <= 82)) return '🌧️';
  if (code <= 77 || code === 85 || code === 86) return '❄️';
  return '⛈️';
}
