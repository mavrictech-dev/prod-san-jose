"use client";
import {useRef,useState} from 'react';
import {GRE_PRIVATE_VEHICLE_REGISTRATION_LABEL,GRE_VEHICLE_DETAIL_LIMITS,isGrePrivateVehicleRegistration,validateGreAdministration,type GreVehicle,type GreVehicleDetails,type GreDriver,type GreRoute} from '@factuez/contracts';
import {privateVehicleRegistrationHelp} from './production-guide-options';
import {Button} from '@factuez/ui/components/button';
import {Input} from '@factuez/ui/components/input';
import {Label} from '@factuez/ui/components/label';
import {Card,CardHeader,CardTitle,CardDescription,CardContent} from '@factuez/ui/components/card';
import {Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription,DialogFooter} from '@factuez/ui/components/dialog';
import {Table,TableHeader,TableHead,TableRow,TableBody,TableCell} from '@factuez/ui/components/table';
import {choiceClass} from './tax-policy-admin';
import {useGreAdministration} from './gre-administration-context';
type Kind='vehicles'|'drivers'|'routes';type Row=GreVehicle|GreDriver|GreRoute;
const names={vehicles:['Vehículos','vehículo'],drivers:['Conductores','conductor'],routes:['Rutas','ruta']}as const;
const title=(r:any)=>r.plate??r.name??`${r.firstName} ${r.lastName}`;
const detail=(r:Row)=>{
 if('plate' in r){
  const fiscal=r.tuc?'Transportista · TUC '+r.tuc:r.registration?'Privado · '+r.registration:'Privado · Sin dato MTC';
  return r.details?.osinergminRegistration?`${fiscal} · RH OSINERGMIN ${r.details.osinergminRegistration}`:fiscal;
 }
 if('origin' in r)return `${r.origin.ubigeo} · ${r.origin.address} → ${r.destination.ubigeo} · ${r.destination.address}`;
 return `${r.identityType==='1'?'DNI':'CE'} ${r.identityNumber} · licencia ${r.license}`;
};
const vehicleDetailFields = [
 ['osinergminRegistration','Registro de Hidrocarburos (RH) OSINERGMIN'],
 ['unitType','Tipo de unidad'],['make','Marca'],['model','Modelo'],['year','Año'],
 ['tractorPlate','Placa del tracto (si corresponde)'],['capacity','Capacidad'],['capacityUnit','Unidad de capacidad'],
 ['ownerRuc','RUC del titular'],['ownerLegalName','Razón social del titular'],['notes','Observaciones de características'],
] as const satisfies readonly (readonly [keyof GreVehicleDetails,string])[];
export function GreTransportAdmin({kind}:{kind:Kind}){
 const ctx=useGreAdministration(),[search,setSearch]=useState(''),[filter,setFilter]=useState('active'),[editor,setEditor]=useState<{id:string;active:boolean;fields:Record<string,string>}>(),[formError,setFormError]=useState(''),[fieldError,setFieldError]=useState(''),[change,setChange]=useState<Row>();
 const vehicleDetails=useRef<HTMLDetailsElement>(null);
 const vehicleFieldError=kind==='vehicles'&&fieldError.startsWith('vehicles.')?fieldError.split('.').at(-1):undefined;
 const vehicleInlineError=vehicleFieldError==='plate'||vehicleFieldError==='registration'||vehicleDetailFields.some(([key])=>key===vehicleFieldError);
 const rows=ctx.draft[kind]as Row[],visible=rows.filter(r=>(filter==='all'||r.active===(filter==='active'))&&`${title(r)} ${detail(r)}`.toLowerCase().includes(search.toLowerCase()));
 function open(r?:any){const fields:Record<string,string>=kind==='vehicles'?{plate:r?.plate??'',mode:r?.tuc?'public':'private',registration:r?.registration??r?.tuc??'',...r?.details}:kind==='drivers'?{identityType:r?.identityType??'1',identityNumber:r?.identityNumber??'',firstName:r?.firstName??'',lastName:r?.lastName??'',license:r?.license??''}:{name:r?.name??'',originUbigeo:r?.origin.ubigeo??'',originAddress:r?.origin.address??'',originEstablishment:r?.origin.establishmentCode??'',destinationUbigeo:r?.destination.ubigeo??'',destinationAddress:r?.destination.address??'',destinationEstablishment:r?.destination.establishmentCode??'',supplierRuc:r?.supplier?.ruc??'',supplierName:r?.supplier?.legalName??'',purchase:r?.supplier?'yes':'no'};setEditor({id:r?.id??crypto.randomUUID(),active:r?.active??true,fields});setFormError('');setFieldError('');}
 const update=(name:string,value:string)=>{
  ctx.markDirty();
  setFormError('');
  setFieldError('');
  setEditor(v=>v?{...v,fields:{...v.fields,[name]:value}}:v);
 };
 const input=(name:string,label:string,maxLength=300,help?:string)=>{
  const id='gre-admin-'+name;
  const invalid=kind==='vehicles'?vehicleFieldError===name:!!fieldError&&fieldError.toLowerCase().includes(name.toLowerCase().replace('origin','').replace('destination',''));
  const showError=!!formError&&(kind==='vehicles'?invalid:fieldError.endsWith(name)||fieldError.includes(name.replace('origin','origin.').replace('destination','destination.').toLowerCase()));
  const description=[help&&id+'-help',kind==='vehicles'&&showError&&id+'-error'].filter(Boolean).join(' ')||undefined;
  return <div key={name} className={`min-w-0 space-y-2 ${name==='notes'?'sm:col-span-2':''}`}>
   <Label htmlFor={id}>{label}</Label>
   <Input id={id} maxLength={maxLength} value={editor?.fields[name]??''} aria-describedby={description} aria-invalid={invalid} onChange={e=>update(name,name==='plate'||name==='tractorPlate'?e.target.value.toUpperCase():e.target.value)}/>
   {help&&<p id={id+'-help'} className="text-xs text-muted-foreground">{help}</p>}
   {showError&&<p id={id+'-error'} role={kind==='vehicles'?'alert':undefined} className="text-xs text-destructive">{formError}</p>}
  </div>;
 };
 function value(){
  const e=editor!,f=e.fields,base={id:e.id,active:e.active};
  if(kind==='vehicles'){
   const details:GreVehicleDetails={};
   for(const [key] of vehicleDetailFields)if(f[key])details[key]=f[key];
   return {...base,plate:f.plate,...(f.mode==='public'?{tuc:f.registration}:f.registration?{registration:f.registration}:{}),...(Object.keys(details).length?{details}:{})};
  }
  if(kind==='drivers')return {...base,identityType:f.identityType,identityNumber:f.identityNumber,firstName:f.firstName,lastName:f.lastName,license:f.license};
  return {...base,name:f.name,origin:{ubigeo:f.originUbigeo,address:f.originAddress,...(f.originEstablishment?{establishmentCode:f.originEstablishment}:{})},destination:{ubigeo:f.destinationUbigeo,address:f.destinationAddress,...(f.destinationEstablishment?{establishmentCode:f.destinationEstablishment}:{})},...(f.purchase==='yes'?{supplier:{ruc:f.supplierRuc,legalName:f.supplierName}}:{})};
 }
 async function save(){
  if(!editor)return;
  setFormError('');
  try{
   const row=value(),next={...ctx.draft,[kind]:rows.some(r=>r.id===row.id)?rows.map(r=>r.id===row.id?row:r):[...rows,row]};
   validateGreAdministration(next,ctx.draft.vehicles);
   if(await ctx.save(next))setEditor(undefined);
   else setFormError('No se confirmó el guardado. Conserve la edición y revise el mensaje de preparación.');
  }catch(e){
   const field=(e as {field?:string})?.field??'';
   if(vehicleDetails.current&&field.startsWith('vehicles.')&&field.includes('.details.'))vehicleDetails.current.open=true;
   setFormError(e instanceof Error?e.message:'Revise los campos');
   setFieldError(field);
  }
 }
 function close(){if(ctx.busy)return;if(ctx.locked){setEditor(undefined);return;}if(window.confirm('¿Cerrar y descartar la edición sin guardar?')){ctx.discard();setEditor(undefined);}}
 return <Card><CardHeader><CardTitle>{names[kind][0]}</CardTitle><CardDescription>Maestro de preparación del RUC. Guardado independiente de los demás módulos. Editar o desactivar no cambia el catálogo fiscal hasta publicar una revisión explícita.</CardDescription></CardHeader><CardContent className="space-y-4"><div className="flex flex-wrap gap-3"><Input className="min-w-0 flex-1" aria-label={'Buscar '+names[kind][0].toLowerCase()} placeholder={'Buscar '+names[kind][0].toLowerCase()} value={search} onChange={e=>setSearch(e.target.value)}/><select aria-label="Filtrar estado" className={choiceClass+' sm:w-44'} value={filter} onChange={e=>setFilter(e.target.value)}><option value="active">Activos</option><option value="inactive">Inactivos</option><option value="all">Todos</option></select><Button disabled={ctx.busy||ctx.locked} onClick={()=>open()}>{kind==='routes'?'Nueva ruta':'Nuevo '+names[kind][1]}</Button></div>
 {!visible.length?<p role="status" className="rounded border p-4">{rows.length?'No hay coincidencias con este filtro.':'Aún no hay registros. Use Nuevo '+names[kind][1]+' para guardar el primero; no necesita completar otras secciones.'}</p>:<><div className="hidden md:block"><Table><TableHeader><TableRow><TableHead>{names[kind][1]}</TableHead><TableHead>Datos</TableHead><TableHead>Estado</TableHead><TableHead>Acciones</TableHead></TableRow></TableHeader><TableBody>{visible.map(r=><TableRow key={r.id}><TableCell>{title(r)}</TableCell><TableCell className="max-w-md whitespace-normal break-words">{detail(r)}</TableCell><TableCell>{r.active?'Activo':'Inactivo'}</TableCell><TableCell><div className="flex gap-2"><Button variant="outline" disabled={ctx.busy||ctx.locked} onClick={()=>open(r)}>Editar</Button><Button variant="outline" disabled={ctx.busy||ctx.locked} onClick={()=>setChange(r)}>{r.active?'Desactivar':'Reactivar'}</Button></div></TableCell></TableRow>)}</TableBody></Table></div><div className="space-y-3 md:hidden">{visible.map(r=><section className="space-y-3 rounded-lg border p-4" key={r.id}><h2 className="font-semibold break-words">{title(r)} · {r.active?'Activo':'Inactivo'}</h2><p className="break-words text-sm">{detail(r)}</p><div className="flex flex-wrap gap-2"><Button variant="outline" disabled={ctx.busy||ctx.locked} onClick={()=>open(r)}>Editar</Button><Button variant="outline" disabled={ctx.busy||ctx.locked} onClick={()=>setChange(r)}>{r.active?'Desactivar':'Reactivar'}</Button></div></section>)}</div></>}
 <Dialog open={!!editor} onOpenChange={v=>{if(!v)close();}}><DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl"><DialogHeader><DialogTitle>{rows.some(r=>r.id===editor?.id)?'Editar':kind==='routes'?'Nueva':'Nuevo'} {names[kind][1]}</DialogTitle><DialogDescription>Complete datos reales revisados. Preparar este registro no acredita autorización oficial ni modifica una guía emitida.</DialogDescription></DialogHeader><form onSubmit={e=>{e.preventDefault();void save();}}><fieldset disabled={ctx.busy||ctx.locked} className="grid gap-4 sm:grid-cols-2">
 {kind==='vehicles'?<>
  <div className="min-w-0 space-y-2"><Label htmlFor="gre-admin-mode">Modalidad del vehículo</Label><select id="gre-admin-mode" className={choiceClass} value={editor?.fields.mode??'private'} onChange={e=>update('mode',e.target.value)}><option value="private">Transporte propio</option><option value="public">Transportista 31 · TUC</option></select></div>
  {input('plate','Placa',8)}
  {editor?.fields.mode==='public'
   ?input('registration','TUC',20,'Use letras mayúsculas y números para el TUC. Ingrese el RH OSINERGMIN en la ficha del vehículo.')
   :input('registration',GRE_PRIVATE_VEHICLE_REGISTRATION_LABEL,30,privateVehicleRegistrationHelp+' Use 10 a 15 letras mayúsculas o dígitos, sin espacios y con al menos un carácter distinto de cero.')}
  {editor?.fields.mode==='private'&&editor.fields.registration&&!isGrePrivateVehicleRegistration(editor.fields.registration)&&
   <p role="status" className="text-xs text-muted-foreground sm:col-span-2">Este valor no cumple el formato de las nuevas GRE privadas. Corríjalo según el documento o borre el campo y guarde si corresponde omitirlo.</p>}
  <details open ref={vehicleDetails} className="min-w-0 rounded-md border p-3 sm:col-span-2">
   <summary className="cursor-pointer text-sm font-semibold">Ficha del vehículo (opcional)</summary>
   <p className="my-3 text-xs text-muted-foreground">Ingrese los datos que figuran en la evidencia revisada para esta unidad. Copie el RH con sus guiones.</p>
   <div className="grid gap-3 sm:grid-cols-2">{vehicleDetailFields.map(([key,label])=>input(key,label,GRE_VEHICLE_DETAIL_LIMITS[key]))}</div>
  </details>
 </>:kind==='drivers'?<><div className="space-y-2"><Label htmlFor="gre-admin-identityType">Documento</Label><select id="gre-admin-identityType" className={choiceClass} value={editor?.fields.identityType??'1'} onChange={e=>update('identityType',e.target.value)}><option value="1">DNI</option><option value="4">Carné de extranjería</option></select></div>{input('identityNumber','Número de documento',12)}{input('firstName','Nombres',100)}{input('lastName','Apellidos',100)}{input('license','Licencia de conducir',10)}</>:<>{input('name','Nombre de la ruta',100)}<div><Label htmlFor="gre-admin-purchase">Uso de la ruta</Label><select id="gre-admin-purchase" className={choiceClass} value={editor?.fields.purchase??'no'} onChange={e=>update('purchase',e.target.value)}><option value="no">Traslado o venta</option><option value="yes">Compra privada · proveedor → comprador</option></select></div>{input('originUbigeo','Ubigeo de partida',6)}{input('destinationUbigeo','Ubigeo de llegada',6)}{input('originAddress','Dirección de partida')}{input('destinationAddress','Dirección de llegada')}{input('originEstablishment','Establecimiento de partida (cuando corresponda)',4)}{input('destinationEstablishment','Establecimiento de llegada (cuando corresponda)',4)}{editor?.fields.purchase==='yes'&&<><p className="text-sm sm:col-span-2">Compra 02: la llegada puede diferir de la sede emisora. Deje el código sin informar cuando no corresponda; si lo declara, partida pertenece al proveedor y llegada al emisor. 0000 sólo para la matriz real revisada, nunca como sustituto. Un código de local de tercero queda fuera de este perfil.</p>{input('supplierRuc','RUC del proveedor',11)}{input('supplierName','Razón social del proveedor',250)}</>}</>}
 </fieldset>{formError&&!vehicleInlineError&&<p role="alert" className="my-3 text-sm text-destructive">{formError}</p>}<DialogFooter className="mt-5"><Button type="button" variant="outline" disabled={ctx.busy} onClick={close}>{ctx.locked?'Conservar cambios y revisar':'Cancelar'}</Button><Button type="submit" disabled={ctx.busy||ctx.locked}>{ctx.busy?'Guardando…':'Guardar '+names[kind][1]}</Button></DialogFooter></form></DialogContent></Dialog>
 <Dialog open={!!change} onOpenChange={v=>{if(!v&&!ctx.busy)setChange(undefined);}}><DialogContent><DialogHeader><DialogTitle>{change?.active?'Desactivar':'Reactivar'} {change&&title(change)}</DialogTitle><DialogDescription>El cambio afecta sólo a la preparación. El catálogo fiscal y sus concesiones conservan la revisión publicada hasta que aplique otra explícitamente.</DialogDescription></DialogHeader><DialogFooter><Button variant="outline" disabled={ctx.busy} onClick={()=>setChange(undefined)}>Cancelar</Button><Button disabled={ctx.busy||ctx.locked} onClick={async()=>{if(!change)return;const next={...ctx.draft,[kind]:rows.map(r=>r.id===change.id?{...r,active:!r.active}:r)};await ctx.save(next);setChange(undefined);}}>Confirmar cambio de estado</Button></DialogFooter></DialogContent></Dialog>
 </CardContent></Card>;
}
