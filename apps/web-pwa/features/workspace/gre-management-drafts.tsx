'use client';

import {useEffect,useRef,useState} from 'react';
import {
  GRE_MANAGEMENT_PATH,GRE_DRAFT_STATES,type GreDraft,type GreDraftAttempt,type GreDraftDetail,
  type GreDraftReconcile,type GreDraftReview,type GreDraftState,type GreDraftValues,type GreManagementPage,type GreManagementReceipt,
} from '@factuez/contracts';
import {Button} from '@factuez/ui/components/button';
import {Input} from '@factuez/ui/components/input';
import {Label} from '@factuez/ui/components/label';
import {Card,CardContent,CardHeader,CardTitle} from '@factuez/ui/components/card';
import {ApiError,useResource,useWorkspace} from './provider';
import {ErrorState,Loading} from './common';
import {choiceClass} from './tax-policy-admin';
import {profiles,type Capability} from './production-guide-options';
import {GreDraftForm} from './gre-draft-form';

const stateLabels:Record<GreDraftState,string>={EDITABLE:'Editable',ARCHIVED:'Archivado',CONFIRMING:'Por conciliar',RESERVED:'Reservado'};
const empty:GreDraftValues={title:'',seriesCounterId:null,profile:null,body:{}};
type PendingConfirmation={operationId:string;revision:number;fenceOperationId?:string;fenceMode?:'existing'|'absent';fenceRevision?:number};
type DraftVersion={revision:number;action:string;createdAt:string;snapshot:GreDraft};
const textError=(value:unknown)=>value instanceof Error?value.message:'No se completó la operación.';
function endpoint(companyId:string,path:string,query:Record<string,string>={}) {
  return GRE_MANAGEMENT_PATH+path+'?'+new URLSearchParams({companyId,...query});
}
function valuesFrom(draft?:GreDraft):GreDraftValues {
  return draft?{title:draft.title,body:draft.body,profile:draft.profile,seriesCounterId:draft.seriesCounterId}:empty;
}
function readPending(key:string) {
  try {
    const raw=localStorage.getItem(key);
    if(!raw)return null;
    const p=JSON.parse(raw) as PendingConfirmation;
    return typeof p.operationId==='string'&&Number.isSafeInteger(p.revision)?p:null;
  } catch {return null;}
}
function storePending(key:string,value:PendingConfirmation|null) {
  if(value) localStorage.setItem(key,JSON.stringify(value));
  else localStorage.removeItem(key);
}

export function GreDraftWorkspace({point,selected,onSelect,capability,onIssued}:{
  point:string;selected:string|null;onSelect:(id:string|null)=>void;capability?:Capability;onIssued:(id:string)=>void;
}) {
  const {companyId,can,dirty}=useWorkspace();
  const [state,setState]=useState<GreDraftState|''>(''),[cursor,setCursor]=useState('');
  const [creating,setCreating]=useState(false);
  const list=useResource<GreManagementPage<GreDraft>>(endpoint(companyId,'/drafts',{
    ...(point?{pointId:point}:{}),...(state?{state}:{}),...(cursor?{cursor}:{}),
  }));
  const detail=useResource<GreDraftDetail>(selected?endpoint(companyId,'/drafts/'+selected):undefined);
  const [cachedDetail,setCachedDetail]=useState<GreDraftDetail>();
  useEffect(()=>{
    if(detail.data&&detail.data.draft.id===selected) setCachedDetail(detail.data);
  },[detail.data,selected]);
  const activeDetail=detail.data?.draft.id===selected?detail.data:cachedDetail?.draft.id===selected?cachedDetail:undefined;
  function open(id:string|null,newDraft=false) {
    if(dirty&&!window.confirm('Hay cambios sin guardar. ¿Cambiar de borrador?'))return;
    onSelect(id);setCreating(newDraft);
  }
  function refresh() {detail.reload();list.reload();}
  return <div className="space-y-5">
    <Card><CardHeader><CardTitle role="heading" aria-level={2}>Borradores propios</CardTitle></CardHeader><CardContent className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1"><Label htmlFor="gre-draft-state">Filtrar por estado</Label>
          <select id="gre-draft-state" className={choiceClass} value={state} onChange={e=>{setState(e.target.value as GreDraftState|'');setCursor('');}}>
            <option value="">Todos</option>{GRE_DRAFT_STATES.map(s=><option key={s} value={s}>{stateLabels[s]}</option>)}
          </select>
        </div>
        {point&&can('document.issue')&&<Button onClick={()=>open(null,true)}>Nuevo borrador</Button>}
      </div>
      {list.error?<ErrorState message={list.error} retry={list.reload}/>:!list.data?<Loading/>:list.data.items.length===0?<p>No hay borradores en este filtro.</p>:
        list.data.items.map(item=><button type="button" key={item.id} aria-pressed={item.id===selected}
          className="flex w-full flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-sm focus-visible:ring-2"
          onClick={()=>open(item.id)}>
          <span className="break-all font-medium">{item.title||'Borrador sin título'}</span>
          <span>{stateLabels[item.state]} · revisión {item.revision}</span>
        </button>)}
      {(cursor||list.data?.nextCursor)&&<div className="flex gap-2">
        {cursor&&<Button variant="outline" onClick={()=>setCursor('')}>Primera página</Button>}
        {list.data?.nextCursor&&<Button variant="outline" onClick={()=>setCursor(list.data!.nextCursor!)}>Más borradores</Button>}
      </div>}
    </CardContent></Card>
    {selected&&detail.error&&<ErrorState message={detail.error} retry={refresh}/>}
    {selected&&!activeDetail&&!detail.error&&<Loading/>}
    {(!detail.error&&(activeDetail||creating))&&<DraftEditor key={selected??'new'} point={point}
      detail={creating?undefined:activeDetail} capability={capability} refresh={refresh}
      onSaved={id=>{onSelect(id);setCreating(false);refresh();}} onIssued={onIssued}/>}
  </div>;
}

function DraftEditor({point,detail,capability,refresh,onSaved,onIssued}:{
  point:string;detail?:GreDraftDetail;capability?:Capability;refresh:()=>void;onSaved:(id:string)=>void;onIssued:(id:string)=>void;
}) {
  const {companyId,user,api,can,setDirty}=useWorkspace();
  const [values,change]=useState(()=>valuesFrom(detail?.draft));
  const [changed,setChanged]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,fail]=useState<string>();
  const [notice,inform]=useState<string>();
  const [review,setReview]=useState<GreDraftReview>();
  const [checked,setChecked]=useState(false);
  const [showFence,setShowFence]=useState(false);
  const [reason,setReason]=useState('');
  const [showHistory,setShowHistory]=useState(false);
  const [historyCursor,setHistoryCursor]=useState('');
  const [attempt,setAttempt]=useState(detail?.attempt??null);
  const [pending,setPending]=useState<PendingConfirmation|null>(null);
  const [pendingChange,setPendingChange]=useState<string|null>(null);
  const [pendingLoaded,markPendingLoaded]=useState(false);
  const flight=useRef<AbortController|null>(null);
  const alive=useRef(true);
  const draft=detail?.draft,id=draft?.id,base=id?'/drafts/'+id:'/drafts';
  const storageKey=id?'factuez.gre.confirm:'+user?.sub+':'+companyId+':'+id:'';
  useEffect(()=>{
    alive.current=true;
    return ()=>{alive.current=false;flight.current?.abort();};
  },[]);
  useEffect(()=>{
    setPending(storageKey?readPending(storageKey):null);
    markPendingLoaded(true);
  },[storageKey]);
  useEffect(()=>{
    if(!changed&&!flight.current) change(valuesFrom(detail?.draft));
    if(detail?.attempt)setAttempt(detail.attempt);
  },[detail,changed]);
  useEffect(()=>{
    setDirty(changed);
    return ()=>setDirty(false);
  },[changed,setDirty]);
  const history=useResource<GreManagementPage<DraftVersion>>(showHistory&&id?endpoint(companyId,base+'/versions',historyCursor?{cursor:historyCursor}:{}):undefined);
  const activeAttempt=attempt?.state==='FROZEN'?attempt:detail?.attempt?.state==='FROZEN'?detail.attempt:null;
  const operationId=pending?.operationId??activeAttempt?.operationId;
  const uncertain=!!operationId||draft?.state==='CONFIRMING';
  const editable=(!draft||draft.state==='EDITABLE')&&!uncertain&&!pendingChange&&pendingLoaded&&can('document.issue');
  const reservedId=attempt?.state==='RESERVED'?attempt.documentId:draft?.documentId;
  async function perform<T>(work:(signal:AbortSignal)=>Promise<T>,done:(result:T)=>void,onFailure?:(e:unknown)=>void) {
    if(flight.current)return;
    const controller=new AbortController();
    flight.current=controller;
    setBusy(true);fail(undefined);inform(undefined);
    try {
      const result=await work(AbortSignal.any([controller.signal,AbortSignal.timeout(28_000)]));
      if(alive.current&&!controller.signal.aborted) done(result);
    } catch(e) {
      if(alive.current&&!controller.signal.aborted) {
        fail(textError(e));
        onFailure?.(e);
      }
    } finally {
      if(alive.current){flight.current=null;setBusy(false);}
    }
  }
  const post=<T,>(route:string,body:unknown,signal:AbortSignal)=>api<T>(endpoint(companyId,route),{method:'POST',body:JSON.stringify(body),signal});
  function edit(value:GreDraftValues) {change(value);setChanged(true);setReview(undefined);setChecked(false);fail(undefined);inform(undefined);}
  function saved(receipt:GreManagementReceipt,message:string) {
    setPendingChange(null);setChanged(false);inform(message);
    if('draftId' in receipt.result)onSaved(receipt.result.draftId);
  }
  function writeFailure(error:unknown) {
    if(error instanceof ApiError&&[400,401,403,404,409].includes(error.status)&&error.code!=='GRE_MANAGEMENT_CONCURRENT') {
      setPendingChange(null);
      if(error.status===409)refresh();
    }
  }
  function save() {
    if(!editable||!point||flight.current)return;
    const operationId=crypto.randomUUID();
    const payload={operationId,...values,...(draft?{expectedRevision:draft.revision}:{pointId:point})};
    setPendingChange(operationId);
    void perform(s=>post<GreManagementReceipt>(draft?base+'/edit':base,payload,s),r=>saved(r,'Borrador guardado.'),writeFailure);
  }
  function mutate(action:'archive'|'restore'|'duplicate') {
    if(!draft||uncertain||changed||pendingChange||flight.current)return;
    if(action!=='duplicate'&&!window.confirm(action==='archive'?'¿Archivar este borrador? Podrá restaurarlo.':'¿Restaurar este borrador?'))return;
    const body={operationId:crypto.randomUUID(),expectedRevision:draft.revision,
      ...(action==='duplicate'?{title:(draft.title?'Copia de '+draft.title:'Copia de borrador').slice(0,120)}:{confirmed:true})};
    setPendingChange(body.operationId);
    void perform(s=>post<GreManagementReceipt>(base+'/'+action,body,s),r=>saved(r,action==='duplicate'?'Borrador duplicado.':action==='archive'?'Borrador archivado.':'Borrador restaurado.'),writeFailure);
  }
  function reviewDraft() {
    if(!draft||!editable||changed)return;
    void perform(signal=>api<GreDraftReview>(endpoint(companyId,base+'/review'),{signal}),r=>{setReview(r);setChecked(false);});
  }
  function keepPending(value:PendingConfirmation|null) {
    storePending(storageKey,value);
    setPending(value);
  }
  function acceptAttempt(value:GreDraftAttempt) {
    setAttempt(value);
    if(value.state!=='FROZEN') {
      keepPending(null);setShowFence(false);setReason('');
      if(value.state==='RESERVED')inform('Numeración reservada. Consulte el estado fiscal en Emitidas.');
      else inform('Conciliado sin reserva. Puede preparar una nueva confirmación.');
    } else inform('La confirmación quedó pendiente de conciliación.');
    refresh();
  }
  function confirmIssue() {
    if(!draft||!review?.reviewSha256||!checked||uncertain||flight.current||changed)return;
    const current={operationId:crypto.randomUUID(),revision:review.revision};
    try {keepPending(current);}catch{fail('No se pudo conservar el identificador para recuperar esta confirmación.');return;}
    setReview(undefined);setChecked(false);
    void perform(s=>post<GreDraftAttempt>(base+'/confirm',{
      operationId:current.operationId,expectedRevision:review.revision,reviewSha256:review.reviewSha256,confirmed:true,datesAndScopReviewed:true,
    },s),acceptAttempt,()=>refresh());
  }
  function acceptFence(result:GreManagementReceipt) {
    if(result.action!=='FENCE_NO_RESERVATION')throw Error('El recibo no corresponde a la conciliación.');
    if(result.result.state==='RESERVED'){
      keepPending(null);setShowFence(false);setReason('');refresh();
      inform('La reserva ya existe. Consulte el documento en Emitidas.');
      return;
    }
    if(result.result.draftId!==id)throw Error('El recibo no corresponde al borrador abierto.');
    keepPending(null);setAttempt(null);setShowFence(false);setReason('');refresh();
    inform('Conciliado sin reserva. Puede preparar una nueva confirmación.');
  }
  function recover() {
    if(!operationId)return;
    void perform(async signal=>{
      const read=<T,>(id:string)=>api<T>(endpoint(companyId,id),{signal});
      if(pending?.fenceOperationId) {
        try {return await read<GreManagementReceipt>('/commands/'+pending.fenceOperationId);}
        catch(e){if(!(e instanceof ApiError&&e.status===404))throw e;}
      }
      try {return await read<GreDraftAttempt>('/attempts/'+operationId);}
      catch(e){if(!(e instanceof ApiError&&e.status===404))throw e;}
      try {return await read<GreManagementReceipt>('/commands/'+operationId);}
      catch(e){if(!(e instanceof ApiError&&e.status===404))throw e;return null;}
    },r=>{
      if(!r){inform('Aún no hay un resultado durable. La confirmación sigue pendiente.');return;}
      if('action' in r)acceptFence(r);
      else acceptAttempt(r);
    });
  }
  function fence() {
    if(!operationId||!draft||reason.trim().length<5||flight.current)return;
    const current=pending??{operationId,revision:activeAttempt?.draftRevision??draft.revision};
    const next={...current,fenceOperationId:current.fenceOperationId??crypto.randomUUID(),
      fenceMode:current.fenceMode??(activeAttempt?'existing':'absent') as 'existing'|'absent',
      fenceRevision:current.fenceRevision??(activeAttempt?.revision??draft.revision)};
    try {keepPending(next);}catch{fail('No se pudo conservar el identificador de conciliación.');return;}
    const body:GreDraftReconcile={
      operationId:next.fenceOperationId,confirmed:true,action:'FENCE_NO_RESERVATION',reason,
      ...(next.fenceMode==='existing'?{expectedRevision:next.fenceRevision}:{draftId:draft.id,expectedDraftRevision:next.fenceRevision}),
    };
    void perform(s=>post<GreManagementReceipt>('/attempts/'+operationId+'/reconcile',body,s),acceptFence,e=>{
      if(e instanceof ApiError&&['GRE_MANAGEMENT_OPERATION_PRESENT','GRE_MANAGEMENT_REVISION_CONFLICT'].includes(e.code??'')) {
        keepPending({operationId:next.operationId,revision:next.revision});refresh();
      }
    });
  }
  const title=draft?.title||'Nuevo borrador';
  return <Card><CardHeader><CardTitle role="heading" aria-level={2} className="[overflow-wrap:anywhere]">{title}</CardTitle></CardHeader><CardContent className="space-y-5">
    <p className="text-sm text-muted-foreground">Guardar permite continuar más tarde. La numeración se reserva al confirmar la emisión.</p>
    {draft?.sourceDocumentId&&<div className="space-y-1 rounded-lg border p-3 text-sm">
      <p>{draft.sourceKind==='CORRECTION'?'Borrador de corrección vinculado a la guía original.':'Borrador de reemplazo vinculado a una gestión reportada.'}</p>
      {detail?.originReason&&<p><strong>Motivo original:</strong> {detail.originReason}</p>}
      <p>Revise las fechas, la serie, los bienes y el SCOP antes de confirmar.</p>
      <Button variant="outline" size="sm" onClick={()=>onIssued(draft.sourceDocumentId!)}>Consultar guía original</Button>
    </div>}
    <GreDraftForm values={values} onChange={edit} capability={capability} point={point} disabled={busy||!editable} isNew={!draft}
      sourceType={draft?.sourceKind&&draft.sourceKind!=='NEW'&&draft.profile?(draft.profile==='GRE31_PUBLIC_SINGLE09_V1'?'31':'09'):undefined}/>
    {error&&<div role="alert" className="text-sm text-destructive">{error}</div>}
    {notice&&<p role="status" className="text-sm">{notice}</p>}
    {pendingChange&&!busy&&<div className="rounded-lg border p-3 text-sm"><p>Hay un cambio por comprobar. Consulte el recibo antes de guardar de nuevo.</p>
      <Button variant="outline" size="sm" onClick={()=>void perform(signal=>api<GreManagementReceipt>(endpoint(companyId,'/commands/'+pendingChange),{signal}),
        r=>saved(r,'Cambio recuperado.'))}>Consultar cambio guardado</Button>
    </div>}
    {uncertain&&<section aria-label="Conciliación de emisión" className="space-y-3 rounded-lg border p-4">
      <p className="text-sm">Hay una confirmación por comprobar. Consulte el resultado antes de editar o intentar otra emisión.</p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={recover} disabled={busy||!operationId} variant="outline">Consultar resultado</Button>
        {can('document.issue')&&<Button onClick={()=>setShowFence(v=>!v)} disabled={busy||!operationId} variant="outline">Conciliar sin reserva</Button>}
      </div>
      {showFence&&<div className="space-y-2">
        <Label htmlFor="gre-fence-reason">Motivo de conciliación</Label>
        <Input id="gre-fence-reason" maxLength={500} value={reason} onChange={e=>setReason(e.target.value)} disabled={busy}/>
        {pending?.fenceOperationId&&<p className="text-sm">Consulte primero el resultado. Si aún necesita reenviar la conciliación, use el mismo motivo.</p>}
        <p className="text-sm text-muted-foreground">El servidor comprueba si existe una reserva y cierra el identificador anterior si la confirma ausente.</p>
        <Button onClick={fence} disabled={busy||reason.trim().length<5}>Confirmar conciliación</Button>
      </div>}
    </section>}
    {reservedId&&<Button variant="outline" onClick={()=>onIssued(reservedId)}>Ver guía reservada</Button>}
    {!uncertain&&!pendingChange&&can('document.issue')&&<div className="flex flex-wrap gap-2">
      {editable&&<Button disabled={busy||!point||!!draft&&!changed} onClick={save}>Guardar borrador</Button>}
      {editable&&draft&&<Button disabled={busy||changed} variant="outline" onClick={reviewDraft}>Revisar emisión</Button>}
      {draft?.state==='EDITABLE'&&<Button disabled={busy||changed} variant="outline" onClick={()=>mutate('archive')}>Archivar</Button>}
      {draft?.state==='ARCHIVED'&&<Button disabled={busy} variant="outline" onClick={()=>mutate('restore')}>Restaurar</Button>}
      {draft?.sourceKind==='NEW'&&['EDITABLE','ARCHIVED'].includes(draft.state)&&<Button disabled={busy||changed} variant="outline" onClick={()=>mutate('duplicate')}>Duplicar</Button>}
    </div>}
    {review&&<section aria-label="Revisión fiscal" className="space-y-3 rounded-lg border p-4">
      <h3 className="font-semibold">Revisión fiscal</h3>
      {Object.keys(review.fieldErrors).length>0?<ul className="list-disc space-y-1 pl-5 text-sm" role="alert">{Object.values(review.fieldErrors).map(message=><li key={message}>{message}</li>)}</ul>:<>
        <p className="text-sm">{review.issuer.legalName} · RUC {review.issuer.ruc} · Serie {review.series} · {review.profile?profiles[review.profile]:''}</p>
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <div><dt>Emisión</dt><dd>{review.body.issueDate}</dd></div><div><dt>Inicio del traslado</dt><dd>{review.body.transferDate}</dd></div>
          <div><dt>Partida</dt><dd>{review.body.origin?.address}{review.body.origin?.establishmentCode&&' · Est. '+review.body.origin.establishmentCode}</dd></div>
          <div><dt>Llegada</dt><dd>{review.body.destination?.address}{review.body.destination?.establishmentCode&&' · Est. '+review.body.destination.establishmentCode}</dd></div>
          <div><dt>Destinatario</dt><dd>{review.body.recipient?.legalName}</dd></div><div><dt>Peso bruto</dt><dd>{review.body.grossWeight} {review.body.weightUnit}</dd></div>
          {review.body.supplier&&<div><dt>Proveedor</dt><dd>{review.body.supplier.legalName} · {review.body.supplier.ruc}</dd></div>}
          {review.body.transport?.vehicle&&<div><dt>Vehículo</dt><dd>{review.body.transport.vehicle.plate}</dd></div>}
          {review.body.transport?.driver&&<div><dt>Conductor</dt><dd>{review.body.transport.driver.firstName} {review.body.transport.driver.lastName}</dd></div>}
        </dl>
        <ul className="space-y-1 text-sm">{review.body.items?.map((item,n)=><li key={n}>{item.description} · {item.quantity} {item.unitCode}</li>)}</ul>
        {review.body.hydrocarbon?.items?.length?<ul className="text-sm">{review.body.hydrocarbon.items.map((item,n)=><li key={n}>{item.code} · SCOP {item.scopCode}</li>)}</ul>
          :review.body.hydrocarbon&&<p className="text-sm">SCOP {review.body.hydrocarbon.scopCode??'No declarado'}</p>}
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}
          className="mt-1"/><span>Confirmo el traslado, las fechas y el SCOP cuando corresponde. Deseo reservar la numeración y solicitar el envío a SUNAT.</span></label>
        <Button disabled={!checked||busy||uncertain||changed} onClick={confirmIssue}>Confirmar emisión GRE</Button>
      </>}
    </section>}
    {id&&<section className="space-y-2">
      <Button variant="outline" onClick={()=>{setShowHistory(v=>!v);setHistoryCursor('');}} aria-expanded={showHistory}>Historial de versiones</Button>
      {showHistory&&(history.error?<ErrorState message={history.error} retry={history.reload}/>:!history.data?<Loading/>:<>
        <ul className="space-y-2 text-sm">{history.data.items.map(v=><li key={v.revision}>
          <details className="rounded-lg border p-3"><summary>Revisión {v.revision} · {stateLabels[v.snapshot.state]}</summary>
            <p className="mt-2">{v.snapshot.title||'Sin título'} · {new Date(v.createdAt).toLocaleString('es-PE')}</p>
            <p>{v.snapshot.profile?profiles[v.snapshot.profile]:'Perfil pendiente'} · {v.snapshot.body.items?.length??0} bienes</p>
          </details></li>)}</ul>
        {history.data.nextCursor&&<Button variant="outline" onClick={()=>setHistoryCursor(history.data!.nextCursor!)}>Más versiones</Button>}
      </>)}
    </section>}
  </CardContent></Card>;
}
