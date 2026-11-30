import QRCode from 'qrcode';
import type { GreDraftBody, HydrocarbonGuideCargo, ProductionGuidesResult, ProductionGuidesSnapshot } from '@factuez/contracts';
import { LocalPdfLayout, type Row } from './layout';
import { MAX_GAS_RUC, SAN_JOSE_RUC, resolvePresentation, type ResolvedPresentation } from './presentation';
import { dateParts } from './types';

type GoodsItem = Required<NonNullable<GreDraftBody['items']>[number]>;
type Body = Omit<GreDraftBody, 'items'> & Required<Pick<GreDraftBody, 'issueDate' | 'transferDate' | 'grossWeight' | 'weightUnit' |
  'origin' | 'destination' | 'sender' | 'recipient'>> & { items: GoodsItem[] };
type Pair = readonly [string, string];
const FONT = 8.5;
const GOODS = [30, 84, 295, 58, 88];
const STATUS: Record<ProductionGuidesResult['state'], string> = {
  RESERVED: 'Numeración reservada', PREPARED: 'Preparada', POSTING: 'Enviando a SUNAT',
  UNKNOWN: 'Resultado del envío pendiente de verificar', TICKET: 'Ticket recibido. Pendiente de CDR',
  ACCEPTED: 'Aceptada', ACCEPTED_WITH_OBSERVATIONS: 'Aceptada con observaciones',
  REJECTED: 'Rechazada', FAILED_NO_CDR: 'Error funcional sin CDR',
};
const REASONS: Record<string, string> = { '01': 'Venta', '02': 'Compra', '04': 'Traslado entre establecimientos' };
const FUEL_FAMILIES = { DIESEL: 'Diésel', GASOHOL_REGULAR: 'Gasohol regular', GASOHOL_PREMIUM: 'Gasohol premium', GLP: 'GLP' } as const;
const CDR_STATES = ['ACCEPTED', 'ACCEPTED_WITH_OBSERVATIONS', 'REJECTED'];

function guidePresentation(issuerRuc: string): ResolvedPresentation {
  const standard = resolvePresentation(undefined, issuerRuc, undefined);
  if (issuerRuc === MAX_GAS_RUC || issuerRuc === SAN_JOSE_RUC) return standard;
  return { settings: { ...standard.settings, logoMode: 'NONE' } };
}

function nativeStatus(result: ProductionGuidesResult) {
  if (result.source !== 'SUNAT_OFFICIAL') return undefined;
  if (!result.officialCdrVerified) return 'PENDING' as const;
  if (result.state === 'REJECTED' || result.state === 'ACCEPTED' || result.state === 'ACCEPTED_WITH_OBSERVATIONS') return result.state;
  return 'PENDING' as const;
}

function placeText(place: Body['origin']): string {
  const codes = [place.ubigeo && 'Ubigeo ' + place.ubigeo, place.establishmentCode && 'Establecimiento ' + place.establishmentCode];
  return [place.address, codes.filter(Boolean).join('  ·  ')].filter(Boolean).join('\n');
}

function partyText(party: Body['sender']): string {
  return [party.legalName, party.ruc && 'RUC ' + party.ruc].filter(Boolean).join('\n');
}

function itemDescription(item: GoodsItem, cargo?: HydrocarbonGuideCargo): string {
  const binding = cargo?.schemaVersion === 'factuez.gre-hydrocarbon.v2' ? cargo.items.find(row => row.code === item.code) : undefined;
  return [item.description, binding && FUEL_FAMILIES[binding.family] + '  ·  SCOP ' + binding.scopCode].filter(Boolean).join('\n');
}

function statusText(result: ProductionGuidesResult): string {
  if (result.source === 'LOCAL_SYNTHETIC') return 'Prueba local  ·  ' + STATUS[result.state];
  if (!result.officialCdrVerified && CDR_STATES.includes(result.state)) return 'Resultado registrado pendiente de verificar con el CDR.';
  return STATUS[result.state];
}

function verificationText(result: ProductionGuidesResult): string {
  if (result.source === 'LOCAL_SYNTHETIC') return 'Representación de prueba local. Sin validez tributaria ni autorización de traslado.';
  if (!result.officialCdrVerified) return 'Sin CDR oficial verificado. Esta representación no acredita autorización de traslado.';
  return (result.qrUrl ? 'Consulta el CDR y los originales en FactuEz.' : 'QR SUNAT no disponible. Consulta el CDR en FactuEz.') +
    ' Esta representación no acredita por sí sola autorización de traslado.';
}

/** Presenta los datos y el resultado verificados por el dueño fiscal de la GRE. */
export async function renderVerifiedNativeGuidePdf(snapshot: ProductionGuidesSnapshot, result: ProductionGuidesResult): Promise<Buffer> {
  const body = snapshot.body as Body;
  const carrierGuide = snapshot.documentType === '31';
  const fullNumber = snapshot.series + '-' + snapshot.number;
  const presentation = guidePresentation(snapshot.issuer.ruc);
  const layout = new LocalPdfLayout({
    fullNumber, ruc: snapshot.issuer.ruc,
    label: carrierGuide ? 'GUÍA DE REMISIÓN TRANSPORTISTA' : 'GUÍA DE REMISIÓN REMITENTE',
    issueDate: body.issueDate, issuer: snapshot.issuer, presentation, guide: true, reference: true,
    nativeGuide: { referenceLogoFit: presentation.logo ? [270, 92] : undefined },
    productionStatus: nativeStatus(result),
  }, 'a4');

  function pair(left: Pair, right?: Pair): void {
    const widths = right ? [94, 178, 94, 189] : [94, 461];
    const values = right ? [...left, ...right] : left;
    layout.row(values.map((text, index) => ({ text, width: widths[index], bold: index % 2 === 0 })), FONT,
      { padding: 3, gap: 0, minHeight: 16 });
  }

  function details(title: string, lines: string[]): void {
    if (!lines.length) return;
    const header = layout.row([{ text: title, width: layout.content }], FONT,
      { bold: true, fill: '#f6f7f9', borderTop: true, borderSides: true, padding: 5, gap: 0, keepNext: true });
    for (const [index, line] of lines.entries()) {
      layout.row([{ text: line, width: layout.content }], FONT,
        { borderSides: true, borderBottom: index === lines.length - 1, padding: 4, gap: 0, tableHeader: header });
    }
    layout.space(7);
  }

  const issue = dateParts(body.issueDate);
  const mode = body.transport?.mode ?? body.transportMode;
  const reason = body.reasonCode;
  if (!layout.inlineIssuer) layout.text(snapshot.issuer.legalName, 10, { bold: true });
  pair(['Fecha de emisión', [issue.date, issue.time && issue.time + ' Lima'].filter(Boolean).join('  ·  ')],
    ['Inicio del traslado', dateParts(body.transferDate).date]);
  pair(['Remitente', partyText(body.sender)], ['Destinatario', partyText(body.recipient)]);
  if (body.supplier) pair(['Proveedor', partyText(body.supplier)]);
  pair(['Punto de partida', placeText(body.origin)], ['Punto de llegada', placeText(body.destination)]);
  pair(['Motivo del traslado', reason ? (REASONS[reason] ?? reason) : 'Servicio de transporte'],
    ['Modalidad', mode === '02' ? 'Transporte privado' : 'Transporte público']);
  pair(['Peso bruto', body.grossWeight + ' ' + body.weightUnit],
    ['Establecimiento emisor', snapshot.scope.establishmentCode]);

  layout.space(8);
  layout.section('Bienes a trasladar');
  const goodsHeader = layout.table(['Ítem', 'Código', 'Descripción', 'Unidad', 'Cantidad'], GOODS, FONT);
  const cargo = body.hydrocarbon as HydrocarbonGuideCargo | undefined;
  for (const [index, item] of body.items.entries()) {
    const values = [String(index + 1), item.code, itemDescription(item, cargo), item.unitCode, item.quantity];
    const align = ['center', 'center', 'left', 'center', 'right'] as const;
    layout.row(values.map((text, column) => ({ text, width: GOODS[column], align: align[column] })), FONT,
      { tableHeader: goodsHeader, grid: true, padding: 4, gap: 0, minHeight: 20 });
  }
  layout.space(11);

  const carrier = body.transport?.carrier ?? body.carrier;
  const vehicle = body.transport?.vehicle;
  const driver = body.transport?.driver;
  const mtcRegistration = body.transport?.carrier?.mtcRegistration ?? body.mtcRegistration;
  const vehicleRegistration = vehicle?.tuc ?? vehicle?.registration;
  details(vehicle || driver ? 'Datos del vehículo y conductor' : 'Datos del transportista', [
    ...(carrier ? ['Transportista  ' + partyText(carrier).replace('\n', '  ·  ')] : []),
    ...(mtcRegistration ? ['Registro MTC  ' + mtcRegistration] : []),
    ...(vehicle?.plate ? ['Placa  ' + vehicle.plate + (vehicleRegistration ? '  ·  TUC o certificado MTC  ' + vehicleRegistration : '')] : []),
    ...(driver ? [
      'Conductor  ' + [driver.firstName, driver.lastName].filter(Boolean).join(' ') + '  ·  Documento  ' + driver.identityNumber,
      'Licencia de conducir  ' + driver.license,
    ] : []),
    ...(body.reference09 ? ['GRE remitente vinculada  ' + body.reference09.issuerRuc + ' / ' + body.reference09.series + '-' + body.reference09.number] : []),
  ]);
  if (cargo) {
    details('Datos de hidrocarburos', [
      'Régimen  GRE ordinaria  ·  Registro del remitente  ' + cargo.senderRegistration,
      ...(cargo.schemaVersion === 'factuez.gre-hydrocarbon.v1' ? ['Familia  ' + FUEL_FAMILIES[cargo.family] + '  ·  SCOP  ' + (cargo.scopCode ?? 'No requerido por revisión')] : []),
      ...(cargo.handoverDate ? ['Fecha de entrega al transportista  ' + dateParts(cargo.handoverDate).date] : []),
      ...(cargo.carrierRegistration ? ['Registro del transportista en OSINERGMIN  ' + cargo.carrierRegistration] : []),
      ...(cargo.vehicleAuthorization ? ['Autorización del vehículo en OSINERGMIN  ' + cargo.vehicleAuthorization] : []),
    ]);
  }

  details('Estado SUNAT y observaciones', [
    statusText(result),
    ...(result.officialCdrVerified ? ['CDR SUNAT con firma y vínculo verificados.'] : []),
    ...(result.responseCode ? ['Respuesta CDR ' + result.responseCode + (result.description ? '  ·  ' + result.description : '')] : []),
    ...(result.notes ?? []),
    ...(result.functionalError ? [['Error funcional sin CDR', result.functionalError.code, result.functionalError.message].filter(Boolean).join('  ·  ')] : []),
  ]);

  const trace: readonly Pair[] = [
    ['XML SHA-256', result.xmlSha256 ?? 'Pendiente'],
    ['ZIP SHA-256', result.zipSha256 ?? 'Pendiente'],
    ...(result.cdrZipSha256 ? [['CDR ZIP SHA-256', result.cdrZipSha256] as const] : []),
    ...(result.ticket ? [['Ticket SUNAT', result.ticket] as const] : []),
  ];
  layout.space(7);
  const qr = result.qrUrl && result.officialCdrVerified && result.source === 'SUNAT_OFFICIAL' &&
    (result.state === 'ACCEPTED' || result.state === 'ACCEPTED_WITH_OBSERVATIONS')
    ? { bytes: await QRCode.toBuffer(result.qrUrl, { type: 'png', width: 640, margin: 4, errorCorrectionLevel: 'M' }), url: result.qrUrl }
    : undefined;
  layout.guideVerification(verificationText(result), trace, qr);
  return layout.finish();
}
