import path from 'node:path';
import { z } from 'zod';
import { DEFAULT_NIGHT } from '../../shared/brief.js';
import { parseClockTime, type TvSchedule } from '../../shared/tvSchedule.js';
import { DEFAULT_ROTATION, parseHoursRange, parseRotation } from '../../shared/views.js';
import { parseWorldClocks, type WorldClock } from '../../shared/worldClock.js';
import type { ClockFormat, SystemStatsMode, TemperatureUnit, ViewSchedule, WeekStart } from '../../shared/types.js';
import { type Feed, parseFeeds } from './calendar/feeds.js';

const optionalText = z
  .string()
  .trim()
  .transform((v) => v || undefined)
  .optional();

/** Apple's app-specific passwords look like abcd-efgh-ijkl-mnop. Catch a regular password pasted by mistake. */
const appPassword = optionalText.pipe(
  z
    .string()
    .regex(
      /^[a-z]{4}-[a-z]{4}-[a-z]{4}-[a-z]{4}$/,
      'Must be an app-specific password (xxxx-xxxx-xxxx-xxxx), never your Apple account password',
    )
    .optional(),
);

/** A case-insensitive choice with aliases, e.g. "C" or "celsius" → 'C'. */
function choice<T extends string | number>(name: string, options: Record<string, T>, fallback: T) {
  return z
    .string()
    .optional()
    .transform((v, ctx) => {
      const key = (v ?? '').trim().toLowerCase();
      if (!key) return fallback;
      const value = options[key];
      if (value === undefined) {
        ctx.addIssue({ code: 'custom', message: `${name} must be one of: ${Object.keys(options).join(', ')}` });
        return z.NEVER;
      }
      return value;
    });
}

/** "06:30" → minutes after midnight; empty → null (no automatic switch at that end). */
function clock(v: string, ctx: z.RefinementCtx): number | null {
  try {
    return parseClockTime(v);
  } catch (err) {
    ctx.addIssue({ code: 'custom', message: (err as Error).message });
    return z.NEVER;
  }
}

/** Comma-separated names: "Work, Holidays" → ["Work", "Holidays"]. */
const list = z
  .string()
  .default('')
  .transform((v) =>
    v
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );

const modelId = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{1,80}$/, 'Must be a Groq model id, e.g. openai/gpt-oss-120b');

const schema = z
  .object({
    PORT: z.coerce.number().int().min(1).max(65535).default(8787),
    HOST: z.string().default('127.0.0.1'),
    DATA_DIR: z.string().default('./data'),
    STATIC_DIR: z.string().default('./dist/web'),
    LATITUDE: z.coerce.number().min(-90).max(90),
    LONGITUDE: z.coerce.number().min(-180).max(180),
    LOCATION_NAME: z.string().trim().max(40).default(''),
    TIMEZONE: z.string().refine(isValidTimeZone, 'Not a valid IANA time zone').default('America/New_York'),
    NAME_YOU: z.string().default('You'),
    NAME_PARTNER: z.string().default('Partner'),
    NAME_KIDS: z.string().default('Kids'),
    NAME_FAMILY: z.string().default('Family'),
    PHOTOS_ALBUM_URL: z
      .string()
      .trim()
      .transform((v) => v || undefined)
      .pipe(
        z
          .string()
          .startsWith('https://www.icloud.com/sharedalbum/', 'Must be an https://www.icloud.com/sharedalbum/ link')
          .refine((v) => /#[0-9A-Za-z_-]{10,}/.test(v), 'Missing the album token after "#". In .env, wrap the link in double quotes')
          .optional(),
      )
      .optional(),
    ICLOUD_YOU_USER: optionalText,
    ICLOUD_YOU_APP_PASSWORD: appPassword,
    ICLOUD_PARTNER_USER: optionalText,
    ICLOUD_PARTNER_APP_PASSWORD: appPassword,
    CALENDARS_HIDE: list,
    CALENDARS_FAMILY: list,
    CALENDARS_KIDS: list,
    CALENDARS_MEALS: list,
    EVENT_NOTES: choice<'on' | 'off'>('EVENT_NOTES', { on: 'on', off: 'off' }, 'on'),
    VIEW_WEEK_HOURS: z
      .string()
      .default('')
      .transform((v, ctx) => {
        try {
          return parseHoursRange(v);
        } catch (err) {
          ctx.addIssue({ code: 'custom', message: (err as Error).message });
          return z.NEVER;
        }
      }),
    VIEW_ROTATION: z
      .string()
      .default(DEFAULT_ROTATION)
      .transform((v, ctx) => {
        try {
          return parseRotation(v);
        } catch (err) {
          ctx.addIssue({ code: 'custom', message: (err as Error).message });
          return z.NEVER;
        }
      }),
    TEMPERATURE_UNIT: choice<TemperatureUnit>('TEMPERATURE_UNIT', { f: 'F', fahrenheit: 'F', c: 'C', celsius: 'C' }, 'F'),
    CLOCK_FORMAT: choice<ClockFormat>('CLOCK_FORMAT', { '12h': '12h', '12': '12h', '24h': '24h', '24': '24h' }, '12h'),
    WEEK_START: choice<WeekStart>('WEEK_START', { sunday: 0, sun: 0, monday: 1, mon: 1 }, 0),
    SYSTEM_STATS: choice<SystemStatsMode>('SYSTEM_STATS', { on: 'on', alerts: 'alerts', off: 'off' }, 'on'),
    WORLD_CLOCKS: z
      .string()
      .default('')
      .transform((v, ctx) => {
        try {
          return parseWorldClocks(v, isValidTimeZone);
        } catch (err) {
          ctx.addIssue({ code: 'custom', message: (err as Error).message });
          return z.NEVER;
        }
      }),
    PHOTOS_FOLDER: optionalText,
    TODOIST_API_TOKEN: optionalText.pipe(
      z
        .string()
        .regex(/^[A-Za-z0-9_-]{20,100}$/, 'Must be the API token (not a link) from Todoist → Settings → Integrations → Developer')
        .optional(),
    ),
    TODOIST_LISTS: list,
    TV_CONTROL: choice<'on' | 'off'>('TV_CONTROL', { on: 'on', off: 'off' }, 'on'),
    TV_ON_AT: z
      .string()
      .default('06:30')
      .transform((v, ctx) => clock(v, ctx)),
    TV_OFF_AT: z
      .string()
      .default('22:30')
      .transform((v, ctx) => clock(v, ctx)),
    GAMES: choice<'on' | 'off'>('GAMES', { on: 'on', off: 'off' }, 'off'),
    GAMES_DIR: optionalText,
    // An ALSA device name, e.g. hdmi:CARD=vc4hdmi1,DEV=0; empty = the HDMI port the TV is on.
    GAMES_AUDIO_DEVICE: optionalText.pipe(
      z
        .string()
        .regex(/^[A-Za-z0-9_:=,.-]{1,80}$/, 'Must be an ALSA device name, e.g. hdmi:CARD=vc4hdmi0,DEV=0')
        .optional(),
    ),
    PHONE_APP: choice<'on' | 'off'>('PHONE_APP', { on: 'on', off: 'off' }, 'off'),
    PHONE_PORT: z.coerce.number().int().min(1).max(65535).default(8789),
    PHONE_HOST: z
      .string()
      .trim()
      .default('127.0.0.1')
      .refine(
        (v) => /^(\d{1,3}\.){3}\d{1,3}$|^::1?$/.test(v),
        'Must be an IP address: 127.0.0.1 (through a tunnel) or 0.0.0.0 (home Wi-Fi)',
      ),
    PHONE_URL: optionalText.pipe(
      z
        .string()
        .regex(/^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?\/?$/, 'Must be just the address, e.g. https://ourglass.example.com (no path)')
        .transform((v) => v.replace(/\/$/, ''))
        .optional(),
    ),
    CF_ACCESS_TEAM: optionalText.pipe(
      z
        .string()
        .regex(
          /^[a-z0-9-]{1,63}(\.cloudflareaccess\.com)?$/,
          'Must be your Cloudflare Zero Trust team name, e.g. "myhome" (myhome.cloudflareaccess.com)',
        )
        .optional(),
    ),
    CF_ACCESS_AUD: optionalText.pipe(
      z
        .string()
        .regex(/^[a-f0-9]{32,128}$/, 'Must be the Access application\'s "Application Audience (AUD) Tag" (a long hex string)')
        .optional(),
    ),
    ANTHROPIC_API_KEY: optionalText.pipe(
      z
        .string()
        .regex(/^[A-Za-z0-9_-]{20,300}$/, 'Must be an Anthropic API key from platform.claude.com')
        .optional(),
    ),
    ASSISTANT_MODEL: z
      .string()
      .trim()
      .regex(/^claude-[a-z0-9-]{1,60}$/, 'Must be a Claude model id, e.g. claude-opus-5-5')
      .default('claude-opus-5-5'),
    VOICE: choice<'on' | 'off'>('VOICE', { on: 'on', off: 'off' }, 'off'),
    GROQ_API_KEY: optionalText.pipe(
      z
        .string()
        .regex(/^[A-Za-z0-9_-]{20,200}$/, 'Must be a Groq API key from console.groq.com/keys')
        .optional(),
    ),
    // An ALSA device name, e.g. plughw:CARD=USB,DEV=0; empty = the first USB microphone.
    VOICE_MIC: optionalText.pipe(
      z
        .string()
        .regex(/^[A-Za-z0-9_:=,.-]{1,80}$/, 'Must be an ALSA device name, e.g. plughw:CARD=USB,DEV=0')
        .optional(),
    ),
    VOICE_SPEAK: choice<'on' | 'off'>('VOICE_SPEAK', { on: 'on', off: 'off' }, 'on'),
    // An ALSA device name; empty = the HDMI port with the TV on it.
    VOICE_OUTPUT: optionalText.pipe(
      z
        .string()
        .regex(/^[A-Za-z0-9_:=,.-]{1,80}$/, 'Must be an ALSA device name, e.g. default:CARD=vc4hdmi0')
        .optional(),
    ),
    VOICE_QUIET: z
      .string()
      .default('22:00-07:00')
      .transform((v, ctx) => {
        if (/^(off|none|)$/i.test(v.trim())) return null;
        const [from, to, more] = v.split('-').map((t) => {
          try {
            return parseClockTime(t.trim());
          } catch {
            return NaN;
          }
        });
        if (more === undefined && Number.isFinite(from) && Number.isFinite(to)) return { from: from!, to: to! };
        ctx.addIssue({ code: 'custom', message: 'Must be two times, e.g. 22:00-07:00, or off' });
        return z.NEVER;
      }),
    VOICE_SENSITIVITY: z.coerce.number().min(1).max(14).default(9),
    VOICE_DAILY_LIMIT: z.coerce.number().int().min(1).max(5000).default(90),
    VOICE_MODEL: modelId.default('openai/gpt-oss-120b'),
    VOICE_SPEECH_MODEL: modelId.default('whisper-large-v3-turbo'),
    CALDAV_URL: z.string().url().default('https://caldav.icloud.com/'),
    PHOTO_INTERVAL_SECONDS: z.coerce.number().int().min(5).max(3600).default(30),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  })
  .superRefine((e, ctx) => {
    if (!!e.CF_ACCESS_TEAM !== !!e.CF_ACCESS_AUD) {
      ctx.addIssue({
        code: 'custom',
        path: [e.CF_ACCESS_TEAM ? 'CF_ACCESS_AUD' : 'CF_ACCESS_TEAM'],
        message: 'Set both the Cloudflare Access team name and the application audience tag, or neither',
      });
    }
    if (e.PHONE_APP === 'on' && !e.PHONE_URL && isLoopback(e.PHONE_HOST)) {
      ctx.addIssue({
        code: 'custom',
        path: ['PHONE_URL'],
        message: 'Phones need a way in: set PHONE_URL (your tunnel address) or PHONE_HOST=0.0.0.0 (home Wi-Fi only)',
      });
    }
    if (e.VOICE === 'on' && !e.GROQ_API_KEY) {
      ctx.addIssue({ code: 'custom', path: ['GROQ_API_KEY'], message: 'VOICE=on needs a (free) Groq key from console.groq.com/keys' });
    }
    if (e.PHONE_APP === 'on' && e.PHONE_PORT === e.PORT) {
      ctx.addIssue({ code: 'custom', path: ['PHONE_PORT'], message: 'Must differ from PORT: the phone app has its own listener' });
    }
    for (const who of ['YOU', 'PARTNER'] as const) {
      const user = e[`ICLOUD_${who}_USER`];
      const pass = e[`ICLOUD_${who}_APP_PASSWORD`];
      if (!!user !== !!pass) {
        ctx.addIssue({
          code: 'custom',
          path: [user ? `ICLOUD_${who}_APP_PASSWORD` : `ICLOUD_${who}_USER`],
          message: 'Set both the Apple account email and its app-specific password, or neither',
        });
      }
    }
  });

export const isLoopback = (host: string) => host === '::1' || host.startsWith('127.');

function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export interface Config {
  port: number;
  host: string;
  dataDir: string;
  staticDir: string;
  latitude: number;
  longitude: number;
  locationName: string;
  timezone: string;
  names: { you: string; partner: string; kids: string; family: string };
  display: {
    temperatureUnit: TemperatureUnit;
    clock: ClockFormat;
    weekStart: WeekStart;
    systemStats: SystemStatsMode;
    /** WORLD_CLOCKS: other time zones on the clock's full-screen card. */
    worldClocks: WorldClock[];
  };
  /** Switching the TV on and off over HDMI-CEC (Raspberry Pi; ignored where there is no CEC). */
  tv: { control: boolean; schedule: TvSchedule };
  /** Night mode hours: from TV off to TV on when Ourglass controls the TV, else 22:00–05:00. */
  night: { from: number; to: number };
  photos: {
    /** iCloud shared album link (secret). */
    albumUrl: string | null;
    /** A local folder of pictures, used instead of (or as well as) the album. */
    folder: string | null;
    intervalSeconds: number;
    /** Where processed photos are stored. */
    dir: string;
  };
  calendar: {
    serverUrl: string;
    accounts: { person: 'you' | 'partner'; username: string; password: string }[];
    hidden: string[];
    family: string[];
    kids: string[];
    meals: string[];
    feeds: Feed[];
    /** Show each event's notes (EVENT_NOTES). Off: notes never leave the server. */
    notes: boolean;
  };
  /** Household lists from Todoist on the Home screen; null token = no lists. */
  lists: {
    /** Todoist API token (secret). Read for the display; written to only from a paired phone (the phone app). */
    todoistToken: string | null;
    /** TODOIST_LISTS: "Project" or "Project/Section" entries; empty = every shared project. */
    todoist: string[];
  };
  views: ViewSchedule;
  /** Games mode (GAMES=on): retro games on the TV with a game controller, played with RetroArch. */
  games: {
    enabled: boolean;
    /** Where the game files are (GAMES_DIR, default <DATA_DIR>/games). */
    dir: string;
    /** RetroArch's configuration, the running session, battery saves and resume points. */
    stateDir: string;
    /** Resized covers. */
    coverCacheDir: string;
    /** GAMES_AUDIO_DEVICE; null = the TV's HDMI port. */
    audioDevice: string | null;
  };
  /** The family phone app (docs/plans/01-family-phone-app.md). */
  phone: {
    enabled: boolean;
    /** Its own listener: the only one a tunnel may point at. */
    port: number;
    host: string;
    /** The public address (PHONE_URL), used in QR codes and invites; null = this device's address on home Wi-Fi. */
    url: string | null;
    /** Cloudflare Access in front of PHONE_URL: every request must carry its signed token. Null = not used. */
    access: { teamDomain: string; aud: string } | null;
    /** Typing a sentence to add events and items (Claude API). Null key = the plain forms only. */
    assistant: { apiKey: string | null; model: string };
    /** Paired phones, uploads, notification keys. */
    dir: string;
  };
  /** Jarvis, the voice assistant (VOICE=on). Null = off. */
  voice: {
    /** Groq API key (secret). */
    apiKey: string;
    model: string;
    speechModel: string;
    /** VOICE_MIC; null = find a USB microphone. */
    mic: string | null;
    /** Answers out loud too. */
    speak: boolean;
    /** VOICE_OUTPUT; null = find the TV. */
    output: string | null;
    /** When it only writes, in minutes of the day; null = never. */
    quiet: { from: number; to: number } | null;
    /** How easily something is taken for the name, 1–14. */
    sensitivity: number;
    /** Most requests sent in a day. */
    dailyLimit: number;
    dir: string;
  } | null;
  logLevel: string;
}

/** Reads and validates configuration. Throws with a readable message listing every problem. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = schema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid configuration (see .env.example):\n${problems}`);
  }
  const e = result.data;
  return {
    port: e.PORT,
    host: e.HOST,
    dataDir: path.resolve(e.DATA_DIR),
    staticDir: path.resolve(e.STATIC_DIR),
    latitude: e.LATITUDE,
    longitude: e.LONGITUDE,
    locationName: e.LOCATION_NAME,
    timezone: e.TIMEZONE,
    names: { you: e.NAME_YOU, partner: e.NAME_PARTNER, kids: e.NAME_KIDS, family: e.NAME_FAMILY },
    tv: { control: e.TV_CONTROL === 'on', schedule: { onAt: e.TV_ON_AT, offAt: e.TV_OFF_AT } },
    night: e.TV_CONTROL === 'on' && e.TV_OFF_AT !== null ? { from: e.TV_OFF_AT, to: e.TV_ON_AT ?? DEFAULT_NIGHT.to } : DEFAULT_NIGHT,
    display: {
      temperatureUnit: e.TEMPERATURE_UNIT,
      clock: e.CLOCK_FORMAT,
      weekStart: e.WEEK_START,
      systemStats: e.SYSTEM_STATS,
      worldClocks: e.WORLD_CLOCKS,
    },
    calendar: {
      serverUrl: e.CALDAV_URL,
      accounts: [
        ...(e.ICLOUD_YOU_USER && e.ICLOUD_YOU_APP_PASSWORD
          ? [{ person: 'you' as const, username: e.ICLOUD_YOU_USER, password: e.ICLOUD_YOU_APP_PASSWORD }]
          : []),
        ...(e.ICLOUD_PARTNER_USER && e.ICLOUD_PARTNER_APP_PASSWORD
          ? [{ person: 'partner' as const, username: e.ICLOUD_PARTNER_USER, password: e.ICLOUD_PARTNER_APP_PASSWORD }]
          : []),
      ],
      hidden: e.CALENDARS_HIDE,
      family: e.CALENDARS_FAMILY,
      kids: e.CALENDARS_KIDS,
      meals: e.CALENDARS_MEALS,
      feeds: parseFeeds(env),
      notes: e.EVENT_NOTES === 'on',
    },
    lists: { todoistToken: e.TODOIST_API_TOKEN ?? null, todoist: e.TODOIST_LISTS },
    views: {
      week: e.VIEW_WEEK_HOURS,
      rotation: e.VIEW_ROTATION,
    },
    photos: {
      albumUrl: e.PHOTOS_ALBUM_URL ?? null,
      folder: e.PHOTOS_FOLDER ? path.resolve(e.PHOTOS_FOLDER) : null,
      intervalSeconds: e.PHOTO_INTERVAL_SECONDS,
      dir: path.resolve(e.DATA_DIR, 'photos'),
    },
    games: {
      enabled: e.GAMES === 'on',
      dir: path.resolve(e.GAMES_DIR ?? path.join(e.DATA_DIR, 'games')),
      stateDir: path.resolve(e.DATA_DIR, 'games-state'),
      coverCacheDir: path.resolve(e.DATA_DIR, 'cache', 'game-covers'),
      audioDevice: e.GAMES_AUDIO_DEVICE ?? null,
    },
    phone: {
      enabled: e.PHONE_APP === 'on',
      port: e.PHONE_PORT,
      host: e.PHONE_HOST,
      url: e.PHONE_URL ?? null,
      access:
        e.CF_ACCESS_TEAM && e.CF_ACCESS_AUD
          ? {
              teamDomain: e.CF_ACCESS_TEAM.endsWith('.cloudflareaccess.com')
                ? e.CF_ACCESS_TEAM
                : `${e.CF_ACCESS_TEAM}.cloudflareaccess.com`,
              aud: e.CF_ACCESS_AUD,
            }
          : null,
      assistant: { apiKey: e.ANTHROPIC_API_KEY ?? null, model: e.ASSISTANT_MODEL },
      dir: path.resolve(e.DATA_DIR, 'phone'),
    },
    voice:
      e.VOICE === 'on' && e.GROQ_API_KEY
        ? {
            apiKey: e.GROQ_API_KEY,
            model: e.VOICE_MODEL,
            speechModel: e.VOICE_SPEECH_MODEL,
            mic: e.VOICE_MIC ?? null,
            speak: e.VOICE_SPEAK === 'on',
            output: e.VOICE_OUTPUT ?? null,
            quiet: e.VOICE_QUIET,
            sensitivity: e.VOICE_SENSITIVITY,
            dailyLimit: e.VOICE_DAILY_LIMIT,
            dir: path.resolve(e.DATA_DIR, 'voice'),
          }
        : null,
    logLevel: e.LOG_LEVEL,
  };
}
