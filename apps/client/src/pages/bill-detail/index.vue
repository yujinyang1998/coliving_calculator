<script setup>
import { ref } from 'vue';
import { onLoad } from '@dcloudio/uni-app';
import PageShell from '../../PageShell.vue';
const billId = ref(''), action = ref('');
onLoad(query => { billId.value = String(query.billId || query.id || ''); action.value = String(query.action || ''); });
</script>
<template><PageShell section="bill-detail" :bill-id="billId" :action="action" /></template>
