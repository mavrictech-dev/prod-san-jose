'use strict';
// Real PostgreSQL + actual SUNAT dispatch controller/policy/configuration/Identity.
// The pre-existing enabled dispatch authorization is synthetic seeded state: this
// test does not issue a certificate, authorize a real RUC or send a fiscal document.
const assert=require('node:assert/strict'),path=require('node:path'),{createRequire}=require('node:module');
async function environmentScenarios({root,billingDb,sunatDb,publicPorts,tokenFor,id,check}){
 const billing=createRequire(path.join(root,'services/billing-service/package.json')),sunat=createRequire(path.join(root,'services/sunat-service/package.json'));
 const {PrismaClient:BillingClient}=billing('./dist/generated/prisma/client'),{PrismaClient:SunatClient}=sunat('./dist/generated/prisma/client'),{PrismaPg}=billing('@prisma/adapter-pg');
 const {StationAdminService}=billing('./dist/application/station-admin.service'),{ProductionDispatchPolicy}=sunat('./dist/application/production-dispatch-policy'),{FiscalConfigurationService}=sunat('./dist/application/fiscal-configuration.service');
 const {ProductionDispatchController}=sunat('./dist/production-dispatch.controller'),{ConfigurationGuard}=sunat('./dist/auth/configuration.guard');
 const {NestFactory}=sunat('@nestjs/core'),{Module}=sunat('@nestjs/common');
 const b=new BillingClient({adapter:new PrismaPg(billingDb)}),s=new SunatClient({adapter:new PrismaPg(sunatDb)});
 const saved=Object.fromEntries(['STATION_MASTER_CRUD_ENABLED','BILLING_PRODUCTION_ISSUANCE_ENABLED','SUNAT_PRODUCTION_WORKFLOW_ENABLED','SUNAT_INTERNAL_URL','BILLING_INTERNAL_URL','IDENTITY_INTERNAL_URL'].map(k=>[k,process.env[k]]));let app,stage='setup';
 try{
  process.env.STATION_MASTER_CRUD_ENABLED='true';process.env.BILLING_PRODUCTION_ISSUANCE_ENABLED='true';process.env.SUNAT_PRODUCTION_WORKFLOW_ENABLED='true';process.env.BILLING_INTERNAL_URL='http://127.0.0.1:'+publicPorts.billing;process.env.IDENTITY_INTERNAL_URL='http://127.0.0.1:'+publicPorts.identity;
  const policy=new ProductionDispatchPolicy(s,new FiscalConfigurationService(s,{},{}),{});
  class DispatchReadModule{}Module({controllers:[ProductionDispatchController],providers:[ConfigurationGuard,{provide:ProductionDispatchPolicy,useValue:policy}]})(DispatchReadModule);
  app=await NestFactory.create(DispatchReadModule,{logger:false});await app.listen(0,'127.0.0.1');process.env.SUNAT_INTERNAL_URL=await app.getUrl();
  const token=tokenFor({permissions:['setup.manage','sunat.configure','series.manage','document.view']}),request={headers:{authorization:'Bearer '+token},user:{sub:id(1),roles:['ADMIN'],permissions:['setup.manage','sunat.configure','series.manage'],scope:{kind:'GLOBAL'}}};
  const admin=new StationAdminService(b),payload={expectedRevision:1,environment:'PRODUCTION',confirmation:'CAMBIAR EMISOR A PRODUCCIÓN'};
  for(const [company,ruc,history]of [[31,'20000000044',false],[32,'20000000052',true]]){
   await billingDb.query(`INSERT INTO "CompanySettings" (id,ruc,"legalName","companyType","economicActivities","taxAddress",ubigeo,"contactEmails",environment,"updatedAt") VALUES ($1,$2,'SYNTHETIC TRANSITION','SYNTHETIC',ARRAY[]::text[],'SYNTHETIC','150101',ARRAY[]::text[],'BETA',now())`,[company,ruc]);
   const branch=id(3000+company),point=id(3100+company);await billingDb.query('INSERT INTO "Branch" (id,"companyId",code,name,"establishmentCode") VALUES ($1,$2,$3,\'SYNTHETIC\',\'0001\')',[branch,company,'B'+company]);await billingDb.query('INSERT INTO "EmissionPoint" (id,"companyId","branchId",code,name,"updatedAt") VALUES ($1,$2,$3,$4,\'SYNTHETIC\',now())',[point,company,branch,'P'+company]);
   const types=[['INVOICE','F001'],['SALES_RECEIPT','B001'],['CREDIT_NOTE','F002'],['DEBIT_NOTE','F003'],['DESPATCH_ADVICE','T001'],['DESPATCH_ADVICE','V001']];
   for(const [i,[type,series]]of types.entries())await billingDb.query('INSERT INTO "SeriesCounter" (id,"companyId","emissionPointId","documentType",series,environment,"nextNumber","updatedAt") VALUES ($1,$2,$3,$4::"DocumentType",$5,\'BETA\',$6,now())',[id(company*100+i),company,point,type,series,history&&i===0?2:1]);
   await sunatDb.query(`INSERT INTO "SunatCredentials" ("issuerRuc",environment,"certificateFingerprint",revision,"updatedAt") VALUES ($1,'PRODUCTION',$2,1,now()) ON CONFLICT ("issuerRuc",environment) DO UPDATE SET "certificateFingerprint"=$2,revision=1`,[ruc,'a'.repeat(64)]);
   await sunatDb.query(`INSERT INTO "FiscalDispatchAuthorization" ("issuerRuc",environment,enabled,profile,"credentialRevision","certificateFingerprint",version,"actorId","registrationAttestedAt","updatedAt") VALUES ($1,'PRODUCTION',true,'01-PEN-0101-IGV18-v1',1,$2,1,$3,now(),now())`,[ruc,'a'.repeat(64),id(1)]);
   stage='read-dispatch-'+company;const state=await fetch(process.env.SUNAT_INTERNAL_URL+'/api/v1/setup/sunat/'+company+'/PRODUCTION/dispatch',{headers:request.headers});assert.equal(state.status,200);assert.equal((await state.json()).enabled,true);
   stage='before-rows-'+company;const before=(await billingDb.query('SELECT row_to_json(s) row FROM "SeriesCounter" s WHERE "companyId"=$1 ORDER BY id',[company])).rows;
   const mixture={...payload,productionSeries:[{pointId:point,documentType:'INVOICE',series:'F010'},{pointId:point,documentType:'DESPATCH_ADVICE',series:'T010'}]};
   stage='mixed-rejection-'+company;await assert.rejects(admin.configureEnvironment(String(company),mixture,request),e=>e.getStatus()===409&&e.getResponse().code==='GRE_SERIES_ADMINISTRATION_REQUIRED');assert.deepEqual((await billingDb.query('SELECT row_to_json(s) row FROM "SeriesCounter" s WHERE "companyId"=$1 ORDER BY id',[company])).rows,before);assert.equal((await billingDb.query('SELECT environment FROM "CompanySettings" WHERE id=$1',[company])).rows[0].environment,'BETA');assert.equal((await billingDb.query('SELECT count(*)::int n FROM "ConfigurationAudit" WHERE "entityId"=$1',[String(company)])).rows[0].n,0);
   const greBefore=before.filter(v=>v.row.documentType==='DESPATCH_ADVICE');
   const valid=history?{...payload,productionSeries:types.filter(v=>v[0]!=='DESPATCH_ADVICE').map(([type,label],i)=>({pointId:point,documentType:type,series:label[0]+String(10+i).padStart(3,'0')}))}:payload;
   stage='transition-'+company;await admin.configureEnvironment(String(company),valid,request);
   stage='verify-rows-'+company;const after=(await billingDb.query('SELECT row_to_json(s) row FROM "SeriesCounter" s WHERE "companyId"=$1 ORDER BY id',[company])).rows;assert.deepEqual(after.filter(v=>v.row.documentType==='DESPATCH_ADVICE'),greBefore);
   if(history){for(const old of before.filter(v=>v.row.documentType!=='DESPATCH_ADVICE')){const current=after.find(v=>v.row.id===old.row.id).row;assert.equal(current.active,false);assert.equal(current.environment,'BETA');assert.equal(current.nextNumber,old.row.nextNumber);}assert.equal(after.filter(v=>v.row.environment==='PRODUCTION').length,4);}else{for(const current of after.filter(v=>v.row.documentType!=='DESPATCH_ADVICE')){assert.equal(current.row.environment,'PRODUCTION');assert.equal(String(current.row.nextNumber),'1');}}
   check(true,'real-SUNAT-policy-Identity-PG-sales-transition-'+(history?'with-history':'without-history')+'-GRE-byte-identical-and-mixed-request-atomic');
  }
  const revoked=tokenFor({authVersion:999});const denied=await fetch(process.env.SUNAT_INTERNAL_URL+'/api/v1/setup/sunat/31/PRODUCTION/dispatch',{headers:{authorization:'Bearer '+revoked}});assert.equal(denied.status,401);check(true,'environment-status-actual-Identity-revocation-not-a-response-mock');
 }catch(e){require('node:fs').writeFileSync(path.join(root,'output/gre-series-administration-lifecycle-20261127/module/environment-failure.json'),JSON.stringify({synthetic:true,stage,error:e.stack},null,2));throw e;}finally{await app?.close();await b.$disconnect();await s.$disconnect();for(const[k,v]of Object.entries(saved))if(v===undefined)delete process.env[k];else process.env[k]=v;}
}
module.exports={environmentScenarios};
