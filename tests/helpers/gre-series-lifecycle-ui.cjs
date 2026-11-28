'use strict';
// Actual PWA + Chrome + shipping Kong + Billing/Identity + disposable PostgreSQL.
// Only session/catalog presentation is mocked. Every administration read/write is real.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {spawn,spawnSync}=require('node:child_process'),{createRequire}=require('node:module');
const {withSeriesKong}=require('./gre-series-kong.cjs');
async function runUi({root,output,id,ruc,publicPorts,auth,billingDb,result}){
 const ui=path.join(output,'ui');fs.mkdirSync(ui,{recursive:true});
 const dep=process.env.FACTUEZ_PLAYWRIGHT_PACKAGE_JSON;assert.ok(dep&&path.isAbsolute(dep),'EXISTING_PLAYWRIGHT_DEPENDENCY_REQUIRED');
 const pw=createRequire(dep)('@playwright/test'),expect=pw.expect.configure({timeout:20000}),app=path.join(root,'apps/web-pwa'),local=createRequire(path.join(app,'package.json'));
 for(const dir of [root,app])for(const file of ['.env','.env.local','.env.development','.env.development.local'])assert.ok(!fs.existsSync(path.join(dir,file)),'REFUSED_ENV_FILE');
 const probe=require('node:net').createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r));const origin='http://127.0.0.1:'+port;
 const env={};for(const key of ['PATH','SystemRoot','WINDIR','TEMP','TMP','COMSPEC','PATHEXT'])if(process.env[key])env[key]=process.env[key];Object.assign(env,{NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1',NEXT_PUBLIC_API_BASE_URL:origin});
 const log=fs.openSync(path.join(ui,'server.log'),'w'),server=spawn(process.execPath,[local.resolve('next/dist/bin/next'),'dev','--hostname','127.0.0.1','--port',String(port)],{cwd:app,env,windowsHide:true,stdio:['ignore',log,log]});const results=[];let browser;
 try{
  let healthy=false;for(let i=0;i<100;i++){try{if((await fetch(origin+'/login')).ok){healthy=true;break;}}catch{}await new Promise(r=>setTimeout(r,500));}assert.ok(healthy,'LIFECYCLE_PWA_START');
  browser=await pw.chromium.launch({channel:'chrome',headless:true});
  await withSeriesKong({root,output,port:publicPorts.billing,token:auth},async request=>{
   for(const [index,viewport]of [{width:1440,height:900},{width:390,height:844}].entries()){
    const name=index?'mobile':'desktop',start=700+index*10,label='T'+start,renamed='T'+(start+1),context=await browser.newContext({viewport,serviceWorkers:'block'}),page=await context.newPage();
    await billingDb.query('INSERT INTO "SeriesCounter" (id,"companyId","emissionPointId","documentType",series,environment,"updatedAt") VALUES ($1,1,$2,\'DESPATCH_ADVICE\',$3,\'BETA\',now())',[id(start),id(3),label]);
    const checks=[],posts=[],network=[],failures=[],unexpected=[],pageErrors=[],consoleErrors=[];let loseNext=false,expectedLost=false,lateList,holdList=false;
    const check=(ok,message)=>{assert.ok(ok,message);checks.push(message);};
    page.on('pageerror',e=>pageErrors.push(e.message));page.on('console',m=>{if(m.type()==='error')consoleErrors.push({text:m.text(),url:m.location().url});});
    page.on('response',r=>{if(r.status()>=400)network.push({path:new URL(r.url()).pathname,status:r.status()});});
    page.on('requestfailed',r=>{if(r.failure()?.errorText!=='net::ERR_ABORTED')failures.push({path:new URL(r.url()).pathname,error:r.failure()?.errorText,expected:expectedLost&&r.method()==='POST'});});
    await context.routeWebSocket('**/*',socket=>{const u=new URL(socket.url());if(u.pathname==='/_next/webpack-hmr')return socket.connectToServer();if(u.pathname==='/socket.io/'){socket.send('0'+JSON.stringify({sid:'synthetic',upgrades:[],pingInterval:25000,pingTimeout:20000,maxPayload:1000000}));socket.onMessage(m=>{if(typeof m==='string'&&m.startsWith('40'))socket.send('40'+JSON.stringify({sid:'synthetic'}));});return;}unexpected.push('websocket '+u.pathname);socket.close();});
    await context.route('**/*',async route=>{
     const req=route.request(),u=new URL(req.url()),json=(value,status=200)=>route.fulfill({status,json:value});
     if(u.origin!==origin){unexpected.push('external '+u.hostname);return route.abort();}
     if(u.pathname==='/api/v1/auth/browser-session')return json({accessToken:'SYNTHETIC_BROWSER_SESSION_ONLY',user:{sub:id(1),username:'synthetic',fullName:'ADMIN SINTETICO',roles:['ADMIN'],permissions:['document.view','document.issue','sunat.configure','setup.manage','user.manage'],scope:{kind:'GLOBAL'},authVersion:1},serverNow:Date.now(),idleExpiresAt:Date.now()+1800000});
     if(u.pathname==='/api/v1/auth/browser-session/activity')return json({serverNow:Date.now(),idleExpiresAt:Date.now()+1800000});
     if(u.pathname==='/api/v1/documents/catalog/issuance')return json({companies:[{id:1,ruc,legalName:'SYNTHETIC ONLY',environment:'BETA',active:true},{id:2,ruc:'20000000028',legalName:'SECOND SYNTHETIC',environment:'BETA',active:true}],branches:[{id:id(2),companyId:1,name:'SEDE SINTETICA',code:'S1',active:true,establishmentCode:'0001'}],emissionPoints:[{id:id(3),companyId:1,branchId:id(2),name:'PUNTO SINTETICO',code:'P1',active:true,series:[]}],products:[]});
     if(u.pathname==='/api/v1/users')return json([{id:id(1),fullName:'ADMIN SINTETICO',active:true}]);
     if(/^\/api\/v1\/setup\/sunat\/[12]\/PRODUCTION\/guides\/administration$/.test(u.pathname)){const companyId=Number(u.pathname.split('/')[5]);return json({version:'factuez.gre-administration-status.v1',companyId,issuerRuc:companyId===1?ruc:'20000000028',revision:0,draft:{version:'factuez.gre-administration.v1',vehicles:[],drivers:[],routes:[],goodsCodes:[],approvals:[]},catalogueRevision:0,hasCatalogue:false,goods:{available:true,items:[]},rules:{verified:true},publicationBlockers:[],history:[]});}
     if(u.pathname.startsWith('/api/v1/production-guides')){
      const body=req.method()==='POST'?req.postDataJSON():undefined;
      if(body){posts.push({path:u.pathname,body});if(!u.pathname.endsWith('/administration')){unexpected.push('non-admin write');return route.abort();}}
      const response=await request(u.pathname+u.search,req.method(),body),data=await response.json();
      if(body&&loseNext){loseNext=false;expectedLost=true;return route.abort('failed');}
      if(holdList&&req.method()==='GET'&&u.pathname.endsWith('/series/administration')&&u.searchParams.get('companyId')==='1'){holdList=false;await new Promise(resolve=>{lateList=()=>{resolve();};});}
      return json(data,response.status);
     }
     if(!u.pathname.startsWith('/api/'))return route.continue();unexpected.push('unhandled '+req.method()+' '+u.pathname);return route.abort();
    });
    const shot=async key=>{await expect(page.locator('body')).toHaveCSS('margin','0px');check(await page.evaluate(()=>Math.max(document.body.scrollWidth,document.documentElement.scrollWidth)<=innerWidth),'no-overflow-'+key);await page.screenshot({path:path.join(ui,name+'-'+key+'.png'),fullPage:true});};
    const selectCompany=async value=>{await page.getByRole('combobox',{name:'Emisor RUC activo'}).click();await page.getByRole('option',{name:new RegExp(value)}).click();};
    const fill=async()=>{await page.getByLabel('Motivo de la operacion').fill('SYNTHETIC OPERATOR REVIEW');await page.getByRole('checkbox',{name:/Revise el uso externo/}).check();};
    const confirm=()=>page.getByRole('button',{name:'Confirmar administracion',exact:true});
    try{
     await page.goto(origin+'/guide-settings/series');await selectCompany(ruc);await page.getByRole('combobox',{name:'Sede activa',exact:true}).click();await page.getByRole('option',{name:/SEDE SINTETICA/}).click();
     const list=page.getByRole('list',{name:'Listado administrativo GRE'});await expect(list.getByText(label+' · BETA',{exact:true})).toBeVisible();await expect(list.getByText(/T10[12] · PRODUCTION/).first()).toBeVisible();check(true,'both-environments-independent-of-emission-capabilities');
     await page.locator('#gre-series-environment').selectOption('BETA');await expect(list.getByText(/PRODUCTION/)).toHaveCount(0);await page.locator('#gre-series-environment').selectOption('ALL');await expect(list.getByText(/T101 · PRODUCTION/)).toBeVisible();await expect(page.getByRole('button',{name:'Eliminar T101',exact:true})).toBeDisabled();check(true,'filters-and-used-series-readonly');await shot('all-series');
     await page.getByRole('button',{name:'Renombrar '+label,exact:true}).click();await expect(page.getByRole('dialog')).toContainText('RUC '+ruc);await expect(page.getByRole('dialog')).toContainText('BETA');await expect(confirm()).toBeDisabled();await page.getByLabel('Nueva etiqueta, conservando prefijo').fill(renamed);await fill();check(posts.length===0,'explicit-scope-reason-and-external-check-before-post');await shot('confirm-rename');
     await confirm().evaluate(button=>{button.click();button.click();});await expect(page.getByRole('dialog')).toHaveCount(0);await expect(page.getByText(/Renombrar: operacion confirmada/)).toBeVisible();check(posts.length===1,'doubleclick-one-operation');await expect(list.getByText(renamed+' · BETA',{exact:true})).toBeVisible();
     await page.getByRole('button',{name:'Desactivar '+renamed,exact:true}).click();await fill();await confirm().click();await expect(page.getByRole('button',{name:'Activar '+renamed,exact:true})).toBeVisible();check(posts.length===2,'deactivate-with-CAS-and-receipt');
     // A real committed write whose response disappears: never send a second POST.
     await page.getByRole('button',{name:'Activar '+renamed,exact:true}).click();await fill();loseNext=true;await confirm().click();await expect(page.getByRole('button',{name:'Consultar resultado',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'Renombrar '+renamed,exact:true})).toBeDisabled();await expect(page.getByText(/operacion confirmada/)).toHaveCount(0);check(posts.length===3,'lost-committed-response-freezes-edit-and-clears-old-success');await shot('uncertain');
     await page.reload();await selectCompany(ruc);await expect(page.getByRole('button',{name:'Consultar resultado',exact:true})).toBeVisible();await page.getByRole('button',{name:'Consultar resultado',exact:true}).click();await expect(page.getByText(/Resultado recuperado:/)).toBeVisible();check(posts.length===3,'refresh-restores-pending-operation-and-recovery-only-reads');
     // Real conflict: alter the revision in PG between list and explicit confirmation.
     await page.getByRole('button',{name:'Renombrar '+renamed,exact:true}).click();await page.getByLabel('Nueva etiqueta, conservando prefijo').fill('T'+(start+2));await fill();await billingDb.query('UPDATE "SeriesCounter" SET "masterRevision"="masterRevision"+1 WHERE id=$1',[id(start)]);await confirm().click();await expect(page.getByText(/La serie cambio/)).toBeVisible();await expect(page.getByText(/Resultado recuperado:|operacion confirmada/)).toHaveCount(0);check(posts.length===4,'real-CAS-conflict-no-stale-success-or-auto-repost');await shot('conflict');
     await page.getByRole('button',{name:'Actualizar listado administrativo'}).click();await expect(page.getByRole('button',{name:'Eliminar '+renamed,exact:true})).toBeVisible();await page.getByRole('button',{name:'Eliminar '+renamed,exact:true}).click();await expect(page.getByLabel('Escriba la serie para eliminar')).toHaveValue('');await fill();await expect(confirm()).toBeDisabled();await page.getByLabel('Escriba la serie para eliminar').fill(renamed);await shot('confirm-delete');await confirm().click();await expect(page.getByText(/Eliminar sin uso registrado: operacion confirmada/)).toBeVisible();await expect(list.getByText(renamed+' · BETA',{exact:true})).toHaveCount(0);check(posts.length===5,'delete-requires-typed-label-and-keeps-receipt');
     // Hold the old RUC response, switch company, then release it: late results stay discarded.
     holdList=true;await page.getByRole('button',{name:'Actualizar listado administrativo'}).click();await expect.poll(()=>!!lateList).toBe(true);await selectCompany('20000000028');lateList();await expect(page.getByText('No hay series GRE para estos filtros.')).toBeVisible();await expect(page.getByRole('list',{name:'Listado administrativo GRE'})).toHaveCount(0);check(true,'company-switch-discards-late-old-RUC-list');await shot('other-company-empty');
     check(posts.every(p=>Object.keys(p.body).sort().join(',')===(p.body.action==='SET_ACTIVE'?'action,active,confirmed,expectedRevision,operationId,reason':'action,confirmed,expectedRevision,operationId,reason,series')),'exact-admin-payload-no-counter-owner-environment-or-keys');
     assert.deepEqual(pageErrors,[]);assert.deepEqual(unexpected,[]);assert.deepEqual(network.filter(n=>n.status!==409),[]);assert.deepEqual(failures.filter(f=>!f.expected),[]);assert.deepEqual(consoleErrors.filter(e=>!e.text.includes('409')&&!e.text.includes('ERR_FAILED')),[]);
     results.push({name,viewport,status:'passed',checks,posts,network,failures,consoleErrors,pageErrors,unexpected});result.checks.push('actual-PWA-Kong-'+name+'-lifecycle-recovery-context');
    }catch(e){await page.screenshot({path:path.join(ui,name+'-failure.png'),fullPage:true});results.push({name,viewport,status:'failed',code:e.message,checks,posts,network,failures,consoleErrors,pageErrors,unexpected});throw e;}finally{lateList?.();await page.close();await context.unrouteAll({behavior:'ignoreErrors'});await context.close();}
   }
  });
 }finally{fs.writeFileSync(path.join(ui,'results.json'),JSON.stringify(results,null,2)+'\n');await browser?.close();if(process.platform==='win32')spawnSync('taskkill',['/PID',String(server.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});else server.kill();fs.closeSync(log);}
}
module.exports={runUi};
