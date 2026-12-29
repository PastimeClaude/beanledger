<script lang="ts">
  /**
   * Permanently delete a product or roast group made by accident. Shows what
   * goes with it, refuses while a bundle lineup uses it, and only deletes once
   * the roaster ticks that it was created by accident.
   */
  let {
    kind,
    id,
    name,
    active,
    onDeleted,
    onArchive,
    onCancel
  }: {
    kind: 'product' | 'group';
    id: string;
    name: string;
    active: boolean;
    onDeleted: () => void;
    onArchive: () => void;
    onCancel: () => void;
  } = $props();

  type Impact = { orders: number; roast_days: number; products: number; bundles: string[]; blocked: string | null; fingerprint: string };
  let impact = $state<Impact | null>(null);
  let loadError = $state('');
  let accident = $state(false);
  let busy = $state(false);
  let error = $state('');
  /** Shown when the numbers changed after the dialog opened. */
  let changed = $state('');
  const noun = $derived(kind === 'product' ? 'product' : 'roast group');
  let cancelButton = $state<HTMLButtonElement>();
  $effect(() => { cancelButton?.focus(); });

  const impactUrl = () => `/api/catalog/delete-impact?${kind === 'product' ? 'product' : 'group'}=${encodeURIComponent(id)}`;

  /** Reads what a delete would remove. Answers 'gone' when it no longer exists. */
  async function readImpact(): Promise<Impact | 'gone'> {
    const res = await fetch(impactUrl());
    if (res.status === 404) return 'gone';
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Could not check what this affects.');
    return res.json();
  }

  $effect(() => {
    readImpact()
      .then((found) => {
        if (found === 'gone') loadError = `This ${noun} is already gone.`;
        else impact = found;
      })
      .catch((err) => (loadError = err instanceof Error ? err.message : String(err)));
  });

  const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

  async function remove() {
    if (!accident || busy || !impact) return;
    busy = true;
    error = '';
    changed = '';
    const path = kind === 'product' ? 'products' : 'groups';
    try {
      const res = await fetch(`/api/${path}?id=${encodeURIComponent(id)}&permanent=true&expect=${encodeURIComponent(impact.fingerprint)}`, { method: 'DELETE' });
      const body = await res.json().catch(() => ({}));
      if (res.ok) { onDeleted(); return; }
      if (res.status === 409 && body.impact) {
        // Something changed or now blocks it: show the new numbers and ask
        // for a fresh confirmation.
        impact = body.impact;
        accident = false;
        if (body.code === 'stale') changed = body.error;
        else error = body.error;
        return;
      }
      if (res.status === 404) { onDeleted(); return; }
      error = body.error || `Could not delete this ${noun}.`;
    } catch {
      // No answer came back, but the delete may still have gone through.
      // Check before offering to try again.
      try {
        const found = await readImpact();
        if (found === 'gone') { onDeleted(); return; }
        impact = found;
        accident = false;
        error = `The connection dropped. The ${noun} is still here, so nothing was deleted. Check the box again to retry.`;
      } catch {
        error = `The connection dropped and Bean Ledger couldn't check whether the ${noun} was deleted. Close this and look at the catalog before trying again.`;
      }
    } finally {
      busy = false;
    }
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') { e.stopPropagation(); onCancel(); }
  }
</script>

<div class="scrim" role="presentation" onclick={(e) => { if (e.target === e.currentTarget) onCancel(); }} onkeydown={onKeydown}>
  <div class="dialog" role="alertdialog" aria-modal="true" aria-labelledby="delete-item-title" aria-describedby="delete-item-body">
    <div class="dialog-head">
      <h3 id="delete-item-title">{impact?.blocked ? `Can't delete this ${noun}` : `Delete ${noun}?`}</h3>
      <button class="icon" aria-label="Close" onclick={onCancel}>×</button>
    </div>
    <div class="dialog-body">
      {#if loadError}
        <p role="alert" class="error">{loadError}</p>
      {:else if !impact}
        <p aria-live="polite">Checking what this affects…</p>
      {:else if impact.blocked}
        <p id="delete-item-body">{impact.blocked}</p>
      {:else}
        <p id="delete-item-body" class="warning">Deleting will impact reporting. It permanently removes this {noun}{kind === 'group' ? ', its products' : ''} and {impact.orders ? 'every order for it' : 'anything tied to it'} from Bean Ledger, past roast days included. To keep it in reports, archive it instead.</p>
      {/if}

      <div class="impact">
        <b>{name}</b>
        {#if impact}
          {#if kind === 'group'}<span>{plural(impact.products, 'product')}</span>{/if}
          <span>{impact.orders ? `${plural(impact.orders, 'order')} on ${plural(impact.roast_days, 'roast day')}` : 'No orders'}</span>
        {/if}
      </div>

      {#if impact && !impact.blocked}
        <label class="accident"><input type="checkbox" bind:checked={accident} disabled={busy} /> Delete, this was created by accident</label>
      {/if}
      {#if changed}<p role="alert" class="changed">{changed}</p>{/if}
      {#if error}<p role="alert" class="error">{error}</p>{/if}

      <div class="dialog-foot">
        <button type="button" bind:this={cancelButton} onclick={onCancel}>Cancel</button>
        {#if active}<button type="button" onclick={onArchive} disabled={busy}>Archive instead</button>{/if}
        {#if impact && !impact.blocked}<button type="button" class="danger-fill" onclick={remove} disabled={!accident || busy}>{busy ? 'Deleting…' : `Delete ${noun}`}</button>{/if}
      </div>
    </div>
  </div>
</div>

<style>
  .scrim { position: fixed; inset: 0; z-index: 1100; background: rgba(0,0,0,.5); display: grid; place-items: center; padding: 16px; }
  .dialog { width: min(520px, 100%); max-height: calc(100vh - 32px); overflow-y: auto; background: var(--bg-raised); border: 1px solid var(--text); text-align: left; }
  .dialog-head { display: flex; justify-content: space-between; align-items: center; padding: 12px 16px; border-bottom: 1px solid var(--border); }
  .dialog-head h3 { margin: 0; font-size: 15px; }
  .icon { border: 0; background: none; font-size: 18px; padding: 4px 8px; }
  .dialog-body { display: flex; flex-direction: column; gap: 16px; padding: 16px; }
  .dialog-body p { margin: 0; line-height: 1.6; }
  .warning { color: var(--text); }
  .impact { display: flex; flex-direction: column; gap: 4px; padding: 12px; border: 1px solid var(--border); background: var(--bg); font-size: 12px; }
  .impact span { color: var(--text-muted); }
  .accident { display: flex; gap: 10px; align-items: center; font-weight: 700; min-height: 44px; cursor: pointer; }
  .accident input { width: 18px; height: 18px; }
  .error { color: var(--danger); }
  .changed { color: var(--flag); font-weight: 700; }
  .dialog-foot { display: flex; justify-content: flex-end; gap: 8px; flex-wrap: wrap; padding-top: 12px; border-top: 1px solid var(--border); }
  button.danger-fill { border-color: var(--danger); background: var(--danger); color: var(--text-inverse); font-weight: 700; }
  button.danger-fill:disabled { opacity: .45; }
</style>
