<script lang="ts">
  let { date }: { date: string } = $props();
  type Line = { product_name: string; qty: number; grind?: string | null };
  let lines = $state<Line[] | null>(null);
  let loading = $state(false);
  let failed = $state(false);

  async function load() {
    if (loading || lines) return;
    loading = true;
    failed = false;
    try {
      const res = await fetch('/api/snapshots?date=' + date);
      const snapshot = res.ok ? await res.json() : null;
      if (!Array.isArray(snapshot?.summary?.orders)) throw new Error();
      lines = snapshot.summary.orders;
    } catch {
      failed = true;
    } finally {
      loading = false;
    }
  }
</script>

<details ontoggle={(event) => { if (event.currentTarget.open) void load(); }}>
  <summary>Orders at completion</summary>
  {#if failed}
    <p role="alert">Could not load completed orders. <button onclick={load}>Retry</button></p>
  {:else if lines}
    <ul>
      {#each lines as line}
        <li>{line.product_name} ×{line.qty} · {line.grind === undefined ? 'Grind not recorded' : line.grind ?? 'Whole Bean'}</li>
      {:else}
        <li>No orders</li>
      {/each}
    </ul>
  {:else}
    <p role="status">Loading completed orders…</p>
  {/if}
</details>
