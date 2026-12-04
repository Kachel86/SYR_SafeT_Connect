'use strict';

// Starts the adapter in a real js-controller environment (ioBroker standard test).
// The default configuration has no serial port, so the adapter must start, log the problem and keep running.
const path = require('node:path');
const { tests } = require('@iobroker/testing');

tests.integration(path.join(__dirname, '../..'));
