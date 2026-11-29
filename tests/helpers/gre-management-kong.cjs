'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const net=require('node:net');
const {spawn,spawnSync}=require('node:child_process');
const {randomUUID}=require('node:crypto');

async function withManagementKong({root,output,ports,token},work) {
  const run=randomUUID(),dir=fs.mkdtempSync(path.join(output,'.kong-management-')),image='kong:3.9.3';
  const sockets=new Set(),bridges=[],checks=[];
  let container,digest;
  function docker(args) {
    const p=spawnSync('docker',['--context','desktop-linux',...args],{encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:2*1024*1024});
    assert.equal(p.status,0,'SYNTHETIC_MANAGEMENT_DOCKER_COMMAND');return p.stdout.trim();
  }
  try {
    const urls={};
    for(const side of ['billing','sunat']) {
      const server=net.createServer(socket=>{
        const target=net.connect(ports[side],'127.0.0.1');
        sockets.add(target);sockets.add(socket);
        socket.on('error',()=>target.destroy());target.on('error',()=>socket.destroy());
        socket.on('close',()=>{sockets.delete(socket);target.destroy();});
        target.on('close',()=>{sockets.delete(target);socket.destroy();});
        socket.pipe(target).pipe(socket);
      });
      await new Promise(resolve=>server.listen(0,'0.0.0.0',resolve));
      bridges.push(server);urls[side+'-service']='http://host.docker.internal:'+server.address().port;
    }
    const config=JSON.parse(fs.readFileSync(path.join(root,'infra/deployment/core-production/kong.yml'),'utf8'));
    for(const service of config.services)service.url=urls[service.name]??'http://127.0.0.1:1';
    fs.writeFileSync(path.join(dir,'kong.yml'),JSON.stringify(config));
    digest=docker(['image','inspect',image,'--format','{{.Id}}']);
    container=docker(['run','--rm','--pull','never','-d','--read-only','--tmpfs','/tmp:rw,size=134217728,mode=1777','--memory','512m','--cpus','1',
      '--label','factuez.gre.management.kong='+run,'--mount','type=bind,source='+dir+',target=/synthetic,readonly',
      '-e','KONG_DATABASE=off','-e','KONG_ADMIN_LISTEN=off','-e','KONG_PROXY_LISTEN=127.0.0.1:8000','-e','KONG_STATUS_LISTEN=127.0.0.1:8100',
      '-e','KONG_DECLARATIVE_CONFIG=/synthetic/kong.yml','-e','KONG_PREFIX=/tmp/kong','-e','KONG_NGINX_WORKER_PROCESSES=1','-e','KONG_PROXY_ACCESS_LOG=off',image]);
    assert.match(container,/^[a-f0-9]{64}$/);
    const isolation=JSON.parse(docker(['inspect','--format','{{json .HostConfig}}',container]));
    assert.equal(Object.keys(isolation.PortBindings??{}).length,0);
    let ready=false;
    for(let i=0;i<60;i++) {
      const p=spawnSync('docker',['--context','desktop-linux','exec',container,'kong','health'],{encoding:'utf8',windowsHide:true,timeout:3000});
      if(p.status===0){ready=true;break;}
      await new Promise(resolve=>setTimeout(resolve,200));
    }
    assert(ready,'SYNTHETIC_MANAGEMENT_KONG_HEALTH');
    const lua=`local json=require('cjson');local http=require('resty.http').new();http:set_timeout(60000);
      local v=json.decode(io.read('*a'));local headers={['Content-Type']=v.media,['Authorization']='Bearer '..v.token};
      local r,e=http:request_uri('http://127.0.0.1:8000'..v.path,{method=v.method,body=v.body and ngx.decode_base64(v.body) or nil,headers=headers});
      if not r then print(json.encode({status=503,headers={},body=ngx.encode_base64(json.encode({code='KONG_FIXTURE_UPSTREAM_FAILED'}))}));return end;
      local safe={};for _,k in ipairs({'Content-Type','Content-Disposition','X-Content-SHA256','Cache-Control','X-Content-Type-Options','Content-Security-Policy','X-Kong-Upstream-Status'}) do if r.headers[k] then safe[string.lower(k)]=r.headers[k] end end;
      print(json.encode({status=r.status,headers=safe,body=ngx.encode_base64(r.body or '')}));`;
    async function request(url,method='GET',body,media='application/json',credential=token) {
      assert.match(url,/^\/(?:api\/v1\/production-guides|internal\/production-guides)(?:[/?]|$)/);
      const input={path:url,method,media,token:credential,body:body===undefined?undefined:(Buffer.isBuffer(body)?body:Buffer.from(JSON.stringify(body))).toString('base64')};
      const raw=await new Promise((resolve,reject)=>{
        const child=spawn('docker',['--context','desktop-linux','exec','-i',container,'resty','-e',lua],{windowsHide:true,stdio:['pipe','pipe','ignore']});
        let data='';
        const timer=setTimeout(()=>{child.kill();reject(Error('SYNTHETIC_MANAGEMENT_KONG_TIMEOUT'));},70000);
        child.stdout.on('data',value=>{data+=value.toString();if(data.length>12*1024*1024)child.kill();});
        child.on('error',()=>{clearTimeout(timer);reject(Error('SYNTHETIC_MANAGEMENT_KONG_REQUEST'));});
        child.on('close',status=>{clearTimeout(timer);if(status===0)resolve(data.trim());else reject(Error('SYNTHETIC_MANAGEMENT_KONG_REQUEST'));});
        child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify(input));
      });
      const reply=JSON.parse(raw);
      const bytes=Buffer.from(reply.body,'base64');
      let json;
      try{json=JSON.parse(bytes.toString('utf8'));}catch{}
      checks.push({method,path:new URL(url,'http://synthetic.invalid').pathname,status:reply.status,code:json?.code});
      return {status:reply.status,headers:reply.headers,bytes,json};
    }
    await work(request);
  }finally{
    fs.writeFileSync(path.join(output,'kong-results.json'),JSON.stringify({synthetic:true,image,digest,publishedPorts:0,shippingRoutesUnchanged:true,checks},null,2)+'\n');
    if(container){
      const labels=JSON.parse(docker(['inspect','--format','{{json .Config.Labels}}',container]));
      assert.equal(labels['factuez.gre.management.kong'],run);
      docker(['stop','--time','2',container]);
    }
    for(const socket of sockets)socket.destroy();
    for(const bridge of bridges)await new Promise(resolve=>bridge.close(resolve));
    const file=path.resolve(dir,'kong.yml');
    assert(path.dirname(file)===path.resolve(dir)&&path.dirname(dir)===path.resolve(output));
    if(fs.existsSync(file))fs.unlinkSync(file);
    fs.rmdirSync(dir);
  }
}
module.exports={withManagementKong};
