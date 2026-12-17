<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/stores';
  import type { BatchOverride, Role, Units } from '$lib/types';
  import { units, setUnits } from '$lib/stores/units';
  import { toUnits, parseWeight, unitLabel } from '$lib/calc';

  let {
    onClose,
    onBatchOverridesChange
  }: {
    onClose: () => void;
    onBatchOverridesChange?: () => void;
  } = $props();

  // Local pending value so the radio doesn't fire a save on every click;
  // user must click Save. Initialized from the store on mount.
  let localUnits = $state<Units>($units);
  let saveError = $state('');

  // Batch type weights are stored canonically in lbs but displayed and
  // entered in the user's preferred units. We keep the entry value as a
  // string so partial typing ("2.") doesn't get clobbered by parseFloat.
  let batchTypes = $state<BatchOverride[]>([]);
  let newBatchTypeName = $state('');
  let newBatchTypeWeightInput = $state('20');
  // Dynamic sizes are sized to what each coffee needs, between a min and max.
  let newSizing = $state<'fixed' | 'dynamic'>('fixed');
  let newMinInput = $state('');
  let newMaxInput = $state('');
  let batchError = $state('');
  const ROUND_STEPS = [0.1, 0.5, 1];
  const roundLbs = $derived(Math.round(Number(batchTypes[0]?.round_lbs ?? 0.1) * 1000) / 1000);
  let roundChoice = $state<number | null>(null);

  // Team management, owners only. Staff see the member list read-only.
  interface Member { id: string; username: string; email: string; role: Role; email_verified_at: string | null }
  interface Invite { id: string; email: string; role: Role; expires_at: string }
  const me = $derived($page.data.user as { id: string; role: Role } | null);
  const isOwner = $derived(me?.role === 'owner');
  let members = $state<Member[]>([]);
  let invites = $state<Invite[]>([]);
  let inviteEmail = $state('');
  let inviteRole = $state<Role>('staff');
  let teamError = $state('');
  let teamNotice = $state('');

  onMount(async () => {
    await loadBatchTypes();
    await loadTeam();
  });

  async function loadTeam() {
    const usersRes = await fetch('/api/tenant/users');
    if (usersRes.ok) members = (await usersRes.json()).users;
    if (isOwner) {
      const invitesRes = await fetch('/api/tenant/invites');
      if (invitesRes.ok) invites = (await invitesRes.json()).invites;
    }
  }

  async function sendInvite() {
    teamError = '';
    teamNotice = '';
    const res = await fetch('/api/tenant/invites', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: inviteEmail.trim(), role: inviteRole })
    });
    if (!res.ok) {
      teamError = (await res.json().catch(() => ({}))).error || 'Could not send invitation';
      return;
    }
    teamNotice = `Invitation sent to ${inviteEmail.trim()}`;
    inviteEmail = '';
    await loadTeam();
  }

  async function revokeInvite(id: string) {
    await fetch(`/api/tenant/invites?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    await loadTeam();
  }

  async function changeRole(member: Member, role: Role) {
    teamError = '';
    const res = await fetch('/api/tenant/users', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: member.id, role })
    });
    if (!res.ok) teamError = (await res.json().catch(() => ({}))).error || 'Could not change role';
    await loadTeam();
  }

  async function removeMember(member: Member) {
    if (!confirm(`Remove ${member.username} from this roastery?`)) return;
    teamError = '';
    const res = await fetch(`/api/tenant/users?id=${encodeURIComponent(member.id)}`, { method: 'DELETE' });
    if (!res.ok) teamError = (await res.json().catch(() => ({}))).error || 'Could not remove user';
    await loadTeam();
  }

  async function loadBatchTypes() {
    const res = await fetch('/api/batch-overrides');
    batchTypes = await res.json();
  }

  function handleBackdropClick(e: MouseEvent) {
    if (e.target === e.currentTarget) {
      onClose();
    }
  }

  async function postBatchSize(body: Record<string, unknown>) {
    batchError = '';
    const res = await fetch('/api/batch-overrides', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!res.ok) {
      batchError = (await res.json().catch(() => ({}))).error ?? 'Could not save batch size';
      return false;
    }
    return true;
  }

  async function addBatchType() {
    const name = newBatchTypeName.trim().toLowerCase();
    if (!name) return;
    let ok: boolean;
    if (newSizing === 'dynamic') {
      const min = parseWeight(newMinInput, $units);
      const max = parseWeight(newMaxInput, $units);
      if (!isFinite(min) || !isFinite(max) || min <= 0 || max < min) {
        batchError = 'Enter a smallest batch above 0 and a largest batch at least as big.';
        return;
      }
      ok = await postBatchSize({ batch_type: name, sizing: 'dynamic', min_lbs: min, max_lbs: max });
    } else {
      const lbs = parseWeight(newBatchTypeWeightInput, $units);
      if (!isFinite(lbs) || lbs <= 0) return;
      ok = await postBatchSize({ batch_type: name, weight_lbs: lbs });
    }
    if (!ok) return;
    newBatchTypeName = '';
    newBatchTypeWeightInput = '20';
    newMinInput = '';
    newMaxInput = '';
    await loadBatchTypes();
    onBatchOverridesChange?.();
  }

  async function updateDynamic(row: BatchOverride, key: 'min_lbs' | 'max_lbs', displayed: string) {
    const lbs = parseWeight(displayed, $units);
    if (!isFinite(lbs) || lbs <= 0) return;
    const next = { min_lbs: Number(row.min_lbs), max_lbs: Number(row.max_lbs), [key]: lbs };
    if (await postBatchSize({ batch_type: row.batch_type, sizing: 'dynamic', ...next })) {
      await loadBatchTypes();
      onBatchOverridesChange?.();
    }
  }

  async function setRounding(step: number) {
    roundChoice = step;
    batchError = '';
    const res = await fetch('/api/batch-overrides', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ round_lbs: step })
    });
    if (!res.ok) { batchError = 'Could not save rounding'; return; }
    await loadBatchTypes();
    onBatchOverridesChange?.();
  }

  const fmt = (lbs: number | null | undefined) => `${Number(toUnits(Number(lbs ?? 0), $units).toFixed(2))}${unitLabel($units)}`;

  async function deleteBatchType(batchType: string) {
    await fetch(`/api/batch-overrides?batch_type=${encodeURIComponent(batchType)}`, {
      method: 'DELETE'
    });
    await loadBatchTypes();
    onBatchOverridesChange?.();
  }

  async function updateBatchType(batchType: string, displayedWeight: string) {
    const lbs = parseWeight(displayedWeight, $units);
    if (!isFinite(lbs) || lbs <= 0) return;
    if (await postBatchSize({ batch_type: batchType, weight_lbs: lbs })) onBatchOverridesChange?.();
  }

  async function save() {
    saveError = '';
    if (localUnits !== $units) {
      try {
        await setUnits(localUnits);
      } catch (err) {
        saveError = err instanceof Error ? err.message : 'Failed to save';
        return;
      }
    }
    onClose();
  }
</script>

<div class="modal-backdrop" onclick={handleBackdropClick}>
  <div class="modal">
    <div class="modal-header">
      <div class="modal-title">Settings</div>
      <button class="close-button" onclick={onClose}>×</button>
    </div>

    <div class="modal-body">
      <div class="setting-section">
        <div class="setting-label">Weight Units</div>
        <div class="radio-group">
          <label class="radio-option">
            <input type="radio" name="units" value="lbs" bind:group={localUnits} />
            <span>Pounds (lbs)</span>
          </label>
          <label class="radio-option">
            <input type="radio" name="units" value="kg" bind:group={localUnits} />
            <span>Kilograms (kg)</span>
          </label>
        </div>
      </div>

      <div class="setting-section">
        <div class="setting-label">Batch sizes</div>
        <p class="batch-help">Each roast group picks one. Fixed sizes roast every batch at one weight. Dynamic sizes are sized to what each coffee needs, between the smallest and largest batch. Weights are green.</p>
        {#if batchError}<p class="batch-error" role="alert">{batchError}</p>{/if}

        <div class="batch-types-list" role="table" aria-label="Batch sizes">
          {#each batchTypes as batchType (batchType.batch_type)}
            <div class="batch-row" role="row">
              <span class="batch-name" role="cell">{batchType.batch_type}</span>
              <span class="batch-sizing" role="cell">{batchType.sizing === 'dynamic' ? 'dynamic' : 'fixed'}</span>
              <span class="batch-weights" role="cell">
                {#if batchType.sizing === 'dynamic'}
                  <input type="number" step="0.1" min="0" aria-label="{batchType.batch_type} smallest batch ({unitLabel($units)})"
                    value={toUnits(Number(batchType.min_lbs), $units).toFixed(2)}
                    onchange={(e) => updateDynamic(batchType, 'min_lbs', e.currentTarget.value)} class="batch-input" />
                  <span class="batch-unit" aria-hidden="true">–</span>
                  <input type="number" step="0.1" min="0" aria-label="{batchType.batch_type} largest batch ({unitLabel($units)})"
                    value={toUnits(Number(batchType.max_lbs), $units).toFixed(2)}
                    onchange={(e) => updateDynamic(batchType, 'max_lbs', e.currentTarget.value)} class="batch-input" />
                {:else}
                  <input type="number" step="0.01" min="0" aria-label="{batchType.batch_type} batch weight ({unitLabel($units)})"
                    value={toUnits(batchType.weight_lbs, $units).toFixed(2)}
                    onchange={(e) => updateBatchType(batchType.batch_type, e.currentTarget.value)} class="batch-input" />
                {/if}
                <span class="batch-unit">{unitLabel($units)}</span>
              </span>
              <button class="delete-button" role="cell" onclick={() => deleteBatchType(batchType.batch_type)}
                aria-label="Delete batch size {batchType.batch_type}" title="Delete batch size">×</button>
            </div>
          {/each}
        </div>

        <div class="add-batch-label">Add a batch size</div>
        <div class="sizing-toggle" role="group" aria-label="New batch size type">
          <button type="button" aria-pressed={newSizing === 'fixed'} onclick={() => (newSizing = 'fixed')}><b>Fixed</b><span>One weight every batch</span></button>
          <button type="button" aria-pressed={newSizing === 'dynamic'} onclick={() => (newSizing = 'dynamic')}><b>Dynamic</b><span>Sized to need between min and max</span></button>
        </div>
        <form class="add-batch-type" onsubmit={(e) => { e.preventDefault(); addBatchType(); }}>
          <input type="text" bind:value={newBatchTypeName} placeholder="Name (e.g., Sivetz 30)" aria-label="New batch size name" class="batch-name-input" />
          {#if newSizing === 'dynamic'}
            <input type="number" step="0.1" min="0" bind:value={newMinInput} placeholder="Min" aria-label="Smallest batch ({unitLabel($units)})" class="batch-weight-input" />
            <input type="number" step="0.1" min="0" bind:value={newMaxInput} placeholder="Max" aria-label="Largest batch ({unitLabel($units)})" class="batch-weight-input" />
          {:else}
            <input type="number" step="0.01" min="0" bind:value={newBatchTypeWeightInput} placeholder="Batch size" aria-label="Batch size ({unitLabel($units)})" class="batch-weight-input" />
          {/if}
          <span class="batch-unit">{unitLabel($units)}</span>
          <button class="add-button" type="submit">Add</button>
        </form>
        {#if newSizing === 'dynamic'}
          <label class="round-row">Dynamic batches round up to
            <select value={roundChoice ?? roundLbs} onchange={(e) => setRounding(Number(e.currentTarget.value))}>
              {#each ROUND_STEPS as step}<option value={step}>{step} lb</option>{/each}
            </select>
          </label>
          <p class="batch-help">On a post-roast blend each component is sized on its own. If one needs less than the smallest batch, the whole blend scales up so every coffee stays at its blend %, and the extra goes to ready-to-bag leftover.</p>
        {/if}
      </div>

      <div class="setting-section">
        <div class="setting-label">Team</div>
        <div class="team-list">
          {#each members as member}
            <div class="team-row">
              <span class="team-name">{member.username}</span>
              <span class="team-email">{member.email}{member.email_verified_at ? '' : ' (unverified)'}</span>
              {#if isOwner && member.id !== me?.id}
                <select value={member.role} onchange={(e) => changeRole(member, e.currentTarget.value as Role)}>
                  <option value="owner">owner</option>
                  <option value="staff">staff</option>
                </select>
                <button class="delete-button" onclick={() => removeMember(member)} title="Remove user">×</button>
              {:else}
                <span class="team-role">{member.role}</span>
              {/if}
            </div>
          {/each}
        </div>
        {#if isOwner}
          {#each invites as invite}
            <div class="team-row pending">
              <span class="team-email">{invite.email}</span>
              <span class="team-role">invited as {invite.role}</span>
              <button class="delete-button" onclick={() => revokeInvite(invite.id)} title="Revoke invitation">×</button>
            </div>
          {/each}
          <div class="add-batch-type">
            <input type="email" bind:value={inviteEmail} placeholder="Invite by email" class="batch-name-input" />
            <select bind:value={inviteRole}>
              <option value="staff">staff</option>
              <option value="owner">owner</option>
            </select>
            <button class="add-button" onclick={sendInvite} disabled={!inviteEmail.trim()}>Invite</button>
          </div>
          {#if teamError}<div class="save-error">{teamError}</div>{/if}
          {#if teamNotice}<div class="team-notice">{teamNotice}</div>{/if}
        {/if}
      </div>

      {#if saveError}
        <div class="save-error">{saveError}</div>
      {/if}

      <div class="modal-footer">
        <button class="save-button" onclick={save}>Save</button>
        <button class="cancel-button" onclick={onClose}>Cancel</button>
      </div>
    </div>
  </div>
</div>

<style>
  .team-list { display: flex; flex-direction: column; gap: 6px; margin-bottom: 10px; }
  .team-row { display: flex; align-items: center; gap: 10px; font-size: 13px; }
  .team-row.pending { color: var(--text-muted); font-style: italic; }
  .team-name { font-weight: 600; min-width: 90px; }
  .team-email { flex: 1; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; }
  .team-role { color: var(--text-muted); }
  .team-notice { color: var(--success-text); font-size: 13px; margin-top: 6px; }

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
    width: 500px;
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

  .modal-body {
    padding: 20px;
  }

  .setting-section {
    margin-bottom: 24px;
  }

  .setting-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 10px;
  }

  .setting-label {
    font-size: 11px;
    font-weight: 600;
    color: var(--text);
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }

  .reset-button {
    padding: 4px 10px;
    background: none;
    border: 1px solid var(--border);
    border-radius: 0;
    color: var(--text-muted);
    font-size: 10px;
    cursor: pointer;
    font-family: var(--font-family);
  }

  .reset-button:hover {
    background: var(--bg);
  }

  .radio-group {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .radio-option {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    color: var(--text);
    cursor: pointer;
  }

  .radio-option input {
    cursor: pointer;
  }

  .batch-info {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 0;
    padding: 12px;
  }

  .batch-help { margin: 0 0 10px; font-size: 12px; color: var(--text-muted); line-height: 1.5; }
  .batch-error { margin: 0 0 10px; font-size: 12px; color: var(--danger); }
  .batch-sizing { font-size: 12px; color: var(--text-muted); min-width: 64px; }
  .batch-weights { display: flex; align-items: center; gap: 6px; margin-left: auto; }
  .add-batch-label { margin: 16px 0 8px; font-size: 11px; text-transform: uppercase; letter-spacing: .08em; color: var(--text-muted); }
  .sizing-toggle { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); border: 1px solid var(--text); margin-bottom: 10px; }
  .sizing-toggle button { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; padding: 10px 12px; border: 0; border-radius: 0; background: var(--bg-raised); color: var(--text); cursor: pointer; text-align: left; font: inherit; }
  .sizing-toggle button + button { border-left: 1px solid var(--text); }
  .sizing-toggle button span { font-size: 11px; color: var(--text-muted); }
  .sizing-toggle button[aria-pressed='true'] { background: var(--text); color: var(--bg); }
  .sizing-toggle button[aria-pressed='true'] span { color: var(--bg); }
  .round-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 10px; font-size: 12px; color: var(--text-muted); }
  .round-row select { min-width: 120px; }
  .batch-types-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-bottom: 16px;
  }

  .batch-row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 12px;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 0;
    font-size: 12px;
  }

  .batch-name {
    flex: 1;
    color: var(--text);
    font-weight: 600;
    text-transform: capitalize;
  }

  .save-error {
    color: var(--danger);
    font-size: 13px;
    padding: 8px 0;
  }

  .batch-unit {
    color: var(--text-muted);
    font-size: 11px;
  }

  .batch-value {
    color: var(--text);
    font-weight: 600;
  }

  .batch-input {
    width: 80px;
    padding: 4px 8px;
    border: 1px solid var(--border);
    border-radius: 0;
    background: var(--bg-raised);
    font-size: 12px;
    font-weight: 600;
    color: var(--text);
    font-family: var(--font-family);
    text-align: right;
  }

  .batch-input:focus {
    outline: none;
    border-color: var(--accent);
  }

  .delete-button {
    width: 24px;
    height: 24px;
    padding: 0;
    background: var(--danger);
    color: var(--bg);
    border: none;
    border-radius: 0;
    font-size: 18px;
    line-height: 1;
    cursor: pointer;
    font-family: var(--font-family);
  }

  .delete-button:hover {
    background: var(--danger-hover);
  }

  .add-batch-type {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 12px;
    background: var(--border-subtle);
    border: 1px solid var(--border);
    border-radius: 0;
  }

  .batch-name-input {
    flex: 1;
    padding: 6px 10px;
    border: 1px solid var(--border);
    border-radius: 0;
    background: var(--bg);
    color: var(--text);
    font-size: 12px;
    font-family: var(--font-family);
  }

  .batch-weight-input {
    width: 80px;
    padding: 6px 10px;
    border: 1px solid var(--border);
    border-radius: 0;
    background: var(--bg);
    color: var(--text);
    font-size: 12px;
    font-family: var(--font-family);
    text-align: right;
  }

  .batch-name-input:focus,
  .batch-weight-input:focus {
    outline: none;
    border-color: var(--accent);
  }

  .add-button {
    padding: 6px 14px;
    background: var(--accent);
    color: var(--bg);
    border: none;
    border-radius: 0;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    font-family: var(--font-family);
  }

  .add-button:hover {
    background: var(--accent-hover);
  }

  .note {
    font-size: 10px;
    color: var(--text-muted);
    font-style: italic;
    margin-top: 8px;
  }

  .modal-footer {
    display: flex;
    gap: 8px;
    justify-content: flex-end;
    padding-top: 16px;
    border-top: 1px solid var(--border-subtle);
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
</style>
