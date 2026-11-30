import {randomUUID} from 'node:crypto';
import {
  GRE_MANAGEMENT_VERSION, GRE_PRIVATE_VEHICLE_REGISTRATION_ERROR, allowsResource, isGrePrivateVehicleRegistration,
  type GreDraft, type GreDraftState, type GreDraftReview, type GreDraftValues, type GreDraftDetail, type GreFenceResult,
  type GreDraftAttempt, type GreManagementAction, type GreManagementPage, type GreManagementReceipt,
  type GreReservationReceipt,
} from '@factuez/contracts';
import {isPrivateGuideProfile,productionGuidesHash as hash,validateProductionGuidesSnapshot} from '@factuez/sunat-core/dist/production-guides';
import {ProductionGuidesOwner,type ProductionGuidesBillingDb,type ProductionGuidesRaw} from './production-guides-owner';
import {
  assertCommandMatches, assertUnreservedOperation, getGreCommand, insertGreCommand, managementActor, managementCompany,
  managementConflict, managementIdempotencyConflict, managementLockOperation, managementMissing, managementPoint,
  managementReceipt, managementRequestHash, managementRevisionConflict, managementSeries, requireManagementStorage,
  revalidateManagementActor, withGreManagementTx, type GreManagementAccess, type GreManagementIdentity,
  type GreManagementRequest, type ManagementCompany, type ManagementContext, type ManagementSeries, type StoredGreCommand,
} from './gre-management-store';
import {
  confirmManagement, draftPageQuery, greManagementFields, invalidGreManagement, managementDraftValues,
  managementHash, managementRevision, managementText, managementUuid,
} from './gre-management-validation';

type DraftRow=Omit<GreDraft,'version'|'createdAt'|'updatedAt'>&{schemaVersion:typeof GRE_MANAGEMENT_VERSION;createdAt:Date|string;updatedAt:Date|string};
type FrozenFiscalInput={seriesCounterId:string;profile:NonNullable<GreDraft['profile']>;body:GreDraft['body']};
type AttemptRow=Omit<GreDraftAttempt,'version'|'createdAt'|'updatedAt'>&{
  createdAt:Date;updatedAt:Date;commandSha256:string;fiscalRequestSha256:string;
  frozenInput:{input:FrozenFiscalInput;reviewSha256:string};
};
export type DraftOrigin=Pick<GreDraft,'sourceKind'|'sourceDocumentId'|'sourceEntryId'|'sourceSnapshotSha256'|'copiedFromDraftId'>;
const newOrigin:DraftOrigin={sourceKind:'NEW',sourceDocumentId:null,sourceEntryId:null,sourceSnapshotSha256:null,copiedFromDraftId:null};
const valuesFields=['title','seriesCounterId','profile','body'] as const;
const draftActions=['CREATE','EDIT','DUPLICATE','ARCHIVE','RESTORE','CORRECTION','REPLACEMENT','FENCE_NO_RESERVATION'] as const;

function utc(value:Date|string) {return new Date(value).toISOString();}
function draftProjection(row:DraftRow):GreDraft {
  return {
    version:GRE_MANAGEMENT_VERSION,id:row.id,companyId:row.companyId,issuerRuc:row.issuerRuc,branchId:row.branchId,
    pointId:row.pointId,actorId:row.actorId,revision:row.revision,state:row.state,title:row.title,seriesCounterId:row.seriesCounterId,
    profile:row.profile,body:row.body,bodySha256:row.bodySha256,sourceKind:row.sourceKind,sourceDocumentId:row.sourceDocumentId,
    sourceEntryId:row.sourceEntryId,sourceSnapshotSha256:row.sourceSnapshotSha256,copiedFromDraftId:row.copiedFromDraftId,
    activeAttemptId:row.activeAttemptId,documentId:row.documentId,createdAt:utc(row.createdAt),updatedAt:utc(row.updatedAt),
  };
}
function attemptProjection(row:AttemptRow):GreDraftAttempt {
  return {
    version:GRE_MANAGEMENT_VERSION,operationId:row.operationId,draftId:row.draftId,companyId:row.companyId,
    actorId:row.actorId,draftRevision:row.draftRevision,revision:row.revision,generation:row.generation,state:row.state,
    documentId:row.documentId,receipt:row.receipt,failureCode:row.failureCode,createdAt:utc(row.createdAt),updatedAt:utc(row.updatedAt),
  };
}
function copyValues(row:DraftRow,title=row.title):GreDraftValues {
  return {title,seriesCounterId:row.seriesCounterId,profile:row.profile,body:row.body};
}
function draftResult(id:string,revision:number,state:GreDraftState) {return {draftId:id,revision,state};}

type DraftMutation =
  | {action:'EDIT';operationId:string;expectedRevision:number;values:GreDraftValues}
  | {action:'DUPLICATE';operationId:string;expectedRevision:number;title:string}
  | {action:'ARCHIVE'|'RESTORE';operationId:string;expectedRevision:number;confirmed:true};
function parseDraftMutation(action:DraftMutation['action'],raw:unknown):DraftMutation {
  const optional=action==='EDIT'?valuesFields:action==='DUPLICATE'?['title']:['confirmed'];
  const row=greManagementFields(raw,['operationId','expectedRevision',...optional]);
  const operationId=managementUuid(row.operationId,'operationId'),expectedRevision=managementRevision(row.expectedRevision);
  if(action==='EDIT') return {action,operationId,expectedRevision,values:managementDraftValues(row)};
  if(action==='DUPLICATE') return {action,operationId,expectedRevision,title:managementText(row.title,'title',120)};
  return {action,operationId,expectedRevision,confirmed:confirmManagement(row.confirmed)};
}

type Confirming={attempt:GreDraftAttempt;execute:boolean};
type DerivativeGuard=(tx:ProductionGuidesRaw,draft:GreDraft,request:GreManagementRequest,lock:boolean)=>Promise<unknown>;
function versionCursor(draftId:string,revision:number) {return draftId.slice(0,-8)+revision.toString(16).padStart(8,'0');}

export class GreManagementDrafts {
  constructor(
    protected readonly db:ProductionGuidesBillingDb,
    protected readonly owner:ProductionGuidesOwner,
    private readonly derivativeGuard?:DerivativeGuard,
  ) {}

  private async derivativePin(tx:ProductionGuidesRaw,draft:DraftRow,request:GreManagementRequest,lock:boolean) {
    if(draft.sourceKind==='NEW') return null;
    if(!this.derivativeGuard) throw managementConflict('GRE_MANAGEMENT_SOURCE_UNAVAILABLE','No se pudo verificar la guía vinculada.');
    return this.derivativeGuard(tx,draftProjection(draft),request,lock);
  }

  private async draftRow(tx:ProductionGuidesRaw,company:ManagementCompany,id:string,actor:GreManagementIdentity,lock=false) {
    const sql='SELECT * FROM "ProductionGuidesOperationDraft" WHERE id=$1::uuid AND "companyId"=$2 AND "actorId"=$3::uuid';
    const first=(await tx.$queryRawUnsafe<DraftRow[]>(sql,id,company.companyId,actor.sub))[0];
    if(!first||!allowsResource(actor.scope,first.branchId,first.pointId,first.seriesCounterId??undefined)) throw managementMissing();
    const context=await managementPoint(tx,company,first.pointId,actor,lock);
    if(first.issuerRuc!==context.issuerRuc||first.branchId!==context.branchId) {
      throw managementConflict('GRE_MANAGEMENT_CONTEXT_CHANGED','Cambió el RUC, la sede o el punto original del borrador. Revise su contexto.');
    }
    const draft=lock?(await tx.$queryRawUnsafe<DraftRow[]>(sql+' FOR UPDATE',id,company.companyId,actor.sub))[0]:first;
    if(!draft||!allowsResource(actor.scope,draft.branchId,draft.pointId,draft.seriesCounterId??undefined)) throw managementMissing();
    if(hash(draft.body)!==draft.bodySha256) throw managementConflict('GRE_MANAGEMENT_DRAFT_REVIEW','El contenido almacenado necesita revisión.');
    const series=await managementSeries(tx,context,draft.seriesCounterId,actor);
    return {draft,context,series};
  }

  private async actorCompany(tx:ProductionGuidesRaw,companyId:number,request:GreManagementRequest,access:GreManagementAccess,lock=false) {
    const actor=managementActor(request,access);
    return {actor,company:await managementCompany(tx,companyId,lock)};
  }

  private checkPriorTarget(prior:StoredGreCommand|undefined,company:ManagementCompany,actor:GreManagementIdentity,action:GreManagementAction,targetId?:string) {
    if(prior&&(prior.companyId!==company.companyId||prior.issuerRuc!==company.issuerRuc||prior.actorId!==actor.sub
      ||prior.action!==action||(targetId&&prior.targetId!==targetId))) throw managementIdempotencyConflict();
  }

  private async readAttempt(tx:ProductionGuidesRaw,id:string,companyId:number,actorId:string,lock=false) {
    return (await tx.$queryRawUnsafe<AttemptRow[]>(
      'SELECT * FROM "ProductionGuidesDraftAttempt" WHERE "operationId"=$1::uuid AND "companyId"=$2 AND "actorId"=$3::uuid'+(lock?' FOR UPDATE':''),
      id,companyId,actorId,
    ))[0];
  }

  private async version(tx:ProductionGuidesRaw,id:string,revision:number,op:string,actorId:string,action:string) {
    const row=(await tx.$queryRawUnsafe<{snapshot:DraftRow}[]>(
      'SELECT to_jsonb(d) AS snapshot FROM "ProductionGuidesOperationDraft" d WHERE id=$1::uuid AND revision=$2',
      id,revision,
    ))[0];
    if(!row) throw managementRevisionConflict();
    await tx.$executeRawUnsafe(
      'INSERT INTO "ProductionGuidesDraftVersion" ("draftId",revision,"operationId","actorId",action,snapshot,"snapshotSha256") VALUES ($1::uuid,$2,$3::uuid,$4::uuid,$5,$6::jsonb,$7)',
      id,revision,op,actorId,action,JSON.stringify(row.snapshot),hash(row.snapshot),
    );
  }

  async insertDraft(tx:ProductionGuidesRaw,params:{id:string;operationId:string;action:GreManagementAction;context:ManagementContext;
    actor:GreManagementIdentity;values:GreDraftValues;origin?:DraftOrigin}) {
    const {id,operationId,action,context,actor,values,origin=newOrigin}=params;
    await tx.$executeRawUnsafe(
      'INSERT INTO "ProductionGuidesOperationDraft" (id,"companyId","issuerRuc","branchId","pointId","actorId",state,title,"seriesCounterId",profile,body,"bodySha256","sourceKind","sourceDocumentId","sourceEntryId","sourceSnapshotSha256","copiedFromDraftId") VALUES ($1::uuid,$2,$3,$4::uuid,$5::uuid,$6::uuid,\'EDITABLE\',$7,$8::uuid,$9,$10::jsonb,$11,$12,$13::uuid,$14::uuid,$15,$16::uuid)',
      id,context.companyId,context.issuerRuc,context.branchId,context.pointId,actor.sub,values.title,values.seriesCounterId,
      values.profile,JSON.stringify(values.body),hash(values.body),origin.sourceKind,origin.sourceDocumentId,origin.sourceEntryId,
      origin.sourceSnapshotSha256,origin.copiedFromDraftId,
    );
    await this.version(tx,id,1,operationId,actor.sub,action);
  }

  private async transition(tx:ProductionGuidesRaw,draft:DraftRow,state:GreDraftState,op:string,action:string,
    data:{values?:GreDraftValues;attemptId?:string;documentId?:string}={}) {
    const v=data.values??copyValues(draft);
    const updated=await tx.$queryRawUnsafe<{revision:number}[]>(
      'UPDATE "ProductionGuidesOperationDraft" SET revision=revision+1,state=$3,title=$4,"seriesCounterId"=$5::uuid,profile=$6,body=$7::jsonb,"bodySha256"=$8,"activeAttemptId"=$9::uuid,"documentId"=$10::uuid,"updatedAt"=clock_timestamp() WHERE id=$1::uuid AND revision=$2 RETURNING revision',
      draft.id,draft.revision,state,v.title,v.seriesCounterId,v.profile,JSON.stringify(v.body),hash(v.body),data.attemptId??null,data.documentId??null,
    );
    if(updated[0]?.revision!==draft.revision+1) throw managementRevisionConflict();
    await this.version(tx,draft.id,draft.revision+1,op,draft.actorId,action);
  }

  async create(companyId:number,raw:unknown,request:GreManagementRequest) {
    const row=greManagementFields(raw,['operationId','pointId',...valuesFields]);
    const op=managementUuid(row.operationId,'operationId'),pointId=managementUuid(row.pointId,'pointId'),values=managementDraftValues(row);
    managementActor(request,'ISSUE');
    return withGreManagementTx(this.db,async tx=>{
      await managementLockOperation(tx,op);
      await requireManagementStorage(tx);
      const {actor,company}=await this.actorCompany(tx,companyId,request,'ISSUE',true);
      const prior=await getGreCommand(tx,op);
      this.checkPriorTarget(prior,company,actor,'CREATE');
      const context=await managementPoint(tx,company,pointId,actor,true);
      const requestSha256=managementRequestHash('CREATE',context,actor.sub,pointId,values);
      if(prior){
        const receipt=assertCommandMatches(prior,context,actor.sub,requestSha256);
        await this.draftRow(tx,company,prior.targetId,actor);
        await revalidateManagementActor(request,'ISSUE');
        return receipt;
      }
      await assertUnreservedOperation(tx,op);
      await managementSeries(tx,context,values.seriesCounterId,actor);
      const id=randomUUID();
      const receipt=await insertGreCommand(tx,{context,actorId:actor.sub,operationId:op,action:'CREATE',targetId:id,requestSha256,result:draftResult(id,1,'EDITABLE')});
      await this.insertDraft(tx,{id,operationId:op,action:'CREATE',context,actor,values});
      await revalidateManagementActor(request,'ISSUE');
      return receipt;
    });
  }

  async mutate(companyId:number,id:string,action:DraftMutation['action'],raw:unknown,request:GreManagementRequest) {
    managementUuid(id,'draftId');
    const data=parseDraftMutation(action,raw),op=data.operationId;
    managementActor(request,'ISSUE');
    return withGreManagementTx(this.db,async tx=>{
      await managementLockOperation(tx,op);
      await requireManagementStorage(tx);
      const {actor,company}=await this.actorCompany(tx,companyId,request,'ISSUE',true);
      const prior=await getGreCommand(tx,op);
      this.checkPriorTarget(prior,company,actor,action,id);
      const {draft,context}=await this.draftRow(tx,company,id,actor,true);
      const requestSha256=managementRequestHash(action,context,actor.sub,id,data);
      if(prior) {
        const receipt=assertCommandMatches(prior,context,actor.sub,requestSha256);
        await revalidateManagementActor(request,'ISSUE');
        return receipt;
      }
      await assertUnreservedOperation(tx,op);
      if(draft.revision!==data.expectedRevision) throw managementRevisionConflict();
      const allowed=data.action==='RESTORE'?draft.state==='ARCHIVED'
        :data.action==='DUPLICATE'?(draft.state==='EDITABLE'||draft.state==='ARCHIVED')&&draft.sourceKind==='NEW'
        :draft.state==='EDITABLE';
      if(!allowed) throw managementConflict('GRE_MANAGEMENT_DRAFT_LOCKED','El estado y origen del borrador no permiten esta acción.');
      if(data.action==='DUPLICATE') {
        const duplicateId=randomUUID();
        const receipt=await insertGreCommand(tx,{context,actorId:actor.sub,operationId:op,action,targetId:id,requestSha256,result:draftResult(duplicateId,1,'EDITABLE')});
        await this.insertDraft(tx,{id:duplicateId,operationId:op,action,context,actor,values:copyValues(draft,data.title),origin:{...newOrigin,copiedFromDraftId:id}});
        await revalidateManagementActor(request,'ISSUE');
        return receipt;
      }
      const state=data.action==='ARCHIVE'?'ARCHIVED':'EDITABLE';
      const values=data.action==='EDIT'?data.values:copyValues(draft);
      if(data.action==='EDIT'&&draft.sourceKind!=='NEW'&&values.profile) {
        const source=(await tx.$queryRawUnsafe<{documentType:string}[]>(
          'SELECT event->\'snapshot\'->>\'documentType\' AS "documentType" FROM "ProductionGuidesReservation" WHERE "documentId"=$1::uuid AND "snapshotSha256"=$2',
          draft.sourceDocumentId,draft.sourceSnapshotSha256,
        ))[0];
        if(!source||source.documentType!==(values.profile==='GRE31_PUBLIC_SINGLE09_V1'?'31':'09')) {
          throw managementConflict('GRE_MANAGEMENT_SOURCE_TYPE','Conserve el tipo de la guía vinculada.');
        }
      }
      await managementSeries(tx,context,values.seriesCounterId,actor);
      const receipt=await insertGreCommand(tx,{context,actorId:actor.sub,operationId:op,action,targetId:id,requestSha256,result:draftResult(id,draft.revision+1,state)});
      await this.transition(tx,draft,state,op,action,{values});
      await revalidateManagementActor(request,'ISSUE');
      return receipt;
    });
  }

  async list(raw:unknown,request:GreManagementRequest):Promise<GreManagementPage<GreDraft>> {
    const q=draftPageQuery(raw),actor=managementActor(request,'VIEW');
    await requireManagementStorage(this.db);
    const company=await managementCompany(this.db,q.companyId);
    if(q.pointId) await managementPoint(this.db,company,q.pointId,actor);
    const scope=actor.scope.kind==='ASSIGNED'?actor.scope:null;
    const rows=await this.db.$queryRawUnsafe<DraftRow[]>(
      SELECT_DRAFT_PAGE,company.companyId,company.issuerRuc,actor.sub,q.state??null,q.pointId??null,q.cursor??null,
      scope===null,scope?.branchIds??[],scope?.emissionPointIds??[],scope?.series??[],
    );
    await revalidateManagementActor(request,'VIEW');
    return {version:GRE_MANAGEMENT_VERSION,items:rows.slice(0,50).map(draftProjection),nextCursor:rows.length>50?rows[49].id:null};
  }

  async detail(companyId:number,id:string,request:GreManagementRequest):Promise<GreDraftDetail> {
    managementUuid(id,'draftId');
    await requireManagementStorage(this.db);
    const {actor,company}=await this.actorCompany(this.db,companyId,request,'VIEW');
    const {draft}=await this.draftRow(this.db,company,id,actor);
    const attempt=draft.activeAttemptId?await this.readAttempt(this.db,draft.activeAttemptId,companyId,actor.sub):undefined;
    const originReason=draft.sourceKind==='NEW'?null:await this.originReason(draft);
    await revalidateManagementActor(request,'VIEW');
    return {draft:draftProjection(draft),attempt:attempt?attemptProjection(attempt):null,originReason};
  }

  private async originReason(draft:DraftRow) {
    const initial=(await this.db.$queryRawUnsafe<{operationId:string}[]>(
      'SELECT "operationId" FROM "ProductionGuidesDraftVersion" WHERE "draftId"=$1::uuid AND revision=1',draft.id,
    ))[0];
    const command=initial&&await getGreCommand(this.db,initial.operationId);
    if(!command||command.actorId!==draft.actorId||command.companyId!==draft.companyId||command.issuerRuc!==draft.issuerRuc||command.targetId!==draft.sourceDocumentId) {
      throw managementConflict('GRE_MANAGEMENT_SOURCE_REVIEW','La relación original necesita revisión.');
    }
    const receipt=managementReceipt(command);
    if((receipt.action!=='CORRECTION'&&receipt.action!=='REPLACEMENT')||receipt.action!==draft.sourceKind||receipt.result.draftId!==draft.id) {
      throw managementConflict('GRE_MANAGEMENT_SOURCE_REVIEW','La relación original necesita revisión.');
    }
    return receipt.result.reason;
  }

  async versions(companyId:number,id:string,cursor:string|undefined,request:GreManagementRequest) {
    managementUuid(id,'draftId');
    const revision=cursor===undefined?null:parseInt(managementUuid(cursor,'cursor').slice(-8),16);
    if(cursor!==undefined&&(!revision||revision>2147483647||versionCursor(id,revision)!==cursor)) invalidGreManagement('cursor');
    await requireManagementStorage(this.db);
    const {actor,company}=await this.actorCompany(this.db,companyId,request,'VIEW');
    await this.draftRow(this.db,company,id,actor);
    const rows=await this.db.$queryRawUnsafe<{revision:number;action:string;operationId:string;actorId:string;createdAt:Date;snapshot:DraftRow;snapshotSha256:string}[]>(
      'SELECT revision,action,"operationId","actorId","createdAt",snapshot,"snapshotSha256" FROM "ProductionGuidesDraftVersion" WHERE "draftId"=$1::uuid AND ($2::integer IS NULL OR revision<$2) ORDER BY revision DESC LIMIT 51',
      id,revision,
    );
    const items=rows.slice(0,50).map(r=>{
      if(!allowsResource(actor.scope,r.snapshot.branchId,r.snapshot.pointId,r.snapshot.seriesCounterId??undefined)) return null;
      if(hash(r.snapshot)!==r.snapshotSha256) throw managementConflict('GRE_MANAGEMENT_VERSION_REVIEW','La revisión almacenada necesita revisión.');
      return {revision:r.revision,action:r.action,operationId:r.operationId,actorId:r.actorId,createdAt:utc(r.createdAt),snapshot:draftProjection(r.snapshot),snapshotSha256:r.snapshotSha256};
    }).filter(r=>r!==null);
    await revalidateManagementActor(request,'VIEW');
    return {version:GRE_MANAGEMENT_VERSION,items,nextCursor:rows.length>50?versionCursor(id,rows[49].revision):null};
  }

  private async reviewPin(tx:ProductionGuidesRaw,draft:DraftRow,request:GreManagementRequest,lock:boolean) {
    const origin=await this.derivativePin(tx,draft,request,lock);
    const grant=draft.seriesCounterId?(await tx.$queryRawUnsafe<{payload:unknown}[]>(
      'SELECT payload FROM "ProductionGuidesGrant" WHERE "seriesCounterId"=$1::uuid AND "actorId"=$2::uuid ORDER BY version DESC LIMIT 1',
      draft.seriesCounterId,draft.actorId,
    ))[0]:undefined;
    return {origin,grantSha256:grant?hash(grant.payload):null};
  }

  private makeReview(draft:DraftRow,context:ManagementContext,series:ManagementSeries|null,pin:unknown,alreadyFrozen=false):GreDraftReview {
    const issuer={ruc:context.issuerRuc,legalName:context.legalName};
    const fieldErrors:Record<string,string>={};
    const warn=(field:string,message:string)=>{fieldErrors[field]=message;};
    if(draft.state!=='EDITABLE') warn('state','Solo un borrador editable se puede revisar.');
    if(!draft.profile) warn('profile','Seleccione un perfil GRE.');
    if(!series?.active||series.environment!=='PRODUCTION') warn('seriesCounterId','Seleccione una serie de producción activa.');
    if(!context.companyActive||!context.branchActive||!context.pointActive||!context.establishmentCode) warn('pointId','Revise el emisor, la sede y el punto habilitados.');
    const savedBody=draft.body;
    const carrier=draft.profile==='GRE31_PUBLIC_SINGLE09_V1';
    const fuel=draft.profile?.startsWith('GRE09_HYDROCARBON_');
    const purchase=draft.profile==='GRE09_HYDROCARBON_PRIVATE02_V1';
    // Earlier drafts could store v2 while omitting these two canonical nulls.
    const body=purchase&&savedBody.hydrocarbon?.schemaVersion==='factuez.gre-hydrocarbon.v2'
      ?{...savedBody,hydrocarbon:{handoverDate:null,carrierRegistration:null,...savedBody.hydrocarbon}}:savedBody;
    const publicProfile=draft.profile==='GRE09_PUBLIC01_V1'||draft.profile==='GRE09_HYDROCARBON_PUBLIC01_V1';
    if(!body.issueDate) warn('body.issueDate','Declare la fecha de emisión.');
    if(!body.transferDate) warn('body.transferDate','Declare la fecha del traslado.');
    for(const name of ['sender','recipient',...(purchase?['supplier']:[])] as const) {
      const party=body[name as 'sender'|'recipient'|'supplier'];
      if(!party?.ruc||!party?.legalName) warn('body.'+name,'Complete el RUC y la razón social.');
    }
    for(const name of ['origin','destination'] as const) {
      if(!body[name]?.ubigeo||!body[name]?.address) warn('body.'+name,'Complete el ubigeo y la dirección.');
    }
    if(!body.grossWeight||!body.weightUnit) warn('body.grossWeight','Declare peso bruto y unidad.');
    if(!body.items?.length) warn('body.items','Seleccione al menos un bien y su cantidad.');
    if(carrier&&!body.reference09?.documentId) warn('body.reference09','Cargue de nuevo la GRE 09 autorizada.');
    if(publicProfile&&(!body.carrier?.ruc||!body.carrier.legalName||!body.mtcRegistration)) warn('body.carrier','Complete el transportista y su registro.');
    if(draft.profile&&!publicProfile&&(!body.transport?.vehicle?.plate||!body.transport.driver?.identityNumber)) warn('body.transport','Complete el vehículo y el conductor.');
    const registration=body.transport?.vehicle?.registration;
    if(!alreadyFrozen&&draft.profile&&isPrivateGuideProfile(draft.profile)&&registration!==undefined&&!isGrePrivateVehicleRegistration(registration)) {
      warn('body.transport.vehicle.registration',GRE_PRIVATE_VEHICLE_REGISTRATION_ERROR+' Revise el documento en Administración GRE > Vehículos y vuelva a seleccionar el vehículo tras publicar el catálogo corregido.');
    }
    if(fuel&&!body.hydrocarbon) warn('body.hydrocarbon','Revise los registros y la información de combustible y SCOP.');
    if(Object.keys(fieldErrors).length===0&&draft.profile&&series&&context.establishmentCode) {
      try {
        validateProductionGuidesSnapshot({
          schemaVersion:'factuez.production-guides.v1',documentId:draft.id,operationId:draft.id,actorId:draft.actorId,
          scope:{companyId:context.companyId,issuerRuc:context.issuerRuc,branchId:context.branchId,pointId:context.pointId,
            seriesCounterId:series.seriesCounterId,establishmentCode:context.establishmentCode},
          issuer,documentType:carrier?'31':'09',profile:draft.profile,series:series.series,number:'1',body,
          grantVersion:1,createdAt:utc(draft.createdAt),environment:'PRODUCTION',
        });
      } catch {
        warn('body','Los datos no cumplen el formato fiscal del perfil. Revise motivos, fechas, emisor, transporte, unidades y registros.');
      }
    }
    const reviewSha256=Object.keys(fieldErrors).length?null:hash({
      version:GRE_MANAGEMENT_VERSION,draftId:draft.id,revision:draft.revision,actorId:draft.actorId,
      bodySha256:draft.bodySha256,profile:draft.profile,context,series,pin,
    });
    return {
      version:GRE_MANAGEMENT_VERSION,draftId:draft.id,revision:draft.revision,
      reviewSha256,issuer,branchId:draft.branchId,pointId:draft.pointId,series:series?.series??null,profile:draft.profile,body,fieldErrors,
    };
  }

  async review(companyId:number,id:string,request:GreManagementRequest):Promise<GreDraftReview> {
    managementUuid(id,'draftId');
    await requireManagementStorage(this.db);
    const {actor,company}=await this.actorCompany(this.db,companyId,request,'ISSUE');
    const {draft,context,series}=await this.draftRow(this.db,company,id,actor);
    const review=this.makeReview(draft,context,series,await this.reviewPin(this.db,draft,request,false));
    await revalidateManagementActor(request,'ISSUE');
    return review;
  }

  private async freeze(companyId:number,id:string,raw:unknown,request:GreManagementRequest):Promise<Confirming> {
    managementUuid(id,'draftId');
    const row=greManagementFields(raw,['operationId','expectedRevision','reviewSha256','confirmed','datesAndScopReviewed']);
    const op=managementUuid(row.operationId,'operationId'),revision=managementRevision(row.expectedRevision);
    const reviewSha256=managementHash(row.reviewSha256,'reviewSha256');
    confirmManagement(row.confirmed);
    confirmManagement(row.datesAndScopReviewed,'datesAndScopReviewed');
    managementActor(request,'ISSUE');
    return withGreManagementTx(this.db,async tx=>{
      await managementLockOperation(tx,op);
      await requireManagementStorage(tx);
      const {actor,company}=await this.actorCompany(tx,companyId,request,'ISSUE',true);
      const prior=await getGreCommand(tx,op);
      this.checkPriorTarget(prior,company,actor,'CONFIRM',id);
      const {draft,context,series}=await this.draftRow(tx,company,id,actor,true);
      const commandSha256=managementRequestHash('CONFIRM',context,actor.sub,id,row);
      if(prior) {
        assertCommandMatches(prior,context,actor.sub,commandSha256);
        const attempt=await this.readAttempt(tx,op,companyId,actor.sub);
        if(!attempt||attempt.draftId!==id) throw managementIdempotencyConflict();
        await revalidateManagementActor(request,'ISSUE');
        return {attempt:attemptProjection(attempt),execute:false};
      }
      await assertUnreservedOperation(tx,op);
      if(draft.revision!==revision) throw managementRevisionConflict();
      if(draft.state!=='EDITABLE') throw managementConflict('GRE_MANAGEMENT_DRAFT_LOCKED','Consulte o concilie el intento antes de continuar.');
      const review=this.makeReview(draft,context,series,await this.reviewPin(tx,draft,request,true));
      if(!draft.seriesCounterId||!draft.profile||review.reviewSha256!==reviewSha256) {
        throw managementConflict('GRE_MANAGEMENT_REVIEW_CHANGED','Revise el borrador actualizado antes de confirmar.');
      }
      const input:FrozenFiscalInput={seriesCounterId:draft.seriesCounterId,profile:draft.profile,body:review.body};
      await insertGreCommand(tx,{context,actorId:actor.sub,operationId:op,action:'CONFIRM',targetId:id,
        requestSha256:commandSha256,result:{draftId:id,revision:draft.revision+1,state:'FROZEN',attemptId:op}});
      const attempt=(await tx.$queryRawUnsafe<AttemptRow[]>(
        'INSERT INTO "ProductionGuidesDraftAttempt" ("operationId","draftId","actorId","companyId","draftRevision",state,"commandSha256","fiscalRequestSha256","frozenInput") VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,\'FROZEN\',$6,$7,$8::jsonb) RETURNING *',
        op,id,actor.sub,companyId,draft.revision,commandSha256,hash({actorId:actor.sub,input}),JSON.stringify({input,reviewSha256}),
      ))[0];
      await this.transition(tx,draft,'CONFIRMING',op,'CONFIRM',{attemptId:op});
      await revalidateManagementActor(request,'ISSUE');
      return {attempt:attemptProjection(attempt),execute:true};
    });
  }

  private async execute(companyId:number,capability:GreDraftAttempt,request:GreManagementRequest) {
    const actor=managementActor(request,'ISSUE');
    const frozen=await this.readAttempt(this.db,capability.operationId,companyId,actor.sub);
    if(!frozen||frozen.state!=='FROZEN'||frozen.generation!==capability.generation) return this.attempt(companyId,capability.operationId,request,'ISSUE');
    return withGreManagementTx(this.db,async tx=>{
      const op=capability.operationId;
      await managementLockOperation(tx,op);
      const counterId=frozen.frozenInput.input.seriesCounterId;
      await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtextextended($1,0))','production-guides-grant:'+counterId+':'+actor.sub);
      const company=await managementCompany(tx,companyId,true);
      const {draft,context,series}=await this.draftRow(tx,company,capability.draftId,actor,true);
      const attempt=await this.readAttempt(tx,op,companyId,actor.sub,true);
      if(!attempt||attempt.draftId!==draft.id) throw managementMissing();
      if(attempt.state!=='FROZEN'||attempt.generation!==capability.generation) {
        await revalidateManagementActor(request,'ISSUE');
        return attemptProjection(attempt);
      }
      if(draft.state!=='CONFIRMING'||draft.activeAttemptId!==op||draft.revision!==attempt.draftRevision+1
        ||counterId!==draft.seriesCounterId||hash(attempt.frozenInput)!==hash(frozen.frozenInput)) {
        throw managementConflict('GRE_MANAGEMENT_ATTEMPT_CHANGED','El intento necesita conciliación.');
      }
      // A frozen attempt already passed the admission rule in effect when it was reviewed.
      const review=this.makeReview({...draft,state:'EDITABLE',revision:attempt.draftRevision},context,series,await this.reviewPin(tx,draft,request,true),true);
      if(review.reviewSha256!==attempt.frozenInput.reviewSha256) throw managementRevisionConflict();
      const issued=await this.owner.issueInTransaction(tx,attempt.frozenInput.input,op,{userId:actor.sub,scope:actor.scope},
        undefined,{draftId:draft.id,generation:attempt.generation});
      if(issued.deduplicated) throw managementIdempotencyConflict();
      const receipt:GreReservationReceipt={documentId:issued.documentId,eventId:issued.eventId,deduplicated:false};
      const result=(await tx.$queryRawUnsafe<AttemptRow[]>(
        'UPDATE "ProductionGuidesDraftAttempt" SET state=\'RESERVED\',revision=revision+1,"documentId"=$3::uuid,receipt=$4::jsonb,"updatedAt"=clock_timestamp() WHERE "operationId"=$1::uuid AND generation=$2 AND state=\'FROZEN\' RETURNING *',
        op,attempt.generation,receipt.documentId,JSON.stringify(receipt),
      ))[0];
      if(!result) throw managementRevisionConflict();
      await this.transition(tx,draft,'RESERVED',op,'CONFIRM',{attemptId:op,documentId:receipt.documentId});
      await revalidateManagementActor(request,'ISSUE');
      return attemptProjection(result);
    },true);
  }

  async confirm(companyId:number,id:string,raw:unknown,request:GreManagementRequest) {
    const frozen=await this.freeze(companyId,id,raw,request);
    if(!frozen.execute) return frozen.attempt;
    try {
      return await this.execute(companyId,frozen.attempt,request);
    } catch {
      // The result of a failed or disconnected write is only determined by persisted state.
      return this.attempt(companyId,frozen.attempt.operationId,request,'ISSUE');
    }
  }

  async attempt(companyId:number,op:string,request:GreManagementRequest,access:'VIEW'|'ISSUE'='VIEW') {
    managementUuid(op,'operationId');
    await requireManagementStorage(this.db);
    const {actor,company}=await this.actorCompany(this.db,companyId,request,access);
    const attempt=await this.readAttempt(this.db,op,companyId,actor.sub);
    if(!attempt) throw managementMissing();
    await this.draftRow(this.db,company,attempt.draftId,actor);
    await revalidateManagementActor(request,access);
    return attemptProjection(attempt);
  }

  async reconcile(companyId:number,id:string,raw:unknown,request:GreManagementRequest) {
    managementUuid(id,'operationId');
    const fields=greManagementFields(raw,['operationId','action','confirmed','reason'],['expectedRevision','draftId','expectedDraftRevision']);
    if(!Object.hasOwn(fields,'expectedRevision')) return this.fenceAbsent(companyId,id,raw,request);
    const row=greManagementFields(raw,['operationId','expectedRevision','action','confirmed','reason']);
    const op=managementUuid(row.operationId,'operationId'),expectedRevision=managementRevision(row.expectedRevision);
    if(row.action!=='FENCE_NO_RESERVATION'||op===id) invalidGreManagement('action');
    confirmManagement(row.confirmed);
    const reason=managementText(row.reason,'reason',500,5);
    managementActor(request,'ISSUE');
    return withGreManagementTx(this.db,async tx=>{
      for(const key of [op,id].sort()) await managementLockOperation(tx,key);
      await requireManagementStorage(tx);
      const {actor,company}=await this.actorCompany(tx,companyId,request,'ISSUE',true);
      const prior=await getGreCommand(tx,op);
      this.checkPriorTarget(prior,company,actor,'FENCE_NO_RESERVATION',id);
      const peek=await this.readAttempt(tx,id,companyId,actor.sub);
      if(!peek) throw managementMissing();
      const {draft,context}=await this.draftRow(tx,company,peek.draftId,actor,true);
      const attempt=await this.readAttempt(tx,id,companyId,actor.sub,true);
      if(!attempt||attempt.draftId!==draft.id) throw managementMissing();
      const action='FENCE_NO_RESERVATION';
      const requestSha256=managementRequestHash(action,context,actor.sub,id,row);
      if(prior) {
        const receipt=assertCommandMatches(prior,context,actor.sub,requestSha256);
        await revalidateManagementActor(request,'ISSUE');
        return receipt;
      }
      await assertUnreservedOperation(tx,op);
      const reserve=(await tx.$queryRawUnsafe<{documentId:string}[]>('SELECT "documentId" FROM "ProductionGuidesReservation" WHERE "operationId"=$1::uuid',id))[0];
      if(reserve) {
        if(attempt.state!=='RESERVED'||attempt.documentId!==reserve.documentId||!attempt.receipt) throw managementIdempotencyConflict();
        const receipt=await insertGreCommand(tx,{context,actorId:actor.sub,operationId:op,action,targetId:id,requestSha256,
          result:{draftId:draft.id,revision:draft.revision,state:'RESERVED',attemptId:id,receipt:attempt.receipt,reason}});
        await revalidateManagementActor(request,'ISSUE');
        return receipt;
      }
      if(attempt.revision!==expectedRevision||attempt.state!=='FROZEN'||draft.state!=='CONFIRMING'||draft.activeAttemptId!==id) {
        throw managementRevisionConflict();
      }
      const result=await insertGreCommand(tx,{context,actorId:actor.sub,operationId:op,action,targetId:id,requestSha256,
        result:{draftId:draft.id,revision:draft.revision+1,state:'NO_RESERVATION_FENCED',attemptId:id,reason}});
      const fenced=await tx.$executeRawUnsafe(
        'UPDATE "ProductionGuidesDraftAttempt" SET state=\'NOT_RESERVED\',generation=generation+1,revision=revision+1,"failureCode"=\'NO_RESERVATION_FENCED\',"updatedAt"=clock_timestamp() WHERE "operationId"=$1::uuid AND revision=$2 AND state=\'FROZEN\'',
        id,expectedRevision,
      );
      if(fenced!==1) throw managementRevisionConflict();
      await this.transition(tx,draft,'EDITABLE',op,action);
      await revalidateManagementActor(request,'ISSUE');
      return result;
    });
  }

  private async fenceAbsent(companyId:number,originalOp:string,raw:unknown,request:GreManagementRequest) {
    const row=greManagementFields(raw,['operationId','action','confirmed','reason','draftId','expectedDraftRevision']);
    const operationId=managementUuid(row.operationId,'operationId'),draftId=managementUuid(row.draftId,'draftId');
    const revision=managementRevision(row.expectedDraftRevision),reason=managementText(row.reason,'reason',500,5);
    const action='FENCE_NO_RESERVATION';
    if(row.action!==action||operationId===originalOp) invalidGreManagement('action');
    confirmManagement(row.confirmed);
    return withGreManagementTx(this.db,async tx=>{
      for(const key of [operationId,originalOp].sort()) await managementLockOperation(tx,key);
      await requireManagementStorage(tx);
      const {actor,company}=await this.actorCompany(tx,companyId,request,'ISSUE',true);
      const prior=await getGreCommand(tx,operationId);
      this.checkPriorTarget(prior,company,actor,action,draftId);
      const {draft,context}=await this.draftRow(tx,company,draftId,actor,true);
      const requestSha256=managementRequestHash(action,context,actor.sub,originalOp,row);
      if(prior) {
        const receipt=assertCommandMatches(prior,context,actor.sub,requestSha256);
        await revalidateManagementActor(request,'ISSUE');
        return receipt;
      }
      await assertUnreservedOperation(tx,operationId);
      const collision=(await tx.$queryRawUnsafe<{occupied:boolean}[]>(
        'SELECT EXISTS(SELECT 1 FROM "ProductionGuidesManagementCommand" WHERE "operationId"=$1::uuid UNION ALL SELECT 1 FROM "ProductionGuidesDraftAttempt" WHERE "operationId"=$1::uuid UNION ALL SELECT 1 FROM "ProductionGuidesReservation" WHERE "operationId"=$1::uuid) AS occupied',originalOp,
      ))[0];
      if(collision?.occupied) throw managementConflict('GRE_MANAGEMENT_OPERATION_PRESENT','Ya existe actividad para la confirmación. Consulte su resultado antes de conciliar.');
      if(draft.state!=='EDITABLE'||draft.revision!==revision) throw managementRevisionConflict();
      const result:GreFenceResult={draftId,revision:revision+1,state:'NO_RESERVATION_FENCED',fencedOperationId:originalOp,reason};
      const common={context,actorId:actor.sub,action,targetId:draftId,result} as const;
      await insertGreCommand(tx,{...common,operationId:originalOp,requestSha256:hash({markerFor:operationId,requestSha256})});
      const receipt=await insertGreCommand(tx,{...common,operationId,requestSha256});
      await this.transition(tx,draft,'EDITABLE',operationId,action);
      await revalidateManagementActor(request,'ISSUE');
      return receipt;
    });
  }

  async recoverDraftCommand(companyId:number,op:string,request:GreManagementRequest):Promise<GreManagementReceipt|GreDraftAttempt> {
    managementUuid(op,'operationId');
    await requireManagementStorage(this.db);
    const {actor,company}=await this.actorCompany(this.db,companyId,request,'VIEW');
    const stored=await getGreCommand(this.db,op);
    if(!stored||stored.companyId!==companyId||stored.issuerRuc!==company.issuerRuc||stored.actorId!==actor.sub) throw managementMissing();
    const receipt=managementReceipt(stored);
    if(stored.action==='CONFIRM') return this.attempt(companyId,op,request);
    if(!draftActions.some(action=>action===stored.action)||!('draftId' in receipt.result)) throw managementMissing();
    await this.draftRow(this.db,company,receipt.result.draftId,actor);
    await revalidateManagementActor(request,'VIEW');
    return receipt;
  }
}

const SELECT_DRAFT_PAGE=`SELECT d.* FROM "ProductionGuidesOperationDraft" d
  JOIN "EmissionPoint" p ON p.id=d."pointId" AND p."branchId"=d."branchId" AND p."companyId"=d."companyId"
  WHERE d."companyId"=$1 AND d."issuerRuc"=$2 AND d."actorId"=$3::uuid
  AND ($4::text IS NULL OR d.state=$4) AND ($5::uuid IS NULL OR d."pointId"=$5::uuid)
  AND ($6::uuid IS NULL OR d.id>$6::uuid)
  AND ($7::boolean OR (d."branchId"::text=ANY($8::text[]) AND d."pointId"::text=ANY($9::text[]) AND (d."seriesCounterId" IS NULL OR d."seriesCounterId"::text=ANY($10::text[]))))
  ORDER BY d.id LIMIT 51`;
