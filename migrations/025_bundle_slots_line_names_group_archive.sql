-- Bundles: how many slots a new lineup starts with, and the order line name
-- imports match on, kept apart from the name people see. Both stay unique.
ALTER TABLE bundles ADD COLUMN IF NOT EXISTS slot_count integer NOT NULL DEFAULT 1
  CHECK (slot_count BETWEEN 1 AND 5);
ALTER TABLE bundles ADD COLUMN IF NOT EXISTS order_line_name text;
UPDATE bundles SET order_line_name = name WHERE order_line_name IS NULL;
ALTER TABLE bundles ALTER COLUMN order_line_name SET NOT NULL;
-- Existing bundles keep the slot count of their latest lineup, up to 5.
UPDATE bundles b SET slot_count = LEAST(5, GREATEST(1, r.n))
FROM (
  SELECT DISTINCT ON (tenant_id, bundle_id) tenant_id, bundle_id, jsonb_array_length(components) AS n
  FROM bundle_revisions ORDER BY tenant_id, bundle_id, created_at DESC
) r
WHERE r.tenant_id = b.tenant_id AND r.bundle_id = b.id;
CREATE UNIQUE INDEX IF NOT EXISTS bundles_order_line_name ON bundles (tenant_id, lower(btrim(order_line_name)));

-- Archiving a roast group archives its products. This flag marks the ones it
-- archived, so restoring the group brings back just those.
ALTER TABLE products ADD COLUMN IF NOT EXISTS archived_with_group boolean NOT NULL DEFAULT false;
UPDATE products p SET active = false, archived_with_group = true
FROM roast_groups g
WHERE g.id = p.group_id AND g.tenant_id = p.tenant_id AND NOT g.active AND p.active;
