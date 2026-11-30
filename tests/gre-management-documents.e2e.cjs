'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createPrivateKey,randomUUID}=require('node:crypto');
const {createRequire}=require('node:module');
const {main}=require('./gre-fuel-attestation-bootstrap.e2e.cjs');

assert.deepEqual(process.argv.slice(2),['--isolated-synthetic-only']);
const root=path.resolve(__dirname,'..'),baseOutput=path.join(root,'output/gre-management-v1-20261128');
const output=fs.mkdtempSync(path.join(baseOutput,'documents-api-'));
const local=createRequire(path.join(root,'services/sunat-service/package.json')),forge=local('node-forge');
const {zipSync}=local('fflate');
const {signLocalGuideXml}=local('./dist/infrastructure/crypto/guide-artifact-crypto'),{XmlSignerService}=local('./dist/infrastructure/crypto/xml-signer.service');
const {buildProductionGuidesXml,createProductionGuidesSigner,productionGuidesHash:hash,productionGuidesBytesHash:bytesHash}=local('@factuez/sunat-core/dist/production-guides');
function signer(dir,side) {
  const bytes=fs.readFileSync(path.join(dir,'gre',side,'signing-private.pem'));
  try {return createProductionGuidesSigner('native-gre-'+side+'-v1',createPrivateKey(bytes));} finally {bytes.fill(0);}
}
function testCdr(pki,ruc,reference,day,code) {
  const filename='R-'+ruc+'-09-'+reference+'.xml';
  const ext='urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2';
  const cac='urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2';
  const cbc='urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2';
  const xml=`<ApplicationResponse xmlns="urn:oasis:names:specification:ubl:schema:xsd:ApplicationResponse-2" xmlns:ext="${ext}" xmlns:cac="${cac}" xmlns:cbc="${cbc}">
    <ext:UBLExtensions><ext:UBLExtension><ext:ExtensionContent/></ext:UBLExtension></ext:UBLExtensions>
    <cbc:ID>SYNTHETIC-TEST-RECEIPT</cbc:ID><cbc:IssueDate>${day}</cbc:IssueDate><cbc:ResponseDate>${day}</cbc:ResponseDate>
    <cac:SenderParty><cac:PartyIdentification><cbc:ID>20131312955</cbc:ID></cac:PartyIdentification></cac:SenderParty>
    <cac:ReceiverParty><cac:PartyIdentification><cbc:ID>${ruc}</cbc:ID></cac:PartyIdentification></cac:ReceiverParty>
    <cac:DocumentResponse><cac:Response><cbc:ReferenceID>${reference}</cbc:ReferenceID><cbc:ResponseCode>${code}</cbc:ResponseCode>
    <cbc:Description>FICTITIOUS LOCAL RECEIPT</cbc:Description></cac:Response><cac:DocumentReference><cbc:ID>${reference}</cbc:ID>
    <cbc:DocumentTypeCode>09</cbc:DocumentTypeCode></cac:DocumentReference></cac:DocumentResponse></ApplicationResponse>`;
  const password='SYNTHETIC_FIXTURE_ONLY',key=fs.readFileSync(path.join(pki,'cdr.key'));
  try {
    const bag=forge.pkcs12.toPkcs12Asn1(forge.pki.privateKeyFromPem(key.toString('utf8')),
      [forge.pki.certificateFromPem(fs.readFileSync(path.join(pki,'cdr.pem'),'utf8')),forge.pki.certificateFromPem(fs.readFileSync(path.join(pki,'root.pem'),'utf8'))],
      password,{algorithm:'aes256'});
    const bytes=Buffer.from(forge.asn1.toDer(bag).getBytes(),'binary');
    try {
      const signed=Buffer.from(new XmlSignerService().sign(xml,bytes,password,'ApplicationResponse').xml);
      return {signed,filename,zip:Buffer.from(zipSync({[filename]:signed},{level:0,mtime:new Date(2000,0,1)}))};
    } finally {bytes.fill(0);}
  } finally {key.fill(0);}
}

main({enabled:true,output,work:async({http,billingDb,sunatDb,publicPorts,token,result,id,ruc,dockerFixture,seedCredentials})=>{
  result.stage='document-fixtures';
  const temp=fs.readdirSync(output).filter(d=>d.startsWith('.ephemeral-'));
  assert.equal(temp.length,1);
  const fixture=path.join(output,temp[0]),pki=path.join(fixture,'synthetic-pki'),owner=signer(fixture,'billing'),sunat=signer(fixture,'sunat');
  await billingDb.query(fs.readFileSync(path.join(root,'services/billing-service/prisma/updates/20261128_gre_management_v1.sql'),'utf8'));
  const issuer={ruc,legalName:(await billingDb.query('SELECT "legalName" FROM "CompanySettings" WHERE id=1')).rows[0].legalName};
  const issueDate=new Date(Date.now()-60_000).toISOString(),day=new Date(Date.parse(issueDate)-18_000_000).toISOString().slice(0,10);
  const body={issueDate,transferDate:day,reasonCode:'04',sender:issuer,recipient:issuer,origin:{ubigeo:'150101',address:'ORIGEN SINTETICO',establishmentCode:'0001'},
    destination:{ubigeo:'150102',address:'DESTINO SINTETICO',establishmentCode:'0002'},grossWeight:'12',weightUnit:'KGM',
    transport:{mode:'02',vehicle:{plate:'ABC123',registration:'REG0000001'},driver:{identityType:'1',identityNumber:'00000001',firstName:'SYNTHETIC',lastName:'DRIVER',license:'A000000001'}},
    items:[{code:'SYNTHETIC-BOX',description:'CAJA SINTETICA',quantity:'1',unitCode:'GLL'}],references:[],regulatedGoods:false};
  const seriesCounterId=id(781),series='T781',profile='GRE09_PRIVATE04_V1';
  await billingDb.query('INSERT INTO "SeriesCounter" (id,"companyId","emissionPointId","documentType",series,environment,"nextNumber","updatedAt") VALUES ($1,1,$2,\'DESPATCH_ADVICE\',$3,\'PRODUCTION\',5,now())',[seriesCounterId,id(3),series]);
  async function seed(n,state,bad=false) {
    const fullNumber=series+'-'+n,documentId=id(790+n),op=randomUUID(),eventId=randomUUID(),ticket=randomUUID();
    const scope={companyId:1,issuerRuc:ruc,branchId:id(2),pointId:id(3),seriesCounterId,establishmentCode:'0001'};
    const snapshot={schemaVersion:'factuez.production-guides.v1',documentId,operationId:op,actorId:id(1),documentType:'09',profile,scope,issuer,
      series,number:String(n),grantVersion:1,createdAt:issueDate,environment:'PRODUCTION',body};
    const snapshotSha256=hash(snapshot),bodyEvent={eventId,eventType:'billing.production-guides.issued.v1',snapshot,snapshotSha256};
    const event={...bodyEvent,seal:owner.sign(bodyEvent,'ISSUED')};
    const unsignedXml=buildProductionGuidesXml(snapshot).xml,bytes=fs.readFileSync(path.join(pki,'issuer.p12'));
    let original;
    try {original=signLocalGuideXml({issuerRuc:ruc,documentType:'09',fullNumber,unsignedXml},bytes,'SYNTHETIC_FIXTURE_ONLY');} finally {bytes.fill(0);}
    const code=state==='REJECTED'?'2101':'0';
    const cdr=testCdr(pki,ruc,bad?series+'-45':fullNumber,day,code);
    const fiscal={documentId,snapshotSha256,state,revision:4,source:'SUNAT_OFFICIAL',officialCdrVerified:true,authorizedForTransfer:false,ticket,responseCode:code,
      xmlSha256:original.xmlSha256,zipSha256:original.zipSha256,cdrZipSha256:bytesHash(cdr.zip)};
    const status= {eventId:randomUUID(),eventType:'sunat.production-guides.status.v1',result:fiscal},statusEvent={...status,seal:sunat.sign(status,'STATUS')};
    const manifest={unsignedXml,fingerprint:original.certificateFingerprintSha256,digest:original.digestValue};
    const evidence={source:'SUNAT_OFFICIAL',ticket,receivedAt:new Date().toISOString()};
    await billingDb.query('INSERT INTO "Document" (id,"companyId","seriesCounterId",type,status,series,number,"fullNumber","issueDate","emissionPointId","customerIdentityType","customerIdentityNumber","customerLegalName","taxableAmount","igvAmount","payableAmount","immutableSnapshot","originSystem","originId","updatedAt") VALUES ($1,1,$2,\'DESPATCH_ADVICE\',\'ISSUED\',$3,$4,$5,$6,$7,\'6\',$8,$9,0,0,0,$10::jsonb,\'PRODUCTION_GUIDES\',$11,now())',
      [documentId,seriesCounterId,series,n,fullNumber,issueDate,id(3),ruc,issuer.legalName,JSON.stringify(snapshot),op]);
    await billingDb.query('INSERT INTO "OutboxEvent" (id,"eventType","aggregateId",payload,"publishedAt") VALUES ($1,$2,$3,$4::jsonb,now())',
      [eventId,event.eventType,documentId,JSON.stringify(event)]);
    await billingDb.query('INSERT INTO "ProductionGuidesReservation" ("documentId","operationId","actorId","requestSha256","snapshotSha256","eventId","event",state,revision) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,4)',
      [documentId,op,id(1),hash({synthetic:true}),snapshotSha256,eventId,JSON.stringify(event),state]);
    await billingDb.query('INSERT INTO "ProductionGuidesOwnerStatus" ("eventId","documentId",revision,event) VALUES ($1,$2,4,$3::jsonb)',[status.eventId,documentId,JSON.stringify(statusEvent)]);
    await sunatDb.query('INSERT INTO "ProductionGuidesJob" ("documentId","eventId","snapshotSha256","event","result",state,revision,ticket,manifest,evidence) VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6,4,$7,$8::jsonb,$9::jsonb)',
      [documentId,eventId,snapshotSha256,JSON.stringify(event),JSON.stringify(fiscal),state,ticket,JSON.stringify(manifest),JSON.stringify(evidence)]);
    for(const [kind,type,name,buffer] of [
      ['signed-xml','application/xml',original.fileName,Buffer.from(original.xml)],['submission-zip','application/zip',original.fileName.replace(/\.xml$/,'.zip'),original.zip],
      ['cdr-xml','application/xml',cdr.filename,cdr.signed],['cdr-zip','application/zip',cdr.filename.replace(/\.xml$/,'.zip'),cdr.zip],
    ]) await sunatDb.query('INSERT INTO "ProductionGuidesArtifact" ("documentId",kind,name,"mediaType",sha256,bytes) VALUES ($1,$2,$3,$4,$5,$6)',[documentId,kind,name,type,bytesHash(buffer),buffer]);
    return {documentId,fiscal,snapshotSha256,fullNumber};
  }
  const accepted=await seed(1,'ACCEPTED'),rejected=await seed(2,'REJECTED'),mismatch=await seed(3,'REJECTED',true),events=await seed(4,'ACCEPTED_WITH_OBSERVATIONS');
  const prefix='/api/v1/production-guides/management',route=doc=>'/documents/'+doc.documentId;
  async function call(uri,method='GET',data,expected=method==='GET'?200:201,companyId=1) {
    const response=await http('billing',prefix+uri+'?companyId='+companyId,method,data);
    const value=await response.json();
    if(response.status!==expected)throw Error('DOC_API_EXPECTED_'+expected+'_GOT_'+response.status+'_'+(value.code??'UNKNOWN'));
    return value;
  }
  const action=(operationId=randomUUID())=>({operationId,pointId:id(3),reason:'Corregir motivo con respaldo autenticado',confirmed:true});
  result.stage='document-rejection-correction';
  const official=await call(route(rejected));
  assert.equal(official.rejectionEvidence?.responseCode,'2101');
  assert.equal((await call(route(mismatch))).rejectionEvidence,null);
  for(const wrong of [accepted,events,mismatch])await call(route(wrong)+'/correction-draft','POST',{...action(),expectedStatusRevision:4},409);
  const command={...action(),expectedStatusRevision:4};
  const correction=await call(route(rejected)+'/correction-draft','POST',command);
  assert.deepEqual(await call(route(rejected)+'/correction-draft','POST',command),correction);
  assert.equal(correction.result.reason,command.reason);
  const base='/drafts/'+correction.result.draftId;
  let draft=await call(base);
  assert.equal(draft.originReason,command.reason);
  assert.equal(draft.draft.sourceSnapshotSha256,rejected.snapshotSha256);
  assert.equal(draft.draft.seriesCounterId,null);
  assert.equal(draft.draft.body.issueDate,undefined);
  assert.equal(draft.draft.body.transferDate,undefined);
  assert.equal(draft.draft.body.reference09,undefined);
  assert.equal(draft.draft.body.hydrocarbon,undefined);
  await call(base+'/duplicate','POST',{operationId:randomUUID(),expectedRevision:1,title:'No desvincular'},409);
  await call(base+'/archive','POST',{operationId:randomUUID(),expectedRevision:1,confirmed:true});
  await call(base+'/restore','POST',{operationId:randomUUID(),expectedRevision:2,confirmed:true});
  draft=await call(base);
  assert.equal(draft.originReason,command.reason);
  assert.deepEqual((await call(route(rejected))).fiscal,rejected.fiscal);
  result.checks.push('actual-pinned-CDR-signature-and-binding-allow-only-authenticated-rejection-and-retain-original-and-derivative-reason');

  result.stage='document-evidence-and-replacement';
  const factAt=new Date(Date.now()-30_000).toISOString();
  const payload=(kind,revision,extra={})=>({
    operationId:randomUUID(),expectedRevision:revision,kind,reason:'Declaración sintética de operador',confirmed:true,factAt,externalRecordedAt:null,
    transferSituation:'NOT_STARTED',reference:'SOL-SINTETICO-001',rectifiesId:null,sourceEntryId:null,eventCause:null,evidenceIds:[],
    declaration:{startedAt:null,restartedAt:null,destinationChanged:false,causeNonAttributable:false,newPortAppointment:false,externalLinksReviewed:true,procedureCompletedInSol:true},related:null,...extra,
  });
  const doc=route(accepted);
  const baixa=await call(doc+'/entries','POST',payload('BAJA_REPORTED',0));
  assert.deepEqual((await call(doc)).fiscal,accepted.fiscal);
  await call(doc+'/replacement-draft','POST',{...action(),expectedRevision:1,reviewEntryId:baixa.result.entryId},409);
  const upload=async(bytes,media='application/xml',filename='reporte.xml',revision=1,operationId=randomUUID(),target=doc)=>{
    const query=new URLSearchParams({companyId:'1',operationId,fileName:filename,expectedRevision:String(revision)});
    return fetch('http://127.0.0.1:'+publicPorts.billing+prefix+target+'/evidence?'+query,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':media},body:bytes});
  };
  assert.equal((await upload(Buffer.alloc(2*1024*1024+1))).status,413);
  assert.equal((await upload(Buffer.from('<!DOCTYPE x><x/>'))).status,415);
  const xml=Buffer.from('<?xml version="1.0" encoding="UTF-8"?><Acuse><referencia>SOL-SINTETICO-001</referencia></Acuse>');
  const uploadOp=randomUUID(),uploaded=await upload(xml,'application/xml','reporte.xml',1,uploadOp);
  assert.equal(uploaded.status,201);
  const attachment=await uploaded.json();
  assert.deepEqual(await (await upload(xml,'application/xml','reporte.xml',1,uploadOp)).json(),attachment);
  const file=await http('billing',prefix+doc+'/evidence/'+attachment.result.evidenceId+'?companyId=1');
  assert.equal(file.status,200);
  assert.equal(file.headers.get('content-security-policy'),'sandbox');
  assert.equal(file.headers.get('x-content-type-options'),'nosniff');
  assert.equal(file.headers.get('x-content-sha256'),bytesHash(xml));
  assert.deepEqual(Buffer.from(await file.arrayBuffer()),xml);
  assert.equal((await http('billing',prefix+doc+'/evidence/'+attachment.result.evidenceId+'?companyId=2')).status,404);
  const review=await call(doc+'/entries','POST',payload('REPLACEMENT_REVIEW',2,{
    sourceEntryId:baixa.result.entryId,evidenceIds:[attachment.result.evidenceId],
  }));
  const replacement=await call(doc+'/replacement-draft','POST',{...action(),expectedRevision:3,reviewEntryId:review.result.entryId});
  assert.equal((await call('/drafts/'+replacement.result.draftId)).draft.sourceEntryId,review.result.entryId);
  const report=await call(doc+'/history');
  assert.equal(report.revision,3);
  assert.equal(report.items.find(e=>e.id===review.result.entryId).evidence[0].sha256,bytesHash(xml));
  assert(report.items.every(e=>e.reportedStatus==='OPERATOR_REPORTED'));
  assert.deepEqual((await call(doc)).fiscal,accepted.fiscal);
  await call(doc+'/entries','POST',payload('RECTIFICATION',3,{rectifiesId:baixa.result.entryId}));
  await call(doc+'/replacement-draft','POST',{...action(),expectedRevision:4,reviewEntryId:review.result.entryId},409);
  result.checks.push('private-raw-XML-size-format-idempotency-scope-hash-and-assisted-replacement-with-evidence');

  result.stage='document-event-policy';
  const eventPayload=payload('EVENT_REPORTED',0,{transferSituation:'STARTED_BEFORE_ARRIVAL',eventCause:'VEHICLE_TRANSFER',
    declaration:{...payload('EVENT_REPORTED',0).declaration,startedAt:new Date(Date.now()-4*60_000).toISOString()},
    related:{issuerRuc:ruc,documentType:'EVENT',series:'E001',number:'1'},
  });
  const requiredCause=await call(route(events)+'/entries','POST',eventPayload,409);
  assert.equal(requiredCause.code,'GRE_MANAGEMENT_DOCUMENT_CONFLICT');
  const event=await call(route(events)+'/entries','POST',{
    ...eventPayload,operationId:randomUUID(),declaration:{...eventPayload.declaration,causeNonAttributable:true},
  });
  await call(route(events)+'/entries','POST',payload('BAJA_REPORTED',1),409);
  await call(route(events)+'/entries','POST',payload('RECTIFICATION',1,{rectifiesId:event.result.entryId}));
  await call(route(events)+'/entries','POST',payload('BAJA_REPORTED',2),409);
  const eventReport=await call(route(events)+'/history');
  assert.equal(eventReport.eventBlocksBaja,true);
  assert.equal(eventReport.relations[0].verification,'NO_VERIFICADA');
  assert.deepEqual((await call(route(events))).fiscal,events.fiscal);
  assert.deepEqual((await billingDb.query('SELECT "nextNumber"::int AS n FROM "SeriesCounter" WHERE id=$1',[seriesCounterId])).rows,[{n:5}]);
  assert.equal((await billingDb.query('SELECT count(*)::int n FROM "ProductionGuidesReservation"')).rows[0].n,4);
  assert.equal((await sunatDb.query('SELECT count(*)::int n FROM "ProductionGuidesJob"')).rows[0].n,4);
  result.checks.push('event-remains-blocking-after-rectification-external-relations-unverified-no-new-fiscal-records');
  result.checks.push('transshipment-requires-non-attributable-cause-before-reporting');
  result.stage='management-evidence-backup';
  result.backup=require('./helpers/gre-management-backup.cjs').restoreManagementBackup(dockerFixture,{
    id:attachment.result.evidenceId,sha256:bytesHash(xml),size:xml.length,
  });
  result.checks.push('real-PG-backup-restore-retains-private-bytea-hash-link-and-immutable-trigger');
  if(process.env.FACTUEZ_PLAYWRIGHT_PACKAGE_JSON){
    result.stage='management-chrome-kong';
    const secondPoint=id(879),otherBranch=id(883),otherPoint=id(884);
    await billingDb.query('INSERT INTO "EmissionPoint" (id,"companyId","branchId",code,name,"updatedAt") VALUES ($1,1,$2,\'S2\',\'SEGUNDO PUNTO\',now())',[secondPoint,id(2)]);
    await billingDb.query('INSERT INTO "CompanySettings" (id,ruc,"legalName","companyType","economicActivities","taxAddress",ubigeo,"contactEmails",environment,"updatedAt") SELECT 2,\'20000000028\',\'OTRO EMISOR SINTETICO\',"companyType","economicActivities","taxAddress",ubigeo,"contactEmails",environment,now() FROM "CompanySettings" WHERE id=1');
    await billingDb.query('INSERT INTO "Branch" (id,"companyId",code,name,"establishmentCode") VALUES ($1,2,\'O1\',\'SEDE OTRO EMISOR\',\'0001\')',[otherBranch]);
    await billingDb.query('INSERT INTO "EmissionPoint" (id,"companyId","branchId",code,name,"updatedAt") VALUES ($1,2,$2,\'O1\',\'PUNTO OTRO EMISOR\',now())',[otherPoint,otherBranch]);
    await require('./helpers/gre-management-ui.cjs').runUi({root,output,id,ruc,publicPorts,token,result,
      fixture:{accepted,issuer,seriesCounterId,profile,body,secondPoint,otherBranch,otherPoint}});
  }
  await require('./helpers/gre-management-derivatives.cjs').exerciseDerivativeConfirmations({
    http,call,route,action,payload,upload,xml,seed,seedCredentials,pki,body,profile,bytesHash,hash,
    seriesCounterId,billingDb,sunatDb,result,id,prefix,base,command,correction,rejected,
  });
}}).catch(()=>{console.error('SYNTHETIC_MANAGEMENT_DOCUMENTS_TEST_FAILED');process.exitCode=1;});
