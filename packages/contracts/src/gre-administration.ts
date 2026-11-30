import {GRE_PRIVATE_VEHICLE_REGISTRATION_ERROR,isGrePrivateVehicleRegistration,type HydrocarbonApproval} from './production-guides';
export const GRE_APPROVAL_SPECIAL_GEOGRAPHY = 'GRE_APPROVAL_SPECIAL_GEOGRAPHY';
export type GrePlace={ubigeo:string;address:string;establishmentCode?:string};
export const GRE_VEHICLE_DETAIL_LIMITS = {
 osinergminRegistration:50, unitType:60, make:60, model:60, year:4,
 tractorPlate:8, capacity:13, capacityUnit:24, ownerRuc:11, ownerLegalName:250, notes:500,
} as const;
export type GreVehicleDetails=Partial<Record<keyof typeof GRE_VEHICLE_DETAIL_LIMITS,string>>;
export type GreVehicle={id:string;active:boolean;plate:string;registration?:string;tuc?:string;details?:GreVehicleDetails};
export type GreDriver={id:string;active:boolean;identityType:'1'|'4';identityNumber:string;firstName:string;lastName:string;license:string};
export type GreRoute={id:string;active:boolean;name:string;origin:GrePlace;destination:GrePlace;supplier?:{ruc:string;legalName:string}};
type ApprovalValue<A=HydrocarbonApproval>=A extends unknown?Omit<A,'routeSha256'> & {routeSha256?:string}:never;
export type GreApproval={id:string;active:boolean;reviewId:string;routeId:string;vehicleId:string|null;value:ApprovalValue;operatorReviewConfirmed?:true};
export type GreOperatorReview={id:string;reviewId:string;approvalSha256:string;reviewedBy:string;reviewedAt:string;administrationRevision:number};
export type GreAdministrationDraft={version:'factuez.gre-administration.v1';vehicles:GreVehicle[];drivers:GreDriver[];routes:GreRoute[];goodsCodes:string[];approvals:GreApproval[]};
export const emptyGreAdministration=():GreAdministrationDraft=>({version:'factuez.gre-administration.v1',vehicles:[],drivers:[],routes:[],goodsCodes:[],approvals:[]});
export type GreAdministrationGood={code:string;description:string;unitCode:string;greGoodsFamily?:string};
export type GreAdministrationStatus={version:'factuez.gre-administration-status.v1';companyId:number;issuerRuc:string;revision:number;draft:GreAdministrationDraft;catalogueRevision:number;hasCatalogue:boolean;goods:{available:boolean;items:GreAdministrationGood[]};rules:{url:string;sha256:string;version:string;verified:boolean};publicationBlockers:{section:string;message:string}[];history:{revision:number;createdAt:string}[];operatorReviews?:GreOperatorReview[]};
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
function fail(field:string,message:string):never{throw Object.assign(Error(message),{field});}
function exact(v:any,keys:string[],field:string){if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!keys.includes(k))||keys.some(k=>!Object.hasOwn(v,k)))fail(field,'Campos de preparación inválidos');}
function text(v:unknown,max:number,field:string):asserts v is string{if(typeof v!=='string'||!v.trim()||v!==v.trim()||v.length>max||/[\p{Cc}\p{Cf}\ud800-\udfff\ufffe\uffff]/u.test(v))fail(field,'Complete el campo sin espacios externos ni caracteres de control');}
function validateVehicleDetails(details:unknown,field:string){
 if(!details||typeof details!=='object'||Array.isArray(details)||!Object.keys(details).length)fail(field,'Ficha de vehículo inválida');
 for(const [key,value] of Object.entries(details)){
  const f=field+'.'+key;
  if(!Object.hasOwn(GRE_VEHICLE_DETAIL_LIMITS,key))fail(f,'Campo de ficha de vehículo no admitido');
  text(value,GRE_VEHICLE_DETAIL_LIMITS[key as keyof GreVehicleDetails],f);
  if(key==='osinergminRegistration'&&value.length<3)fail(f,'Use entre 3 y 50 caracteres para el registro OSINERGMIN');
  if(key==='year'&&!/^[1-9]\d{3}$/.test(value))fail(f,'Use cuatro dígitos para el año');
  if(key==='tractorPlate'&&!/^[A-Z0-9]{6,8}$/.test(value))fail(f,'Use entre 6 y 8 letras mayúsculas o números para la placa del tracto');
  if(key==='capacity'&&(!/^\d{1,9}([.,]\d{1,3})?$/.test(value)||!/[1-9]/.test(value)))fail(f,'Use una capacidad positiva con hasta 9 dígitos enteros y 3 decimales');
  if(key==='ownerRuc'&&!/^\d{11}$/.test(value))fail(f,'Use 11 dígitos para el RUC del titular');
 }
}
function bounded(v:any,depth=0){if(depth>8)fail('draft','Estructura de preparación demasiado profunda');if(typeof v==='string'&&(v.length>2048||/[\p{Cc}\p{Cf}\ud800-\udfff\ufffe\uffff]/u.test(v)))fail('draft','Texto demasiado largo o con caracteres de control');if(v&&typeof v==='object'){if(Object.keys(v).length>100)fail('draft','Demasiados campos');for(const item of Object.values(v))bounded(item,depth+1);}}
export function validateGreAdministration(raw:unknown,previousVehicles?:readonly GreVehicle[]):GreAdministrationDraft{
 bounded(raw);const v=raw as GreAdministrationDraft;exact(v,['version','vehicles','drivers','routes','goodsCodes','approvals'],'draft');if(v.version!=='factuez.gre-administration.v1')fail('draft','Versión de preparación no compatible');
 for(const group of ['vehicles','drivers','routes','goodsCodes','approvals']as const)if(!Array.isArray(v[group])||v[group].length>100)fail(group,'Máximo 100 registros por sección');
 const ids=new Set<string>(),row=(r:any,field:string)=>{if(!uuid.test(r.id)||ids.has(r.id)||typeof r.active!=='boolean')fail(field,'Identificador duplicado o estado inválido');ids.add(r.id);};
 const plates=new Set(),drivers=new Set(),routes=new Set();
 const place=(p:any,f:string)=>{exact(p,['ubigeo','address',...(Object.hasOwn(p??{},'establishmentCode')?['establishmentCode']:[])],f);if(typeof p.ubigeo!=='string'||!/^\d{6}$/.test(p.ubigeo)||p.ubigeo==='000000'||Object.hasOwn(p,'establishmentCode')&&(typeof p.establishmentCode!=='string'||!/^\d{4}$/.test(p.establishmentCode)))fail(f,'Ubigeo o establecimiento inválidos');text(p.address,300,f);};
 v.vehicles.forEach((r,i)=>{
  const f=`vehicles.${i}`,hasDetails=Object.hasOwn(r??{},'details');
  const registrationKey=Object.hasOwn(r??{},'registration')?'registration':Object.hasOwn(r??{},'tuc')?'tuc':undefined;
  exact(r,['id','active','plate',...(registrationKey?[registrationKey]:[]),...(hasDetails?['details']:[])],f);
  row(r,f);
  if(typeof r.plate!=='string'||!/^[A-Z0-9]{6,8}$/.test(r.plate)||plates.has(r.plate))fail(f+'.plate','Placa inválida o duplicada');
  plates.add(r.plate);
  if(registrationKey){
   const registration=r[registrationKey];
   if(registrationKey==='registration'&&previousVehicles&&!isGrePrivateVehicleRegistration(registration)
     &&!previousVehicles.some(v=>v.id===r.id&&v.plate===r.plate&&v.registration===registration)){
    fail(f+'.registration',GRE_PRIVATE_VEHICLE_REGISTRATION_ERROR);
   }
   text(registration,30,f+'.registration');
   const storedPattern=registrationKey==='registration'?/^[A-Z0-9]{1,15}$/:/^[A-Z0-9]{1,20}$/;
   if(!storedPattern.test(registration))fail(f+'.registration','Registro o TUC: use letras mayusculas y numeros dentro del formato permitido');
  }
  if(hasDetails)validateVehicleDetails(r.details,f+'.details');
 });
 v.drivers.forEach((r,i)=>{const f=`drivers.${i}`;exact(r,['id','active','identityType','identityNumber','firstName','lastName','license'],f);row(r,f);if(typeof r.identityNumber!=='string'||!['1','4'].includes(r.identityType)||!(r.identityType==='1'?/^\d{8}$/:/^[A-Z0-9]{1,12}$/).test(r.identityNumber)||drivers.has(r.identityType+':'+r.identityNumber))fail(f+'.identityNumber','Documento inválido o duplicado');drivers.add(r.identityType+':'+r.identityNumber);text(r.firstName,100,f+'.firstName');text(r.lastName,100,f+'.lastName');text(r.license,10,f+'.license');if(!/^[A-Z0-9]{1,10}$/.test(r.license))fail(f+'.license','Licencia: use hasta 10 letras mayusculas y numeros');});
 v.routes.forEach((r,i)=>{const f=`routes.${i}`;exact(r,['id','active','name','origin','destination',...(Object.hasOwn(r??{},'supplier')?['supplier']:[])],f);row(r,f);text(r.name,100,f+'.name');place(r.origin,f+'.origin');place(r.destination,f+'.destination');if(r.supplier){exact(r.supplier,['ruc','legalName'],f+'.supplier');if(typeof r.supplier.ruc!=='string'||!/^\d{11}$/.test(r.supplier.ruc))fail(f+'.supplier','RUC proveedor inválido');text(r.supplier.legalName,250,f+'.supplier');}const key=JSON.stringify([r.origin.ubigeo,r.origin.address.toUpperCase(),r.origin.establishmentCode??'',r.destination.ubigeo,r.destination.address.toUpperCase(),r.destination.establishmentCode??'',r.supplier?.ruc??'']);if(routes.has(key))fail(f,'Ruta equivalente ya registrada');routes.add(key);});
 const codes=new Set();v.goodsCodes.forEach((code,i)=>{text(code,40,`goodsCodes.${i}`);if(codes.has(code))fail('goodsCodes','Bien duplicado');codes.add(code);});
 v.approvals.forEach((r,i)=>{const f=`approvals.${i}`;exact(r,['id','active','reviewId','routeId','vehicleId','value',...(Object.hasOwn(r??{},'operatorReviewConfirmed')?['operatorReviewConfirmed']:[])],f);if(Object.hasOwn(r,'operatorReviewConfirmed')&&r.operatorReviewConfirmed!==true)fail(f,'Confirme expresamente la revision declarada');row(r,f);if(!uuid.test(r.reviewId)||!uuid.test(r.routeId)||r.vehicleId!==null&&!uuid.test(r.vehicleId)||!v.routes.some(x=>x.id===r.routeId)||r.vehicleId!==null&&!v.vehicles.some(x=>x.id===r.vehicleId)||!r.value||typeof r.value!=='object'||Array.isArray(r.value))fail(f,'Seleccione ruta y vehículo existentes para revisar la habilitación');});
 if(new TextEncoder().encode(JSON.stringify(v)).length>384*1024)fail('draft','Preparación demasiado grande');return structuredClone(v);
}
