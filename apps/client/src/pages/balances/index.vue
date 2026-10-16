<script setup>
import { ref } from 'vue';
import { onLoad } from '@dcloudio/uni-app';
import PageShell from '../../PageShell.vue';
const recipientId = ref(''), invoiceId = ref(''), action = ref('');
onLoad(query => { recipientId.value = String(query.recipientId || ''); invoiceId.value = String(query.invoiceId || ''); action.value = String(query.action || ''); });
</script>
<template><PageShell section="balances" :recipient-id="recipientId" :invoice-id="invoiceId" :action="action" /></template>
