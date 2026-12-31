<script lang="ts">
  import { componentLeftovers } from '$lib/blends';
  import { onMount } from 'svelte';
  import type { Order, PackagingType, Product, RoastGroup, UntrackedPackagingRequirement } from '$lib/types';
  import { formatRunoutDate, isLowStock, localToday } from '$lib/packaging-runout';
  import { type BatchSize, calcGroup, formatPackageSizeGrams, formatWeight } from '$lib/calc';
  import { applyShelfByDay, shelfMap, type ShelfItem } from '$lib/shelf';

  let {
    orders,
    products,
    groups,
    leftovers,
    batchOverrides = {},
    productionDate,
    shelf = {},
    units,
    onClose
  }: {
    orders: Order[];
    products: Product[];
    groups: RoastGroup[];
    leftovers: Record<string, number>;
    /** Batch weights by batch type, same map the planner uses. Without it
     *  every group would be computed at the 20 lb fallback and the report
     *  would disagree with the planner. */
    batchOverrides?: Record<string, BatchSize>;
    productionDate: string;
    /** The planner's shelf for productionDate, by shelfKey */
    shelf?: Record<string, number>;
    units: 'lbs' | 'kg';
    onClose: () => void;
  } = $props();

  let dateFrom = $state('');
  let dateTo = $state('');
  let rangeOrders = $state<Order[]>([]);
  let loading = $state(false);
  let packaging = $state<PackagingType[]>([]);
  let untrackedPackaging = $state<UntrackedPackagingRequirement[]>([]);
  let packagingStatus = $state<string | null>(null);
  let lowStockWeeks = $state(2);
  // Shelf bags per roast day in a date range. Each day uses only its own shelf.
  let rangeShelf = $state<Record<string, Record<string, number>> | null>(null);
  let shelfError = $state('');

  // Reports can open before the planner finishes loading its orders.
  // Keep the default report current without replacing an explicit date range.
  $effect(() => {
    if (!dateFrom && !dateTo) rangeOrders = orders;
  });

  onMount(() => {
    fetchPackagingReport();
  });

  async function fetchPackagingReport() {
    try {
      const params = new URLSearchParams({ today: localToday() });
      if (dateFrom || dateTo) {
        if (dateFrom) params.set('dateFrom', dateFrom);
        if (dateTo) params.set('dateTo', dateTo);
      } else {
        params.set('date', productionDate);
      }
      const response = await fetch(`/api/packaging?${params}`);
      if (!response.ok) return;
      const data = await response.json();
      packaging = data.packaging ?? [];
      untrackedPackaging = data.untracked ?? [];
      packagingStatus = data.day_status ?? null;
      lowStockWeeks = Number(data.low_stock_weeks ?? 2);
    } catch (err) {
      console.error('Failed to fetch packaging report:', err);
    }
  }

  async function fetchRangeOrders() {
    if (!dateFrom && !dateTo) {
      rangeOrders = orders;
      return;
    }

    loading = true;
    try {
      const params = new URLSearchParams();
      if (dateFrom) params.set('dateFrom', dateFrom);
      if (dateTo) params.set('dateTo', dateTo);

      const res = await fetch(`/api/orders?${params}`);
      rangeOrders = await res.json();
      await Promise.all([fetchRangeShelf(), fetchPackagingReport()]);
    } catch (err) {
      console.error('Failed to fetch orders:', err);
      rangeOrders = orders;
    } finally {
      loading = false;
    }
  }

  /** Read the shelf for every day in the range. A failed read is shown, not counted as zero. */
  async function fetchRangeShelf() {
    shelfError = '';
    const days = [...new Set(rangeOrders.map((o) => o.production_day ?? String(o.production_date).slice(0, 10)))];
    try {
      const entries = await Promise.all(days.map(async (day) => {
        const res = await fetch(`/api/shelf?date=${day}`);
        if (!res.ok) throw new Error(day);
        return [day, shelfMap((await res.json()) as ShelfItem[])] as const;
      }));
      rangeShelf = Object.fromEntries(entries);
    } catch {
      rangeShelf = null;
      shelfError = 'Could not read shelf bags for this range, so batches and green coffee may be too high.';
    }
  }

  function clearDateRange() {
    dateFrom = '';
    dateTo = '';
    rangeShelf = null;
    shelfError = '';
    rangeOrders = orders;
    fetchPackagingReport();
  }

  function handleBackdropClick(e: MouseEvent) {
    if (e.target === e.currentTarget) {
      onClose();
    }
  }


  // Group orders by production date
  const ordersByDate = $derived.by(() => {
    const byDate = new Map<string, Order[]>();
    for (const order of rangeOrders) {
      if (!byDate.has(order.production_date)) {
        byDate.set(order.production_date, []);
      }
      byDate.get(order.production_date)!.push(order);
    }
    return byDate;
  });

  const uniqueDates = $derived(
    Array.from(ordersByDate.keys()).sort((a, b) => b.localeCompare(a))
  );

  // Roasting uses orders after shelf bags. Ordered totals stay gross.
  const shelfByDay = $derived(dateFrom || dateTo ? (rangeShelf ?? {}) : { [productionDate]: shelf });
  const roastOrders = $derived(applyShelfByDay(rangeOrders.map((o) => (dateFrom || dateTo) ? o : { ...o, production_day: productionDate }), shelfByDay).orders);
  const lbsOf = (list: Order[], groupId: string) =>
    list.reduce((sum, o) => { const p = products.find((x) => x.id === o.product_id); return p && p.group_id === groupId ? sum + o.qty * Number(p.lbs) : sum; }, 0);
  const plan = $derived(
    groups.map((g) => {
      const gross = lbsOf(rangeOrders, g.id);
      return {
        ...g,
        grossLbs: gross,
        shelfLbs: gross - lbsOf(roastOrders, g.id),
        calc: calcGroup(g, roastOrders, products, leftovers[g.id] ?? 0, batchOverrides, componentLeftovers(g.id, leftovers))
      };
    })
  );

  const roastNeeded = $derived(plan.filter((g) => g.calc.needed > 0));

  const totalBatches = $derived(roastNeeded.reduce((s, g) => s + g.calc.batchesUp, 0));
  const totalOrdered = $derived(plan.reduce((s, g) => s + g.grossLbs, 0));
  const totalGreen = $derived(
    roastNeeded.reduce((s, g) => s + g.calc.greenRoasted, 0)
  );


</script>

<div class="modal-backdrop" onclick={handleBackdropClick}>
  <div class="modal">
    <div class="modal-header">
      <div class="modal-title">Production Reports</div>
      <button class="close-button" onclick={onClose}>×</button>
    </div>

    <!-- Date Range Filter -->
    <div class="date-range-filter">
      <span class="filter-label">Date Range</span>
      <div class="date-inputs">
        <input
          type="date"
          bind:value={dateFrom}
          onchange={fetchRangeOrders}
          class="date-input"
        />
        <span class="date-separator">—</span>
        <input
          type="date"
          bind:value={dateTo}
          onchange={fetchRangeOrders}
          class="date-input"
        />
      </div>
      {#if dateFrom || dateTo}
        <button class="clear-button" onclick={clearDateRange}>Clear</button>
      {/if}
      <span class="date-count">{uniqueDates.length} day{uniqueDates.length !== 1 ? 's' : ''} in range</span>
    </div>

    <div class="modal-body">
      {#if shelfError}
        <p class="shelf-error" role="alert">{shelfError} <button type="button" onclick={fetchRangeShelf}>Retry</button></p>
      {/if}
      <!-- Overview Stats -->
      <div class="stats-grid">
        <div class="stat-card">
          <div class="stat-label">Total Batches</div>
          <div class="stat-value">{totalBatches}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Total Ordered</div>
          <div class="stat-value">{formatWeight(totalOrdered, units)}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Total Green Needed</div>
          <div class="stat-value">{formatWeight(totalGreen, units)}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Total Units</div>
          <div class="stat-value">{rangeOrders.reduce((s, o) => s + o.qty, 0)}</div>
        </div>
      </div>

      <!-- Batches by Group -->
      <div class="section">
        <div class="section-title">Batches by Group</div>
        <div class="table-container">
          <table>
            <thead>
              <tr>
                <th>Group</th>
                <th>Total</th>
                <th>Leftover</th>
                <th>Needed</th>
                <th>Batches</th>
              </tr>
            </thead>
            <tbody>
              {#each roastNeeded as group}
                <tr>
                  <td>{group.label}</td>
                  <td>{formatWeight(group.grossLbs, units)}{#if group.shelfLbs > 0.0001}<small class="shelf-note">−{formatWeight(group.shelfLbs, units)} from shelf</small>{/if}</td>
                  <td>{formatWeight(leftovers[group.id] ?? 0, units)}</td>
                  <td>{formatWeight(group.calc.needed, units)}</td>
                  <td class="batch-cell">{group.calc.batchesUp}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      </div>

      <!-- Packaging Inventory -->
      {#if packaging.length > 0 || untrackedPackaging.length > 0}
        <div class="section">
          <div class="section-title">Packaging Inventory</div>
          {#if untrackedPackaging.length > 0}
            <div class="packaging-warning">
              Not tracked: {untrackedPackaging.map((item) => `${item.required_count} × ${formatPackageSizeGrams(item.size_grams, units)}`).join(', ')}
            </div>
          {/if}
          {#if packaging.length > 0}
            <div class="table-container">
              <table>
                <thead>
                  <tr>
                    <th>Bag Type</th>
                    <th>Size</th>
                    {#if packagingStatus === 'completed' || packagingStatus === 'range'}
                      <th>Starting</th>
                      <th>Filled</th>
                      <th>Remaining</th>
                    {:else}
                      <th>On Hand</th>
                      <th>Ordered</th>
                      <th>Projected</th>
                    {/if}
                    <th class="weeks-left">Weeks left</th>
                    <th>Runs out</th>
                  </tr>
                </thead>
                <tbody>
                  {#each packaging as item}
                    <tr>
                      <td>{item.label}</td>
                      <td>{formatPackageSizeGrams(item.size_grams, units)}</td>
                      {#if packagingStatus === 'completed' || packagingStatus === 'range'}
                        <td>{item.starting_count ?? '—'}</td>
                        <td>{item.filled_count ?? 0}</td>
                        <td class:shortage={(item.ending_count ?? 0) < 0}>{item.ending_count ?? '—'}</td>
                      {:else}
                        <td>{item.on_hand_count}</td>
                        <td>{item.required_count ?? 0}</td>
                        <td class:shortage={(item.projected_remaining ?? 0) < 0}>{item.projected_remaining ?? item.on_hand_count}</td>
                      {/if}
                      <td class="weeks-left" class:shortage={isLowStock(item, lowStockWeeks)}>{item.weeks_left ?? '—'}</td>
                      <td class:shortage={isLowStock(item, lowStockWeeks)} class:muted-cell={item.weeks_left == null}>{item.weeks_left == null ? 'No use yet' : formatRunoutDate(item.runout_date ?? null)}</td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
          {/if}
        </div>
      {/if}
    </div>
  </div>
</div>

<style>
  .shelf-error { color: var(--danger); font-size: 12px; margin: 0 0 12px; }
  .shelf-error button { margin-left: 8px; font: inherit; }
  .shelf-note { display: block; font-size: 11px; color: var(--ok-text); }
  th.weeks-left, td.weeks-left { text-align: center !important; }
  .muted-cell { color: var(--text-muted); }
  .modal-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.78);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 1000;
  }

  .modal {
    background: var(--bg-raised);
    border: 1px solid var(--border);
    border-radius: 0;
    width: 800px;
    max-height: 88vh;
    display: flex;
    flex-direction: column;
    box-shadow: none;
  }

  .modal-header {
    padding: 14px 20px;
    border-bottom: 1px solid var(--border);
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .modal-title {
    font-size: 15px;
    color: var(--accent);
    font-weight: 700;
  }

  .close-button {
    background: none;
    border: none;
    color: var(--text-muted);
    font-size: 20px;
    cursor: pointer;
    line-height: 1;
  }

  .close-button:hover {
    color: var(--text);
  }

  .modal-body {
    flex: 1;
    overflow-y: auto;
    padding: 20px;
  }

  .stats-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
    gap: 12px;
    margin-bottom: 24px;
  }

  .stat-card {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 0;
    padding: 14px;
    text-align: center;
  }

  .stat-label {
    font-size: 9px;
    color: var(--text-muted);
    text-transform: uppercase;
    letter-spacing: 0.1em;
    margin-bottom: 6px;
  }

  .stat-value {
    font-size: 20px;
    color: var(--accent);
    font-weight: 700;
  }

  .section {
    margin-bottom: 24px;
  }

  .packaging-warning {
    margin-bottom: 10px;
    padding: 9px 11px;
    border: 1px solid var(--warning, #c69a45);
    border-radius: 0;
    color: var(--warning, #d6ad5c);
    font-size: 10px;
  }

  .shortage {
    color: var(--danger, #d87373);
    font-weight: 700;
  }

  .section-title {
    font-size: 9px;
    color: var(--accent);
    text-transform: uppercase;
    letter-spacing: 0.12em;
    margin-bottom: 12px;
    font-weight: 700;
  }

  .table-container {
    overflow-x: auto;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 0;
  }

  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
  }

  th {
    background: var(--bg-raised);
    padding: 10px;
    text-align: left;
    border-bottom: 2px solid var(--border);
    font-weight: 600;
    color: var(--text);
    text-transform: uppercase;
    font-size: 9px;
    letter-spacing: 0.05em;
  }

  td {
    padding: 10px;
    border-bottom: 1px solid var(--border-subtle);
    color: var(--text);
  }

  .batch-cell {
    color: var(--accent);
    font-weight: 700;
    font-size: 14px;
  }





  .date-range-filter {
    padding: 10px 20px;
    border-bottom: 1px solid var(--border-subtle);
    background: var(--bg);
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .filter-label {
    font-size: 10px;
    color: var(--text-muted);
    text-transform: uppercase;
    letter-spacing: 0.08em;
  }

  .date-inputs {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .date-input {
    padding: 4px 8px;
    border: 1px solid var(--border);
    border-radius: 0;
    background: var(--bg-raised);
    color: var(--text);
    font-family: var(--font-family);
    font-size: 11px;
  }

  .date-separator {
    color: var(--text-muted);
    font-size: 11px;
  }

  .clear-button {
    font-size: 10px;
    color: var(--text-muted);
    background: none;
    border: 1px solid var(--border);
    border-radius: 0;
    padding: 3px 8px;
    cursor: pointer;
    font-family: var(--font-family);
  }

  .clear-button:hover {
    background: var(--bg-raised);
  }

  .date-count {
    font-size: 10px;
    color: var(--text-muted);
    margin-left: auto;
    font-family: var(--font-family);
  }
</style>
