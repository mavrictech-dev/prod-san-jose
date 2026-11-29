'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');

async function exerciseDerivativeConfirmations({
  http,call,route,action,payload,upload,xml,seed,seedCredentials,pki,body,profile,bytesHash,hash,
  seriesCounterId,billingDb,sunatDb,result,id,prefix,base,command,correction,rejected,
}) {
  result.stage='derivatives-real-admission';
  // Keep the actual committed outbox row and suppress delivery in this isolated fixture.
  await billingDb.query(
    'CREATE FUNCTION synthetic_hold_derivative_delivery() RETURNS trigger LANGUAGE plpgsql AS $$ '+
    'BEGIN IF NEW."eventType"=\'billing.production-guides.issued.v1\' THEN NEW."publishedAt"=clock_timestamp();END IF;RETURN NEW;END $$; '+
    'CREATE TRIGGER synthetic_hold_derivative_delivery BEFORE INSERT ON "OutboxEvent" FOR EACH ROW EXECUTE FUNCTION synthetic_hold_derivative_delivery();',
  );
  const replacementOriginal=await seed(5,'ACCEPTED');
  const staleOriginal=await seed(6,'ACCEPTED');
  const frozenOriginal=await seed(7,'ACCEPTED_WITH_OBSERVATIONS');
  const untrustedOriginal=await seed(8,'REJECTED');
  const arrivalOriginal=await seed(9,'ACCEPTED');
  const deliveryOriginal=await seed(10,'ACCEPTED');
  await billingDb.query('UPDATE "SeriesCounter" SET "nextNumber"=11 WHERE id=$1 AND "nextNumber"=5',[seriesCounterId]);

  const goods=body.items[0];
  await billingDb.query(
    'INSERT INTO "FuelProduct" (id,sku,description,category,"categoryId","unitCode","taxAffectationCode","greGoodsFamily","updatedAt") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now())',
    [id(901),goods.code,goods.description,'SYNTHETIC FUEL',id(4),goods.unitCode,'10','NON_REGULATED'],
  );
  const catalogue=await http('sunat','/api/v1/setup/sunat/1/PRODUCTION/guides/catalogue','POST',{
    expectedRevision:0,sourceUrl:'https://cpe.sunat.gob.pe/synthetic-rules',sourceSha256:'a'.repeat(64),reviewConfirmed:true,
    goodsCodes:[goods.code],routes:[{origin:body.origin,destination:body.destination}],vehicles:[body.transport.vehicle],
    drivers:[body.transport.driver],hydrocarbonApprovals:[],
  });
  assert.equal(catalogue.status,201);
  await seedCredentials();
  const registration=await http('billing','/api/v1/production-guides/series','POST',{pointId:id(3),series:'T782',expectedPointRevision:1});
  assert.equal(registration.status,201);
  const emissionSeries=(await registration.json()).id;
  const grant=await http('billing','/api/v1/production-guides/series/'+emissionSeries+'/grants','POST',{
    expectedVersion:0,actorId:id(1),enabled:true,profiles:[profile],expectedCredentialRevision:1,expiresAt:new Date(Date.now()+86400000).toISOString(),
  });
  assert.equal(grant.status,201);

  async function ledger() {
    const billing=(await billingDb.query(
      'SELECT (SELECT count(*)::int FROM "Document" WHERE type=$1) AS documents,(SELECT count(*)::int FROM "ProductionGuidesReservation") AS reservations,'+
      '(SELECT count(*)::int FROM "OutboxEvent" WHERE "eventType"=$2) AS outbox,(SELECT "nextNumber"::int FROM "SeriesCounter" WHERE id=$3) AS next,'+
      '(SELECT "nextNumber"::int FROM "SeriesCounter" WHERE id=$4) AS originalnext',
      ['DESPATCH_ADVICE','billing.production-guides.issued.v1',emissionSeries,seriesCounterId],
    )).rows[0];
    const sunat=(await sunatDb.query('SELECT count(*)::int AS jobs FROM "ProductionGuidesJob"')).rows[0];
    return {...billing,...sunat};
  }
  const getAttempt=operationId=>call('/attempts/'+operationId);
  async function updateValues(draftPath) {
    const {draft}=await call(draftPath),issueDate=new Date().toISOString();
    return {
      operationId:randomUUID(),expectedRevision:draft.revision,title:draft.title,seriesCounterId:emissionSeries,profile,
      body:{...draft.body,issueDate,transferDate:new Date(Date.parse(issueDate)-18_000_000).toISOString().slice(0,10)},
    };
  }
  const complete=async draftPath=>call(draftPath+'/edit','POST',await updateValues(draftPath));
  async function prepare(draftPath) {
    const review=await call(draftPath+'/review');
    assert.deepEqual(review.fieldErrors,{});
    assert.match(review.reviewSha256,/^[0-9a-f]{64}$/);
    return {operationId:randomUUID(),expectedRevision:review.revision,reviewSha256:review.reviewSha256,confirmed:true,datesAndScopReviewed:true};
  }
  async function original(guide,throughHttp=true) {
    const billing=(await billingDb.query(
      'SELECT d."immutableSnapshot"::text AS snapshot,r."snapshotSha256",r.event::text AS issue,s.event::text AS status,r.state,r.revision '+
      'FROM "Document" d JOIN "ProductionGuidesReservation" r ON r."documentId"=d.id JOIN "ProductionGuidesOwnerStatus" s ON s."documentId"=d.id WHERE d.id=$1',
      [guide.documentId],
    )).rows;
    assert.equal(billing.length,1);
    assert.equal(hash(JSON.parse(billing[0].snapshot)),guide.snapshotSha256);
    const job=(await sunatDb.query('SELECT result::text,evidence::text,state,revision FROM "ProductionGuidesJob" WHERE "documentId"=$1',[guide.documentId])).rows;
    assert.equal(job.length,1);
    const bytes={},sha256={};
    const stored=throughHttp?[]:(await sunatDb.query(
      'SELECT kind,bytes,sha256 FROM "ProductionGuidesArtifact" WHERE "documentId"=$1',[guide.documentId],
    )).rows;
    for(const kind of ['signed-xml','submission-zip','cdr-xml','cdr-zip']) {
      if(throughHttp) {
        const response=await http('billing',prefix+route(guide)+'/originals/'+kind+'?companyId=1');
        if(response.status!==200) throw Error('SYNTHETIC_ORIGINAL_'+kind.toUpperCase().replaceAll('-','_')+'_STATUS_'+response.status);
        bytes[kind]=Buffer.from(await response.arrayBuffer());
        sha256[kind]=bytesHash(bytes[kind]);
        assert.equal(response.headers.get('x-content-sha256'),sha256[kind],kind);
      } else {
        const artifact=stored.find(row=>row.kind===kind);
        assert(artifact,kind);
        bytes[kind]=artifact.bytes;
        sha256[kind]=bytesHash(artifact.bytes);
        assert.equal(sha256[kind],artifact.sha256,kind);
      }
    }
    const {fiscal}=await call(route(guide));
    assert.deepEqual(fiscal,guide.fiscal);
    return {billing,job,bytes,sha256,fiscal};
  }
  async function prepareReplacement(guide,checkArrived=false) {
    const target=route(guide);
    const reported=await call(target+'/entries','POST',payload('BAJA_REPORTED',0));
    const uploaded=await upload(xml,'application/xml','derivative-evidence.xml',1,randomUUID(),target);
    assert.equal(uploaded.status,201);
    const evidenceId=(await uploaded.json()).result.evidenceId;
    const decisionData=payload('REPLACEMENT_REVIEW',2,{sourceEntryId:reported.result.entryId,evidenceIds:[evidenceId]});
    if(checkArrived) {
      await call(target+'/entries','POST',{...decisionData,operationId:randomUUID(),transferSituation:'ARRIVED'},409);
    }
    const decision=await call(target+'/entries','POST',decisionData);
    const input={...action(),reason:'Reemplazo revisado con evidencia del trámite declarado',expectedRevision:3,reviewEntryId:decision.result.entryId};
    const created=await call(target+'/replacement-draft','POST',input);
    assert.equal(created.result.reason,input.reason);
    const draftPath='/drafts/'+created.result.draftId;
    await complete(draftPath);
    return {target,draftPath,input,created,reported,decision,evidenceId};
  }
  async function confirmDerivative(label,source,draftPath,createInput,createReceipt,sourceEntryId=null) {
    const intact=await original(source);
    const confirmation=await prepare(draftPath),before=await ledger();
    const issued=await call(draftPath+'/confirm','POST',confirmation,200);
    assert.equal(issued.state,'RESERVED');
    assert.notEqual(issued.documentId,source.documentId);
    assert.deepEqual(await getAttempt(confirmation.operationId),issued);
    assert.deepEqual(await call('/commands/'+confirmation.operationId),issued);
    assert.deepEqual(await call(draftPath+'/confirm','POST',confirmation,200),issued);
    assert.deepEqual(await call('/commands/'+createInput.operationId),createReceipt);
    const detail=await call(draftPath);
    assert.equal(detail.originReason,createInput.reason);
    assert.deepEqual(detail.attempt,issued);
    assert.equal(detail.draft.documentId,issued.documentId);
    assert.equal(detail.draft.sourceKind,label);
    assert.equal(detail.draft.sourceDocumentId,source.documentId);
    assert.equal(detail.draft.sourceSnapshotSha256,source.snapshotSha256);
    assert.equal(detail.draft.sourceEntryId,sourceEntryId);
    const rows=(await billingDb.query(
      'SELECT d.number::int,d."fullNumber",r."documentId",r."eventId",r.state,a.revision,a."draftId",e."aggregateId",e."publishedAt" IS NOT NULL AS held '+
      'FROM "Document" d JOIN "ProductionGuidesReservation" r ON r."documentId"=d.id JOIN "ProductionGuidesDraftAttempt" a ON a."operationId"=r."operationId" '+
      'JOIN "OutboxEvent" e ON e.id=r."eventId" WHERE r."operationId"=$1 AND a.state=$2',
      [confirmation.operationId,'RESERVED'],
    )).rows;
    assert.deepEqual(rows,[{number:before.next,fullNumber:'T782-'+before.next,documentId:issued.documentId,
      eventId:issued.receipt.eventId,state:'RESERVED',revision:issued.revision,draftId:detail.draft.id,aggregateId:issued.documentId,held:true}]);
    const after=await ledger();
    assert.deepEqual(after,{...before,documents:before.documents+1,reservations:before.reservations+1,outbox:before.outbox+1,next:before.next+1});
    assert.deepEqual(await original(source),intact);
    return {receipt:issued,originReason:detail.originReason,originalDocumentId:source.documentId,originalSnapshotSha256:source.snapshotSha256,
      originalState:source.fiscal.state,originalRevision:source.fiscal.revision,originalArtifactSha256:intact.sha256,sourceEntryId,number:rows[0].fullNumber,before,after};
  }

  result.stage='derivatives-scope-and-type';
  const originalLedger=await ledger();
  const otherCompany=3,otherBranch=id(903),otherPoint=id(904),otherSeries=id(905);
  await billingDb.query('INSERT INTO "CompanySettings" (id,ruc,"legalName","companyType","economicActivities","taxAddress",ubigeo,"contactEmails",environment,"updatedAt") SELECT $1,$2,$3,"companyType","economicActivities","taxAddress",ubigeo,"contactEmails",environment,now() FROM "CompanySettings" WHERE id=1',[otherCompany,'20000000036','OTRO RUC SINTETICO']);
  await billingDb.query('INSERT INTO "Branch" (id,"companyId",code,name,"establishmentCode") VALUES ($1,$2,$3,$4,$5)',[otherBranch,otherCompany,'O3','SEDE OTRO RUC','0001']);
  await billingDb.query('INSERT INTO "EmissionPoint" (id,"companyId","branchId",code,name,"updatedAt") VALUES ($1,$2,$3,$4,$5,now())',[otherPoint,otherCompany,otherBranch,'O3','PUNTO OTRO RUC']);
  await billingDb.query('INSERT INTO "SeriesCounter" (id,"companyId","emissionPointId","documentType",series,environment,"nextNumber","updatedAt") VALUES ($1,$2,$3,$4,$5,$6,1,now())',[otherSeries,otherCompany,otherPoint,'DESPATCH_ADVICE','T782','PRODUCTION']);
  await call(route(rejected)+'/correction-draft','POST',{...action(),expectedStatusRevision:4},404,otherCompany);
  await call(route(rejected)+'/correction-draft','POST',{...action(),pointId:otherPoint,expectedStatusRevision:4},404);
  const wrongType=await call(base+'/edit','POST',{...await updateValues(base),profile:'GRE31_PUBLIC_SINGLE09_V1',seriesCounterId:null,body:{}},409);
  assert.equal(wrongType.code,'GRE_MANAGEMENT_SOURCE_TYPE');
  await call(base+'/edit','POST',{...await updateValues(base),seriesCounterId:otherSeries},404);
  await call(base+'/edit','POST',await updateValues(base),404,otherCompany);
  assert.equal((await call(base)).draft.revision,3);
  assert.deepEqual(await ledger(),originalLedger);
  result.checks.push('derivatives-09-cannot-change-to-31-or-cross-company-context-point-and-series');

  result.stage='derivative-correction-reserved';
  await complete(base);
  result.derivatives={correction:await confirmDerivative('CORRECTION',rejected,base,command,correction)};
  result.checks.push('authenticated-rejection-correction-confirmed-with-one-reservation-and-immutable-originals');

  result.stage='derivative-replacement-reserved';
  const replace=await prepareReplacement(replacementOriginal,true);
  const reports=await call(replace.target+'/history');
  assert(reports.items.every(e=>e.reportedStatus==='OPERATOR_REPORTED'));
  assert.equal(reports.items.find(e=>e.id===replace.decision.result.entryId).evidence[0].id,replace.evidenceId);
  result.derivatives.replacement=await confirmDerivative('REPLACEMENT',replacementOriginal,replace.draftPath,replace.input,replace.created,replace.decision.result.entryId);
  assert.deepEqual(await call(replace.target+'/history'),reports);
  result.checks.push('reported-baja-and-evidenced-replacement-confirmed-with-one-reservation-original-acceptance-intact');

  async function assertPreFreezeConflict(draftPath,confirmation,unchanged) {
    const conflict=await call(draftPath+'/confirm','POST',confirmation,409);
    assert.equal(conflict.code,'GRE_MANAGEMENT_DOCUMENT_CONFLICT');
    await call('/attempts/'+confirmation.operationId,'GET',undefined,404);
    await call('/commands/'+confirmation.operationId,'GET',undefined,404);
    const detail=await call(draftPath);
    assert.equal(detail.draft.state,'EDITABLE');
    assert.equal(detail.draft.revision,confirmation.expectedRevision);
    assert.deepEqual(await ledger(),unchanged);
    return {status:409,code:conflict.code,draftState:detail.draft.state,noAttempt:true,before:unchanged,after:await ledger()};
  }

  result.stage='derivative-replacement-stale-before-freeze';
  const stale=await prepareReplacement(staleOriginal),staleReview=await prepare(stale.draftPath),beforeStale=await ledger();
  await call(stale.target+'/entries','POST',payload('RECTIFICATION',3,{rectifiesId:stale.reported.result.entryId}));
  result.derivatives.replacementBeforeFreeze=await assertPreFreezeConflict(stale.draftPath,staleReview,beforeStale);
  result.checks.push('existing-reviewed-replacement-denied-before-freeze-when-support-rectified');

  result.stage='derivative-replacement-stale-after-freeze';
  const late=await prepareReplacement(frozenOriginal),lateReview=await prepare(late.draftPath),beforeLate=await ledger();
  const control=await billingDb.connect();
  let pending,streamLock;
  async function observeBlock(pid,statement) {
    for(let n=0;n<100;n++) {
      const row=(await billingDb.query(
        'SELECT EXISTS(SELECT 1 FROM pg_stat_activity a WHERE a.datname=current_database() AND $1::int=ANY(pg_blocking_pids(a.pid)) '+
        'AND strpos(a.query,$3)>0) AS blocked,(SELECT state FROM "ProductionGuidesDraftAttempt" WHERE "operationId"=$2) AS state',
        [pid,lateReview.operationId,statement],
      )).rows[0];
      if(row.blocked&&row.state==='FROZEN') return true;
      await new Promise(resolve=>setTimeout(resolve,15));
    }
    return false;
  }
  try {
    await control.query('BEGIN');
    const pid=(await control.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    // Only Texecute takes this grant lock. Tfreeze can commit visibly before the rectification.
    await control.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['production-guides-grant:'+emissionSeries+':'+id(1)]);
    pending=call(late.draftPath+'/confirm','POST',lateReview,202);
    pending.catch(()=>{});
    assert(await observeBlock(pid,'pg_advisory_xact_lock'),'Observe committed freeze and execute waiting on the grant lock');
    const change=await call(late.target+'/entries','POST',payload('RECTIFICATION',3,{rectifiesId:late.decision.result.entryId}));
    assert.equal(change.result.revision,4);
    // Observe the real pin read after release so a timeout on the first lock cannot pass.
    streamLock=await billingDb.connect();
    await streamLock.query('BEGIN');
    const streamPid=(await streamLock.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    await streamLock.query('SELECT revision FROM "ProductionGuidesManagementStream" WHERE "documentId"=$1 FOR UPDATE',[frozenOriginal.documentId]);
    await control.query('ROLLBACK');
    assert(await observeBlock(streamPid,'FROM "ProductionGuidesManagementStream"'),'Observe execute enter the replacement pin read');
  }finally {
    if(streamLock) {try {await streamLock.query('ROLLBACK');}finally {streamLock.release();}}
    try {await control.query('ROLLBACK');}finally {control.release();}
  }
  const frozen=await pending;
  assert.equal(frozen.state,'FROZEN');
  assert.deepEqual(await getAttempt(lateReview.operationId),frozen);
  assert.deepEqual(await call(late.draftPath+'/confirm','POST',lateReview,202),frozen);
  assert.deepEqual(await ledger(),beforeLate);
  const fenceInput={operationId:randomUUID(),expectedRevision:frozen.revision,action:'FENCE_NO_RESERVATION',reason:'Sustento rectificado tras congelar',confirmed:true};
  const fence=await call('/attempts/'+lateReview.operationId+'/reconcile','POST',fenceInput);
  assert.equal(fence.result.state,'NO_RESERVATION_FENCED');
  assert.deepEqual(await call('/commands/'+fenceInput.operationId),fence);
  const noReservation=await getAttempt(lateReview.operationId);
  assert.equal(noReservation.state,'NOT_RESERVED');
  assert.equal(noReservation.generation,frozen.generation+1);
  assert.deepEqual(await call(late.draftPath+'/confirm','POST',lateReview,200),noReservation);
  assert.equal((await call(late.draftPath)).draft.state,'EDITABLE');
  assert.deepEqual(await ledger(),beforeLate);
  result.derivatives.replacementAfterFreeze={status:202,observedGrantLockWait:true,observedStreamPinRead:true,frozen,fence,recovered:noReservation,before:beforeLate,after:await ledger()};
  result.checks.push('committed-freeze-then-rectification-before-Texecute-stays-frozen-without-consumption-and-fences');

  result.stage='derivative-correction-loses-cdr-trust-before-freeze';
  const lost=await call(route(untrustedOriginal)+'/correction-draft','POST',{...action(),expectedStatusRevision:4});
  // Keep the loss case independent of download-cache capacity after the positive downloads.
  const lostPath='/drafts/'+lost.result.draftId,intact=await original(untrustedOriginal,false);
  await complete(lostPath);
  const lostReview=await prepare(lostPath),beforeLoss=await ledger();
  const trust=path.join(pki,'cdr.pem'),originalTrust=fs.readFileSync(trust);
  try {
    fs.writeFileSync(trust,fs.readFileSync(path.join(pki,'root.pem')));
    const detail=await call(route(untrustedOriginal));
    assert.deepEqual(detail.fiscal,untrustedOriginal.fiscal);
    assert.equal(detail.rejectionEvidence,null);
    result.derivatives.correctionBeforeFreeze=await assertPreFreezeConflict(lostPath,lostReview,beforeLoss);
  }finally {fs.writeFileSync(trust,originalTrust);}
  assert.deepEqual(await original(untrustedOriginal,false),intact);
  assert.equal((await call(route(untrustedOriginal))).rejectionEvidence?.cdrZipSha256,intact.sha256['cdr-zip']);
  result.checks.push('existing-reviewed-correction-denied-when-genuine-synthetic-CDR-trust-no-longer-validates');

  result.stage='normative-event-arrival-and-delivery';
  const beforeEvents=await ledger();
  for(const [source,cause,situation] of [
    [arrivalOriginal,'ARRIVAL_IMPOSSIBLE','STARTED_BEFORE_ARRIVAL'],[deliveryOriginal,'DELIVERY_IMPOSSIBLE','ARRIVED'],
  ]) {
    const uri=route(source)+'/entries',data=payload('EVENT_REPORTED',0);
    const fact=Date.parse(data.factAt),event={
      ...data,eventCause:cause,transferSituation:situation,externalRecordedAt:new Date(fact+2000).toISOString(),
      declaration:{...data.declaration,startedAt:new Date(fact-60_000).toISOString()},
    };
    const reject=async(overrides,change)=>{
      const conflict=await call(uri,'POST',{...event,...overrides,operationId:randomUUID(),declaration:{...event.declaration,...change}},409);
      assert.equal(conflict.code,'GRE_MANAGEMENT_DOCUMENT_CONFLICT');
    };
    await reject({},{destinationChanged:true});
    await reject({},{restartedAt:event.externalRecordedAt});
    if(cause==='ARRIVAL_IMPOSSIBLE') await reject({transferSituation:'ARRIVED'},{});
    else {
      await reject({},{startedAt:null});
      await call(uri,'POST',payload('BAJA_REPORTED',0,{transferSituation:'ARRIVED'}),409);
    }
    await call(uri,'POST',event);
    const reported=await call(route(source)+'/history');
    assert.equal(reported.items.length,1);
    assert.equal(reported.items[0].reportedStatus,'OPERATOR_REPORTED');
    assert.equal(reported.items[0].eventCause,cause);
    assert.equal(reported.items[0].transferSituation,situation);
    assert.deepEqual((await call(route(source))).fiscal,source.fiscal);
  }
  assert.deepEqual(await ledger(),beforeEvents);
  result.checks.push('legacy-arrival-and-delivery-require-same-destination-party-coherent-start-and-before-restart-delivery-can-be-after-arrival');
}

module.exports={exerciseDerivativeConfirmations};
