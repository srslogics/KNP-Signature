import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../frontend/js/upload.js', import.meta.url), 'utf8');
const date = '2026-12-25';
const items = ['BB','CB','COCREL','LEGOAN','DP'].map((item, i) =>
  ({item, actual_nag:i ? 0 : 39, actual_stock:i ? 0 : 78}));
function setup(apiCall) {
  const rows = items.map(item => {
    const inputs = {'.actualItem':{value:item.item}, '.actualNag':{value:String(item.actual_nag)},
      '.actualWeight':{value:String(item.actual_stock)}};
    return {querySelector:key => inputs[key]};
  });
  const container = {countState:{date, processed:true, revision:'old', outlet:'1', outlet_id:'1'},
    querySelectorAll:selector => selector === 'input' ? [] : rows};
  const nodes = {actualStockRows:container, processDate:{value:date}, processSave:{}, processReload:{}};
  const messages = [];
  const context = vm.createContext({URLSearchParams, apiCall, getSelectedOutletId:()=>'1',
    window:{confirm:()=>true}, clearApiCache(){}, showToast(){},
    document:{getElementById:id=>nodes[id]}});
  vm.runInContext(source, context);
  context.setProcessDaySummary = (...args) => messages.push(args);
  return {context, messages, container, rows};
}
const saved = {status:'success', date, revision:'new', outlet_id:'1', items, processed:true};

test('only reports success after matching the committed counts, including zero', async () => {
  const calls = [];
  const {context, messages, container} = setup(async (url, method) => {
    calls.push([url, method]);
    return method === 'POST' ? {...saved, adjusted_profit:0} : saved;
  });
  await Promise.all([context.processDay(), context.processDay()]);
  assert.equal(calls.length, 2);
  assert.match(calls[0][0], /revision=old&confirm_replace=true/);
  assert.equal(messages.at(-1)[0], 'success');
  assert.match(messages.at(-1)[2].at(-1), /₹0/);
  assert.equal(container.countState.revision, 'new');
});

for (const failure of ['lost response', 'wrong revision', 'wrong kg', 'missing count', 'wrong outlet']) {
  test('never confirms a save with ' + failure, async () => {
    const {context, messages, container} = setup(async (_, method) => {
      if (failure === 'lost response') throw Error();
      if (method === 'POST') return saved;
      const result = structuredClone(saved);
      if (failure === 'wrong revision') result.revision = 'stale';
      if (failure === 'wrong kg') result.items[0].actual_stock++;
      if (failure === 'missing count') result.items[1].actual_nag = null;
      if (failure === 'wrong outlet') result.outlet_id = '2';
      return result;
    });
    await context.processDay();
    assert.equal(messages.at(-1)[0], 'error');
    assert.equal(container.countState.revision, 'old');
    assert.equal(container.saving, false);
  });
}

test('blank counts and cancelled replacements send no POST', async () => {
  let calls = 0;
  const {context, rows} = setup(async () => {calls++;});
  rows[2].querySelector('.actualNag').value = '';
  await context.processDay();
  rows[2].querySelector('.actualNag').value = '0';
  context.window.confirm = () => false;
  await context.processDay();
  assert.equal(calls, 0);
});
