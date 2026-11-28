export const GRE_SERIES_ADMINISTRATION_VERSION='factuez.gre-series-administration.v1' as const;
export type GreSeriesAction='RENAME'|'SET_ACTIVE'|'DELETE_UNUSED';
type CommandBase={operationId:string;expectedRevision:number;confirmed:true;reason:string};
export type GreSeriesCommand=CommandBase&({action:'RENAME';series:string}|{action:'SET_ACTIVE';active:boolean}|{action:'DELETE_UNUSED';series:string});
export type GreSeriesSnapshot={id:string;companyId:number;issuerRuc:string;branchId:string|null;branchCode:string|null;branchName:string|null;branchActive:boolean|null;pointId:string;pointCode:string;pointName:string;pointActive:boolean;companyActive:boolean;environment:'BETA'|'PRODUCTION';series:string;guideType:'09'|'31';active:boolean;revision:number;nextNumber:string};
export type GreSeriesAdminRow=GreSeriesSnapshot&{usage:{registeredUse:boolean;blockers:string[];preliminary:true}};
export type GreSeriesAdminPage={version:typeof GRE_SERIES_ADMINISTRATION_VERSION;companyId:number;issuerRuc:string;items:GreSeriesAdminRow[];nextCursor:string|null};
export type GreSeriesReceipt={version:typeof GRE_SERIES_ADMINISTRATION_VERSION;operationId:string;companyId:number;issuerRuc:string;counterId:string;actorId:string;action:GreSeriesAction;reason:string;expectedRevision:number;revision:number;before:GreSeriesSnapshot;after:GreSeriesSnapshot|null;createdAt:string};
export type GreSeriesAdminQuery={companyId:number;environment?:'BETA'|'PRODUCTION';pointId?:string;active?:boolean;cursor?:string};
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export function greSeriesUuid(v:unknown):v is string{return typeof v==='string'&&uuid.test(v);}
function fail(field:string):never{throw Object.assign(Error('Revise el campo '+field),{field});}
export function greSeriesCompanyId(v:unknown):number{if(typeof v!=='string'||! /^[1-9]\d{0,9}$/.test(v)||Number(v)>2147483647)fail('companyId');return Number(v);}
export function validateGreSeriesQuery(raw:unknown,recovery=false):GreSeriesAdminQuery{
 if(!raw||typeof raw!=='object'||Array.isArray(raw))fail('query');const v=raw as Record<string,unknown>,allowed=recovery?['companyId']:['companyId','environment','pointId','active','cursor'];
 if(Object.keys(v).some(k=>!allowed.includes(k)))fail('query');const companyId=greSeriesCompanyId(v.companyId),q:GreSeriesAdminQuery={companyId};
 if(v.environment!==undefined){if(!['BETA','PRODUCTION'].includes(v.environment as string))fail('environment');q.environment=v.environment as 'BETA'|'PRODUCTION';}
 for(const k of ['pointId','cursor']as const)if(v[k]!==undefined){if(!greSeriesUuid(v[k]))fail(k);q[k]=v[k] as string;}
 if(v.active!==undefined){if(v.active!=='true'&&v.active!=='false')fail('active');q.active=v.active==='true';}return q;
}
export function validateGreSeriesCommand(raw:unknown):GreSeriesCommand{
 if(!raw||typeof raw!=='object'||Array.isArray(raw))fail('request');const v=raw as Record<string,unknown>;
 const extra=v.action==='SET_ACTIVE'?'active':'series',keys=['operationId','expectedRevision','action','confirmed','reason',extra];
 if(Object.keys(v).length!==keys.length||keys.some(k=>!Object.hasOwn(v,k))||Object.keys(v).some(k=>!keys.includes(k)))fail('request');
 if(!greSeriesUuid(v.operationId))fail('operationId');if(!Number.isSafeInteger(v.expectedRevision)||Number(v.expectedRevision)<1||Number(v.expectedRevision)>2147483646)fail('expectedRevision');
 if(v.confirmed!==true)fail('confirmed');if(typeof v.reason!=='string'||v.reason!==v.reason.trim()||v.reason.length<5||v.reason.length>500||/[\p{Cc}\p{Cf}\ud800-\udfff\ufffe\uffff]/u.test(v.reason))fail('reason');
 if(!['RENAME','SET_ACTIVE','DELETE_UNUSED'].includes(v.action as string))fail('action');
 if(v.action==='SET_ACTIVE'){if(typeof v.active!=='boolean')fail('active');}else if(typeof v.series!=='string'||!/^[TV][A-Z0-9]{3}$/.test(v.series))fail('series');
 return structuredClone(v) as GreSeriesCommand;
}

function object(raw:unknown,keys:string[]):Record<string,unknown>{if(!raw||typeof raw!=='object'||Array.isArray(raw))fail('response');const v=raw as Record<string,unknown>;if(Object.keys(v).length!==keys.length||keys.some(k=>!Object.hasOwn(v,k)))fail('response');return v;}
const snapshotKeys=['id','companyId','issuerRuc','branchId','branchCode','branchName','branchActive','pointId','pointCode','pointName','pointActive','companyActive','environment','series','guideType','active','revision','nextNumber'];
function snapshotValid(raw:unknown,row=false):void{
 const v=object(raw,row?[...snapshotKeys,'usage']:snapshotKeys);
 if(!greSeriesUuid(v.id)||!greSeriesUuid(v.pointId)||!Number.isSafeInteger(v.companyId)||Number(v.companyId)<1||Number(v.companyId)>2147483647||typeof v.issuerRuc!=='string'||!/^\d{11}$/.test(v.issuerRuc))fail('scope');
 if(v.branchId===null){if(v.branchCode!==null||v.branchName!==null||v.branchActive!==null)fail('branch');}else if(!greSeriesUuid(v.branchId)||typeof v.branchCode!=='string'||typeof v.branchName!=='string'||typeof v.branchActive!=='boolean')fail('branch');
 if(typeof v.pointCode!=='string'||typeof v.pointName!=='string'||typeof v.pointActive!=='boolean'||typeof v.companyActive!=='boolean'||typeof v.active!=='boolean'||!['BETA','PRODUCTION'].includes(String(v.environment))||typeof v.series!=='string'||v.series.length<1||v.series.length>4||!['09','31'].includes(String(v.guideType))||!Number.isSafeInteger(v.revision)||Number(v.revision)<1||typeof v.nextNumber!=='string'||!/^\d+$/.test(v.nextNumber))fail('series');
 if(row){const usage=object(v.usage,['registeredUse','blockers','preliminary']);if(typeof usage.registeredUse!=='boolean'||usage.preliminary!==true||!Array.isArray(usage.blockers)||usage.blockers.some(b=>!['OWNER_REQUIRES_REVIEW','NUMERATION_RECORDED','REFERENCES_RECORDED','FORMAT_REQUIRES_REVIEW'].includes(b))||usage.registeredUse!==(usage.blockers.length>0)||v.branchId===null&&!usage.blockers.includes('OWNER_REQUIRES_REVIEW'))fail('usage');}
}
export function validateGreSeriesAdminPage(raw:unknown):GreSeriesAdminPage{
 const v=object(raw,['version','companyId','issuerRuc','items','nextCursor']);if(v.version!==GRE_SERIES_ADMINISTRATION_VERSION||!Number.isSafeInteger(v.companyId)||Number(v.companyId)<1||typeof v.issuerRuc!=='string'||!/^\d{11}$/.test(v.issuerRuc)||!Array.isArray(v.items)||v.items.length>50||v.nextCursor!==null&&!greSeriesUuid(v.nextCursor))fail('page');
 const ids=new Set<string>();for(const item of v.items){snapshotValid(item,true);if(item.companyId!==v.companyId||item.issuerRuc!==v.issuerRuc||ids.has(item.id))fail('scope');ids.add(item.id);}if(v.nextCursor!==null&&(v.items.length!==50||v.nextCursor!==v.items[49].id))fail('cursor');return raw as GreSeriesAdminPage;
}
export function validateGreSeriesReceipt(raw:unknown):GreSeriesReceipt{
 const v=object(raw,['version','operationId','companyId','issuerRuc','counterId','actorId','action','reason','expectedRevision','revision','before','after','createdAt']);
 if(v.version!==GRE_SERIES_ADMINISTRATION_VERSION||!greSeriesUuid(v.operationId)||!greSeriesUuid(v.counterId)||!greSeriesUuid(v.actorId)||!Number.isSafeInteger(v.expectedRevision)||Number(v.expectedRevision)<1||v.revision!==Number(v.expectedRevision)+1||typeof v.reason!=='string'||v.reason.length<5||v.reason.length>500||!['RENAME','SET_ACTIVE','DELETE_UNUSED'].includes(String(v.action))||typeof v.createdAt!=='string'||!Number.isFinite(Date.parse(v.createdAt)))fail('receipt');
 snapshotValid(v.before);const before=v.before as GreSeriesSnapshot;if(before.id!==v.counterId||before.companyId!==v.companyId||before.issuerRuc!==v.issuerRuc||before.revision!==v.expectedRevision)fail('scope');
 if(v.action==='DELETE_UNUSED'){if(v.after!==null)fail('after');}else{snapshotValid(v.after);const after=v.after as GreSeriesSnapshot;if(after.id!==before.id||after.companyId!==before.companyId||after.issuerRuc!==before.issuerRuc||after.pointId!==before.pointId||after.branchId!==before.branchId||after.environment!==before.environment||after.nextNumber!==before.nextNumber||after.revision!==v.revision)fail('after');}return raw as GreSeriesReceipt;
}
