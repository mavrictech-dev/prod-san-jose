import {ConflictException,ForbiddenException,NotFoundException,ServiceUnavailableException} from '@nestjs/common';
import {
  GRE_HISTORY_CHUNK_BYTES,GRE_HISTORY_MAX_BYTES,
  type GreHistoryArtifact,type GreHistoryChunk,type GreHistoryChunkRequest,type GreHistoryReadRequest,type GreHistoryReadResult,
  type GreRejectionEvidence,type ProductionGuidesArtifact,type ProductionGuidesResult,type ProductionGuidesSigner,type ProductionGuidesVerifier,
} from '@factuez/contracts';
import {greHistoryStamp,signGreHistory,validateGreHistoryArtifact,validateGreHistoryCapability} from '@factuez/sunat-core/dist/gre-history';
import {
  productionGuidesBytesHash as bytesHash,productionGuidesExact as exact,productionGuidesHash as hash,
  productionGuidesSafeMessage,validateProductionGuidesResult,
} from '@factuez/sunat-core/dist/production-guides';
import {verifyGuideCdrEvidence} from './application/guide-cdr-evidence';
import type {CdrSignatureTrustService} from './infrastructure/crypto/cdr-signature-trust.service';
import {productionTransportXml} from './infrastructure/sunat/production-transport-zip';
import type {ProductionGuidesJob,ProductionGuidesStore} from './production-guides-store';

const completed=['ACCEPTED','ACCEPTED_WITH_OBSERVATIONS','REJECTED'];
const MAX_CACHE_BYTES=32*1024*1024;
const MAX_CACHE_ENTRIES=16;
type Cached={expiresAt:number;manifest:GreHistoryArtifact;bytes:Buffer};
type HistoryOptions={
  ownerVerifier:ProductionGuidesVerifier;signer:ProductionGuidesSigner;
  cdr:Pick<CdrSignatureTrustService,'verify'>;
  originals(job:ProductionGuidesJob):Promise<{xml:ProductionGuidesArtifact;zip:ProductionGuidesArtifact}>;
  pdf(snapshot:ProductionGuidesJob['event']['snapshot'],result:ProductionGuidesResult,manifest:NonNullable<ProductionGuidesJob['manifest']>):Promise<Buffer>;
};

export class ProductionGuidesHistoricalRead {
  private readonly cache=new Map<string,Cached>();
  private readonly pending=new Set<string>();
  private retained=0;
  constructor(private readonly store:ProductionGuidesStore,private readonly options:HistoryOptions) {}

  private validate(raw:GreHistoryReadRequest|GreHistoryChunkRequest,chunk=false) {
    try {
      exact(raw,chunk?['event','capability','kind','offset']:['event','capability']);
      return validateGreHistoryCapability(raw,this.options.ownerVerifier);
    } catch {
      throw new ForbiddenException('Capacidad histórica reservada a Billing.');
    }
  }

  private async job(raw:GreHistoryReadRequest) {
    const job=await this.store.get(raw.capability.documentId);
    if(!job) return null;
    const r=validateProductionGuidesResult(job.result);
    if(job.snapshotSha256!==raw.capability.snapshotSha256||job.eventId!==raw.event.eventId||
       hash(job.event)!==raw.capability.eventSha256||r.documentId!==job.documentId||
       r.snapshotSha256!==job.snapshotSha256||r.revision!==job.revision||r.state!==job.state) {
      throw new ConflictException('La evidencia histórica requiere conciliación.');
    }
    return job;
  }

  private async verifiedCdr(job:ProductionGuidesJob,originals:{xml:ProductionGuidesArtifact;zip:ProductionGuidesArtifact}) {
    const {result:r,event:{snapshot:s}}=job;
    if(!job.evidence||job.evidence.source!==r.source||job.evidence.ticket!==job.ticket||job.ticket!==r.ticket||
        !r.xmlSha256||!r.zipSha256||!r.cdrZipSha256) throw Error('GRE_HISTORY_CDR_BINDING');
    const zip=await this.store.artifact(job.documentId,'cdr-zip'),xml=await this.store.artifact(job.documentId,'cdr-xml');
    if(zip.sha256!==r.cdrZipSha256||r.xmlSha256!==originals.xml.sha256||r.zipSha256!==originals.zip.sha256||
        !productionTransportXml(zip.bytes,xml.name,true).xml.equals(xml.bytes)) throw Error('GRE_HISTORY_CDR_BINDING');
    const proof=await verifyGuideCdrEvidence({
      issuerRuc:s.issuer.ruc,documentType:s.documentType,fullNumber:s.series+'-'+s.number,issuedAt:(s.body as {issueDate:string}).issueDate,
      requestXmlSha256:r.xmlSha256,requestZipSha256:r.zipSha256,receivedAt:job.evidence.receivedAt,
      source:r.source==='SUNAT_OFFICIAL'?'EXTERNAL_CDR':'LOCAL_EMULATOR',
    },zip.bytes,this.options.cdr);
    const notes=proof.notes.map(productionGuidesSafeMessage).filter(n=>n!==undefined);
    if(proof.cdrZipSha256!==r.cdrZipSha256||proof.cdrXmlSha256!==xml.sha256||proof.status!==r.state||
        proof.responseCode!==r.responseCode||r.qrUrl!==undefined&&r.qrUrl!==proof.qrUrl||
        r.description!==undefined&&r.description!==productionGuidesSafeMessage(proof.description)||
        r.notes!==undefined&&hash(r.notes)!==hash(notes)) throw Error('GRE_HISTORY_CDR_CHANGED');
    return {proof,zip,xml};
  }

  private async rejection(job:ProductionGuidesJob):Promise<GreRejectionEvidence|null> {
    const r=job.result;
    if(r.state!=='REJECTED'||r.source!=='SUNAT_OFFICIAL'||!r.officialCdrVerified) return null;
    try {
      const {proof}=await this.verifiedCdr(job,await this.options.originals(job));
      return {source:'SUNAT_OFFICIAL',signatureTrusted:true,cdrZipSha256:proof.cdrZipSha256,
        responseCode:proof.responseCode,receivedAt:new Date(proof.receivedAt).toISOString()};
    } catch {
      // A historical state can be displayed even if the CDR trust cannot be reestablished.
      return null;
    }
  }

  private clean(now:number) {
    for(const [key,value] of this.cache) {
      if(value.expiresAt<=now){this.retained-=value.bytes.length;this.cache.delete(key);}
    }
  }

  private async artifact(raw:GreHistoryReadRequest,job:ProductionGuidesJob):Promise<GreHistoryArtifact> {
    const c=raw.capability,key=hash(c),kind=c.kind!;
    this.clean(Date.now());
    const cached=this.cache.get(key);
    if(cached) return cached.manifest;
    if(this.pending.has(key)||this.cache.size+this.pending.size>=MAX_CACHE_ENTRIES||
       this.retained+(this.pending.size+1)*GRE_HISTORY_MAX_BYTES>MAX_CACHE_BYTES) {
      throw new ServiceUnavailableException('Descargas históricas ocupadas. Vuelva a consultar.');
    }
    this.pending.add(key);
    try {
      if(!job.manifest) throw new NotFoundException('Original histórico pendiente.');
      const originals=await this.options.originals(job);
      let artifact:ProductionGuidesArtifact;
      if(kind==='signed-xml'||kind==='submission-zip') artifact=kind==='signed-xml'?originals.xml:originals.zip;
      else if(kind==='pdf') {
        const r={...job.result};
        delete r.qrUrl;
        if(completed.includes(r.state)) {
          try {
            const {proof}=await this.verifiedCdr(job,originals);
            if(r.officialCdrVerified&&proof.qrUrl) r.qrUrl=proof.qrUrl;
          } catch {r.officialCdrVerified=false;}
        }
        const bytes=await this.options.pdf(job.event.snapshot,r,job.manifest);
        if(!Buffer.isBuffer(bytes)||bytes.subarray(0,5).toString()!=='%PDF-') throw Error('GRE_HISTORY_PDF_INVALID');
        artifact={bytes,name:'GRE-'+job.event.snapshot.series+'-'+job.event.snapshot.number+'.pdf',mediaType:'application/pdf',sha256:bytesHash(bytes)};
      } else {
        const cdr=await this.verifiedCdr(job,originals);
        artifact=kind==='cdr-xml'?cdr.xml:cdr.zip;
      }
      const manifest=validateGreHistoryArtifact({kind,name:artifact.name,mediaType:artifact.mediaType,sha256:artifact.sha256,size:artifact.bytes.length});
      if(bytesHash(artifact.bytes)!==manifest.sha256) throw Error('GRE_HISTORY_ORIGINAL_CHANGED');
      greHistoryStamp(c);
      const expiresAt=Date.parse(c.expiresAt);
      this.cache.set(key,{expiresAt,manifest,bytes:artifact.bytes});
      this.retained+=artifact.bytes.length;
      const expire=setTimeout(()=>this.clean(Date.now()),Math.max(0,expiresAt-Date.now()+1));
      expire.unref();
      return manifest;
    } catch(error) {
      if(error instanceof NotFoundException) throw error;
      throw new ConflictException('El original histórico no pudo verificarse o su consulta caducó.');
    } finally {this.pending.delete(key);}
  }

  async read(raw:GreHistoryReadRequest):Promise<GreHistoryReadResult> {
    this.validate(raw);
    const c=raw.capability,job=await this.job(raw);
    if(!job) return signGreHistory(c,{...greHistoryStamp(c),result:'OWNER_JOB_PENDING' as const,artifacts:[],rejectionEvidence:null},this.options.signer);
    const artifacts=c.kind?[await this.artifact(raw,job)]:(await this.store.artifactMetadata(job.documentId)).map(validateGreHistoryArtifact);
    const rejectionEvidence=c.kind?null:await this.rejection(job);
    return signGreHistory(c,{...greHistoryStamp(c),result:job.result,artifacts,rejectionEvidence},this.options.signer);
  }

  async chunk(raw:GreHistoryChunkRequest):Promise<GreHistoryChunk> {
    this.validate(raw,true);
    const c=raw.capability;
    if(c.kind===null||c.kind!==raw.kind||!Number.isSafeInteger(raw.offset)||raw.offset<0||raw.offset%GRE_HISTORY_CHUNK_BYTES!==0) {
      throw new ForbiddenException('Tramo histórico fuera de alcance.');
    }
    this.clean(Date.now());
    const cached=this.cache.get(hash(c));
    if(!cached||cached.manifest.kind!==raw.kind||raw.offset>=cached.bytes.length) {
      throw new ConflictException('La descarga caducó. Solicite de nuevo el original.');
    }
    const bytes=cached.bytes.subarray(raw.offset,raw.offset+GRE_HISTORY_CHUNK_BYTES);
    return signGreHistory(c,{
      ...greHistoryStamp(c),kind:raw.kind,offset:raw.offset,size:bytes.length,total:cached.bytes.length,
      sha256:cached.manifest.sha256,chunkSha256:bytesHash(bytes),base64:bytes.toString('base64'),
    },this.options.signer);
  }
}
