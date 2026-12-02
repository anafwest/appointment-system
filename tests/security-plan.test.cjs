const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {buildPlan, canonical, hash, summary} = require('../security/migration-plan.cjs');
function fixture(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'appointment-security-'));
  fs.mkdirSync(path.join(root, 'files'));
  fs.writeFileSync(path.join(root, 'files/test.pdf'), '%PDF-1.4\nsynthetic');
  const db = {appointments: [{id: 1, department: 'A', files: [{name: 'test.pdf', path: 'files/test.pdf'}]}],
    departments: ['A', 'B'], users: [{pass: 'not-a-real-password'}], wa: {token: 'not-a-real-token'}, meta: {private: true}};
  const staff = [{uid: 'test-office', role: 'admin'}, {uid: 'test-dept', role: 'dept', department: 'A'}];
  try { return fn({root, db, staff}); } finally { fs.rmSync(root, {recursive: true, force: true}); }
}
test('migration preflight preserves source, assigns stable department IDs, isolates credentials and hashes file bytes', () => fixture(({root, db, staff}) => {
  const before = JSON.stringify(db), beforeFile = fs.readFileSync(path.join(root, 'files/test.pdf'));
  const plan = buildPlan(db, staff, root);
  assert.equal(JSON.stringify(db), before);
  assert.deepEqual(fs.readFileSync(path.join(root, 'files/test.pdf')), beforeFile);
  assert.equal(plan.documents[0].data.departmentId, plan.profiles[1].data.departmentId);
  assert.equal(plan.objects[0].sha256, hash(beforeFile));
  assert.equal(plan.documents[0].data.files[0].storagePath, 'secureAttachments/1/' + hash(beforeFile));
  assert.equal(plan.documents[0].data.files[0].path, undefined);
  const readable = JSON.stringify({documents: plan.documents, profiles: plan.profiles, departments: plan.departments});
  assert.doesNotMatch(readable, /not-a-real-password|not-a-real-token|"private"/);
  assert.deepEqual(Object.keys(summary(plan)).sort(), ['appointments', 'attachmentBytes', 'attachments', 'departments', 'sourceHash', 'staff']);
}));
test('planner accepts Firestore db envelope and handles inline attachments without losing bytes', () => fixture(({root, db, staff}) => {
  const bytes = Buffer.from('%PDF-1.4\ninline synthetic');
  db.appointments[0].files = [{name: 'inline.pdf', data: 'data:application/pdf;base64,' + bytes.toString('base64')}];
  const plan = buildPlan({db}, staff, root);
  assert.deepEqual(plan.objects[0].bytes, bytes);
  assert.equal(plan.documents[0].data.files[0].data, undefined);
}));
test('same source generates deterministic hashes and plans', () => fixture(({root, db, staff}) => {
  assert.equal(canonical(buildPlan(db, staff, root)), canonical(buildPlan(db, staff, root)));
  assert.equal(canonical({b: 2, a: 1}), canonical({a: 1, b: 2}));
}));
test('planner refuses empty source, unknown departments and duplicate IDs rather than guessing', () => fixture(({root, db, staff}) => {
  assert.throws(() => buildPlan({...db, appointments: []}, staff, root), /empty/);
  assert.throws(() => buildPlan({...db, appointments: [...db.appointments, db.appointments[0]]}, staff, root), /duplicate/);
  db.appointments[0].department = 'UNKNOWN';
  assert.throws(() => buildPlan(db, staff, root), /Unmapped/);
}));
test('privileges require explicit Firebase UID mapping with a valid office account', () => fixture(({root, db, staff}) => {
  assert.throws(() => buildPlan(db, [], root), /mapping/);
  assert.throws(() => buildPlan(db, [{uid: 'test', role: 'owner'}], root), /role/);
  assert.throws(() => buildPlan(db, [staff[1]], root), /office/);
  assert.throws(() => buildPlan(db, [...staff, staff[0]], root), /duplicate/);
}));
test('planner refuses path traversal, symlink escapes, missing files, and ambiguous attachment sources', () => fixture(({root, db, staff}) => {
  for (const bad of ['files/../../outside', '/etc/passwd', 'files/../test.pdf', 'files\\test.pdf', 'files/missing.pdf']) {
    db.appointments[0].files[0].path = bad;
    assert.throws(() => buildPlan(db, staff, root));
  }
  fs.symlinkSync(os.tmpdir(), path.join(root, 'files/escape'));
  db.appointments[0].files[0].path = 'files/escape';
  assert.throws(() => buildPlan(db, staff, root));
  db.appointments[0].files[0] = {path: 'files/test.pdf', data: 'data:text/plain;base64,dGVzdA=='};
  assert.throws(() => buildPlan(db, staff, root), /exactly one/);
}));
test('remaining public URLs block cutover planning instead of silently remaining exposed', () => fixture(({root, db, staff}) => {
  db.appointments[0].otherAttachment = 'https://raw.githubusercontent.com/example/example/main/secret.pdf';
  assert.throws(() => buildPlan(db, staff, root), /public file URL/);
}));
test('hosting build copies only index.html and refuses to reuse a nonempty directory', () => fixture(({root}) => {
  const script = path.resolve('scripts/prepare-hosting.cjs');
  fs.writeFileSync(path.join(root, 'index.html'), '<!doctype html><title>synthetic</title>');
  fs.writeFileSync(path.join(root, 'db.json'), '{"private":"synthetic"}');
  const result = spawnSync(process.execPath, [script], {cwd: root, encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(fs.readdirSync(path.join(root, 'hosting')), ['index.html']);
  assert.notEqual(spawnSync(process.execPath, [script], {cwd: root}).status, 0);
  assert.equal(fs.readFileSync(path.join(root, 'db.json'), 'utf8'), '{"private":"synthetic"}');
}));
test('hosting workflow no longer fetches a data repository or deploys security rules', () => {
  const workflow = fs.readFileSync('.github/workflows/firebase-hosting.yml', 'utf8');
  assert.doesNotMatch(workflow, /repository: anafwest\/appointments-riyadh/);
  assert.match(workflow, /node scripts\/prepare-hosting.cjs/);
  const config = JSON.parse(fs.readFileSync('firebase.json', 'utf8'));
  assert.equal(config.hosting.public, 'hosting');
  assert.equal(config.firestore, undefined);
  assert.equal(config.storage, undefined);
});
