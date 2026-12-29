-- The grind of a ground bag. NULL means Whole Bean. A ground bag is the same
-- product as its whole bean bag, so roasting is unchanged; the pick list
-- shows each grind on its own line.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS grind TEXT CHECK (grind IS NULL OR length(grind) BETWEEN 1 AND 40);
