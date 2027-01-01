<script lang="ts">
  import { MAX_CSV_BYTES, MAX_IMPORT_BYTES, SIZE_ERROR, byteLength } from '$lib/csv/limits';
  import ProductPicker from './ProductPicker.svelte';
  import InfoPopover from './InfoPopover.svelte';
  import type { BundleSnapshot } from '$lib/bundles';
  import { quantityWord } from '$lib/bundles';
  import PackagingChoice from '$lib/components/PackagingChoice.svelte';
  import { packagingFields } from '$lib/packaging-choice';
  import { onMount } from 'svelte';
  import type { NameChange } from '$lib/csv/formats/generic';
  import type { MatchResult } from '$lib/csv';
  import { WHOLE_BEAN, grindNameFrom, type GrindQuestion } from '$lib/csv/grind';
  import { skuToGroupLabel, parseLbsFromSkuName } from '$lib/csv';
  import type { RoastGroup, BatchOverride, Product, CsvFormat } from '$lib/types';
  import { units } from '$lib/stores/units';
  import { batchSizeLabel, formatWeight, parseWeight, toUnits, unitLabel } from '$lib/calc';

  let {
    productionDate,
    onImportComplete
  }: {
    productionDate: string;
    onImportComplete: () => void;
  } = $props();

  let csvText = $state('');
  let filename = $state<string>('');
  let fileInput = $state<HTMLInputElement>();
  let loading = $state(false);
  let preview = $state<MatchResult[] | null>(null);
  let error = $state('');
  let bundleLines = $state<BundleSnapshot[]>([]);
  let bundleErrors = $state<{record:number;name:string;error:string}[]>([]);
  let skippedBundles = $state<{record:number;name:string}[]>([]);
  // Rows with a blank or 0 quantity block the import until the operator
  // chooses to skip them. The offer and the choice are both tied to the CSV
  // text and format the server checked: editing the text, loading another
  // file or picking another format withdraws them until a fresh preview.
  type QuantityInput = { text: string; formatId: string };
  let emptyOffer = $state<(QuantityInput & { records: number[] }) | null>(null);
  let skipEmptyFor = $state<(QuantityInput & { records: number[] }) | null>(null);
  let skippedEmpty = $state<number[]>([]);
  const sameInput = (input: QuantityInput | null) => !!input && input.text === csvText && input.formatId === selectedFormatId;
  const emptyRecords = $derived(emptyOffer && sameInput(emptyOffer) ? emptyOffer.records : []);
  // Exactly the records the operator was shown and agreed to skip.
  const skipEmptyRecords = $derived(skipEmptyFor && sameInput(skipEmptyFor) ? skipEmptyFor.records : []);
  function skipEmptyRows() {
    if (!emptyOffer || !sameInput(emptyOffer)) return;
    const earlier = skipEmptyFor && sameInput(skipEmptyFor) ? skipEmptyFor.records : [];
    const records = [...new Set([...earlier, ...emptyOffer.records])].sort((a, b) => a - b);
    skipEmptyFor = { text: emptyOffer.text, formatId: emptyOffer.formatId, records };
    emptyOffer = null;
    void handlePreview();
  }
  let bundlePreviewToken = $state('');
  let bundleHandling = $state<'expand'|'components'>('expand');
  let hasBundles = $state(false);
  let nameChanges = $state<NameChange[]>([]);
  type OpenGrindQuestion = GrindQuestion & { key:string; records:number[]; names:string[] };
  let grindQuestions = $state<OpenGrindQuestion[]>([]);
  function focusQuestion(key?: string | null) {
    const question = document.getElementById('grind-question-' + encodeURIComponent(key ?? ''));
    question?.focus();
    question?.scrollIntoView({ block: 'center' });
  }
  let answeringGrind = $state('');
  let grindError = $state('');
  let stats = $state({ total: 0, matched: 0, fuzzy: 0, unmatched: 0 });
  let groups = $state<RoastGroup[]>([]);
  let products = $state<Product[]>([]);
  let batchTypes = $state<BatchOverride[]>([]);
  let ignoredSkus = $state<string[]>([]);
  type AddSkuForm = {
    mode: 'create' | 'map';
    cleanName: string;
    lbs: number;
    packaging: string;
    excludeFromPickList: boolean;
    groupId: string;
    creatingNewGroup: boolean;
    newGroupLabel: string;
    newGroupBatchType: string;
    newGroupRoastLoss: number;
    newGroupType: 'blend' | 'single_origin';
    mapToProductId: string;
    /** Ids chosen when the form opens, so a retry after a lost answer gets
     *  the same group and product back instead of making new ones. */
    newGroupId: string;
    newProductId: string;
  };
  let addingSkus = $state<Record<string, AddSkuForm>>({});
  let manualMatches = $state<Record<string, string>>({});
  let isDragging = $state(false);
  let csvFormats = $state<CsvFormat[]>([]);
  let selectedFormatId = $state<string>('');
  const formatGrinds = $derived(Object.keys(csvFormats.find(f=>f.id===selectedFormatId)?.config.grind?.words ?? {}));
  const showGrind = $derived(!!preview?.some(m=>m.grindSource) || !!csvFormats.find(f=>f.id===selectedFormatId)?.config.grind);

  onMount(async () => {
    await loadGroups();
    await loadProducts();
    await loadBatchTypes();
    await loadCsvFormats();
    await loadPackagingNames();
    const bundleResponse = await fetch('/api/bundles');
    if (bundleResponse.ok) hasBundles = (await bundleResponse.json()).bundles.length > 0;

    // Warn if no batch types exist
    if (batchTypes.length === 0) {
      console.warn('No batch types found. Users must create batch types in Settings before creating groups.');
    }
  });

  async function loadCsvFormats() {
    const res = await fetch('/api/csv-formats');
    csvFormats = (await res.json()).filter((f: CsvFormat) => f.active);
    if (csvFormats.length > 0 && !selectedFormatId) {
      selectedFormatId = csvFormats[0].id;
    }
  }

  async function loadGroups() {
    const res = await fetch('/api/groups');
    groups = await res.json();
  }

  async function loadProducts() {
    const res = await fetch('/api/products');
    products = await res.json();
  }

  async function loadBatchTypes() {
    const res = await fetch('/api/batch-overrides');
    batchTypes = await res.json();
  }

  const unmatchedProducts = $derived(
    preview?.filter(m => m.confidence === 'none' && !ignoredSkus.includes(m.productName)) || []
  );

  function startAddSku(productName: string, mode: 'create' | 'map' = 'create') {
    const lbs = parseLbsFromSkuName(productName);
    const suggestedLabel = skuToGroupLabel(productName);
    const suggestedGroup = groups.find(g => g.label.toLowerCase().includes(suggestedLabel.toLowerCase()));

    addingSkus = {
      ...addingSkus,
      [productName]: {
        mode,
        cleanName: suggestedLabel ? `${suggestedLabel} - ${lbs >= 1 ? `${Math.round(lbs * 10) / 10}lb` : `${Math.round(lbs * 16 * 10) / 10}oz`}` : productName,
        lbs: lbs || 0,
        packaging: '',
        excludeFromPickList: false,
        groupId: suggestedGroup?.id || groups[0]?.id || '',
        creatingNewGroup: false,
        newGroupLabel: suggestedLabel,
        newGroupBatchType: batchTypes[0]?.batch_type || '',
        newGroupRoastLoss: 15,
        newGroupType: 'single_origin',
        mapToProductId: '',
        newGroupId: `group_${crypto.randomUUID()}`,
        newProductId: `prod_${crypto.randomUUID()}`
      }
    };
  }

  /** Lines whose add is saving. Their form is closed while they save. */
  let savingSkus = $state<Set<string>>(new Set());
  /** Why the last add for a line failed, shown on that line. */
  let skuErrors = $state<Record<string, string>>({});
  /** An existing product with the name the form tried to create. The line
   *  shows it and waits for the roaster to choose it. */
  let skuConflicts = $state<Record<string, Product>>({});
  /** A group or product saved by an earlier try (its answer was lost) whose
   *  details differ from the form now. The roaster picks which to keep. */
  let skuSavedDiffers = $state<Record<string, { kind: 'group'; saved: RoastGroup } | { kind: 'product'; saved: Product }>>({});

  /** Products a CSV line can link to: imports only match active products in active groups. */
  const usableProduct = (p: Product | undefined) => !!p && p.active && !!groups.find((g) => g.id === p.group_id)?.active;

  /** Packaging types by id, for naming a tracked product's bag. */
  let packagingNames = $state<Record<string, string>>({});
  async function loadPackagingNames() {
    try {
      const res = await fetch('/api/packaging');
      if (!res.ok) return;
      const list: { id: string; label: string }[] = (await res.json()).packaging ?? [];
      packagingNames = Object.fromEntries(list.map((p) => [p.id, p.label]));
    } catch { /* names fall back to "Tracked packaging" */ }
  }

  const packagingLabel = (p: { packaging_mode?: string | null; packaging_type_id?: string | null }) =>
    p.packaging_mode === 'untracked' ? 'Untracked / bulk'
      : p.packaging_mode === 'tracked' ? (p.packaging_type_id && packagingNames[p.packaging_type_id]) || 'Tracked packaging'
      : 'Packaging not set';

  /** The product fields that differ between what was saved and the form now. */
  function productDiffs(saved: Product, form: AddSkuForm): { field: string; saved: string; now: string }[] {
    const pack = packagingFields(form.packaging);
    const groupName = (id: string) => groups.find((g) => g.id === id)?.label ?? 'Unknown group';
    const savedGroup = groupName(saved.group_id);
    const currentGroup = groupName(form.groupId);
    // Group labels are not unique. Disambiguate only when the names collide.
    const sameLabel = savedGroup === currentGroup && saved.group_id !== form.groupId;
    const rows = [
      { field: 'Name', saved: saved.name, now: form.cleanName.trim() },
      { field: 'Weight', saved: formatWeight(Number(saved.lbs), $units), now: formatWeight(form.lbs, $units) },
      {
        field: 'Roast group',
        saved: sameLabel ? `${savedGroup} (${saved.group_id})` : savedGroup,
        now: sameLabel ? `${currentGroup} (${form.groupId})` : currentGroup
      },
      { field: 'Packaging', saved: packagingLabel(saved), now: packagingLabel(pack) },
      { field: 'Pick list', saved: saved.include_in_pick_list === false ? 'Left off' : 'Included', now: form.excludeFromPickList ? 'Left off' : 'Included' }
    ];
    return rows.filter((r) => r.saved !== r.now);
  }

  /** The group settings that differ between what was saved and the form now. */
  function groupDiffs(saved: RoastGroup, form: AddSkuForm): { field: string; saved: string; now: string }[] {
    const rows = [
      { field: 'Label', saved: saved.label, now: form.newGroupLabel },
      { field: 'Batch size', saved: saved.batch_type, now: form.newGroupBatchType },
      { field: 'Roast loss', saved: `${Number(saved.roast_loss_pct)}%`, now: `${form.newGroupRoastLoss}%` },
      { field: 'Type', saved: groupTypeLabel(saved.type), now: groupTypeLabel(form.newGroupType) }
    ];
    return rows.filter((r) => r.saved !== r.now);
  }

  const groupTypeLabel = (t: string) => (t === 'blend' ? 'Blend' : 'Single origin');

  /** Settle a saved-differs choice, then carry on with the add. */
  async function resolveSaved(productName: string, keep: 'saved' | 'mine') {
    const diff = skuSavedDiffers[productName];
    const formData = addingSkus[productName];
    if (!diff || !formData) return;
    const { [productName]: _d, ...restDiffs } = skuSavedDiffers;
    if (keep === 'mine') {
      // One guard for both saves: a dropped connection on either one leaves
      // the choice on the line with a retry message.
      let res: Response;
      try {
        res = diff.kind === 'group'
          ? await fetch('/api/groups', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
              ...diff.saved, label: formData.newGroupLabel, batch_type: formData.newGroupBatchType,
              roast_loss_pct: formData.newGroupRoastLoss, type: formData.newGroupType }) })
          : await fetch('/api/products', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
              ...diff.saved, name: formData.cleanName.trim(), lbs: formData.lbs, group_id: formData.groupId,
              include_in_pick_list: !formData.excludeFromPickList, ...packagingFields(formData.packaging) }) });
      } catch {
        skuErrors = { ...skuErrors, [productName]: `The connection dropped while saving your changes to the ${diff.kind}. Try Save my changes again.` };
        return;
      }
      if (!res.ok) {
        const msg = (await res.json().catch(() => ({}))).error;
        skuErrors = { ...skuErrors, [productName]: msg || 'Could not save your changes. Try again.' };
        return;
      }
    } else if (diff.kind === 'group') {
      formData.newGroupLabel = diff.saved.label;
      formData.newGroupBatchType = diff.saved.batch_type;
      formData.newGroupRoastLoss = Number(diff.saved.roast_loss_pct);
      formData.newGroupType = diff.saved.type as typeof formData.newGroupType;
    }
    skuSavedDiffers = restDiffs;
    if (diff.kind === 'group') {
      formData.creatingNewGroup = false;
      formData.groupId = diff.saved.id;
      await loadGroups();
    } else {
      formData.mode = 'map';
      formData.mapToProductId = diff.saved.id;
      await loadProducts();
    }
    await confirmAddSku(productName);
  }

  /** Checks a form before anything is saved. Returns the problem, if any. */
  function addProblem(formData: AddSkuForm): string | null {
    if (formData.mode === 'map') {
      if (!formData.mapToProductId) return 'Please select a product to map to';
      if (!usableProduct(products.find((p) => p.id === formData.mapToProductId))) return 'That product is archived. Restore it in Catalog before linking this line to it.';
      return null;
    }
    if (!formData.packaging) return 'Choose packaging or Untracked / bulk';
    if (formData.creatingNewGroup) {
      if (!formData.newGroupLabel.trim()) return 'Group label is required';
      if (!formData.newGroupBatchType) return 'Batch type is required. Please create batch types in Settings first.';
    } else if (!formData.groupId) return 'Please select or create a group';
    if (!formData.cleanName.trim()) return 'Product name is required';
    return null;
  }

  async function postJson(url: string, body: unknown): Promise<Response> {
    return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  }

  /** The roaster chose to link the line to the existing product shown. */
  function useExistingProduct(productName: string) {
    const existing = skuConflicts[productName];
    const formData = addingSkus[productName];
    if (!existing || !formData) return;
    formData.mode = 'map';
    formData.mapToProductId = existing.id;
    const { [productName]: _c, ...rest } = skuConflicts;
    skuConflicts = rest;
    const { [productName]: _e, ...errs } = skuErrors;
    skuErrors = errs;
  }

  async function confirmAddSku(productName: string) {
    if (savingSkus.has(productName)) return;
    const formData = addingSkus[productName];
    if (!formData) return;
    const problem = addProblem(formData);
    if (problem) { skuErrors = { ...skuErrors, [productName]: problem }; return; }

    // Collapse the form right away so the click is plainly taken and can't be
    // repeated. The line shows "Adding…" until the preview refreshes.
    error = '';
    const { [productName]: _err, ...otherErrors } = skuErrors;
    skuErrors = otherErrors;
    savingSkus = new Set(savingSkus).add(productName);
    const { [productName]: _form, ...otherForms } = addingSkus;
    addingSkus = otherForms;

    const fail = (message: string) => {
      // Reopen the form as it now stands: a group or product already made is
      // kept, so a retry never makes a second one.
      addingSkus = { ...addingSkus, [productName]: formData };
      skuErrors = { ...skuErrors, [productName]: message };
    };

    try {
      if (formData.mode === 'create') {
        if (formData.creatingNewGroup) {
          let groupRes: Response;
          try {
            groupRes = await postJson('/api/groups', {
            id: formData.newGroupId,
            label: formData.newGroupLabel,
            batch_type: formData.newGroupBatchType,
            roast_loss_pct: formData.newGroupRoastLoss,
            type: formData.newGroupType,
            components: [],
            active: true,
            created_at: new Date().toISOString().slice(0, 10)
          });
          } catch {
            // The group may have saved. The retry sends the same id, so it
            // gets that group back rather than a second one.
            return fail('The connection dropped while saving the group. Try again.');
          }
          if (groupRes.status === 409) {
            const body = await groupRes.clone().json().catch(() => ({}));
            if (body.code === 'saved_differs') {
              skuSavedDiffers = { ...skuSavedDiffers, [productName]: { kind: 'group', saved: body.saved } };
              return fail('Your first try already saved this group, with different settings. Pick which to keep below.');
            }
          }
          if (!groupRes.ok) return fail(`Failed to create group: ${(await groupRes.json().catch(() => ({}))).error || groupRes.statusText}`);
          formData.groupId = (await groupRes.json()).id;
          formData.creatingNewGroup = false;
          await loadGroups();
        }
        const groupId = formData.groupId;
        const cleanName = formData.cleanName.trim();

        let productId: string | null = null;
        try {
          const productRes = await postJson('/api/products', {
            id: formData.newProductId,
            name: cleanName,
            include_in_pick_list: !formData.excludeFromPickList,
            lbs: formData.lbs,
            ...packagingFields(formData.packaging),
            group_id: groupId,
            active: true,
            created_at: new Date().toISOString().slice(0, 10)
          });
          if (productRes.ok) productId = (await productRes.json()).id;
          else if (productRes.status === 409) {
            const body = await productRes.json().catch(() => ({}));
            if (body.code === 'saved_differs') {
              skuSavedDiffers = { ...skuSavedDiffers, [productName]: { kind: 'product', saved: body.saved } };
              return fail('Your first try already saved this product, with different details. Pick which to keep below.');
            }
            // A different product already has this name. Show it and let the
            // roaster decide: its weight or packaging may not match.
            await loadProducts();
            const existing = products.find((p) => p.id === body.matches?.[0]?.id);
            if (existing) skuConflicts = { ...skuConflicts, [productName]: existing };
            return fail(`A product named "${existing?.name ?? cleanName}" already exists. Check it below before using it, or change the name.`);
          } else return fail((await productRes.json().catch(() => ({}))).error || 'Could not create product. Please try again.');
        } catch {
          // The product may have saved. The retry sends the same id, so it
          // gets that product back instead of being refused as a duplicate.
          return fail('The connection dropped while saving the product. Try again.');
        }

        if (!productId) return fail('Could not create product. Please try again.');

        // From here on the product exists: any retry links to it.
        formData.mode = 'map';
        formData.mapToProductId = productId;
        await loadProducts();
        if (cleanName.toLowerCase() === productName.toLowerCase()) {
          await handlePreview();
          return;
        }
      }

      try {
        const aliasRes = await postJson('/api/aliases', { alias_name: productName, product_id: formData.mapToProductId, active: true });
        if (!aliasRes.ok) return fail(`Couldn't link "${productName}" to the product: ${(await aliasRes.json().catch(() => ({}))).error || aliasRes.statusText}. Try Create Alias again.`);
      } catch {
        return fail(`The connection dropped while linking "${productName}". Try Create Alias again.`);
      }
      await handlePreview();
    } catch (err) {
      fail(`Failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      const next = new Set(savingSkus);
      next.delete(productName);
      savingSkus = next;
    }
  }

  function ignoreSku(productName: string) {
    ignoredSkus = [...ignoredSkus, productName];
    const { [productName]: _, ...rest } = addingSkus;
    addingSkus = rest;
  }

  function cancelAddSku(productName: string) {
    const { [productName]: _conflict, ...otherConflicts } = skuConflicts;
    skuConflicts = otherConflicts;
    const { [productName]: _saved, ...otherSaved } = skuSavedDiffers;
    skuSavedDiffers = otherSaved;
    const { [productName]: _, ...rest } = addingSkus;
    addingSkus = rest;
  }

  function handleFileSelect(e: Event) {
    const target = e.target as HTMLInputElement;
    const file = target.files?.[0];
    if (!file) return;
    loadFile(file);
  }

  let activeReader: FileReader | undefined;
  function loadFile(file: File) {
    // Check the replacement before touching what's loaded, so a wrong or
    // oversized file leaves the current CSV, filename and preview in place.
    if (!file.name.toLowerCase().endsWith('.csv') && file.type !== 'text/csv') {
      error = 'Please drop a CSV file';
      return;
    }
    if (file.size > MAX_CSV_BYTES) {
      error = SIZE_ERROR;
      return;
    }
    activeReader?.abort();
    preview = null;
    filename = '';
    csvText = '';
    error = '';
    filename = file.name;
    const reader = activeReader = new FileReader();
    reader.onload = (e) => {
      csvText = e.target?.result as string;
    };
    reader.readAsText(file);
  }

  function handleDragEnter(e: DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (loading) return;
    isDragging = true;
  }

  function handleDragLeave(e: DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    // Only un-highlight when leaving the drop zone itself, not child elements
    if (e.currentTarget === e.target) {
      isDragging = false;
    }
  }

  function handleDragOver(e: DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = 'copy';
    }
  }

  function handleDrop(e: DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    isDragging = false;
    if (loading) return;

    const file = e.dataTransfer?.files?.[0];
    if (file) {
      loadFile(file);
    }
  }

  async function postImport(payload: Record<string, unknown>) {
    if (byteLength(csvText) > MAX_CSV_BYTES) {
      error = SIZE_ERROR;
      return;
    }
    const body = JSON.stringify(payload);
    if (byteLength(body) > MAX_IMPORT_BYTES) {
      error = SIZE_ERROR;
      return;
    }
    const res = await fetch('/api/orders/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body
    });
    if (res.status === 413) {
      error = SIZE_ERROR;
      return;
    }
    return res;
  }

  async function handlePreview(keepVisible = false) {
    if (!csvText.trim()) {
      error = 'Please upload a CSV file or paste CSV text';
      return;
    }

    loading = true;
    error = '';
    // A refresh after answering a grind question keeps the table in place.
    if (!keepVisible) preview = null;

    const sent: QuantityInput = { text: csvText, formatId: selectedFormatId };
    try {
      const res = await postImport({
        csvText,
        productionDate,
        confirm: false,
        bundleHandling,
        formatId: selectedFormatId,
        skipEmptyRecords
      });
      if (!res) return;
      const data = await res.json();

      emptyOffer = null;
      if (!res.ok) {
        error = data.error || 'Preview failed';
        if (data.code === 'empty_quantities') emptyOffer = { ...sent, records: data.records ?? [] };
        return;
      }
      skippedEmpty = data.skippedEmpty ?? [];

      bundleLines = data.bundleLines ?? [];
      bundleErrors = data.bundleErrors ?? [];
      skippedBundles = data.skippedBundles ?? [];
      bundlePreviewToken = data.bundlePreviewToken ?? '';
      preview = data.matches;
      nameChanges = data.nameChanges ?? [];
      grindQuestions = data.grindQuestions ?? [];
      stats = {
        total: data.total,
        matched: data.matches.filter((m: MatchResult) => m.confidence === 'exact' || m.confidence === 'alias').length,
        fuzzy: 0,
        unmatched: data.unmatched
      };
    } catch (err) {
      error = 'Network error';
    } finally {
      loading = false;
    }
  }

  /** Save the answer to this format's grind words, then preview again with it. */
  async function answerGrind(q:OpenGrindQuestion, answer:{grind:string}|{notGrind:true}) {
    answeringGrind = q.key; grindError = '';
    try {
      const res = await fetch('/api/csv-formats/grind-words', {
        method:'POST', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ formatId:selectedFormatId, spelling:q.raw, ...answer })
      });
      const data = await res.json().catch(()=>({}));
      if (!res.ok) { grindError = data.error || 'Could not save that answer.'; return; }
      csvFormats = csvFormats.map(f=>f.id===data.id ? data : f);
      await handlePreview(true);
    } catch {
      grindError = 'The connection dropped while saving that answer. Try again.';
    } finally {
      answeringGrind = '';
    }
  }

  async function handleConfirm() {
    if (!preview) return;

    loading = true;
    error = '';

    const sent: QuantityInput = { text: csvText, formatId: selectedFormatId };
    try {
      const res = await postImport({
        csvText,
        productionDate,
        filename: filename || 'pasted.csv',
        confirm: true,
        bundleHandling,
        bundlePreviewToken,
        manualMatches,
        formatId: selectedFormatId,
        skipEmptyRecords
      });
      if (!res) return;
      const data = await res.json();

      if (!res.ok) {
        error = data.error || 'Import failed';
        if (data.code === 'empty_quantities') emptyOffer = { ...sent, records: data.records ?? [] };
        return;
      }

      alert(`Successfully imported ${data.created} order(s)!`);
      csvText = '';
      filename = '';
      preview = null;
      onImportComplete();
    } catch (err) {
      error = 'Network error';
    } finally {
      loading = false;
    }
  }
</script>

<div class="csv-import">
  <h3>Import Orders from CSV</h3>

  {#if csvFormats.length === 0}
    <div class="format-warning">
      No CSV formats configured yet. Add a format in the Catalog to begin importing.
    </div>
  {:else}
    <div class="format-selector">
      <label for="format-select">Format:</label>
      <select id="format-select" bind:value={selectedFormatId} disabled={loading}>
        {#each csvFormats as fmt}
          <option value={fmt.id}>{fmt.name}</option>
        {/each}
      </select>
    </div>
  {/if}

  <div class="upload-section">
    <div
      class="drop-zone"
      class:dragging={isDragging}
      ondragenter={handleDragEnter}
      ondragleave={handleDragLeave}
      ondragover={handleDragOver}
      ondrop={handleDrop}
      role="button"
      tabindex="0"
      onclick={() => !loading && fileInput?.click()}
      onkeydown={(e) => (e.key === 'Enter' || e.key === ' ') && !loading && fileInput?.click()}
    >
      <div class="drop-zone-content">
        <div class="drop-zone-icon">📄</div>
        <div class="drop-zone-text">
          {#if isDragging}
            Drop CSV file here
          {:else if filename}
            <strong>{filename}</strong> loaded — drop or click to replace
          {:else}
            Drop CSV file here, or <span class="link">click to browse</span>
          {/if}
        </div>
      </div>
    </div>
    <input
      type="file"
      accept=".csv,text/csv"
      bind:this={fileInput}
      onchange={handleFileSelect}
      style="display: none;"
    />

    <div class="or-divider">or paste CSV text:</div>

    <textarea
      bind:value={csvText}
      placeholder="Item - Name,Item - Qty&#10;&quot;Nano Genji Ethiopia - 10oz&quot;,&quot;4&quot;&#10;..."
      rows="6"
      disabled={loading}
    ></textarea>

    {#if error}
      <div class="error">{error}
        {#if emptyRecords.length}
          <button type="button" class="skip-empty" onclick={skipEmptyRows} disabled={loading}>Skip {emptyRecords.length === 1 ? 'this row' : `these ${emptyRecords.length} rows`} and preview again</button>
        {/if}
      </div>
    {/if}

    <button type="button" onclick={() => handlePreview()} disabled={loading || !csvText.trim()}>
      {loading ? 'Processing...' : 'Preview Import'}
    </button>
  </div>

  {#if hasBundles || bundleLines.length || bundleErrors.length || skippedBundles.length}
    <div class="bundle-options">
    <label for="bundle-handling">Bundle lines in this export</label>
    <select id="bundle-handling" bind:value={bundleHandling} onchange={()=>preview=null} disabled={loading}>
      <option value="expand">Parent bundle lines only — expand into products</option>
      <option value="components">Already expanded — ignore bundle parent lines</option>
    </select>
    <InfoPopover label="Bundle import help"><p>Choose “Already expanded” if the export includes component lines for the same bundles, to avoid double counting. Bag-count subscriptions need one original record per subscription.</p></InfoPopover>
    </div>
  {/if}

  {#if preview}
    <div class="preview-section">
      {#if bundleErrors.length}
        <div role="alert" class="error"><strong>Bundle setup needs attention — nothing will be imported until these are resolved.</strong>
          <ul>{#each bundleErrors as issue}<li>Record {issue.record}: {issue.name} — {issue.error}</li>{/each}</ul>
          <p>Update Catalog → Bundles, then preview again.</p>
        </div>
      {/if}
      {#if skippedEmpty.length}<p role="status">Skipping {skippedEmpty.length} row{skippedEmpty.length === 1 ? '' : 's'} with no quantity: record{skippedEmpty.length === 1 ? '' : 's'} {skippedEmpty.join(', ')}.</p>{/if}
      {#if skippedBundles.length}<p>Ignoring {skippedBundles.length} bundle parent line(s). Only the exported component products will be imported.</p>{/if}
      {#if bundleLines.length}
        <details class="cleanup-summary" open>
          <summary>Bundle expansion — {bundleLines.length} source line(s)</summary>
          <InfoPopover label="Bundle contents help"><p>Contents use production date {productionDate}. Confirmed imports keep these selections when lineups change.</p></InfoPopover>
          {#each bundleLines as line}<div><strong>Record {line.source_record}: {line.name} · {line.source_quantity} {quantityWord(line.quantity_mode, line.source_quantity)}</strong>
            <ul>{#each line.components as c}<li>{c.name} × {c.quantity}</li>{/each}</ul></div>{/each}
        </details>
      {/if}
      {#if nameChanges.length > 0}
        <details class="cleanup-summary">
          <summary>Name cleanup changed {nameChanges.length} CSV record(s)</summary>
          <InfoPopover label="Name cleanup help"><p>Saved rules were applied before matching and grouping. Quantities are unchanged.</p></InfoPopover>
          <ul>{#each nameChanges.slice(0, 20) as row}
            <li>Record {row.record}: <s>{row.original}</s> → <strong>{row.cleaned}</strong> (× {row.quantity})</li>
          {/each}</ul>
          {#if nameChanges.length > 20}<p>Showing the first 20 changed records.</p>{/if}
        </details>
      {/if}
      <div class="stats">
        <div class="stat">
          <span class="label">Total:</span>
          <span class="value">{stats.total}</span>
        </div>
        <div class="stat success">
          <span class="label">Matched:</span>
          <span class="value">{stats.matched}</span>
        </div>
        {#if stats.unmatched > 0}
          <div class="stat error">
            <span class="label">Unmatched:</span>
            <span class="value">{stats.unmatched}</span>
          </div>
        {/if}
      </div>

      {#if unmatchedProducts.length > 0}
        <div class="unmatched-section">
          <h4>Unmapped Products ({unmatchedProducts.length})</h4>
          <p class="help-text">These products were not found in your catalog. Add them or ignore to continue.</p>

          {#each unmatchedProducts as match}
            <div class="unmatched-product">
              <div class="product-header">
                <strong>{match.productName}</strong>
                <span class="qty-badge">Qty: {match.quantity}</span>
              </div>
              {#if match.grindNamePending}
                <!-- Mapping now would save the full name as an alias and hide the grind question. -->
                <p class="grind-wait" role="note"><button type="button" onclick={() => focusQuestion(match.grindQuestion)}>Answer the grind question</button> before mapping. The product to match depends on whether that word is a grind.</p>
              {:else}

              {#if skuErrors[match.productName]}<p class="sku-error" role="alert">{skuErrors[match.productName]}</p>{/if}
              {#if skuConflicts[match.productName] && addingSkus[match.productName]}
                {@const existing = skuConflicts[match.productName]}
                <div class="sku-conflict" role="group" aria-label="Existing product {existing.name}">
                  <b>{existing.name}</b>
                  <span>{groups.find((g) => g.id === existing.group_id)?.label ?? 'Unknown group'} · {formatWeight(existing.lbs, $units)} · {existing.packaging_mode === 'untracked' ? 'Untracked / bulk' : existing.packaging_mode === 'tracked' ? 'Tracked packaging' : 'Packaging not set'}{existing.active ? '' : ' · Archived'}</span>
                  {#if usableProduct(existing)}
                    <button type="button" class="btn-confirm" onclick={() => useExistingProduct(match.productName)}>Use {existing.name} for “{match.productName}”</button>
                  {:else}
                    <p class="sku-note">It's archived{existing.active ? ' (its roast group is)' : ''}, so imports can't match it. Restore it in Catalog under Archived, then preview again, or give this product a different name.</p>
                    <button type="button" class="btn-confirm" disabled>Use {existing.name} for “{match.productName}”</button>
                  {/if}
                </div>
              {/if}
              {#if skuSavedDiffers[match.productName] && addingSkus[match.productName]}
                {@const diff = skuSavedDiffers[match.productName]}
                {@const form = addingSkus[match.productName]}
                {@const changes = diff.kind === 'group' ? groupDiffs(diff.saved, form) : productDiffs(diff.saved, form)}
                <div class="sku-conflict" role="group" aria-label="Already saved {diff.kind}">
                  <table class="sku-diff">
                    <thead><tr><th scope="col">Changed</th><th scope="col">Saved</th><th scope="col">Now</th></tr></thead>
                    <tbody>
                      {#each changes as c (c.field)}
                        <tr><th scope="row">{c.field}</th><td>{c.saved}</td><td>{c.now}</td></tr>
                      {:else}
                        <tr><td colspan="3">No differences now. Either choice keeps the same {diff.kind}.</td></tr>
                      {/each}
                    </tbody>
                  </table>
                  <div class="sku-choice">
                    <button type="button" class="btn-cancel" onclick={() => resolveSaved(match.productName, 'saved')}>Keep what was saved</button>
                    <button type="button" class="btn-confirm" onclick={() => resolveSaved(match.productName, 'mine')}>Save my changes</button>
                  </div>
                </div>
              {/if}
              {#if savingSkus.has(match.productName)}
                <p class="sku-saving" role="status">Adding “{match.productName}”…</p>
              {:else if addingSkus[match.productName]}
                {@const formData = addingSkus[match.productName]}
                <div class="add-form">
                  <div class="mode-tabs">
                    <button
                      class="mode-tab"
                      class:active={formData.mode === 'create'}
                      onclick={() => formData.mode = 'create'}
                    >Create New Product</button>
                    <button
                      class="mode-tab"
                      class:active={formData.mode === 'map'}
                      onclick={() => formData.mode = 'map'}
                    >Map to Existing</button>
                  </div>

                  {#if formData.mode === 'map'}
                    <div class="form-row">
                      <ProductPicker products={products.filter(p=>p.active)} {groups} bind:value={formData.mapToProductId} label="Map to product"/>
                    </div>
                    <p class="alias-hint">
                      This will create an alias so "{match.productName}" automatically maps to the selected product on future imports.
                    </p>
                  {:else}
                    <div class="form-row">
                      <label>
                        Roast Group:
                        <select
                          bind:value={formData.groupId}
                          onchange={(e) => {
                            const target = e.target as HTMLSelectElement;
                            formData.creatingNewGroup = target.value === '__new__';
                          }}
                          class="group-select"
                        >
                          <option value="__new__">+ Create New Group</option>
                          {#each groups as group}
                            <option value={group.id}>{group.label}</option>
                          {/each}
                        </select>
                      </label>
                    </div>

                    {#if formData.creatingNewGroup}
                      <div class="new-group-form">
                        <h5>New Group Details</h5>
                        <div class="form-row">
                          <label>
                            Group Label:
                            <input
                              type="text"
                              bind:value={formData.newGroupLabel}
                              placeholder="e.g., Ethiopia Natural"
                              class="text-input"
                            />
                          </label>
                          <label>
                            Type:
                            <select bind:value={formData.newGroupType} class="select-input">
                              <option value="single_origin">Single Origin</option>
                              <option value="blend">Blend</option>
                            </select>
                          </label>
                        </div>
                        <div class="form-row">
                          <label>
                            Batch size:
                            <select bind:value={formData.newGroupBatchType} class="select-input">
                              {#each batchTypes as batchType}
                                <option value={batchType.batch_type}>
                                  {batchSizeLabel(batchType, $units)}
                                </option>
                              {/each}
                            </select>
                          </label>
                          <label>
                            Roast Loss %:
                            <input
                              type="number"
                              step="0.1"
                              min="0"
                              max="100"
                              bind:value={formData.newGroupRoastLoss}
                              class="number-input"
                            />
                          </label>
                        </div>
                      </div>
                    {/if}

                    <div class="form-row">
                      <label>
                        Product Name:
                        <input
                          type="text"
                          bind:value={formData.cleanName}
                          placeholder="e.g., Sure Thing - 10.9oz"
                          class="text-input"
                        />
                      </label>
                    </div>
                    {#if formData.cleanName.toLowerCase() !== match.productName.toLowerCase()}
                      <p class="alias-hint">
                        An alias will be created: "{match.productName}" &rarr; "{formData.cleanName}"
                      </p>
                    {/if}
                    <div class="form-row">
                      <label>
                        Weight ({unitLabel($units)}):
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={formData.lbs ? toUnits(formData.lbs, $units).toFixed(4).replace(/\.?0+$/, '') : ''}
                          oninput={(e) => {
                            const v = parseWeight((e.target as HTMLInputElement).value, $units);
                            formData.lbs = isFinite(v) ? v : 0;
                          }}
                          class="weight-input"
                        />
                      </label>
                    </div>

                    <PackagingChoice bind:value={formData.packaging}/><label><input type="checkbox" bind:checked={formData.excludeFromPickList}/> Exclude from printed product pick lists (keep roast totals)</label>
                  {/if}

                  <div class="form-actions">
                    <button type="button" class="btn-confirm" disabled={formData.mode === 'create' && !formData.packaging} onclick={() => confirmAddSku(match.productName)}>
                      {#if formData.mode === 'map'}
                        Create Alias
                      {:else if formData.creatingNewGroup}
                        Create Group, Product & Alias
                      {:else if formData.cleanName.toLowerCase() !== match.productName.toLowerCase()}
                        Create Product & Alias
                      {:else}
                        Create Product
                      {/if}
                    </button>
                    <button type="button" class="btn-cancel" onclick={() => cancelAddSku(match.productName)}>
                      Cancel
                    </button>
                  </div>
                </div>
              {:else}
                <div class="product-actions">
                  <button type="button" class="btn-add" onclick={() => startAddSku(match.productName, 'create')}>
                    Add Product
                  </button>
                  <button type="button" class="btn-add" onclick={() => startAddSku(match.productName, 'map')}>
                    Map to Existing
                  </button>
                  <button type="button" class="btn-ignore" onclick={() => ignoreSku(match.productName)}>
                    Ignore
                  </button>
                </div>
              {/if}
              {/if}
            </div>
          {/each}
        </div>
      {/if}

      {#if grindQuestions.length}
        <section class="grind-questions" aria-label="Grind questions">
          <p class="grind-questions-head"><strong>{grindQuestions.length} grind question{grindQuestions.length === 1 ? '' : 's'}</strong> Each answer is saved for this CSV format, so it's only asked once.</p>
          {#each grindQuestions as q (q.key)}
            <div id={'grind-question-' + encodeURIComponent(q.key)} tabindex="-1" class="grind-ask" class:unknown={q.kind === 'unknown'} role="group" aria-label={`Grind question: ${q.raw}`}>
              {#if q.kind === 'fuzzy'}
                <p><strong>“{q.raw}”</strong> looks like <strong>{q.suggestion}</strong>, but this format hasn't seen that spelling.</p>
              {:else}
                <p>The product matches once <strong>“{q.raw}”</strong> is taken off{q.source === 'column' ? ' the grind column' : ' the name'}. Is it a grind?</p>
              {/if}
              <p class="grind-lines">{q.names.slice(0,3).join(' · ')}{q.names.length > 3 ? ` and ${q.names.length - 3} more` : ''}</p>
              <div class="grind-buttons">
                {#if q.kind === 'fuzzy' && q.suggestion}
                  <button type="button" disabled={!!answeringGrind || loading} onclick={()=>answerGrind(q,{grind:q.suggestion!})}>Yes, {q.suggestion}</button>
                {:else}
                  <button type="button" disabled={!!answeringGrind || loading} onclick={()=>answerGrind(q,{grind:grindNameFrom(q.raw)})}>Yes, new grind “{grindNameFrom(q.raw)}”</button>
                {/if}
                <select aria-label={`Another grind for ${q.raw}`} disabled={!!answeringGrind || loading}
                  onchange={(e)=>{ const v=(e.currentTarget as HTMLSelectElement).value; if (v) answerGrind(q,{grind:v}); }}>
                  <option value="">{q.kind === 'fuzzy' ? 'Pick another grind…' : 'Same as…'}</option>
                  {#each formatGrinds.filter(g=>g!==q.suggestion) as g}<option value={g}>{g}</option>{/each}
                </select>
                {#if q.kind === 'fuzzy'}
                  <button type="button" class="secondary" disabled={!!answeringGrind || loading} onclick={()=>answerGrind(q,{grind:grindNameFrom(q.raw)})}>New grind</button>
                {/if}
                <button type="button" class="secondary" disabled={!!answeringGrind || loading} onclick={()=>answerGrind(q,{notGrind:true})}>Not a grind</button>
              </div>
            </div>
          {/each}
          {#if grindError}<p class="error" role="alert">{grindError}</p>{/if}
        </section>
      {/if}

      <div class="preview-table">
        <table>
          <thead>
            <tr>
              <th>CSV Product Name</th>
              <th>Qty</th>
              <th>Matched Product</th>
              {#if showGrind}<th>Grind</th>{/if}
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {#each preview as match}
              <tr class={match.confidence}>
                <td>{match.sourceName ?? match.productName}{#if match.sourceName && match.sourceName !== match.productName}<span class="grind-src">matched as {match.productName}</span>{/if}</td>
                <td>{match.quantity}</td>
                <td>
                  {#if match.matchedProduct}
                    {match.matchedProduct.name}
                  {:else}
                    <em>No match found</em>
                  {/if}
                </td>
                {#if showGrind}
                  <td class="grind-cell">
                    <span class="grind-chip" class:ground={!!match.grind} class:pending={!!match.grindQuestion}>{match.grind ?? WHOLE_BEAN}{match.grindQuestion ? '?' : ''}</span>
                    <span class="grind-src">{match.grindSource ? `from ${match.grindSource}` : 'no grind word'}</span>
                    {#if match.grindConflict}<span class="grind-conflict">Name says {match.grindConflict.name}, column says {match.grindConflict.column}. Using the column.</span>{/if}
                  </td>
                {/if}
                <td>
                  {#if match.confidence === 'exact'}
                    <span class="badge success">Matched</span>
                  {:else if match.confidence === 'alias'}
                    <span class="badge success">Alias</span>
                  {:else}
                    <span class="badge error">Not Found</span>
                  {/if}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>

      <div class="actions">
        {#if stats.unmatched > 0}
          <p class="warning-text">
            Warning: {stats.unmatched} product{stats.unmatched > 1 ? 's' : ''} could not be matched and will be skipped.
          </p>
        {/if}

        {#if grindQuestions.length}<p class="warning-text">Answer the grind question{grindQuestions.length === 1 ? '' : 's'} above to import.</p>{/if}
        <button type="button" onclick={handleConfirm} disabled={loading || stats.matched === 0 || bundleErrors.length > 0 || grindQuestions.length > 0}>
          Import {stats.matched} Order{stats.matched !== 1 ? 's' : ''}
        </button>
        <button type="button" onclick={() => preview = null} disabled={loading}>
          Cancel
        </button>
      </div>
    </div>
  {/if}
</div>

<style>
  .grind-questions { margin:0 0 16px; }
  .grind-questions-head { font-size:12px; color:var(--text-muted); margin:0 0 8px; }
  .grind-questions-head strong { color:var(--text); margin-right:6px; }
  .grind-ask { border-left:3px solid var(--warning, #8A5A00); background:var(--bg-raised); padding:10px 12px; margin-bottom:8px; font-size:13px; }
  .grind-ask.unknown { border-left-color:var(--accent); }
  .grind-ask p { margin:0 0 6px; }
  .grind-lines { font-size:11px; color:var(--text-muted); overflow-wrap:anywhere; }
  .grind-buttons { display:flex; flex-wrap:wrap; gap:6px; align-items:center; }
  .grind-buttons button, .grind-buttons select { font:inherit; font-size:12px; padding:5px 10px; }
  .grind-buttons select { background:var(--bg); color:var(--text); border:1px solid var(--border); }
  .grind-buttons .secondary { background:transparent; color:var(--text); border:1px solid var(--border); }
  .grind-chip { display:inline-block; padding:1px 7px; border:1px solid var(--border); font-size:12px; white-space:nowrap; }
  .grind-chip.ground { font-weight:700; }
  .grind-chip.pending { border-style:dashed; }
  .grind-src { display:block; font-size:11px; color:var(--text-muted); }
  .grind-wait { font-size:12px; color:var(--text-muted); margin:6px 0 0; }
  .grind-conflict { display:block; font-size:11px; color:var(--danger); }
  .bundle-options { margin:16px 0; padding:12px; border:1px solid var(--border); font-size:12px; line-height:1.5; }
  .bundle-options label {display:block;margin-bottom:6px;font-weight:600;}
  .bundle-options select {width:100%;padding:8px;background:var(--bg);color:var(--text);border:1px solid var(--border);font:inherit;}
  .bundle-options p {margin:8px 0 0;color:var(--text-muted);}
  .cleanup-summary { margin-bottom: 16px; overflow-wrap: anywhere; }
  .cleanup-summary li { margin-block: 8px; }
  .csv-import {
    background: var(--bg-raised);
    border: 1px solid var(--border);
    border-radius: 0;
    padding: 1.5rem;
    margin-bottom: 2rem;
  }

  h3 {
    margin: 0 0 1rem 0;
    font-size: 1.25rem;
    color: var(--text);
  }

  .format-selector {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    margin-bottom: 1rem;
  }

  .format-selector label {
    font-size: 11px;
    font-weight: 600;
    color: var(--text-muted);
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }

  .format-selector select {
    padding: 6px 12px;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 0;
    color: var(--text);
    font-family: var(--font-family);
    font-size: 13px;
  }

  .format-warning {
    background: var(--bg-accent);
    border: 1px solid var(--warn-border);
    color: var(--warn-text);
    padding: 0.75rem 1rem;
    border-radius: 0;
    margin-bottom: 1rem;
    font-size: 0.9rem;
  }

  .upload-section {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  .drop-zone {
    border: 2px dashed var(--border);
    border-radius: 0;
    padding: 2rem 1rem;
    background: var(--bg);
    cursor: pointer;
    transition: border-color 0.15s, background 0.15s;
  }

  .drop-zone:hover {
    border-color: var(--accent);
    background: var(--bg-sunken);
  }

  .drop-zone.dragging {
    border-color: var(--accent);
    background: var(--bg-accent);
  }

  .drop-zone-content {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.5rem;
    pointer-events: none;
  }

  .drop-zone-icon {
    font-size: 2rem;
    opacity: 0.6;
  }

  .drop-zone-text {
    color: var(--text-muted);
    font-size: 0.95rem;
  }

  .drop-zone-text strong {
    color: var(--text);
  }

  .drop-zone-text .link {
    color: var(--accent);
    text-decoration: underline;
  }

  .or-divider {
    text-align: center;
    color: var(--text-muted);
    font-size: 0.9rem;
  }

  textarea {
    width: 100%;
    padding: 0.75rem;
    border: 1px solid var(--border);
    border-radius: 0;
    background: var(--bg);
    color: var(--text);
    font-family: monospace;
    font-size: 0.9rem;
  }

  button {
    padding: 0.75rem 1rem;
    background: var(--text);
    color: var(--bg);
    border: 1px solid var(--text);
    border-radius: 0;
    cursor: pointer;
    font-size: 1rem;
    font-family: var(--font-family);
    font-weight: 600;
  }

  button:hover:not(:disabled) {
    background: var(--button-dark-hover);
    border-color: var(--button-dark-hover);
  }

  button:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }

  .error {
    background: var(--danger-bg);
    color: var(--danger);
    padding: 0.75rem;
    border: 1px solid var(--danger-border);
    border-radius: 0;
    font-size: 0.9rem;
  }

  .preview-section {
    margin-top: 2rem;
    padding-top: 2rem;
    border-top: 1px solid var(--border);
  }

  .stats {
    display: flex;
    gap: 1rem;
    margin-bottom: 1rem;
    flex-wrap: wrap;
  }

  .stat {
    background: var(--bg-sunken);
    padding: 0.5rem 1rem;
    border-radius: 0;
    display: flex;
    gap: 0.5rem;
    border: 1px solid var(--border);
  }

  .stat.success {
    background: var(--ok-fill);
    color: var(--ok-text);
    border-color: var(--ok-border);
  }

  .stat.warning {
    background: var(--bg-accent);
    color: var(--warn-text);
    border-color: var(--warn-border);
  }

  .stat.error {
    background: var(--danger-bg);
    color: var(--danger);
    border-color: var(--danger-border);
  }

  .stat .label {
    font-weight: 600;
  }

  .preview-table {
    overflow-x: auto;
    margin-bottom: 1rem;
  }

  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 0.9rem;
  }

  th {
    background: var(--border-subtle);
    padding: 0.75rem;
    text-align: left;
    border-bottom: 2px solid var(--border);
    color: var(--text);
    font-weight: 600;
  }

  td {
    padding: 0.75rem;
    border-bottom: 1px solid var(--border-subtle);
    color: var(--text);
  }

  tr.alias {
    background: var(--bg);
  }

  tr.none {
    background: var(--bg);
    color: var(--text-muted);
  }

  .badge {
    display: inline-block;
    padding: 0.25rem 0.5rem;
    border-radius: 0;
    font-size: 0.75rem;
    font-weight: 600;
    text-transform: uppercase;
  }

  .badge.success {
    background: var(--ok-fill);
    color: var(--ok-text);
  }

  .badge.warning {
    background: var(--bg-accent);
    color: var(--warn-text);
  }

  .badge.error {
    background: var(--danger-bg);
    color: var(--danger);
  }

  .actions {
    display: flex;
    gap: 1rem;
    align-items: center;
  }

  .warning-text {
    color: var(--danger);
    margin: 0;
    flex: 1;
  }

  .unmatched-section {
    background: var(--bg-accent);
    border: 1px solid var(--warn-border);
    border-radius: 0;
    padding: 1rem;
    margin-bottom: 1rem;
  }

  .unmatched-section h4 {
    margin: 0 0 0.5rem 0;
    font-size: 1rem;
    color: var(--warn-text);
    font-weight: 600;
  }

  .help-text {
    margin: 0 0 1rem 0;
    font-size: 0.85rem;
    color: var(--text-muted);
  }

  .sku-saving { margin: 8px 0 0; color: var(--text-muted); }
  .sku-error { margin: 8px 0 0; color: var(--danger); }
  .sku-conflict { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; padding: 10px; border: 1px solid var(--warn-border); }
  .sku-conflict span { color: var(--text-muted); font-size: 12px; }
  .sku-conflict button { align-self: flex-start; }
  .sku-choice { display: flex; gap: 8px; flex-wrap: wrap; }
  .sku-diff { border-collapse: collapse; font-size: 12px; }
  .sku-diff th, .sku-diff td { text-align: left; padding: 4px 12px 4px 0; border-bottom: 1px solid var(--border); }
  .sku-diff thead th { color: var(--text-muted); font-weight: 400; }
  .sku-note { margin: 0; font-size: 12px; }
  .unmatched-product {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 0;
    padding: 0.75rem;
    margin-bottom: 0.75rem;
  }

  .unmatched-product:last-child {
    margin-bottom: 0;
  }

  .product-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 0.5rem;
  }

  .qty-badge {
    background: var(--border-subtle);
    padding: 0.25rem 0.5rem;
    border-radius: 0;
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--text);
  }

  .product-actions {
    display: flex;
    gap: 0.5rem;
  }

  .mode-tabs {
    display: flex;
    border: 1px solid var(--border);
    border-radius: 0;
    overflow: hidden;
    margin-bottom: 0.75rem;
  }

  .mode-tab {
    flex: 1;
    padding: 6px 12px;
    background: transparent;
    border: none;
    border-right: 1px solid var(--border);
    color: var(--text-muted);
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    font-family: var(--font-family);
  }

  .mode-tab:last-child {
    border-right: none;
  }

  .mode-tab.active {
    background: var(--accent);
    color: var(--bg);
  }

  .alias-hint {
    font-size: 11px;
    color: var(--accent);
    font-style: italic;
    margin: 4px 0 8px 0;
  }

  .btn-add,
  .btn-ignore,
  .btn-confirm,
  .btn-cancel {
    padding: 0.5rem 1rem;
    border: none;
    border-radius: 0;
    cursor: pointer;
    font-size: 0.85rem;
    font-weight: 600;
  }

  .btn-add {
    background: var(--accent);
    color: var(--bg);
    border: 1px solid var(--accent);
  }

  .btn-add:hover {
    background: var(--accent-hover);
    border-color: var(--accent-hover);
  }

  .btn-ignore {
    background: var(--muted-green);
    color: var(--bg);
    border: 1px solid var(--muted-green);
  }

  .btn-ignore:hover {
    background: var(--muted-green-hover);
    border-color: var(--muted-green-hover);
  }

  .btn-confirm {
    background: var(--accent);
    color: var(--bg);
    border: 1px solid var(--accent);
  }

  .btn-confirm:hover {
    background: var(--accent-hover);
    border-color: var(--accent-hover);
  }

  .btn-cancel {
    background: var(--bg-sunken);
    color: var(--text);
    border: 1px solid var(--border);
  }

  .btn-cancel:hover {
    background: var(--border-subtle);
    border-color: var(--text-muted);
  }

  .add-form {
    margin-top: 0.75rem;
    padding-top: 0.75rem;
    border-top: 1px solid var(--border);
  }

  .form-row {
    display: flex;
    gap: 1rem;
    margin-bottom: 0.75rem;
  }

  .form-row label {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    font-size: 0.85rem;
    font-weight: 600;
    color: var(--text-muted);
  }

  .weight-input,
  .group-select {
    padding: 0.5rem;
    border: 1px solid var(--border);
    border-radius: 0;
    background: var(--bg-raised);
    color: var(--text);
    font-size: 0.9rem;
    font-family: var(--font-family);
  }

  .form-actions {
    display: flex;
    gap: 0.5rem;
  }

  .new-group-form {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 0;
    padding: 0.75rem;
    margin-bottom: 0.75rem;
  }

  .new-group-form h5 {
    margin: 0 0 0.75rem 0;
    font-size: 0.9rem;
    color: var(--text);
    font-weight: 600;
  }

  .text-input,
  .select-input,
  .number-input {
    padding: 0.5rem;
    border: 1px solid var(--border);
    border-radius: 0;
    background: var(--bg-raised);
    color: var(--text);
    font-size: 0.9rem;
    width: 100%;
    font-family: var(--font-family);
  }

  .text-input::placeholder {
    color: var(--text-muted);
  }
</style>
