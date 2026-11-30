'use strict';
// Real PWA in Chrome. Every API response is a synthetic Playwright fixture.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { spawn, spawnSync } = require('node:child_process');

assert.deepEqual(process.argv.slice(2), ['--synthetic-only']);
const root = path.resolve(__dirname, '..');
const app = path.join(root, 'apps/web-pwa');
const out = path.join(root, 'output/gre-tuc-condicional/browser-ficha');
const origin = 'http://127.0.0.1:3138';
const local = createRequire(path.join(app, 'package.json'));
const contracts = local('@factuez/contracts');
const playwright = createRequire(process.env.FACTUEZ_PLAYWRIGHT_PACKAGE_JSON || path.join(root, 'package.json'));
assert.equal(playwright('@playwright/test/package.json').version, '1.64.1');
const { chromium, expect: playwrightExpect } = playwright('@playwright/test');
const expect = playwrightExpect.configure({ timeout: 25000 });
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const rhA = '990001-777-010101', rhB = '990002-777-010101';
const legacyRh = 'RH-LEGACY-SINTETICO', senderRh = 'RH-REMITENTE-SINTETICO';
const privateMtcLabel = 'TUC o certificado de habilitación vehicular (MTC)';
const adminPath = '/api/v1/setup/sunat/1/PRODUCTION/guides/administration';
const date = new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10);
const results = [];

for (const dir of [root, app]) {
 for (const file of ['.env', '.env.local', '.env.development', '.env.development.local']) {
  assert(!fs.existsSync(path.join(dir, file)), 'REFUSED_ENV_FILE');
 }
}
fs.mkdirSync(out, { recursive: true });
const log = fs.openSync(path.join(out, 'next.log'), 'w');
const env = Object.fromEntries(['PATH','SystemRoot','WINDIR','TEMP','TMP','COMSPEC','PATHEXT'].filter(k => process.env[k]).map(k => [k, process.env[k]]));
Object.assign(env, { NODE_ENV:'development', NEXT_TELEMETRY_DISABLED:'1', NEXT_PUBLIC_API_BASE_URL:origin });
const server = spawn(process.execPath, [local.resolve('next/dist/bin/next'),'dev','--hostname','127.0.0.1','--port','3138'], { cwd:app, env, windowsHide:true, stdio:['ignore',log,log] });

async function verify(browser, name, viewport) {
 const context = await browser.newContext({ viewport, serviceWorkers:'block' });
 const page = await context.newPage();
 const writes = [], errors = [], checks = [];
 let savedGuide;
 const goods = { code:'SINT-01', description:'COMBUSTIBLE SINTÉTICO', unitCode:'GLL', greGoodsFamily:'DIESEL' };
 const route = { id:id(3), active:true, name:'RUTA SINTÉTICA', origin:{ubigeo:'150101',address:'DEPÓSITO A'}, destination:{ubigeo:'150102',address:'DEPÓSITO B'} };
 const draft = { ...contracts.emptyGreAdministration(), goodsCodes:[goods.code], routes:[route],
  vehicles:[{id:id(4),active:true,plate:'RHB102',registration:'REG002',details:{osinergminRegistration:rhB}},
   {id:id(5),active:true,plate:'RHC103',registration:'REG003'}],
  drivers:[{id:id(6),active:true,identityType:'1',identityNumber:'00000001',firstName:'CONDUCTOR',lastName:'SINTÉTICO',license:'A000000001'}],
 };
 const doc = { version:'factuez.gre-administration-status.v1', companyId:1, issuerRuc:'20000000001', revision:1,
  draft, catalogueRevision:7, hasCatalogue:false, goods:{available:true,items:[goods]},
  rules:{verified:true,version:'REGLAS SINTÉTICAS',url:'https://cpe.sunat.gob.pe/synthetic',sha256:'a'.repeat(64)},
  publicationBlockers:[], history:[], operatorReviews:[],
 };
 const guideProfile='GRE09_HYDROCARBON_PRIVATE02_V1',pointId=id(10),seriesId=id(11),guideId=id(12);
 const issuer={ruc:doc.issuerRuc,legalName:'EMISOR SINTÉTICO'},expiry=new Date(Date.now()+86400000).toISOString(),pin='a'.repeat(64);
 const publishedRoute={origin:route.origin,destination:route.destination,routeSha256:pin};
 const purchaseApproval={branchId:id(2),profile:guideProfile,family:goods.greGoodsFamily,routeSha256:pin,routeUbigeos:['150101','150102'],
  geography:'OUTSIDE_SPECIAL_ZONE',documentRegime:'ORDINARY_GRE',supplier:{ruc:'20000000028',legalName:'PROVEEDOR SINTÉTICO'},
  senderRegistration:senderRh,vehiclePlate:'RHA101',vehicleAuthorization:rhA,scopRequired:true,validUntil:expiry};
 const grant={enabled:true,actorId:id(1),companyId:1,issuerRuc:doc.issuerRuc,branchId:id(2),pointId,seriesCounterId:seriesId,
  establishmentCode:'0001',profiles:[guideProfile],expiresAt:expiry,rulesSha256:pin,credentialRevision:1};
 function update(next) {
  doc.draft = contracts.validateGreAdministration(next);
  doc.revision++;
  doc.history.unshift({revision:doc.revision,createdAt:new Date().toISOString()});
 }
 page.on('pageerror', e => errors.push(e.message));
 page.on('dialog', dialog => dialog.accept());
 await context.tracing.start({ screenshots:true, snapshots:true });
 await context.routeWebSocket('**/*', socket => {
  const pathname = new URL(socket.url()).pathname;
  if(pathname==='/_next/webpack-hmr')return socket.connectToServer();
  if(pathname==='/socket.io/'){
   socket.send('0'+JSON.stringify({sid:'synthetic',upgrades:[],pingInterval:25000,pingTimeout:20000,maxPayload:1000000}));
   socket.onMessage(message=>{if(typeof message==='string'&&message.startsWith('40'))socket.send('40'+JSON.stringify({sid:'synthetic'}));});
   return;
  }
  errors.push('Unexpected websocket '+pathname);
  socket.close();
 });
 await context.route('**/*', async handler=>{
  const req=handler.request(), u=new URL(req.url()), json=value=>handler.fulfill({json:value});
  if(u.origin!==origin){errors.push('External request '+u.hostname);return handler.abort();}
  if(u.pathname==='/api/v1/auth/browser-session')return json({accessToken:'SYNTHETIC',user:{sub:id(1),username:'synthetic',fullName:'ADMIN SINTÉTICO',roles:['ADMIN'],permissions:['document.view','document.issue','sunat.configure'],scope:{kind:'GLOBAL'},authVersion:1},serverNow:Date.now(),idleExpiresAt:Date.now()+1800000});
  if(u.pathname==='/api/v1/auth/browser-session/activity')return json({serverNow:Date.now(),idleExpiresAt:Date.now()+1800000});
  if(u.pathname==='/api/v1/documents/catalog/issuance')return json({
   companies:[{id:1,ruc:doc.issuerRuc,legalName:'EMISOR SINTÉTICO',environment:'BETA',active:true}],
   branches:[{id:id(2),companyId:1,name:'SEDE SINTÉTICA',code:'S1',active:true,establishmentCode:'0001'}],
   emissionPoints:[{id:pointId,companyId:1,branchId:id(2),name:'PUNTO SINTÉTICO',code:'P1',active:true,series:[]}],products:[],
  });
  if(u.pathname===adminPath&&req.method()==='GET')return json(doc);
  if(u.pathname===adminPath&&req.method()==='PUT'){
   const body=req.postDataJSON();
   assert.equal(body.expectedRevision,doc.revision);
   update(body.draft);
   writes.push(structuredClone(body));
   return json(doc);
  }
  if(u.pathname==='/api/v1/production-guides/capabilities')return json({implemented:true,installed:true,environment:'PRODUCTION',salesEnvironment:'BETA',enabled:true,ready:true,blockers:[],companyId:1,issuerRuc:doc.issuerRuc,branchId:id(2),pointId,series:[{id:seriesId,series:'T991',guideType:'09',grant}],fiscal:{credentialRevision:1,rulesSha256:pin,catalogue:{goods:[{...goods,classification:'HYDROCARBON',family:goods.greGoodsFamily}],routes:[publishedRoute],vehicles:[{plate:'RHA101'}],drivers:draft.drivers.map(({id,active,...driver})=>driver),hydrocarbonApprovals:[purchaseApproval]}}});
  const guidePath='/api/v1/production-guides/management/drafts';
  if(u.pathname===guidePath&&req.method()==='GET')return json({items:savedGuide?[savedGuide]:[],nextCursor:null});
  if(u.pathname===guidePath&&req.method()==='POST'){
   const {operationId,...values}=req.postDataJSON();
   assert.deepEqual(values.body.transport.vehicle,{plate:'RHA101'});
   assert.equal(values.body.hydrocarbon.vehicleAuthorization,rhA);
   savedGuide={...values,id:guideId,revision:1,state:'EDITABLE',sourceKind:'NEW',pointId,actorId:id(1)};
   return json({result:{draftId:guideId,revision:1,state:'EDITABLE'}});
  }
  if(u.pathname===guidePath+'/'+guideId&&req.method()==='GET')return json({draft:savedGuide,attempt:null,originReason:null});
  if(u.pathname===guidePath+'/'+guideId+'/review'&&req.method()==='GET')return json({draftId:guideId,revision:1,reviewSha256:pin,issuer,series:'T991',profile:guideProfile,body:savedGuide.body,fieldErrors:{}});
  if(u.pathname==='/api/v1/production-guides'&&req.method()==='GET')return json({items:[],nextCursor:null});
  if(!u.pathname.startsWith('/api/'))return handler.continue();
  errors.push('Unexpected API request '+req.method()+' '+u.pathname);
  return handler.abort();
 });
 const dialog=page.getByRole('dialog');
 const field=name=>page.locator('#gre-admin-'+name);
 const nav=name=>page.getByRole('navigation',{name:'Administración GRE'}).getByRole('link',{name,exact:true}).click();
 const rh=page.locator('#fuel-vehicle-rh');
 const plate=page.locator('#fuel-vehicle-review');
 const sender=page.locator('#fuel-sender-rh');
 const confirm=page.locator('#fuel-review-confirmed');
 const saveReview=page.getByRole('button',{name:'Agregar habilitación para la sede activa'});
 async function chooseContext(){
  await page.getByRole('combobox',{name:'Emisor RUC activo'}).click();
  await page.getByRole('option',{name:/20000000001/}).click();
  await page.getByRole('combobox',{name:'Sede activa',exact:true}).click();
  await page.getByRole('option',{name:/SEDE SINTÉTICA/}).click();
 }
 async function shot(label){
  assert(await page.evaluate(()=>[document.body,document.documentElement,...document.querySelectorAll('[role=dialog]')].every(el=>el.scrollWidth<=el.clientWidth+1)), 'OVERFLOW_'+label);
  await page.screenshot({path:path.join(out,name+'-'+label+'.png'),fullPage:true});
 }
 try {
  await page.goto(origin+'/guide-settings');
  await chooseContext();
  await nav('Vehículos');
  await page.getByRole('button',{name:'Nuevo vehículo',exact:true}).click();
  await field('plate').fill('RHA101');
  await field('registration').fill('RHA-100');
  await expect(field('registration')).toHaveAccessibleName(privateMtcLabel);
  await expect(field('registration')).toHaveAccessibleDescription(/2 t de carga útil.*materiales peligrosos.*CHVE.*RH de OSINERGMIN se registra por separado/i);
  await dialog.getByRole('button',{name:'Guardar vehículo'}).click();
  await expect(dialog.getByRole('alert')).toContainText(/10 a 15/);
  await field('registration').fill('ABCDEFGHIJKLMNOP');
  await expect(field('registration')).toHaveValue('ABCDEFGHIJKLMNOP');
  await dialog.getByRole('button',{name:'Guardar vehículo'}).click();
  await expect(dialog.getByRole('alert')).toContainText(/10 a 15/);
  assert.equal(writes.length,0);
  await field('registration').fill('REG0000001');
  const masterRh=field('osinergminRegistration');
  const rhError='Use entre 3 y 50 caracteres para el registro OSINERGMIN';
  await masterRh.fill('AB');
  const summary=dialog.getByText('Ficha del vehículo (opcional)',{exact:true});
  await summary.click();
  await expect(masterRh).toBeHidden();
  async function expectRhErrorOnly(fiscalLabel){
   await dialog.getByRole('button',{name:'Guardar vehículo'}).click();
   await expect(masterRh).toBeVisible();
   await expect(masterRh).toHaveAttribute('aria-invalid','true');
   await expect(masterRh).toHaveAccessibleDescription(rhError);
   const fiscal=dialog.getByRole('textbox',{name:fiscalLabel,exact:true});
   await expect(fiscal).toHaveAttribute('aria-invalid','false');
   await expect(fiscal).toHaveAccessibleDescription(/OSINERGMIN/i);
   await expect(dialog.locator('[aria-invalid="true"]')).toHaveCount(1);
   await expect(dialog.getByRole('alert')).toHaveText(rhError);
   await expect(dialog.getByText(rhError,{exact:true})).toHaveCount(1);
   assert.equal(writes.length,0);
  }
  await expectRhErrorOnly(privateMtcLabel);
  await field('mode').selectOption('public');
  await expectRhErrorOnly('TUC');
  await field('mode').selectOption('private');
  await expect(field('registration')).toHaveAccessibleDescription(/10 a 15/);
  checks.push('short RH error belongs only to RH, with valid fiscal registration or TUC');
  const details={osinergminRegistration:rhA,unitType:'CISTERNA',make:'MARCA SINTÉTICA',model:'MODELO SINTÉTICO',year:'2022',
   tractorPlate:'RHT101',capacity:'1234,500',capacityUnit:'L',ownerRuc:'20000000028',ownerLegalName:'TITULAR SINTÉTICO',notes:'Evidencia sintética'};
  for(const [key,value] of Object.entries(details))await field(key).fill(value);
  await field('osinergminRegistration').evaluate(input=>input.scrollIntoView({block:'center'}));
  await shot('ficha');
  await dialog.getByRole('button',{name:'Guardar vehículo'}).click();
  await expect(dialog).toHaveCount(0);
  const a=()=>doc.draft.vehicles.find(vehicle=>vehicle.plate==='RHA101');
  assert.deepEqual(a().details,details);
  assert.equal(a().registration,'REG0000001');
  await page.reload();
  await chooseContext();
  await nav('Vehículos');
  await page.getByRole('textbox',{name:'Buscar vehículos'}).fill('RHA101');
  await page.getByRole('button',{name:'Editar',exact:true}).click();
  await expect(field('osinergminRegistration')).toHaveValue(rhA);
  await expect(field('registration')).toHaveValue('REG0000001');
  await field('model').fill('MODELO REVISADO');
  await dialog.getByRole('button',{name:'Guardar vehículo'}).click();
  await expect(dialog).toHaveCount(0);
  assert.deepEqual(a().details,{...details,model:'MODELO REVISADO'});
  assert.equal(a().registration,'REG0000001');
  assert.equal(doc.catalogueRevision,7);
  checks.push('fiscal field help and validation, RH and details persist unchanged on edit');

  await page.getByRole('button',{name:'Editar',exact:true}).click();
  await field('registration').fill('');
  await dialog.getByRole('button',{name:'Guardar vehículo'}).click();
  await expect(dialog).toHaveCount(0);
  assert(!Object.hasOwn(a(),'registration'));
  assert.equal(a().details.osinergminRegistration,rhA);
  await page.reload();
  await chooseContext();
  await nav('Vehículos');
  await page.getByRole('textbox',{name:'Buscar vehículos'}).fill('RHA101');
  await page.getByRole('button',{name:'Editar',exact:true}).click();
  await expect(field('registration')).toHaveValue('');
  await expect(field('osinergminRegistration')).toHaveValue(rhA);
  await shot('ficha-sin-mtc');
  await dialog.getByRole('button',{name:'Guardar vehículo'}).click();
  await expect(dialog).toHaveCount(0);
  checks.push('explicit deletion saves no registration key and reload keeps RH');

  await nav('Revisión y habilitaciones');
  await page.getByRole('button',{name:'Nueva habilitación revisada'}).click();
  await page.locator('#fuel-profile-review').selectOption('private');
  await page.locator('#fuel-route-review').selectOption('0');
  await sender.fill(senderRh);
  await page.locator('#fuel-validity').fill(date);
  await plate.selectOption('RHA101');
  await expect(rh).toHaveValue(rhA);
  await expect(rh).not.toBeEditable();
  await expect(page.locator('#fuel-vehicle-rh-source')).toContainText('RH del maestro de Vehículos de RHA101');
  await confirm.check();
  await plate.selectOption('RHB102');
  await expect(rh).toHaveValue(rhB);
  await expect(confirm).not.toBeChecked();
  await plate.selectOption('RHC103');
  await expect(rh).toHaveValue('');
  await expect(rh).toBeEditable();
  await expect(page.locator('#fuel-vehicle-rh-source')).toContainText('indique la autorización manualmente');
  await confirm.check();
  await saveReview.click();
  await expect(dialog.getByRole('alert')).toHaveText('Seleccione un vehículo activo y complete su autorización OSINERGMIN');
  await rh.fill('RH-MANUAL-SINTETICO');
  await plate.selectOption('RHA101');
  await expect(rh).toHaveValue(rhA);
  await expect(sender).toHaveValue(senderRh);
  await plate.selectOption('RHC103');
  await expect(rh).toHaveValue('');
  await rh.fill('RH-MANUAL-REVISADO');
  await confirm.check();
  await saveReview.click();
  await expect(dialog).toHaveCount(0);
  assert.equal(doc.draft.approvals[0].value.vehicleAuthorization,'RH-MANUAL-REVISADO');
  assert.equal(doc.draft.approvals[0].value.senderRegistration,senderRh);
  checks.push('A/B/blank, no carry-over, explicit confirmation resets, manual fallback saves, sender independent');

  const previous=doc.draft.approvals[0], {reviewMethod,...legacyValue}=previous.value;
  const legacy={id:id(8),active:true,reviewId:id(9),routeId:route.id,vehicleId:a().id,
   value:{...legacyValue,vehiclePlate:'RHA101',vehicleAuthorization:legacyRh,sourceUrl:'https://www.osinergmin.gob.pe/synthetic',sourceSha256:'b'.repeat(64)}};
  update({...doc.draft,approvals:[legacy]});
  await page.reload();
  await chooseContext();
  await nav('Revisión y habilitaciones');
  await expect(page.getByText(/Evidencia de revisión legacy conservada/)).toBeVisible();
  await expect(page.getByText('Placa RHA101 · Autorización OSINERGMIN revisada '+legacyRh)).toBeVisible();
  await page.getByRole('button',{name:'Revisar nuevamente'}).click();
  await expect(plate).toHaveValue('RHA101');
  await expect(rh).toHaveValue(legacyRh);
  const source=page.locator('#fuel-vehicle-rh-source');
  await expect(source).toContainText(legacyRh);
  await expect(source).toContainText(rhA);
  await expect(page.locator('#fuel-validity')).toHaveValue(date);
  const before=writes.length;
  await confirm.check();
  await saveReview.click();
  await expect(dialog.getByRole('alert')).toHaveText('Compare los datos y use el RH del maestro para confirmar la nueva revisión');
  assert.equal(writes.length,before);
  await source.evaluate(node=>node.scrollIntoView({block:'center'}));
  await shot('revision-legacy');
  await dialog.getByRole('button',{name:'Usar RH del maestro'}).click();
  await expect(rh).toHaveValue(rhA);
  await expect(confirm).not.toBeChecked();
  await expect(sender).toHaveValue(senderRh);
  assert.equal(doc.draft.approvals[0].value.vehicleAuthorization,legacyRh);
  await confirm.check();
  await saveReview.click();
  await expect(dialog).toHaveCount(0);
  const reviewed=doc.draft.approvals[0];
  assert.notEqual(reviewed.reviewId,legacy.reviewId);
  assert.equal(reviewed.value.vehicleAuthorization,rhA);
  assert.equal(reviewed.value.senderRegistration,senderRh);
  assert.equal(reviewed.value.validUntil,legacyValue.validUntil);
  assert.equal(reviewed.operatorReviewConfirmed,true);
  assert.equal(doc.catalogueRevision,7);
  await page.getByRole('button',{name:'Revisar publicación del catálogo'}).click();
  await expect(page.getByRole('button',{name:'Publicar catálogo revisado'})).toBeDisabled();
  assert.equal(writes.length,before+1);
  checks.push('both review validation messages render with accents; legacy comparison, apply and re-confirm, save independent of fiscal publication');

  await page.goto(origin+'/guides');
  await chooseContext();
  await page.getByRole('button',{name:'Nuevo borrador'}).click();
  await page.getByRole('combobox',{name:'Operación',exact:true}).selectOption(guideProfile);
  await page.getByLabel('Ruta aprobada').selectOption({label:'DEPÓSITO A → DEPÓSITO B'});
  const trip=page.getByRole('region',{name:'Datos del viaje',exact:true});
  await expect(trip).toContainText('RHA101');
  await expect(trip).not.toContainText(/undefined|10 a 15/);
  const day=new Date(Date.now()-18000000).toISOString();
  await page.getByLabel('Fecha y hora de emisión').fill(day.slice(0,16));
  await page.getByLabel('Inicio del traslado').fill(day.slice(0,10));
  await page.getByLabel('Peso bruto').fill('125');
  await page.getByLabel('Unidad de peso').selectOption('KGM');
  await page.getByRole('button',{name:'Agregar bien',exact:true}).click();
  await page.getByLabel('Bien 1',{exact:true}).selectOption(goods.code);
  await page.getByLabel('Cantidad del bien 1').fill('10');
  await page.getByLabel('SCOP del bien 1').fill('10000000021');
  await page.getByRole('button',{name:'Cambiar',exact:true}).click();
  await page.getByLabel('Título del borrador').fill('Compra sintética sin dato MTC');
  await page.getByRole('button',{name:'Guardar borrador',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Compra sintética sin dato MTC'})).toBeVisible();
  await page.getByRole('button',{name:'Revisar emisión',exact:true}).click();
  const review=page.getByRole('region',{name:'Revisión fiscal'});
  await expect(review).toContainText('RHA101');
  await expect(review).toContainText('10000000021');
  await expect(review.getByRole('button',{name:'Confirmar emisión GRE'})).toBeDisabled();
  await shot('compra-sin-mtc');
  checks.push('private purchase selects published plate-only vehicle, saves SCOP and separate RH and opens review');
  assert.deepEqual(errors,[]);
  results.push({name,viewport,status:'passed',checks,writes:writes.length});
 } catch(error) {
  await page.screenshot({path:path.join(out,name+'-failure.png'),fullPage:true});
  results.push({name,viewport,status:'failed',checks,errors,error:error.message});
 } finally {
  await context.tracing.stop(results.at(-1)?.status==='failed'?{path:path.join(out,name+'-trace.zip')}:{});
  await context.close();
 }
}

(async()=>{
 let browser;
 try {
  const deadline=Date.now()+90000;
  for(;;){
   if(await fetch(origin+'/login',{signal:AbortSignal.timeout(25000)}).then(r=>r.ok,()=>false))break;
   if(server.exitCode!==null||Date.now()>deadline)throw Error('NEXT_BOOT_FAILED');
   await new Promise(resolve=>setTimeout(resolve,500));
  }
  browser=await chromium.launch({channel:'chrome',headless:true});
  await verify(browser,'desktop',{width:1440,height:900});
  await verify(browser,'mobile',{width:390,height:844});
  if(results.some(r=>r.status!=='passed'))process.exitCode=1;
 } catch(error){console.error(error);process.exitCode=1;}
 finally {
  await browser?.close();
  if(server.exitCode===null){
   if(process.platform==='win32')spawnSync('taskkill',['/PID',String(server.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});
   else server.kill();
  }
  fs.closeSync(log);
  fs.writeFileSync(path.join(out,'results.json'),JSON.stringify(results,null,2)+'\n');
  console.log(JSON.stringify(results,null,2));
 }
})();
