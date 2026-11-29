"use client";
import {createContext,useContext,useState,useRef,useEffect,type ReactNode} from 'react';
import {usePathname,useRouter} from 'next/navigation';
import Link from 'next/link';
import {GRE_APPROVAL_SPECIAL_GEOGRAPHY,type GreAdministrationDraft,type GreAdministrationStatus} from '@factuez/contracts';
import {Button} from '@factuez/ui/components/button';
import {Card,CardHeader,CardTitle,CardContent,CardDescription} from '@factuez/ui/components/card';
import {ApiError,useWorkspace} from './provider';
import {ErrorState,Loading,PageHeading} from './common';
import {mergeGreAdministration,sameGreValue} from './gre-administration-merge';
export const greModules=[['vehicles','Vehículos','Placa, registro o TUC'],['drivers','Conductores','Documento y licencia'],['routes','Rutas','Partida, llegada y proveedor'],['goods','Bienes y unidades','Referencias al maestro actual'],['review','Revisión y habilitaciones','Publicación fiscal explícita'],['series','Series y permisos','Actor, perfil y vigencia']]as const;
type SaveResult={ok:true}|{ok:false;message:string;field?:'geography'};
type State={doc:GreAdministrationStatus;draft:GreAdministrationDraft;busy:boolean;locked:boolean;error?:string;markDirty:()=>void;discard:()=>void;save:(d:GreAdministrationDraft,reviewGoods?:boolean)=>Promise<boolean>;saveApproval:(d:GreAdministrationDraft)=>Promise<SaveResult>;action:(action:'publish'|'import')=>Promise<boolean>};
const Context=createContext<State|null>(null);
export function useGreAdministration(){const value=useContext(Context);if(!value)throw Error('Seleccione un emisor autorizado');return value;}
function Navigation(){return <nav aria-label="Administración GRE" className="mb-5 flex flex-wrap gap-3 text-sm"><Link className="underline" href="/guide-settings">Centro GRE</Link>{greModules.map(([path,label])=><Link className="underline" key={path} href={'/guide-settings/'+path}>{label}</Link>)}<Link className="underline" href="/guide-settings/declarations">Declaraciones anteriores</Link><Link className="underline" href="/guides">Volver a emisión y consulta</Link></nav>;}
export function GreAdministrationLayout({children}:{children:ReactNode}){
 const {companyId,branchId,catalog,user,can}=useWorkspace(),pathname=usePathname(),company=catalog?.companies.find(c=>String(c.id)===companyId),branch=catalog?.branches.find(b=>b.id===branchId);
 const declarations=pathname.endsWith('/declarations');const authorized=user?.scope.kind==='GLOBAL'&&user.roles.includes('ADMIN')&&can('sunat.configure');
 return <><PageHeading title="Administración de guías" eyebrow="GRE · Preparación por emisor" description="Prepare los maestros por etapas. Guardarlos no publica un catálogo ni concede permiso para emitir."/><p className="mb-4 break-words text-sm font-medium">{company?`${company.ruc} · ${company.legalName}`:'Seleccione un emisor en la cabecera'} · Sede: {branch?.name??'seleccione sede'} · GRE PRODUCTION · Ventas {company?.environment??'sin selección'}</p><Navigation/>{declarations?children:!company?<p role="status">Seleccione un emisor para abrir su preparación.</p>:!authorized?pathname==='/guide-settings'&&can('setup.manage')?<Card><CardContent className="pt-6"><p>Puede administrar sus declaraciones anteriores. Los maestros GRE requieren administrador general con permiso SUNAT.</p><Link className="underline" href="/guide-settings/declarations">Abrir declaraciones del emisor</Link></CardContent></Card>:<ErrorState message="Se requiere administrador general vigente con permiso de configuración SUNAT."/>:<Provider key={`${user!.sub}:${company.id}`} companyId={company.id} ruc={company.ruc}>{children}</Provider>}</>;
}
function Provider({companyId,ruc,children}:{companyId:number;ruc:string;children:ReactNode}){
 const {api,setDirty}=useWorkspace(),router=useRouter(),path=`/api/v1/setup/sunat/${companyId}/PRODUCTION/guides/administration`;
 const [doc,setDoc]=useState<GreAdministrationStatus>(),[draft,setDraft]=useState<GreAdministrationDraft>(),[error,setError]=useState<string>(),[busy,setBusy]=useState(false),[changed,setChanged]=useState(false),[locked,setLocked]=useState(false),[latest,setLatest]=useState<GreAdministrationStatus>(),[choices,setChoices]=useState<Record<string,'local'|'remote'>>({}),[notice,setNotice]=useState('');
 const alive=useRef(true),flight=useRef(false),generation=useRef(0),unsaved=useRef(false),controller=useRef<AbortController|undefined>(undefined);
 const check=(v:GreAdministrationStatus)=>{if(v.version!=='factuez.gre-administration-status.v1'||v.companyId!==companyId||v.issuerRuc!==ruc||!Number.isSafeInteger(v.revision))throw Error('Respuesta ajena al emisor; no se aplicó a la pantalla');return v;};
 async function load(){const current=++generation.current;controller.current?.abort();const c=new AbortController();controller.current=c;try{const value=check(await api<GreAdministrationStatus>(path,{signal:AbortSignal.any([c.signal,AbortSignal.timeout(15000)])}));if(alive.current&&current===generation.current){if(locked)setLatest(value);else{setDoc(value);setDraft(value.draft);}setError(undefined);}}catch(e){if(alive.current&&!c.signal.aborted)setError(e instanceof Error?e.message:'No se pudo leer la preparación');}}
 useEffect(()=>{alive.current=true;void load();return()=>{alive.current=false;generation.current++;controller.current?.abort();};},[]);
 useEffect(()=>{unsaved.current=changed;setDirty(changed);return()=>setDirty(false);},[changed,setDirty]);
 const discard=()=>{if(doc)setDraft(structuredClone(doc.draft));setChanged(false);unsaved.current=false;setDirty(false);};
 useEffect(()=>{const guard=(e:MouseEvent)=>{const anchor=(e.target as HTMLElement)?.closest?.('a[href]');if(!unsaved.current||!anchor||e.metaKey||e.ctrlKey||e.shiftKey||anchor.getAttribute('target')==='_blank')return;const u=new URL((anchor as HTMLAnchorElement).href);if(u.origin!==location.origin||u.href===location.href)return;e.preventDefault();e.stopPropagation();if(window.confirm('Hay cambios sin guardar. ¿Descartarlos para cambiar de módulo?')){discard();router.push(u.pathname+u.search+u.hash);}};document.addEventListener('click',guard,true);const navigation=(window as any).navigation;const traverse=(e:any)=>{if(e.navigationType==='traverse'&&unsaved.current&&e.cancelable){if(!window.confirm('Hay cambios sin guardar. ¿Descartarlos y volver?'))e.preventDefault();else discard();}};navigation?.addEventListener('navigate',traverse);return()=>{document.removeEventListener('click',guard,true);navigation?.removeEventListener('navigate',traverse);};},[doc,router]);
 async function write(target:GreAdministrationDraft,reviewGoods:boolean,options?:{action?:'publish'|'import';keepInEditor?:boolean}):Promise<SaveResult>{
  const {action,keepInEditor}=options??{};
  const uncertain='No se pudo confirmar el guardado. Consulte la versión guardada antes de volver a enviar.';
  if(!doc||flight.current||locked)return {ok:false,message:uncertain};
  flight.current=true;setBusy(true);setError(undefined);setNotice('');setChanged(true);
  if(!action&&!keepInEditor)setDraft(target);
  const current=++generation.current;
  let readingBack=false;
  try{
   const response=check(await api<GreAdministrationStatus>(path+(action?'/'+action:''),{method:action?'POST':'PUT',signal:AbortSignal.timeout(65000),body:JSON.stringify(action?{expectedRevision:doc.revision,expectedCatalogueRevision:doc.catalogueRevision,confirmed:true}:{expectedRevision:doc.revision,draft:target,reviewGoods})}));
   if(!alive.current||current!==generation.current)return {ok:false,message:uncertain};
   if(action==='publish'?response.catalogueRevision!==doc.catalogueRevision+1:response.revision!==doc.revision+1)throw Error();
   readingBack=true;
   const persisted=check(await api<GreAdministrationStatus>(path,{signal:AbortSignal.timeout(15000)}));
   if(!alive.current||current!==generation.current)return {ok:false,message:uncertain};
   if(response.revision!==persisted.revision||response.catalogueRevision!==persisted.catalogueRevision||!sameGreValue(response.draft,persisted.draft))throw Error();
   setDoc(persisted);setDraft(persisted.draft);setChanged(false);setDirty(false);setNotice(action==='publish'?'Catálogo revisado publicado. Revalide las concesiones; no se autorizó ninguna emisión.':action==='import'?'Catálogo importado explícitamente a la preparación; revise antes de publicar.':'Guardado y releído. El catálogo fiscal no cambió.');
   return {ok:true};
  }catch(e){
   const publicError=e instanceof ApiError&&typeof e.message==='string'&&e.message.trim()&&((e.status>=400&&e.status<500)||(e.status===503&&e.code==='SERVICE_UNAVAILABLE'&&e.requestId));
   const rejected=!readingBack&&e instanceof ApiError&&[400,403,401,422].includes(e.status);
   const message=publicError?e.message:uncertain;
   if(alive.current&&current===generation.current){
    if(!rejected){
     if(keepInEditor)setDraft(target);
     setLocked(true);setChanged(true);
    }
    if(!keepInEditor||!rejected)setError(message);
   }
   const field=rejected&&e.code===GRE_APPROVAL_SPECIAL_GEOGRAPHY?'geography':undefined;
   return {ok:false,message,field};
  }finally{flight.current=false;if(alive.current)setBusy(false);}
 }
 const summary=(which:GreAdministrationDraft,key:string)=>{
  if(key==='goods')return which.goodsCodes.map(code=>doc?.goods.items.find(g=>g.code===code)?.description??code).join(', ')||'Sin bienes seleccionados';
  const [group,id]=key.split(':'),row=(which as any)[group]?.find((v:any)=>v.id===id);
  if(!row)return 'Registro ausente';
  if(group==='vehicles')return [row.plate,row.registration??row.tuc,row.active?'Activo':'Inactivo'].join(' · ');
  if(group==='drivers')return [row.firstName,row.lastName,row.identityNumber,row.license,row.active?'Activo':'Inactivo'].join(' · ');
  if(group==='routes')return [row.name,row.origin.address+' → '+row.destination.address,row.supplier?.legalName??'',row.active?'Activo':'Inactivo'].filter(Boolean).join(' · ');
  return [row.value.family,row.value.senderRegistration,row.value.validUntil,row.active?'Activa':'Inactiva'].join(' · ');
 };
 const merge=doc&&draft&&latest?mergeGreAdministration(doc.draft,draft,latest.draft,choices):undefined;
 return <>{error&&<ErrorState message={error} retry={!busy?load:undefined}/>} {!doc||!draft?!error&&<Loading/>:<Context.Provider value={{doc,draft,busy,locked,error,markDirty:()=>setChanged(true),discard,save:async(d,r=false)=>(await write(d,r)).ok,saveApproval:d=>write(d,false,{keepInEditor:true}),action:async a=>(await write(draft,false,{action:a})).ok}}>
 {locked&&<Card><CardHeader><CardTitle>Revise el resultado antes de volver a guardar</CardTitle><CardDescription>Se conservaron sus cambios. Un conflicto o una respuesta perdida no se reintentan automáticamente.</CardDescription></CardHeader><CardContent className="space-y-3"><Button disabled={busy} onClick={()=>void load()}>Consultar versión guardada</Button>{latest&&merge&&<><p>Versión guardada {latest.revision}; catálogo {latest.catalogueRevision}. Compare las modificaciones antes de continuar.</p>{merge.conflicts.map(c=><div className="flex flex-wrap gap-3 rounded border p-3" key={c.key}><div className="min-w-0 flex-1 break-words text-sm"><strong>{c.label}</strong><p>Mi edición: {summary(draft,c.key)}</p><p>Guardada: {summary(latest.draft,c.key)}</p></div><Button variant="outline" onClick={()=>setChoices(v=>({...v,[c.key]:'local'}))}>Conservar mi edición</Button><Button variant="outline" onClick={()=>setChoices(v=>({...v,[c.key]:'remote'}))}>Conservar edición guardada</Button></div>)}<Button disabled={merge.conflicts.length>0} onClick={()=>{setDoc(latest);setDraft(merge.value);setLocked(false);setLatest(undefined);setChoices({});setChanged(!sameGreValue(merge.value,latest.draft));setError(undefined);setNotice('Versión conciliada para revisión. Guarde sólo después de comprobar sus cambios.');}}>Aplicar comparación y revisar</Button></>}</CardContent></Card>}
 {notice&&<p role="status" className="mb-4 rounded-lg border p-3 text-sm">{notice}</p>}{children}
 </Context.Provider>}</>;
}
export function GreAdministrationCenter(){const {doc,draft}=useGreAdministration();const counts:Record<string,number>={vehicles:draft.vehicles.filter(r=>r.active).length,drivers:draft.drivers.filter(r=>r.active).length,routes:draft.routes.filter(r=>r.active).length,goods:draft.goodsCodes.length,review:draft.approvals.filter(r=>r.active).length};return <div className="space-y-5"><Card><CardHeader><CardTitle>Preparación y revisión fiscal son estados distintos</CardTitle><CardDescription>Preparación guardada: revisión {doc.revision}. Catálogo fiscal: {doc.catalogueRevision?`revisión ${doc.catalogueRevision}`:'aún no publicado'}. Puede guardar un vehículo o conductor antes de completar los demás módulos.</CardDescription></CardHeader><CardContent><p className="text-sm">Para Compra de combustible con transporte propio: registre proveedor y ruta hacia la dirección real de llegada, vehículo y conductor; seleccione los bienes actuales y revise la habilitación de cada familia. El SCOP se ingresa por producto en cada operación.</p></CardContent></Card><div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{greModules.map(([path,title,description])=><Card key={path}><CardHeader><CardTitle>{title}</CardTitle><CardDescription>{description}</CardDescription></CardHeader><CardContent>{path!=='series'&&<p className="mb-3 text-sm">{counts[path]??0} {path==='goods'?'seleccionados':'activos'}</p>}<Link className="font-medium underline" href={'/guide-settings/'+path}>Administrar {title.toLowerCase()}</Link></CardContent></Card>)}</div><Card><CardHeader><CardTitle>Declaraciones anteriores del emisor</CardTitle><CardDescription>Se conservan sin migrarlas ni convertirlas en autoridad fiscal.</CardDescription></CardHeader><CardContent><Link className="underline" href="/guide-settings/declarations">Abrir productos y rutas declarados</Link></CardContent></Card></div>;}
