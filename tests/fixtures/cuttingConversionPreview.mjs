import {readFile} from 'node:fs/promises';
export async function installCuttingConversion(db) {
 await db.exec('alter table products add column if not exists product_type text,add column if not exists sub_unit text,add column if not exists grid_materials jsonb');
 for(const name of ['20261125_production_output_variants','20261126_production_output_unit_scope','20261201_cutting_conversion'])
  await db.exec(await readFile(new URL('../../migrations/'+name+'.sql',import.meta.url),'utf8'));
}
