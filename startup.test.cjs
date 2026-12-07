const vm = require('node:vm');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const source = fs.readFileSync(__dirname + '/tencent-meeting-export.user.js', 'utf8');
function boot({oldFlag = false, lockedFetch = false} = {}) {
  const nodes = [];
  function element() { return {style:{},children:[],appendChild(child){this.children.push(child);nodes.push(child);}}; }
  const root = element();
  const document = {body:root,documentElement:root,createElement:element,
    getElementById:id=>nodes.find(n=>n.id===id)||null};
  const window = {__tmDlV4:oldFlag,fetch:async()=>({})};
  if (lockedFetch) Object.defineProperty(window,'fetch',{writable:false});
  function XMLHttpRequest() {}
  XMLHttpRequest.prototype.open = ()=>{};
  XMLHttpRequest.prototype.send = ()=>{};
  const context = vm.createContext({window,document,XMLHttpRequest,console,setTimeout});
  vm.runInContext(source,context);
  assert.equal(nodes.filter(n=>n.textContent?.includes('完整逐字稿')).length,1);
  vm.runInContext(source,context);
  assert.equal(nodes.filter(n=>n.textContent?.includes('完整逐字稿')).length,1);
}
boot();
boot({oldFlag:true});
boot({lockedFetch:true});
console.log('Full startup, old-version flag, optional hook failure and duplicate startup passed');
