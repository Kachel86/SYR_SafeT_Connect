'use strict';

/*
 * Simulated SYR SAFE-T connect for tests.
 * Replies are based on values read from a real device.
 */

const FRAME = /\r\n\x1b1:([^\r\n]*)\r\n/g;

class SyrSimulator {
    constructor() {
        this.state = { AB: '1', ALA: 'FF', UL: '0', TMP: '0', LE: '5', T1: '2' };
        this.admin = false;
        this.received = []; // {cmd, admin}
        this.buffer = '';
        this.replies = {
            getSRN: 'TEST1234',
            getVER: 'Safe-T+ V2.00e',
            get71: '0',
            getALM: 'Alarms: ->A9 A3 A3 A0',
            getAVO: '1234',
            getBAR: '3500',
            getBAT: '6,12 4,38 3,90',
            getBSI: '2 (16 bar)',
            getCEL: '125',
            getCNO: 'PRODUCTCODE0001',
            getDMA: '2',
            getDOM: '3 min',
            getDRP: '0',
            getNPS: '657',
            getT2: '1',
            getTBS: '1',
            getTC: '30',
            getTO: '30',
            getTYP: '1',
            getUNI: '0',
            getVLV: '20',
            getVOL: 'Vol[L]595713',
        };
    }

    /**
     * Feed bytes written by the adapter; returns the reply lines (CR LF terminated).
     *
     * @param {Buffer|string} data bytes from the adapter
     * @returns {string[]} replies
     */
    feed(data) {
        this.buffer += Buffer.isBuffer(data) ? data.toString('latin1') : data;
        const out = [];
        let match;
        let consumed = 0;
        FRAME.lastIndex = 0;
        while ((match = FRAME.exec(this.buffer)) !== null) {
            consumed = FRAME.lastIndex;
            const reply = this.handle(match[1]);
            if (reply !== undefined) {
                out.push(`${reply}\r\n`);
            }
        }
        this.buffer = this.buffer.substring(consumed);
        return out;
    }

    handle(cmd) {
        this.received.push({ cmd, admin: this.admin });
        if (cmd === 'setADM(2)f') {
            this.admin = true;
            return 'FACTORY';
        }
        if (cmd === 'clrADM') {
            this.admin = false;
            return 'ADMIN RESET';
        }
        if (cmd === 'getAB') {
            return this.state.AB;
        }
        if (cmd === 'getALA') {
            return this.state.ALA;
        }
        if (cmd === 'getUL') {
            return this.state.UL;
        }
        if (cmd === 'getTMP') {
            return this.state.TMP;
        }
        if (cmd === 'getLE') {
            return this.state.LE;
        }
        if (cmd === 'getT1') {
            return this.state.T1;
        }
        if (cmd.startsWith('setLE')) {
            this.state.LE = cmd.substring(5);
            return 'ok';
        }
        if (cmd.startsWith('setT1')) {
            this.state.T1 = cmd.substring(5);
            return 'ok';
        }
        if (cmd === 'setAB1' || cmd === 'setAB2') {
            this.state.AB = cmd.substring(5);
            return 'ok';
        }
        if (cmd === 'clrALA') {
            if (!this.admin) {
                return 'ERROR';
            }
            this.state.ALA = 'FF';
            return 'ok';
        }
        if (cmd.startsWith('setTMP')) {
            this.state.TMP = cmd.substring(6);
            return 'ok';
        }
        if (cmd.startsWith('setUL')) {
            this.state.UL = cmd.substring(5);
            return 'ok';
        }
        return this.replies[cmd];
    }

    /** Commands that are not polled (set/clr except admin handling). */
    writes() {
        return this.received.filter(r => !r.cmd.startsWith('get') && r.cmd !== 'setADM(2)f' && r.cmd !== 'clrADM');
    }
}

module.exports = { SyrSimulator };
