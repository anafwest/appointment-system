#!/usr/bin/env node
'use strict';
// Offline, read-only preflight. No Firebase connection, writes, deletes, or credentials.
const fs = require('node:fs');
const {buildPlan, summary} = require('./migration-plan.cjs');
const [sourceFile, staffFile, attachmentsRoot] = process.argv.slice(2);
if (!sourceFile || !staffFile || !attachmentsRoot || process.argv.length !== 5) {
  console.error('Usage: node security/plan-migration.cjs SOURCE_JSON STAFF_UID_MAPPING_JSON ATTACHMENTS_DIRECTORY');
  process.exit(1);
}
try {
  const source = JSON.parse(fs.readFileSync(sourceFile, 'utf8'));
  const staff = JSON.parse(fs.readFileSync(staffFile, 'utf8'));
  console.log(JSON.stringify({mode: 'READ_ONLY_NO_DATA_CHANGED', ...summary(buildPlan(source, staff, attachmentsRoot))}, null, 2));
} catch (error) {
  // Do not print source values, file names, personal data or stack traces.
  console.error('Preflight failed. No data changed. Check input shape, UID mapping and attachment availability.');
  process.exitCode = 1;
}
