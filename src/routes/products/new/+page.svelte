<script lang="ts">
  import PackagingChoice from '$lib/components/PackagingChoice.svelte';
  import { packagingFields } from '$lib/packaging-choice';
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import type { RoastGroup } from '$lib/types';
  import { units } from '$lib/stores/units';
  import { parseWeight, unitLabel } from '$lib/calc';

  let packaging = $state('');
  let groups = $state<RoastGroup[]>([]);
  let loading = $state(false);
  let error = $state('');
  let success = $state(false);

  let form = $state({
    name: '',
    lbs: '',
    group_id: ''
  });

  onMount(async () => {
    const res = await fetch('/api/groups');
    groups = await res.json();
  });

  async function handleSubmit(e: Event) {
    e.preventDefault();
    if (!packaging) { error = 'Choose packaging or Untracked / bulk'; return; }
    loading = true;
    error = '';
    success = false;

    try {
      const res = await fetch('/api/products', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: form.name,
          ...packagingFields(packaging),
          lbs: parseWeight(form.lbs, $units),
          group_id: form.group_id,
          active: true,
          created_at: new Date().toISOString().slice(0, 10)
        })
      });

      if (!res.ok) {
        const data = await res.json();
        error = data.error || 'Failed to create product';
        return;
      }

      success = true;

      // Reset form
      form = { name: '', lbs: '', group_id: '' };
      packaging = '';

      // Redirect after short delay
      setTimeout(() => goto('/'), 1500);
    } catch (err) {
      error = 'Network error';
    } finally {
      loading = false;
    }
  }
</script>

<svelte:head><title>Add product · Bean Ledger</title></svelte:head>

<div class="page">
  <div class="header">
    <h1>Add New Product</h1>
    <a href="/" class="back-link">← Back to Planner</a>
  </div>

  {#if success}
    <div class="success-message">
      Product created successfully! Redirecting...
    </div>
  {/if}

  {#if error}
    <div class="error-message">
      {error}
    </div>
  {/if}

  <form onsubmit={handleSubmit}>
    <div class="form-group">
      <label for="name">Product Name</label>
      <input
        type="text"
        id="name"
        bind:value={form.name}
        required
        placeholder="e.g., Decaf Huila - 5lb"
        disabled={loading}
      />
    </div>

    <div class="form-group">
      <label for="lbs">Weight ({unitLabel($units)})</label>
      <input
        type="number"
        id="lbs"
        bind:value={form.lbs}
        step="0.01"
        min="0.01"
        required
        placeholder={$units === 'kg' ? 'e.g., 2.27' : 'e.g., 5.0'}
        disabled={loading}
      />
    </div>

    <div class="form-group">
      <label for="group">Roast Group</label>
      <select
        id="group"
        bind:value={form.group_id}
        required
        disabled={loading}
      >
        <option value="">Select a roast group...</option>
        {#each groups as group}
          <option value={group.id}>
            {group.label}
          </option>
        {/each}
      </select>
    </div>

    <div class="form-group"><PackagingChoice bind:value={packaging}/></div>
    <div class="form-actions">
      <button type="submit" disabled={loading || !packaging}>
        {loading ? 'Creating...' : 'Create Product'}
      </button>
      <a href="/" class="cancel-button">Cancel</a>
    </div>
  </form>
</div>

<style>
  .page {
    max-width: 600px;
    margin: 0 auto;
    padding: 20px;
  }

  .header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 30px;
  }

  h1 {
    font-size: 28px;
    font-weight: 700;
    color: var(--accent);
    margin: 0;
  }

  .back-link {
    color: var(--text-muted);
    text-decoration: none;
    font-size: 14px;
  }

  .back-link:hover {
    color: var(--accent);
  }

  .success-message {
    background: var(--ok-bg);
    color: var(--ok-text);
    padding: 12px 16px;
    border-radius: 0;
    margin-bottom: 20px;
    border: 1px solid var(--ok-border);
  }

  .error-message {
    background: var(--danger-bg);
    color: var(--danger);
    padding: 12px 16px;
    border-radius: 0;
    margin-bottom: 20px;
    border: 1px solid var(--danger-border);
  }

  form {
    background: var(--bg-raised);
    border: 1px solid var(--border);
    border-radius: 0;
    padding: 24px;
  }

  .form-group {
    margin-bottom: 20px;
  }

  label {
    display: block;
    font-size: 12px;
    font-weight: 600;
    color: var(--text);
    text-transform: uppercase;
    letter-spacing: 0.05em;
    margin-bottom: 6px;
  }

  input,
  select {
    width: 100%;
    padding: 10px 12px;
    border: 1px solid var(--border);
    border-radius: 0;
    background: var(--bg);
    color: var(--text);
    font-family: var(--font-family);
    font-size: 14px;
    box-sizing: border-box;
  }

  input:focus,
  select:focus {
    outline: none;
    border-color: var(--accent);
  }

  input:disabled,
  select:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }

  .form-actions {
    display: flex;
    gap: 12px;
    margin-top: 24px;
  }

  button {
    flex: 1;
    padding: 12px 20px;
    background: var(--accent);
    color: var(--bg);
    border: none;
    border-radius: 0;
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
    font-family: var(--font-family);
  }

  button:hover:not(:disabled) {
    background: var(--accent-hover);
  }

  button:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }

  .cancel-button {
    flex: 1;
    padding: 12px 20px;
    background: var(--bg-sunken);
    color: var(--text);
    border: none;
    border-radius: 0;
    font-size: 14px;
    font-weight: 600;
    text-align: center;
    text-decoration: none;
    display: block;
    box-sizing: border-box;
  }

  .cancel-button:hover {
    background: var(--border);
  }
</style>
