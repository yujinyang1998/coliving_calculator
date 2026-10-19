<script setup>
import { ref } from 'vue';
import { onLoad } from '@dcloudio/uni-app';
import PageShell from '../../PageShell.vue';
const invoiceId=ref(''),action=ref('');
onLoad(query=>{invoiceId.value=String(query.invoiceId||'');action.value=String(query.action||'');});
</script>
<template><PageShell section="bill-add" :invoice-id="invoiceId" :action="action" /></template>
