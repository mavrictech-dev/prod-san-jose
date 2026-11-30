'use client';

import {useState} from 'react';
import {GRE_PRIVATE_VEHICLE_REGISTRATION_ERROR,isGrePrivateVehicleRegistration,type GreDraftBody,type GreDraftValues} from '@factuez/contracts';
import {Button} from '@factuez/ui/components/button';
import {Choose,Field,isoLocal,PartyFields,toLocal} from './gre-draft-fields';
import {
  agreementKey,applyPurchaseChoices,distinct,driverKey,guideSeriesFor,matchingAgreements,purchaseItems,purchaseOptions,purchaseProfile,supplierKey,vehicleKey,
} from './gre-purchase-draft';
import type {Capability,GuideRoute} from './production-guide-options';

type Item=NonNullable<GreDraftBody['items']>[number];
const blank={value:'',label:'Seleccione'};
function routeKey(route:GuideRoute) {
  const {origin,destination}=route;
  return JSON.stringify([origin.ubigeo,origin.address,origin.establishmentCode,destination.ubigeo,destination.address,destination.establishmentCode]);
}
function routeLabel(route:GuideRoute) {
  const name=(place:GuideRoute['origin'])=>place.address+(place.establishmentCode?' (est. '+place.establishmentCode+')':'');
  return name(route.origin)+' → '+name(route.destination);
}
const weightUnits=[blank,{value:'KGM',label:'KGM · Kilogramos'},{value:'TNE',label:'TNE · Toneladas'}];

export function GrePurchaseDraftFields({values,onChange,capability,actorId,issuer}:{
  values:GreDraftValues;onChange:(next:GreDraftValues)=>void;capability?:Capability;actorId?:string;issuer?:{ruc:string;legalName:string};
}) {
  const {body}=values,catalogue=capability?.fiscal?.catalogue??undefined;
  const savedVehicle=body.transport?.vehicle;
  const {route,routes,goods,drivers,candidates}=purchaseOptions(body,catalogue,capability?.branchId);
  const series=guideSeriesFor(capability,actorId,purchaseProfile);
  const vehicles=distinct(candidates.map(c=>c.vehicle),vehicleKey),suppliers=distinct(candidates.map(c=>c.supplier),supplierKey);
  const vehicle=vehicles.find(v=>vehicleKey(v)===vehicleKey(savedVehicle));
  const supplier=suppliers.find(v=>supplierKey(v)===supplierKey(body.supplier));
  const seriesRow=series.find(s=>s.id===values.seriesCounterId);
  const driver=drivers.find(d=>driverKey(d)===driverKey(body.transport?.driver));
  const agreements=matchingAgreements(body,candidates);
  const registration=agreements.find(c=>c.senderRegistration===body.hydrocarbon?.senderRegistration&&c.vehicleAuthorization===body.hydrocarbon?.vehicleAuthorization);
  const [addressEditor,setAddressEditor]=useState<boolean>(),[tripDetails,setTripDetails]=useState(false);
  const [manualSupplier,setManualSupplier]=useState(false);
  const items=body.items??[];
  const update=(patch:Partial<GreDraftBody>)=>onChange({...values,body:{...body,...patch}});
  function reconcile(patch:Partial<GreDraftBody>,change:Parameters<typeof applyPurchaseChoices>[3]) {
    onChange(applyPurchaseChoices({...values,body:{...body,...patch}},capability,actorId,change));
  }
  function editPlace(place:'origin'|'destination',patch:NonNullable<GreDraftBody['origin']>) {
    reconcile({[place]:{...body[place],...patch}},'manual-route');
  }
  function selectGood(index:number,code:string) {
    const good=goods.find(g=>g.code===code);
    const next=items.map((item,i)=>i===index?{
      quantity:good&&item.unitCode&&item.unitCode!==good.unitCode?'':item.quantity??'',
      ...(good?{code:good.code,description:good.description,unitCode:good.unitCode}:{}),
    }:item);
    reconcile({items:next},'goods');
  }
  function editItem(index:number,patch:Partial<Item>) {
    update({items:items.map((item,i)=>index===i?{...item,...patch}:item)});
  }
  function editScop(code:string,scopCode:string) {
    if(!code)return;
    const cargo=body.hydrocarbon;
    update({hydrocarbon:{schemaVersion:'factuez.gre-hydrocarbon.v2',handoverDate:null,carrierRegistration:null,...cargo,
      items:purchaseItems(body,items,goods).map(item=>item.code===code?{...item,scopCode}:item)}});
  }
  const choices=applyPurchaseChoices(values,capability,actorId,'use-choices');
  const canFill=!!route&&(!!choices.seriesCounterId&&!values.seriesCounterId||!!choices.body.supplier&&!body.supplier
    ||!!choices.body.transport?.vehicle&&!body.transport?.vehicle||!!choices.body.transport?.driver&&!body.transport?.driver
    ||!!choices.body.hydrocarbon?.senderRegistration&&!body.hydrocarbon?.senderRegistration);
  const showAddresses=addressEditor??(!catalogue||!route&&(!!body.origin||!!body.destination));
  const routeChoices=distinct(routes,routeKey);
  const issuerChanged=issuer&&[body.sender,body.recipient].some(p=>supplierKey(p)!==supplierKey(issuer));

  return <>
    <section aria-label="Ruta" className="min-w-0 space-y-3 sm:col-span-2">
      <h3 className="text-sm font-semibold">Ruta</h3>
      <Choose label="Ruta aprobada" value={route?routeKey(route):''} options={[blank,...routeChoices.map(r=>({value:routeKey(r),label:routeLabel(r)}))]}
        onChange={value=>{
          const selected=routeChoices.find(r=>routeKey(r)===value);
          if(selected){setAddressEditor(false);reconcile({origin:selected.origin,destination:selected.destination},'route');}
        }}/>
      {route&&<p className="break-words text-sm">{routeLabel(route)}</p>}
      {!route&&(showAddresses||!catalogue)&&<p className="text-sm text-muted-foreground">
        Puede guardar estas direcciones en el borrador. Para emitir, la ruta exacta debe estar publicada en Administración GRE.
      </p>}
      {catalogue&&<Button size="sm" variant="outline" onClick={()=>setAddressEditor(!showAddresses)} aria-expanded={showAddresses}>
        {showAddresses?'Cerrar direcciones':'Editar direcciones'}
      </Button>}
      {showAddresses&&<div className="grid gap-4 sm:grid-cols-2">
        {(['origin','destination'] as const).map(place=>{
          const label=place==='origin'?'partida':'llegada';
          return <div key={place} className="space-y-2">
            <Field label={'Dirección de '+label} value={body[place]?.address} onChange={address=>editPlace(place,{address})} maxLength={500}/>
            <Field label={'Ubigeo de '+label} value={body[place]?.ubigeo} onChange={ubigeo=>editPlace(place,{ubigeo})} maxLength={6}/>
            <Field label={'Establecimiento de '+label} value={body[place]?.establishmentCode} maxLength={4} onChange={code=>{
              const {establishmentCode:_,...previous}=body[place]??{};
              reconcile({[place]:code?{...previous,establishmentCode:code}:previous},'manual-route');
            }}/>
          </div>;
        })}
      </div>}
    </section>

    <section aria-label="Datos del viaje" className="min-w-0 space-y-3 border-t pt-4 sm:col-span-2">
      <h3 className="text-sm font-semibold">Datos del viaje</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Fecha y hora de emisión" type="datetime-local" value={toLocal(body.issueDate)} onChange={value=>update({issueDate:isoLocal(value)})}/>
        <Field label="Inicio del traslado" type="date" value={body.transferDate} onChange={transferDate=>update({transferDate})}/>
        <Field label="Peso bruto" value={body.grossWeight} maxLength={30} onChange={grossWeight=>update({grossWeight})}/>
        <Choose label="Unidad de peso" value={body.weightUnit??''} onChange={value=>update({weightUnit:value as GreDraftBody['weightUnit']})} options={weightUnits}/>
      </div>
      <div className="min-w-0 space-y-3 rounded-lg border p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-sm font-medium">Detalles del traslado</h4>
          <Button size="sm" variant="outline" aria-expanded={tripDetails} onClick={()=>setTripDetails(v=>!v)}>{tripDetails?'Cerrar detalles':'Cambiar'}</Button>
        </div>
        <dl className="grid gap-x-4 gap-y-2 break-words text-sm sm:grid-cols-2">
          <div><dt className="text-muted-foreground">Proveedor</dt><dd>{body.supplier?.legalName??'Pendiente'}</dd></div>
          <div><dt className="text-muted-foreground">Serie</dt><dd>{seriesRow?.series??(values.seriesCounterId?(capability?.series.find(s=>s.id===values.seriesCounterId)?.series??'Guardada')+' · pendiente de validar':'Pendiente')}</dd></div>
          <div>
            <dt className="text-muted-foreground">Vehículo</dt>
            <dd>{savedVehicle?.plate??'Pendiente'}{savedVehicle?.registration&&' · '+savedVehicle.registration}
              {savedVehicle?.registration!==undefined&&!isGrePrivateVehicleRegistration(savedVehicle.registration)&&
                <p role="status" className="mt-1 text-sm text-destructive">{GRE_PRIVATE_VEHICLE_REGISTRATION_ERROR} Revise el documento en Administración GRE &gt; Vehículos y vuelva a seleccionarlo tras publicar el catálogo corregido.</p>}
            </dd>
          </div>
          <div><dt className="text-muted-foreground">Conductor</dt><dd>{body.transport?.driver?.firstName?body.transport.driver.firstName+' '+(body.transport.driver.lastName??''):'Pendiente'}</dd></div>
        </dl>
        {issuerChanged&&<div className="flex flex-wrap items-center gap-2 text-sm">
          <span>Revise el emisor del borrador.</span>
          <Button size="sm" variant="outline" onClick={()=>update({sender:issuer,recipient:issuer})}>Usar datos actuales del emisor</Button>
        </div>}
        {!route&&catalogue&&!showAddresses&&<p className="text-sm text-muted-foreground">Elija una ruta para consultar los datos compatibles del traslado.</p>}
        {route&&!candidates.length&&<p className="text-sm text-muted-foreground">No hay una habilitación vigente que cubra esta ruta y todos los bienes. Revise los bienes o el catálogo en Administración GRE.</p>}
        {canFill&&<Button size="sm" variant="outline" onClick={()=>onChange(choices)}>Cargar opciones únicas pendientes</Button>}
        {(tripDetails||route||!catalogue)&&<div className="grid gap-3 sm:grid-cols-2">
          {(tripDetails||!vehicle||vehicles.length>1)&&<Choose label="Vehículo compatible" value={vehicle?vehicleKey(vehicle):''}
            options={[blank,...vehicles.map(v=>({value:vehicleKey(v),label:v.plate+(v.registration?' · '+v.registration:'')}))]}
            hint={!vehicles.length?'Pendiente de una habilitación para la ruta y los bienes.':body.transport?.vehicle&&!vehicle?'El vehículo guardado requiere revisión.':undefined}
            onChange={value=>reconcile({transport:{...body.transport,vehicle:vehicles.find(v=>vehicleKey(v)===value)}},'vehicle')}/>}
          {(tripDetails||!supplier||suppliers.length>1)&&<Choose label="Proveedor compatible" value={supplier?supplierKey(supplier):''}
            options={[blank,...suppliers.map(s=>({value:supplierKey(s),label:s.legalName+' · '+s.ruc}))]}
            hint={!suppliers.length?'Pendiente de una habilitación para la ruta y los bienes.':body.supplier&&!supplier?'El proveedor guardado requiere revisión.':undefined}
            onChange={value=>reconcile({supplier:suppliers.find(s=>supplierKey(s)===value)},'supplier')}/>}
          {(tripDetails||!seriesRow||series.length>1)&&<Choose label="Serie GRE de producción" value={seriesRow?.id??''}
            options={[blank,...series.map(s=>({value:s.id,label:s.series}))]}
            hint={!series.length?'Sin serie con concesión vigente para Compra en este punto.':undefined}
            onChange={value=>onChange({...values,seriesCounterId:value||null})}/>}
          {(tripDetails||!driver||drivers.length>1)&&<Choose label="Conductor del catálogo" value={driver?driverKey(driver):''}
            options={[blank,...drivers.map(d=>({value:driverKey(d),label:d.firstName+' '+d.lastName+' · '+d.license}))]}
            hint={!drivers.length?'Sin conductor en el catálogo publicado.':undefined}
            onChange={value=>update({transport:{...body.transport,driver:drivers.find(d=>driverKey(d)===value)}})}/>}
          {agreements.length>1&&<Choose label="Registros de la operación" value={registration?agreementKey(registration):''}
            options={[blank,...agreements.map(c=>({value:agreementKey(c),label:c.senderRegistration+' · '+c.vehicleAuthorization}))]}
            onChange={value=>{
              const match=agreements.find(c=>agreementKey(c)===value),{senderRegistration:_,vehicleAuthorization:__,...cargo}=body.hydrocarbon??{};
              update({hydrocarbon:{...cargo,...(match?{senderRegistration:match.senderRegistration,vehicleAuthorization:match.vehicleAuthorization}:{})}});
            }}/>}
          {candidates.length>0&&body.supplier&&body.transport?.vehicle&&!agreements.length&&
            <p className="text-sm text-muted-foreground sm:col-span-2">El proveedor y el vehículo guardados no forman una opción compatible. Cambie uno para continuar.</p>}
          {tripDetails&&<>
            <Field label="Título del borrador" value={values.title} onChange={title=>onChange({...values,title})} maxLength={120}/>
            <div><Button size="sm" variant="outline" aria-expanded={manualSupplier} onClick={()=>setManualSupplier(v=>!v)}>Editar datos del proveedor</Button></div>
            {manualSupplier&&<PartyFields label="del proveedor" value={body.supplier} onChange={supplier=>reconcile({supplier},'manual-supplier')}/>}
          </>}
        </div>}
      </div>
    </section>

    <section aria-label="Bienes" className="min-w-0 space-y-3 border-t pt-4 sm:col-span-2">
      <h3 className="text-sm font-semibold">Bienes</h3>
      {items.map((item,i)=>{
        const approved=goods.some(g=>g.code===item.code);
        const saved=body.hydrocarbon?.items?.find(row=>row.code===item.code);
        const visibleGoods=goods.filter(g=>g.code===item.code||!items.some((v,j)=>i!==j&&v.code===g.code));
        return <div key={i} className="grid min-w-0 gap-3 rounded-lg border p-3 sm:grid-cols-3">
          <div className="sm:col-span-3">
            <Choose label={'Bien '+(i+1)} value={approved?item.code??'':''} onChange={code=>selectGood(i,code)}
              options={[blank,...visibleGoods.map(g=>({value:g.code,label:g.description+' · '+g.unitCode+' · '+g.code}))]}
              hint={item.code&&!approved?'Guardado: '+item.code+' · '+(item.description??''):undefined}/>
          </div>
          {!catalogue&&<>
            <Field label={'Código del bien '+(i+1)} value={item.code} maxLength={50} onChange={code=>{
              reconcile({items:items.map((v,j)=>i===j?{...v,code}:v)},'manual-route');
            }}/>
            <Field label={'Descripción del bien '+(i+1)} value={item.description} maxLength={240} onChange={description=>editItem(i,{description})}/>
            <Field label={'Unidad del bien '+(i+1)} value={item.unitCode} maxLength={3} onChange={unitCode=>editItem(i,{unitCode})}/>
          </>}
          <Field label={'Cantidad del bien '+(i+1)} value={item.quantity} maxLength={30} onChange={quantity=>editItem(i,{quantity})}/>
          <Field label={'SCOP del bien '+(i+1)} value={saved?.scopCode??''} maxLength={11} disabled={!item.code} onChange={value=>editScop(item.code??'',value)}/>
          <div className="self-end"><Button size="sm" variant="outline" onClick={()=>reconcile({items:items.filter((_,j)=>i!==j)},'goods')}>Quitar bien {i+1}</Button></div>
        </div>;
      })}
      <Button variant="outline" disabled={items.length>=100} onClick={()=>update({items:[...items,{quantity:''}]})}>Agregar bien</Button>
    </section>
  </>;
}
