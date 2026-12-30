/** Jarvis, put together: the ear, Groq, the household's data and the display. Used by server/src/index.ts. */
import path from 'node:path';
import { dateKey, zonedParts } from '../../../shared/time.js';
import type { Person } from '../../../shared/types.js';
import type { Sources } from '../app.js';
import { mergeEvents } from '../calendar/household.js';
import type { EventWriter } from '../calendar/write.js';
import type { Config } from '../config.js';
import type { DisplayStream } from '../display-stream.js';
import type * as Todoist from '../todoist.js';
import type { About } from './about.js';
import type { Household } from './brain.js';
import { EarProcess } from './ear.js';
import { Groq } from './groq.js';
import { Jarvis, OFTEN } from './jarvis.js';
import { isQuiet, MouthProcess } from './mouth.js';
import type { Hands } from './perform.js';
import type { VoiceControls } from './routes.js';
import { VoiceStore } from './usage.js';

export interface VoiceDeps {
  config: Config;
  settings: NonNullable<Config['voice']>;
  names: () => Record<Person, string>;
  stream: DisplayStream;
  sources: Sources;
  /** The same calendars, 18 months ahead. */
  yearAhead: Sources['events'];
  events: EventWriter | null;
  todoist: Pick<typeof Todoist, 'addTask' | 'closeTask' | 'reopenTask' | 'deleteTask'>;
  /** Ourglass itself; the voice part is filled in here. */
  about: () => Promise<Omit<About, 'voice'>>;
  busy: () => boolean;
  log: (msg: string) => void;
}

export async function startVoice(deps: VoiceDeps): Promise<{ controls: VoiceControls; listen: () => void; close: () => void }> {
  const { config, settings, stream, sources, yearAhead, events, todoist, log } = deps;
  const store = new VoiceStore(path.join(settings.dir, 'state.json'), () => dateKey(new Date(), config.timezone), settings.dailyLimit);
  await store.load();
  const token = config.lists.todoistToken ?? '';

  const household = async (): Promise<Household> => {
    // Whatever is there: one source being down shouldn't stop Jarvis from adding milk.
    const [calendars, lists, weather, about] = await Promise.all([
      Promise.allSettled([...sources.events, ...yearAhead].map((s) => s.get())),
      sources.lists?.get().catch(() => null) ?? null,
      sources.weather.get().catch(() => null),
      deps.about().catch(() => null),
    ]);
    return {
      now: new Date(),
      timezone: config.timezone,
      clock: config.display.clock,
      names: deps.names(),
      events: mergeEvents(calendars.flatMap((r) => (r.status === 'fulfilled' ? [r.value.data] : []))),
      lists: lists?.data ?? [],
      weather: weather?.data ?? null,
      about: about && {
        ...about,
        voice: { usedToday: store.used(), dailyLimit: settings.dailyLimit, speaks: settings.speak, quiet: settings.quiet },
      },
      canAddEvents: events?.available() ?? false,
    };
  };

  const hands: Hands = {
    addTask: (task) => todoist.addTask(token, task),
    closeTask: (id) => todoist.closeTask(token, id),
    reopenTask: (id) => todoist.reopenTask(token, id),
    deleteTask: (id) => todoist.deleteTask(token, id),
    calendars: async () => (await events?.list()) ?? [],
    createEvent: (event, note) => {
      if (!events) throw new Error('no calendar');
      return events.create(event, note);
    },
    undoEvent: async (uid) => (await events?.undo(uid)) ?? false,
    refresh: (what) => {
      const again = (source: 'lists' | 'events', all: { refreshNow(): Promise<void> }[]) =>
        void Promise.allSettled(all.map((s) => s.refreshNow())).then(() => stream.send({ type: 'refresh', source }));
      if (what.lists && sources.lists) again('lists', [sources.lists]);
      if (what.events) {
        again('events', sources.events);
        void Promise.allSettled(yearAhead.map((s) => s.refreshNow()));
      }
    },
  };

  const ear = new EarProcess({
    modelsDir: path.join(settings.dir, 'models'),
    limit: -settings.sensitivity,
    device: settings.mic,
    muted: store.muted,
    log,
    handlers: {
      onWake: () => jarvis.wake(),
      onLevel: (level) => stream.send({ type: 'voice-level', level }),
      onHeard: (wav) => void jarvis.heard(wav),
      onNothing: () => jarvis.nothing(),
      onLost: () => jarvis.lost(),
    },
  });
  const mouth = settings.speak
    ? new MouthProcess({
        modelsDir: path.join(settings.dir, 'models'),
        device: settings.output,
        often: OFTEN,
        quiet: () => {
          const { hour, minute } = zonedParts(new Date(), config.timezone);
          return isQuiet(settings.quiet, hour * 60 + minute);
        },
        onLevel: (level) => stream.send({ type: 'voice-level', level }),
        log,
      })
    : null;
  const jarvis: Jarvis = new Jarvis({
    ear,
    groq: new Groq({ apiKey: settings.apiKey, model: settings.model, speechModel: settings.speechModel, log }),
    household,
    hands,
    take: () => store.take(),
    show: (state) => stream.send({ type: 'jarvis', ...state }),
    view: (view) => stream.send({ type: 'view', view }),
    mouth,
    busy: deps.busy,
    log,
  });

  return {
    controls: {
      status: () => ({
        phase: jarvis.state().phase,
        muted: store.muted,
        mic: ear.status(),
        speech: mouth?.status() ?? 'off',
        usedToday: store.used(),
        dailyLimit: settings.dailyLimit,
      }),
      yes: () => jarvis.yes(),
      back: () => jarvis.back(),
      say: (text) => jarvis.say(text),
      mute: async (muted) => {
        ear.mute(muted);
        if (muted && jarvis.state().phase === 'listening') await jarvis.back();
        await store.mute(muted);
      },
    },
    listen: () => {
      ear.start();
      mouth?.start();
    },
    close: () => {
      ear.close();
      mouth?.close();
    },
  };
}
