'use strict';

const { createHandler } = require('./app');
const catalyst = require('./catalyst');

module.exports = createHandler({ catalyst });
