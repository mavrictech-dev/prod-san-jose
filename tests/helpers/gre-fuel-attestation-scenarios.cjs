'use strict';
const assert=require('node:assert/strict');
async function scenarios({http,sunatDb,billingDb,id,ruc,check,get,put,uri,result,publicPorts,tokenFor,root,output,seedCredentials}){
 const oldCatalogues=(await sunatDb.query('SELECT row_to_json(c) AS row FROM "ProductionGuidesCatalogue" c ORDER BY "issuerRuc",revision')).rows;
 const oldGrants=(await billingDb.query('SELECT row_to_json(g) AS row FROM "ProductionGuidesGrant" g ORDER BY "seriesCounterId","actorId",version')).rows;
 let state=await get(),n=0;
 const revise=(extra={})=>({...state.draft,approvals:state.draft.approvals.map(a=>{if(a.value.family!=='DIESEL')return a;const {sourceUrl,sourceSha256,...base}=a.value;return {...a,reviewId:id(3000+n++),operatorReviewConfirmed:true,value:{...base,reviewMethod:'OPERATOR_ATTESTED_V1',...extra}};})});
 for(const extra of [{},{sourceUrl:'https://www.osinergmin.gob.pe/synthetic'},{sourceSha256:'e'.repeat(64)},{sourceUrl:'https://www.sunat.gob.pe/synthetic',sourceSha256:'f'.repeat(64)}]){
  const draft=revise(extra),res=await put(draft,state.revision);assert.equal(res.status,200);state=res.body;const a=state.draft.approvals.find(a=>a.value.family==='DIESEL'),review=state.operatorReviews.find(r=>r.id===a.id&&r.reviewId===a.reviewId);
  assert.equal(review.reviewedBy,id(1));assert(Number.isFinite(Date.parse(review.reviewedAt)));assert.equal(review.administrationRevision,state.revision);assert.equal(Object.hasOwn(a.value,'sourceUrl'),Object.hasOwn(extra,'sourceUrl'));assert.equal(Object.hasOwn(a.value,'sourceSha256'),Object.hasOwn(extra,'sourceSha256'));
 }check(true,'four-independent-optional-evidence-combinations-real-PG-server-reviewer-time');
 for(const extra of [{reviewMethod:false},{reviewMethod:'OFFICIAL'},{sourceUrl:'https://evil.invalid/x'},{sourceUrl:''},{sourceSha256:'wrong'},{sourceSha256:false},{reviewedBy:id(2)},{reviewedAt:'2020-01-01'},{geography:'SPECIAL_ZONE'}])assert.equal((await put(revise(extra),state.revision)).status,400);
 const noConfirmation=revise();delete noConfirmation.approvals.find(a=>a.value.family==='DIESEL').operatorReviewConfirmed;assert.equal((await put(noConfirmation,state.revision)).status,400);assert.equal((await put(revise(),state.revision-1)).status,409);check(true,'malformed-method-evidence-forged-reviewer-geography-CAS-and-unconfirmed-rejected');
 const all={...state.draft,approvals:state.draft.approvals.map(a=>{const {sourceUrl,sourceSha256,...base}=a.value;return {...a,reviewId:id(4000+n++),operatorReviewConfirmed:true,value:{...base,reviewMethod:'OPERATOR_ATTESTED_V1'}};})};let saved=await put(all,state.revision);assert.equal(saved.status,200);state=saved.body;
 const edited={...state.draft,routes:state.draft.routes.map(r=>({...r,name:r.name+' RECHECKED'}))};saved=await put(edited,state.revision);assert.equal(saved.status,200);state=saved.body;assert(state.publicationBlockers.some(b=>b.section==='review'));assert.equal((await http('sunat',uri+'/publish','POST',{expectedRevision:state.revision,expectedCatalogueRevision:state.catalogueRevision,confirmed:true})).status,409);check(true,'operator-attestation-route-binding-change-requires-new-review');const rebound={...state.draft,approvals:state.draft.approvals.map(a=>({...a,reviewId:id(5000+n++),operatorReviewConfirmed:true}))};saved=await put(rebound,state.revision);assert.equal(saved.status,200);state=saved.body;
 const published=await http('sunat',uri+'/publish','POST',{expectedRevision:state.revision,expectedCatalogueRevision:state.catalogueRevision,confirmed:true});assert.equal(published.status,201);state=await published.json();
 const catalogue=(await sunatDb.query('SELECT payload FROM "ProductionGuidesCatalogue" WHERE "issuerRuc"=$1 ORDER BY revision DESC LIMIT 1',[ruc])).rows[0].payload;
 assert.equal(catalogue.hydrocarbonApprovals.length,3);assert.equal(catalogue.operatorReviews.length,3);assert(catalogue.hydrocarbonApprovals.every(a=>a.reviewMethod==='OPERATOR_ATTESTED_V1'&&!Object.hasOwn(a,'sourceUrl')&&!Object.hasOwn(a,'sourceSha256')));assert.equal(catalogue.sourceSha256,state.rules.sha256);assert.equal(catalogue.sourceUrl,state.rules.url);check(true,'publish-three-families-without-manual-evidence-preserves-official-rule-pins');
 const caps=await (await http('billing','/api/v1/production-guides/capabilities?pointId='+id(3))).json();assert.equal(caps.fiscal.catalogue.hydrocarbonApprovals.length,3);assert(caps.blockers.length);check(true,'actual-readiness-uses-new-catalogue-and-retains-missing-credential-PKI-gates');
 for(const old of oldCatalogues){const found=(await sunatDb.query('SELECT row_to_json(c) AS row FROM "ProductionGuidesCatalogue" c WHERE "issuerRuc"=$1 AND revision=$2',[old.row.issuerRuc,old.row.revision])).rows[0];assert.deepEqual(found,old);}
 assert.deepEqual((await billingDb.query('SELECT row_to_json(g) AS row FROM "ProductionGuidesGrant" g ORDER BY "seriesCounterId","actorId",version')).rows,oldGrants);check(true,'all-preexisting-catalogue-bytes-hashes-and-grants-preserved');
 // Direct catalogue API cannot replace reviewed bindings with an arbitrary claim.
 const direct={expectedRevision:state.catalogueRevision,sourceUrl:state.rules.url,sourceSha256:state.rules.sha256,reviewConfirmed:true,goodsCodes:state.draft.goodsCodes,routes:catalogue.routes,vehicles:catalogue.vehicles,drivers:catalogue.drivers,hydrocarbonApprovals:catalogue.hydrocarbonApprovals.map(a=>({...a,senderRegistration:'FORGED-NEW'}))};assert.equal((await http('sunat',uri.replace('/administration','/catalogue'),'POST',direct)).status,409);check(true,'legacy-catalogue-API-cannot-bypass-human-attestation-binding');for(const malformed of [false,{},'not-an-array'])assert.equal((await http('sunat',uri.replace('/administration','/catalogue'),'POST',{...direct,hydrocarbonApprovals:malformed})).status,400);check(true,'malformed-approval-collection-remains-400-not-controller-500');
 const postReviewedCatalogue=()=>http('sunat',uri.replace('/administration','/catalogue'),'POST',{
  ...direct,expectedRevision:state.catalogueRevision,hydrocarbonApprovals:state.draft.approvals.map(a=>a.value),
 });
 const catalogueRows=async()=>(await sunatDb.query('SELECT revision,"payloadSha256" FROM "ProductionGuidesCatalogue" WHERE "issuerRuc"=$1 ORDER BY revision',[ruc])).rows;
 const renewedApprovals=()=>state.draft.approvals.map(a=>({...a,reviewId:id(6000+n++),operatorReviewConfirmed:true}));
 result.catalogueReferenceGuard=[];
 for(const [group,ref] of [['routes','routeId'],['vehicles','vehicleId']]){
  const reference=state.draft.approvals.find(a=>a.value.family==='DIESEL')[ref];
  assert(reference,'The diesel approval must reference a reviewed '+group);
  const reviewed=renewedApprovals();
  const saveReference=async(active,approvals)=>{
   const draft={...state.draft,[group]:state.draft[group].map(item=>item.id===reference?{...item,active}:item),approvals};
   const response=await put(draft,state.revision);
   assert.equal(response.status,200);
   state=response.body;
  };
  await saveReference(false,reviewed);
  const diesel=reviewed.find(a=>a.value.family==='DIESEL');
  assert(state.operatorReviews.some(r=>r.reviewId===diesel.reviewId&&r.administrationRevision===state.revision));
  assert(state.publicationBlockers.some(b=>b.section==='review'));
  const before=await catalogueRows();
  const blocked=await postReviewedCatalogue();
  const afterBlocked=await catalogueRows();
  const evidence={reference:group,blockedStatus:blocked.status,rowsBefore:before.length,rowsAfterBlocked:afterBlocked.length};
  result.catalogueReferenceGuard.push(evidence);
  assert.equal(blocked.status,409,'Direct catalogue accepted a freshly reviewed inactive '+group);
  assert.deepEqual(afterBlocked,before);
  check(true,'fresh-attestation-with-inactive-'+group+'-direct-catalogue-409-preserves-all-revisions');
  await saveReference(true,renewedApprovals());
  const restored=await postReviewedCatalogue();
  assert.equal(restored.status,201,'Direct catalogue must accept the restored and freshly reviewed '+group);
  const after=await catalogueRows();
  Object.assign(evidence,{restoredStatus:restored.status,rowsAfterRestored:after.length});
  assert.deepEqual(after.slice(0,-1),before);
  assert.equal(after.at(-1).revision,before.at(-1).revision+1);
  state=await get();
  assert.equal(state.catalogueRevision,after.at(-1).revision);
  check(true,'restored-and-re-reviewed-'+group+'-direct-catalogue-creates-one-revision');
 }
 await seedCredentials();const prepared=await (await http('billing','/api/v1/production-guides/capabilities?pointId='+id(3))).json();assert.equal(prepared.fiscal.ready,true,JSON.stringify(prepared.fiscal.blockers));const seriesResponse=await http('billing','/api/v1/production-guides/series','POST',{pointId:id(3),series:'T992',expectedPointRevision:1});const series=await seriesResponse.json();assert.equal(seriesResponse.status,201);const grant=await http('billing','/api/v1/production-guides/series/'+series.id+'/grants','POST',{expectedVersion:0,actorId:id(1),enabled:true,profiles:['GRE09_HYDROCARBON_PRIVATE02_V1'],expectedCredentialRevision:1,expiresAt:new Date(Date.now()+86400000).toISOString()});assert.equal(grant.status,201);assert.equal((await grant.json()).rulesSha256,prepared.fiscal.rulesSha256);check(true,'actual-readiness-and-grant-with-real-synthetic-PKI-chain-CRL-CDR-pins-vault-Identity-mTLS-no-emission');
 if(process.env.FACTUEZ_PLAYWRIGHT_PACKAGE_JSON)await require('./gre-fuel-attestation-ui.cjs').runUi({root,output,id,ruc,publicPorts,token:tokenFor({exp:Math.floor(Date.now()/1000)+3600}),result});
 state=await get();
 const privateApproval=state.draft.approvals.find(a=>a.value.family==='DIESEL');
 const {supplier,...value}=privateApproval.value;
 const publicApproval={...privateApproval,id:id(7000),reviewId:id(7001),vehicleId:null,operatorReviewConfirmed:true,value:{
  ...value,profile:'GRE09_HYDROCARBON_PUBLIC01_V1',vehiclePlate:null,vehicleAuthorization:null,carrierRuc:'20000000028',
  carrierLegalName:'TRANSPORTISTA SINTETICO',mtcRegistration:'MTC0001',carrierRegistration:'RH-CARRIER',
 }};
 const publicReview=await put({...state.draft,approvals:[...state.draft.approvals,publicApproval]},state.revision);
 assert.equal(publicReview.status,200);
 state=publicReview.body;
 const publicCatalogue=await postReviewedCatalogue();
 assert.equal(publicCatalogue.status,201);
 const publicResult=(await publicCatalogue.json()).catalogue;
 assert(publicResult.hydrocarbonApprovals.some(a=>a.profile===publicApproval.value.profile&&a.vehiclePlate===null));
 assert(publicResult.operatorReviews.some(r=>r.id===publicApproval.id&&r.reviewId===publicApproval.reviewId));
 result.cataloguePublicNoVehicleStatus=publicCatalogue.status;
 check(true,'public-attestation-with-null-vehicle-direct-catalogue-publishes');
 assert.equal((await billingDb.query('SELECT count(*)::int n FROM "ProductionGuidesReservation"')).rows[0].n,0);
 assert.equal((await billingDb.query('SELECT count(*)::int n FROM "OutboxEvent"')).rows[0].n,0);
 assert.equal((await billingDb.query(`SELECT count(*)::int n FROM "Document" WHERE type='DESPATCH_ADVICE'`)).rows[0].n,0);
 assert.equal((await billingDb.query(`SELECT bool_and("nextNumber"=1) ok FROM "SeriesCounter" WHERE environment='PRODUCTION' AND "documentType"='DESPATCH_ADVICE'`)).rows[0].ok,true);
 check(true,'new-evidence-review-publication-and-grant-never-reserve-emit-outbox-or-consume-counter');
}
module.exports={scenarios};
