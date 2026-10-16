<script setup>
import { roomName } from './household-preview-store.js';
const props=defineProps({modelValue:{type:Array,default:()=>[]},residents:{type:Array,default:()=>[]},id:String,label:{type:String,default:'Who shares this bill?'},error:String});
const emit=defineEmits(['update:modelValue']);
function toggle(id){emit('update:modelValue',props.modelValue.includes(id)?props.modelValue.filter(value=>value!==id):[...props.modelValue,id]);}
</script>
<template><fieldset :id="id" class="participants"><legend>{{ label }}</legend><checkbox-group @change="emit('update:modelValue',$event.detail.value)"><label v-for="person in residents" :key="person.id" class="participant-option"><checkbox :value="person.id" :checked="modelValue.includes(person.id)" color="#205d47" role="checkbox" tabindex="0" :aria-label="person.name+' participates'" :aria-checked="modelValue.includes(person.id)" @keydown.space.prevent="toggle(person.id)" @keydown.enter.prevent="toggle(person.id)"/><span>{{ person.name }} <span class="small muted">· {{ roomName(person.roomId) }}</span></span></label></checkbox-group><p v-if="error" class="field-error" role="alert">{{ error }}</p></fieldset></template>
<style scoped>.participants{border:0;margin:10px 0 0;padding:0;min-width:0}.participants legend{font-size:13px;font-weight:600;margin-bottom:6px}.participant-option{display:flex;align-items:center;gap:10px;min-height:44px;font-size:14px;font-weight:400;cursor:pointer}.participant-option checkbox{flex-shrink:0}.field-error{font-size:12px;color:var(--danger);margin:6px 0 0}</style>
