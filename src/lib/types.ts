export type BatchType = string;
export type GroupType = 'blend' | 'single_origin';

/** How a blend is built. Pre-roast: green coffees are scooped together and
 *  roasted as one. Post-roast: each component roasts on its own and the
 *  roasted coffee is blended afterwards. */
export type BlendMethod = 'pre' | 'post';

export const MAX_BLEND_COMPONENTS = 5;

/** One coffee in a blend. For pre-roast blends `pct` is a share of the green
 *  batch; for post-roast blends it is a share of the finished roasted blend.
 *  `loss_pct` only applies to post-roast components; null falls back to the
 *  group's roast loss. */
export interface Component {
  id: string;
  name: string;
  pct: number;
  loss_pct?: number | null;
}

export interface RoastGroup {
  id: string;
  label: string;
  batch_type: BatchType;
  roast_loss_pct: number;
  type: GroupType;
  blend_method?: BlendMethod;
  components: Component[];
  active: boolean;
  created_at: string;
}

export interface Product {
  include_in_pick_list?: boolean;
  packaging_mode?: 'legacy' | 'tracked' | 'untracked';
  packaging_type_id?: string | null;
  packaging_label?: string | null;
  packaging_active?: boolean | null;
  id: string;
  name: string;
  lbs: number;
  group_id: string;
  active: boolean;
  created_at: string;
}

export interface Order {
  import_filename?: string | null;
  bundle_line_id?: string | null;
  bundle_snapshot?: import('./bundles').BundleSnapshot | null;
  /** True when the order came through a bundle that has since been archived. */
  bundle_archived?: boolean | null;
  id: string;
  product_id: string;
  qty: number;
  production_date: string;
  import_batch_id?: string | null; // NULL = manual, non-NULL = CSV import
  /** NULL = Whole Bean */
  grind?: string | null;
  /** production_date as YYYY-MM-DD, whatever the server's time zone */
  production_day?: string;
}

export interface Leftover {
  group_id: string;
  /** '' for the group itself; a component id for a post-roast component. */
  component_id?: string;
  lbs: number;
  tenant_id: string;
}

export type BatchSizing = 'fixed' | 'dynamic';

export interface BatchOverride {
  batch_type: BatchType;
  /** Fixed batches roast at this weight. For dynamic sizes it mirrors max_lbs. */
  weight_lbs: number;
  sizing?: BatchSizing;
  /** Dynamic sizes only: smallest and largest batch, in green lbs. */
  min_lbs?: number | null;
  max_lbs?: number | null;
  /** The tenant's rounding step for dynamic batches, joined onto each row. */
  round_lbs?: number | null;
}

export interface ProductionSummary {
  id: string;
  production_date: string;
  summary: any;
  saved_at: string;
}

export interface PackagingType {
  id: string;
  label: string;
  size_grams: number;
  on_hand_count: number;
  active: boolean;
  required_count?: number;
  projected_remaining?: number;
  starting_count?: number | null;
  filled_count?: number;
  ending_count?: number | null;
  /** Runout at the last 4 weeks' pace, from projected stock. */
  weekly_use?: number | null;
  weeks_left?: number | null;
  runout_date?: string | null;
}

export interface UntrackedPackagingRequirement {
  size_grams: number;
  required_count: number;
}

export interface ImportAlias {
  id: string;
  alias_name: string;
  product_id: string;
  active: boolean;
  created_at: string;
}

export interface CsvFormatConfig {
  nameCleanupRules?: string[];
  productNameColumn: string | { template: string };
  quantityColumn: string;
  aggregate?: boolean;
  /** Grind detection. Missing means off. */
  grind?: import('./csv/grind').GrindConfig;
}

export interface CsvFormat {
  id: string;
  name: string;
  description: string | null;
  config: CsvFormatConfig;
  active: boolean;
  created_at: string;
}

// Auth types
export interface Tenant {
  id: string;
  name: string;
  created_at: string;
}

export type Units = 'lbs' | 'kg';

export type Role = 'owner' | 'staff';

export interface User {
  id: string;
  username: string;
  email: string;
  tenant_id: string;
  preferred_units: Units;
  role: Role;
  email_verified_at: string | null;
  created_at: string;
}

export interface Session {
  id: string;
  user_id: string;
  expires_at: string;
  created_at: string;
}
