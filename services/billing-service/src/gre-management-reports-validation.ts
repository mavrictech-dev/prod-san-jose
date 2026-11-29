import type {GreManagementEntryWrite,GreReportedRelation,GreTransferDeclaration} from '@factuez/contracts';
import {fiscalRuc} from '@factuez/sunat-core/dist/fiscal-note';
import {
  confirmManagement,greManagementFields,invalidGreManagement,managementRevision,managementText,managementUuid,
} from './gre-management-validation';

const entryKinds=['BAJA_REPORTED','EVENT_REPORTED','RECTIFICATION','REPLACEMENT_REVIEW'] as const;
const situations=['NOT_STARTED','STARTED_BEFORE_ARRIVAL','ARRIVED','UNKNOWN'] as const;
const causes=['ARRIVAL_IMPOSSIBLE','DELIVERY_IMPOSSIBLE','VEHICLE_TRANSFER','DRIVER_NON_ATTRIBUTABLE','PORT_APPOINTMENT_CHANGED'] as const;

function choice<T extends string>(value:unknown,allowed:readonly T[],field:string):T {
  if(typeof value!=='string'||!allowed.includes(value as T)) invalidGreManagement(field);
  return value as T;
}
function bool(value:unknown,field:string):boolean {
  if(typeof value!=='boolean') invalidGreManagement(field);
  return value;
}
function stamp(value:unknown,field:string):string {
  if(typeof value!=='string'||!(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/).test(value)) invalidGreManagement(field);
  const date=Date.parse(value);
  if(!Number.isFinite(date)||date>Date.now()+300_000||new Date(date).toISOString()!==value) invalidGreManagement(field);
  return value;
}
function nullable<T>(value:unknown,field:string,validate:(value:unknown,field:string)=>T) {
  return value===null?null:validate(value,field);
}
function related(raw:unknown):GreReportedRelation|null {
  if(raw===null) return null;
  if(raw&&typeof raw==='object'&&Object.hasOwn(raw,'documentId')) {
    const r=greManagementFields(raw,['documentId']);
    return {documentId:managementUuid(r.documentId,'related.documentId')};
  }
  const r=greManagementFields(raw,['issuerRuc','documentType','series','number']);
  const issuerRuc=managementText(r.issuerRuc,'related.issuerRuc',11,11);
  try {fiscalRuc(issuerRuc,'related.issuerRuc');} catch {invalidGreManagement('related.issuerRuc');}
  const documentType=choice(r.documentType,['09','31','EVENT'] as const,'related.documentType');
  const series=managementText(r.series,'related.series',8,1),number=managementText(r.number,'related.number',12,1);
  if(!/^[A-Z0-9]+$/.test(series)||!/^[0-9]+$/.test(number)) invalidGreManagement('related');
  return {issuerRuc,documentType,series,number};
}
export function parseGreEntry(raw:unknown):GreManagementEntryWrite {
  const r=greManagementFields(raw,['operationId','expectedRevision','kind','reason','confirmed','factAt','externalRecordedAt',
    'transferSituation','reference','rectifiesId','sourceEntryId','eventCause','evidenceIds','declaration','related']);
  const d=greManagementFields(r.declaration,['startedAt','restartedAt','destinationChanged','causeNonAttributable','newPortAppointment','externalLinksReviewed','procedureCompletedInSol']);
  const declaration:GreTransferDeclaration={
    startedAt:nullable(d.startedAt,'declaration.startedAt',stamp),restartedAt:nullable(d.restartedAt,'declaration.restartedAt',stamp),
    destinationChanged:bool(d.destinationChanged,'declaration.destinationChanged'),causeNonAttributable:bool(d.causeNonAttributable,'declaration.causeNonAttributable'),
    newPortAppointment:bool(d.newPortAppointment,'declaration.newPortAppointment'),externalLinksReviewed:confirmManagement(d.externalLinksReviewed,'declaration.externalLinksReviewed'),
    procedureCompletedInSol:bool(d.procedureCompletedInSol,'declaration.procedureCompletedInSol'),
  };
  const kind=choice(r.kind,entryKinds,'kind'),transferSituation=choice(r.transferSituation,situations,'transferSituation');
  const factAt=stamp(r.factAt,'factAt'),externalRecordedAt=nullable(r.externalRecordedAt,'externalRecordedAt',stamp);
  const rectifiesId=nullable(r.rectifiesId,'rectifiesId',managementUuid),sourceEntryId=nullable(r.sourceEntryId,'sourceEntryId',managementUuid);
  const eventCause=r.eventCause===null?null:choice(r.eventCause,causes,'eventCause');
  if(!Array.isArray(r.evidenceIds)||r.evidenceIds.length>3) invalidGreManagement('evidenceIds');
  const evidenceIds=r.evidenceIds.map(id=>managementUuid(id,'evidenceIds'));
  if(new Set(evidenceIds).size!==evidenceIds.length) invalidGreManagement('evidenceIds');
  const relation=related(r.related);
  if((kind==='RECTIFICATION')!==Boolean(rectifiesId)||(kind==='REPLACEMENT_REVIEW')!==Boolean(sourceEntryId)||
    (kind==='EVENT_REPORTED')!==Boolean(eventCause)||relation&&kind!=='EVENT_REPORTED'&&kind!=='REPLACEMENT_REVIEW') invalidGreManagement('kind');
  if(externalRecordedAt&&externalRecordedAt<factAt) invalidGreManagement('externalRecordedAt');
  if(declaration.restartedAt&&(!declaration.startedAt||declaration.restartedAt<declaration.startedAt)) invalidGreManagement('declaration.restartedAt');
  if(transferSituation==='NOT_STARTED'&&declaration.startedAt&&declaration.startedAt<=factAt) invalidGreManagement('declaration.startedAt');
  if(transferSituation==='STARTED_BEFORE_ARRIVAL'&&(!declaration.startedAt||declaration.startedAt>factAt)) invalidGreManagement('declaration.startedAt');
  return {
    operationId:managementUuid(r.operationId,'operationId'),expectedRevision:managementRevision(r.expectedRevision,0),
    kind,reason:managementText(r.reason,'reason',500,5),confirmed:confirmManagement(r.confirmed),factAt,externalRecordedAt,
    transferSituation,reference:managementText(r.reference,'reference',120,1),rectifiesId,sourceEntryId,eventCause,evidenceIds,declaration,related:relation,
  };
}
