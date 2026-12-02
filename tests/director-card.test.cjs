const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {JSDOM} = require('jsdom');
const html = fs.readFileSync('index.html', 'utf8');
function block(a, b) { const start=html.indexOf(a); return html.slice(start, html.indexOf(b, start)); }
function fixture() {
  const c=vm.createContext({console});
  vm.runInContext(`
    var appointments = [
      {id:1, department:'A', statement:'Submitted', statementSent:true},
      {id:2, department:'B', statement:'Submitted', statementSent:true},
      {id:3, department:'A', statement:'Draft', statementSent:false},
      {id:4, department:'A', statement:'Signed', statementSent:true, signed:true},
      {id:5, department:'A', statement:'Closed', statementSent:true, status:'closed'},
      {id:6, department:'A', statement:'Clarification', statementSent:true, withOffice:true},
      {id:7, department:'A', statement:'Returned', statementSent:false, completed:false}
    ];
    var currentUser={role:'admin',dept:'A'}, currentTab='active';
    var adminDeptFilter=null, adminThreadFilter=false, adminStatusFilter=false, adminDirectorFilter=false;
    var grid={innerHTML:''};
    var document={getElementById:()=>grid};
    function normStr(s){return s || '';}
    function switchTab(tab){currentTab=tab;}
    function scheduleRender(){}
  `,c);
  for(const [a,b] of [
    ['        function baseScoped()', '        function switchTab(tab)'],
    ['        function statShowAll()', '        function threadNoteLine(a)'],
    ['        function roleAll()', '        const ALERT_OFFICE_MAILS']
  ]) vm.runInContext(block(a,b),c);
  return c;
}
function card(c) {
  vm.runInContext('updateStats()',c);
  const dom=new JSDOM(vm.runInContext('grid.innerHTML',c));
  const element=dom.window.document.querySelector('[onclick="statShowDirector()"]');
  const value=element && {text:element.textContent, number:element.querySelector('.stat-number').textContent, active:element.classList.contains('active')};
  dom.window.close();return value;
}
test('office director card counts the exact director inbox, across departments',()=>{
  const c=fixture();
  assert.equal(card(c).number,'2');
  assert.match(card(c).text,/الطلبات عند المدير العام/);
  vm.runInContext("currentUser.role='director'",c);
  assert.equal(vm.runInContext("scoped().map(a=>a.id).join(',')",c),'1,2');
  assert.equal(card(c),null);
  vm.runInContext("currentUser.role='dept'",c);
  assert.equal(card(c),null);
});
test('clicking the office card clears other filters, opens active tab and toggles the director list',()=>{
  const c=fixture();
  vm.runInContext("adminDeptFilter='A'; adminThreadFilter=true; adminStatusFilter=true; currentTab='done'; statShowDirector()",c);
  assert.equal(vm.runInContext("scoped().map(a=>a.id).join(',')",c),'1,2');
  assert.equal(vm.runInContext('adminDeptFilter === null && !adminThreadFilter && !adminStatusFilter',c),true);
  assert.equal(vm.runInContext('currentTab',c),'active');
  assert.equal(card(c).active,true);
  vm.runInContext('statShowDirector()',c);
  assert.equal(card(c).active,false);
  assert.equal(vm.runInContext('scoped().length',c),6);
});
test('other dashboard cards reset the director filter and signed requests immediately leave its count',()=>{
  for(const action of ["statShowAll()", "statShowDone()", "statShowThread()", "statShowNoStatus()", "statDeptUnder('A')"]) {
    const c=fixture();vm.runInContext('statShowDirector(); '+action,c);
    assert.equal(vm.runInContext('adminDirectorFilter',c),false,action);
  }
  const c=fixture();vm.runInContext('appointments[0].signed=true',c);
  assert.equal(card(c).number,'1');
});
