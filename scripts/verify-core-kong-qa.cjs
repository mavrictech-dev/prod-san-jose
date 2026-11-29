// Parse the reviewed public gateway file with local QA Kong; never reload or start services.
'use strict';
const {spawnSync}=require('node:child_process');
const {readFileSync}=require('node:fs');
const {createHash,randomUUID}=require('node:crypto');
const path=require('node:path');
const container='factuez-stage2-qa-kong-1';
function docker(args,input){const r=spawnSync('docker',['--context','desktop-linux',...args],{input,encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:1024*1024});if(r.error)throw Error('LOCAL_KONG_CHECK_UNAVAILABLE');return r;}
function checked(args){const r=docker(args);if(r.status!==0)throw Error('LOCAL_QA_METADATA_UNAVAILABLE');return r.stdout.trim();}
try{
 const isolated=process.argv[2]==='--isolated-synthetic-only';
 if(process.argv.length!==(isolated?3:2))throw Error('REVIEWED_CONFIGURATION_MODE_REQUIRED');
 const endpoint=checked(['context','inspect','desktop-linux','--format','{{.Endpoints.docker.Host}}']);
 if(!endpoint.startsWith('npipe:')||!endpoint.toLowerCase().includes('dockerdesktoplinuxengine'))throw Error('LOCAL_DESKTOP_QA_ONLY');
 const bytes=readFileSync(path.resolve(__dirname,'../infra/deployment/core-production/kong.yml'));
 if(bytes.length>256*1024)throw Error('PUBLIC_CONFIG_TOO_LARGE');
 const cfg=JSON.parse(bytes.toString('utf8'));
 if(cfg._format_version!=='3.0'||cfg.services?.length!==7)throw Error('PUBLIC_CONFIG_SCOPE_MISMATCH');
 const billing=cfg.services.find(s=>s.name==='billing-service'),routes=billing?.routes??[];
 const management=Object.fromEntries(routes.filter(r=>r.name.startsWith('gre-management-')).map(r=>[r.name.slice(15),r]));
 const deny=management.denied,fallback=management['denied-fallback'],core=routes.find(r=>r.name==='core-billing');
 const terminated=route=>route?.plugins?.some(p=>p.name==='request-termination'&&p.config.status_code===404);
 if(Object.keys(management).length!==5||!deny||!fallback||fallback.methods!==undefined||deny.regex_priority<=core.regex_priority||
    fallback.regex_priority<=core.regex_priority||!core.methods.every(m=>deny.methods?.includes(m))||!terminated(deny)||!terminated(fallback))throw Error('GRE_MANAGEMENT_DENIAL_MISSING');
 for(const [key,methods] of [['read','GET,OPTIONS'],['write','POST,OPTIONS'],['evidence','POST,OPTIONS']]){
  const route=management[key];
  if(!route||route.regex_priority<=deny.regex_priority||route.methods.join(',')!==methods||route.strip_path!==false||
     !route.paths.every(p=>p.startsWith('~/api/v1/production-guides/management/')&&p.endsWith('$')))throw Error('GRE_MANAGEMENT_ROUTE_SCOPE_MISMATCH');
 }
 const size=(route,value,unit)=>route.plugins?.some(p=>p.name==='request-size-limiting'&&p.config.allowed_payload_size===value&&p.config.size_unit===unit);
 if(!size(management.write,512,'kilobytes')||!size(management.evidence,2,'megabytes')||management.evidence.paths.length!==1||
    !management.evidence.paths[0].endsWith('/evidence$'))throw Error('GRE_MANAGEMENT_SIZE_SCOPE_MISMATCH');
 let kongImageId,r;
 const tmp='/tmp/factuez-core-route-review-'+randomUUID()+'.json';
 const parse='umask 077; cat > "$1"; trap \'rm -f -- "$1"\' EXIT; kong config parse "$1" >/dev/null';
 if(isolated){
  const image='kong:3.9.3';kongImageId=checked(['image','inspect',image,'--format','{{.Id}}']);
  r=docker(['run','--rm','--network','none','--pull','never','-i','--read-only','--tmpfs','/tmp:rw,size=67108864,mode=1777',
   '-e','KONG_DATABASE=off','-e','KONG_PREFIX=/tmp/kong','--entrypoint','sh',image,'-c',parse,'sh',tmp],bytes);
 }else{
  const meta=JSON.parse(checked(['inspect',container,'--format','{{json .}}']));
  if(meta.Config.Labels['com.docker.compose.project']!=='factuez-stage2-qa'||meta.Config.Labels['com.docker.compose.service']!=='kong'||meta.State.Status!=='running')throw Error('QA_OWNER_OR_STATE_MISMATCH');
  kongImageId=meta.Image;
  r=docker(['exec','-i',container,'sh','-c',parse,'sh',tmp],bytes);
 }
 if(r.status!==0)throw Error('KONG_DECLARATIVE_REJECTED');
 console.log(JSON.stringify({result:'PASS',scope:'PUBLIC_CORE_CONFIGURATION_PARSER_ONLY',sha256:createHash('sha256').update(bytes).digest('hex'),kongImageId,services:cfg.services.length,routes:cfg.services.reduce((n,s)=>n+s.routes.length,0),isolated,reloaded:false,externalRequests:0}));
}catch(e){console.error(e.message);process.exitCode=1;}
