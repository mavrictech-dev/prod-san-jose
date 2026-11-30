import {BadRequestException,ConflictException,ServiceUnavailableException,Injectable,ForbiddenException,Controller,UseGuards,Get,Put,Post,Param,Body,Req,Header} from '@nestjs/common';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {emptyGreAdministration,validateGreAdministration,GRE_APPROVAL_SPECIAL_GEOGRAPHY,type GreAdministrationDraft,type GreAdministrationStatus,type GreOperatorReview} from '@factuez/contracts';
import {HYDROCARBON_RULES,productionGuidesHash as hash,productionGuidesBytesHash,hydrocarbonRouteHash,HydrocarbonSpecialGeographyError,validateHydrocarbonApproval,validatePurchaseGuide09Route} from '@factuez/sunat-core/dist/production-guides';
import {fiscalRuc} from '@factuez/sunat-core/dist/fiscal-note';
import {officialGreRulesConfigured} from './production-guides-official-rules';
import {PrismaService} from './infrastructure/prisma.service';
import {FiscalConfigurationService} from './application/fiscal-configuration.service';
import {ProductionGuidesCatalogueAdmin,type GreCatalogueSource} from './production-guides-catalogue';
import {ConfigurationGuard,type ConfigurationRequest} from './auth/configuration.guard';
type Bindings={goods:{code:string;sha256:string}[];approvals:({id:string;reviewId:string;sha256:string}&Partial<Omit<GreOperatorReview,'id'|'reviewId'>>)[]};
type Stored={draft:GreAdministrationDraft;bindings:Bindings};
function exact(v:any,keys:string[]){if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!==keys.sort().join(','))throw new BadRequestException('Campos de preparación inválidos');}
function revision(v:any){if(!Number.isSafeInteger(v)||v<0)throw new BadRequestException('Revisión de preparación inválida');}
const strip=(r:any,keys:string[])=>Object.fromEntries(Object.entries(r).filter(([k])=>!keys.includes(k)));
@Injectable()
export class ProductionGuidesAdministration {
 constructor(private readonly db:PrismaService,private readonly fiscal:FiscalConfigurationService,private readonly catalogue:ProductionGuidesCatalogueAdmin,private readonly source:GreCatalogueSource){}
 private async owner(id:string,auth:string){const owner=await this.fiscal.status(id,'PRODUCTION',auth);try{fiscalRuc(owner.ruc,'issuerRuc');}catch{throw new BadRequestException('Seleccione un RUC empresarial valido para preparar GRE PRODUCTION');}return owner;}
 private async schema(){if(!(await this.db.$queryRawUnsafe<any[]>(`SELECT to_regclass('"ProductionGuidesAdministrationDraft"') IS NOT NULL AS ready`))[0]?.ready)throw new ServiceUnavailableException('Almacenamiento de preparación GRE pendiente: ejecute Update');}
 private async latest(db:any,ruc:string){return (await db.$queryRawUnsafe('SELECT "revision","companyId","payload","payloadSha256" FROM "ProductionGuidesAdministrationDraft" WHERE "issuerRuc"=$1 ORDER BY "revision" DESC LIMIT 1',ruc))[0];}
 private state(row:any,companyId:number):Stored{if(!row)return {draft:emptyGreAdministration(),bindings:{goods:[],approvals:[]}};if(row.companyId!==companyId||hash(row.payload)!==row.payloadSha256)throw new ConflictException('La preparación guardada requiere revisión del propietario');try{exact(row.payload,['draft','bindings']);validateGreAdministration(row.payload.draft);exact(row.payload.bindings,['goods','approvals']);if(!Array.isArray(row.payload.bindings.goods)||!Array.isArray(row.payload.bindings.approvals)||row.payload.bindings.goods.length>100||row.payload.bindings.approvals.length>100)throw Error();}catch{throw new ConflictException('La preparacion guardada no coincide con su version; requiere revision sin migracion automatica');}return row.payload;}
 private async published(db:any,companyId:number,ruc:string){return (await db.$queryRawUnsafe('SELECT revision,payload FROM "ProductionGuidesCatalogue" WHERE "issuerRuc"=$1 AND "companyId"=$2 ORDER BY revision DESC LIMIT 1',ruc,companyId))[0];}
 private async rules(){let verified=false;try{verified=productionGuidesBytesHash(await readFile(join(__dirname,'../assets/sunat/gre-rules-20261106.xlsx')))===HYDROCARBON_RULES.workbookSha256;}catch{}return {version:HYDROCARBON_RULES.version,url:HYDROCARBON_RULES.workbookUrl,sha256:HYDROCARBON_RULES.workbookSha256,verified};}
 private async boundedSource(scope:{companyId:number;issuerRuc:string}){let timer:ReturnType<typeof setTimeout>|undefined;try{return await Promise.race([this.source(scope),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('GRE_SOURCE_UNAVAILABLE')),3000);})]);}finally{clearTimeout(timer);}}
 async status(id:string,auth:string):Promise<GreAdministrationStatus>{
  const owner=await this.owner(id,auth);await this.schema();
  const row=await this.latest(this.db,owner.ruc),stored=this.state(row,Number(id)),published=await this.published(this.db,Number(id),owner.ruc);
  let goods:GreAdministrationStatus['goods']={available:false,items:[]},branches:{id:string;establishmentCode:string|null}[]|undefined;
  try{const source=await this.boundedSource({companyId:Number(id),issuerRuc:owner.ruc});goods={available:true,items:source.goods};branches=source.branches;}catch{}
  const rules=await this.rules(),d=stored.draft,publicationBlockers:GreAdministrationStatus['publicationBlockers']=[];
  const block=(section:string,message:string)=>publicationBlockers.push({section,message});
  if(!d.goodsCodes.length)block('goods','Seleccione bienes del maestro');
  if(!d.routes.some(r=>r.active))block('routes','Complete al menos una ruta activa');
  if(!goods.available)block('goods','Maestro de productos no disponible; transporte puede prepararse por separado');
  if(!rules.verified)block('review','Fuente de reglas fijada pendiente de verificación del servidor');
  for(const code of d.goodsCodes){
   const g=goods.items.find(g=>g.code===code),b=stored.bindings.goods.find(g=>g.code===code);
   if(goods.available&&(!g||!b||hash(g)!==b.sha256))block('goods','Cambió un bien, familia o unidad: confirme nuevamente su selección');
   if(g&&['UNCLASSIFIED','GNV'].includes(g.greGoodsFamily??'UNCLASSIFIED'))block('goods','Revise la clasificación o régimen del producto en su maestro');
   if(g&&g.greGoodsFamily!=='NON_REGULATED'&&!d.approvals.some(a=>a.active&&a.value.family===g.greGoodsFamily))block('review','Falta habilitación revisada para la familia '+g.greGoodsFamily);
  }
  for(const a of d.approvals.filter(a=>a.active)){
   const route=d.routes.find(r=>r.id===a.routeId),vehicle=a.vehicleId?d.vehicles.find(v=>v.id===a.vehicleId):null,b=stored.bindings.approvals.find(b=>b.id===a.id);
   if(!route?.active||a.vehicleId&&!vehicle?.active||!b||b.sha256!==this.references(d,a))block('review','Ruta o vehículo editados/inactivos: revise nuevamente la habilitación de '+a.value.family);
   if(Date.parse(a.value.validUntil)<=Date.now())block('review','Habilitación vencida: '+a.value.family);
   if(branches&&!branches.some(b=>b.id===a.value.branchId))block('review','La sede de una habilitación ya no está activa para este emisor');
   if(a.value.profile==='GRE09_HYDROCARBON_PRIVATE02_V1'){try{if(!route?.supplier||route.supplier.ruc===owner.ruc)throw Error();validatePurchaseGuide09Route(route);}catch{block('review','Revise la dirección real y proveedor de Compra; la llegada es independiente de la sede autorizante');}}
   if(a.value.profile!=='GRE09_HYDROCARBON_PUBLIC01_V1'&&!d.drivers.some(v=>v.active))block('drivers','Complete conductor activo para el transporte propio');
  }
  const history=await this.db.$queryRawUnsafe<any[]>('SELECT revision,"createdAt" FROM "ProductionGuidesAdministrationDraft" WHERE "issuerRuc"=$1 AND "companyId"=$2 ORDER BY revision DESC LIMIT 20',owner.ruc,Number(id));
  return {version:'factuez.gre-administration-status.v1',companyId:Number(id),issuerRuc:owner.ruc,revision:row?.revision??0,draft:d,catalogueRevision:published?.revision??0,hasCatalogue:!!published,goods,rules,publicationBlockers,operatorReviews:stored.bindings.approvals.filter(b=>b.reviewedBy&&b.reviewedAt&&b.approvalSha256&&b.administrationRevision).map(({sha256,...b})=>b as GreOperatorReview),history:history.map(r=>({revision:r.revision,createdAt:new Date(r.createdAt).toISOString()}))};
 }
 private validate(raw:unknown,previousVehicles?:GreAdministrationDraft['vehicles']){try{const draft=validateGreAdministration(raw,previousVehicles);for(const r of draft.routes)if(r.supplier)fiscalRuc(r.supplier.ruc,'supplier.ruc');return draft;}catch(e){throw new BadRequestException({message:e instanceof Error?e.message:'Preparación inválida',fieldErrors:{[(e as any)?.field??'draft']:e instanceof Error?e.message:'Revise el campo'}});}}
 private references(d:GreAdministrationDraft,a:any){return hash({route:d.routes.find(r=>r.id===a.routeId),vehicle:a.vehicleId?d.vehicles.find(v=>v.id===a.vehicleId):null});}
 private async bindings(d:GreAdministrationDraft,old:Stored,scope:{companyId:number;issuerRuc:string},reviewGoods:boolean,actor:string,administrationRevision:number,reviewedAt:string):Promise<Bindings>{
  for(const group of ['vehicles','drivers','routes','approvals']as const)if(old.draft[group].some(r=>!d[group].some(x=>x.id===r.id)))throw new BadRequestException('Desactive los registros; no elimine su historial');
  let goods=old.bindings.goods.filter(g=>d.goodsCodes.includes(g.code));if(reviewGoods){let source;try{source=await this.source(scope);}catch{throw new ServiceUnavailableException('Maestro de productos no disponible: no se cambió la selección GRE');}goods=d.goodsCodes.map(code=>{const g=source.goods.find(g=>g.code===code);if(!g)throw new BadRequestException('Bien o unidad inactivos; revise el maestro de productos');return {code,sha256:hash(g)};});}else if(d.goodsCodes.some(code=>!goods.some(g=>g.code===code)))throw new BadRequestException('Seleccione y confirme los bienes desde su módulo');
  let branches:any[]|undefined;if(d.approvals.some(a=>a.active&&!old.draft.approvals.some(p=>p.id===a.id&&p.reviewId===a.reviewId))){try{branches=(await this.source(scope)).branches;}catch{throw new ServiceUnavailableException('No se pudo verificar la sede de las habilitaciones');}}
  const approvals=d.approvals.map(a=>{const r=d.routes.find(r=>r.id===a.routeId)!;const v=a.vehicleId?d.vehicles.find(v=>v.id===a.vehicleId):null;const previous=old.draft.approvals.find(p=>p.id===a.id),binding=old.bindings.approvals.find(p=>p.id===a.id);if(previous&&binding&&previous.reviewId===a.reviewId){if(hash(previous.value)!==hash(a.value)||previous.routeId!==a.routeId||previous.vehicleId!==a.vehicleId)throw new BadRequestException('Confirme nuevamente la revisión de la habilitación editada');if(a.active&&a.value.reviewMethod==='OPERATOR_ATTESTED_V1'&&(!binding.reviewedBy||binding.approvalSha256!==hash(a.value)))throw new BadRequestException('Revise y confirme nuevamente la habilitacion declarada');return binding;}
   if(a.active&&(!branches||!branches.some(b=>b.id===a.value.branchId)))throw new BadRequestException('Sede de habilitación fuera del emisor autorizado');
   try{
    const value=validateHydrocarbonApproval({...a.value,routeSha256:hydrocarbonRouteHash(r)} as any);
    if(value.vehiclePlate!==null&&(!v||value.vehiclePlate!==v.plate))throw Error('El vehículo no coincide con la habilitación');
    const masterRegistration=v?.details?.osinergminRegistration;
    if(value.vehiclePlate!==null&&masterRegistration!==undefined&&value.vehicleAuthorization!==masterRegistration){
     throw Error('La autorización OSINERGMIN del vehículo debe coincidir con el Registro de Hidrocarburos de la placa seleccionada en Vehículos. Revise nuevamente la habilitación.');
    }
    if((value as any).supplier&&hash((value as any).supplier)!==hash(r.supplier??null))throw Error('Proveedor de la ruta y habilitación no coinciden');
    if(value.profile==='GRE09_HYDROCARBON_PRIVATE02_V1'){validatePurchaseGuide09Route(r);if(!r.supplier||value.supplier.ruc===scope.issuerRuc)throw Error('Compra requiere proveedor tercero y direcciones reales revisadas');}
    if(value.reviewMethod==='OPERATOR_ATTESTED_V1'&&a.active){
     if(a.operatorReviewConfirmed!==true)throw Error('Confirme que reviso los registros vigentes y el recorrido');
     if(!previous){
      const comparable=hash(strip(value,['routeSha256']));
      if(d.approvals.some(other=>other.id!==a.id&&other.active&&other.routeId===a.routeId&&other.vehicleId===a.vehicleId&&hash(strip(other.value,['routeSha256']))===comparable)){
       throw Error('Ya existe una habilitación activa con los mismos datos. Cierre este formulario y use «Revisar nuevamente» en la habilitación existente.');
      }
     }
    }
    a.value=value;
    return {id:a.id,reviewId:a.reviewId,sha256:this.references(d,a),...(value.reviewMethod==='OPERATOR_ATTESTED_V1'&&a.operatorReviewConfirmed===true?{approvalSha256:hash(value),reviewedBy:actor,reviewedAt,administrationRevision}: {})};
   }catch(e){
    if(e instanceof HydrocarbonSpecialGeographyError)throw new BadRequestException({code:GRE_APPROVAL_SPECIAL_GEOGRAPHY,message:e.message});
    if(e instanceof Error&&e.constructor===Error)throw new BadRequestException(e.message);
    throw e;
   }
  });return {goods,approvals};
 }
 private async append(tx:any,ruc:string,id:number,actor:string,rev:number,state:Stored){await tx.$executeRawUnsafe('INSERT INTO "ProductionGuidesAdministrationDraft" ("issuerRuc",revision,"companyId",payload,"payloadSha256","actorId") VALUES ($1,$2,$3,$4::jsonb,$5,$6::uuid)',ruc,rev,id,JSON.stringify(state),hash(state),actor);}
 async save(id:string,raw:any,auth:string,actor:string,expectedCatalogueRevision?:number){exact(raw,['expectedRevision','draft','reviewGoods']);revision(raw.expectedRevision);if(typeof raw.reviewGoods!=='boolean')throw new BadRequestException();const owner=await this.owner(id,auth);await this.schema();await this.db.$transaction(async tx=>{await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtextextended($1,0))','gre-administration:'+owner.ruc);const row=await this.latest(tx,owner.ruc);if((row?.revision??0)!==raw.expectedRevision)throw new ConflictException('Otra persona cambió la preparación; conserve sus cambios y revise la versión actual');if(expectedCatalogueRevision!==undefined){await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtextextended($1,0))','native-gre-catalogue:'+owner.ruc);if(((await this.published(tx,Number(id),owner.ruc))?.revision??0)!==expectedCatalogueRevision)throw new ConflictException('El catalogo cambio; revise la importacion nuevamente');}
  const old=this.state(row,Number(id));
  const d=this.validate(raw.draft,expectedCatalogueRevision===undefined?old.draft.vehicles:undefined);
  const reviewedAt=new Date((await tx.$queryRawUnsafe<any[]>('SELECT clock_timestamp() AS now'))[0].now).toISOString();const bindings=await this.bindings(d,old,{companyId:Number(id),issuerRuc:owner.ruc},raw.reviewGoods,actor,raw.expectedRevision+1,reviewedAt);if((await this.owner(id,auth)).ruc!==owner.ruc)throw new ConflictException('Cambió el emisor autorizado');await this.append(tx,owner.ruc,Number(id),actor,raw.expectedRevision+1,{draft:d,bindings});},{timeout:60000});return this.status(id,auth);}
 async publish(id:string,raw:any,auth:string,actor:string){exact(raw,['expectedRevision','expectedCatalogueRevision','confirmed']);revision(raw.expectedRevision);revision(raw.expectedCatalogueRevision);if(raw.confirmed!==true)throw new BadRequestException('Confirme la revisión fiscal explícita');const owner=await this.owner(id,auth);await this.schema();await this.db.$transaction(async tx=>{
  await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtextextended($1,0))','gre-administration:'+owner.ruc);const row=await this.latest(tx,owner.ruc);if(!row||row.revision!==raw.expectedRevision)throw new ConflictException('La preparación cambió; vuelva a revisar');const state=this.state(row,Number(id)),d=this.validate(state.draft);let source;try{source=await this.source({companyId:Number(id),issuerRuc:owner.ruc});}catch{throw new ServiceUnavailableException('Maestro de productos y sedes no disponible; no se publico el catalogo');}
  for(const code of d.goodsCodes){const g=source.goods.find(g=>g.code===code),b=state.bindings.goods.find(g=>g.code===code);if(!g||!b||hash(g)!==b.sha256)throw new ConflictException('Cambió un bien, su familia o unidad; confirme de nuevo la selección desde Bienes');}
  const routes=d.routes.filter(r=>r.active),vehicles=d.vehicles.filter(v=>v.active),drivers=d.drivers.filter(v=>v.active),approvals=d.approvals.filter(a=>a.active);
  for(const a of approvals){const r=routes.find(r=>r.id===a.routeId),v=a.vehicleId?vehicles.find(v=>v.id===a.vehicleId):null,b=state.bindings.approvals.find(b=>b.id===a.id);if(!r||a.vehicleId&&!v||!b||b.sha256!==this.references(d,a)||!source.branches?.some(s=>s.id===a.value.branchId)||Date.parse(a.value.validUntil)<=Date.now())throw new ConflictException('Habilitación vencida, inactiva o con ruta/vehículo/sede cambiados: revise y confirme nuevamente');}
  for(const a of approvals.filter(a=>a.value.profile==='GRE09_HYDROCARBON_PRIVATE02_V1')){const route=routes.find(r=>r.id===a.routeId);try{if(!route?.supplier||route.supplier.ruc===owner.ruc)throw Error();validatePurchaseGuide09Route(route);}catch{throw new ConflictException('Cambió la dirección o proveedor de Compra: revise nuevamente la ruta y habilitación');}}
  const fuel=source.goods.filter(g=>d.goodsCodes.includes(g.code)&&g.greGoodsFamily!=='NON_REGULATED');for(const g of fuel){if(approvals.some(a=>a.value.family===g.greGoodsFamily&&a.value.profile==='GRE09_HYDROCARBON_PRIVATE02_V1')&&!['GLL','LTR'].includes(g.unitCode))throw new BadRequestException('Compra privada solo admite GLL o LTR revisadas, sin conversiones');}for(const g of fuel)if(!approvals.some(a=>a.value.family===g.greGoodsFamily))throw new BadRequestException('Revise una habilitación vigente por cada familia de combustible seleccionada');if(approvals.some(a=>a.value.profile!=='GRE09_HYDROCARBON_PUBLIC01_V1')&&(!vehicles.length||!drivers.length))throw new BadRequestException('Complete vehículo y conductor activos para transporte propio o revise el perfil autorizado');
  const rules=await this.rules();if(!rules.verified)throw new ServiceUnavailableException('Fuente de reglas fijada del servidor no disponible');if(fuel.length)try{await officialGreRulesConfigured();}catch{throw new ServiceUnavailableException('Validador oficial de reglas GRE pendiente; no se publicó el catálogo');}
  const fiscalVehicles=vehicles.map(({plate,registration,tuc})=>({plate,...(tuc!==undefined?{tuc}:registration!==undefined?{registration}:{})}));
  const published=await this.catalogue.save(id,{expectedRevision:raw.expectedCatalogueRevision,sourceUrl:rules.url,sourceSha256:rules.sha256,reviewConfirmed:true,goodsCodes:d.goodsCodes,routes:routes.map(r=>({origin:r.origin,destination:r.destination})),vehicles:fiscalVehicles,drivers:drivers.map(v=>strip(v,['id','active'])),hydrocarbonApprovals:approvals.map(a=>a.value)},auth,actor,tx);
  for(const g of published.catalogue.goods){const confirmed=state.bindings.goods.find(b=>b.code===g.code),actual={code:g.code,description:g.description,unitCode:g.unitCode,greGoodsFamily:g.greGoodsFamily};if(!confirmed||hash(actual)!==confirmed.sha256)throw new ConflictException('El maestro cambió durante la publicación; no se publicó el catálogo. Revise nuevamente los bienes');}
 },{timeout:60000});return this.status(id,auth);}
 async importCatalogue(id:string,raw:any,auth:string,actor:string){exact(raw,['expectedRevision','expectedCatalogueRevision','confirmed']);revision(raw.expectedRevision);revision(raw.expectedCatalogueRevision);if(raw.confirmed!==true)throw new BadRequestException('Confirme la importación explícita');const current=await this.status(id,auth);if(current.revision!==raw.expectedRevision||current.catalogueRevision!==raw.expectedCatalogueRevision)throw new ConflictException('Cambió la preparación o catálogo');if(['vehicles','drivers','routes','goodsCodes','approvals'].some(k=>(current.draft as any)[k].length))throw new ConflictException('La preparación contiene datos: no se sobrescribe al importar');const row=await this.published(this.db,Number(id),current.issuerRuc),c=row?.payload;if(!c)throw new BadRequestException('No hay catálogo publicado para importar');const d=emptyGreAdministration();d.goodsCodes=c.goods.map((g:any)=>g.code);d.vehicles=c.vehicles.map((v:any)=>({...v,id:randomUUID(),active:true}));d.drivers=c.drivers.map((v:any)=>({...v,id:randomUUID(),active:true}));d.routes=c.routes.map((r:any,i:number)=>({...r,id:randomUUID(),name:'Ruta importada '+(i+1),active:true}));for(const a of c.hydrocarbonApprovals??[]){const route=d.routes.find(r=>hydrocarbonRouteHash(r)===a.routeSha256);if(!route)throw new ConflictException('Revise las rutas del catálogo anterior antes de importar');if((a as any).supplier)route.supplier=(a as any).supplier;d.approvals.push({id:randomUUID(),active:a.reviewMethod!=='OPERATOR_ATTESTED_V1',reviewId:randomUUID(),routeId:route.id,vehicleId:d.vehicles.find(v=>v.plate===a.vehiclePlate)?.id??null,value:a});}return this.save(id,{expectedRevision:raw.expectedRevision,draft:d,reviewGoods:true},auth,actor,raw.expectedCatalogueRevision);}
}
@Controller('api/v1/setup/sunat/:companyId/PRODUCTION/guides/administration') @UseGuards(ConfigurationGuard)
export class ProductionGuidesAdministrationController {
 constructor(private readonly admin:ProductionGuidesAdministration){}
 private human(r:ConfigurationRequest){const u=r.user as any;if(!u||u.scope?.kind!=='GLOBAL'||!u.roles?.includes('ADMIN')||!u.permissions?.includes('sunat.configure')||u.kind==='SERVICE'||u.actorKind==='SERVICE'||u.createdByActor?.kind==='SERVICE')throw new ForbiddenException('Se requiere administrador humano general vigente');return u.sub as string;}
 @Get() @Header('Cache-Control','private, no-store') get(@Param('companyId')id:string,@Req()r:ConfigurationRequest){this.human(r);return this.admin.status(id,r.headers.authorization!);}
 @Put() @Header('Cache-Control','private, no-store') save(@Param('companyId')id:string,@Body()b:unknown,@Req()r:ConfigurationRequest){return this.admin.save(id,b,r.headers.authorization!,this.human(r));}
 @Post('publish') @Header('Cache-Control','private, no-store') publish(@Param('companyId')id:string,@Body()b:unknown,@Req()r:ConfigurationRequest){return this.admin.publish(id,b,r.headers.authorization!,this.human(r));}
 @Post('import') @Header('Cache-Control','private, no-store') import(@Param('companyId')id:string,@Body()b:unknown,@Req()r:ConfigurationRequest){return this.admin.importCatalogue(id,b,r.headers.authorization!,this.human(r));}
}
