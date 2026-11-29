import type {GreDraftBody,GreDraftValues,ProductionGuidesProfile,PurchaseFuelFamily} from '@factuez/contracts';
import type {Capability,GuideCatalogue,GuideGood,GuideRoute,GuideVehicle} from './production-guide-options';

export const purchaseProfile='GRE09_HYDROCARBON_PRIVATE02_V1';
const carrierProfile='GRE31_PUBLIC_SINGLE09_V1';
type Body=GreDraftBody;
type Party=NonNullable<Body['supplier']>;
type Vehicle=NonNullable<Body['transport']>['vehicle'];
type Driver=NonNullable<Body['transport']>['driver'];
type Item=NonNullable<Body['items']>[number];
type PurchaseVehicle=GuideVehicle&{registration:string};
type Candidate={vehicle:PurchaseVehicle;supplier:Required<Party>;senderRegistration:string;vehicleAuthorization:string};
type PurchaseChange='route'|'vehicle'|'supplier'|'goods'|'manual-route'|'manual-supplier'|'use-choices';

export function distinct<T>(values:readonly T[],key:(value:T)=>string):T[] {
  return [...new Map(values.map(value=>[key(value),value])).values()];
}
export function vehicleKey(vehicle:Vehicle) {return JSON.stringify([vehicle?.plate,vehicle?.registration]);}
export function supplierKey(supplier:Party|undefined) {return JSON.stringify([supplier?.ruc,supplier?.legalName]);}
export function driverKey(driver:Driver) {
  return JSON.stringify([driver?.identityType,driver?.identityNumber,driver?.firstName,driver?.lastName,driver?.license]);
}
export function agreementKey(candidate:Candidate) {
  return JSON.stringify([vehicleKey(candidate.vehicle),supplierKey(candidate.supplier),candidate.senderRegistration,candidate.vehicleAuthorization]);
}

export function guideSeriesFor(capability:Capability|undefined,actorId:string|undefined,profile:ProductionGuidesProfile,now=Date.now()) {
  const fiscal=capability?.fiscal;
  if(!actorId||!capability||!fiscal?.catalogue||!fiscal.rulesSha256||!fiscal.credentialRevision) return [];
  return capability.series.filter(row=>{
    const grant=row.grant;
    return row.active!==false&&row.guideType===(profile===carrierProfile?'31':'09')&&grant?.enabled&&!grant.createdByActor
      &&grant.actorId===actorId&&grant.companyId===capability.companyId&&grant.issuerRuc===capability.issuerRuc
      &&grant.branchId===capability.branchId&&grant.pointId===capability.pointId&&grant.seriesCounterId===row.id
      &&(row.establishmentCode===undefined||grant.establishmentCode===row.establishmentCode)
      &&grant.profiles.includes(profile)&&Date.parse(grant.expiresAt)>now
      &&grant.credentialRevision===fiscal.credentialRevision&&grant.rulesSha256===fiscal.rulesSha256;
  });
}

function samePlace(a:Body['origin'],b:GuideRoute['origin']) {
  return !!a&&a.ubigeo===b.ubigeo&&a.address===b.address&&a.establishmentCode===b.establishmentCode;
}
export function purchaseRoute(body:Body,routes:readonly GuideRoute[]) {
  return routes.find(route=>samePlace(body.origin,route.origin)&&samePlace(body.destination,route.destination));
}
export function isPurchaseGood(good:GuideGood) {
  return good.classification==='HYDROCARBON'&&purchaseFamily(good.family)!==undefined&&['GLL','LTR'].includes(good.unitCode);
}
function purchaseFamily(family:string|undefined):PurchaseFuelFamily|undefined {
  if(family==='DIESEL'||family==='GASOHOL_PREMIUM'||family==='GASOHOL_REGULAR') return family;
}

export function purchaseOptions(body:Body,catalogue:GuideCatalogue|undefined,branchId:string|undefined,now=Date.now()) {
  const routes=catalogue?.routes??[],route=purchaseRoute(body,routes);
  const goods=(catalogue?.goods??[]).filter(isPurchaseGood);
  const drivers=distinct((catalogue?.drivers??[]).filter(d=>/^[A-Z0-9]{1,10}$/.test(d.license)),driverKey);
  const vehicles=(catalogue?.vehicles??[]).filter((v):v is PurchaseVehicle=>!!v.registration&&/^[A-Z0-9]{1,15}$/.test(v.registration));
  const selected=(body.items??[]).filter(item=>item.code);
  const families=selected.map(item=>purchaseFamily(goods.find(good=>good.code===item.code)?.family));
  const groups=new Map<string,{candidate:Candidate;families:Set<PurchaseFuelFamily>}>();
  for(const approval of catalogue?.hydrocarbonApprovals??[]) {
    const expiration=Date.parse(approval.validUntil);
    if(!route?.routeSha256||approval.routeSha256!==route.routeSha256||!branchId||approval.branchId!==branchId
      ||approval.profile!==purchaseProfile||!(expiration>now)
      ||approval.geography!=='OUTSIDE_SPECIAL_ZONE'||!approval.scopRequired||!approval.vehicleAuthorization||!approval.vehiclePlate) continue;
    for(const vehicle of vehicles.filter(row=>row.plate===approval.vehiclePlate)) {
      const candidate={vehicle,supplier:approval.supplier,senderRegistration:approval.senderRegistration,vehicleAuthorization:approval.vehicleAuthorization};
      const key=agreementKey(candidate),group=groups.get(key)??{candidate,families:new Set<PurchaseFuelFamily>()};
      group.families.add(approval.family);
      groups.set(key,group);
    }
  }
  const candidates=[...groups.values()].filter(group=>families.every(family=>family&&group.families.has(family))).map(group=>group.candidate);
  return {route,routes,goods,drivers,candidates};
}

function sameVehicle(a:Vehicle,b:PurchaseVehicle) {return vehicleKey(a)===vehicleKey(b);}
function sameSupplier(a:Party|undefined,b:Required<Party>) {return supplierKey(a)===supplierKey(b);}
export function matchingAgreements(body:Body,candidates:Candidate[]) {
  return candidates.filter(c=>sameVehicle(body.transport?.vehicle,c.vehicle)&&sameSupplier(body.supplier,c.supplier));
}

export function purchaseItems(body:Body,items:Item[],goods:GuideGood[]) {
  const previous=body.hydrocarbon?.items??[];
  return items.filter(item=>item.code).map(item=>{
    const family=purchaseFamily(goods.find(good=>good.code===item.code)?.family);
    const saved=previous.find(row=>row.code===item.code);
    return {code:item.code,...(family?{family}:saved?.family?{family:saved.family}:{}),
      ...(saved?.scopCode!==undefined?{scopCode:saved.scopCode}:{})};
  });
}

export function applyPurchaseChoices(
  next:GreDraftValues,capability:Capability|undefined,actorId:string|undefined,change:PurchaseChange,
):GreDraftValues {
  const original=next.body,options=purchaseOptions(original,capability?.fiscal?.catalogue??undefined,capability?.branchId);
  const {candidates,drivers,goods}=options;
  let vehicle=original.transport?.vehicle,supplier=original.supplier,driver=original.transport?.driver;
  const explicit=change!=='manual-route'&&change!=='manual-supplier';
  if(change==='vehicle'&&supplier&& !candidates.some(c=>sameVehicle(vehicle,c.vehicle)&&sameSupplier(supplier,c.supplier))) supplier=undefined;
  if(change==='supplier'&&vehicle&& !candidates.some(c=>sameVehicle(vehicle,c.vehicle)&&sameSupplier(supplier,c.supplier))) vehicle=undefined;
  if(change==='route'&&candidates.length) {
    if(vehicle&&!candidates.some(c=>sameVehicle(vehicle,c.vehicle))) vehicle=undefined;
    if(supplier&&!candidates.some(c=>sameSupplier(supplier,c.supplier))) supplier=undefined;
  }
  const fitting=candidates.filter(c=>(!vehicle||sameVehicle(vehicle,c.vehicle))&&(!supplier||sameSupplier(supplier,c.supplier)));
  if(explicit) {
    const vehicles=distinct(fitting.map(c=>c.vehicle),vehicleKey);
    const suppliers=distinct(fitting.map(c=>c.supplier),supplierKey);
    if(!vehicle&&vehicles.length===1) vehicle=vehicles[0];
    if(!supplier&&suppliers.length===1) supplier=suppliers[0];
    if(!driver&&drivers.length===1&&options.route) driver=drivers[0];
  }
  const matches=fitting.filter(c=>sameVehicle(vehicle,c.vehicle)&&sameSupplier(supplier,c.supplier));
  const kept=matches.find(c=>c.senderRegistration===original.hydrocarbon?.senderRegistration&&c.vehicleAuthorization===original.hydrocarbon?.vehicleAuthorization);
  const registrations=kept??(explicit&&matches.length===1?matches[0]:undefined);
  const series=guideSeriesFor(capability,actorId,purchaseProfile);
  const {supplier:_supplier,transport:_transport,hydrocarbon:_cargo,...body}=original;
  return {...next,seriesCounterId:next.seriesCounterId??(explicit&&options.route&&series.length===1?series[0].id:null),
    body:{...body,...(supplier?{supplier}:{}),transport:{mode:'02',...(vehicle?{vehicle}:{}),...(driver?{driver}:{})},
      hydrocarbon:{schemaVersion:'factuez.gre-hydrocarbon.v2',handoverDate:null,carrierRegistration:null,
        items:purchaseItems(original,original.items??[],goods),...(registrations?{senderRegistration:registrations.senderRegistration,
          vehicleAuthorization:registrations.vehicleAuthorization}:{})}}};
}
