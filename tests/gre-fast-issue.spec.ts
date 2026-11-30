import {describe,expect,it} from 'vitest';
import type {GreDraftValues,HydrocarbonPurchaseApproval,PurchaseFuelFamily} from '@factuez/contracts';
import {hydrocarbonRouteHash} from '../packages/sunat-core/src/production-guides-hydrocarbon';
import {applyPurchaseChoices,guideSeriesFor,purchaseOptions,purchaseProfile} from '../apps/web-pwa/features/workspace/gre-purchase-draft';
import type {Capability,GuideRoute,GuideSeries} from '../apps/web-pwa/features/workspace/production-guide-options';
import {managementDraftValues} from '../services/billing-service/src/gre-management-validation';

const actor='actor',branch='branch',point='point',ruc='20000000001';
const rules='a'.repeat(64),expiresAt='2099-01-01T00:00:00Z',old='2020-01-01T00:00:00Z';
const supplier={ruc:'20000000028',legalName:'MAX GAS SINTÉTICO'},second={ruc:'20000000036',legalName:'OTRO PROVEEDOR'};
const truck={plate:'ABC123',registration:'REGA'},otherTruck={plate:'QWE123',registration:'REGB'};
const driver={identityType:'1' as const,identityNumber:'00123456',firstName:'ANA',lastName:'PÉREZ',license:'A12345678'};
const families:PurchaseFuelFamily[]=['DIESEL','GASOHOL_REGULAR','GASOHOL_PREMIUM'];
const goods=families.map((family,i)=>({family,code:'F'+i,unitCode:'GLL',description:family,classification:'HYDROCARBON'}));
const origin={ubigeo:'150101',address:'PLANTA DE CARGA',establishmentCode:'0001'};
const destination={ubigeo:'150102',address:'ESTACIÓN',establishmentCode:'0004'};
const route=(dest:typeof destination):GuideRoute=>({origin,destination:dest,routeSha256:hydrocarbonRouteHash({origin,destination:dest})});
const first=route(destination),another=route({...destination,establishmentCode:'0005'});
function approvals(r:GuideRoute,who=supplier,plate=truck.plate,tag='A'):HydrocarbonPurchaseApproval[] {
  return families.map(family=>({
    branchId:branch,profile:purchaseProfile,family,routeSha256:r.routeSha256!,routeUbigeos:[origin.ubigeo,destination.ubigeo],
    geography:'OUTSIDE_SPECIAL_ZONE',documentRegime:'ORDINARY_GRE',senderRegistration:'REG '+tag,vehiclePlate:plate,
    vehicleAuthorization:'AUTH '+tag,carrierRuc:null,carrierLegalName:null,mtcRegistration:null,carrierRegistration:null,
    scopRequired:true,supplier:who,validUntil:expiresAt,reviewMethod:'OPERATOR_ATTESTED_V1',
  }));
}
function series(id:string,patch:Partial<NonNullable<GuideSeries['grant']>>={}):GuideSeries {
  return {id,series:id,guideType:'09',grant:{actorId:actor,companyId:1,issuerRuc:ruc,branchId:branch,pointId:point,
    seriesCounterId:id,establishmentCode:'0001',version:1,enabled:true,profiles:[purchaseProfile],expiresAt,
    rulesSha256:rules,credentialRevision:2,certificateFingerprint:'b'.repeat(64),xsdSha256:'c'.repeat(64),...patch}};
}
function capability(list=approvals(first)):Capability {
  return {implemented:true,installed:true,enabled:true,ready:true,blockers:[],companyId:1,issuerRuc:ruc,branchId:branch,pointId:point,
    pointRevision:1,series:[
      series('T001'),series('T002',{expiresAt:old}),series('T003',{profiles:['GRE09_PRIVATE04_V1']}),
      series('T004',{rulesSha256:'bad'}),series('T005',{credentialRevision:1}),series('T006',{pointId:'else'}),
      series('T007',{actorId:'else'}),{...series('T008'),active:false},series('T009',{enabled:false}),
      {...series('T011'),establishmentCode:'0002'},
    ],
    fiscal:{credentialRevision:2,rulesSha256:rules,catalogue:{goods,routes:[first,another],drivers:[driver,{...driver}],
      vehicles:[truck,otherTruck],hydrocarbonApprovals:list}}};
}
function draft(r:GuideRoute=first):GreDraftValues {
  return {title:'Compra',profile:purchaseProfile,seriesCounterId:null,body:{
    origin:r.origin,destination:r.destination,issueDate:'2026-11-29T17:00:00Z',transferDate:'2026-11-29',
    grossWeight:'25',weightUnit:'KGM',items:goods.map(({code,description,unitCode})=>({code,description,unitCode,quantity:'11'})),
  }};
}

describe('Nueva GRE Compra con catálogo publicado',()=>{
  it('guarda Compra parcial con los dos nulos obligatorios del cuerpo fiscal sin permitir datos de transporte contratado',()=>{
    const partial=applyPurchaseChoices(draft(),undefined,actor,'manual-route');
    expect(managementDraftValues(partial).body.hydrocarbon).toMatchObject({handoverDate:null,carrierRegistration:null});
    for(const h of [{handoverDate:'2026-11-29'},{carrierRegistration:'REG-CONTRATADO'},{scopCode:null},{family:'DIESEL'}]) {
      expect(()=>managementDraftValues({...partial,body:{...partial.body,hydrocarbon:{...partial.body.hydrocarbon,...h}}})).toThrow();
    }
  });
  it('usa el hash fiscal exacto incluyendo establecimiento y deduplica decisiones equivalentes que conservan evidencia diferente',()=>{
    const primary=approvals(first),duplicate=primary.map(a=>({...a,sourceUrl:'https://cpe.sunat.gob.pe/revisado',sourceSha256:rules}));
    const cap=capability([...primary,...duplicate,...approvals(another,second,otherTruck.plate,'B')]);
    const current=applyPurchaseChoices(draft(),cap,actor,'route');
    expect(first.routeSha256).not.toBe(another.routeSha256);
    expect(current.seriesCounterId).toBe('T001');
    expect(current.body).toMatchObject({supplier,transport:{vehicle:truck,driver},hydrocarbon:{
      schemaVersion:'factuez.gre-hydrocarbon.v2',carrierRegistration:null,handoverDate:null,senderRegistration:'REG A',vehicleAuthorization:'AUTH A',
      items:goods.map(g=>({code:g.code,family:g.family})),
    }});
    expect(current.body.hydrocarbon?.items?.every(item=>!item.scopCode)).toBe(true);
    expect(purchaseOptions(draft().body,cap.fiscal?.catalogue??undefined,branch).candidates).toHaveLength(1);
    expect(cap.fiscal?.catalogue?.hydrocarbonApprovals?.[3].sourceSha256).toBe(rules);
    expect(applyPurchaseChoices(draft(another),cap,actor,'route').body).toMatchObject({supplier:second,transport:{vehicle:otherTruck}});
  });

  it('mantiene alternativas sin seleccionar por orden y requiere un conjunto común para las familias',()=>{
    const cap=capability([...approvals(first),...approvals(first,second,otherTruck.plate,'B')]);
    cap.series.push(series('T010'));
    cap.fiscal!.catalogue!.drivers.push({...driver,identityNumber:'00123457'});
    const partial=applyPurchaseChoices(draft(),cap,actor,'route');
    expect(partial.seriesCounterId).toBeNull();
    expect(partial.body.supplier).toBeUndefined();
    expect(partial.body.transport?.vehicle).toBeUndefined();
    expect(partial.body.transport?.driver).toBeUndefined();
    const decided=applyPurchaseChoices({...partial,body:{...partial.body,transport:{mode:'02',vehicle:otherTruck}}},cap,actor,'vehicle');
    expect(decided.body).toMatchObject({supplier:second,hydrocarbon:{vehicleAuthorization:'AUTH B'}});
    const impossible=capability([...approvals(first).slice(0,2),...approvals(first,second,otherTruck.plate,'B').slice(2)]);
    expect(purchaseOptions(partial.body,impossible.fiscal?.catalogue??undefined,branch).candidates).toHaveLength(0);
  });

  it('conserva registros y proveedores distintos aunque el nombre visible coincida',()=>{
    const differentRuc={...supplier,ruc:second.ruc};
    const cap=capability([...approvals(first),...approvals(first,supplier,truck.plate,'C'),...approvals(first,differentRuc)]);
    const choices=purchaseOptions(draft().body,cap.fiscal?.catalogue??undefined,branch);
    expect(choices.candidates).toHaveLength(3);
    const filled=applyPurchaseChoices(draft(),cap,actor,'route');
    expect(filled.body.transport?.vehicle).toEqual(truck);
    expect(filled.body.supplier).toBeUndefined();
    const decided=applyPurchaseChoices({...filled,body:{...filled.body,supplier}},cap,actor,'supplier');
    expect(decided.body.hydrocarbon?.vehicleAuthorization).toBeUndefined();
  });

  it('conserva el registro histórico para revisión y omite conductores con licencia inválida',()=>{
    const cap=capability();
    cap.fiscal!.catalogue!.vehicles=[{...truck,registration:'REG-A'}];
    cap.fiscal!.catalogue!.drivers=[{...driver,license:'LIC-1'}];
    const current=applyPurchaseChoices(draft(),cap,actor,'route');
    expect(current.body.transport).toEqual({mode:'02',vehicle:{...truck,registration:'REG-A'}});
    expect(current.body.supplier).toEqual(supplier);
  });

  it('carga un vehículo privado sin dato MTC y conserva su autorización OSINERGMIN',()=>{
    const cap=capability();
    cap.fiscal!.catalogue!.vehicles=[{plate:truck.plate},{plate:truck.plate,tuc:'TUC731'}];
    const current=applyPurchaseChoices(draft(),cap,actor,'route');
    expect(current.body.transport?.vehicle).toEqual({plate:truck.plate});
    expect(current.body.hydrocarbon?.vehicleAuthorization).toBe('AUTH A');
  });

  it('conserva la selección y los datos del viaje al cambiar la ruta manualmente, sin copiar SCOP de otro bien',()=>{
    const cap=capability([...approvals(first),...approvals(another,second,otherTruck.plate,'B')]);
    const selected=applyPurchaseChoices(draft(),cap,actor,'route');
    selected.body.hydrocarbon!.items![0].scopCode='11111111111';
    selected.body.hydrocarbon!.items![1].scopCode='22222222222';
    const manual=applyPurchaseChoices({...selected,body:{...selected.body,destination:{...destination,address:'NUEVA DIRECCIÓN'}}},cap,actor,'manual-route');
    expect(manual.body).toMatchObject({supplier,grossWeight:'25',transport:{vehicle:truck,driver},issueDate:draft().body.issueDate});
    expect(manual.body.hydrocarbon?.vehicleAuthorization).toBeUndefined();
    expect(manual.body.hydrocarbon?.items?.map(i=>i.scopCode)).toEqual(['11111111111','22222222222',undefined]);
    const other=applyPurchaseChoices({...manual,body:{...manual.body,origin:another.origin,destination:another.destination}},cap,actor,'route');
    expect(other.body).toMatchObject({supplier:second,transport:{vehicle:otherTruck,driver},hydrocarbon:{vehicleAuthorization:'AUTH B'}});
    const changed=applyPurchaseChoices({...other,body:{...other.body,items:other.body.items?.slice(1)}},cap,actor,'goods');
    expect(changed.body.hydrocarbon?.items?.map(i=>i.scopCode)).toEqual(['22222222222',undefined]);
  });

  it('lee un borrador anterior sin mutarlo y permite bajar a parcial si faltan catálogo o hashes',()=>{
    const cap=capability();
    const current=applyPurchaseChoices(draft(),cap,actor,'route'),before=structuredClone(current);
    purchaseOptions(current.body,undefined,branch);
    expect(current).toEqual(before);
    const noHashes={...current,body:{...current.body,destination:{...destination,address:'MANUAL'}}};
    const partial=applyPurchaseChoices(noHashes,undefined,actor,'manual-route');
    expect(partial.body).toMatchObject({destination:{address:'MANUAL'},supplier,grossWeight:'25'});
    expect(partial.body.hydrocarbon?.senderRegistration).toBeUndefined();
    expect(guideSeriesFor(cap,actor,purchaseProfile).map(row=>row.id)).toEqual(['T001']);
    expect(guideSeriesFor(cap,'otra sesión',purchaseProfile)).toEqual([]);
  });
});
