'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process'),{createHash,randomUUID}=require('node:crypto');
const {withCorrectionDatabase}=require('./helpers/correction-reservation-db.cjs');
assert.deepEqual(process.argv.slice(2),['--isolated-synthetic-only']);
const root=path.resolve(__dirname,'..'),out=path.join(root,'output/gre-series-administration-lifecycle-20261127/module/schema');fs.mkdirSync(out,{recursive:true});
async function main(){
 const target=path.join(out,'baseline-'+randomUUID()),run=spawnSync(process.execPath,[path.join(root,'scripts/export-production-schemas.cjs'),target],{encoding:'utf8',windowsHide:true,timeout:180000,maxBuffer:4*1024*1024});assert.equal(run.status,0,'FIVE_DB_EXPORT_FAILED');
 const manifest=JSON.parse(fs.readFileSync(path.join(target,'manifest.json')));assert.equal(manifest.files.length,5);const checks=[];
 await withCorrectionDatabase(async({pool,local})=>{
  const {Pool}=local('pg'),updater=require('../scripts/update-igv-catalogs-gre.cjs');
  for(const entry of manifest.files){const raw=fs.readFileSync(path.join(target,entry.name));assert.equal(createHash('sha256').update(raw).digest('hex'),entry.sha256);assert.equal(raw.length,entry.bytes);
   const db='gre_schema_'+randomUUID().replaceAll('-','');await pool.query('CREATE DATABASE '+db);const fresh=new Pool({...pool.options,database:db});fresh.on('error',()=>{});
   try{await fresh.query("SELECT set_config('factuez.schema_target',$1,false)",[db]);await fresh.query(raw.toString());checks.push('real-empty-PG-baseline-'+entry.service);
    if(entry.service==='billing-service'){
     assert.equal((await fresh.query(`SELECT count(*)::int n FROM pg_constraint WHERE conrelid='"GreSeriesAdministrationJournal"'::regclass AND contype='f'`)).rows[0].n,0);
     assert.equal((await fresh.query('SELECT count(*)::int n FROM "GreSeriesAdministrationJournal"')).rows[0].n,0);
     const m=updater.migrations(root,'billing-service').find(v=>v.id==='20261127_gre_series_administration_v1'),sha=createHash('sha256').update(m.sql).digest('hex');
     assert.equal((await fresh.query('SELECT sha256 FROM "FactuezSchemaUpdate" WHERE id=$1',[m.id])).rows[0].sha256,sha);assert.deepEqual((await updater.update(fresh,{root,service:'billing-service',apply:true})).pending,[]);
     // Baseline adoption with an absent ledger row must verify the existing DDL.
     await fresh.query('DELETE FROM "FactuezSchemaUpdate" WHERE id=$1',[m.id]);assert((await updater.update(fresh,{root,service:'billing-service',apply:false})).pending.includes(m.id));await updater.update(fresh,{root,service:'billing-service',apply:true});
     assert.equal((await fresh.query('SELECT sha256 FROM "FactuezSchemaUpdate" WHERE id=$1',[m.id])).rows[0].sha256,sha);
     await fresh.query('UPDATE "FactuezSchemaUpdate" SET sha256=$2 WHERE id=$1',[m.id,'f'.repeat(64)]);await assert.rejects(updater.update(fresh,{root,service:'billing-service',apply:true}),/CHECKSUM_CHANGED/);await fresh.query('UPDATE "FactuezSchemaUpdate" SET sha256=$2 WHERE id=$1',[m.id,sha]);checks.push('new-baseline-journal-no-counter-FK-empty-checksum-adoption-and-tamper-rejection');
    }
   }finally{await fresh.end();}
  }
 });
 fs.writeFileSync(path.join(out,'results.json'),JSON.stringify({synthetic:true,checks,failures:[],baselineManifest:manifest},null,2));console.log(JSON.stringify({synthetic:true,checks,failures:[]}));
}
main().catch(e=>{fs.writeFileSync(path.join(out,'failure.json'),JSON.stringify({code:e.code??'SCHEMA_TEST_FAILED',message:e.message}));console.error(e.message);process.exitCode=1;});
