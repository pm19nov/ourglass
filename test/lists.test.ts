import { describe, expect, it } from 'vitest';
import { itemEmoji, listEmoji, shownLists } from '../shared/lists.js';
import type { TodoList } from '../shared/types.js';

const list = (name: string, titles: string[]): TodoList => ({
  id: name,
  name,
  items: titles.map((title, i) => ({ id: `${name}${i}`, title })),
});

describe('listEmoji', () => {
  it('knows groceries and chores, with a notepad for anything else', () => {
    expect(listEmoji('Grocery')).toBe('🛒');
    expect(listEmoji('Shopping list')).toBe('🛒');
    expect(listEmoji('Chores')).toBe('🧹');
    expect(listEmoji('Ideas')).toBe('📝');
  });
});

describe('itemEmoji', () => {
  it.each([
    ['Milk', '🥛'],
    ['Greek Yogurt', '🥛'],
    ['eggs', '🥚'],
    ['Avocado', '🥑'],
    ['Paneer', '🧀'],
    ['Coffee beans', '☕'],
    ['Laundry', '🧺'],
    ['Water the plants', '🪴'],
    ['Take out recycling', '♻️'],
    ['Vacuum upstairs', '🧹'],
    ['Master Bed Org', '🛏️'],
    ['Kitchen Org cupboards', '🧽'],
    ['Toilet paper', '🧻'],
    ['Clean the toilet', '🚿'],
    ['Dish soap', '🧴'],
    ['Empty the dishwasher', '🍽️'],
    ['Ice cream', '🍨'],
    // Falls back to the calendar's rules.
    ['Pay electricity bill', '💳'],
  ])('%s → %s', (title, emoji) => {
    expect(itemEmoji(title)).toBe(emoji);
  });

  it('matches word starts only', () => {
    expect(itemEmoji('Steam the rice')).toBe('🍚'); // "steam" is not tea
    expect(itemEmoji('Pantry Org')).toBeNull();
    expect(itemEmoji('Scarves')).toBeNull(); // not "car"
  });
});

describe('shownLists', () => {
  it('shows short lists whole, with their count', () => {
    const [grocery] = shownLists([list('Grocery', ['Milk', 'Eggs'])], 5);
    expect(grocery).toMatchObject({ name: 'Grocery', emoji: '🛒', total: 2, more: 0 });
    expect(grocery!.items.map((i) => [i.title, i.emoji])).toEqual([
      ['Milk', '🥛'],
      ['Eggs', '🥚'],
    ]);
  });

  it('shows a list of exactly the limit whole, never "+1 more"', () => {
    expect(shownLists([list('Chores', ['a', 'b', 'c', 'd', 'e'])], 5)[0]).toMatchObject({ total: 5, more: 0 });
    expect(shownLists([list('Chores', ['a', 'b', 'c', 'd', 'e'])], 5)[0]!.items).toHaveLength(5);
  });

  it('makes room for "+N more" on a longer list', () => {
    const [chores] = shownLists([list('Chores', ['a', 'b', 'c', 'd', 'e', 'f', 'g'])], 5);
    expect(chores!.items).toHaveLength(4);
    expect(chores).toMatchObject({ total: 7, more: 3 });
  });

  it('keeps an empty list beside a non-empty one, and shows nothing when all are empty', () => {
    expect(shownLists([list('Grocery', []), list('Chores', ['Laundry'])], 5).map((l) => l.total)).toEqual([0, 1]);
    expect(shownLists([list('Grocery', []), list('Chores', [])], 5)).toEqual([]);
    expect(shownLists([], 5)).toEqual([]);
  });
});

describe('shownLists faces', () => {
  it('shows whose each item is, else who added it, else nobody', () => {
    const [chores] = shownLists(
      [
        {
          id: 'c',
          name: 'Chores',
          items: [
            { id: '1', title: 'Laundry', for: 'partner', by: 'you' },
            { id: '2', title: 'Milk', by: 'you' },
            { id: '3', title: 'Bins' },
          ],
        },
      ],
      5,
    );
    expect(chores!.items.map((i) => [i.face, i.owned])).toEqual([
      ['partner', true],
      ['you', false],
      [null, false],
    ]);
  });
});
