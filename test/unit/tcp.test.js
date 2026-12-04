'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { SyrProtocol } = require('../../lib/protocol');
const { TcpTransport } = require('../../lib/transports');
const { FakeBridge, waitFor } = require('../lib/bridge');

test('TCP bridge: polls, sends commands and reconnects after the connection drops', async () => {
    const bridge = new FakeBridge();
    const port = await bridge.listen();
    const transport = new TcpTransport({ host: '127.0.0.1', port, reconnectDelay: 0.2 });
    const protocol = new SyrProtocol({ config: { startupWait: 0, pollInterval: 1, avoidStart: 1000, avoidEnd: 1001, commandDelay: 1 } });
    const values = {};
    protocol.on('value', (id, val) => (values[id] = val));
    protocol.attach(transport);
    try {
        transport.open();
        protocol.start();

        await waitFor(() => values['water.total'] === 595713, 6000, 'values over TCP');
        assert.strictEqual(values['valve.open'], true);
        assert.strictEqual(protocol.alive, true);

        // internet module chatter on the bus is ignored
        bridge.module('1:getTYP');

        protocol.setValve(false);
        await waitFor(() => values['valve.open'] === false, 6000, 'valve closed');
        assert.ok(bridge.sim.writes().every(w => w.admin), 'command outside admin mode');

        bridge.dropConnections();
        await waitFor(() => !transport.connected, 6000, 'disconnect');
        assert.strictEqual(protocol.alive, false);
        const cyclesBefore = bridge.sim.received.filter(r => r.cmd === 'clrADM').length;
        await waitFor(() => transport.connected, 6000, 'reconnect');
        await waitFor(() => bridge.sim.received.filter(r => r.cmd === 'clrADM').length > cyclesBefore, 8000, 'poll after reconnect');
        assert.strictEqual(bridge.connections, 2);
        await waitFor(() => protocol.alive, 6000, 'alive again');
    } finally {
        protocol.stop();
        transport.close();
        await bridge.close();
    }
});

test('TCP bridge: unreachable host is retried quietly', async () => {
    const warnings = [];
    const debug = [];
    const log = { debug: m => debug.push(m), info() {}, warn: m => warnings.push(m), error() {} };
    const bridge = new FakeBridge();
    const port = await bridge.listen();
    await bridge.close(); // nothing listens on that port any more
    const transport = new TcpTransport({ host: '127.0.0.1', port, reconnectDelay: 0.1, log });
    transport.open();
    await waitFor(() => debug.length >= 2, 6000, 'retries');
    transport.close();
    assert.strictEqual(warnings.length, 1, 'only the first failure is a warning');
    assert.match(warnings[0], /retrying every 0.1 s/);
});
