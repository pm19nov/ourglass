import { describe, expect, it } from 'vitest';
import { daysWithEvents, buildAgenda, mealsOn } from '../shared/agenda.js';
import { monthGrid, MONTHS_AHEAD, rollingDays, shiftMonth, weekdayOrder } from '../shared/calendarGrid.js';
import type { CalendarEvent, ViewSchedule } from '../shared/types.js';
import {
  currentView,
  DEFAULT_ROTATION,
  FUTURE_MONTH_HOLD_MS,
  MANUAL_HOLD_MS,
  monthOffsetOf,
  parseHoursRange,
  parseRotation,
  scheduledView,
  stepMonth,
  stepView,
} from '../shared/views.js';

const NY = 'America/New_York';
const at = (local: string) => new Date(`${local}-05:00`); // EST wall time → instant
const rotation = [
  { view: 'today' as const, minutes: 3 },
  { view: 'week' as const, minutes: 1 },
  { view: 'month' as const, minutes: 1 },
  { view: 'ambient' as const, minutes: 1 },
];
const schedule: ViewSchedule = { week: { from: 300, to: 600 }, rotation };

describe('scheduledView', () => {
  it('shows the week view in the morning window', () => {
    expect(scheduledView(at('2026-11-24T05:00'), NY, schedule)).toBe('week');
    expect(scheduledView(at('2026-11-24T09:59'), NY, schedule)).toBe('week');
    expect(scheduledView(at('2026-11-24T10:00'), NY, schedule)).toBe('today');
  });

  it('rotates through the views in step with the clock (6-minute loop from midnight)', () => {
    // 10:00 is minute 600 = 100 full loops, so the loop starts fresh at 10:00.
    expect(
      ['10:00', '10:01', '10:02', '10:03', '10:04', '10:05', '10:06'].map((t) => scheduledView(at(`2026-11-24T${t}`), NY, schedule)),
    ).toEqual(['today', 'today', 'today', 'week', 'month', 'ambient', 'today']);
  });

  it('can turn either off', () => {
    const off: ViewSchedule = { week: null, rotation: [{ view: 'today', minutes: 1 }] };
    expect(scheduledView(at('2026-11-24T07:04'), NY, off)).toBe('today');
    const onlyWeek: ViewSchedule = { week: null, rotation: [{ view: 'week', minutes: 5 }] };
    expect(scheduledView(at('2026-11-24T13:02'), NY, onlyWeek)).toBe('week');
  });

  it('uses household time, not the machine zone', () => {
    // 11:30 UTC is 6:30 AM in New York: week view.
    expect(scheduledView(new Date('2026-11-24T11:30:00Z'), NY, schedule)).toBe('week');
  });
});

describe('manual choice', () => {
  it('wins until it expires, then the schedule resumes', () => {
    const now = at('2026-11-24T12:00');
    const manual = { view: 'month' as const, until: now.getTime() + 60_000 };
    expect(currentView(now, NY, schedule, manual)).toBe('month');
    expect(currentView(new Date(now.getTime() + 60_000), NY, schedule, manual)).toBe('today');
  });

  it('steps through the views in order, wrapping around', () => {
    expect(stepView('today', 1)).toBe('family');
    expect(stepView('family', 1)).toBe('week');
    expect(stepView('family', -1)).toBe('today');
    expect(stepView('ambient', 1)).toBe('today');
    expect(stepView('today', -1)).toBe('ambient');
  });
});

describe('the default rotation', () => {
  it('shows the Family screen after Home', () => {
    expect(parseRotation(DEFAULT_ROTATION).map((r) => r.view)).toEqual(['today', 'family', 'week', 'month', 'ambient']);
  });
});

describe('month paging (▲ ▼)', () => {
  const now = 1_000_000;
  const page = (m: ReturnType<typeof stepMonth>) => monthOffsetOf(m, now);

  it('▼ from another screen opens next month; ▲ opens this month', () => {
    expect(stepMonth('today', null, 1, now)).toEqual({ view: 'month', monthOffset: 1, until: now + FUTURE_MONTH_HOLD_MS });
    expect(page(stepMonth('week', null, -1, now))).toBe(0);
  });

  it('on the month screen steps a month at a time, between this month and MONTHS_AHEAD', () => {
    let m = stepMonth('month', null, 1, now);
    expect(page(m)).toBe(1);
    m = stepMonth('month', m, 1, now);
    expect(page(m)).toBe(2);
    m = stepMonth('month', m, -1, now);
    m = stepMonth('month', m, -1, now);
    m = stepMonth('month', m, -1, now);
    expect(page(m)).toBe(0);
    for (let i = 0; i < 20; i++) m = stepMonth('month', m, 1, now);
    expect(page(m)).toBe(MONTHS_AHEAD);
  });

  it('starts from this month once the hold has run out, and the page resets with it', () => {
    const old = { view: 'month' as const, monthOffset: 4, until: now - 1 };
    expect(monthOffsetOf(old, now)).toBe(0);
    expect(page(stepMonth('month', old, 1, now))).toBe(1);
    expect(monthOffsetOf({ view: 'week', until: now + 1 }, now)).toBe(0);
  });

  it('goes back after 2 minutes on a future month, 5 on this month; each press restarts it', () => {
    const next = stepMonth('month', null, 1, now);
    expect(next.until).toBe(now + 2 * 60_000);
    const later = stepMonth('month', next, 1, now + 90_000);
    expect(later.until).toBe(now + 90_000 + 2 * 60_000);
    expect(stepMonth('month', later, -1, now + 100_000).monthOffset).toBe(1);
    const back = stepMonth('month', next, -1, now + 30_000);
    expect(back).toMatchObject({ monthOffset: 0, until: now + 30_000 + 5 * 60_000 });
  });

  it('keeps a pinned view pinned', () => {
    const pinned = { view: 'month' as const, until: Number.POSITIVE_INFINITY };
    expect(stepMonth('month', pinned, 1, now).until).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('parseRotation', () => {
  it('parses a rotation list', () => {
    expect(parseRotation('today:3, week:1,MONTH : 2')).toEqual([
      { view: 'today', minutes: 3 },
      { view: 'week', minutes: 1 },
      { view: 'month', minutes: 2 },
    ]);
  });

  it('explains mistakes', () => {
    expect(() => parseRotation('')).toThrow(/at least one/);
    expect(() => parseRotation('today:3, calendar:1')).toThrow(/unknown view/);
    expect(() => parseRotation('today:0')).toThrow(/minutes/);
    expect(() => parseRotation('today')).toThrow(/unknown view/);
  });
});

describe('parseHoursRange', () => {
  it('parses and validates', () => {
    expect(parseHoursRange('5:00 - 10:30')).toEqual({ from: 300, to: 630 });
    expect(parseHoursRange(' ')).toBeNull();
    expect(() => parseHoursRange('10:00-05:00')).toThrow();
    expect(() => parseHoursRange('7am-9am')).toThrow();
  });
});

describe('calendar grids', () => {
  it('rolling week starts today', () => {
    expect(rollingDays('2026-11-24')).toEqual([
      '2026-11-24',
      '2026-11-25',
      '2026-11-26',
      '2026-11-27',
      '2026-11-28',
      '2026-11-29',
      '2026-11-30',
    ]);
  });

  it('month grid is whole Sunday-first weeks covering the month', () => {
    const g = monthGrid('2026-11-24');
    expect(g.weeks).toHaveLength(5);
    expect(g.start).toBe('2026-11-01');
    expect(g.end).toBe('2026-12-06');
    expect(g.weeks.every((w) => w.length === 7)).toBe(true);
  });

  it('shifts to the first of another month, across years', () => {
    expect(shiftMonth('2026-11-29', 1)).toBe('2026-12-01');
    expect(shiftMonth('2026-11-29', 2)).toBe('2027-01-01');
    expect(shiftMonth('2026-12-31', 6)).toBe('2027-06-01');
    expect(shiftMonth('2027-01-15', -1)).toBe('2026-12-01');
    expect(shiftMonth('2026-11-29', 0)).toBe('2026-11-01');
  });

  it('handles months needing six rows and leading days', () => {
    const g = monthGrid('2027-01-15'); // Jan 1 2027 is a Friday; 31 days → 6 rows
    expect(g.start).toBe('2026-12-27');
    expect(g.weeks).toHaveLength(6);
    expect(g.end).toBe('2027-02-07');
  });

  it('starts weeks on Monday when asked', () => {
    const g = monthGrid('2026-11-24', 1); // Nov 1 2026 is a Sunday → the grid starts Mon Oct 26
    expect(g.start).toBe('2026-10-26');
    expect(g.weeks).toHaveLength(6);
    expect(g.end).toBe('2026-12-07');
    expect(monthGrid('2026-06-10', 1).start).toBe('2026-06-01'); // June 1 2026 is a Monday
  });

  it('orders weekday headers from the week start', () => {
    expect(weekdayOrder(['S', 'M', 'T', 'W', 'T', 'F', 'S'], 1)).toEqual(['M', 'T', 'W', 'T', 'F', 'S', 'S']);
    expect(weekdayOrder([0, 1, 2, 3, 4, 5, 6], 0)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('February that fits exactly in four rows', () => {
    const g = monthGrid('2026-02-10'); // Feb 1 2026 is a Sunday, 28 days
    expect(g.weeks).toHaveLength(4);
    expect(g.end).toBe('2026-03-01');
  });
});

const meal = (id: string, title: string, start: string, end: string, allDay: boolean): CalendarEvent => ({
  id,
  title,
  person: 'family',
  allDay,
  start,
  end,
  kind: 'meal',
});

describe('meals', () => {
  const NOW = new Date('2026-11-24T15:00:00Z'); // 10 AM
  const events: CalendarEvent[] = [
    meal('m1', 'Pav bhaji', '2026-11-24', '2026-11-25', true),
    meal('m2', 'Poha', '2026-11-24T13:00:00Z', '2026-11-24T13:30:00Z', false), // 8 AM
    meal('m3', 'Dal rice', '2026-11-24T17:30:00Z', '2026-11-24T18:00:00Z', false), // 12:30 PM
    { id: 'e1', title: 'Dentist', person: 'you', allDay: false, start: '2026-11-24T16:00:00Z', end: '2026-11-24T17:00:00Z' },
  ];

  it('labels meals by time, all-day entries as dinner', () => {
    expect(mealsOn(events, '2026-11-24', NY, NOW).map((m) => [m.label, m.title, m.ended])).toEqual([
      ['Dinner', 'Pav bhaji', false],
      ['Breakfast', 'Poha', true],
      ['Lunch', 'Dal rice', false],
    ]);
  });

  it('keeps meals out of the agenda and the week/month days', () => {
    expect(buildAgenda(events, NOW, NY).today.map((i) => i.event.title)).toEqual(['Dentist']);
    expect(daysWithEvents(events, ['2026-11-24', '2026-11-25'], NY, NOW).map((d) => d.items.length)).toEqual([1, 0]);
  });
});
