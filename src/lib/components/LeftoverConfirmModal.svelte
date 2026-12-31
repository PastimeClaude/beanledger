<script lang="ts">
  import type { Order, Product, RoastGroup, CsvFormat } from '$lib/types';
  import { onMount } from 'svelte';
  import { sealedDefaults, shelfKey } from '$lib/shelf';
  import { STARTER_GRINDS, WHOLE_BEAN } from '$lib/csv/grind';
  import type { GroupCalc } from '$lib/calc';
  import { formatWeight, parseWeight, toUnits, unitLabel } from '$lib/calc';
  import { leftoverKey } from '$lib/blends';

  let {
    groups,
    units,
    orders = [],
    products = [],
    allGroups = [],
    onConfirm,
    onCancel
  }: {
    groups: Array<RoastGroup & { calc: GroupCalc }>;
    units: 'lbs' | 'kg';
    /** Today's orders, to list today's products and grinds on the Bagged tab */
    orders?: Order[];
    /** Active products the roaster can add bags for */
    products?: Product[];
    allGroups?: RoastGroup[];
    /** Gets the leftover going out of the day for every row shown, and bagged overage by shelfKey. */
    onConfirm: (leftovers: Record<string, number>, bagged: Record<string, number>) => void;
    onCancel: () => void;
  } = $props();

  // Bagged overage: sealed bags for the next roast day, by product and grind.
  let tab = $state<'bulk' | 'bagged'>('bulk');
  let bags = $state<Record<string, number>>({});
  let added = $state<string[]>([]);
  let openGroups = $state<Set<string>>(new Set());
  let openGrinds = $state<Set<string>>(new Set());
  let extraGrinds = $state<Record<string, string[]>>({});
  let search = $state('');
  let knownGrinds = $state<string[]>(Object.keys(STARTER_GRINDS).filter((g) => g !== WHOLE_BEAN));

  onMount(async () => {
    try {
      const res = await fetch('/api/csv-formats');
      if (!res.ok) return;
      const formats: CsvFormat[] = await res.json();
      const names = formats.flatMap((f) => Object.keys(f.config.grind?.words ?? {})).filter((g) => g !== WHOLE_BEAN);
      knownGrinds = [...new Set([...names, ...knownGrinds])];
    } catch { /* the starter list is enough */ }
  });

  const productById = $derived(new Map(products.map((p) => [p.id, p])));
  const todaysProducts = $derived([...new Set(orders.map((o) => o.product_id))].filter((id) => productById.has(id)));
  const shownIds = $derived([...new Set([...todaysProducts, ...added])]);
  const baggedGroups = $derived(
    allGroups
      .map((g) => ({ group: g, products: shownIds.map((id) => productById.get(id)!).filter((p) => p.group_id === g.id).sort((a, b) => b.lbs - a.lbs || a.name.localeCompare(b.name)) }))
      .filter((x) => x.products.length)
      .sort((a, b) => a.group.label.localeCompare(b.group.label))
  );
  const totalBags = $derived(Object.values(bags).reduce((a, b) => a + b, 0));
  const searchHits = $derived(
    search.trim()
      ? products.filter((p) => !shownIds.includes(p.id) && p.name.toLowerCase().includes(search.trim().toLowerCase())).slice(0, 8)
      : []
  );
  const productBags = (id: string) => Object.entries(bags).filter(([k]) => k.startsWith(id + '|')).reduce((a, [, v]) => a + v, 0);
  /** Grinds for a product: on today's orders, already counted, or added here. */
  function grindsFor(id: string): string[] {
    const fromOrders = orders.filter((o) => o.product_id === id && o.grind).map((o) => o.grind as string);
    const counted = Object.keys(bags).filter((k) => k.startsWith(id + '|') && k !== shelfKey(id, null)).map((k) => k.slice(id.length + 1));
    return [...new Set([...fromOrders, ...counted, ...(extraGrinds[id] ?? [])])].sort();
  }
  function setBags(key: string, value: number) {
    const n = Math.max(0, Math.min(10000, Math.floor(isFinite(value) ? value : 0)));
    // A confirmation was for the old counts, so a change asks again.
    if ((bags[key] ?? 0) !== n) shortConfirmed = false;
    const { [key]: _gone, ...rest } = bags;
    bags = n ? { ...rest, [key]: n } : rest;
  }
  const toggle = (set: Set<string>, id: string) => { const next = new Set(set); if (next.has(id)) next.delete(id); else next.add(id); return next; };
  function addProduct(p: Product) {
    added = [...added, p.id];
    openGroups = new Set(openGroups).add(p.group_id);
    search = '';
  }

  let manuallyChecked = $state<Set<string>>(new Set());
  // What the roaster typed here. These are the leftovers going out of the
  // day, so they stay apart from the starting leftovers on the plan.
  let entered = $state<Record<string, number>>({});

  function handleLeftoverUpdate(groupId: string, value: number, componentId?: string) {
    const key = leftoverKey(groupId, componentId);
    manuallyChecked = new Set(manuallyChecked).add(key);
    entered = { ...entered, [key]: value };
  }

  // Sealed bags come out of the same roasted coffee as the bulk carryover.
  // sealedDefaults (shared with the snapshot writer) takes their weight off
  // the prediction: blended coffee first, then post-roast components by
  // recipe %. Amounts the roaster typed are measurements, kept as typed.
  const sealed = $derived(sealedDefaults(
    groups.map((g) => ({ id: g.id, predictedLeftover: g.calc.predictedLeftover ?? 0, components: g.calc.components.map((c) => ({ id: c.id, pct: c.pct, predictedLeftover: c.predictedLeftover ?? 0 })) })),
    products, bags
  ));
  const sealedLbsByGroup = $derived(sealed.sealedLbs);
  const defaults = $derived(sealed.defaults);
  // A coffee without enough for its bags needs a look. Typing a measured
  // amount for it settles that row; otherwise the roaster confirms.
  const shortages = $derived(sealed.shortages.filter((s) => entered[leftoverKey(s.groupId, s.componentId)] === undefined));
  let shortConfirmed = $state(false);
  const shortLabel = (s: { groupId: string; componentId: string | null }) => {
    const g = groups.find((x) => x.id === s.groupId);
    const c = s.componentId ? g?.calc.components.find((x) => x.id === s.componentId) : null;
    return c ? `${g?.label}: ${c.name}` : (g?.label ?? '');
  };

  /** Each row's leftover: what was typed, otherwise the prediction less the sealed bags. */
  function finalLeftovers(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const group of groups) {
      out[group.id] = entered[group.id] ?? defaults[group.id] ?? 0;
      for (const c of group.calc.components) {
        const key = leftoverKey(group.id, c.id);
        out[key] = entered[key] ?? defaults[key] ?? 0;
      }
    }
    return out;
  }

  function handleFocus(groupId: string, componentId?: string) {
    manuallyChecked = new Set(manuallyChecked).add(leftoverKey(groupId, componentId));
  }

  function handleBackdropClick(e: MouseEvent) {
    if (e.target === e.currentTarget) {
      onCancel();
    }
  }
</script>

{#snippet stepper(key: string, label: string)}
  <span class="stepper">
    <button type="button" aria-label={`One fewer ${label}`} onclick={() => setBags(key, (bags[key] ?? 0) - 1)}>−</button>
    <input type="number" inputmode="numeric" min="0" step="1" aria-label={`Bags of ${label}`} value={bags[key] ?? 0}
      onchange={(e) => setBags(key, Number(e.currentTarget.value))} onwheel={(e) => e.currentTarget.blur()} />
    <button type="button" aria-label={`One more ${label}`} onclick={() => setBags(key, (bags[key] ?? 0) + 1)}>+</button>
  </span>
{/snippet}

<div class="modal-backdrop" onclick={handleBackdropClick}>
  <div class="modal">
    <div class="modal-header">
      <div class="modal-title">Confirm Leftovers</div>
      <button class="close-button" aria-label="Close" onclick={onCancel}>×</button>
    </div>

    <div class="tabs" role="tablist">
      <button type="button" role="tab" aria-selected={tab === 'bulk'} onclick={() => (tab = 'bulk')}>Bulk <span class="tab-count">{unitLabel(units)}</span></button>
      <button type="button" role="tab" aria-selected={tab === 'bagged'} onclick={() => (tab = 'bagged')}>Bagged <span class="tab-count">{totalBags} bag{totalBags === 1 ? '' : 's'}</span></button>
    </div>

    <div class="modal-body" hidden={tab !== 'bulk'}>
      <p class="description">Review and adjust leftover quantities before finishing the roast day:</p>

      <div class="leftover-list">
        {#each groups as group}
          {@const isChecked = manuallyChecked.has(group.id)}
          <div class="leftover-item" class:manual-entry={isChecked}>
            <div class="group-label-wrapper">
              {#if isChecked}
                <span class="checkmark">✓</span>
              {/if}
              <div class="group-label">{group.label}
                {#if group.calc.blendMethod === 'post'}<span class="method-tag">Post-roast</span><small>Blended, ready to bag</small>{/if}
                {#if sealedLbsByGroup[group.id] && entered[group.id] === undefined}<small class="sealed-note">−{formatWeight(sealedLbsByGroup[group.id], units)} sealed in bags</small>{/if}
              </div>
            </div>
            <div class="leftover-input-wrapper">
              <input
                type="number"
                step="0.01"
                class="leftover-input"
                aria-label="{group.label} leftover ({unitLabel(units)})"
                value={toUnits(entered[group.id] ?? defaults[group.id] ?? 0, units).toFixed(2)}
                onfocus={() => handleFocus(group.id)}
                onchange={(e) => {
                  const lbs = parseWeight(e.currentTarget.value, units);
                  handleLeftoverUpdate(group.id, isFinite(lbs) ? lbs : 0);
                }}
                onwheel={(e) => e.currentTarget.blur()}
              />
              <span class="unit">{unitLabel(units)}</span>
            </div>
          </div>
          {#each group.calc.components as component, i (component.id)}
            {@const key = leftoverKey(group.id, component.id)}
            <div class="component-item" class:manual-entry={manuallyChecked.has(key)}>
              <div class="group-label-wrapper">
                <span class="branch" aria-hidden="true">{i === group.calc.components.length - 1 ? '└─' : '├─'}</span>
                {#if manuallyChecked.has(key)}<span class="checkmark small">✓</span>{/if}
                <div class="component-label">{component.name}</div>
              </div>
              <div class="leftover-input-wrapper">
                <input
                  type="number"
                  step="0.01"
                  class="leftover-input component-input"
                  aria-label="{group.label}: {component.name} leftover ({unitLabel(units)})"
                  value={toUnits(entered[key] ?? defaults[key] ?? 0, units).toFixed(2)}
                  onfocus={() => handleFocus(group.id, component.id)}
                  onchange={(e) => {
                    const lbs = parseWeight(e.currentTarget.value, units);
                    handleLeftoverUpdate(group.id, isFinite(lbs) ? lbs : 0, component.id);
                  }}
                  onwheel={(e) => e.currentTarget.blur()}
                />
                <span class="unit">{unitLabel(units)}</span>
              </div>
            </div>
          {/each}
        {/each}
      </div>
    </div>

    <div class="modal-body" hidden={tab !== 'bagged'}>
      <p class="description">Bags already filled and sealed. Tap a group to see its products, then a product to see its grinds. The next roast day's orders use these first. Anything not used that day goes back to zero.</p>
      {#each baggedGroups as { group, products: groupProducts } (group.id)}
        {@const n = groupProducts.reduce((a, p) => a + productBags(p.id), 0)}
        {@const isOpen = openGroups.has(group.id)}
        <section class="bag-group">
          <button type="button" class="bag-group-head" aria-expanded={isOpen} onclick={() => (openGroups = toggle(openGroups, group.id))}>
            <span><span class="caret" aria-hidden="true">▸</span> {group.label}</span>
            <span class="bag-meta" class:has={n > 0}>{n ? `${n} bag${n === 1 ? '' : 's'}` : `${groupProducts.length} product${groupProducts.length === 1 ? '' : 's'}`}</span>
          </button>
          {#if isOpen}
            <div class="bag-products">
              {#each groupProducts as product (product.id)}
                {@const grinds = grindsFor(product.id)}
                {@const grindsOpen = openGrinds.has(product.id)}
                {@const ground = grinds.reduce((a, g) => a + (bags[shelfKey(product.id, g)] ?? 0), 0)}
                <div class="bag-product">
                  <div class="bag-row">
                    <span class="bag-name">{product.name}<small>{WHOLE_BEAN}</small>
                      <button type="button" class="grind-toggle" aria-expanded={grindsOpen} onclick={() => (openGrinds = toggle(openGrinds, product.id))}><span class="caret" aria-hidden="true">▸</span> Grinds{ground ? ` · ${ground} ground` : ''}</button>
                    </span>
                    {@render stepper(shelfKey(product.id, null), `${product.name} ${WHOLE_BEAN}`)}
                  </div>
                  {#if grindsOpen}
                    <div class="bag-grinds">
                      {#each grinds as grind (grind)}
                        <div class="bag-row grind"><span class="bag-name">{grind}</span>{@render stepper(shelfKey(product.id, grind), `${product.name} ${grind}`)}</div>
                      {:else}
                        <p class="bag-empty">No ground bags on today's orders.</p>
                      {/each}
                      <select aria-label={`Add a grind for ${product.name}`} onchange={(e) => {
                        const v = e.currentTarget.value; e.currentTarget.value = '';
                        if (v) extraGrinds = { ...extraGrinds, [product.id]: [...(extraGrinds[product.id] ?? []), v] };
                      }}>
                        <option value="">+ Add a grind…</option>
                        {#each knownGrinds.filter((g) => !grinds.includes(g)) as g}<option value={g}>{g}</option>{/each}
                      </select>
                    </div>
                  {/if}
                </div>
              {/each}
            </div>
          {/if}
        </section>
      {:else}
        <p class="bag-empty">No products on today's orders. Search to add one.</p>
      {/each}
      <div class="bag-search">
        <input type="text" placeholder="Add another product…" aria-label="Add another product" bind:value={search} autocomplete="off" />
        {#if searchHits.length}
          <div class="bag-results">
            {#each searchHits as p (p.id)}<button type="button" onclick={() => addProduct(p)}>{p.name}</button>{/each}
          </div>
        {/if}
      </div>
    </div>

    {#if shortages.length}
      <div class="short-warning" role="alert">
        <p>The sealed bags need more coffee than the plan says is left:</p>
        <ul>{#each shortages as s}<li>{shortLabel(s)} is {formatWeight(s.shortLbs, units)} short, so it's set to 0.</li>{/each}</ul>
        <p>Weigh what's left and type it on the Bulk tab, or confirm the counts.</p>
        <label><input type="checkbox" bind:checked={shortConfirmed} /> The bag counts are right</label>
      </div>
    {/if}

    <div class="modal-footer">
      <button class="cancel-button" onclick={onCancel}>Cancel</button>
      <button class="confirm-button" disabled={shortages.length > 0 && !shortConfirmed} onclick={() => onConfirm(finalLeftovers(), bags)}>
        ✓ Finish Roast Day
      </button>
    </div>
  </div>
</div>

<style>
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
    width: 480px;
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

  .short-warning { margin: 0 20px 8px; padding: 8px 10px; border: 1px solid var(--warning, #8A5A00); font-size: 12px; }
  .short-warning p { margin: 0 0 4px; } .short-warning ul { margin: 0 0 6px; padding-left: 18px; }
  .confirm-button:disabled { opacity: .5; cursor: not-allowed; }
  .sealed-note { display: block; font-size: 10px; color: var(--text-muted); }
  .tabs { display: flex; border-bottom: 1px solid var(--border); }
  .tabs button { flex: 1; font-family: var(--font-family); font-size: 12px; padding: 9px; background: none; border: 0; border-bottom: 2px solid transparent; color: var(--text-muted); cursor: pointer; }
  .tabs button[aria-selected='true'] { color: var(--text); border-bottom-color: var(--text); font-weight: 700; }
  .tab-count { font-weight: 400; color: var(--text-muted); }
  .modal-body[hidden] { display: none; }
  .bag-group { border-top: 2px solid var(--text); margin-top: 8px; }
  .bag-group:first-of-type { margin-top: 0; }
  .bag-group-head { display: flex; justify-content: space-between; align-items: center; width: 100%; background: none; border: 0; color: var(--text); font-family: var(--font-family); font-size: 13px; font-weight: 800; padding: 8px 0; cursor: pointer; text-align: left; }
  .bag-meta { font-weight: 400; font-size: 11px; color: var(--text-muted); }
  .bag-meta.has { color: var(--ok-text); }
  .caret { display: inline-block; width: 12px; transition: transform 0.15s; }
  [aria-expanded='true'] > .caret { transform: rotate(90deg); }
  .bag-products { padding-left: 10px; border-left: 1px solid var(--border); margin: 0 0 6px 2px; }
  .bag-product { border-bottom: 1px solid var(--border); }
  .bag-row { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 6px 0; }
  .bag-row.grind { padding: 3px 0; font-size: 11px; font-weight: 700; }
  .bag-name { font-size: 12px; font-weight: 700; color: var(--text); }
  .bag-name small { display: block; font-weight: 400; font-size: 10px; color: var(--text-muted); }
  .grind-toggle { display: block; background: none; border: 0; padding: 2px 0; font-family: var(--font-family); font-size: 10px; color: var(--accent); cursor: pointer; }
  .bag-grinds { padding: 0 0 8px 12px; }
  .bag-grinds select { margin-top: 4px; font-family: var(--font-family); font-size: 11px; padding: 2px 6px; background: var(--bg); color: var(--text); border: 1px solid var(--border); }
  .bag-empty { font-size: 11px; color: var(--text-muted); margin: 4px 0; }
  .stepper { display: inline-flex; align-items: center; border: 1px solid var(--border); flex-shrink: 0; }
  .stepper button { width: 28px; height: 28px; background: var(--bg); color: var(--text); border: 0; cursor: pointer; font-size: 14px; font-family: var(--font-family); }
  .stepper input { width: 40px; height: 28px; text-align: center; border: 0; border-left: 1px solid var(--border); border-right: 1px solid var(--border); background: var(--bg-raised); color: var(--text); font-family: var(--font-family); font-size: 12px; -moz-appearance: textfield; appearance: textfield; }
  .stepper input::-webkit-inner-spin-button, .stepper input::-webkit-outer-spin-button { -webkit-appearance: none; margin: 0; }
  .bag-search { position: relative; margin-top: 12px; }
  .bag-search input { width: 100%; box-sizing: border-box; padding: 7px 8px; font-family: var(--font-family); font-size: 12px; background: var(--bg); color: var(--text); border: 1px solid var(--border); }
  .bag-results { border: 1px solid var(--border); border-top: 0; }
  .bag-results button { display: block; width: 100%; text-align: left; padding: 6px 8px; background: var(--bg-raised); border: 0; border-bottom: 1px solid var(--border); color: var(--text); font-family: var(--font-family); font-size: 12px; cursor: pointer; }
  .modal-body {
    flex: 1;
    overflow-y: auto;
    padding: 20px;
  }

  .description {
    font-size: 12px;
    color: var(--text-muted);
    margin-bottom: 16px;
    line-height: 1.4;
  }

  .leftover-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .leftover-item {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 10px 12px;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 0;
    transition: all 0.15s;
  }

  .leftover-item.manual-entry {
    background: var(--ok-bg);
    border-color: var(--ok-border);
  }

  .component-item {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 2px 12px 2px 16px;
    margin-top: -6px;
  }

  .component-item.manual-entry .component-label {
    color: var(--ok-label);
  }

  .branch {
    color: var(--text-muted);
    font-size: 12px;
  }

  .component-label {
    font-size: 11px;
    color: var(--text);
  }

  .method-tag {
    margin-left: 8px;
    font-size: 10px;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--accent);
  }

  .group-label small {
    display: block;
    font-weight: 400;
    font-size: 10px;
    color: var(--text-muted);
  }

  .checkmark.small {
    width: 14px;
    height: 14px;
    font-size: 9px;
  }

  .leftover-input.component-input {
    width: 60px;
    padding: 2px 6px;
    font-size: 11px;
    border-style: dashed;
    background: var(--bg-raised);
  }

  .group-label-wrapper {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .checkmark {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    background: var(--ok-text);
    color: var(--bg);
    border-radius: 50%;
    font-size: 12px;
    font-weight: 700;
    line-height: 1;
  }

  .group-label {
    font-size: 12px;
    color: var(--text);
    font-weight: 700;
  }

  .leftover-input-wrapper {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .leftover-input {
    width: 80px;
    padding: 4px 8px;
    background: var(--bg-sunken);
    border: 1px solid var(--border);
    border-radius: 0;
    color: var(--accent);
    font-family: var(--font-family);
    font-size: 13px;
    text-align: right;
  }

  .leftover-input::-webkit-inner-spin-button,
  .leftover-input::-webkit-outer-spin-button {
    -webkit-appearance: none;
    margin: 0;
  }

  .leftover-input[type=number] {
    -moz-appearance: textfield;
  }

  .unit {
    font-size: 10px;
    color: var(--text-muted);
  }

  .modal-footer {
    padding: 14px 20px;
    border-top: 1px solid var(--border);
    display: flex;
    gap: 10px;
    justify-content: flex-end;
  }

  .cancel-button {
    padding: 7px 14px;
    background: none;
    border: 1px solid var(--border);
    border-radius: 0;
    color: var(--text-muted);
    font-size: 12px;
    cursor: pointer;
    font-family: var(--font-family);
  }

  .cancel-button:hover {
    background: var(--bg-sunken);
  }

  .confirm-button {
    padding: 7px 14px;
    background: var(--accent);
    border: 1px solid var(--accent);
    border-radius: 0;
    color: var(--bg);
    font-size: 12px;
    font-weight: 700;
    cursor: pointer;
    font-family: var(--font-family);
  }

  .confirm-button:hover {
    background: var(--accent-hover);
    border-color: var(--accent-hover);
  }
</style>
