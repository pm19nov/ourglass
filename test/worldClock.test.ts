import { describe, expect, it } from 'vitest';
import { compareZones, parseWorldClocks } from '../shared/worldClock.js';

const isZone = (tz: string) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

describe('parseWorldClocks', () => {
  it('reads labelled and bare zones', () => {
    expect(parseWorldClocks('Mumbai=Asia/Kolkata, America/New_York', isZone)).toEqual([
      { label: 'Mumbai', timeZone: 'Asia/Kolkata' },
      { label: 'New York', timeZone: 'America/New_York' },
    ]);
  });

  it('is empty when unset', () => {
    expect(parseWorldClocks('', isZone)).toEqual([]);
    expect(parseWorldClocks(' , ', isZone)).toEqual([]);
  });

  it('rejects unknown zones and too many clocks', () => {
    expect(() => parseWorldClocks('Mumbai=India/Mumbai', isZone)).toThrow(/not a time zone/);
    expect(() => parseWorldClocks(Array(7).fill('UTC').join(','), isZone)).toThrow(/at most 6/);
  });
});

describe('compareZones', () => {
  it('Mumbai is 10h 30m ahead of Virginia in winter, and already tomorrow in the evening', () => {
    // 8:17 PM on Sat 5 Dec in New York = 6:47 AM Sun 6 Dec in Mumbai.
    expect(compareZones(new Date('2026-12-06T01:17:00Z'), 'America/New_York', 'Asia/Kolkata')).toEqual({
      day: 'Tomorrow',
      offset: '+10h 30m',
    });
  });

  it('9h 30m ahead in summer (daylight saving at home), same day in the morning', () => {
    expect(compareZones(new Date('2026-07-01T12:00:00Z'), 'America/New_York', 'Asia/Kolkata')).toEqual({
      day: null,
      offset: '+9h 30m',
    });
  });

  it('behind, yesterday, and the same time', () => {
    expect(compareZones(new Date('2026-12-06T02:00:00Z'), 'Asia/Kolkata', 'America/Los_Angeles')).toEqual({
      day: 'Yesterday',
      offset: '−13h 30m',
    });
    expect(compareZones(new Date('2026-12-06T02:00:00Z'), 'America/New_York', 'America/Toronto')).toEqual({
      day: null,
      offset: 'Same time',
    });
  });
});
