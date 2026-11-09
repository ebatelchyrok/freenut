const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const root='src-tauri/src/accounts_ext/';
const script=fs.readFileSync(root+'frame-report.js','utf8');
function setup(frames, reply) {
 const browser={webNavigation:{getAllFrames:async()=>frames},tabs:{sendMessage:async(_id,msg,{frameId})=>reply(frameId,msg)}};
 const context=vm.createContext({browser,URL,setTimeout,clearTimeout});
 vm.runInContext(script+'\nglobalThis.report=FreenutFrameReport;', context);
 return context.report;
}
test('reports inaccessible and navigated frames and strips URL paths', async()=>{
 const frames=[{frameId:0,parentFrameId:-1,url:'https://x.test/path?secret=key'},{frameId:1,parentFrameId:0,url:'https://other.test/a'},{frameId:2,parentFrameId:0,url:'https://y.test/'}];
 const result=await setup(frames,id=>{if(id===1)throw Error('blocked'); return {href:id===0?frames[0].url:'https://y.test/new',outline:'<main>',nodes:1};}).collect(4);
 assert.equal(result.captured,1); assert.match(result.text,/unavailable/); assert.match(result.text,/changed during capture/); assert(!result.text.includes('secret=key')); assert.match(result.text,/https:\/\/x.test/);
});
test('enforces frame and output budgets',async()=>{
 const frames=Array.from({length:30},(_,frameId)=>({frameId,parentFrameId:0,url:'https://x.test/'}));
 const result=await setup(frames,()=>({href:'https://x.test/',outline:'x'.repeat(24000),nodes:1200,truncated:true})).collect(9);
 assert.equal(result.total,30); assert.equal(result.captured,24); assert(result.text.length < 141000); assert.match(result.text,/report truncated/); assert.match(result.text,/6 frames omitted/);
});
test('manifests refer to embedded content and popup scripts',()=>{
 const embedded=fs.readFileSync('src-tauri/src/accounts.rs','utf8');
 for(const name of ['manifest.json','manifest.chromium.json']) {
  const m=JSON.parse(fs.readFileSync(root+name,'utf8'));
  assert(m.permissions.includes('webNavigation'));
  const d=m.content_scripts.find(s=>s.js.includes('frame-diagnostics.js'));
  assert(d && d.all_frames && d.match_about_blank);
 }
 for(const name of ['frame-diagnostics.js','frame-report.js']) { assert(embedded.includes(`("${name}",`)); assert(fs.existsSync(root+name)); }
});

test('Chromium browser alias is wrapped while Firefox promises stay native',()=>{
 const compat=fs.readFileSync(root+'compat.js','utf8');
 const fake={runtime:{id:'abc',onMessage:{addListener(){}},sendMessage:async()=>null},tabs:{},storage:{},i18n:{},contextMenus:{},action:{},windows:{},scripting:{},webNavigation:{}};
 const native={runtime:{getBrowserInfo(){}}};
 const firefox=vm.createContext({chrome:fake,browser:native}); vm.runInContext(compat,firefox); assert.equal(firefox.browser,native);
 const alias=vm.createContext({chrome:fake,browser:fake}); vm.runInContext(compat,alias); assert.notEqual(alias.browser,fake); assert.equal(alias.browser.webNavigation,fake.webNavigation);
});
test('combines an explicitly pasted run report and caps it',()=>{
 const api=setup([],()=>{});
 assert.equal(api.combine('FRAME',''),'FRAME');
 const combined=api.combine('FRAME','console fixture');
 assert.match(combined,/untrusted/);assert.match(combined,/console fixture/);
 const capped=api.combine('FRAME','x'.repeat(200001));
 assert.match(capped,/truncated/);assert(capped.length<200200);
});

test('selector verification is explicit, per frame and bounded',async()=>{
 const frames=[{frameId:0,parentFrameId:-1,url:'https://x.test/'},{frameId:2,parentFrameId:0,url:'https://y.test/'}];
 const seen=[]; const api=setup(frames,(id,msg)=>{seen.push([id,msg.check]);return {href:frames.find(f=>f.frameId===id).url,outline:'<body>',nodes:1,selectorCheck:{count:id?1:0,visible:id?1:0,inspected:id?1:0}}});
 const result=await api.collect(8,{type:'xpath',selector:'//button'});
 assert.equal(seen.length,2); assert.equal(seen[0][1].selector,'//button');assert.match(result.text,/matches=1; visible=1; inspected=1/);assert.match(result.text,/does not enter shadow roots/);
 await assert.rejects(api.collect(8,{type:'text',selector:'hello'}));await assert.rejects(api.collect(8,{type:'css',selector:'x'.repeat(1025)}));
});
