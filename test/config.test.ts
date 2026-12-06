import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../server/src/config.js';
import { loadEnv } from '../server/src/env.js';

const base = { LATITUDE: '52.52', LONGITUDE: '13.41' };

describe('loadConfig', () => {
  it('has sensible defaults: °F, 12-hour, Sunday, stats on, no photos', () => {
    const c = loadConfig(base);
    expect(c.display).toEqual({ temperatureUnit: 'F', clock: '12h', weekStart: 0, systemStats: 'on', worldClocks: [] });
    expect(c.photos.albumUrl).toBeNull();
    expect(c.photos.folder).toBeNull();
    expect(c.host).toBe('127.0.0.1');
  });

  it('shows event notes unless EVENT_NOTES is off', () => {
    expect(loadConfig(base).calendar.notes).toBe(true);
    expect(loadConfig({ ...base, EVENT_NOTES: 'OFF' }).calendar.notes).toBe(false);
    expect(() => loadConfig({ ...base, EVENT_NOTES: 'maybe' })).toThrow(/EVENT_NOTES/);
  });

  it('accepts friendly spellings for the display formats', () => {
    const c = loadConfig({ ...base, TEMPERATURE_UNIT: 'Celsius', CLOCK_FORMAT: '24', WEEK_START: 'Mon', SYSTEM_STATS: 'ALERTS' });
    expect(c.display).toEqual({ temperatureUnit: 'C', clock: '24h', weekStart: 1, systemStats: 'alerts', worldClocks: [] });
  });

  it('reads world clocks and rejects unknown zones', () => {
    expect(loadConfig({ ...base, WORLD_CLOCKS: 'Mumbai=Asia/Kolkata' }).display.worldClocks).toEqual([
      { label: 'Mumbai', timeZone: 'Asia/Kolkata' },
    ]);
    expect(() => loadConfig({ ...base, WORLD_CLOCKS: 'Mumbai=Bombay' })).toThrow(/WORLD_CLOCKS/);
  });

  it('lists every problem at once, naming the variable', () => {
    expect(() => loadConfig({ LATITUDE: '500', TEMPERATURE_UNIT: 'kelvin', WEEK_START: 'friday' })).toThrow(
      /LATITUDE[\s\S]*LONGITUDE[\s\S]*TEMPERATURE_UNIT must be one of[\s\S]*WEEK_START/,
    );
  });

  it('resolves PHOTOS_FOLDER to an absolute path', () => {
    expect(path.isAbsolute(loadConfig({ ...base, PHOTOS_FOLDER: './pictures' }).photos.folder!)).toBe(true);
  });

  it('refuses an Apple account password in place of an app-specific one', () => {
    expect(() => loadConfig({ ...base, ICLOUD_YOU_USER: 'a@icloud.com', ICLOUD_YOU_APP_PASSWORD: 'hunter2' })).toThrow(/app-specific/);
  });

  it('requires both halves of an iCloud login', () => {
    expect(() => loadConfig({ ...base, ICLOUD_PARTNER_USER: 'b@icloud.com' })).toThrow(/ICLOUD_PARTNER_APP_PASSWORD/);
  });

  it('never echoes a secret value back in its error message', () => {
    const secret = 'https://www.icloud.com/sharedalbum/' + '#SECRETtoken'; // split so the secret scanner doesn't flag it
    try {
      loadConfig({ ...base, PHOTOS_ALBUM_URL: secret.replace('https', 'http') });
      expect.unreachable();
    } catch (err) {
      expect(String(err)).not.toContain('SECRETtoken');
    }
  });
});

describe('loadEnv', () => {
  it('warns when .env is readable by other users', async () => {
    if (process.platform === 'win32') return;
    const dir = await mkdtemp(path.join(tmpdir(), 'ourglass-env-'));
    const file = path.join(dir, '.env');
    try {
      await writeFile(file, 'OURGLASS_TEST_VALUE=1\n');
      const warnings: string[] = [];
      await chmod(file, 0o644);
      loadEnv(file, (m) => warnings.push(m));
      expect(warnings[0]).toMatch(/chmod 600/);
      expect(process.env.OURGLASS_TEST_VALUE).toBe('1');

      warnings.length = 0;
      await chmod(file, 0o600);
      loadEnv(file, (m) => warnings.push(m));
      expect(warnings).toEqual([]);
    } finally {
      delete process.env.OURGLASS_TEST_VALUE;
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('is fine without a .env file', () => {
    expect(() => loadEnv('/nonexistent/.env', () => {})).not.toThrow();
  });
});
