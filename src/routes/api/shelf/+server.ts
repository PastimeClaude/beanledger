import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/db';
import { effectiveShelf } from '$lib/server/shelf';
import { handle, paramDate } from '$lib/server/validate';

/** GET /api/shelf?date= bags on the shelf for that roast day: [{ product_id, grind, qty }] */
export const GET: RequestHandler = async ({ locals, url }) => {
  if (!locals.tenant) return json({ error: 'Unauthorized' }, { status: 401 });
  const tenantId = locals.tenant.id;
  return handle('List shelf bags', async () => {
    const date = paramDate(url.searchParams.get('date') ?? '', 'date');
    return json(await effectiveShelf(getDb(), tenantId, date));
  });
};
