'use client';

import {useRef,useState} from 'react';
import {GRE_PRIVATE_VEHICLE_REGISTRATION_ERROR,isGrePrivateVehicleRegistration,type GreDraftBody,type GreDraftValues,type HydrocarbonApproval,type ProductionGuidesProfile} from '@factuez/contracts';
import {Button} from '@factuez/ui/components/button';
import {useWorkspace} from './provider';
import {Field,Choose,PartyFields,toLocal,isoLocal} from './gre-draft-fields';
import {profiles,type Capability} from './production-guide-options';
import {applyPurchaseChoices,guideSeriesFor,purchaseProfile} from './gre-purchase-draft';
import {GrePurchaseDraftFields} from './gre-purchase-draft-fields';

const carrierProfile='GRE31_PUBLIC_SINGLE09_V1';
const emptyChoice={value:'',label:'Seleccione'};
type Party=NonNullable<GreDraftBody['sender']>;
type Place=NonNullable<GreDraftBody['origin']>;
type Cargo=NonNullable<GreDraftBody['hydrocarbon']>;
type Route={origin:Place;destination:Place};
type Reference={projection:Pick<GreDraftBody,'transferDate'|'sender'|'recipient'|'origin'|'destination'|'grossWeight'|'weightUnit'|'items'>;
  reference09:NonNullable<GreDraftBody['reference09']>};

function routeEquals(left:Route,right:Route) {
  return ['origin','destination'].every(key=>{
    const a=left[key as keyof Route],b=right[key as keyof Route];
    return a.ubigeo===b.ubigeo&&a.address===b.address&&(a.establishmentCode??null)===(b.establishmentCode??null);
  });
}
function publicProfile(profile:ProductionGuidesProfile|null) {return profile==='GRE09_PUBLIC01_V1'||profile==='GRE09_HYDROCARBON_PUBLIC01_V1';}
function locationForProfile(place:Place,publicMode:boolean) {
  const {establishmentCode,...address}=place;
  return publicMode||establishmentCode===undefined?address:{...address,establishmentCode};
}

function initialBody(body:GreDraftBody,profile:ProductionGuidesProfile|null,issuer?:Party):GreDraftBody {
  const {issueDate,transferDate,recipient,grossWeight,weightUnit,items,origin,destination}=body;
  const retained=Object.fromEntries(Object.entries({issueDate,transferDate,recipient,grossWeight,weightUnit,items,origin,destination}).filter(([,v])=>v!==undefined));
  if(!profile) return retained;
  if(profile===carrierProfile) return {...retained,
    ...(origin?{origin:locationForProfile(origin,true)}:{}),...(destination?{destination:locationForProfile(destination,true)}:{}),
    items:[],totalTransfer:true,freightPayer:'SENDER',subcontracted:false,regulatedGoods:false,transport:{mode:'01',carrier:issuer}};
  const purchase=profile===purchaseProfile,hydro=profile.startsWith('GRE09_HYDROCARBON_'),isPublic=publicProfile(profile);
  const result:GreDraftBody={...retained,reasonCode:isPublic?'01':purchase?'02':'04',regulatedGoods:hydro,...(issuer?{sender:issuer}:{}),
    ...(purchase&&issuer?{recipient:issuer}:{}),...(isPublic?{transportMode:'01'}:{transport:body.transport?.mode==='02'?body.transport:{mode:'02'},references:[]}),
  };
  if(body.origin) result.origin=locationForProfile(body.origin,isPublic);
  if(body.destination) result.destination=locationForProfile(body.destination,isPublic);
  return result;
}
function fuelCargo(body:GreDraftBody,approval:HydrocarbonApproval):Cargo {
  const previous=body.hydrocarbon;
  return {schemaVersion:'factuez.gre-hydrocarbon.v1',family:approval.family,scopCode:previous?.scopCode??null,
    handoverDate:approval.profile==='GRE09_HYDROCARBON_PRIVATE04_V1'?null:previous?.handoverDate??'',
    senderRegistration:approval.senderRegistration,carrierRegistration:approval.carrierRegistration,vehicleAuthorization:approval.vehicleAuthorization};
}

export function GreDraftForm({values,onChange,capability:current,point,disabled,sourceType,isNew}:{
  values:GreDraftValues;onChange:(value:GreDraftValues)=>void;capability?:Capability;point:string;disabled:boolean;sourceType?:'09'|'31';isNew?:boolean;
}) {
  const {api,catalog,companyId,user}=useWorkspace(),issuer=catalog?.companies.find(c=>String(c.id)===companyId);
  const party=issuer?{ruc:issuer.ruc,legalName:issuer.legalName}:undefined;
  const branchId=catalog?.emissionPoints.find(p=>p.id===point)?.branchId;
  const capability=current?.pointId===point&&current.branchId===branchId
    &&String(current.companyId)===companyId&&current.issuerRuc===issuer?.ruc?current:undefined;
  const {profile,body,seriesCounterId}=values,approved=capability?.fiscal?.catalogue;
  const carrier=profile===carrierProfile,purchase=profile===purchaseProfile,isPublic=publicProfile(profile),hydro=profile?.startsWith('GRE09_HYDROCARBON_')??false;
  const approvedGoods=approved?.goods.filter(g=>hydro?g.classification==='HYDROCARBON':g.classification!=='HYDROCARBON')??[];
  const approvals=(approved?.hydrocarbonApprovals??[]).filter(a=>a.profile===profile&&a.branchId===branchId) as HydrocarbonApproval[];
  const scopeSeries=profile?guideSeriesFor(capability,user?.sub,profile):[];
  const [reference,setReference]=useState({issuerRuc:body.reference09?.issuerRuc??'',series:body.reference09?.series??'',number:body.reference09?.number??''});
  const [referenceState,setReferenceState]=useState({busy:false,message:''});
  const [fuelIndex,setFuelIndex]=useState('');
  const referenceSequence=useRef(0);
  const liveValues=useRef(values);
  liveValues.current=values;
  function update(patch:Partial<GreDraftBody>) {onChange({...values,body:{...body,...patch}});}
  function cargo(patch:Partial<Cargo>) {update({hydrocarbon:{...body.hydrocarbon,...patch}});}
  function setProfile(value:string) {
    referenceSequence.current++;
    setReferenceState({busy:false,message:''});
    setFuelIndex('');
    const next=value===''?null:value as ProductionGuidesProfile;
    const series=capability&&next&&!guideSeriesFor(capability,user?.sub,next).some(row=>row.id===seriesCounterId)?null:seriesCounterId;
    const updated={...values,profile:next,seriesCounterId:series,body:initialBody(body,next,party)};
    onChange(next===purchaseProfile?applyPurchaseChoices(updated,capability,user?.sub,'use-choices'):updated);
  }
  async function loadReference() {
    if(!seriesCounterId) return;
    const seq=++referenceSequence.current,initial=liveValues.current;
    setReferenceState({busy:true,message:''});
    try {
      const params=new URLSearchParams({...reference,seriesCounterId});
      const r=await api<Reference>('/api/v1/production-guides/carrier-reference?'+params,{signal:AbortSignal.timeout(15_000)});
      if(referenceSequence.current!==seq||liveValues.current!==initial) return;
      const {transferDate,sender,recipient,origin,destination,grossWeight,weightUnit,items}=r.projection;
      onChange({...values,body:{...body,transferDate,sender,recipient,origin,destination,grossWeight,weightUnit,items,reference09:r.reference09}});
      setReferenceState({busy:false,message:'GRE 09 cargada. Revise el origen, destino y bienes que se conservan.'});
    } catch(e) {
      if(referenceSequence.current===seq) setReferenceState({busy:false,message:e instanceof Error?e.message:'No se pudo consultar la GRE 09.'});
    } finally {
      if(referenceSequence.current===seq) setReferenceState(previous=>({...previous,busy:false}));
    }
  }
  const savedRoute=body.origin&&body.destination?approved?.routes.findIndex(r=>routeEquals({origin:body.origin!,destination:body.destination!},
    {origin:locationForProfile(r.origin,isPublic),destination:locationForProfile(r.destination,isPublic)}))??-1:-1;
  const vehicles=approved?.vehicles.filter(v=>carrier?!!v.tuc:v.tuc===undefined)??[];
  const drivers=approved?.drivers??[];
  const driver=body.transport?.driver;
  const savedVehicle=vehicles.findIndex(v=>v.plate===body.transport?.vehicle?.plate&&(carrier?v.tuc===body.transport?.vehicle?.tuc:v.registration===body.transport?.vehicle?.registration));
  const registration=body.transport?.vehicle?.registration;
  const invalidRegistration=!carrier&&registration!==undefined&&!isGrePrivateVehicleRegistration(registration);
  const savedDriver=drivers.findIndex(d=>d.identityNumber===driver?.identityNumber&&d.license===driver?.license);
  const items=body.items??[];
  const applyFuel=(index:string)=>{
    const a=approvals[Number(index)];
    if(!a||index==='') return;
    const h=fuelCargo(body,a);
    if(a.profile==='GRE09_HYDROCARBON_PUBLIC01_V1') {
      update({hydrocarbon:h,carrier:{ruc:a.carrierRuc??'',legalName:a.carrierLegalName??''},mtcRegistration:a.mtcRegistration??''});
    } else update({hydrocarbon:h});
    setFuelIndex(index);
  };
  const setItem=(index:number,patch:NonNullable<GreDraftBody['items']>[number])=>{
    update({items:items.map((row,n)=>n===index?{...row,...patch}:row)});
  };
  const editReference=(key:keyof typeof reference,v:string)=>{
    referenceSequence.current++;
    setReferenceState({busy:false,message:''});
    setReference({...reference,[key]:v});
    if(body.reference09) {
      const {reference09:_,...rest}=body;
      onChange({...values,body:{...rest,items:[]}});
    }
  };

  const available=isNew&&!sourceType&&!profile&&!values.title&&!seriesCounterId&&Object.keys(body).length===0
    ?(Object.keys(profiles) as ProductionGuidesProfile[]).filter(key=>guideSeriesFor(capability,user?.sub,key).length>0):[];
  const operationName=(key:ProductionGuidesProfile)=>key===purchaseProfile?'Compra de combustible · transporte propio (09)':profiles[key];
  const operation=<section aria-label="Operación" className="space-y-2 sm:col-span-2">
    <Choose label="Operación" value={profile??''} onChange={setProfile}
      options={[emptyChoice,...(Object.keys(profiles) as ProductionGuidesProfile[]).filter(id=>!sourceType||(id===carrierProfile?'31':'09')===sourceType)
        .map(value=>({value,label:operationName(value)}))]}/>
    {available.length===1&&<Button variant="outline" size="sm" onClick={()=>setProfile(available[0])}>Usar {operationName(available[0])}</Button>}
  </section>;
  if(purchase) return <fieldset disabled={disabled} className="grid min-w-0 gap-4 sm:grid-cols-2">
    {operation}
    <GrePurchaseDraftFields values={values} onChange={onChange} capability={capability} actorId={user?.sub} issuer={party}/>
  </fieldset>;

  return <fieldset disabled={disabled} className="grid min-w-0 gap-4 sm:grid-cols-2">
    {operation}
    <Field label="Título del borrador" value={values.title} maxLength={120} onChange={title=>onChange({...values,title})}/>
    <Choose label="Serie GRE de producción" value={seriesCounterId??''}
      onChange={value=>{
        referenceSequence.current++;
        setReferenceState({busy:false,message:''});
        onChange({...values,seriesCounterId:value||null});
      }}
      options={[emptyChoice,...(seriesCounterId&&!scopeSeries.some(s=>s.id===seriesCounterId)?[{value:seriesCounterId,label:'Serie guardada · pendiente de revisar'}]:[]),
        ...scopeSeries.map(s=>({value:s.id,label:s.series}))]}
      hint={scopeSeries.length?undefined:'La serie puede quedar pendiente mientras prepara el borrador.'}/>
    <Field label="Fecha y hora de emisión" type="datetime-local" value={toLocal(body.issueDate)} onChange={value=>update({issueDate:isoLocal(value)})}/>
    <Field label="Inicio del traslado" type="date" value={body.transferDate} onChange={transferDate=>update({transferDate})} disabled={carrier}/>
    {profile&&party&&!carrier&&<div className="self-center text-sm"><strong>Remitente</strong><br/>{body.sender?.legalName??party.legalName} · {body.sender?.ruc??party.ruc}
      {(body.sender?.ruc!==party.ruc||body.sender?.legalName!==party.legalName)&&<div><Button size="sm" variant="outline" onClick={()=>update({sender:party})}>Usar datos actuales del emisor</Button></div>}
    </div>}
    {carrier?<div className="space-y-3 sm:col-span-2">
      <div className="grid gap-3 sm:grid-cols-3"><Field label="RUC remitente GRE 09" value={reference.issuerRuc} maxLength={11} onChange={v=>editReference('issuerRuc',v)}/>
        <Field label="Serie GRE 09" value={reference.series} maxLength={4} onChange={v=>editReference('series',v)}/>
        <Field label="Número GRE 09" value={reference.number} maxLength={8} onChange={v=>editReference('number',v)}/></div>
      <Button variant="outline" disabled={!seriesCounterId||referenceState.busy} onClick={()=>void loadReference()}>Cargar GRE 09 autorizada</Button>
      {referenceState.message&&<p role="status" className="text-sm">{referenceState.message}</p>}
      {body.reference09&&<p className="text-sm">GRE 09 {body.reference09.series}-{body.reference09.number} · {items.length} bienes cargados</p>}
    </div>:<>
      <PartyFields label="del destinatario" value={body.recipient} onChange={recipient=>update({recipient})}/>
      <div className="min-w-0 sm:col-span-2"><Choose label="Ruta del catálogo aprobado" value={savedRoute<0?'':String(savedRoute)} onChange={value=>{
        const route=value===''?null:approved?.routes[Number(value)];
        if(route) update({origin:locationForProfile(route.origin,isPublic),destination:locationForProfile(route.destination,isPublic)});
      }} options={[emptyChoice,...(approved?.routes??[]).map((r,i)=>({value:String(i),label:r.origin.ubigeo+' '+r.origin.address+' → '+r.destination.ubigeo+' '+r.destination.address}))]}
      hint={!approved?'El catálogo aún no está disponible. Puede guardar los datos parciales.':undefined}/></div>
      {(['origin','destination'] as const).map(place=><div key={place} className="min-w-0 space-y-3">
        <p className="text-sm font-medium">{place==='origin'?'Partida':'Llegada'}</p>
        <Field label={'Ubigeo de '+(place==='origin'?'partida':'llegada')} value={body[place]?.ubigeo} maxLength={6} onChange={ubigeo=>update({[place]:{...body[place],ubigeo}})}/>
        <Field label={'Dirección de '+(place==='origin'?'partida':'llegada')} value={body[place]?.address} maxLength={500} onChange={address=>update({[place]:{...body[place],address}})}/>
        {!isPublic&&profile&&<Field label={'Establecimiento de '+(place==='origin'?'partida':'llegada')} value={body[place]?.establishmentCode} maxLength={4} onChange={establishmentCode=>{
          const {establishmentCode:_,...address}=body[place]??{};
          update({[place]:establishmentCode?{...address,establishmentCode}:address});
        }}/>}
      </div>)}
      <Field label="Peso bruto" value={body.grossWeight} maxLength={30} onChange={grossWeight=>update({grossWeight})}/>
      <Choose label="Unidad de peso" value={body.weightUnit??''} onChange={weightUnit=>update({weightUnit:weightUnit as GreDraftBody['weightUnit']})}
        options={[emptyChoice,{value:'KGM',label:'KGM · Kilogramos'},{value:'TNE',label:'TNE · Toneladas'}]}/>
    </>}
    {profile&&!isPublic&&<>
      <Choose label="Vehículo del catálogo" value={savedVehicle<0?'':String(savedVehicle)} onChange={i=>{
        const v=i===''?null:vehicles[Number(i)];
        if(v) update({transport:{...body.transport,vehicle:{plate:v.plate,...(carrier?{tuc:v.tuc}:v.registration!==undefined?{registration:v.registration}:{})}}});
      }} options={[emptyChoice,...vehicles.map((v,i)=>({value:String(i),label:[v.plate,carrier?v.tuc:v.registration].filter(Boolean).join(' · ')}))]}
      hint={invalidRegistration?GRE_PRIVATE_VEHICLE_REGISTRATION_ERROR:savedVehicle<0&&body.transport?.vehicle?.plate?'Guardado: '+body.transport.vehicle.plate:undefined}/>
      <Choose label="Conductor del catálogo" value={savedDriver<0?'':String(savedDriver)} onChange={i=>{
        const driver=i===''?null:drivers[Number(i)];
        if(driver) update({transport:{...body.transport,driver}});
      }} options={[emptyChoice,...drivers.map((d,i)=>({value:String(i),label:d.firstName+' '+d.lastName+' · '+d.license}))]}
      hint={savedDriver<0&&driver?.identityNumber?'Guardado: '+driver.identityNumber:undefined}/>
    </>}
    {isPublic&&!hydro&&<PartyFields label="del transportista" value={body.carrier} onChange={carrier=>update({carrier})}/>}
    {(carrier||isPublic&&!hydro)&&<Field label="Registro MTC" value={carrier?body.transport?.carrier?.mtcRegistration:body.mtcRegistration} maxLength={20}
      onChange={mtcRegistration=>carrier?update({transport:{...body.transport,carrier:{...party,...body.transport?.carrier,mtcRegistration}}}):update({mtcRegistration})}/>}
    {hydro&&<>
      <Choose label="Habilitación de combustible" value={fuelIndex} onChange={value=>applyFuel(value)}
        options={[emptyChoice,...approvals.map((a,i)=>({value:String(i),label:a.family+' · '+a.senderRegistration+' · '+a.validUntil}))]}
        hint={body.hydrocarbon?.family?'Guardado: '+body.hydrocarbon.family:undefined}/>
      <Field label="Código SCOP" value={body.hydrocarbon?.scopCode??''} maxLength={11} onChange={value=>cargo({schemaVersion:'factuez.gre-hydrocarbon.v1',scopCode:value||null})}/>
      {isPublic&&<Field label="Fecha de entrega al transportista" value={body.hydrocarbon?.handoverDate??''} type="date" onChange={handoverDate=>cargo({schemaVersion:'factuez.gre-hydrocarbon.v1',handoverDate})}/>}
    </>}
    {!carrier&&<div className="min-w-0 space-y-3 sm:col-span-2">
      <p className="text-sm font-medium">Bienes y cantidades</p>
      {items.map((item,i)=><div key={i} className="grid min-w-0 gap-3 rounded-lg border p-3 sm:grid-cols-2">
          <Choose label={'Bien '+(i+1)} value={approvedGoods.some(g=>g.code===item.code)?item.code??'':''} onChange={code=>{
            const good=approvedGoods.find(g=>g.code===code);
            if(good) setItem(i,{code:good.code,description:good.description,unitCode:good.unitCode});
          }} options={[emptyChoice,...approvedGoods.map(g=>({value:g.code,label:g.code+' · '+g.description+' · '+g.unitCode}))]}
          hint={item.code&&!approvedGoods.some(g=>g.code===item.code)?'Guardado: '+item.code+' · '+(item.description??''):undefined}/>
          <Field label={'Cantidad del bien '+(i+1)} value={item.quantity} maxLength={30} onChange={quantity=>setItem(i,{quantity})}/>
          <div><Button variant="outline" size="sm" onClick={()=>update({items:items.filter((_,index)=>i!==index)})}>Quitar bien {i+1}</Button></div>
        </div>)}
      <Button variant="outline" disabled={items.length>=100} onClick={()=>update({items:[...items,{quantity:''}]})}>Agregar bien</Button>
    </div>}
  </fieldset>;
}
