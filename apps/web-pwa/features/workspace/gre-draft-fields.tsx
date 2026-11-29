'use client';

import {useId} from 'react';
import type {GreDraftBody} from '@factuez/contracts';
import {Input} from '@factuez/ui/components/input';
import {Label} from '@factuez/ui/components/label';
import {choiceClass} from './tax-policy-admin';

type Party=NonNullable<GreDraftBody['sender']>;
type Option={value:string;label:string};

export function Field({label,value,onChange,type='text',maxLength,disabled}:{
  label:string;value?:string;onChange:(value:string)=>void;type?:string;maxLength?:number;disabled?:boolean;
}) {
  const id=useId();
  return <div className="min-w-0 space-y-1.5"><Label htmlFor={id}>{label}</Label>
    <Input id={id} type={type} value={value??''} maxLength={maxLength} disabled={disabled} onChange={e=>onChange(e.target.value)}/>
  </div>;
}
export function Choose({label,value,onChange,options,hint}:{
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
export function PartyFields({label,value,onChange}:{label:string;value?:Party;onChange:(v:Party)=>void}) {
  return <div className="contents">
    <Field label={'RUC '+label} value={value?.ruc} maxLength={11} onChange={ruc=>onChange({...value,ruc})}/>
    <Field label={'Razón social '+label} value={value?.legalName} maxLength={250} onChange={legalName=>onChange({...value,legalName})}/>
  </div>;
}
export function toLocal(iso?:string) {
  if(!iso||!Number.isFinite(Date.parse(iso))) return '';
  const date=new Date(iso);
  return new Date(date.getTime()-date.getTimezoneOffset()*60_000).toISOString().slice(0,16);
}
export function isoLocal(value:string) {return value&&Number.isFinite(Date.parse(value))?new Date(value).toISOString():'';}
