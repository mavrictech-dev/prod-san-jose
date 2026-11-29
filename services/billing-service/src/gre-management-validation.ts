import {BadRequestException} from '@nestjs/common';
import {
  GRE_DRAFT_STATES, PRODUCTION_GUIDES_PROFILES, isSeriesCounterId,
  type GreDraftBody, type GreDraftState, type GreDraftValues,
} from '@factuez/contracts';

export function invalidGreManagement(field:string):never {
  throw new BadRequestException({
    code:'GRE_MANAGEMENT_INVALID_REQUEST',
    message:'Revise los datos de gestión GRE.',
    fieldErrors:{[field]:'El valor o el campo no está admitido.'},
  });
}

function record(value:unknown,field:string):Record<string,unknown> {
  if (!value || typeof value!=='object') invalidGreManagement(field);
  const prototype=Object.getPrototypeOf(value);
  if(prototype!==Object.prototype && prototype!==null) invalidGreManagement(field);
  return value as Record<string,unknown>;
}

export function greManagementFields(value:unknown,required:readonly string[],optional:readonly string[]=[]):Record<string,unknown> {
  const row=record(value,'request');
  for(const key of required) if(!Object.hasOwn(row,key)) invalidGreManagement(key);
  for(const key of Object.keys(row)) if(!required.includes(key) && !optional.includes(key)) invalidGreManagement('request');
  return row;
}

export function managementUuid(value:unknown,field='id'):string {
  if(typeof value!=='string'||!isSeriesCounterId(value)) invalidGreManagement(field);
  return value;
}
export function managementHash(value:unknown,field:string):string {
  if(typeof value!=='string'||!(/^[a-f0-9]{64}$/).test(value)) invalidGreManagement(field);
  return value;
}
export function managementRevision(value:unknown,minimum=1):number {
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<minimum||value>2147483646) invalidGreManagement('expectedRevision');
  return value;
}
export function managementQueryInteger(value:unknown,field:string,minimum=1):number {
  if(typeof value!=='string'||!(/^(?:0|[1-9]\d{0,9})$/).test(value)) invalidGreManagement(field);
  const number=Number(value);
  if(!Number.isSafeInteger(number)||number<minimum||number>2147483646) invalidGreManagement(field);
  return number;
}
const secret=/(?:-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|\bBearer\s+[A-Za-z0-9_.-]{12,}|\beyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|(?:password|contraseña|passwd|client[_-]?secret)\s*[:=])/iu;
export function rejectManagementSecret(value:string,field:string) {
  if(secret.test(value)) invalidGreManagement(field);
}
export function managementText(value:unknown,field:string,max:number,min=0):string {
  if(typeof value!=='string'||value.length>max||value.trim().length<min||/[\x00-\x1f\x7f-\x9f\ud800-\udfff\ufffe\uffff]/u.test(value)) invalidGreManagement(field);
  rejectManagementSecret(value,field);
  return value;
}
export function confirmManagement(value:unknown,field='confirmed'):true {
  if(value!==true) invalidGreManagement(field);
  return true;
}
export function managementQuery(value:unknown,filters:readonly string[]=[]) {
  const q=greManagementFields(value,['companyId'],filters);
  return {companyId:managementQueryInteger(q.companyId,'companyId'),raw:q};
}
export function draftPageQuery(value:unknown) {
  const {companyId,raw}=managementQuery(value,['state','pointId','cursor']);
  if(raw.state!==undefined&&!GRE_DRAFT_STATES.includes(raw.state as GreDraftState)) invalidGreManagement('state');
  return {companyId,state:raw.state as GreDraftState|undefined,
    pointId:raw.pointId===undefined?undefined:managementUuid(raw.pointId,'pointId'),
    cursor:raw.cursor===undefined?undefined:managementUuid(raw.cursor,'cursor')};
}

type FieldRule=(value:unknown,path:string,budget:Budget)=>void;
type Budget={remaining:number;depth:number};
function node(budget:Budget,path:string) {
  if(--budget.remaining<0||budget.depth>12) invalidGreManagement(path);
}
function object(fields:Readonly<Record<string,FieldRule>>):FieldRule {
  return (value,path,budget)=>{
    const objectValue=record(value,path);
    budget.depth++;
    for(const [key,child] of Object.entries(objectValue)) {
      if(!Object.hasOwn(fields,key)) invalidGreManagement(path);
      const childPath=path+'.'+key;
      node(budget,childPath);
      fields[key](child,childPath,budget);
    }
    budget.depth--;
  };
}
function array(max:number,entry:FieldRule):FieldRule {
  return (value,path,budget)=>{
    if(!Array.isArray(value)||value.length>max) invalidGreManagement(path);
    budget.depth++;
    for(let i=0;i<value.length;i++) {
      const itemPath=path+'.'+i;
      node(budget,itemPath);
      entry(value[i],itemPath,budget);
    }
    budget.depth--;
  };
}
function text(max:number):FieldRule {return (v,p)=>{managementText(v,p,max);};}
function nullable(check:FieldRule):FieldRule {return (v,p,b)=>{if(v!==null) check(v,p,b);};}
function choice(...values:string[]):FieldRule {return (v,p)=>{if(typeof v!=='string'||!values.includes(v)) invalidGreManagement(p);};}
const boolean:FieldRule=(v,p)=>{if(typeof v!=='boolean') invalidGreManagement(p);};
const party={ruc:text(11),legalName:text(250)};
const place={ubigeo:text(6),address:text(500),establishmentCode:text(4)};
const fuel=['','DIESEL','GASOHOL_REGULAR','GASOHOL_PREMIUM'];
const bodyRules={
  issueDate:text(40),transferDate:text(10),reasonCode:text(2),
  sender:object(party),recipient:object(party),supplier:object(party),carrier:object(party),
  origin:object(place),destination:object(place),grossWeight:text(30),weightUnit:choice('','KGM','TNE'),
  transportMode:choice('','01'),mtcRegistration:text(20),regulatedGoods:boolean,references:array(0,()=>{}),
  items:array(100,object({code:text(40),description:text(250),quantity:text(30),unitCode:text(3)})),
  totalTransfer:boolean,freightPayer:choice('','SENDER'),subcontracted:boolean,
  transport:object({
    mode:choice('','01','02'),
    vehicle:object({plate:text(8),registration:text(15),tuc:text(20)}),
    driver:object({identityType:choice('','1','4'),identityNumber:text(12),firstName:text(100),lastName:text(100),license:text(10)}),
    carrier:object({...party,mtcRegistration:text(20)}),
  }),
  reference09:object({documentId:managementUuid,issuerRuc:text(11),series:text(4),number:text(8),snapshotSha256:managementHash}),
  hydrocarbon:object({
    schemaVersion:choice('factuez.gre-hydrocarbon.v1','factuez.gre-hydrocarbon.v2'),
    family:choice(...fuel,'GLP'),scopCode:nullable(text(11)),handoverDate:nullable(text(10)),
    senderRegistration:text(40),carrierRegistration:nullable(text(40)),vehicleAuthorization:nullable(text(40)),
    items:array(100,object({code:text(40),family:choice(...fuel),scopCode:text(11)})),
  }),
};
const checkDraftBody=object(bodyRules);
const common=['issueDate','transferDate','sender','recipient','origin','destination','grossWeight','weightUnit','items','regulatedGoods'];
const privateFields=['reasonCode','transport','references'];
const publicFields=['reasonCode','carrier','transportMode','mtcRegistration'];
const carrierFields=['transport','reference09','totalTransfer','freightPayer','subcontracted'];

export function managementDraftValues(raw:Record<string,unknown>):GreDraftValues {
  if(raw.profile!==null&&!PRODUCTION_GUIDES_PROFILES.includes(raw.profile as NonNullable<GreDraftValues['profile']>)) invalidGreManagement('profile');
  const profile=raw.profile as GreDraftValues['profile'];
  const title=managementText(raw.title,'title',120);
  const seriesCounterId=raw.seriesCounterId===null?null:managementUuid(raw.seriesCounterId,'seriesCounterId');
  checkDraftBody(raw.body,'body',{remaining:4999,depth:0});
  const body=raw.body as GreDraftBody;
  if(Buffer.byteLength(JSON.stringify(body),'utf8')>128*1024) invalidGreManagement('body');
  const h=body.hydrocarbon;
  if(h) {
    const purchase=profile==='GRE09_HYDROCARBON_PRIVATE02_V1'||h.schemaVersion==='factuez.gre-hydrocarbon.v2'||h.items!==undefined;
    if(purchase&&(h.schemaVersion==='factuez.gre-hydrocarbon.v1'||Object.hasOwn(h,'family')||Object.hasOwn(h,'scopCode')
      ||h.handoverDate!=null||h.carrierRegistration!=null)) invalidGreManagement('body.hydrocarbon');
    if(profile&&purchase!==(profile==='GRE09_HYDROCARBON_PRIVATE02_V1')) invalidGreManagement('body.hydrocarbon');
  }
  if(profile) {
    const carrier=profile==='GRE31_PUBLIC_SINGLE09_V1';
    const purchase=profile==='GRE09_HYDROCARBON_PRIVATE02_V1';
    const publicProfile=profile==='GRE09_PUBLIC01_V1'||profile==='GRE09_HYDROCARBON_PUBLIC01_V1';
    const allowed=[...common,...(carrier?carrierFields:publicProfile?publicFields:privateFields)];
    if(purchase) allowed.push('supplier');
    if(profile.startsWith('GRE09_HYDROCARBON_')) allowed.push('hydrocarbon');
    for(const key of Object.keys(body)) if(!allowed.includes(key)) invalidGreManagement('body.'+key);
    if(body.transport?.mode && body.transport.mode!==(carrier?'01':'02')) invalidGreManagement('body.transport.mode');
    if(body.transport&&(carrier?body.transport.vehicle?.registration!==undefined:body.transport.carrier!==undefined||body.transport.vehicle?.tuc!==undefined)) invalidGreManagement('body.transport');
    if((carrier||publicProfile)&&(body.origin?.establishmentCode!==undefined||body.destination?.establishmentCode!==undefined)) invalidGreManagement('body.origin');
  }
  return {title,seriesCounterId,profile,body};
}
