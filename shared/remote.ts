/**
 * The phone-setup QR code and the TV remote. Settings open from the ⚙ on the device pane: OK selects it, OK opens
 * its card, OK there shows the QR code (shared/select.ts). While the code is on screen it owns the remote: Back
 * closes a session opened that way, and every other key is swallowed, so nothing moves behind the card.
 *
 * On a Raspberry Pi the TV remote's OK and Back arrive as Enter and Escape (deploy/ourglass-remote.hwdb); a keyboard
 * or a USB/Bluetooth remote sends them directly.
 */

const BACK_KEYS = new Set(['Escape', 'BrowserBack', 'GoBack']);

export interface SetupState {
  active: boolean;
  reason: 'first-run' | 'requested' | null;
}

/**
 * What a key press means while setup is showing: `close` (Back on a session opened from the remote), `swallow`
 * (anything else: the QR card stays and nothing behind it reacts), or null when setup isn't showing.
 * First-run setup never closes: there is nothing to go back to.
 */
export function setupKey(key: string, setup: SetupState): 'close' | 'swallow' | null {
  if (!setup.active) return null;
  return BACK_KEYS.has(key) && setup.reason === 'requested' ? 'close' : 'swallow';
}
