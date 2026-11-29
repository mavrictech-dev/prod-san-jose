import {
  GRE_HISTORY_CHUNK_BYTES,GRE_HISTORY_KINDS,GRE_HISTORY_LIFETIME_MS,GRE_HISTORY_MAX_BYTES,
  GRE_HISTORY_READ_VERSION,GRE_HISTORY_RESULT_VERSION,
  type GreHistoryArtifact,type GreHistoryCapability,type GreHistoryChunk,type GreHistoryReadRequest,
  type GreHistoryReadResult,type ProductionGuidesIssued,type ProductionGuidesSigner,type ProductionGuidesVerifier,
} from '@factuez/contracts';
import {
  productionGuidesBytesHash as bytesHash,productionGuidesExact as exact,productionGuidesHash as hash,
  productionGuidesUuid as uuid,validateProductionGuidesResult,validateProductionGuidesSnapshot,
} from './production-guides';

const shaPattern=/^[a-f0-9]{64}$/;
const hashValue=(value:unknown):value is string=>typeof value==='string'&&shaPattern.test(value);
const resultFields=['version','requestId','documentId','snapshotSha256','createdAt','expiresAt','seal'];
const capFields=['version','requestId','actorId','authVersion','companyId','issuerRuc','branchId','pointId','seriesCounterId',
  'documentId','snapshotSha256','eventSha256','action','kind','issuedAt','expiresAt','seal'];
function deny():never {throw Error('GRE_HISTORY_PROOF_INVALID');}
function stamp(value:unknown):number {
  if(typeof value!=='string'||!Number.isFinite(Date.parse(value))||new Date(value).toISOString()!==value) deny();
  return Date.parse(value);
}
function dates(issued:unknown,expires:unknown,now:number) {
  const start=stamp(issued),end=stamp(expires);
  if(start>now+2000||end<=now||end<=start||end-start>GRE_HISTORY_LIFETIME_MS) deny();
}

export function validateGreHistoryEvent(event:ProductionGuidesIssued,verifier:ProductionGuidesVerifier) {
  exact(event,['eventId','eventType','snapshot','snapshotSha256','seal']);
  uuid(event.eventId);
  exact(event.seal,['keyId','signature']);
  const {seal,...payload}=event;
  if(event.eventType!=='billing.production-guides.issued.v1'||!hashValue(event.snapshotSha256)||!verifier.verify(payload,seal,'ISSUED')) deny();
  const snapshot=validateProductionGuidesSnapshot(event.snapshot);
  if(hash(snapshot)!==event.snapshotSha256) deny();
  return snapshot;
}

export function validateGreHistoryCapability(raw:GreHistoryReadRequest,verifier:ProductionGuidesVerifier,now=Date.now()) {
  const {event,capability:cap}=raw;
  exact(cap,capFields);
  exact(cap.seal,['keyId','signature']);
  dates(cap.issuedAt,cap.expiresAt,now);
  for(const id of [cap.requestId,cap.actorId,cap.documentId,cap.branchId,cap.pointId,cap.seriesCounterId]) uuid(id);
  if(cap.version!==GRE_HISTORY_READ_VERSION||!Number.isSafeInteger(cap.authVersion)||cap.authVersion<1||!Number.isSafeInteger(cap.companyId)||cap.companyId<1
    ||!hashValue(cap.eventSha256)||!hashValue(cap.snapshotSha256)) deny();
  if(!(cap.action==='STATUS'&&cap.kind===null||cap.action==='PDF'&&cap.kind==='pdf'||
      cap.action==='ARTIFACT'&&cap.kind!==null&&cap.kind!=='pdf'&&GRE_HISTORY_KINDS.includes(cap.kind))) deny();
  const {seal,...payload}=cap;
  if(!verifier.verify(payload,seal,'HISTORY_READ')) deny();
  const snapshot=validateGreHistoryEvent(event,verifier);
  const s=snapshot.scope;
  if(cap.eventSha256!==hash(event)||cap.snapshotSha256!==event.snapshotSha256||cap.documentId!==snapshot.documentId||
     cap.companyId!==s.companyId||cap.issuerRuc!==s.issuerRuc||cap.branchId!==s.branchId||cap.pointId!==s.pointId||cap.seriesCounterId!==s.seriesCounterId) deny();
  return snapshot;
}

export function greHistoryStamp(cap:GreHistoryCapability,now=Date.now()) {
  dates(cap.issuedAt,cap.expiresAt,now);
  return {version:GRE_HISTORY_RESULT_VERSION,requestId:cap.requestId,documentId:cap.documentId,
    snapshotSha256:cap.snapshotSha256,createdAt:new Date(now).toISOString(),expiresAt:cap.expiresAt};
}
function transcript(cap:GreHistoryCapability,payload:unknown) {return {capabilitySha256:hash(cap),payload};}
export function signGreHistory<T extends object>(cap:GreHistoryCapability,payload:T,signer:ProductionGuidesSigner) {
  return {...payload,seal:signer.sign(transcript(cap,payload),'HISTORY_RESULT')};
}
function verifyEnvelope(raw:GreHistoryReadResult|GreHistoryChunk,cap:GreHistoryCapability,verifier:ProductionGuidesVerifier,now:number) {
  exact(raw.seal,['keyId','signature']);
  dates(raw.createdAt,raw.expiresAt,now);
  const {seal,...payload}=raw;
  if(raw.version!==GRE_HISTORY_RESULT_VERSION||raw.requestId!==cap.requestId||raw.documentId!==cap.documentId||
     raw.snapshotSha256!==cap.snapshotSha256||raw.expiresAt!==cap.expiresAt||Date.parse(raw.createdAt)<Date.parse(cap.issuedAt)-2000||
     !verifier.verify(transcript(cap,payload),seal,'HISTORY_RESULT')) deny();
}

export function validateGreHistoryArtifact(a:GreHistoryArtifact) {
  exact(a,['kind','name','mediaType','sha256','size']);
  if(!GRE_HISTORY_KINDS.includes(a.kind)||typeof a.name!=='string'||!(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/).test(a.name)||
     a.mediaType!==(a.kind==='pdf'?'application/pdf':a.kind.endsWith('xml')?'application/xml':'application/zip')||
     !hashValue(a.sha256)||!Number.isSafeInteger(a.size)||a.size<1||a.size>GRE_HISTORY_MAX_BYTES) deny();
  return a;
}

export function verifyGreHistoryResult(raw:GreHistoryReadResult,cap:GreHistoryCapability,verifier:ProductionGuidesVerifier,now=Date.now()) {
  exact(raw,[...resultFields,'result','artifacts','rejectionEvidence']);
  verifyEnvelope(raw,cap,verifier,now);
  const {result,artifacts,rejectionEvidence:e}=raw;
  if(!Array.isArray(artifacts)||artifacts.length>GRE_HISTORY_KINDS.length||new Set(artifacts.map(a=>validateGreHistoryArtifact(a).kind)).size!==artifacts.length) deny();
  if(result==='OWNER_JOB_PENDING') {
    if(artifacts.length||e!==null) deny();
    return raw;
  }
  validateProductionGuidesResult(result);
  if(result.documentId!==cap.documentId||result.snapshotSha256!==cap.snapshotSha256) deny();
  if(e!==null) {
    exact(e,['source','signatureTrusted','cdrZipSha256','responseCode','receivedAt']);
    if(e.source!=='SUNAT_OFFICIAL'||e.signatureTrusted!==true||result.source!=='SUNAT_OFFICIAL'||!result.officialCdrVerified||
       result.state!=='REJECTED'||!hashValue(e.cdrZipSha256)||e.cdrZipSha256!==result.cdrZipSha256||
       typeof e.responseCode!=='string'||e.responseCode!==result.responseCode) deny();
    stamp(e.receivedAt);
  }
  return raw;
}

export function verifyGreHistoryChunk(raw:GreHistoryChunk,cap:GreHistoryCapability,manifest:GreHistoryArtifact,
  offset:number,verifier:ProductionGuidesVerifier,now=Date.now()) {
  exact(raw,[...resultFields,'kind','offset','size','total','sha256','chunkSha256','base64']);
  verifyEnvelope(raw,cap,verifier,now);
  const expectedSize=Math.min(GRE_HISTORY_CHUNK_BYTES,manifest.size-offset);
  if(cap.kind!==manifest.kind||raw.kind!==manifest.kind||raw.offset!==offset||offset<0||offset%GRE_HISTORY_CHUNK_BYTES!==0||
     expectedSize<=0||raw.size!==expectedSize||raw.total!==manifest.size||raw.sha256!==manifest.sha256||
     !hashValue(raw.chunkSha256)||typeof raw.base64!=='string'||raw.base64.length!==Math.ceil(expectedSize/3)*4) deny();
  const bytes=Buffer.from(raw.base64,'base64');
  if(bytes.length!==expectedSize||bytes.toString('base64')!==raw.base64||bytesHash(bytes)!==raw.chunkSha256) deny();
  return bytes;
}
