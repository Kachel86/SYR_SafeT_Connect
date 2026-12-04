'use strict';

/*
 * Transports for the SYR service interface:
 *   SerialTransport - RS485 adapter connected to the ioBroker host (e.g. USB-to-RS485)
 *   TcpTransport    - serial-to-network bridge (e.g. ser2net or an RS485-to-Ethernet converter in TCP server mode)
 *
 * Both provide `connected`, `description`, `open()`, `close()`, `write(buffer)` and emit
 * 'data' (Buffer), 'connected' and 'disconnected'. They reconnect automatically.
 */

const EventEmitter = require('node:events');
const net = require('node:net');

const NOOP_LOG = { debug() {}, info() {}, warn() {}, error() {} };

class BaseTransport extends EventEmitter {
    /**
     * @param {object} options options
     * @param {object} [options.timers] setTimeout/clearTimeout
     * @param {object} [options.log] logger
     * @param {number} [options.reconnectDelay] seconds between reconnect attempts
     */
    constructor(options) {
        super();
        this.timers = options.timers || { setTimeout: (cb, ms) => setTimeout(cb, ms), clearTimeout: h => clearTimeout(h) };
        this.log = options.log || NOOP_LOG;
        this.reconnectDelay = options.reconnectDelay !== undefined ? options.reconnectDelay : 10;
        this.connected = false;
        this.closed = false;
        this.reconnectTimer = null;
        this.failing = false;
        this.description = '';
    }

    _setConnected(connected) {
        if (this.connected === connected) {
            return;
        }
        this.connected = connected;
        if (connected) {
            this.failing = false;
        }
        this.emit(connected ? 'connected' : 'disconnected');
    }

    /** Log the first failure as warning, repeated failures only as debug. */
    _reportFailure(message) {
        if (this.failing) {
            this.log.debug(message);
        } else {
            this.log.warn(`${message} - retrying every ${this.reconnectDelay} s`);
            this.failing = true;
        }
    }

    _scheduleReconnect() {
        if (this.closed || this.reconnectTimer) {
            return;
        }
        this.reconnectTimer = this.timers.setTimeout(() => {
            this.reconnectTimer = null;
            this.open();
        }, this.reconnectDelay * 1000);
    }

    close() {
        this.closed = true;
        if (this.reconnectTimer) {
            this.timers.clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
        this._close();
        this._setConnected(false);
    }

    _close() {}
}

class TcpTransport extends BaseTransport {
    /**
     * @param {object} options see BaseTransport, plus host and port
     */
    constructor(options) {
        super(options);
        this.host = options.host;
        this.port = Number(options.port);
        this.description = `tcp://${this.host}:${this.port}`;
        this.socket = null;
    }

    open() {
        if (this.closed || this.socket) {
            return;
        }
        const socket = new net.Socket();
        this.socket = socket;
        socket.setNoDelay(true);
        socket.setKeepAlive(true, 30000);
        socket.on('connect', () => this._setConnected(true));
        socket.on('data', data => this.emit('data', data));
        socket.on('error', err => this._reportFailure(`TCP connection to ${this.description}: ${err.message}`));
        socket.on('close', () => {
            if (this.socket === socket) {
                this.socket = null;
                this._setConnected(false);
                this._scheduleReconnect();
            }
        });
        socket.connect(this.port, this.host);
    }

    write(buffer) {
        if (this.socket && this.connected) {
            this.socket.write(buffer);
        }
    }

    _close() {
        if (this.socket) {
            const socket = this.socket;
            this.socket = null;
            socket.destroy();
        }
    }
}

class SerialTransport extends BaseTransport {
    /**
     * @param {object} options see BaseTransport, plus path and baudRate
     */
    constructor(options) {
        super(options);
        this.path = options.path;
        this.baudRate = Number(options.baudRate) || 19200;
        this.description = `${this.path} (${this.baudRate} baud)`;
        this.port = null;
    }

    open() {
        if (this.closed || this.port) {
            return;
        }
        let SerialPort;
        try {
            ({ SerialPort } = require('serialport'));
        } catch (err) {
            this.log.error(`The serialport module could not be loaded: ${err.message}`);
            return;
        }
        let port;
        try {
            port = new SerialPort({ path: this.path, baudRate: this.baudRate, autoOpen: false });
        } catch (err) {
            this._reportFailure(`Cannot use serial port ${this.description}: ${err.message}`);
            this._scheduleReconnect();
            return;
        }
        this.port = port;
        port.on('data', data => this.emit('data', data));
        port.on('error', err => this._reportFailure(`Serial port ${this.description}: ${err.message}`));
        port.on('close', () => {
            if (this.port === port) {
                this.port = null;
                this._setConnected(false);
                this._scheduleReconnect();
            }
        });
        port.open(err => {
            if (err) {
                this._reportFailure(`Cannot open serial port ${this.description}: ${err.message}`);
                if (this.port === port) {
                    this.port = null;
                }
                this._scheduleReconnect();
                return;
            }
            this._setConnected(true);
        });
    }

    write(buffer) {
        if (this.port && this.connected) {
            this.port.write(buffer, err => {
                if (err) {
                    this.log.warn(`Write to ${this.description} failed: ${err.message}`);
                }
            });
        }
    }

    _close() {
        if (this.port) {
            const port = this.port;
            this.port = null;
            if (port.isOpen) {
                port.close(() => {});
            }
        }
    }
}

/**
 * List serial ports for the admin UI (stable /dev/serial/by-id paths first).
 *
 * @returns {Promise<Array<{label: string, value: string}>>} ports
 */
async function listSerialPorts() {
    const { SerialPort } = require('serialport');
    const ports = await SerialPort.list();
    const result = [];
    for (const p of ports) {
        const info = [p.manufacturer, p.serialNumber].filter(Boolean).join(' ');
        if (p.pnpId && process.platform === 'linux') {
            result.push({ label: `/dev/serial/by-id/${p.pnpId}${info ? ` (${info})` : ''}`, value: `/dev/serial/by-id/${p.pnpId}` });
        }
        result.push({ label: `${p.path}${info ? ` (${info})` : ''}`, value: p.path });
    }
    return result;
}

module.exports = { TcpTransport, SerialTransport, listSerialPorts };
