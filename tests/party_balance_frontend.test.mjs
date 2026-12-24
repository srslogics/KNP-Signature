import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = name => fs.readFileSync(new URL(`../frontend/js/${name}.js`, import.meta.url), 'utf8');
function context(extra = {}) {
  return vm.createContext({console, URLSearchParams, setTimeout, clearTimeout,
    localStorage:{getItem:()=>null}, ...extra});
}

test('billing and both payment directions use the primary balance, including zero', () => {
  const app = context();
  vm.runInContext(source('retail'), app);
  for (const balance of [1250, 0, -100]) {
    const profile = {balance_after:balance, receivable_balance:-200, payable_balance:1400};
    assert.equal(app.getPartyDisplayBalance(profile), balance);
    assert.equal(app.getPartyPaymentBalance(profile), balance);
    assert.equal(app.partyHasResolvedBalance(profile), true);
  }
  assert.equal(app.partyHasResolvedBalance({receivable_balance:100}), false);
});

for (const type of ['Dealer', 'Vendor']) {
  test(`${type} WhatsApp uses the primary party balance`, async () => {
    const values = {'.dealerParty':'Example', '.vendorParty':'Example'};
    const row = {querySelector:selector=>({value:values[selector] || '1'})};
    let captured;
    const app = context({document:{getElementById:()=>({value:'2026-09-03'})}});
    vm.runInContext(source('upload'), app);
    app.fetchUploadPartyDetails = async () => ({phone:'919999999999',balance:1250,receivable:-200,payable:1400});
    app.openUploadWhatsApp = (phone, message) => {captured={phone,message};};
    app.showToast = () => {};
    await app[`send${type}EntryOnWhatsApp`]({closest:()=>row});
    assert.match(captured.message, /Balance: Rs 1,250\.00/);
    assert.doesNotMatch(captured.message, /1,400\.00|-200\.00/);
    assert.equal(captured.phone, '919999999999');
  });
}

function element() {
  return {children:[], value:'', innerText:'',
    set innerHTML(value) {this.children=[]; this.markup=value;},
    appendChild(child) {this.children.push(child);},
    querySelector() {return this.children[0] ||= element();}};
}

test('ledger renders one running Balance column and carries an empty period opening', async () => {
  const fields = Object.fromEntries(['party','ledgerStartDate','ledgerEndDate','ledgerBody','totalBalance','partySummary'].map(id=>[id,element()]));
  fields.party.value='Example';
  let response = {total_balance:1250,summary:{opening_balance:1000,total_sales:50,total_purchase:500,total_received:200,total_paid:100},
    ledger:[{date:'2026-09-03',type:'SALE',amount:50,balance:1250}]};
  const app = context({document:{getElementById:id=>fields[id],createElement:element},
    apiCall:async()=>response,showToast:()=>{}});
  vm.runInContext(source('ledger'), app);
  await app.searchLedger();
  assert.match(fields.totalBalance.innerText,/1,250/);
  assert.equal(fields.ledgerBody.children[0].children.length,6);
  assert.match(fields.ledgerBody.children[0].children[5].innerText,/1,250/);
  assert.equal(fields.partySummary.children[0].children[0].innerText,'Opening Balance');
  response={...response,ledger:[]};
  await app.searchLedger();
  assert.match(fields.totalBalance.innerText,/1,250/);
  assert.match(fields.ledgerBody.markup,/colspan="6"/);
});

test('ledger switches to receivable and payable columns from the cutover', async () => {
  const fields = Object.fromEntries([
    'party','ledgerStartDate','ledgerEndDate','ledgerBody','ledgerHead','totalBalance',
    'receivableBalance','payableBalance','partySummary'
  ].map(id=>[id,element()]));
  fields.party.value='AMAR';
  const accountCards = [{hidden:true},{hidden:true}];
  const table = {classList:{toggle:()=>{}}};
  const app = context({document:{
    getElementById:id=>fields[id], createElement:element,
    querySelectorAll:()=>accountCards,
    querySelector:selector=>selector==='.ledger-table' ? table : null
  }, apiCall:async()=>({
    ledger_mode:'account', total_balance:156386.84,
    balances:{receivable:156386.84,payable:0},
    summary:{opening_receivable:0,opening_payable:0,total_sales:0,total_purchase:0,total_received:0,total_paid:0},
    ledger:[{date:'2026-09-05',account:'RECEIVABLE',type:'OPENING RECEIVABLE',amount:156386.84,
      debit:156386.84,credit:0,account_balance:156386.84,net_balance:156386.84}]
  }), showToast:()=>{}});
  vm.runInContext(source('ledger'), app);
  await app.searchLedger();
  assert.equal(accountCards.every(card=>card.hidden===false),true);
  assert.match(fields.receivableBalance.innerText,/156,386\.84/);
  assert.equal(fields.ledgerBody.children[0].children.length,9);
  assert.equal(fields.partySummary.children[0].children[0].innerText,'Opening Receivable');
});

test("network failures never replay writes, GETs can recover", async () => {
  let calls = 0;
  const app = context({window:{}, fetch:async () => {
    if (++calls === 1) throw new Error("network");
    return {ok:true};
  }});
  vm.runInContext(source("api"), app);
  app.wait = async () => {};
  for (const method of ["POST", "PUT", "DELETE"]) {
    calls = 0;
    await assert.rejects(app.fetchWithRetry("/test", {method}), /network/);
    assert.equal(calls, 1);
  }
  calls = 0;
  assert.ok((await app.fetchWithRetry("/test", {})).ok);
  assert.equal(calls, 2);
});

test("cached reports follow outlet, user, and subsequent writes", async () => {
  const values = {};
  let counter = 0;
  const app = context({window:{}, localStorage:{getItem:k=>values[k]},
    document:{getElementById:()=>null}, fetch:async()=>({ok:true,json:async()=>++counter})});
  vm.runInContext(source("api"), app);
  const read = () => app.apiCall("/daily-sheet", "GET", null, {}, {cache:true});
  assert.equal(await read(), 1);
  assert.equal(await read(), 1);
  values.STOCKPILOT_SELECTED_OUTLET_ID = "second";
  assert.equal(await read(), 2);
  values.STOCKPILOT_AUTH_TOKEN = "other";
  assert.equal(await read(), 3);
  await app.apiCall("/entries/payment", "POST");
  assert.equal(await read(), 5);
});

test("offline sync keeps other outlets and newly queued bills", async () => {
  let queue = [{id:"local-1",outlet_id:"one",request_id:"key"}, {id:"local-2",outlet_id:"two"}];
  const app = context({navigator:{onLine:true},getSelectedOutletId:()=>"one",
    localStorage:{getItem:()=>JSON.stringify(queue),setItem:(_,v)=>{queue=JSON.parse(v);}},
    apiCall:async (_,method,body)=>{
      assert.equal(JSON.parse(body).request_id,"key");
      queue.push({id:"local-3",outlet_id:"one"});
      return {bill:{id:"key"}};
    }});
  vm.runInContext(source("retail"), app);
  for (const fn of ["renderRetailOfflineBanner","loadRetailBills","refreshRetailBillNumber","loadDressedStock"]) app[fn]=()=>{};
  await app.syncPendingRetailBills(true);
  assert.deepEqual(queue.map(b=>b.id),["local-2","local-3"]);
});

test('part payment validates the entered amount before save or offline sync', async () => {
  const fields = {date:'2026-12-25', settlementType:'partial', paymentMode:'Cash', customerName:'Buyer'};
  const messages = [];
  const requests = [];
  const app = context({
    showToast: msg => messages.push(msg),
    getSelectedOutletId: () => 'outlet',
    apiCall: async (url, method, body) => {
      requests.push(JSON.parse(body));
      return {error:'Stop after inspecting request'};
    }
  });
  vm.runInContext(source('retail'), app);
  app.retailField = (_, key) => ({value:fields[key] || ''});
  app.collectRetailItemsFromForm = () => [{amount:820}];
  app.getRetailPartyBalance = () => 0;
  app.draftRequest = () => ({id:'test'});
  for (const amount of ['', '0', '-1', '820', '900']) {
    fields.paidAmount = amount;
    await app.saveRetailBill();
    assert.equal(requests.length, 0);
    assert.match(messages.pop(), /payment|exceeds/i);
  }
  fields.paidAmount = '300';
  assert.equal(app.buildRetailBillFromForm().outstanding_amount, 520);
  await app.saveRetailBill();
  assert.equal(requests[0].settlement_type, 'partial');
  assert.equal(requests[0].paid_amount, 300);
  assert.equal(requests[0].payment_mode, 'Cash');
});
