'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{main}=require('./native-gre-bootstrap.e2e.cjs');
assert.deepEqual(process.argv.slice(2),['--isolated-synthetic-only']);
const root=path.resolve(__dirname,'..'),output=path.join(root,'output/gre-series-administration-lifecycle-20261127/module/environment');
main({enabled:false,output,work:async args=>{const check=(ok,name)=>{assert(ok,name);args.result.checks.push(name);};await require('./helpers/gre-series-environment-scenarios.cjs').environmentScenarios({...args,root,check});}}).then(()=>{assert.deepEqual(JSON.parse(fs.readFileSync(path.join(output,'bootstrap-results.json'))).failures,[]);}).catch(()=>{console.error('GRE_SALES_ENVIRONMENT_SCENARIO_FAILED');process.exitCode=1;});
