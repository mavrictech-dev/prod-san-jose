'use client';

import {useId,useRef,useState} from 'react';
import type {GreDraftBody,GreDraftValues,HydrocarbonApproval,ProductionGuidesProfile} from '@factuez/contracts';
import {Button} from '@factuez/ui/components/button';
import {Input} from '@factuez/ui/components/input';
import {Label} from '@factuez/ui/components/label';
import {useWorkspace} from './provider';
import {choiceClass} from './tax-policy-admin';
import {profiles,type Capability} from './production-guide-options';

const purchaseProfile='GRE09_HYDROCARBON_PRIVATE02_V1';
const carrierProfile='GRE31_PUBLIC_SINGLE09_V1';
const emptyChoice={value:'',label:'Seleccione'};
type Option={value:string;label:string};
type Party=NonNullable<GreDraftBody['sender']>;
type Place=NonNullable<GreDraftBody['origin']>;
type Cargo=NonNullable<GreDraftBody['hydrocarbon']>;
type Route={origin:Place;destination:Place};
type Reference={projection:Pick<GreDraftBody,'transferDate'|'sender'|'recipient'|'origin'|'destination'|'grossWeight'|'weightUnit'|'items'>;
  reference09:NonNullable<GreDraftBody['reference09']>};

function Field({label,value,onChange,type='text',maxLength,disabled}:{
  label:string;value?:string;onChange:(value:string)=>void;type?:string;maxLength?:number;disabled?:boolean;
}) {
  const id=useId();
  return <div className="min-w-0 space-y-1.5"><Label htmlFor={id}>{label}</Label>
    <Input id={id} type={type} value={value??''} maxLength={maxLength} disabled={disabled} onChange={e=>onChange(e.target.value)}/>
  </div>;
}
function Choose({label,value,onChange,options,hint}:{
  label:string;value:string;onChange:(value:string)=>void;options:Option[];hint?:string;
}) {
  const id=useId();
  return <div className="min-w-0 space-y-1.5"><Label htmlFor={id}>{label}</Label>
    <select id={id} className={choiceClass+' w-full'} value={value} onChange={e=>onChange(e.target.value)} aria-describedby={hint?id+'-hint':undefined}>
      {options.map(option=><option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
    {hint&&<p id={id+'-hint'} className="text-xs text-muted-foreground">{hint}</p>}
  </div>;
}
function PartyFields({label,value,onChange}:{label:string;value?:Party;onChange:(v:Party)=>void}) {
  return <div className="contents">
    <Field label={'RUC '+label} value={value?.ruc} maxLength={11} onChange={ruc=>onChange({...value,ruc})}/>
    <Field label={'Razón social '+label} value={value?.legalName} maxLength={250} onChange={legalName=>onChange({...value,legalName})}/>
  </div>;
}
function toLocal(iso?:string) {
  if(!iso||!Number.isFinite(Date.parse(iso))) return '';
  const date=new Date(iso);
  return new Date(date.getTime()-date.getTimezoneOffset()*60_000).toISOString().slice(0,16);
}
function isoLocal(value:string) {return value&&Number.isFinite(Date.parse(value))?new Date(value).toISOString():'';}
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
  if(profile===carrierProfile) return {...retained,items:[],totalTransfer:true,freightPayer:'SENDER',subcontracted:false,regulatedGoods:false,transport:{mode:'01',carrier:issuer}};
  const purchase=profile===purchaseProfile,hydro=profile.startsWith('GRE09_HYDROCARBON_'),isPublic=publicProfile(profile);
  const result:GreDraftBody={...retained,reasonCode:isPublic?'01':purchase?'02':'04',regulatedGoods:hydro,...(issuer?{sender:issuer}:{}),
    ...(purchase&&issuer?{recipient:issuer}:{}),...(isPublic?{transportMode:'01'}:{transport:{mode:'02'},references:[]}),
  };
  if(body.origin) result.origin=locationForProfile(body.origin,isPublic);
  if(body.destination) result.destination=locationForProfile(body.destination,isPublic);
  return result;
}
function fuelCargo(body:GreDraftBody,approval:HydrocarbonApproval):Cargo {
  if(approval.profile===purchaseProfile) {
    const prior=body.hydrocarbon?.items??[];
    return {schemaVersion:'factuez.gre-hydrocarbon.v2',senderRegistration:approval.senderRegistration,
      vehicleAuthorization:approval.vehicleAuthorization,items:(body.items??[]).map(row=>{
        const existing=prior.find(p=>p.code===row.code);
        return {...(existing??{}),code:row.code??''};
      })};
  }
  const previous=body.hydrocarbon;
  return {schemaVersion:'factuez.gre-hydrocarbon.v1',family:approval.family,scopCode:previous?.scopCode??null,
    handoverDate:approval.profile==='GRE09_HYDROCARBON_PRIVATE04_V1'?null:previous?.handoverDate??'',
    senderRegistration:approval.senderRegistration,carrierRegistration:approval.carrierRegistration,vehicleAuthorization:approval.vehicleAuthorization};
}

export function GreDraftForm({values,onChange,capability,point,disabled,sourceType}:{
  values:GreDraftValues;onChange:(value:GreDraftValues)=>void;capability?:Capability;point:string;disabled:boolean;sourceType?:'09'|'31';
}) {
  const {api,catalog,companyId}=useWorkspace(),issuer=catalog?.companies.find(c=>String(c.id)===companyId);
  const party=issuer?{ruc:issuer.ruc,legalName:issuer.legalName}:undefined;
  const {profile,body,seriesCounterId}=values,approved=capability?.fiscal?.catalogue;
  const carrier=profile===carrierProfile,purchase=profile===purchaseProfile,isPublic=publicProfile(profile),hydro=profile?.startsWith('GRE09_HYDROCARBON_')??false;
  const approvedGoods=approved?.goods.filter(g=>hydro?g.classification==='HYDROCARBON':g.classification!=='HYDROCARBON')??[];
  const branchId=catalog?.emissionPoints.find(p=>p.id===point)?.branchId;
  const approvals=(approved?.hydrocarbonApprovals??[]).filter(a=>a.profile===profile&&a.branchId===branchId) as HydrocarbonApproval[];
  const scopeSeries=capability?.series.filter(s=>!profile||s.guideType===(carrier?'31':'09'))??[];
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
    const selected=scopeSeries.find(s=>s.id===seriesCounterId);
    const series=selected&&selected.guideType===(next===carrierProfile?'31':'09')?seriesCounterId:null;
    onChange({...values,profile:next,seriesCounterId:series,body:initialBody(body,next,party)});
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
  const vehicles=approved?.vehicles.filter(v=>carrier?!!v.tuc:!!v.registration)??[];
  const drivers=approved?.drivers??[];
  const driver=body.transport?.driver;
  const savedVehicle=vehicles.findIndex(v=>v.plate===body.transport?.vehicle?.plate&&(carrier?v.tuc===body.transport?.vehicle?.tuc:v.registration===body.transport?.vehicle?.registration));
  const savedDriver=drivers.findIndex(d=>d.identityNumber===driver?.identityNumber&&d.license===driver?.license);
  const items=body.items??[];
  const applyFuel=(index:string,itemIndex?:number)=>{
    const a=approvals[Number(index)];
    if(!a||index==='') return;
    let h=fuelCargo(body,a);
    if(a.profile===purchaseProfile&&itemIndex!==undefined) {
      const item=items[itemIndex];
      h={...h,items:h.items?.map((entry,n)=>n===itemIndex?{...entry,code:item.code??'',family:a.family}:entry)};
      update({hydrocarbon:h,supplier:a.supplier});
    } else if(a.profile==='GRE09_HYDROCARBON_PUBLIC01_V1') {
      update({hydrocarbon:h,carrier:{ruc:a.carrierRuc??'',legalName:a.carrierLegalName??''},mtcRegistration:a.mtcRegistration??''});
    } else update({hydrocarbon:h});
    setFuelIndex(index);
  };
  const setItem=(index:number,patch:NonNullable<GreDraftBody['items']>[number])=>{
    const list=items.map((row,n)=>n===index?{...row,...patch}:row);
    const h=body.hydrocarbon;
    if(purchase&&h&&patch.code!==undefined&&patch.code!==items[index]?.code) {
      update({items:list,hydrocarbon:{...h,items:list.map((item,i)=>i===index?{code:item.code??''}:h.items?.find(row=>row.code===item.code)??{code:item.code??''})}});
    } else update({items:list});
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

  return <fieldset disabled={disabled} className="grid min-w-0 gap-4 sm:grid-cols-2">
    <Field label="Título del borrador" value={values.title} maxLength={120} onChange={title=>onChange({...values,title})}/>
    <Choose label="Tipo y perfil GRE" value={profile??''} onChange={setProfile}
      options={[emptyChoice,...Object.entries(profiles).filter(([id])=>!sourceType||(id===carrierProfile?'31':'09')===sourceType).map(([value,label])=>({value,label}))]}/>
    <Choose label="Serie GRE de producción" value={seriesCounterId??''}
      onChange={value=>{
        referenceSequence.current++;
        setReferenceState({busy:false,message:''});
        onChange({...values,seriesCounterId:value||null});
      }}
      options={[emptyChoice,...(seriesCounterId&&!scopeSeries.some(s=>s.id===seriesCounterId)?[{value:seriesCounterId,label:'Serie guardada · pendiente de revisar'}]:[]),
        ...scopeSeries.map(s=>({value:s.id,label:s.series+(s.grant?.enabled?' · con concesión':' · pendiente de concesión')}))]}
      hint="La serie puede quedar pendiente mientras prepara el borrador."/>
    <Field label="Fecha y hora de emisión" type="datetime-local" value={toLocal(body.issueDate)} onChange={value=>update({issueDate:isoLocal(value)})}/>
    <Field label="Inicio del traslado" type="date" value={body.transferDate} onChange={transferDate=>update({transferDate})} disabled={carrier}/>
    {profile&&party&&!carrier&&<div className="self-center text-sm"><strong>Remitente</strong><br/>{body.sender?.legalName??party.legalName} · {body.sender?.ruc??party.ruc}
      {(body.sender?.ruc!==party.ruc||body.sender?.legalName!==party.legalName||purchase&&(body.recipient?.ruc!==party.ruc||body.recipient?.legalName!==party.legalName))&&<div><Button size="sm" variant="outline" onClick={()=>update({sender:party,...(purchase?{recipient:party}:{})})}>Usar datos actuales del emisor</Button></div>}
    </div>}
    {carrier?<div className="space-y-3 sm:col-span-2">
      <div className="grid gap-3 sm:grid-cols-3"><Field label="RUC remitente GRE 09" value={reference.issuerRuc} maxLength={11} onChange={v=>editReference('issuerRuc',v)}/>
        <Field label="Serie GRE 09" value={reference.series} maxLength={4} onChange={v=>editReference('series',v)}/>
        <Field label="Número GRE 09" value={reference.number} maxLength={8} onChange={v=>editReference('number',v)}/></div>
      <Button variant="outline" disabled={!seriesCounterId||referenceState.busy} onClick={()=>void loadReference()}>Cargar GRE 09 autorizada</Button>
      {referenceState.message&&<p role="status" className="text-sm">{referenceState.message}</p>}
      {body.reference09&&<p className="text-sm">GRE 09 {body.reference09.series}-{body.reference09.number} · {items.length} bienes cargados</p>}
    </div>:<>
      {!purchase&&<PartyFields label="del destinatario" value={body.recipient} onChange={recipient=>update({recipient})}/>}
      {purchase&&<PartyFields label="del proveedor" value={body.supplier} onChange={supplier=>update({supplier})}/>}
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
        if(v) update({transport:{...body.transport,vehicle:{plate:v.plate,...(carrier?{tuc:v.tuc}:{registration:v.registration})}}});
      }} options={[emptyChoice,...vehicles.map((v,i)=>({value:String(i),label:v.plate+' · '+(carrier?v.tuc:v.registration)}))]}
      hint={savedVehicle<0&&body.transport?.vehicle?.plate?'Guardado: '+body.transport.vehicle.plate:undefined}/>
      <Choose label="Conductor del catálogo" value={savedDriver<0?'':String(savedDriver)} onChange={i=>{
        const driver=i===''?null:drivers[Number(i)];
        if(driver) update({transport:{...body.transport,driver}});
      }} options={[emptyChoice,...drivers.map((d,i)=>({value:String(i),label:d.firstName+' '+d.lastName+' · '+d.license}))]}
      hint={savedDriver<0&&driver?.identityNumber?'Guardado: '+driver.identityNumber:undefined}/>
    </>}
    {isPublic&&!hydro&&<PartyFields label="del transportista" value={body.carrier} onChange={carrier=>update({carrier})}/>}
    {(carrier||isPublic&&!hydro)&&<Field label="Registro MTC" value={carrier?body.transport?.carrier?.mtcRegistration:body.mtcRegistration} maxLength={20}
      onChange={mtcRegistration=>carrier?update({transport:{...body.transport,carrier:{...party,...body.transport?.carrier,mtcRegistration}}}):update({mtcRegistration})}/>}
    {hydro&&!purchase&&<>
      <Choose label="Habilitación de combustible" value={fuelIndex} onChange={value=>applyFuel(value)}
        options={[emptyChoice,...approvals.map((a,i)=>({value:String(i),label:a.family+' · '+a.senderRegistration+' · '+a.validUntil}))]}
        hint={body.hydrocarbon?.family?'Guardado: '+body.hydrocarbon.family:undefined}/>
      <Field label="Código SCOP" value={body.hydrocarbon?.scopCode??''} maxLength={11} onChange={value=>cargo({schemaVersion:'factuez.gre-hydrocarbon.v1',scopCode:value||null})}/>
      {isPublic&&<Field label="Fecha de entrega al transportista" value={body.hydrocarbon?.handoverDate??''} type="date" onChange={handoverDate=>cargo({schemaVersion:'factuez.gre-hydrocarbon.v1',handoverDate})}/>}
    </>}
    {!carrier&&<div className="min-w-0 space-y-3 sm:col-span-2">
      <p className="text-sm font-medium">Bienes y cantidades</p>
      {items.map((item,i)=>{
        const options=approvals.map((a,index)=>({a,index})).filter(({a})=>a.profile===purchaseProfile&&a.family===approvedGoods.find(g=>g.code===item.code)?.family);
        const h=body.hydrocarbon?.items?.find(x=>x.code===item.code);
        const selected=options.find(({a})=>a.family===h?.family&&a.senderRegistration===body.hydrocarbon?.senderRegistration&&a.vehicleAuthorization===body.hydrocarbon?.vehicleAuthorization);
        return <div key={i} className="grid min-w-0 gap-3 rounded-lg border p-3 sm:grid-cols-2">
          <Choose label={'Bien '+(i+1)} value={approvedGoods.some(g=>g.code===item.code)?item.code??'':''} onChange={code=>{
            const good=approvedGoods.find(g=>g.code===code);
            if(good) setItem(i,{code:good.code,description:good.description,unitCode:good.unitCode});
          }} options={[emptyChoice,...approvedGoods.map(g=>({value:g.code,label:g.code+' · '+g.description+' · '+g.unitCode}))]}
          hint={item.code&&!approvedGoods.some(g=>g.code===item.code)?'Guardado: '+item.code+' · '+(item.description??''):undefined}/>
          <Field label={'Cantidad del bien '+(i+1)} value={item.quantity} maxLength={30} onChange={quantity=>setItem(i,{quantity})}/>
          {purchase&&<>
            <Choose label={'Habilitación del bien '+(i+1)} value={selected?String(selected.index):''} onChange={value=>applyFuel(value,i)}
              options={[emptyChoice,...options.map(({a,index})=>({value:String(index),label:a.family+' · '+a.vehiclePlate+' · '+a.validUntil}))]}/>
            <Field label={'SCOP del bien '+(i+1)} value={h?.scopCode??''} maxLength={11} onChange={scopCode=>cargo({
              schemaVersion:'factuez.gre-hydrocarbon.v2',items:items.map((row,n)=>n===i?{...h,code:row.code??'',scopCode}:body.hydrocarbon?.items?.find(x=>x.code===row.code)??{code:row.code??''}),
            })}/>
          </>}
          <div><Button variant="outline" size="sm" onClick={()=>update({items:items.filter((_,index)=>i!==index),
            ...(purchase&&body.hydrocarbon?{hydrocarbon:{...body.hydrocarbon,items:body.hydrocarbon.items?.filter(x=>x.code!==item.code)}}:{})})}>Quitar bien {i+1}</Button></div>
        </div>;
      })}
      <Button variant="outline" disabled={items.length>=100} onClick={()=>update({items:[...items,{quantity:''}]})}>Agregar bien</Button>
    </div>}
  </fieldset>;
}
