import type {ProductionGuidesArtifactKind,ProductionGuidesProfile,ProductionGuidesResult,ProductionGuidesSnapshot} from './production-guides';
import type {GreHistoryArtifact,GreRejectionEvidence} from './gre-history';

export const GRE_MANAGEMENT_VERSION = 'factuez.gre-management.v1' as const;
export const GRE_MANAGEMENT_PATH = '/api/v1/production-guides/management';
export const GRE_DRAFT_STATES = ['EDITABLE','ARCHIVED','CONFIRMING','RESERVED'] as const;
export type GreDraftState = typeof GRE_DRAFT_STATES[number];
export type GreDraftSource = 'NEW'|'CORRECTION'|'REPLACEMENT';

export function isGrePurchaseVehicleTuc(value:string|undefined):boolean {
  return typeof value==='string'&&/^(?!0+$)[0-9A-Z]{9,15}$/.test(value);
}

export const GRE_PURCHASE_VEHICLE_TUC_ERROR = 'El TUC del vehículo para Compra debe tener de 9 a 15 letras mayúsculas o dígitos y al menos un carácter distinto de cero. Corrija el Registro fiscal en Administración GRE > Vehículos con el TUC documentado del vehículo.';

type Party = {ruc?:string;legalName?:string};
type Location = {ubigeo?:string;address?:string;establishmentCode?:string};
type Item = {code?:string;description?:string;quantity?:string;unitCode?:string};
type Fuel = ''|'DIESEL'|'GASOHOL_PREMIUM'|'GASOHOL_REGULAR';

export type GreDraftBody = {
  issueDate?:string;transferDate?:string;reasonCode?:string;
  sender?:Party;recipient?:Party;supplier?:Party;carrier?:Party;
  origin?:Location;destination?:Location;grossWeight?:string;weightUnit?:''|'KGM'|'TNE';
  transportMode?:''|'01';mtcRegistration?:string;regulatedGoods?:boolean;references?:[];
  items?:Item[];totalTransfer?:boolean;freightPayer?:''|'SENDER';subcontracted?:boolean;
  transport?:{
    mode?:''|'01'|'02';
    vehicle?:{plate?:string;registration?:string;tuc?:string};
    driver?:{identityType?:''|'1'|'4';identityNumber?:string;firstName?:string;lastName?:string;license?:string};
    carrier?:Party & {mtcRegistration?:string};
  };
  reference09?:{documentId?:string;issuerRuc?:string;series?:string;number?:string;snapshotSha256?:string};
  hydrocarbon?:{
    schemaVersion?:'factuez.gre-hydrocarbon.v1'|'factuez.gre-hydrocarbon.v2';
    family?:Fuel|'GLP';scopCode?:string|null;handoverDate?:string|null;senderRegistration?:string;
    carrierRegistration?:string|null;vehicleAuthorization?:string|null;
    items?:{code?:string;family?:Fuel;scopCode?:string}[];
  };
};

export type GreDraftValues = {title:string;seriesCounterId:string|null;profile:ProductionGuidesProfile|null;body:GreDraftBody};
export type GreDraftCreate = GreDraftValues & {operationId:string;pointId:string};
export type GreDraftEdit = GreDraftValues & {operationId:string;expectedRevision:number};
export type GreDraftDuplicate = {operationId:string;expectedRevision:number;title:string};
export type GreDraftStateChange = {operationId:string;expectedRevision:number;confirmed:true};
export type GreDraftConfirm = GreDraftStateChange & {reviewSha256:string;datesAndScopReviewed:true};
type GreReconcileBase = {operationId:string;action:'FENCE_NO_RESERVATION';confirmed:true;reason:string};
export type GreDraftReconcile = GreReconcileBase & (
  | {expectedRevision:number;draftId?:never;expectedDraftRevision?:never}
  | {draftId:string;expectedDraftRevision:number;expectedRevision?:never}
);
export type GreDraft = GreDraftValues & {
  version:typeof GRE_MANAGEMENT_VERSION;
  id:string;companyId:number;issuerRuc:string;branchId:string;pointId:string;actorId:string;
  revision:number;state:GreDraftState;bodySha256:string;sourceKind:GreDraftSource;
  sourceDocumentId:string|null;sourceEntryId:string|null;sourceSnapshotSha256:string|null;
  copiedFromDraftId:string|null;activeAttemptId:string|null;documentId:string|null;createdAt:string;updatedAt:string;
};
export type GreReservationReceipt = {documentId:string;eventId:string;deduplicated:false};
export type GreDraftAttempt = {
  version:typeof GRE_MANAGEMENT_VERSION;
  operationId:string;draftId:string;companyId:number;actorId:string;draftRevision:number;
  revision:number;generation:number;state:'FROZEN'|'RESERVED'|'NOT_RESERVED';documentId:string|null;
  receipt:GreReservationReceipt|null;failureCode:string|null;createdAt:string;updatedAt:string;
};
export type GreManagementAction = 'CREATE'|'EDIT'|'DUPLICATE'|'ARCHIVE'|'RESTORE'|'CONFIRM'|'FENCE_NO_RESERVATION'|
  'CORRECTION'|'REPLACEMENT'|'UPLOAD_EVIDENCE'|'BAJA_REPORTED'|'EVENT_REPORTED'|'RECTIFICATION'|'REPLACEMENT_REVIEW';
type GreDraftCommandResult = {draftId:string;revision:number;state:GreDraftState};
export type GreDerivativeResult = {draftId:string;revision:number;state:'EDITABLE';reason:string};
export type GreFenceResult =
  | {draftId:string;revision:number;state:'NO_RESERVATION_FENCED';attemptId:string;reason:string}
  | {draftId:string;revision:number;state:'NO_RESERVATION_FENCED';fencedOperationId:string;reason:string}
  | {draftId:string;revision:number;state:'RESERVED';attemptId:string;receipt:GreReservationReceipt;reason:string};
export type GreManagementCommandResult =
  | {action:'CREATE'|'EDIT'|'DUPLICATE'|'ARCHIVE'|'RESTORE';result:GreDraftCommandResult}
  | {action:'CORRECTION'|'REPLACEMENT';result:GreDerivativeResult}
  | {action:'CONFIRM';result:{draftId:string;revision:number;state:'FROZEN';attemptId:string}}
  | {action:'FENCE_NO_RESERVATION';result:GreFenceResult}
  | {action:GreManagementEntryKind;result:{documentId:string;revision:number;entryId:string}}
  | {action:'UPLOAD_EVIDENCE';result:{documentId:string;revision:number;evidenceId:string}};
export type GreManagementResult = GreManagementCommandResult['result'];
export type GreManagementReceipt = GreManagementCommandResult & {
  version:typeof GRE_MANAGEMENT_VERSION;operationId:string;
  companyId:number;targetId:string;actorId:string;revision:number;createdAt:string;
};
export type GreDraftDetail = {draft:GreDraft;attempt:GreDraftAttempt|null;originReason:string|null};
export type GreDraftReview = {
  version:typeof GRE_MANAGEMENT_VERSION;draftId:string;revision:number;reviewSha256:string|null;
  issuer:{ruc:string;legalName:string};branchId:string;pointId:string;series:string|null;profile:ProductionGuidesProfile|null;
  body:GreDraftBody;fieldErrors:Record<string,string>;
};
export type GreManagementPage<T> = {version:typeof GRE_MANAGEMENT_VERSION;items:T[];nextCursor:string|null};

export type GreManagementEntryKind = 'BAJA_REPORTED'|'EVENT_REPORTED'|'RECTIFICATION'|'REPLACEMENT_REVIEW';
export type GreTransferSituation = 'NOT_STARTED'|'STARTED_BEFORE_ARRIVAL'|'ARRIVED'|'UNKNOWN';
export type GreEventCause = 'ARRIVAL_IMPOSSIBLE'|'DELIVERY_IMPOSSIBLE'|'VEHICLE_TRANSFER'|'DRIVER_NON_ATTRIBUTABLE'|'PORT_APPOINTMENT_CHANGED';
export type GreTransferDeclaration = {startedAt:string|null;restartedAt:string|null;destinationChanged:boolean;
  causeNonAttributable:boolean;newPortAppointment:boolean;externalLinksReviewed:true;procedureCompletedInSol:boolean};
export type GreReportedRelation = {documentId:string}|{issuerRuc:string;documentType:'09'|'31'|'EVENT';series:string;number:string};
export type GreManagementEntryWrite = {operationId:string;expectedRevision:number;kind:GreManagementEntryKind;reason:string;confirmed:true;
  factAt:string;externalRecordedAt:string|null;transferSituation:GreTransferSituation;reference:string;
  rectifiesId:string|null;sourceEntryId:string|null;eventCause:GreEventCause|null;evidenceIds:string[];
  declaration:GreTransferDeclaration;related:GreReportedRelation|null};
export type GreCorrectionDraft = {operationId:string;expectedStatusRevision:number;pointId:string;reason:string;confirmed:true};
export type GreReplacementDraft = {operationId:string;expectedRevision:number;reviewEntryId:string;pointId:string;reason:string;confirmed:true};
export type GreEvidenceMetadata = {id:string;actorId:string;fileName:string;mediaType:'application/pdf'|'application/xml';size:number;sha256:string;createdAt:string};
export type GreReportedEntry = Omit<GreManagementEntryWrite,'operationId'|'expectedRevision'|'confirmed'|'evidenceIds'> & {
  id:string;revision:number;actorId:string;reportedStatus:'OPERATOR_REPORTED';createdAt:string;evidence:GreEvidenceMetadata[];
};
export type GreOriginalKind = ProductionGuidesArtifactKind|'pdf';
export type GreDocumentSummary = {
  documentId:string;operationId:string;fullNumber:string;issueDate:string;customerLegalName:string;
  branchId:string;pointId:string;seriesCounterId:string;state:ProductionGuidesResult['state']|'RESERVED';revision:number;
};
export type GreDocumentDetail={version:typeof GRE_MANAGEMENT_VERSION;document:GreDocumentSummary;snapshot:ProductionGuidesSnapshot;
  fiscal:ProductionGuidesResult|null;diagnostic:'OWNER_JOB_PENDING'|'REJECTION_EVIDENCE_UNAVAILABLE'|null;
  rejectionEvidence:GreRejectionEvidence|null;artifacts:GreHistoryArtifact[];managementRevision:number;};
