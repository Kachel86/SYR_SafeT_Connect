![Logo](admin/syr-safet-connect.png)

# ioBroker.syr-safet-connect

[![NPM version](https://img.shields.io/npm/v/iobroker.syr-safet-connect.svg)](https://www.npmjs.com/package/iobroker.syr-safet-connect)
[![Downloads](https://img.shields.io/npm/dm/iobroker.syr-safet-connect.svg)](https://www.npmjs.com/package/iobroker.syr-safet-connect)
![Test and Release](https://github.com/Kachel86/SYR_SafeT_Connect/workflows/Test%20and%20Release/badge.svg)

## SYR SAFE-T connect adapter for ioBroker - local, no cloud

So you have a SYR SAFE-T connect leak protection sitting on your main water pipe. Great device. It shuts off the water when something goes wrong and has kept more than one basement dry. 💧

The not so great part: the "connect" goes through the SYR cloud and an app, and the device is discontinued. I don't want my water valve to depend on a cloud that might be switched off one day. So I pulled the network cable and talked to the device directly through its **service interface**. 🔌

This adapter is the result. It reads everything the device tells me and lets ioBroker control it:

- 🚰 **open and close the valve**
- 🏠 **switch between present and away mode** (with the away volume limit)
- ⏸️ **pause leak detection** for a number of seconds (e.g. while filling the pool)
- 🔔 **read and acknowledge alarms** - with plain text instead of "A5"
- 📊 total water consumption, pressure, temperature, battery voltage, limits and a bunch of values nobody knows the meaning of

All of it locally. No cloud, no app, no account.

## ⚠️ Read this first

This adapter controls the **main shut-off valve of your water supply**. Please keep that in mind:

- Closing the valve cuts the water to the whole house. Opening it while there is a leak... you get the idea.
- Pausing leak detection means **no leak protection** for that time. Use it only when you are around.
- Away mode closes the valve as soon as more than the away limit is drawn. Somebody taking a shower while you are "away" will have a short shower. 🚿
- The protocol was reverse engineered from the service interface. It works for me, but there is no documentation from SYR and some values are still a mystery (see below).
- If you are unsure, enable the **read-only mode** in the adapter settings. Then the adapter only reads and never switches anything.

Use at your own risk. I'm not affiliated with SYR / Hans Sasserath GmbH & Co. KG. "SYR" and "SAFE-T connect" are their trademarks.

## Hardware

The SAFE-T connect has an RS485 service interface. You can connect to it in two ways:

### Option 1: RS485 adapter on the ioBroker host

Connect a USB-to-RS485 adapter to the service interface and plug it into the machine running ioBroker. I use a Waveshare USB adapter on a Raspberry Pi.

| Setting | Value |
| --- | --- |
| Baud rate | 19200 |
| Data bits / parity / stop bits | 8 / none / 1 |

#### The cable ☎️

The service interface is an **RJ10 jack (4P4C)** - the same plug as on the curly cord between an old telephone and its handset (German: Telefonhörerkabel). So dig out an old phone cord, cut off one end, and you have your cable.

| Pin | Usual colour | Use |
| --- | --- | --- |
| 1 | black | not used |
| 2 | red | RS485 A/B |
| 3 | green | RS485 B/A |
| 4 | yellow | not used |

The RS485 link is on **pins 2 and 3** - the two middle wires, red and green on most cables. Colours are not a standard though, so check with a multimeter which wire goes to which pin before you trust them.

Connect pin 2 and pin 3 to A and B of your RS485 adapter. If the adapter gets no answer, swap A and B - nothing gets damaged, it just doesn't talk the wrong way round. 😉

Pins 1 and 4: I don't know what's on them and I left them unconnected. **Never** connect them to your adapter without measuring first - if one of them carries a supply voltage, you don't want it on your adapter's ground or data lines.

**Ground:** my setup runs without a ground wire, only A and B. RS485 is differential, so that usually works on a short cable. Strictly speaking, the receivers need both sides to stay within a few volts of each other (about −7 V to +12 V common mode), and a ground wire is the clean way to guarantee that. Since I don't know if the jack has a ground pin at all, my advice is: leave it at A and B as long as it runs reliably. If you see garbled replies or the connection drops now and then, first find out with a multimeter whether pin 1 or 4 is the device's ground, and only then connect it to the GND of your adapter.

USB adapters may change their name (`/dev/ttyUSB0` → `/dev/ttyUSB1`) after a reboot. Use the stable `/dev/serial/by-id/...` path (the settings page offers it in the drop-down) or a udev rule with a symlink, e.g. `/etc/udev/rules.d/99-usb-serial.rules`:

```text
SUBSYSTEM=="tty", ATTRS{idVendor}=="1a86", ATTRS{idProduct}=="55d5", ATTRS{serial}=="<your adapter serial>", ENV{ID_USB_INTERFACE_NUM}=="02", SYMLINK+="ttySYR"
```

(`idVendor`, `idProduct`, `serial` and the interface number depend on your adapter - check with `udevadm info -a -n /dev/ttyUSB0`.) Then use `/dev/ttySYR` in the settings.

The ioBroker user needs access to the port: `sudo usermod -a -G dialout iobroker`

### Option 2: serial-to-network bridge (TCP)

If your ioBroker runs somewhere else, put an RS485-to-Ethernet/WiFi converter next to the device (or a small Linux box with `ser2net`). The bridge must work in **TCP server** mode and pass the serial data through unchanged (raw, no Modbus conversion, serial side 19200 8N1). In the adapter, choose *TCP* and enter IP address and port of the bridge.

Credit where credit is due: the TCP idea comes from the Node-RED flow posted in the ioBroker forum thread [Leckagesensor SYR Safe-T Connect - how to get it smart](https://forum.iobroker.net/post/1232379).

## Installation

Until the adapter is in the official repository: in ioBroker Admin go to *Adapters*, click the GitHub icon (*Install from custom URL*), choose *Custom* and enter

```text
https://github.com/Kachel86/SYR_SafeT_Connect
```

Then add an instance and open its settings.

## Configuration

| Setting | Default | Description |
| --- | --- | --- |
| Connection type | Serial | Serial port on this host or TCP bridge |
| Serial port | - | e.g. `/dev/serial/by-id/usb-...` or your udev symlink |
| Baud rate | 19200 | Don't change it for the SAFE-T connect |
| IP address / port | - / 500 | Only for TCP: address of the bridge |
| Read-only mode | off | Ignore all commands, only read values |
| Poll interval | 30 s | Time between two reads of all values |
| Minimum time between temperature updates | 120 s | The temperature reading jitters, so it is published at most this often |
| Wait for the internet module at start | 220 s | See below |
| Keep free from / until | 180 / 210 s | See below |

### Why the adapter waits at start (the internet module)

The SAFE-T connect has an internet module which asks the device for its status roughly **every 3 min 14 s** - even with the network cable unplugged:

```text
1:setADM(1)  ->  SERVICE
1:getTYP     ->  1
1:clrADM     ->  ADMIN RESET
```

If the adapter talks at the same time, both get garbage. So the adapter listens for the module's `ADMIN RESET` and then keeps the time slot from 180 s to 210 s after it free - that's when the module comes back. At start it waits up to 220 s for the module. If it never shows up, the adapter assumes there is no module and starts anyway. If the module interrupts a poll anyway, the adapter aborts the poll, resyncs and tries again later. No harm done.

That's also why the first values can take a few minutes after the adapter starts. ☕

## States

| State | Type | Writable | Description |
| --- | --- | --- | --- |
| `info.connection` | boolean | | Device answers |
| `info.serialNumber` | string | | Serial number |
| `info.firmware` | string | | Product name / firmware, e.g. `Safe-T+ V2.00e` |
| `info.productCode` | string | | Product code |
| `valve.open` | boolean | ✅ | `true` = open, `false` = closed |
| `alarm.code` | string | | Current alarm, `FF` = no alarm |
| `alarm.active` | boolean | | An alarm is active |
| `alarm.text` | string | | Alarm in plain text |
| `alarm.history` | string | | Last alarms as reported by the device |
| `alarm.acknowledge` | boolean (button) | ✅ | Write `true` to acknowledge the alarm |
| `water.total` | number (l) | | Total water consumption |
| `water.sinceOpening` | number (ml) | | Volume since the valve was opened last |
| `water.pressure` | number (bar) | | Water pressure |
| `water.temperature` | number (°C) | | Water temperature |
| `battery.voltage` | number (V) | | Battery voltage |
| `leakage.disableTimer` | number (s) | ✅ | Leak detection paused for x seconds, write `0` to enable it again |
| `leakage.timeLimit` | number (min) | ✅ | Time limit, 30 to 1500 min (0.5 to 25 h) in steps of 30 min |
| `mode.present` | boolean | ✅ | `true` = present, `false` = away |
| `mode.presentLimit` | number (l) | ✅ | Volume limit while present, 100 to 1500 l in steps of 50 l |
| `mode.awayLimit` | number (l) | ✅ | Volume limit while away, 10 to 100 l in steps of 10 l |
| `raw.*` | string | | Replies whose meaning is unknown - see below |

### Controlling the device

Write the state **without** acknowledge (`ack = false`) - from VIS, Blockly, a script or the object browser. The adapter sends the command in its next poll (usually within a second, unless the internet module's time slot is active) and confirms the new value with `ack = true` once the device reports it. The valve state is read twice before it is published, so it takes up to a minute until `valve.open` shows the new position.

```javascript
// close the valve
setState('syr-safet-connect.0.valve.open', false);
// away mode with 50 l limit
setState('syr-safet-connect.0.mode.awayLimit', 50);
setState('syr-safet-connect.0.mode.present', false);
// pause leak detection for 1 hour
setState('syr-safet-connect.0.leakage.disableTimer', 3600);
// allow 300 l while present
setState('syr-safet-connect.0.mode.presentLimit', 300);
// time limit 1.5 hours
setState('syr-safet-connect.0.leakage.timeLimit', 90);
```

If you write `mode.awayLimit` while the device is present, the value is only stored and used the next time you switch to away. If it is empty when you switch to away, 30 l are used.

The ranges are the ones from the SYR operating manual. Values in between are rounded up to the next step (e.g. 260 l → 300 l), values outside the range are ignored with a warning in the log. The manual also allows switching the time limit and the away limit *off* - the adapter can't do that (yet), because I don't know how the device expects "off" and I didn't want to find out by accident. 🙈

### Alarms

| Code | Meaning |
| --- | --- |
| A0 | Very small leakage detected by the pressure sensor |
| A1 | Motor defect - check end switch and motor, contact SYR |
| A2 | No turbine signal within 30 days |
| A3 | Volume limit (present) exceeded |
| A4 | Flow leakage - more than 3500 l/h for 1 min |
| A5 | Volume limit (away) exceeded |
| A6 | Leakage detected by the floor sensor |
| A7 | Leakage detected at input IN2 |
| A9 | Time limit exceeded |
| FF | No alarm |

## What I know about the protocol (and what I don't)

Every command is sent as `CR LF ESC "1:" <command> CR LF`, the reply is one line ending with `CR`. Before reading or writing, the device must be in admin mode (`setADM(2)f`, reply `FACTORY`), and afterwards released again (`clrADM`, reply `ADMIN RESET`).

| Command | Reply | Meaning |
| --- | --- | --- |
| `getAB` | `1` / `2` | Valve open / closed |
| `setAB1` / `setAB2` | `ok` | Open / close the valve |
| `getALA` | `FF`, `A0`...`A9` | Current alarm |
| `clrALA` | `ok` | Acknowledge alarm (admin mode) |
| `getALM` | `Alarms: ->A9 A3 ...` | Alarm history |
| `getAVO` | ml | Volume since the valve was opened last |
| `getBAR` | mbar | Pressure |
| `getBAT` | `6,12 4,38 3,90` | Battery voltage - only the first value is used, the others: no idea |
| `getCEL` | °C × 10 | Water temperature |
| `getCNO` | text | Product code |
| `getLE` / `setLEx` | × 50 l | Volume limit while present |
| `getSRN` | text | Serial number |
| `getT1` / `setT1x` | × 30 min | Time limit |
| `getTMP` / `setTMPx` | s | Leak detection paused for x seconds |
| `getUL` / `setULx` | 0 / x | 0 = present, x > 0 = away with limit x × 10 l |
| `getVER` | text | Product name / firmware |
| `getVOL` | `Vol[L]123456` | Total volume in liters |

And the mystery corner 🔍 - these are published as raw text in `raw.*`. If you know what they mean, please open an issue!

| Command | Typical reply | Guess |
| --- | --- | --- |
| `get71` | `0` | ? |
| `getBSI` | `2 (16 bar)` | pressure class of the device? |
| `getDMA` | `2` | ? |
| `getDOM` | `3 min` | ? |
| `getDRP` | `0` / `1` | ? |
| `getNPS` | increasing number | some counter |
| `getT2` | `1` | ? |
| `getTBS` | `1` | ? |
| `getTC` | `30` | ? |
| `getTO` | `30` | ? |
| `getTYP` | `1` | device type (the internet module asks for it) |
| `getUNI` | `0` | unit? |
| `getVLV` | `20` | ? |

The flow sensor is most likely a reed sensor (HSI Sensing PRX 1500), in case you wondered. 😉

## Migrating from the ioBroker script

If you used my JavaScript version before: stop the script, install the adapter, done. The states have new names:

| Script (`javascript.0.Watersupply.SYR_T_Connect.`) | Adapter (`syr-safet-connect.0.`) |
| --- | --- |
| `Valve_open` | `valve.open` |
| `ALA` (number, e.g. 255) | `alarm.code` (text, e.g. `FF`), `alarm.active`, `alarm.text` |
| `Alarm_acknowledge` | `alarm.acknowledge` |
| `Total_Water_usage` | `water.total` |
| `AVO` | `water.sinceOpening` |
| `BAR` | `water.pressure` |
| `Water_temperature` | `water.temperature` |
| `Battery_voltage` | `battery.voltage` |
| `Leackage_disabling_timer` | `leakage.disableTimer` |
| `Limit_Presence` | `mode.presentLimit` |
| `TimeLeackage` | `leakage.timeLimit` |
| `Presence_state` | `mode.present` |
| `Limit_Away` | `mode.awayLimit` |
| `SRN`, `VER`, `CNO` | `info.serialNumber`, `info.firmware`, `info.productCode` |
| everything else | `raw.*` |

Don't forget scripts, VIS views and history settings that use the old states. And never run script and adapter at the same time - they would fight over the serial port.

## Changelog

<!--
    Placeholder for the next version (at the beginning of the line):
    ### **WORK IN PROGRESS**
-->
### **WORK IN PROGRESS**

- (Kachel86) Initial release: serial and TCP connection, valve, present/away mode with volume limits, time limit, leak detection timer, alarm acknowledge

## License

MIT License

Copyright (c) 2026 Kachel86

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

Legally it's MIT. In spirit it's still beerware: if we meet some day and you think this adapter saved your basement, you can buy me a beer. 🍺 And if you improve something, please share it - open an issue or a pull request.

Kachel 2026
