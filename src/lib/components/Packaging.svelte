<script lang="ts">
  import InfoPopover from './InfoPopover.svelte';
  import { onMount } from 'svelte';
  import type { PackagingType, UntrackedPackagingRequirement } from '$lib/types';
  import { formatPackageSizeGrams } from '$lib/calc';
  import { units } from '$lib/stores/units';
  import { formatRunoutDate, isLowStock, localToday } from '$lib/packaging-runout';

  let {
    productionDate,
    onClose
  }: {
    productionDate?: string;
    onClose: () => void;
  } = $props();

  let packaging = $state<PackagingType[]>([]);
  let untracked = $state<UntrackedPackagingRequirement[]>([]);
  let dayStatus = $state<string | null>(null);
  let loading = $state(false);
  let error = $state('');
  let label = $state('');
  let capacity = $state<number | undefined>(undefined);
  let count = $state<number | undefined>(0);
  let draftCounts = $state<Record<string, number>>({});
  // Bags that run out within this many weeks turn red here and in Reports.
  let lowStockWeeks = $state(2);
  let lowStockInput = $state('2');
  const lowItems = $derived(packaging.filter((p) => isLowStock(p, lowStockWeeks)));

  const nearbySizes = $derived(capacity && capacity > 0 ? packaging.filter(p => Math.abs(p.size_grams - Math.round((capacity ?? 0) * ($units === 'kg' ? 1 : 28.349523125))) <= 2) : []);
  onMount(loadPackaging);

  async function loadPackaging() {
    loading = true;
    error = '';
    try {
      const params = new URLSearchParams({ today: localToday() });
      if (productionDate) params.set('date', productionDate);
      const response = await fetch(`/api/packaging?${params}`);
      if (!response.ok) throw new Error('Unable to load packaging inventory');
      const data = await response.json();
      packaging = data.packaging ?? [];
      untracked = data.untracked ?? [];
      dayStatus = data.day_status ?? null;
      lowStockWeeks = Number(data.low_stock_weeks ?? 2);
      lowStockInput = String(lowStockWeeks);
      draftCounts = Object.fromEntries(
        packaging.map((item) => [item.id, item.on_hand_count])
      );
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Unable to load packaging inventory';
    } finally {
      loading = false;
    }
  }

  async function addPackaging() {
    if (!label.trim() || capacity == null || !Number.isFinite(capacity) || capacity <= 0 || !Number.isInteger(count)) return;
    loading = true;
    error = '';
    try {
      const response = await fetch('/api/packaging', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label,
          size_value: capacity,
          size_unit: $units === 'kg' ? 'g' : 'oz',
          on_hand_count: count
        })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Unable to add packaging');
      label = '';
      capacity = undefined;
      count = 0;
      await loadPackaging();
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Unable to add packaging';
      loading = false;
    }
  }

  // One row at a time opens a count editor under it. Only the count on hand
  // changes here: bag type and size stay as they were set up.
  let editingId = $state<string | null>(null);
  let editCount = $state<number | null | undefined>(null);
  const validCount = $derived(
    editCount != null && Number.isInteger(editCount) && editCount >= 0 ? editCount : null
  );
  let savedMessage = $state('');

  function openEditor(item: PackagingType) {
    if (editingId === item.id) { editingId = null; return; }
    editingId = item.id;
    editCount = item.on_hand_count;
    savedMessage = '';
    error = '';
  }

  /** What the row would show after saving, so the roaster sees the effect first. */
  function previewFor(item: PackagingType) {
    const next = validCount ?? item.on_hand_count;
    const open = dayStatus === 'completed' ? 0 : Math.max(0, Number(item.required_count ?? 0) - Number(item.filled_count ?? 0));
    const projected = next - open;
    const weeks = item.weekly_use ? Math.floor((Math.max(0, projected) / item.weekly_use) * 10) / 10 : null;
    return { next, projected, weeks };
  }

  async function saveEdit(item: PackagingType) {
    const count = validCount;
    if (loading || count === null || count === item.on_hand_count) return;
    draftCounts[item.id] = count;
    if (await saveCount(item)) {
      savedMessage = `${item.label} ${formatPackageSizeGrams(item.size_grams, $units)} updated. On hand is now ${count}.`;
      editingId = null;
    }
  }

  async function saveCount(item: PackagingType): Promise<boolean> {
    const onHandCount = draftCounts[item.id];
    if (!Number.isInteger(onHandCount) || onHandCount < 0) {
      error = 'Inventory count must be a non-negative whole number';
      return false;
    }
    loading = true;
    error = '';
    try {
      const response = await fetch('/api/packaging', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: item.id, label: item.label, on_hand_count: onHandCount })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Unable to update packaging');
      await loadPackaging();
      return true;
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Unable to update packaging';
      loading = false;
      return false;
    }
  }

  async function archivePackaging(item: PackagingType) {
    if (!confirm(`Remove ${item.label} from packaging inventory?`)) return;
    loading = true;
    error = '';
    try {
      const response = await fetch(`/api/packaging?id=${encodeURIComponent(item.id)}`, {
        method: 'DELETE'
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Unable to remove packaging');
      await loadPackaging();
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Unable to remove packaging';
      loading = false;
    }
  }

  async function saveLowStock() {
    const weeks = Number(lowStockInput);
    if (!Number.isFinite(weeks) || weeks < 0 || weeks > 52) {
      error = 'Low stock warning must be between 0 and 52 weeks';
      lowStockInput = String(lowStockWeeks);
      return;
    }
    error = '';
    const response = await fetch('/api/packaging', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ low_stock_weeks: weeks })
    });
    if (!response.ok) { error = 'Unable to save the low stock warning'; return; }
    lowStockWeeks = weeks;
  }

  function handleBackdropClick(event: MouseEvent) {
    if (event.target === event.currentTarget) onClose();
  }
</script>

<div class="modal-backdrop" onclick={handleBackdropClick}>
  <div class="modal">
    <div class="modal-header">
      <div>
        <div class="modal-title">Packaging Inventory</div>
        {#if productionDate}
          <div class="modal-subtitle">Order-sheet usage for {productionDate}</div>
        {/if}
      </div>
      <button class="close-button" aria-label="Close packaging" onclick={onClose}>×</button>
    </div>

    <div class="modal-body">
      {#if error}<div class="error">{error}</div>{/if}

      <div class="low-stock-setting">
        <label for="low-stock-weeks">Low stock warning</label>
        <span class="low-stock-input">
          <input id="low-stock-weeks" type="number" min="0" max="52" step="0.5" bind:value={lowStockInput} onchange={saveLowStock} onwheel={(e) => e.currentTarget.blur()} />
          <span>weeks</span>
        </span>
      </div>
      {#if savedMessage}<div class="saved-note" role="status">{savedMessage}</div>{/if}
      {#if lowItems.length}
        <div class="low-stock-note" role="status">
          {#each lowItems as item}
            <p>{item.label} {formatPackageSizeGrams(item.size_grams, $units)} {(item.weeks_left ?? 0) <= 0 ? 'is out' : `runs out around ${formatRunoutDate(item.runout_date ?? null).replace(/, \d{4}$/, '')}`}. That is under your {lowStockWeeks} week warning.</p>
          {/each}
        </div>
      {/if}

      <form class="add-form" onsubmit={(event) => { event.preventDefault(); addPackaging(); }}>
        <label>
          <span>Bag type</span>
          <input bind:value={label} placeholder="12 oz kraft" />
        </label>
        <label>
          <span>Capacity ({$units === 'kg' ? 'g' : 'oz'})</span>
          <input type="number" min="0.1" step={$units === 'kg' ? '1' : '0.1'} bind:value={capacity} onwheel={(e) => e.currentTarget.blur()} />
        </label>
        <label>
          <span>Count on hand (0 is OK)</span>
          <input type="number" min="0" step="1" bind:value={count} onwheel={(e) => e.currentTarget.blur()} />
        </label>
        <button class="primary-button" type="submit" disabled={loading || !label.trim() || !Number.isFinite(capacity) || (capacity ?? 0) <= 0 || (!Number.isInteger(count) || (count ?? -1) < 0)}>
          Add bag type
        </button>
      </form>
      {#if count == null}<p class="packaging-hint">Enter a stock count, or 0 if you are only setting up the bag type.</p>{/if}
      {#if nearbySizes.length}
        <p class="packaging-hint">Same size is OK. Existing bags: {nearbySizes.map(p => p.label).join(', ')}. Give this bag a different name to track its stock separately.</p>
      {/if}

      {#if untracked.length > 0}
        <div class="warning">
          <strong>Packaging not configured:</strong>
          {untracked.map((item) => `${item.required_count} × ${formatPackageSizeGrams(item.size_grams, $units)}`).join(', ')}
        </div>
      {/if}

      {#if loading && packaging.length === 0}
        <div class="empty">Loading packaging…</div>
      {:else if packaging.length === 0}
        <div class="empty">Add the bags you keep in stock, then assign each product to its packaging in Catalog.</div>
      {:else}
        <div class="table-container">
          <table>
            <thead>
              <tr>
                <th>Bag type</th>
                <th>Size</th>
                {#if dayStatus === 'completed'}
                  <th>Starting</th>
                  <th>Filled</th>
                  <th>Remaining</th>
                {:else}
                  <th>On hand</th>
                  {#if productionDate}<th>Ordered</th><th>Projected</th>{/if}
                {/if}
                <th class="weeks-left">Weeks left</th>
                <th>Runs out</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {#each packaging as item}
                <tr>
                  <td class="bag-label">{item.label}</td>
                  <td>{formatPackageSizeGrams(item.size_grams, $units)}</td>
                  {#if dayStatus === 'completed'}
                    <td>{item.starting_count ?? '—'}</td>
                    <td>{item.filled_count ?? 0}</td>
                    <td class:short={(item.ending_count ?? 0) < 0}>{item.ending_count ?? '—'}</td>
                  {:else}
                    <td>{item.on_hand_count}</td>
                    {#if productionDate}
                      <td>{item.required_count ?? 0}</td>
                      <td class:short={(item.projected_remaining ?? 0) < 0}>{item.projected_remaining ?? item.on_hand_count}</td>
                    {/if}
                  {/if}
                  <td class="weeks-left" class:short={isLowStock(item, lowStockWeeks)}>{item.weeks_left ?? '—'}</td>
                  <td class:short={isLowStock(item, lowStockWeeks)} class:muted={item.weeks_left == null}>{item.weeks_left == null ? 'No use yet' : formatRunoutDate(item.runout_date ?? null)}</td>
                  <td class="row-actions">
                    <button class="edit-button" aria-expanded={editingId === item.id} aria-label="{editingId === item.id ? 'Close' : 'Edit'} count for {item.label} {formatPackageSizeGrams(item.size_grams, $units)}" onclick={() => openEditor(item)}>{editingId === item.id ? 'Close' : 'Edit'}</button>
                    <button class="archive" onclick={() => archivePackaging(item)} title="Remove bag type" aria-label="Remove {item.label}">×</button>
                  </td>
                </tr>
                {#if editingId === item.id}
                  {@const preview = previewFor(item)}
                  <tr class="edit-row">
                    <td colspan="99">
                      <form class="count-editor" onsubmit={(e) => { e.preventDefault(); saveEdit(item); }}>
                        <label>
                          <span>Count on hand</span>
                          <input type="number" min="0" step="1" required bind:value={editCount} onwheel={(e) => e.currentTarget.blur()} />
                        </label>
                        <p class="edit-preview" aria-live="polite">{item.on_hand_count} → <b>{preview.next}</b> on hand{#if dayStatus !== 'completed' && productionDate}{' · '}projected {preview.projected}{/if}{#if preview.weeks !== null}{' · '}{preview.weeks} weeks left{/if}</p>
                        <div class="edit-actions">
                          <button type="button" class="secondary-button" onclick={() => (editingId = null)}>Cancel</button>
                          <button type="submit" class="primary-button" disabled={loading || validCount === null || validCount === item.on_hand_count}>Save count</button>
                        </div>
                      </form>
                    </td>
                  </tr>
                {/if}
              {/each}
            </tbody>
          </table>
        </div>
      {/if}

      {#if productionDate && dayStatus !== 'completed'}
        <InfoPopover label="Inventory projections help"><p class="note">Projected inventory follows the current order sheet. Counts are deducted once when the roast day is finished.</p></InfoPopover>
      {/if}
    </div>
  </div>
</div>

<style>
  .packaging-hint {font-size:13px;line-height:1.5;color:var(--text-muted);margin:8px 0 16px;}
  .modal-backdrop { position: fixed; inset: 0; background: rgba(0,0,0,.78); display: flex; align-items: center; justify-content: center; z-index: 1100; }
  .modal { width: min(900px, 94vw); max-height: 88vh; display: flex; flex-direction: column; background: var(--bg-raised); border: 1px solid var(--border); border-radius: 0; box-shadow: none; }
  .modal-header { padding: 14px 20px; display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid var(--border); }
  .modal-title { color: var(--accent); font-size: 15px; font-weight: 700; }
  .modal-subtitle { margin-top: 3px; color: var(--text-muted); font-size: 10px; }
  .close-button { border: 0; background: none; color: var(--text-muted); font-size: 22px; cursor: pointer; }
  .modal-body { padding: 20px; overflow-y: auto; }
  .add-form { display: grid; grid-template-columns: minmax(180px, 1fr) 130px 150px auto; gap: 10px; align-items: end; margin-bottom: 20px; }
  label span { display: block; margin-bottom: 5px; color: var(--text-muted); font-size: 9px; text-transform: uppercase; letter-spacing: .08em; }
  input { width: 100%; box-sizing: border-box; padding: 8px 10px; background: var(--bg); border: 1px solid var(--border); border-radius: 0; color: var(--text); font-family: inherit; }
  .primary-button { padding: 8px 12px; border: 1px solid var(--accent); border-radius: 0; background: var(--accent); color: var(--bg); font-family: inherit; font-weight: 600; cursor: pointer; white-space: nowrap; }
  button:disabled { opacity: .45; cursor: not-allowed; }
  .warning, .error { margin-bottom: 16px; padding: 10px 12px; border-radius: 0; font-size: 11px; }
  .warning { border: 1px solid var(--warning, #c69a45); color: var(--warning, #d6ad5c); background: rgba(198,154,69,.08); }
  .error { border: 1px solid var(--danger, #c65f5f); color: var(--danger, #d87373); }
  .table-container { border: 1px solid var(--border); border-radius: 0; overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; background: var(--bg); }
  th, td { padding: 10px 12px; text-align: right; border-bottom: 1px solid var(--border); font-size: 11px; }
  th:first-child, td:first-child { text-align: left; }
  th { color: var(--text-muted); font-size: 9px; text-transform: uppercase; letter-spacing: .08em; }
  tbody tr:last-child td { border-bottom: 0; }
  .bag-label { color: var(--text); font-weight: 600; }
  .count-editor { display: flex; justify-content: flex-end; gap: 5px; }
  .archive { border: 0; background: none; color: var(--text-muted); font-size: 17px; cursor: pointer; }
  .short { color: var(--danger, #d87373); font-weight: 700; }
  .muted { color: var(--text-muted); }
  .row-actions { white-space: nowrap; }
  .edit-button { min-height: 32px; padding: 4px 12px; border: 1px solid var(--text); border-radius: 0; background: var(--bg-raised); color: var(--text); font-family: inherit; cursor: pointer; }
  .edit-button[aria-expanded='true'] { background: var(--text); color: var(--bg); }
  .edit-row td { background: var(--bg); text-align: left; }
  .count-editor { display: grid; grid-template-columns: 170px minmax(0, 1fr) auto; gap: 14px; align-items: end; padding: 4px 0; }
  .count-editor input { text-align: right; }
  .edit-preview { margin: 0 0 8px; font-size: 12px; color: var(--text-muted); }
  .edit-preview b { color: var(--text); }
  .edit-actions { display: flex; gap: 8px; }
  .secondary-button { padding: 8px 12px; border: 1px solid var(--border); border-radius: 0; background: var(--bg-raised); color: var(--text); font-family: inherit; cursor: pointer; }
  .saved-note { border-left: 3px solid var(--accent); background: var(--bg-raised); padding: 8px 12px; margin-bottom: 12px; font-size: 12px; }
  th.weeks-left, td.weeks-left { text-align: center; }
  .low-stock-setting { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 10px 12px; margin-bottom: 12px; border: 1px solid var(--border); }
  .low-stock-setting label { font-size: 11px; text-transform: uppercase; letter-spacing: .08em; color: var(--text-muted); }
  .low-stock-input { display: flex; align-items: center; gap: 8px; }
  .low-stock-input input { width: 72px; text-align: right; }
  .low-stock-note { border-left: 3px solid var(--danger); background: var(--bg-raised); padding: 8px 12px; margin-bottom: 12px; font-size: 12px; }
  .low-stock-note p { margin: 2px 0; }
  .empty { padding: 30px; text-align: center; color: var(--text-muted); border: 1px dashed var(--border); border-radius: 0; }
  .note { margin: 14px 0 0; color: var(--text-muted); font-size: 10px; }
  @media (max-width: 760px) { .add-form { grid-template-columns: 1fr 1fr; } }
</style>
