'use strict';

const net = require('node:net');
const { SyrSimulator } = require('./simulator');

/** TCP server that behaves like a serial-to-network bridge with a SYR behind it. */
class FakeBridge {
    constructor() {
        this.sim = new SyrSimulator();
        this.sockets = new Set();
        this.connections = 0;
        this.server = net.createServer(socket => {
            this.connections++;
            this.sockets.add(socket);
            socket.on('close', () => this.sockets.delete(socket));
            socket.on('error', () => {});
            socket.on('data', data => {
                for (const reply of this.sim.feed(data)) {
                    // deliver in two TCP chunks to exercise the line buffer
                    const half = Math.ceil(reply.length / 2);
                    setTimeout(() => socket.write(reply.substring(0, half), 'latin1'), 2);
                    setTimeout(() => socket.write(reply.substring(half), 'latin1'), 4);
                }
            });
        });
    }

    /** @returns {Promise<number>} port */
    listen() {
        return new Promise(resolve => this.server.listen(0, '127.0.0.1', () => resolve(this.server.address().port)));
    }

    /** Line sent by the internet module (visible on the bus) */
    module(line) {
        for (const socket of this.sockets) {
            socket.write(`${line}\r\n`);
        }
    }

    dropConnections() {
        for (const socket of this.sockets) {
            socket.destroy();
        }
    }

    close() {
        this.dropConnections();
        return new Promise(resolve => this.server.close(() => resolve()));
    }
}

/**
 * Wait until a condition is true.
 *
 * @param {() => boolean} condition condition
 * @param {number} timeout ms
 * @param {string} what description for the error
 */
async function waitFor(condition, timeout, what) {
    const end = Date.now() + timeout;
    while (!condition()) {
        if (Date.now() > end) {
            throw new Error(`Timeout waiting for ${what}`);
        }
        await new Promise(r => setTimeout(r, 20));
    }
}

module.exports = { FakeBridge, waitFor };
