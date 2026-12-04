'use strict';

/** Virtual clock so that minutes of device communication run in milliseconds. */
class FakeClock {
    constructor() {
        this.time = 0;
        this.timers = [];
        this.nextId = 1;
    }

    get api() {
        return {
            setTimeout: (cb, ms) => this._add(cb, ms, false),
            clearTimeout: id => this._remove(id),
            setInterval: (cb, ms) => this._add(cb, ms, true),
            clearInterval: id => this._remove(id),
            now: () => this.time,
        };
    }

    _add(cb, ms, repeat) {
        const timer = { id: this.nextId++, at: this.time + ms, ms, cb, repeat };
        this.timers.push(timer);
        return timer.id;
    }

    _remove(id) {
        this.timers = this.timers.filter(t => t.id !== id);
    }

    /** @param {number} ms milliseconds to advance */
    advance(ms) {
        const end = this.time + ms;
        for (;;) {
            this.timers.sort((a, b) => a.at - b.at || a.id - b.id);
            const timer = this.timers[0];
            if (!timer || timer.at > end) {
                break;
            }
            this.time = timer.at;
            if (timer.repeat) {
                timer.at += timer.ms;
            } else {
                this.timers.shift();
            }
            timer.cb();
        }
        this.time = end;
    }
}

module.exports = { FakeClock };
