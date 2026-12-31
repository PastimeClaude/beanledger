<script lang="ts">
  import { dialogFocus } from '$lib/dialog-focus';
  import type { CsvFormat } from '$lib/types';
  import { combinedQuantity } from '$lib/csv/quantity';
  import { parseWithConfigDetails } from '$lib/csv/formats/generic';
  import { parseNameRulesText } from '$lib/csv/formats/name-rules';
  import { parseCsv } from '$lib/csv/formats/types';
  import { STARTER_GRINDS, WHOLE_BEAN, detectGrind, normalizeGrind, validateGrindConfig, type GrindConfig } from '$lib/csv/grind';

  let {
    editing,
    onClose,
    onSave
  }: {
    editing: CsvFormat | null;
    onClose: () => void;
    onSave: () => void;
  } = $props();

  // Initialize from editing config
  const editingNameSpec = editing?.config.productNameColumn;
  const isEditingTemplate = editingNameSpec && typeof editingNameSpec === 'object';

  let name = $state(editing?.name ?? '');
  let description = $state(editing?.description ?? '');
  let simpleNameColumn = $state(
    typeof editingNameSpec === 'string' ? editingNameSpec : ''
  );
  let useTemplate = $state(!!isEditingTemplate);
  let nameTemplate = $state(
    isEditingTemplate ? editingNameSpec.template : ''
  );
  let quantityColumn = $state(editing?.config.quantityColumn ?? '');
  let aggregate = $state(editing?.config.aggregate ?? false);

  let rulesText = $state((editing?.config.nameCleanupRules ?? []).map(rule => JSON.stringify(rule)).join('\n'));
  const rules = $derived.by(() => {
    try { return { values: parseNameRulesText(rulesText), error: '' }; }
    catch (err) { return { values: [], error: err instanceof Error ? err.message : 'Invalid rule' }; }
  });

  // Grind detection. Off until switched on; switching on starts from common grind words.
  const editingGrind = editing?.config.grind;
  let grindOn = $state(!!editingGrind);
  let grindFromName = $state(editingGrind?.fromName ?? true);
  let grindColumn = $state(editingGrind?.column ?? '');
  let grindWords = $state<Record<string,string[]>>(JSON.parse(JSON.stringify(editingGrind?.words ?? STARTER_GRINDS)));
  let notGrinds = $state<string[]>([...(editingGrind?.notGrinds ?? [])]);
  let newGrindName = $state('');
  let newSpelling = $state<Record<string,string>>({});
  const grindConfig = $derived<GrindConfig | undefined>(grindOn
    ? validateGrindConfig({ fromName: grindFromName, column: grindColumn || null, words: grindWords, notGrinds })
    : undefined);
  function addGrind() {
    const name = newGrindName.trim();
    if (!name || Object.keys(grindWords).some(k=>normalizeGrind(k)===normalizeGrind(name))) { newGrindName=''; return; }
    grindWords = { ...grindWords, [name]: [normalizeGrind(name)] }; newGrindName = '';
  }
  function addSpelling(grind:string) {
    const n = normalizeGrind(newSpelling[grind] ?? '');
    if (n) grindWords = Object.fromEntries(Object.entries(grindWords).map(([g,sp])=>[g, g===grind ? [...sp.filter(x=>x!==n), n] : sp.filter(x=>x!==n)]));
    newSpelling = { ...newSpelling, [grind]: '' };
  }
  const removeSpelling = (grind:string, sp:string) => grindWords = { ...grindWords, [grind]: grindWords[grind].filter(x=>x!==sp) };
  function removeGrind(grind:string) { const { [grind]: _gone, ...rest } = grindWords; grindWords = rest; }

  let sampleCsv = $state('');
  let sampleFilename = $state('');
  let isDragging = $state(false);
  let fileInput = $state<HTMLInputElement>();
  let error = $state('');
  let saving = $state(false);

  // Resolved product name spec based on mode
  const productNameSpec = $derived(
    useTemplate
      ? (nameTemplate ? { template: nameTemplate } : null)
      : (simpleNameColumn || null)
  );

  // Parse the sample CSV to get headers and data rows
  const parsed = $derived.by(() => {
    if (!sampleCsv.trim()) return null;
    try {
      const records = parseCsv(sampleCsv);
      if (records.length < 2) return { headers: [], rows: [] };
      const headers = records[0].map((h) => h.toLowerCase());
      const rows = records.slice(1, 6);
      return { headers, rows };
    } catch {
      return null;
    }
  });

  // Live preview of the canonical output
  const preview = $derived.by(() => {
    if (!sampleCsv.trim() || !productNameSpec || !quantityColumn) return null;
    if (rules.error) return { error: rules.error };
    try {
      // With grinds on, rows are read one by one so each keeps its grind,
      // then combined by product and grind, the way the importer does it.
      const parsed = parseWithConfigDetails(sampleCsv, {
        productNameColumn: productNameSpec,
        quantityColumn,
        aggregate: grindConfig ? false : aggregate,
        nameCleanupRules: rules.values,
        grind: grindConfig
      });
      if (!grindConfig) return { ...parsed, rows: parsed.rows.map(r => ({ ...r, grindLabel: null as string | null })) };
      const tally = new Map<string, { productName: string; quantity: number; grindLabel: string | null }>();
      parsed.rows.forEach((row, i) => {
        const found = detectGrind(grindConfig, row.productName, row.grindText ?? '', () => false);
        const grindLabel = found.questions.length ? `${found.questions.map(q => q.raw).join(', ')}? (asked on import)` : found.grind ?? WHOLE_BEAN;
        const key = aggregate ? `${found.productName}\u0000${grindLabel}` : String(i);
        const seen = tally.get(key);
        if (seen) seen.quantity = combinedQuantity(seen.quantity, row.quantity, parsed.names[i].record);
        else tally.set(key, { productName: found.productName, quantity: row.quantity, grindLabel });
      });
      return { ...parsed, rows: [...tally.values()] };
    } catch (err) {
      return { error: err instanceof Error ? err.message : 'Parse error' };
    }
  });

  function loadFile(file: File) {
    if (!file.name.toLowerCase().endsWith('.csv') && file.type !== 'text/csv') {
      error = 'Please drop a CSV file';
      return;
    }
    error = '';
    sampleFilename = file.name;
    const reader = new FileReader();
    reader.onload = (e) => {
      sampleCsv = e.target?.result as string;
    };
    reader.readAsText(file);
  }

  function handleFileSelect(e: Event) {
    const target = e.target as HTMLInputElement;
    const file = target.files?.[0];
    if (file) loadFile(file);
  }

  function handleDragEnter(e: DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    isDragging = true;
  }

  function handleDragLeave(e: DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (e.currentTarget === e.target) isDragging = false;
  }

  function handleDragOver(e: DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  }

  function handleDrop(e: DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    isDragging = false;
    const file = e.dataTransfer?.files?.[0];
    if (file) loadFile(file);
  }

  async function save() {
    if (!name.trim()) {
      error = 'Format name is required';
      return;
    }
    if (!productNameSpec || !quantityColumn) {
      error = useTemplate
        ? 'Enter a template and select a quantity column'
        : 'Select both product name and quantity columns';
      return;
    }

    if (rules.error || (preview && 'error' in preview)) {
      error = rules.error || (preview && 'error' in preview ? (preview.error ?? '') : '');
      return;
    }
    saving = true;
    error = '';

    const data = {
      id: editing?.id,
      name: name.trim(),
      description: description.trim() || null,
      config: {
        productNameColumn: productNameSpec,
        quantityColumn,
        aggregate,
        nameCleanupRules: rules.values,
        ...(grindConfig ? { grind: grindConfig } : {})
      },
      active: editing?.active ?? true
    };

    try {
      const res = await fetch('/api/csv-formats', {
        method: editing ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
      });
      if (!res.ok) {
        const body = await res.json();
        error = body.error || 'Failed to save format';
        return;
      }
      onSave();
    } catch (err) {
      error = 'Network error';
    } finally {
      saving = false;
    }
  }

  function handleBackdropClick(e: MouseEvent) {
    if (e.target === e.currentTarget) onClose();
  }
</script>

<div class="modal-backdrop" role="presentation" onclick={handleBackdropClick}>
  <div class="modal" role="dialog" aria-modal="true" aria-labelledby="CsvFormatBuilder-title" use:dialogFocus={onClose}>
    <div class="modal-header">
      <div class="modal-title" id="CsvFormatBuilder-title">{editing ? 'Edit' : 'Add'} CSV Format</div>
      <button class="close-button" aria-label="Close" onclick={onClose}>×</button>
    </div>

    <div class="modal-body">
      <div class="form-group">
        <label for="fmt-name">Format Name</label>
        <input
          id="fmt-name"
          type="text"
          bind:value={name}
          placeholder="e.g., Square POS Export"
        />
      </div>

      <div class="form-group">
        <label for="fmt-desc">Description (optional)</label>
        <input
          id="fmt-desc"
          type="text"
          bind:value={description}
          placeholder="What is this format used for?"
        />
      </div>

      <div class="form-group">
        <label for="fmt-upload">Sample CSV</label>
        <button type="button" id="fmt-upload"
          class="drop-zone"
          class:dragging={isDragging}
          ondragenter={handleDragEnter}
          ondragleave={handleDragLeave}
          ondragover={handleDragOver}
          ondrop={handleDrop}
          onclick={() => fileInput?.click()}
        >
          {#if sampleFilename}
            <strong>{sampleFilename}</strong> loaded — drop or click to replace
          {:else}
            Drop a sample CSV here, or <span class="link">click to browse</span>
          {/if}
        </button>
        <input
          type="file"
          accept=".csv,text/csv"
          bind:this={fileInput}
          onchange={handleFileSelect}
          style="display: none;"
        />
      </div>

      {#if parsed && parsed.headers.length > 0}
        <div class="form-group">
          <span id="fmt-product-mode">Product Name</span>
          <div class="mode-toggle" role="group" aria-labelledby="fmt-product-mode">
            <button
              class="mode-button"
              class:active={!useTemplate}
              onclick={() => useTemplate = false}
            >Single Column</button>
            <button
              class="mode-button"
              class:active={useTemplate}
              onclick={() => useTemplate = true}
            >Combine Columns</button>
          </div>
        </div>

        {#if useTemplate}
          <div class="form-group">
            <label for="fmt-template">Template</label>
            <input
              id="fmt-template"
              type="text"
              bind:value={nameTemplate}
              placeholder="e.g., {'{'}internal_id{'}'} - {'{'}size{'}'}"
            />
            <div class="template-hint">
              Available columns:
              {#each parsed.headers as h, i}
                <button
                  class="column-tag"
                  onclick={() => nameTemplate += `{${h}}`}
                >{h}</button>
              {/each}
            </div>
          </div>
        {:else}
          <div class="form-group">
            <label for="fmt-name-col">Column</label>
            <select id="fmt-name-col" bind:value={simpleNameColumn}>
              <option value="">Select a column</option>
              {#each parsed.headers as h}
                <option value={h}>{h}</option>
              {/each}
            </select>
          </div>
        {/if}

        <div class="form-group">
          <label for="fmt-qty-col">Quantity Column</label>
          <select id="fmt-qty-col" bind:value={quantityColumn}>
            <option value="">Select a column</option>
            {#each parsed.headers as h}
              <option value={h}>{h}</option>
            {/each}
          </select>
        </div>

        <div class="form-group checkbox-group">
          <label>
            <input type="checkbox" bind:checked={aggregate} />
            Aggregate duplicate rows (sum quantities for matching product names)
          </label>
        </div>
      {:else if !parsed}
        <div class="form-group">
          <label for="fmt-paste">Or paste CSV text</label>
          <textarea
            id="fmt-paste"
            bind:value={sampleCsv}
            rows="4"
            placeholder="Header1,Header2&#10;value1,value2"
          ></textarea>
        </div>
      {/if}

      <div class="form-group">
        <label for="fmt-name-rules">Name cleanup rules (optional)</label>
        <textarea id="fmt-name-rules" bind:value={rulesText} rows="4"
          aria-describedby="rules-help" aria-invalid={!!rules.error}
          placeholder={'"Grind: Whole Bean"\n"appstle-selected-selling-plan: {number}"'}></textarea>
        <p id="rules-help" class="rules-help">
          One double-quoted removal pattern per line. Text is case-sensitive and spaces match exactly.
          {'{number}'} matches a whole sequence of digits, not a decimal.
          Rules run in order, before grouping and product matching. Quantities stay unchanged.
          Remove a line to stop applying that rule on future imports.
        </p>
        {#if rules.error}<p class="preview-error" role="alert">{rules.error}</p>{/if}
      </div>

      <fieldset class="grind-settings">
        <legend>Grind</legend>
        <label class="grind-toggle"><input type="checkbox" bind:checked={grindOn} /> Detect ground bags</label>
        <p class="rules-help">A ground bag counts toward the same product as its whole bean bag. The pick list gives each grind its own line. A line with no grind word counts as Whole Bean.</p>
        {#if grindOn}
          <label class="grind-toggle"><input type="checkbox" bind:checked={grindFromName} /> Look in the product name</label>
          <label for="fmt-grind-col">Grind or variant column (optional)</label>
          {#if parsed && parsed.headers.length}
            <select id="fmt-grind-col" bind:value={grindColumn}>
              <option value="">None</option>
              {#each parsed.headers as h}<option value={h}>{h}</option>{/each}
            </select>
          {:else}
            <input id="fmt-grind-col" type="text" bind:value={grindColumn} placeholder="e.g. lineitem variant" />
          {/if}
          <p class="rules-help">If the name and the column disagree, the column wins and the import preview flags the line.</p>

          <div class="grind-words" role="table" aria-label="Grind words">
            {#each Object.entries(grindWords) as [grind, spellings] (grind)}
              <div class="grind-word-row" role="row">
                <div role="rowheader"><strong>{grind}</strong></div>
                <div role="cell">
                  {#each spellings as sp}<span class="spelling">{sp}<button type="button" aria-label={`Remove ${sp} from ${grind}`} onclick={()=>removeSpelling(grind,sp)}>×</button></span>{/each}
                  <input type="text" class="spelling-input" aria-label={`Add a spelling for ${grind}`} placeholder="add spelling"
                    bind:value={newSpelling[grind]} onkeydown={(e)=>{ if (e.key==='Enter') { e.preventDefault(); addSpelling(grind); } }} onblur={()=>addSpelling(grind)} />
                  {#if grind !== WHOLE_BEAN}<button type="button" class="link-button" onclick={()=>removeGrind(grind)}>Remove grind</button>{/if}
                </div>
              </div>
            {/each}
          </div>
          <div class="grind-add">
            <input type="text" aria-label="New grind name" placeholder="New grind, e.g. Turkish" bind:value={newGrindName}
              onkeydown={(e)=>{ if (e.key==='Enter') { e.preventDefault(); addGrind(); } }} />
            <button type="button" onclick={addGrind}>Add grind</button>
          </div>
          {#if notGrinds.length}
            <p class="rules-help">Not grinds:
              {#each notGrinds as w}<span class="spelling">{w}<button type="button" aria-label={`Ask about ${w} again`} onclick={()=>notGrinds=notGrinds.filter(x=>x!==w)}>×</button></span>{/each}
            </p>
          {/if}
          <p class="rules-help">The import preview adds spellings here when you answer a grind question.</p>
        {/if}
      </fieldset>

      {#if preview}
        <div class="preview-section">
          <div class="preview-label">Preview</div>
          {#if 'error' in preview}
            <div class="preview-error">{preview.error}</div>
          {:else if preview.rows.length === 0}
            <div class="preview-empty">No rows parsed. Check your column selection.</div>
          {:else}
            {#if rules.values.length > 0}
              <div class="cleanup-preview">
                <table>
                  <caption>Before and after cleanup (first 10 valid records, before grouping)</caption>
                  <thead><tr><th scope="col">Original name</th><th scope="col">Cleaned name</th><th scope="col">Qty</th></tr></thead>
                  <tbody>{#each preview.names.slice(0, 10) as row}
                    <tr><td>{row.original}</td><td>{row.cleaned}</td><td>{row.quantity}</td></tr>
                  {/each}</tbody>
                </table>
              </div>
            {/if}
            <p class="rules-help">Import output (first 10). Identical cleaned names combine only when aggregation is enabled.</p>
            <div class="preview-list">
              {#each preview.rows.slice(0, 10) as row}
                <div class="preview-row">
                  <span class="preview-name">{row.productName}{#if row.grindLabel}<span class="preview-grind">{row.grindLabel}</span>{/if}</span>
                  <span class="preview-qty">× {row.quantity}</span>
                </div>
              {/each}
            </div>
          {/if}
        </div>
      {/if}

      {#if error}
        <div class="form-error">{error}</div>
      {/if}
    </div>

    <div class="modal-footer">
      <button class="cancel-button" onclick={onClose} disabled={saving}>Cancel</button>
      <button
        class="save-button"
        onclick={save}
        disabled={saving || !name || !productNameSpec || !quantityColumn || !!rules.error || !!(preview && 'error' in preview)}
      >
        {saving ? 'Saving...' : editing ? 'Update' : 'Create'}
      </button>
    </div>
  </div>
</div>

<style>
  .grind-settings { border:1px solid var(--border); padding:10px 12px; margin:0 0 16px; }
  .grind-settings legend { font-weight:600; padding:0 4px; }
  .grind-toggle { display:flex; gap:8px; align-items:center; margin:4px 0; }
  .grind-words { margin-top:10px; border-top:1px solid var(--border); }
  .grind-word-row { display:grid; grid-template-columns:minmax(90px,140px) 1fr; gap:8px; padding:6px 0; border-bottom:1px solid var(--border); font-size:12px; }
  .spelling { display:inline-flex; align-items:center; gap:4px; border:1px solid var(--border); padding:0 6px; margin:2px 4px 2px 0; }
  .spelling button { background:none; border:0; color:var(--text-muted); cursor:pointer; padding:0; font:inherit; }
  .spelling-input { width:110px; padding:2px 6px; font:inherit; font-size:12px; }
  .link-button { background:none; border:0; color:var(--text-muted); text-decoration:underline; cursor:pointer; font:inherit; font-size:12px; }
  .grind-add { display:flex; gap:8px; margin-top:8px; } .grind-add input { flex:1; }
  .preview-grind { display:block; font-size:11px; color:var(--text-muted); }
  .rules-help { font-size: 12px; line-height: 1.6; color: var(--text-muted); }
  .cleanup-preview { overflow-x: auto; }
  .cleanup-preview table { width: 100%; border-collapse: collapse; font-size: 12px; }
  .cleanup-preview caption { text-align: left; margin-block: 8px; }
  .cleanup-preview th, .cleanup-preview td { text-align: left; padding: 8px; border-bottom: 1px solid var(--border); overflow-wrap: anywhere; }

  .modal-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.85);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 1100;
  }

  .modal {
    background: var(--bg-raised);
    border: 1px solid var(--border);
    border-radius: 0;
    width: 640px;
    max-height: 90vh;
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

  .modal-body {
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

  .form-group input[type="text"],
  .form-group select,
  .form-group textarea {
    width: 100%;
    padding: 8px 12px;
    border: 1px solid var(--border);
    border-radius: 0;
    background: var(--bg);
    color: var(--text);
    font-family: var(--font-family);
    font-size: 13px;
  }

  .form-group textarea {
    font-family: monospace;
    resize: vertical;
  }

  .form-row {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
  }

  .mode-toggle {
    display: flex;
    border: 1px solid var(--border);
    border-radius: 0;
    overflow: hidden;
  }

  .mode-button {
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

  .mode-button:last-child {
    border-right: none;
  }

  .mode-button.active {
    background: var(--accent);
    color: var(--bg);
  }

  .template-hint {
    margin-top: 8px;
    font-size: 11px;
    color: var(--text-muted);
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
  }

  .column-tag {
    display: inline-block;
    padding: 2px 8px;
    background: var(--bg-sunken);
    border: 1px solid var(--border);
    border-radius: 0;
    font-size: 11px;
    color: var(--accent);
    cursor: pointer;
    font-family: var(--font-family);
  }

  .column-tag:hover {
    background: var(--accent);
    color: var(--bg);
    border-color: var(--accent);
  }

  .checkbox-group label {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 12px;
    text-transform: none;
    letter-spacing: 0;
    color: var(--text);
    cursor: pointer;
  }

  .checkbox-group input {
    width: auto;
  }

  .drop-zone {
    width: 100%; font: inherit; color: inherit;
    border: 2px dashed var(--border);
    border-radius: 0;
    padding: 1.5rem 1rem;
    background: var(--bg);
    cursor: pointer;
    text-align: center;
    color: var(--text-muted);
    font-size: 13px;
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

  .drop-zone strong {
    color: var(--text);
  }

  .drop-zone .link {
    color: var(--accent);
    text-decoration: underline;
  }

  .preview-section {
    margin-top: 16px;
    padding: 12px;
    background: var(--bg);
    border: 1px solid var(--border-subtle);
    border-radius: 0;
  }

  .preview-label {
    font-size: 10px;
    color: var(--accent);
    text-transform: uppercase;
    letter-spacing: 0.08em;
    font-weight: 700;
    margin-bottom: 8px;
  }

  .preview-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .preview-row {
    display: flex;
    justify-content: space-between;
    padding: 4px 8px;
    background: var(--bg-raised);
    border-radius: 0;
    font-size: 12px;
  }

  .preview-name {
    color: var(--text);
  }

  .preview-qty {
    color: var(--accent);
    font-weight: 700;
  }

  .preview-error {
    color: var(--danger);
    font-size: 12px;
  }

  .preview-empty {
    color: var(--text-muted);
    font-size: 12px;
    font-style: italic;
  }

  .form-error {
    margin-top: 12px;
    padding: 8px 12px;
    background: var(--danger-bg);
    color: var(--danger);
    border: 1px solid var(--danger-border);
    border-radius: 0;
    font-size: 12px;
  }

  .modal-footer {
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

  .save-button:hover:not(:disabled) {
    background: var(--accent-hover);
  }

  .save-button:disabled {
    opacity: 0.6;
    cursor: not-allowed;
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

  .cancel-button:hover:not(:disabled) {
    background: var(--bg-sunken);
  }
</style>
