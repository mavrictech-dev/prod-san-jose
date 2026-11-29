'use client';
import {useEffect,useRef,useState} from 'react';
import {
  GRE_MANAGEMENT_PATH,type GreDocumentDetail,type GreDocumentSummary,type GreEvidenceMetadata,type GreEventCause,type GreHistoryKind,
  type GreManagementEntryKind,type GreManagementEntryWrite,type GreManagementPage,type GreManagementReceipt,type GreReportedEntry,type GreTransferSituation,
} from '@factuez/contracts';
import {Button} from '@factuez/ui/components/button';
import {Input} from '@factuez/ui/components/input';
import {Label} from '@factuez/ui/components/label';
import {Card,CardContent,CardHeader,CardTitle} from '@factuez/ui/components/card';
import {ApiError,useResource,useWorkspace} from './provider';
import {ErrorState,Loading} from './common';
import {choiceClass} from './tax-policy-admin';

type HistoryPage=GreManagementPage<GreReportedEntry>&{revision:number;unlinkedEvidence:GreEvidenceMetadata[];
  relations:{id:string;relatedDocumentId:string|null;sourceDocumentId:string;externalReference:unknown;verification:string}[];eventBlocksBaja:boolean};
const states:Record<string,string>={
  RESERVED:'Reservada',PREPARED:'Preparada',POSTING:'Enviando',UNKNOWN:'Envío incierto',TICKET:'Ticket pendiente',
  FAILED_NO_CDR:'Sin CDR',REJECTED:'Rechazada',ACCEPTED:'Aceptada',ACCEPTED_WITH_OBSERVATIONS:'Aceptada con observaciones',
};
const actions:Record<GreManagementEntryKind,string>={BAJA_REPORTED:'Baja reportada',EVENT_REPORTED:'Evento reportado',
  RECTIFICATION:'Rectificación',REPLACEMENT_REVIEW:'Revisión para reemplazo'};
const causes:Record<GreEventCause,string>={ARRIVAL_IMPOSSIBLE:'Imposibilidad de arribo',DELIVERY_IMPOSSIBLE:'Imposibilidad de entrega',
  VEHICLE_TRANSFER:'Transbordo',DRIVER_NON_ATTRIBUTABLE:'Causa del conductor no imputable',PORT_APPOINTMENT_CHANGED:'Cambio de cita portuaria'};
const situations:Record<GreTransferSituation,string>={NOT_STARTED:'Traslado no iniciado',STARTED_BEFORE_ARRIVAL:'Iniciado, antes de la llegada',ARRIVED:'Arribó al punto de llegada',UNKNOWN:'Situación desconocida'};
const originalNames:Record<GreHistoryKind,string>={'signed-xml':'XML firmado','submission-zip':'ZIP de envío','cdr-xml':'CDR XML','cdr-zip':'CDR ZIP',pdf:'PDF'};
const blankDate=()=>new Date(Date.now()-new Date().getTimezoneOffset()*60_000).toISOString().slice(0,16);
const toStamp=(value:string)=>value&&Number.isFinite(Date.parse(value))?new Date(value).toISOString():null;

function url(companyId:string,path:string,query:Record<string,string>={}) {
  return GRE_MANAGEMENT_PATH+path+'?'+new URLSearchParams({companyId,...query});
}
function message(error:unknown) {return error instanceof Error?error.message:'No se pudo completar la gestión.';}
function mediaFor(k:GreHistoryKind) {return k==='pdf'?'application/pdf':k.endsWith('xml')?'application/xml':'application/zip';}

export function GreDocumentsWorkspace({selected,onSelect,onDraft,point,manage}:{
  selected:string|null;onSelect:(id:string|null)=>void;onDraft:(id:string)=>void;point:string;manage:boolean;
}) {
  const {companyId}=useWorkspace();
  const [cursor,setCursor]=useState('');
  const list=useResource<GreManagementPage<GreDocumentSummary>>(url(companyId,'/documents',cursor?{cursor}:{}));
  return <div className="space-y-5">
    <Card><CardHeader><CardTitle role="heading" aria-level={2}>{manage?'Guía para gestionar':'Guías del RUC'}</CardTitle></CardHeader><CardContent className="space-y-3">
      {list.error?<ErrorState message={list.error} retry={list.reload}/>:!list.data?<Loading/>:list.data.items.length===0?
        <p>No hay guías reservadas en este RUC y ámbito.</p>:list.data.items.map(item=><button type="button" key={item.documentId}
        aria-pressed={selected===item.documentId} className="flex w-full flex-wrap justify-between gap-2 rounded-lg border p-3 text-left text-sm focus-visible:ring-2"
        onClick={()=>onSelect(item.documentId)}><span className="break-words">{item.fullNumber} · {item.customerLegalName}</span>
        <span>{states[item.state]??item.state}</span></button>)}
      {(cursor||list.data?.nextCursor)&&<div className="flex flex-wrap gap-2">
        {cursor&&<Button variant="outline" onClick={()=>setCursor('')}>Primera página</Button>}
        {list.data?.nextCursor&&<Button variant="outline" onClick={()=>setCursor(list.data!.nextCursor!)}>Más guías</Button>}
      </div>}
    </CardContent></Card>
    {selected&&<DocumentEditor key={selected} id={selected} manage={manage} targetPoint={point} onDraft={onDraft}/>}
  </div>;
}

function DocumentEditor({id,manage,targetPoint,onDraft}:{id:string;manage:boolean;targetPoint:string;onDraft:(id:string)=>void}) {
  const {api,apiBlob,companyId,user,can}=useWorkspace(),base='/documents/'+id;
  const admin=user?.scope.kind==='GLOBAL'&&user.roles.includes('ADMIN')&&can('sunat.configure');
  const [historyCursor,setHistoryCursor]=useState('');
  const detail=useResource<GreDocumentDetail>(url(companyId,base));
  const history=useResource<HistoryPage>(url(companyId,base+'/history',historyCursor?{cursor:historyCursor}:{}));
  const [error,setError]=useState<string>(),[notice,setNotice]=useState<string>(),[busy,setBusy]=useState(false);
  const [mode,setMode]=useState<'correction'|'replacement'|null>(null),[reason,setReason]=useState(''),[affirm,setAffirm]=useState(false),[reviewId,setReviewId]=useState('');
  const [pending,setPending]=useState<string|null>(null);
  const flight=useRef<AbortController|null>(null);
  const alive=useRef(true);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;flight.current?.abort();};},[]);
  const showSuccess=(receipt:GreManagementReceipt)=>{
    setPending(null);
    if(receipt.action==='CORRECTION'||receipt.action==='REPLACEMENT')onDraft(receipt.result.draftId);
    else {
      setNotice(receipt.action==='UPLOAD_EVIDENCE'?'Evidencia privada guardada.':'Gestión guardada como reportada por operador.');
      history.reload();detail.reload();
    }
    setMode(null);setReason('');setAffirm(false);
  };
  async function run<T>(work:(signal:AbortSignal)=>Promise<T>,finish:(result:T)=>void,onError?:(error:unknown)=>void) {
    if(flight.current)return;
    const controller=new AbortController();flight.current=controller;
    setBusy(true);setError(undefined);setNotice(undefined);
    try {
      const result=await work(AbortSignal.any([controller.signal,AbortSignal.timeout(25_000)]));
      if(alive.current&&!controller.signal.aborted)finish(result);
    }catch(error){
      if(alive.current&&!controller.signal.aborted){setError(message(error));onError?.(error);}
    }finally{if(alive.current){flight.current=null;setBusy(false);}}
  }
  function save(route:string,body:unknown,operationId:string,query:Record<string,string>={},mediaType='application/json') {
    setPending(operationId);
    void run(signal=>api<GreManagementReceipt>(url(companyId,base+route,query),{
      method:'POST',headers:{'Content-Type':mediaType},body:body instanceof File?body:JSON.stringify(body),signal,
    }),showSuccess,e=>{
      if(e instanceof ApiError&&[400,401,403,404,409,413,415].includes(e.status))setPending(null);
      if(e instanceof ApiError&&e.status===409)history.reload();
    });
  }
  function recover() {
    if(!pending)return;
    void run(signal=>api<GreManagementReceipt>(url(companyId,'/commands/'+pending),{signal}),showSuccess);
  }
  function download(route:string,mediaType:'application/pdf'|'application/zip'|'application/xml',fallback:string) {
    void run(signal=>apiBlob(url(companyId,base+route),signal,mediaType),blob=>{
      const object=URL.createObjectURL(blob),anchor=document.createElement('a');
      anchor.href=object;anchor.download=blob instanceof File?blob.name:fallback;anchor.click();
      setTimeout(()=>URL.revokeObjectURL(object),1000);
    });
  }
  const evidenceLink=(file:GreEvidenceMetadata)=><Button size="sm" variant="outline" disabled={busy} className="max-w-full whitespace-normal break-all"
    onClick={()=>download('/evidence/'+file.id,file.mediaType,file.fileName)}>{file.fileName}</Button>;
  const d=detail.data,h=history.data;
  const dateLabel=(value:string)=>new Date(value).toLocaleString('es-PE');
  function createDerivative() {
    if(!d||!mode||!affirm||!targetPoint||reason.trim().length<5||mode==='replacement'&&(!h||!reviewId)||pending)return;
    const operationId=crypto.randomUUID();
    const body={operationId,pointId:targetPoint,reason,confirmed:true,
      ...(mode==='correction'?{expectedStatusRevision:d.fiscal?.revision}:{expectedRevision:h!.revision,reviewEntryId:reviewId})};
    save('/'+mode+'-draft',body,operationId);
  }
  function upload(file:File) {
    if(!h||pending)return;
    const mediaType=/\.pdf$/i.test(file.name)?'application/pdf':/\.xml$/i.test(file.name)?'application/xml':'';
    if(!mediaType||!file.size||file.size>2*1024*1024){setError('Seleccione un PDF o XML de hasta 2 MiB.');return;}
    const operationId=crypto.randomUUID();
    save('/evidence',file,operationId,{operationId,expectedRevision:String(h.revision),fileName:file.name},mediaType);
  }
  if(detail.error)return <ErrorState message={detail.error} retry={detail.reload}/>;
  if(!d)return <Loading/>;
  const status=d.fiscal?.state??d.document.state;
  return <Card><CardHeader><CardTitle role="heading" aria-level={2}>Guía {d.document.fullNumber}</CardTitle></CardHeader><CardContent className="space-y-5">
    <div className="grid gap-3 text-sm sm:grid-cols-3">
      <div><strong>Estado fiscal</strong><p>{states[status]??status}</p></div>
      <div><strong>Emisor original</strong><p>{d.snapshot.issuer.ruc} · {d.snapshot.issuer.legalName}</p></div>
      <div><strong>Emisión</strong><p>{dateLabel(d.document.issueDate)}</p></div>
    </div>
    {d.fiscal?.ticket&&<p className="break-all text-sm">Ticket {d.fiscal.ticket}</p>}
    {d.fiscal?.responseCode&&<p className="text-sm">Respuesta CDR {d.fiscal.responseCode} · {d.fiscal.description}</p>}
    {d.fiscal?.notes?.map((note,i)=><p key={i} className="text-sm">Observación: {note}</p>)}
    {d.diagnostic==='OWNER_JOB_PENDING'&&<p role="status" className="text-sm">Hay una reserva. El propietario GRE aún no reporta el estado del envío.</p>}
    {d.diagnostic==='REJECTION_EVIDENCE_UNAVAILABLE'&&<p role="status" className="text-sm">El rechazo histórico no se pudo autenticar con la confianza actual. La corrección queda pendiente de revisión.</p>}
    {['UNKNOWN','TICKET','FAILED_NO_CDR','POSTING'].includes(status)&&<p role="status" className="text-sm">La situación fiscal requiere conciliación. Consulte el estado de esta guía antes de actuar sobre el traslado.</p>}
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="outline" onClick={detail.reload}>Consultar estado fiscal</Button>
      {d.artifacts.map(a=><Button size="sm" variant="outline" key={a.kind} disabled={busy}
        onClick={()=>download('/originals/'+a.kind,mediaFor(a.kind),a.name)}>{originalNames[a.kind]}</Button>)}
      {d.artifacts.some(a=>a.kind==='signed-xml')&&<Button size="sm" variant="outline" disabled={busy}
        onClick={()=>download('/originals/pdf','application/pdf',d.document.fullNumber+'.pdf')}>PDF</Button>}
    </div>
    {d.rejectionEvidence&&d.fiscal?.state==='REJECTED'&&can('document.issue')&&<Button disabled={busy||!!pending||!targetPoint}
      variant="outline" onClick={()=>{setMode('correction');setAffirm(false);setError(undefined);setNotice(undefined);}}>Preparar corrección vinculada</Button>}
    {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
    {notice&&<p role="status" className="text-sm">{notice}</p>}
    {pending&&<div className="rounded-lg border p-3 text-sm">
      <p>Hay una gestión por comprobar. Consulte su recibo antes de continuar.</p>
      <Button variant="outline" size="sm" disabled={busy} onClick={recover}>Consultar resultado de la gestión</Button>
    </div>}
    {history.error?<ErrorState message={history.error} retry={history.reload}/>:!h?<Loading/>:<section className="space-y-4 border-t pt-4" aria-label="Historial de gestiones">
      <div><h3 className="font-semibold">Gestiones reportadas</h3><p className="text-sm text-muted-foreground">Los vínculos externos se muestran como no verificados. Los registros locales no cambian el estado fiscal.</p></div>
      {h.eventBlocksBaja&&<p role="status" className="text-sm">Un evento vinculado bloquea la baja y el reemplazo. Rectificar una anotación conserva ese vínculo.</p>}
      {h.items.length===0?<p className="text-sm">Todavía no hay gestiones reportadas.</p>:h.items.map(entry=><div key={entry.id} className="space-y-2 rounded-lg border p-3 text-sm">
        <p><strong>{actions[entry.kind]}</strong> · Reportado por operador</p>
        <p className="break-words">{entry.reason}</p>
        <p>Referencia {entry.reference} · {situations[entry.transferSituation]}</p>
        <p>Hecho {dateLabel(entry.factAt)} · Registro {dateLabel(entry.createdAt)}</p>
        {entry.externalRecordedAt&&<p>Fecha declarada en SOL {dateLabel(entry.externalRecordedAt)}</p>}
        <div className="flex flex-wrap gap-2">{entry.evidence.map(file=><div key={file.id}>{evidenceLink(file)}</div>)}</div>
      </div>)}
      {(h.nextCursor||historyCursor)&&<div className="flex flex-wrap gap-2">
        {historyCursor&&<Button variant="outline" size="sm" onClick={()=>setHistoryCursor('')}>Primeras gestiones</Button>}
        {h.nextCursor&&<Button variant="outline" size="sm" onClick={()=>setHistoryCursor(h.nextCursor!)}>Más gestiones</Button>}
      </div>}
      {!!h.relations.length&&<section aria-label="Relaciones" className="space-y-1">
        <h4 className="font-medium">Relaciones registradas</h4>{h.relations.map(relation=><p className="break-words text-sm" key={relation.id}>
          {relation.verification==='NO_VERIFICADA'?'Referencia externa · No verificada':'Guía vinculada en FactuEz'}
          {relation.externalReference&&typeof relation.externalReference==='object'&&'series' in relation.externalReference?(' · '+String(relation.externalReference.series)):''}</p>)}
      </section>}
      {manage&&admin&&<div className="space-y-5 rounded-lg border p-4">
        <div className="space-y-2"><h4 className="font-semibold">Evidencia privada</h4>
          <p className="text-sm text-muted-foreground">Adjunte el comprobante del trámite, sin datos de acceso. PDF o XML, hasta 2 MiB.</p>
          <Label htmlFor="gre-evidence-file">Archivo de evidencia</Label>
          <Input id="gre-evidence-file" type="file" accept="application/pdf,application/xml,.pdf,.xml" disabled={busy||!!pending}
            onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)upload(file);}}/>
          <div className="flex flex-wrap gap-2">{h.unlinkedEvidence.map(file=><div key={file.id}>{evidenceLink(file)}</div>)}</div>
        </div>
        <EntryEditor key={id} history={h} disabled={busy||!!pending} official={!!d.fiscal?.officialCdrVerified&&d.fiscal.source==='SUNAT_OFFICIAL'&&['ACCEPTED','ACCEPTED_WITH_OBSERVATIONS'].includes(d.fiscal.state)}
          onSubmit={body=>save('/entries',body,body.operationId)}/>
        {can('document.issue')&&!h.eventBlocksBaja&&h.items.some(entry=>entry.kind==='REPLACEMENT_REVIEW'&&entry.revision===h.revision)&&<Button variant="outline"
          disabled={busy||!!pending||!targetPoint} onClick={()=>{setMode('replacement');setAffirm(false);setReviewId(h.items.find(e=>e.kind==='REPLACEMENT_REVIEW'&&e.revision===h.revision)!.id);}}>Preparar reemplazo vinculado</Button>}
      </div>}
      {manage&&!admin&&<p className="text-sm text-muted-foreground">Para registrar una gestión se requiere un administrador general con permiso SUNAT.</p>}
    </section>}
    {mode&&<section className="space-y-3 rounded-lg border p-4" aria-label="Confirmar borrador vinculado">
      <h3 className="font-semibold">{mode==='correction'?'Nuevo borrador de corrección':'Nuevo borrador de reemplazo'}</h3>
      <Label htmlFor="gre-derivative-reason">Motivo</Label>
      <Input id="gre-derivative-reason" maxLength={500} value={reason} onChange={e=>{setReason(e.target.value);setAffirm(false);}} disabled={busy||!!pending}/>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={affirm} onChange={e=>setAffirm(e.target.checked)}/>
        <span>Confirmo que quiero preparar un nuevo borrador vinculado. Revisaré fechas, serie y SCOP antes de emitir.</span></label>
      <div className="flex gap-2"><Button disabled={busy||!!pending||!affirm||reason.trim().length<5} onClick={createDerivative}>Crear borrador vinculado</Button>
        <Button variant="outline" disabled={busy||!!pending} onClick={()=>setMode(null)}>Cancelar</Button></div>
    </section>}
  </CardContent></Card>;
}

function EntryEditor({history,official,disabled,onSubmit}:{history:HistoryPage;official:boolean;disabled:boolean;onSubmit:(value:GreManagementEntryWrite)=>void}) {
  const [kind,setKind]=useState<GreManagementEntryKind>('BAJA_REPORTED'),[reference,setReference]=useState(''),[reason,setReason]=useState('');
  const [factAt,setFactAt]=useState(blankDate),[externalAt,setExternalAt]=useState(''),[started,setStarted]=useState(''),[restarted,setRestarted]=useState('');
  const [situation,setSituation]=useState<GreTransferSituation>('NOT_STARTED'),[cause,setCause]=useState<GreEventCause>('ARRIVAL_IMPOSSIBLE');
  const [destChanged,setDestChanged]=useState(false),[nonAttributed,setNonAttributed]=useState(false),[portChanged,setPortChanged]=useState(false),[doneSol,setDoneSol]=useState(false);
  const [rectifies,setRectifies]=useState(''),[origin,setOrigin]=useState(''),[evidence,setEvidence]=useState<string[]>([]);
  const [confirmed,setConfirmed]=useState(false),[links,setLinks]=useState(false),[error,setError]=useState('');
  const [relatedMode,setRelatedMode]=useState(''),[relatedId,setRelatedId]=useState('');
  const [external,setExternal]=useState({issuerRuc:'',documentType:'EVENT' as '09'|'31'|'EVENT',series:'',number:''});
  const canRegister=kind==='RECTIFICATION'?Boolean(rectifies):official;
  const transshipment=kind==='EVENT_REPORTED'&&cause==='VEHICLE_TRANSFER';
  const requiresNonAttributable=transshipment||kind==='EVENT_REPORTED'&&cause==='DRIVER_NON_ATTRIBUTABLE';
  function submit() {
    const storedFactAt=toStamp(factAt);
    if(!storedFactAt){setError('Indique la fecha y hora del hecho.');return;}
    if(kind==='REPLACEMENT_REVIEW'&&(!doneSol||!origin||!evidence.length)){
      setError('Seleccione la baja reportada, confirme el trámite SOL y vincule evidencia privada.');return;
    }
    const related=kind==='EVENT_REPORTED'||kind==='REPLACEMENT_REVIEW'
      ?relatedMode==='LOCAL'?{documentId:relatedId}:relatedMode==='EXTERNAL'?external:null:null;
    setError('');setConfirmed(false);
    onSubmit({operationId:crypto.randomUUID(),expectedRevision:history.revision,kind,reason,confirmed:true,factAt:storedFactAt,externalRecordedAt:toStamp(externalAt),
      transferSituation:situation,reference,rectifiesId:kind==='RECTIFICATION'?rectifies:null,sourceEntryId:kind==='REPLACEMENT_REVIEW'?origin:null,
      eventCause:kind==='EVENT_REPORTED'?cause:null,evidenceIds:evidence,
      declaration:{startedAt:toStamp(started),restartedAt:toStamp(restarted),destinationChanged:destChanged,causeNonAttributable:nonAttributed,newPortAppointment:portChanged,
        externalLinksReviewed:true,procedureCompletedInSol:doneSol},related});
  }
  const field=(id:string,label:string,value:string,change:(v:string)=>void,type='text',maxLength=undefined as number|undefined)=><div className="min-w-0 space-y-1">
    <Label htmlFor={id}>{label}</Label><Input id={id} type={type} value={value} maxLength={maxLength} onChange={e=>{change(e.target.value);setConfirmed(false);}}/></div>;
  function check(label:string,value:boolean,change:(v:boolean)=>void) {
    return <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={value} onChange={e=>change(e.target.checked)}/><span>{label}</span></label>;
  }
  return <fieldset className="min-w-0 space-y-3" disabled={disabled}>
    <div><h4 className="font-semibold">Registrar trámite asistido</h4><p className="text-sm text-muted-foreground">Realice el trámite en SOL. Aquí se conserva su reporte y la evidencia aportada.</p></div>
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="space-y-1"><Label htmlFor="gre-management-kind">Tipo de gestión</Label><select id="gre-management-kind" className={choiceClass+' w-full'} value={kind}
        onChange={e=>{setKind(e.target.value as GreManagementEntryKind);setLinks(false);setNonAttributed(false);setConfirmed(false);setError('');}}>
        {Object.entries(actions).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></div>
      <div className="space-y-1"><Label htmlFor="gre-management-situation">Situación del traslado</Label><select id="gre-management-situation" className={choiceClass+' w-full'} value={situation}
        onChange={e=>{setSituation(e.target.value as GreTransferSituation);setConfirmed(false);}}>
        {Object.entries(situations).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></div>
      {field('gre-sol-reference','Referencia del trámite SOL',reference,setReference,'text',120)}
      {field('gre-report-motive','Motivo de la gestión',reason,setReason,'text',500)}
      {field('gre-fact-at','Fecha y hora del hecho',factAt,setFactAt,'datetime-local')}
      {field('gre-sol-at','Fecha declarada del trámite SOL',externalAt,setExternalAt,'datetime-local')}
      {field('gre-start-at','Inicio declarado',started,setStarted,'datetime-local')}
      {field('gre-restart-at','Reinicio declarado',restarted,setRestarted,'datetime-local')}
      {kind==='EVENT_REPORTED'&&<div className="space-y-1"><Label htmlFor="gre-event-cause">Supuesto del evento</Label>
        <select id="gre-event-cause" className={choiceClass+' w-full'} value={cause} onChange={e=>{setCause(e.target.value as GreEventCause);setLinks(false);setNonAttributed(false);setConfirmed(false);}}>
          {Object.entries(causes).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></div>}
      {(kind==='RECTIFICATION'||kind==='REPLACEMENT_REVIEW')&&<div className="space-y-1"><Label htmlFor="gre-entry-reference">{kind==='RECTIFICATION'?'Entrada que rectifica':'Baja reportada que sustenta el reemplazo'}</Label>
        <select id="gre-entry-reference" className={choiceClass+' w-full'} value={kind==='RECTIFICATION'?rectifies:origin} onChange={e=>{(kind==='RECTIFICATION'?setRectifies:setOrigin)(e.target.value);setConfirmed(false);}}>
          <option value="">Seleccione</option>{history.items.filter(e=>kind==='RECTIFICATION'||e.kind==='BAJA_REPORTED').map(e=><option value={e.id} key={e.id}>{actions[e.kind]} · {e.reference}</option>)}</select></div>}
      {(kind==='EVENT_REPORTED'||kind==='REPLACEMENT_REVIEW')&&<>
        <div className="space-y-1"><Label htmlFor="gre-related-mode">Vínculo del trámite</Label><select id="gre-related-mode" className={choiceClass+' w-full'} value={relatedMode} onChange={e=>{setRelatedMode(e.target.value);setConfirmed(false);}}>
          <option value="">Sin vínculo declarado</option><option value="EXTERNAL">Referencia externa</option><option value="LOCAL">Guía en FactuEz</option></select></div>
        {relatedMode==='LOCAL'&&field('gre-related-id','Identificador de la guía vinculada',relatedId,setRelatedId,'text',36)}
        {relatedMode==='EXTERNAL'&&<>
          {field('gre-external-ruc','RUC de la referencia',external.issuerRuc,issuerRuc=>setExternal({...external,issuerRuc}),'text',11)}
          <div className="space-y-1"><Label htmlFor="gre-external-type">Tipo de guía vinculada</Label><select id="gre-external-type" className={choiceClass+' w-full'} value={external.documentType}
            onChange={e=>{setExternal({...external,documentType:e.target.value as typeof external.documentType});setConfirmed(false);}}><option value="EVENT">Evento</option><option value="09">Remitente 09</option><option value="31">Transportista 31</option></select></div>
          {field('gre-external-series','Serie de la referencia',external.series,series=>setExternal({...external,series}),'text',8)}
          {field('gre-external-number','Número de la referencia',external.number,number=>setExternal({...external,number}),'text',12)}
        </>}
      </>}
    </div>
    {check('Cambió el destinatario',destChanged,value=>{setDestChanged(value);setConfirmed(false);})}
    {requiresNonAttributable&&check(transshipment?'La causa del transbordo no es imputable al remitente o transportista responsable':'La causa del cambio de conductor no es imputable al remitente o transportista responsable',nonAttributed,value=>{setNonAttributed(value);setConfirmed(false);})}
    {kind==='EVENT_REPORTED'&&check('Se asignó una nueva cita portuaria',portChanged,value=>{setPortChanged(value);setConfirmed(false);})}
    {check('El trámite se realizó en SOL',doneSol,value=>{setDoneSol(value);setConfirmed(false);})}
    {history.unlinkedEvidence.map(file=><div key={file.id}>{check('Vincular '+file.fileName,evidence.includes(file.id),value=>{
      setEvidence(existing=>value?Array.from(new Set([...existing,file.id])):existing.filter(id=>id!==file.id));setConfirmed(false);
    })}</div>)}
    {check(transshipment?'Revisé los vínculos y que el otro vehículo sea del mismo remitente o transportista responsable':'Revisé los vínculos y referencias del traslado',links,value=>{setLinks(value);setConfirmed(false);})}
    {check('Confirmo el registro de esta gestión como reportada por operador',confirmed,setConfirmed)}
    {!official&&kind!=='RECTIFICATION'&&<p className="text-sm">Se requiere aceptación oficial registrada para esta gestión.</p>}
    {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
    <Button disabled={!canRegister||!confirmed||!links||requiresNonAttributable&&!nonAttributed||reason.trim().length<5||!reference.trim()||kind==='BAJA_REPORTED'&&history.eventBlocksBaja}
      onClick={submit}>Guardar gestión reportada</Button>
  </fieldset>;
}
