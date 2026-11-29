import {Worker} from 'node:worker_threads';
import {join} from 'node:path';
import type {IncomingMessage} from 'node:http';
import {PayloadTooLargeException,ServiceUnavailableException,UnsupportedMediaTypeException} from '@nestjs/common';
import type {GreEvidenceMetadata} from '@factuez/contracts';
import {
  greManagementFields,invalidGreManagement,managementQueryInteger,managementText,managementUuid,
} from './gre-management-validation';

const MAX_BYTES=2*1024*1024;
const MAX_VALIDATORS=4;
let active=0;
type MediaType=GreEvidenceMetadata['mediaType'];

function unsupported() {
  return new UnsupportedMediaTypeException({code:'GRE_EVIDENCE_FORMAT',message:'Adjunte un PDF o XML válido sin contraseña, formularios, acciones ni elementos no compatibles.'});
}
function tooLarge() {
  return new PayloadTooLargeException({code:'GRE_EVIDENCE_SIZE',message:'La evidencia puede pesar hasta 2 MiB.'});
}
export function evidenceQuery(raw:unknown) {
  const q=greManagementFields(raw,['companyId','operationId','expectedRevision','fileName']);
  const fileName=managementText(q.fileName,'fileName',80,1);
  if(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(fileName)) invalidGreManagement('fileName');
  return {companyId:managementQueryInteger(q.companyId,'companyId'),operationId:managementUuid(q.operationId,'operationId'),
    expectedRevision:managementQueryInteger(q.expectedRevision,'expectedRevision',0),fileName};
}
export type EvidenceInput=ReturnType<typeof evidenceQuery>;

export async function consumeGreEvidence(request:IncomingMessage,fileName:string):Promise<{bytes:Buffer;mediaType:MediaType}> {
  const mediaType=request.headers['content-type'];
  if(mediaType!=='application/pdf'&&mediaType!=='application/xml'||request.headers['content-encoding']!==undefined) throw unsupported();
  if(!fileName.toLowerCase().endsWith(mediaType==='application/pdf'?'.pdf':'.xml')) throw unsupported();
  const size=request.headers['content-length'];
  if(size!==undefined&&(!/^\d{1,10}$/.test(size)||Number(size)>MAX_BYTES)) throw tooLarge();
  let total=0;
  const chunks:Buffer[]=[];
  for await(const part of request.iterator({destroyOnReturn:false})) {
    const chunk=Buffer.isBuffer(part)?part:Buffer.from(part);
    total+=chunk.length;
    if(total>MAX_BYTES) {request.resume();throw tooLarge();}
    chunks.push(chunk);
  }
  if(!total||size!==undefined&&Number(size)!==total) throw unsupported();
  return {bytes:Buffer.concat(chunks,total),mediaType};
}

export async function validateGreEvidence(bytes:Buffer,mediaType:MediaType):Promise<void> {
  if(bytes.length>MAX_BYTES) throw tooLarge();
  if(!bytes.length) throw unsupported();
  if(active>=MAX_VALIDATORS) throw new ServiceUnavailableException({code:'GRE_EVIDENCE_BUSY',message:'Hay otras evidencias en revisión. Intente nuevamente.'});
  active++;
  try {
    const worker=new Worker(join(__dirname,'gre-management-evidence-worker.js'),{
      workerData:{bytes:new Uint8Array(bytes),mediaType},resourceLimits:{maxOldGenerationSizeMb:64,maxYoungGenerationSizeMb:16,stackSizeMb:4},
    });
    try {
      const valid=await new Promise<boolean>(resolve=>{
        const timer=setTimeout(()=>resolve(false),5000);
        const finish=(value:boolean)=>{clearTimeout(timer);resolve(value);};
        worker.once('message',value=>finish(value===true));
        worker.once('error',()=>finish(false));
        worker.once('exit',()=>finish(false));
      });
      if(!valid) throw unsupported();
    } finally {await worker.terminate();}
  } finally {active--;}
}
