<script setup>
import { computed } from 'vue';
import { activeCommand, saving, error, notice, conflict, reloadSaved } from './household-preview-store.js';
const props = defineProps({ types: { type: Array, required: true }, scope: { type: Object, default: () => ({}) } });
const matches = computed(() => activeCommand.value && props.types.includes(activeCommand.value.type)
  && Object.entries(props.scope).every(([key, value]) => activeCommand.value[key] === value));
</script>
<template>
  <view v-if="matches" class="action-feedback" aria-live="polite">
    <view v-if="error" class="error" role="alert"><text>{{ error }}</text><button v-if="conflict" class="btn" @click="reloadSaved">Reload saved changes and review drafts</button></view>
    <text v-else-if="saving" class="muted">Saving in this browser…</text>
    <text v-else-if="notice" class="saved-feedback">{{ notice }}</text>
  </view>
</template>
<style scoped>.action-feedback{display:block;margin-top:12px;font-size:13px;line-height:1.5}.action-feedback .btn{margin-top:12px}.saved-feedback{color:var(--accent)}</style>
