'use strict';

// Checks package.json and io-package.json (ioBroker standard test)
const path = require('node:path');
const { tests } = require('@iobroker/testing');

tests.packageFiles(path.join(__dirname, '../..'));
