<script setup>
import { ref } from 'vue';
import { onLoad } from '@dcloudio/uni-app';
import BillingV3Entry from '../../BillingV3Entry.vue';
const invoiceId=ref(''),action=ref('');
onLoad(query=>{invoiceId.value=String(query.invoiceId||'');action.value=String(query.action||'');});
</script>
<template><BillingV3Entry section="bill-add" :invoice-id="invoiceId" :action="action" /></template>
