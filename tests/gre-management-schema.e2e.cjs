'use strict';
const assert=require('node:assert/strict');
const {randomUUID,createHash}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const {withCorrectionDatabase}=require('./helpers/correction-reservation-db.cjs');
const {migrations,update}=require('../scripts/update-igv-catalogs-gre.cjs');

assert.deepEqual(process.argv.slice(2),['--isolated-synthetic-only']);
const root=path.resolve(__dirname,'..');
const output=path.join(root,'output/gre-management-v1-20261128');
const target=path.join(output,'synthetic-baseline-'+randomUUID());
const migrationId='20261128_gre_management_v1';
const service='billing-service';
const selected=migrations(root,service).find(m=>m.id===migrationId);
assert(selected);
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');

async function run() {
  const exported=spawnSync(process.execPath,[path.join(root,'scripts/export-production-schemas.cjs'),target],
    {cwd:root,encoding:'utf8',timeout:60000,windowsHide:true});
  assert.equal(exported.status,0,exported.stderr);
  const manifest=JSON.parse(fs.readFileSync(path.join(target,'manifest.json'),'utf8'));
  assert.equal(manifest.files.length,5);
  for(const entry of manifest.files) {
    const bytes=fs.readFileSync(path.join(target,entry.name));
    assert.equal(digest(bytes),entry.sha256);
    assert.equal(bytes.length,entry.bytes);
  }
  const billed=fs.readFileSync(path.join(target,service+'.sql'),'utf8');
  const receiptLine='INSERT INTO "FactuezSchemaUpdate" ("id","sha256") VALUES (\''+migrationId+'\',\''+digest(selected.sql)+'\');';
  assert(billed.includes(selected.sql)&&billed.includes(receiptLine));
  const earlier=billed.replace(selected.sql,'').replace(receiptLine,'');
  const report={checks:['offline-five-owner-baseline-with-content-hashes'],files:manifest.files.map(({service,bytes,sha256})=>({service,bytes,sha256}))};
  await withCorrectionDatabase(async({pool,local})=>{
    const {Pool}=local('pg');
    async function database(name,sql,verify) {
      assert.match(name,/^synthetic_management_[a-z0-9_]+$/);
      await pool.query('CREATE DATABASE '+name);
      const owner=new Pool({...pool.options,database:name,max:4});
      owner.on('error',()=>{});
      try {
        const connection=await owner.connect();
        try {
          await connection.query('SELECT set_config(\'factuez.schema_target\',$1,false)',[name]);
          await connection.query(sql);
        } finally {connection.release();}
        await verify(owner);
      } finally {await owner.end();}
    }
    const tableCount=async owner=>Number((await owner.query('SELECT count(*) AS n FROM pg_tables WHERE schemaname=\'public\' AND tablename=ANY($1::text[])',[selected.tables])).rows[0].n);
    await database('synthetic_management_before',earlier,async owner=>{
      assert.equal(await tableCount(owner),0);
      assert.deepEqual((await update(owner,{root,service})).pending,[migrationId]);
      const tx=await owner.connect();
      try {
        await tx.query('BEGIN');
        await tx.query(selected.sql);
        await tx.query(receiptLine);
        await assert.rejects(tx.query('SELECT 1/0'));
        await tx.query('ROLLBACK');
      } finally {tx.release();}
      assert.equal(await tableCount(owner),0);
      assert.deepEqual((await update(owner,{root,service})).pending,[migrationId]);
      await update(owner,{root,service,apply:true});
      assert.equal(await tableCount(owner),9);
      assert.deepEqual((await update(owner,{root,service,apply:true})).pending,[]);
      assert.deepEqual((await update(owner,{root,service})).pending,[]);
      report.checks.push('previous-baseline-upgrade-real-PG-atomic-rollback-and-idempotent-checksum');
    });
    await database('synthetic_management_fresh',billed,async owner=>{
      assert.equal(await tableCount(owner),9);
      assert.deepEqual((await update(owner,{root,service})).pending,[]);
      await owner.query('DELETE FROM "FactuezSchemaUpdate" WHERE id=$1',[migrationId]);
      await update(owner,{root,service,apply:true});
      assert.equal((await owner.query('SELECT sha256 FROM "FactuezSchemaUpdate" WHERE id=$1',[migrationId])).rows[0].sha256,digest(selected.sql));
      await owner.query('UPDATE "FactuezSchemaUpdate" SET sha256=$2 WHERE id=$1',[migrationId,'0'.repeat(64)]);
      await assert.rejects(update(owner,{root,service,apply:true}),/APPLIED_MIGRATION_CHECKSUM_CHANGED/);
      report.checks.push('fresh-baseline-shape-adoption-and-ledger-tamper-rejected-real-PG');
    });
  });
  fs.writeFileSync(path.join(output,'schema-checkpoint.json'),JSON.stringify({...report,failures:[]},null,2)+'\n');
  console.log(JSON.stringify(report.checks));
}
run().catch(error=>{console.error(error.message);process.exitCode=1;});
