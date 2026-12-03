const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {JSDOM} = require('jsdom');
const html = fs.readFileSync('index.html', 'utf8');
function block(start, end) {
  const a = html.indexOf(start), b = html.indexOf(end, a);
  assert.ok(a >= 0 && b > a);
  return html.slice(a, b);
}
function fixture() {
  const dom = new JSDOM(html, {runScripts: 'outside-only', url: 'https://synthetic.test/'});
  const {window} = dom;
  window.eval(`
    var currentUser = {role: 'director', name: 'Synthetic director'};
    var appointments = [{id: 1, department: 'Synthetic department', statement: 'Synthetic statement'}];
    var stEditingId = null, opEditingId = null;
    function render() {} function saveAppointments() {}
  `);
  for (const [a,b] of [
    ['        function actionButtons(a)', '        function roleAll()'],
    ['        function openStatement(id)', '        function saveStatement(send = true)'],
    ['        function openOpinion(id)', '        let threadEditingId']
  ]) window.eval(block(a,b));
  return dom;
}
test('all director actions are visible even when no opinion has been saved', () => {
  const dom = fixture();
  const container = dom.window.document.createElement('div');
  container.innerHTML = dom.window.actionButtons({id: 1});
  for (const handler of ['openTemplate', 'openOpinion', 'openFiles', 'openStatement', 'signAppointment', 'returnToStatement', 'toggleDiscussion']) {
    const button = container.querySelector(`[onclick="${handler}(1)"]`);
    assert.ok(button, handler);
    assert.equal(button.type, 'button');
    assert.match(button.textContent, /[\u0600-\u06ff]/, 'action has an Arabic text label, not only an emoji');
  }
  dom.window.close();
});
test('signed requests retain signature cancellation, statement editing and return actions', () => {
  const dom = fixture();
  const container = dom.window.document.createElement('div');
  container.innerHTML = dom.window.actionButtons({id: 1, signed: true, forDiscussion: true});
  assert.match(container.querySelector('[onclick="signAppointment(1)"]').textContent, /إلغاء التوقيع/);
  assert.ok(container.querySelector('[onclick="returnToStatement(1)"]'));
  assert.ok(container.querySelector('[onclick="openStatement(1)"]'));
  assert.match(container.querySelector('[onclick="toggleDiscussion(1)"]').textContent, /إلغاء المناقشة/);
  dom.window.close();
});
test('opening statement and opinion dialogs preserves save buttons and existing handlers', () => {
  const dom = fixture();
  const {window} = dom, doc = window.document;
  window.openStatement(1);
  assert.equal(doc.getElementById('statement-overlay').style.display, 'flex');
  assert.notEqual(doc.getElementById('st-save-btn').style.display, 'none');
  assert.equal(doc.getElementById('st-save-btn').getAttribute('onclick'), 'saveStatement(false)');
  assert.equal(doc.getElementById('st-text').readOnly, false);
  window.openOpinion(1);
  assert.equal(doc.getElementById('opinion-overlay').style.display, 'flex');
  assert.ok(doc.querySelector('#opinion-overlay [onclick="saveOpinion()"]'));
  assert.ok(doc.querySelector('#sign-overlay [onclick="saveSignature()"]'));
  assert.ok(doc.querySelector('#appointment-form [type="submit"]'));
  dom.window.close();
});
test('director can still edit a signed statement while the department signed lock remains intact', () => {
  const dom = fixture();
  const {window} = dom;
  window.eval('appointments[0].signed = true');
  window.openStatement(1);
  assert.equal(window.document.getElementById('st-text').readOnly, false);
  window.eval("currentUser = {role: 'dept', name: 'Synthetic staff'}");
  window.openStatement(1);
  assert.equal(window.document.getElementById('st-text').readOnly, true);
  assert.equal(window.document.getElementById('st-save-btn').style.display, 'none');
  dom.window.close();
});

function combinedFixture() {
  const dom = fixture();
  const {window} = dom;
  window.eval(`
    var META = {directorSignature: 'synthetic-signature'}, savedStates = [], confirmation = true, signatureOpened = false;
    saveAppointments = function () { savedStates.push(JSON.parse(JSON.stringify(appointments))); };
    function confirm() { return confirmation; }
    function openSignature() { signatureOpened = true; }
    function waNotify() {}
  `);
  for (const [a,b] of [
    ['        function saveOpinion(', '        let filesEditingId'],
    ['        function signAppointment(id)', '        function toggleDiscussion(id)'],
    ['        function returnToStatement(id)', '        function requestStatementEdit(id)']
  ]) window.eval(block(a,b));
  window.openOpinion(1);
  window.document.getElementById('op-text').value = ' Updated synthetic opinion ';
  return dom;
}
test('opinion dialog groups save/sign, save/return, and opinion-only actions with their handlers', () => {
  const dom = combinedFixture(), doc = dom.window.document;
  for (const handler of ["saveOpinion('sign')", "saveOpinion('return')", 'saveOpinion()']) {
    assert.ok(doc.querySelector(`#opinion-overlay button[onclick="${handler}"]`), handler);
  }
  dom.window.close();
});
test('save and sign saves the edited opinion first and then signs the same request', () => {
  const dom = combinedFixture(), w = dom.window;
  w.saveOpinion('sign');
  assert.equal(w.eval('savedStates[0][0].directorOpinion'), 'Updated synthetic opinion');
  assert.equal(w.eval('savedStates[0][0].signed'), undefined);
  assert.equal(w.eval('appointments[0].signed'), true);
  assert.equal(w.eval('appointments[0].directorOpinion'), 'Updated synthetic opinion');
  assert.equal(w.eval('opEditingId'), null);
  dom.window.close();
});
test('save and return preserves the new opinion and returns the request only after confirmation', () => {
  const dom = combinedFixture(), w = dom.window;
  w.eval('appointments[0].signed = true; appointments[0].statementSent = true; appointments[0].completed = true');
  w.saveOpinion('return');
  assert.equal(w.eval('appointments[0].directorOpinion'), 'Updated synthetic opinion');
  assert.equal(w.eval('appointments[0].statementSent'), false);
  assert.equal(w.eval('appointments[0].signed'), false);
  assert.equal(w.eval('appointments[0].completed'), false);
  dom.window.close();
});
test('cancelling the return still saves the opinion without returning the request', () => {
  const dom = combinedFixture(), w = dom.window;
  w.eval('confirmation = false; appointments[0].statementSent = true');
  w.saveOpinion('return');
  assert.equal(w.eval('appointments[0].directorOpinion'), 'Updated synthetic opinion');
  assert.equal(w.eval('appointments[0].statementSent'), true);
  assert.equal(w.eval('appointments[0].returnedAt'), undefined);
  dom.window.close();
});
test('opinion-only action does not sign or return and a missing signature never signs silently', () => {
  const dom = combinedFixture(), w = dom.window;
  w.saveOpinion();
  assert.equal(w.eval('appointments[0].directorOpinion'), 'Updated synthetic opinion');
  assert.equal(w.eval('appointments[0].signed'), undefined);
  assert.equal(w.eval('appointments[0].returnedAt'), undefined);
  w.openOpinion(1);
  w.eval('META = {}; confirmation = true');
  w.saveOpinion('sign');
  assert.equal(w.eval('appointments[0].signed'), undefined);
  assert.equal(w.eval('signatureOpened'), true);
  dom.window.close();
});
test('save-and-sign cannot accidentally cancel an existing signature', () => {
  const dom = combinedFixture(), w = dom.window;
  w.eval('appointments[0].signed = true');
  w.openOpinion(1);
  assert.equal(w.document.getElementById('op-save-sign').disabled, true);
  w.saveOpinion('sign');
  assert.equal(w.eval('appointments[0].signed'), true);
  dom.window.close();
});
test('missing requests and non-director combined actions do not write', () => {
  const dom = combinedFixture(), w = dom.window;
  w.eval("currentUser.role = 'dept'");
  w.saveOpinion('sign');
  assert.equal(w.eval('savedStates.length'), 0);
  w.eval("currentUser.role = 'director'; appointments = []");
  w.saveOpinion('return');
  assert.equal(w.eval('savedStates.length'), 0);
  dom.window.close();
});
