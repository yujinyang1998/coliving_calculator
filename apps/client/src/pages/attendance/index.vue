<script setup>
import { ref } from 'vue';
import { onLoad } from '@dcloudio/uni-app';
import PageShell from '../../PageShell.vue';
const billId = ref(''), residentId = ref('');
onLoad(query => { billId.value = String(query.billId || ''); residentId.value = String(query.residentId || ''); });
</script>
<template><PageShell section="attendance" :bill-id="billId" :resident-id="residentId" /></template>
