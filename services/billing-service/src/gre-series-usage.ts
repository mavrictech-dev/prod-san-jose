import {ConflictException} from '@nestjs/common';
import type {ProductionGuidesRaw} from './production-guides-owner';
const quote=(v:string)=>'"'+v.replaceAll('"','""')+'"';
export function requireDedicatedGreAdministration(type:string){if(type==='DESPATCH_ADVICE')throw new ConflictException({code:'GRE_SERIES_ADMINISTRATION_REQUIRED',message:'Administre las series GRE desde Series y permisos GRE, con motivo, confirmacion y revision.'});}
type ForeignKey={schema:string;table:string;predicate:string};
async function foreignKeys(db:ProductionGuidesRaw):Promise<ForeignKey[]>{
 const rows=await db.$queryRawUnsafe<any[]>(`SELECT n.nspname AS schema,c.relname AS table,array_agg(a.attname::text ORDER BY u.ordinality) AS local,array_agg(b.attname::text ORDER BY u.ordinality) AS remote
 FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
 CROSS JOIN LATERAL unnest(k.conkey,k.confkey) WITH ORDINALITY u(l,r,ordinality)
 JOIN pg_attribute a ON a.attrelid=k.conrelid AND a.attnum=u.l JOIN pg_attribute b ON b.attrelid=k.confrelid AND b.attnum=u.r
 WHERE k.contype='f' AND k.confrelid='public."SeriesCounter"'::regclass GROUP BY k.oid,n.nspname,c.relname ORDER BY k.oid`);
 return rows.map(r=>({schema:r.schema,table:r.table,predicate:r.local.map((name:string,i:number)=>`r.${quote(name)}=s.${quote(r.remote[i])}`).join(' AND ')}));
}
async function historyTables(db:ProductionGuidesRaw){return db.$queryRawUnsafe<{schema:string;table:string}[]>(`SELECT n.nspname AS schema,c.relname AS table FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='public' AND c.relkind IN ('r','p') AND c.relname NOT IN ('SeriesCounter','GreSeriesAdministrationJournal')
 AND EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped AND (a.atttypid IN ('jsonb'::regtype,'json'::regtype) OR a.attname IN ('seriesCounterId','counterId','entityId','aggregateId'))) ORDER BY c.oid`);}
const historyPredicate=(row:string,counter:string)=>`strpos(lower(${row}::text),${counter}.id::text)>0 OR
 (jsonb_path_exists(${row},'$.**.series ? (@ == $series)',jsonb_build_object('series',${counter}.series)) AND (jsonb_path_exists(${row},'$.**.issuerRuc ? (@ == $ruc)',jsonb_build_object('ruc',${counter}.ruc)) OR jsonb_path_exists(${row},'$.**.companyId ? (@ == $company)',jsonb_build_object('company',${counter}.company))))`;
/** One grouped check per FK for an entire page; never scan JSON history per row. */
export async function greSeriesKnownReferences(db:ProductionGuidesRaw,ids:string[]):Promise<Set<string>>{
 const found=new Set<string>();if(!ids.length)return found;
 for(const fk of await foreignKeys(db))for(const row of await db.$queryRawUnsafe<{id:string}[]>(`SELECT DISTINCT s.id FROM ${quote(fk.schema)}.${quote(fk.table)} r JOIN public."SeriesCounter" s ON ${fk.predicate} WHERE s.id=ANY($1::uuid[])`,ids))found.add(row.id);
 // Materialize each candidate history table once per page, never once per series.
 // No writer locks on reads; these results are explicitly preliminary.
 for(const table of await historyTables(db))for(const row of await db.$queryRawUnsafe<{id:string}[]>(`WITH candidates AS MATERIALIZED (SELECT s.id,s.series,s."companyId" AS company,c.ruc FROM "SeriesCounter" s JOIN "CompanySettings" c ON c.id=s."companyId" WHERE s.id=ANY($1::uuid[])), history AS MATERIALIZED (SELECT to_jsonb(r) AS payload FROM ${quote(table.schema)}.${quote(table.table)} r) SELECT DISTINCT s.id FROM history r JOIN candidates s ON ${historyPredicate('r.payload','s')}`,ids))found.add(row.id);
 return found;
}
/** The counter is already FOR UPDATE. Lock reference writers until mutation/journal commit.
 * Only this module's classified append-only journal is exempt from fiscal usage. */
export async function assertGreSeriesUnused(db:ProductionGuidesRaw,counter:{id:string;companyId:number;issuerRuc:string;series:string;environment:string;nextNumber:unknown}):Promise<void>{
 if(String(counter.nextNumber)!=='1')throw new ConflictException({code:'GRE_SERIES_REGISTERED_USE',message:'La serie tiene numeracion consumida registrada en este sistema; solo consulta.'});
 const keys=await foreignKeys(db);
 const history=await historyTables(db);
 const tables=new Map<string,{schema:string;table:string}>();for(const table of [...keys,...history])tables.set(table.schema+'.'+table.table,table);
 for(const table of [...tables.values()].sort((a,b)=>(a.schema+'.'+a.table).localeCompare(b.schema+'.'+b.table)))await db.$executeRawUnsafe(`LOCK TABLE ${quote(table.schema)}.${quote(table.table)} IN SHARE MODE`);
 for(const fk of keys){const used=(await db.$queryRawUnsafe<{used:boolean}[]>(`SELECT EXISTS(SELECT 1 FROM ${quote(fk.schema)}.${quote(fk.table)} r JOIN public."SeriesCounter" s ON ${fk.predicate} WHERE s.id=$1::uuid) AS used`,counter.id))[0]?.used;if(used)throw new ConflictException({code:'GRE_SERIES_REFERENCED',message:'La serie tiene documentos, concesiones o referencias registradas; solo consulta, incluso si una concesion esta suspendida.'});}
 const vars=JSON.stringify({series:counter.series,company:counter.companyId,ruc:counter.issuerRuc});
 for(const table of history){const predicate=`strpos(lower(to_jsonb(r)::text),$1)>0 OR
 (jsonb_path_exists(to_jsonb(r),'$.**.series ? (@ == $series)',$2::jsonb) AND (jsonb_path_exists(to_jsonb(r),'$.**.issuerRuc ? (@ == $ruc)',$2::jsonb) OR jsonb_path_exists(to_jsonb(r),'$.**.companyId ? (@ == $company)',$2::jsonb)))`;
 const used=(await db.$queryRawUnsafe<{used:boolean}[]>(`SELECT EXISTS(SELECT 1 FROM ${quote(table.schema)}.${quote(table.table)} r WHERE ${predicate}) AS used`,counter.id,vars))[0]?.used;

 if(used)throw new ConflictException({code:'GRE_SERIES_HISTORY_RECORDED',message:'Existe historial o una referencia que requiere revision; no significa por si sola una guia emitida. La evidencia se conserva.'});
 }
}
