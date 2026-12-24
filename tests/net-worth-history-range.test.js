#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const css = require('./app-source').cssSource();
const activeRule = css.match(/\.history-range-thumb:active\s*\{([^}]*)\}/);
assert(activeRule, 'range thumb needs an active-state rule');
assert.match(activeRule[1], /transform:\s*translate\(-50%,\s*-50%\)/,
  'pressing the handle must preserve its centering transform');

// Every interval button needs its duration in PERIODS and the other way round:
// a button without one would silently fall back to 1M after a reload.
const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const chart = fs.readFileSync(path.join(root, 'js/ui/net-worth-chart.js'), 'utf8');
const buttons = Array.from(html.matchAll(/data-history-period="([^"]+)"/g), m => m[1]);
const table = chart.match(/var PERIODS = (\{[^}]*\});/);
assert(table, 'the chart declares its interval durations');
const periods = Function('return ' + table[1])();
assert.deepEqual(buttons, Object.keys(periods).concat('ALL'), 'interval buttons match the chart durations, in order');
const spans = Object.values(periods);
assert.deepEqual(spans, spans.slice().sort((a, b) => a - b), 'intervals run from shortest to longest');
assert.equal(periods['3Y'], 1096 * 24 * 60 * 60 * 1000, '3Y covers three years including a leap day');

console.log('net worth history range active-state checks passed');
