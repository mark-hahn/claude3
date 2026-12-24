<script setup lang="ts">
// The tab row's ? column: the global keys and those of the focused part (src/keyHelp.ts), refilled as
// the focus moves and as tip-text.txt is saved.
import { ref, watchEffect } from "vue";
import { keysHelp } from "../keyHelp.ts";

const el = ref<HTMLElement>();
watchEffect(() => el.value?.replaceChildren(...keysHelp()), { flush: "post" });
</script>

<template>
  <div ref="el" class="keys-pane"></div>
</template>

<style scoped>
.keys-pane { min-height: 0; min-width: 0; padding: 10px 12px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; background: var(--page); color: #000; font-size: 15px; }
</style>
