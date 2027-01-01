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
  test(`${type} WhatsApp uses verified saved amounts and rejects changed drafts`, async () => {
    const field={value:'Example'};
    const row={isConnected:true,querySelectorAll:()=>[field]};
    let captured,requests=0;
    const app=context({row,document:{getElementById:()=>({value:'2026-09-03'})},
      window:{open:()=>null},getSelectedOutletId:()=>'north',getAuthToken:()=>'demo',
      showToast:()=>{},confirm:()=>true,apiCall:async(url,method,body)=>{
        requests++;
        assert.equal(url,'/reports/document');
        assert.equal(JSON.parse(body).id,'saved');
        return {revision:'test',phone:'919999999999',party:'Example',document:{type,date:'2026-09-03',old_balance:1250,active_balance:1570,
          item:'BB',kg:2,rate:160,nag:1,total:320}};
      }});
    vm.runInContext(source('upload'),app);
    vm.runInContext(source('retail'),app);
    app.openRetailWhatsAppConversation=(phone,message)=>{captured={phone,message};return true;};
    const send=()=>app[`send${type}EntryOnWhatsApp`]({closest:()=>row});
    await send();
    assert.equal(requests,0);
    vm.runInContext("savedEntryRows.set(row,{signature:entrySignature(row),id:'saved'})",app);
    await send();
    assert.match(captured.message,/Previous balance Rs 1,?250\.00/);
    assert.match(captured.message,/Active Balance: Rs 1570\.00/);
    assert.equal(captured.phone,'919999999999');
    field.value='Changed';
    await send();
    assert.equal(requests,2);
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

test('part payment validates the entered amount before save or offline sync', async () => {
  const fields = {date:'2026-12-25', settlementType:'partial', paymentMode:'Cash', customerName:'Buyer'};
  const messages = [];
  const requests = [];
  const app = context({
    document:{getElementById:()=>null}, localStorage: billingStorage(),
    showToast: msg => messages.push(msg),
    getSelectedOutletId: () => 'outlet',
    apiCall: async (url, method, body) => {
      requests.push(JSON.parse(body));
      return {error:'Stop after inspecting request'};
    }
  });
  vm.runInContext(source('retail'), app);
  app.retailField = (_, key) => ({value:fields[key] || ''});
  app.collectRetailItemsFromForm = () => [{item_name:'BB', quantity:1, amount:820}];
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

function billingStorage() {
  const data = new Map();
  return {
    get length() { return data.size; },
    key:i=>Array.from(data.keys())[i],
    getItem:k=>data.get(k) ?? null,
    setItem:(k,v)=>data.set(k,v),
    removeItem:k=>data.delete(k)
  };
}

const draft = {
  outlet_id:'one', date:'2026-12-25', bill_number:'1', customer_name:'Buyer',
  payment_mode:'Cash', paid_amount:300, total_amount:820, outstanding_amount:520, ice_amount:0,
  settlement_type:'partial', items:[{item_name:'BB', quantity:1, weight:2, amount:820, unit:'KGS', line_type:'STANDARD'}]
};

function billing(apiCall, localStorage=billingStorage()) {
  const messages = [];
  const app = context({navigator:{onLine:true}, getSelectedOutletId:()=>'one', localStorage,
    document:{getElementById:()=>null}, apiCall, messages, showToast:s=>messages.push(s),
    console:{warn(){},error(){}}});
  vm.runInContext(source('retail'), app);
  app.draftRequest = () => ({id:'key'});
  app.buildRetailBillFromForm = () => ({...draft});
  for (const name of ['renderRetailPreview','renderRetailBillHistory','rememberRetailBillInHistory']) app[name]=()=>{};
  return app;
}

const success = {status:'success', verified:true, bill:{...draft, id:'key', bill_number:'21'}};

test('only a verified match clears a pending bill across a reload', async () => {
  const storage = billingStorage();
  const app = billing(async()=>{throw Error('Failed to fetch');},storage);
  await app.saveRetailBill();
  assert.match(app.messages.at(-1), /Pending confirmation/);
  const retry = billing(null,storage);
  const pending = retry.getPendingRetailBills();
  assert.equal(pending.length,1);
  assert.match(retry.pendingNotice(pending), /820.00.*520.00/);
  for (const response of [{},null,{error:'already exists'}, {...success,verified:false},
      ...[{id:'wrong'},{date:'2026-12-26'},{outlet_id:'other'},{paid_amount:290},
        {total_amount:830},{items:[]},{customer_name:'Other'},{payment_mode:'Credit'}]
        .map(fields=>({...success,bill:{...success.bill,...fields}}))]) {
    retry.apiCall = async()=>response;
    await retry.syncPendingRetailBills(true);
    assert.equal(retry.getPendingRetailBills().length,1);
  }
  retry.apiCall = async (url,method,body) => {
    assert.equal(JSON.parse(body).request_id,'key');
    retry.queueRetailBillForSync({...draft,request_id:'different'});
    return success;
  };
  retry.queueRetailBillForSync({...draft,request_id:'other',outlet_id:'two'});
  await retry.syncPendingRetailBills();
  assert.deepEqual(Array.from(retry.allPendingRetailBills(), b=>b.request_id).sort(),['different','other']);
});

test('an empty success response never triggers a saved toast',async()=>{
  const app=billing(async()=>({}));
  await app.saveRetailBill();
  assert.equal(app.messages.some(m=>/saved/i.test(m)),false);
  assert.equal(app.getPendingRetailBills().length,1);
});

test('save persists before network request and clears only on confirmation',async()=>{
  let stored;
  const app=billing(async()=>{stored=app.getPendingRetailBills().length;return success;});
  await app.saveRetailBill();
  assert.equal(stored,1);
  assert.equal(app.getPendingRetailBills().length,0);
  assert.match(app.messages.at(-1),/21 saved and verified/);
});

test('storage failure prevents transmission and false success',async()=>{
  let called=false;
  const app=billing(async()=>{called=true;}, {getItem:()=>null,setItem(){throw Error('quota');}});
  await app.saveRetailBill();
  assert.equal(called,false);
  assert.match(app.messages.at(-1),/Not sent/);
});

test('partially filled rows are not silently filtered out',()=>{
  const row=values=>({dataset:{lineType:'STANDARD'},querySelector:key=>({value:values[key]||''})});
  const app=billing(null);
  app.isCombinedRetailBillingPage=()=>true;
  app.document.querySelectorAll=selector=>selector.includes('Regular')?
    [row({'.retailItemName':'BB','.retailQty':'1','.retailAmount':'100'}),row({}),row({'.retailAmount':'40'})]:[];
  const items=app.collectRetailItemsFromForm('regular');
  assert.equal(items.length,2);
  assert.match(app.retailLineError(items),/Item 2/);
  assert.match(app.retailLineError([{line_type:'DRESSED',item_name:'D',weight:0,amount:50}]),/weight/);
});

test('existing offline queue keeps rejected rows and other outlets',async()=>{
  const store=billingStorage();
  const first={...draft,id:'local-key',request_id:'key'};
  const second={...draft,id:'local-2',request_id:'2',outlet_id:'two'};
  store.setItem('stockpilot.retail.pending',JSON.stringify([first,second]));
  const app=billing(async()=>({error:'Conflict',conflict:true}),store);
  await app.syncPendingRetailBills(true);
  assert.equal(app.allPendingRetailBills().length,2);
  app.apiCall=async()=>success;
  await app.syncPendingRetailBills(true);
  assert.deepEqual(Array.from(app.allPendingRetailBills(),b=>b.id),['local-2']);
});

test('dashboard shows pending exposure separately and expands discrepancies',async()=>{
  const app=billing(async()=>({date:draft.date,count:1,billed:820,received:300,
    sales:0,outstanding:520,issues:[{number:'7',outlet:'Main',amount:820,reason:'Missing posting'}]}));
  const summary={}, span={}, details={rows:[],replaceChildren(){this.rows=[];},appendChild(el){this.rows.push(el)}};
  const panel={querySelector:s=>s==='summary'?summary:details};
  const warning={querySelector:()=>span};
  app.window={addEventListener(){}};
  app.document={getElementById:id=>id==='pendingBilling'?warning:panel,createElement:()=>({})};
  vm.runInContext(source('dashboard'),app);
  app.queueRetailBillForSync({...draft,request_id:'key'});
  app.showPendingBilling();
  assert.equal(warning.hidden,false);
  assert.match(span.textContent,/820.00.*520.00/);
  await app.loadDailyBillCheck(draft.date,0);
  assert.equal(panel.open,true);
  assert.match(details.rows.at(-1).textContent,/Bill 7.*Missing posting/);
});

test("only concurrent cached reads share a request and writes separate generations", async () => {
  const pending = [];
  const app = context({window:{}, document:{getElementById:()=>null},
    fetch: async (_, options) => {
      if (options.method === "POST") return {ok:true, json:async()=>({status:"success"})};
      return new Promise(resolve => pending.push(value=>resolve({ok:true, json:async()=>value})));
    }});
  vm.runInContext(source("api"), app);
  const read = () => app.apiCall("/party-directory","GET",null,{}, {cache:true});
  const first = read(), second = read();
  assert.equal(pending.length,1);
  await app.apiCall("/party-directory","POST");
  const fresh = read();
  assert.equal(pending.length,2);
  pending[1](2);
  pending[0](1);
  assert.deepEqual(await Promise.all([first,second,fresh]),[1,1,2]);
  assert.equal(await read(),2);
  const verify = [app.apiCall("/process-day/items"),app.apiCall("/process-day/items")];
  assert.equal(pending.length,4);
  pending[2](3);
  pending[3](4);
  assert.deepEqual(await Promise.all(verify),[3,4]);
});

test("overlapping party profile reads share work without caching a balance", async () => {
  let calls = 0;
  const app = context({window:{},fetch:async()=>({ok:true,json:async()=>++calls})});
  vm.runInContext(source("api"),app);
  const read = () => app.apiCall("/party/profile?name=example");
  assert.deepEqual(await Promise.all([read(),read()]),[1,1]);
  assert.equal(await read(),2);
});

test("stalled ledger body recovers once, concurrent reads share work and later reads stay fresh", async () => {
  let calls = 0;
  const timers = [];
  const app = context({window:{}, AbortController,
    setTimeout:(fn,ms)=>{ timers.push(ms); return setTimeout(fn, 5); },
    fetch:async (_, {signal})=>{
      const n = ++calls;
      return {ok:true,status:200,json:()=> n === 1
        ? new Promise((_,reject)=>signal.addEventListener("abort",()=>reject(signal.reason)))
        : Promise.resolve({total_balance:n})};
    }});
  vm.runInContext(source('api'), app);
  app.wait = async()=>{};
  const read = () => app.apiCall('/party/ledger?name=test&page_size=100&page=0');
  const [a,b] = await Promise.all([read(),read()]);
  assert.equal(a.total_balance,2);
  assert.equal(b.total_balance,2);
  assert.deepEqual(timers,[3200,5000]);
  assert.equal((await read()).total_balance,3);
});

test("interactive reads stop after two failed attempts and never retry a rejected request", async () => {
  let calls = 0;
  const app = context({window:{}, AbortController, fetch:async()=>({status:++calls <= 2 ? 503 : 403,ok:false})});
  vm.runInContext(source('api'),app);
  app.wait = async()=>{};
  await assert.rejects(app.apiCall('/retail-bills/next-number?date=2026-12-26'), /503/);
  assert.equal(calls,2);
  await assert.rejects(app.apiCall('/party/profile?name=test'), /403/);
  assert.equal(calls,3);
});

test("bill number previews ignore obsolete dates, manual input and failed online requests", async () => {
  const fields = {retailDate:{value:"2026-12-25"},retailBillNumber:{value:""}};
  const pending = [];
  const app = context({navigator:{onLine:true},getSelectedOutletId:()=>'one',
    document:{getElementById:id=>fields[id]},optionalApiCall:()=>new Promise(resolve=>pending.push(resolve))});
  vm.runInContext(source("retail"),app);
  app.renderRetailPreviewFromForm=()=>{};
  app.getPendingRetailBills=()=>[];
  const old = app.refreshRetailBillNumber();
  fields.retailDate.value = "2026-12-26";
  const fresh = app.refreshRetailBillNumber();
  pending[1]({bill_number:'8'});
  await fresh;
  pending[0]({bill_number:'7'});
  await old;
  assert.equal(fields.retailBillNumber.value,'8');
  const manual = app.refreshRetailBillNumber();
  fields.retailBillNumber.value = '19';
  pending[2]({bill_number:'9'});
  await manual;
  assert.equal(fields.retailBillNumber.value,'19');
  fields.retailBillNumber.value = '';
  const failed = app.refreshRetailBillNumber();
  pending[3](null);
  await failed;
  assert.equal(fields.retailBillNumber.value,'');
});

test("billing profile starts without the directory and cannot cross customers or outlets",async()=>{
  const input={value:'Alpha',dataset:{}};
  let outlet='a', resolve;
  const app = context({getSelectedOutletId:()=>outlet,document:{getElementById:id=>id==='retailCustomerName'?input:null},
    optionalApiCall:url=>{assert.match(url,/^\/party\/profile/);return new Promise(r=>resolve=r);}});
  vm.runInContext(source('retail'),app);
  app.scheduleRetailPreviewRender=()=>{};
  for(const [change,expected] of [[()=>input.value='Beta',0],[()=>outlet='b',0],[()=>{},45]]){
    input.value='Alpha';
    const load=app.hydrateRetailCustomerProfile('Alpha');
    change();
    resolve({party:{name:'Alpha',balance_after:45}});
    await load;
    assert.equal(app.getRetailPartyBalance('regular'),expected);
  }
  assert.equal(app.getRetailPartyBalance('regular'),45);
});

test('active balance agrees across preview, WhatsApp and thermal payload', () => {
  const app = context({formatDisplayDate:x=>x});
  vm.runInContext(source('retail'), app);
  const r = {party_name:'Example', receipt_number:'59', direction:'RECEIVED',
             old_balance:66110.39, amount:25000, balance_after:41110.39};
  assert.match(app.getPaymentReceiptShareText(r), /Active Balance: Rs 41110\.39/);
  assert.match(app.getPaymentReceiptMarkup(r), /Active Balance<\/span><strong>41110\.39/);
  assert.equal(app.buildPaymentReceiptBridgePayload(r).receipt.balance_after,41110.39);
  let shown;
  app.renderPaymentReceiptPreview = doc => { shown = doc.balance_after; };
  for (const [direction,amount,expected] of [['RECEIVED',25000,41110.39],['PAID',1,66111.39],
      ['RECEIVED',66110.39,0],['RECEIVED',66111,-0.61]]) {
    app.buildPaymentReceiptFromForm = () => ({old_balance:66110.39,direction,amount});
    app.renderPaymentReceiptPreviewFromForm();
    assert.equal(app.formatBillMoney(shown),expected.toFixed(2));
  }
});

function whatsapp(api) {
  const calls=[], sent=[], reviews=[];
  const doc={...success.bill,balance_verified:true,old_balance:1700,party_balance:2220};
  const app=billing(async (path,method,body)=>{
    const payload=JSON.parse(body);
    calls.push({path,method,payload});
    const result=path==='/reports/document'
      ? {document:doc,phone:'9000000000',party:'Buyer',revision:'verified'}
      : {...success,bill:doc};
    return api ? api(path,payload,result) : result;
  });
  app.document.querySelector=()=>null;
  app.window={open:url=>{sent.push(url);return {};}};
  app.getAuthToken=()=>'test';
  app.formatDisplayDate=x=>x;
  app.confirm=text=>{reviews.push(text);return true;};
  app.populateRetailFormFromBill=b=>{app.restored=b;vm.runInContext('currentRetailBill=restored;retailDraftDirty=false',app);};
  return {app,calls,sent,reviews};
}

test('WhatsApp saves once on double click, verifies twice, then reuses the saved bill',async()=>{
  const {app,calls,sent,reviews}=whatsapp();
  await Promise.all([app.sendCurrentRetailBill(), app.sendCurrentRetailBill(), app.saveRetailBill()]);
  assert.deepEqual(calls.map(c=>c.path),['/retail-bills','/reports/document','/reports/document']);
  assert.equal(calls[2].payload.revision,'verified');
  assert.equal(sent.length,1);
  assert.match(decodeURIComponent(sent[0]),/Active Balance: Rs 2220.00/);
  assert.equal(reviews.length,0);
  assert.match(decodeURIComponent(sent[0]),/Old Balance: Rs 1700.00/);
  await app.sendCurrentRetailBill();
  assert.equal(sent.length,2);
  assert.equal(calls.filter(c=>c.path==='/retail-bills').length,1);
});

test('a dropped save response retries only the same pending bill ID',async()=>{
  let lost=true;
  const {app,calls,sent}=whatsapp((path,payload,result)=>{
    if(lost){lost=false;throw Error('response dropped');}
    return result;
  });
  await app.sendCurrentRetailBill();
  assert.equal(sent.length,0);
  assert.equal(app.getPendingRetailBills().length,1);
  app.queueRetailBillForSync({...draft,request_id:'other'});
  await app.sendCurrentRetailBill();
  assert.deepEqual(calls.slice(0,2).map(c=>c.payload.request_id),['key','key']);
  assert.equal(sent.length,1);
  assert.deepEqual(Array.from(app.getPendingRetailBills(),b=>b.request_id),['other']);
});

test('direct sharing keeps the verified bill, edits update it in place',async()=>{
  const {app,calls,sent}=whatsapp();
  await app.sendCurrentRetailBill();
  assert.equal(sent.length,1);
  vm.runInContext('retailDraftDirty=true',app);
  app.buildRetailBillFromForm=()=>({...draft,bill_number:'21'});
  await app.sendCurrentRetailBill();
  assert.deepEqual(calls.filter(c=>c.path.startsWith('/retail')).map(c=>[c.path,c.method]),
    [['/retail-bills','POST'],['/retail-bills/key','PUT']]);
  assert.equal(sent.length,2);
});

test('never opens WhatsApp on a mismatch, failed verification, missing number or changed outlet',async()=>{
  for(const change of ['balance','id','revision','phone','phoneMismatch','changedPhone','outlet','unverified','rejected']){
    const {app,sent}=whatsapp((path,payload,result)=>{
      if(path==='/retail-bills'){
        if(change==='unverified')return {...result,verified:false};
        if(change==='rejected')return {error:'posting failed'};
        return result;
      }
      if(change==='balance')return {...result,document:{...result.document,party_balance:null}};
      if(change==='id')return {...result,document:{...result.document,id:'another'}};
      if(change==='phoneMismatch')return {...result,document:{...result.document,customer_phone:'9000000002'}};
      if(change==='changedPhone' && payload.revision)return {...result,phone:'9000000003'};
      if(change==='phone')return {...result,phone:''};
      if(change==='revision'&&payload.revision)return {...result,revision:'changed'};
      if(change==='outlet')app.getSelectedOutletId=()=>'two';
      return result;
    });
    await app.sendCurrentRetailBill();
    assert.equal(sent.length,0,change);
  }
});

test('verified receipt goes directly to WhatsApp without a review or duplicate click',async()=>{
  const {app,sent,reviews}=whatsapp();
  const receipt={id:'r',receipt_number:'59',party_name:'Example',outlet_id:'one',amount:25000,
    direction:'RECEIVED',old_balance:66110.39,balance_after:41110.39,balance_verified:true};
  app.saved=receipt;
  vm.runInContext('currentPaymentReceipt=saved',app);
  app.apiCall=async()=>({document:receipt,revision:'ok',phone:'9000000000'});
  await Promise.all([app.sendCurrentPaymentReceipt(),app.sendCurrentPaymentReceipt()]);
  assert.equal(reviews.length,0);
  assert.equal(sent.length,1);
  assert.match(decodeURIComponent(sent[0]),/Active Balance: Rs 41110.39/);
});

test('late alias lookup keeps the bill phone and changing customers clears it', async()=>{
  const name={value:'Alias',dataset:{}},phone={value:'9000000002',dataset:{billCustomer:'alias'}};
  const fields={retailCustomerName:name,retailCustomerPhone:phone};
  const app=context({getSelectedOutletId:()=>'one',document:{getElementById:id=>fields[id]},
    optionalApiCall:async()=>({party:{name:'Canonical',phone:'9000000001',balance_after:125}})});
  vm.runInContext(source('retail'),app);
  app.scheduleRetailPreviewRender=()=>{};
  await app.hydrateRetailCustomerProfile('Alias');
  assert.equal(phone.value,'9000000002');
  assert.equal(app.getRetailPartyBalance('regular'),125);
  name.value='Different customer';
  app.resetLinkedRetailPartyFieldsIfNameChanged();
  assert.equal(phone.value,'');
});
