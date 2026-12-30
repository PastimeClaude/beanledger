import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { withTransaction } from '$lib/db';
import { learnGrind, GrindConfigError } from '$lib/csv/grind';
import { handle, readBody, requireId, requireString, optionalString, ValidationError } from '$lib/server/validate';
import type { CsvFormat } from '$lib/types';

/**
 * Save one answer from the import preview to a format's grind words:
 * { formatId, spelling, grind } files the spelling under that grind (new or existing),
 * { formatId, spelling, notGrind: true } stops asking about it.
 */
export const POST: RequestHandler = async ({ request, locals }) => {
  if (!locals.tenant) return json({ error: 'Unauthorized' }, { status: 401 });
  const tenantId = locals.tenant.id;
  return handle('Save grind word', async () => {
    const body = await readBody(request);
    const formatId = requireId(body, 'formatId');
    const spelling = requireString(body, 'spelling', 80);
    const grind = optionalString(body, 'grind', 40);
    const notGrind = body.notGrind === true;
    if (!grind === !notGrind) throw new ValidationError('Send either a grind or notGrind: true.');
    return withTransaction(async client => {
      const found = await client.query<CsvFormat>('SELECT id, name, description, config, active, created_at FROM csv_formats WHERE id=$1 AND tenant_id=$2 FOR UPDATE', [formatId, tenantId]);
      const format = found.rows[0];
      if (!format) return json({ error: 'Format not found' }, { status: 404 });
      if (!format.config.grind) return json({ error: 'This format has grind detection switched off.' }, { status: 409 });
      let next;
      try { next = learnGrind(format.config.grind, spelling, notGrind ? { notGrind: true } : { grind: grind! }); }
      catch (err) {
        if (err instanceof GrindConfigError) throw new ValidationError(err.message);
        throw err;
      }
      const config = { ...format.config, grind: next };
      await client.query('UPDATE csv_formats SET config=$1, updated_at=CURRENT_TIMESTAMP WHERE id=$2 AND tenant_id=$3', [JSON.stringify(config), formatId, tenantId]);
      return json({ ...format, config });
    });
  });
};
