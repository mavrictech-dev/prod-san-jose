import { describe,expect,it,vi } from 'vitest';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { snapshot09,seals,uuid,now } from './production-guides.fixture';
import { productionGuidesHash as hash,productionGuidesBytesHash as bytesHash,PRODUCTION_GUIDES_XSD_SHA256 } from '../packages/sunat-core/src/production-guides';
import { ProductionGuidesOwner } from '../services/billing-service/src/production-guides-owner';
import { ProductionGuidesBillingRuntime } from '../services/billing-service/src/production-guides-runtime';
import { ProductionGuidesStore } from '../services/sunat-service/src/production-guides-store';
import { ProductionGuidesService } from '../services/sunat-service/src/production-guides-service';
import { ProductionGuidesSunatRuntime } from '../services/sunat-service/src/production-guides-runtime';
import { signLocalGuideXml } from '../services/sunat-service/src/infrastructure/crypto/guide-artifact-crypto';
import { createGuideSidecarPki,guideSidecarCdrXml,guideSidecarPackCdr } from './helpers/guide-sidecar-ephemeral-pki.fixture';
import { renderProductionGuidesPdf } from '../services/sunat-service/src/production-guides-pdf';
import { GreManagementDrafts } from '../services/billing-service/src/gre-management-drafts';
import type { GreManagementRequest } from '../services/billing-service/src/gre-management-store';
import { purchaseSnapshot } from './production-guides-purchase.fixture';
const local=createRequire(import.meta.url),{withCorrectionDatabase}=local('./helpers/correction-reservation-db.cjs');
/** Every row below belongs to a new network-none/tmpfs PostgreSQL container owned by the existing helper. */
describe('native production GRE transaction and dispatch on NEW synthetic PostgreSQL',()=>{
 it('assembles reservation, Outbox, signatures, immutable originals, statuses, UNKNOWN and protected PDF end-to-end',async()=>{
  await withCorrectionDatabase(async({pool,client}:any)=>{
   for(const p of ['../services/billing-service/prisma/production-guides.sql','../services/sunat-service/prisma/production-guides.sql'])await pool.query(readFileSync(fileURLToPath(new URL(p,import.meta.url)),'utf8'));
   const seed=snapshot09(),b=seed.body as any,keys=seals(),actor={userId:seed.actorId,scope:{kind:'GLOBAL' as const}},pki=createGuideSidecarPki(seed.issuer.ruc);
   await pool.query(`INSERT INTO "CompanySettings" ("id","ruc","legalName","companyType","economicActivities","taxAddress","ubigeo","contactEmails","environment","updatedAt") VALUES (1,$1,$2,'SYNTHETIC',ARRAY[]::text[],'DIRECCION FICTICIA','150101',ARRAY[]::text[],'PRODUCTION',now())`,[seed.issuer.ruc,seed.issuer.legalName]);
   await pool.query(`INSERT INTO "Branch" ("id","companyId","code","name","establishmentCode") VALUES ($1,1,'SYNTHETIC','SEDE FICTICIA','0001')`,[seed.scope.branchId]);
   await pool.query(`INSERT INTO "EmissionPoint" ("id","companyId","branchId","code","name","updatedAt") VALUES ($1,1,$2,'SYNTHETIC','PUNTO FICTICIO',now())`,[seed.scope.pointId,seed.scope.branchId]);
   await pool.query(`INSERT INTO "SeriesCounter" ("id","companyId","emissionPointId","documentType","series","environment","updatedAt") VALUES ($1,1,$2,'DESPATCH_ADVICE','T991','PRODUCTION',now())`,[seed.scope.seriesCounterId,seed.scope.pointId]);
   let enabled=true,active=true,admissionFails=false,throwPost=false,failCdr=false;
   const evidence={credentialRevision:1,certificateFingerprint:pki.issuer.fingerprint,rulesSha256:'b'.repeat(64),xsdSha256:PRODUCTION_GUIDES_XSD_SHA256};
   const grantEvidence=vi.fn(async()=>evidence),ready=vi.fn(async()=>{if(admissionFails)throw Error('SYNTHETIC_ADMISSION_FAILURE');}),sign=vi.fn(async(s:any,g:any,xml:string)=>{const a=signLocalGuideXml({issuerRuc:s.issuer.ruc,documentType:s.documentType,fullNumber:`${s.series}-${s.number}`,unsignedXml:xml},pki.issuer.pkcs12,pki.password);return {xml:Buffer.from(a.xml),zip:a.zip,xmlSha256:a.xmlSha256,zipSha256:a.zipSha256,fingerprint:a.certificateFingerprintSha256,digest:a.digestValue};});
   const crypto={ready,sign};const submit=vi.fn(async()=>{if(throwPost)throw Error('SYNTHETIC_CONNECTION_LOST_AFTER_POST');return {ticket:uuid(1000+Number(lastSnapshot.number))};});
   let lastSnapshot:any,lastCdr:Buffer,pendingTicket=false,noCdr=false,cdrNote:string|undefined,cdrDescription:string|undefined;
   const transport={source:'LOCAL_SYNTHETIC' as const,submit,ticket:vi.fn(async()=>{if(noCdr)return {state:'FAILED_NO_CDR' as const,functionalError:{code:'1345',message:'El RUC no es valido'}};if(pendingTicket)return {state:'PENDING' as const};const s=lastSnapshot;const expected={issuerRuc:s.issuer.ruc,documentType:s.documentType,fullNumber:`${s.series}-${s.number}`,requestXmlSha256:'a'.repeat(64),requestZipSha256:'b'.repeat(64),issuedAt:b.issueDate,receivedAt:now};lastCdr=guideSidecarPackCdr(pki.signCdr(guideSidecarCdrXml(expected).replace('FICTITIOUS LOCAL RECEIPT',cdrDescription??'FICTITIOUS LOCAL RECEIPT').replace('<cac:SenderParty>',(cdrNote?'<cbc:Note>'+cdrNote+'</cbc:Note>':'')+'<cac:SenderParty>').replace('</cac:DocumentReference>','<cbc:DocumentDescription>https://e-factura.sunat.gob.pe/v1/contribuyente/gre/comprobantes/descargaqr?hashqr=SYNTHETIC</cbc:DocumentDescription></cac:DocumentReference>')),expected);return {state:'CDR' as const,cdrZip:lastCdr};})};
   const store=new ProductionGuidesStore(client,keys.statusSigner,'LOCAL_SYNTHETIC');let service:ProductionGuidesService;
   const owner=new ProductionGuidesOwner(client,{enabled:()=>enabled,signer:keys.ownerSigner,ownerVerifier:keys.verifier,statusVerifier:keys.verifier,actorCurrent:async()=>({scope:actor.scope,active,canIssue:true}),sunat:{grantEvidence,admit:(s,g)=>service.admit(s,g),status:e=>service.status(e),artifact:(e,k)=>service.artifact(e,k),pdf:e=>service.pdf(e)},now:()=>now});
   const serviceOptions:NonNullable<ConstructorParameters<typeof ProductionGuidesService>[1]>={enabled:()=>enabled,owner:{current:e=>owner.current(e),reference09:async()=>{throw Error('UNUSED_REFERENCE');}},referenceOwner:s=>owner.referenceOwner(s),ownerVerifier:keys.verifier,crypto,transport,cdr:{verify:async bytes=>!failCdr&&pki.cdrVerifier.verify(bytes)},pdf:renderProductionGuidesPdf,now:()=>now};service=new ProductionGuidesService(store,serviceOptions);
   const created=await owner.createSeries({pointId:seed.scope.pointId,series:'V992',expectedPointRevision:1},actor);expect(created).toMatchObject({documentType:'DESPATCH_ADVICE',guideType:'31',series:'V992',nextNumber:'1'});expect((await owner.series(seed.scope.pointId,actor)).series.map(v=>v.series)).toEqual(['T991','V992']);
   const bodyWithoutMtc={...b,transport:{...b.transport,vehicle:{plate:b.transport.vehicle.plate}}};
   const request={seriesCounterId:seed.scope.seriesCounterId,profile:seed.profile,body:bodyWithoutMtc};
   await expect(owner.issue(request,uuid(100),actor)).rejects.toThrow('Concesión');
   await expect(owner.configure(seed.scope.seriesCounterId,{expectedVersion:0,grant:evidence},actor)).rejects.toThrow();expect(grantEvidence).not.toHaveBeenCalled();
   const grantInput={expectedVersion:0,actorId:actor.userId,enabled:true,profiles:[seed.profile],expectedCredentialRevision:1,expiresAt:'2026-10-24T16:00:00.000Z'};
   const granted=await owner.configure(seed.scope.seriesCounterId,grantInput,actor);expect(granted.certificateFingerprint).toBe(pki.issuer.fingerprint);expect(grantEvidence).toHaveBeenCalledTimes(1);
   await expect(owner.configure(seed.scope.seriesCounterId,grantInput,actor)).rejects.toThrow('Concesión cambió');
   const legacyBody={...b,transport:{...b.transport,vehicle:{...b.transport.vehicle,registration:'REG000001'}}};
   await expect(owner.issue({...request,body:legacyBody},uuid(901),actor)).rejects.toThrow('10 a 15');
   expect(ready).not.toHaveBeenCalled();
   admissionFails=true;await expect(owner.issue(request,uuid(100),actor)).rejects.toThrow('SYNTHETIC_ADMISSION_FAILURE');
   expect((await pool.query('SELECT count(*)::int AS n FROM "ProductionGuidesReservation"')).rows[0].n).toBe(0);expect((await pool.query(`SELECT "nextNumber" FROM "SeriesCounter" WHERE "series"='T991'`)).rows[0].nextNumber).toBe('1');admissionFails=false;
   const many=await Promise.all(Array.from({length:10},()=>owner.issue(request,uuid(100),actor)));expect(new Set(many.map(v=>v.documentId)).size).toBe(1);expect(many.filter(v=>!v.deduplicated)).toHaveLength(1);expect((await pool.query(`SELECT "nextNumber" FROM "SeriesCounter" WHERE "series"='T991'`)).rows[0].nextNumber).toBe('2');
   await expect(owner.issue({...request,body:{...b,grossWeight:'2'}},uuid(100),actor)).rejects.toThrow('Idempotencia');
   const issued=await owner.event(many[0].documentId,actor);lastSnapshot=issued.snapshot;
   expect(lastSnapshot.body.transport.vehicle).toEqual({plate:b.transport.vehicle.plate});
   await expect(owner.event(issued.snapshot.documentId,{...actor,scope:{kind:'ASSIGNED',branchIds:[],emissionPointIds:[],series:[]}})).rejects.toThrow('alcance');
   await expect(service.ingest({...issued,snapshot:{...issued.snapshot,number:'9'}})).rejects.toThrow('Firma');
   const billingRuntime=new ProductionGuidesBillingRuntime(client,owner,service,()=>true);expect(await billingRuntime.flush()).toBe(1);expect(await billingRuntime.flush()).toBe(0);
   pendingTicket=true;const pending=await service.process(issued.snapshot.documentId);expect(pending.state).toBe('TICKET');expect((await store.get(issued.snapshot.documentId))?.ticket).toBe(pending.ticket);
   service=new ProductionGuidesService(new ProductionGuidesStore(client,keys.statusSigner,'LOCAL_SYNTHETIC'),serviceOptions);
   expect((await service.process(issued.snapshot.documentId)).state).toBe('TICKET');expect(submit).toHaveBeenCalledTimes(1);pendingTicket=false;
   const outputs=await Promise.all(Array.from({length:4},()=>service.process(issued.snapshot.documentId)));expect(submit).toHaveBeenCalledTimes(1);expect(sign).toHaveBeenCalledTimes(1);
   const result=await owner.status(issued.snapshot.documentId,actor);expect(result).toMatchObject({state:'ACCEPTED',source:'LOCAL_SYNTHETIC',officialCdrVerified:false,authorizedForTransfer:false,responseCode:'0',description:'FICTITIOUS LOCAL RECEIPT',notes:[]});expect(result.qrUrl).toBeUndefined();expect((await owner.artifact(issued.snapshot.documentId,'cdr-zip',actor)).bytes).toEqual(lastCdr!);
   const artifact=await owner.artifact(issued.snapshot.documentId,'signed-xml',actor);expect(bytesHash(artifact.bytes)).toBe(result.xmlSha256);
   expect(artifact.bytes.toString()).not.toContain('ApplicableTransportMeans');
   const signBefore=sign.mock.calls.length;const pdf=await owner.pdf(issued.snapshot.documentId,actor);expect(pdf.subarray(0,5).toString()).toBe('%PDF-');await service.status(issued);await owner.artifact(issued.snapshot.documentId,'cdr-zip',actor);expect(sign).toHaveBeenCalledTimes(signBefore);
   await expect(pool.query('UPDATE "ProductionGuidesArtifact" SET "bytes"=$1 WHERE "documentId"=$2',[Buffer.from('TAMPER'),issued.snapshot.documentId])).rejects.toThrow('append-only');
   await expect(pool.query('UPDATE "ProductionGuidesGrant" SET "payload"=$1',[JSON.stringify({enabled:false})])).rejects.toThrow('append-only');
   const sunatRuntime=new ProductionGuidesSunatRuntime(service,store,e=>owner.applyStatus(e),()=>true);await sunatRuntime.runOnce();
   expect((await pool.query('SELECT "state","revision" FROM "ProductionGuidesReservation" WHERE "documentId"=$1',[issued.snapshot.documentId])).rows[0]).toEqual({state:'ACCEPTED',revision:4});
   const statusEvent=(await pool.query('SELECT "event" FROM "ProductionGuidesOwnerStatus" ORDER BY "revision" DESC LIMIT 1')).rows[0].event;await owner.applyStatus(statusEvent);await expect(owner.applyStatus({...statusEvent,result:{...statusEvent.result,state:'REJECTED'}})).rejects.toThrow('Evento');
   const obsolete={eventId:uuid(1900),eventType:'sunat.production-guides.status.v1' as const,result:{...statusEvent.result,revision:1}};await expect(owner.applyStatus({...obsolete,seal:keys.statusSigner.sign(obsolete,'STATUS')})).rejects.toThrow();
   // A new operation owns a new number; one ambiguous POST is durable and never requeued.
   const second=await owner.issue(request,uuid(101),actor);lastSnapshot=(await owner.event(second.documentId,actor)).snapshot;throwPost=true;await billingRuntime.flush();
   expect((await service.process(second.documentId)).state).toBe('UNKNOWN');const posts=submit.mock.calls.length;await service.process(second.documentId);await service.tick();expect(submit).toHaveBeenCalledTimes(posts);expect((await store.pending()).some(x=>x.documentId===second.documentId)).toBe(false);
   // Test-owned official-provenance port: no network; ephemeral signer never represents actual SUNAT trust.
   throwPost=false;cdrNote='Observacion funcional acotada '.repeat(35).trim();cdrDescription='Descripcion de respuesta funcional '.repeat(35).trim();
   const officialStore=new ProductionGuidesStore(client,keys.statusSigner,'SUNAT_OFFICIAL'),pdfRender=vi.fn(renderProductionGuidesPdf);
   service=new ProductionGuidesService(officialStore,{...serviceOptions,transport:{...transport,source:'SUNAT_OFFICIAL'},pdf:pdfRender});
   const third=await owner.issue(request,uuid(103),actor),officialEvent=await owner.event(third.documentId,actor);lastSnapshot=officialEvent.snapshot;
   await service.ingest(officialEvent);const accepted=await service.process(third.documentId);
   expect(accepted).toMatchObject({state:'ACCEPTED_WITH_OBSERVATIONS',source:'SUNAT_OFFICIAL',officialCdrVerified:true,responseCode:'0',qrUrl:'https://e-factura.sunat.gob.pe/v1/contribuyente/gre/comprobantes/descargaqr?hashqr=SYNTHETIC',authorizedForTransfer:false});
   expect(accepted.description).toBe(cdrDescription.slice(0,500).trimEnd());expect(accepted.notes).toEqual([cdrNote.slice(0,500).trimEnd()]);
   expect((await service.artifact(officialEvent,'cdr-zip')).bytes).toEqual(lastCdr!);
   await officialStore.relay(e=>owner.applyStatus(e));
   const projected=(await pool.query('SELECT "event" FROM "ProductionGuidesOwnerStatus" WHERE "documentId"=$1 ORDER BY "revision" DESC LIMIT 1',[third.documentId])).rows[0].event;
   expect(projected.result).toEqual(accepted);await owner.pdf(third.documentId,actor);expect(pdfRender.mock.calls[0][1]).toEqual(accepted);
   // Reopening must authenticate the stored receipt again; metadata alone is insufficient.
   failCdr=true;await expect(owner.pdf(third.documentId,actor)).rejects.toThrow('GUIDE_CDR_SIGNATURE_UNTRUSTED');failCdr=false;
   const originalGet=officialStore.get.bind(officialStore),changed=vi.spyOn(officialStore,'get').mockImplementation(async(...args)=>{const job=await originalGet(...args);return job?.documentId===third.documentId?{...job,result:{...job.result,qrUrl:accepted.qrUrl+'CHANGED'}}:job;});
   await expect(owner.pdf(third.documentId,actor)).rejects.toThrow('GRE_PDF_CDR_CHANGED');changed.mockRestore();
   const poisoned={...projected,result:{...projected.result,qrUrl:accepted.qrUrl+'CHANGED'}};await expect(owner.applyStatus(poisoned)).rejects.toThrow('Evento');
   noCdr=true;const fourth=await owner.issue(request,uuid(104),actor),failedEvent=await owner.event(fourth.documentId,actor);lastSnapshot=failedEvent.snapshot;
   await service.ingest(failedEvent);const failed=await service.process(fourth.documentId);
   expect(failed).toMatchObject({state:'FAILED_NO_CDR',functionalError:{code:'1345',message:'El RUC no es valido'},officialCdrVerified:false,authorizedForTransfer:false});expect(failed.qrUrl).toBeUndefined();
   await officialStore.relay(e=>owner.applyStatus(e));expect((await owner.status(fourth.documentId,actor)).functionalError).toEqual(failed.functionalError);
   await owner.pdf(fourth.documentId,actor);expect(pdfRender.mock.calls.at(-1)![1].functionalError).toEqual(failed.functionalError);
   await expect(service.artifact(failedEvent,'cdr-zip')).rejects.toThrow('GRE_ORIGINAL_UNAVAILABLE_OR_CHANGED');noCdr=false;
   await pool.query(readFileSync(fileURLToPath(new URL('../services/billing-service/prisma/updates/20261128_gre_management_v1.sql',import.meta.url)),'utf8'));
   await pool.query(`INSERT INTO "ProductUnit" (code,description) VALUES ('NIU','UNIDAD SINTETICA') ON CONFLICT DO NOTHING`);
   await pool.query(`INSERT INTO "ProductCategory" (id,name,"normalizedKey") VALUES ($1,'SINTETICO','sintetico')`,[uuid(902)]);
   await pool.query(`INSERT INTO "FuelProduct" (id,sku,description,category,"categoryId","unitCode","taxAffectationCode","greGoodsFamily","updatedAt") VALUES ($1,$2,$3,'SINTETICO',$4,'NIU','10','NON_REGULATED',now())`,[uuid(903),b.items[0].code,b.items[0].description,uuid(902)]);
   const drafts=new GreManagementDrafts(client,owner),identity={sub:actor.userId,roles:['ADMIN'],permissions:['document.issue'],scope:actor.scope,authVersion:1};
   const session={user:identity,headers:{authorization:'Bearer synthetic'}} as unknown as GreManagementRequest;
   const refreshIdentity=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>Response.json(identity));
   try {
    const purchase=purchaseSnapshot(),productionBody=purchase.body as any;
    const values={...request,profile:purchase.profile,body:productionBody,title:'Compra sintética',pointId:seed.scope.pointId};
    const noMtc={...productionBody,transport:{...productionBody.transport,vehicle:{plate:'ABC123'}}};
    const missing=await drafts.create(1,{...values,body:noMtc,operationId:uuid(904)},session);
    const review=await drafts.review(1,missing.result.draftId,session);
    expect(review).toMatchObject({fieldErrors:{},reviewSha256:expect.stringMatching(/^[a-f0-9]{64}$/)});
    expect(review.body.transport?.vehicle).toEqual({plate:'ABC123'});
    const bad=await drafts.create(1,{...values,body:{...noMtc,transport:{...noMtc.transport,vehicle:{plate:'ABC123',registration:'REG000001'}}},operationId:uuid(905)},session);
    const badId=bad.result.draftId;
    const invalidReview=await drafts.review(1,badId,session);
    expect(invalidReview.reviewSha256).toBeNull();
    expect(invalidReview.fieldErrors['body.transport.vehicle.registration']).toContain('10 a 15');
    const confirm={operationId:uuid(906),expectedRevision:1,reviewSha256:'a'.repeat(64),confirmed:true,datesAndScopReviewed:true};
    await expect(drafts.confirm(1,badId,confirm,session)).rejects.toThrow('Revise el borrador');
    expect((await pool.query(`SELECT COUNT(*)::int AS n FROM "ProductionGuidesDraftAttempt"`)).rows[0].n).toBe(0);
    expect((await pool.query(`SELECT "nextNumber" FROM "SeriesCounter" WHERE "series"='T991'`)).rows[0].nextNumber).toBe('5');

    // Freeze this fixture using the previous admission rule, then execute it under the current code.
    const old=await drafts.create(1,{...request,body:legacyBody,title:'Confirmación anterior',pointId:seed.scope.pointId,operationId:uuid(907)},session);
    const oldId=old.result.draftId,makeReview=drafts['makeReview'].bind(drafts);
    const previousAdmission=vi.spyOn(drafts as any,'makeReview').mockImplementation((draft,context,series,pin)=>makeReview(draft,context,series,pin,true));
    const previouslyFrozen=await (async()=>{
     try {
      const reviewed=await drafts.review(1,oldId,session);
      return await drafts['freeze'](1,oldId,{...confirm,operationId:uuid(908),reviewSha256:reviewed.reviewSha256},session);
     } finally { previousAdmission.mockRestore(); }
    })();
    const historical=await drafts['execute'](1,previouslyFrozen.attempt,session);
    expect(historical.state).toBe('RESERVED');
    const retained=await owner.event(historical.documentId!,actor);
    expect(retained.snapshotSha256).toBe(hash(retained.snapshot));
    expect((retained.snapshot.body as any).transport.vehicle.registration).toBe('REG000001');
   } finally { refreshIdentity.mockRestore(); }
   active=false;await expect(owner.current(issued)).rejects.toThrow('revocado');active=true;
   enabled=false;await expect(owner.issue(request,uuid(102),actor)).rejects.toThrow('deshabilitadas');await expect(service.process(second.documentId)).rejects.toThrow('deshabilitadas');enabled=true;
   await owner.configure(seed.scope.seriesCounterId,{...grantInput,expectedVersion:1,enabled:false},actor);await expect(owner.current(issued)).rejects.toThrow('Concesión');
  });
 },120000);
});
