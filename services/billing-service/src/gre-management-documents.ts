import {randomUUID} from 'node:crypto';
import type {IncomingMessage} from 'node:http';
import {
  GRE_MANAGEMENT_VERSION,type GreDraftBody,type GreEvidenceMetadata,type GreManagementEntryWrite,
  type GreManagementReceipt,type GreReportedEntry,type ProductionGuidesSnapshot,
} from '@factuez/contracts';
import {productionGuidesBytesHash as bytesHash,productionGuidesHash as hash} from '@factuez/sunat-core/dist/production-guides';
import type {ProductionGuidesBillingDb,ProductionGuidesRaw} from './production-guides-owner';
import {GreManagementHistory,type HistoricGuide} from './gre-management-history';
import type {GreManagementDrafts} from './gre-management-drafts';
import {
  assertCommandMatches,assertUnreservedOperation,getGreCommand,insertGreCommand,managementActor,managementCompany,
  managementIdempotencyConflict,managementLockOperation,managementMissing,managementPoint,managementReceipt,
  managementRequestHash,managementRevisionConflict,requireManagementStorage,revalidateManagementActor,withGreManagementTx,
  type GreManagementAccess,type GreManagementRequest,type StoredGreCommand,
} from './gre-management-store';
import {confirmManagement,greManagementFields,managementDraftValues,managementQuery,managementRevision,managementText,managementUuid} from './gre-management-validation';
import {consumeGreEvidence,evidenceQuery,validateGreEvidence} from './gre-management-evidence';
import {parseGreEntry} from './gre-management-reports-validation';
import {
  assertOfficialAccepted,assertOfficialRejection,documentConflict,eventBlock,readStream,stepStream,
  validateGreEntryPolicy,validateReplacementReview,type GreEntryRow,type GreStream,
} from './gre-management-document-policy';

type EvidenceRow=Omit<GreEvidenceMetadata,'createdAt'>&{createdAt:Date};
type RelationRow={id:string;entryId:string;kind:'EVENT_REPORTED'|'REPLACEMENT_REVIEW';sourceDocumentId:string;relatedDocumentId:string|null;externalReference:unknown};
type EntryPayload=GreEntryRow['payload'];
const selectMetadata='e.id,e."actorId",e."fileName",e."mediaType",octet_length(e.bytes) AS size,e.sha256,e."createdAt"';
const evidenceView=(r:EvidenceRow):GreEvidenceMetadata=>({...r,createdAt:r.createdAt.toISOString()});
function originalBody(snapshot:ProductionGuidesSnapshot):GreDraftBody {
  const raw=snapshot.body as GreDraftBody;
  const {
    reasonCode,sender,recipient,supplier,carrier,origin,destination,grossWeight,weightUnit,transportMode,mtcRegistration,
    regulatedGoods,references,items,transport,totalTransfer,freightPayer,subcontracted,
  }=raw;
  const fields={reasonCode,sender,recipient,supplier,carrier,origin,destination,grossWeight,weightUnit,transportMode,mtcRegistration,
    regulatedGoods,references,items,transport,totalTransfer,freightPayer,subcontracted};
  return structuredClone(Object.fromEntries(Object.entries(fields).filter(([,value])=>value!==undefined))) as GreDraftBody;
}
function priorTarget(prior:StoredGreCommand|undefined,guide:HistoricGuide,actorId:string,action:string) {
  if(prior&&(prior.actorId!==actorId||prior.companyId!==guide.row.companyId||prior.issuerRuc!==guide.row.issuerRuc||
    prior.action!==action||prior.targetId!==guide.row.documentId)) throw managementIdempotencyConflict();
}

export class GreManagementDocuments {
  constructor(private readonly db:ProductionGuidesBillingDb,private readonly history:GreManagementHistory,private readonly drafts:GreManagementDrafts) {}

  private async ownedDocument(companyId:number,id:string,request:GreManagementRequest,access:GreManagementAccess) {
    const actor=managementActor(request,access);
    await requireManagementStorage(this.db);
    return this.history.load(this.db,companyId,id,actor);
  }

  async derivative(companyId:number,id:string,kind:'CORRECTION'|'REPLACEMENT',raw:unknown,request:GreManagementRequest) {
    const access=kind==='CORRECTION'?'CORRECT':'REPLACE';
    const fields=kind==='CORRECTION'?['expectedStatusRevision']:['expectedRevision','reviewEntryId'];
    const row=greManagementFields(raw,['operationId','pointId','reason','confirmed',...fields]);
    const op=managementUuid(row.operationId,'operationId'),pointId=managementUuid(row.pointId,'pointId');
    const reason=managementText(row.reason,'reason',500,5);
    const reviewId=kind==='CORRECTION'?null:managementUuid(row.reviewEntryId,'reviewEntryId');
    const expected=managementRevision(kind==='CORRECTION'?row.expectedStatusRevision:row.expectedRevision);
    confirmManagement(row.confirmed);
    const original=await this.ownedDocument(companyId,id,request,access);
    const prior=await getGreCommand(this.db,op);
    // A previously committed receipt is independent of later fiscal or administrative revisions.
    const proof=prior?null:await this.history.status(original,request,access);
    return withGreManagementTx(this.db,async tx=>{
      await managementLockOperation(tx,op);
      const actor=managementActor(request,access);
      const guide=await this.history.load(tx,companyId,id,actor,true);
      const context=await managementPoint(tx,guide.context,pointId,actor,true);
      const requestSha256=managementRequestHash(kind,context,actor.sub,id,row);
      const existing=await getGreCommand(tx,op);
      priorTarget(existing,guide,actor.sub,kind);
      if(existing) {
        const receipt=assertCommandMatches(existing,context,actor.sub,requestSha256);
        await revalidateManagementActor(request,access);
        return receipt;
      }
      await assertUnreservedOperation(tx,op);
      if(!proof||guide.row.snapshotSha256!==original.row.snapshotSha256) throw managementRevisionConflict();
      if(kind==='CORRECTION') assertOfficialRejection(guide,proof,expected);
      else {
        assertOfficialAccepted(guide,proof);
        const stream=await readStream(tx,guide,true);
        if(stream.revision!==expected) throw managementRevisionConflict();
        await validateReplacementReview(tx,stream,reviewId!);
      }
      const draftId=randomUUID(),snapshot=guide.row.event.snapshot;
      const values=managementDraftValues({
        title:(kind==='CORRECTION'?'Corrección de ':'Reemplazo de ')+guide.summary.fullNumber,seriesCounterId:null,
        profile:snapshot.profile,body:originalBody(snapshot),
      });
      const receipt=await insertGreCommand(tx,{
        action:kind,context,actorId:actor.sub,operationId:op,targetId:id,requestSha256,
        result:{draftId,revision:1,state:'EDITABLE',reason},
      });
      await this.drafts.insertDraft(tx,{
        id:draftId,operationId:op,action:kind,context,actor,values,
        origin:{sourceKind:kind,sourceDocumentId:id,sourceEntryId:reviewId,sourceSnapshotSha256:guide.row.snapshotSha256,copiedFromDraftId:null},
      });
      await revalidateManagementActor(request,access);
      return receipt;
    });
  }

  private async checkEvidenceLinks(tx:ProductionGuidesRaw,stream:GreStream,actorId:string,ids:string[]) {
    if(!ids.length) return;
    const rows=await tx.$queryRawUnsafe<{id:string}[]>(
      'SELECT e.id FROM "ProductionGuidesManagementEvidence" e WHERE e.id=ANY($1::uuid[]) AND e."documentId"=$2::uuid AND e."companyId"=$3 AND e."actorId"=$4::uuid AND NOT EXISTS(SELECT 1 FROM "ProductionGuidesManagementEvidenceLink" l WHERE l."evidenceId"=e.id)',
      ids,stream.documentId,stream.companyId,actorId,
    );
    if(rows.length!==ids.length) throw documentConflict('Seleccione evidencia propia del mismo documento, todavía sin vincular.');
  }

  private async relationPath(tx:ProductionGuidesRaw,companyId:number,source:string,target:string) {
    if(source===target) throw documentConflict('Una guía no puede vincularse consigo misma.');
    const rows=await tx.$queryRawUnsafe<{id:string;cycle:boolean}[]>(RELATION_WALK,companyId,target);
    if(rows.length>100||rows.some(r=>r.cycle||r.id===source)) throw documentConflict('Revise los vínculos locales. El vínculo nuevo crea un ciclo o supera el límite de revisión.');
  }

  private async insertRelation(tx:ProductionGuidesRaw,stream:GreStream,entryId:string,entry:GreManagementEntryWrite,guide:HistoricGuide) {
    if(!entry.related||(entry.kind!=='EVENT_REPORTED'&&entry.kind!=='REPLACEMENT_REVIEW')) return;
    const related=entry.related,document=guide.row.event.snapshot;
    const local='documentId' in related?related.documentId:null;
    if(local) await this.relationPath(tx,stream.companyId,stream.documentId,local);
    else if(!('documentId' in related)&&related.issuerRuc===document.issuer.ruc&&related.documentType===document.documentType
      &&related.series===document.series&&BigInt(related.number)===BigInt(document.number)) {
      throw documentConflict('Una guía no puede vincularse consigo misma.');
    }
    const existing=(await tx.$queryRawUnsafe<{n:number}[]>(
      'SELECT count(*)::int AS n FROM "ProductionGuidesManagementRelation" WHERE "companyId"=$1 AND ("sourceDocumentId"=ANY($2::uuid[]) OR "relatedDocumentId"=ANY($2::uuid[]))',
      stream.companyId,local?[stream.documentId,local]:[stream.documentId],
    ))[0];
    if(existing.n>=100) throw documentConflict('Se alcanzó el máximo de vínculos a revisar.');
    await tx.$executeRawUnsafe(
      'INSERT INTO "ProductionGuidesManagementRelation" (id,"entryId","companyId","sourceDocumentId","relatedDocumentId",kind,"externalReference") VALUES ($1::uuid,$2::uuid,$3,$4::uuid,$5::uuid,$6,$7::jsonb)',
      randomUUID(),entryId,stream.companyId,stream.documentId,local,entry.kind,local?null:JSON.stringify(related),
    );
  }

  async reportEntry(companyId:number,id:string,raw:unknown,request:GreManagementRequest) {
    const entry=parseGreEntry(raw),op=entry.operationId;
    const initial=await this.ownedDocument(companyId,id,request,'ADMIN');
    const before=await getGreCommand(this.db,op);
    const proof=before||entry.kind==='RECTIFICATION'?null:await this.history.status(initial,request,'ADMIN');
    return withGreManagementTx(this.db,async tx=>{
      await managementLockOperation(tx,op);
      if(entry.related) await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtextextended($1,0))','gre-management-graph:'+companyId);
      const actor=managementActor(request,'ADMIN');
      const relatedId=entry.related&&'documentId' in entry.related?entry.related.documentId:null;
      if(relatedId===id) throw documentConflict('Una guía no puede vincularse consigo misma.');
      const involved=[...new Set([id,...(relatedId?[relatedId]:[])])].sort();
      const guides=new Map<string,HistoricGuide>();
      for(const documentId of involved) guides.set(documentId,await this.history.load(tx,companyId,documentId,actor,true));
      const guide=guides.get(id)!;
      const requestSha256=managementRequestHash(entry.kind,guide.context,actor.sub,id,entry);
      const prior=await getGreCommand(tx,op);
      priorTarget(prior,guide,actor.sub,entry.kind);
      if(prior) {
        const receipt=assertCommandMatches(prior,guide.context,actor.sub,requestSha256);
        await revalidateManagementActor(request,'ADMIN');
        return receipt;
      }
      await assertUnreservedOperation(tx,op);
      if(entry.kind!=='RECTIFICATION') {
        if(!proof) throw managementRevisionConflict();
        assertOfficialAccepted(guide,proof);
      }
      const streams=new Map<string,GreStream>();
      for(const documentId of involved) streams.set(documentId,await readStream(tx,guides.get(documentId)!,true,true));
      const stream=streams.get(id)!;
      if(stream.revision!==entry.expectedRevision) throw managementRevisionConflict();
      if(relatedId&&entry.kind==='EVENT_REPORTED') {
        // An incoming event cannot invalidate an already reported baja on another original.
        const other=(await tx.$queryRawUnsafe<{yes:boolean}[]>(
          'SELECT EXISTS(SELECT 1 FROM "ProductionGuidesManagementEntry" WHERE "documentId"=$1::uuid AND kind=\'BAJA_REPORTED\') AS yes',relatedId,
        ))[0];
        if(other?.yes) throw documentConflict('La guía relacionada tiene una baja reportada. Revise el trámite en SOL.');
      }
      await validateGreEntryPolicy(tx,stream,entry);
      await this.checkEvidenceLinks(tx,stream,actor.sub,entry.evidenceIds);
      const entryId=randomUUID(),revision=stream.revision+1;
      const receipt=await insertGreCommand(tx,{
        action:entry.kind,context:guide.context,actorId:actor.sub,operationId:op,targetId:id,requestSha256,
        result:{documentId:id,revision,entryId},
      });
      const payload:EntryPayload={declaration:entry.declaration,related:entry.related};
      await tx.$executeRawUnsafe(INSERT_ENTRY,entryId,op,id,companyId,revision,actor.sub,entry.kind,entry.reason,entry.factAt,
        entry.externalRecordedAt,entry.transferSituation,entry.eventCause,entry.reference,entry.rectifiesId,entry.sourceEntryId,
        JSON.stringify(payload),hash(payload));
      for(const evidenceId of entry.evidenceIds) await tx.$executeRawUnsafe(
        'INSERT INTO "ProductionGuidesManagementEvidenceLink" ("entryId","evidenceId","documentId","companyId") VALUES ($1::uuid,$2::uuid,$3::uuid,$4)',
        entryId,evidenceId,id,companyId,
      );
      await this.insertRelation(tx,stream,entryId,entry,guide);
      await stepStream(tx,stream);
      await revalidateManagementActor(request,'ADMIN');
      return receipt;
    });
  }

  async upload(raw:unknown,id:string,request:GreManagementRequest&IncomingMessage) {
    const input=evidenceQuery(raw),op=input.operationId,companyId=input.companyId;
    await this.ownedDocument(companyId,id,request,'ADMIN');
    await revalidateManagementActor(request,'ADMIN');
    const incoming=await consumeGreEvidence(request,input.fileName);
    const sha256=bytesHash(incoming.bytes);
    if(!await getGreCommand(this.db,op)) await validateGreEvidence(incoming.bytes,incoming.mediaType);
    return withGreManagementTx(this.db,async tx=>{
      await managementLockOperation(tx,op);
      const actor=managementActor(request,'ADMIN'),guide=await this.history.load(tx,companyId,id,actor,true);
      const action='UPLOAD_EVIDENCE';
      const requestSha256=managementRequestHash(action,guide.context,actor.sub,id,{...input,mediaType:incoming.mediaType,sha256});
      const prior=await getGreCommand(tx,op);
      priorTarget(prior,guide,actor.sub,action);
      if(prior) {
        const receipt=assertCommandMatches(prior,guide.context,actor.sub,requestSha256);
        await revalidateManagementActor(request,'ADMIN');
        return receipt;
      }
      await assertUnreservedOperation(tx,op);
      const stream=await readStream(tx,guide,true,true);
      if(stream.revision!==input.expectedRevision) throw managementRevisionConflict();
      const counts=(await tx.$queryRawUnsafe<{total:number;unlinked:number}[]>(
        'SELECT count(*)::int AS total,count(*) FILTER (WHERE e."actorId"=$2::uuid AND l."evidenceId" IS NULL)::int AS unlinked FROM "ProductionGuidesManagementEvidence" e LEFT JOIN "ProductionGuidesManagementEvidenceLink" l ON l."evidenceId"=e.id WHERE e."documentId"=$1::uuid',
        id,actor.sub,
      ))[0];
      if(counts.total>=50||counts.unlinked>=3) throw documentConflict('Alcanzó el límite de evidencia histórica o de archivos propios pendientes de vincular.');
      const evidenceId=randomUUID();
      const receipt=await insertGreCommand(tx,{
        action,context:guide.context,actorId:actor.sub,operationId:op,targetId:id,requestSha256,
        result:{documentId:id,revision:stream.revision+1,evidenceId},
      });
      await tx.$executeRawUnsafe(
        'INSERT INTO "ProductionGuidesManagementEvidence" (id,"operationId","documentId","companyId","actorId","fileName","mediaType",bytes,sha256) VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5::uuid,$6,$7,$8,$9)',
        evidenceId,op,id,companyId,actor.sub,input.fileName,incoming.mediaType,incoming.bytes,sha256,
      );
      await stepStream(tx,stream);
      await revalidateManagementActor(request,'ADMIN');
      return receipt;
    });
  }

  async evidence(companyId:number,id:string,evidenceId:string,request:GreManagementRequest) {
    managementUuid(evidenceId,'evidenceId');
    const guide=await this.ownedDocument(companyId,id,request,'VIEW'),actor=managementActor(request,'VIEW');
    const row=(await this.db.$queryRawUnsafe<(EvidenceRow&{bytes:Uint8Array})[]>(
      'SELECT '+selectMetadata+',e.bytes FROM "ProductionGuidesManagementEvidence" e LEFT JOIN "ProductionGuidesManagementEvidenceLink" l ON l."evidenceId"=e.id WHERE e.id=$1::uuid AND e."documentId"=$2::uuid AND e."companyId"=$3 AND (e."actorId"=$4::uuid OR l."evidenceId" IS NOT NULL)',
      evidenceId,guide.row.documentId,companyId,actor.sub,
    ))[0];
    if(!row) throw managementMissing();
    const bytes=Buffer.from(row.bytes);
    if(bytes.length!==row.size||bytesHash(bytes)!==row.sha256) throw documentConflict('El archivo guardado no coincide con su hash.');
    await this.history.load(this.db,companyId,id,await revalidateManagementActor(request,'VIEW'));
    return {fileName:row.fileName,mediaType:row.mediaType,sha256:row.sha256,bytes};
  }

  async entries(raw:unknown,id:string,request:GreManagementRequest) {
    const {companyId,raw:q}=managementQuery(raw,['cursor']);
    const cursor=q.cursor===undefined?null:managementUuid(q.cursor,'cursor');
    const guide=await this.ownedDocument(companyId,id,request,'VIEW'),actor=managementActor(request,'VIEW');
    const stream=await readStream(this.db,guide);
    const rows=await this.db.$queryRawUnsafe<GreEntryRow[]>(
      'SELECT * FROM "ProductionGuidesManagementEntry" WHERE "documentId"=$1::uuid AND "companyId"=$2 AND revision<=$3 AND ($4::uuid IS NULL OR id>$4::uuid) ORDER BY id LIMIT 51',
      id,companyId,stream.revision,cursor,
    );
    const items:GreReportedEntry[]=[];
    const page=rows.slice(0,50);
    const attached=page.length?await this.db.$queryRawUnsafe<(EvidenceRow&{entryId:string})[]>(
      'SELECT '+selectMetadata+',l."entryId" FROM "ProductionGuidesManagementEvidenceLink" l JOIN "ProductionGuidesManagementEvidence" e ON e.id=l."evidenceId" WHERE l."entryId"=ANY($1::uuid[]) ORDER BY e.id',
      page.map(r=>r.id),
    ):[];
    const relatedScope=new Map<string,boolean>();
    const canReadRelated=async(documentId:string)=>{
      if(!relatedScope.has(documentId)) {
        try {await this.history.load(this.db,companyId,documentId,actor);relatedScope.set(documentId,true);}
        catch {relatedScope.set(documentId,false);}
      }
      return relatedScope.get(documentId)===true;
    };
    for(const row of page) {
      if(hash(row.payload)!==row.payloadSha256) throw documentConflict('El historial requiere verificación.');
      const evidence=attached.filter(e=>e.entryId===row.id).map(({entryId,...r})=>evidenceView(r));
      const related=row.payload.related;
      items.push({
        id:row.id,revision:row.revision,actorId:row.actorId,kind:row.kind,reason:row.reason,reference:row.reference,factAt:row.factAt.toISOString(),
        externalRecordedAt:row.externalRecordedAt?.toISOString()??null,transferSituation:row.transferSituation,rectifiesId:row.rectifiesId,
        sourceEntryId:row.sourceEntryId,eventCause:row.eventCause,reportedStatus:row.reportedStatus,createdAt:row.createdAt.toISOString(),
        declaration:row.payload.declaration,related:related&&'documentId' in related&&!await canReadRelated(related.documentId)?null:related,evidence,
      });
    }
    const unlinked=await this.db.$queryRawUnsafe<EvidenceRow[]>(
      'SELECT '+selectMetadata+' FROM "ProductionGuidesManagementEvidence" e WHERE e."documentId"=$1::uuid AND e."companyId"=$2 AND e."actorId"=$3::uuid AND NOT EXISTS(SELECT 1 FROM "ProductionGuidesManagementEvidenceLink" l WHERE l."evidenceId"=e.id) ORDER BY e.id LIMIT 3',
      id,companyId,actor.sub,
    );
    const relations=await this.db.$queryRawUnsafe<RelationRow[]>(
      'SELECT id,"entryId",kind,"sourceDocumentId","relatedDocumentId","externalReference" FROM "ProductionGuidesManagementRelation" WHERE "companyId"=$1 AND ("sourceDocumentId"=$2::uuid OR "relatedDocumentId"=$2::uuid) ORDER BY id LIMIT 101',
      companyId,id,
    );
    const visible=[];
    for(const relation of relations.slice(0,100)) {
      const other=relation.relatedDocumentId===id?relation.sourceDocumentId:relation.relatedDocumentId;
      if(other&&!await canReadRelated(other)) continue;
      visible.push({...relation,verification:other?'VINCULO_LOCAL':'NO_VERIFICADA'});
    }
    const blocked=await eventBlock(this.db,stream);
    await this.history.load(this.db,companyId,id,await revalidateManagementActor(request,'VIEW'));
    return {version:GRE_MANAGEMENT_VERSION,revision:stream.revision,items,nextCursor:rows.length>50?page[49].id:null,
      unlinkedEvidence:unlinked.map(evidenceView),relations:visible,eventBlocksBaja:blocked};
  }

  async recover(companyId:number,op:string,request:GreManagementRequest):Promise<GreManagementReceipt|Awaited<ReturnType<GreManagementDrafts['attempt']>>> {
    managementUuid(op,'operationId');
    const actor=managementActor(request,'VIEW');
    await requireManagementStorage(this.db);
    const [company,stored]=await Promise.all([managementCompany(this.db,companyId),getGreCommand(this.db,op)]);
    if(!stored||stored.actorId!==actor.sub||stored.companyId!==companyId||stored.issuerRuc!==company.issuerRuc) throw managementMissing();
    const command=managementReceipt(stored);
    if(!('documentId' in command.result)) return this.drafts.recoverDraftCommand(companyId,op,request);
    await this.history.load(this.db,companyId,command.result.documentId,actor);
    await revalidateManagementActor(request,'VIEW');
    return command;
  }
}

const INSERT_ENTRY=`INSERT INTO "ProductionGuidesManagementEntry" (id,"operationId","documentId","companyId",revision,"actorId",kind,reason,"factAt","externalRecordedAt","transferSituation","eventCause",reference,"rectifiesId","sourceEntryId",payload,"payloadSha256")
 VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6::uuid,$7,$8,$9::timestamptz,$10::timestamptz,$11,$12,$13,$14::uuid,$15::uuid,$16::jsonb,$17)`;

const RELATION_WALK=`WITH RECURSIVE walk(id,path,cycle) AS (
 SELECT $2::uuid,ARRAY[$2::uuid],false
 UNION ALL
 SELECT r."relatedDocumentId",walk.path||r."relatedDocumentId",r."relatedDocumentId"=ANY(walk.path)
 FROM walk JOIN "ProductionGuidesManagementRelation" r ON r."sourceDocumentId"=walk.id
 WHERE r."companyId"=$1 AND r."relatedDocumentId" IS NOT NULL AND NOT walk.cycle AND cardinality(walk.path)<=101
 )
 SELECT id,cycle FROM walk LIMIT 101`;
