import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { withTransaction } from '$lib/db';
import { handle, paramId } from '$lib/server/validate';
import { blockedReason, deleteImpact, type DeleteTarget } from '$lib/server/catalog-delete';

/** GET /api/catalog/delete-impact?product=ID or ?group=ID  what a permanent delete would remove */
export const GET: RequestHandler = async ({ url, locals }) => {
  if (!locals.tenant) return json({ error: 'Unauthorized' }, { status: 401 });
  const tenantId = locals.tenant.id;
  return handle('Check delete impact', async () => {
    const product = url.searchParams.get('product');
    const group = url.searchParams.get('group');
    if (!!product === !!group) return json({ error: 'Pass a product or a group.' }, { status: 400 });
    const target: DeleteTarget = product ? { product: paramId(product, 'product') } : { group: paramId(group, 'group') };
    return withTransaction(async (client) => {
      const table = 'product' in target ? 'products' : 'roast_groups';
      const found = await client.query(`SELECT 1 FROM ${table} WHERE id = $1 AND tenant_id = $2`, ['product' in target ? target.product : target.group, tenantId]);
      if (!found.rows.length) return json({ error: 'Not found' }, { status: 404 });
      const impact = await deleteImpact(client, tenantId, target);
      return json({ ...impact, blocked: blockedReason(impact) });
    });
  });
};
