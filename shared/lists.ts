/**
 * Household lists (groceries, chores) on the Home screen: emoji for lists and items, and how much of each list fits.
 * Pure, so the server, the display and the tests agree.
 */
import { eventEmoji } from './emoji.js';
import type { Person, TodoList } from './types.js';

/** A list's emoji from its name; a plain notepad when nothing fits. */
export function listEmoji(name: string): string {
  if (/grocer|shopping|groceries|market|costco|store/i.test(name)) return '🛒';
  if (/chore|clean|house|home/i.test(name)) return '🧹';
  if (/errand/i.test(name)) return '🏃';
  if (/gift|present/i.test(name)) return '🎁';
  if (/pack/i.test(name)) return '🧳';
  return '📝';
}

/**
 * Rules for list items, matched at word starts ("milk", "Milk 2%", "eggs"), first match wins: so "toilet paper"
 * comes before "toilet", "dish soap" before "dishes", "water the plants" before "water".
 */
const ITEM_RULES: [RegExp, string][] = [
  // Things that contain other rules' words
  [/\btoilet paper|\bpaper towel|\btissue|\bwipes\b/i, '🧻'],
  [/\b(dish ?soap|detergent|shampoo|soap|lotion|toothpaste|conditioner)/i, '🧴'],
  [/\bplants?\b|\bgarden|\bweed/i, '🪴'],
  [/\bice ?cream/i, '🍨'],
  [/\bpeanut butter/i, '🥜'],
  // Chores
  [/\blaundry|\bwash(ing)? clothes|\bfold/i, '🧺'],
  [/\bvacuum|\bmop|\bsweep|\bdust/i, '🧹'],
  [/\bdish(es|washer)?\b/i, '🍽️'],
  [/\brecycl/i, '♻️'],
  [/\btrash|\bgarbage|\bbins?\b|\bcompost/i, '🗑️'],
  [/\bbed\b|\bsheets|\blinen/i, '🛏️'],
  [/\bbathroom|\btoilet|\bshower/i, '🚿'],
  [/\bfridge|\bfreezer/i, '🧊'],
  [/\bkitchen|\bcounter|\bwipe|\bscrub/i, '🧽'],
  [/\bwindows?\b/i, '🪟'],
  [/\biron(ing)?\b/i, '👔'],
  [/\bcook|\bmeal ?prep|\bbake/i, '🍳'],
  [/\blawn|\bmow|\bleaves|\brake\b/i, '🌱'],
  [/\bcar\b|\bcar wash|\boil change|\bgas\b/i, '🚗'],
  [/\bdog|\bwalk\b/i, '🐕'],
  [/\bcat\b|\blitter/i, '🐈'],
  [/\btoys?\b|\bkids'? room/i, '🧸'],
  [/\bpackage|\breturn|\bpost office|\bmail/i, '📦'],
  // Groceries
  [/\bmilk|\byog(h)?urt|\bcurd|\bdahi|\bcream\b/i, '🥛'],
  [/\beggs?\b/i, '🥚'],
  [/\bbread|\bbagel|\bbuns?\b|\bpav\b|\btortilla/i, '🍞'],
  [/\bbutter|\bghee/i, '🧈'],
  [/\bcheese|\bpaneer/i, '🧀'],
  [/\brice\b|\bpoha/i, '🍚'],
  [/\bpasta|\bnoodle|\bspaghetti/i, '🍝'],
  [/\bcereal|\boats|\bgranola/i, '🥣'],
  [/\bflour|\batta\b|\bwheat/i, '🌾'],
  // Before beans: "coffee beans".
  [/\bcoffee/i, '☕'],
  [/\btea\b|\bchai\b/i, '🍵'],
  [/\bdal\b|\blentil|\bbeans|\bchickpea|\bchana/i, '🫘'],
  [/\boil\b|\bolive/i, '🫒'],
  [/\bsugar|\bjaggery|\bhoney/i, '🍯'],
  [/\bsalt\b|\bspice|\bmasala/i, '🧂'],
  [/\bjuice/i, '🧃'],
  [/\bwater\b|\bsparkling/i, '💧'],
  [/\bchocolate/i, '🍫'],
  [/\bcookies?|\bbiscuits?/i, '🍪'],
  [/\bchips|\bcrisps|\bsnacks?/i, '🍿'],
  [/\bbananas?/i, '🍌'],
  [/\bapples?/i, '🍎'],
  [/\boranges?\b|\bclementine|\bmandarin/i, '🍊'],
  [/\blemons?|\blimes?\b/i, '🍋'],
  [/\bstrawberr|\bberr(y|ies)|\bblueberr|\braspberr/i, '🍓'],
  [/\bgrapes?/i, '🍇'],
  [/\bmangoe?s?\b/i, '🥭'],
  [/\bavocados?/i, '🥑'],
  [/\btomato/i, '🍅'],
  [/\bpotato/i, '🥔'],
  [/\bonions?/i, '🧅'],
  [/\bgarlic|\bginger/i, '🧄'],
  [/\bcarrots?/i, '🥕'],
  [/\bcucumbers?/i, '🥒'],
  [/\bspinach|\blettuce|\bgreens|\bkale|\bcoriander|\bcilantro|\bmethi|\bcabbage/i, '🥬'],
  [/\bbroccoli|\bcauliflower/i, '🥦'],
  [/\bpeppers?\b|\bchil(l)?i/i, '🌶️'],
  [/\bcorn\b/i, '🌽'],
  [/\bmushrooms?/i, '🍄'],
  [/\bchicken|\bturkey/i, '🍗'],
  [/\bfish|\bsalmon|\bshrimp|\bprawns?/i, '🐟'],
  [/\bdiapers?/i, '👶'],
  [/\bgroceries|\bgrocery/i, '🛒'],
];

/**
 * A friendly emoji for a list item: groceries and chores first, then the calendar's rules (bills, trash, cleaning…).
 * Null when nothing fits; the display shows a dot.
 */
export function itemEmoji(title: string): string | null {
  for (const [re, emoji] of ITEM_RULES) if (re.test(title)) return emoji;
  return eventEmoji(title);
}

export interface ShownList {
  id: string;
  name: string;
  emoji: string;
  /** All unchecked items, the count beside the name. */
  total: number;
  /**
   * The items that fit, in Todoist's order, each with a face: whose it is (its owner), else who added it
   * (`owned` false: nobody has taken it yet), else null (shown as an empty circle).
   */
  items: { id: string; title: string; emoji: string | null; face: Person | null; owned: boolean }[];
  /** How many didn't fit ("+3 more"). */
  more: number;
  /** How many were ticked off today ("✓ 3"). */
  doneToday: number;
}

/**
 * What the Home screen's list pane shows: each list with up to `perList` items. A list longer than that shows one
 * fewer item and a "+N more" row, so a list never ends in "+1 more" instead of its last item. Empty lists stay
 * ("All done ✨"); when every list is empty, nothing is shown at all.
 */
export function shownLists(lists: TodoList[], perList: number): ShownList[] {
  if (lists.every((l) => l.items.length === 0)) return [];
  return lists.map((l) => {
    const fit = l.items.length <= perList ? l.items.length : Math.max(perList - 1, 0);
    return {
      id: l.id,
      name: l.name,
      emoji: listEmoji(l.name),
      total: l.items.length,
      items: l.items.slice(0, fit).map((i) => ({
        id: i.id,
        title: i.title,
        emoji: itemEmoji(i.title),
        face: i.for ?? i.by ?? null,
        owned: i.for !== undefined,
      })),
      more: l.items.length - fit,
      doneToday: l.done?.length ?? 0,
    };
  });
}
