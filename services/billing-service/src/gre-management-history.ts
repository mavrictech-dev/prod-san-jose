import {randomUUID} from 'node:crypto';
import {ServiceUnavailableException} from '@nestjs/common';
import {
  allowsResource, GRE_HISTORY_CHUNK_BYTES,GRE_HISTORY_KINDS,GRE_HISTORY_LIFETIME_MS,GRE_HISTORY_READ_VERSION,GRE_MANAGEMENT_VERSION,
  type GreDocumentSummary,type GreHistoryCapability,type GreHistoryKind,type GreManagementPage,type ProductionGuidesIssued,
  type ProductionGuidesResult,type ProductionGuidesStatusEvent,
} from '@factuez/contracts';
import {validateGreHistoryEvent,verifyGreHistoryChunk,verifyGreHistoryResult} from '@factuez/sunat-core/dist/gre-history';
import {
  productionGuidesBytesHash as bytesHash,productionGuidesHash as hash,validateProductionGuidesResult,
} from '@factuez/sunat-core/dist/production-guides';
import {ProductionGuidesOwner,type ProductionGuidesBillingDb,type ProductionGuidesRaw} from './production-guides-owner';
import {
  managementActor,managementCompany,managementConflict,managementMissing,managementPoint,managementSeries,
  requireManagementStorage,revalidateManagementActor,
  type GreManagementAccess,type GreManagementIdentity,type GreManagementRequest,type ManagementContext,
} from './gre-management-store';
import {invalidGreManagement,managementQuery,managementUuid} from './gre-management-validation';

type HistoricRow={
  documentId:string;operationId:string;eventId:string;actorId:string;event:ProductionGuidesIssued;snapshotSha256:string;
  state:ProductionGuidesResult['state'];revision:number;statusEvent:ProductionGuidesStatusEvent|null;
  companyId:number;pointId:string;seriesCounterId:string;branchId:string;fullNumber:string;issueDate:Date;
  customerLegalName:string;immutableSnapshot:unknown;series:string;number:string;issuerRuc:string;
};
export type HistoricGuide={row:HistoricRow;summary:GreDocumentSummary;context:ManagementContext};
const projection=(r:HistoricRow):GreDocumentSummary=>({
  documentId:r.documentId,operationId:r.operationId,fullNumber:r.fullNumber,issueDate:r.issueDate.toISOString(),
  customerLegalName:r.customerLegalName,branchId:r.branchId,pointId:r.pointId,seriesCounterId:r.seriesCounterId,
  state:r.state,revision:r.revision,
});
const damaged=()=>managementConflict('GRE_HISTORY_ORIGINAL_REVIEW','El registro original requiere verificación. Vuelva a consultar la guía.');
function historicReadUnavailable() {
  return new ServiceUnavailableException({code:'GRE_HISTORY_UNAVAILABLE',message:'No se pudo verificar el original en el propietario GRE. Vuelva a consultar.'});
}

export class GreManagementHistory {
  constructor(private readonly db:ProductionGuidesBillingDb,private readonly owner:ProductionGuidesOwner) {}

  private verifyRow(row:HistoricRow) {
    const runtime=this.owner.historicalRuntime();
    try {
      const snapshot=validateGreHistoryEvent(row.event,runtime.ownerVerifier),s=snapshot.scope;
      if(snapshot.documentId!==row.documentId||snapshot.operationId!==row.operationId||row.event.eventId!==row.eventId||
        snapshot.actorId!==row.actorId||s.companyId!==row.companyId||s.issuerRuc!==row.issuerRuc||s.branchId!==row.branchId||
        s.pointId!==row.pointId||s.seriesCounterId!==row.seriesCounterId||hash(row.immutableSnapshot)!==row.snapshotSha256||
        row.event.snapshotSha256!==row.snapshotSha256||snapshot.series!==row.series||snapshot.number!==row.number||
        row.fullNumber!==row.series+'-'+row.number) throw damaged();
      if(row.revision===0) {
        if(row.state!=='RESERVED'||row.statusEvent!==null) throw damaged();
      } else {
        if(!row.statusEvent) throw damaged();
        const {seal,...data}=row.statusEvent;
        const result=validateProductionGuidesResult(data.result);
        if(data.eventType!=='sunat.production-guides.status.v1'||!runtime.statusVerifier.verify(data,seal,'STATUS')||
           result.documentId!==row.documentId||result.snapshotSha256!==row.snapshotSha256||
           result.state!==row.state||result.revision!==row.revision) throw damaged();
      }
      return projection(row);
    } catch {throw damaged();}
  }

  async load(tx:ProductionGuidesRaw,companyId:number,id:string,actor:GreManagementIdentity,lock=false):Promise<HistoricGuide> {
    managementUuid(id,'documentId');
    const company=await managementCompany(tx,companyId,lock);
    const where=' AND r."documentId"=$3::uuid';
    const get=(locked:boolean)=>tx.$queryRawUnsafe<HistoricRow[]>(BASE_SQL+where+(locked?' FOR SHARE OF r':''),
      companyId,company.issuerRuc,id,
    );
    const first=(await get(false))[0];
    if(!first||!allowsResource(actor.scope,first.branchId,first.pointId,first.seriesCounterId)) throw managementMissing();
    const context=await managementPoint(tx,company,first.pointId,actor,lock);
    if(context.branchId!==first.branchId) throw managementMissing();
    await managementSeries(tx,context,first.seriesCounterId,actor);
    const row=lock?(await get(true))[0]:first;
    if(!row||row.branchId!==context.branchId||row.seriesCounterId!==first.seriesCounterId||row.pointId!==first.pointId) throw managementMissing();
    return {row,summary:this.verifyRow(row),context};
  }

  async list(raw:unknown,request:GreManagementRequest):Promise<GreManagementPage<GreDocumentSummary>> {
    const {companyId,raw:q}=managementQuery(raw,['pointId','cursor']),actor=managementActor(request,'VIEW');
    const pointId=q.pointId===undefined?null:managementUuid(q.pointId,'pointId');
    const cursor=q.cursor===undefined?null:managementUuid(q.cursor,'cursor');
    await requireManagementStorage(this.db);
    const company=await managementCompany(this.db,companyId);
    if(pointId) await managementPoint(this.db,company,pointId,actor);
    const scope=actor.scope.kind==='ASSIGNED'?actor.scope:null;
    const rows=await this.db.$queryRawUnsafe<HistoricRow[]>(BASE_SQL+LIST_FILTER,
      companyId,company.issuerRuc,pointId,cursor,scope===null,scope?.branchIds??[],scope?.emissionPointIds??[],scope?.series??[],
    );
    const items=rows.slice(0,50).map(row=>this.verifyRow(row));
    await revalidateManagementActor(request,'VIEW');
    return {version:GRE_MANAGEMENT_VERSION,items,nextCursor:rows.length>50?rows[49].documentId:null};
  }

  private async readOwner(guide:HistoricGuide,request:GreManagementRequest,access:GreManagementAccess,kind:GreHistoryKind|null) {
    const actor=await revalidateManagementActor(request,access);
    const {event,snapshotSha256,documentId}=guide.row,s=event.snapshot.scope;
    if(!allowsResource(actor.scope,s.branchId,s.pointId,s.seriesCounterId)) throw managementMissing();
    const runtime=this.owner.historicalRuntime(),now=Date.now();
    const unsigned:Omit<GreHistoryCapability,'seal'>={
      version:GRE_HISTORY_READ_VERSION,requestId:randomUUID(),actorId:actor.sub,authVersion:actor.authVersion,
      companyId:s.companyId,issuerRuc:s.issuerRuc,branchId:s.branchId,pointId:s.pointId,seriesCounterId:s.seriesCounterId,
      documentId,snapshotSha256,eventSha256:hash(event),action:kind===null?'STATUS':kind==='pdf'?'PDF':'ARTIFACT',kind,
      issuedAt:new Date(now).toISOString(),expiresAt:new Date(now+GRE_HISTORY_LIFETIME_MS).toISOString(),
    };
    const capability={...unsigned,seal:runtime.signer.sign(unsigned,'HISTORY_READ')};
    try {
      const result=verifyGreHistoryResult(await runtime.historyRead({event,capability}),capability,runtime.statusVerifier);
      return {result,capability,runtime};
    } catch {throw historicReadUnavailable();}
  }

  async status(guide:HistoricGuide,request:GreManagementRequest,access:GreManagementAccess='VIEW') {
    return (await this.readOwner(guide,request,access,null)).result;
  }

  async detail(companyId:number,id:string,request:GreManagementRequest) {
    const actor=managementActor(request,'VIEW');
    await requireManagementStorage(this.db);
    const guide=await this.load(this.db,companyId,id,actor);
    const proof=await this.status(guide,request);
    const remote=proof.result;
    if(remote==='OWNER_JOB_PENDING'&&guide.row.revision!==0||remote!=='OWNER_JOB_PENDING'&&remote.revision<guide.row.revision) throw damaged();
    const fiscal=remote==='OWNER_JOB_PENDING'?null:remote;
    const diagnostic=!fiscal?'OWNER_JOB_PENDING':fiscal.state==='REJECTED'&&!proof.rejectionEvidence?'REJECTION_EVIDENCE_UNAVAILABLE':null;
    const stream=(await this.db.$queryRawUnsafe<{revision:number;snapshotSha256:string}[]>(
      'SELECT revision,"snapshotSha256" FROM "ProductionGuidesManagementStream" WHERE "documentId"=$1::uuid AND "companyId"=$2 AND "issuerRuc"=$3',
      id,companyId,guide.context.issuerRuc,
    ))[0];
    if(stream&&stream.snapshotSha256!==guide.row.snapshotSha256) throw damaged();
    await this.load(this.db,companyId,id,await revalidateManagementActor(request,'VIEW'));
    return {
      version:GRE_MANAGEMENT_VERSION,document:guide.summary,snapshot:guide.row.event.snapshot,
      fiscal,diagnostic,rejectionEvidence:proof.rejectionEvidence,artifacts:proof.artifacts,
      managementRevision:stream?.revision??0,
    };
  }

  async download(companyId:number,id:string,kind:GreHistoryKind,request:GreManagementRequest) {
    if(!GRE_HISTORY_KINDS.includes(kind)) invalidGreManagement('kind');
    const actor=managementActor(request,'VIEW');
    await requireManagementStorage(this.db);
    const guide=await this.load(this.db,companyId,id,actor);
    const {result,capability,runtime}=await this.readOwner(guide,request,'VIEW',kind);
    const manifest=result.artifacts.length===1?result.artifacts[0]:undefined;
    if(!manifest||manifest.kind!==kind) throw managementMissing();
    const original=Buffer.allocUnsafe(manifest.size);
    try {
      const block=GRE_HISTORY_CHUNK_BYTES;
      for(let base=0;base<manifest.size;base+=4*block) {
        const offsets=[base,base+block,base+2*block,base+3*block].filter(offset=>offset<manifest.size);
        await Promise.all(offsets.map(async offset=>{
          const raw=await runtime.historyChunk({event:guide.row.event,capability,kind,offset});
          const bytes=verifyGreHistoryChunk(raw,capability,manifest,offset,runtime.statusVerifier);
          bytes.copy(original,offset);
        }));
      }
      if(bytesHash(original)!==manifest.sha256) throw Error();
    } catch {throw historicReadUnavailable();}
    await this.load(this.db,companyId,id,await revalidateManagementActor(request,'VIEW'));
    return {...manifest,bytes:original};
  }
}

const BASE_SQL=`SELECT r."documentId",r."operationId",r."eventId",r."actorId",r."event",r."snapshotSha256",r.state,r.revision,
  status.event AS "statusEvent",d."companyId",d."emissionPointId" AS "pointId",d."seriesCounterId",p."branchId",d."fullNumber",d."issueDate",
  d."customerLegalName",d."immutableSnapshot",d.series,d.number::text,c.ruc AS "issuerRuc"
  FROM "ProductionGuidesReservation" r JOIN "Document" d ON d.id=r."documentId"
  JOIN "CompanySettings" c ON c.id=d."companyId"
  JOIN "EmissionPoint" p ON p.id=d."emissionPointId" AND p."companyId"=d."companyId"
  JOIN "SeriesCounter" s ON s.id=d."seriesCounterId" AND s."emissionPointId"=p.id AND s."companyId"=c.id
  LEFT JOIN "ProductionGuidesOwnerStatus" status ON status."documentId"=r."documentId" AND status.revision=r.revision
  WHERE d."companyId"=$1 AND c.ruc=$2 AND d.type='DESPATCH_ADVICE' AND d."originSystem"='PRODUCTION_GUIDES'
  AND r.event->'snapshot'->'scope'->>'issuerRuc'=c.ruc AND r.event->'snapshot'->'scope'->>'branchId'=p."branchId"::text`;
const LIST_FILTER=` AND ($3::uuid IS NULL OR p.id=$3::uuid) AND ($4::uuid IS NULL OR r."documentId">$4::uuid)
  AND ($5::boolean OR (p."branchId"::text=ANY($6::text[]) AND p.id::text=ANY($7::text[]) AND s.id::text=ANY($8::text[])))
  ORDER BY r."documentId" LIMIT 51`;
