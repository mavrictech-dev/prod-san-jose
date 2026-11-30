"use client";
import {useState,useEffect,useRef} from 'react';
import type {GreVehicle} from '@factuez/contracts';
import type {HydrocarbonApproval,HydrocarbonFamily} from '@factuez/contracts/production-guides';
import {Input} from '@factuez/ui/components/input';
import {Label} from '@factuez/ui/components/label';
import {Button} from '@factuez/ui/components/button';
import {choiceClass} from './tax-policy-admin';
import {useWorkspace} from './provider';
/** Route digest is filled by the server from the selected immutable route. */
type Draft<A>=A extends unknown?Omit<A,'routeSha256'> & {routeIndex?:number;routeSha256?:string}:never;
export type ApprovalDraft=Draft<HydrocarbonApproval>;
export type ApprovalSaveError={message:string;field?:'geography'};
export function GreHydrocarbonReview({routes,vehicles,approvals,onChange,seed,expanded=false,operatorAttestation=false,saving=false,saveError,onApplyVehicleRegistration}:{routes:{name?:string;supplier?:{ruc:string;legalName:string};origin:{ubigeo:string;address?:string;establishmentCode?:string};destination:{ubigeo:string;address?:string;establishmentCode?:string}}[];vehicles:Pick<GreVehicle,'plate'|'details'>[];sourceUrl:string;sourceSha256:string;approvals:ApprovalDraft[];onChange:(v:ApprovalDraft[],operatorReviewConfirmed?:true)=>void;seed?:ApprovalDraft;expanded?:boolean;operatorAttestation?:boolean;saving?:boolean;saveError?:ApprovalSaveError;onApplyVehicleRegistration?:()=>void}){
 const {branchId,catalog}=useWorkspace(),[family,setFamily]=useState<HydrocarbonFamily>('DIESEL'),[operation,setOperation]=useState(expanded?'purchase':'private'),[route,setRoute]=useState(''),[sender,setSender]=useState(''),[carrier,setCarrier]=useState(''),[carrierReg,setCarrierReg]=useState(''),[carrierName,setCarrierName]=useState(''),[mtc,setMtc]=useState(''),[plate,setPlate]=useState(''),[vehicleReg,setVehicleReg]=useState(''),[transit,setTransit]=useState(''),[expiry,setExpiry]=useState(''),[geography,setGeography]=useState<'OUTSIDE_SPECIAL_ZONE'|'SPECIAL_ZONE'>('OUTSIDE_SPECIAL_ZONE'),[error,setError]=useState(''),[evidenceUrl,setEvidenceUrl]=useState(''),[evidenceSha,setEvidenceSha]=useState('');
 const priv=operation!=='public',purchase=operation==='purchase';
 const [reviewConfirmed,setReviewConfirmed]=useState(false);
 const [supplierRuc,setSupplierRuc]=useState(''),[supplierName,setSupplierName]=useState('');
 const selectedVehicle=vehicles.find(v=>v.plate===plate);
 const masterRegistration=operatorAttestation?selectedVehicle?.details?.osinergminRegistration:undefined;
 const previousRegistration=plate&&seed?.vehiclePlate===plate?seed.vehicleAuthorization:undefined;
 const mustApplyMaster=masterRegistration!==undefined&&vehicleReg!==masterRegistration;
 function selectVehicle(nextPlate:string){
  setPlate(nextPlate);
  if(operatorAttestation)setVehicleReg(vehicles.find(v=>v.plate===nextPlate)?.details?.osinergminRegistration??'');
 }
 function applyMasterRegistration(){
  if(masterRegistration===undefined)return;
  setVehicleReg(masterRegistration);
  setReviewConfirmed(false);
  setError('');
  onApplyVehicleRegistration?.();
 }
 const geographySelect=useRef<HTMLSelectElement>(null);
 const saveErrorAlert=useRef<HTMLParagraphElement>(null);
 const declaredSpecial=operatorAttestation&&geography==='SPECIAL_ZONE'&&family!=='GLP';
 const rejectedGeography=saveError?.field==='geography';
 useEffect(()=>{
  if(!saveError||saving)return;
  if(saveError.field==='geography')geographySelect.current?.focus();
  else saveErrorAlert.current?.focus();
 },[saveError,saving]);
 const field=(id:string,label:string,value:string,set:(s:string)=>void,type='text')=><div><Label htmlFor={id}>{label}</Label><Input id={id} type={type} value={value} onChange={e=>set(e.target.value)}/></div>;
 useEffect(()=>{if(!seed)return;setFamily(seed.family);setOperation(seed.profile==='GRE09_HYDROCARBON_PRIVATE02_V1'?'purchase':seed.profile==='GRE09_HYDROCARBON_PUBLIC01_V1'?'public':'private');setRoute(seed.routeIndex===undefined?'':String(seed.routeIndex));setSender(seed.senderRegistration);setCarrier(seed.carrierRuc??'');setCarrierName(seed.carrierLegalName??'');setCarrierReg(seed.carrierRegistration??'');setMtc(seed.mtcRegistration??'');setPlate(seed.vehiclePlate??'');setVehicleReg(seed.vehicleAuthorization??'');setTransit(seed.routeUbigeos.slice(1,-1).join(','));setExpiry(seed.validUntil.slice(0,10));setGeography(seed.geography);setEvidenceUrl(seed.sourceUrl??'');setEvidenceSha(seed.sourceSha256??'');setReviewConfirmed(false);if('supplier' in seed){setSupplierRuc(seed.supplier.ruc);setSupplierName(seed.supplier.legalName);}},[seed]);
 const fields=<div className="space-y-3" onChange={e=>{if((e.target as HTMLElement).id!=='fuel-review-confirmed'){setReviewConfirmed(false);setError('');}}}>
 {!operatorAttestation&&<p className="text-sm">Revise el recorrido completo y los registros vigentes. Diésel y gasoholes en zonas de régimen especial requieren revisión externa. GNV: pendiente definir suministro en estación o carga móvil GNC/GNL. Cada perfil requiere concesión nueva.</p>}
 {approvals.map((a,i)=><div key={i} className="flex flex-wrap justify-between gap-2 text-sm"><span className="min-w-0 break-words">{a.family} · {a.profile} · sede {catalog?.branches.find(b=>b.id===a.branchId)?.name??'sede por revisar'} · hasta {a.validUntil}</span><Button variant="outline" size="sm" onClick={()=>onChange(approvals.filter((_,n)=>n!==i))}>Retirar habilitación</Button></div>)}
 <div className="grid grid-cols-1 gap-3 sm:grid-cols-2"><div><Label htmlFor="fuel-family">Familia de combustible</Label><select id="fuel-family" className={choiceClass} value={family} onChange={e=>setFamily(e.target.value as HydrocarbonFamily)}>{['DIESEL','GASOHOL_PREMIUM','GASOHOL_REGULAR','GLP'].map(f=><option key={f}>{f}</option>)}</select></div>
 <div><Label htmlFor="fuel-profile-review">Operación revisada</Label><select id="fuel-profile-review" className={choiceClass} value={operation} onChange={e=>setOperation(e.target.value)}><option value="private">Entre establecimientos · privado 02 · motivo 04</option><option value="purchase">Compra · privado 02 · motivo 02 (diésel y gasoholes)</option><option value="public">Venta · contratado público 01 · motivo 01</option></select></div>
 <div><Label htmlFor="fuel-route-review">Ruta del catálogo</Label><select id="fuel-route-review" className={choiceClass} value={route} onChange={e=>{setRoute(e.target.value);const supplier=routes[Number(e.target.value)]?.supplier;if(supplier){setSupplierRuc(supplier.ruc);setSupplierName(supplier.legalName);}}}><option value="">Seleccione ruta</option>{routes.map((r,i)=><option key={i} value={i}>{r.name?`${r.name} - `:''}{r.origin.ubigeo} → {r.destination.ubigeo}</option>)}</select></div>
 <div className="min-w-0 space-y-1">
  <Label htmlFor="fuel-geography">Evaluación geográfica del recorrido</Label>
  <select id="fuel-geography" ref={geographySelect} className={choiceClass} value={geography} onChange={e=>setGeography(e.target.value as typeof geography)} aria-invalid={declaredSpecial||rejectedGeography||undefined} aria-describedby={operatorAttestation?'fuel-geography-help':undefined}>
   <option value="OUTSIDE_SPECIAL_ZONE">Fuera de zonas de régimen especial</option>
   <option value="SPECIAL_ZONE">Atraviesa, sale o llega a zona de régimen especial</option>
  </select>
  {operatorAttestation&&<div id="fuel-geography-help" role={declaredSpecial||rejectedGeography?'alert':undefined} className={`text-sm ${declaredSpecial||rejectedGeography?'text-destructive':'text-muted-foreground'}`}>
   {declaredSpecial?<>
    <p>El perfil GRE ordinario no permite guardar diésel ni gasoholes si el recorrido atraviesa, sale o llega a una zona de régimen especial. Para ese recorrido, gestione la revisión documental externa.</p>
    <p className="mt-1">Corrija la evaluación sólo si la revisión del trayecto completo confirma que la declaración era incorrecta.</p>
   </>:rejectedGeography?<>
    <p>{saveError.message}.</p>
    <p className="mt-1">Verifique los ubigeos de partida, llegada y tramos intermedios. Si corresponden al trayecto real, gestione la revisión documental externa. Corrija un ubigeo sólo si se registró por error.</p>
   </>:<p>Verifique el recorrido completo, incluidos los tramos intermedios.</p>}
  </div>}
 </div>
 {purchase&&<><p className="text-sm sm:col-span-2">La sede autoriza la serie; la llegada es la dirección real revisada y puede ser distinta. Revise la modalidad contractual del vehículo y la habilitación por familia, ruta y vehículo.</p>{route!==''&&routes[Number(route)]&&<p className="text-sm sm:col-span-2">Partida: {routes[Number(route)].origin.address} · {routes[Number(route)].origin.establishmentCode?`código declarado ${routes[Number(route)].origin.establishmentCode}`:'sin código declarado'}; llegada: {routes[Number(route)].destination.address} · {routes[Number(route)].destination.establishmentCode?`código declarado ${routes[Number(route)].destination.establishmentCode}`:'sin código declarado'}. 0000 declara la matriz real, nunca un valor sustituto.</p>}{field('fuel-supplier-ruc','RUC proveedor revisado (origen)',supplierRuc,setSupplierRuc)}{field('fuel-supplier-name','Razón social proveedor revisado',supplierName,setSupplierName)}</>}
 {field('fuel-transit','Ubigeos intermedios en orden (si corresponden, separados por coma)',transit,setTransit)}{field('fuel-sender-rh','Registro OSINERGMIN del remitente',sender,setSender)}
 {priv?<>
  <div className="min-w-0">
   <Label htmlFor="fuel-vehicle-review">Vehículo revisado</Label>
   <select id="fuel-vehicle-review" className={choiceClass} value={plate} onChange={e=>selectVehicle(e.target.value)}>
    <option value="">Seleccione vehículo</option>
    {plate&&!selectedVehicle&&<option value={plate} disabled>{plate} · no disponible</option>}
    {vehicles.map(v=><option key={v.plate}>{v.plate}</option>)}
   </select>
  </div>
  <div className="min-w-0 space-y-1">
   <Label htmlFor="fuel-vehicle-rh">Autorización OSINERGMIN del vehículo</Label>
   <Input id="fuel-vehicle-rh" value={vehicleReg} readOnly={masterRegistration!==undefined} onChange={e=>setVehicleReg(e.target.value)} aria-describedby={operatorAttestation?'fuel-vehicle-rh-source':undefined}/>
   {operatorAttestation&&<div id="fuel-vehicle-rh-source" className="space-y-1 break-words text-sm text-muted-foreground" aria-live="polite">
    {previousRegistration&&previousRegistration!==masterRegistration&&<p>RH de la revisión guardada: <span className="font-medium">{previousRegistration}</span>.</p>}
    {!plate?<p>Seleccione la placa para consultar el RH de su ficha.</p>:!selectedVehicle?<p>La placa de la revisión guardada ya no está activa. Seleccione un vehículo activo y revise su autorización.</p>:masterRegistration===undefined?<p>La ficha de {plate} no tiene RH. Revise la evidencia de esa unidad e indique la autorización manualmente.</p>:mustApplyMaster?<p>RH en el maestro de Vehículos de {plate}: <span className="font-medium">{masterRegistration}</span>. Compare los valores y revise la evidencia antes de usar el RH del maestro.</p>:<p>RH del maestro de Vehículos de {plate}. Verifique que corresponda a la evidencia que está revisando.</p>}
   </div>}
   {mustApplyMaster&&<Button type="button" variant="outline" size="sm" className="h-auto min-h-8 max-w-full whitespace-normal" onClick={applyMasterRegistration}>Usar RH del maestro</Button>}
  </div>
 </>:<>{field('fuel-carrier-review','RUC del transportista contratado',carrier,setCarrier)}{field('fuel-carrier-name-review','Razón social del transportista',carrierName,setCarrierName)}{field('fuel-carrier-mtc-review','Registro MTC del transportista',mtc,setMtc)}{field('fuel-carrier-rh','Registro OSINERGMIN del transportista',carrierReg,setCarrierReg)}</>}
 {field('fuel-validity','Válido hasta (revisión de registros y recorrido)',expiry,setExpiry,'date')}{field('fuel-evidence-url',operatorAttestation?'URL de evidencia (opcional)':'URL oficial de evidencia de registros y recorrido',evidenceUrl,setEvidenceUrl)}{field('fuel-evidence-sha',operatorAttestation?'SHA-256 de evidencia (opcional)':'SHA-256 de la evidencia revisada',evidenceSha,setEvidenceSha)}</div>
 {operatorAttestation&&<><p className="text-sm">Revisión declarada por operador. URL y SHA son opcionales; aportarlos no verifica automáticamente registros ni documentos externos. El servidor registra usuario y fecha de esta revisión.</p><label className="flex gap-3 text-sm"><input id="fuel-review-confirmed" type="checkbox" checked={reviewConfirmed} onChange={e=>setReviewConfirmed(e.target.checked)}/>Confirmo que revisé los registros vigentes del remitente y vehículo o transportista, la vigencia y el recorrido completo.</label></>}
 <Button variant="outline" className="h-auto min-h-9 max-w-full whitespace-normal text-left" disabled={saving||declaredSpecial} aria-describedby={declaredSpecial?'fuel-geography-help':undefined} onClick={()=>{const r=routes[Number(route)];if(!branchId||route===''||!r||!sender||!expiry||(operatorAttestation?!reviewConfirmed:!evidenceUrl||!evidenceSha)){setError('Complete sede, ruta, registros y vigencia; confirme la revisión requerida');return;}if(operatorAttestation&&priv&&(mustApplyMaster||!selectedVehicle||!vehicleReg)){setError(mustApplyMaster?'Compare los datos y use el RH del maestro para confirmar la nueva revisión':'Seleccione un vehículo activo y complete su autorización OSINERGMIN');return;}if(operatorAttestation&&((evidenceUrl.trim()&&(!/^https:\/\/(?:[a-z0-9-]+\.)*(?:sunat|osinergmin)\.gob\.pe\/[^\s]*$/.test(evidenceUrl.trim())||evidenceUrl.trim().length>2048))||(evidenceSha.trim()&&!/^[a-f0-9]{64}$/.test(evidenceSha.trim())))){setError('Si aporta evidencia, use una URL oficial HTTPS y un SHA-256 de 64 caracteres hexadecimales');return;}if(purchase&&(!/^\d{11}$/.test(supplierRuc)||!supplierName.trim()||family==='GLP')){setError('Compra privada requiere proveedor RUC y familia diésel/gasohol; GLP no está habilitado');return;}const mid=transit?transit.split(',').map(u=>u.trim()):[];if(mid.some(u=>!/^\d{6}$/.test(u))){setError('Use ubigeos de seis dígitos para el recorrido');return;}onChange([...approvals,{branchId,profile:purchase?'GRE09_HYDROCARBON_PRIVATE02_V1':priv?'GRE09_HYDROCARBON_PRIVATE04_V1':'GRE09_HYDROCARBON_PUBLIC01_V1',family,...(purchase?{supplier:{ruc:supplierRuc,legalName:supplierName.trim()}}:{}),routeIndex:Number(route),routeUbigeos:[r.origin.ubigeo,...mid,r.destination.ubigeo],geography,documentRegime:'ORDINARY_GRE',senderRegistration:sender,carrierRuc:priv?null:carrier,carrierLegalName:priv?null:carrierName,mtcRegistration:priv?null:mtc,carrierRegistration:priv?null:carrierReg,vehiclePlate:priv?plate:null,vehicleAuthorization:priv?vehicleReg:null,scopRequired:true,...(operatorAttestation?{reviewMethod:'OPERATOR_ATTESTED_V1',...(evidenceUrl.trim()?{sourceUrl:evidenceUrl.trim()}:{}),...(evidenceSha.trim()?{sourceSha256:evidenceSha.trim()}: {})}:{sourceUrl:evidenceUrl,sourceSha256:evidenceSha}),validUntil:expiry+'T23:59:59-05:00'} as ApprovalDraft],operatorAttestation?true:undefined);setError('');}}>{saving?'Guardando…':'Agregar habilitación para la sede activa'}</Button>
 {(error||saveError&&!rejectedGeography)&&<p role="alert" tabIndex={-1} ref={saveErrorAlert} className="break-words text-sm text-destructive">{error||saveError?.message}</p>}
 </div>;
 if(expanded)return <div className="rounded-lg border p-4">{fields}</div>;
 return <details className="rounded-lg border p-4"><summary className="cursor-pointer font-semibold">Habilitaciones de combustibles por sede ({approvals.length})</summary><div className="mt-3">{fields}</div></details>;
}
