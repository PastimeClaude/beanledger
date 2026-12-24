<script lang="ts">
  import type { RoastGroup } from '$lib/types';
  import type { GroupCalc } from '$lib/calc';
  import { formatWeight, parseWeight, toUnits, unitLabel } from '$lib/calc';
  import { leftoverKey } from '$lib/blends';

  let {
    groups,
    units,
    onConfirm,
    onCancel
  }: {
    groups: Array<RoastGroup & { calc: GroupCalc }>;
    units: 'lbs' | 'kg';
    /** Gets the leftover going out of the day for every row shown. */
    onConfirm: (leftovers: Record<string, number>) => void;
    onCancel: () => void;
  } = $props();

  let manuallyChecked = $state<Set<string>>(new Set());
  // What the roaster typed here. These are the leftovers going out of the
  // day, so they stay apart from the starting leftovers on the plan.
  let entered = $state<Record<string, number>>({});

  function handleLeftoverUpdate(groupId: string, value: number, componentId?: string) {
    const key = leftoverKey(groupId, componentId);
    manuallyChecked = new Set(manuallyChecked).add(key);
    entered = { ...entered, [key]: value };
  }

  /** Each row's leftover: what was typed, otherwise the prediction. */
  function finalLeftovers(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const group of groups) {
      out[group.id] = entered[group.id] ?? Math.max(0, group.calc.predictedLeftover ?? 0);
      for (const c of group.calc.components) {
        const key = leftoverKey(group.id, c.id);
        out[key] = entered[key] ?? Math.max(0, c.predictedLeftover ?? 0);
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

<div class="modal-backdrop" onclick={handleBackdropClick}>
  <div class="modal">
    <div class="modal-header">
      <div class="modal-title">Confirm Leftovers</div>
      <button class="close-button" aria-label="Close" onclick={onCancel}>×</button>
    </div>

    <div class="modal-body">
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
              </div>
            </div>
            <div class="leftover-input-wrapper">
              <input
                type="number"
                step="0.01"
                class="leftover-input"
                aria-label="{group.label} leftover ({unitLabel(units)})"
                value={toUnits(entered[group.id] ?? group.calc.predictedLeftover ?? 0, units).toFixed(2)}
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
                  value={toUnits(entered[key] ?? component.predictedLeftover ?? 0, units).toFixed(2)}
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

    <div class="modal-footer">
      <button class="cancel-button" onclick={onCancel}>Cancel</button>
      <button class="confirm-button" onclick={() => onConfirm(finalLeftovers())}>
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
