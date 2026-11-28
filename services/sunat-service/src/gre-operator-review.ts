import {ConflictException} from '@nestjs/common';
import type {GreOperatorReview,HydrocarbonApproval} from '@factuez/contracts';
import {productionGuidesHash as hash} from '@factuez/sunat-core/dist/production-guides';
/** Only server-owned, append-only preparation history can attest an approval. */
export async function operatorReviewsForCatalogue(tx:any,companyId:number,ruc:string,approvals:HydrocarbonApproval[]):Promise<GreOperatorReview[]>{
 const attested=approvals.filter(a=>a.reviewMethod==='OPERATOR_ATTESTED_V1');if(!attested.length)return [];
 await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtextextended($1,0))','gre-administration:'+ruc);
 const row=(await tx.$queryRawUnsafe('SELECT revision,payload,"payloadSha256" FROM "ProductionGuidesAdministrationDraft" WHERE "companyId"=$1 AND "issuerRuc"=$2 ORDER BY revision DESC LIMIT 1',companyId,ruc))[0];
 if(!row||hash(row.payload)!==row.payloadSha256)throw new ConflictException('Guarde y confirme la revision declarada desde Habilitaciones');
 return attested.map(value=>{
  const a=row.payload.draft.approvals.find((a:any)=>a.active&&hash(a.value)===hash(value));
  const b=a&&row.payload.bindings.approvals.find((b:any)=>b.id===a.id&&b.reviewId===a.reviewId);
  if(!a||!b)throw new ConflictException('La revision declarada requiere revisar nuevamente sus vinculos');
  const route=row.payload.draft.routes.find((r:any)=>r.id===a.routeId);
  const vehicle=a.vehicleId===null?null:row.payload.draft.vehicles.find((v:any)=>v.id===a.vehicleId);
  if(route?.active!==true||(a.vehicleId!==null&&vehicle?.active!==true))throw new ConflictException('La revision declarada requiere una ruta y, cuando corresponda, un vehiculo activos');
  const refs={route,vehicle};
  if(b.sha256!==hash(refs)||b.approvalSha256!==hash(value)||typeof b.reviewedBy!=='string'||!Number.isSafeInteger(b.administrationRevision)||b.administrationRevision<1||!Number.isFinite(Date.parse(b.reviewedAt)))throw new ConflictException('La revision declarada requiere revisar nuevamente sus vinculos');
  return {id:b.id,reviewId:b.reviewId,approvalSha256:b.approvalSha256,reviewedBy:b.reviewedBy,reviewedAt:b.reviewedAt,administrationRevision:b.administrationRevision};
 });
}
