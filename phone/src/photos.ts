/**
 * Photos: the grid of what the TV shows, adding from the phone, show now, hide from the TV, delete (phone photos).
 *
 * Before uploading, each photo is redrawn on the phone at most 2560 px as a JPEG. That makes iPhone HEIC photos
 * readable by the Pi, keeps uploads small on mobile data, and drops every bit of metadata (location included) before
 * the photo leaves the phone. The Pi strips metadata again anyway.
 */
import { can, LIMITS, type PhonePhoto } from '../../shared/phone.js';
import { api, get, post } from './api.js';
import type { App } from './main.js';
import { add as addTo, h, icon, sheet, tap, toast } from './ui.js';

let refresh: (() => void) | null = null;

export function renderPhotos(view: HTMLElement, app: App): void {
  const grid = h('div', { class: 'photo-grid' }, ...Array.from({ length: 9 }, () => h('div', { class: 'photo skeleton' })));
  const add = h(
    'button',
    { class: 'btn primary', type: 'button', onclick: () => (tap(), void pickAndUpload()) },
    icon('plus', 18),
    'Add photos',
  );
  view.append(h('header', { class: 'page-head' }, h('h1', {}, 'Photos'), add), grid);

  const load = async () => {
    try {
      const photos = await get<PhonePhoto[]>('/api/phone/photos');
      if (!photos.length) {
        grid.replaceChildren(
          h(
            'div',
            { class: 'empty big wide' },
            h('span', { class: 'big-emoji', 'aria-hidden': 'true' }, '🖼️'),
            'No photos yet. Add a few!',
          ),
        );
        return;
      }
      grid.replaceChildren(
        ...photos.map((p) =>
          h(
            'button',
            {
              class: `photo${p.hidden ? ' hidden-photo' : ''}`,
              type: 'button',
              'aria-label': p.hidden ? 'Hidden photo' : 'Photo',
              onclick: () => open(p),
            },
            h('img', { src: p.url, alt: '', loading: 'lazy', decoding: 'async' }),
            p.hidden
              ? h('span', { class: 'photo-badge' }, icon('eyeOff', 16))
              : p.fromPhone
                ? h('span', { class: 'photo-badge soft' }, '📱')
                : null,
          ),
        ),
      );
    } catch (err) {
      grid.replaceChildren(h('p', { class: 'empty wide' }, err instanceof Error ? err.message : 'Couldn’t load the photos'));
    }
  };

  const open = (p: PhonePhoto) => {
    tap();
    sheet(p.fromPhone && p.by ? `From ${p.by}` : 'Photo', (body, close) => {
      const act = (label: string, ic: string, run: () => Promise<void>, cls = 'ghost') =>
        h(
          'button',
          {
            class: `btn ${cls} wide`,
            type: 'button',
            onclick: async () => {
              tap(10);
              try {
                await run();
                close();
              } catch (err) {
                toast(err instanceof Error ? err.message : 'That didn’t work', { kind: 'bad' });
              }
            },
          },
          icon(ic, 18),
          label,
        );
      addTo(
        body,
        h('img', { class: 'photo-big', src: p.url, alt: '' }),
        act(
          'Show on the TV now',
          'tv',
          async () => {
            await post(`/api/phone/photos/${encodeURIComponent(p.id)}/show`);
            toast('On the TV now ✨');
          },
          'primary',
        ),
        can(app.me.role, 'hidePhotos')
          ? act(p.hidden ? 'Show it on the TV again' : 'Hide from the TV', p.hidden ? 'eye' : 'eyeOff', async () => {
              await post(`/api/phone/photos/${encodeURIComponent(p.id)}/hidden`, { hidden: !p.hidden });
              toast(p.hidden ? 'Back on the TV' : 'Hidden from the TV', {
                undo: () => void post(`/api/phone/photos/${encodeURIComponent(p.id)}/hidden`, { hidden: p.hidden }).then(load),
              });
              void load();
            })
          : null,
        p.fromPhone
          ? act(
              'Delete',
              'trash',
              async () => {
                await api('DELETE', `/api/phone/photos/${encodeURIComponent(p.id)}`);
                toast('Deleted');
                void load();
              },
              'danger',
            )
          : null,
      );
    });
  };

  refresh = () => void load();
  app.onLeave(() => (refresh = null));
  void load();
}

/** Redraws a photo as a JPEG of at most LIMITS.photoEdge px, without metadata. */
export async function shrink(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, LIMITS.photoEdge / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale);
  const hgt = Math.round(bitmap.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = hgt;
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, w, hgt);
  bitmap.close();
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('could not encode'))), 'image/jpeg', 0.86),
  );
}

/** Opens the phone's photo picker and sends the chosen photos, one at a time, with progress. */
export function pickAndUpload(): Promise<void> {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true }) as HTMLInputElement;
    document.body.append(input);
    input.addEventListener('change', async () => {
      const files = [...(input.files ?? [])].slice(0, 30);
      input.remove();
      if (!files.length) return resolve();
      let showFirst = true;
      const bar = h('div', { class: 'progress-fill' });
      const label = h('div', { class: 'progress-label' }, `Sending 1 of ${files.length}…`);
      const s = sheet('Sending photos', (body) => {
        const sw = h('input', { type: 'checkbox', role: 'switch', class: 'switch' }) as HTMLInputElement;
        sw.checked = true;
        sw.addEventListener('change', () => (showFirst = sw.checked));
        body.append(
          label,
          h('div', { class: 'progress' }, bar),
          h('label', { class: 'row toggle-row' }, h('span', {}, 'Show the first one on the TV'), sw),
        );
      });
      let sent = 0;
      let failed = 0;
      for (const [i, f] of files.entries()) {
        label.textContent = `Sending ${i + 1} of ${files.length}…`;
        try {
          const blob = await shrink(f).catch(() => f);
          if (blob.size > LIMITS.photoBytes) throw new Error('too big');
          await api('POST', `/api/phone/photos${sent === 0 && showFirst ? '?show=1' : ''}`, blob, { timeoutMs: 120_000 });
          sent++;
        } catch {
          failed++;
        }
        bar.style.transform = `scaleX(${(i + 1) / files.length})`;
      }
      s.close();
      if (sent)
        toast(`${sent === 1 ? 'Your photo is' : `${sent} photos are`} on the TV 🖼️${failed ? ` (${failed} couldn’t be sent)` : ''}`);
      else toast('Those photos couldn’t be sent. Try JPEGs.', { kind: 'bad' });
      refresh?.();
      resolve();
    });
    input.click();
  });
}
