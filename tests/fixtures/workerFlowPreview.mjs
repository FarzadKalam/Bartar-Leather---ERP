import {randomUUID} from 'node:crypto';
import {stageRoutePreview} from './stageRoutePreview.mjs';
import {installWorkerPortal} from './workerPreview.mjs';
import {readFile} from 'node:fs/promises';

export async function workerFlowPreview(fixture,options={}) {
  const context=await stageRoutePreview(fixture,options);
 const {db,ids}=fixture;
 await installWorkerPortal(db);
 await db.exec(await readFile(new URL('../../migrations/20261201_cutting_conversion.sql',import.meta.url),'utf8'));
 ids.skiver=randomUUID();ids.packer=randomUUID();
 await db.query("insert into profiles(id,full_name,role) values($1,'مسئول لویس','editor'),($2,'مسئول بسته‌بندی','editor')",[ids.skiver,ids.packer]);
 await db.query("update profiles set full_name=case when id=$1 then 'برش‌کار' else 'مسئول لیزر' end where id in ($1,$2)",[ids.sender,ids.receiver]);
 await db.query("update tasks set assignee_id=case when name='لویس' then $1::uuid else $2::uuid end where related_production_order=$3 and name in ('لویس','بسته‌بندی')",[ids.skiver,ids.packer,ids.order]);
 await db.query('update tasks set due_date=now() where related_production_order=$1',[ids.order]);
 return context;
}
