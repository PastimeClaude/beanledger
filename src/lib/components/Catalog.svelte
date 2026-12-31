<script lang="ts">
  import { dialogFocus } from '$lib/dialog-focus';
  import { untrack } from 'svelte';
  import ProductPicker from './ProductPicker.svelte';
  import InfoPopover from './InfoPopover.svelte';
  import DeleteCatalogItem from './DeleteCatalogItem.svelte';
  import Bundles from './Bundles.svelte';
  import PackagingChoice from '$lib/components/PackagingChoice.svelte';
  import { packagingFields } from '$lib/packaging-choice';
  import type { Product, RoastGroup, GroupType, BlendMethod, BatchOverride, ImportAlias, CsvFormat } from '$lib/types';
  import { MAX_BLEND_COMPONENTS } from '$lib/types';
  import { blendMethodOf, componentTotal } from '$lib/blends';
  import DuplicateReview from './DuplicateReview.svelte';
  import CsvFormatBuilder from './CsvFormatBuilder.svelte';
  import { units } from '$lib/stores/units';
  import { batchSizeLabel, batchSizeMap, calcGroup, formatPackageSize, formatWeight, parseWeight, toUnits, unitLabel } from '$lib/calc';

  let {
    onClose,
    onUpdate,
    initialTab = 'products'
  }: {
    onClose: () => void;
    onUpdate: () => void;
    initialTab?: 'products' | 'groups' | 'aliases' | 'formats';
  } = $props();

  let tab = $state<'products' | 'groups' | 'aliases' | 'formats' | 'duplicates' | 'bundles'>(untrack(() => initialTab));
  let archived = $state(false);
  let products = $state<Product[]>([]);
  let groups = $state<RoastGroup[]>([]);
  const visibleProducts = $derived(products.filter(p => p.active !== archived));
  const visibleGroups = $derived(groups.filter(g => g.active !== archived));

  // Click a column header to sort by it; click again to reverse.
  type Sort = { key: string; dir: 1 | -1 } | null;
  let productSort = $state<Sort>(null);
  let groupSort = $state<Sort>(null);
  let aliasSort = $state<Sort>(null);
  const nextSort = (sort: Sort, key: string): Sort => sort?.key === key ? { key, dir: sort.dir === 1 ? -1 : 1 } : { key, dir: 1 };
  function sortRows<T>(rows: T[], sort: Sort, value: (row: T, key: string) => string | number | boolean): T[] {
    if (!sort) return rows;
    const cmp = (a: string | number | boolean, b: string | number | boolean) =>
      typeof a === 'number' && typeof b === 'number' ? a - b
        : typeof a === 'boolean' && typeof b === 'boolean' ? Number(b) - Number(a)
        : String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
    return rows.map((row, i) => ({ row, i })).sort((x, y) => cmp(value(x.row, sort.key), value(y.row, sort.key)) * sort.dir || x.i - y.i).map(x => x.row);
  }
  const packagingText = (p: Product) => p.packaging_mode === 'tracked' ? (p.packaging_label ?? 'Selected bag') : p.packaging_mode === 'untracked' ? 'Untracked / bulk' : 'Needs review';
  const groupLabel = (id: string) => groups.find(g => g.id === id)?.label ?? '';
  const productName = (id: string) => products.find(p => p.id === id)?.name ?? '';

  let batchTypes = $state<BatchOverride[]>([]);
  let aliases = $state<ImportAlias[]>([]);
  const visibleAliases = $derived(aliases.filter(a => a.active !== archived));
  let csvFormats = $state<CsvFormat[]>([]);
  let showFormatBuilder = $state(false);
  let editingFormat = $state<CsvFormat | null>(null);
  let loading = $state(true);
  let showGroupForm = $state(false);
  let editingGroup = $state<RoastGroup | null>(null);
  let productSearch = $state('');
  let groupSearch = $state('');
  let aliasSearch = $state('');
  let selectedAliasIds = $state<Set<string>>(new Set());
  let aliasBusy = $state(false);
  let aliasError = $state('');
  let selectedProductIds = $state<Set<string>>(new Set());
  let selectedGroupIds = $state<Set<string>>(new Set());

  // Roast group form state
  let formId = $state('');
  let groupError = $state('');
  let groupBusy = $state(false);
  let formLabel = $state('');
  let formBatchType = $state('');
  let formRoastLossPct = $state(0);
  let formType = $state<GroupType>('blend');
  type ComponentRow = { id?: string; name: string; pct: number | null; loss_pct: number | null };
  let formBlendMethod = $state<BlendMethod>('pre');
  let formComponents = $state<ComponentRow[]>([]);
  const formComponentTotal = $derived(componentTotal(formComponents.map((c) => ({ pct: c.pct ?? 0 }))));
  const formBatchWeight = $derived(batchTypes.find((b) => b.batch_type === formBatchType)?.weight_lbs ?? 20);
  const formDynamic = $derived(batchTypes.find((b) => b.batch_type === formBatchType)?.sizing === 'dynamic');
  // Try the group's batch size against an amount before saving.
  let previewInput = $state('');
  const formPreview = $derived.by(() => {
    const lbs = parseWeight(previewInput, $units);
    if (!isFinite(lbs) || lbs <= 0 || !formBatchType || !componentsReady) return null;
    const group = {
      id: '__preview', label: formLabel, batch_type: formBatchType, roast_loss_pct: Number(formRoastLossPct) || 0,
      type: formType, blend_method: formType === 'blend' ? formBlendMethod : 'pre', active: true, created_at: '',
      components: formType === 'blend' ? formComponents.map((c, i) => ({
        id: c.id ?? `preview_${i}`, name: c.name.trim() || `Component ${i + 1}`, pct: Number(c.pct) || 0,
        loss_pct: formBlendMethod === 'post' && c.loss_pct !== null && (c.loss_pct as unknown) !== '' ? Number(c.loss_pct) : null
      })) : []
    } as RoastGroup;
    const product = { id: '__preview_p', name: '', lbs, group_id: '__preview', active: true, created_at: '' } as Product;
    return calcGroup(group, [{ id: 'o', product_id: product.id, qty: 1, production_date: '' }], [product], 0, batchSizeMap(batchTypes));
  });
  const componentsReady = $derived(
    formType !== 'blend' ||
    (formComponents.length === 0 ? formBlendMethod === 'pre' : Math.abs(formComponentTotal - 100) <= 0.01 && formComponents.every((c) => c.name.trim()))
  );
  function addComponent() {
    if (formComponents.length < MAX_BLEND_COMPONENTS) formComponents = [...formComponents, { name: '', pct: null, loss_pct: null }];
  }
  function removeComponent(index: number) {
    formComponents = formComponents.filter((_, i) => i !== index);
  }
  function setBlendMethod(method: BlendMethod) {
    formBlendMethod = method;
    if (method === 'post' && formComponents.length === 0) addComponent();
  }

  // Alias form state
  let showAliasForm = $state(false);
  let editingAlias = $state<ImportAlias | null>(null);
  let aliasFormName = $state('');
  let aliasFormProductId = $state('');

  // Product form state
  let showProductForm = $state(false);
  let editingProduct = $state<Product | null>(null);
  let productPackaging = $state('');
  let productError = $state('');
  let excludeFromPickList = $state(false);
  let productFormId = $state('');
  let productFormName = $state('');
  // null until a weight is typed. 0 is a real weight (a non-coffee item, an add-on).
  let productFormLbs = $state<number | null>(null);
  let productFormGroupId = $state('');

  // Filtered lists based on search
  const filteredProducts = $derived(
    productSearch.trim()
      ? visibleProducts.filter(p => {
          const query = productSearch.toLowerCase();
          const groupName = groups.find(g => g.id === p.group_id)?.label.toLowerCase() || '';
          return (
            p.name.toLowerCase().includes(query) ||
            p.id.toLowerCase().includes(query) ||
            groupName.includes(query) ||
            p.lbs.toString().includes(query)
          );
        })
      : visibleProducts
  );

  const filteredAliases = $derived(
    aliasSearch.trim()
      ? visibleAliases.filter(a => {
          const query = aliasSearch.toLowerCase();
          const productName = products.find(p => p.id === a.product_id)?.name.toLowerCase() || '';
          return (
            a.alias_name.toLowerCase().includes(query) ||
            productName.includes(query)
          );
        })
      : visibleAliases
  );

  // Selections only ever hold rows you can see on the current tab and search.
  // A row that leaves the view (archived or restored on its own, filtered
  // out, deleted) drops out, so a bulk action never reaches a hidden row.
  const onlyVisible = (selected: Set<string>, rows: { id: string }[]) => {
    const visible = new Set(rows.map(r => r.id));
    return new Set([...selected].filter(id => visible.has(id)));
  };
  $effect(() => {
    const keep = onlyVisible(selectedAliasIds, filteredAliases);
    if (keep.size !== selectedAliasIds.size) selectedAliasIds = keep;
  });
  $effect(() => {
    const keep = onlyVisible(selectedProductIds, filteredProducts);
    if (keep.size !== selectedProductIds.size) selectedProductIds = keep;
  });
  $effect(() => {
    const keep = onlyVisible(selectedGroupIds, filteredGroups);
    if (keep.size !== selectedGroupIds.size) selectedGroupIds = keep;
  });
  const without = (set: Set<string>, id: string) => { const next = new Set(set); next.delete(id); return next; };

  const sortedAliases = $derived(sortRows(filteredAliases, aliasSort, (a, key) =>
    key === 'name' ? a.alias_name : key === 'product' ? productName(a.product_id) : a.active));

  const filteredGroups = $derived(
    groupSearch.trim()
      ? visibleGroups.filter(g => {
          const query = groupSearch.toLowerCase();
          return (
            g.label.toLowerCase().includes(query) ||
            g.id.toLowerCase().includes(query) ||
            g.batch_type.toLowerCase().includes(query) ||
            g.type.toLowerCase().includes(query)
          );
        })
      : visibleGroups
  );

  async function loadData() {
    loading = true;
    try {
      const [productsRes, groupsRes, batchTypesRes, aliasesRes, formatsRes] = await Promise.all([
        fetch('/api/products'),
        fetch('/api/groups'),
        fetch('/api/batch-overrides'),
        fetch('/api/aliases'),
        fetch('/api/csv-formats')
      ]);
      products = await productsRes.json();
      groups = await groupsRes.json();
      batchTypes = await batchTypesRes.json();
      aliases = await aliasesRes.json();
      csvFormats = await formatsRes.json();

      // Set first batch type as default if available
      if (batchTypes.length > 0 && !formBatchType) {
        formBatchType = batchTypes[0].batch_type;
      }
    } catch (err) {
      console.error('Failed to load catalog', err);
    } finally {
      loading = false;
    }
  }

  loadData();

  function handleBackdropClick(e: MouseEvent) {
    if (e.target === e.currentTarget) {
      onClose();
    }
  }

  /** The product or group open in the delete dialog. */
  let deleting = $state<{ kind: 'product' | 'group'; id: string; name: string; active: boolean } | null>(null);

  async function afterDelete() {
    deleting = null;
    await loadData();
    onUpdate();
  }

  async function archiveFromDelete() {
    const target = deleting;
    deleting = null;
    if (!target) return;
    if (target.kind === 'product') await archiveProduct(target.id, true);
    else await archiveGroup(target.id, true);
  }

  async function archiveProduct(id: string, confirmed = false) {
    if (!confirmed && !confirm('Archive this product?')) return;

    try {
      const res = await fetch(`/api/products?id=${encodeURIComponent(id)}`, { method: 'DELETE' });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        alert(data.error || 'Failed to archive product');
        return;
      }

      await loadData();
      onUpdate();
    } catch (err) {
      console.error('Failed to archive product:', err);
      alert('Network error while archiving product');
    }
  }

  async function archiveGroup(id: string, confirmed = false) {
    if (!confirmed && !confirm('Archive this roast group and all its products?')) return;

    try {
      const res = await fetch(`/api/groups?id=${encodeURIComponent(id)}`, { method: 'DELETE' });

      if (!res.ok) {
        const data = await res.json();
        alert(data.error || 'Failed to archive group');
        return;
      }

      await loadData();
      onUpdate();
    } catch (err) {
      console.error('Failed to archive group:', err);
      alert('Network error while archiving group');
    }
  }

  function toggleProductSelected(id: string) {
    const next = new Set(selectedProductIds);
    if (next.has(id)) next.delete(id); else next.add(id);
    selectedProductIds = next;
  }

  function toggleAllProducts() {
    if (selectedProductIds.size === filteredProducts.length) {
      selectedProductIds = new Set();
    } else {
      selectedProductIds = new Set(filteredProducts.map(p => p.id));
    }
  }

  async function archiveSelectedProducts() {
    const ids = [...onlyVisible(selectedProductIds, filteredProducts)];
    if (ids.length === 0) return;
    if (!confirm(`Archive ${ids.length} product(s)?`)) return;

    const errorMessages = new Set<string>();
    let failed = 0;
    for (const id of ids) {
      try {
        const res = await fetch(`/api/products?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
        if (!res.ok) {
          failed++;
          const data = await res.json().catch(() => ({}));
          if (data.error) errorMessages.add(data.error);
        }
      } catch {
        failed++;
        errorMessages.add('Network error');
      }
    }

    selectedProductIds = new Set();
    await loadData();
    onUpdate();
    if (failed > 0) {
      const detail = errorMessages.size > 0 ? `\n\n${[...errorMessages].join('\n')}` : '';
      alert(`${failed} product(s) could not be archived.${detail}`);
    }
  }

  function toggleGroupSelected(id: string) {
    const next = new Set(selectedGroupIds);
    if (next.has(id)) next.delete(id); else next.add(id);
    selectedGroupIds = next;
  }

  function toggleAllGroups() {
    if (selectedGroupIds.size === filteredGroups.length) {
      selectedGroupIds = new Set();
    } else {
      selectedGroupIds = new Set(filteredGroups.map(g => g.id));
    }
  }

  async function archiveSelectedGroups() {
    const ids = [...onlyVisible(selectedGroupIds, filteredGroups)];
    if (ids.length === 0) return;
    if (!confirm(`Archive ${ids.length} roast group(s) and all their products?`)) return;

    let failed = 0;
    for (const id of ids) {
      const res = await fetch(`/api/groups?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok) failed++;
    }

    selectedGroupIds = new Set();
    await loadData();
    onUpdate();
    if (failed > 0) alert(`${failed} group(s) could not be archived. Please try again.`);
  }

  async function toggleProductActive(product: Product) {
    if (product.active) { await archiveProduct(product.id); return; }
    const response = await fetch('/api/products', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...product, active: !product.active })
    });
    if (!response.ok) { alert('Could not update archive status. Please try again.'); return; }
    selectedProductIds = without(selectedProductIds, product.id);
    await loadData();
    onUpdate();
  }

  async function toggleGroupActive(group: RoastGroup) {
    if (group.active) { await archiveGroup(group.id); return; }
    const response = await fetch('/api/groups', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...group, active: !group.active })
    });
    if (!response.ok) { alert('Could not update archive status. Please try again.'); return; }
    selectedGroupIds = without(selectedGroupIds, group.id);
    await loadData();
    onUpdate();
  }

  function openCreateGroupForm() {
    editingGroup = null;
    groupError = '';
    formId = '';
    formLabel = '';
    formBatchType = 'standard';
    formRoastLossPct = 0;
    formType = 'blend';
    formBlendMethod = 'pre';
    formComponents = [];
    showGroupForm = true;
  }

  function openEditGroupForm(group: RoastGroup) {
    editingGroup = group;
    groupError = '';
    formId = group.id;
    formLabel = group.label;
    formBatchType = group.batch_type;
    formRoastLossPct = group.roast_loss_pct;
    formType = group.type;
    formBlendMethod = blendMethodOf(group);
    formComponents = (Array.isArray(group.components) ? group.components : []).map((c) => ({
      id: c.id, name: c.name, pct: c.pct, loss_pct: c.loss_pct ?? null
    }));
    showGroupForm = true;
  }

  function closeGroupForm() {
    showGroupForm = false;
    editingGroup = null;
  }

  async function saveGroup() {
    const groupData = {
      id: editingGroup ? formId : undefined,
      label: formLabel,
      batch_type: formBatchType,
      roast_loss_pct: formRoastLossPct,
      type: formType,
      blend_method: formType === 'blend' ? formBlendMethod : 'pre',
      components: formType === 'blend'
        ? formComponents.map((c) => ({
            id: c.id, name: c.name.trim(), pct: c.pct,
            loss_pct: formBlendMethod === 'post' ? c.loss_pct : undefined
          }))
        : [],
      active: editingGroup?.active ?? true,
      created_at: new Date().toISOString().slice(0, 10)
    };

    groupBusy = true; groupError = '';
    try {
      const response = await fetch('/api/groups', {
        method: editingGroup ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(groupData)
      });
      if (!response.ok) { groupError = (await response.json()).error || 'Could not save roast group'; return; }
      await loadData(); onUpdate(); closeGroupForm();
    } catch { groupError = 'Could not save roast group. Please try again.'; }
    finally { groupBusy = false; }
  }

  function openCreateProductForm() {
    editingProduct = null;
    excludeFromPickList = false;
    productPackaging = ''; productError = '';
    productFormId = '';
    productFormName = '';
    productFormLbs = null;
    productFormGroupId = '';
    showProductForm = true;
  }

  function openEditProductForm(product: Product) {
    editingProduct = product;
    excludeFromPickList = product.include_in_pick_list === false;
    productPackaging = product.packaging_mode === 'tracked' ? product.packaging_type_id ?? '' : product.packaging_mode ?? 'legacy';
    productError = '';
    productFormId = product.id;
    productFormName = product.name;
    productFormLbs = product.lbs;
    productFormGroupId = product.group_id;
    showProductForm = true;
  }

  function closeProductForm() {
    showProductForm = false;
    editingProduct = null;
  }

  async function saveProduct() {
    if (!productPackaging) { productError = 'Choose packaging or Untracked / bulk'; return; }
    productError = '';
    const productData = {
      id: editingProduct ? productFormId : undefined,
      name: productFormName,
      include_in_pick_list: !excludeFromPickList,
      ...packagingFields(productPackaging),
      lbs: productFormLbs,
      group_id: productFormGroupId,
      active: editingProduct?.active ?? true,
      created_at: editingProduct?.created_at ?? new Date().toISOString().slice(0, 10)
    };

    const method = editingProduct ? 'PUT' : 'POST';
    try {
      const response = await fetch('/api/products', {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(productData)
      });

      if (!response.ok) { productError = (await response.json()).error || 'Could not save product'; return; }
      await loadData();
      onUpdate();
      closeProductForm();
    } catch { productError = 'Could not save product. Please try again.'; }
  }
  function toggleAliasSelection(id: string) {
    const next = new Set(selectedAliasIds);
    if (next.has(id)) next.delete(id); else next.add(id);
    selectedAliasIds = next;
  }
  function toggleAllAliases() {
    const next = new Set(selectedAliasIds);
    const all = filteredAliases.every(a => next.has(a.id));
    for (const alias of filteredAliases) {
      if (all) next.delete(alias.id); else next.add(alias.id);
    }
    selectedAliasIds = next;
  }
  async function bulkAliases(action: 'archive' | 'restore' | 'delete') {
    // The confirmation and the requests use the same rows: selected and on this tab.
    const ids = [...onlyVisible(selectedAliasIds, filteredAliases)];
    if (aliasBusy || !ids.length) return;
    if (!confirm(`${action === 'archive' ? 'Archive' : action === 'restore' ? 'Restore' : 'Permanently delete'} ${ids.length} alias(es)?`)) return;
    aliasBusy = true; aliasError = '';
    const failed = new Set<string>();
    for (const id of ids) {
      const alias = aliases.find(a => a.id === id);
      if (!alias) continue;
      try {
        const response = await fetch(action === 'delete' ? `/api/aliases?id=${encodeURIComponent(id)}` : '/api/aliases',
          action === 'delete' ? {method:'DELETE'} : {method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({...alias,active:action === 'restore'})});
        if (!response.ok) { failed.add(id); aliasError = (await response.json()).error || 'Could not update aliases'; }
      } catch { failed.add(id); aliasError = 'Could not update aliases. Check your connection and retry.'; }
    }
    selectedAliasIds = failed;
    await loadData(); onUpdate(); aliasBusy = false;
    if (failed.size) aliasError = `${failed.size} alias(es) were not updated. ${aliasError}`;
  }

  // Alias CRUD
  function openCreateAliasForm() {
    editingAlias = null;
    aliasFormName = '';
    aliasFormProductId = '';
    showAliasForm = true;
  }

  function openEditAliasForm(alias: ImportAlias) {
    editingAlias = alias;
    aliasFormName = alias.alias_name;
    aliasFormProductId = alias.product_id;
    showAliasForm = true;
  }

  function closeAliasForm() {
    showAliasForm = false;
    editingAlias = null;
  }

  async function saveAlias() {
    const aliasData = {
      id: editingAlias?.id,
      alias_name: aliasFormName,
      product_id: aliasFormProductId,
      active: editingAlias?.active ?? true
    };

    const method = editingAlias ? 'PUT' : 'POST';
    await fetch('/api/aliases', {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(aliasData)
    });

    await loadData();
    onUpdate();
    closeAliasForm();
  }

  async function deleteAlias(id: string) {
    if (!confirm('Delete this alias?')) return;
    await fetch(`/api/aliases?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    await loadData();
    onUpdate();
  }

  async function toggleAliasActive(alias: ImportAlias) {
    aliasError = '';
    const res = await fetch('/api/aliases', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...alias, active: !alias.active })
    }).catch(() => null);
    if (!res?.ok) aliasError = (await res?.json().catch(() => ({})))?.error || 'Could not update the alias. Check your connection and retry.';
    else selectedAliasIds = without(selectedAliasIds, alias.id);
    await loadData();
    onUpdate();
  }

  // CSV format CRUD
  function openCreateFormatForm() {
    editingFormat = null;
    showFormatBuilder = true;
  }

  function openEditFormatForm(format: CsvFormat) {
    editingFormat = format;
    showFormatBuilder = true;
  }

  async function onFormatSaved() {
    showFormatBuilder = false;
    editingFormat = null;
    await loadData();
    onUpdate();
  }

  async function deleteFormat(id: string) {
    if (!confirm('Delete this CSV format?')) return;
    await fetch(`/api/csv-formats?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    await loadData();
    onUpdate();
  }

  async function toggleFormatActive(format: CsvFormat) {
    await fetch('/api/csv-formats', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...format, active: !format.active })
    });
    await loadData();
    onUpdate();
  }
</script>

<div class="catalog-overlay">
<div class="modal-backdrop" role="presentation" onclick={handleBackdropClick}>
  <div class="modal" role="dialog" aria-modal="true" aria-labelledby="Catalog-title" use:dialogFocus={onClose}>
    <div class="modal-header">
      <div class="modal-title" id="Catalog-title">Catalog Management</div>
      <button class="close-button" aria-label="Close" onclick={onClose}>×</button>
    </div>

    <div class="tabs">
      <button class="tab" class:active={tab === 'bundles'} onclick={() => tab = 'bundles'}>Bundles</button>
      <button class="tab" class:active={tab === 'duplicates'} onclick={() => tab = 'duplicates'}>Review duplicates</button>
      <button
        class="tab"
        class:active={tab === 'products'}
        onclick={() => (tab = 'products')}
      >
        Products ({products.length})
      </button>
      <button
        class="tab"
        class:active={tab === 'groups'}
        onclick={() => (tab = 'groups')}
      >
        Roast Groups ({groups.length})
      </button>
      <button
        class="tab"
        class:active={tab === 'aliases'}
        onclick={() => (tab = 'aliases')}
      >
        Aliases ({aliases.length})
      </button>
      <button
        class="tab"
        class:active={tab === 'formats'}
        onclick={() => (tab = 'formats')}
      >
        CSV Formats ({csvFormats.length})
      </button>
    </div>

    <div class="modal-body">
      {#if tab === 'products' || tab === 'groups' || tab === 'aliases'}
        <div class="tabs" aria-label="Catalog archive views">
          <button class="tab" class:active={!archived} onclick={() => { archived = false; selectedProductIds = new Set(); selectedGroupIds = new Set(); selectedAliasIds = new Set(); }}>Active</button>
          <button class="tab" class:active={archived} onclick={() => { archived = true; selectedProductIds = new Set(); selectedGroupIds = new Set(); selectedAliasIds = new Set(); }}>Archived</button>
        </div>
        {#if archived && tab === 'aliases'}<p>Archived aliases are skipped on import. Restore one to match it again. An alias can only be restored while its product and roast group are active.</p>
        {:else if archived}<p>Archived items remain in reports and existing orders. Restoring a group also restores products archived with it. Products archived separately stay archived.</p>{/if}
      {/if}
      {#if loading}
        <div class="loading">Loading...</div>
      {:else if tab === 'bundles'}
        <Bundles />
      {:else if tab === 'duplicates'}
        <DuplicateReview {products} onEdit={openEditProductForm} onArchive={archiveProduct}/>
      {:else if tab === 'products'}
        <div class="section-header">
          <div class="section-title">Products</div>
          <input
            type="text"
            class="search-input"
            placeholder="Search products..."
            bind:value={productSearch}
          />
          <button class="add-button" onclick={openCreateProductForm}>+ Add Product</button>
        </div>
        {#if !archived && selectedProductIds.size > 0}
          <div class="bulk-bar">
            <span>{selectedProductIds.size} selected</span>
            <button class="delete-button" onclick={archiveSelectedProducts}>
              Archive Selected
            </button>
          </div>
        {/if}
        <div class="table-container">
          <table>
            <thead>
              <tr>
                <th class="checkbox-col">
                  <input
                    type="checkbox"
                    checked={selectedProductIds.size === filteredProducts.length && filteredProducts.length > 0}
                    onchange={toggleAllProducts}
                  />
                </th>
                {@render sortHeader('Name', 'name', productSort, (v) => productSort = v)}
                {@render sortHeader('Coffee weight', 'weight', productSort, (v) => productSort = v)}
                {@render sortHeader('Packaging', 'packaging', productSort, (v) => productSort = v)}
                {@render sortHeader('Roast Group', 'group', productSort, (v) => productSort = v)}
                {@render sortHeader('Status', 'status', productSort, (v) => productSort = v)}
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {#each sortRows(filteredProducts, productSort, (p, key) => key === 'name' ? p.name : key === 'weight' ? Number(p.lbs) : key === 'packaging' ? packagingText(p) : key === 'group' ? groupLabel(p.group_id) : p.active) as product}
                {@const group = groups.find(g => g.id === product.group_id)}
                <tr class:inactive={!product.active}>
                  <td class="checkbox-col">
                    <input
                      type="checkbox"
                      checked={selectedProductIds.has(product.id)}
                      onchange={() => toggleProductSelected(product.id)}
                    />
                  </td>
                  <td>{product.name}</td>
                  <td>{formatPackageSize(product.lbs, $units)}</td>
                  <td>{product.packaging_mode === 'tracked' ? `${product.packaging_label ?? 'Selected bag'}${product.packaging_active === false ? ' (archived — reassign)' : ''}` : product.packaging_mode === 'untracked' ? 'Untracked / bulk' : 'Needs review — legacy weight matching'}</td>
                  <td>{group?.label || '—'}</td>
                  <td>
                    <button
                      class="status-toggle"
                      disabled={!product.active && !group?.active}
                      title={!product.active && !group?.active ? 'Restore the roast group first' : undefined}
                      onclick={() => toggleProductActive(product)}
                    >
                      {product.active ? 'Archive' : 'Restore'}
                    </button>
                  </td>
                  <td>
                    <div class="action-buttons">
                      <button class="edit-button" onclick={() => openEditProductForm(product)}>
                        Edit
                      </button>
                      <button class="row-delete" aria-label="Delete {product.name}" onclick={() => (deleting = { kind: 'product', id: product.id, name: product.name, active: product.active })}>
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {:else if tab === 'groups'}
        <div class="section-header">
          <div class="section-title">Roast Groups</div>
          <input
            type="text"
            class="search-input"
            placeholder="Search groups..."
            bind:value={groupSearch}
          />
          <button class="add-button" onclick={openCreateGroupForm}>+ Add Roast Group</button>
        </div>
        {#if !archived && selectedGroupIds.size > 0}
          <div class="bulk-bar">
            <span>{selectedGroupIds.size} selected</span>
            <button class="delete-button" onclick={archiveSelectedGroups}>
              Archive Selected
            </button>
          </div>
        {/if}
        <div class="table-container">
          <table>
            <thead>
              <tr>
                <th class="checkbox-col">
                  <input
                    type="checkbox"
                    checked={selectedGroupIds.size === filteredGroups.length && filteredGroups.length > 0}
                    onchange={toggleAllGroups}
                  />
                </th>
                {@render sortHeader('ID', 'id', groupSort, (v) => groupSort = v)}
                {@render sortHeader('Label', 'label', groupSort, (v) => groupSort = v)}
                {@render sortHeader('Batch Type', 'batch', groupSort, (v) => groupSort = v)}
                {@render sortHeader('Type', 'type', groupSort, (v) => groupSort = v)}
                {@render sortHeader('Loss %', 'loss', groupSort, (v) => groupSort = v)}
                {@render sortHeader('Status', 'status', groupSort, (v) => groupSort = v)}
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {#each sortRows(filteredGroups, groupSort, (g, key) => key === 'id' ? g.id : key === 'label' ? g.label : key === 'batch' ? g.batch_type : key === 'type' ? g.type : key === 'loss' ? Number(g.roast_loss_pct) : g.active) as group}
                <tr class:inactive={!group.active}>
                  <td class="checkbox-col">
                    <input
                      type="checkbox"
                      checked={selectedGroupIds.has(group.id)}
                      onchange={() => toggleGroupSelected(group.id)}
                    />
                  </td>
                  <td>{group.id}</td>
                  <td>{group.label}</td>
                  <td>{group.batch_type}</td>
                  <td>{group.type.replace('_', ' ')}{group.type === 'blend' && blendMethodOf(group) === 'post' ? ' · post-roast' : ''}</td>
                  <td>{group.roast_loss_pct}%</td>
                  <td>
                    <button
                      class="status-toggle"
                      onclick={() => toggleGroupActive(group)}
                    >
                      {group.active ? 'Archive' : 'Restore'}
                    </button>
                  </td>
                  <td>
                    <div class="action-buttons">
                      <button class="edit-button" onclick={() => openEditGroupForm(group)}>
                        Edit
                      </button>
                      <button class="row-delete" aria-label="Delete {group.label}" onclick={() => (deleting = { kind: 'group', id: group.id, name: group.label, active: group.active })}>
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {:else if tab === 'aliases'}
        <div class="section-header">
          <div class="section-title">Import Aliases</div>
          <input
            type="text"
            class="search-input"
            placeholder="Search aliases..."
            bind:value={aliasSearch}
          />
          <button class="add-button" onclick={openCreateAliasForm}>+ Add Alias</button>
        </div>
        <InfoPopover label="Import aliases help"><p class="aliases-description">
          Map CSV product names to existing products. Useful for rotating subscriptions
          where the same name (e.g., "Single Origin Subscription") should resolve to a
          different product each week.
        </p></InfoPopover>
        {#if aliasError}<p role="alert">{aliasError}</p>{/if}
        {#if selectedAliasIds.size}
          <div class="bulk-bar"><span>{selectedAliasIds.size} selected</span>
            {#if archived}
              <button onclick={() => bulkAliases('restore')} disabled={aliasBusy}>Restore selected aliases</button>
            {:else}
              <button onclick={() => bulkAliases('archive')} disabled={aliasBusy}>Archive selected aliases</button>
            {/if}
            <button onclick={() => bulkAliases('delete')} disabled={aliasBusy}>Delete selected aliases</button>
            <button onclick={() => selectedAliasIds = new Set()} disabled={aliasBusy}>Clear selection</button>
          </div>
        {/if}
        <div class="table-container">
          <table>
            <thead>
              <tr>
                <th><input type="checkbox" aria-label="Select all visible aliases" checked={filteredAliases.length > 0 && filteredAliases.every(a => selectedAliasIds.has(a.id))} indeterminate={filteredAliases.some(a => selectedAliasIds.has(a.id)) && !filteredAliases.every(a => selectedAliasIds.has(a.id))} onchange={toggleAllAliases} disabled={aliasBusy}/></th>
                {@render sortHeader('CSV Name', 'name', aliasSort, (v) => aliasSort = v)}
                {@render sortHeader('Maps To', 'product', aliasSort, (v) => aliasSort = v)}
                {@render sortHeader('Status', 'status', aliasSort, (v) => aliasSort = v)}
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {#each sortedAliases as alias}
                <tr class:inactive={!alias.active}>
                  <td><input type="checkbox" aria-label="Select alias {alias.alias_name}" checked={selectedAliasIds.has(alias.id)} onchange={() => toggleAliasSelection(alias.id)} disabled={aliasBusy}/></td>
                  <td>{alias.alias_name}</td>
                  <td>{products.find(p => p.id === alias.product_id)?.name || '—'}</td>
                  <td>
                    <button
                      class="status-toggle"
                      onclick={() => toggleAliasActive(alias)}
                    >
                      {alias.active ? 'Active' : 'Inactive'}
                    </button>
                  </td>
                  <td>
                    <div class="action-buttons">
                      <button class="edit-button" onclick={() => openEditAliasForm(alias)}>
                        Edit
                      </button>
                      <button class="delete-button" onclick={() => deleteAlias(alias.id)}>
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {:else if tab === 'formats'}
        <div class="section-header">
          <div class="section-title">CSV Import Formats</div>
          <button class="add-button" onclick={openCreateFormatForm}>+ Add Format</button>
        </div>
        <InfoPopover label="CSV formats help"><p class="aliases-description">
          Define how to parse CSV exports from different sources. Each format
          maps the CSV's product name and quantity columns into Bean Ledger.
        </p></InfoPopover>
        <div class="table-container">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Product Column</th>
                <th>Quantity Column</th>
                <th>Aggregate</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {#each csvFormats as format}
                <tr class:inactive={!format.active}>
                  <td>{format.name}</td>
                  <td>{typeof format.config.productNameColumn === 'string' ? format.config.productNameColumn : format.config.productNameColumn.template}</td>
                  <td>{format.config.quantityColumn}</td>
                  <td>{format.config.aggregate ? 'Yes' : 'No'}</td>
                  <td>
                    <button
                      class="status-toggle"
                      onclick={() => toggleFormatActive(format)}
                    >
                      {format.active ? 'Active' : 'Inactive'}
                    </button>
                  </td>
                  <td>
                    <div class="action-buttons">
                      <button class="edit-button" onclick={() => openEditFormatForm(format)}>
                        Edit
                      </button>
                      <button class="delete-button" onclick={() => deleteFormat(format.id)}>
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    </div>
  </div>
</div>

{#if showFormatBuilder}
  <CsvFormatBuilder
    editing={editingFormat}
    onClose={() => { showFormatBuilder = false; editingFormat = null; }}
    onSave={onFormatSaved}
  />
{/if}

{#if showAliasForm}
  <div class="form-backdrop" role="presentation" onclick={(e) => e.target === e.currentTarget && closeAliasForm()}>
    <div class="form-modal" role="dialog" aria-modal="true" aria-labelledby="Alias-title" use:dialogFocus={closeAliasForm}>
      <div class="form-header">
        <div class="form-title" id="Alias-title">{editingAlias ? 'Edit' : 'Create'} Import Alias</div>
        <button class="close-button" aria-label="Close" onclick={closeAliasForm}>&times;</button>
      </div>

      <div class="form-body">
        <div class="form-group">
          <label for="alias-name">CSV Product Name</label>
          <input id="alias-name"
            type="text"
            bind:value={aliasFormName}
            placeholder="e.g., Single Origin Subscription"
          />
        </div>

        <div class="form-group">
          <ProductPicker products={products.filter(p=>p.active)} {groups} bind:value={aliasFormProductId} label="Maps To Product"/>
        </div>
      </div>

      <div class="form-footer">
        <button class="cancel-button" onclick={closeAliasForm}>Cancel</button>
        <button class="save-button" onclick={saveAlias} disabled={!aliasFormName || !aliasFormProductId}>
          {editingAlias ? 'Update' : 'Create'}
        </button>
      </div>
    </div>
  </div>
{/if}

{#if showGroupForm}
  <div class="form-backdrop" role="presentation" onclick={(e) => e.target === e.currentTarget && closeGroupForm()}>
    <div class="form-modal" role="dialog" aria-modal="true" aria-labelledby="Group-title" use:dialogFocus={closeGroupForm}>
      <div class="form-header">
        <div class="form-title" id="Group-title">{editingGroup ? 'Edit' : 'Create'} Roast Group</div>
        <button class="close-button" aria-label="Close" onclick={closeGroupForm}>×</button>
      </div>

      <div class="form-body">
        {#if groupError}<p role="alert">{groupError}</p>{/if}
        <div class="form-group">
          <label for="roast-group-name">Roast group name</label>
          <input id="roast-group-name" type="text" bind:value={formLabel} placeholder="e.g., BEAN BOX Elder Falla" />
        </div>

        <div class="form-row">
          <div class="form-group">
            <label for="group-batch-size">Batch size</label>
            <select id="group-batch-size" bind:value={formBatchType}>
              {#each batchTypes as batchType}
                <option value={batchType.batch_type}>
                  {batchSizeLabel(batchType, $units)}
                </option>
              {/each}
            </select>
          </div>

          <div class="form-group">
            <label for="group-type">Type</label>
            <select id="group-type" bind:value={formType}>
              <option value="blend">Blend</option>
              <option value="single_origin">Single Origin</option>
            </select>
          </div>
        </div>

        <div class="form-group">
          <label for="group-loss">Roast Loss %</label>
          <input id="group-loss"
            type="number"
            bind:value={formRoastLossPct}
            step="0.1"
            min="0"
            max="100"
            placeholder="e.g., 15"
          />
        </div>

        {#if formType === 'blend'}
          <fieldset class="blend-method">
            <legend>Blend method</legend>
            <div class="method-toggle">
              <button type="button" aria-pressed={formBlendMethod === 'pre'} onclick={() => setBlendMethod('pre')}>
                <b>Pre-roast</b><span>Green blended, roasts as one</span>
              </button>
              <button type="button" aria-pressed={formBlendMethod === 'post'} onclick={() => setBlendMethod('post')}>
                <b>Post-roast</b><span>Components roast separately</span>
              </button>
            </div>
          </fieldset>

          <div class="components">
            <div class="components-head">
              <span>{formBlendMethod === 'pre' ? 'Green components' : 'Components'} · {formComponents.length} of {MAX_BLEND_COMPONENTS}</span>
              <span>{formBlendMethod === 'pre' ? '% of green blend, by weight' : '% of finished blend, by roasted weight'}</span>
            </div>
            {#if formComponents.length}
              <div class="component-row component-labels" class:post={formBlendMethod === 'post'} aria-hidden="true">
                <span>#</span><span>Coffee</span><span>Blend %</span>
                <span>{formBlendMethod === 'post' ? 'Loss %' : formDynamic ? 'Per batch' : `Per ${formatWeight(formBatchWeight, $units)}`}</span><span></span>
              </div>
            {/if}
            {#each formComponents as component, i}
              <div class="component-row" class:post={formBlendMethod === 'post'}>
                <span class="component-number">{i + 1}</span>
                <input aria-label="Component {i + 1} coffee name" type="text" maxlength="120" bind:value={component.name} placeholder="e.g., Brazil Cerrado" />
                <input aria-label="Component {i + 1} blend percent" type="number" min="0" max="100" step="0.1" bind:value={component.pct} />
                {#if formBlendMethod === 'post'}
                  <input aria-label="Component {i + 1} roast loss percent" type="number" min="0" max="50" step="0.1" bind:value={component.loss_pct} placeholder={String(formRoastLossPct)} />
                {:else}
                  <span class="scoop">{formDynamic ? `${component.pct ?? 0}% of batch` : formatWeight((formBatchWeight * (component.pct ?? 0)) / 100, $units)}</span>
                {/if}
                <button type="button" class="remove-component" aria-label="Remove component {i + 1}" onclick={() => removeComponent(i)}>×</button>
              </div>
            {/each}
            {#if formComponents.length < MAX_BLEND_COMPONENTS}
              <button type="button" class="add-component" onclick={addComponent}>+ Add component</button>
            {/if}
            {#if formComponents.length}
              <div class="component-total" class:off={Math.abs(formComponentTotal - 100) > 0.01}>
                <span>{formBlendMethod === 'post' ? `Blank loss % uses the group's ${formRoastLossPct}%` : formDynamic ? 'Batch size is set each day' : `Full batch ${formatWeight(formBatchWeight, $units)} green`}</span>
                <b>Total {formComponentTotal}%{Math.abs(formComponentTotal - 100) <= 0.01 ? ' ✓' : ' · needs 100%'}</b>
              </div>
            {/if}
            <p class="component-help">
              {#if formBlendMethod === 'pre'}
                Components are optional. With them, the pick list shows how much of each green coffee to scoop into every batch.
              {:else}
                Each component roasts on this group's batch size and keeps its own leftover. With a dynamic size, each component is sized on its own. Components stay separate from single origin groups with the same name.
              {/if}
            </p>
          </div>
        {/if}

        <div class="batch-preview">
          <label class="preview-amount">Preview · amount ordered ({unitLabel($units)} roasted)
            <input type="number" min="0" step="0.1" bind:value={previewInput} placeholder="e.g., 56" />
          </label>
          {#if formPreview}
            {#if formPreview.components.length}
              <table class="preview-table">
                <thead><tr><th scope="col">Component</th><th scope="col">Green needed</th><th scope="col">Batches</th></tr></thead>
                <tbody>
                  {#each formPreview.components as c (c.id)}
                    <tr><td>{c.name}</td><td>{formatWeight(c.needed, $units)}</td><td>{c.batchesUp} × {formatWeight(c.batchSize, $units)}</td></tr>
                  {/each}
                </tbody>
              </table>
            {:else}
              <p class="preview-line">{formatWeight(formPreview.needed, $units)} green · <b>{formPreview.batchesUp} × {formatWeight(formPreview.batchWeight, $units)}</b></p>
              {#if formPreview.scoops.length}
                <p class="preview-line">Each batch: {formPreview.scoops.map((sc) => `${sc.name} ${formatWeight(sc.perBatch, $units)}`).join(' · ')}</p>
              {/if}
            {/if}
            {#if formPreview.scaledUpBy > 0}
              <p class="preview-note">A component would be under the smallest batch, so the whole blend scales up by {formatWeight(formPreview.scaledUpBy, $units)}. That extra is ready-to-bag leftover.</p>
            {/if}
          {/if}
        </div>
      </div>

      <div class="form-footer">
        <button class="cancel-button" onclick={closeGroupForm}>Cancel</button>
        <button class="save-button" onclick={saveGroup} disabled={groupBusy || !formLabel.trim() || !formBatchType || !componentsReady}>
          {editingGroup ? 'Update' : 'Create'}
        </button>
      </div>
    </div>
  </div>
{/if}

<!-- Product Form Modal -->
{#if showProductForm}
  <div class="form-backdrop" role="presentation" onclick={(e) => e.target === e.currentTarget && closeProductForm()}>
    <div class="form-modal" role="dialog" aria-modal="true" aria-labelledby="Product-title" use:dialogFocus={closeProductForm}>
      <div class="form-header">
        <div class="form-title" id="Product-title">{editingProduct ? 'Edit' : 'Create'} Product</div>
        <button class="close-button" aria-label="Close" onclick={closeProductForm}>×</button>
      </div>

      <div class="form-body">
        <div class="form-group">
          <label for="product-name">Name</label>
          <input id="product-name"
            type="text"
            bind:value={productFormName}
            placeholder="e.g., Woodlawn Blend - 10oz"
          />
        </div>

        <div class="form-group">
          <label for="product-weight">Weight ({unitLabel($units)})</label>
          <input id="product-weight"
            type="number"
            value={productFormLbs === null ? '' : toUnits(productFormLbs, $units).toFixed(4).replace(/\.?0+$/, '') || '0'}
            oninput={(e) => {
              const raw = e.currentTarget.value.trim();
              const lbs = raw === '' ? NaN : parseWeight(raw, $units);
              productFormLbs = isFinite(lbs) && lbs >= 0 ? lbs : null;
            }}
            step="0.01"
            min="0"
            placeholder={$units === 'kg' ? 'e.g., 0.284' : 'e.g., 0.625'}
          />
        </div>

        <div class="form-group"><PackagingChoice bind:value={productPackaging} allowLegacy={!!editingProduct && (editingProduct.packaging_mode ?? 'legacy') === 'legacy'} currentLabel={editingProduct?.packaging_label ?? ''}/></div>
        <label class="pick-exclusion"><input type="checkbox" bind:checked={excludeFromPickList}/> Exclude from printed product pick lists (keep roast totals)</label>
        {#if productError}<p role="alert">{productError}</p>{/if}
        <div class="form-group">
          <label for="product-group">Roast Group</label>
          <select id="product-group" bind:value={productFormGroupId}>
            <option value="">Select a roast group</option>
            {#each groups as group}
              <option value={group.id} disabled={!group.active}>{group.label}{group.active ? '' : ' (archived)'}</option>
            {/each}
          </select>
        </div>
      </div>

      <div class="form-footer">
        <button class="cancel-button" onclick={closeProductForm}>Cancel</button>
        <button
          class="save-button"
          onclick={saveProduct}
          disabled={!productFormName || productFormLbs === null || !productFormGroupId || !productPackaging}
        >
          {editingProduct ? 'Update' : 'Create'}
        </button>
      </div>
    </div>
  </div>
{/if}

{#if deleting}
  <DeleteCatalogItem kind={deleting.kind} id={deleting.id} name={deleting.name} active={deleting.active}
    onDeleted={afterDelete} onArchive={archiveFromDelete} onCancel={() => (deleting = null)} />
{/if}

</div>

{#snippet sortHeader(label: string, key: string, sort: Sort, set: (s: Sort) => void)}
  <th aria-sort={sort?.key === key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
    <button type="button" class="sort-button" onclick={() => set(nextSort(sort, key))}>
      {label}<span class="sort-mark" aria-hidden="true">{sort?.key === key ? (sort.dir === 1 ? '▲' : '▼') : '↕'}</span>
    </button>
  </th>
{/snippet}

<style>
  .sort-button { background: none; border: 0; padding: 0; font: inherit; color: inherit; text-transform: inherit; letter-spacing: inherit; cursor: pointer; display: inline-flex; gap: 4px; align-items: center; }
  .sort-mark { font-size: 9px; color: var(--text-muted); }
  th[aria-sort='ascending'] .sort-mark, th[aria-sort='descending'] .sort-mark { color: var(--text); }
  .pick-exclusion {display:flex;align-items:center;gap:8px;font-size:12px;} .pick-exclusion input {width:auto;}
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
    width: 900px;
    max-width: calc(100vw - 32px);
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

  .tabs {
    display: flex;
    flex-wrap: wrap;
    border-bottom: 1px solid var(--border);
  }

  .tab {
    padding: 10px 20px;
    background: none;
    border: none;
    border-bottom: 2px solid transparent;
    color: var(--text-muted);
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    font-family: var(--font-family);
  }

  .tab.active {
    color: var(--text);
    border-bottom-color: var(--danger);
  }

  .modal-body {
    flex: 1;
    overflow-y: auto;
    padding: 20px;
  }

  .loading {
    text-align: center;
    padding: 40px;
    color: var(--text-muted);
  }

  .section-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    margin-bottom: 16px;
  }

  .section-title {
    font-size: 13px;
    color: var(--accent);
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.08em;
  }

  .search-input {
    flex: 1;
    padding: 6px 12px;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 0;
    color: var(--text);
    font-family: var(--font-family);
    font-size: 12px;
  }

  .search-input::placeholder {
    color: var(--text-muted);
  }

  .add-button {
    padding: 6px 12px;
    background: var(--accent);
    color: var(--bg);
    text-decoration: none;
    border: none;
    border-radius: 0;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    font-family: var(--font-family);
  }

  .add-button:hover {
    background: var(--accent-hover);
  }

  .aliases-description {
    font-size: 11px;
    color: var(--text-muted);
    margin: 0 0 16px 0;
    line-height: 1.5;
  }

  .bulk-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8px 12px;
    background: var(--danger-bg);
    border: 1px solid var(--danger-border);
    border-radius: 0;
    margin-bottom: 12px;
    font-size: 12px;
    color: var(--danger);
    font-weight: 600;
  }

  .checkbox-col {
    width: 32px;
    text-align: center;
  }

  .checkbox-col input {
    cursor: pointer;
  }

  .table-container {
    overflow-x: auto;
  }

  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
  }

  th {
    background: var(--bg);
    padding: 10px;
    text-align: left;
    border-bottom: 2px solid var(--border);
    font-weight: 600;
    color: var(--text);
    text-transform: uppercase;
    font-size: 10px;
    letter-spacing: 0.05em;
  }

  td {
    padding: 10px;
    border-bottom: 1px solid var(--border-subtle);
    color: var(--text);
  }

  tr.inactive {
    opacity: 0.5;
  }

  tr:hover {
    background: var(--bg);
  }

  .status-toggle {
    padding: 4px 10px;
    background: var(--accent);
    border: none;
    border-radius: 0;
    color: var(--bg);
    font-size: 10px;
    cursor: pointer;
    font-family: var(--font-family);
  }

  .status-toggle:hover {
    background: var(--accent-hover);
  }

  .action-buttons {
    display: flex;
    gap: 6px;
  }

  .row-delete {
    padding: 4px 10px;
    background: none;
    border: 1px solid var(--danger);
    border-radius: 0;
    color: var(--danger);
    font-size: 10px;
    cursor: pointer;
    font-family: var(--font-family);
  }
  .row-delete:hover { background: var(--danger); color: var(--text-inverse); }

  .edit-button {
    padding: 4px 10px;
    background: none;
    border: 1px solid var(--accent);
    border-radius: 0;
    color: var(--accent);
    font-size: 10px;
    cursor: pointer;
    font-family: var(--font-family);
  }

  .edit-button:hover {
    background: var(--accent);
    color: var(--bg);
  }

  .delete-button {
    padding: 4px 10px;
    background: none;
    border: 1px solid var(--danger);
    border-radius: 0;
    color: var(--danger);
    font-size: 10px;
    cursor: pointer;
    font-family: var(--font-family);
  }

  .delete-button:hover {
    background: var(--danger);
    color: var(--bg);
  }

  /* Form Modal Styles */
  .form-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.85);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 1100;
  }

  .form-modal {
    background: var(--bg-raised);
    border: 1px solid var(--border);
    border-radius: 0;
    width: 500px;
    max-height: 90vh;
    display: flex;
    flex-direction: column;
    box-shadow: none;
  }

  .form-header {
    padding: 14px 20px;
    border-bottom: 1px solid var(--border);
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .form-title {
    font-size: 15px;
    color: var(--accent);
    font-weight: 700;
  }

  .form-body {
    flex: 1;
    overflow-y: auto;
    padding: 20px;
  }

  .form-group {
    margin-bottom: 16px;
  }

  .form-group label {
    display: block;
    font-size: 11px;
    font-weight: 600;
    color: var(--text);
    text-transform: uppercase;
    letter-spacing: 0.05em;
    margin-bottom: 6px;
  }

  .form-group input,
  .form-group select {
    width: 100%;
    padding: 8px 12px;
    border: 1px solid var(--border);
    border-radius: 0;
    background: var(--bg);
    color: var(--text);
    font-family: var(--font-family);
    font-size: 13px;
  }

  .form-group input:disabled {
    background: var(--bg-sunken);
    color: var(--text-muted);
    cursor: not-allowed;
  }

  .blend-method { border: 0; padding: 0; margin: 0 0 16px; }
  .blend-method legend { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 6px; padding: 0; }
  .method-toggle { display: grid; grid-template-columns: 1fr 1fr; border: 1px solid var(--text); }
  .method-toggle button { display: flex; flex-direction: column; gap: 2px; text-align: left; padding: 10px 12px; border: 0; background: var(--bg-raised); color: var(--text); font-family: var(--font-family); font-size: 13px; cursor: pointer; }
  .method-toggle button + button { border-left: 1px solid var(--text); }
  .method-toggle button span { font-size: 11px; color: inherit; opacity: 0.8; }
  .method-toggle button[aria-pressed='true'] { background: var(--text); color: var(--bg); }
  .components { display: flex; flex-direction: column; gap: 8px; }
  .components-head { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; font-size: 11px; color: var(--text-muted); }
  .components-head span:first-child { text-transform: uppercase; letter-spacing: 0.05em; }
  .component-row { display: grid; grid-template-columns: 20px minmax(0, 1fr) 80px 96px 36px; gap: 8px; align-items: center; }
  .component-labels { font-size: 10px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--text-muted); border-bottom: 2px solid var(--text); padding-bottom: 4px; }
  .component-row input { width: 100%; min-width: 0; box-sizing: border-box; padding: 7px 8px; border: 1px solid var(--border); border-radius: 0; background: var(--bg); color: var(--text); font-family: var(--font-family); font-size: 13px; }
  .component-row input[type='number'] { text-align: right; }
  .component-number { color: var(--text-muted); font-size: 12px; }
  .scoop { text-align: right; font-weight: 700; font-size: 13px; }
  .remove-component { height: 32px; border: 1px solid var(--border); border-radius: 0; background: none; color: var(--text-muted); cursor: pointer; font-size: 16px; }
  .add-component { align-self: flex-start; padding: 7px 12px; border: 1px dashed var(--text-muted); border-radius: 0; background: none; color: var(--text); font-family: var(--font-family); font-size: 12px; cursor: pointer; }
  .component-total { display: flex; justify-content: space-between; gap: 12px; font-size: 12px; padding-top: 6px; border-top: 1px solid var(--border); }
  .component-total span { color: var(--text-muted); }
  .component-total.off b { color: var(--danger); }
  .batch-preview { display: flex; flex-direction: column; gap: 8px; padding: 12px; border: 1px dashed var(--border); }
  .preview-amount { display: flex; align-items: center; justify-content: space-between; gap: 12px; font-size: 11px; text-transform: uppercase; letter-spacing: .06em; color: var(--text-muted); }
  .preview-amount input { width: 110px; }
  .preview-table { width: 100%; border-collapse: collapse; font-size: 12px; }
  .preview-table th { text-align: left; font-size: 10px; text-transform: uppercase; letter-spacing: .08em; color: var(--text-muted); font-weight: 400; padding: 4px 0; border-bottom: 1px solid var(--border); }
  .preview-table td { padding: 5px 0; border-bottom: 1px solid var(--border-subtle); }
  .preview-table th:not(:first-child), .preview-table td:not(:first-child) { text-align: right; }
  .preview-line, .preview-note { margin: 0; font-size: 12px; }
  .preview-note { color: var(--text-muted); }
  .component-help { margin: 0; padding: 10px 12px; background: var(--bg-sunken); font-size: 12px; line-height: 1.5; }

  .form-row {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
  }

  .form-footer {
    display: flex;
    gap: 8px;
    justify-content: flex-end;
    padding: 16px 20px;
    border-top: 1px solid var(--border);
  }

  .save-button {
    padding: 8px 16px;
    background: var(--accent);
    border: none;
    border-radius: 0;
    color: var(--bg);
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    font-family: var(--font-family);
  }

  .save-button:hover {
    background: var(--accent-hover);
  }

  .cancel-button {
    padding: 8px 16px;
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

  .catalog-overlay { display: contents; }
  .catalog-overlay :global(button) {
    border-radius: 0;
    min-height: 36px;
    font-family: var(--font-family);
  }
  .catalog-overlay :global(button:disabled) { opacity: 0.5; cursor: not-allowed; }
  .catalog-overlay :global(.candidate button) {
    padding: 8px 12px;
    border: 1px solid var(--border);
    background: transparent;
    color: var(--text);
  }
  .catalog-overlay :global(.candidate button:hover:not(:disabled)) { background: var(--bg-sunken); }
  .tab { min-height: 44px; font-weight: 400; color: var(--text); }
  .tab:hover, .tab:focus-visible { border-bottom-color: var(--danger); }
  .close-button { min-width: 36px; }
  .status-toggle { background: transparent; border: 1px solid var(--border); color: var(--text); }
  .status-toggle:hover { background: var(--bg-sunken); }
  .modal, .form-modal { max-width: calc(100vw - 32px); border-radius: 0; border-top: 3px solid var(--text); }
  .section-header { flex-wrap: wrap; }
  @media (max-width: 600px) {
    .catalog-overlay :global(button) { min-height: 44px; }
    .tab { padding: 10px 12px; }
  }
</style>
