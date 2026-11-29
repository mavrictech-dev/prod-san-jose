import {
  type GreDraft,type GreHistoryReadResult,type GreManagementEntryWrite,type GreReportedEntry,
} from '@factuez/contracts';
import {productionGuidesHash as hash} from '@factuez/sunat-core/dist/production-guides';
import type {ProductionGuidesRaw} from './production-guides-owner';
import {GreManagementHistory,type HistoricGuide} from './gre-management-history';
import {
  managementActor,managementConflict,managementMissing,type GreManagementAccess,type GreManagementRequest,
} from './gre-management-store';

export type GreStream={documentId:string;companyId:number;issuerRuc:string;snapshotSha256:string;revision:number};
export type GreEntryRow={
  id:string;documentId:string;companyId:number;revision:number;actorId:string;kind:GreReportedEntry['kind'];
  reason:string;factAt:Date;externalRecordedAt:Date|null;transferSituation:GreReportedEntry['transferSituation'];
  reference:string;rectifiesId:string|null;sourceEntryId:string|null;eventCause:GreReportedEntry['eventCause'];
  payload:{declaration:GreReportedEntry['declaration'];related:GreReportedEntry['related']};
  payloadSha256:string;reportedStatus:'OPERATOR_REPORTED';createdAt:Date;
};
export function documentConflict(message:string) {return managementConflict('GRE_MANAGEMENT_DOCUMENT_CONFLICT',message);}
export async function readStream(tx:ProductionGuidesRaw,guide:HistoricGuide,lock=false,create=false):Promise<GreStream> {
  const {documentId,companyId,issuerRuc,snapshotSha256}=guide.row;
  if(create) await tx.$executeRawUnsafe(
    'INSERT INTO "ProductionGuidesManagementStream" ("documentId","companyId","issuerRuc","snapshotSha256") VALUES ($1::uuid,$2,$3,$4) ON CONFLICT ("documentId") DO NOTHING',
    documentId,companyId,issuerRuc,snapshotSha256,
  );
  const row=(await tx.$queryRawUnsafe<GreStream[]>('SELECT * FROM "ProductionGuidesManagementStream" WHERE "documentId"=$1::uuid'+(lock?' FOR UPDATE':''),documentId))[0];
  if(row&&(row.companyId!==companyId||row.issuerRuc!==issuerRuc||row.snapshotSha256!==snapshotSha256)) {
    throw documentConflict('La gestión guardada no coincide con la guía original.');
  }
  return row??{documentId,companyId,issuerRuc,snapshotSha256,revision:0};
}
export async function getEntry(tx:ProductionGuidesRaw,stream:GreStream,id:string):Promise<GreEntryRow> {
  const row=(await tx.$queryRawUnsafe<GreEntryRow[]>(
    'SELECT * FROM "ProductionGuidesManagementEntry" WHERE id=$1::uuid AND "documentId"=$2::uuid AND "companyId"=$3',
    id,stream.documentId,stream.companyId,
  ))[0];
  if(!row) throw managementMissing();
  if(hash(row.payload)!==row.payloadSha256) throw documentConflict('La entrada de gestión necesita verificación.');
  return row;
}
export async function stepStream(tx:ProductionGuidesRaw,stream:GreStream) {
  const changed=await tx.$executeRawUnsafe(
    'UPDATE "ProductionGuidesManagementStream" SET revision=revision+1 WHERE "documentId"=$1::uuid AND revision=$2',stream.documentId,stream.revision,
  );
  if(changed!==1) throw documentConflict('Cambió el historial. Vuelva a revisarlo.');
}
export function boundFiscal(guide:HistoricGuide,proof:GreHistoryReadResult) {
  const stored=guide.row.statusEvent?.result,result=proof.result;
  if(result==='OWNER_JOB_PENDING'||!stored||hash(stored)!==hash(result)) {
    throw documentConflict('El estado propietario aún requiere conciliación con Billing.');
  }
  return result;
}
export function assertOfficialRejection(guide:HistoricGuide,proof:GreHistoryReadResult,revision?:number) {
  const r=boundFiscal(guide,proof);
  if(r.state!=='REJECTED'||!proof.rejectionEvidence||r.source!=='SUNAT_OFFICIAL'||!r.officialCdrVerified||
    r.cdrZipSha256!==proof.rejectionEvidence.cdrZipSha256||(revision!==undefined&&r.revision!==revision)) {
    throw documentConflict('Solo se prepara una corrección para un rechazo SUNAT autenticado y vinculado a esta revisión.');
  }
  return {revision:r.revision,rejectionEvidence:proof.rejectionEvidence};
}
export function assertOfficialAccepted(guide:HistoricGuide,proof:GreHistoryReadResult) {
  const r=boundFiscal(guide,proof);
  if(r.source!=='SUNAT_OFFICIAL'||!r.officialCdrVerified||!['ACCEPTED','ACCEPTED_WITH_OBSERVATIONS'].includes(r.state)) {
    throw documentConflict('Esta gestión requiere una guía con aceptación oficial registrada.');
  }
  return r;
}
export async function eventBlock(tx:ProductionGuidesRaw,stream:GreStream) {
  const r=(await tx.$queryRawUnsafe<{blocked:boolean}[]>(
    'SELECT EXISTS(SELECT 1 FROM "ProductionGuidesManagementEntry" WHERE "documentId"=$1::uuid AND kind=\'EVENT_REPORTED\' UNION ALL SELECT 1 FROM "ProductionGuidesManagementRelation" WHERE kind=\'EVENT_REPORTED\' AND ("sourceDocumentId"=$1::uuid OR "relatedDocumentId"=$1::uuid)) AS blocked',
    stream.documentId,
  ))[0];
  return Boolean(r?.blocked);
}
async function rectified(tx:ProductionGuidesRaw,stream:GreStream,entryId:string) {
  return (await tx.$queryRawUnsafe<{yes:boolean}[]>(
    'SELECT EXISTS(SELECT 1 FROM "ProductionGuidesManagementEntry" WHERE "documentId"=$1::uuid AND kind=\'RECTIFICATION\' AND "rectifiesId"=$2::uuid) AS yes',
    stream.documentId,entryId,
  ))[0]?.yes===true;
}
function bajaSituation(entry:Pick<GreManagementEntryWrite,'transferSituation'|'declaration'|'factAt'>) {
  const d=entry.declaration;
  return entry.transferSituation==='NOT_STARTED'&&(!d.startedAt||d.startedAt>entry.factAt)||
    entry.transferSituation==='STARTED_BEFORE_ARRIVAL'&&d.destinationChanged&&Boolean(d.startedAt&&d.startedAt<=entry.factAt);
}
export async function validateReplacementBaja(tx:ProductionGuidesRaw,stream:GreStream,entryId:string,decision:{
  factAt:string;reference:string;transferSituation:GreManagementEntryWrite['transferSituation'];declaration:GreManagementEntryWrite['declaration'];
}) {
  const baja=await getEntry(tx,stream,entryId);
  if(baja.kind!=='BAJA_REPORTED'||await rectified(tx,stream,baja.id)||decision.reference!==baja.reference||
    !decision.declaration.procedureCompletedInSol||decision.transferSituation!==baja.transferSituation||
    decision.factAt<baja.factAt.toISOString()||!bajaSituation({
      factAt:baja.factAt.toISOString(),transferSituation:baja.transferSituation,declaration:baja.payload.declaration,
    })||await eventBlock(tx,stream)) {
    throw documentConflict('La baja reportada y su trámite SOL no sustentan este reemplazo. Revise el historial y sus vínculos.');
  }
  return baja;
}
export async function validateReplacementReview(tx:ProductionGuidesRaw,stream:GreStream,id:string) {
  const review=await getEntry(tx,stream,id);
  if(review.kind!=='REPLACEMENT_REVIEW'||!review.sourceEntryId||review.revision!==stream.revision||await rectified(tx,stream,review.id)) {
    throw documentConflict('Cambió el historial desde la revisión para reemplazo. Prepare una revisión nueva.');
  }
  const baja=await validateReplacementBaja(tx,stream,review.sourceEntryId,{
    factAt:review.factAt.toISOString(),reference:review.reference,transferSituation:review.transferSituation,declaration:review.payload.declaration,
  });
  const evidence=await tx.$queryRawUnsafe<{id:string;sha256:string}[]>(
    'SELECT e.id,e.sha256 FROM "ProductionGuidesManagementEvidenceLink" l JOIN "ProductionGuidesManagementEvidence" e ON e.id=l."evidenceId" AND e."documentId"=l."documentId" AND e."companyId"=l."companyId" WHERE l."entryId"=$1::uuid AND e."actorId"=$2::uuid ORDER BY e.id',
    review.id,review.actorId,
  );
  if(!evidence.length) throw documentConflict('La revisión requiere evidencia privada vinculada.');
  return {streamRevision:stream.revision,reviewId:review.id,reviewSha256:hash(review.payload),bajaId:baja.id,bajaSha256:hash(baja.payload),evidence};
}
export async function validateGreEntryPolicy(tx:ProductionGuidesRaw,stream:GreStream,entry:GreManagementEntryWrite) {
  if(entry.kind==='RECTIFICATION') {
    await getEntry(tx,stream,entry.rectifiesId!);
    return;
  }
  if(entry.kind==='BAJA_REPORTED') {
    if(await eventBlock(tx,stream)||!bajaSituation(entry)) throw documentConflict('La situación o los eventos vinculados impiden registrar una baja en este flujo.');
    const active=(await tx.$queryRawUnsafe<{exists:boolean}[]>(
      'SELECT EXISTS(SELECT 1 FROM "ProductionGuidesManagementEntry" e WHERE e."documentId"=$1::uuid AND e.kind=\'BAJA_REPORTED\' AND NOT EXISTS(SELECT 1 FROM "ProductionGuidesManagementEntry" x WHERE x."rectifiesId"=e.id)) AS exists',
      stream.documentId,
    ))[0];
    if(active?.exists) throw documentConflict('Ya existe una baja reportada. Si corresponde, agregue una rectificación.');
    return;
  }
  if(entry.kind==='REPLACEMENT_REVIEW') {
    if(!entry.evidenceIds.length) throw documentConflict('Adjunte evidencia privada propia para esta revisión.');
    await validateReplacementBaja(tx,stream,entry.sourceEntryId!,entry);
    return;
  }
  const d=entry.declaration,completedAt=entry.externalRecordedAt??entry.factAt;
  const isDelivery=entry.eventCause==='DELIVERY_IMPOSSIBLE';
  const arrivalOrDelivery=isDelivery||entry.eventCause==='ARRIVAL_IMPOSSIBLE';
  const requiresNonAttributable=entry.eventCause==='VEHICLE_TRANSFER'||entry.eventCause==='DRIVER_NON_ATTRIBUTABLE';
  const allowed=entry.eventCause==='PORT_APPOINTMENT_CHANGED'
    ?entry.transferSituation==='NOT_STARTED'&&d.newPortAppointment&&(!d.startedAt||d.startedAt>completedAt)
    :(entry.transferSituation==='STARTED_BEFORE_ARRIVAL'||isDelivery&&entry.transferSituation==='ARRIVED')
      &&!!d.startedAt&&d.startedAt<=entry.factAt&&(!d.restartedAt||d.restartedAt>completedAt)
      &&(!arrivalOrDelivery||!d.destinationChanged)&&(!requiresNonAttributable||d.causeNonAttributable);
  const baixa=await tx.$queryRawUnsafe<{exists:boolean}[]>('SELECT EXISTS(SELECT 1 FROM "ProductionGuidesManagementEntry" WHERE "documentId"=$1::uuid AND kind=\'BAJA_REPORTED\') AS exists',stream.documentId);
  if(!allowed||baixa[0]?.exists) throw documentConflict('Revise el inicio y reinicio declarados, la causa del evento y los registros vinculados.');
}
export async function greDerivativePin(history:GreManagementHistory,tx:ProductionGuidesRaw,draft:GreDraft,request:GreManagementRequest,lock:boolean) {
  if(!draft.sourceDocumentId||!draft.sourceSnapshotSha256) throw managementMissing();
  const access:GreManagementAccess=draft.sourceKind==='CORRECTION'?'CORRECT':'REPLACE';
  const guide=await history.load(tx,draft.companyId,draft.sourceDocumentId,managementActor(request,access),lock);
  const s=guide.row.event.snapshot;
  if(s.issuer.ruc!==draft.issuerRuc||guide.row.snapshotSha256!==draft.sourceSnapshotSha256||
    (draft.profile!==null&&(draft.profile==='GRE31_PUBLIC_SINGLE09_V1'?'31':'09')!==s.documentType)) {
    throw documentConflict('Conserve el emisor y tipo de la guía vinculada.');
  }
  const proof=await history.status(guide,request,access);
  if(draft.sourceKind==='CORRECTION') return assertOfficialRejection(guide,proof);
  const status=assertOfficialAccepted(guide,proof);
  const stream=await readStream(tx,guide,lock);
  if(!draft.sourceEntryId) throw documentConflict('Falta la revisión para reemplazo.');
  return {statusRevision:status.revision,replacement:await validateReplacementReview(tx,stream,draft.sourceEntryId)};
}
