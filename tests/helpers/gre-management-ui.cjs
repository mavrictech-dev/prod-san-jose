'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const net=require('node:net');
const {randomUUID}=require('node:crypto');
const {createRequire}=require('node:module');
const {spawn,spawnSync}=require('node:child_process');
const {withManagementKong}=require('./gre-management-kong.cjs');

const prefix='/api/v1/production-guides/management';
const requestPath=(route,extra={})=>prefix+route+'?'+new URLSearchParams({companyId:'1',...extra});
function endpoint(id,route='') {return '/documents/'+id+route;}
async function runUi({root,output,id,ruc,publicPorts,token,result,fixture}) {
  const out=path.join(output,'ui');fs.mkdirSync(out,{recursive:true});
  const playwright=createRequire(process.env.FACTUEZ_PLAYWRIGHT_PACKAGE_JSON)('@playwright/test');
  const expect=playwright.expect.configure({timeout:25000});
  const app=path.join(root,'apps/web-pwa'),local=createRequire(path.join(app,'package.json'));
  for(const p of [root,app])for(const f of ['.env','.env.local','.env.development','.env.development.local'])assert(!fs.existsSync(path.join(p,f)));
  const probe=net.createServer();
  await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve));
  const port=probe.address().port,origin='http://127.0.0.1:'+port;
  await new Promise(resolve=>probe.close(resolve));
  const env={};
  for(const name of ['PATH','SystemRoot','WINDIR','TEMP','TMP','COMSPEC','PATHEXT'])if(process.env[name])env[name]=process.env[name];
  Object.assign(env,{NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1',NEXT_PUBLIC_API_BASE_URL:origin});
  const log=fs.openSync(path.join(out,'server.log'),'w');
  const server=spawn(process.execPath,[local.resolve('next/dist/bin/next'),'dev','--hostname','127.0.0.1','--port',String(port)],
    {cwd:app,env,windowsHide:true,stdio:['ignore',log,log]});
  const rows=[];
  let browser;
  try {
    let online=false;
    for(let n=0;n<100;n++){
      try{if((await fetch(origin+'/login')).ok){online=true;break;}}catch{}
      await new Promise(resolve=>setTimeout(resolve,500));
    }
    assert(online,'PWA_NEXT_READY');
    browser=await playwright.chromium.launch({channel:'chrome',headless:true});
    await withManagementKong({root,output,ports:publicPorts,token},async request=>{
      const adminDoc=endpoint(fixture.accepted.documentId),uploadRoute=adminDoc+'/evidence';
      const docProbe=await request(requestPath(adminDoc));
      assert.equal(docProbe.status,200);
      for(const [verb,route] of [['DELETE','/drafts'],['PUT','/drafts'],['GET','/drafts/invalid-id'],['POST','/documents'],['GET',uploadRoute],['GET',adminDoc+'/originals/fault']]) {
        const rejected=await request(requestPath(route),verb);
        assert.equal(rejected.status,404);
        assert.equal(rejected.json.code,'GRE_MANAGEMENT_ROUTE_DENIED');
      }
      assert.equal((await request('/internal/production-guides/sunat/history-read','POST',{})).status,404);
      assert.notEqual((await request(requestPath('/drafts'),'OPTIONS')).json?.code,'GRE_MANAGEMENT_ROUTE_DENIED');
      assert.equal((await request(requestPath('/drafts'),'POST',{title:'x'.repeat(530000)})).status,413);
      const over=await request(requestPath(uploadRoute,{fileName:'evidencia.xml',expectedRevision:'0',operationId:randomUUID()}),'POST',Buffer.alloc(2*1024*1024+1),'application/xml');
      assert.equal(over.status,413);
      const history=await request(requestPath(adminDoc+'/history'));
      const large=Buffer.from('<Acuse>'+('e'.repeat(1200000))+'</Acuse>');
      const within=await request(requestPath(uploadRoute,{fileName:'evidencia-grande.xml',expectedRevision:String(history.json.revision),operationId:randomUUID()}),'POST',large,'application/xml');
      assert.equal(within.status,201,'Evidence-specific limit accepts binary larger than the other route caps');
      result.checks.push('real-shipping-Kong-exact-methods-paths-private-denial-and-routed-payload-caps');

      for(const [name,viewport] of [['desktop',{width:1440,height:900}],['mobile',{width:390,height:844}]]) {
        const context=await browser.newContext({viewport,serviceWorkers:'block',timezoneId:'America/Lima'}),page=await context.newPage();
        const row={name,viewport,status:'failed',checks:[],network:[],errors:[],unexpected:[]};
        let dropConfirm=false;
        const check=value=>row.checks.push(value);
        page.on('pageerror',e=>row.errors.push(e.message));
        page.on('response',r=>{
          if(r.status()>=400)row.network.push({path:new URL(r.url()).pathname,status:r.status()});
        });
        page.on('console',m=>{
          if(m.type()==='error'&&!/Failed to load resource: (?:net::ERR_FAILED|the server responded with a status of (?:404|409))/.test(m.text()))row.errors.push(m.text());
        });
        page.on('dialog',d=>d.accept());
        await context.routeWebSocket('**/*',socket=>{
          const u=new URL(socket.url());
          if(u.pathname==='/_next/webpack-hmr')return socket.connectToServer();
          if(u.pathname==='/socket.io/'){
            socket.send('0'+JSON.stringify({sid:'synthetic',upgrades:[],pingInterval:25000,pingTimeout:20000,maxPayload:1000000}));
            socket.onMessage(m=>{if(typeof m==='string'&&m.startsWith('40'))socket.send('40'+JSON.stringify({sid:'synthetic'}));});return;
          }
          row.unexpected.push('websocket '+u.pathname);socket.close();
        });
        await context.route('**/*',async route=>{
          try{
            const req=route.request(),u=new URL(req.url());
            if(u.origin!==origin){row.unexpected.push('external '+u.hostname);await route.abort();return;}
            const json=(data,status=200)=>route.fulfill({status,json:data});
            if(u.pathname==='/api/v1/auth/browser-session')return json({
              accessToken:'SYNTHETIC_SESSION_SHELL',user:{sub:id(1),username:'synthetic-gre',fullName:'ADMIN SINTETICO',roles:['ADMIN'],
                permissions:['document.view','document.issue','sunat.configure','setup.manage'],scope:{kind:'GLOBAL'},authVersion:1},
              serverNow:Date.now(),idleExpiresAt:Date.now()+1800000,
            });
            if(u.pathname==='/api/v1/auth/browser-session/activity')return json({serverNow:Date.now(),idleExpiresAt:Date.now()+1800000});
            if(u.pathname==='/api/v1/documents/catalog/issuance')return json({
              companies:[{id:1,ruc,legalName:fixture.issuer.legalName,environment:'BETA',active:true},{id:2,ruc:'20000000028',legalName:'OTRO EMISOR SINTETICO',environment:'BETA',active:true}],
              branches:[{id:id(2),companyId:1,name:'SEDE SINTETICA',code:'S1',active:true,establishmentCode:'0001'},
                {id:fixture.otherBranch,companyId:2,name:'SEDE OTRO EMISOR',code:'O1',active:true,establishmentCode:'0001'}],
              emissionPoints:[{id:id(3),companyId:1,branchId:id(2),name:'PUNTO SINTETICO',code:'P1',active:true,series:[]},
                {id:fixture.secondPoint,companyId:1,branchId:id(2),name:'SEGUNDO PUNTO',code:'S2',active:true,series:[]},
                {id:fixture.otherPoint,companyId:2,branchId:fixture.otherBranch,name:'PUNTO OTRO EMISOR',code:'O1',active:true,series:[]}],products:[],
            });
            if(u.pathname.startsWith('/api/v1/production-guides')){
              if(dropConfirm&&req.method()==='POST'&&u.pathname.endsWith('/confirm')){
                dropConfirm=false;await route.abort('failed');return;
              }
              const media=req.headers()['content-type']??'application/json';
              const body=['POST','PUT'].includes(req.method())?req.postDataBuffer()??undefined:undefined;
              const response=await request(u.pathname+u.search,req.method(),body,media);
              return route.fulfill({status:response.status,headers:response.headers,body:response.bytes});
            }
            if(!u.pathname.startsWith('/api/'))return route.continue();
            row.unexpected.push(req.method()+' '+u.pathname);return route.abort();
          }catch{
            row.unexpected.push('gateway-route-error');await route.fulfill({status:503,json:{code:'SYNTHETIC_GATEWAY_ROUTE_FAILED'}}).catch(()=>{});
          }
        });
        async function selectIssuer() {
          await page.getByRole('combobox',{name:'Emisor RUC activo'}).click();
          await page.getByRole('option',{name:new RegExp(ruc)}).click();
          await page.getByRole('combobox',{name:'Sede activa',exact:true}).click();
          await page.getByRole('option',{name:/SEDE SINTETICA/}).click();
        }
        try {
          const label='Parcial '+name;
          await page.goto(origin+'/guides');
          await selectIssuer();
          await expect(page.getByRole('button',{name:'Nuevo borrador'})).toBeVisible();
          await page.getByRole('button',{name:'Nuevo borrador'}).click();
          await page.getByLabel('Título del borrador').fill(label);
          await page.getByLabel('Razón social del destinatario').fill('DESTINATARIO PARCIAL');
          await page.getByRole('button',{name:'Guardar borrador'}).click();
          await expect(page.getByRole('heading',{name:label})).toBeVisible();
          await page.reload();
          await selectIssuer();
          await page.getByRole('button',{name:new RegExp(label+' ·|'+label+'Editable|'+label)}).click();
          await expect(page.getByLabel('Razón social del destinatario')).toHaveValue('DESTINATARIO PARCIAL');
          check('partial-save-and-reload-from-real-billing');
          const list=(await request(requestPath('/drafts'))).json.items,record=list.find(d=>d.title===label);
          assert(record);
          await page.getByLabel('Razón social del destinatario').fill('EDICIÓN LOCAL');
          const force=await request(requestPath('/drafts/'+record.id+'/edit'),'POST',{
            operationId:randomUUID(),expectedRevision:1,title:label,seriesCounterId:null,profile:null,body:{recipient:{legalName:'OTRA REVISIÓN'}},
          });
          assert.equal(force.status,201);
          await page.getByRole('button',{name:'Guardar borrador'}).click();
          await expect(page.getByRole('tabpanel').getByRole('alert').filter({hasText:/revisión/i})).toBeVisible();
          await expect(page.getByLabel('Razón social del destinatario')).toHaveValue('EDICIÓN LOCAL');
          await expect(page.getByRole('button',{name:new RegExp(label)})).toContainText('revisión 2');
          await page.getByRole('button',{name:'Guardar borrador'}).click();
          await expect(page.getByRole('button',{name:new RegExp(label)})).toContainText('revisión 3');
          await page.getByRole('button',{name:'Archivar',exact:true}).click();
          await expect(page.getByRole('button',{name:'Restaurar',exact:true})).toBeVisible();
          await page.getByRole('button',{name:'Restaurar',exact:true}).click();
          await expect(page.getByRole('button',{name:'Archivar',exact:true})).toBeVisible();
          await page.getByRole('button',{name:'Historial de versiones'}).click();
          await expect(page.getByText('Revisión 5 · Editable')).toBeVisible();
          check('real-409-preserves-local-input-version-history-archive-restore');
          await page.screenshot({path:path.join(out,name+'-draft.png'),fullPage:true});
          await page.getByLabel('Punto de emisión',{exact:true}).selectOption(fixture.secondPoint);
          await expect(page.getByText('No hay borradores en este filtro.')).toBeVisible();
          await expect(page.getByRole('heading',{name:label})).toHaveCount(0);
          await page.getByLabel('Punto de emisión',{exact:true}).selectOption(id(3));
          await expect(page.getByRole('button',{name:new RegExp(label)})).toBeVisible();
          check('point-change-isolates-draft-selection');

          const readyTitle='Traslado de prueba '+name;
          const found=await request(requestPath('/drafts'),'POST',{operationId:randomUUID(),pointId:id(3),title:readyTitle,
            seriesCounterId:fixture.seriesCounterId,profile:fixture.profile,body:fixture.body});
          assert.equal(found.status,201);
          await page.reload();
          await selectIssuer();
          await page.getByRole('button',{name:new RegExp(readyTitle)}).click();
          await page.getByRole('button',{name:'Revisar emisión'}).click();
          await expect(page.getByRole('button',{name:'Confirmar emisión GRE'})).toBeVisible();
          await expect(page.getByRole('button',{name:'Confirmar emisión GRE'})).toBeDisabled();
          await page.getByRole('checkbox',{name:/Confirmo el traslado/}).check();
          dropConfirm=true;
          await page.getByRole('button',{name:'Confirmar emisión GRE'}).click();
          await expect(page.getByRole('button',{name:'Consultar resultado',exact:true})).toBeVisible();
          await page.reload();
          await selectIssuer();
          await page.getByRole('button',{name:new RegExp(readyTitle)}).click();
          await expect(page.getByRole('button',{name:'Consultar resultado',exact:true})).toBeVisible();
          await page.getByRole('button',{name:'Consultar resultado',exact:true}).click();
          await expect(page.getByRole('status').filter({hasText:'Aún no hay un resultado durable'})).toBeVisible();
          await expect(page.getByLabel('Título del borrador')).toBeDisabled();
          await page.screenshot({path:path.join(out,name+'-recovery.png'),fullPage:true});
          await page.getByRole('button',{name:'Conciliar sin reserva'}).click();
          await page.getByLabel('Motivo de conciliación').fill('Sin respuesta en prueba controlada');
          await page.getByRole('button',{name:'Confirmar conciliación'}).click();
          await expect(page.getByRole('status').filter({hasText:'Conciliado sin reserva'})).toBeVisible();
          await expect(page.getByLabel('Título del borrador')).toBeEnabled();
          check('explicit-review-and-recovered-before-freeze-fence-through-real-Kong-no-new-emission');

          await page.getByRole('tab',{name:'Emitidas'}).click();
          await page.getByRole('button',{name:new RegExp(fixture.accepted.fullNumber)}).click();
          await expect(page.getByRole('heading',{name:'Guía '+fixture.accepted.fullNumber})).toBeVisible();
          await expect(page.getByText('Estado fiscal',{exact:true})).toBeVisible();
          await expect(page.getByRole('button',{name:'XML firmado'})).toBeVisible();
          await page.getByRole('tab',{name:'Gestión'}).click();
          await expect(page.getByRole('heading',{name:'Registrar trámite asistido'})).toBeVisible();
          await page.getByLabel('Archivo de evidencia').setInputFiles({name:'acuso-'+name+'.xml',mimeType:'application/xml',buffer:Buffer.from('<Acuse><referencia>PRUEBA</referencia></Acuse>')});
          await expect(page.getByText('Evidencia privada guardada.')).toBeVisible();
          await expect(page.getByRole('button',{name:'acuso-'+name+'.xml'})).toBeVisible();
          await expect(page.getByText(/Reportado por operador/).first()).toBeVisible();
          await page.screenshot({path:path.join(out,name+'-management.png'),fullPage:true});
          check('historical-originals-and-private-evidence-through-actual-backend-and-disposition');
          await page.getByLabel('Tipo de gestión').selectOption('EVENT_REPORTED');
          await page.getByLabel('Supuesto del evento').selectOption('DELIVERY_IMPOSSIBLE');
          await page.getByLabel('Situación del traslado').selectOption('ARRIVED');
          await expect(page.getByLabel('Situación del traslado').locator('option:checked')).toHaveText('Arribó al punto de llegada');
          await page.getByLabel('Supuesto del evento').selectOption('VEHICLE_TRANSFER');
          await page.getByLabel('Situación del traslado').selectOption('STARTED_BEFORE_ARRIVAL');
          await page.getByLabel('Referencia del trámite SOL').fill('SOL-PRUEBA-UI');
          await page.getByLabel('Motivo de la gestión').fill('Declaración sintética de transbordo');
          const linkReview=page.getByRole('checkbox',{name:/el otro vehículo sea del mismo remitente o transportista/});
          const causeReview=page.getByRole('checkbox',{name:/La causa del transbordo no es imputable/});
          const confirmation=page.getByRole('checkbox',{name:/Confirmo el registro de esta gestión/});
          await linkReview.check();
          await confirmation.check();
          await expect(page.getByRole('button',{name:'Guardar gestión reportada'})).toBeDisabled();
          await causeReview.check();
          await confirmation.check();
          await expect(page.getByRole('button',{name:'Guardar gestión reportada'})).toBeEnabled();
          await page.screenshot({path:path.join(out,name+'-event-policy.png'),fullPage:true});
          check('arrived-delivery-label-and-transshipment-explicit-non-attributable-and-same-owner-review');
          await page.getByRole('combobox',{name:'Emisor RUC activo'}).click();
          await page.getByRole('option',{name:/20000000028/}).click();
          await page.getByRole('combobox',{name:'Sede activa',exact:true}).click();
          await page.getByRole('option',{name:/SEDE OTRO EMISOR/}).click();
          await expect(page.getByText('No hay borradores en este filtro.')).toBeVisible();
          await expect(page.getByRole('heading',{name:'Guía '+fixture.accepted.fullNumber})).toHaveCount(0);
          check('company-change-isolates-live-content-and-selection');

          assert(await page.evaluate(()=>Math.max(document.body.scrollWidth,document.documentElement.scrollWidth)<=innerWidth));
          assert.deepEqual(row.errors,[]);
          assert.deepEqual(row.unexpected,[]);
          assert(row.network.every(v=>[404,409].includes(v.status)&&v.path.startsWith(prefix)));
          check('no-unexpected-console-network-or-horizontal-overflow');
          row.status='passed';result.checks.push('real-Chrome-Kong-management-'+name);
        }catch(e){
          row.error=String(e.message).slice(0,2400);
          await page.screenshot({path:path.join(out,name+'-failure.png'),fullPage:true}).catch(()=>{});
          throw e;
        }finally{rows.push(row);await context.close();}
      }
    });
  }finally {
    fs.writeFileSync(path.join(out,'results.json'),JSON.stringify(rows,null,2)+'\n');
    await browser?.close();
    if(server.exitCode===null){
      if(process.platform==='win32')spawnSync('taskkill',['/PID',String(server.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});
      else server.kill();
    }
    fs.closeSync(log);
  }
}
module.exports={runUi};
