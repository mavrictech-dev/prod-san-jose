import type { ProductionGuidesSnapshot, ProductionGuidesResult } from '@factuez/contracts/production-guides';
import { renderVerifiedNativeGuidePdf } from '@factuez/pdf-renderer';
import { validateProductionGuidesSnapshot, validateProductionGuidesResult } from '@factuez/sunat-core/dist/production-guides';

/** Representación de solo lectura del snapshot fiscal y su resultado. */
export async function renderProductionGuidesPdf(snapshot: ProductionGuidesSnapshot, result: ProductionGuidesResult): Promise<Buffer> {
  return renderVerifiedNativeGuidePdf(validateProductionGuidesSnapshot(snapshot), validateProductionGuidesResult(result));
}
