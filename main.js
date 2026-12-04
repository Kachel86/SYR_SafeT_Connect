'use strict';

/*
 * ioBroker adapter for the SYR SAFE-T connect leak protection.
 * Talks to the service interface of the device - locally, without the SYR cloud -
 * either via a serial port (RS485) or via a serial-to-network (TCP) bridge.
 */

const utils = require('@iobroker/adapter-core');
const { SyrProtocol, parseBool, awayLimitToUL } = require('./lib/protocol');
const { SerialTransport, TcpTransport, listSerialPorts } = require('./lib/transports');
const { CHANNELS, STATES, CONTROL_STATES } = require('./lib/objects');

/**
 * Read a number from the config with lower bound and default.
 *
 * @param {any} value configured value
 * @param {number} def default
 * @param {number} min minimum
 * @returns {number} value
 */
function configNumber(value, def, min) {
    const n = Number(value);
    if (value === '' || value === null || value === undefined || !Number.isFinite(n)) {
        return def;
    }
    return Math.max(n, min);
}

class SyrSafetConnect extends utils.Adapter {
    /**
     * @param {Partial<utils.AdapterOptions>} [options] adapter options
     */
    constructor(options = {}) {
        super({ ...options, name: 'syr-safet-connect' });
        this.protocol = null;
        this.transport = null;
        this.on('ready', this.onReady.bind(this));
        this.on('stateChange', this.onStateChange.bind(this));
        this.on('message', this.onMessage.bind(this));
        this.on('unload', this.onUnload.bind(this));
    }

    async onReady() {
        await this.setStateAsync('info.connection', false, true);
        await this.createObjects();

        const cfg = this.config;
        const timers = {
            setTimeout: (cb, ms) => this.setTimeout(cb, ms),
            clearTimeout: handle => this.clearTimeout(handle),
            setInterval: (cb, ms) => this.setInterval(cb, ms),
            clearInterval: handle => this.clearInterval(handle),
            now: () => Date.now(),
        };

        if (cfg.connectionType === 'tcp') {
            const port = Number(cfg.tcpPort);
            if (!cfg.tcpHost || !Number.isInteger(port) || port < 1 || port > 65535) {
                this.log.error('Please configure IP address and port of the TCP bridge in the adapter settings.');
                return;
            }
            this.transport = new TcpTransport({ host: String(cfg.tcpHost).trim(), port, timers, log: this.log });
        } else {
            if (!cfg.serialPort) {
                this.log.error('Please configure the serial port in the adapter settings.');
                return;
            }
            this.transport = new SerialTransport({
                path: String(cfg.serialPort).trim(),
                baudRate: configNumber(cfg.baudRate, 19200, 1200),
                timers,
                log: this.log,
            });
        }

        const config = {
            pollInterval: configNumber(cfg.pollInterval, 30, 1),
            temperatureInterval: configNumber(cfg.temperatureInterval, 120, 0),
            startupWait: configNumber(cfg.startupWait, 220, 0),
            avoidStart: configNumber(cfg.avoidStart, 180, 0),
            avoidEnd: configNumber(cfg.avoidEnd, 210, 0),
        };
        this.protocol = new SyrProtocol({ config, timers, log: this.log });
        this.protocol.attach(this.transport);
        this.protocol.on('value', (id, val) => this.updateValue(id, val));
        this.protocol.on('alive', alive => this.setState('info.connection', alive, true));
        this.transport.on('connected', () => this.log.info(`Connected to ${this.transport.description}`));
        this.transport.on('disconnected', () => this.log.info(`Disconnected from ${this.transport.description}`));

        for (const id of CONTROL_STATES) {
            this.subscribeStates(id);
        }

        this.transport.open();
        this.protocol.start();
        this.log.info(
            `Waiting up to ${config.startupWait} s for the time slot of the SYR internet module before the first poll` +
                (cfg.readOnly ? ' (read-only mode - commands are ignored)' : ''),
        );
    }

    async createObjects() {
        for (const [id, name] of Object.entries(CHANNELS)) {
            await this.extendObjectAsync(id, { type: 'channel', common: { name }, native: {} });
        }
        for (const [id, common] of Object.entries(STATES)) {
            await this.extendObjectAsync(id, { type: 'state', common: { read: true, write: false, ...common }, native: {} });
        }
    }

    /**
     * Publish a value read from the device.
     *
     * @param {string} id state id below the instance
     * @param {any} val value
     */
    updateValue(id, val) {
        if (!STATES[id]) {
            this.log.debug(`Ignoring unknown value ${id} = ${val}`);
            return;
        }
        this.setState(id, val, true);
    }

    /**
     * Commands: users write control states with ack=false, the device confirms them with ack=true at the next poll.
     *
     * @param {string} id full state id
     * @param {ioBroker.State | null | undefined} state state
     */
    async onStateChange(id, state) {
        if (!state || state.ack || !this.protocol) {
            return;
        }
        const local = id.substring(this.namespace.length + 1);
        if (!CONTROL_STATES.includes(local)) {
            return;
        }
        if (this.config.readOnly) {
            this.log.warn(`Read-only mode is enabled - command ${local} = ${state.val} ignored`);
            return;
        }
        try {
            switch (local) {
                case 'valve.open':
                    this.log.info(`Request to ${parseBool(state.val) ? 'OPEN' : 'CLOSE'} the valve`);
                    this.protocol.setValve(state.val);
                    break;
                case 'leakage.disableTimer':
                    this.protocol.setDisableTimer(state.val);
                    break;
                case 'alarm.acknowledge':
                    if (parseBool(state.val) === true) {
                        this.protocol.acknowledgeAlarm();
                    }
                    await this.setStateAsync('alarm.acknowledge', false, true);
                    break;
                case 'mode.present': {
                    const present = parseBool(state.val);
                    if (present === null) {
                        throw new Error(`Invalid value for mode.present: ${state.val}`);
                    }
                    if (present) {
                        this.protocol.setPresent();
                    } else {
                        const limit = await this.getStateAsync('mode.awayLimit');
                        let liters = limit ? limit.val : null;
                        if (awayLimitToUL(liters) === null) {
                            this.log.warn('mode.awayLimit is empty or out of range (10..100 l) - using 30 l');
                            liters = 30;
                        }
                        const sent = this.protocol.setAway(liters);
                        this.log.info(`Switching to away mode with a volume limit of ${sent} l`);
                    }
                    break;
                }
                case 'mode.awayLimit': {
                    const ul = awayLimitToUL(state.val);
                    if (ul === null) {
                        throw new Error(`Invalid away volume limit: ${state.val} (expected 10..100 l)`);
                    }
                    const present = await this.getStateAsync('mode.present');
                    if (present && present.val === false) {
                        this.protocol.setAway(state.val);
                    } else {
                        this.log.info(`Away volume limit ${ul * 10} l stored - it is used when switching to away mode`);
                    }
                    break;
                }
                case 'mode.presentLimit': {
                    const sent = this.protocol.setPresentLimit(state.val);
                    this.log.info(`Setting the volume limit while present to ${sent} l`);
                    break;
                }
                case 'leakage.timeLimit': {
                    const sent = this.protocol.setTimeLimit(state.val);
                    this.log.info(`Setting the time limit to ${sent} min`);
                    break;
                }
            }
        } catch (err) {
            this.log.warn(err.message);
        }
    }

    /**
     * Messages from the admin UI.
     *
     * @param {ioBroker.Message} obj message
     */
    async onMessage(obj) {
        if (!obj || !obj.command || !obj.callback) {
            return;
        }
        if (obj.command === 'listPorts') {
            let ports = [];
            try {
                ports = await listSerialPorts();
            } catch (err) {
                this.log.warn(`Cannot list serial ports: ${err.message}`);
            }
            this.sendTo(obj.from, obj.command, ports, obj.callback);
        }
    }

    /**
     * @param {() => void} callback callback
     */
    onUnload(callback) {
        try {
            if (this.protocol) {
                this.protocol.stop();
            }
            if (this.transport) {
                this.transport.close();
            }
        } finally {
            callback();
        }
    }
}

if (require.main !== module) {
    /**
     * @param {Partial<utils.AdapterOptions>} [options] adapter options
     */
    module.exports = options => new SyrSafetConnect(options);
} else {
    new SyrSafetConnect();
}
