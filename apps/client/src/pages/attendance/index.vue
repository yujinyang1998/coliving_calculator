<script setup>
import { ref } from 'vue';
import { onLoad } from '@dcloudio/uni-app';
import BillingV3Entry from '../../BillingV3Entry.vue';
const billId = ref(''), residentId = ref('');
onLoad(query => { billId.value = String(query.billId || ''); residentId.value = String(query.residentId || ''); });
</script>
<template><BillingV3Entry section="attendance" :bill-id="billId" :resident-id="residentId" /></template>
