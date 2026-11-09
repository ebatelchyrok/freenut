const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os'), assert = require('assert').strict;
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'freenut-picker-'));
const extension=path.join(temp,'ext'); fs.cpSync(path.resolve(process.env.FREENUT_EXTENSION_DIR || 'src-tauri/src/accounts_ext'),extension,{recursive:true});
if (!process.env.FREENUT_EXTENSION_DIR) fs.copyFileSync(path.join(extension,'manifest.chromium.json'),path.join(extension,'manifest.json'));
fs.writeFileSync(path.join(extension,'data.js'),'const FREENUT_ACCOUNTS=[]; const FREENUT_BRIDGE=null; const FREENUT_PROFILE=null; const FREENUT_CAPTURE="off";');
const server=http.createServer((req,res)=>{res.setHeader('Content-Type','text/html');const p=server.address().port;
 if(req.url==='/')res.end(`<!doctype html><h1>Top</h1><iframe id="cross" src="http://localhost:${p}/cross" style="width:650px;height:450px"></iframe><iframe id="local" src="/local" style="width:300px;height:100px"></iframe>`);
 else if(req.url==='/cross')res.end(`<!doctype html><button id="inside" onclick="window.clicked=true">Cross button</button><iframe id="nested" src="http://127.0.0.1:${p}/nested" style="width:400px;height:200px"></iframe>`);
 else if(req.url==='/nested')res.end('<!doctype html><button id="deep" onclick="window.clicked=true">Deep button</button>');
 else res.end('<!doctype html><p>Local</p>');});
(async()=>{let ctx;try{
 await new Promise(r=>server.listen(0,'0.0.0.0',r));
 ctx=await chromium.launchPersistentContext(path.join(temp,'profile'),{executablePath:process.env.CHROMIUM_PATH||'/usr/local/bin/chromium',headless:true,viewport:{width:1100,height:900},args:['--no-sandbox','--site-per-process',`--disable-extensions-except=${extension}`,`--load-extension=${extension}`]});
 const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker',{timeout:15000}); const id=new URL(worker.url()).hostname;
 const page=await ctx.newPage();await page.goto(`http://127.0.0.1:${server.address().port}/`);await page.waitForTimeout(800);await page.bringToFront();
 const tabId=await worker.evaluate(async()=>{const [t]=await chrome.tabs.query({active:true,currentWindow:true});return t.id;});
 async function start(){const popup=await ctx.newPage();await popup.goto(`chrome-extension://${id}/popup.html`);await popup.waitForSelector('.frame-report');await popup.evaluate(id=>{tab={id}},tabId);await popup.getByRole('button',{name:'Pick an element → selectors'}).click();await page.bringToFront();await page.waitForTimeout(500);}
 async function marks(n){for(const f of page.frames()){if(f.url().startsWith('http'))await assertEventually(async()=>await f.locator('[data-freenut-picker]').count()===n,`picker count ${n} ${f.url()}`);}}
 async function assertEventually(fn,msg){for(let i=0;i<40;i++){if(await fn())return;await page.waitForTimeout(100);}throw Error(msg);}
 await start();await marks(1);
 const cross=page.frameLocator('#cross');await cross.frameLocator('#nested').locator('#deep').click();await marks(0);
 const nested=page.frames().find(f=>f.url().endsWith('/nested')); assert.equal(await nested.locator('[data-freenut-selector-panel]').count(),1);assert.equal(await nested.evaluate(()=>!!window.clicked),false);
 await start();await marks(1);const crossFrame=page.frames().find(f=>f.url().endsWith('/cross'));await crossFrame.locator('#inside').click();await marks(0);assert.equal(await crossFrame.locator('[data-freenut-selector-panel]').count(),1);assert.equal(await crossFrame.evaluate(()=>!!window.clicked),false);
 await start();await marks(1);await cross.locator('#inside').focus();await page.keyboard.press('Escape');await marks(0);
 console.log('PASS Chromium extension: cross-origin and nested iframe selection, trusted click suppression, tab-wide cleanup, Escape');
 await ctx.close();server.close();fs.rmSync(temp,{recursive:true,force:true});process.exit(0);
}catch(e){console.error(e);if(ctx)await ctx.close();server.close();fs.rmSync(temp,{recursive:true,force:true});process.exit(1)}})();
