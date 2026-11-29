import type {ProductionGuidesArtifactKind,ProductionGuidesIssued,ProductionGuidesResult,ProductionGuidesSeal} from './production-guides';

export const GRE_HISTORY_READ_VERSION='factuez.gre-history-read.v1' as const;
export const GRE_HISTORY_RESULT_VERSION='factuez.gre-history-result.v1' as const;
export const GRE_HISTORY_CHUNK_BYTES=256*1024;
export const GRE_HISTORY_MAX_BYTES=8*1024*1024;
export const GRE_HISTORY_LIFETIME_MS=30_000;
export const GRE_HISTORY_KINDS=['signed-xml','submission-zip','cdr-xml','cdr-zip','pdf'] as const;
export type GreHistoryKind=ProductionGuidesArtifactKind|'pdf';
export type GreHistoryAction='STATUS'|'ARTIFACT'|'PDF';

export type GreHistoryCapability={
  version:typeof GRE_HISTORY_READ_VERSION;requestId:string;actorId:string;authVersion:number;
  companyId:number;issuerRuc:string;branchId:string;pointId:string;seriesCounterId:string;
  documentId:string;snapshotSha256:string;eventSha256:string;action:GreHistoryAction;
  kind:GreHistoryKind|null;issuedAt:string;expiresAt:string;seal:ProductionGuidesSeal;
};
export type GreHistoryReadRequest={event:ProductionGuidesIssued;capability:GreHistoryCapability};
export type GreHistoryChunkRequest=GreHistoryReadRequest & {kind:GreHistoryKind;offset:number};
export type GreHistoryArtifact={kind:GreHistoryKind;name:string;mediaType:string;sha256:string;size:number};
export type GreRejectionEvidence={
  source:'SUNAT_OFFICIAL';signatureTrusted:true;cdrZipSha256:string;responseCode:string;receivedAt:string;
};
export type GreHistoryReadResult={
  version:typeof GRE_HISTORY_RESULT_VERSION;requestId:string;documentId:string;snapshotSha256:string;
  result:ProductionGuidesResult|'OWNER_JOB_PENDING';artifacts:GreHistoryArtifact[];
  rejectionEvidence:GreRejectionEvidence|null;createdAt:string;expiresAt:string;seal:ProductionGuidesSeal;
};
export type GreHistoryChunk={
  version:typeof GRE_HISTORY_RESULT_VERSION;requestId:string;documentId:string;snapshotSha256:string;
  kind:GreHistoryKind;offset:number;size:number;total:number;sha256:string;chunkSha256:string;base64:string;
  createdAt:string;expiresAt:string;seal:ProductionGuidesSeal;
};
