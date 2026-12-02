'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
}
function hash(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function fail(message) { throw new Error(message); }
function departmentId(name) { return 'd-' + hash(name).slice(0, 32); }
function readAttachment(root, name) {
  if (typeof name !== 'string' || !/^(files|attachments)\//.test(name)
    || name.includes('\\') || name.split('/').some(p => p === '.' || p === '..' || !p)) {
    fail('Unsafe attachment path; migration stopped');
  }
  const base = fs.realpathSync(root);
  const file = fs.realpathSync(path.resolve(base, name));
  if (!file.startsWith(base + path.sep) || !fs.statSync(file).isFile()) fail('Attachment escaped input directory');
  return fs.readFileSync(file);
}
function inlineBytes(value) {
  const m = typeof value === 'string' && value.match(/^data:([a-zA-Z0-9.+\/-]+);base64,([A-Za-z0-9+/]*={0,2})$/);
  if (!m || !m[2] || m[2].length % 4 !== 0) fail('Unsupported inline attachment; manual review required');
  return Buffer.from(m[2], 'base64');
}
function mime(bytes) {
  if (bytes.subarray(0, 5).toString() === '%PDF-') return 'application/pdf';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'image/png';
  if (bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8,12).toString() === 'WEBP') return 'image/webp';
  // Unknown formats remain opaque and must be reviewed before inline rendering.
  return 'application/octet-stream';
}
function assertNoPublicReferences(record) {
  if (/raw\.githubusercontent\.com|cdn\.statically\.io|github\.com\/[^/]+\/[^/]+\/(raw|blob)\/|firebasestorage\.googleapis\.com|storage\.googleapis\.com/i.test(JSON.stringify(record))) {
    fail('Record still contains a public file URL; manual mapping required');
  }
}
function buildPlan(source, staff, attachmentsRoot) {
  const db = source && source.db ? source.db : source;
  if (!db || !Array.isArray(db.appointments) || !db.appointments.length) fail('Missing or empty source; refusing migration');
  if (!Array.isArray(db.departments) || !db.departments.length) fail('Missing departments');
  const departments = new Map();
  for (const name of db.departments) {
    if (typeof name !== 'string' || !name.trim() || name !== name.trim() || departments.has(name)) fail('Invalid or duplicate department');
    departments.set(name, departmentId(name));
  }
  const profiles = [], uids = new Set();
  if (!Array.isArray(staff) || !staff.length) fail('Explicit Firebase UID mapping is required');
  for (const entry of staff) {
    if (!entry || typeof entry.uid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(entry.uid) || uids.has(entry.uid)) fail('Invalid or duplicate Firebase UID');
    if (!['admin', 'director', 'dept'].includes(entry.role)) fail('Invalid staff role');
    if (entry.role === 'dept' && !departments.has(entry.department)) fail('Unknown staff department');
    uids.add(entry.uid);
    profiles.push({id: entry.uid, data: {enabled: true, role: entry.role,
      departmentId: entry.role === 'dept' ? departments.get(entry.department) : ''}});
  }
  if (!profiles.some(p => p.data.role === 'admin')) fail('At least one office account is required');
  const ids = new Set(), documents = [], objects = new Map();
  for (const original of db.appointments) {
    if (!original || !Number.isSafeInteger(original.id) || original.id < 0 || ids.has(original.id)) fail('Invalid or duplicate appointment ID');
    if (!departments.has(original.department)) fail('Unmapped appointment department; no automatic reassignment');
    ids.add(original.id);
    const record = JSON.parse(JSON.stringify(original));
    record.departmentId = departments.get(record.department);
    if (record.files !== undefined && !Array.isArray(record.files)) fail('Invalid file list');
    record.files = (record.files || []).map(file => {
      if (!file || typeof file !== 'object' || Array.isArray(file)) fail('Invalid attachment');
      if (!!file.path === !!file.data) fail('Attachment needs exactly one source; manual review required');
      const bytes = file.path ? readAttachment(attachmentsRoot, file.path) : inlineBytes(file.data);
      if (!bytes.length) fail('Empty attachment');
      const sha256 = hash(bytes);
      const storagePath = 'secureAttachments/' + record.id + '/' + sha256;
      objects.set(storagePath, {path: storagePath, bytes, sha256, contentType: mime(bytes)});
      const result = {...file, storagePath, size: bytes.length, type: mime(bytes)};
      delete result.path;
      delete result.data;
      return result;
    });
    assertNoPublicReferences(record);
    // Leave ample room below Firestore's 1 MiB document limit.
    if (Buffer.byteLength(JSON.stringify(record)) > 900000) fail('Oversized appointment document');
    documents.push({id: String(record.id), data: record});
  }
  // users/passwords, WA tokens, meta and backups are deliberately never copied into client-readable documents.
  return {
    sourceHash: hash(canonical(source)),
    profiles,
    departments: [...departments].map(([name, id]) => ({id, data: {name}})),
    documents,
    objects: [...objects.values()]
  };
}
function summary(plan) {
  return {sourceHash: plan.sourceHash, appointments: plan.documents.length,
    departments: plan.departments.length, staff: plan.profiles.length,
    attachments: plan.objects.length, attachmentBytes: plan.objects.reduce((n,o) => n + o.bytes.length, 0)};
}
module.exports = {buildPlan, summary, canonical, hash};
