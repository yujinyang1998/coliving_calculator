<script setup>
// Native web selection keeps arrow keys, type-ahead, focus and screen-reader
// semantics. The indexed change event matches the existing form contracts.
defineProps({ id: String, label: { type: String, required: true }, range: { type: Array, default: () => [] }, value: { type: Number, default: -1 }, disabled: Boolean, placeholder: { type: String, default: 'Choose an option' } });
const emit=defineEmits(['change']);
function change(event){emit('change',{detail:{value:Number(event.target.value)}});}
</script>
<template><select :id="id" class="native-select" :aria-label="label" :value="value" :disabled="disabled" @change="change"><option v-if="value<0" value="-1" disabled>{{ placeholder }}</option><option v-for="(option,index) in range" :key="index" :value="index">{{ option }}</option></select></template>
<style scoped>.native-select{display:block;width:100%;max-width:100%;min-width:0;min-height:44px;padding:10px 34px 10px 12px;border:1px solid #cbd6c6;border-radius:8px;background:#fff;color:inherit;font:inherit;font-size:14px;line-height:1.5;cursor:pointer;text-overflow:ellipsis}.native-select:focus-visible{outline:3px solid #5d9279;outline-offset:3px}.native-select:disabled{opacity:.5;cursor:not-allowed}</style>
