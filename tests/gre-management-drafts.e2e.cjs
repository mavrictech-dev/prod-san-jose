'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');

const prefix='/api/v1/production-guides/management';
const output=path.resolve('output/gre-tuc-condicional/drafts-integration');
const migration='services/billing-service/prisma/updates/20261128_gre_management_v1.sql';

async function verifyPurchaseDraftTuc({api,billingDb,id,input,counts}) {
  const get=(route,options)=>api(route,'GET',undefined,options);
  const purchase={
    ...input,profile:'GRE09_HYDROCARBON_PRIVATE02_V1',title:'Compra con registro histórico',
    body:{...input.body,reasonCode:'02',supplier:{ruc:'20000000028',legalName:'PROVEEDOR SINTETICO'},
      regulatedGoods:true,transport:{...input.body.transport,vehicle:{plate:'ABC123',registration:'ABC123'}},
      items:[{code:'SYNTHETIC-FUEL',description:'DIESEL SINTETICO',quantity:'10',unitCode:'GLL'}],
      hydrocarbon:{schemaVersion:'factuez.gre-hydrocarbon.v2',senderRegistration:'RH-SYNTHETIC',vehicleAuthorization:'RH-VEHICLE',
        items:[{code:'SYNTHETIC-FUEL',family:'DIESEL',scopCode:'10000000001'}]},
    },
  };
  const purchaseCreated=await api('/drafts','POST',{...purchase,operationId:randomUUID(),pointId:id(3)});
  const purchasePath='/drafts/'+purchaseCreated.result.draftId;
  await api(purchasePath+'/edit','POST',{...purchase,operationId:randomUUID(),expectedRevision:1,title:'Edición con registro histórico'});
  assert.deepEqual((await get(purchasePath)).draft.body,purchase.body);
  await api(purchasePath+'/archive','POST',{operationId:randomUUID(),expectedRevision:2,confirmed:true});
  await api(purchasePath+'/restore','POST',{operationId:randomUUID(),expectedRevision:3,confirmed:true});
  const blocked=await get(purchasePath+'/review');
  assert.deepEqual(Object.keys(blocked.fieldErrors),['body.transport.vehicle.registration']);
  assert.match(blocked.fieldErrors['body.transport.vehicle.registration'],/TUC.*10 a 15.*Administración GRE > Vehículos/);
  assert.equal(blocked.reviewSha256,null);
  const blockedOp=randomUUID();
  const rejected=await api(purchasePath+'/confirm','POST',{operationId:blockedOp,expectedRevision:4,reviewSha256:'a'.repeat(64),confirmed:true,datesAndScopReviewed:true},{expected:409});
  assert.equal(rejected.code,'GRE_MANAGEMENT_REVIEW_CHANGED');
  await get('/attempts/'+blockedOp,{expected:404});
  await get('/commands/'+blockedOp,{expected:404});
  const saved=await get(purchasePath);
  assert.equal(saved.draft.state,'EDITABLE');
  assert.equal(saved.draft.revision,4);
  assert.equal(saved.attempt,null);
  assert.deepEqual(saved.draft.body,purchase.body);
  assert.deepEqual((await get(purchasePath+'/versions')).items.map(x=>x.action),['RESTORE','ARCHIVE','EDIT','CREATE']);
  const purchaseCounts=(await billingDb.query('SELECT (SELECT count(*)::int FROM "Document") AS documents,(SELECT count(*)::int FROM "ProductionGuidesReservation") AS reservations,(SELECT count(*)::int FROM "OutboxEvent") AS outbox,(SELECT "nextNumber"::int FROM "SeriesCounter" WHERE id=$1) AS next',[input.seriesCounterId])).rows[0];
  assert.deepEqual(purchaseCounts,counts);
  let expectedRevision=4;
  for(const vehicle of [{plate:'ABC123'},{plate:'ABC123',registration:'REG0000001'},{plate:'ABC123',registration:'ABCDEFGHIJKLMNO'}]) {
    const correctedBody={...purchase.body,transport:{...purchase.body.transport,vehicle}};
    await api(purchasePath+'/edit','POST',{...purchase,body:correctedBody,operationId:randomUUID(),expectedRevision:expectedRevision++});
    const corrected=await get(purchasePath+'/review');
    assert.deepEqual(corrected.fieldErrors,{});
    assert.deepEqual(corrected.body.transport.vehicle,vehicle);
    assert.match(corrected.reviewSha256,/^[a-f0-9]{64}$/);
  }
}

module.exports={verifyPurchaseDraftTuc};
if(require.main===module) require('./gre-fuel-attestation-bootstrap.e2e.cjs').main({enabled:true,output,work:async({http,billingDb,identityDb,result,tokenFor,id,ruc,publicPorts})=>{
  const check=name=>result.checks.push(name);
  const get=(route,options)=>api(route,'GET',undefined,options);
  async function api(route,method='POST',body,{companyId=1,token,expected=method==='GET'?200:201}={}) {
    const separator=route.includes('?')?'&':'?';
    const response=await http('billing',prefix+route+separator+'companyId='+companyId,method,body,token);
    const json=await response.json();
    if(response.status!==expected) throw Error('DRAFT_HTTP_'+method+'_'+route.replace(/\/[0-9a-f]{36}(?=\/|$)/g,'/id').replace(/[^A-Za-z0-9]/g,'_')+'_EXPECTED_'+expected+'_ACTUAL_'+response.status+'_'+(json.code??'NO_CODE'));
    assert.match(response.headers.get('cache-control')??'',/no-store/);
    return json;
  }
  result.stage='draft-schema-pending';
  await get('/drafts',{expected:503});
  await billingDb.query(fs.readFileSync(migration,'utf8'));
  check('old-Billing-schema-fails-closed-then-accepts-additive-migration');

  result.stage='draft-partial-ownership';
  const body={recipient:{legalName:'DESTINATARIO INCOMPLETO'},items:[{code:'',description:'Borrador parcial'}]};
  const data={operationId:randomUUID(),pointId:id(3),title:'Primer borrador',seriesCounterId:null,profile:null,body};
  const created=await api('/drafts','POST',data),draftId=created.result.draftId,path='/drafts/'+draftId;
  assert.deepEqual(await api('/drafts','POST',data),created);
  await api('/drafts','POST',{...data,title:'Otro título'},{expected:409});
  assert.deepEqual(await get('/commands/'+data.operationId),created);
  const original=(await get(path)).draft;
  assert.deepEqual(original.body,body);
  assert.equal(original.revision,1);
  assert.equal((await get(path+'/review')).reviewSha256,null);
  assert((await get(path+'/review')).fieldErrors['body.issueDate']);
  await api('/drafts','POST',{...data,operationId:randomUUID(),body:{recipient:{password:'SYNTHETIC'}}},{expected:400});
  await api('/drafts','POST',{...data,operationId:randomUUID(),body:{attachment:'SYNTHETIC'}},{expected:400});
  for(const claims of [{kind:'SERVICE'},{actorKind:'SERVICE'},{createdByActor:{kind:'SERVICE'}}]) await get('/drafts',{token:tokenFor(claims),expected:403});
  await get('/drafts',{token:tokenFor({permissions:['document.issue']}),expected:403});
  await api('/drafts','POST',{...data,operationId:randomUUID()},{token:tokenFor({permissions:['document.view']}),expected:403});
  await billingDb.query('INSERT INTO "CompanySettings" (id,ruc,"legalName","companyType","economicActivities","taxAddress",ubigeo,"contactEmails",environment,"updatedAt") SELECT 2,\'20000000028\',"legalName","companyType","economicActivities","taxAddress",ubigeo,"contactEmails",environment,now() FROM "CompanySettings" WHERE id=1');
  await get(path,{companyId:2,expected:404});
  await get('/commands/'+data.operationId,{companyId:2,expected:404});
  await identityDb.query('INSERT INTO "User" (id,username,"fullName","passwordHash","updatedAt") VALUES ($1,\'synthetic-other\',\'SYNTHETIC OTHER\',\'SYNTHETIC_NOT_A_PASSWORD\',now())',[id(171)]);
  await identityDb.query('INSERT INTO "UserRoleAssignment" ("userId","roleId") SELECT $1,id FROM "Role" WHERE code=\'ADMIN\'',[id(171)]);
  const other=tokenFor({sub:id(171),username:'synthetic-other'});
  await get(path,{token:other,expected:404});
  await api(path+'/edit','POST',{operationId:randomUUID(),expectedRevision:1,title:data.title,seriesCounterId:null,profile:null,body},{token:other,expected:404});
  assert.deepEqual((await get('/drafts',{token:other})).items,[]);
  check('partial-own-drafts-readable-without-fiscal-readiness-and-isolated-by-human-actor-and-RUC');

  result.stage='draft-version-concurrency';
  const edit={operationId:randomUUID(),expectedRevision:1,title:'Edición concurrente',seriesCounterId:null,profile:null,body:{...body,issueDate:''}};
  const responses=await Promise.all([http('billing',prefix+path+'/edit?companyId=1','POST',edit),
    http('billing',prefix+path+'/edit?companyId=1','POST',{...edit,operationId:randomUUID(),title:'Otra edición'})]);
  assert.deepEqual(responses.map(x=>x.status).sort(),[201,409]);
  assert.equal((await get(path)).draft.revision,2);
  const archive={operationId:randomUUID(),expectedRevision:2,confirmed:true};
  await api(path+'/archive','POST',archive);
  assert.equal((await get('/drafts?state=ARCHIVED')).items[0].id,draftId);
  await api(path+'/edit','POST',{...edit,operationId:randomUUID(),expectedRevision:3},{expected:409});
  const duplicate=await api(path+'/duplicate','POST',{operationId:randomUUID(),expectedRevision:3,title:'Duplicado'});
  assert.equal((await get('/drafts/'+duplicate.result.draftId)).draft.copiedFromDraftId,draftId);
  await api(path+'/restore','POST',{operationId:randomUUID(),expectedRevision:3,confirmed:true});
  assert.deepEqual((await get(path+'/versions')).items.map(x=>x.revision),[4,3,2,1]);
  await assert.rejects(billingDb.query('UPDATE "ProductionGuidesOperationDraft" SET title=\'No version\',revision=revision+1 WHERE id=$1',[draftId]));
  await assert.rejects(billingDb.query('DELETE FROM "ProductionGuidesDraftVersion" WHERE "draftId"=$1',[draftId]));
  check('concurrent-CAS-archive-restore-duplicate-version-required-and-history-immutable');

  result.stage='draft-confirm-fencing';
  const seriesId=id(172);
  await billingDb.query('INSERT INTO "SeriesCounter" (id,"companyId","emissionPointId","documentType",series,environment,"nextNumber","updatedAt") VALUES ($1,1,$2,\'DESPATCH_ADVICE\',\'T734\',\'PRODUCTION\',1,now())',[seriesId,id(3)]);
  const issuer=(await billingDb.query('SELECT ruc,"legalName" FROM "CompanySettings" WHERE id=1')).rows[0];
  assert.equal(issuer.ruc,ruc);
  const issueDate=new Date().toISOString();
  const input={seriesCounterId:seriesId,profile:'GRE09_PRIVATE04_V1',body:{
    issueDate,transferDate:new Date(Date.parse(issueDate)-18000000).toISOString().slice(0,10),reasonCode:'04',
    sender:issuer,recipient:issuer,origin:{ubigeo:'150101',address:'ORIGEN SINTETICO',establishmentCode:'0001'},
    destination:{ubigeo:'150102',address:'DESTINO SINTETICO',establishmentCode:'0002'},grossWeight:'12',weightUnit:'KGM',
    transport:{mode:'02',vehicle:{plate:'ABC123'},driver:{identityType:'1',identityNumber:'00000001',firstName:'SYNTHETIC',lastName:'DRIVER',license:'A000000001'}},
    items:[{code:'SYNTHETIC-BOX',description:'CAJA SINTETICA',quantity:'2',unitCode:'NIU'}],references:[],regulatedGoods:false,
  }};
  await api(path+'/edit','POST',{...input,operationId:randomUUID(),expectedRevision:4,title:'Listo para revisión'});
  const review=await get(path+'/review');
  assert.match(review.reviewSha256??'',/^[a-f0-9]{64}$/);
  assert.equal((await get(path+'/review')).reviewSha256,review.reviewSha256);
  const confirm={operationId:randomUUID(),expectedRevision:5,reviewSha256:review.reviewSha256,confirmed:true,datesAndScopReviewed:true};
  const [a,b]=await Promise.all([api(path+'/confirm','POST',confirm,{expected:202}),api(path+'/confirm','POST',confirm,{expected:202})]);
  assert.deepEqual(a,b);
  assert.equal(a.state,'FROZEN');
  assert.deepEqual(await get('/attempts/'+confirm.operationId),a);
  assert.deepEqual(await get('/commands/'+confirm.operationId),a);
  assert.equal((await get(path)).draft.state,'CONFIRMING');
  await get('/attempts/'+confirm.operationId,{token:other,expected:404});
  await api(path+'/confirm','POST',{...confirm,reviewSha256:'a'.repeat(64)},{expected:409});
  await api(path+'/confirm','POST',{...confirm,operationId:randomUUID()},{expected:409});
  const legacy=(op=confirm.operationId)=>fetch('http://127.0.0.1:'+publicPorts.billing+'/api/v1/production-guides',{method:'POST',headers:{
    Authorization:'Bearer '+tokenFor({}),'Content-Type':'application/json','Idempotency-Key':op,
  },body:JSON.stringify(input)});
  assert.equal((await legacy()).status,409);
  const fence={operationId:randomUUID(),expectedRevision:1,action:'FENCE_NO_RESERVATION',confirmed:true,reason:'Conciliación sintética'};
  const fenced=await api('/attempts/'+confirm.operationId+'/reconcile','POST',fence);
  assert.equal(fenced.result.reason,fence.reason);
  assert.deepEqual(await api('/attempts/'+confirm.operationId+'/reconcile','POST',fence),fenced);
  const attempt=await get('/attempts/'+confirm.operationId);
  assert.equal(attempt.state,'NOT_RESERVED');
  assert.equal(attempt.generation,2);
  assert.deepEqual(await api(path+'/confirm','POST',confirm,{expected:200}),attempt);
  assert.equal((await legacy()).status,409);
  assert.equal((await get(path)).draft.state,'EDITABLE');
  const counts=(await billingDb.query('SELECT (SELECT count(*)::int FROM "Document") AS documents,(SELECT count(*)::int FROM "ProductionGuidesReservation") AS reservations,(SELECT count(*)::int FROM "OutboxEvent") AS outbox,(SELECT "nextNumber"::int FROM "SeriesCounter" WHERE id=$1) AS next',[seriesId])).rows[0];
  assert.deepEqual(counts,{documents:0,reservations:0,outbox:0,next:1});
  check('durable-freeze-retry-read-only-recovery-and-fencing-deny-legacy-namespace-reuse');
  check('partial-drafts-and-no-grant-confirmation-never-consume-number-document-reservation-or-outbox');

  result.stage='purchase-draft-tuc-preflight';
  await verifyPurchaseDraftTuc({api,billingDb,id,input,counts});
  check('purchase-tuc-blocks-confirm-before-freeze-and-preserves-legacy-draft-edit-history');

  result.stage='draft-fence-before-freeze';
  const stable=(await get(path)).draft,late=await get(path+'/review'),originalOp=randomUUID();
  const absentPath='/attempts/'+originalOp+'/reconcile';
  const absent={operationId:randomUUID(),action:'FENCE_NO_RESERVATION',confirmed:true,reason:'Conciliación durable antes de guardar',draftId,expectedDraftRevision:stable.revision};
  await get('/attempts/'+originalOp,{expected:404});
  await api(absentPath,'POST',{...absent,expectedRevision:1},{expected:400});
  await api(absentPath,'POST',{...absent,operationId:originalOp},{expected:400});
  await api(absentPath,'POST',absent,{token:other,expected:404});
  await api('/attempts/'+confirm.operationId+'/reconcile','POST',{...absent,operationId:randomUUID()},{expected:409});
  await api('/attempts/'+data.operationId+'/reconcile','POST',{...absent,operationId:randomUUID()},{expected:409});
  const candidates=[absent,{...absent,operationId:randomUUID()}];
  const races=await Promise.all(candidates.map(x=>http('billing',prefix+absentPath+'?companyId=1','POST',x)));
  assert.deepEqual(races.map(x=>x.status).sort(),[201,409]);
  const won=races.findIndex(x=>x.status===201),winner=candidates[won],wonReceipt=await races[won].json();
  assert.equal(wonReceipt.result.reason,absent.reason);
  assert.equal(wonReceipt.result.fencedOperationId,originalOp);
  const marker=await get('/commands/'+originalOp);
  assert.deepEqual(marker.result,wonReceipt.result);
  assert.deepEqual(await get('/commands/'+winner.operationId),wonReceipt);
  await get('/attempts/'+originalOp,{expected:404});
  await api(path+'/confirm','POST',{...confirm,operationId:originalOp,expectedRevision:stable.revision,reviewSha256:late.reviewSha256},{expected:409});
  assert.equal((await legacy(originalOp)).status,409);
  const updated=(await get(path)).draft;
  assert.equal(updated.revision,stable.revision+1);
  assert.equal(updated.activeAttemptId,null);
  assert.deepEqual(updated.body,stable.body);
  await api(path+'/archive','POST',{operationId:randomUUID(),expectedRevision:updated.revision,confirmed:true});
  await api(path+'/restore','POST',{operationId:randomUUID(),expectedRevision:updated.revision+1,confirmed:true});
  assert.deepEqual(await api(absentPath,'POST',winner),wonReceipt);
  await api(absentPath,'POST',{...winner,reason:'Motivo diferente de conciliación'},{expected:409});
  assert.deepEqual(await get('/commands/'+originalOp),marker);
  await api(path+'/confirm','POST',{...confirm,operationId:originalOp},{expected:409});
  const untouched=(await billingDb.query('SELECT (SELECT count(*)::int FROM "ProductionGuidesReservation") AS n,(SELECT "nextNumber"::int FROM "SeriesCounter" WHERE id=$1) AS next',[seriesId])).rows[0];
  assert.deepEqual(untouched,{n:0,next:1});
  check('absent-fence-two-coordinators-one-winner-durable-reasons-and-permanent-rejection-even-after-restore');

  result.stage='draft-archived-series-history';
  await billingDb.query(fs.readFileSync('services/billing-service/prisma/updates/20261127_gre_series_administration_v1.sql','utf8'));
  const historicalCounter=id(173);
  await billingDb.query('INSERT INTO "SeriesCounter" (id,"companyId","emissionPointId","documentType",series,environment,"nextNumber","updatedAt") VALUES ($1,1,$2,\'DESPATCH_ADVICE\',\'T735\',\'PRODUCTION\',1,now())',[historicalCounter,id(3)]);
  const archived=await api('/drafts','POST',{...data,operationId:randomUUID(),seriesCounterId:historicalCounter});
  const archivedPath='/drafts/'+archived.result.draftId;
  await api(archivedPath+'/edit','POST',{...edit,operationId:randomUUID(),expectedRevision:1,seriesCounterId:null});
  await api(archivedPath+'/archive','POST',{...archive,operationId:randomUUID(),expectedRevision:2});
  const rename=await http('billing','/api/v1/production-guides/series/'+historicalCounter+'/administration?companyId=1','POST',{
    operationId:randomUUID(),expectedRevision:1,action:'RENAME',series:'T736',confirmed:true,reason:'Prueba sintética de referencia histórica',
  });
  assert.equal(rename.status,409);
  assert.equal((await rename.json()).code,'GRE_SERIES_HISTORY_RECORDED');
  check('archived-draft-version-blocks-rename-even-after-clearing-current-counter-reference');

  result.stage='draft-identity-revoked';
  await identityDb.query('UPDATE "User" SET active=false,"authVersion"="authVersion"+1 WHERE id=$1',[id(1)]);
  await get(path,{expected:401});
  check('revoked-identity-cannot-recover-drafts');
}}).catch(()=>{console.error('SYNTHETIC_MANAGEMENT_DRAFT_TEST_FAILED');process.exitCode=1;});
