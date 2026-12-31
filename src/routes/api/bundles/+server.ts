import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { withTransaction } from '$lib/db';
import { newId } from '$lib/server/ids';
import { loadBundles } from '$lib/server/bundles';
import { cycleStart, nextCycle, cycleLabel, scheduledWindow, type BundleComponent } from '$lib/bundles';
import { handle, readBody, requireString, requireDate, requireId, requireEnum, requireNumber, optionalBoolean, paramDate, paramId, ValidationError } from '$lib/server/validate';

export const GET: RequestHandler = async ({ locals, url }) => {
  if (!locals.tenant) return json({ error: 'Unauthorized' }, { status: 401 });
  return handle('List bundles', async () => {
    const today = paramDate(url.searchParams.get('today') ?? new Date().toISOString().slice(0, 10), 'today');
    return json({ bundles: await loadBundles(locals.tenant!.id), today, current: cycleStart(today), next: nextCycle(today) });
  });
};

export const POST: RequestHandler = async ({ request, locals }) => {
  if (!locals.tenant) return json({ error: 'Unauthorized' }, { status: 401 });
  const tenantId = locals.tenant.id;
  return handle('Create bundle', async () => {
    const body = await readBody(request);
    const contentsMode = requireEnum(body,'contents_mode',['fixed','rotating']);
    const schedule = readSchedule(body, contentsMode);
    try {
      return await withTransaction(async client => {
        const name = requireString(body, 'name');
        // The order line name is what imports match on. Older callers that
        // send only a name keep matching on it.
        const lineName = body.order_line_name === undefined ? name : requireString(body, 'order_line_name');
        const conflict = await nameConflict(client, tenantId, name, lineName, null);
        if (conflict) return json({ error: conflict }, { status: 409 });
        const result = await client.query(`INSERT INTO bundles (id,tenant_id,name,order_line_name,slot_count,contents_mode,quantity_mode,schedule_start,schedule_interval,schedule_unit)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`, [newId('bundle'), tenantId, name, lineName, readSlotCount(body),
          contentsMode, requireEnum(body, 'quantity_mode', ['bags','packs']), ...schedule]);
        return json(result.rows[0], { status: 201 });
      });
    } catch (err) {
      if ((err as {code?:string}).code === '23505') return json({error:'Another bundle already uses that name or order line name.'},{status:409});
      throw err;
    }
  });
};

export const PUT: RequestHandler = async ({ request, locals }) => {
  if (!locals.tenant) return json({ error: 'Unauthorized' }, { status: 401 });
  const tenantId = locals.tenant.id;
  return handle('Update bundle', async () => {
    const body = await readBody(request);
    return withTransaction(async client => {
      const result = await client.query('SELECT *, schedule_start::text FROM bundles WHERE id=$1 AND tenant_id=$2 FOR UPDATE', [requireId(body), tenantId]);
      const bundle = result.rows[0];
      if (!bundle) return json({error:'Bundle not found'}, {status:404});
      const settings = ['name','order_line_name','slot_count','schedule_start'].some(k => body[k] !== undefined);
      if (settings) {
        // A new order line name changes what the bundle matches from now on;
        // lines already imported keep their snapshot.
        const name = body.name === undefined ? bundle.name : requireString(body,'name');
        const lineName = body.order_line_name === undefined ? bundle.order_line_name : requireString(body,'order_line_name');
        const conflict = await nameConflict(client, tenantId, name, lineName, bundle.id);
        if (conflict) return json({error:conflict},{status:409});
        const slots = body.slot_count === undefined ? bundle.slot_count : readSlotCount(body);
        await client.query('UPDATE bundles SET name=$3, order_line_name=$4, slot_count=$5 WHERE id=$1 AND tenant_id=$2', [bundle.id,tenantId,name,lineName,slots]);
        if (body.schedule_start !== undefined) {
          const schedule=readSchedule(body,bundle.contents_mode);
          await client.query('UPDATE bundles SET schedule_start=$3,schedule_interval=$4,schedule_unit=$5 WHERE id=$1 AND tenant_id=$2',[bundle.id,tenantId,...schedule]);
        }
        return json({success:true});
      }
      if (body.active !== undefined) {
        await client.query('UPDATE bundles SET active=$3 WHERE id=$1 AND tenant_id=$2', [bundle.id,tenantId,optionalBoolean(body,'active',true)]);
        return json({success:true});
      }
      let cycle: string | null = null;
      let dateFrom: string | null = null;
      let dateTo: string | null = null;
      if (bundle.contents_mode === 'rotating') {
        cycle = requireDate(body,'cycle_start');
        dateFrom = body.date_from === undefined ? cycle : requireDate(body,'date_from');
        dateTo = body.date_to === undefined ? (bundle.schedule_start ? scheduledWindow(bundle,cycle).to : cycleLabel(cycle).slice(-10)) : requireDate(body,'date_to');
        if (dateFrom > dateTo) throw new ValidationError('The end date must be on or after the start date.');
        const overlap = await client.query(`SELECT 1 FROM (
          SELECT DISTINCT ON (cycle_start) cycle_start,date_from,date_to FROM bundle_revisions
          WHERE bundle_id=$1 AND tenant_id=$2 ORDER BY cycle_start,created_at DESC,id DESC
        ) latest WHERE cycle_start<>$3::date AND date_from<=$5::date AND date_to>=$4::date`,
          [bundle.id,tenantId,cycle,dateFrom,dateTo]);
        if (overlap.rows.length) throw new ValidationError('This date range overlaps another lineup. Edit that lineup or choose non-overlapping dates.');
      }
      const latest = await client.query(`SELECT id FROM bundle_revisions WHERE bundle_id=$1 AND tenant_id=$2
        AND cycle_start IS NOT DISTINCT FROM $3::date ORDER BY created_at DESC,id DESC LIMIT 1`, [bundle.id,tenantId,cycle]);
      if ((body.base_revision_id ?? null) !== (latest.rows[0]?.id ?? null)) return json({error:'This lineup changed. Reload it before saving.'},{status:409});
      const maxSlots = bundle.quantity_mode === 'bags' ? MAX_BAG_SLOTS : 20;
      if (!Array.isArray(body.components) || body.components.length < 1 || body.components.length > maxSlots) throw new ValidationError(`Choose between 1 and ${maxSlots} components.`);
      const components: BundleComponent[] = [];
      for (const item of body.components) {
        if (!item || typeof item !== 'object') throw new ValidationError('Invalid component.');
        const id = requireId(item,'product_id');
        if (components.some(c=>c.product_id===id)) throw new ValidationError('Choose a different product for each slot.');
        const qty = requireNumber(item,'quantity',{integer:true,min:1,max:1000});
        if (bundle.quantity_mode === 'bags' && qty !== 1) throw new ValidationError('Bag-count subscriptions use one bag per slot.');
        const products = await client.query(`SELECT p.*, g.type AS group_type FROM products p JOIN roast_groups g ON g.id=p.group_id AND g.tenant_id=p.tenant_id
          WHERE p.id=$1 AND p.tenant_id=$2 AND p.active AND g.active FOR SHARE OF p,g`, [id,tenantId]);
        const p = products.rows[0];
        if (!p) throw new ValidationError('Each component must be one of your active products in an active roast group.');
        if (bundle.contents_mode === 'rotating' && (p.group_type !== 'single_origin' || components.some(c=>c.group_id===p.group_id))) throw new ValidationError('Rotating lineups need a different single-origin roast group in each slot.');
        components.push({product_id:p.id,quantity:qty,name:p.name,lbs:p.lbs,group_id:p.group_id});
      }
      const id = newId('brev');
      await client.query('INSERT INTO bundle_revisions (id,tenant_id,bundle_id,cycle_start,components,date_from,date_to) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [id,tenantId,bundle.id,cycle,JSON.stringify(components),dateFrom,dateTo]);
      return json({id});
    });
  });
};

/** A bags bundle holds at most this many slots. */
const MAX_BAG_SLOTS = 5;

function readSlotCount(body: Record<string, unknown>): number {
  return body.slot_count === undefined ? 1 : requireNumber(body, 'slot_count', { integer: true, min: 1, max: MAX_BAG_SLOTS });
}

/** Bundle names and order line names are each unique, ignoring case and outer spaces. */
async function nameConflict(client: { query: (sql: string, params: unknown[]) => Promise<{ rows: unknown[] }> }, tenantId: string, name: string, lineName: string, id: string | null): Promise<string | null> {
  const nameTaken = await client.query('SELECT 1 FROM bundles WHERE tenant_id=$1 AND lower(btrim(name))=lower(btrim($2)) AND id IS DISTINCT FROM $3', [tenantId, name, id]);
  if (nameTaken.rows.length) return 'Another bundle already has that name.';
  const lineTaken = await client.query('SELECT 1 FROM bundles WHERE tenant_id=$1 AND lower(btrim(order_line_name))=lower(btrim($2)) AND id IS DISTINCT FROM $3', [tenantId, lineName, id]);
  if (lineTaken.rows.length) return 'Another bundle already matches that order line name.';
  return null;
}

function readSchedule(body:Record<string,unknown>, mode:string): [string|null,number|null,string|null] {
  if(body.schedule_start===undefined && body.schedule_interval===undefined && body.schedule_unit===undefined) return [null,null,null];
  if(mode!=='rotating') throw new ValidationError('Only rotating bundles have a schedule.');
  return [requireDate(body,'schedule_start'),requireNumber(body,'schedule_interval',{integer:true,min:1,max:365}),requireEnum(body,'schedule_unit',['days','weeks','months'])];
}

/**
 * Delete a bundle and its saved lineups. Only allowed while no order line has
 * ever been imported through it: those lines carry roast history, so a bundle
 * that has been used is archived instead.
 */
export const DELETE: RequestHandler = async ({ url, locals }) => {
  if (!locals.tenant) return json({ error: 'Unauthorized' }, { status: 401 });
  const tenantId = locals.tenant.id;
  return handle('Delete bundle', async () => {
    const id = paramId(url.searchParams.get('id'), 'id');
    return withTransaction(async client => {
      const found = await client.query('SELECT id FROM bundles WHERE id=$1 AND tenant_id=$2 FOR UPDATE', [id, tenantId]);
      if (!found.rows.length) return json({ error: 'Bundle not found' }, { status: 404 });
      const used = await client.query<{ n: number }>('SELECT count(*)::int AS n FROM bundle_import_lines WHERE bundle_id=$1 AND tenant_id=$2', [id, tenantId]);
      if (used.rows[0].n > 0) {
        return json({ error: "This bundle is on past roast days, so it can't be deleted. Archive it instead.", imported_lines: used.rows[0].n }, { status: 409 });
      }
      await client.query('DELETE FROM bundles WHERE id=$1 AND tenant_id=$2', [id, tenantId]);
      return json({ success: true });
    });
  });
};
