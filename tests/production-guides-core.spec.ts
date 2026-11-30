import { beforeAll,describe,expect,it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { snapshot09,snapshot31,snapshotPublic09,seals } from './production-guides.fixture';
import { buildProductionGuidesXml,validateProductionGuidesSnapshot,productionGuidesHash as hash } from '../packages/sunat-core/src/production-guides';
import { createGuideSidecarPki } from './helpers/guide-sidecar-ephemeral-pki.fixture';
import { signLocalGuideXml } from '../services/sunat-service/src/infrastructure/crypto/guide-artifact-crypto';
import { verifyLocalSignedInvoice } from '../services/sunat-service/src/infrastructure/crypto/xml-signer.service';
import { fuelSnapshot } from './production-guides-hydrocarbon.fixture';
import { guidePreparationInput } from './helpers/guide-preparation.fixture';
import { prepareGuide09 } from '../packages/sunat-core/src/fiscal-guide-preparation';
describe('production GRE contracts and real XMLDSig/XSD',()=>{
 it('has an independent versioned production envelope and complete private09 identity',()=>{const s=snapshot09(),v=validateProductionGuidesSnapshot(s),x=buildProductionGuidesXml(v);expect(x.xml).not.toMatch(/BETA|LOCAL|CANDIDATO/);expect(x.xml).toContain('<cbc:ID>T991-1</cbc:ID>');expect(x.xml).toContain('04</cbc:HandlingCode>');expect(x.snapshotSha256).toBe(hash(s));expect(v).not.toBe(s);});
 it.each(['number','type','body','grant','scope','extra'] as const)('rejects changed %s input',key=>{const s:any=snapshot09();if(key==='number')s.number='01';if(key==='type')s.documentType='31';if(key==='body')s.body.regulatedGoods=true;if(key==='grant')s.grantVersion=0;if(key==='scope')s.scope.establishmentCode='0002';if(key==='extra')s.authorizedForTransfer=true;expect(()=>validateProductionGuidesSnapshot(s)).toThrow();});
 it('requires an official accepted full reference for31 and rejects emulators/mismatches',()=>{const {s,ref}=snapshot31();expect(()=>buildProductionGuidesXml(s)).toThrow('GRE_REFERENCE_REQUIRED');for(const change of [{source:'LOCAL_SYNTHETIC'},{state:'REJECTED'},{signatureTrusted:false},{projectionSha256:'b'.repeat(64)}])expect(()=>buildProductionGuidesXml(s,{...ref,...change} as any)).toThrow();const altered=structuredClone(ref);(altered.projection as any).items[0].quantity='1';altered.projectionSha256=hash(altered.projection);expect(()=>buildProductionGuidesXml(s,altered)).toThrow();});
 it('renders required31 sender, carrier, MTC, TUC and payer/total indicators',()=>{const {s,ref}=snapshot31(),x=buildProductionGuidesXml(s,ref).xml;expect(x).toContain('SUNAT_Envio_IndicadorTrasladoTotal');expect(x).toContain('SUNAT_Envio_IndicadorPagadorFlete_Remitente');expect(x).toContain('<cbc:CompanyID>MTC00031</cbc:CompanyID>');expect(x).toContain('<cbc:ID>TUC00031</cbc:ID>');expect(x).toContain('<cac:DespatchParty>');expect(x).not.toContain('TransportModeCode');expect(x).not.toContain('RegistrationNationalityID');});
 it.each([snapshot09,()=>fuelSnapshot()])('omits only the private04 registration while preserving the snapshot and the plate',snapshot=>{
  const s=snapshot(),body=s.body as any;
  delete body.transport.vehicle.registration;
  const result=buildProductionGuidesXml(s);
  expect(result.snapshotSha256).toBe(hash(s));
  expect(result.xml).toContain('<cbc:ID>ABC123</cbc:ID>');
  expect(result.xml).not.toContain('ApplicableTransportMeans');
  expect(result.xml.includes('>RH-VEHICLE</cbc:ID>')).toBe(!!body.hydrocarbon);
  delete body.transport.vehicle.plate;
  expect(()=>validateProductionGuidesSnapshot(s)).toThrow();
 });
 it('omits vehicle and the transport data indicators in both limited public 09 profiles',()=>{
  for(const s of [snapshotPublic09(),fuelSnapshot('DIESEL',false)]) {
   const {xml}=buildProductionGuidesXml(s);
   expect(xml).not.toMatch(/TransportEquipment|RegistrationNationalityID|DriverPerson|SUNAT_Envio_IndicadorTrasladoVehiculo/);
   (s.body as any).transport={mode:'01',vehicle:{plate:'ABC123',registration:'CHVE000001'}};
   expect(()=>validateProductionGuidesSnapshot(s)).toThrow();
  }
 });
 it('keeps mandatory registration in Beta preparation and previously supported 31 validation',()=>{
  const input=guidePreparationInput();
  const body={...input.body,transport:{...input.body.transport,vehicle:{plate:'ABC123'}}};
  expect(()=>prepareGuide09({...input,body,draftBodySha256:hash(body)})).toThrow();
  const {s}=snapshot31();
  delete (s.body as any).transport.vehicle.tuc;
  expect(()=>validateProductionGuidesSnapshot(s)).toThrow();
 });
 it('domain separates signed owner events and protects body/hash/seal',()=>{const k=seals(),v={id:'synthetic',value:1},seal=k.ownerSigner.sign(v,'ISSUED');expect(k.verifier.verify(v,seal,'ISSUED')).toBe(true);expect(k.verifier.verify({...v,value:2},seal,'ISSUED')).toBe(false);expect(k.verifier.verify(v,seal,'STATUS')).toBe(false);expect(k.verifier.verify(v,{...seal,keyId:'missing'},'ISSUED')).toBe(false);});
 it('signs all three supported profiles with fresh in-memory keys and validates official pinned XSD offline',()=>{
  const pairs=[{s:snapshot09(),ref:undefined},{s:snapshotPublic09(),ref:undefined},snapshot31()];const xmls:string[]=[];
  for(const {s,ref}of pairs){const pki=createGuideSidecarPki(s.issuer.ruc),x=buildProductionGuidesXml(s,ref),signed=signLocalGuideXml({issuerRuc:s.issuer.ruc,documentType:s.documentType,fullNumber:x.fullNumber,unsignedXml:x.xml},pki.issuer.pkcs12,pki.password);expect(verifyLocalSignedInvoice(signed.xml,pki.issuer.certificatePem,x.xml,'DespatchAdvice')).toBe(signed.digestValue);expect(()=>verifyLocalSignedInvoice(signed.xml.replace('BIEN FICTICIO','OTRO BIEN'),pki.issuer.certificatePem,x.xml,'DespatchAdvice')).toThrow();xmls.push(signed.xml);}
  const run=spawnSync('python',[fileURLToPath(new URL('./production-guides-xsd.py',import.meta.url))],{input:JSON.stringify({xmls}),encoding:'utf8',windowsHide:true,timeout:30000});expect(run.status,run.stderr).toBe(0);expect(JSON.parse(run.stdout)).toEqual({validated:3});
 },60000);
});
