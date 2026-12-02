const {test, before, after} = require('node:test');
const fs = require('node:fs');
const {initializeTestEnvironment, assertSucceeds, assertFails} = require('@firebase/rules-unit-testing');
const {doc, getDoc, setDoc, updateDoc, deleteDoc, collection, query, where, getDocs, setLogLevel} = require('firebase/firestore');
// Expected denial tests must not drown out actual assertion failures in CI diagnostics.
setLogLevel('silent');
const {ref, getBytes, uploadBytes, listAll, deleteObject} = require('firebase/storage');
let env;
const projectId = 'demo-appointment-security';
const context = uid => uid ? env.authenticatedContext(uid) : env.unauthenticatedContext();
const appointment = (uid, id = '1') => doc(context(uid).firestore(), 'secureAppointments', id);
const file = uid => ref(context(uid).storage(), 'secureAttachments/1/test.pdf');
before(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_STORAGE_EMULATOR_HOST) throw Error('Emulators required; production testing is prohibited');
  env = await initializeTestEnvironment({projectId,
    firestore: {host: '127.0.0.1', port: 8088, rules: fs.readFileSync('firestore.rules', 'utf8')},
    storage: {host: '127.0.0.1', port: 9198, rules: fs.readFileSync('storage.rules', 'utf8')}});
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    for (const [uid, role, departmentId, enabled] of [
      ['office', 'admin', '', true], ['director', 'director', '', true],
      ['dept-a', 'dept', 'a', true], ['dept-b', 'dept', 'b', true],
      ['disabled', 'admin', '', false], ['unknown-role', 'owner', '', true]
    ]) await setDoc(doc(db, 'staffAccess', uid), {role, departmentId, enabled});
    await setDoc(doc(db, 'secureDepartments/a'), {name: 'Department A'});
    await setDoc(doc(db, 'secureDepartments/b'), {name: 'Department B'});
    for (const [id, departmentId, department] of [['1', 'a', 'Department A'], ['2', 'b', 'Department B']]) {
      await setDoc(doc(db, 'secureAppointments', id), {id: Number(id), departmentId, department, statement: '', signed: false, status: ''});
    }
    await setDoc(doc(db, 'appointments/main'), {db: {appointments: [], users: [{pass: 'fake-test-only'}]}});
    await uploadBytes(ref(ctx.storage(), 'secureAttachments/1/test.pdf'), Buffer.from('%PDF-1.4\nfake'), {contentType: 'application/pdf'});
  });
});
after(async () => { if (env) await env.cleanup(); });

test('anonymous, unapproved, disabled and unknown-role accounts cannot read any appointments', async () => {
  for (const uid of [null, 'unapproved', 'disabled', 'unknown-role']) await assertFails(getDoc(appointment(uid)));
});
test('department cannot read a known ID belonging to another department', async () => {
  await assertSucceeds(getDoc(appointment('dept-a')));
  await assertFails(getDoc(appointment('dept-b')));
});
test('department query must be scoped on the server, not filtered in the browser', async () => {
  const db = context('dept-a').firestore();
  await assertFails(getDocs(collection(db, 'secureAppointments')));
  await assertSucceeds(getDocs(query(collection(db, 'secureAppointments'), where('departmentId', '==', 'a'))));
});
test('office and director can read both departments', async () => {
  for (const uid of ['office', 'director']) for (const id of ['1', '2']) await assertSucceeds(getDoc(appointment(uid, id)));
});
test('nobody can download the old monolithic database', async () => {
  for (const uid of ['office', 'director', 'dept-a', null]) await assertFails(getDoc(doc(context(uid).firestore(), 'appointments/main')));
});
test('users cannot self-provision or escalate their roles; office cannot grant permissions either', async () => {
  for (const uid of ['office', 'dept-a', 'unapproved']) {
    await assertFails(setDoc(doc(context(uid).firestore(), 'staffAccess', uid), {enabled: true, role: 'admin'}));
  }
  await assertFails(getDocs(collection(context('office').firestore(), 'staffAccess')));
});
test('department cannot transfer a record, forge a signature, close or delete an appointment', async () => {
  await assertFails(updateDoc(appointment('dept-a'), {departmentId: 'b'}));
  await assertFails(updateDoc(appointment('dept-a'), {signed: true}));
  await assertFails(updateDoc(appointment('dept-a'), {status: 'closed'}));
  await assertFails(deleteDoc(appointment('dept-a')));
  await assertSucceeds(updateDoc(appointment('dept-a'), {statement: 'test statement'}));
});
test('director cannot alter applicant identity or department', async () => {
  await assertFails(updateDoc(appointment('director'), {name: 'forged'}));
  await assertFails(updateDoc(appointment('director'), {departmentId: 'b'}));
  await assertSucceeds(updateDoc(appointment('director'), {directorOpinion: 'test opinion'}));
});
test('only office may create an appointment in a registered department', async () => {
  const data = {id: 3, departmentId: 'a', department: 'Department A'};
  await assertFails(setDoc(appointment('dept-a', '3'), data));
  await assertFails(setDoc(appointment('office', '3'), {...data, departmentId: 'unknown'}));
  await assertSucceeds(setDoc(appointment('office', '3'), data));
});
test('attachments enforce department boundaries and deny anonymous access, listing, overwrite and deletion', async () => {
  for (const uid of [null, 'unapproved', 'disabled', 'dept-b']) await assertFails(getBytes(file(uid)));
  for (const uid of ['office', 'director', 'dept-a']) await assertSucceeds(getBytes(file(uid)));
  await assertFails(listAll(ref(context('office').storage(), 'secureAttachments')));
  await assertFails(uploadBytes(file('office'), Buffer.from('overwrite'), {contentType: 'application/pdf'}));
  await assertFails(deleteObject(file('office')));
  await assertFails(uploadBytes(ref(context('dept-a').storage(), 'secureAttachments/1/new.pdf'), Buffer.from('%PDF-1.4'), {contentType: 'application/pdf'}));
  await assertSucceeds(uploadBytes(ref(context('office').storage(), 'secureAttachments/1/new.pdf'), Buffer.from('%PDF-1.4'), {contentType: 'application/pdf'}));
});
