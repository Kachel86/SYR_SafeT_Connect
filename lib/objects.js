'use strict';

const { RAW_VALUES } = require('./protocol');

/** Channels of the object tree. */
const CHANNELS = {
    info: 'Information',
    valve: 'Shut-off valve',
    alarm: 'Alarm',
    water: 'Water',
    battery: 'Battery',
    leakage: 'Leakage protection',
    mode: 'Present / away mode',
    raw: 'Raw values (meaning unknown)',
};

/** States. Everything is read-only unless write: true. */
const STATES = {
    'info.serialNumber': { name: 'Serial number', type: 'string', role: 'info.serial' },
    'info.firmware': { name: 'Product name / firmware', type: 'string', role: 'info.firmware' },
    'info.productCode': { name: 'Product code', type: 'string', role: 'text' },

    'valve.open': { name: 'Valve open (write true = open, false = close)', type: 'boolean', role: 'switch', write: true },

    'alarm.code': { name: 'Current alarm code (FF = no alarm)', type: 'string', role: 'text' },
    'alarm.active': { name: 'Alarm active', type: 'boolean', role: 'indicator.alarm' },
    'alarm.text': { name: 'Current alarm', type: 'string', role: 'text' },
    'alarm.history': { name: 'Alarm history', type: 'string', role: 'text' },
    'alarm.acknowledge': { name: 'Acknowledge alarm', type: 'boolean', role: 'button', read: false, write: true, def: false },

    'water.total': { name: 'Total water consumption', type: 'number', role: 'value', unit: 'l' },
    'water.sinceOpening': { name: 'Volume since the valve was opened last', type: 'number', role: 'value', unit: 'ml' },
    'water.pressure': { name: 'Water pressure', type: 'number', role: 'value.pressure', unit: 'bar' },
    'water.temperature': { name: 'Water temperature', type: 'number', role: 'value.temperature', unit: '°C' },

    'battery.voltage': { name: 'Battery voltage', type: 'number', role: 'value.voltage', unit: 'V' },

    'leakage.disableTimer': {
        name: 'Leak detection disabled for (write seconds, 0 = enable again)',
        type: 'number',
        role: 'level.timer',
        unit: 's',
        min: 0,
        max: 65535,
        write: true,
    },
    'leakage.presenceLimit': { name: 'Volume limit while present', type: 'number', role: 'value', unit: 'l' },
    'leakage.timeLimit': { name: 'Time limit', type: 'number', role: 'value', unit: 'min' },

    'mode.present': { name: 'Present (true) / away (false)', type: 'boolean', role: 'switch', write: true },
    'mode.awayLimit': { name: 'Volume limit while away (10..200 l)', type: 'number', role: 'level', unit: 'l', min: 10, max: 200, write: true },
};

for (const key of RAW_VALUES) {
    STATES[`raw.${key}`] = { name: `Reply to get${key}`, type: 'string', role: 'text' };
}

/** States users may write to control the device. */
const CONTROL_STATES = ['valve.open', 'alarm.acknowledge', 'leakage.disableTimer', 'mode.present', 'mode.awayLimit'];

module.exports = { CHANNELS, STATES, CONTROL_STATES };
