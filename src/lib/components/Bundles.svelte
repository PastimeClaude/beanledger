<script lang="ts">
  import { localToday } from '$lib/packaging-runout';
  import ProductPicker from './ProductPicker.svelte';
  import { onMount } from 'svelte';
  import { bundleLineName, quantityWord, cycleLabel, latestLineups, lineupWindow, planningWindows, type Bundle, type BundleRevision } from '$lib/bundles';
  import type { Product, RoastGroup } from '$lib/types';
  import { formatPackageSize } from '$lib/calc';
  import { units } from '$lib/stores/units';

  let bundles = $state<Bundle[]>([]);
  let products = $state<Product[]>([]);
  let groups = $state<RoastGroup[]>([]);
  let today = $state(localToday());
  let sizeFilter = $state('all');
  let current = $state('');
  let next = $state('');
  let selected = $state('');
  let window = $state<string>('current');
  let dateFrom = $state('');
  let dateTo = $state('');
  let slots = $state<{product_id:string;quantity:number}[]>([]);
  let baseRevision = $state<string|null>(null);
  /** The three cycles a rotating bundle can run on. */
  const CADENCES = [
    { key: 'w1', label: 'Weekly', interval: 1, unit: 'weeks' },
    { key: 'w2', label: 'Every 2 weeks', interval: 2, unit: 'weeks' },
    { key: 'm1', label: 'Monthly', interval: 1, unit: 'months' }
  ] as const;
  type CadenceKey = typeof CADENCES[number]['key'];
  type Draft = { name:string; line:string; slots:number; mode:'fixed'|'rotating'; qty:'bags'|'packs'; cadence:CadenceKey|''; start:string };
  /** Slot limits: a bags bundle holds at most 5, a groups bundle 20. The picker offers 1 to 5 either way. */
  const SLOT_CHOICES = [1,2,3,4,5];
  const maxSlots = (qty: 'bags'|'packs') => qty==='bags' ? 5 : 20;
  let editor = $state<null|'new'|'edit'>(null);
  let draft = $state<Draft>({ name:'', line:'', slots:1, mode:'rotating', qty:'bags', cadence:'w2', start:localToday() });
  let adjustDates = $state(false);
  let error = $state('');
  let message = $state('');
  let busy = $state(false);
  let ready = $state(false);
  // Archived bundles live in their own folder, like archived products and groups.
  let folder = $state<'active'|'archived'>('active');
  let confirmDelete = $state(false);
  const visibleBundles = $derived(bundles.filter(b => b.active === (folder === 'active')));
  const archivedCount = $derived(bundles.filter(b => !b.active).length);
  const bundle = $derived(visibleBundles.find(b=>b.id===selected));
  /** Order lines ever imported through a bundle. Any at all blocks delete. */
  const importedTotal = (b: Bundle) => b.revisions.reduce((n, r) => n + (r.imported_lines ?? 0), 0);
  function openFolder(next: 'active'|'archived') {
    folder = next; message = ''; error = '';
    selected = bundles.find(b => b.active === (next === 'active'))?.id ?? '';
    window = 'current'; resetSlots();
  }
  const date = $derived(window==='current' ? current : window==='next' ? next : window);
  const revision = $derived(bundle?.revisions.find(r => r.cycle_start === (bundle.contents_mode === 'fixed' ? null : date)));
  const lineups = $derived(bundle ? latestLineups(bundle).sort((a,b) => lineupWindow(b).from.localeCompare(lineupWindow(a).from)) : []);
  const pastLineups = $derived(lineups.filter(r => lineupWindow(r).to < today));
  const available = $derived(products.filter(p=>p.active && groups.some(g=>g.id===p.group_id && g.active && (bundle?.contents_mode!=='rotating' || g.type==='single_origin'))));
  const sizes = $derived([...new Set(available.map(p => p.lbs))].sort((a,b) => a-b));
  const filteredProducts = $derived(available.filter(p => sizeFilter === 'all' || p.lbs === Number(sizeFilter)));
  function alreadySelected(p:Product, index:number) {
    return slots.some((s,i) => i !== index && (s.product_id === p.id ||
      (bundle?.contents_mode === 'rotating' && products.find(other => other.id === s.product_id)?.group_id === p.group_id)));
  }
  function selectionHistory(p:Product) {
    if (!bundle) return 'Not selected before';
    const history = latestLineups(bundle).filter(r => r.components.some(c => c.group_id === p.group_id));
    const last = history.map(lineupWindow).filter(r => r.from < dateFrom).sort((a,b) => b.from.localeCompare(a.from))[0];
    return `${history.length} saved lineup${history.length === 1 ? '' : 's'}${last ? ` · last ${last.from}` : ''}`;
  }
  function retainedSelections(index:number) {
    if (!bundle) return [];
    const counts = new Map<string,{name:string;lines:number;bags:number}>();
    for (const r of bundle.revisions.filter(r => r.cycle_start === (bundle.contents_mode === 'fixed' ? null : date))) {
      for (const usage of r.imported_slots ?? []) {
        if (usage.slot !== index + 1 || usage.product_id === slots[index]?.product_id) continue;
        const previous = counts.get(usage.product_id) ?? {name:usage.name,lines:0,bags:0};
        previous.lines += usage.line_count; previous.bags += usage.bag_count;
        counts.set(usage.product_id,previous);
      }
    }
    return [...counts.values()];
  }
  const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const md = (d:string) => `${MONTHS[Number(d.slice(5,7))-1]} ${Number(d.slice(8,10))}`;
  const longDate = (d:string) => `${md(d)}, ${d.slice(0,4)}`;
  const span = (from:string, to:string) => from.slice(0,7)===to.slice(0,7) ? `${md(from)}–${Number(to.slice(8,10))}` : `${md(from)} – ${md(to)}`;
  function cadenceOf(b: Pick<Bundle,'schedule_interval'|'schedule_unit'>): CadenceKey | '' {
    return CADENCES.find(c => c.interval === b.schedule_interval && c.unit === b.schedule_unit)?.key ?? '';
  }
  function cadenceLabel(b: Bundle) {
    if (b.contents_mode !== 'rotating') return 'Fixed';
    const known = CADENCES.find(c => c.key === cadenceOf(b));
    if (known) return known.label;
    return b.schedule_start ? `Every ${b.schedule_interval} ${b.schedule_unit}` : 'Half-month (legacy)';
  }
  const slotCount = (b: Bundle) => (b.contents_mode==='fixed' ? b.revisions.find(r=>r.cycle_start===null) : latestLineups(b)[0])?.components.length ?? 0;
  function listSummary(b: Bundle) {
    const n = slotCount(b);
    return `${cadenceLabel(b)} · ${n ? `${n} slot${n===1?'':'s'}` : 'no lineup yet'} · ${quantityWord(b.quantity_mode)}`;
  }
  const summaryLine = $derived(bundle ? [
    bundle.contents_mode==='rotating'
      ? `Rotating, ${cadenceLabel(bundle).toLowerCase()}${bundle.schedule_start ? `, started ${longDate(bundle.schedule_start)}` : ''}`
      : 'Fixed contents',
    `${slots.length} slot${slots.length===1?'':'s'}`,
    `qty means ${quantityWord(bundle.quantity_mode)}`,
    `matches order line “${bundleLineName(bundle)}”`
  ].join(' · ') : '');
  const planning = $derived(bundle && bundle.contents_mode==='rotating' ? planningWindows(bundle,today) : null);
  const viewingSaved = $derived(!!bundle && bundle.contents_mode==='rotating' && window!=='current' && window!=='next');
  const scopeOf = (i:number) => bundle?.quantity_mode==='packs' ? 'Every group' : i===0 ? 'Every order' : `Qty ${i+1}+`;
  function lastUsed(id:string) {
    if(!bundle) return '';
    const group=products.find(p=>p.id===id)?.group_id;
    const last=latestLineups(bundle).map(r=>({r,w:lineupWindow(r)})).filter(x=>x.w.from<dateFrom && x.r.components.some(c=>c.group_id===group)).sort((a,b)=>b.w.from.localeCompare(a.w.from))[0];
    return last ? `Used ${span(last.w.from,last.w.to)}` : 'Not used before';
  }
  function openNew() {
    draft = { name:'', line:'', slots:1, mode:'rotating', qty:'bags', cadence:'w2', start:today };
    editor='new'; error='';
  }
  function openEdit() {
    if(!bundle) return;
    draft = { name:bundle.name, line:bundleLineName(bundle), slots:bundle.slot_count ?? 1, mode:bundle.contents_mode, qty:bundle.quantity_mode, cadence:bundle.contents_mode==='rotating' ? (cadenceOf(bundle) || '') : '', start:bundle.schedule_start ?? today };
    editor='edit'; error='';
  }
  const draftReady = $derived(!!draft.name.trim() && !!draft.line.trim() && (draft.mode!=='rotating' || ((!!draft.cadence && !!draft.start) || (editor==='edit' && !draft.cadence))));
  async function submitEditor() {
    if(!draftReady) return;
    const cadence = CADENCES.find(c=>c.key===draft.cadence);
    const schedule = draft.mode==='rotating' && cadence ? {schedule_start:draft.start,schedule_interval:cadence.interval,schedule_unit:cadence.unit} : {};
    const wasNew = editor==='new';
    busy=true; error='';
    try {
      if (editor==='new') {
        const created=await api('/api/bundles',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:draft.name.trim(),order_line_name:draft.line.trim(),slot_count:draft.slots,contents_mode:draft.mode,quantity_mode:draft.qty,...schedule})});
        selected=created.id;
      } else if (bundle) {
        const changes: Record<string,unknown> = {id:bundle.id};
        if (draft.name.trim()!==bundle.name) changes.name=draft.name.trim();
        if (draft.line.trim()!==bundleLineName(bundle)) changes.order_line_name=draft.line.trim();
        if (draft.slots!==(bundle.slot_count ?? 1)) changes.slot_count=draft.slots;
        const sameSchedule = bundle.schedule_start===draft.start && cadenceOf(bundle)===draft.cadence;
        if (bundle.contents_mode==='rotating' && cadence && !sameSchedule) Object.assign(changes,schedule);
        if (Object.keys(changes).length>1) await api('/api/bundles',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(changes)});
      }
      editor=null; window='current'; await load();
      message = wasNew ? 'Bundle created. Fill the slots, then save the lineup.' : 'Bundle saved. Lineups already saved and orders already imported are unchanged.';
    } catch(e) { error=e instanceof Error?e.message:'Could not save bundle'; }
    finally { busy=false; }
  }
  function onEditorKey(e: KeyboardEvent) {
    if (e.key!=='Escape') return;
    if (confirmDelete) { e.stopPropagation(); confirmDelete=false; }
    else if (editor) { e.stopPropagation(); editor=null; }
  }
  const imported = $derived(bundle?.revisions.filter(r=>r.cycle_start===(bundle.contents_mode==='fixed'?null:date)).reduce((n,r)=>n+r.imported_lines,0)??0);

  async function api(url:string, options?:RequestInit) {
    const response = await fetch(url,options);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error??'Request failed');
    return data;
  }
  async function load() {
    const [data,p,g] = await Promise.all([api('/api/bundles?today='+localToday()),api('/api/products'),api('/api/groups')]);
    bundles=data.bundles; today=data.today ?? today; products=p; groups=g;
    if (!bundles.some(b=>b.id===selected && b.active===(folder==='active'))) selected=bundles.find(b=>b.active===(folder==='active'))?.id??'';
    resetSlots(); ready=true; error='';
  }
  function resetSlots() {
    const chosen=bundles.find(b=>b.id===selected);
    adjustDates=false;
    const planning=planningWindows(chosen,today);
    current=planning.current.key; next=planning.next.key;
    const key=window==='current'?current:window==='next'?next:window;
    const defaults=window==='current'?planning.current:window==='next'?planning.next:null;
    const rev=chosen?.revisions.find(r=>r.cycle_start===(chosen.contents_mode==='fixed'?null:key));
    dateFrom=rev?.date_from ?? defaults?.from ?? key;
    dateTo=rev?.date_to ?? defaults?.to ?? cycleLabel(dateFrom).slice(-10);
    baseRevision=rev?.id??null;
    slots=rev ? rev.components.map(c=>({product_id:c.product_id,quantity:c.quantity})) : Array.from({length:chosen?.slot_count ?? 1},()=>({product_id:'',quantity:1}));
    message='';
  }
  async function save() {
    if(!bundle) return;
    busy=true; error='';
    try {
      await api('/api/bundles',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:bundle.id,cycle_start:date,date_from:dateFrom,date_to:dateTo,base_revision_id:baseRevision,components:slots})});
      if (bundle.contents_mode === 'rotating') window=date;
      await load(); message='Contents saved. Existing imported orders are unchanged.';
    } catch(e) {error=e instanceof Error?e.message:'Could not save contents';}
    finally {busy=false;}
  }
  async function archive() {
    if(!bundle) return;
    const restoring = !bundle.active;
    const name = bundle.name;
    busy=true; error=''; confirmDelete=false;
    try {
      await api('/api/bundles',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:bundle.id,active:restoring})});
      selected=''; await load();
      message = restoring ? `${name} restored to Active.` : `${name} archived. It stays in reports and you'll find it under Archived.`;
    }
    catch(e){error=e instanceof Error?e.message:'Could not update bundle';}
    finally{busy=false;}
  }
  /** Refresh import counts before choosing which delete dialog to show, so a
   *  bundle imported in another tab is never offered for deletion. */
  async function openDelete() {
    error='';
    try { const data=await api('/api/bundles'); bundles=data.bundles; } catch { /* keep what we have */ }
    confirmDelete=true;
  }
  async function deleteBundle() {
    if(!bundle) return;
    const name = bundle.name;
    busy=true; error='';
    try {
      await api(`/api/bundles?id=${encodeURIComponent(bundle.id)}`,{method:'DELETE'});
      confirmDelete=false; selected=''; await load();
      message=`${name} deleted.`;
    }
    catch(e){error=e instanceof Error?e.message:'Could not delete bundle'; confirmDelete=false; await load().catch(()=>{});}
    finally{busy=false;}
  }
  function recentUse(id:string) {
    if(!bundle || bundle.contents_mode!=='rotating') return '';
    const group=products.find(p=>p.id===id)?.group_id;
    const past=latestLineups(bundle).filter(r=>lineupWindow(r).from < dateFrom);
    const cycles=past.sort((a,b)=>lineupWindow(b).from.localeCompare(lineupWindow(a).from)).slice(0,2).map(r=>r.cycle_start);
    const last=past.filter(r=>cycles.includes(r.cycle_start)).find(r=>r.components.some(c=>c.group_id===group));
    return last ? `Recently selected in ${historyLabel(last)}` : '';
  }
  function historyLabel(r:BundleRevision) {
    if (!r.cycle_start) return 'Fixed contents';
    const w=lineupWindow(r);
    return `${span(w.from,w.to)}, ${w.to.slice(0,4)}`;
  }
  onMount(()=>{load().catch(e=>{error=e.message;});});
</script>

<svelte:window onkeydown={onEditorKey} />

<section aria-label="Bundles" class="bundles">
  {#if error && !editor}<div class="alert" role="alert"><span>{error}</span><button class="link" onclick={()=>load().catch(e=>error=e.message)} disabled={busy}>Reload bundles</button></div>{/if}
  {#if !ready && !error}<p class="muted">Loading bundles…</p>{/if}
  {#if ready}
  <div class="layout">
    <aside class="list" aria-label="Bundle list">
      <div class="list-head"><h3>Bundles</h3><button class="primary" onclick={openNew} disabled={busy}>+ New bundle</button></div>
      <div class="folder-tabs" role="group" aria-label="Bundle folders">
        <button aria-pressed={folder==='active'} onclick={()=>openFolder('active')} disabled={busy}>Active</button>
        <button aria-pressed={folder==='archived'} onclick={()=>openFolder('archived')} disabled={busy}>Archived{archivedCount ? ` (${archivedCount})` : ''}</button>
      </div>
      {#if folder==='archived'}<p class="muted small">Archived bundles stay in reports. New order lines that match one are flagged on the roast day.</p>
      {:else}<p class="muted small">A bundle is any order line that splits into several coffees. Subscriptions and sampler packs both live here.</p>{/if}
      {#each visibleBundles as b (b.id)}
        <button class="bundle-card" class:on={b.id===selected} aria-pressed={b.id===selected} onclick={()=>{selected=b.id;window='current';message='';resetSlots();}} disabled={busy}>
          <b>{b.name}</b>
          <span>{listSummary(b)}</span>
        </button>
      {:else}
        <p class="muted small">{folder==='archived' ? 'No archived bundles.' : 'No active bundles.'}</p>
      {/each}
    </aside>

    <div class="detail">
      {#if message}<p class="status" role="status">{message}</p>{/if}
      {#if bundle}
        <header class="detail-head">
          <div>
            <p class="kicker">Bundle{!bundle.active?' · archived':''}</p>
            <h3>{bundle.name}</h3>
            <p class="muted small">{summaryLine}</p>
          </div>
          <div class="head-actions">
            {#if bundle.active}<button onclick={openEdit} disabled={busy}>Edit bundle</button>{/if}
            <button onclick={archive} disabled={busy}>{bundle.active?'Archive bundle':'Restore bundle'}</button>
            <button class="danger" onclick={openDelete} disabled={busy}>Delete bundle</button>
          </div>
        </header>

        {#if bundle.contents_mode==='rotating' && planning}
          <div class="cycle-bar">
            <div class="cycle-tabs" role="group" aria-label="Lineup cycle">
              <button class:on={window==='current'} aria-pressed={window==='current'} onclick={()=>{window='current';resetSlots();}} disabled={busy}>Current · {span(planning.current.from,planning.current.to)}</button>
              <button class:on={window==='next'} aria-pressed={window==='next'} onclick={()=>{window='next';resetSlots();}} disabled={busy}>Next · {span(planning.next.from,planning.next.to)}</button>
            </div>
            {#if lineups.length}<label class="inline">Saved lineup<select value={lineups.some(r=>r.cycle_start===date)?date:''} onchange={(e)=>{window=e.currentTarget.value;resetSlots();}} disabled={busy}>
              <option value="" disabled>Choose…</option>{#each lineups as r}<option value={r.cycle_start!}>{historyLabel(r)}</option>{/each}
            </select></label>{/if}
          </div>
          {#if viewingSaved}<p class="note">Viewing the saved lineup for {span(dateFrom,dateTo)}. <button class="link" onclick={()=>{window='current';resetSlots();}}>Back to current</button></p>{/if}
          <p class="muted small">{slots.every(s=>s.product_id) ? 'Edit any slot any time. Orders already imported keep the coffee they were assigned.' : 'Empty slots show up as unmatched when orders import.'} You can plan one cycle ahead, no further.</p>
          <details class="adjust" bind:open={adjustDates}>
            <summary>Adjust dates for this lineup · {span(dateFrom,dateTo)}</summary>
            <div class="date-range"><label>Lineup start date<input type="date" bind:value={dateFrom} disabled={busy}/></label><label>Lineup end date<input type="date" bind:value={dateTo} disabled={busy}/></label></div>
            <p class="muted small">Dates follow the production date and can't overlap another lineup. Saving keeps earlier imports as they were.</p>
          </details>
        {:else}
          <p class="note">Fixed contents. Every order gets these coffees until you change them. Orders already imported keep what they were assigned.</p>
        {/if}

        {#if imported}<p class="note">{imported} imported order line{imported===1?'':'s'} already use this {bundle.contents_mode==='fixed'?'bundle':'lineup'}. Changes apply to new imports only.</p>{/if}
        {#if !revision}<p class="muted small">No contents saved yet. Imports for this {bundle.contents_mode==='fixed'?'bundle':'cycle'} are blocked until you save a complete lineup.</p>{/if}

        <div class="lineup-head">
          <h4>{bundle.contents_mode === 'fixed' ? 'Group contents' : 'Lineup'}</h4>
          <label class="inline">Filter by bag size<select bind:value={sizeFilter} disabled={busy}><option value="all">All bag sizes</option>
            {#each sizes as lbs}<option value={String(lbs)}>{formatPackageSize(lbs,$units)}</option>{/each}
          </select></label>
        </div>
        <div class="slots">
          {#each slots as slot,i}
            {@const retained = retainedSelections(i)}
            {@const recent = slot.product_id ? recentUse(slot.product_id) : ''}
            <div class="slot" class:empty={!slot.product_id}>
              <div class="slot-head"><b>Slot {i+1}</b><span class="tag">{scopeOf(i)}</span>
                <button class="icon" onclick={()=>slots=slots.filter((_,index)=>index!==i)} disabled={busy || slots.length===1} aria-label="Remove slot {i+1}" title="Remove slot">×</button></div>
              <ProductPicker products={filteredProducts} {groups} bind:value={slot.product_id} label={`Slot ${i+1}`} hideLabel disabled={busy} disabledIds={filteredProducts.filter(p=>alreadySelected(p,i)).map(p=>p.id)}/>
              {#if bundle.quantity_mode==='packs'}<label class="inline">Bags per group<input type="number" min="1" max="1000" step="1" bind:value={slot.quantity} disabled={busy}/></label>{/if}
              {#if slot.product_id}
                <p class="slot-meta">{lastUsed(slot.product_id)}{#if recent}<span class="tag warn" title={recent}>Recent</span>{/if}</p>
                <button class="link" onclick={()=>slot.product_id=''} disabled={busy}>Clear slot</button>
              {:else}
                <p class="slot-meta warn-text">Flags on import until filled</p>
              {/if}
              {#each retained as r}<p class="changed">Changed. {r.lines} imported order{r.lines===1?'':'s'} keep {r.name} ({r.bags} bag{r.bags===1?'':'s'}).</p>{/each}
            </div>
          {/each}
        </div>
        <div class="actions">
          <button class="dashed" onclick={()=>slots=[...slots,{product_id:'',quantity:1}]} disabled={busy || slots.length>=maxSlots(bundle.quantity_mode)}>+ Add slot</button>
          <button class="primary" onclick={save} disabled={busy || !bundle.active || slots.some(s=>!s.product_id)}>Save contents</button>
        </div>
        {#if bundle.quantity_mode==='bags'}<p class="muted small">Order quantity is the number of bags: qty 2 fills slots 1 and 2. Each order needs its own CSV line. Quantities above the slot count are flagged, never wrapped. A bags bundle holds up to 5 slots.</p>{:else}<p class="muted small">Every group gets all {slots.length} slots. Order quantity multiplies each one.</p>{/if}

        {#if bundle.contents_mode === 'rotating'}
          <h4>Past lineups</h4>
          {#if !pastLineups.length}<p class="muted small">No past lineups yet. Each lineup lands here when its window ends.</p>{:else}
            <div class="past">
              {#each pastLineups as r}
                <div class="past-row">
                  <div><b>{historyLabel(r)}</b><span class="tag">Past</span></div>
                  <ol>{#each r.components as c}<li>{c.name}</li>{/each}</ol>
                  <div class="past-side"><span class="muted small">{bundle.revisions.filter(o=>o.cycle_start===r.cycle_start).reduce((n,o)=>n+o.imported_lines,0)} imported lines</span>
                    <button class="link" onclick={()=>{window=r.cycle_start!;resetSlots();}} disabled={busy}>View lineup</button></div>
                </div>
              {/each}
            </div>
          {/if}
        {/if}

        <details class="more"><summary>Imported coffee history</summary>
          {#if bundle.imported_usage?.length}
            <div class="table"><table><thead><tr><th>Coffee / product</th><th>Bags imported</th><th>Last production date</th></tr></thead>
              <tbody>{#each bundle.imported_usage as usage}<tr><td>{usage.name}</td><td>{usage.bag_count}</td><td>{usage.last_production_date}</td></tr>{/each}</tbody>
            </table></div>
          {:else}<p class="muted small">No bundle bags imported yet.</p>{/if}
        </details>
        <details class="more"><summary>Saved revisions</summary>
          <p class="muted small">Every save keeps the one before it. Counts are imported order lines, not shipment confirmation.</p>
          {#if !bundle.revisions.length}<p class="muted small">No saved lineups yet.</p>{/if}
          {#each bundle.revisions as r}
            <details class="rev"><summary>{historyLabel(r)} · {r.imported_lines} imported line(s) · saved {new Date(r.created_at).toLocaleString()}</summary>
              <ol>{#each r.components as c}<li>{c.name} · {formatPackageSize(c.lbs,$units)} × {c.quantity}</li>{/each}</ol>
            </details>
          {/each}
        </details>
      {:else if folder==='archived'}
        <p class="muted small">Nothing archived. Archive a bundle to take it off the active list without losing its history.</p>
      {:else if !bundles.length}
        <div class="empty-state"><p>No bundles yet. Create one for each subscription or sampler line that comes in on your orders.</p><button class="primary" onclick={openNew}>+ New bundle</button></div>
      {/if}
    </div>
  </div>
  {/if}

  {#if confirmDelete && bundle}
    {@const used = importedTotal(bundle)}
    {@const lineupCount = new Set(bundle.revisions.map(r=>r.cycle_start ?? 'fixed')).size}
    <div class="scrim" role="presentation" onclick={(e)=>{ if(e.target===e.currentTarget) confirmDelete=false; }}>
      <div class="dialog" role="alertdialog" aria-modal="true" aria-labelledby="delete-bundle-title" aria-describedby="delete-bundle-body">
        <div class="dialog-head"><h3 id="delete-bundle-title">{used ? "Can't delete this bundle" : 'Delete bundle?'}</h3><button class="icon" aria-label="Close" onclick={()=>confirmDelete=false}>×</button></div>
        <div class="dialog-body">
          {#if used}
            <p id="delete-bundle-body">This bundle is on past roast days, so it can't be deleted. Archive it to take it off the active list. It stays in reports and its order lines keep their history.</p>
          {:else}
            <p id="delete-bundle-body">Are you sure you want to delete this bundle? Deleting will remove the bundle from any historical reporting data. To maintain this bundle in historical reporting choose archive instead.</p>
          {/if}
          <div class="impact">
            <b>{bundle.name}</b>
            <span>{lineupCount} saved lineup{lineupCount===1?'':'s'}</span>
            <span>{used ? `${used} imported order line${used===1?'':'s'}` : 'Never imported onto a roast day'}</span>
          </div>
          <div class="dialog-foot">
            <button type="button" onclick={()=>confirmDelete=false}>Cancel</button>
            {#if bundle.active}<button type="button" class={used ? 'primary' : ''} onclick={archive} disabled={busy}>{used ? 'Archive bundle' : 'Archive instead'}</button>{/if}
            {#if !used}<button type="button" class="danger-fill" onclick={deleteBundle} disabled={busy}>Delete bundle</button>{/if}
          </div>
        </div>
      </div>
    </div>
  {/if}

  {#if editor}
    <div class="scrim" role="presentation" onclick={(e)=>{ if(e.target===e.currentTarget) editor=null; }}>
      <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="bundle-editor-title">
        <div class="dialog-head"><h3 id="bundle-editor-title">{editor==='new'?'New bundle':'Edit bundle'}</h3><button class="icon" aria-label="Close" onclick={()=>editor=null}>×</button></div>
        <form class="dialog-body" onsubmit={(e)=>{e.preventDefault();submitEditor();}}>
          {#if error}<p class="alert" role="alert">{error}</p>{/if}
          <label>Bundle name<input required maxlength="200" bind:value={draft.name} placeholder="What your team calls it" /><span class="hint">Shows on the roast plan, pick list and reports.</span></label>
          <label>Order line name<input required maxlength="200" bind:value={draft.line} placeholder="Exactly as it appears on the order" /><span class="hint">Imports match on this. Capitals and extra spaces don't matter.</span></label>
          <fieldset><legend>Contents</legend>
            {#if editor==='new'}
              <div class="seg"><button type="button" aria-pressed={draft.mode==='rotating'} onclick={()=>draft.mode='rotating'}>Rotating</button><button type="button" aria-pressed={draft.mode==='fixed'} onclick={()=>draft.mode='fixed'}>Fixed</button></div>
            {:else}<p class="muted small">{draft.mode==='rotating'?'Rotating':'Fixed'}. Create a new bundle to change this.</p>{/if}
          </fieldset>
          {#if draft.mode==='rotating'}
            <fieldset><legend>How long does each cycle last?</legend>
              <div class="chips">{#each CADENCES as c}<button type="button" aria-pressed={draft.cadence===c.key} onclick={()=>draft.cadence=c.key}>{c.label}</button>{/each}</div>
              {#if editor==='edit' && bundle && !cadenceOf(bundle)}<p class="muted small">Now: {cadenceLabel(bundle)}. Pick one to change it.</p>{/if}
            </fieldset>
            <label>First cycle starts<input type="date" required bind:value={draft.start} disabled={editor==='edit' && !draft.cadence} /></label>
          {/if}
          <fieldset><legend>Order qty means</legend>
            {#if editor==='new'}
              <div class="seg"><button type="button" aria-pressed={draft.qty==='bags'} onclick={()=>draft.qty='bags'}>Bags</button><button type="button" aria-pressed={draft.qty==='packs'} onclick={()=>draft.qty='packs'}>Groups</button></div>
              <p class="muted small">{draft.qty==='bags'?'Qty 2 fills slots 1 and 2.':'Every group gets every slot.'}</p>
            {:else}<p class="muted small">{draft.qty==='bags'?'Bags':'Groups'}. Create a new bundle to change this.</p>{/if}
          </fieldset>
          <fieldset class="slot-count"><legend>{draft.qty==='bags'?'Bags per order':'Coffees per group'}</legend>
            <div class="count-seg">{#each SLOT_CHOICES as n}<button type="button" aria-pressed={draft.slots===n} aria-label="{n} {draft.qty==='bags' ? (n===1?'bag':'bags') : (n===1?'coffee':'coffees')}" onclick={()=>draft.slots=n}>{n}</button>{/each}</div>
            <p class="muted small">{editor==='edit' ? `New lineups start with ${draft.slots} slot${draft.slots===1?'':'s'}. Saved lineups keep theirs.` : draft.slots===1 ? 'Starts with 1 slot.' : `Starts with ${draft.slots} slots.${draft.qty==='bags' ? ` An order for qty ${draft.slots} gets one bag of each.` : ''}`}</p>
          </fieldset>
          {#if editor==='edit'}<p class="muted small">Saved lineups and imported orders keep their dates and coffees. New cycles follow these settings.</p>{/if}
          <div class="dialog-foot"><button type="button" onclick={()=>editor=null}>Cancel</button><button class="primary" disabled={busy || !draftReady}>{editor==='new'?'Create bundle':'Save changes'}</button></div>
        </form>
      </div>
    </div>
  {/if}
</section>

<style>
  .bundles { color: var(--text); line-height: 1.5; font-size: 13px; }
  .layout { display: grid; grid-template-columns: minmax(200px, 260px) minmax(0, 1fr); gap: 24px; align-items: start; }
  @media (max-width: 760px) { .layout { grid-template-columns: minmax(0, 1fr); } }
  h3 { margin: 0; font-size: 16px; } h4 { margin: 20px 0 8px; font-size: 13px; text-transform: uppercase; letter-spacing: .08em; }
  p { margin: 0; } .muted { color: var(--text-muted); } .small { font-size: 12px; }
  .kicker { font-size: 10px; text-transform: uppercase; letter-spacing: .12em; color: var(--text-muted); margin-bottom: 4px; }
  button, input, select { font: inherit; font-size: 13px; color: var(--text); background: var(--bg-raised); border: 1px solid var(--border); border-radius: 0; padding: 8px 12px; min-height: 40px; max-width: 100%; }
  button { cursor: pointer; } button:hover:not(:disabled) { border-color: var(--text); } button:disabled { opacity: .5; cursor: not-allowed; }
  button.primary { background: var(--accent); border-color: var(--accent); color: var(--text-inverse); font-weight: 700; }
  button.primary:hover:not(:disabled) { background: var(--accent-hover); border-color: var(--accent-hover); }
  button.dashed { border-style: dashed; border-color: var(--text-muted); background: none; }
  button.link { border: 0; background: none; padding: 0; min-height: 0; color: var(--accent); text-decoration: underline; font-size: 12px; justify-self: start; }
  button.icon { border: 0; background: none; min-height: 32px; width: 32px; padding: 0; font-size: 16px; color: var(--text-muted); }
  label { display: flex; flex-direction: column; gap: 5px; font-size: 11px; text-transform: uppercase; letter-spacing: .06em; color: var(--text-muted); min-width: 0; }
  label input, label select { text-transform: none; letter-spacing: 0; color: var(--text); }
  label.inline { flex-direction: row; align-items: center; gap: 8px; }

  .list { display: flex; flex-direction: column; gap: 8px; }
  .folder-tabs { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); border: 1px solid var(--text); }
  .folder-tabs button { border: 0; min-height: 36px; background: var(--bg-raised); }
  .folder-tabs button + button { border-left: 1px solid var(--text); }
  .folder-tabs button[aria-pressed='true'] { background: var(--text); color: var(--bg); }
  button.danger { border-color: var(--danger); color: var(--danger); }
  button.danger-fill { border-color: var(--danger); background: var(--danger); color: var(--text-inverse); font-weight: 700; }
  .impact { display: flex; flex-direction: column; gap: 4px; padding: 10px 12px; border: 1px solid var(--border); font-size: 12px; }
  .list-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
  .bundle-card { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; text-align: left; padding: 12px 14px; background: none; }
  .bundle-card span { font-size: 11px; color: var(--text-muted); }
  .bundle-card.on { border: 2px solid var(--text); background: var(--bg-raised); padding: 11px 13px; }

  .detail { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
  .detail-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; flex-wrap: wrap; padding-bottom: 12px; border-bottom: 2px solid var(--text); }
  .head-actions { display: flex; gap: 8px; flex-wrap: wrap; }
  .status { padding: 8px 12px; border: 1px solid var(--border); background: var(--bg-sunken); font-size: 12px; }
  .alert { display: flex; gap: 12px; align-items: center; padding: 8px 12px; border: 1px solid var(--danger); color: var(--danger); background: var(--danger-bg); font-size: 12px; }
  .note { padding: 8px 12px; background: var(--bg-sunken); font-size: 12px; }

  .cycle-bar { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
  .cycle-tabs { display: flex; border: 1px solid var(--text); }
  .cycle-tabs button { border: 0; background: var(--bg-raised); min-height: 40px; }
  .cycle-tabs button + button { border-left: 1px solid var(--text); }
  .cycle-tabs button.on { background: var(--text); color: var(--bg); }
  .adjust { border: 1px solid var(--border); padding: 8px 12px; font-size: 12px; } .adjust summary { cursor: pointer; }
  .date-range { display: flex; flex-wrap: wrap; gap: 12px; margin: 10px 0 8px; }

  .lineup-head { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
  .lineup-head h4 { margin: 8px 0 0; }
  .slots { display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(min(100%, 240px), 1fr)); }
  .slot { display: grid; gap: 8px; align-content: start; padding: 12px; border: 1px solid var(--border); background: var(--bg-raised); }
  .slot.empty { border-style: dashed; }
  .slot-head { display: flex; align-items: center; gap: 8px; } .slot-head .icon { margin-left: auto; }
  .tag { display: inline-block; padding: 2px 6px; border: 1px solid var(--border); font-size: 10px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--text-muted); }
  .tag.warn { border-color: var(--accent); color: var(--accent); margin-left: 8px; }
  .slot-meta { font-size: 11px; color: var(--text-muted); } .warn-text { color: var(--danger); }
  .changed { font-size: 11px; padding: 6px 8px; background: var(--bg-sunken); }
  .slot input[type=number] { width: 90px; }
  .actions { display: flex; gap: 10px; flex-wrap: wrap; }

  .past { border: 1px solid var(--border); background: var(--bg-raised); }
  .past-row { display: grid; grid-template-columns: 170px minmax(0, 1fr) auto; gap: 12px; padding: 10px 12px; border-bottom: 1px solid var(--border); align-items: start; font-size: 12px; }
  .past-row:last-child { border-bottom: 0; }
  .past-row .tag { margin-left: 8px; } .past-row ol { margin: 0; padding-left: 18px; }
  .past-side { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; }
  @media (max-width: 600px) { .past-row { grid-template-columns: minmax(0, 1fr); } .past-side { align-items: flex-start; } }
  .more { border-top: 1px solid var(--border); padding-top: 10px; } .more summary, .rev summary { cursor: pointer; font-size: 12px; }
  .rev { margin: 6px 0; font-size: 12px; } .rev ol { margin: 4px 0; }
  .table { overflow-x: auto; } table { width: 100%; border-collapse: collapse; font-size: 12px; margin-top: 8px; } th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--border); }
  .empty-state { display: flex; flex-direction: column; gap: 12px; align-items: flex-start; padding: 24px; border: 1px dashed var(--border); }

  .scrim { position: fixed; inset: 0; z-index: 900; background: rgba(0,0,0,.5); display: grid; place-items: center; padding: 16px; }
  .dialog { width: min(520px, 100%); max-height: calc(100vh - 32px); overflow-y: auto; background: var(--bg-raised); border: 1px solid var(--text); }
  .dialog-head { display: flex; justify-content: space-between; align-items: center; padding: 12px 16px; border-bottom: 1px solid var(--border); }
  .dialog-body { display: flex; flex-direction: column; gap: 16px; padding: 16px; }
  fieldset { border: 0; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 6px; }
  legend { font-size: 11px; text-transform: uppercase; letter-spacing: .06em; color: var(--text-muted); padding: 0; margin-bottom: 6px; }
  .seg { display: grid; grid-template-columns: 1fr 1fr; border: 1px solid var(--text); }
  .seg button { border: 0; } .seg button + button { border-left: 1px solid var(--text); }
  .seg button[aria-pressed='true'], .chips button[aria-pressed='true'] { background: var(--text); color: var(--bg); }
  .chips { display: flex; gap: 8px; flex-wrap: wrap; } .chips button { border-color: var(--text); }
  .count-seg { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); border: 1px solid var(--text); }
  .count-seg button { border: 0; min-height: 44px; font-weight: 700; font-size: 15px; }
  .count-seg button + button { border-left: 1px solid var(--text); }
  .count-seg button[aria-pressed='true'] { background: var(--text); color: var(--bg); }
  .hint { font-size: 12px; color: var(--text-muted); text-transform: none; letter-spacing: 0; }
  .dialog-foot { display: flex; justify-content: flex-end; gap: 8px; padding-top: 12px; border-top: 1px solid var(--border); }
</style>
