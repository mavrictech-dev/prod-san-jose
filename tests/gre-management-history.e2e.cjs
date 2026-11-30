'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createPrivateKey}=require('node:crypto');
const {createRequire}=require('node:module');
const {main}=require('./gre-fuel-attestation-bootstrap.e2e.cjs');

assert.deepEqual(process.argv.slice(2),['--isolated-synthetic-only']);
const root=path.resolve(__dirname,'..');
const out=path.join(root,'output/gre-management-v1-20261128');
const output=fs.mkdtempSync(path.join(out,'history-api-'));
const uri='/api/v1/production-guides/management/documents';
const local=createRequire(path.join(root,'services/sunat-service/package.json'));
const forge=local('node-forge');
const {signLocalGuideXml}=local('./dist/infrastructure/crypto/guide-artifact-crypto');
const {buildProductionGuidesXml,createProductionGuidesSigner,productionGuidesHash:hash,productionGuidesBytesHash:bytesHash}=local('@factuez/sunat-core/dist/production-guides');

function signer(dir,side) {
  const bytes=fs.readFileSync(path.join(dir,'gre',side,'signing-private.pem'));
  try {return createProductionGuidesSigner('native-gre-'+side+'-v1',createPrivateKey(bytes));} finally {bytes.fill(0);}
}
function syntheticP12(ruc) {
  const pair=forge.pki.rsa.generateKeyPair({bits:2048,e:0x10001}),cert=forge.pki.createCertificate();
  cert.publicKey=pair.publicKey;
  cert.serialNumber='7102';
  cert.validity.notBefore=new Date(Date.now()-2*86400000);
  cert.validity.notAfter=new Date(Date.now()-86400000);
  cert.setSubject([{name:'commonName',value:'GRE HISTORICAL SYNTHETIC'},{type:'2.5.4.97',value:'NTRPE-'+ruc}]);
  cert.setIssuer(cert.subject.attributes);
  cert.setExtensions([{name:'keyUsage',digitalSignature:true}]);
  cert.sign(pair.privateKey,forge.md.sha256.create());
  const password='SYNTHETIC-FIXTURE-ONLY';
  return {password,bytes:Buffer.from(forge.asn1.toDer(forge.pkcs12.toPkcs12Asn1(pair.privateKey,[cert],password,{algorithm:'aes256'})).getBytes(),'binary')};
}

main({enabled:false,output,work:async({http,billingDb,sunatDb,identityDb,privatePost,tokenFor,result,id,ruc})=>{
  result.stage='history-seeded-reservation';
  const temporary=fs.readdirSync(output,{withFileTypes:true}).filter(d=>d.isDirectory()&&d.name.startsWith('.ephemeral-'));
  assert.equal(temporary.length,1);
  const fixture=path.join(output,temporary[0].name);
  const owner=signer(fixture,'billing'),sunat=signer(fixture,'sunat');
  await billingDb.query(fs.readFileSync(path.join(root,'services/billing-service/prisma/updates/20261128_gre_management_v1.sql'),'utf8'));
  const historicalMillis=Date.now()-36*3600000;
  const documentId=id(601),seriesCounterId=id(602),operationId=id(603),eventId=id(604),issueDate=new Date(historicalMillis).toISOString();
  const issuer={ruc,legalName:(await billingDb.query('SELECT "legalName" FROM "CompanySettings" WHERE id=1')).rows[0].legalName};
  const snapshot={
    schemaVersion:'factuez.production-guides.v1',documentId,operationId,actorId:id(1),documentType:'09',profile:'GRE09_PRIVATE04_V1',
    scope:{companyId:1,issuerRuc:ruc,branchId:id(2),pointId:id(3),seriesCounterId,establishmentCode:'0001'},
    issuer,series:'T745',number:'1',grantVersion:1,createdAt:issueDate,environment:'PRODUCTION',body:{
      issueDate,transferDate:new Date(Date.parse(issueDate)-18000000).toISOString().slice(0,10),reasonCode:'04',sender:issuer,recipient:issuer,
      origin:{ubigeo:'150101',address:'ORIGEN HISTORICO SINTETICO',establishmentCode:'0001'},destination:{ubigeo:'150102',address:'DESTINO HISTORICO SINTETICO',establishmentCode:'0002'},
      transport:{mode:'02',vehicle:{plate:'ABC123',registration:'REG0000001'},driver:{identityType:'1',identityNumber:'00000001',firstName:'SYNTHETIC',lastName:'DRIVER',license:'A000000001'}},
      grossWeight:'12',weightUnit:'KGM',items:[{code:'SYNTHETIC-BOX',description:'CAJA SINTETICA',quantity:'1',unitCode:'NIU'}],references:[],regulatedGoods:false,
    },
  };
  const eventBody={eventType:'billing.production-guides.issued.v1',eventId,snapshot,snapshotSha256:hash(snapshot)};
  const event={...eventBody,seal:owner.sign(eventBody,'ISSUED')};
  await billingDb.query('INSERT INTO "SeriesCounter" (id,"companyId","emissionPointId","documentType",series,environment,"nextNumber","updatedAt") VALUES ($1,1,$2,\'DESPATCH_ADVICE\',\'T745\',\'PRODUCTION\',2,now())',[seriesCounterId,id(3)]);
  await billingDb.query('INSERT INTO "Document" (id,"companyId","seriesCounterId",type,status,series,number,"fullNumber","issueDate","emissionPointId","customerIdentityType","customerIdentityNumber","customerLegalName","taxableAmount","igvAmount","payableAmount","immutableSnapshot","originSystem","originId","updatedAt") VALUES ($1,1,$2,\'DESPATCH_ADVICE\',\'ISSUED\',\'T745\',1,\'T745-1\',$3,$4,\'6\',$5,$6,0,0,0,$7::jsonb,\'PRODUCTION_GUIDES\',$8,now())',
    [documentId,seriesCounterId,issueDate,id(3),ruc,issuer.legalName,JSON.stringify(snapshot),operationId]);
  await billingDb.query('INSERT INTO "OutboxEvent" (id,"eventType","aggregateId",payload,"publishedAt") VALUES ($1,$2,$3,$4::jsonb,now())',
    [eventId,event.eventType,documentId,JSON.stringify(event)]);
  await billingDb.query('INSERT INTO "ProductionGuidesReservation" ("documentId","operationId","actorId","requestSha256","snapshotSha256","eventId","event") VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)',
    [documentId,operationId,id(1),hash({synthetic:true}),event.snapshotSha256,eventId,JSON.stringify(event)]);
  const doc=uri+'/'+documentId;
  const get=(url,companyId=1,auth)=>http('billing',url+'?companyId='+companyId,'GET',undefined,auth);
  const data=async(url,code=200,companyId=1,auth)=>{
    const res=await get(url,companyId,auth);
    const json=await res.json();
    if(res.status!==code)throw Error('HISTORY_EXPECTED_'+code+'_ACTUAL_'+res.status+'_'+(json.code??'NO_CODE'));
    return json;
  };
  const pending=await data(doc);
  assert.equal(pending.diagnostic,'OWNER_JOB_PENDING');
  assert.equal(pending.document.state,'RESERVED');
  assert.equal(pending.fiscal,null);
  assert.equal((await data(uri)).items[0].documentId,documentId);
  assert.equal((await privatePost('identity','sunat','/internal/production-guides/sunat/history-read',{})).status,403);
  assert.equal((await http('sunat','/internal/production-guides/sunat/history-read','POST',{})).status,403);
  result.checks.push('real-private-mTLS-pinned-history-pending-with-transmission-off');

  result.stage='history-offline-originals';
  const unsignedXml=buildProductionGuidesXml(snapshot).xml;
  const p12=syntheticP12(ruc);
  let artifact;
  // The test process signs as of the historical issue date. Running services use real clocks.
  const RealDate=Date;
  try {
    global.Date=class extends RealDate {constructor(...args){super(...(args.length?args:[historicalMillis]));}static now(){return historicalMillis;}};
    artifact=signLocalGuideXml({issuerRuc:ruc,documentType:'09',fullNumber:'T745-1',unsignedXml},p12.bytes,p12.password);
  } finally {global.Date=RealDate;p12.bytes.fill(0);}
  const current={documentId,snapshotSha256:event.snapshotSha256,state:'PREPARED',revision:1,source:'LOCAL_SYNTHETIC',
    officialCdrVerified:false,authorizedForTransfer:false,xmlSha256:artifact.xmlSha256,zipSha256:artifact.zipSha256};
  const manifest={unsignedXml,fingerprint:artifact.certificateFingerprintSha256,digest:artifact.digestValue};
  await sunatDb.query('INSERT INTO "ProductionGuidesJob" ("documentId","eventId","snapshotSha256","event","result",state,revision,manifest) VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,\'PREPARED\',1,$6::jsonb)',
    [documentId,eventId,event.snapshotSha256,JSON.stringify(event),JSON.stringify(current),JSON.stringify(manifest)]);
  for(const [kind,media,bytes,sha,name] of [
    ['signed-xml','application/xml',Buffer.from(artifact.xml),artifact.xmlSha256,artifact.fileName],
    ['submission-zip','application/zip',artifact.zip,artifact.zipSha256,artifact.fileName.replace(/\.xml$/,'.zip')],
  ]) await sunatDb.query('INSERT INTO "ProductionGuidesArtifact" ("documentId",kind,name,"mediaType",sha256,bytes) VALUES ($1,$2,$3,$4,$5,$6)',[documentId,kind,name,media,sha,bytes]);
  const status={eventId:id(605),eventType:'sunat.production-guides.status.v1',result:current};
  const statusEvent={...status,seal:sunat.sign(status,'STATUS')};
  const applied=await privatePost('sunat','billing','/internal/production-guides/billing/status',statusEvent);
  assert.equal(applied.status,503);
  // Seed the signed mirror that was persisted when the historical runtime was enabled.
  await billingDb.query('INSERT INTO "ProductionGuidesOwnerStatus" ("eventId","documentId",revision,event) VALUES ($1,$2,1,$3::jsonb)',[status.eventId,documentId,JSON.stringify(statusEvent)]);
  await billingDb.query('UPDATE "ProductionGuidesReservation" SET state=\'PREPARED\',revision=1 WHERE "documentId"=$1',[documentId]);
  await billingDb.query('UPDATE "CompanySettings" SET "legalName"=\'OTRO NOMBRE HISTORICO\',active=false WHERE id=1');
  await billingDb.query('UPDATE "Branch" SET active=false WHERE id=$1',[id(2)]);
  await billingDb.query('UPDATE "EmissionPoint" SET active=false WHERE id=$1',[id(3)]);
  await billingDb.query('UPDATE "SeriesCounter" SET active=false WHERE id=$1',[seriesCounterId]);
  const history=await data(doc);
  assert.deepEqual(history.snapshot,snapshot);
  assert.equal(history.document.revision,1);
  assert.equal(history.fiscal.officialCdrVerified,false);
  assert.equal(history.rejectionEvidence,null);
  for(const [kind,sha] of [['signed-xml',artifact.xmlSha256],['submission-zip',artifact.zipSha256],['pdf',null]]) {
    const file=await get(doc+'/originals/'+kind);
    assert.equal(file.status,200,'historical '+kind);
    assert.match(file.headers.get('content-disposition'),/^attachment;/);
    assert.equal(file.headers.get('x-content-type-options'),'nosniff');
    assert.equal(file.headers.get('content-security-policy'),'sandbox');
    assert.match(file.headers.get('cache-control'),/no-store/);
    const bytes=Buffer.from(await file.arrayBuffer());
    assert.equal(bytesHash(bytes),file.headers.get('x-content-sha256'));
    if(sha)assert.equal(bytesHash(bytes),sha);
    else assert.equal(bytes.subarray(0,5).toString(),'%PDF-');
  }
  await data(doc,404,2);
  await data(doc,404,1,tokenFor({roles:['CASHIER'],scope:{kind:'ASSIGNED',branchIds:[id(2)],emissionPointIds:[id(3)],series:[]}}));
  await data(doc,403,1,tokenFor({kind:'SERVICE'}));
  assert.equal((await http('billing','/api/v1/production-guides/'+documentId+'/status')).status,403);
  result.checks.push('historical-signed-XML-ZIP-PDF-preserve-bytes-after-company-rename-inactivation-and-expired-fixture-certificate');
  result.checks.push('legacy-current-gate-intact-and-history-isolated-by-series-and-human-permission');
  await identityDb.query('UPDATE "User" SET active=false,"authVersion"="authVersion"+1 WHERE id=$1',[id(1)]);
  await data(doc,401);
  result.checks.push('historical-read-revoked-immediately');
}}).catch(()=>{console.error('SYNTHETIC_HISTORY_TEST_FAILED');process.exitCode=1;});
