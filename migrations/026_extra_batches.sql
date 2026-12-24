-- Extra batches roasted ahead on a roast day, on top of what its orders need.
-- One row per coffee (and post-roast component) per day. Their roasted
-- weight adds to that day's predicted leftover.
CREATE TABLE IF NOT EXISTS extra_batches (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  production_date DATE NOT NULL,
  group_id TEXT NOT NULL,
  component_id TEXT NOT NULL DEFAULT '',
  extra INTEGER NOT NULL CHECK (extra BETWEEN 1 AND 50),
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (tenant_id, production_date, group_id, component_id),
  FOREIGN KEY (group_id, tenant_id) REFERENCES roast_groups(id, tenant_id) ON DELETE CASCADE
);
