<script lang="ts">
  import { localToday } from '$lib/packaging-runout';
  import './workspace-actions.css';
  import { onMount } from 'svelte';
  import type { RoastGroup, Product, Order, CsvFormat } from '$lib/types';
  import { STARTER_GRINDS, WHOLE_BEAN } from '$lib/csv/grind';
  import { batchSizeMap, calcGroup, type BatchSize, formatPackageSize, formatWeight, parseWeight, toUnits, unitLabel } from '$lib/calc';
  import { units } from '$lib/stores/units';
  import { componentLeftovers, leftoverKey, splitLeftoverKey } from '$lib/blends';
  import { plannerInputs } from '$lib/planner-inputs';
  import { applyShelf, shelfMap, type ShelfItem } from '$lib/shelf';
  import CsvImport from './CsvImport.svelte';
  import ImportHistory from './ImportHistory.svelte';
  import PickList from './PickList.svelte';
  import Reports from './Reports.svelte';
  import Catalog from './Catalog.svelte';
  import Settings from './Settings.svelte';
  import LeftoverConfirmModal from './LeftoverConfirmModal.svelte';
  import ProductPicker from './ProductPicker.svelte';
  import CompletionOrders from './CompletionOrders.svelte';
  import Packaging from './Packaging.svelte';

  interface Props {
    initialDate?: string;
  }

  let { initialDate = localToday() }: Props = $props();

  let groups = $state<RoastGroup[]>([]);
  let products = $state<Product[]>([]);
  let orders = $state<Order[]>([]);
  let leftovers = $state<Record<string, number>>({});
  // Bags bagged at the end of the last roast day. They fill matching orders first.
  let shelf = $state<Record<string, number>>({});
  // A failed read is not an empty shelf: it would roast bags already bagged.
  let shelfError = $state('');
  let shelfLoading = $state(false);
  // True until the latest shelf read has come back and been parsed. Until
  // then the plan doesn't know which bags are on hand, so Finish waits.
  let shelfPending = $state(true);
  /** Parse a shelf response. Writes nothing, so a stale read can be dropped after parsing. */
  async function parseShelf(res: Response | null): Promise<ShelfItem[] | null> {
    const data = res?.ok ? await res.json().catch(() => null) : null;
    return Array.isArray(data) ? (data as ShelfItem[]) : null;
  }
  async function retryShelf() {
    shelfLoading = true;
    try { await loadShelf(); }
    finally { shelfLoading = false; }
  }
  let batchOverrides = $state<Record<string, BatchSize>>({});
  let selectedProductId = $state('');
  let qty = $state(1);
  // Manual adds can be ground. '' is Whole Bean.
  let manualGrind = $state('');
  let manualError = $state('');
  let addingManual = $state(false);
  let formatGrinds = $state<string[]>([]);
  const grindChoices = $derived([...new Set([
    ...formatGrinds,
    ...orders.map((o) => o.grind).filter((g): g is string => !!g),
    ...Object.keys(STARTER_GRINDS)
  ])].filter((g) => g !== WHOLE_BEAN).sort());
  async function openManualAdd() {
    manualError = ''; manualGrind = ''; qty = 1;
    showManualAddModal = true;
    try {
      const res = await fetch('/api/csv-formats');
      if (res.ok) {
        const formats: CsvFormat[] = await res.json();
        formatGrinds = formats.flatMap((f) => Object.keys(f.config.grind?.words ?? {}));
      }
    } catch { /* the starter list is enough */ }
  }

  let productionDate = $state(initialDate);
  let sortBy = $state<'type' | 'label' | 'batch_type' | 'needed'>('type');
  let importHistory: any;
  let dayStatus = $state<'active' | 'scheduled' | 'completed' | null>(null);

  // Modal states
  let showPickList = $state(false);
  let showReports = $state(false);
  let showCatalog = $state(false);
  let showSettings = $state(false);
  let showPackaging = $state(false);
  let showLeftoverConfirm = $state(false);
  let showManualAddModal = $state(false);
  const selectedProduct = $derived(products.find(p=>p.id===selectedProductId) ?? null);
  let expandedGroups = $state<Set<string>>(new Set());
  /** Extra batches to roast ahead, keyed by leftoverKey(group, component). */
  let extras = $state<Record<string, number>>({});
  let extraError = $state('');
  let extrasSaving = $state(0);

  let planLoading = $state(true);
  let planReady = $state(false);
  let planError = $state('');
  const unavailable = $derived(planLoading || !!planError);
  // The plan stays on screen while it refreshes, but not after a failed read.
  const planShown = $derived(planReady && !planError);
  let loadVersion = 0;
  let shelfVersion = 0;
  // A refresh's read may predate a save, so it must not overwrite a field
  // whose write is still in flight, or one whose write started or settled
  // after the refresh began. Each write takes a number when it starts and
  // another when it settles, and a refresh notes the number when it starts.
  let editSeq = 0;
  const editedAt: Record<string, number> = {};
  const writesInFlight: Record<string, number> = {};
  function beginWrite(field: string) {
    writesInFlight[field] = (writesInFlight[field] ?? 0) + 1;
    editedAt[field] = ++editSeq;
  }
  function endWrite(field: string) {
    writesInFlight[field] = Math.max(0, (writesInFlight[field] ?? 0) - 1);
    editedAt[field] = ++editSeq;
  }
  function keepNewerEdits(fresh: Record<string, number>, current: Record<string, number>, since: number, prefix: string) {
    for (const [field, seq] of Object.entries(editedAt)) {
      if (!field.startsWith(prefix)) continue;
      if (seq <= since && !writesInFlight[field]) continue;
      const key = field.slice(prefix.length);
      if (key in current) fresh[key] = current[key]; else delete fresh[key];
    }
    return fresh;
  }

  onMount(() => { void loadData(); });

  async function loadData() {
    await Promise.all([loadInputs(), loadShelf()]);
  }

  /**
   * The six inputs the plan is calculated from. A failed or malformed read
   * blocks the plan until a complete retry. On a refresh the last good plan
   * stays on screen with its actions disabled, and it's hidden on failure.
   */
  async function loadInputs() {
    const version = ++loadVersion;
    const since = editSeq;
    planLoading = true;
    planError = '';
    try {
      const [nextGroups, nextProducts, nextOrders, opening, batches, overrides] = await plannerInputs(productionDate);
      if (version !== loadVersion) return;
      groups = nextGroups;
      products = nextProducts;
      orders = nextOrders;
      leftovers = keepNewerEdits(Object.fromEntries(opening.map(l => [leftoverKey(l.group_id, l.component_id), l.lbs])), leftovers, since, 'leftover:');
      extras = keepNewerEdits(Object.fromEntries(batches.map(x => [leftoverKey(x.group_id, x.component_id || undefined), x.extra])), extras, since, 'extra:');
      batchOverrides = batchSizeMap(overrides);
      planReady = true;
      importHistory?.refresh();
    } catch (err) {
      if (version === loadVersion) planError = err instanceof Error ? err.message : 'Could not load the roast plan.';
    } finally {
      if (version === loadVersion) {
        await loadProductionDayStatus();
        if (version === loadVersion) planLoading = false;
      }
    }
  }

  /** The shelf has its own error and retry, separate from the other inputs. */
  async function loadShelf() {
    const version = ++shelfVersion;
    shelfPending = true;
    const res = await fetch(`/api/shelf?date=${productionDate}`).catch(() => null);
    const data = await parseShelf(res);
    // Only the latest read, once its body is parsed, may touch the shelf,
    // its error or the pending flag. An older body that arrives late is dropped.
    if (version !== shelfVersion) return;
    if (data) {
      shelf = shelfMap(data);
      shelfError = '';
    } else {
      shelfError = 'Could not read the shelf bags for this day, so roast numbers may be too high. Retry before finishing the day.';
    }
    shelfPending = false;
  }

  async function loadProductionDayStatus() {
    try {
      const res = await fetch('/api/production-days');
      const data = await res.json();
      const currentDay = data.days?.find((d: any) => d.production_date === productionDate);
      dayStatus = currentDay?.status || null;
    } catch (err) {
      console.error('Failed to load production day status:', err);
      dayStatus = null;
    }
  }

  // A finished day is read-only until it's reopened.
  const dayLocked = $derived(dayStatus === 'completed');
  let reopening = $state(false);
  /** Reopen as the active day, or as scheduled when another day is active. */
  async function reopenDay() {
    if (!confirm('Reopen this roast day? Its packaging usage is put back until you finish it again.')) return;
    reopening = true;
    try {
      for (const status of ['active', 'scheduled']) {
        const res = await fetch(`/api/production-days/${productionDate}`, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status })
        });
        if (res.ok) break;
        if (!(res.status === 409 && status === 'active')) { alert((await res.json().catch(() => ({}))).error || 'Could not reopen the day.'); break; }
      }
      await loadProductionDayStatus();
      await loadData();
    } finally {
      reopening = false;
    }
  }

  async function markAsActive() {
    try {
      const res = await fetch(`/api/production-days/${productionDate}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'active' })
      });

      if (res.ok) {
        await loadProductionDayStatus();
      } else {
        const data = await res.json();
        if (res.status === 409) {
          alert(`Cannot mark as active: ${data.error}`);
        } else {
          alert(data.error || 'Failed to mark day as active');
        }
      }
    } catch (err) {
      console.error('Failed to mark day as active:', err);
      alert('Network error while updating roast day');
    }
  }

  function finishRoastDay() {
    if (finishBlocked) return;
    showLeftoverConfirm = true;
  }

  async function confirmFinishRoastDay(closing: Record<string, number>, bagged: Record<string, number> = {}) {
    showLeftoverConfirm = false;
    if (finishBlocked) return;

    try {
      // Completing the day makes the server commit packaging usage and
      // record the day's snapshot from database state.
      const res = await fetch(`/api/production-days/${productionDate}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        // The leftovers confirmed on the finish dialog, keyed as leftoverKey.
        body: JSON.stringify({ status: 'completed', leftovers: closing, bagged })
      });

      if (res.ok) {
        await loadProductionDayStatus();
      } else {
        const data = await res.json();
        alert(data.error || 'Failed to finish roast day');
      }
    } catch (err) {
      console.error('Failed to finish roast day:', err);
      alert('Network error while finishing roast day');
    }
  }

  const activeProducts = $derived(
    products.filter((p) => p.active && groups.some((g) => g.id === p.group_id && g.active))
  );

  // Shelf bags fill orders first, so only the rest is roasted.
  const shelfFill = $derived(applyShelf(orders, shelf));
  const shelfLbsByGroup = $derived.by(() => {
    const out: Record<string, number> = {};
    for (const [key, qty] of Object.entries(shelfFill.used)) {
      const product = products.find((p) => p.id === key.slice(0, key.indexOf('|')));
      if (product) out[product.group_id] = (out[product.group_id] ?? 0) + qty * Number(product.lbs);
    }
    return out;
  });

  // Archived groups never appear in roast requirements, whatever their
  // leftover or orders.
  const plan = $derived(
    groups.filter((g) => g.active).map((g) => ({
      ...g,
      calc: calcGroup(g, shelfFill.orders, products, leftovers[g.id] ?? 0, batchOverrides, componentLeftovers(g.id, leftovers), extrasFor(g.id))
    })).sort((a, b) => {
      switch (sortBy) {
        case 'type':
          return a.type.localeCompare(b.type) || a.label.localeCompare(b.label);
        case 'label':
          return a.label.localeCompare(b.label);
        case 'batch_type':
          return a.batch_type.localeCompare(b.batch_type) || a.label.localeCompare(b.label);
        case 'needed':
          return b.calc.needed - a.calc.needed;
        default:
          return 0;
      }
    })
  );

  // A post-roast blend covered entirely by component leftovers roasts nothing
  // but still needs blending, so it stays on the pick list.
  const roastNeeded = $derived(plan.filter((g) => g.calc.needed > 0 || g.calc.extraBatches > 0 || (g.calc.blendMethod === 'post' && g.calc.neededRoasted > 0)));

  // Order lines from bundles archived after import. They still roast, but
  // the roaster should know the bundle is no longer active.
  const archivedBundleLines = $derived.by(() => {
    const byBundle = new Map<string, number>();
    for (const o of orders) {
      if (!o.bundle_archived) continue;
      const name = o.bundle_snapshot?.name ?? 'Archived bundle';
      byBundle.set(name, (byBundle.get(name) ?? 0) + 1);
    }
    return [...byBundle].map(([name, count]) => ({ name, count }));
  });

  const ordersByGroup = $derived(
    groups.reduce((acc, group) => {
      const groupOrders = orders
        .map(order => {
          const product = products.find(p => p.id === order.product_id);
          return product && product.group_id === group.id ? { order, product } : null;
        })
        .filter(Boolean) as Array<{ order: Order; product: Product }>;
      acc[group.id] = groupOrders;
      return acc;
    }, {} as Record<string, Array<{ order: Order; product: Product }>>)
  );

  function toggleGroup(groupId: string) {
    const newExpanded = new Set(expandedGroups);
    if (newExpanded.has(groupId)) {
      newExpanded.delete(groupId);
    } else {
      newExpanded.add(groupId);
    }
    expandedGroups = newExpanded;
  }

  async function deleteOrder(orderId: string) {
    if (!confirm('Remove this order?')) return;

    try {
      const res = await fetch(`/api/orders?id=${encodeURIComponent(orderId)}`, {
        method: 'DELETE'
      });

      if (!res.ok) {
        const err = await res.json();
        alert(err.error || 'Failed to delete order');
        return;
      }

      await loadData();
    } catch (err) {
      console.error('Delete order error:', err);
      alert('Failed to delete order');
    }
  }

  /**
   * A manual add joins the day's manual line for the same product and grind.
   * The server does the adding, so the count is right even if the page is
   * stale, and imported lines stay separate.
   */
  async function addOrder(product: Product): Promise<boolean> {
    manualError = '';
    addingManual = true;
    try {
      const res = await fetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ product_id: product.id, qty, production_date: productionDate, grind: manualGrind || null, merge: true })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { manualError = data.error || 'Could not add that product.'; return false; }
      const { merged: _merged, ...saved } = data as Order & { merged?: boolean };
      orders = orders.some((o) => o.id === saved.id)
        ? orders.map((o) => (o.id === saved.id ? { ...o, qty: saved.qty } : o))
        : [saved, ...orders];
      selectedProductId = '';
      return true;
    } catch {
      manualError = 'The connection dropped. Check the roast requirements before adding again.';
      await loadData();
      return false;
    } finally {
      addingManual = false;
    }
  }

  /** calcGroup wants extras by group id, or by component id for post-roast. */
  function extrasFor(groupId: string): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [key, n] of Object.entries(extras)) {
      const { group_id, component_id } = splitLeftoverKey(key);
      if (group_id === groupId) out[component_id || groupId] = n;
    }
    return out;
  }

  const extrasLocked = $derived(dayStatus === null || dayStatus === 'completed');

  // One writer per field. A click while a write is out only records the
  // count wanted, and the writer sends it once the earlier write settles, so
  // replies can't land out of order. Fields stay independent.
  const extraWanted: Record<string, number> = {};
  // The count the server is known to hold, for rolling back a rejection.
  const extraConfirmed: Record<string, number> = {};
  const extraWriting: Record<string, boolean> = {};
  // Fields whose last write may or may not have landed and couldn't be read
  // back. They hold Finish until a check succeeds.
  let extraUnknown = $state<Record<string, { groupId: string; componentId?: string }>>({});
  const extrasUnsettled = $derived(extrasSaving > 0 || Object.keys(extraUnknown).length > 0);

  function showExtra(key: string, n: number) {
    extras = n ? { ...extras, [key]: n } : Object.fromEntries(Object.entries(extras).filter(([k]) => k !== key));
  }

  /** Read back one field's saved count. Returns null if the read fails. */
  async function readExtra(groupId: string, componentId?: string): Promise<number | null> {
    const key = leftoverKey(groupId, componentId);
    const res = await fetch(`/api/extra-batches?date=${productionDate}`).catch(() => null);
    const rows = res?.ok ? await res.json().catch(() => null) : null;
    if (!Array.isArray(rows)) return null;
    const row = rows.find((x: { group_id: string; component_id?: string | null }) => leftoverKey(x.group_id, x.component_id || undefined) === key);
    return Number(row?.extra ?? 0);
  }

  function setExtra(groupId: string, value: number, componentId?: string) {
    const key = leftoverKey(groupId, componentId);
    const next = Math.max(0, Math.min(50, value));
    extraError = '';
    // With no write out and nothing in doubt, what's on screen is what's saved.
    if (!extraWriting[key] && !(key in extraUnknown)) extraConfirmed[key] = extras[key] ?? 0;
    extraWanted[key] = next;
    showExtra(key, next);
    if (!extraWriting[key]) void writeExtra(groupId, componentId);
  }

  async function writeExtra(groupId: string, componentId?: string) {
    const key = leftoverKey(groupId, componentId);
    const field = 'extra:' + key;
    extraWriting[key] = true;
    beginWrite(field);
    extrasSaving++;
    // If the last outcome was in doubt, a rejection has to read back instead.
    let known = !(key in extraUnknown);
    delete extraUnknown[key];
    let confirmed = extraConfirmed[key] ?? 0;
    try {
      while (true) {
        const target = extraWanted[key];
        let res: Response | null;
        try {
          res = await fetch('/api/extra-batches', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ production_date: productionDate, group_id: groupId, component_id: componentId, extra: target })
          });
        } catch {
          res = null;
        }
        if (res?.ok) {
          confirmed = target;
          known = true;
        } else if (res && res.status < 500) {
          // A definite rejection: nothing was saved. Put back the saved count.
          extraError = (await res.json().catch(() => ({}))).error || 'Could not save the extra batches.';
          if (!known) {
            const saved = await readExtra(groupId, componentId);
            if (saved === null) {
              extraUnknown[key] = { groupId, componentId };
              break;
            }
            confirmed = saved;
          }
          extraWanted[key] = confirmed;
          showExtra(key, confirmed);
          if (res.status === 409) void loadData();
          break;
        } else {
          // No response, or a server error: the save may have landed. Ask.
          const saved = await readExtra(groupId, componentId);
          if (saved === null) {
            extraUnknown[key] = { groupId, componentId };
            extraError = 'Could not tell whether the extra batches saved, so Finish stays held. Check again when you are back online.';
            break;
          }
          confirmed = saved;
          known = true;
          if (extraWanted[key] === target) {
            // Show what the server has. If it didn't take, say so.
            extraWanted[key] = saved;
            showExtra(key, saved);
            if (saved !== target) extraError = 'Could not save the extra batches.';
            break;
          }
        }
        // A newer click came in while this write was out. Send that next.
        if (extraWanted[key] === confirmed) break;
      }
    } finally {
      extraConfirmed[key] = confirmed;
      extraWriting[key] = false;
      endWrite(field);
      extrasSaving--;
    }
  }

  async function checkExtra(key: string) {
    const f = extraUnknown[key];
    if (!f) return;
    const saved = await readExtra(f.groupId, f.componentId);
    // A newer click on this field cleared or replaced the doubt while the
    // read was out. Its writer owns the field now, so drop this answer.
    if (saved === null || extraUnknown[key] !== f) return;
    delete extraUnknown[key];
    extraConfirmed[key] = saved;
    extraWanted[key] = saved;
    showExtra(key, saved);
    editedAt['extra:' + key] = ++editSeq;
    if (!Object.keys(extraUnknown).length) extraError = '';
  }

  // unknown: the save may or may not have landed (no response, or a server
  // error), so the saved amount has to be read back before it's trusted.
  type CarryEdit = { value: number; error: string; unknown?: boolean; checking?: boolean };
  let edits = $state<Record<string, CarryEdit>>({});
  const hasEdits = $derived(Object.keys(edits).length > 0);
  /** Finish needs the latest plan inputs and shelf, both read successfully, and no unsaved carryover. */
  const finishBlocked = $derived(unavailable || shelfPending || !!shelfError || hasEdits || extrasUnsettled);
  let leftoverError = $state('');

  /**
   * Save a carryover edit. Until it saves it stays out of the totals and
   * Finish waits. A failed save offers Retry or Discard. A 409 means another
   * session finished the day, so a retry could never work: drop the edit,
   * show the saved value and the reason, and reload the day locked.
   */
  async function updateLeftover(groupId: string, value: number, componentId?: string) {
    const key = leftoverKey(groupId, componentId);
    // Serialize writes to this input. Other coffees can still save independently.
    if (edits[key] && !edits[key].error) return;
    edits[key] = { value, error: '' };
    // A refresh that starts or lands while this is in flight keeps whatever this save decides.
    const field = 'leftover:' + key;
    beginWrite(field);
    leftoverError = '';
    let res: Response | null;
    try {
      res = await fetch('/api/leftovers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ group_id: groupId, component_id: componentId, lbs: value, date: productionDate })
      });
    } catch {
      res = null;
    }
    if (res?.ok) {
      leftovers[key] = value;
      delete edits[key];
      endWrite(field);
      return;
    }
    const data = res ? await res.json().catch(() => ({})) : {};
    // Settled either way. A 409 reload below starts after this, so it reads the server as is.
    endWrite(field);
    if (res?.status === 409) {
      delete edits[key];
      leftoverError = data.error || 'This roast day is finished. Reopen it to change the carryover.';
      await loadProductionDayStatus();
      await loadData();
      return;
    }
    const unknown = !res || res.status >= 500;
    edits[key] = {
      value,
      unknown,
      error: !res ? 'Could not verify this save. Check your connection.' : (data.error || 'Could not save carryover.')
    };
  }

  /**
   * Give up on a failed edit and go back to the saved amount. When the save's
   * outcome is unknown the server may already hold the new amount, so read
   * it back first: Finish stays held until that read succeeds.
   */
  async function discardEdit(key: string) {
    const edit = edits[key];
    if (!edit) return;
    if (!edit.unknown) {
      delete edits[key];
      return;
    }
    edits[key] = { ...edit, checking: true, error: '' };
    // Read back the stored (proxied) value so the identity checks below hold.
    const checking = edits[key];
    try {
      const res = await fetch(`/api/leftovers?date=${productionDate}`);
      const rows = res.ok ? await res.json() : null;
      if (!Array.isArray(rows)) throw new Error();
      // A newer edit to this field owns it now.
      if (edits[key] !== checking) return;
      // Only this field is reconciled. Other fields may have saved since
      // this read started, so the older response must not touch them.
      const row = rows.find((l: { group_id: string; component_id?: string | null }) => leftoverKey(l.group_id, l.component_id ?? undefined) === key);
      leftovers[key] = Number(row?.lbs ?? 0);
      editedAt['leftover:' + key] = ++editSeq;
      delete edits[key];
    } catch {
      if (edits[key] !== checking) return;
      edits[key] = { ...edit, checking: false, error: 'Could not check what was saved, so Finish stays held. Check again when you are back online.' };
    }
  }

  function formatProductionDate(dateStr: string) {
    const [year, month, day] = dateStr.split('-').map(Number);
    const date = new Date(year, month - 1, day);
    return date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  }

</script>

{#snippet carryInput(groupId: string, label: string, componentId?: string)}
  {@const key = leftoverKey(groupId, componentId)}
  {@const edit = edits[key]}
  <input aria-label="{label} leftover ({unitLabel($units)})" type="number" step="0.01"
    class="leftover-input" class:component-leftover={!!componentId}
    disabled={dayLocked || (!!edit && !edit.error)}
    value={toUnits(edit?.value ?? leftovers[key] ?? 0, $units).toFixed(2)}
    onchange={(e) => {
      const lbs = parseWeight(e.currentTarget.value, $units);
      if (Number.isFinite(lbs)) updateLeftover(groupId, lbs, componentId);
      else e.currentTarget.value = toUnits(edit?.value ?? leftovers[key] ?? 0, $units).toFixed(2);
    }}
    onwheel={(e) => e.currentTarget.blur()} />
  {#if edit?.error}
    <small role="alert">{edit.error} Plan uses the last saved amount.
      <button onclick={() => updateLeftover(groupId, edit.value, componentId)}>Retry</button>
      <button onclick={() => discardEdit(key)}>{edit.unknown ? 'Discard and check saved' : 'Discard'}</button>
    </small>
  {:else if edit?.checking}<small role="status">Checking the saved amount…</small>
  {:else if edit}<small role="status">Saving…</small>{/if}
{/snippet}

<svelte:head><title>Roast plan · {formatProductionDate(productionDate)} · Bean Ledger</title></svelte:head>

{#snippet batchStepper(groupId: string, label: string, planned: number, extra: number, componentId?: string)}
  {#if extrasLocked}
    {planned + extra}{#if extra > 0}<small class="extra-note">{planned} planned · +{extra} extra</small>{/if}
  {:else}
    <div class="stepper" role="group" aria-label="{label} batches">
      <button type="button" aria-label="Remove an extra batch of {label}" disabled={extra === 0} onclick={() => setExtra(groupId, extra - 1, componentId)}>−</button>
      <output aria-live="polite">{planned + extra}</output>
      <button type="button" aria-label="Add an extra batch of {label}" onclick={() => setExtra(groupId, extra + 1, componentId)}>+</button>
    </div>
    <small class="extra-note" class:on={extra > 0}>{extra > 0 ? `${planned} planned · +${extra} extra` : planned ? `${planned} planned` : 'none needed'}</small>
  {/if}
{/snippet}

<div class="planner">
  <header class="header">
    <div class="title">
      <p class="kicker">Roast plan</p>
      <h1>{formatProductionDate(productionDate)}</h1>
    </div>
    <div class="header-actions">
      <div class="workspace-actions" role="group" aria-label="Workspace tools">
      <button class="action-button" class:open={showPickList} aria-haspopup="dialog"
        disabled={unavailable || orders.length === 0}
        onclick={() => showPickList = true}
      >
        Pick List
      </button>
      <button class="action-button" disabled={unavailable} class:open={showReports} aria-haspopup="dialog" onclick={() => showReports = true}>
        Reports
      </button>
      <button class="action-button" class:open={showCatalog} aria-haspopup="dialog" onclick={() => showCatalog = true}>
        Catalog
      </button>
      <button class="action-button" class:open={showSettings} aria-haspopup="dialog" onclick={() => showSettings = true}>
        Settings
      </button>
      <button class="action-button" class:open={showPackaging} aria-haspopup="dialog" onclick={() => showPackaging = true}>
        Packaging
      </button>
      </div>
    </div>
  </header>
  <div class="day-bar">
    <a href="/" class="back-link">← All roast days</a>
    <div class="day-actions">
      {#if dayStatus}
        <span class="status-badge status-{dayStatus}">{dayStatus.toUpperCase()}</span>
      {/if}
      {#if dayStatus === 'scheduled'}
        <button class="active-button" onclick={markAsActive}>Mark as Active</button>
      {/if}
      {#if dayStatus === 'active' || dayStatus === 'scheduled'}
        <button class="finish-button" onclick={finishRoastDay} disabled={finishBlocked} title={shelfError ? 'Load the shelf bags first' : planError ? 'Load the roast plan first' : hasEdits ? 'Save or discard carryover edits first' : extrasUnsettled ? 'Saving extra batches' : finishBlocked ? 'Still loading' : undefined}>Finish Roast Day</button>
      {/if}
      {#if dayLocked}
        <button class="active-button" onclick={reopenDay} disabled={reopening}>{reopening ? 'Reopening…' : 'Reopen Day'}</button>
      {/if}
    </div>
  </div>

  {#if planError}
    <p role="alert" class="extra-error">{planError} <button onclick={() => loadInputs()} disabled={planLoading}>Retry</button></p>
  {:else if planLoading && !planReady}
    <p role="status">Loading roast plan…</p>
  {/if}
  {#if shelfPending && !shelfError && planReady}
    <p role="status">Reading the shelf bags…</p>
  {/if}
  {#if shelfError}
    <div class="shelf-error" role="alert">{shelfError} <button type="button" onclick={retryShelf} disabled={shelfLoading}>{shelfLoading ? 'Retrying…' : 'Retry'}</button></div>
  {/if}
  {#if leftoverError}
    <div class="shelf-error leftover-error" role="alert">{leftoverError}</div>
  {/if}
  {#if dayLocked}
    <div class="locked-flag" role="status">This roast day is finished. Its orders, imports and the carryover it started with are locked. Reopen the day to change them.</div>
  {/if}

  {#if planShown && archivedBundleLines.length}
    <div class="archived-flag" role="status">
      <span class="flag-tag">Archived bundle</span>
      <span>{archivedBundleLines.reduce((n, b) => n + b.count, 0)} order line{archivedBundleLines.reduce((n, b) => n + b.count, 0) === 1 ? '' : 's'} on this roast day came from {archivedBundleLines.map((b) => b.name).join(', ')}, which {archivedBundleLines.length === 1 ? 'is' : 'are'} archived. Expand a flagged coffee to review them.</span>
    </div>
  {/if}

  {#if dayStatus === 'completed'}<CompletionOrders date={productionDate} />{/if}
  {#if !dayLocked}<CsvImport productionDate={productionDate} onImportComplete={loadData} />{/if}
  <ImportHistory bind:this={importHistory} productionDate={productionDate} onDelete={loadData} locked={dayLocked} />

  <div class="search-and-sort">
    <button class="add-manual-btn" onclick={openManualAdd} disabled={unavailable || dayLocked} title={dayLocked ? 'Reopen the day to add products' : undefined}>
      + Add Manual Product
    </button>
    <div class="sort-control">
      <select bind:value={sortBy}>
        <option value="type">Sort: Type</option>
        <option value="label">Sort: Name</option>
        <option value="batch_type">Sort: Batch Type</option>
        <option value="needed">Sort: Amount Needed</option>
      </select>
    </div>
  </div>

  {#if extraError || Object.keys(extraUnknown).length}
    <p class="extra-error" role="alert">
      {extraError || 'Some extra batch saves are still unconfirmed, so Finish stays held.'}
      {#if Object.keys(extraUnknown).length}<button onclick={() => Object.keys(extraUnknown).forEach(checkExtra)}>Check again</button>{/if}
    </p>
  {/if}
  {#if planShown}
  <div class="ledger-scroll" role="region" aria-label="Roast plan" tabindex="0">
    <!-- Explicit roles preserve table semantics when mobile CSS changes display. -->
    <table class="ledger" role="table">
      <caption>Roast requirements · {unitLabel($units)}</caption>
      <thead role="rowgroup"><tr role="row"><th role="columnheader" scope="col">Coffee</th><th role="columnheader" scope="col">Total</th><th role="columnheader" scope="col">Leftover</th><th role="columnheader" scope="col">Needed</th><th role="columnheader" scope="col">Pred. leftover</th><th role="columnheader" scope="col">Batches</th></tr></thead>
      {#each plan as group (group.id)}
        {@const calc = group.calc}
        {@const entries = ordersByGroup[group.id] ?? []}
        <tbody role="rowgroup">
          <tr role="row" class:idle={calc.totalLbs === 0 && calc.extraBatches === 0} class:extra-row={calc.blendMethod !== 'post' && calc.extraBatches > 0}>
            <th role="rowheader" scope="row">
              {#if entries.length}
                <button class="group-toggle" aria-expanded={expandedGroups.has(group.id)} aria-controls="details-{group.id}" onclick={() => toggleGroup(group.id)}>
                  <span aria-hidden="true">{expandedGroups.has(group.id) ? '▾' : '▸'}</span> {group.label}
                  <small>{entries.length} order{entries.length === 1 ? '' : 's'}</small>
                  {#if entries.some((e) => e.order.bundle_archived)}<span class="flag-tag outline">Archived bundle</span>{/if}
                </button>
              {:else}{group.label}<small>No orders</small>{/if}
            </th>
            <td role="cell"><span class="mobile-label" aria-hidden="true">Total</span>{formatWeight(calc.totalLbs, $units)}{#if shelfLbsByGroup[group.id]}<small class="shelf-note">−{formatWeight(shelfLbsByGroup[group.id], $units)} from shelf</small>{/if}</td>
            <td role="cell"><span class="mobile-label" aria-hidden="true">Leftover</span>{@render carryInput(group.id, group.label)}</td>
            <td role="cell" class="needed"><span class="mobile-label" aria-hidden="true">Needed</span>{calc.needed > 0 ? formatWeight(calc.needed, $units) : '—'}
              {#if calc.needed > 0 && calc.roastLossPct > 0 && calc.blendMethod !== 'post'}<small>green ({calc.roastLossPct}% loss)</small>{:else if calc.needed > 0 && calc.blendMethod === 'post'}<small>green, all components</small>{/if}
            </td>
            <td role="cell" class="predicted" class:has-extra={calc.blendMethod !== 'post' && calc.extraBatches > 0}><span class="mobile-label" aria-hidden="true">Pred. leftover</span>{calc.needed > 0 || calc.blendMethod === 'post' || calc.extraBatches > 0 ? formatWeight(calc.predictedLeftover, $units) : calc.totalLbs > 0 ? formatWeight((leftovers[group.id] ?? 0) - calc.totalLbs, $units) : '—'}
              {#if calc.needed <= 0 && calc.extraBatches === 0 && calc.totalLbs > 0 && calc.blendMethod !== 'post'}<small>From stock</small>{/if}
              {#if calc.blendMethod === 'post'}<small>Blended</small>{/if}
            </td>
            <td role="cell" class="batch-count"><span class="mobile-label" aria-hidden="true">Batches</span>
              {#if calc.blendMethod === 'post' && calc.components.length}
                {calc.batchesUp}{#if calc.extraBatches > 0}<small class="extra-note">+{calc.extraBatches} extra on components</small>{/if}
              {:else}
                {@render batchStepper(group.id, group.label, calc.plannedBatches, calc.extraBatches)}
              {/if}
            </td>
          </tr>
          {#each calc.components as component, i (component.id)}
            <tr role="row" class="component-row" class:idle={calc.totalLbs === 0 && component.extraBatches === 0} class:extra-row={component.extraBatches > 0}>
              <th role="rowheader" scope="row"><span class="branch" aria-hidden="true">{i === calc.components.length - 1 ? '└─' : '├─'}</span>{component.name} <small>{component.pct}%</small></th>
              <td role="cell"><span class="mobile-label" aria-hidden="true">Share</span>{calc.totalLbs > 0 ? formatWeight(component.share, $units) : '—'}</td>
              <td role="cell"><span class="mobile-label" aria-hidden="true">Leftover</span>{@render carryInput(group.id, `${group.label}: ${component.name}`, component.id)}</td>
              <td role="cell" class:needed={component.needed > 0}><span class="mobile-label" aria-hidden="true">Needed</span>{component.needed > 0 ? formatWeight(component.needed, $units) : '—'}
                {#if component.needed > 0 && component.roastLossPct !== calc.roastLossPct}<small>green ({component.roastLossPct}% loss)</small>{/if}</td>
              <td role="cell" class="predicted" class:has-extra={component.extraBatches > 0}><span class="mobile-label" aria-hidden="true">Pred. leftover</span>{calc.totalLbs > 0 || component.extraBatches > 0 ? formatWeight(component.predictedLeftover, $units) : '—'}
</td>
              <td role="cell" class="batch-count"><span class="mobile-label" aria-hidden="true">Batches</span>{@render batchStepper(group.id, `${group.label}: ${component.name}`, component.plannedBatches, component.extraBatches, component.id)}</td>
            </tr>
          {/each}
        </tbody>
        <tbody role="rowgroup" id="details-{group.id}" hidden={!expandedGroups.has(group.id)}>
          {#each entries as { order, product } (order.id)}
            <tr role="row" class="order-row">
              <th role="rowheader" scope="row">{product.name} <small>×{order.qty}{order.grind ? ` · Grind: ${order.grind}` : ''}{order.bundle_line_id ? ' · Bundle' : order.import_batch_id?.trim() ? ' · Imported' : ' · Manual'}</small>{#if order.bundle_archived}<span class="flag-tag outline">Archived bundle · {order.bundle_snapshot?.name}</span>{/if}</th>
              <td role="cell"><span class="mobile-label" aria-hidden="true">Order total</span>{formatWeight(product.lbs * order.qty, $units)}</td>
              <td role="cell" colspan="4">{#if !dayLocked}<button class="remove-order" onclick={() => deleteOrder(order.id)} aria-label="Remove {product.name} from production day">Remove</button>{/if}</td>
            </tr>
          {/each}
        </tbody>
      {/each}
      <tfoot role="rowgroup"><tr role="row"><th role="rowheader" scope="row">Totals</th><td role="cell"><span class="mobile-label" aria-hidden="true">Total</span>{formatWeight(plan.reduce((sum, g) => sum + g.calc.totalLbs, 0), $units)}</td><td role="cell"></td><td role="cell"><span class="mobile-label" aria-hidden="true">Needed</span>{formatWeight(plan.reduce((sum, g) => sum + g.calc.needed, 0), $units)}</td><td role="cell"></td><td role="cell"><span class="mobile-label" aria-hidden="true">Batches</span>{plan.reduce((sum, g) => sum + g.calc.batchesUp, 0)}{#if plan.some((g) => g.calc.extraBatches > 0)}<small class="extra-note on">+{plan.reduce((sum, g) => sum + g.calc.extraBatches, 0)} extra</small>{/if}</td></tr></tfoot>
    </table>
  </div>
  {/if}
</div>

{#if showPickList}
  <PickList
    {orders}
    {products}
    {groups}
    {productionDate}
    {shelf}
    units={$units}
    batchesNeeded={roastNeeded}
    onClose={() => { showPickList = false; loadData(); }}
  />
{/if}

{#if showReports}
  <Reports
    {orders}
    {shelf}
    {products}
    {groups}
    {leftovers}
    {batchOverrides}
    {productionDate}
    units={$units}
    onClose={() => (showReports = false)}
  />
{/if}

{#if showCatalog}
  <Catalog
    onClose={() => (showCatalog = false)}
    onUpdate={loadData}
  />
{/if}

{#if showSettings}
  <Settings
    onClose={() => (showSettings = false)}
    onBatchOverridesChange={loadData}
  />
{/if}

{#if showPackaging}
  <Packaging {productionDate} onClose={() => (showPackaging = false)} />
{/if}

{#if showLeftoverConfirm}
  <LeftoverConfirmModal
    groups={plan}
    {orders}
    products={activeProducts}
    allGroups={groups.filter((g) => g.active)}
    units={$units}
    onConfirm={confirmFinishRoastDay}
    onCancel={() => (showLeftoverConfirm = false)}
  />
{/if}

{#if showManualAddModal}
  <div class="modal-backdrop" onclick={(e) => { if (e.target === e.currentTarget) showManualAddModal = false; }}>
    <div class="modal manual-add-modal">
      <div class="modal-header">
        <div class="modal-title">Add Manual Product</div>
        <button class="close-button" onclick={() => (showManualAddModal = false)}>×</button>
      </div>
      <div class="modal-body">
        <div class="manual-add-form">
          <label>
            <span class="label-text">Quantity</span>
            <input
              type="number"
              bind:value={qty}
              min="1"
              placeholder="1"
            />
          </label>
          <ProductPicker products={activeProducts} {groups} bind:value={selectedProductId}/>
          <label>
            <span class="label-text">Grind</span>
            <select bind:value={manualGrind}>
              <option value="">{WHOLE_BEAN}</option>
              {#each grindChoices as g}<option value={g}>{g}</option>{/each}
            </select>
          </label>
          {#if manualError}<p class="manual-error" role="alert">{manualError}</p>{/if}
          <button
            class="add-product-btn"
            disabled={!selectedProduct || addingManual || !(qty >= 1)}
            onclick={async () => {
              if (selectedProduct && await addOrder(selectedProduct)) showManualAddModal = false;
            }}
          >
            {addingManual ? 'Adding…' : 'Add Product'}
          </button>
        </div>
      </div>
    </div>
  </div>
{/if}

<style>
  .archived-flag { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; margin: 0 0 16px; padding: 10px 14px; border: 1px solid var(--flag); border-left-width: 4px; background: var(--bg-raised); font-size: 12px; }
  .flag-tag { display: inline-block; padding: 2px 8px; background: var(--flag); color: var(--bg); font-size: 10px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; white-space: nowrap; }
  .flag-tag.outline { background: none; color: var(--flag); border: 1px solid currentColor; margin-left: 8px; }
  .planner {
    max-width: 1200px;
    margin: 0 auto;
    padding: 20px var(--page-gutter);
  }

  .header {
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    gap: 24px;
    flex-wrap: wrap;
    padding-bottom: 16px;
    border-bottom: 2px solid var(--text);
  }

  .kicker {
    margin: 0 0 6px;
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.12em;
    color: var(--text-muted);
  }

  .title h1 {
    font-size: 24px;
    font-weight: 700;
    color: var(--text);
    margin: 0;
  }

  .day-bar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
    padding: 14px 0;
    margin-bottom: 16px;
  }

  .back-link { font-size: 12px; color: var(--accent); }
  .day-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }

  .header-actions {
    display: flex;
    gap: 8px;
    align-items: flex-end;
  }





  .active-button,
  .finish-button {
    min-height: 40px;
    padding: 9px 14px;
    background: var(--accent);
    border: 1px solid var(--accent);
    border-radius: 0;
    color: var(--text-inverse);
    font-size: 13px;
    font-weight: 700;
    cursor: pointer;
    font-family: var(--font-family);
    white-space: nowrap;
  }

  .active-button:hover,
  .finish-button:hover {
    background: var(--accent-hover);
    border-color: var(--accent-hover);
  }

  .leftover-error { margin: 0 0 16px; padding: 10px 14px; border: 1px solid var(--danger); color: var(--danger); background: var(--bg-raised); font-size: 12px; }
  .locked-flag { margin: 0 0 16px; padding: 10px 14px; border: 1px solid var(--border); border-left: 4px solid var(--text); background: var(--bg-raised); font-size: 12px; }
  .add-manual-btn:disabled { opacity: .5; cursor: not-allowed; }
  .status-badge {
    display: inline-block;
    padding: 3px 8px;
    border-radius: 0;
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.08em;
  }

  .status-active {
    background: var(--success-bg);
    color: var(--success-text);
  }

  .status-scheduled {
    background: var(--info-bg);
    color: var(--info-text);
  }

  .status-completed {
    background: var(--neutral-bg);
    color: var(--neutral-text);
  }

  .search-and-sort {
    display: flex;
    gap: 16px;
    align-items: center;
    margin-bottom: 24px;
  }

  .add-manual-btn {
    padding: 10px 16px;
    background: var(--accent);
    color: var(--bg);
    border: none;
    border-radius: 0;
    font-size: 13px;
    font-family: var(--font-family);
    cursor: pointer;
    font-weight: 600;
    transition: background 0.15s;
  }

  .add-manual-btn:hover {
    background: var(--accent-hover);
  }

  .search-bar {
    position: relative;
    flex: 1;
  }

  .sort-control {
    min-width: 200px;
  }

  .manual-error { color: var(--danger); font-size: 12px; margin: 0; }
  .manual-add-modal {
    width: 500px;
  }

  .manual-add-form {
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  .manual-add-form label {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .label-text {
    font-size: 11px;
    color: var(--text-muted);
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }

  .manual-add-form input[type="number"],
  .manual-add-form input[type="text"],
  .manual-add-form select {
    padding: 10px 12px;
    border: 1px solid var(--border);
    border-radius: 0;
    font-size: 14px;
    font-family: var(--font-family);
    background: var(--bg);
  }

  .manual-add-form input[type="number"] {
    width: 120px;
  }

  .manual-add-form label {
    position: relative;
  }








  .add-product-btn {
    padding: 10px 16px;
    background: var(--accent);
    color: var(--bg);
    border: none;
    border-radius: 0;
    font-size: 14px;
    font-family: var(--font-family);
    cursor: pointer;
    font-weight: 600;
    transition: background 0.15s;
  }

  .add-product-btn:hover:not(:disabled) {
    background: var(--accent-hover);
  }

  .add-product-btn:disabled {
    background: var(--border);
    cursor: not-allowed;
    opacity: 0.6;
  }

  .sort-control select {
    width: 100%;
    padding: 10px 14px;
    border: 1px solid var(--border);
    border-radius: 0;
    background: var(--bg-raised);
    color: var(--text);
    font-family: var(--font-family);
    font-size: 14px;
    cursor: pointer;
  }

  .search-bar input {
    width: 100%;
    padding: 10px 14px;
    border: 1px solid var(--border);
    border-radius: 0;
    background: var(--bg-raised);
    color: var(--text);
    font-family: var(--font-family);
    font-size: 14px;
  }




  .meta {
    color: var(--text-muted);
  }

  /* Modal styles */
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
    max-height: 88vh;
    display: flex;
    flex-direction: column;
    box-shadow: none;
  }

  .manual-add-modal {
    max-height: 90vh;
  }

  .manual-add-modal .modal-body {
    max-height: 70vh;
    overflow-y: auto;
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

  .modal-body {
    padding: 20px;
    overflow-y: auto;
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

  /* Products section */
  .header-actions { flex-wrap: wrap; align-items: center; }
  .planner :global(.drop-zone), .planner :global(.import-item) { border-radius: 0; }
  .planner :global(.format-warning) { color: var(--text-muted); border-color: var(--border); border-radius: 0; }
  .planner :global(.import-item) { background: transparent; border: 0; border-bottom: 1px solid var(--border); }
  .planner :global(.delete-button) { background: transparent; color: var(--danger); }
  .ledger-scroll { overflow-x: auto; margin-bottom: 2rem; }
  .ledger { width: 100%; min-width: 790px; border-collapse: collapse; font-size: 12px; border-top: 3px solid var(--text); border-bottom: 4px double var(--text); background: var(--bg-raised); font-variant-numeric: tabular-nums; }
  .ledger caption { text-align: left; color: var(--text-muted); padding: 0 0 10px; }
  .ledger th, .ledger td { padding: 16px 14px; text-align: right; border-bottom: 1px solid var(--border); vertical-align: middle; }
  .ledger th:first-child { text-align: left; width: 30%; border-right: 4px double var(--danger); }
  .ledger thead th { font-size: 10px; text-transform: uppercase; letter-spacing: 0.06em; background: var(--bg); }
  .ledger small { display: block; font-size: 10px; font-weight: normal; color: var(--text-muted); margin-top: 5px; }
  .group-toggle { width: 100%; background: none; border: 0; padding: 0; color: inherit; text-align: left; font: inherit; font-weight: 700; cursor: pointer; }
  .group-toggle:hover { color: var(--accent); }
  .leftover-input { width: 76px; padding: 7px; border: 1px solid var(--border); background: var(--bg); color: var(--text); text-align: right; }
  .needed { color: var(--danger); font-weight: 700; }
  .predicted { color: var(--accent); }
  .batch-count { font-size: 20px; font-weight: 700; text-align: center; }
  .stepper { display: inline-flex; align-items: center; border: 1px solid var(--border); }
  .stepper button { width: 40px; height: 40px; border: 0; font-size: 18px; padding: 0; }
  .stepper button:disabled { opacity: .4; }
  .stepper output { min-width: 44px; text-align: center; font-weight: 700; }
  .extra-note { display: block; font-size: 11px; font-weight: 400; color: var(--text-muted); margin-top: 4px; }
  .shelf-error { margin: 0 0 16px; padding: 10px 14px; border: 1px solid var(--danger); color: var(--danger); background: var(--bg-raised); font-size: 12px; }
  .shelf-error button { margin-left: 8px; font: inherit; }
  .finish-button:disabled { opacity: .5; cursor: not-allowed; }
  .shelf-note { display: block; font-size: 11px; font-weight: 400; color: var(--ok-text); margin-top: 4px; }
  .extra-note.on, .has-extra, .has-extra small { color: var(--flag); }
  .extra-row { background: color-mix(in srgb, var(--flag) 7%, transparent); }
  .extra-error { color: var(--danger); margin: 0 0 8px; }
  .idle { color: var(--text-muted); }
  .component-row th { font-weight: 400; font-size: 12px; }
  .component-row td { font-size: 12px; }
  .component-row .branch { color: var(--text-muted); margin-right: 6px; }
  .component-row .batch-count { font-size: 15px; }
  .leftover-input.component-leftover { width: 60px; padding: 4px 6px; font-size: 11px; border-style: dashed; background: var(--bg-raised); }
  .order-row { background: var(--bg); }
  .order-row th { font-weight: normal; padding-left: 30px; }
  .remove-order { background: transparent; color: var(--danger); border: 1px solid var(--danger); padding: 5px 8px; cursor: pointer; }
  .ledger tfoot { font-weight: 700; }
  .planner :global(.csv-import), .planner :global(.import-history) { border-radius: 0; border-top: 3px solid var(--text); }
  .planner :global(.csv-import h3), .planner :global(.import-history h3) { text-transform: uppercase; letter-spacing: 0.07em; font-size: 14px; }
  .planner :global(button), .planner :global(input), .planner :global(select), .planner :global(textarea) { border-radius: 0; }
  @media (max-width: 600px) { .planner { padding: 16px; } }

  .mobile-label { display: none; }
  @media (max-width: 800px) {
    .ledger-scroll { overflow: visible; }
    .ledger { display: block; min-width: 0; border-top: 0; background: transparent; }
    .ledger caption { display: block; }
    .ledger thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
    .ledger tbody:not([hidden]), .ledger tfoot { display: block; }
    .ledger tr { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); background: var(--bg-raised); }
    .ledger th, .ledger td { min-width: 0; padding: 12px 16px; text-align: left; overflow-wrap: anywhere; }
    .ledger th:first-child { grid-column: 1 / -1; width: auto; border-right: 0; border-left: 4px double var(--danger); border-top: 3px solid var(--text); padding: 16px; }
    .ledger tbody + tbody:not([id]) { margin-top: 20px; }
    .ledger .mobile-label { display: block; color: var(--text-muted); font-size: 10px; font-weight: 400; text-transform: uppercase; letter-spacing: 0.04em; margin-bottom: 8px; }
    .ledger .batch-count { grid-column: 1 / -1; font-size: 18px; }
    .group-toggle { min-height: 44px; font-size: 14px; }
    .leftover-input { width: 100%; max-width: 110px; min-height: 44px; text-align: left; font-size: 16px; }
    .ledger .order-row { background: var(--bg); }
    .ledger .order-row th:first-child { border-top: 0; border-left: 0; font-size: 13px; }
    .remove-order { min-height: 44px; padding: 8px 12px; }
    .ledger .order-row td:last-child { display: flex; align-items: center; justify-content: flex-end; }
    .ledger tfoot { margin-top: 24px; }
    .ledger tfoot td:empty { display: none; }
  }

</style>
