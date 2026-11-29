import {parentPort,workerData} from 'node:worker_threads';
import {inflateSync} from 'node:zlib';
import {DOMParser,type Node as XmlNode,type Element as XmlElement} from '@xmldom/xmldom';
import {
  PDFArray,PDFDict,PDFDocument,PDFHexString,PDFName,PDFObjectStreamParser,PDFParser,PDFRawStream,PDFRef,PDFString,PDFXRefStreamParser,
  type PDFObject,
} from 'pdf-lib';
import {rejectManagementSecret} from './gre-management-validation';

const MiB=1024*1024;
function invalid():never {throw Error('GRE_EVIDENCE_FORMAT');}
const contents=Buffer.from(workerData.bytes as Uint8Array);
function inspectText(value:string) {rejectManagementSecret(value,'evidence');}

function verifyXml(input:Buffer) {
  let xml=new TextDecoder('utf-8',{fatal:true}).decode(input);
  if(xml.startsWith('\uFEFF')) xml=xml.slice(1);
  xml=xml.replace(/^<\?xml\s+version=(?:"1\.0"|'1\.0')(?:\s+encoding=(?:"UTF-8"|'UTF-8'))?(?:\s+standalone=(?:"(?:yes|no)"|'(?:yes|no)'))?\s*\?>/i,'');
  if(!xml.trim().startsWith('<')||/<!(?:DOCTYPE|ENTITY)\b|<\?/i.test(xml)) invalid();
  inspectText(xml);
  // Bound nesting and nodes before parsing. Quoted > characters and literal
  // markup inside comments and CDATA do not contribute to the element budget.
  const tag=/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\/?[^<>"']*(?:(?:"[^"]*"|'[^']*')[^<>"']*)*>/g;
  let depth=0,markers=0,last=0;
  for(const m of xml.matchAll(tag)) {
    if(xml.slice(last,m.index).includes('<')) invalid();
    last=m.index+m[0].length;
    if(++markers>20000) invalid();
    if(m[0].startsWith('</')) depth--;
    else if(!m[0].startsWith('<!')&&!m[0].endsWith('/>')) depth++;
    if(depth<0||depth>32) invalid();
  }
  if(depth!==0||xml.slice(last).includes('<')) invalid();
  const doc=new DOMParser({onError:()=>invalid()}).parseFromString(xml,'application/xml');
  if(!doc.documentElement||doc.doctype) invalid();
  let total=0,roots=0;
  const stack:{node:XmlNode;depth:number}[]=[{node:doc,depth:0}];
  while(stack.length) {
    const {node,depth}=stack.pop()!;
    if(++total>20000||depth>33||node.nodeType===7||node.nodeType===10) invalid();
    if(node.nodeType===1) {
      const item=node as XmlElement;
      if(depth===1&&++roots>1) invalid();
      const ns=(item.namespaceURI??'').toLowerCase();
      if(['http://www.w3.org/2001/xinclude','http://www.w3.org/2000/svg','http://www.w3.org/1999/xhtml','http://www.w3.org/1999/xsl/transform'].includes(ns)
        ||['script','iframe','stylesheet','transform'].includes((item.localName??'').toLowerCase())||item.attributes.length>32) invalid();
      for(let i=0;i<item.attributes.length;i++) {
        const a=item.attributes.item(i)!;
        if(/^on[a-z]+$/i.test(a.localName??a.name)||/\b(?:javascript|data):/i.test(a.value)) invalid();
        inspectText(a.value);
      }
    } else if(node.nodeValue) inspectText(node.nodeValue);
    for(let child=node.firstChild;child;child=child.nextSibling) stack.push({node:child,depth:depth+1});
  }
  if(roots!==1) invalid();
}

const blockedPdfNames=new Set([
  'AA','OpenAction','AcroForm','XFA','JS','JavaScript','Launch','SubmitForm','ImportData','GoToR','GoToE','RichMedia','Filespec',
  'EmbeddedFile','EmbeddedFiles','EF','Collection','Movie','Sound','Rendition','FileAttachment','3D','Widget','XRefStm','Prev','Encrypt',
  'ObjStm','XRef','JBIG2Decode','Crypt','ResetForm','SetOCGState','Hide','Named','Thread','Trans','RichMediaExecute',
]);
const permittedUriKeys=new Set(['Type','S','URI']);
function pdfName(v:PDFObject|undefined) {return v instanceof PDFName?v.decodeText():undefined;}
function allowPassiveUri(dict:PDFDict) {
  if(pdfName(dict.lookup(PDFName.of('S')))!=='URI'||dict.keys().some(k=>!permittedUriKeys.has(k.decodeText()))) invalid();
  const type=dict.lookup(PDFName.of('Type'));
  if(type&&pdfName(type)!=='Action') invalid();
  const value=dict.lookup(PDFName.of('URI'));
  if(!(value instanceof PDFString||value instanceof PDFHexString)) invalid();
  const uri=value.decodeText();
  if(uri.length>2048||!/^https:\/\//i.test(uri)||/[\x00-\x20\x7f]/.test(uri)) invalid();
  const url=new URL(uri);
  if(url.protocol!=='https:'||!url.hostname||url.username||url.password) invalid();
  inspectText(uri);
}

function validateXref(input:Buffer) {
  if(!/^%PDF-1\.[0-7]\r?\n/.test(input.subarray(0,20).toString('ascii'))) invalid();
  const tail=input.subarray(Math.max(0,input.length-180)).toString('latin1');
  const end=/(?:^|[\r\n])startxref[\t ]*\r?\n([0-9]{1,8})[\t ]*\r?\n%%EOF[\t \r\n]*$/.exec(tail);
  if(!end) invalid();
  const xrefOffset=Number(end[1]);
  if(xrefOffset>=input.length) invalid();
  const xrefTail=input.subarray(xrefOffset).toString('latin1');
  if(!/^xref[\t ]*\r?\n/.test(xrefTail)) invalid();
  const endXref=/\r?\ntrailer[\t \r\n]*<</.exec(xrefTail);
  if(!endXref) invalid();
  const lines=xrefTail.slice(0,endXref.index).trimEnd().split(/\r?\n/);
  const live=new Map<string,number>();
  let entries=0;
  for(let i=1;i<lines.length;) {
    const section=/^(\d{1,8}) (\d{1,5})[\t ]*$/.exec(lines[i++]);
    if(!section) invalid();
    const start=Number(section[1]),count=Number(section[2]);
    if(count<1||entries+count>10001||i+count>lines.length) invalid();
    entries+=count;
    for(let j=0;j<count;j++) {
      const ref=/^(\d{10}) (\d{5}) ([nf])[\t ]*$/.exec(lines[i++]);
      if(!ref) invalid();
      if(ref[3]==='n') {
        const offset=Number(ref[1]),objectNumber=start+j,generation=Number(ref[2]);
        if(offset>=xrefOffset||live.has(objectNumber+' '+generation)) invalid();
        const hdr=input.subarray(offset,offset+45).toString('ascii');
        const header=/^(\d+)[ \t]+(\d+)[ \t]+obj(?=[ \t\r\n<\[/]|$)/.exec(hdr);
        if(!header||Number(header[1])!==objectNumber||Number(header[2])!==generation) invalid();
        live.set(objectNumber+' '+generation,offset);
      }
    }
  }
  if(!live.size) invalid();
  return live;
}

async function verifyPdf(input:Buffer) {
  inspectText(input.toString('latin1'));
  const indexed=validateXref(input);
  // These factories decode object/xref streams in their constructors. Block
  // them before PDFDocument.load reaches any decompressor. This worker is
  // isolated from all renderers and other consumers of pdf-lib.
  PDFObjectStreamParser.forStream=invalid;
  PDFXRefStreamParser.forStream=invalid;
  const parserPrototype=PDFParser.prototype as unknown as {
    parseIndirectObjectHeader():PDFRef;parseIndirectObject():Promise<PDFRef>;bytes:{offset():number;moveTo(offset:number):void};
  };
  const originalObject=parserPrototype.parseIndirectObject;
  const seen=new Set<string>();
  parserPrototype.parseIndirectObject=async function() {
    const offset=this.bytes.offset(),ref=this.parseIndirectObjectHeader(),id=ref.objectNumber+' '+ref.generationNumber;
    this.bytes.moveTo(offset);
    if(indexed.get(id)!==offset||seen.has(id)||seen.size>=10000) invalid();
    seen.add(id);
    const parsed=await originalObject.call(this),end=this.bytes.offset();
    if(input.subarray(end-6,end).toString('ascii')!=='endobj') invalid();
    return parsed;
  };
  const doc=await PDFDocument.load(input,{throwOnInvalidObject:true,ignoreEncryption:false,updateMetadata:false,capNumbers:false});
  const objects=doc.context.enumerateIndirectObjects();
  if(doc.isEncrypted||doc.context.trailerInfo.Encrypt||seen.size!==indexed.size||objects.length!==indexed.size) invalid();
  const stack=objects.map(([,v])=>({v,depth:0}));
  const visited=new Set<PDFObject>(),allowedUri=new Set<PDFDict>(),allUri=new Set<PDFDict>();
  let budget=0,decoded=0,pages=0;
  while(stack.length) {
    const {v,depth}=stack.pop()!;
    if(visited.has(v)) continue;
    visited.add(v);
    if(++budget>60000||depth>48) invalid();
    if(v instanceof PDFName&&blockedPdfNames.has(v.decodeText())) invalid();
    if(v instanceof PDFRef&&!doc.context.lookup(v)) invalid();
    if(v instanceof PDFString||v instanceof PDFHexString) inspectText(v.decodeText());
    if(v instanceof PDFRawStream) {
      const filter=v.dict.lookup(PDFName.of('Filter')),parms=v.dict.lookup(PDFName.of('DecodeParms'));
      if(filter&&pdfName(filter)!=='FlateDecode'||parms) invalid();
      const raw=v.getContents();
      const remaining=Math.min(2*MiB,16*MiB-decoded);
      if(remaining<1) invalid();
      const bytes=filter?inflateSync(raw,{maxOutputLength:remaining}):raw;
      if(bytes.length>remaining) invalid();
      decoded+=bytes.length;
      inspectText(Buffer.from(bytes).toString('latin1'));
      stack.push({v:v.dict,depth:depth+1});
    }
    if(v instanceof PDFArray) {
      if(v.size()>20000) invalid();
      for(const child of v.asArray()) stack.push({v:child,depth:depth+1});
    }
    if(v instanceof PDFDict) {
      if(pdfName(v.lookup(PDFName.of('Type')))==='Page'&&++pages>100) invalid();
      if(v.has(PDFName.of('A'))) {
        const action=v.lookup(PDFName.of('A'));
        if(pdfName(v.lookup(PDFName.of('Subtype')))!=='Link'||!(action instanceof PDFDict)) invalid();
        allowPassiveUri(action);
        allowedUri.add(action);
      }
      if(v.has(PDFName.of('URI'))||pdfName(v.lookup(PDFName.of('S')))==='URI') allUri.add(v);
      for(const [key,value] of v.entries()) {
        const name=key.decodeText();
        if(blockedPdfNames.has(name)||name==='Next'&&v.has(PDFName.of('S'))) invalid();
        stack.push({v:value,depth:depth+1});
      }
    }
  }
  if(!pages||[...allUri].some(dict=>!allowedUri.has(dict))) invalid();
  const tree=[doc.catalog.lookup(PDFName.of('Pages'))];
  const visitedTree=new Set<PDFObject>();
  let pageLeaves=0;
  while(tree.length) {
    const node=tree.pop();
    if(!(node instanceof PDFDict)||visitedTree.has(node)||visitedTree.size>=10000) invalid();
    visitedTree.add(node);
    const type=pdfName(node.lookup(PDFName.of('Type')));
    if(type==='Page') {if(++pageLeaves>100) invalid();continue;}
    const kids=node.lookup(PDFName.of('Kids'));
    if(type!=='Pages'||!(kids instanceof PDFArray)||kids.size()>1000) invalid();
    for(const child of kids.asArray()) tree.push(doc.context.lookup(child));
  }
  if(pageLeaves!==pages) invalid();
}

async function run() {
  if(!contents.length||contents.length>2*MiB) invalid();
  if(workerData.mediaType==='application/xml') verifyXml(contents);
  else if(workerData.mediaType==='application/pdf') await verifyPdf(contents);
  else invalid();
}
run().then(()=>parentPort?.postMessage(true),()=>parentPort?.postMessage(false));
