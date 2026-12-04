'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const EventEmitter = require('node:events');
const { SyrProtocol, buildCommand, awayLimitToUL, presentLimitToLE, timeLimitToT1, parseBool, POLL_COMMANDS } = require('../../lib/protocol');
const { SyrSimulator } = require('../lib/simulator');
const { FakeClock } = require('../lib/clock');

/** Transport talking to the simulator through the fake clock. */
class SimTransport extends EventEmitter {
    constructor(sim, clock, { chunked = false } = {}) {
        super();
        this.sim = sim;
        this.clock = clock;
        this.connected = true;
        this.chunked = chunked;
    }

    write(buf) {
        for (const reply of this.sim.feed(buf)) {
            this.clock.api.setTimeout(() => {
                if (this.chunked) {
                    for (const ch of reply) {
                        this.emit('data', Buffer.from(ch, 'latin1'));
                    }
                } else {
                    this.emit('data', Buffer.from(reply, 'latin1'));
                }
            }, 20);
        }
    }

    /** Line from the internet module (only visible on the bus) */
    module(line) {
        this.emit('data', Buffer.from(`${line}\r\n`, 'latin1'));
    }

    disconnect() {
        this.connected = false;
        this.emit('disconnected');
    }
}

function setup(options = {}) {
    const clock = new FakeClock();
    const sim = new SyrSimulator();
    const transport = new SimTransport(sim, clock, options);
    const logs = [];
    const log = {};
    for (const level of ['debug', 'info', 'warn', 'error']) {
        log[level] = msg => logs.push([level, msg]);
    }
    const protocol = new SyrProtocol({ timers: clock.api, log, config: options.config });
    const values = {};
    const alive = [];
    protocol.on('value', (id, val) => (values[id] = val));
    protocol.on('alive', a => alive.push(a));
    protocol.attach(transport);
    protocol.start();
    return { clock, sim, transport, protocol, values, logs, alive, warnings: () => logs.filter(l => l[0] === 'warn').map(l => l[1]) };
}

test('frames commands correctly', () => {
    assert.strictEqual(buildCommand('getAB').toString('hex'), '0d0a1b313a' + Buffer.from('getAB').toString('hex') + '0d0a');
});

test('helpers validate input', () => {
    assert.strictEqual(awayLimitToUL(30), 3);
    assert.strictEqual(awayLimitToUL(100), 10);
    assert.strictEqual(awayLimitToUL(45), 5);
    assert.strictEqual(awayLimitToUL(0), null);
    assert.strictEqual(awayLimitToUL(110), null, 'SYR manual: away limit max. 100 l');
    assert.strictEqual(presentLimitToLE(250), 5);
    assert.strictEqual(presentLimitToLE(260), 6);
    assert.strictEqual(presentLimitToLE(100), 2);
    assert.strictEqual(presentLimitToLE(1500), 30);
    assert.strictEqual(presentLimitToLE(50), null);
    assert.strictEqual(presentLimitToLE(1550), null);
    assert.strictEqual(presentLimitToLE(''), null);
    assert.strictEqual(timeLimitToT1(60), 2);
    assert.strictEqual(timeLimitToT1(45), 2);
    assert.strictEqual(timeLimitToT1(1500), 50);
    assert.strictEqual(timeLimitToT1(20), null);
    assert.strictEqual(timeLimitToT1(1530), null);
    assert.strictEqual(awayLimitToUL(null), null);
    assert.strictEqual(awayLimitToUL('abc'), null);
    assert.strictEqual(parseBool('true'), true);
    assert.strictEqual(parseBool(0), false);
    assert.strictEqual(parseBool('garbage'), null);
});

test('waits for the internet module at start and polls after its ADMIN RESET', () => {
    const t = setup();
    t.clock.advance(200 * 1000);
    assert.strictEqual(t.sim.received.length, 0, 'sent during start wait');
    t.transport.module('ADMIN RESET');
    t.clock.advance(31 * 1000);
    const cmds = t.sim.received.map(r => r.cmd);
    assert.deepStrictEqual(cmds, POLL_COMMANDS, 'one full cycle');
});

test('polls after the start wait if the internet module is not connected', () => {
    const t = setup();
    t.clock.advance(219 * 1000);
    assert.strictEqual(t.sim.received.length, 0);
    t.clock.advance(2 * 1000);
    assert.strictEqual(t.sim.received[0].cmd, 'setADM(2)f');
});

test('publishes parsed values (double-read values after the second cycle)', () => {
    const t = setup();
    t.transport.module('ADMIN RESET');
    t.clock.advance(31 * 1000);
    assert.strictEqual(t.values['water.total'], undefined, 'total volume needs two equal reads');
    assert.strictEqual(t.values['water.temperature'], 12.5, 'temperature is published at once');
    t.clock.advance(30 * 1000);
    assert.deepStrictEqual(
        {
            serial: t.values['info.serialNumber'],
            fw: t.values['info.firmware'],
            valve: t.values['valve.open'],
            code: t.values['alarm.code'],
            active: t.values['alarm.active'],
            text: t.values['alarm.text'],
            total: t.values['water.total'],
            since: t.values['water.sinceOpening'],
            bar: t.values['water.pressure'],
            temp: t.values['water.temperature'],
            bat: t.values['battery.voltage'],
            present: t.values['mode.present'],
            presentLimit: t.values['mode.presentLimit'],
            timeLimit: t.values['leakage.timeLimit'],
            timer: t.values['leakage.disableTimer'],
            bsi: t.values['raw.BSI'],
            dom: t.values['raw.DOM'],
        },
        {
            serial: 'TEST1234',
            fw: 'Safe-T+ V2.00e',
            valve: true,
            code: 'FF',
            active: false,
            text: 'No alarm',
            total: 595713,
            since: 1234,
            bar: 3.5,
            temp: 12.5,
            bat: 6.12,
            present: true,
            presentLimit: 250,
            timeLimit: 60,
            timer: 0,
            bsi: '2 (16 bar)',
            dom: '3 min',
        },
    );
    assert.strictEqual(t.values['mode.awayLimit'], undefined, 'no away limit while present');
    assert.deepStrictEqual(t.alive, [true]);
    assert.deepStrictEqual(t.warnings(), []);
});

test('works when replies arrive byte by byte', () => {
    const t = setup({ chunked: true });
    t.transport.module('ADMIN RESET');
    t.clock.advance(61 * 1000);
    assert.strictEqual(t.values['water.total'], 595713);
    assert.deepStrictEqual(t.warnings(), []);
});

test('sends commands in admin mode and validates input', () => {
    const t = setup();
    t.transport.module('ADMIN RESET');
    t.clock.advance(61 * 1000);
    const before = t.sim.received.length;
    t.sim.state.ALA = 'A5';
    t.protocol.setValve(false);
    t.protocol.setDisableTimer(60);
    assert.strictEqual(t.protocol.setAway(45), 50);
    t.protocol.acknowledgeAlarm();
    assert.strictEqual(t.protocol.setPresentLimit(260), 300);
    assert.strictEqual(t.protocol.setTimeLimit(90), 90);
    assert.throws(() => t.protocol.setValve('garbage'));
    assert.throws(() => t.protocol.setPresentLimit(2000));
    assert.throws(() => t.protocol.setTimeLimit(10));
    assert.throws(() => t.protocol.setAway(150));
    assert.throws(() => t.protocol.setDisableTimer(-5));
    assert.throws(() => t.protocol.setDisableTimer(1.5));
    assert.throws(() => t.protocol.setDisableTimer(''));
    assert.throws(() => t.protocol.setAway(500));
    t.clock.advance(3 * 1000); // sent at once, not after the poll interval
    const sent = t.sim.received.slice(before).filter(r => r.cmd.startsWith('set') && r.cmd !== 'setADM(2)f');
    sent.push(...t.sim.received.slice(before).filter(r => r.cmd === 'clrALA'));
    assert.deepStrictEqual(
        sent.map(r => `${r.cmd}${r.admin ? '' : ' (NOT admin)'}`),
        ['setAB2', 'setTMP60', 'setUL5', 'setLE6', 'setT13', 'clrALA'],
    );
    assert.strictEqual(t.sim.received[t.sim.received.length - 1].cmd, 'clrADM');
    t.clock.advance(60 * 1000);
    assert.strictEqual(t.values['valve.open'], false);
    assert.strictEqual(t.values['leakage.disableTimer'], 60);
    assert.strictEqual(t.values['mode.present'], false);
    assert.strictEqual(t.values['mode.awayLimit'], 50);
    assert.strictEqual(t.values['alarm.code'], 'FF');
    assert.strictEqual(t.values['mode.presentLimit'], 300);
    assert.strictEqual(t.values['leakage.timeLimit'], 90);
});

test('keeps the time slot of the internet module free', () => {
    const t = setup();
    t.transport.module('ADMIN RESET');
    const cycles = () => t.sim.received.filter(r => r.cmd === 'setADM(2)f').length;
    t.clock.advance(180.5 * 1000);
    const before = cycles();
    t.clock.advance(29 * 1000); // 180.5 .. 209.5 s after the module
    assert.strictEqual(cycles(), before, 'polled inside the window');
    t.clock.advance(2 * 1000); // 211.5 s
    assert.strictEqual(cycles(), before + 1, 'no poll after the window');
});

test('aborts when the internet module interrupts and recovers', () => {
    const t = setup();
    t.transport.module('ADMIN RESET');
    t.clock.advance(61 * 1000);
    t.sim.replies.getBSI = '1:getTYP';
    const before = t.sim.received.length;
    t.clock.advance(30 * 1000);
    const cycle = t.sim.received.slice(before).map(r => r.cmd);
    assert.strictEqual(cycle[cycle.length - 1], 'getBSI', 'cycle not aborted');
    t.sim.replies.getBSI = '2 (16 bar)';
    t.clock.advance(30 * 1000);
    assert.strictEqual(t.sim.received[t.sim.received.length - 1].cmd, 'clrADM', 'not recovered');
    assert.ok(t.warnings().some(w => w.includes('Strange reply "1:getTYP"')));
});

test('resyncs the time slot on an unexpected ADMIN RESET', () => {
    const t = setup();
    t.transport.module('ADMIN RESET');
    t.clock.advance(61 * 1000);
    t.sim.replies.getCEL = 'ADMIN RESET';
    t.clock.advance(30 * 1000);
    assert.ok(t.warnings().some(w => w.includes('Unexpected ADMIN RESET after getCEL')));
    assert.ok(t.protocol.timeSinceAvoid < 30);
});

test('temperature: no double read, at most every temperatureInterval seconds, range checked', () => {
    const t = setup();
    const writes = [];
    t.protocol.on('value', (id, val) => id === 'water.temperature' && writes.push([t.clock.time, val]));
    t.transport.module('ADMIN RESET');
    t.clock.advance(31 * 1000);
    let n = 0;
    const jitter = t.clock.api.setInterval(() => (t.sim.replies.getCEL = String(120 + (n++ % 3) * 5)), 30000);
    t.clock.advance(400 * 1000);
    t.clock.api.clearInterval(jitter);
    const gaps = writes.slice(1).map((w, i) => (w[0] - writes[i][0]) / 1000);
    assert.ok(writes.length >= 3, `only ${writes.length} temperature writes`);
    assert.ok(gaps.every(g => g >= 120 && g <= 160), `gaps ${gaps}`);
    t.sim.replies.getCEL = '999';
    const before = writes.length;
    t.clock.advance(300 * 1000);
    assert.strictEqual(writes.length, before, 'out of range temperature published');
});

test('connection state: lost on disconnect and when the device stops answering', () => {
    const t = setup();
    t.transport.module('ADMIN RESET');
    t.clock.advance(31 * 1000);
    assert.deepStrictEqual(t.alive, [true]);
    t.transport.disconnect();
    assert.deepStrictEqual(t.alive, [true, false]);
    t.transport.connected = true;
    t.clock.advance(31 * 1000);
    assert.deepStrictEqual(t.alive, [true, false, true]);
    // device silent
    t.transport.write = () => {};
    t.clock.advance(150 * 1000);
    assert.deepStrictEqual(t.alive, [true, false, true, false]);
});

test('an ERROR reply to a command is reported', () => {
    const t = setup();
    const results = [];
    t.protocol.on('commandResult', (cmd, reply) => results.push([cmd, reply]));
    t.transport.module('ADMIN RESET');
    t.clock.advance(31 * 1000);
    t.sim.handle = (orig => cmd => (cmd === 'setAB2' ? 'ERROR' : orig.call(t.sim, cmd)))(t.sim.handle);
    t.protocol.setValve(false);
    t.protocol.setDisableTimer(0);
    t.clock.advance(2 * 1000);
    assert.deepStrictEqual(results[0], ['setAB2', 'ERROR']);
    t.clock.advance(30 * 1000);
    assert.ok(results.some(r => r[0] === 'setTMP0' && r[1] === 'ok'), 'next command not sent after the error');
});
