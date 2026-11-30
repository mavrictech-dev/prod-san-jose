'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const net=require('node:net');
const path=require('node:path');
const {createRequire}=require('node:module');
const {spawn,spawnSync}=require('node:child_process');
const {main}=require('./gre-fuel-attestation-bootstrap.e2e.cjs');

const apiOnly=process.argv[3]==='--api-only';
assert.deepEqual(process.argv.slice(2),apiOnly?['--isolated-synthetic-only','--api-only']:['--isolated-synthetic-only']);
assert(process.env.FACTUEZ_MANAGEMENT_TEST_LINUX==='true'&&(apiOnly||path.isAbsolute(process.env.FACTUEZ_PLAYWRIGHT_PACKAGE_JSON??'')));
const root=path.resolve(__dirname,'..'),baseOutput=path.join(root,'output/gre-fast-issue-20261129');
fs.mkdirSync(baseOutput,{recursive:true});
const output=fs.mkdtempSync(path.join(baseOutput,'browser-'));
const profile='GRE09_HYDROCARBON_PRIVATE02_V1',prefix='/api/v1/production-guides';
const families=['DIESEL','GASOHOL_REGULAR','GASOHOL_PREMIUM'];
const codes=['SYNTHETIC-DIESEL','SYNTHETIC-REGULAR','SYNTHETIC-PREMIUM'];
const local=createRequire(path.join(root,'services/billing-service/package.json'));
const {productionGuidesHash:hash}=local('@factuez/sunat-core/dist/production-guides');
const {hydrocarbonRouteHash}=local('@factuez/sunat-core/dist/production-guides-hydrocarbon');

main({enabled:true,output,work:async({billingDb,sunatDb,http,id,ruc,result,seedCredentials})=>{
  result.stage='fast-issue-fixture';
  const call=async(side,uri,method='GET',body,expected=method==='GET'?200:201)=>{
    const response=await http(side,uri,method,body),value=await response.json();
    if(response.status!==expected) throw Error('FAST_ISSUE_EXPECTED_'+expected+'_GOT_'+response.status+'_'+(value.code??'UNKNOWN'));
    return value;
  };
  await billingDb.query(fs.readFileSync(path.join(root,'services/billing-service/prisma/updates/20261128_gre_management_v1.sql'),'utf8'));
  for(let i=1;i<codes.length;i++) await billingDb.query(
    'INSERT INTO "FuelProduct" (id,sku,description,category,"categoryId","unitCode","taxAffectationCode","greGoodsFamily","updatedAt") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now())',
    [id(920+i),codes[i],'COMBUSTIBLE '+families[i],'SYNTHETIC FUEL',id(4),'GLL','10',families[i]],
  );
  const routes=[{
    origin:{ubigeo:'150101',address:'PLANTA DE CARGA',establishmentCode:'0001'},
    destination:{ubigeo:'150102',address:'ESTACION LIMA',establishmentCode:'0002'},
  },{
    origin:{ubigeo:'150101',address:'PLANTA DE CARGA',establishmentCode:'0001'},
    destination:{ubigeo:'150102',address:'ESTACION LIMA',establishmentCode:'0003'},
  }];
  const vehicles=[{plate:'ABC123',registration:'REG000001'},{plate:'DEF456',registration:'REG000002'}];
  const drivers=[
    {identityType:'1',identityNumber:'00000001',firstName:'ANA',lastName:'PRUEBA',license:'A000000001'},
    {identityType:'1',identityNumber:'00000002',firstName:'LUIS',lastName:'PRUEBA',license:'A000000002'},
  ];
  const suppliers=[{ruc:'20000000028',legalName:'MAX GAS SINTETICO'},{ruc:'20000000036',legalName:'PROVEEDOR ALTERNO'}];
  const expiresAt=new Date(Date.now()+86400000).toISOString();
  const approvals=(routeIndex,variant)=>families.map(family=>({
    routeIndex,branchId:id(2),profile,family,supplier:suppliers[variant],routeUbigeos:['150101','150102'],
    geography:'OUTSIDE_SPECIAL_ZONE',documentRegime:'ORDINARY_GRE',senderRegistration:'SENDER-'+variant,
    vehiclePlate:vehicles[variant].plate,vehicleAuthorization:'AUTH-'+variant,carrierRuc:null,carrierLegalName:null,
    mtcRegistration:null,carrierRegistration:null,scopRequired:true,sourceUrl:'https://www.osinergmin.gob.pe/synthetic',sourceSha256:'b'.repeat(64),validUntil:expiresAt,
  }));
  const catalogue=async(revision,alternatives)=>call('sunat','/api/v1/setup/sunat/1/PRODUCTION/guides/catalogue','POST',{
    expectedRevision:revision,sourceUrl:'https://cpe.sunat.gob.pe/synthetic-rules',sourceSha256:'a'.repeat(64),reviewConfirmed:true,
    goodsCodes:codes,routes,vehicles,drivers:alternatives?drivers:[drivers[0]],
    hydrocarbonApprovals:[...approvals(0,0),...approvals(1,1),...(alternatives?approvals(1,0):[])],
  });
  const series=async label=>(await call('billing',prefix+'/series','POST',{pointId:id(3),series:label,expectedPointRevision:1})).id;
  const grant=(seriesId,expectedVersion,profiles=[profile])=>call('billing',prefix+'/series/'+seriesId+'/grants','POST',{
    expectedVersion,actorId:id(1),enabled:true,profiles,expectedCredentialRevision:1,expiresAt,
  });
  const caps=()=>call('billing',prefix+'/capabilities?pointId='+id(3));
  const seriesIds={};
  const setup=async phase=>{
    result.stage='fast-issue-'+phase;
    if(phase==='empty') {
      assert.equal((await caps()).fiscal.catalogue,null);
      return;
    }
    if(phase==='unique') {
      await catalogue(0,false);
      await seedCredentials();
      seriesIds.primary=await series('T991');
      await grant(seriesIds.primary,0);
      const expiredId=await series('T992');
      const prior=(await caps()).series.find(s=>s.id===seriesIds.primary).grant;
      await billingDb.query('INSERT INTO "ProductionGuidesGrant" ("seriesCounterId","actorId",version,payload,"configuredBy") VALUES ($1,$2,1,$3::jsonb,$2)',[
        expiredId,id(1),JSON.stringify({...prior,seriesCounterId:expiredId,expiresAt:new Date(Date.now()-60_000).toISOString()}),
      ]);
    } else {
      await catalogue(1,true);
      await grant(seriesIds.primary,1);
      seriesIds.alternate=await series('T994');
      await grant(seriesIds.alternate,0);
      await grant(await series('T993'),0,['GRE09_PRIVATE04_V1']);
    }
    const current=await caps();
    const row=(await sunatDb.query('SELECT payload,"payloadSha256" FROM "ProductionGuidesCatalogue" WHERE "issuerRuc"=$1 ORDER BY revision DESC LIMIT 1',[ruc])).rows[0];
    assert.equal(current.fiscal.rulesSha256,hash(row.payload));
    assert.equal(current.fiscal.rulesSha256,row.payloadSha256);
    assert.deepEqual(row.payload.routes,routes);
    assert.deepEqual(current.fiscal.catalogue.routes,routes.map(route=>({...route,routeSha256:hydrocarbonRouteHash(route)})));
    assert.notEqual(current.fiscal.catalogue.routes[0].routeSha256,current.fiscal.catalogue.routes[1].routeSha256);
    assert.deepEqual(current.fiscal.catalogue.hydrocarbonApprovals,row.payload.hydrocarbonApprovals);
    assert.equal(current.fiscal.credentialRevision,1);
    result.checks.push('actual-capabilities-exact-route-hashes-under-'+phase+'-catalogue-unchanged');
    if(phase==='unique') {
      const issuer={ruc,legalName:'SYNTHETIC ONLY'},issueDate=new Date().toISOString();
      const body={...routes[0],issueDate,transferDate:new Date(Date.now()-18000000).toISOString().slice(0,10),reasonCode:'02',
        sender:issuer,recipient:issuer,supplier:suppliers[0],regulatedGoods:true,weightUnit:'KGM',grossWeight:'125',
        transport:{mode:'02',vehicle:vehicles[0],driver:drivers[0]},references:[],
        items:current.fiscal.catalogue.goods.map(good=>({code:good.code,description:good.description,unitCode:good.unitCode,quantity:'12'})),
        hydrocarbon:{schemaVersion:'factuez.gre-hydrocarbon.v2',senderRegistration:'SENDER-0',vehicleAuthorization:'AUTH-0',
          items:current.fiscal.catalogue.goods.map((good,i)=>({code:good.code,family:good.family,scopCode:String(10000000121+i)}))},
      };
      const operationId=require('node:crypto').randomUUID();
      const legacy=await call('billing',prefix+'/management/drafts?companyId=1','POST',{
        operationId,pointId:id(3),title:'Compra guardada con formato anterior',seriesCounterId:seriesIds.primary,profile,body,
      });
      const draftPath=prefix+'/management/drafts/'+legacy.result.draftId;
      const review=await call('billing',draftPath+'/review?companyId=1');
      assert.deepEqual(review.fieldErrors,{});
      assert.match(review.reviewSha256,/^[a-f0-9]{64}$/);
      assert.equal(review.body.hydrocarbon.handoverDate,null);
      assert.equal(review.body.hydrocarbon.carrierRegistration,null);
      const saved=await call('billing',draftPath+'?companyId=1');
      assert.deepEqual(saved.draft.body,body);
      result.checks.push('legacy-purchase-draft-reviews-canonical-nulls-without-rewriting-saved-body');
    }
  };

  try {
    if(apiOnly) for(const phase of ['empty','unique','alternatives']) await setup(phase);
    else await browse({output,id,ruc,http,result,setup,seriesIds});
  }
  finally {
    const counts=(await billingDb.query('SELECT (SELECT count(*)::int FROM "Document") AS documents,'+
      '(SELECT count(*)::int FROM "ProductionGuidesReservation") AS reservations,(SELECT count(*)::int FROM "OutboxEvent") AS outbox,'+
      '(SELECT max("nextNumber")::int FROM "SeriesCounter") AS highest')).rows[0];
    result.fiscalWrites=counts;
    assert.equal(counts.documents,0);
    assert.equal(counts.reservations,0);
    assert.equal(counts.outbox,0);
    assert.equal(counts.highest,seriesIds.primary?1:null);
  }
  result.checks.push('zero-confirmations-documents-reservations-outbox-or-consumed-number');
}}).catch(()=>{console.error('FAST_ISSUE_BROWSER_FAILED');process.exitCode=1;});

async function browse({output,id,ruc,http,result,setup,seriesIds}) {
  const app=path.join(root,'apps/web-pwa'),requireWeb=createRequire(path.join(app,'package.json'));
  const playwright=createRequire(process.env.FACTUEZ_PLAYWRIGHT_PACKAGE_JSON)('@playwright/test');
  const expect=playwright.expect.configure({timeout:25000});
  for(const p of [root,app]) for(const file of ['.env','.env.local','.env.development','.env.development.local']) assert(!fs.existsSync(path.join(p,file)));
  const socket=net.createServer();
  await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));
  const port=socket.address().port,origin='http://127.0.0.1:'+port;
  await new Promise(resolve=>socket.close(resolve));
  const env={};
  for(const name of ['PATH','SystemRoot','WINDIR','TEMP','TMP','COMSPEC','PATHEXT']) if(process.env[name]) env[name]=process.env[name];
  Object.assign(env,{NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1',NEXT_PUBLIC_API_BASE_URL:origin});
  const log=fs.openSync(path.join(output,'browser-server.log'),'w');
  const server=spawn(process.execPath,[requireWeb.resolve('next/dist/bin/next'),'dev','--hostname','127.0.0.1','--port',String(port)],{cwd:app,env,windowsHide:true,stdio:['ignore',log,log]});
  const rows=[];
  let browser;
  try {
    let online=false;
    for(let n=0;n<100;n++){
      try {if((await fetch(origin+'/login')).ok) {online=true;break;}}catch {}
      await new Promise(resolve=>setTimeout(resolve,500));
    }
    assert(online,'FAST_ISSUE_NEXT_READY');
    browser=await playwright.chromium.launch({channel:'chrome',headless:true});
    const sizes=[['desktop',{width:1440,height:900}],['mobile',{width:390,height:844}]];
    for(const phase of ['empty','unique','alternatives']) {
      await setup(phase);
      for(const [name,viewport] of (phase==='empty'?sizes.slice(0,1):sizes)) {
        result.stage='fast-issue-ui-'+phase+'-'+name;
        const context=await browser.newContext({viewport,serviceWorkers:'block',timezoneId:'America/Lima'});
        const page=await context.newPage(),row={phase,name,viewport,checks:[],errors:[],unexpected:[],requests:[],status:'failed'};
        await page.on('pageerror',error=>row.errors.push(error.message));
        page.on('dialog',dialog=>dialog.accept());
        await context.routeWebSocket('**/*',socket=>{
          const u=new URL(socket.url());
          if(u.pathname==='/_next/webpack-hmr') return socket.connectToServer();
          if(u.pathname==='/socket.io/') {
            socket.send('0'+JSON.stringify({sid:'synthetic',upgrades:[],pingInterval:25000,pingTimeout:20000,maxPayload:1000000}));
            socket.onMessage(m=>{if(typeof m==='string'&&m.startsWith('40')) socket.send('40'+JSON.stringify({sid:'synthetic'}));});
            return;
          }
          row.unexpected.push('websocket '+u.pathname);socket.close();
        });
        await context.route('**/*',async route=>{
          const request=route.request(),u=new URL(request.url()),method=request.method();
          try {
            if(u.origin!==origin){row.unexpected.push('external '+u.hostname);return route.abort();}
            const json=(data,status=200)=>route.fulfill({status,json:data});
            if(u.pathname==='/api/v1/auth/browser-session') return json({
              accessToken:'SYNTHETIC_SESSION_SHELL',user:{sub:id(1),username:'synthetic-gre',fullName:'ADMIN SINTETICO',roles:['ADMIN'],
                permissions:['document.view','document.issue','sunat.configure','setup.manage'],scope:{kind:'GLOBAL'},authVersion:1},
              serverNow:Date.now(),idleExpiresAt:Date.now()+1800000,
            });
            if(u.pathname==='/api/v1/auth/browser-session/activity') return json({serverNow:Date.now(),idleExpiresAt:Date.now()+1800000});
            if(u.pathname==='/api/v1/documents/catalog/issuance') return json({
              companies:[{id:1,ruc,legalName:'SYNTHETIC ONLY',environment:'BETA',active:true}],
              branches:[{id:id(2),companyId:1,name:'SEDE SINTETICA',code:'S1',active:true,establishmentCode:'0001'}],
              emissionPoints:[{id:id(3),companyId:1,branchId:id(2),name:'PUNTO SINTETICO',code:'P1',active:true,series:[]}],products:[],
            });
            if(u.pathname.startsWith(prefix)) {
              if(method!=='GET'&&!new RegExp('^'+prefix+'/management/drafts(?:/[^/]+/edit)?$').test(u.pathname)) {
                row.unexpected.push('write blocked '+u.pathname);return route.abort();
              }
              const response=await http('billing',u.pathname+u.search,method,method==='POST'?request.postDataJSON():undefined);
              const value=await response.json();
              row.requests.push({method,path:u.pathname,status:response.status,
                ...(response.status>=400?{code:value.code,fields:Object.keys(value.fieldErrors??{})}:{})});
              return json(value,response.status);
            }
            if(!u.pathname.startsWith('/api/')) return route.continue();
            row.unexpected.push(method+' '+u.pathname);return route.abort();
          } catch(error) {
            if(method==='GET'&&/Route is already handled|Target.*closed/i.test(error.message)) return;
            row.unexpected.push('browser route failure '+u.pathname);
            await route.abort().catch(()=>{});
          }
        });
        try {
          async function selectContext() {
            await page.getByRole('combobox',{name:'Emisor RUC activo'}).click();
            await page.getByRole('option',{name:new RegExp(ruc)}).click();
            await page.getByRole('combobox',{name:'Sede activa',exact:true}).click();
            await page.getByRole('option',{name:/SEDE SINTETICA/}).click();
          }
          await page.goto(origin+'/guides');
          await selectContext();
          await page.getByRole('button',{name:'Nuevo borrador'}).click();
          const operation=page.getByRole('combobox',{name:'Operación',exact:true});
          await expect(operation).toHaveValue('');
          if(phase==='unique') await expect(page.getByRole('button',{name:/Usar Compra de combustible/})).toBeVisible();
          if(phase==='alternatives') await expect(page.getByRole('button',{name:/Usar Compra de combustible/})).toHaveCount(0);
          await operation.selectOption(profile);
          const title='Compra '+phase+' '+name,details=page.getByRole('button',{name:'Cambiar',exact:true});
          const trip=page.getByRole('region',{name:'Datos del viaje',exact:true});
          const options=page.getByLabel('Ruta aprobada');
          if(phase==='empty') {
            await page.getByLabel('Dirección de partida').fill('ORIGEN FUERA DEL CATALOGO');
            await page.getByLabel('Dirección de llegada').fill('DESTINO FUERA DEL CATALOGO');
            await expect(page.getByText(/ruta exacta debe estar publicada en Administración GRE/)).toBeVisible();
          } else {
            await options.selectOption({label:'PLANTA DE CARGA (est. 0001) → ESTACION LIMA (est. '+(phase==='unique'?'0002':'0003')+')'});
            if(phase==='unique') {
              await expect(trip).toContainText('MAX GAS SINTETICO');
              await expect(trip).toContainText('ABC123');
              await expect(trip).toContainText('ANA PRUEBA');
              await expect(trip).toContainText('T991');
              await expect(page.getByLabel('Vehículo compatible')).toHaveCount(0);
              await expect(page.getByLabel('Serie GRE de producción')).toHaveCount(0);
            } else {
              await expect(page.getByLabel('Vehículo compatible')).toHaveValue('');
              await expect(page.getByLabel('Proveedor compatible')).toHaveValue('');
              await expect(page.getByLabel('Conductor del catálogo')).toHaveValue('');
              await expect(page.getByLabel('Serie GRE de producción')).toHaveValue('');
              await expect(page.getByLabel('Serie GRE de producción').locator('option')).toHaveText(['Seleccione','T991','T994']);
              await page.getByLabel('Vehículo compatible').selectOption({label:'DEF456 · REG000002'});
              await page.getByLabel('Proveedor compatible').selectOption({label:'PROVEEDOR ALTERNO · 20000000036'});
              await page.getByLabel('Conductor del catálogo').selectOption({label:'LUIS PRUEBA · A000000002'});
              await page.getByLabel('Serie GRE de producción').selectOption(seriesIds.alternate);
            }
            const day=new Date(Date.now()-18000000).toISOString();
            await page.getByLabel('Fecha y hora de emisión').fill(day.slice(0,16));
            await page.getByLabel('Inicio del traslado').fill(day.slice(0,10));
            await page.getByLabel('Peso bruto').fill(phase==='unique'?'125':'146');
            await page.getByLabel('Unidad de peso').selectOption('KGM');
            for(const [i,code] of codes.entries()) {
              await page.getByRole('button',{name:'Agregar bien',exact:true}).click();
              await page.getByLabel('Bien '+(i+1),{exact:true}).selectOption(code);
              await page.getByLabel('Cantidad del bien '+(i+1)).fill(String(10+i));
              await expect(page.getByLabel('SCOP del bien '+(i+1))).toHaveValue('');
              await page.getByLabel('SCOP del bien '+(i+1)).fill(String(10000000021+i));
            }
            await expect(page.getByLabel(/Habilitación del bien/)).toHaveCount(0);
            if(phase==='alternatives') {
              await page.getByRole('button',{name:'Quitar bien 2',exact:true}).click();
              await expect(page.getByLabel('SCOP del bien 2')).toHaveValue('10000000023');
              await page.getByRole('button',{name:'Agregar bien',exact:true}).click();
              await page.getByLabel('Bien 3',{exact:true}).selectOption(codes[1]);
              await expect(page.getByLabel('SCOP del bien 3')).toHaveValue('');
              await page.getByLabel('Cantidad del bien 3').fill('18');
              await page.getByLabel('SCOP del bien 3').fill('10000000024');
            }
            await page.screenshot({path:path.join(output,phase+'-'+name+'-form.png'),fullPage:true});
          }
          await details.click();
          await page.getByLabel('Título del borrador').fill(title);
          await page.getByRole('button',{name:'Guardar borrador',exact:true}).click();
          await expect(page.getByRole('heading',{name:title,exact:true})).toBeVisible();
          row.checks.push('durable-draft-saved');
          if(phase!=='empty') {
            await page.getByRole('button',{name:'Revisar emisión',exact:true}).click();
            const review=page.getByRole('region',{name:'Revisión fiscal'});
            await expect(review).toContainText(phase==='unique'?'MAX GAS SINTETICO':'PROVEEDOR ALTERNO');
            await expect(review).toContainText(phase==='unique'?'ABC123':'DEF456');
            await expect(review).toContainText(phase==='unique'?'Est. 0002':'Est. 0003');
            await expect(review).toContainText(phase==='unique'?'Serie T991':'Serie T994');
            await expect(review).toContainText(phase==='unique'?'10000000022':'10000000024');
            await expect(review.getByRole('button',{name:'Confirmar emisión GRE'})).toBeDisabled();
            await page.screenshot({path:path.join(output,phase+'-'+name+'-review.png'),fullPage:true});
            row.checks.push('real-fiscal-review-and-unchecked-confirmation');
            await page.reload();
            await selectContext();
            await page.getByRole('button',{name:new RegExp(title)}).click();
            await expect(page.getByRole('combobox',{name:'Operación',exact:true})).toHaveValue(profile);
            await expect(page.getByLabel('SCOP del bien 1')).toHaveValue('10000000021');
            await expect(trip).toContainText(phase==='unique'?'ABC123':'DEF456');
            row.checks.push('saved-choices-survive-context-reload');
            if(phase==='unique') {
              await page.getByRole('button',{name:'Editar direcciones'}).click();
              await page.getByLabel('Dirección de llegada').fill('LLEGADA SIN PUBLICAR');
              await expect(page.getByText(/ruta exacta debe estar publicada en Administración GRE/)).toBeVisible();
              await expect(page.getByLabel('SCOP del bien 1')).toHaveValue('10000000021');
              await expect(page.getByLabel('Peso bruto')).toHaveValue('125');
              await page.getByRole('button',{name:'Guardar borrador',exact:true}).click();
              await expect(page.getByRole('status').filter({hasText:'Borrador guardado.'})).toBeVisible();
              row.checks.push('manual-route-saves-with-weight-and-scop-preserved');
            }
          } else {
            row.checks.push('missing-catalogue-allows-partial-manual-purchase');
          }
          assert(await page.evaluate(()=>Math.max(document.body.scrollWidth,document.documentElement.scrollWidth)<=innerWidth),'FAST_ISSUE_OVERFLOW');
          assert.deepEqual(row.errors,[]);
          assert.deepEqual(row.unexpected,[]);
          assert(row.requests.every(r=>r.status<400));
          row.status='passed';
          result.checks.push('real-chrome-'+phase+'-'+name);
        } catch(error) {
          row.error=String(error.message).slice(0,2500);
          await page.screenshot({path:path.join(output,phase+'-'+name+'-failure.png'),fullPage:true}).catch(()=>{});
          throw error;
        } finally {rows.push(row);await context.close();}
      }
    }
  } finally {
    fs.writeFileSync(path.join(output,'browser-results.json'),JSON.stringify(rows,null,2)+'\n');
    await browser?.close();
    if(server.exitCode===null) {
      if(process.platform==='win32') spawnSync('taskkill',['/PID',String(server.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});
      else server.kill();
    }
    fs.closeSync(log);
  }
}
