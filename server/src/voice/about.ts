/**
 * What Jarvis knows about Ourglass itself: where it is, how the Pi is doing, what's on the screen and how to use it.
 * Sent with every request: it is short, and asking for it
 * first cost a second request and was often forgotten. Never: passwords, keys, addresses, coordinates, or anyone's phone by name.
 */
import type { SystemStats, ViewSchedule } from '../../../shared/types.js';
import type { WorldClock } from '../../../shared/worldClock.js';

export interface About {
  /** LOCATION_NAME; empty when not set. */
  place: string;
  worldClocks: WorldClock[];
  system: SystemStats | null;
  disk: { freeGb: number; totalGb: number } | null;
  version: string;
  /** What the display shows now. */
  view: string | null;
  views: ViewSchedule;
  /** When the TV is switched on and off, minutes of the day; null = Ourglass doesn't. */
  tv: { onAt: number | null; offAt: number | null } | null;
  photos: number;
  /** Data that is missing or old, by name: "weather", "photos". */
  behind: string[];
  /** The games on the shelf; null = Games mode is off. */
  games: string[] | null;
  /** Paired phones; null = the phone app is off. */
  phones: number | null;
  voice: { usedToday: number; dailyLimit: number; speaks: boolean; quiet: { from: number; to: number } | null };
}

const SCREENS: Record<string, string> = { today: 'Home', family: 'Family', week: 'Week', month: 'Month', ambient: 'Photo' };

/** Always known: it holds nothing of the family's, and without it he makes up menus. */
export const MANUAL = `How to use Ourglass (for any "how do I", give these steps):
- TV remote: any arrow highlights things; OK opens what is highlighted full screen; Back steps out; left or right past the edge goes to the next screen (Home, Family, Week, Month, Photo).
- Settings: highlight the stats pill at the top left, press OK, then OK on "Change settings", and scan the code with a phone.
- Pair a phone (for the phone app): highlight the stats pill, press OK, then OK on "Pair a phone", and scan the code with that phone.
- Microphone on or off: highlight the stats pill, press OK, then up or down.
- Phone app: a remote, the lists, adding events, sending photos to the TV, and settings.
- Games mode: the Xbox or PlayStation button on a controller opens the games.
- Jarvis (you): adds to lists and the calendar after a yes, ticks items off, takes back the last thing, answers questions, switches screens.`;

const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const gb = (mb: number) => (mb / 1024).toFixed(1);

function since(seconds: number): string {
  const [d, h] = [Math.floor(seconds / 86_400), Math.floor((seconds % 86_400) / 3600)];
  return d ? `${d} days ${h} hours` : h ? `${h} hours ${Math.floor((seconds % 3600) / 60)} minutes` : `${Math.floor(seconds / 60)} minutes`;
}

export function describeOurglass(a: About, now: Date): string {
  const s = a.system;
  const clocks = a.worldClocks.map(({ label, timeZone }) => {
    const time = new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit' }).format(now);
    return `${label} ${time}`;
  });
  const turns = a.views.rotation.map((r) => `${SCREENS[r.view] ?? r.view} ${r.minutes} min`).join(', ');
  const lines = [
    'You run on Ourglass, a family wall display on a Raspberry Pi connected to the TV.',
    `Location: ${a.place || 'not set (LOCATION_NAME in the settings)'}.`,
    clocks.length ? `Time elsewhere: ${clocks.join('; ')}.` : '',
    s
      ? [
          `The Pi: CPU ${s.cpuPercent === null ? 'unknown' : `${Math.round(s.cpuPercent)}% busy`}`,
          s.memoryUsedMb !== null && s.memoryTotalMb !== null
            ? `RAM ${gb(s.memoryUsedMb)} GB used (${Math.round(s.memoryPercent ?? 0)}%), ${gb(s.memoryTotalMb - s.memoryUsedMb)} GB free, ${gb(s.memoryTotalMb)} GB in all`
            : 'RAM unknown',
          s.temperatureC !== null ? `${Math.round(s.temperatureC)}°C (${Math.round(s.temperatureC * 1.8 + 32)}°F)` : '',
          a.disk ? `disk ${a.disk.freeGb} GB free, ${a.disk.totalGb} GB in all` : '',
          `running for ${since(s.uptimeSeconds)}`,
          s.power ? (s.power.underVoltage || s.power.throttled ? 'its power supply is too weak right now' : 'power fine') : '',
        ]
          .filter(Boolean)
          .join('; ') + '.'
      : 'The Pi: no readings.',
    `Ourglass version: ${a.version}.`,
    `Screen now: ${a.view ? (SCREENS[a.view] ?? a.view) : 'unknown'}. Screens in turn: ${turns}.${a.views.week ? ` Week from ${hhmm(a.views.week.from)} to ${hhmm(a.views.week.to)}.` : ''}`,
    a.tv
      ? `TV: on at ${a.tv.onAt === null ? 'no set time' : hhmm(a.tv.onAt)}, off at ${a.tv.offAt === null ? 'no set time' : hhmm(a.tv.offAt)}.`
      : '',
    `Photos in the family album shown on the TV: ${a.photos}.`,
    a.behind.length ? `Not up to date right now: ${a.behind.join(', ')}.` : 'All data is up to date.',
    a.games
      ? `Games mode: on, ${a.games.length} games${a.games.length ? `: ${a.games.slice(0, 15).join(', ')}` : ''}.`
      : 'Games mode: off.',
    a.phones === null ? 'Phone app: off.' : `Phone app: on, ${a.phones} paired.`,
    `Your requests today: ${a.voice.usedToday} of ${a.voice.dailyLimit}. You ${a.voice.speaks ? `speak out loud${a.voice.quiet ? `, except from ${hhmm(a.voice.quiet.from)} to ${hhmm(a.voice.quiet.to)}` : ''}` : 'answer on screen only'}.`,
  ];
  return lines.filter(Boolean).join('\n');
}
