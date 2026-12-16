/**
 * The full-screen photo: crossfades album photos on a timer.
 * Photos close to widescreen fill the screen, cropped around their focus point; portrait and 4:3 photos are
 * shown whole over their own blurred copy, so faces are never cut off.
 * Only opacity is animated (a 1.6 s crossfade every 30 s; nothing moves in between), and each image is decoded
 * before it fades in.
 */
import type { AgendaItem } from '../../shared/agenda.js';
import { isFestival } from '../../shared/brief.js';
import { objectPosition } from '../../shared/photoLayout.js';
import { ShuffleBag } from '../../shared/shuffle.js';
import type { Photo } from '../../shared/types.js';
import { h } from './dom.js';

export const SCREEN_W = 1920;
export const SCREEN_H = 1080;

/** Does this photo fill a 16:9 screen without losing much? */
export function fillsScreen(photo: Pick<Photo, 'width' | 'height'>): boolean {
  const ratio = photo.width / photo.height;
  return ratio >= 1.55 && ratio <= 2.0;
}

/** Where the photo's blurred copy lies on screen, in screen pixels (it covers the screen). */
export interface Backdrop {
  url: string;
  width: number;
  height: number;
  left: number;
  top: number;
}

/**
 * The blurred copy behind a photo covers the screen, centred for whole photos and anchored on the focus point
 * for filled ones (matching the photo itself). Glass panes draw just their own part of it.
 */
export function backdropFor(photo: Photo): Backdrop {
  const scale = Math.max(SCREEN_W / photo.width, SCREEN_H / photo.height);
  const width = photo.width * scale;
  const height = photo.height * scale;
  const pos = fillsScreen(photo)
    ? objectPosition(photo.width, photo.height, SCREEN_W, SCREEN_H, photo.focusX, photo.focusY)
    : { x: 50, y: 50 };
  return { url: photo.blurUrl, width, height, left: ((SCREEN_W - width) * pos.x) / 100, top: ((SCREEN_H - height) * pos.y) / 100 };
}

interface Layer {
  box: HTMLDivElement;
  img: HTMLImageElement;
}

export class Fader {
  readonly element: HTMLDivElement;
  private readonly layers: [Layer, Layer];
  private readonly bag = new ShuffleBag();
  private photos = new Map<string, Photo>();
  private source: readonly Photo[] | null = null;
  private active = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private intervalMs = 30_000;
  private showing: Photo | null = null;
  /** Called after each new photo has started fading in. */
  onChange: ((photo: Photo) => void) | null = null;

  constructor() {
    const make = (): Layer => {
      const img = h('img', { alt: '', class: 'f-img' });
      return { box: h('div', { class: 'f-layer' }, h('div', { class: 'f-blur' }), img), img };
    };
    this.layers = [make(), make()];
    this.element = h('div', { class: 'fader' }, ...this.layers.map((l) => l.box));
  }

  /** Cheap to call every minute: only acts when the photo list itself changed. */
  setPhotos(photos: readonly Photo[], intervalSeconds: number): void {
    this.intervalMs = intervalSeconds * 1000;
    if (photos === this.source) return;
    this.source = photos;
    this.photos = new Map(photos.map((p) => [p.id, p]));
    this.bag.setItems(photos.map((p) => p.id));
    if (photos.length === 0) {
      if (this.timer) clearTimeout(this.timer);
      this.generation++;
      this.layers.forEach((l) => l.box.classList.remove('visible'));
      this.showing = null;
      return;
    }
    if (!this.showing || !this.photos.has(this.showing.id)) void this.advance();
  }

  private paused = false;

  /**
   * Holds the photo still (while a game is on the TV, the browser behind it shouldn't decode and crossfade photos
   * nobody sees). Resuming moves to the next photo straight away.
   */
  pause(paused: boolean): void {
    if (paused === this.paused) return;
    this.paused = paused;
    if (paused) {
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
    } else if (this.photos.size > 0) void this.advance();
  }

  private schedule(delayMs: number): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = this.paused ? null : setTimeout(() => void this.advance(), delayMs);
  }

  /** Bumped by every advance; an older one still decoding gives way, so two can never fight over a layer. */
  private generation = 0;
  /** Photos that failed to load in a row: retry quickly at first, then back off (never a tight loop). */
  private failures = 0;

  /** Shows this photo now (sent from a phone); the rotation carries on from there. False if it isn't here yet. */
  show(id: string): boolean {
    if (!this.photos.has(id)) return false;
    void this.advance(id);
    return true;
  }

  private async advance(chosen?: string): Promise<void> {
    const generation = ++this.generation;
    const id = chosen ?? this.bag.next();
    const photo = id ? this.photos.get(id) : undefined;
    if (!photo) return;
    this.schedule(this.intervalMs);

    const incoming = this.layers[1 - this.active]!;
    try {
      incoming.img.src = photo.url;
      await incoming.img.decode();
    } catch {
      if (generation !== this.generation) return;
      // A missing or corrupt file: try the next one soon rather than stall on the old photo.
      this.failures++;
      this.schedule(this.failures < this.photos.size ? 1000 : this.intervalMs);
      return;
    }
    if (generation !== this.generation) return;
    this.failures = 0;
    const whole = !fillsScreen(photo);
    incoming.box.classList.toggle('whole', whole);
    incoming.box.style.setProperty('--blur', `url("${photo.blurUrl}")`);
    if (whole) {
      incoming.img.style.objectPosition = '';
    } else {
      const pos = objectPosition(photo.width, photo.height, SCREEN_W, SCREEN_H, photo.focusX, photo.focusY);
      incoming.img.style.objectPosition = `${pos.x}% ${pos.y}%`;
    }

    incoming.box.classList.add('visible');
    this.layers[this.active]!.box.classList.remove('visible');
    this.active = 1 - this.active;
    this.showing = photo;
    this.onChange?.(photo);
  }
}

/** Person colour, or the warm festival colour for festivals. */
export function toneClass(item: AgendaItem): string {
  return isFestival(item.event.title) ? 'tone-festival' : `tone-${item.event.person}`;
}

/**
 * "9 AM" rather than "9:00 AM"; other labels unchanged. The period is glued to its time, so a narrow column wraps
 * "10 AM–12 PM" at the dash, never between "12" and "PM".
 */
export function shortTime(label: string): string {
  return label.replace(/:00 (AM|PM)/g, ' $1').replace(/ (AM|PM)/g, '\u00a0$1');
}
