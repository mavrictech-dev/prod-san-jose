import {
  ConflictException, ForbiddenException, HttpException, NotFoundException,
  ServiceUnavailableException, UnauthorizedException,
} from '@nestjs/common';
import {
  allowsResource, GRE_MANAGEMENT_VERSION, PermissionCodes, validScope,
  type AccessTokenClaims, type GreManagementAction, type GreManagementCommandResult, type GreManagementReceipt,
  type PermissionCode,
} from '@factuez/contracts';
import {productionGuidesHash as hash} from '@factuez/sunat-core/dist/production-guides';
import {fiscalRuc} from '@factuez/sunat-core/dist/fiscal-note';
import type {AuthenticatedRequest} from './auth/jwt-permission.guard';
import type {ProductionGuidesBillingDb,ProductionGuidesRaw} from './production-guides-owner';
import {managementUuid} from './gre-management-validation';

export type GreManagementRequest = AuthenticatedRequest;
export type GreManagementIdentity = AccessTokenClaims & {kind?:string;actorKind?:string;createdByActor?:{kind?:string}};
export type GreManagementAccess = 'VIEW'|'ISSUE'|'CORRECT'|'ADMIN'|'REPLACE';
const permissions:Record<GreManagementAccess,readonly PermissionCode[]>={
  VIEW:[PermissionCodes.DOCUMENT_VIEW],
  ISSUE:[PermissionCodes.DOCUMENT_ISSUE],
  CORRECT:[PermissionCodes.DOCUMENT_VIEW,PermissionCodes.DOCUMENT_ISSUE],
  ADMIN:[PermissionCodes.SUNAT_CONFIGURE],
  REPLACE:[PermissionCodes.SUNAT_CONFIGURE,PermissionCodes.DOCUMENT_ISSUE],
};

function checkActor(raw:unknown,access:GreManagementAccess):GreManagementIdentity {
  const user=raw as GreManagementIdentity|undefined;
  if(!user||!Array.isArray(user.roles)||!Array.isArray(user.permissions)||!validScope(user.scope,user.roles)
    ||!Number.isSafeInteger(user.authVersion)||user.kind==='SERVICE'||user.actorKind==='SERVICE'||user.createdByActor?.kind==='SERVICE'
    ||!permissions[access].every(p=>user.permissions.includes(p))
    ||((access==='ADMIN'||access==='REPLACE')&&(user.scope.kind!=='GLOBAL'||!user.roles.includes('ADMIN')))) {
    throw new ForbiddenException({code:'GRE_MANAGEMENT_PERMISSION_REQUIRED',message:'Se requiere acceso humano vigente para esta operación GRE.'});
  }
  managementUuid(user.sub,'actorId');
  return user;
}

export function managementActor(request:GreManagementRequest,access:GreManagementAccess) {
  return checkActor(request.user,access);
}

export async function revalidateManagementActor(request:GreManagementRequest,access:GreManagementAccess) {
  const original=managementActor(request,access);
  const authorization=request.headers.authorization;
  if(typeof authorization!=='string'||!(/^Bearer [A-Za-z0-9_.-]{1,8192}$/i).test(authorization)) {
    throw new UnauthorizedException('Se requiere una sesión vigente.');
  }
  let response:Response;
  try {
    response=await fetch((process.env.IDENTITY_INTERNAL_URL??'http://identity-service:3001')+'/api/v1/auth/me',{
      headers:{Authorization:authorization,'Cache-Control':'no-store'},signal:AbortSignal.timeout(4000),
    });
  } catch {
    throw new ServiceUnavailableException('No se pudo verificar el acceso en Identity.');
  }
  if(response.status===401||response.status===403) throw new UnauthorizedException('Su acceso cambió. Inicie sesión nuevamente.');
  if(!response.ok) throw new ServiceUnavailableException('Identity no está disponible.');
  let current:unknown;
  try {current=await response.json();} catch {throw new ServiceUnavailableException('Identity no está disponible.');}
  const live=checkActor(current,access);
  if(live.sub!==original.sub||live.authVersion!==original.authVersion||hash(live.scope)!==hash(original.scope)) {
    throw new UnauthorizedException('Su acceso cambió. Inicie sesión nuevamente.');
  }
  return live;
}

export function managementMissing() {
  return new NotFoundException({code:'GRE_MANAGEMENT_NOT_FOUND',message:'El recurso no existe en este ámbito.'});
}
export function managementConflict(code:string,message:string) {
  return new ConflictException({code,message});
}
export function managementRevisionConflict() {
  return managementConflict('GRE_MANAGEMENT_REVISION_CONFLICT','La revisión cambió. Conserve sus cambios y vuelva a consultar.');
}
export function managementIdempotencyConflict() {
  return managementConflict('GRE_MANAGEMENT_IDEMPOTENCY_CONFLICT','El identificador corresponde a otra operación. Consulte el resultado de la operación original.');
}

export type ManagementCompany={companyId:number;issuerRuc:string;legalName:string;companyActive:boolean;companyRevision:number};
type ManagementPoint={pointId:string;branchId:string;establishmentCode:string|null;pointActive:boolean;branchActive:boolean;pointRevision:number;branchRevision:number};
export type ManagementContext=ManagementCompany&ManagementPoint;
export type ManagementSeries={seriesCounterId:string;series:string;seriesRevision:number;active:boolean;environment:string};
export type StoredGreCommand={operationId:string;companyId:number;issuerRuc:string;actorId:string;action:GreManagementAction;targetId:string;
  requestSha256:string;receiptSha256:string;receipt:GreManagementReceipt;createdAt:Date};

export async function managementCompany(db:ProductionGuidesRaw,companyId:number,lock=false):Promise<ManagementCompany> {
  const company=(await db.$queryRawUnsafe<ManagementCompany[]>(
    'SELECT id AS "companyId",ruc AS "issuerRuc","legalName",active AS "companyActive","configVersion" AS "companyRevision" FROM "CompanySettings" WHERE id=$1'+(lock?' FOR SHARE':''),
    companyId,
  ))[0];
  if(!company) throw managementMissing();
  try {fiscalRuc(company.issuerRuc,'issuerRuc');} catch {throw managementMissing();}
  return company;
}

export async function managementPoint(db:ProductionGuidesRaw,company:ManagementCompany,pointId:string,actor:GreManagementIdentity,lock=false):Promise<ManagementContext> {
  const sql='SELECT id AS "pointId","branchId",active AS "pointActive","masterRevision" AS "pointRevision" FROM "EmissionPoint" WHERE id=$1::uuid AND "companyId"=$2';
  const first=(await db.$queryRawUnsafe<Pick<ManagementPoint,'pointId'|'branchId'|'pointActive'|'pointRevision'>[]>(sql,pointId,company.companyId))[0];
  if(!first?.branchId||!allowsResource(actor.scope,first.branchId,pointId)) throw managementMissing();
  const branch=(await db.$queryRawUnsafe<Pick<ManagementPoint,'establishmentCode'|'branchActive'|'branchRevision'>[]>(
    'SELECT "establishmentCode",active AS "branchActive","masterRevision" AS "branchRevision" FROM "Branch" WHERE id=$1::uuid AND "companyId"=$2'+(lock?' FOR SHARE':''),
    first.branchId,company.companyId,
  ))[0];
  const point=lock?(await db.$queryRawUnsafe<typeof first[]>(sql+' FOR SHARE',pointId,company.companyId))[0]:first;
  if(!branch||!point||point.branchId!==first.branchId) throw managementMissing();
  return {...company,...branch,...point};
}

export async function managementSeries(db:ProductionGuidesRaw,context:ManagementContext,seriesId:string|null,actor:GreManagementIdentity):Promise<ManagementSeries|null> {
  if(!seriesId) return null;
  if(!allowsResource(actor.scope,context.branchId,context.pointId,seriesId)) throw managementMissing();
  const series=(await db.$queryRawUnsafe<ManagementSeries[]>(
    'SELECT id AS "seriesCounterId",series,"masterRevision" AS "seriesRevision",active,environment::text AS environment FROM "SeriesCounter" WHERE id=$1::uuid AND "companyId"=$2 AND "emissionPointId"=$3::uuid AND "documentType"=\'DESPATCH_ADVICE\'',
    seriesId,context.companyId,context.pointId,
  ))[0];
  if(!series) throw managementMissing();
  return series;
}

export async function requireManagementStorage(db:ProductionGuidesRaw) {
  const state=(await db.$queryRawUnsafe<{ready:boolean}[]>(
    'SELECT to_regclass(\'"ProductionGuidesManagementCommand"\') IS NOT NULL AS ready',
  ))[0];
  if(!state?.ready) throw new ServiceUnavailableException({code:'GRE_MANAGEMENT_STORAGE_PENDING',message:'La gestión GRE requiere actualizar el esquema de Billing.'});
}

export async function managementLockOperation(db:ProductionGuidesRaw,operationId:string) {
  await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtextextended($1,0))','production-guides-operation:'+operationId);
}

export async function getGreCommand(db:ProductionGuidesRaw,id:string):Promise<StoredGreCommand|undefined> {
  return (await db.$queryRawUnsafe<StoredGreCommand[]>(
    'SELECT * FROM "ProductionGuidesManagementCommand" WHERE "operationId"=$1::uuid',id,
  ))[0];
}

export async function assertUnreservedOperation(db:ProductionGuidesRaw,id:string) {
  const reservation=(await db.$queryRawUnsafe<{documentId:string}[]>(
    'SELECT "documentId" FROM "ProductionGuidesReservation" WHERE "operationId"=$1::uuid',id,
  ))[0];
  if(reservation) throw managementIdempotencyConflict();
}

export function managementReceipt(command:StoredGreCommand) {
  if(hash(command.receipt)!==command.receiptSha256||command.receipt.operationId!==command.operationId||command.receipt.action!==command.action||
    command.receipt.targetId!==command.targetId||command.receipt.actorId!==command.actorId||command.receipt.companyId!==command.companyId) {
    throw managementConflict('GRE_MANAGEMENT_RECEIPT_REVIEW','El recibo necesita revisión.');
  }
  return command.receipt;
}

export function managementRequestHash(action:GreManagementAction,context:ManagementContext,actorId:string,targetId:string,input:unknown) {
  return hash({action,targetId,input,actorId,companyId:context.companyId,issuerRuc:context.issuerRuc,branchId:context.branchId,pointId:context.pointId});
}

export async function insertGreCommand(db:ProductionGuidesRaw,opts:GreManagementCommandResult & {context:Pick<ManagementCompany,'companyId'|'issuerRuc'>;
  actorId:string;operationId:string;targetId:string;requestSha256:string}) {
  const date=(await db.$queryRawUnsafe<{now:Date}[]>('SELECT clock_timestamp() AS now'))[0].now;
  const receipt={
    version:GRE_MANAGEMENT_VERSION,operationId:opts.operationId,action:opts.action,companyId:opts.context.companyId,
    targetId:opts.targetId,actorId:opts.actorId,revision:opts.result.revision,createdAt:date.toISOString(),result:opts.result,
  } as GreManagementReceipt;
  await db.$executeRawUnsafe(
    'INSERT INTO "ProductionGuidesManagementCommand" ("operationId","companyId","issuerRuc","actorId",action,"targetId","requestSha256","receiptSha256",receipt,"createdAt") VALUES ($1::uuid,$2,$3,$4::uuid,$5,$6::uuid,$7,$8,$9::jsonb,$10::timestamptz)',
    opts.operationId,opts.context.companyId,opts.context.issuerRuc,opts.actorId,opts.action,opts.targetId,opts.requestSha256,hash(receipt),JSON.stringify(receipt),receipt.createdAt,
  );
  return receipt;
}

export function assertCommandMatches(command:StoredGreCommand,context:ManagementCompany,actorId:string,requestSha256:string) {
  if(command.companyId!==context.companyId||command.issuerRuc!==context.issuerRuc||command.actorId!==actorId||command.requestSha256!==requestSha256) {
    throw managementIdempotencyConflict();
  }
  return managementReceipt(command);
}

export async function withGreManagementTx<T>(db:ProductionGuidesBillingDb,work:(tx:ProductionGuidesRaw)=>Promise<T>,execute=false):Promise<T> {
  try {
    return await db.$transaction(async tx=>{
      await tx.$queryRawUnsafe('SELECT set_config(\'lock_timeout\',\'2s\',true),set_config(\'statement_timeout\',$1,true)',execute?'27s':'12s');
      return work(tx);
    },{maxWait:3000,timeout:execute?30000:15000});
  } catch(error) {
    if(error instanceof HttpException) throw error;
    const e=error as {code?:string;meta?:{code?:string;driverAdapterError?:{cause?:{originalCode?:string}}}};
    const state=e?.meta?.code??e?.meta?.driverAdapterError?.cause?.originalCode??e?.code;
    if(['23505','23503','55P03','57014','40P01','40001','P2002','P2003','P2034','P2028'].includes(state??'')) {
      throw managementConflict('GRE_MANAGEMENT_CONCURRENT','La operación requiere conciliación. Consulte el estado antes de intentar otra acción.');
    }
    throw error;
  }
}
