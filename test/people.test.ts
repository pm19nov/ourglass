import { describe, expect, it } from 'vitest';
import {
  firstNames,
  initialOf,
  itemFace,
  mentionsKids,
  type Names,
  ourglassAuthor,
  personByName,
  personInTitle,
  prefixPerson,
} from '../shared/people.js';

const names: Names = { you: 'Sam', partner: 'Priya', kids: 'Maya', family: 'Family' };
const placeholders: Names = { you: 'You', partner: 'Partner', kids: 'The kids', family: 'Family' };

describe('people by name', () => {
  it('matches a Todoist user to a person by first name, case and accents ignored', () => {
    expect(personByName('Priya Shah', names)).toBe('partner');
    expect(personByName('sam', names)).toBe('you');
    expect(personByName('MAYA', names)).toBe('kids');
    expect(personByName('Príya', names)).toBe('partner');
    expect(personByName('Riya', names)).toBeNull();
    expect(personByName('', names)).toBeNull();
  });

  it('never matches placeholder names that were never set', () => {
    expect(firstNames('You', 'you')).toEqual([]);
    expect(firstNames('The kids', 'kids')).toEqual([]);
    expect(personByName('You', placeholders)).toBeNull();
    expect(personByName('Partner', placeholders)).toBeNull();
  });

  it('knows each of several kids, but only a grown-up’s first name', () => {
    const two: Names = { ...names, kids: 'Riya & Kabir' };
    expect(firstNames('Riya & Kabir', 'kids')).toEqual(['riya', 'kabir']);
    expect(firstNames('Sam M', 'you')).toEqual(['sam']);
    expect(personByName('Kabir', two)).toBe('kids');
    expect(personByName('M', names)).toBeNull();
  });
});

describe('a name at the start of a title', () => {
  it('takes "Name:" off the title', () => {
    expect(prefixPerson('Priya: open Progressive app', names)).toEqual({ person: 'partner', rest: 'Open Progressive app' });
    expect(prefixPerson('  sam :  renew passport', names)).toEqual({ person: 'you', rest: 'Renew passport' });
  });

  it('ignores colons that are not a name prefix', () => {
    expect(prefixPerson('Note: buy milk', names)).toBeNull();
    expect(prefixPerson('Call the bank about Sam: card', names)).toBeNull();
    expect(prefixPerson('Priya', names)).toBeNull();
    expect(prefixPerson('Priya:', names)).toBeNull();
  });
});

describe('the kids named in a title', () => {
  it('finds whole names and possessives', () => {
    expect(mentionsKids('Maya laundry', names)).toBe(true);
    expect(mentionsKids('Maya’s 9-month doctor appointment', names)).toBe(true);
    expect(mentionsKids("Book Maya's appointment", names)).toBe(true);
    expect(mentionsKids('Clean the kitchen', names)).toBe(false);
    expect(mentionsKids('Mayank drawers', names)).toBe(false);
  });

  it('finds nothing when the kids have no name yet', () => {
    expect(mentionsKids('The kids laundry', placeholders)).toBe(false);
  });

  it('gives a title’s person: a prefix first, then a kid; grown-ups mid-title don’t count', () => {
    expect(personInTitle('Priya: Maya medicine', names)).toBe('partner');
    expect(personInTitle('Maya medicine pickup', names)).toBe('kids');
    expect(personInTitle('Dinner with Priya’s parents', names)).toBeNull();
  });
});

describe('small helpers', () => {
  it('reads the phone app’s note', () => {
    expect(ourglassAuthor('Added by Priya with Ourglass')).toBe('Priya');
    expect(ourglassAuthor('Some note\nAdded by You with Ourglass')).toBe('You');
    expect(ourglassAuthor('Added by hand')).toBeNull();
    expect(ourglassAuthor(null)).toBeNull();
  });

  it('shows an owner’s face, else the kids’ when it’s about them', () => {
    expect(itemFace({ for: 'you', kids: true })).toBe('you');
    expect(itemFace({ kids: true })).toBe('kids');
    expect(itemFace({})).toBeNull();
  });

  it('makes an initial, or an emoji for a placeholder name', () => {
    expect(initialOf('priya', 'partner')).toBe('P');
    expect(initialOf('Éva', 'you')).toBe('É');
    expect(initialOf('You', 'you')).toBe('🙂');
    expect(initialOf('The kids', 'kids')).toBe('🧒');
  });
});
