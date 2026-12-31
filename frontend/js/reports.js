let reportPartySuggestTimer = null;
function dedupeReportPartyResults(parties) {
  const merged = new Map();
  (parties || []).forEach(party => {
    const key = String(party?.name || "").trim().toLowerCase().replace(/\s+/g, " ");
    if (!key) return;
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, { ...party });
      return;
    }
    merged.set(key, {
      ...existing,
      ...party,
      phone: existing.phone || party.phone || "",
      address: existing.address || party.address || "",
      type: existing.type || party.type || ""
    });
  });
  return Array.from(merged.values()).sort((a, b) => String(a?.name || "").localeCompare(String(b?.name || "")));
}

function toggleReportFields() {
  resetReport();
  const reportType = document.getElementById("reportType")?.value;
  const partyInput = document.getElementById("reportParty");
  const startDate = document.getElementById("reportStartDate");
  const endDate = document.getElementById("reportEndDate");
  const reportDate = document.getElementById("reportDate");

  if (!partyInput || !startDate || !endDate || !reportDate) return;

  const needsParty = reportType === "ledger";
  const allowsParty = reportType === "transactions";
  const usesSingleDate = reportType === "inventory";
  const partyField = partyInput.closest(".form-field") || partyInput;
  const startField = startDate.closest(".form-field") || startDate;
  const endField = endDate.closest(".form-field") || endDate;
  const reportDateField = reportDate.closest(".form-field") || reportDate;

  partyField.style.display = needsParty || allowsParty ? "flex" : "none";
  partyInput.placeholder = needsParty ? "Party name required" : "Party name optional";
  endField.querySelector('span').textContent=reportType==='outstanding'?'As of':'To';
  startField.style.display = usesSingleDate || reportType==='outstanding' ? "none" : "flex";
  endField.style.display = usesSingleDate ? "none" : "flex";
  reportDateField.style.display = usesSingleDate ? "flex" : "none";
}

function buildReportRequest(format) {
  const reportType = document.getElementById("reportType")?.value;
  const party = document.getElementById("reportParty")?.value.trim();
  const startDate = document.getElementById("reportStartDate")?.value;
  const endDate = document.getElementById("reportEndDate")?.value;
  const reportDate = document.getElementById("reportDate")?.value;

  if (!reportType) return null;

  if ((reportType === "ledger" || (reportType==="transactions" && !isOwner())) && !party) {
    showToast("Enter party name");
    return null;
  }

  if (!["inventory","outstanding"].includes(reportType) && startDate && endDate && startDate > endDate) {
    showToast("Start date cannot be after end date");
    return null;
  }

  const params = new URLSearchParams({
    report_type: reportType,
    file_format: format
  });

  if (party && ["transactions","ledger"].includes(reportType)) params.set("party", party);
  if (reportType === "inventory") {
    if (reportDate) params.set("date", reportDate);
  } else {
    if (startDate && reportType!=="outstanding") params.set("start_date", startDate);
    if (endDate) params.set("end_date", endDate);
  }

  return { reportType, params, startDate, endDate, reportDate };
}

function buildReportHeaders() {
  const headers = {};
  const authToken = typeof getAuthToken === "function" ? getAuthToken() : "";
  const selectedOutletId = typeof getSelectedOutletId === "function" ? getSelectedOutletId() : "";
  if (authToken) headers["X-Auth-Token"] = authToken;
  if (selectedOutletId) headers["X-Outlet-Id"] = selectedOutletId;
  return headers;
}

let reportGeneration=0;
const reportNode=id=>document.getElementById(id);
function resetReport(){
  reportGeneration++;
  reportNode('reportPreview')?.replaceChildren();
  if(reportNode('reportStatus')) reportNode('reportStatus').textContent='';
}
window.addEventListener('storage',resetReport);
function addReportElement(parent,tag,value,action){
  const node=document.createElement(tag);
  node.textContent=value;
  if(action) node.onclick=action;
  parent.append(node);
  return node;
}
function reportContext(){
  const generation=reportGeneration, headers=buildReportHeaders();
  return ()=>generation===reportGeneration && headers['X-Auth-Token']===getAuthToken() &&
    headers['X-Outlet-Id']===getSelectedOutletId() && !!reportNode('reportPreview');
}
async function reportFetch(params,valid){
  if(!valid()) throw Error('Reopen the preview.');
  const r=await fetch(BASE_URL+'/reports/export?'+params,{headers:buildReportHeaders(),cache:'no-store'});
  if(!r.ok) throw Error(r.status===401?'Sign in again.':'Report unavailable. Please retry.');
  const type=r.headers.get('content-type')||'';
  const data=type.includes('application/json')?await r.json():await r.blob();
  if(!valid())throw Error('Selection changed.');
  if(data.error)throw Error(data.error);
  return data;
}
function reportDownload(file){
  const url=URL.createObjectURL(file), link=document.createElement('a');
  link.href=url;link.download=file.name;document.body.append(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
}
function reportTable(host,rows,columns){
  const scroll=addReportElement(host,'div','');
  scroll.className='report-scroll';
  const table=addReportElement(scroll,'table','');
  const head=table.createTHead().insertRow(),body=table.createTBody();
  columns.forEach(c=>addReportElement(head,'th',c));
  for(const row of rows){
    const tr=body.insertRow();
    for(const key of columns){
      const value=row[key];
      const kg=/Kg|KGS|Weight/.test(key), nag=/NAG/.test(key);
      tr.insertCell().textContent=typeof value==='number'
        ? value.toLocaleString('en-IN',{minimumFractionDigits:nag?0:kg?3:2,maximumFractionDigits:nag?0:kg?3:2})
        : value??'—';
    }
  }
}
async function reportHistory(){
  resetReport();
  const valid=reportContext();
  const data=await apiCall('/reports/history','GET',null,{}, {cache:false});
  if(!valid())return;
  reportNode('reportStatus').textContent='Latest 50 events for this selection. Preparation does not confirm delivery.';
  reportTable(reportNode('reportPreview'),data.events||[],['time','actor','kind','action','reference']);
}
async function reviewReport(){
  resetReport();
  const req=buildReportRequest('json');
  if(!req)return;
  const valid=reportContext(), status=reportNode('reportStatus'), host=reportNode('reportPreview');
  status.textContent='Checking figures…';
  try{
    const data=await reportFetch(req.params,valid);
    if(!valid())return;
    const customer=data.recipient, phone=normalizeRetailWhatsAppPhoneNumber(data.phone);
    const title=customer?customer+' · '+(phone?'+'+phone:'No valid saved number'):'Internal use only';
    status.textContent=title;
    addReportElement(host,'h3',data.title);
    data.meta_rows.forEach(line=>addReportElement(host,'div',line));
    if(!data.rows.length){addReportElement(host,'p','No entries for this selection.');return;}
    const bar=addReportElement(host,'div','');bar.className='report-actions';
    const notice=addReportElement(host,'p','');
    notice.setAttribute('role','status');
    const pages=addReportElement(host,'div','');pages.className='report-pages';
    const filename=decodeURIComponent(data.filename);
    const load=async(format,channel='')=>{
      const params=new URLSearchParams(req.params);
      params.set('revision',data.revision);params.set('file_format',format);
      if(channel)params.set('handoff',channel);
      const result=await reportFetch(params,valid);
      if(format==='json')return;
      if(format==='images')return result.pages.map((s,i)=>new File(
        [Uint8Array.from(atob(s),c=>c.charCodeAt(0))],filename+'-'+(i+1)+'.png',{type:'image/png'}));
      if(!(result instanceof Blob)||!result.size||!result.type.includes(format==='pdf'?'pdf':'spreadsheetml'))throw Error('Unexpected file format.');
      return new File([result],filename+(format==='pdf'?'.pdf':'.xlsx'),{type:result.type});
    };
    const run=async fn=>{
      if(!valid())return;
      notice.textContent='Checking latest data…';
      bar.inert=pages.inert=true;
      try{await fn();}
      catch(e){notice.textContent=e.message||'Please retry.';}
      finally{bar.inert=pages.inert=false;}
    };
    for(const [kind,label] of [['pdf','PDF'],['excel','Excel']]){
      addReportElement(bar,'button','Download '+label,()=>run(async()=>{
        const file=await load(kind);
        if(valid())reportDownload(file);
        notice.textContent='Download requested · '+file.name;
      }));
    }
    addReportElement(bar,'button','Preview images',()=>run(async()=>{
      pages.replaceChildren();
      const files=await load('images');
      if(!valid())return;
      notice.textContent=files.length+' page(s) · Check each page before attaching.';
      for(const [i,file] of files.entries()){
        const section=addReportElement(pages,'section','');
        const img=addReportElement(section,'img','');
        img.alt='Page '+(i+1);img.src=URL.createObjectURL(file);
        img.onload=()=>URL.revokeObjectURL(img.src);
        addReportElement(section,'button','Download page '+(i+1),()=>run(async()=>{
          await load('json');if(valid())reportDownload(file);
          notice.textContent='Download requested · '+file.name;
        }));
        if(customer && phone){
          const check=()=>valid() && confirm('Share page '+(i+1)+' of '+files.length+' with '+title+'? Check the chat before sending.');
          addReportElement(section,'button','WhatsApp',()=>run(async()=>{
            if(!check()){notice.textContent='Cancelled';return;}
            const popup=window.open('about:blank','_blank');
            let copied=false;
            const checked=load('json','whatsapp');
            try{
              if(window.ClipboardItem && navigator.clipboard?.write){
                await navigator.clipboard.write([new ClipboardItem({'image/png':checked.then(()=>file)})]);
                copied=true;
              }
            }catch{}
            try{
              await checked;
              if(!valid())throw Error('Selection changed.');
              if(!copied)reportDownload(file);
              if(popup){popup.opener=null;popup.location.replace('https://wa.me/'+phone);}
              notice.textContent=(popup?'Check the recipient. ':'Open WhatsApp manually. ')+(copied?'Paste the copied image.':'Attach the downloaded page.');
            }catch(e){popup?.close();throw e;}
          }));
          if(navigator.canShare?.({files:[file]})){
            addReportElement(section,'button','Share on device',()=>run(async()=>{
              if(!check()){notice.textContent='Cancelled';return;}
              await load('json','native');
              if(valid())await navigator.share({files:[file],title:data.title});
              notice.textContent='Share sheet closed. Delivery is unconfirmed.';
            }));
          }
        }
      }
    }));
    reportTable(host,data.rows,data.columns);
  }catch(e){if(valid())status.textContent=e.message;}
}

function suggestReportParties() {
  const input = document.getElementById("reportParty");
  const suggestions = document.getElementById("reportPartySuggestions");
  const boxId = "reportPartySuggestBox";
  const name = input?.value.trim();

  if (!suggestions) return;

  clearTimeout(reportPartySuggestTimer);

  if (!name || name.length < 2) {
    suggestions.innerHTML = "";
    if (typeof hideSuggestionBox === "function") hideSuggestionBox(boxId);
    return;
  }

  reportPartySuggestTimer = setTimeout(async () => {
    try {
      const data = await apiCall(`/party/search?name=${encodeURIComponent(name)}`);
      if(input.value.trim()!==name || !input.isConnected)return;
      suggestions.innerHTML = "";

      const results = dedupeReportPartyResults(data.results || []);
      results.forEach(party => {
        const option = document.createElement("option");
        option.value = party.name;
        option.label = party.type ? `${party.name} (${party.type})` : party.name;
        suggestions.appendChild(option);
      });

      if (typeof renderPartySuggestionBox === "function") {
        renderPartySuggestionBox(boxId, results, party => {
          resetReport(); if (input) input.value = party.name;
          if (typeof hideSuggestionBox === "function") hideSuggestionBox(boxId);
        });
      }
    } catch (e) {
      console.error(e);
      if(input.value.trim()!==name || !input.isConnected)return;
      suggestions.innerHTML = "";
      if (typeof hideSuggestionBox === "function") hideSuggestionBox(boxId);
    }
  }, 250);
}
