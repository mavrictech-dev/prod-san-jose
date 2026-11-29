import {describe,expect,it,vi} from 'vitest';
import type {GreHistoryCapability,ProductionGuidesIssued,ProductionGuidesResult} from '../packages/contracts/src';
import {GRE_HISTORY_READ_VERSION,GRE_HISTORY_CHUNK_BYTES} from '../packages/contracts/src';
import {
  greHistoryStamp,signGreHistory,validateGreHistoryCapability,verifyGreHistoryChunk,verifyGreHistoryResult,
} from '../packages/sunat-core/src/gre-history';
import {createProductionGuidesVerifier,productionGuidesHash as hash} from '../packages/sunat-core/src/production-guides';
import {ProductionGuidesHistoricalRead} from '../services/sunat-service/src/production-guides-history';
import type {ProductionGuidesJob,ProductionGuidesStore} from '../services/sunat-service/src/production-guides-store';
import {seals,snapshot09,uuid} from './production-guides.fixture';

function fixture(kind:'pdf'|null=null) {
  const {ownerSigner,statusSigner,owner,sunat}=seals();
  const ownerVerifier=createProductionGuidesVerifier(new Map([['billing',owner.publicKey]]));
  const verifier=createProductionGuidesVerifier(new Map([['sunat',sunat.publicKey]]));
  const snapshot=snapshot09(),{establishmentCode:_,...scope}=snapshot.scope;
  const payload={eventType:'billing.production-guides.issued.v1' as const,eventId:uuid(15),snapshot,snapshotSha256:hash(snapshot)};
  const event:ProductionGuidesIssued={...payload,seal:ownerSigner.sign(payload,'ISSUED')};
  const now=Date.now();
  const body:Omit<GreHistoryCapability,'seal'>={
    ...scope,version:GRE_HISTORY_READ_VERSION,requestId:uuid(16),actorId:uuid(17),authVersion:2,documentId:snapshot.documentId,
    snapshotSha256:hash(snapshot),eventSha256:hash(event),action:kind?'PDF':'STATUS',kind,
    issuedAt:new Date(now).toISOString(),expiresAt:new Date(now+30000).toISOString(),
  };
  const capability:GreHistoryCapability={...body,seal:ownerSigner.sign(body,'HISTORY_READ')};
  return {event,body,capability,ownerSigner,statusSigner,ownerVerifier,verifier,now};
}

describe('historical GRE capability boundaries',()=>{
  it('authenticates all scope fields and separates issuance and historical keys and purposes',()=>{
    const f=fixture();
    expect(validateGreHistoryCapability(f,f.ownerVerifier,f.now)).toEqual(f.event.snapshot);
    for(const key of ['branchId','pointId','seriesCounterId','actorId','documentId','requestId'] as const) {
      expect(()=>validateGreHistoryCapability({event:f.event,capability:{...f.capability,[key]:uuid(99)}},f.ownerVerifier,f.now)).toThrow();
    }
    expect(()=>validateGreHistoryCapability({...f,capability:{...f.capability,authVersion:3}},f.ownerVerifier,f.now)).toThrow();
    expect(()=>validateGreHistoryCapability({...f,capability:{...f.capability,seal:f.ownerSigner.sign(f.body,'ISSUED')}},f.ownerVerifier,f.now)).toThrow();
    expect(()=>validateGreHistoryCapability(f,f.verifier,f.now)).toThrow();
    expect(()=>validateGreHistoryCapability(f,f.ownerVerifier,f.now+30000)).toThrow();
  });

  it('binds pending status to the entire original capability and SUNAT status key',()=>{
    const f=fixture();
    const payload={...greHistoryStamp(f.capability,f.now),result:'OWNER_JOB_PENDING' as const,artifacts:[],rejectionEvidence:null};
    const result=signGreHistory(f.capability,payload,f.statusSigner);
    expect(verifyGreHistoryResult(result,f.capability,f.verifier,f.now).result).toBe('OWNER_JOB_PENDING');
    expect(()=>verifyGreHistoryResult(result,{...f.capability,authVersion:3},f.verifier,f.now)).toThrow();
    expect(()=>verifyGreHistoryResult(result,{...f.capability,requestId:uuid(99)},f.verifier,f.now)).toThrow();
    expect(()=>verifyGreHistoryResult(result,f.capability,f.ownerVerifier,f.now)).toThrow();
  });

  it('serves exact PDF bytes across offsets and rejects a chunk replayed at the wrong offset',async()=>{
    const f=fixture('pdf');
    const r:ProductionGuidesResult={
      documentId:f.event.snapshot.documentId,snapshotSha256:f.event.snapshotSha256,state:'PREPARED',revision:1,
      source:'SUNAT_OFFICIAL',officialCdrVerified:false,authorizedForTransfer:false,
    };
    const job={documentId:r.documentId,eventId:f.event.eventId,event:f.event,snapshotSha256:r.snapshotSha256,
      result:r,state:r.state,revision:r.revision,manifest:{unsignedXml:'synthetic',fingerprint:'synthetic',digest:'synthetic'}} as ProductionGuidesJob;
    const store={get:async()=>job} as unknown as ProductionGuidesStore;
    const bytes=Buffer.concat([Buffer.from('%PDF-'),Buffer.alloc(GRE_HISTORY_CHUNK_BYTES+40,7)]);
    const pdf=vi.fn(async()=>bytes);
    const service=new ProductionGuidesHistoricalRead(store,{ownerVerifier:f.ownerVerifier,signer:f.statusSigner,
      cdr:{verify:vi.fn()},originals:async()=>({xml:{} as never,zip:{} as never}),pdf});
    const req={event:f.event,capability:f.capability};
    const result=verifyGreHistoryResult(await service.read(req),f.capability,f.verifier);
    const manifest=result.artifacts[0];
    expect(await service.read(req)).toMatchObject({artifacts:[manifest]});
    const raw=await service.chunk({...req,kind:'pdf',offset:0});
    const next=await service.chunk({...req,kind:'pdf',offset:GRE_HISTORY_CHUNK_BYTES});
    expect(()=>verifyGreHistoryChunk(raw,f.capability,manifest,GRE_HISTORY_CHUNK_BYTES,f.verifier)).toThrow();
    expect(Buffer.concat([verifyGreHistoryChunk(raw,f.capability,manifest,0,f.verifier),
      verifyGreHistoryChunk(next,f.capability,manifest,GRE_HISTORY_CHUNK_BYTES,f.verifier)])).toEqual(bytes);
    expect(pdf).toHaveBeenCalledTimes(1);
  });
});
