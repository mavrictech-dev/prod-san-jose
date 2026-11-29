-- Billing-only GRE management V1. The updater owns the transaction.
CREATE TABLE "ProductionGuidesManagementCommand" (
 "operationId" uuid PRIMARY KEY, "companyId" integer NOT NULL,
 "issuerRuc" char(11) NOT NULL CHECK ("issuerRuc" ~ '^[0-9]{11}$'),
 "actorId" uuid NOT NULL, action varchar(40) NOT NULL,
 "targetId" uuid NOT NULL, "requestSha256" char(64) NOT NULL CHECK ("requestSha256" ~ '^[a-f0-9]{64}$'),
 "receiptSha256" char(64) NOT NULL CHECK ("receiptSha256" ~ '^[a-f0-9]{64}$'),
 receipt jsonb NOT NULL CHECK (jsonb_typeof(receipt)='object' AND octet_length(receipt::text)<=262144),
 "createdAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK ("companyId">0),
 CHECK (action IN ('CREATE','EDIT','DUPLICATE','ARCHIVE','RESTORE','CONFIRM','FENCE_NO_RESERVATION','CORRECTION','REPLACEMENT','UPLOAD_EVIDENCE','BAJA_REPORTED','EVENT_REPORTED','RECTIFICATION','REPLACEMENT_REVIEW'))
);
CREATE INDEX ON "ProductionGuidesManagementCommand" ("companyId","actorId","createdAt");

CREATE TABLE "ProductionGuidesManagementStream" (
 "documentId" uuid PRIMARY KEY REFERENCES "ProductionGuidesReservation"("documentId") ON DELETE RESTRICT,
 "companyId" integer NOT NULL REFERENCES "CompanySettings"(id) ON DELETE RESTRICT,
 "issuerRuc" char(11) NOT NULL CHECK ("issuerRuc" ~ '^[0-9]{11}$'),
 "snapshotSha256" char(64) NOT NULL CHECK ("snapshotSha256" ~ '^[a-f0-9]{64}$'),
 revision integer NOT NULL DEFAULT 0 CHECK (revision>=0),
 UNIQUE ("documentId","companyId")
);
CREATE TABLE "ProductionGuidesManagementEntry" (
 id uuid PRIMARY KEY, "operationId" uuid NOT NULL UNIQUE REFERENCES "ProductionGuidesManagementCommand"("operationId") ON DELETE RESTRICT,
 "documentId" uuid NOT NULL, "companyId" integer NOT NULL,
 revision integer NOT NULL CHECK (revision>0), "actorId" uuid NOT NULL,
 kind varchar(32) NOT NULL CHECK (kind IN ('BAJA_REPORTED','EVENT_REPORTED','RECTIFICATION','REPLACEMENT_REVIEW')),
 reason varchar(500) NOT NULL CHECK (length(reason) BETWEEN 5 AND 500),
 "factAt" timestamptz NOT NULL, "externalRecordedAt" timestamptz,
 "transferSituation" varchar(32) NOT NULL CHECK ("transferSituation" IN ('NOT_STARTED','STARTED_BEFORE_ARRIVAL','ARRIVED','UNKNOWN')),
 "eventCause" varchar(40) CHECK ("eventCause" IN ('ARRIVAL_IMPOSSIBLE','DELIVERY_IMPOSSIBLE','VEHICLE_TRANSFER','DRIVER_NON_ATTRIBUTABLE','PORT_APPOINTMENT_CHANGED')),
 reference varchar(120) NOT NULL CHECK (length(reference) BETWEEN 1 AND 120),
 "rectifiesId" uuid, "sourceEntryId" uuid,
 payload jsonb NOT NULL CHECK (jsonb_typeof(payload)='object' AND octet_length(payload::text)<=16384),
 "payloadSha256" char(64) NOT NULL CHECK ("payloadSha256" ~ '^[a-f0-9]{64}$'),
 "reportedStatus" varchar(32) NOT NULL DEFAULT 'OPERATOR_REPORTED' CHECK ("reportedStatus"='OPERATOR_REPORTED'),
 "createdAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY ("documentId","companyId") REFERENCES "ProductionGuidesManagementStream"("documentId","companyId") ON DELETE RESTRICT,
 UNIQUE (id,"documentId"), UNIQUE (id,"documentId","companyId"), UNIQUE ("documentId",revision),
 FOREIGN KEY ("rectifiesId","documentId") REFERENCES "ProductionGuidesManagementEntry"(id,"documentId") ON DELETE RESTRICT,
 FOREIGN KEY ("sourceEntryId","documentId") REFERENCES "ProductionGuidesManagementEntry"(id,"documentId") ON DELETE RESTRICT,
 CHECK ((kind='RECTIFICATION')=("rectifiesId" IS NOT NULL)),
 CHECK ((kind='EVENT_REPORTED')=("eventCause" IS NOT NULL)),
 CHECK (kind<>'REPLACEMENT_REVIEW' OR "sourceEntryId" IS NOT NULL)
);
CREATE INDEX ON "ProductionGuidesManagementEntry" ("companyId","createdAt",id);

CREATE TABLE "ProductionGuidesOperationDraft" (
 id uuid PRIMARY KEY, "schemaVersion" varchar(64) NOT NULL DEFAULT 'factuez.gre-management.v1' CHECK ("schemaVersion"='factuez.gre-management.v1'),
 "companyId" integer NOT NULL REFERENCES "CompanySettings"(id) ON DELETE RESTRICT,
 "issuerRuc" char(11) NOT NULL CHECK ("issuerRuc" ~ '^[0-9]{11}$'),
 "branchId" uuid NOT NULL, "pointId" uuid NOT NULL, "actorId" uuid NOT NULL,
 revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
 state varchar(16) NOT NULL CHECK (state IN ('EDITABLE','ARCHIVED','CONFIRMING','RESERVED')),
 "seriesCounterId" uuid, profile varchar(64),
 body jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(body)='object' AND octet_length(body::text)<=196608),
 "bodySha256" char(64) NOT NULL CHECK ("bodySha256" ~ '^[a-f0-9]{64}$'),
 title varchar(120) NOT NULL DEFAULT '',
 "sourceKind" varchar(16) NOT NULL DEFAULT 'NEW' CHECK ("sourceKind" IN ('NEW','CORRECTION','REPLACEMENT')),
 "sourceDocumentId" uuid REFERENCES "ProductionGuidesReservation"("documentId") ON DELETE RESTRICT,
 "sourceEntryId" uuid, "sourceSnapshotSha256" char(64),
 "copiedFromDraftId" uuid REFERENCES "ProductionGuidesOperationDraft"(id) ON DELETE RESTRICT,
 "activeAttemptId" uuid, "documentId" uuid REFERENCES "ProductionGuidesReservation"("documentId") ON DELETE RESTRICT,
 "createdAt" timestamptz NOT NULL DEFAULT clock_timestamp(), "updatedAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY ("branchId","companyId") REFERENCES "Branch"(id,"companyId") ON DELETE RESTRICT,
 FOREIGN KEY ("pointId","companyId") REFERENCES "EmissionPoint"(id,"companyId") ON DELETE RESTRICT,
 FOREIGN KEY ("seriesCounterId","companyId") REFERENCES "SeriesCounter"(id,"companyId") ON DELETE RESTRICT,
 FOREIGN KEY ("sourceEntryId","sourceDocumentId","companyId") REFERENCES "ProductionGuidesManagementEntry"(id,"documentId","companyId") ON DELETE RESTRICT,
 CHECK (profile IS NULL OR profile IN ('GRE09_PRIVATE04_V1','GRE09_PUBLIC01_V1','GRE31_PUBLIC_SINGLE09_V1','GRE09_HYDROCARBON_PRIVATE04_V1','GRE09_HYDROCARBON_PUBLIC01_V1','GRE09_HYDROCARBON_PRIVATE02_V1')),
 CHECK (("sourceKind"='NEW' AND "sourceDocumentId" IS NULL AND "sourceEntryId" IS NULL AND "sourceSnapshotSha256" IS NULL) OR
        ("sourceKind" IN ('CORRECTION','REPLACEMENT') AND "sourceDocumentId" IS NOT NULL AND "sourceSnapshotSha256" IS NOT NULL AND "sourceSnapshotSha256" ~ '^[a-f0-9]{64}$' AND ("sourceKind"<>'REPLACEMENT' OR "sourceEntryId" IS NOT NULL))),
 CHECK ((state IN ('CONFIRMING','RESERVED'))=("activeAttemptId" IS NOT NULL)),
 CHECK ((state='RESERVED')=("documentId" IS NOT NULL)),
 UNIQUE (id,"actorId","companyId"), UNIQUE ("documentId")
);
CREATE INDEX ON "ProductionGuidesOperationDraft" ("companyId","actorId",state,id);
CREATE INDEX ON "ProductionGuidesOperationDraft" ("companyId","pointId",id);
CREATE UNIQUE INDEX "GreDraft_one_live_derivative" ON "ProductionGuidesOperationDraft" ("sourceDocumentId","sourceKind")
 WHERE "sourceKind"<>'NEW' AND state<>'ARCHIVED';

CREATE TABLE "ProductionGuidesDraftVersion" (
 "draftId" uuid NOT NULL REFERENCES "ProductionGuidesOperationDraft"(id) ON DELETE RESTRICT,
 revision integer NOT NULL CHECK (revision>0), "operationId" uuid NOT NULL REFERENCES "ProductionGuidesManagementCommand"("operationId") ON DELETE RESTRICT,
 "actorId" uuid NOT NULL, action varchar(40) NOT NULL,
 snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot)='object' AND octet_length(snapshot::text)<=196608),
 "snapshotSha256" char(64) NOT NULL CHECK ("snapshotSha256" ~ '^[a-f0-9]{64}$'),
 "createdAt" timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY ("draftId",revision)
);
CREATE TABLE "ProductionGuidesDraftAttempt" (
 "operationId" uuid PRIMARY KEY REFERENCES "ProductionGuidesManagementCommand"("operationId") ON DELETE RESTRICT,
 "draftId" uuid NOT NULL, "actorId" uuid NOT NULL, "companyId" integer NOT NULL,
 "draftRevision" integer NOT NULL CHECK ("draftRevision">0), revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
 generation integer NOT NULL DEFAULT 1 CHECK (generation>0),
 state varchar(16) NOT NULL CHECK (state IN ('FROZEN','RESERVED','NOT_RESERVED')),
 "commandSha256" char(64) NOT NULL CHECK ("commandSha256" ~ '^[a-f0-9]{64}$'),
 "fiscalRequestSha256" char(64) NOT NULL CHECK ("fiscalRequestSha256" ~ '^[a-f0-9]{64}$'),
 "frozenInput" jsonb NOT NULL CHECK (jsonb_typeof("frozenInput")='object' AND octet_length("frozenInput"::text)<=196608),
 "documentId" uuid UNIQUE REFERENCES "ProductionGuidesReservation"("documentId") ON DELETE RESTRICT,
 receipt jsonb CHECK (jsonb_typeof(receipt)='object' AND octet_length(receipt::text)<=262144),
 "failureCode" varchar(64), "createdAt" timestamptz NOT NULL DEFAULT clock_timestamp(), "updatedAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY ("draftId","actorId","companyId") REFERENCES "ProductionGuidesOperationDraft"(id,"actorId","companyId") ON DELETE RESTRICT,
 UNIQUE ("operationId","draftId"),
 CHECK ((state='RESERVED')=("documentId" IS NOT NULL)),
 CHECK ((state='RESERVED')=(receipt IS NOT NULL))
);
CREATE UNIQUE INDEX "GreDraft_one_frozen_attempt" ON "ProductionGuidesDraftAttempt" ("draftId") WHERE state='FROZEN';
ALTER TABLE "ProductionGuidesOperationDraft" ADD CONSTRAINT "GreDraft_active_attempt_owner"
 FOREIGN KEY ("activeAttemptId",id) REFERENCES "ProductionGuidesDraftAttempt"("operationId","draftId") ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE "ProductionGuidesManagementEvidence" (
 id uuid PRIMARY KEY, "operationId" uuid NOT NULL UNIQUE REFERENCES "ProductionGuidesManagementCommand"("operationId") ON DELETE RESTRICT,
 "documentId" uuid NOT NULL, "companyId" integer NOT NULL, "actorId" uuid NOT NULL,
 "fileName" varchar(80) NOT NULL CHECK ("fileName" ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$'),
 "mediaType" varchar(32) NOT NULL CHECK ("mediaType" IN ('application/pdf','application/xml')),
 bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 2097152),
 sha256 char(64) NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
 "createdAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY ("documentId","companyId") REFERENCES "ProductionGuidesManagementStream"("documentId","companyId") ON DELETE RESTRICT,
 UNIQUE (id,"documentId","companyId")
);
CREATE INDEX ON "ProductionGuidesManagementEvidence" ("documentId","actorId");
CREATE TABLE "ProductionGuidesManagementEvidenceLink" (
 "entryId" uuid NOT NULL, "evidenceId" uuid NOT NULL UNIQUE, "documentId" uuid NOT NULL, "companyId" integer NOT NULL,
 PRIMARY KEY ("entryId","evidenceId"),
 FOREIGN KEY ("entryId","documentId","companyId") REFERENCES "ProductionGuidesManagementEntry"(id,"documentId","companyId") ON DELETE RESTRICT,
 FOREIGN KEY ("evidenceId","documentId","companyId") REFERENCES "ProductionGuidesManagementEvidence"(id,"documentId","companyId") ON DELETE RESTRICT
);
CREATE TABLE "ProductionGuidesManagementRelation" (
 id uuid PRIMARY KEY, "entryId" uuid NOT NULL REFERENCES "ProductionGuidesManagementEntry"(id) ON DELETE RESTRICT,
 "companyId" integer NOT NULL REFERENCES "CompanySettings"(id) ON DELETE RESTRICT,
 "sourceDocumentId" uuid NOT NULL REFERENCES "ProductionGuidesReservation"("documentId") ON DELETE RESTRICT,
 "relatedDocumentId" uuid REFERENCES "ProductionGuidesReservation"("documentId") ON DELETE RESTRICT,
 kind varchar(24) NOT NULL CHECK (kind IN ('EVENT_REPORTED','REPLACEMENT_REVIEW')),
 "externalReference" jsonb CHECK (jsonb_typeof("externalReference")='object' AND octet_length("externalReference"::text)<=2048),
 "createdAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK (("relatedDocumentId" IS NOT NULL)<>("externalReference" IS NOT NULL)),
 CHECK ("relatedDocumentId" IS NULL OR "sourceDocumentId"<>"relatedDocumentId")
);
CREATE INDEX ON "ProductionGuidesManagementRelation" ("sourceDocumentId",kind);
CREATE INDEX ON "ProductionGuidesManagementRelation" ("relatedDocumentId",kind);

CREATE FUNCTION gre_management_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN RAISE EXCEPTION 'GRE_MANAGEMENT_IMMUTABLE' USING ERRCODE='23514'; END $$;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['ProductionGuidesManagementCommand','ProductionGuidesDraftVersion','ProductionGuidesManagementEntry','ProductionGuidesManagementEvidence','ProductionGuidesManagementEvidenceLink','ProductionGuidesManagementRelation'] LOOP
  EXECUTE format('CREATE TRIGGER immutable_row BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION gre_management_immutable()',t);
  EXECUTE format('CREATE TRIGGER immutable_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION gre_management_immutable()',t);
 END LOOP;
 FOREACH t IN ARRAY ARRAY['ProductionGuidesOperationDraft','ProductionGuidesDraftAttempt','ProductionGuidesManagementStream'] LOOP
  EXECUTE format('CREATE TRIGGER no_delete BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION gre_management_immutable()',t);
  EXECUTE format('CREATE TRIGGER no_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION gre_management_immutable()',t);
 END LOOP;
END $$;
CREATE FUNCTION gre_management_revision_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.revision<>OLD.revision+1 THEN RAISE EXCEPTION 'GRE_MANAGEMENT_REVISION' USING ERRCODE='23514'; END IF;
 IF TG_TABLE_NAME='ProductionGuidesOperationDraft' THEN
  IF (to_jsonb(NEW)-ARRAY['revision','state','seriesCounterId','profile','body','bodySha256','title','activeAttemptId','documentId','updatedAt'])
     IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['revision','state','seriesCounterId','profile','body','bodySha256','title','activeAttemptId','documentId','updatedAt'])
   OR NOT ((OLD.state='EDITABLE' AND NEW.state IN ('EDITABLE','ARCHIVED','CONFIRMING')) OR (OLD.state='ARCHIVED' AND NEW.state='EDITABLE') OR (OLD.state='CONFIRMING' AND NEW.state IN ('EDITABLE','RESERVED')))
  THEN RAISE EXCEPTION 'GRE_DRAFT_TRANSITION' USING ERRCODE='23514'; END IF;
  IF (OLD.state<>'EDITABLE' OR NEW.state<>'EDITABLE') AND (NEW.body,NEW."bodySha256",NEW."seriesCounterId",NEW.profile,NEW.title) IS DISTINCT FROM (OLD.body,OLD."bodySha256",OLD."seriesCounterId",OLD.profile,OLD.title) THEN RAISE EXCEPTION 'GRE_DRAFT_FROZEN' USING ERRCODE='23514'; END IF;
 ELSIF TG_TABLE_NAME='ProductionGuidesDraftAttempt' THEN
  IF (to_jsonb(NEW)-ARRAY['revision','generation','state','documentId','receipt','failureCode','updatedAt']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['revision','generation','state','documentId','receipt','failureCode','updatedAt'])
   OR OLD.state<>'FROZEN' OR NEW.state NOT IN ('RESERVED','NOT_RESERVED')
   OR NEW.generation<>OLD.generation+(CASE WHEN NEW.state='NOT_RESERVED' THEN 1 ELSE 0 END)
  THEN RAISE EXCEPTION 'GRE_ATTEMPT_FENCED' USING ERRCODE='23514'; END IF;
 ELSE
  IF (to_jsonb(NEW)-'revision') IS DISTINCT FROM (to_jsonb(OLD)-'revision') THEN RAISE EXCEPTION 'GRE_STREAM_OWNER_IMMUTABLE' USING ERRCODE='23514'; END IF;
 END IF; RETURN NEW;
END $$;
CREATE TRIGGER revision_guard BEFORE UPDATE ON "ProductionGuidesOperationDraft" FOR EACH ROW EXECUTE FUNCTION gre_management_revision_guard();
CREATE TRIGGER revision_guard BEFORE UPDATE ON "ProductionGuidesDraftAttempt" FOR EACH ROW EXECUTE FUNCTION gre_management_revision_guard();
CREATE TRIGGER revision_guard BEFORE UPDATE ON "ProductionGuidesManagementStream" FOR EACH ROW EXECUTE FUNCTION gre_management_revision_guard();
CREATE FUNCTION gre_draft_version_required() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM "ProductionGuidesDraftVersion" v WHERE v."draftId"=NEW.id AND v.revision=NEW.revision AND v.snapshot=to_jsonb(NEW)) THEN
  RAISE EXCEPTION 'GRE_DRAFT_VERSION_REQUIRED' USING ERRCODE='23514'; END IF; RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER version_required AFTER INSERT OR UPDATE ON "ProductionGuidesOperationDraft"
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION gre_draft_version_required();
