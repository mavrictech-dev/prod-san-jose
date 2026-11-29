'use client';
import {useRef,useState,type KeyboardEvent} from 'react';
import {Button} from '@factuez/ui/components/button';
import {Label} from '@factuez/ui/components/label';
import {useResource,useWorkspace} from './provider';
import {ErrorState,PageHeading} from './common';
import {choiceClass} from './tax-policy-admin';
import {GreDraftWorkspace} from './gre-management-drafts';
import {GreDocumentsWorkspace} from './gre-management-documents';
import type {Capability} from './production-guide-options';
export {profiles,type Capability} from './production-guide-options';

const tabs=['Borradores','Emitidas','Gestión'] as const;
type Tab=typeof tabs[number];

export function ProductionGuides() {
  const {companyId,branchId,catalog,can}=useWorkspace();
  if(!can('document.view'))return <ErrorState message="Necesita permiso para consultar guías de su ámbito." />;
  const company=catalog?.companies.find(c=>String(c.id)===companyId);
  const branch=catalog?.branches.find(b=>b.id===branchId&&String(b.companyId)===companyId);
  const points=catalog?.emissionPoints.filter(p=>p.branchId===branchId&&String(p.companyId)===companyId)??[];
  return <>
    <PageHeading eyebrow="Transporte" title="Guías de remisión" description="Prepare borradores, consulte guías emitidas y registre trámites realizados en SOL."/>
    {company?<GuideContext key={companyId+':'+branchId} company={{ruc:company.ruc,legalName:company.legalName}}
      branch={branch?.name??'Sin sede seleccionada'} points={points}/>:<p>Seleccione un emisor autorizado para consultar sus guías.</p>}
  </>;
}

function GuideContext({company,branch,points}:{company:{ruc:string;legalName:string};branch:string;points:{id:string;name:string;code:string}[]}) {
  const {dirty}=useWorkspace();
  const [point,setPoint]=useState(points[0]?.id??'');
  const [tab,setTab]=useState<Tab>('Borradores');
  const [draft,setDraft]=useState<string|null>(null),[document,setDocument]=useState<string|null>(null);
  const tabButtons=useRef<Array<HTMLButtonElement|null>>([]);
  const capability=useResource<Capability>(point?'/api/v1/production-guides/capabilities?pointId='+encodeURIComponent(point):undefined);
  const selectPoint=(value:string)=>{
    if(value===point||dirty&&!window.confirm('Hay cambios sin guardar. ¿Cambiar el punto de emisión?'))return;
    setPoint(value);setDraft(null);setDocument(null);
  };
  function switchTab(next:Tab) {
    if(next===tab)return true;
    if(dirty&&!window.confirm('Hay cambios sin guardar. ¿Cambiar de panel?'))return false;
    setTab(next);return true;
  }
  function tabKeys(e:KeyboardEvent<HTMLButtonElement>,index:number) {
    const target=e.key==='Home'?0:e.key==='End'?tabs.length-1:e.key==='ArrowRight'?(index+1)%tabs.length:
      e.key==='ArrowLeft'?(index+tabs.length-1)%tabs.length:-1;
    if(target<0)return;
    e.preventDefault();
    if(switchTab(tabs[target]))tabButtons.current[target]?.focus();
  }

  return <div className="space-y-5">
    <div className="grid min-w-0 gap-3 rounded-lg border p-4 sm:grid-cols-[1fr_auto] sm:items-end">
      <div><p className="break-words font-medium">{company.legalName} · RUC {company.ruc}</p>
        <p className="text-sm text-muted-foreground">Sede {branch}</p></div>
      <div className="min-w-0 space-y-1"><Label htmlFor="gre-point">Punto de emisión</Label>
        <select id="gre-point" className={choiceClass+' w-full sm:w-auto'} value={point} onChange={e=>selectPoint(e.target.value)}>
          <option value="">Seleccione</option>{points.map(p=><option key={p.id} value={p.id}>{p.name} · {p.code}</option>)}</select></div>
    </div>
    <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
      <a className="underline" href="/guide-settings">Administración GRE, series y permisos</a>
      <a className="underline" href="/sunat-settings">Configuración fiscal</a>
      <a className="underline" href="/guides/laboratory">Laboratorio GRE</a>
    </div>
    <div role="tablist" aria-label="Gestión de guías de remisión" className="flex flex-wrap gap-2">
      {tabs.map((name,i)=><Button key={name} role="tab" id={'gre-tab-'+i} aria-controls="gre-work-panel" aria-selected={tab===name}
        tabIndex={tab===name?0:-1} variant={tab===name?'default':'outline'} ref={node=>{tabButtons.current[i]=node;}}
        onKeyDown={e=>tabKeys(e,i)} onClick={()=>switchTab(name)}>{name}</Button>)}
    </div>
    <div id="gre-work-panel" role="tabpanel" aria-labelledby={'gre-tab-'+tabs.indexOf(tab)} tabIndex={0} className="space-y-5" key={tab+':'+point}>
      {tab==='Borradores'&&<>
        {point&&<details className="space-y-2 rounded-lg border p-3 text-sm"><summary>Requisitos para emitir en el punto seleccionado</summary>
          {capability.error?<ErrorState message={capability.error} retry={capability.reload}/>:capability.data?.blockers.length?
            <ul className="list-disc space-y-1 pl-5">{capability.data.blockers.map((b,i)=><li key={i}>{b}</li>)}</ul>:
            <p>{capability.data?'El servidor vuelve a comprobar los requisitos al confirmar.':'Consultando requisitos…'}</p>}
        </details>}
        <GreDraftWorkspace point={point} selected={draft} onSelect={setDraft} capability={capability.data}
          onIssued={id=>{if(switchTab('Emitidas'))setDocument(id);}}/>
      </>}
      {tab!=='Borradores'&&<GreDocumentsWorkspace selected={document} onSelect={setDocument} point={point} manage={tab==='Gestión'}
        onDraft={id=>{setDraft(id);switchTab('Borradores');}}/>}
    </div>
  </div>;
}
