#!/usr/bin/env python3
"""Virtual PlayStation controllers, for testing Ourglass on the Pi without the hardware (docs/games.md).

Creates, through /dev/uinput, the same three input devices Linux's hid-playstation driver creates for a real
DualShock 4 (PS4) or DualSense (PS5) over Bluetooth: the gamepad, its touchpad and its motion sensors, with the same
names, bus, vendor/product ids, "patched" version (0x8000 bit, which Chromium and SDL use to pick the mapping),
button codes and axis ranges (from drivers/hid/hid-playstation.c). Then plays a script of presses.

usage: sudo python3 scripts/virtual-pad.py ds4|dualsense STEP...
  e.g. ... dualsense w:3000 p:ps w:1500 p:cross   (opens the games shelf, then plays the highlighted game)
  w:MS            wait
  p:BTN[:MS]      tap a button (hold MS, default 250), BTN: cross circle square triangle l1 r1 l2 r2 create
                  options ps l3 r3 up down left right
  c:BTN+BTN[:MS]  press several together
  s:X,Y[:MS]      push the left stick (-1..1 each) for MS, then centre it
  t               a finger slides across the touchpad
  m:TEXT          print a marker (to line up with other logs)
"""
import fcntl, os, struct, sys, time

EV_SYN, EV_KEY, EV_ABS, EV_MSC = 0, 1, 3, 4
UI_SET_EVBIT, UI_SET_KEYBIT, UI_SET_ABSBIT, UI_SET_MSCBIT, UI_SET_PROPBIT = 0x40045564, 0x40045565, 0x40045567, 0x40045568, 0x4004556E
UI_DEV_SETUP, UI_ABS_SETUP, UI_DEV_CREATE, UI_DEV_DESTROY = 0x405C5503, 0x401C5504, 0x5501, 0x5502
BUS_BLUETOOTH = 0x05
ABS_X, ABS_Y, ABS_Z, ABS_RX, ABS_RY, ABS_RZ, ABS_HAT0X, ABS_HAT0Y = 0, 1, 2, 3, 4, 5, 0x10, 0x11
ABS_MT_SLOT, ABS_MT_POSITION_X, ABS_MT_POSITION_Y, ABS_MT_TRACKING_ID = 0x2F, 0x35, 0x36, 0x39
BTN_LEFT, BTN_TOOL_FINGER, BTN_TOUCH, BTN_TOOL_DOUBLETAP = 0x110, 0x145, 0x14A, 0x14D
INPUT_PROP_POINTER, INPUT_PROP_BUTTONPAD, INPUT_PROP_ACCELEROMETER = 0, 2, 6
MSC_TIMESTAMP = 5

# hid-playstation's gamepad buttons (ps_gamepad_create): Cross=SOUTH, Circle=EAST, Triangle=NORTH, Square=WEST.
BUTTONS = {
    'cross': 0x130, 'circle': 0x131, 'triangle': 0x133, 'square': 0x134, 'l1': 0x136, 'r1': 0x137, 'l2': 0x138,
    'r2': 0x139, 'create': 0x13A, 'options': 0x13B, 'ps': 0x13C, 'l3': 0x13D, 'r3': 0x13E,
}
HAT = {'up': (ABS_HAT0Y, -1), 'down': (ABS_HAT0Y, 1), 'left': (ABS_HAT0X, -1), 'right': (ABS_HAT0X, 1)}

PROFILES = {
    # name prefix, product id; version: hid version 0x0100 with hid-playstation's 0x8000 patch bit.
    'ds4': ('Wireless Controller', 0x09CC, 0x8100),
    'dualsense': ('DualSense Wireless Controller', 0x0CE6, 0x8100),
}


class Device:
    def __init__(self, name, product, version, keys=(), absinfo=(), props=(), msc=()):
        self.fd = os.open('/dev/uinput', os.O_WRONLY | os.O_NONBLOCK)
        if keys:
            fcntl.ioctl(self.fd, UI_SET_EVBIT, EV_KEY)
            for k in keys:
                fcntl.ioctl(self.fd, UI_SET_KEYBIT, k)
        if absinfo:
            fcntl.ioctl(self.fd, UI_SET_EVBIT, EV_ABS)
            for code, lo, hi, fuzz, flat, res in absinfo:
                fcntl.ioctl(self.fd, UI_SET_ABSBIT, code)
                # struct uinput_abs_setup: __u16 code, then struct input_absinfo (value, min, max, fuzz, flat, res).
                fcntl.ioctl(self.fd, UI_ABS_SETUP, struct.pack('<Hxxiiiiii', code, max(lo, 0), lo, hi, fuzz, flat, res))
        if msc:
            fcntl.ioctl(self.fd, UI_SET_EVBIT, EV_MSC)
            for m in msc:
                fcntl.ioctl(self.fd, UI_SET_MSCBIT, m)
        for p in props:
            fcntl.ioctl(self.fd, UI_SET_PROPBIT, p)
        setup = struct.pack('<HHHH80sI', BUS_BLUETOOTH, 0x054C, product, version, name.encode()[:79], 0)
        fcntl.ioctl(self.fd, UI_DEV_SETUP, setup)
        fcntl.ioctl(self.fd, UI_DEV_CREATE)

    def emit(self, etype, code, value):
        os.write(self.fd, struct.pack('<qqHHi', 0, 0, etype, code, value))

    def sync(self):
        self.emit(EV_SYN, 0, 0)

    def close(self):
        fcntl.ioctl(self.fd, UI_DEV_DESTROY)
        os.close(self.fd)


def create(profile):
    name, product, version = PROFILES[profile]
    stick = lambda c: (c, 0, 255, 0, 0, 0)
    pad = Device(name, product, version, keys=BUTTONS.values(),
                 absinfo=[stick(ABS_X), stick(ABS_Y), stick(ABS_Z), stick(ABS_RX), stick(ABS_RY), stick(ABS_RZ),
                          (ABS_HAT0X, -1, 1, 0, 0, 0), (ABS_HAT0Y, -1, 1, 0, 0, 0)])
    touch = Device(f'{name} Touchpad', product, version,
                   keys=(BTN_LEFT, BTN_TOOL_FINGER, BTN_TOUCH, BTN_TOOL_DOUBLETAP),
                   absinfo=[(ABS_X, 0, 1919, 0, 0, 0), (ABS_Y, 0, 1079, 0, 0, 0), (ABS_MT_SLOT, 0, 1, 0, 0, 0),
                            (ABS_MT_POSITION_X, 0, 1919, 0, 0, 0), (ABS_MT_POSITION_Y, 0, 1079, 0, 0, 0),
                            (ABS_MT_TRACKING_ID, 0, 65535, 0, 0, 0)],
                   props=(INPUT_PROP_POINTER, INPUT_PROP_BUTTONPAD))
    motion = Device(f'{name} Motion Sensors', product, version,
                    absinfo=[(c, -32768, 32767, 4, 0, 8192) for c in (ABS_X, ABS_Y, ABS_Z)]
                    + [(c, -2097152, 2097152, 16, 0, 1024) for c in (ABS_RX, ABS_RY, ABS_RZ)],
                    props=(INPUT_PROP_ACCELEROMETER,), msc=(MSC_TIMESTAMP,))
    # Sticks rest in the middle.
    for c in (ABS_X, ABS_Y, ABS_RX, ABS_RY):
        pad.emit(EV_ABS, c, 128)
    pad.sync()
    return pad, touch, motion


def log(msg):
    print(f'{time.time():.3f} {msg}', flush=True)


def main():
    profile, steps = sys.argv[1], sys.argv[2:]
    pad, touch, motion = create(profile)
    log(f'created {PROFILES[profile][0]}')
    try:
        for step in steps:
            kind, _, arg = step.partition(':')
            if kind == 'w':
                time.sleep(int(arg) / 1000)
            elif kind == 'm':
                log(f'mark {arg}')
            elif kind in ('p', 'c'):
                names, _, ms = arg.partition(':')
                held = names.split('+')
                log(f'press {"+".join(held)}')
                for b in held:
                    if b in HAT:
                        pad.emit(EV_ABS, *HAT[b])
                    else:
                        pad.emit(EV_KEY, BUTTONS[b], 1)
                    if b in ('l2', 'r2'):
                        pad.emit(EV_ABS, ABS_Z if b == 'l2' else ABS_RZ, 255)
                pad.sync()
                time.sleep(int(ms or 250) / 1000)
                for b in held:
                    if b in HAT:
                        pad.emit(EV_ABS, HAT[b][0], 0)
                    else:
                        pad.emit(EV_KEY, BUTTONS[b], 0)
                    if b in ('l2', 'r2'):
                        pad.emit(EV_ABS, ABS_Z if b == 'l2' else ABS_RZ, 0)
                pad.sync()
                log(f'release {"+".join(held)}')
            elif kind == 's':
                xy, _, ms = arg.partition(':')
                x, y = (float(v) for v in xy.split(','))
                log(f'stick {x},{y}')
                pad.emit(EV_ABS, ABS_X, round(127.5 + x * 127.5))
                pad.emit(EV_ABS, ABS_Y, round(127.5 + y * 127.5))
                pad.sync()
                time.sleep(int(ms or 300) / 1000)
                pad.emit(EV_ABS, ABS_X, 128)
                pad.emit(EV_ABS, ABS_Y, 128)
                pad.sync()
            elif kind == 't':
                log('touchpad swipe')
                touch.emit(EV_ABS, ABS_MT_SLOT, 0)
                touch.emit(EV_ABS, ABS_MT_TRACKING_ID, 1)
                touch.emit(EV_KEY, BTN_TOUCH, 1)
                touch.emit(EV_KEY, BTN_TOOL_FINGER, 1)
                for x in range(200, 1700, 100):
                    touch.emit(EV_ABS, ABS_MT_POSITION_X, x)
                    touch.emit(EV_ABS, ABS_MT_POSITION_Y, 500)
                    touch.emit(EV_ABS, ABS_X, x)
                    touch.emit(EV_ABS, ABS_Y, 500)
                    touch.sync()
                    time.sleep(0.02)
                touch.emit(EV_ABS, ABS_MT_TRACKING_ID, -1)
                touch.emit(EV_KEY, BTN_TOUCH, 0)
                touch.emit(EV_KEY, BTN_TOOL_FINGER, 0)
                touch.sync()
    finally:
        for d in (pad, touch, motion):
            d.close()
        log('removed')


main()
