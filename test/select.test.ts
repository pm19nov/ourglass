import { describe, expect, it } from 'vitest';
import { type Box, focusKey, initialFocus, isControl, nearest, parseFocusKey, remoteKey, sibling } from '../shared/select.js';

describe('remoteKey', () => {
  it('maps the remote (and a keyboard) to six keys', () => {
    expect(remoteKey('Enter')).toBe('ok');
    expect(remoteKey('Select')).toBe('ok');
    expect(remoteKey('Escape')).toBe('back');
    expect(remoteKey('BrowserBack')).toBe('back');
    expect(remoteKey('ArrowLeft')).toBe('left');
    expect(remoteKey('ArrowDown')).toBe('down');
    expect(remoteKey('a')).toBeNull();
    expect(remoteKey('Tab')).toBeNull();
  });
});

describe('focus keys', () => {
  it('round-trip, even when a calendar id contains the separator', () => {
    expect(parseFocusKey(focusKey('event', 'abc|def@google.com', '2026-12-05'))).toEqual({
      kind: 'event',
      id: 'abc|def@google.com',
      day: '2026-12-05',
    });
    expect(parseFocusKey(focusKey('weather'))).toEqual({ kind: 'weather', id: '', day: '' });
  });
});

/**
 * The Home screen, roughly: stats pill and lists top left, week strip top right, clock bottom left, and the
 * "Today" rows bottom right.
 */
const home: Box[] = [
  { key: 'system', x: 48, y: 64, w: 300, h: 50 },
  { key: 'grocery', x: 80, y: 160, w: 260, h: 200 },
  { key: 'chores', x: 370, y: 160, w: 380, h: 280 },
  { key: 'day-5', x: 1300, y: 80, w: 76, h: 110 },
  { key: 'day-6', x: 1380, y: 80, w: 76, h: 110 },
  { key: 'clock', x: 48, y: 645, w: 510, h: 360 },
  { key: 'row-1', x: 1130, y: 650, w: 700, h: 190 },
  { key: 'row-2', x: 1130, y: 840, w: 700, h: 70 },
  { key: 'row-3', x: 1130, y: 915, w: 700, h: 70 },
];

describe('nearest', () => {
  it('moves down a column of rows', () => {
    expect(nearest(home, 'row-1', 'down')).toBe('row-2');
    expect(nearest(home, 'row-2', 'down')).toBe('row-3');
    expect(nearest(home, 'row-3', 'down')).toBeNull();
  });

  it('crosses the screen to whatever is most level with you', () => {
    expect(nearest(home, 'row-2', 'left')).toBe('clock');
    // The clock's middle is level with the second row.
    expect(nearest(home, 'clock', 'right')).toBe('row-2');
    expect(nearest(home, 'grocery', 'right')).toBe('chores');
  });

  it('goes up from the clock to the lists, and from the Today rows to the week strip', () => {
    expect(nearest(home, 'clock', 'up')).toBe('grocery');
    expect(nearest(home, 'row-1', 'up')).toBe('day-6');
    expect(nearest(home, 'grocery', 'up')).toBe('system');
  });

  it('steps along the week strip and stays put at the end', () => {
    expect(nearest(home, 'day-5', 'right')).toBe('day-6');
    expect(nearest(home, 'day-6', 'right')).toBeNull();
    expect(nearest(home, 'day-5', 'left')).toBe('chores');
  });

  it('starts from the first box when the current one is gone', () => {
    expect(nearest(home, 'missing', 'down')).toBe('system');
    expect(nearest([], 'x', 'down')).toBeNull();
  });
});

describe('sibling', () => {
  const keys = [
    focusKey('weather'),
    focusKey('event', 'a', 'd'),
    focusKey('day', '', 'd1'),
    focusKey('event', 'b', 'd'),
    focusKey('event', 'c', 'd'),
  ];

  it('steps to the next or previous thing of the same kind', () => {
    expect(sibling(keys, focusKey('event', 'a', 'd'), 1)).toBe(focusKey('event', 'b', 'd'));
    expect(sibling(keys, focusKey('event', 'c', 'd'), -1)).toBe(focusKey('event', 'b', 'd'));
  });

  it('stays put at either end, and on an unknown key', () => {
    expect(sibling(keys, focusKey('event', 'c', 'd'), 1)).toBe(focusKey('event', 'c', 'd'));
    expect(sibling(keys, focusKey('weather'), -1)).toBe(focusKey('weather'));
    expect(sibling(keys, focusKey('list', 'x'), 1)).toBe(focusKey('list', 'x'));
  });
});

describe('initialFocus', () => {
  it('lands on the suggested item when it is on screen, else the first', () => {
    expect(initialFocus(['a', 'b', 'c'], 'b')).toBe('b');
    expect(initialFocus(['a', 'b'], 'gone')).toBe('a');
    expect(initialFocus(['a'], null)).toBe('a');
    expect(initialFocus([], null)).toBeNull();
  });
});

describe('nearest, at the edge of the screen', () => {
  it('finds nothing to the right of the Today rows (so ▶ moves to the next screen)', () => {
    const withLastDay = [...home, { key: 'day-11', x: 1780, y: 80, w: 76, h: 110 }];
    expect(nearest(withLastDay, 'row-1', 'right')).toBeNull();
  });
});

describe('isControl', () => {
  it('tells the page dots and the month title (◀ ▶ act on them) from things that open', () => {
    expect(isControl(focusKey('pages'))).toBe(true);
    expect(isControl(focusKey('month'))).toBe(true);
    expect(isControl(focusKey('event', 'a', '2026-12-05'))).toBe(false);
    expect(isControl(focusKey('weather'))).toBe(false);
  });
});
