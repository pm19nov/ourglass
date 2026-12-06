import { describe, expect, it } from 'vitest';
import { setupKey } from '../shared/remote.js';

const idle = { active: false, reason: null } as const;
const requested = { active: true, reason: 'requested' } as const;
const firstRun = { active: true, reason: 'first-run' } as const;

describe('the setup QR code and the TV remote', () => {
  it('leaves every key to the display while setup is not showing', () => {
    for (const key of ['Enter', 'Escape', 'ArrowLeft', 'a']) expect(setupKey(key, idle)).toBeNull();
  });

  it('Back closes a session opened from the remote, but never first-run setup', () => {
    for (const key of ['Escape', 'BrowserBack', 'GoBack']) expect(setupKey(key, requested)).toBe('close');
    expect(setupKey('Escape', firstRun)).toBe('swallow');
  });

  it('swallows everything else while the QR code shows, so nothing moves behind it', () => {
    for (const key of ['Enter', 'ArrowLeft', 'ArrowDown']) {
      expect(setupKey(key, requested)).toBe('swallow');
      expect(setupKey(key, firstRun)).toBe('swallow');
    }
  });
});
