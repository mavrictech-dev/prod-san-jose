'use strict';
// Read-only test source isolation: registration28 must inspect published SQL,
// never the separately frozen, uncommitted Diagnostico4 in this shared worktree.
// No guard, authority, HTTP, DB or runtime provider is replaced.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{spawnSync}=require('node:child_process'),{createHash}=require('node:crypto');
const root=path.resolve(__dirname,'../..'),base='573a0b03bbb9afece470978993c578d9a17ae6f4',target=path.join(root,'scripts/diagnose-gre-series.ps1'),read=fs.readFileSync;
const result=spawnSync('git',['show',base+':scripts/diagnose-gre-series.ps1'],{cwd:root,windowsHide:true,maxBuffer:2*1024*1024});assert.equal(result.status,0,'PUBLISHED_DIAGNOSTIC_SOURCE_REQUIRED');const source=result.stdout;
let used=false;fs.readFileSync=function(file,options){if(typeof file==='string'&&path.resolve(file)===target){used=true;const encoding=typeof options==='string'?options:options?.encoding;return encoding?source.toString(encoding):Buffer.from(source);}return read.apply(this,arguments);};
process.on('exit',()=>{const sql=source.toString('utf8').match(/\$sql = @'\r?\n([\s\S]*?)\r?\n'@/)[1].replaceAll('\r\n','\n');const output=path.join(root,'output/gre-fuel-attestation-hotfix-20261128');fs.mkdirSync(output,{recursive:true});fs.writeFileSync(path.join(output,'registration28-published-source.json'),JSON.stringify({base,publishedReadOnlySourceUsed:used,sourceSha256:createHash('sha256').update(source).digest('hex'),embeddedSqlSha256:createHash('sha256').update(sql).digest('hex'),scope:'only published diagnostic source bytes; actual API, Identity, mTLS, Kong, PostgreSQL and Chrome unchanged'},null,2)+'\n');});
