const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {JSDOM} = require('jsdom');
const html = fs.readFileSync('index.html', 'utf8');
function block(a, b) { return html.slice(html.indexOf(a), html.indexOf(b, html.indexOf(a))); }
function fixture(role = 'director') {
  const c = vm.createContext({console});
  vm.runInContext(`
    var appointments = [], currentUser = {role: '${role}', name: 'Synthetic staff', dept: 'A'};
    var currentTab = 'active', adminDeptFilter = null, adminThreadFilter = false, adminStatusFilter = false, adminDirectorFilter = false;
    var stEditingId = 1, threadEditingId = 1, saved = 0, alerts = [], renderCount = 0;
    var elements = {'st-text': {value: ''}, 'th-text': {value: 'Synthetic clarification'}, 'stats-grid': {innerHTML: ''}};
    var document = {getElementById: id => elements[id]};
    function normStr(s) { return String(s || ''); }
    function saveAppointments() { saved++; }
    function closeStatement() {} function closeThread() {} function render() { renderCount++; }
    function alert(message) { alerts.push(message); }
  `, c);
  for (const [a,b] of [
    ['        function baseScoped()', '        function switchTab(tab)'],
    ['        function saveStatement(send = true)', '        let opEditingId'],
    ['        function sendThread()', '        function saveOpinion()'],
    ['        function roleAll()', '        const ALERT_OFFICE_MAILS']
  ]) vm.runInContext(block(a,b), c);
  return c;
}
test('director dashboard counts all requests but inbox excludes drafts, returns and office clarification', () => {
  const c = fixture();
  vm.runInContext(`
    appointments = [
      {id: 1, department: 'A', statement: '', statementSent: false},
      {id: 2, department: 'A', statement: 'Draft', statementSent: false},
      {id: 3, department: 'A', statement: 'Submitted', statementSent: true},
      {id: 4, department: 'A', statement: 'Old statement', statementSent: false, completed: false},
      {id: 5, department: 'A', statement: 'Prior statement', statementSent: true, withOffice: true},
      {id: 6, department: 'A', statement: 'Prior statement', statementSent: true, toDeptNote: true, completed: false},
      {id: 7, department: 'A', statement: 'Signed', signed: true},
      {id: 8, department: 'A', statement: 'Closed', status: 'closed'},
      {id: 9, department: 'A', statement: 'Legacy submitted'},
      {id: 10, department: 'A', statement: 'Discussion', statementSent: true, forDiscussion: true},
      {id: 11, department: 'A', statement: '   ', statementSent: true}
    ];
    updateStats();
  `, c);
  assert.equal(vm.runInContext('roleAll().length', c), 11);
  assert.match(vm.runInContext("elements['stats-grid'].innerHTML", c), /stat-number">11</);
  assert.equal(vm.runInContext("scoped().map(a => a.id).join(',')", c), '3,9');
  vm.runInContext("adminDeptFilter = 'B'", c);
  assert.equal(vm.runInContext('scoped().length', c), 0);
  assert.equal(vm.runInContext('roleAll().length', c), 11);
  vm.runInContext("adminDeptFilter = null; currentTab = 'done'", c);
  assert.equal(vm.runInContext("scoped().map(a => a.id).join(',')", c), '7,8');
});
test('department draft save does not forward; explicit send routes the statement and clears office flags', () => {
  const c = fixture('dept');
  vm.runInContext(`appointments = [{id: 1, department: 'A', withOffice: true, toDeptNote: true}]; elements['st-text'].value = 'Synthetic statement'; saveStatement(false);`, c);
  assert.equal(vm.runInContext('appointments[0].statementSent', c), false);
  assert.equal(vm.runInContext('readyForDirector(appointments[0])', c), false);
  vm.runInContext('saveStatement(true)', c);
  assert.equal(vm.runInContext('readyForDirector(appointments[0])', c), true);
  assert.equal(vm.runInContext('appointments[0].completed && !appointments[0].withOffice && !appointments[0].toDeptNote', c), true);
});
test('empty statement cannot be submitted to the director', () => {
  const c = fixture('dept');
  vm.runInContext("appointments = [{id: 1, statementSent: false}]; elements['st-text'].value = ' '; saveStatement(true)", c);
  assert.equal(vm.runInContext('saved', c), 0);
  assert.equal(vm.runInContext('alerts.length', c), 1);
});
test('department requests reach the office; office reply returns to department until resubmission', () => {
  const c = fixture('dept');
  vm.runInContext("appointments = [{id: 1, department: 'A', statement: 'Prior', statementSent: true}]; sendThread(); currentUser.role = 'admin'; adminThreadFilter = true;", c);
  assert.equal(vm.runInContext('scoped().length', c), 1);
  assert.equal(vm.runInContext('readyForDirector(appointments[0])', c), false);
  vm.runInContext('sendThread()', c);
  assert.equal(vm.runInContext('appointments[0].statementSent', c), false);
  assert.equal(vm.runInContext('appointments[0].toDeptNote', c), true);
  assert.equal(vm.runInContext('scoped().length', c), 0);
  assert.equal(vm.runInContext('readyForDirector(appointments[0])', c), false);
});
function contrast(a,b) {
  const lum = hex => {
    const rgb = hex.match(/[\da-f]{2}/gi).map(v => parseInt(v,16)/255).map(v => v <= .04045 ? v/12.92 : ((v+.055)/1.055)**2.4);
    return .2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2];
  };
  const x=lum(a), y=lum(b); return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);
}
test('dialog palette provides WCAG AA contrast for names, hints, success/error text and buttons', () => {
  const dom = new JSDOM(html);
  const css = dom.window.document.getElementById('dialog-contrast-theme').textContent;
  for (const [fg,bg] of [['12291f','ffffff'], ['12291f','f2f6f3'], ['435b4e','f2f6f3'], ['075536','ffffff'], ['744b00','ffffff'], ['a12222','ffffff'], ['ffffff','00633f'], ['173d28','e7eee9'], ['596e62','ffffff']]) {
    assert.ok(contrast(fg,bg) >= 4.5, `${fg} on ${bg}`);
    assert.ok(css.includes('#' + fg) || html.includes('#' + fg));
  }
  for (const surface of ['.login-card', '.statement-card', '.settings-card', '.sign-card']) assert.ok(css.includes(surface));
  assert.match(css, /background: #ffffff/);
  assert.match(css, /:focus-visible/);
  dom.window.close();
});
