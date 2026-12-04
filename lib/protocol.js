'use strict';

/*
 * Protocol of the SYR SAFE-T connect service interface.
 *
 * Every command is framed as  CR LF ESC "1:" <command> CR LF  and answered with one line terminated by CR.
 * The device has to be put into admin mode (setADM(2)f) before reading/writing and released (clrADM) afterwards.
 *
 * The internet module of the device talks to the same micro controller roughly every 3 min 14 s
 * (setADM(1) -> getTYP -> clrADM). To avoid collisions we sync to its "ADMIN RESET" and keep away from
 * the time slot in which it is expected again.
 *
 * This module has no ioBroker dependency so it can be tested on its own.
 */

const EventEmitter = require('node:events');

/** Commands polled in every cycle. Admin mode first, leave admin mode last. */
const POLL_COMMANDS = [
    'setADM(2)f', // admin mode - reply FACTORY
    'getSRN', // serial number
    'getVER', // product name / firmware, e.g. Safe-T+ V2.00e
    'get71', // ?
    'getAB', // valve: 1 = open, 2 = closed
    'getALA', // current alarm: FF = none, A0..A9
    'getALM', // alarm history
    'getAVO', // volume since the valve was opened last [ml]
    'getBAR', // pressure [mbar]
    'getBAT', // battery voltage, e.g. "6,12 4,38 3,90" - first value counts
    'getBSI', // e.g. "2 (16 bar)"
    'getCEL', // water temperature [°C * 10]
    'getCNO', // product code
    'getDMA', // ?
    'getDOM', // ? e.g. "3 min"
    'getDRP', // ?
    'getLE', // volume limit when present [multiples of 50 l], set with setLE<x>
    'getNPS', // ? increasing counter
    'getT1', // time limit [multiples of 30 min], set with setT1<x>
    'getT2', // ?
    'getTBS', // ?
    'getTC', // ?
    'getTMP', // leak detection disabled for x seconds
    'getTO', // ?
    'getTYP', // device type
    'getUL', // 0 = present, > 0 = away with limit of x * 10 l
    'getUNI', // ?
    'getVLV', // ?
    'getVOL', // total volume, e.g. "Vol[L]123456"
    'clrADM', // leave admin mode - reply ADMIN RESET
];

const NO_PARSE = new Set(['setADM(2)f', 'clrADM']);

/** Values whose meaning is unknown - published as raw text. */
const RAW_VALUES = ['71', 'BSI', 'DMA', 'DOM', 'DRP', 'NPS', 'T2', 'TBS', 'TC', 'TO', 'TYP', 'UNI', 'VLV'];

const ALARM_TEXT = {
    A0: 'A0: Very small leakage detected by the pressure sensor',
    A1: 'A1: Motor defect - check end switch and motor, contact SYR',
    A2: 'A2: No turbine signal within 30 days',
    A3: 'A3: Volume limit (present) exceeded',
    A4: 'A4: Flow leakage - more than 3500 l/h for 1 min',
    A5: 'A5: Volume limit (away) exceeded',
    A6: 'A6: Leakage detected by the floor sensor',
    A7: 'A7: Leakage detected at input IN2',
    A9: 'A9: Time limit exceeded',
    FF: 'No alarm',
};

const DEFAULTS = {
    pollInterval: 30, // s between two poll cycles
    temperatureInterval: 120, // s - minimum time between two temperature updates
    startupWait: 220, // s to wait for the internet module at start
    avoidStart: 180, // s after the module's ADMIN RESET - start of the window we keep free
    avoidEnd: 210, // s after the module's ADMIN RESET - end of that window
    commandDelay: 10, // ms between reply and next command
    maxCycleDuration: 10, // s - a cycle running longer is considered dead
};

const FRAME_START = Buffer.from('0D0A1B313A', 'hex');
const FRAME_END = Buffer.from('0D0A', 'hex');

/**
 * Frame a command for the device.
 *
 * @param {string} cmd command, e.g. "getAB"
 * @returns {Buffer} framed command
 */
function buildCommand(cmd) {
    return Buffer.concat([FRAME_START, Buffer.from(cmd, 'latin1'), FRAME_END]);
}

/**
 * Lenient boolean conversion for values written by users or other scripts.
 *
 * @param {any} val value
 * @returns {boolean | null} true/false, null if not a boolean
 */
function parseBool(val) {
    if (val === true || val === 1 || val === '1' || val === 'true') {
        return true;
    }
    if (val === false || val === 0 || val === '0' || val === 'false') {
        return false;
    }
    return null;
}

/**
 * Convert an away volume limit in liters to the value of setUL (multiples of 10 l, 10..100 l according to the SYR manual).
 *
 * @param {any} liters limit in liters
 * @returns {number | null} value for setUL, null if invalid
 */
function awayLimitToUL(liters) {
    if (liters === null || liters === undefined || liters === '') {
        return null;
    }
    const n = Number(liters);
    if (!Number.isFinite(n)) {
        return null;
    }
    const ul = Math.ceil(n / 10);
    return ul >= 1 && ul <= 10 ? ul : null;
}

/**
 * Round a value up to a step and check the range.
 *
 * @param {any} value value
 * @param {number} step step size
 * @param {number} min minimum (in value units)
 * @param {number} max maximum (in value units)
 * @returns {number | null} value in steps (value / step), null if invalid
 */
function toSteps(value, step, min, max) {
    if (value === null || value === undefined || value === '') {
        return null;
    }
    const n = Number(value);
    if (!Number.isFinite(n) || n < min || n > max) {
        return null;
    }
    return Math.ceil(n / step);
}

/**
 * Volume limit while present in liters -> value of setLE (multiples of 50 l, 100..1500 l according to the SYR manual).
 *
 * @param {any} liters limit in liters
 * @returns {number | null} value for setLE, null if invalid
 */
function presentLimitToLE(liters) {
    return toSteps(liters, 50, 100, 1500);
}

/**
 * Time limit in minutes -> value of setT1 (multiples of 30 min, 0.5..25 h according to the SYR manual).
 *
 * @param {any} minutes limit in minutes
 * @returns {number | null} value for setT1, null if invalid
 */
function timeLimitToT1(minutes) {
    return toSteps(minutes, 30, 30, 1500);
}

const NOOP_LOG = { debug() {}, info() {}, warn() {}, error() {} };

class SyrProtocol extends EventEmitter {
    /**
     * @param {object} [options] options
     * @param {object} [options.config] timing parameters, see DEFAULTS
     * @param {object} [options.timers] setTimeout/clearTimeout/setInterval/clearInterval/now
     * @param {object} [options.log] logger with debug/info/warn/error
     */
    constructor(options = {}) {
        super();
        this.config = { ...DEFAULTS };
        for (const [key, value] of Object.entries(options.config || {})) {
            if (key in DEFAULTS && value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value))) {
                this.config[key] = Number(value);
            }
        }
        this.timers = options.timers || {
            setTimeout: (cb, ms) => setTimeout(cb, ms),
            clearTimeout: h => clearTimeout(h),
            setInterval: (cb, ms) => setInterval(cb, ms),
            clearInterval: h => clearInterval(h),
            now: () => Date.now(),
        };
        this.log = options.log || NOOP_LOG;

        this.transport = null;
        this.ticker = null;
        this.queue = [];
        this.rx = '';

        this.cycleIndex = -1; // index of the last polled command, -1 = no cycle running
        this.lastCommand = 'none'; // command whose reply is expected, 'setdata' for a queued command
        this.pendingCommand = null;
        this.timeSinceAvoid = 0;
        this.timeSinceUpdate = 0;
        this.startupWait = this.config.startupWait;
        this.cycleStart = 0;
        this.lastTemperatureWrite = null;
        this.previous = {};
        this.alive = false;
        this.lastGoodReply = null;
    }

    /**
     * Connect the protocol to a transport (serial port or TCP).
     * The transport must provide `connected`, `write(buffer)` and emit 'data' and 'disconnected'.
     *
     * @param {EventEmitter & {connected: boolean, write: (b: Buffer) => void}} transport transport
     */
    attach(transport) {
        this.transport = transport;
        transport.on('data', chunk => this.handleData(chunk));
        transport.on('disconnected', () => {
            this.cycleIndex = -1;
            this.rx = '';
            this._setAlive(false);
        });
    }

    start() {
        if (!this.ticker) {
            this.ticker = this.timers.setInterval(() => this._tick(), 1000);
        }
    }

    stop() {
        if (this.ticker) {
            this.timers.clearInterval(this.ticker);
            this.ticker = null;
        }
        this.cycleIndex = -1;
        this._setAlive(false);
    }

    // ---------------------------------------------------------------------------------------------
    // Commands
    // ---------------------------------------------------------------------------------------------

    /**
     * Queue a raw command. It is sent inside the next allowed poll cycle while the device is in admin mode.
     *
     * @param {string} cmd command, e.g. "setAB1"
     */
    queueCommand(cmd) {
        this.queue.push(cmd);
        this.log.info(`Queued command ${cmd} - it is sent in the next allowed poll cycle`);
        this.timeSinceUpdate = this.config.pollInterval; // poll as soon as allowed
    }

    /** @param {any} open true = open, false = close */
    setValve(open) {
        const value = parseBool(open);
        if (value === null) {
            throw new Error(`Invalid value for the valve: ${open} (expected true or false)`);
        }
        this.queueCommand(value ? 'setAB1' : 'setAB2');
    }

    /** @param {any} seconds seconds to disable leak detection, 0 = enable again */
    setDisableTimer(seconds) {
        const s = Number(seconds);
        if (seconds === '' || seconds === null || !Number.isInteger(s) || s < 0 || s > 65535) {
            throw new Error(`Invalid value for the leak detection timer: ${seconds} (expected 0..65535 s)`);
        }
        this.queueCommand(`setTMP${s}`);
    }

    acknowledgeAlarm() {
        this.queueCommand('clrALA');
    }

    setPresent() {
        this.queueCommand('setUL0');
    }

    /**
     * @param {any} liters volume limit while away (10..100 l, rounded up to 10 l)
     * @returns {number} limit in liters that was sent
     */
    setAway(liters) {
        const ul = awayLimitToUL(liters);
        if (ul === null) {
            throw new Error(`Invalid away volume limit: ${liters} (expected 10..100 l)`);
        }
        this.queueCommand(`setUL${ul}`);
        return ul * 10;
    }

    /**
     * @param {any} liters volume limit while present (100..1500 l, rounded up to 50 l)
     * @returns {number} limit in liters that was sent
     */
    setPresentLimit(liters) {
        const le = presentLimitToLE(liters);
        if (le === null) {
            throw new Error(`Invalid volume limit while present: ${liters} (expected 100..1500 l)`);
        }
        this.queueCommand(`setLE${le}`);
        return le * 50;
    }

    /**
     * @param {any} minutes time limit (30..1500 min, rounded up to 30 min)
     * @returns {number} limit in minutes that was sent
     */
    setTimeLimit(minutes) {
        const t1 = timeLimitToT1(minutes);
        if (t1 === null) {
            throw new Error(`Invalid time limit: ${minutes} (expected 30..1500 min)`);
        }
        this.queueCommand(`setT1${t1}`);
        return t1 * 30;
    }

    // ---------------------------------------------------------------------------------------------
    // Timing
    // ---------------------------------------------------------------------------------------------

    _aliveTimeout() {
        return Math.max(4 * this.config.pollInterval, 2 * this.config.pollInterval + this.config.avoidEnd - this.config.avoidStart, 60) * 1000;
    }

    _tick() {
        this.timeSinceAvoid++;
        this.timeSinceUpdate++;
        const now = this.timers.now();

        if (this.alive && now - this.lastGoodReply > this._aliveTimeout()) {
            this.log.warn('No valid reply from the SYR for a while - connection marked as lost');
            this._setAlive(false);
        }
        if (this.timeSinceAvoid < this.startupWait) {
            return;
        }
        if (this.timeSinceUpdate < this.config.pollInterval) {
            return;
        }
        if (this.timeSinceAvoid > this.config.avoidStart && this.timeSinceAvoid < this.config.avoidEnd) {
            return; // the internet module is expected now
        }
        if (this.cycleIndex !== -1 && now - this.cycleStart < this.config.maxCycleDuration * 1000) {
            return; // don't interrupt a running cycle
        }
        if (!this.transport || !this.transport.connected) {
            return; // poll right after (re)connect
        }
        this._startCycle();
        this.timeSinceUpdate = 0;
    }

    _startCycle() {
        if (this.cycleIndex !== -1) {
            this.log.debug('Last poll cycle did not complete in time');
        }
        this.cycleStart = this.timers.now();
        this.cycleIndex = 0;
        this.lastCommand = POLL_COMMANDS[0];
        this._write(POLL_COMMANDS[0]);
    }

    _write(cmd) {
        const frame = buildCommand(cmd);
        this.timers.setTimeout(() => {
            if (this.transport && this.transport.connected) {
                this.log.debug(`TX: ${cmd}`);
                this.transport.write(frame);
            }
        }, this.config.commandDelay);
    }

    _abort() {
        this.cycleIndex = -1;
    }

    _setAlive(alive) {
        if (this.alive !== alive) {
            this.alive = alive;
            this.emit('alive', alive);
        }
    }

    // ---------------------------------------------------------------------------------------------
    // Receiving
    // ---------------------------------------------------------------------------------------------

    /** @param {Buffer | string} chunk raw data from the transport */
    handleData(chunk) {
        this.rx += Buffer.isBuffer(chunk) ? chunk.toString('latin1') : String(chunk);
        let idx;
        while ((idx = this.rx.indexOf('\r')) >= 0) {
            const line = this.rx.substring(0, idx);
            this.rx = this.rx.substring(idx + 1);
            this._processLine(line);
        }
        if (this.rx.length > 1024) {
            this.rx = ''; // garbage without line end
        }
    }

    _processLine(raw) {
        const data = raw.trim();
        if (!data) {
            return;
        }
        const lower = data.toLowerCase();
        this.log.debug(`RX: ${data}`);

        if (this.cycleIndex === -1) {
            // Not our conversation - most likely the internet module.
            if (lower.includes('admin reset')) {
                this.log.debug(`Internet module released the device (${this.timeSinceAvoid} s since last time)`);
                this.timeSinceAvoid = 0;
                this.startupWait = 0;
            } else if (!data.includes('1') && !data.includes('SERVICE')) {
                this.log.debug(`Unexpected data outside of a poll cycle: ${data}`);
            }
            return;
        }
        const what = this.lastCommand === 'setdata' ? this.pendingCommand : this.lastCommand;
        if (lower.includes('error')) {
            this.log.warn(`Device answered "${data}" to ${what} - poll cycle aborted`);
            if (this.lastCommand === 'setdata') {
                this.emit('commandResult', this.pendingCommand, data);
            }
            this._abort();
            return;
        }
        if (lower.includes('setadm')) {
            this.log.warn('Internet module requested admin mode during our poll cycle - aborted');
            this._abort();
            return;
        }
        if (lower.includes('admin reset') && this.lastCommand !== 'clrADM') {
            this.log.warn(`Unexpected ADMIN RESET after ${what} - the internet module was active, poll cycle aborted and time slot resynced`);
            this.timeSinceAvoid = 0;
            this._abort();
            return;
        }
        if ((lower.includes('get') || lower.includes('set') || lower.includes('clr')) && !lower.includes('reset')) {
            this.log.warn(`Strange reply "${data}" to ${what} - poll cycle aborted`);
            this._abort();
            return;
        }

        if (this.lastCommand === 'setdata') {
            this.log.info(`Device answered "${data}" to ${this.pendingCommand}`);
            this.emit('commandResult', this.pendingCommand, data);
        } else {
            this._parse(this.lastCommand, data);
        }
        this.lastGoodReply = this.timers.now();
        this._sendNext();
    }

    _sendNext() {
        // Queued commands go out while the device is in admin mode, i.e. not after clrADM.
        if (this.queue.length > 0 && this.cycleIndex < POLL_COMMANDS.length - 1) {
            this.pendingCommand = this.queue.shift();
            this.lastCommand = 'setdata';
            this.log.info(`Sending ${this.pendingCommand}`);
            this._write(this.pendingCommand);
            return;
        }
        this.cycleIndex++;
        if (this.cycleIndex < POLL_COMMANDS.length) {
            this.lastCommand = POLL_COMMANDS[this.cycleIndex];
            this._write(this.lastCommand);
        } else {
            this.cycleIndex = -1;
            this._setAlive(true);
            this.emit('cycle');
        }
    }

    // ---------------------------------------------------------------------------------------------
    // Parsing
    // ---------------------------------------------------------------------------------------------

    _value(id, val) {
        this.emit('value', id, val);
    }

    /**
     * Jittering values must be read twice with the same result before they are published.
     *
     * @param {string} key value key
     * @param {any} value new value
     * @returns {boolean} true if the value differs from the last read (-> do not publish yet)
     */
    _differsFromLastRead(key, value) {
        const differs = this.previous[key] !== value;
        this.previous[key] = value;
        return differs;
    }

    _parse(cmd, data) {
        if (NO_PARSE.has(cmd)) {
            return;
        }
        const key = cmd.substring(3);
        const int = parseInt(data, 10);

        switch (key) {
            case 'SRN':
                return this._value('info.serialNumber', data);
            case 'VER':
                return this._value('info.firmware', data);
            case 'CNO':
                return this._value('info.productCode', data);
            case 'AB': {
                let open;
                if (data === '1') {
                    open = true;
                } else if (data === '2') {
                    open = false;
                } else {
                    const hex = Buffer.from(data, 'latin1').toString('hex').toUpperCase();
                    this.log.warn(`Unknown valve status "${data}" (0x${hex})`);
                    return;
                }
                if (this._differsFromLastRead('AB', open)) {
                    return;
                }
                return this._value('valve.open', open);
            }
            case 'ALA': {
                const code = data.substring(0, 2).toUpperCase();
                if (!/^[0-9A-F]{2}$/.test(code)) {
                    this.log.warn(`Unexpected alarm reply "${data}"`);
                    return;
                }
                if (this._differsFromLastRead('ALA', code)) {
                    return;
                }
                this._value('alarm.code', code);
                this._value('alarm.active', code !== 'FF');
                this._value('alarm.text', ALARM_TEXT[code] || `Unknown alarm ${code}`);
                return;
            }
            case 'ALM':
                return this._value('alarm.history', data);
            case 'AVO':
                if (Number.isNaN(int) || int < 0 || int > 2000000) {
                    return;
                }
                return this._value('water.sinceOpening', int);
            case 'BAR': {
                const bar = int / 1000;
                if (!(bar > 0 && bar <= 8)) {
                    return;
                }
                return this._value('water.pressure', bar);
            }
            case 'BAT': {
                const volt = parseFloat(data.substring(0, 4).replace(',', '.'));
                if (Number.isNaN(volt) || this._differsFromLastRead('BAT', volt)) {
                    return;
                }
                return this._value('battery.voltage', volt);
            }
            case 'CEL': {
                const temp = int / 10;
                if (!(temp >= 0 && temp <= 60)) {
                    return;
                }
                // The value jitters between reads - publish it at most every temperatureInterval seconds.
                const now = this.timers.now();
                if (this.lastTemperatureWrite !== null && now - this.lastTemperatureWrite < this.config.temperatureInterval * 1000) {
                    return;
                }
                this.lastTemperatureWrite = now;
                return this._value('water.temperature', temp);
            }
            case 'LE':
                if (Number.isNaN(int)) {
                    return;
                }
                return this._value('mode.presentLimit', int * 50);
            case 'T1':
                if (Number.isNaN(int)) {
                    return;
                }
                return this._value('leakage.timeLimit', int * 30);
            case 'TMP':
                if (Number.isNaN(int)) {
                    return;
                }
                return this._value('leakage.disableTimer', int);
            case 'UL':
                if (Number.isNaN(int)) {
                    return;
                }
                this._value('mode.present', int === 0);
                if (int > 0) {
                    this._value('mode.awayLimit', int * 10);
                }
                return;
            case 'VOL': {
                const idx = data.indexOf('Vol[L]');
                const found = idx >= 0 ? data.substring(idx + 6).match(/\d+/) : null;
                if (!found) {
                    this.log.warn(`Unexpected reply to getVOL: "${data}"`);
                    return;
                }
                const liters = parseInt(found[0], 10);
                if (this._differsFromLastRead('VOL', liters)) {
                    return;
                }
                return this._value('water.total', liters);
            }
            default:
                if (RAW_VALUES.includes(key)) {
                    this._value(`raw.${key}`, data);
                }
        }
    }
}

module.exports = {
    SyrProtocol,
    buildCommand,
    parseBool,
    awayLimitToUL,
    presentLimitToLE,
    timeLimitToT1,
    POLL_COMMANDS,
    RAW_VALUES,
    ALARM_TEXT,
    DEFAULTS,
};
