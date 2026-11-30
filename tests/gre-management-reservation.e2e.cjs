'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {createServer}=require('node:http');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {main}=require('./gre-fuel-attestation-bootstrap.e2e.cjs');

assert.deepEqual(process.argv.slice(2),['--isolated-synthetic-only']);
const root=path.resolve(__dirname,'..');
const evidence=path.join(root,'output/gre-tuc-condicional');
fs.mkdirSync(evidence,{recursive:true});
const output=fs.mkdtempSync(path.join(evidence,'reservation-api-'));
const prefix='/api/v1/production-guides/management';
main({enabled:true,output,work:async({http,billingDb,sunatDb,identityDb,result,id,ruc,publicPorts,token,seedCredentials,restartBilling})=>{
  result.stage='management-reservation-configure';
  await billingDb.query(fs.readFileSync(path.join(root,'services/billing-service/prisma/updates/20261128_gre_management_v1.sql'),'utf8'));
  // Only the synthetic fixture marks its outbox as delivered before commit. The
  // real owner still inserts exactly one event, with no external dispatch.
  await billingDb.query(`CREATE FUNCTION synthetic_management_hold_delivery() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW."eventType"='billing.production-guides.issued.v1' THEN NEW."publishedAt"=clock_timestamp();END IF;RETURN NEW;END $$;
    CREATE TRIGGER synthetic_management_hold_delivery BEFORE INSERT ON "OutboxEvent" FOR EACH ROW EXECUTE FUNCTION synthetic_management_hold_delivery();`);
  const goods={code:'SYNTHETIC-BOX',description:'CAJA SINTETICA',unitCode:'GLL'};
  await billingDb.query('INSERT INTO "FuelProduct" (id,sku,description,category,"categoryId","unitCode","taxAffectationCode","greGoodsFamily","updatedAt") VALUES ($1,$2,$3,\'SYNTHETIC FUEL\',$4,$5,\'10\',\'NON_REGULATED\',now())',[id(715),goods.code,goods.description,id(4),goods.unitCode]);
  const origin={ubigeo:'150101',address:'ORIGEN SINTETICO',establishmentCode:'0001'},destination={ubigeo:'150102',address:'DESTINO SINTETICO',establishmentCode:'0002'};
  const vehicle={plate:'ABC123'},driver={identityType:'1',identityNumber:'00000001',firstName:'SYNTHETIC',lastName:'DRIVER',license:'A000000001'};
  const issuer={ruc,legalName:(await billingDb.query('SELECT "legalName" FROM "CompanySettings" WHERE id=1')).rows[0].legalName};
  const approved=await http('sunat','/api/v1/setup/sunat/1/PRODUCTION/guides/catalogue','POST',{
    expectedRevision:0,sourceUrl:'https://cpe.sunat.gob.pe/synthetic-rules',sourceSha256:'a'.repeat(64),reviewConfirmed:true,goodsCodes:[goods.code],
    routes:[{origin,destination}],vehicles:[vehicle],drivers:[driver],hydrocarbonApprovals:[],
  });
  assert.equal(approved.status,201);
  await seedCredentials();
  const newSeries=await http('billing','/api/v1/production-guides/series','POST',{pointId:id(3),series:'T739',expectedPointRevision:1});
  const series=(await newSeries.json()).id;
  assert.equal(newSeries.status,201);
  const profile='GRE09_PRIVATE04_V1';
  const grant=await http('billing','/api/v1/production-guides/series/'+series+'/grants','POST',{
    expectedVersion:0,actorId:id(1),enabled:true,profiles:[profile],expectedCredentialRevision:1,expiresAt:new Date(Date.now()+86400000).toISOString(),
  });
  assert.equal(grant.status,201,'Open all real gates using synthetic CA/P12/CRL/trust/catalogue');
  result.checks.push('real-Identity-mTLS-grant-PKI-and-catalogue-ready-with-synthetic-records');
  const issueDate=new Date().toISOString();
  const fiscal={seriesCounterId:series,profile,body:{
    issueDate,transferDate:new Date(Date.parse(issueDate)-18000000).toISOString().slice(0,10),reasonCode:'04',sender:issuer,recipient:issuer,
    origin,destination,grossWeight:'12',weightUnit:'KGM',transport:{mode:'02',vehicle,driver},items:[{...goods,quantity:'1'}],references:[],regulatedGoods:false,
  }};
  const request=(route,method='GET',body)=>http('billing',prefix+route+'?companyId=1',method,body);
  async function call(route,method,body,status) {
    const r=await request(route,method,body),data=await r.json();
    if(r.status!==status)throw Error('MGMT_RESERVATION_EXPECTED_'+status+'_GOT_'+r.status+'_'+(data.code??'UNKNOWN'));
    return data;
  }
  const create=async()=>'/drafts/'+(await call('/drafts','POST',{...fiscal,operationId:randomUUID(),pointId:id(3),title:'Traslado sintético'},201)).result.draftId;
  const review=async base=>{
    const r=await call(base+'/review','GET',undefined,200);
    assert.match(r.reviewSha256??'',/^[a-f0-9]{64}$/);
    return {operationId:randomUUID(),expectedRevision:r.revision,reviewSha256:r.reviewSha256,confirmed:true,datesAndScopReviewed:true};
  };
  const stats=async()=>(await billingDb.query('SELECT (SELECT count(*)::int FROM "Document" WHERE type=\'DESPATCH_ADVICE\') AS documents,(SELECT count(*)::int FROM "ProductionGuidesReservation") AS reservations,(SELECT count(*)::int FROM "OutboxEvent" WHERE "eventType"=\'billing.production-guides.issued.v1\') AS outbox,(SELECT "nextNumber"::int FROM "SeriesCounter" WHERE id=$1) AS next',[series])).rows[0];
  const legacy=op=>fetch('http://127.0.0.1:'+publicPorts.billing+'/api/v1/production-guides',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','Idempotency-Key':op},body:JSON.stringify(fiscal)});
  const base=await create();

  result.stage='management-reservation-rollback';
  await billingDb.query(`CREATE FUNCTION synthetic_attempt_reservation_failure() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.state='RESERVED' THEN RAISE EXCEPTION 'synthetic test transaction failure';END IF;RETURN NEW;END $$;
    CREATE TRIGGER synthetic_attempt_reservation_failure BEFORE UPDATE ON "ProductionGuidesDraftAttempt" FOR EACH ROW EXECUTE FUNCTION synthetic_attempt_reservation_failure();`);
  const failing=await review(base);
  const failure=await call(base+'/confirm','POST',failing,202);
  assert.equal(failure.state,'FROZEN');
  assert.deepEqual(await stats(),{documents:0,reservations:0,outbox:0,next:1});
  const afterFailure=await call(base,'GET',undefined,200);
  assert.equal(afterFailure.draft.state,'CONFIRMING');
  assert.equal((await call(base+'/versions','GET',undefined,200)).items.length,2);
  await billingDb.query('DROP TRIGGER synthetic_attempt_reservation_failure ON "ProductionGuidesDraftAttempt"');
  const unfrozen=await call('/attempts/'+failing.operationId+'/reconcile','POST',{
    operationId:randomUUID(),expectedRevision:failure.revision,action:'FENCE_NO_RESERVATION',reason:'Fallo controlado del fixture',confirmed:true,
  },201);
  assert.equal(unfrozen.result.state,'NO_RESERVATION_FENCED');
  result.checks.push('real-owner-after-write-fault-rolls-back-document-outbox-reservation-counter-and-final-version');

  result.stage='management-reservation-once';
  const confirmation=await review(base);
  const pair=await Promise.all([request(base+'/confirm','POST',confirmation),request(base+'/confirm','POST',confirmation)]);
  assert(pair.every(r=>[200,202].includes(r.status)));
  assert(pair.some(r=>r.status===200));
  const received=await call('/attempts/'+confirmation.operationId,'GET',undefined,200);
  assert.equal(received.state,'RESERVED');
  assert.deepEqual(await stats(),{documents:1,reservations:1,outbox:1,next:2});
  await restartBilling();
  assert.deepEqual(await call('/attempts/'+confirmation.operationId,'GET',undefined,200),received);
  result.checks.push('reserved-receipt-survives-owned-Billing-process-restart');
  assert.deepEqual(await call(base+'/confirm','POST',confirmation,200),received);
  assert.deepEqual(await call('/commands/'+confirmation.operationId,'GET',undefined,200),received);
  const foundReservation=await call('/attempts/'+confirmation.operationId+'/reconcile','POST',{
    operationId:randomUUID(),expectedRevision:1,action:'FENCE_NO_RESERVATION',reason:'Comprobar una respuesta perdida',confirmed:true,
  },201);
  assert.equal(foundReservation.result.state,'RESERVED');
  assert.equal(foundReservation.result.reason,'Comprobar una respuesta perdida');
  assert.equal(foundReservation.result.receipt.documentId,received.documentId);
  assert.equal((await legacy(confirmation.operationId)).status,409);
  const v=(await call(base+'/versions','GET',undefined,200)).items;
  assert.equal(v[0].snapshot.documentId,received.documentId);
  assert.equal(v[0].snapshot.state,'RESERVED');
  result.checks.push('duplicate-confirmation-at-most-one-document-reservation-outbox-and-increment-recovery-stable');

  result.stage='management-reservation-legacy-first';
  const second=await create(),collision=await review(second),first=await legacy(collision.operationId);
  assert.equal(first.status,201);
  await call(second+'/confirm','POST',collision,409);
  await call('/attempts/'+collision.operationId+'/reconcile','POST',{
    operationId:randomUUID(),draftId:second.split('/').at(-1),expectedDraftRevision:1,action:'FENCE_NO_RESERVATION',reason:'Operación anterior registrada',confirmed:true,
  },409);
  assert.equal((await call(second,'GET',undefined,200)).draft.revision,1);
  assert.deepEqual(await stats(),{documents:2,reservations:2,outbox:2,next:3});
  result.checks.push('legacy-first-namespace-rejected-without-adopting-its-reservation');

  result.stage='management-fence-confirm-advisory-races';
  async function queued(number) {
    for(let n=0;n<80;n++){
      const row=(await billingDb.query('SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type=\'Lock\' AND wait_event=\'advisory\'')).rows[0];
      if(row.n>=number)return;
      await new Promise(r=>setTimeout(r,15));
    }
    throw Error('SYNTHETIC_ADVISORY_WAIT_NOT_OBSERVED');
  }
  for(const first of ['fence','confirm']){
    const path=await create(),confirm=await review(path),control=await billingDb.connect();
    const requestFence=()=>request('/attempts/'+confirm.operationId+'/reconcile','POST',{
      operationId:randomUUID(),draftId:path.split('/').at(-1),expectedDraftRevision:1,action:'FENCE_NO_RESERVATION',reason:'Carrera de conciliación sintética',confirmed:true,
    });
    const requestConfirm=()=>request(path+'/confirm','POST',confirm);
    let a,b;
    try {
      await control.query('BEGIN');
      await control.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['production-guides-operation:'+confirm.operationId]);
      a=(first==='fence'?requestFence:requestConfirm)();await queued(1);
      b=(first==='fence'?requestConfirm:requestFence)();await queued(2);
      await control.query('COMMIT');
    }finally{await control.query('ROLLBACK').catch(()=>{});control.release();}
    const replies=await Promise.all([a,b]);
    assert.deepEqual(replies.map(r=>r.status),first==='fence'?[201,409]:[200,409]);
    const state=await call(path,'GET',undefined,200);
    assert.equal(state.draft.state,first==='fence'?'EDITABLE':'RESERVED');
  }
  assert.deepEqual(await stats(),{documents:3,reservations:3,outbox:3,next:4});
  result.checks.push('fence-and-confirm-both-PG-advisory-queue-orders-fence-winner-consumes-zero-confirm-winner-reserves-once');

  result.stage='management-dropped-confirmation-after-commit';
  const droppedDraft=await create(),droppedConfirmation=await review(droppedDraft);
  let upstreamResult;
  const proxy=createServer((_request,response)=>{
    upstreamResult=request(droppedDraft+'/confirm','POST',droppedConfirmation).then(async upstream=>{
      await upstream.arrayBuffer();
      response.destroy();
      return upstream.status;
    });
    upstreamResult.catch(()=>response.destroy());
  });
  await new Promise(resolve=>proxy.listen(0,'127.0.0.1',resolve));
  try {
    const local='http://127.0.0.1:'+proxy.address().port+'/synthetic-confirm';
    await assert.rejects(fetch(local,{method:'POST',signal:AbortSignal.timeout(30000)}),TypeError);
    assert.equal(await upstreamResult,200);
    const recovered=await call('/attempts/'+droppedConfirmation.operationId,'GET',undefined,200);
    assert.equal(recovered.state,'RESERVED');
    assert.deepEqual(await stats(),{documents:4,reservations:4,outbox:4,next:5});
    assert.deepEqual(await call(droppedDraft+'/confirm','POST',droppedConfirmation,200),recovered);
    assert.deepEqual(await stats(),{documents:4,reservations:4,outbox:4,next:5});
  }finally {await new Promise(resolve=>proxy.close(resolve));}
  result.checks.push('client-connection-dropped-after-upstream-commit-recovered-without-second-reservation');

  result.stage='management-reservation-current-gates';
  async function blockedBy(change,restore) {
    const draft=await create(),confirmation=await review(draft),before=await stats();
    await change();
    try {
      const pending=await call(draft+'/confirm','POST',confirmation,202);
      assert.equal(pending.state,'FROZEN');
      assert.deepEqual(await stats(),before);
      await call('/attempts/'+confirmation.operationId+'/reconcile','POST',{
        operationId:randomUUID(),expectedRevision:pending.revision,action:'FENCE_NO_RESERVATION',reason:'Revisión de requisito actual',confirmed:true,
      },201);
    }finally {await restore?.();}
  }
  await blockedBy(
    ()=>billingDb.query('UPDATE "FuelProduct" SET active=false WHERE sku=$1',[goods.code]),
    ()=>billingDb.query('UPDATE "FuelProduct" SET active=true WHERE sku=$1',[goods.code]),
  );
  await blockedBy(
    ()=>billingDb.query('UPDATE "ProductUnit" SET active=false WHERE code=$1',[goods.unitCode]),
    ()=>billingDb.query('UPDATE "ProductUnit" SET active=true WHERE code=$1',[goods.unitCode]),
  );
  const temporary=fs.readdirSync(output).filter(f=>f.startsWith('.ephemeral-'));
  assert.equal(temporary.length,1);
  const pki=path.join(output,temporary[0],'synthetic-pki');
  for(const name of ['cdr.pem','crl.pem']){
    const file=path.join(pki,name),original=fs.readFileSync(file);
    await blockedBy(()=>fs.writeFileSync(file,'SYNTHETIC TRUST NOT AVAILABLE'),()=>fs.writeFileSync(file,original));
  }
  const grantPath='/api/v1/production-guides/series/'+series+'/grants';
  const flags=(expectedVersion,enabled,expectedCredentialRevision=1)=>({expectedVersion,actorId:id(1),enabled,profiles:[profile],expectedCredentialRevision,expiresAt:new Date(Date.now()+86400000).toISOString()});
  const stale=await create(),staleReview=await review(stale);
  assert.equal((await http('billing',grantPath,'POST',flags(1,false))).status,201);
  await call(stale+'/confirm','POST',staleReview,409);
  assert.equal((await call(stale,'GET',undefined,200)).draft.state,'EDITABLE');
  assert.equal((await http('billing',grantPath,'POST',flags(2,true))).status,201);
  await blockedBy(()=>sunatDb.query('UPDATE "SunatCredentials" SET revision=2 WHERE "issuerRuc"=$1 AND environment=\'PRODUCTION\'',[ruc]));
  assert.equal((await http('billing',grantPath,'POST',flags(3,true,2))).status,201);
  await blockedBy(async()=>{
    const moved=await http('sunat','/api/v1/setup/sunat/1/PRODUCTION/guides/catalogue','POST',{
      expectedRevision:1,sourceUrl:'https://cpe.sunat.gob.pe/synthetic-rules',sourceSha256:'b'.repeat(64),reviewConfirmed:true,goodsCodes:[goods.code],
      routes:[{origin,destination}],vehicles:[vehicle],drivers:[driver],hydrocarbonApprovals:[],
    });
    assert.equal(moved.status,201);
  });
  result.checks.push('master-unit-CRL-CDR-grant-credentials-and-catalogue-changes-rechecked-before-consuming-number');

  result.stage='management-reservation-revocation';
  const third=await create(),rejected=await review(third),fenceId=randomUUID(),target=third.split('/').at(-1);
  await billingDb.query(`CREATE FUNCTION synthetic_management_pause_version() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.action='FENCE_NO_RESERVATION' THEN PERFORM pg_sleep(1.8);END IF;RETURN NEW;END $$;
    CREATE TRIGGER synthetic_management_pause_version BEFORE INSERT ON "ProductionGuidesDraftVersion" FOR EACH ROW EXECUTE FUNCTION synthetic_management_pause_version();`);
  const revoking=request('/attempts/'+rejected.operationId+'/reconcile','POST',{
    operationId:fenceId,draftId:target,expectedDraftRevision:1,action:'FENCE_NO_RESERVATION',reason:'Revocación antes del commit',confirmed:true,
  });
  const start=Date.now();
  let waiting=false;
  while(Date.now()-start<7000) {
    const wait=(await billingDb.query('SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE wait_event=\'PgSleep\' AND datname=current_database()) AS waiting')).rows[0];
    if(wait.waiting){waiting=true;break;}
    await new Promise(r=>setTimeout(r,30));
  }
  assert(waiting);
  await identityDb.query('UPDATE "User" SET active=false,"authVersion"="authVersion"+1 WHERE id=$1',[id(1)]);
  assert.equal((await revoking).status,401);
  const records=(await billingDb.query('SELECT (SELECT count(*)::int FROM "ProductionGuidesManagementCommand" WHERE "operationId"=ANY($1::uuid[])) AS commands,(SELECT revision FROM "ProductionGuidesOperationDraft" WHERE id=$2) AS revision',
    [[fenceId,rejected.operationId],target])).rows[0];
  assert.deepEqual(records,{commands:0,revision:1});
  assert.deepEqual(await stats(),{documents:4,reservations:4,outbox:4,next:5});
  result.checks.push('final-Identity-revocation-rolls-back-both-absence-receipts-and-draft-version');
}}).catch(()=>{console.error('SYNTHETIC_MANAGEMENT_RESERVATION_TEST_FAILED');process.exitCode=1;});
