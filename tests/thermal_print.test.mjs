import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import fs from "node:fs";

const source = fs.readFileSync(new URL("../frontend/js/retail.js",import.meta.url),"utf8");
function setup(fetch) {
  const form = {};
  const events = [];
  const app = vm.createContext({
    localStorage:{getItem:()=>null}, document:{getElementById:()=>form},
    window:{confirm:()=>{events.push("confirm");return true;}},
    showToast:message=>events.push(message), getSelectedOutletId:()=>"one",
    escapeHtml:String, formatDisplayDate:String, fetch
  });
  vm.runInContext(source,app);
  app.isCurrentRetailBillForActiveMode=()=>true;
  app.startNextRetailBill=()=>events.push("next bill");
  app.startNextPaymentReceipt=()=>events.push("next receipt");
  app.openRetailBrowserPrintWindow=()=>events.push("browser");
  vm.runInContext("currentRetailBill={bill_number:'17',customer_name:'Sample',party_balance:0,outstanding_amount:100,items:[{item_name:'BB'}]}",app);
  return {app,events};
}
const success = {ok:true,json:async()=>({status:"printed",printer:"TVS"})};

test("double click queues one bill and preserves a real zero",async()=>{
  let calls=0;
  const {app,events}=setup(async(url,options)=>{
    calls++;
    assert.equal(url,"http://127.0.0.1:9876/print/retail");
    assert.equal(JSON.parse(options.body).bill.running_balance,0);
    return success;
  });
  await Promise.all([app.printCurrentRetailBill(),app.printCurrentRetailBill()]);
  assert.equal(calls,1);
  assert.deepEqual(events,["Sent bill 17 to TVS","next bill"]);
  const markup = vm.runInContext("getRetailReceiptMarkup(currentRetailBill)",app);
  assert.doesNotMatch(markup,/Cash Payment/);
  assert.match(vm.runInContext('getRetailReceiptMarkup({...currentRetailBill, payment_mode:"UPI"})',app), /UPI Payment/);
  assert.match(markup,/NAG<.*KGS<.*RATE<.*AMOUNT</);
  assert.ok(markup.indexOf("Visit Again") < markup.indexOf("Payment QR"));
  assert.match(markup,/Old Balance<\/span><strong>-100.00/);
});

test("unconfirmed queue requires a decision and leaves saved bill in place",async()=>{
  const {app,events}=setup(async()=>({ok:true,json:async()=>({})}));
  await app.printCurrentRetailBill();
  assert.deepEqual(events,["confirm","browser"]);
  app.window.confirm=()=>false;
  app.fetch=async()=>{throw Error("offline");};
  await app.printCurrentRetailBill();
  assert.deepEqual(events,["confirm","browser"]);
});

test("late printer response cannot clear an edited form",async()=>{
  const {app,events}=setup(async()=>{
    vm.runInContext("retailDraftDirty=true",app);
    return success;
  });
  await app.printCurrentRetailBill();
  assert.equal(events.includes("next bill"),false);
});

test("pending bills and failed saves never print",async()=>{
  let calls=0;
  const {app}=setup(async()=>{calls++;return success;});
  vm.runInContext("currentRetailBill.local_only=true",app);
  await app.printCurrentRetailBill();
  vm.runInContext("currentRetailBill=null",app);
  app.saveRetailBill=async()=>null;
  await app.printCurrentRetailBill();
  assert.equal(calls,0);
});

test("payment voucher uses the payment endpoint and advances once",async()=>{
  const {app,events}=setup(async(url,options)=>{
    assert.ok(url.endsWith("/print/payment-receipt"));
    assert.equal(JSON.parse(options.body).receipt.old_balance,700);
    return success;
  });
  vm.runInContext("retailBillingMode='payment';currentPaymentReceipt={receipt_number:'3',direction:'PAID',balance_after:500,amount:200}",app);
  await app.printCurrentPaymentReceipt();
  assert.deepEqual(events,["Sent receipt 3 to TVS","next receipt"]);
});
