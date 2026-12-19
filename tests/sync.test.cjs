const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync('index.html', 'utf8');
function block(start, end) {
  const a = html.indexOf(start), b = html.indexOf(end, a + start.length);
  assert.ok(a !== -1 && b !== -1, `missing block ${start}`);
  return html.slice(a, b);
}
function makeContext() {
  const storage = new Map();
  const context = vm.createContext({
    console, setTimeout() { return 1; }, clearTimeout() {},
    localStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) },
    document: { hidden: false, getElementById: () => ({ style: {} }) },
    window: {},
  });
  vm.runInContext(`
    var appointments = [], LAST_SYNCED = {}, dirtyIds = new Set(), dirtyDeletes = new Set();
    var USERS = [], DEPARTMENTS = [], WA = {}, META = {}, usersDirty = false, deptsDirty = false, waDirty = false, metaDirty = false;
    var PUT_PUSHED = null, LAST_REV = -1, fsState = 'up', pendingForce = [], syncing = false, syncAgain = false;
    var renderPending = false, renderScheduled = false, retryCount = 0, scheduled = 0;
    function withTimeout(p) { return p; }
    function retrySync() { retryCount++; }
    function scheduleSync() { scheduled++; }
    function setSyncStatus() {}
    function renderDeptOptions() {} function render() {} function renderUsersTable() {} function renderDeptsList() {}
    function loadWaCfg() { return {rows: []}; }
  `, context);
  for (const [a, b] of [
    ['        function normalizeDb(db)', '        async function ghGetDb'],
    ['        function markPushed(db)', '                async function ghPutDb'],
    ['        function markDirtyByDiff()', '        function saveAppointments'],
    ['        async function doSync()', '        function applyLocalTo'],
    ['        function applyLocalTo(db)', '        function adoptDb'],
    ['        function adoptDb(db, beforeSync)', '        let polling'],
    ['        function applyRemote(db)', '        function setSyncStatus'],
  ]) vm.runInContext(block(a, b), context);
  return context;
}

test('remote updates replace stale local and backup versions with the same timestamps', () => {
  const c = makeContext();
  vm.runInContext(`
    appointments = [{id: 1, name: 'old', createdAt: '2026-01-01'}];
    localStorage.setItem('appointments_backup', JSON.stringify({appointments: [{id: 1, name: 'backup', updatedAt: '2099-01-01'}]}));
    applyRemote({appointments: [{id: 1, name: 'new', createdAt: '2026-01-01'}], rev: 2});
  `, c);
  assert.equal(vm.runInContext('appointments[0].name', c), 'new');
});

test('transaction failure leaves pending edits untouched and retries without an overwrite', async () => {
  const c = makeContext();
  vm.runInContext(`
    appointments = [{id: 1, name: 'local'}]; dirtyIds.add(1);
    window.__FS = {runTransaction: async () => {throw new Error('offline');}, setDoc: () => {throw new Error('unsafe overwrite');}};
  `, c);
  await vm.runInContext('doSync()', c);
  assert.equal(vm.runInContext('appointments[0].name', c), 'local');
  assert.equal(vm.runInContext('dirtyIds.has(1)', c), true);
  assert.equal(vm.runInContext('retryCount', c), 1);
});

test('sync probes Firestore and resumes the safe transaction after a connection returns', async () => {
  const c = makeContext();
  vm.runInContext(`
    appointments = [{id: 7, name: 'pending'}]; dirtyIds.add(7); fsState = 'down';
    var probed = 0, transacted = 0;
    window.__FS = {
      docRef: {}, dbFirestore: {},
      getDoc: async () => { probed++; return {exists: () => true, data: () => ({db: {appointments: [], users: [], departments: [], meta: {}, rev: 2}})}; },
      runTransaction: async (_db, fn) => {
        transacted++;
        await fn({get: async () => ({exists: () => true, data: () => ({db: {appointments: [], users: [], departments: [], meta: {}, rev: 2}})}), set: () => {}});
      }
    };
  `, c);
  await vm.runInContext('doSync()', c);
  assert.equal(vm.runInContext('probed', c), 1);
  assert.equal(vm.runInContext('transacted', c), 1);
  assert.equal(vm.runInContext("fsState === 'up'", c), true);
  assert.equal(vm.runInContext('dirtyIds.has(7)', c), false);
});

test('deadline-exceeded retries the Firestore transaction and keeps the change pending until confirmed', async () => {
  const c = makeContext();
  c.setTimeout = fn => { queueMicrotask(fn); return 1; };
  vm.runInContext(`
    appointments = [{id: 9, name: 'pending'}]; dirtyIds.add(9); fsState = 'up';
    var transactions = 0;
    window.__FS = {
      docRef: {}, dbFirestore: {},
      runTransaction: async (_db, fn) => {
        transactions++;
        if (transactions === 1) throw Object.assign(new Error('deadline'), {code: 'deadline-exceeded'});
        await fn({get: async () => ({exists: () => true, data: () => ({db: {appointments: [], users: [], departments: [], meta: {}, rev: 1}})}), set: () => {}});
      }
    };
  `, c);
  await vm.runInContext('doSync()', c);
  assert.equal(vm.runInContext('transactions', c), 2);
  assert.equal(vm.runInContext('dirtyIds.has(9)', c), false);
});

test('edits, additions and deletions during a transaction remain pending', async () => {
  const c = makeContext();
  vm.runInContext(`
    appointments = [{id: 1, name: 'first'}, {id: 2, name: 'delete me'}];
    LAST_SYNCED = {1: JSON.stringify({id: 1, name: 'server'}), 2: JSON.stringify({id: 2, name: 'delete me'})};
    dirtyIds.add(1);
    window.__FS = {
      docRef: {}, dbFirestore: {},
      runTransaction: async (_db, fn) => {
        await fn({get: async () => ({exists: () => true, data: () => ({db: {appointments: [{id: 1, name: 'server'}, {id: 2, name: 'delete me'}], users: [], departments: [], meta: {}, rev: 1}})}), set: () => {}});
        appointments = [{id: 1, name: 'newer'}, {id: 3, name: 'added'}];
      }
    };
  `, c);
  await vm.runInContext('doSync()', c);
  assert.equal(vm.runInContext('appointments.find(a => a.id === 1).name', c), 'newer');
  assert.equal(vm.runInContext('appointments.some(a => a.id === 2)', c), false);
  assert.equal(vm.runInContext('appointments.some(a => a.id === 3)', c), true);
  assert.equal(vm.runInContext('dirtyIds.has(1) && dirtyIds.has(3) && dirtyDeletes.has(2)', c), true);
});

test('PDF rendering failure does not use an iframe that can auto-download', () => {
  const showPdf = block('  function showPdf(name)', '  /* ─────────────────────── المعاينة');
  assert.doesNotMatch(showPdf, /<iframe/);
  assert.match(showPdf, /تعذّرت معاينة PDF/);
});

test('failed database reads do not become an empty successful database', async () => {
  const c = makeContext();
  c.fetch = async () => { throw new Error('offline'); };
  vm.runInContext("var GH_OWNER = 'example', GH_REPO = 'example', GH_BRANCH = 'main', GH_PATH = 'db.json'; function GH_DB_URL() { return 'https://example.invalid/db.json'; }", c);
  vm.runInContext(block('                async function ghGetDb', '        let PUT_PUSHED'), c);
  await assert.rejects(vm.runInContext('ghGetDb(true)', c), /تعذّر تحميل قاعدة البيانات/);
});

test('listener installs once when Firebase becomes available and applies later snapshots', () => {
  const c = makeContext();
  vm.runInContext('var listenerCalls = 0, listenerCallback; window.__FS = {docRef: {}, onSnapshot: (_ref, cb) => { listenerCalls++; listenerCallback = cb; }};', c);
  vm.runInContext(block('        let firestoreListenerStarted', '        function startPolling'), c);
  vm.runInContext(`
    appointments = [{id: 1, name: 'old'}];
    startFirestoreListener(); startFirestoreListener();
    listenerCallback({exists: () => true, data: () => ({db: {appointments: [{id: 1, name: 'new'}], rev: 2}})});
  `, c);
  assert.equal(vm.runInContext('listenerCalls', c), 1);
  assert.equal(vm.runInContext('appointments[0].name', c), 'new');
});

test('inline classic scripts parse', () => {
  const matches = [...html.matchAll(/<script(?![^>]*type=["']module["'])[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.ok(matches.length >= 3);
  for (const [, source] of matches) new vm.Script(source);
});

test('signed requests await status rather than appearing among clarification requests', () => {
  const c = makeContext();
  vm.runInContext(`
    var currentUser = {role: 'admin'}, currentTab = 'active';
    var adminDeptFilter = null, adminThreadFilter = false, adminStatusFilter = false, adminDirectorFilter = false;
    function normStr(s) { return s || ''; }
  `, c);
  vm.runInContext(block('        function baseScoped()', '        function switchTab(tab)'), c);
  vm.runInContext(`
    appointments = [
      {id: 1, signed: true, withOffice: true, status: '', thread: [{text: 'history'}]},
      {id: 2, signed: true, withOffice: true, status: ''},
      {id: 3, signed: false, withOffice: true, status: ''},
      {id: 4, signed: false, withOffice: true, status: 'closed'}
    ];
    adminThreadFilter = true;
    var clarificationIds = scoped().map(a => a.id).join(',');
    adminThreadFilter = false; adminStatusFilter = true;
    var waitingIds = scoped().map(a => a.id).join(',');
  `, c);
  assert.equal(vm.runInContext('clarificationIds', c), '3');
  assert.equal(vm.runInContext('waitingIds', c), '1,2');
  assert.equal(vm.runInContext('appointments[0].withOffice && appointments[0].thread[0].text', c), 'history');
  assert.match(html, /const threadCnt = list\.filter\(needsOfficeClarification\)\.length/);
});
