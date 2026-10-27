<script setup>
import { ref } from 'vue';
import { onLoad } from '@dcloudio/uni-app';
import BillingV3Entry from '../../BillingV3Entry.vue';
const invoiceId = ref(''), billId = ref(''), action = ref('');
onLoad(query => { invoiceId.value = String(query.invoiceId || ''); billId.value = String(query.billId || ''); action.value = String(query.action || ''); });
</script>
<template><BillingV3Entry section="invoice-detail" :invoice-id="invoiceId" :bill-id="billId" :action="action" /></template>
