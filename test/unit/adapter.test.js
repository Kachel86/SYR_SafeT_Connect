'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');
const path = require('node:path');
const { FakeBridge, waitFor } = require('../lib/bridge');

// Replace @iobroker/adapter-core with the fake for this test file
const fakeCorePath = path.join(__dirname, '../lib/fakeAdapterCore.js');
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
    if (request === '@iobroker/adapter-core') {
        return fakeCorePath;
    }
    return origResolve.call(this, request, ...rest);
};
const { Adapter } = require(fakeCorePath);
const createAdapter = require('../../main.js');

const TEST_TIMING = { startupWait: 0, pollInterval: 1, avoidStart: 1000, avoidEnd: 1001 };

async function startAdapter(config) {
    Adapter.nextConfig = config;
    const adapter = createAdapter();
    await new Promise(r => adapter.once('ready', () => setImmediate(r)));
    await waitFor(() => adapter.protocol || adapter.logs.some(l => l[0] === 'error'), 6000, 'adapter start');
    return adapter;
}

const val = (adapter, id) => (adapter.states[`${adapter.namespace}.${id}`] || {}).val;
const ack = (adapter, id) => (adapter.states[`${adapter.namespace}.${id}`] || {}).ack;

test('adapter via TCP: objects, values, commands, connection state', async () => {
    const bridge = new FakeBridge();
    const port = await bridge.listen();
    const adapter = await startAdapter({ connectionType: 'tcp', tcpHost: '127.0.0.1', tcpPort: port, ...TEST_TIMING, temperatureInterval: 120, readOnly: false });
    try {
        // objects
        const obj = id => adapter.objects[`${adapter.namespace}.${id}`];
        assert.strictEqual(obj('valve').type, 'channel');
        assert.strictEqual(obj('valve.open').common.write, true);
        assert.strictEqual(obj('water.total').common.write, false);
        assert.strictEqual(obj('water.temperature').common.unit, '°C');
        assert.strictEqual(obj('raw.BSI').common.type, 'string');
        assert.deepStrictEqual(
            adapter.subscriptions.map(s => s.replace(`${adapter.namespace}.`, '')).sort(),
            ['alarm.acknowledge', 'leakage.disableTimer', 'leakage.timeLimit', 'mode.awayLimit', 'mode.present', 'mode.presentLimit', 'valve.open'],
        );

        await waitFor(() => val(adapter, 'water.total') === 595713, 6000, 'values');
        assert.strictEqual(val(adapter, 'info.connection'), true);
        assert.strictEqual(ack(adapter, 'water.total'), true);
        assert.strictEqual(val(adapter, 'alarm.text'), 'No alarm');
        assert.strictEqual(val(adapter, 'mode.present'), true);

        // valve
        adapter.userWrite('valve.open', false);
        await waitFor(() => val(adapter, 'valve.open') === false && ack(adapter, 'valve.open'), 6000, 'valve closed');

        // timer
        adapter.userWrite('leakage.disableTimer', 60);
        await waitFor(() => val(adapter, 'leakage.disableTimer') === 60 && ack(adapter, 'leakage.disableTimer'), 6000, 'timer');

        // away without stored limit -> 30 l, then change limit while away, then present
        adapter.userWrite('mode.present', false);
        await waitFor(() => val(adapter, 'mode.awayLimit') === 30 && ack(adapter, 'mode.awayLimit'), 6000, 'away 30 l');
        assert.ok(adapter.logs.some(l => l[0] === 'warn' && l[1].includes('using 30 l')));
        adapter.userWrite('mode.awayLimit', 80);
        await waitFor(() => val(adapter, 'mode.awayLimit') === 80 && ack(adapter, 'mode.awayLimit'), 6000, 'away 80 l');
        adapter.userWrite('mode.awayLimit', 150); // above the 100 l of the SYR manual
        await new Promise(r => setTimeout(r, 1500));
        assert.strictEqual(bridge.sim.state.UL, '8', 'away limit above 100 l sent');
        adapter.userWrite('mode.present', true);
        await waitFor(() => val(adapter, 'mode.present') === true && ack(adapter, 'mode.present'), 6000, 'present');
        adapter.userWrite('mode.awayLimit', 50); // stored only
        await new Promise(r => setTimeout(r, 1500));
        assert.strictEqual(bridge.sim.state.UL, '0', 'limit sent while present');

        // present limit and time limit
        assert.strictEqual(obj('mode.presentLimit').common.write, true);
        assert.strictEqual(obj('leakage.presenceLimit'), undefined);
        assert.strictEqual(val(adapter, 'mode.presentLimit'), 250);
        adapter.userWrite('mode.presentLimit', 300);
        await waitFor(() => val(adapter, 'mode.presentLimit') === 300 && ack(adapter, 'mode.presentLimit'), 6000, 'present limit 300 l');
        adapter.userWrite('leakage.timeLimit', 90);
        await waitFor(() => val(adapter, 'leakage.timeLimit') === 90 && ack(adapter, 'leakage.timeLimit'), 6000, 'time limit 90 min');

        // alarm acknowledge
        bridge.sim.state.ALA = 'A0';
        await waitFor(() => val(adapter, 'alarm.active') === true, 6000, 'alarm');
        assert.strictEqual(val(adapter, 'alarm.text'), 'A0: Very small leakage detected by the pressure sensor');
        adapter.userWrite('alarm.acknowledge', true);
        await waitFor(() => val(adapter, 'alarm.acknowledge') === false && ack(adapter, 'alarm.acknowledge'), 6000, 'button reset');
        await waitFor(() => val(adapter, 'alarm.code') === 'FF', 6000, 'alarm cleared');

        // invalid input is ignored with a warning
        const sentBefore = bridge.sim.writes().length;
        adapter.userWrite('leakage.disableTimer', -1);
        adapter.userWrite('valve.open', 'maybe');
        adapter.userWrite('mode.awayLimit', 999);
        adapter.userWrite('mode.presentLimit', 2000);
        adapter.userWrite('leakage.timeLimit', 5);
        await new Promise(r => setTimeout(r, 1500));
        assert.strictEqual(bridge.sim.writes().length, sentBefore, 'invalid command sent');
        assert.strictEqual(adapter.logs.filter(l => l[0] === 'warn' && /Invalid/.test(l[1])).length, 6);

        // every command went out in admin mode
        assert.deepStrictEqual(
            bridge.sim.writes().map(w => `${w.cmd}${w.admin ? '' : ' NOT ADMIN'}`),
            ['setAB2', 'setTMP60', 'setUL3', 'setUL8', 'setUL0', 'setLE6', 'setT13', 'clrALA'],
        );
        assert.deepStrictEqual(adapter.logs.filter(l => l[0] === 'error'), []);
    } finally {
        await adapter.stop();
        await bridge.close();
    }
    assert.strictEqual(adapter.transport.connected, false, 'transport not closed on unload');
});

test('adapter: read-only mode ignores commands', async () => {
    const bridge = new FakeBridge();
    const port = await bridge.listen();
    const adapter = await startAdapter({ connectionType: 'tcp', tcpHost: '127.0.0.1', tcpPort: port, ...TEST_TIMING, readOnly: true });
    try {
        await waitFor(() => val(adapter, 'valve.open') === true, 6000, 'values');
        adapter.userWrite('valve.open', false);
        await new Promise(r => setTimeout(r, 1500));
        assert.deepStrictEqual(bridge.sim.writes(), []);
        assert.ok(adapter.logs.some(l => l[0] === 'warn' && l[1].includes('Read-only mode')));
    } finally {
        await adapter.stop();
        await bridge.close();
    }
});

test('adapter: missing configuration is reported, no crash', async () => {
    const tcp = await startAdapter({ connectionType: 'tcp', tcpHost: '', tcpPort: 500 });
    assert.ok(tcp.logs.some(l => l[0] === 'error' && l[1].includes('TCP bridge')));
    await tcp.stop();
    const serial = await startAdapter({ connectionType: 'serial', serialPort: '' });
    assert.ok(serial.logs.some(l => l[0] === 'error' && l[1].includes('serial port')));
    await serial.stop();
});

test('adapter: serial port that cannot be opened is retried without crash', async () => {
    const adapter = await startAdapter({ connectionType: 'serial', serialPort: '/dev/does-not-exist', ...TEST_TIMING });
    await new Promise(r => setTimeout(r, 500));
    assert.strictEqual(val(adapter, 'info.connection'), false);
    // either the serialport module is missing (error) or opening failed (warning with retry)
    assert.ok(adapter.logs.some(l => (l[0] === 'warn' && l[1].includes('/dev/does-not-exist')) || (l[0] === 'error' && l[1].includes('serialport'))));
    await adapter.stop();
});
