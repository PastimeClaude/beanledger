<script lang="ts">
  import type { Order, Product, RoastGroup } from '$lib/types';
  import type { ComponentCalc, GroupCalc } from '$lib/calc';
  import { formatPackageSize, formatWeight } from '$lib/calc';
  import { quantityWord } from '$lib/bundles';
  import { buildPickList, roastGroupOrder } from '$lib/pick-list';

  let { orders, products, groups, productionDate, units, batchesNeeded, shelf = {}, onClose }: {
    orders:Order[]; products:Product[]; groups:RoastGroup[]; productionDate:string;
    /** Bags on the shelf, by shelfKey */
    shelf?:Record<string,number>;
    units:'lbs'|'kg'; batchesNeeded:Array<RoastGroup & {calc:GroupCalc}>; onClose:()=>void;
  } = $props();
  // Only a date-shaped value enters the print stylesheet. Never interpolate raw URL text.
  const printDate = $derived(/^\d{4}-\d{2}-\d{2}$/.test(productionDate) ? productionDate : 'Unknown');
  let showBundlePacking = $state(true);
  let pickSort = $state<'size'|'product'>('size');
  const list = $derived(buildPickList(orders,products,groups,shelf));
  const batches = $derived([...batchesNeeded].sort(roastGroupOrder));
  /** "3 × 20 lb", with roast-ahead batches called out: "3 × 14.7 lb + 1 × 20 lb extra". */
  function batchText(planned:number, size:number, extra:number, extraSize:number): string {
    if (!extra) return `${planned} × ${formatWeight(size,units)}`;
    if (!planned) return `${extra} × ${formatWeight(extraSize,units)} extra`;
    if (Math.abs(size - extraSize) < 1e-9) return `${planned + extra} × ${formatWeight(size,units)} (${extra} extra)`;
    return `${planned} × ${formatWeight(size,units)} + ${extra} × ${formatWeight(extraSize,units)} extra`;
  }
  function batchSizes(c: GroupCalc): string {
    const t = batchText(c.plannedBatches, c.batchWeight, c.extraBatches, c.extraBatchSize);
    // Mixed sizes read as the full sum; otherwise the bold count already says how many.
    const mixed = c.extraBatches > 0 && c.plannedBatches > 0 && Math.abs(c.batchWeight - c.extraBatchSize) > 1e-9;
    return mixed ? `batches: ${t}` : t.replace(/^\d+ /, '');
  }
  const totalRoasts = $derived(batches.reduce((n,g)=>n+g.calc.batchesUp,0));
  const totalGreen = $derived(batches.reduce((n,g)=>n+g.calc.greenRoasted,0));
  const categories = [{type:'blend',label:'Blends'},{type:'single_origin',label:'Single origins'}] as const;
  /** Whole Bean first, then ground bags by name. */
  const grindOrder = (a:string|null,b:string|null) => a===b ? 0 : a===null ? -1 : b===null ? 1 : a.localeCompare(b);
  function handleBackdropClick(e:MouseEvent) {if(e.target === e.currentTarget) onClose();}
  function componentNote(c:ComponentCalc, groupLoss:number) {
    const parts=[c.fromLeftover>0 ? `${formatWeight(c.share,units,1)} share − ${formatWeight(c.fromLeftover,units,1)} leftover` : `${formatWeight(c.share,units,1)} share`];
    if (c.roastLossPct!==groupLoss) parts.push(`${c.roastLossPct}% loss`);
    return parts.join(' · ');
  }
</script>

<svelte:head>
  {@html `<style media="print">@page { @top-left { content: "BEAN LEDGER · PICK LIST"; font: bold 9pt monospace; border-bottom: 1px solid #111; } @top-right { content: "ROAST DATE ${printDate}"; font: 9pt monospace; border-bottom: 1px solid #111; } }</style>`}
</svelte:head>

<div class="modal-backdrop" onclick={handleBackdropClick}>
  <div class="modal print-root" role="dialog" aria-label="Pick List" aria-modal="true">
    <div class="modal-header no-print">
      <div><h2>Pick List</h2><p>{productionDate}</p></div>
      <div class="header-actions">
        <label>Within each coffee<select bind:value={pickSort}><option value="size">Largest bags first</option><option value="product">Product name</option></select></label>
        {#if list.bundles.length}<label class="bundle-toggle"><input type="checkbox" bind:checked={showBundlePacking}/> Show bundle packing</label>{/if}
        <button onclick={()=>window.print()}>Print</button><button class="close-button" onclick={onClose} aria-label="Close pick list">×</button>
      </div>
    </div>
    <div class="modal-body">
      <section class="print-section batch-section" aria-label="Batch Pick List">
        <header class="page-header"><strong>Bean Ledger · Pick List</strong><span>Roast date {productionDate}</span></header>
        <h3 class="section-heading"><span>Batches to roast</span><span>{totalRoasts} batches · {formatWeight(totalGreen,units)}</span></h3>
        {#if !batches.length}<p>No batches to roast.</p>{/if}
        {#each categories as category}
          {@const rows = batches.filter(g=>g.type===category.type)}
          {#if rows.length}
            <h4 class="category-heading"><span>{category.label}</span><span>{rows.reduce((n,g)=>n+g.calc.batchesUp,0)} batches · {formatWeight(rows.reduce((n,g)=>n+g.calc.greenRoasted,0),units)}</span></h4>
            {#each rows as group}
              {#if group.calc.blendMethod === 'post'}
                {@const comps = group.calc.components}
                <div class="post-blend" data-group={group.label}>
                  <div class="post-blend-head"><strong>{group.label}</strong><span class="method-tag">Post-roast</span><span class="post-blend-total">{formatWeight(group.calc.neededRoasted,units)} to blend{#if group.calc.scaledUpBy > 0} · scaled up {formatWeight(group.calc.scaledUpBy,units)}{/if}</span><div class="batch-amount"><b>{group.calc.batchesUp}</b><span>{group.calc.sizing === 'dynamic' ? `batches · ${formatWeight(group.calc.greenRoasted,units)}` : `× ${formatWeight(group.calc.batchWeight,units)}`}</span></div></div>
                  {#if group.calc.scaledUpBy > 0}<p class="scale-note">A component was under the smallest batch, so the whole blend scaled up. The extra {formatWeight(group.calc.scaledUpBy,units)} is ready-to-bag leftover.</p>{/if}
                  <div class="branch-row branch-labels" aria-hidden="true"><span></span><span>Component</span><span>Batches</span></div>
                  {#each comps as c, i}
                    <div class="branch-row">
                      <span class="branch" aria-hidden="true">{i === comps.length - 1 ? '└─' : '├─'}</span>
                      <div class="branch-name"><span class="checkbox" aria-hidden="true"></span><div>{c.name} <span class="muted">{c.pct}%</span><small>{componentNote(c, group.calc.roastLossPct)}</small></div></div>
                      <span class="branch-batches">{#if c.batchesUp > 0}{batchText(c.plannedBatches, c.batchSize, c.extraBatches, c.extraBatchSize)}{:else}<span class="muted">From leftover</span>{/if}</span>
                    </div>
                  {/each}
                  <div class="blend-step">
                    <div class="blend-step-head"><span class="checkbox" aria-hidden="true"></span><b>Blend after roasting</b><span class="muted">{formatWeight(group.calc.neededRoasted,units)} total</span></div>
                    <div class="mix-row mix-labels" aria-hidden="true"><span>Coffee</span><span>Today's roast</span><span>From leftover</span><span>Into blend</span></div>
                    {#each comps as c}
                      <div class="mix-row"><span>{c.name}</span><span>{formatWeight(c.neededRoasted,units)}</span><span class:muted={c.fromLeftover <= 0}>{c.fromLeftover > 0 ? formatWeight(c.fromLeftover,units) : '—'}</span><span>{formatWeight(c.share,units)}</span></div>
                    {/each}
                    <div class="mix-row mix-total"><span>Total</span><span>{formatWeight(comps.reduce((n,c)=>n+c.neededRoasted,0),units)}</span><span>{formatWeight(comps.reduce((n,c)=>n+c.fromLeftover,0),units)}</span><span>{formatWeight(group.calc.neededRoasted,units)}</span></div>
                  </div>
                </div>
              {:else if group.calc.scoops.length}
                <div class="scoop-group" data-group={group.label}>
                  <div class="batch-row"><span class="checkbox" aria-hidden="true"></span><strong>{group.label}</strong><span class="method-tag">Pre-roast</span><div class="batch-amount"><b>{group.calc.batchesUp}</b><span>{batchSizes(group.calc)}</span></div></div>
                  {#each group.calc.scoops as s, i}
                    <div class="scoop-row"><span class="branch" aria-hidden="true">{i === group.calc.scoops.length - 1 ? '└─' : '├─'}</span><span>{s.name} <span class="muted">{s.pct}%</span></span><span class="scoop-per">{formatWeight(s.perBatch,units)} <span class="muted">/ batch</span></span></div>
                  {/each}
                </div>
              {:else}
                <div class="batch-row"><span class="checkbox" aria-hidden="true"></span><strong>{group.label}</strong><div class="batch-amount"><b>{group.calc.batchesUp}</b><span>{batchSizes(group.calc)}</span></div></div>
              {/if}
            {/each}
          {/if}
        {/each}
      </section>

      <section class="print-section package-section" aria-label="Package Pick Lists">
        <header class="page-header"><strong>Bean Ledger · Pick List</strong><span>Roast date {productionDate}</span></header>
        <div class="size-summary">
          <h3 class="section-heading"><span>Package Size Summary</span><span>{list.totalQty} units</span></h3>
          <div class="size-grid">{#each list.sizes as size}<div class="size-card"><span class="size-label">{formatPackageSize(size.lbs,units)}</span><strong>{size.qty}</strong></div>{/each}</div>
        </div>
        {#if !list.groups.length}<p>No products to pick.</p>{/if}
        {#each categories as category}
          {@const categoryGroups = list.groups.filter(g=>g.type===category.type)}
          {#if categoryGroups.length}
            <h4 class="category-heading"><span>{category.label}</span><span>{formatWeight(categoryGroups.reduce((n,g)=>n+g.totalLbs,0),units)}</span></h4>
            {#each categoryGroups as group}
              <div class="group-section" data-group={group.label}>
                <h5 class="group-heading"><span>{group.label}</span><span>{formatWeight(group.totalLbs,units)}</span></h5>
                {#each [...group.items].sort((a,b)=>(pickSort==='size' ? b.lbs-a.lbs || a.name.localeCompare(b.name) : a.name.localeCompare(b.name)) || grindOrder(a.grind,b.grind)) as item}
                  <div class="pick-item"><span class="checkbox" aria-hidden="true"></span><span class="item-name">{item.name}<span class="item-grind" class:ground={!!item.grind}>{item.grind ?? 'Whole Bean'}</span>{#if item.fromShelf}<span class="item-shelf">Pull {item.fromShelf} from shelf</span>{/if}</span><strong class="item-qty">×{item.qty}{#if item.fromShelf}<small class="item-ordered">{item.ordered} ordered</small>{/if}</strong><span class="item-weight">{formatWeight(item.totalLbs,units)}</span></div>
                {/each}
              </div>
            {/each}
          {/if}
        {/each}
        <footer class="footer-summary"><span>{list.totalFromShelf ? 'To bag' : 'Total ordered'} · {list.totalQty} units across {list.productCount} products{#if list.totalFromShelf} · {list.totalFromShelf} from shelf{/if}</span><strong>{formatWeight(list.totalLbs,units)}</strong></footer>
      </section>

      {#if showBundlePacking && list.bundles.length}
        <section class="print-section bundle-section" aria-label="Bundle packing">
          <header class="page-header"><strong>Bean Ledger · Pick List</strong><span>Roast date {productionDate}</span></header>
          <h3 class="section-heading"><span>Bundles</span><span>{list.bundles.length} CSV lines · {list.bundles.reduce((n,p)=>n+p.snapshot.components.reduce((m,c)=>m+c.quantity,0),0)} bags</span></h3>
          <p class="bundle-help">These bags are already counted in the roast group totals. Each entry is one CSV line, not a shipping label.</p>
          {#each list.bundles as pack (pack.id)}
            <div class="bundle-pack">
              <h4 class="group-heading"><span>{pack.snapshot.name}</span><span>{pack.snapshot.source_quantity} {quantityWord(pack.snapshot.quantity_mode, pack.snapshot.source_quantity)}</span></h4>
              {#if pack.externalComponents}<p class="source-record">Some components use an external pick list; only the bags to pick here are shown.</p>{/if}<p class="source-record">CSV record {pack.snapshot.source_record}{pack.snapshot.cycle_start ? ` · lineup ${pack.snapshot.cycle_start}` : ''}{pack.filename ? ` · ${pack.filename}` : ''}</p>
              <ul class="bundle-items">{#each pack.snapshot.components as c}<li class="bundle-item"><span class="checkbox" aria-hidden="true"></span><span class="item-name">{c.name}</span><strong class="item-qty">×{c.quantity}</strong><span class="item-weight">{formatWeight(c.lbs*c.quantity,units)}</span></li>{/each}</ul>
            </div>
          {/each}
        </section>
      {/if}
    </div>
  </div>
</div>

<style>
  .modal-backdrop {position:fixed;inset:0;background:#000b;display:flex;align-items:center;justify-content:center;z-index:1000;padding:12px;}
  .modal {background:var(--bg-raised);color:var(--text);border:1px solid var(--border);width:min(900px,100%);max-height:92vh;display:flex;flex-direction:column;box-shadow: none;}
  .modal-header {display:flex;justify-content:space-between;align-items:center;gap:16px;padding:16px 20px;border-bottom:1px solid var(--border);flex-wrap:wrap;}
  h2 {font-size:18px;margin:0;} .modal-header p {font-size:12px;margin:4px 0 0;}
  .header-actions {display:flex;gap:12px;align-items:center;flex-wrap:wrap;font-size:12px;} label {display:flex;gap:6px;align-items:center;flex-wrap:wrap;}
  button,select {font:inherit;color:var(--text);background:var(--bg);border:1px solid var(--border);padding:8px;cursor:pointer;}
  .modal-body {overflow:auto;} .print-section {padding:28px;border-bottom:1px solid var(--border);font-family:var(--font-family,monospace);font-variant-numeric:tabular-nums;}
  .page-header,.section-heading,.category-heading,.group-heading {display:flex;justify-content:space-between;gap:12px;align-items:baseline;}
  .page-header {font-size:11px;text-transform:uppercase;letter-spacing:.12em;border-bottom:2px solid var(--text);padding-bottom:12px;margin-bottom:24px;}
  .section-heading,.category-heading {font-size:12px;text-transform:uppercase;letter-spacing:.12em;margin:22px 0 12px;}
  .section-heading span:last-child,.category-heading span:last-child {font-weight:400;color:var(--text-muted);white-space:nowrap;}
  .batch-row {display:flex;align-items:center;gap:12px;padding:10px 12px;border:1px solid var(--border);border-radius:0;margin-bottom:7px;break-inside:avoid;font-size:14px;}
  .batch-amount {display:flex;align-items:center;gap:10px;margin-left:auto;white-space:nowrap;font-size:12px;} .batch-amount b {font-size:20px;}
  .method-tag {font-size:10px;text-transform:uppercase;letter-spacing:.08em;color:var(--text-muted);font-weight:700;}
  .post-blend .batch-amount {margin-left:0;}
  .post-blend {border:2px solid var(--text);border-radius:0;margin-bottom:7px;break-inside:avoid;font-size:12px;}
  .post-blend-head {display:flex;align-items:center;gap:12px;padding:10px 12px;background:var(--bg-sunken);border-bottom:1px solid var(--border);font-size:14px;flex-wrap:wrap;}
  .post-blend-head .method-tag {color:var(--accent);} .post-blend-total {font-size:12px;color:var(--text-muted);margin-right:auto;}
  .scale-note {margin:0;padding:6px 12px;font-size:11px;color:var(--text-muted);border-bottom:1px solid var(--border);}
  .branch-row {display:grid;grid-template-columns:28px minmax(0,1fr) 130px;gap:8px;align-items:center;padding:7px 12px;}
  .branch-labels {padding-bottom:0;font-size:10px;text-transform:uppercase;letter-spacing:.08em;color:var(--text-muted);} .branch-labels span:last-child {text-align:right;}
  .branch,.muted {color:var(--text-muted);} .branch-name {display:flex;align-items:center;gap:10px;min-width:0;} .branch-name small {display:block;font-size:12px;color:var(--text-muted);}
  .branch-batches {text-align:right;white-space:nowrap;}
  .blend-step {margin:4px 12px 12px;padding:10px 12px;border:1px dashed var(--text-muted);font-size:12px;}
  .blend-step-head {display:flex;align-items:center;gap:10px;margin-bottom:8px;} .blend-step-head .muted {margin-left:auto;}
  .mix-row {display:grid;grid-template-columns:minmax(0,1fr) 110px 110px 100px;gap:8px;padding:5px 0 5px 22px;} .mix-row span:not(:first-child) {text-align:right;}
  .mix-labels {font-size:10px;text-transform:uppercase;letter-spacing:.08em;color:var(--text-muted);border-bottom:1px solid var(--border);padding-bottom:4px;}
  .mix-total {border-top:1px solid var(--border);}
  .scoop-group {margin-bottom:7px;break-inside:avoid;} .scoop-group .batch-row {margin-bottom:0;border-bottom-left-radius:0;border-bottom-right-radius:0;}
  .scoop-row {display:grid;grid-template-columns:28px minmax(0,1fr) 140px;gap:8px;align-items:center;padding:6px 12px;font-size:12px;border:1px solid var(--border);border-top:0;}
  .scoop-row:last-child {border-bottom-left-radius:0;border-bottom-right-radius:0;}
  .scoop-per {text-align:right;}
  .checkbox {display:inline-block;width:12px;height:12px;border:1.3px solid currentColor;border-radius:0;flex:0 0 12px;}
  .size-grid {display:flex;gap:8px;flex-wrap:wrap;} .size-card {flex:1;min-width:65px;padding:10px;border:1px solid var(--border);border-radius:0;display:flex;flex-direction:column;gap:5px;}
  .size-label {font-size:11px;text-transform:uppercase;color:var(--text-muted);} .size-card strong {font-size:23px;}
  .group-section,.bundle-pack {margin:16px 0 22px;break-inside:avoid;}
  .group-heading {font-size:12px;text-transform:uppercase;letter-spacing:.08em;border-bottom:2px solid var(--text);padding-bottom:6px;margin:0;}
  .group-section > .group-heading {font-size:13px;font-weight:800;border-top:2px solid var(--text);border-bottom:1px solid var(--border);padding:8px 0 6px;}
  .group-section > .pick-item {padding-left:10px;border-left:1px solid var(--border);margin-left:2px;}
  .item-shelf {display:block;font-size:11px;font-weight:700;color:var(--ok-text);}
  .item-ordered {display:block;font-size:10px;font-weight:400;color:var(--text-muted);text-align:right;}
  .item-grind {display:block;font-size:11px;color:var(--text-muted);} .item-grind.ground {color:var(--text);font-weight:700;}
  .pick-item,.bundle-item {display:flex;align-items:center;gap:10px;padding:6px 0;border-bottom:1px solid var(--border);font-size:12px;break-inside:avoid;}
  .item-name {flex:1;min-width:0;overflow-wrap:anywhere;} .item-qty {min-width:30px;text-align:right;white-space:nowrap;} .item-weight {min-width:75px;text-align:right;color:var(--text-muted);white-space:nowrap;}
  .footer-summary {display:flex;align-items:center;justify-content:space-between;gap:15px;border:2px solid var(--text);border-radius:0;padding:15px;margin-top:24px;font-size:12px;text-transform:uppercase;break-inside:avoid;}
  .footer-summary strong {font-size:22px;white-space:nowrap;text-transform:none;}
  .bundle-help,.source-record {font-size:12px;line-height:1.5;} .source-record {color:var(--text-muted);margin:5px 0;} .bundle-items {padding:0;margin:0;list-style:none;}
  @media(max-width:600px) {.print-section {padding:16px;} .page-header {flex-wrap:wrap;} .section-heading,.category-heading {flex-wrap:wrap;} .footer-summary {flex-wrap:wrap;} .item-weight {min-width:60px;} .pick-item,.bundle-item {gap:6px;font-size:11px;}}
  @media print {
    @page {size:letter; margin:.7in .5in .5in; @bottom-right {content:"Page " counter(page) " / " counter(pages);font:9pt monospace;}}
    :global(body:has(.print-root) *:not(:has(.print-root)):not(.print-root):not(.print-root *)) {display:none !important;}
    :global(body:has(.print-root)), :global(body:has(.print-root) *:has(.print-root)) {position:static !important;display:block !important;margin:0 !important;padding:0 !important;height:auto !important;max-height:none !important;overflow:visible !important;background:white !important;}
    .print-root {display:block;width:auto;max-height:none;border:0;box-shadow:none;background:white;color:black;--text:#111;--text-muted:#444;--border:#bbb;}
    .no-print {display:none !important;} .modal-body {display:block;overflow:visible;}
    .print-section {padding:0;border:0;font-size:10pt;}
    .batch-section {break-after:page;} .bundle-section {break-before:page;}
    .page-header {display:none;}
    .section-heading,.category-heading {font-size:10pt;break-after:avoid;} .group-heading {font-size:9pt;break-after:avoid;}
    .size-summary {break-inside:avoid;break-after:avoid;} .batch-row {padding:8px 10px;font-size:10pt;} .batch-amount b {font-size:19pt;}
    .pick-item,.bundle-item {font-size:9pt;padding:5px 0;} .post-blend-head {background:none;} .mix-row {font-size:9pt;} .group-section,.bundle-pack {margin:14px 0 18px;}
    .footer-summary {font-size:9pt;} .footer-summary strong {font-size:18pt;}
  }
</style>
