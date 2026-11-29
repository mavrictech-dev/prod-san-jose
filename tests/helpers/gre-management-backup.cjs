'use strict';
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {createHash}=require('node:crypto');

function restoreManagementBackup(fixture,{id,sha256,size}) {
  assert.match(fixture.container,/^[a-f0-9]{64}$/);
  assert.match(fixture.run,/^[a-f0-9-]{36}$/);
  assert.match(id,/^[a-f0-9-]{36}$/);
  const source='gre_bootstrap_billing',target='gre_management_restore_fixture';
  function docker(args,options={}) {
    const p=spawnSync('docker',['--context','desktop-linux',...args],{
      input:options.input,encoding:options.binary?null:'utf8',windowsHide:true,timeout:60000,maxBuffer:32*1024*1024,
    });
    assert.equal(p.status,options.status??0,'ISOLATED_GRE_BACKUP_'+args[0]);
    return p.stdout;
  }
  const label=docker(['inspect','--format','{{index .Config.Labels "factuez.correction.holds.test"}}',fixture.container]).trim();
  assert.equal(label,fixture.run);
  const context=JSON.parse(docker(['inspect','--format','{{json .HostConfig}}',fixture.container]));
  assert.equal(context.NetworkMode,'none');
  assert.equal(Object.keys(context.PortBindings??{}).length,0);
  const dump=docker(['exec',fixture.container,'pg_dump','-Fc','-U','postgres',source],{binary:true});
  try {
    assert(Buffer.isBuffer(dump)&&dump.subarray(0,5).toString()==='PGDMP');
    docker(['exec',fixture.container,'createdb','-U','postgres',target]);
    docker(['exec','-i',fixture.container,'pg_restore','--exit-on-error','--no-owner','-U','postgres','-d',target],{input:dump});
    const query=sql=>['exec',fixture.container,'psql','-X','-A','-t','-U','postgres','-d',target,'-v','ON_ERROR_STOP=1','-c',sql];
    const line=docker(query('SELECT encode(e.bytes,\'hex\'),e.sha256,octet_length(e.bytes),(SELECT count(*) FROM "ProductionGuidesManagementEvidenceLink" WHERE "evidenceId"=e.id) FROM "ProductionGuidesManagementEvidence" e WHERE e.id=\''+id+'\'')).trim();
    const [hex,stored,storedSize,links]=line.split('|'),bytes=Buffer.from(hex,'hex');
    try {
      assert.equal(bytes.length,size);
      assert.equal(Number(storedSize),size);
      assert.equal(Number(links),1);
      assert.equal(stored,sha256);
      assert.equal(createHash('sha256').update(bytes).digest('hex'),sha256);
    } finally {bytes.fill(0);}
    docker(query('UPDATE "ProductionGuidesManagementEvidence" SET sha256=repeat(\'b\',64) WHERE id=\''+id+'\''),{status:1});
    const ledger=docker(query('SELECT count(*) FROM "ProductionGuidesDraftVersion"')).trim();
    assert(Number(ledger)>=1);
    return {format:'pg_dump custom stream',sameBytes:true,linkCount:1,immutableAfterRestore:true,persistentDump:false};
  } finally {dump.fill(0);}
}
module.exports={restoreManagementBackup};
