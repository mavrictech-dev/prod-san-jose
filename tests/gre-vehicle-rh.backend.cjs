'use strict';
// Real administration controller/guard and catalogue on isolated, in-memory PostgreSQL.
// Identity, issuer ownership and product sources are synthetic fixtures.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { createRequire } = require('node:module');

assert.deepEqual(process.argv.slice(2), ['--isolated-synthetic-only']);
const service = path.resolve(__dirname, '../services/sunat-service');
const local = createRequire(path.join(service, 'package.json'));
local('reflect-metadata');
const prisma = createRequire(local.resolve('prisma/package.json'));
const { PGlite } = createRequire(prisma.resolve('@prisma/dev'))('@electric-sql/pglite');
const { Module, ForbiddenException } = local('@nestjs/common');
const { NestFactory } = local('@nestjs/core');
const { ProductionGuidesAdministration, ProductionGuidesAdministrationController } = local('./dist/production-guides-administration');
const { ProductionGuidesCatalogueAdmin } = local('./dist/production-guides-catalogue');
const { emptyGreAdministration } = local('@factuez/contracts');
const { productionGuidesHash:hash } = local('@factuez/sunat-core/dist/production-guides');
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const issuers = { '1':'20000000001', '2':'20000000028' };
const rhA = '990001-777-010101', rhB = '990002-777-010101', legacyRh = 'RH-LEGACY-SINTETICO', senderRh = 'RH-REMITENTE-SINTETICO';
const checks = [];

async function verify() {
 const db = new PGlite(), query = (store,sql,args) => store.query(sql,args);
 const adapter = store => ({
  $queryRawUnsafe: async (sql,...args)=>(await query(store,sql,args)).rows,
  $executeRawUnsafe: async (sql,...args)=>(await query(store,sql,args)).affectedRows,
 });
 const prismaFixture = {...adapter(db), $transaction:work=>db.transaction(tx=>work(adapter(tx)))};
 const issuerFixture = {status:async (id,env,auth)=>{
  assert.equal(env,'PRODUCTION');
  if(!issuers[id] || (auth==='Bearer first-only'&&id!=='1'))throw new ForbiddenException('Emisor fuera de alcance');
  return {ruc:issuers[id]};
 }};
 const goods = {code:'SINT-01',description:'CARGA SINTÉTICA GENERAL',unitCode:'NIU',greGoodsFamily:'NON_REGULATED'};
 const sourceFixture = async scope=>{
  assert.equal(scope.issuerRuc,issuers[scope.companyId]);
  return {goods:[goods],branches:[{id:scope.companyId===1?id(2):id(20),name:'SEDE SINTÉTICA',establishmentCode:'0001'}]};
 };
 const catalogue = new ProductionGuidesCatalogueAdmin(prismaFixture,issuerFixture,sourceFixture);
 const admin = new ProductionGuidesAdministration(prismaFixture,issuerFixture,catalogue,sourceFixture);
 class TestModule {}
 Module({controllers:[ProductionGuidesAdministrationController],providers:[{provide:ProductionGuidesAdministration,useValue:admin}]})(TestModule);
 const identity = http.createServer((req,res)=>{
  if(req.url!=='/api/v1/auth/me'){res.writeHead(404).end();return;}
  const authorization=req.headers.authorization;
  const permissions=authorization==='Bearer denied'?['document.view']:['sunat.configure'];
  const kind=authorization==='Bearer service'?'SERVICE':'HUMAN';
  res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({sub:id(1),roles:['ADMIN'],permissions,scope:{kind:'GLOBAL'},kind}));
 });
 const originalIdentity=process.env.IDENTITY_INTERNAL_URL;
 let app;
 try {
  for(const file of ['20261123_gre_catalogue_v1.sql','20261126_gre_administration_v1.sql']){
   await db.exec(fs.readFileSync(path.join(service,'prisma/updates',file),'utf8'));
  }
  await new Promise((resolve,reject)=>{identity.once('error',reject);identity.listen(0,'127.0.0.1',resolve);});
  process.env.IDENTITY_INTERNAL_URL='http://127.0.0.1:'+identity.address().port;
  app=await NestFactory.create(TestModule,{logger:false,abortOnError:false});
  await app.listen(0,'127.0.0.1');
  const origin=await app.getUrl();
  async function request(status,{company=1,action='',method='GET',body,token='allowed'}={}){
   const response=await fetch(origin+'/api/v1/setup/sunat/'+company+'/PRODUCTION/guides/administration'+action,{
    method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:body&&JSON.stringify(body),
   });
   const result=await response.json();
   assert.equal(response.status,status,JSON.stringify(result));
   return result;
  }
  const put=(status,draft,expectedRevision,reviewGoods=false)=>request(status,{method:'PUT',body:{draft,expectedRevision,reviewGoods}});
  const publish=(status,expectedRevision,expectedCatalogueRevision,confirmed=true)=>request(status,{action:'/publish',method:'POST',body:{expectedRevision,expectedCatalogueRevision,confirmed}});
  const stored=async revision=>(await db.query('SELECT "payload","payloadSha256" FROM "ProductionGuidesAdministrationDraft" WHERE "issuerRuc"=$1 AND "revision"=$2',[issuers[1],revision])).rows[0];

  await request(403,{token:'denied'});
  await request(403,{token:'service'});
  await request(403,{company:2,token:'first-only'});
  checks.push('actual guard and controller enforce configuration permission and human actor; scoped issuer fixture denies other issuer');
  const first=await request(200);
  assert.equal(first.revision,0);
  assert.equal(first.rules.verified,true);
  const route={id:id(3),active:true,name:'RUTA SINTÉTICA',origin:{ubigeo:'150101',address:'DEPÓSITO A'},destination:{ubigeo:'150102',address:'DEPÓSITO B'}};
  const a={id:id(4),plate:'RHA101',active:true,registration:'REG0000001'};
  const b={id:id(5),plate:'RHB102',active:true,tuc:'TUC002'};
  const c={id:id(6),plate:'RHC103',active:true};
  const expiry=new Date(Date.now()+90*86400000).toISOString();
  const driver={id:id(7),active:true,identityType:'1',identityNumber:'00000001',firstName:'CONDUCTOR',lastName:'SINTÉTICO',license:'A000000001'};
  const legacy={id:id(8),active:true,reviewId:id(9),routeId:route.id,vehicleId:a.id,value:{
   branchId:id(2),profile:'GRE09_HYDROCARBON_PRIVATE04_V1',family:'DIESEL',
   routeUbigeos:['150101','150102'],geography:'OUTSIDE_SPECIAL_ZONE',documentRegime:'ORDINARY_GRE',
   senderRegistration:senderRh,carrierRuc:null,carrierLegalName:null,carrierRegistration:null,mtcRegistration:null,
   vehiclePlate:a.plate,vehicleAuthorization:legacyRh,scopRequired:true,validUntil:expiry,
   sourceUrl:'https://www.osinergmin.gob.pe/synthetic',sourceSha256:'b'.repeat(64),
  }};
  const preparation={...emptyGreAdministration(),vehicles:[a,b,c],drivers:[driver],routes:[route],goodsCodes:[goods.code],approvals:[legacy]};
  const invalid=await put(400,{...preparation,vehicles:[{...a,registration:'REG000001'},b,c]},0,true);
  assert.match(invalid.fieldErrors['vehicles.0.registration'],/10 a 15/);
  let doc=await put(200,preparation,0,true);
  assert.deepEqual((await request(200)).draft.vehicles,[a,b,c]);
  const record=await stored(1);
  assert.equal(hash(record.payload),record.payloadSha256);
  assert.equal(record.payload.bindings.approvals[0].sha256,hash({route,vehicle:a}));
  const initialApproval=doc.draft.approvals[0];
  doc=await put(200,doc.draft,doc.revision);
  assert.deepEqual(await stored(2),record);
  assert.deepEqual(doc.draft.approvals[0],initialApproval);
  checks.push('legacy records roundtrip with identical preparation payload and reference hash');

  const details={osinergminRegistration:rhA,unitType:'CISTERNA',year:'2022',ownerRuc:issuers[2],notes:'EVIDENCIA SINTÉTICA'};
  doc=await put(200,{...doc.draft,vehicles:[{...a,details},{...b,details:{osinergminRegistration:rhB}},c]},doc.revision);
  assert.deepEqual(doc.draft.vehicles[0].details,details);
  assert.deepEqual(doc.draft.approvals[0],initialApproval);
  assert.equal(doc.catalogueRevision,0);
  assert(doc.publicationBlockers.some(blocker=>blocker.message.includes('vehículo editados')));
  await publish(409,doc.revision,0);
  await put(409,doc.draft,doc.revision-1);
  assert.deepEqual(await stored(1),record);
  const other=await request(200,{company:2});
  assert.equal(other.issuerRuc,issuers[2]);
  assert.deepEqual(other.draft.vehicles,[]);
  checks.push('RH with hyphens persists, existing approval retained, reference invalidated, CAS and issuer isolation');

  const rereview={...initialApproval,reviewId:id(10),operatorReviewConfirmed:true,value:{...initialApproval.value,reviewMethod:'OPERATOR_ATTESTED_V1'}};
  const rejected=await put(400,{...doc.draft,approvals:[rereview]},doc.revision);
  assert.match(rejected.message,/debe coincidir con el Registro de Hidrocarburos/);
  const fresh={...rereview,id:id(11),reviewId:id(12),value:{...rereview.value,vehicleAuthorization:rhB}};
  const rejectedNew=await put(400,{...doc.draft,approvals:[initialApproval,fresh]},doc.revision);
  assert.match(rejectedNew.message,/debe coincidir con el Registro de Hidrocarburos/);
  const reviewed={...rereview,value:{...rereview.value,vehicleAuthorization:rhA}};
  const {operatorReviewConfirmed,...unconfirmed}=reviewed;
  await put(400,{...doc.draft,approvals:[unconfirmed]},doc.revision);
  assert.equal((await request(200)).revision,doc.revision);
  const manual={...fresh,vehicleId:c.id,value:{...fresh.value,vehiclePlate:c.plate,vehicleAuthorization:'RH-MANUAL-SINTETICO'}};
  doc=await put(200,{...doc.draft,approvals:[reviewed,manual]},doc.revision);
  assert.equal(doc.catalogueRevision,0);
  assert.equal(doc.operatorReviews[0].reviewedBy,id(1));
  assert.equal(doc.operatorReviews[0].approvalSha256,hash(doc.draft.approvals[0].value));
  assert.equal(doc.draft.approvals[0].value.senderRegistration,senderRh);
  assert.equal(doc.draft.approvals[0].value.validUntil,expiry);
  assert.equal(doc.draft.approvals[1].value.vehicleAuthorization,manual.value.vehicleAuthorization);
  checks.push('backend rejects wrong RH in fresh and legacy reviews, requires confirmation, allows missing-master manual RH and records actor');

  await publish(400,doc.revision,0,false);
  assert.equal((await catalogue.status('1','Bearer allowed')).catalogue,null);
  doc=await publish(201,doc.revision,0);
  assert.equal(doc.catalogueRevision,1);
  const fiscal=(await catalogue.status('1','Bearer allowed')).catalogue;
  assert.deepEqual(fiscal.vehicles,[{plate:a.plate,registration:a.registration},{plate:b.plate,tuc:b.tuc},{plate:c.plate}]);
  assert.equal(fiscal.hydrocarbonApprovals[0].vehicleAuthorization,rhA);
  assert.equal(fiscal.hydrocarbonApprovals[0].senderRegistration,senderRh);
  const projected=structuredClone(fiscal);
  delete projected.hydrocarbonApprovals[0].vehicleAuthorization;
  assert(!JSON.stringify(projected).includes(rhA));
  assert(!JSON.stringify(fiscal).includes(rhB));
  assert.equal((await catalogue.status('2','Bearer allowed')).catalogue,null);
  checks.push('actual fiscal projection contains only plate and registration/TUC; master RH flows through the reviewed vehicleAuthorization');

  const vehicles=doc.draft.vehicles.map(v=>v.id===a.id?{...v,details:{...v.details,notes:'OTRA EVIDENCIA SINTÉTICA'}}:v);
  doc=await put(200,{...doc.draft,vehicles},doc.revision);
  assert.equal(doc.draft.vehicles[0].details.osinergminRegistration,rhA);
  assert.equal(doc.catalogueRevision,1);
  await publish(409,doc.revision,1);
  assert.deepEqual((await catalogue.status('1','Bearer allowed')).catalogue,fiscal);
  await assert.rejects(db.exec('UPDATE "ProductionGuidesAdministrationDraft" SET "revision"=99 WHERE "revision"=1'),/append-only/);
  assert.deepEqual(await stored(1),record);
  checks.push('editing characteristics keeps reviewed value and catalogue, invalidates current reference, original history remains immutable');
 } finally {
  if(originalIdentity===undefined)delete process.env.IDENTITY_INTERNAL_URL;
  else process.env.IDENTITY_INTERNAL_URL=originalIdentity;
  await app?.close();
  if(identity.listening)await new Promise(resolve=>identity.close(resolve));
  await db.close();
 }
}

verify().then(
 ()=>console.log(JSON.stringify({status:'passed',checks},null,2)),
 error=>{console.error(error);process.exitCode=1;},
);
