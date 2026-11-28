CREATE TABLE "GreSeriesAdministrationJournal" (
 "operationId" uuid PRIMARY KEY,
 "companyId" integer NOT NULL CHECK ("companyId">0),
 "issuerRuc" char(11) NOT NULL CHECK ("issuerRuc"~'^[1-9][0-9]{10}$'),
 "counterId" uuid NOT NULL,
 "actorId" uuid NOT NULL,
 "action" text NOT NULL CHECK ("action" IN ('RENAME','SET_ACTIVE','DELETE_UNUSED')),
 "reason" varchar(500) NOT NULL CHECK (length("reason") BETWEEN 5 AND 500),
 "expectedRevision" integer NOT NULL CHECK ("expectedRevision">0),
 "revision" integer NOT NULL CHECK ("revision"="expectedRevision"+1),
 "requestSha256" char(64) NOT NULL CHECK ("requestSha256"~'^[a-f0-9]{64}$'),
 "receipt" jsonb NOT NULL,
 "receiptSha256" char(64) NOT NULL CHECK ("receiptSha256"~'^[a-f0-9]{64}$'),
 "createdAt" timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX "GreSeriesAdministrationJournal_company_created" ON "GreSeriesAdministrationJournal" ("companyId","createdAt");
CREATE INDEX "GreSeriesAdministrationJournal_counter" ON "GreSeriesAdministrationJournal" ("counterId");
CREATE FUNCTION gre_series_administration_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'GRE_SERIES_ADMINISTRATION_JOURNAL_IMMUTABLE'; END $$;
CREATE TRIGGER gre_series_administration_no_change BEFORE UPDATE OR DELETE ON "GreSeriesAdministrationJournal" FOR EACH ROW EXECUTE FUNCTION gre_series_administration_immutable();
CREATE TRIGGER gre_series_administration_no_truncate BEFORE TRUNCATE ON "GreSeriesAdministrationJournal" FOR EACH STATEMENT EXECUTE FUNCTION gre_series_administration_immutable();
