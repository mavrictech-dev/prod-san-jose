'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createRequire}=require('node:module');

assert.deepEqual(process.argv.slice(2),['--isolated-synthetic-only']);
const root=path.resolve(__dirname,'..'),local=createRequire(path.join(root,'services/billing-service/package.json'));
const {PDFDocument,PDFName,PDFString}=local('pdf-lib');
const {validateGreEvidence}=local('./dist/gre-management-evidence');

async function pdf(kind='passive',stream=false) {
  const doc=await PDFDocument.create(),page=doc.addPage();
  page.drawText('SYNTHETIC SOL EVIDENCE');
  if(kind==='passive'||kind==='unsafeUrl') {
    const annotation=doc.context.obj({Type:'Annot',Subtype:'Link',Rect:[40,30,260,65],Border:[0,0,0],
      A:{Type:'Action',S:'URI',URI:PDFString.of(kind==='passive'?'https://cpe.sunat.gob.pe/node/122':'javascript:invalid')}});
    page.node.set(PDFName.of('Annots'),doc.context.obj([doc.context.register(annotation)]));
  }
  if(kind==='openAction') doc.catalog.set(PDFName.of('OpenAction'),doc.context.obj({S:'JavaScript',JS:PDFString.of('blocked')}));
  if(kind==='compressed') doc.context.register(doc.context.flateStream(Buffer.alloc(2*1024*1024+1,'A')));
  if(kind==='aggregate-compressed') for(let n=0;n<9;n++) doc.context.register(doc.context.flateStream(Buffer.alloc(2*1024*1024,'B')));
  return Buffer.from(await doc.save({useObjectStreams:stream}));
}
async function run() {
  const checks=[];
  await validateGreEvidence(await pdf(),'application/pdf');
  checks.push('valid-classic-PDF-with-passive-HTTPS-link');
  for(const kind of ['openAction','unsafeUrl','compressed','aggregate-compressed']) {
    const bytes=await pdf(kind);
    assert(bytes.length<2*1024*1024);
    await assert.rejects(validateGreEvidence(bytes,'application/pdf'),e=>e.getStatus()===415,kind);
    checks.push('rejected-PDF-'+kind);
  }
  await assert.rejects(validateGreEvidence(await pdf('normal',true),'application/pdf'),e=>e.getStatus()===415);
  checks.push('object-and-xref-streams-rejected-before-parser-inflate');
  const valid=Buffer.from('<?xml version="1.0" encoding="UTF-8"?><Acuse xmlns="urn:sol"><numero>1234</numero><fecha>2026-11-28</fecha></Acuse>');
  await validateGreEvidence(valid,'application/xml');
  checks.push('valid-closed-UTF8-XML');
  for(const bytes of [
    Buffer.from('<!DOCTYPE a [<!ENTITY x "demo">]><a>&x;</a>'),
    Buffer.from('<?xml-stylesheet href="https://example.invalid/sheet"?><xml/>'),
    Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>'),
    Buffer.from('<a>'.repeat(34)+'</a>'.repeat(34)),
    Buffer.from('<a>'+Array.from({length:20002},()=>'<b/>').join('')+'</a>'),
    Buffer.from('<a>password&#x3d;invalid</a>'),
    Buffer.from([60,97,62,0xff,60,47,97,62]),
  ]) await assert.rejects(validateGreEvidence(bytes,'application/xml'),e=>e.getStatus()===415);
  checks.push('DTD-PI-active-content-depth-node-cap-secrets-and-malformed-UTF8-rejected');
  await assert.rejects(validateGreEvidence(Buffer.alloc(2*1024*1024+1),'application/xml'),e=>e.getStatus()===413);
  checks.push('raw-evidence-cap');
  const output=path.join(root,'output/gre-management-v1-20261128/evidence-parsers.json');
  fs.writeFileSync(output,JSON.stringify({checks,failures:[]},null,2)+'\n');
  console.log(JSON.stringify(checks));
}
run().catch(error=>{console.error(error.message,error.stack.split('\n').slice(1,4).join('\n'));process.exitCode=1;});
