<script lang="ts">
  import { localToday } from '$lib/packaging-runout';
  import { page } from '$app/stores';
  import RoastPlanner from '$lib/components/RoastPlanner.svelte';

  $: date = $page.url.searchParams.get('date') || localToday();
</script>

{#key date}<RoastPlanner initialDate={date} />{/key}
