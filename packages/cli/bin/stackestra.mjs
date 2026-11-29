#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { run } from '../dist/index.js';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const result = run(process.argv.slice(2), version);
(result.exitCode === 0 ? console.log : console.error)(result.output);
process.exitCode = result.exitCode;
