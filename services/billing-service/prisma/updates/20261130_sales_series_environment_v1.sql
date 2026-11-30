-- Only sales can reuse a series label between Beta and Production.
CREATE UNIQUE INDEX IF NOT EXISTS "SeriesCounter_companyId_documentType_series_environment_key"
  ON "SeriesCounter" ("companyId", "documentType", "series", "environment");
CREATE UNIQUE INDEX IF NOT EXISTS "SeriesCounter_non_sales_series_key"
  ON "SeriesCounter" ("companyId", "documentType", "series")
  WHERE "documentType" NOT IN ('INVOICE', 'SALES_RECEIPT');
DROP INDEX IF EXISTS "SeriesCounter_companyId_documentType_series_key";

-- Each sale keeps its original counter. That counter identifies its environment.
CREATE UNIQUE INDEX IF NOT EXISTS "Document_seriesCounterId_number_key"
  ON "Document" ("seriesCounterId", "number");
CREATE UNIQUE INDEX IF NOT EXISTS "Document_non_sales_number_key"
  ON "Document" ("companyId", "type", "series", "number")
  WHERE "type" NOT IN ('INVOICE', 'SALES_RECEIPT');
DROP INDEX IF EXISTS "Document_companyId_type_series_number_key";
