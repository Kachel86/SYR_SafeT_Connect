'use strict';

/*
 * Minimal stand-in for @iobroker/adapter-core so main.js can be tested without a js-controller.
 * Only the parts of the adapter API used by main.js are implemented.
 */

const EventEmitter = require('node:events');

class FakeAdapter extends EventEmitter {
    constructor(options) {
        super();
        this.name = options.name;
        this.namespace = `${options.name}.0`;
        this.config = { ...FakeAdapter.nextConfig };
        this.objects = {};
        this.states = {};
        this.subscriptions = [];
        this.logs = [];
        this.timeouts = new Set();
        this.intervals = new Set();
        this.log = {};
        for (const level of ['silly', 'debug', 'info', 'warn', 'error']) {
            this.log[level] = msg => this.logs.push([level, msg]);
        }
        FakeAdapter.last = this;
        setImmediate(() => this.emit('ready'));
    }

    _full(id) {
        return id.startsWith(`${this.namespace}.`) ? id : `${this.namespace}.${id}`;
    }

    setState(id, val, ack) {
        const state = val !== null && typeof val === 'object' && 'val' in val ? { ...val } : { val, ack: !!ack };
        state.ts = Date.now();
        this.states[this._full(id)] = state;
        return Promise.resolve();
    }

    setStateAsync(id, val, ack) {
        return this.setState(id, val, ack);
    }

    async getStateAsync(id) {
        return this.states[this._full(id)] || null;
    }

    async extendObjectAsync(id, obj) {
        const full = this._full(id);
        this.objects[full] = { ...(this.objects[full] || {}), ...obj, common: { ...((this.objects[full] || {}).common || {}), ...obj.common } };
    }

    subscribeStates(pattern) {
        this.subscriptions.push(this._full(pattern));
    }

    sendTo(to, command, message, callback) {
        if (typeof callback === 'function') {
            callback(message);
        } else {
            this.sentMessages = [...(this.sentMessages || []), { to, command, message }];
        }
    }

    setTimeout(cb, ms) {
        const handle = setTimeout(() => {
            this.timeouts.delete(handle);
            cb();
        }, ms);
        this.timeouts.add(handle);
        return handle;
    }

    clearTimeout(handle) {
        clearTimeout(handle);
        this.timeouts.delete(handle);
    }

    setInterval(cb, ms) {
        const handle = setInterval(cb, ms);
        this.intervals.add(handle);
        return handle;
    }

    clearInterval(handle) {
        clearInterval(handle);
        this.intervals.delete(handle);
    }

    /** Simulate a user/script writing a state (ack=false). */
    userWrite(id, val) {
        const full = this._full(id);
        const state = { val, ack: false, ts: Date.now() };
        this.states[full] = state;
        if (this.subscriptions.includes(full)) {
            this.emit('stateChange', full, state);
        }
    }

    /** Simulate the js-controller stopping the adapter. */
    stop() {
        return new Promise(resolve => {
            this.emit('unload', () => {
                for (const t of this.timeouts) {
                    clearTimeout(t);
                }
                for (const i of this.intervals) {
                    clearInterval(i);
                }
                resolve();
            });
        });
    }
}

FakeAdapter.nextConfig = {};

module.exports = { Adapter: FakeAdapter };
