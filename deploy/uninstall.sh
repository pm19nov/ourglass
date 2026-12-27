#!/usr/bin/env bash
# Removes the Ourglass services installed by deploy/install.sh. Your .env, data/ and photos are kept.
# System changes made by `install.sh --system` (emoji font, hardware watchdog, RAM logs) are left in place.
set -euo pipefail
UNIT_DIR="$HOME/.config/systemd/user"
systemctl --user disable --now ourglass-kiosk.service ourglass-watchdog.service ourglass.service 2>/dev/null || true
systemctl --user stop ourglass-game.service 2>/dev/null || true # a game left running (Games mode)
rm -f "$UNIT_DIR"/ourglass.service "$UNIT_DIR"/ourglass-kiosk.service "$UNIT_DIR"/ourglass-watchdog.service
systemctl --user daemon-reload
# Give the desktop back (taskbar, desktop icons, audio, portals) and remove Ourglass's autostart lines.
"$(dirname "$0")/lean-session.sh" restore >/dev/null
ENV_FILE="$HOME/.config/labwc/environment"
[ -f "$ENV_FILE" ] && sed -i '/ourglass-blank/d; /Ourglass: invisible pointer/d' "$ENV_FILE"
rm -rf "$HOME/.local/share/icons/ourglass-blank"
# The TV remote's OK and Back keys go back to the kernel's defaults (after the next restart).
if [ -f /etc/udev/hwdb.d/70-ourglass-remote.hwdb ]; then
  { sudo rm -f /etc/udev/hwdb.d/70-ourglass-remote.hwdb && sudo systemd-hwdb update; } || echo "! Could not remove /etc/udev/hwdb.d/70-ourglass-remote.hwdb" >&2
fi
# A PlayStation controller's touchpad is a mouse again (Games mode's packages stay: sudo apt purge retroarch).
if [ -f /etc/udev/rules.d/70-ourglass-controllers.rules ]; then
  { sudo rm -f /etc/udev/rules.d/70-ourglass-controllers.rules && sudo udevadm control --reload; } ||
    echo "! Could not remove /etc/udev/rules.d/70-ourglass-controllers.rules" >&2
fi
# Wi-Fi power saving goes back to the system's default (from the next connection).
if [ -f /etc/NetworkManager/conf.d/70-ourglass-wifi.conf ]; then
  { sudo rm -f /etc/NetworkManager/conf.d/70-ourglass-wifi.conf && sudo nmcli general reload conf; } ||
    echo "! Could not remove /etc/NetworkManager/conf.d/70-ourglass-wifi.conf" >&2
fi
echo "✓ Ourglass services removed (the mouse pointer is back after the next restart)."
