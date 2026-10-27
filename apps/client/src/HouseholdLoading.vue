<script setup>
defineProps({ message: { type: String, default: 'Opening your household…' } });
</script>
<template>
  <div class="household-loading" role="status" aria-live="polite" aria-atomic="true">
    <span class="loading-spinner" aria-hidden="true"></span><p>{{ message }}</p>
  </div>
</template>
<style scoped>
.household-loading{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:32px 16px;color:#213b31;font:16px/1.5 system-ui,sans-serif;text-align:center}.household-loading p{margin:0}.loading-spinner{width:30px;height:30px;border:3px solid #dce6dc;border-top-color:#205d47;border-radius:50%;animation:household-spin .8s linear infinite}@keyframes household-spin{to{transform:rotate(360deg)}}@media(prefers-reduced-motion:reduce){.loading-spinner{animation:none}}
</style>
