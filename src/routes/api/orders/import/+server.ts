import { combinedQuantity, EmptyQuantityError } from '$lib/csv/quantity';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { createHash } from 'node:crypto';
import { withTransaction } from '$lib/db';
import { assertDayOpen } from '$lib/server/day-lock';
import { parseOrderCsv, matchProducts, type CsvRow, type MatchResult } from '$lib/csv';
import { parseWithConfigDetails, type NameChange } from '$lib/csv/formats/generic';
import { detectGrind, questionKey, type GrindConfig, type GrindQuestion } from '$lib/csv/grind';
import { newId } from '$lib/server/ids';
import { loadBundles } from '$lib/server/bundles';
import { bundleNameKey, bundleLineName, revisionFor, expandBundle, type BundleSnapshot } from '$lib/bundles';
import { handle, readBody, requireString, requireDate, optionalId, optionalString, ValidationError } from '$lib/server/validate';
import type { Product, ImportAlias, CsvFormat } from '$lib/types';

import { MAX_CSV_BYTES, MAX_IMPORT_BYTES, SIZE_ERROR, byteLength } from '$lib/csv/limits';

export const POST: RequestHandler = async ({ request, locals }) => {
  if (!locals.tenant) return json({ error: 'Unauthorized' }, { status: 401 });
  const tenantId = locals.tenant.id;
  return handle('Import orders', async () => {
    const body = await readBody(request, MAX_IMPORT_BYTES);
    if (typeof body.csvText === 'string' && byteLength(body.csvText) > MAX_CSV_BYTES) {
      return json({ error: SIZE_ERROR }, { status: 413 });
    }
    const csvText = requireString(body, 'csvText', MAX_CSV_BYTES);
    const productionDate = requireDate(body, 'productionDate');
    const bundleHandling = body.bundleHandling === 'components' ? 'components' : 'expand';
    const filename = optionalString(body, 'filename', 255) ?? 'unknown.csv';
    const formatId = optionalId(body, 'formatId');
    const manualMatches = body.manualMatches && typeof body.manualMatches === 'object' && !Array.isArray(body.manualMatches)
      ? body.manualMatches as Record<string, unknown> : {};
    // Rows with a blank or 0 quantity block the import unless the operator
    // approved skipping those exact records. The client sends the same
    // records on confirmation. Any other empty row still blocks.
    const skippedEmpty: number[] = [];
    const skipRecords = Array.isArray(body.skipEmptyRecords)
      ? body.skipEmptyRecords.filter((n: unknown): n is number => Number.isInteger(n))
      : [];
    const quantityOptions = { skipRecords, skipped: skippedEmpty };
    const emptyError = (err: EmptyQuantityError) =>
      new ValidationError(err.message, { code: 'empty_quantities', records: err.records });

    return withTransaction(async client => {
      // Saves lock the parent bundle; hold a shared lock through expansion and insertion.
      await client.query('SELECT id FROM bundles WHERE tenant_id=$1 ORDER BY id FOR SHARE', [tenantId]);
      const bundles = await loadBundles(tenantId, client);
      const bundleNames = new Set(bundles.map(b=>bundleNameKey(bundleLineName(b))));
      let csvRows: CsvRow[];
      let sourceRecords: NameChange[];
      let nameChanges: NameChange[] = [];
      let aggregate = false;
      let grindConfig: GrindConfig | undefined;
      if (formatId) {
        const formats = await client.query<CsvFormat>('SELECT config FROM csv_formats WHERE id=$1 AND tenant_id=$2 AND active=true FOR SHARE', [formatId,tenantId]);
        if (!formats.rows.length) throw new ValidationError('CSV format not found');
        const config = formats.rows[0].config;
        aggregate = config.aggregate === true;
        grindConfig = config.grind && (config.grind.fromName || config.grind.column) ? config.grind : undefined;
        try {
          const parsed = parseWithConfigDetails(csvText, {...config, aggregate:false}, true, name => bundleNames.has(bundleNameKey(name)), quantityOptions);
          csvRows = parsed.rows;
          sourceRecords = parsed.names;
          nameChanges = parsed.names.filter(r => r.original !== r.cleaned);
        } catch (err) {
          if (err instanceof EmptyQuantityError) throw emptyError(err);
          if (err instanceof Error) throw new ValidationError(err.message);
          throw err;
        }
      } else {
        try { csvRows = parseOrderCsv(csvText, undefined, quantityOptions); }
        catch (err) {
          if (err instanceof EmptyQuantityError) throw emptyError(err);
          throw new ValidationError(err instanceof Error ? err.message : 'Invalid CSV');
        }
        sourceRecords = csvRows.map((r,i)=>({record:i+2,original:r.productName,cleaned:r.productName,quantity:r.quantity}));
      }
      const products = (await client.query<Product>(`SELECT p.* FROM products p JOIN roast_groups g ON g.id=p.group_id AND g.tenant_id=p.tenant_id
        WHERE p.tenant_id=$1 AND p.active AND g.active FOR SHARE OF p,g`, [tenantId])).rows;
      const aliases = (await client.query<ImportAlias>('SELECT * FROM import_aliases WHERE tenant_id=$1 AND active=true FOR SHARE', [tenantId])).rows;
      const bundleLines: BundleSnapshot[] = [];
      const skippedBundles: {record:number;name:string}[] = [];
      const bundleErrors: {record:number; name:string; error:string}[] = [];
      for (const row of sourceRecords) {
        const bundle = bundles.find(b=>bundleNameKey(bundleLineName(b))===bundleNameKey(row.cleaned));
        if (!bundle) continue;
        if (bundleHandling === 'components') { skippedBundles.push({record:row.record,name:row.cleaned}); continue; }
        try {
          if (!bundle.active) throw new Error('This bundle is archived. Restore it in Catalog → Bundles.');
          if (!formatId) throw new Error('Choose a saved CSV format for bundle imports so original records are preserved.');
          if (products.some(p=>bundleNameKey(p.name)===bundleNameKey(row.cleaned)) || aliases.some(a=>bundleNameKey(a.alias_name)===bundleNameKey(row.cleaned))) {
            throw new Error('This name also matches a product or alias. Remove the conflicting mapping before importing.');
          }
          const revision = revisionFor(bundle, productionDate);
          if (!revision) throw new Error('No contents are configured for this production date. Set the lineup in Catalog → Bundles.');
          const components = expandBundle(bundle, revision, row.quantity, products);
          bundleLines.push({bundle_id:bundle.id,name:bundle.name,revision_id:revision.id,cycle_start:revision.cycle_start,
            quantity_mode:bundle.quantity_mode,source_name:row.original,source_record:row.record,source_quantity:row.quantity,components});
        } catch (err) {
          bundleErrors.push({record:row.record,name:row.cleaned,error:err instanceof Error ? err.message : 'Invalid bundle'});
        }
      }
      const lower = (n:string) => n.toLowerCase();
      const knownName = (n:string) => typeof manualMatches[n] === 'string'
        || products.some(p=>lower(p.name)===lower(n)) || aliases.some(a=>lower(a.alias_name)===lower(n));
      type GrindRow = CsvRow & { grind:string|null; grindSource:'name'|'column'|null; grindConflict:{name:string;column:string}|null; grindQuestion:string|null; grindNamePending:boolean; sourceName:string };
      const grindQuestions = new Map<string, GrindQuestion & { key:string; records:number[]; names:string[] }>();
      let plainRows: GrindRow[] = csvRows.filter(r=>!bundleNames.has(bundleNameKey(r.productName))).map(row => {
        const plain = { ...row, grind:null, grindSource:null, grindConflict:null, grindQuestion:null, grindNamePending:false, sourceName:row.productName };
        if (!grindConfig) return plain;
        const found = detectGrind(grindConfig, row.productName, row.grindText ?? '', knownName);
        let key: string | null = null;
        for (const question of found.questions) {
          const k = questionKey(question);
          // Name resolution precedes mapping, even when a column also needs an answer.
          if (!key || question.source === 'name') key = k;
          const q = grindQuestions.get(k) ?? { ...question, key:k, records:[], names:[] };
          if (row.record) q.records.push(row.record);
          if (!q.names.includes(row.productName)) q.names.push(row.productName);
          grindQuestions.set(k, q);
        }
        return { ...plain, productName:found.productName, grind:found.grind, grindSource:found.source, grindConflict:found.conflict, grindQuestion:key,
          grindNamePending:found.questions.some(q=>q.source==='name') };
      });
      if (aggregate) {
        // Same product and same grind combine. Different grinds stay apart for the pick list.
        const tally = new Map<string,GrindRow>();
        for (const row of plainRows) {
          const k = `${row.productName}\u0000${row.grind ?? ''}`;
          const seen = tally.get(k);
          if (!seen) { tally.set(k, { ...row }); continue; }
          try { seen.quantity = combinedQuantity(seen.quantity, row.quantity, row.record!); }
          catch (err) { throw new ValidationError((err as Error).message); }
          seen.grindConflict ??= row.grindConflict;
          if (!seen.grindQuestion || row.grindNamePending) seen.grindQuestion = row.grindQuestion;
          seen.grindNamePending ||= row.grindNamePending;
        }
        plainRows = [...tally.values()];
      }
      const plainMatches = matchProducts(plainRows,products,aliases).map((match,i)=>{
        const { grind, grindSource, grindConflict, grindQuestion, grindNamePending, sourceName } = plainRows[i];
        const withGrind = { ...match, grind, grindSource, grindConflict, grindQuestion, grindNamePending, sourceName };
        const id = manualMatches[match.productName];
        const product = typeof id === 'string' ? products.find(p=>p.id===id) : undefined;
        return product ? {...withGrind,matchedProduct:product,confidence:'exact' as const} : withGrind;
      });
      const expandedMatches: MatchResult[] = bundleLines.flatMap(line=>line.components.map(c=>({
        productName:`${line.name} · record ${line.source_record} → ${c.name}`, quantity:c.quantity,
        matchedProduct:products.find(p=>p.id===c.product_id)!,confidence:'exact'
      })));
      const matches = [...plainMatches,...expandedMatches];
      const unmatched = plainMatches.filter(m=>!m.matchedProduct).length;
      // Include unmatched rows too. A catalog change can add, remove or redirect a match.
      const productLines = plainMatches.map(({ productName, quantity, matchedProduct: product, grind }) => ({
        productName, quantity, grind,
        product: product && { id: product.id, name: product.name, lbs: product.lbs, group_id: product.group_id }
      }));
      const bundlePreviewToken = createHash('sha256').update(JSON.stringify({
        tenantId, csvText, productionDate, formatId, bundleHandling, bundleLines, skippedBundles, productLines
      })).digest('hex');
      const response = {matches,unmatched,total:matches.length,nameChanges,bundleLines,bundleErrors,bundlePreviewToken,skippedBundles,skippedEmpty,
        grindQuestions:[...grindQuestions.values()]};
      if (body.confirm !== true) return json(response);
      await assertDayOpen(client, tenantId, productionDate);
      if (bundleErrors.length) throw new ValidationError('Resolve every bundle issue and preview again before importing.');
      if (grindQuestions.size) throw new ValidationError('Answer the grind questions on the preview before importing.');
      // A rename can remove the last bundle match between preview and confirmation.
      const checkPreview = body.bundlePreviewToken !== undefined || bundleLines.length > 0 || skippedBundles.length > 0;
      if (checkPreview && body.bundlePreviewToken !== bundlePreviewToken) {
        return json({ error: 'Product matches, bundle contents or import input changed. Preview again before importing.' }, { status: 409 });
      }
      const importId = newId('import');
      const matched = plainMatches.filter(m=>m.matchedProduct);
      const created = matched.length + expandedMatches.length;
      await client.query('INSERT INTO imports (id,filename,production_date,tenant_id,order_count) VALUES ($1,$2,$3,$4,$5)',
        [importId,filename,productionDate,tenantId,created]);
      for (const match of matched) {
        await client.query('INSERT INTO orders (id,product_id,qty,production_date,tenant_id,import_batch_id,grind) VALUES ($1,$2,$3,$4,$5,$6,$7)',
          [newId('ord'),match.matchedProduct!.id,match.quantity,productionDate,tenantId,importId,match.grind ?? null]);
      }
      for (const line of bundleLines) {
        const id = newId('bline');
        await client.query(`INSERT INTO bundle_import_lines (id,tenant_id,import_id,bundle_id,revision_id,source_record,source_name,source_quantity,snapshot)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [id,tenantId,importId,line.bundle_id,line.revision_id,line.source_record,line.source_name,line.source_quantity,JSON.stringify(line)]);
        for (const c of line.components) {
          await client.query('INSERT INTO orders (id,product_id,qty,production_date,tenant_id,import_batch_id,bundle_line_id) VALUES ($1,$2,$3,$4,$5,$6,$7)',
            [newId('ord'),c.product_id,c.quantity,productionDate,tenantId,importId,id]);
        }
      }
      return json({...response,created,importId});
    });
  });
};
