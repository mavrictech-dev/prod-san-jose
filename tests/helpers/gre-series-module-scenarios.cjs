'use strict';
// Actual production hosts and PostgreSQL; all data and faults are disposable.
const assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
async function scenarios({billingDb,identityDb,command,call,c,id,check,uri,tokenFor,removedCommand,removed,seed,root}){
 const safe=async(n,action,extra={},rev=1)=>command(id(n),c(action,extra,rev));
 // Every action is guarded, including activation/deactivation on used series.
 for(const n of [101,102,103,105])for(const action of ['RENAME','SET_ACTIVE','DELETE_UNUSED']){
  const r=await safe(n,action,action==='SET_ACTIVE'?{active:false}:{series:action==='RENAME'?'T888':'T'+n});assert.equal(r.status,409);
 }check(true,'all-actions-block-used-grants-suspended-outbox-legacy-audit');
 for(const [n,kind]of [[501,'cascade-FK'],[502,'JSON-history'],[503,'binding-FK'],[504,'scoped-history'],[505,'document-draft'],[506,'reservation']])await seed(n,'T'+n);
 await billingDb.query('CREATE TABLE "SyntheticFutureCascade" (id uuid PRIMARY KEY,"counterId" uuid REFERENCES "SeriesCounter"(id) ON DELETE CASCADE)');await billingDb.query('INSERT INTO "SyntheticFutureCascade" VALUES ($1,$2)',[id(9501),id(501)]);
 await billingDb.query('CREATE TABLE "SyntheticFiscalHistory" (id uuid PRIMARY KEY,payload jsonb NOT NULL)');
 await billingDb.query('INSERT INTO "SyntheticFiscalHistory" VALUES ($1,$2::jsonb),($3,$4::jsonb)',[id(9502),JSON.stringify({nested:{seriesCounterId:id(502).toUpperCase()}}),id(9504),JSON.stringify({companyId:1,series:'T504'})]);
 await billingDb.query('CREATE TABLE "SyntheticBinding" (id uuid PRIMARY KEY,"seriesCounterId" uuid REFERENCES "SeriesCounter"(id))');await billingDb.query('INSERT INTO "SyntheticBinding" VALUES ($1,$2)',[id(9503),id(503)]);
 const doc=n=>billingDb.query(`INSERT INTO "Document" (id,"companyId","seriesCounterId",type,status,series,number,"fullNumber","issueDate","emissionPointId","customerIdentityType","customerIdentityNumber","customerLegalName","taxableAmount","igvAmount","payableAmount","immutableSnapshot","updatedAt") VALUES ($1,1,$2,'DESPATCH_ADVICE','DRAFT',$3,1,$4,now(),$5,'6','20000000001','SYNTHETIC',0,0,0,'{}',now())`,[id(9600+n),id(n),'T'+n,'T'+n+'-1',id(3)]);
 await doc(505);await doc(506);
 await billingDb.query('INSERT INTO "OutboxEvent" (id,"eventType","aggregateId",payload) VALUES ($1,\'SYNTHETIC\',\'SYNTHETIC\',\'{}\')',[id(9806)]);
 await billingDb.query('INSERT INTO "ProductionGuidesReservation" ("documentId","operationId","actorId","requestSha256","snapshotSha256","eventId",event) VALUES ($1,$2,$3,$4,$4,$5,\'{}\')',[id(10106),id(9706),id(1),'a'.repeat(64),id(9806)]);
 for(const n of [501,502,503,504,505,506])for(const action of ['RENAME','SET_ACTIVE','DELETE_UNUSED'])assert.equal((await safe(n,action,action==='SET_ACTIVE'?{active:false}:{series:action==='RENAME'?'T887':'T'+n})).status,409);
 const list=await call(uri+'/administration?companyId=1');for(const n of [501,502,503,504,505,506])assert(list.data.items.find(r=>r.id===id(n)).usage.blockers.includes('REFERENCES_RECORDED'));
 assert.equal((await billingDb.query('SELECT count(*)::int n FROM "SyntheticFutureCascade"')).rows[0].n,1);check(true,'future-CASCADE-binding-document-reservation-UUID-and-scoped-history-block-all-actions');
 // Action rechecks a reference introduced after the preliminary read.
 await seed(510,'T510');const pre=await call(uri+'/administration?companyId=1');assert.equal(pre.data.items.find(r=>r.id===id(510)).usage.registeredUse,false);
 await billingDb.query('INSERT INTO "SyntheticFiscalHistory" VALUES ($1,$2::jsonb)',[id(9510),JSON.stringify({counterId:id(510)})]);assert.equal((await safe(510,'RENAME',{series:'T610'})).status,409);check(true,'preliminary-list-never-authorizes-action-after-new-history');
 const invalid=await command(id(510),{...c('RENAME',{series:'T610'}),nextNumber:1});assert.equal(invalid.status,400);assert.equal(invalid.cache,'private, no-store');check(true,'structured-invalid-command-no-store-and-no-owner-counter-fields');
 const upper=randomUUID();await billingDb.query('INSERT INTO "SeriesCounter" (id,"companyId","emissionPointId","documentType",series,environment,"updatedAt") VALUES ($1,1,$2,\'DESPATCH_ADVICE\',\'T599\',\'BETA\',now())',[upper,id(3)]);await billingDb.query('INSERT INTO "SyntheticFiscalHistory" VALUES ($1,$2::jsonb)',[id(9599),JSON.stringify({history:{seriesCounterId:upper.toUpperCase()}})]);assert.equal((await command(upper,c('DELETE_UNUSED',{series:'T599'}))).status,409);check(true,'uppercase-UUID-in-unlinked-JSON-history-blocks-mutation');
 // Second active human: token and live Identity, rather than a forged denied fixture.
 await identityDb.query('INSERT INTO "User" (id,username,"fullName","passwordHash","updatedAt") VALUES ($1,\'second-synthetic\',\'SECOND SYNTHETIC\',\'SYNTHETIC_NOT_A_PASSWORD\',now())',[id(9910)]);
 await identityDb.query('INSERT INTO "UserRoleAssignment" ("userId","roleId") SELECT $1,id FROM "Role" WHERE code=\'ADMIN\'',[id(9910)]);
 const other=tokenFor({sub:id(9910)});
 assert.equal((await command(removed.data.counterId,removedCommand,1,other)).status,409);
 assert.equal((await call(uri+'/administration/operations/'+removedCommand.operationId+'?companyId=1','GET',undefined,other)).status,403);check(true,'same-operation-other-real-human-conflicts-and-cannot-recover');
 // Hold journal insert and revoke Identity while mutation is uncommitted.
 await seed(507,'T507');const journalLock=await billingDb.connect();
 const revocation=c('RENAME',{series:'T607'});revocation.reason='REVOKE BEFORE COMMIT';
 await billingDb.query(`CREATE FUNCTION synthetic_hold_admin_journal() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.reason='REVOKE BEFORE COMMIT' THEN PERFORM pg_advisory_xact_lock(9777007); END IF; RETURN NEW; END $$; CREATE TRIGGER synthetic_hold_admin_journal BEFORE INSERT ON "GreSeriesAdministrationJournal" FOR EACH ROW EXECUTE FUNCTION synthetic_hold_admin_journal();`);
 try{
  await journalLock.query('SELECT pg_advisory_lock(9777007)');const pending=command(id(507),revocation);let held=false;
  for(let i=0;i<50;i++){held=(await billingDb.query("SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory' AND objid=9777007 AND NOT granted) AS held")).rows[0].held;if(held)break;await new Promise(r=>setTimeout(r,50));}assert(held,'JOURNAL_REACHED_BEFORE_REVOCATION');
  await identityDb.query('UPDATE "User" SET active=false,"authVersion"="authVersion"+1 WHERE id=$1',[id(1)]);await journalLock.query('SELECT pg_advisory_unlock(9777007)');assert.equal((await pending).status,401);
  assert.equal((await billingDb.query('SELECT series FROM "SeriesCounter" WHERE id=$1',[id(507)])).rows[0].series,'T507');assert.equal((await billingDb.query('SELECT count(*)::int n FROM "GreSeriesAdministrationJournal" WHERE "operationId"=$1',[revocation.operationId])).rows[0].n,0);check(true,'Identity-revoked-before-commit-rolls-back-counter-and-journal');
 }finally{await journalLock.query('SELECT pg_advisory_unlock_all()');journalLock.release();await billingDb.query('DROP TRIGGER synthetic_hold_admin_journal ON "GreSeriesAdministrationJournal"; DROP FUNCTION synthetic_hold_admin_journal()');await identityDb.query('UPDATE "User" SET active=true,"authVersion"=1 WHERE id=$1',[id(1)]);}
 // Contending fiscal FK writer wins its counter lock: administration rechecks afterwards.
 await seed(508,'T508');const writer=await billingDb.connect();try{
  await writer.query('BEGIN');await writer.query('SELECT id FROM "SeriesCounter" WHERE id=$1 FOR UPDATE',[id(508)]);
  await writer.query('INSERT INTO "ProductionGuidesGrant" ("seriesCounterId","actorId",version,payload,"configuredBy") VALUES ($1,$2,1,\'{"enabled":false}\',$2)',[id(508),id(1)]);
  const pending=safe(508,'DELETE_UNUSED',{series:'T508'});await new Promise(r=>setTimeout(r,200));await writer.query('COMMIT');assert.equal((await pending).status,409);check(true,'concurrent-grant-writer-lock-and-delete-recheck-preserves-reference');
 }finally{await writer.query('ROLLBACK');writer.release();}
 // The actual issuer holds the counter while admission waits. With its mandatory
 // prior grant, rename/delete must both reject; no fiscal authority is mocked on
 // administration, and the issuer's SUNAT admission is an explicitly local port.
 await seed(511,'T511');
 const {createRequire}=require('node:module'),{generateKeyPairSync}=require('node:crypto'),path=require('node:path'),local=createRequire(path.join(root,'services/billing-service/package.json'));
 const {ProductionGuidesOwner}=local('./dist/production-guides-owner'),core=local('@factuez/sunat-core/dist/production-guides'),keys=generateKeyPairSync('ed25519'),scope={kind:'GLOBAL'},actor={userId:id(1),scope};
 const rawDb={$queryRawUnsafe:async(sql,...args)=>(await billingDb.query(sql,args)).rows,$executeRawUnsafe:async(sql,...args)=>(await billingDb.query(sql,args)).rowCount,$transaction:async work=>{const db=await billingDb.connect();try{await db.query('BEGIN');const value=await work({$queryRawUnsafe:async(sql,...args)=>(await db.query(sql,args)).rows,$executeRawUnsafe:async(sql,...args)=>(await db.query(sql,args)).rowCount});await db.query('COMMIT');return value;}catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}}};
 let releaseAdmission,reachedAdmission;const reached=new Promise(r=>reachedAdmission=r),admission=new Promise(r=>releaseAdmission=r);
 const owner=new ProductionGuidesOwner(rawDb,{enabled:()=>true,signer:core.createProductionGuidesSigner('synthetic',keys.privateKey),actorCurrent:async()=>({scope,active:true,canIssue:true}),sunat:{grantEvidence:async()=>({credentialRevision:1,certificateFingerprint:'c'.repeat(64),rulesSha256:'d'.repeat(64),xsdSha256:core.PRODUCTION_GUIDES_XSD_SHA256}),admit:async()=>{reachedAdmission();await admission;}},now:()=>new Date().toISOString()});
 await owner.configure(id(511),{expectedVersion:0,actorId:id(1),enabled:true,profiles:['GRE09_PUBLIC01_V1'],expectedCredentialRevision:1,expiresAt:new Date(Date.now()+86400000).toISOString()},actor);
 const body={issueDate:new Date().toISOString(),transferDate:new Date(Date.now()+86400000).toISOString().slice(0,10),sender:{ruc:'20000000001',legalName:'SYNTHETIC ONLY'},recipient:{ruc:'20000000036',legalName:'SYNTHETIC RECIPIENT'},origin:{ubigeo:'150101',address:'SYNTHETIC ORIGIN'},destination:{ubigeo:'150102',address:'SYNTHETIC ARRIVAL'},carrier:{ruc:'20000000028',legalName:'SYNTHETIC CARRIER'},grossWeight:'10',weightUnit:'KGM',items:[{code:'BOX-SYNTHETIC',description:'SYNTHETIC BOX',quantity:'1',unitCode:'NIU'}],transportMode:'01',regulatedGoods:false,reasonCode:'01',mtcRegistration:'MTC00031'};
 const issuing=owner.issue({seriesCounterId:id(511),profile:'GRE09_PUBLIC01_V1',body},randomUUID(),actor);await Promise.race([reached,issuing.then(()=>{throw Error('ISSUER_DID_NOT_WAIT');})]);
 const renameRace=safe(511,'RENAME',{series:'T611'}),deleteRace=safe(511,'DELETE_UNUSED',{series:'T511'});releaseAdmission();await issuing;assert.equal((await renameRace).status,409);assert.equal((await deleteRace).status,409);
 assert.equal((await billingDb.query('SELECT series,"nextNumber"::text n FROM "SeriesCounter" WHERE id=$1',[id(511)])).rows[0].n,'2');check(true,'actual-issuer-admission-race-with-rename-delete-keeps-label-counter-grant-and-document');
 // Journal never becomes a fiscal reference on subsequent operations.
 await seed(509,'T509');assert.equal((await safe(509,'SET_ACTIVE',{active:false})).status,201);assert.equal((await safe(509,'SET_ACTIVE',{active:true},2)).status,201);assert.equal((await safe(509,'DELETE_UNUSED',{series:'T509'},3)).status,201);check(true,'administrative-journal-alone-does-not-block-next-action');
 // Multiple branches/points/environments, including inactive parents, pagination 50.
 await billingDb.query('INSERT INTO "Branch" (id,"companyId",code,name,active,"establishmentCode") VALUES ($1,1,\'SECOND\',\'SECOND SYNTHETIC\',false,\'0002\')',[id(9920)]);
 await billingDb.query('INSERT INTO "EmissionPoint" (id,"companyId","branchId",code,name,active,"updatedAt") VALUES ($1,1,$2,\'SECOND\',\'SECOND POINT\',false,now())',[id(9921),id(9920)]);
 await billingDb.query('INSERT INTO "SeriesCounter" (id,"companyId","emissionPointId","documentType",series,environment,active,"updatedAt") VALUES ($1,1,$2,\'DESPATCH_ADVICE\',\'V990\',\'BETA\',false,now())',[id(9922),id(9921)]);
 const all=await call(uri+'/administration?companyId=1&pointId='+id(9921));assert.equal(all.data.items.length,1);assert.equal(all.data.items[0].branchActive,false);assert.equal((await safe(9922,'SET_ACTIVE',{active:true})).status,409);
 for(let n=600;n<656;n++)await seed(n,'T'+n,'BETA');const page1=await call(uri+'/administration?companyId=1&environment=BETA');assert.equal(page1.data.items.length,50);assert(page1.data.nextCursor);const page2=await call(uri+'/administration?companyId=1&environment=BETA&cursor='+page1.data.nextCursor);assert(page2.data.items.length>0);assert(page1.data.items.every(a=>!page2.data.items.some(b=>a.id===b.id)));check(true,'all-branches-inactive-parents-point-filter-and-bounded-50-pagination');
 // Remove test-only unused extra rows to keep the interactive page short.
 await billingDb.query('DELETE FROM "SeriesCounter" WHERE id=ANY($1::uuid[])',[Array.from({length:56},(_,i)=>id(600+i))]);
}
module.exports={scenarios};
