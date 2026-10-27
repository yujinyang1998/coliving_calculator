<script setup>
import { computed, inject, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { onShow, onHide, onUnload } from '@dcloudio/uni-app';
import { dialogHistory } from './dialog-history.js';
import { dialogFocusTargets, registerDialogLayer } from './mobile-dialog-state.js';
const props = defineProps({ open: Boolean, id: { type: String, required: true }, title: String,
  closeLabel: { type: String, default: 'Close dialog' }, doneLabel: String, calendar: Boolean });
const emit = defineEmits(['update:open']);
const billingReadState = inject('billingReadState', null);
const blocked = computed(() => billingReadState?.blocked.value === true);
const surface = ref(null), overlay = ref(null), heading = ref(null);
const pageActive = ref(true);
const visible = computed(() => props.open && pageActive.value);
let historyEntry, layer, trigger, activation = 0;
const elementOf = value => value?.$el || value;
function close() { emit('update:open', false); }
function keyboard(event) {
  if (!layer?.isTop()) return;
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); return; }
  if (event.key !== 'Tab') return;
  const targets = dialogFocusTargets(elementOf(surface.value));
  const first = targets[0], last = targets.at(-1);
  if (!targets.length) { event.preventDefault(); elementOf(heading.value)?.focus(); return; }
  if (event.shiftKey && (document.activeElement === first || !targets.includes(document.activeElement))) {
    event.preventDefault(); last.focus();
  } else if (!event.shiftKey && (document.activeElement === last || !elementOf(surface.value).contains(document.activeElement))) {
    event.preventDefault(); first.focus();
  }
}
function containFocus(event) {
  if (layer?.isTop() && !elementOf(surface.value)?.contains(event.target)) elementOf(heading.value)?.focus();
}
function deactivate(restore = true, abandon = false) {
  activation++;
  if (abandon) historyEntry?.abandon();
  else historyEntry?.close();
  historyEntry = null;
  layer?.release();
  layer = null;
  document.removeEventListener('focusin', containFocus, true);
  if (restore && trigger?.isConnected && !trigger.closest('[inert]')) trigger.focus({ preventScroll: true });
}
function leavePage() {
  deactivate(false, true);
  pageActive.value = false;
  if (props.open) close();
}
onShow(() => { pageActive.value = true; });
onHide(leavePage);
onUnload(leavePage);
watch(visible, async open => {
  if (typeof document === 'undefined') return;
  if (!open) { deactivate(); return; }
  const token = ++activation;
  trigger = document.activeElement;
  await nextTick();
  if (token !== activation || !visible.value) return;
  historyEntry = dialogHistory()?.open(reason => {
    historyEntry = null;
    if (reason === 'navigation') trigger = null;
    close();
  });
  layer = registerDialogLayer(elementOf(overlay.value));
  elementOf(heading.value)?.focus({ preventScroll: true });
  document.addEventListener('focusin', containFocus, true);
}, { immediate: true, flush: 'post' });
onBeforeUnmount(() => { if (typeof document !== 'undefined') deactivate(false, true); });
</script>
<template>
  <Teleport to="body">
    <div v-if="visible" ref="overlay" class="mobile-dialog-overlay" @click.self="close">
      <div :id="id" ref="surface" class="mobile-dialog" :class="{ 'mobile-dialog-calendar': calendar, 'period-calendar': calendar }" data-mobile-dialog role="dialog" aria-modal="true" :aria-labelledby="id+'-title'" @keydown="keyboard">
        <div class="mobile-dialog-heading"><h2 :id="id+'-title'" ref="heading" tabindex="-1">{{ title }}</h2><button class="btn mobile-dialog-close" :aria-label="closeLabel" @click="close">Close</button></div>
        <div v-if="blocked" class="mobile-dialog-loading"><p role="status">{{ billingReadState.busy.value ? 'Updating saved records…' : 'Load the latest values before editing.' }}</p><button v-if="!billingReadState.busy.value" @click="billingReadState.retry">Retry loading</button></div>
        <div class="mobile-dialog-content" :inert="blocked ? true : undefined"><slot /></div>
        <div v-if="doneLabel" class="mobile-dialog-footer"><button class="btn btn-primary" @click="close">{{ doneLabel }}</button></div>
      </div>
    </div>
  </Teleport>
</template>
<style scoped>
.mobile-dialog-loading{padding:8px 16px;background:#edf3e8;font-size:14px}.mobile-dialog-loading button{min-height:44px}
.mobile-dialog-overlay{position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;background:#20332f66;padding:max(12px,env(safe-area-inset-top)) max(12px,env(safe-area-inset-right)) max(12px,env(safe-area-inset-bottom)) max(12px,env(safe-area-inset-left));top:var(--phone-visible-top,0px);bottom:auto;height:var(--phone-visible-height,100dvh)}
.mobile-dialog{display:flex;flex-direction:column;width:min(480px,100%);max-height:100%;min-width:0;background:var(--surface,#fff);color:var(--ink,#20332f);border-radius:14px;box-shadow:0 12px 40px #20332f30;overflow:hidden}
.mobile-dialog-heading{display:flex;align-items:center;justify-content:space-between;flex-shrink:0;gap:12px;padding:12px 16px;border-bottom:1px solid var(--border,#d8e1dc)}
.mobile-dialog-heading h2{font-size:18px;line-height:1.4;margin:0;min-width:0;overflow-wrap:anywhere}.mobile-dialog-heading h2:focus{outline:none}.mobile-dialog-heading h2:focus-visible{outline:2px solid var(--accent,#205d47);outline-offset:3px}.mobile-dialog-close{min-width:48px;min-height:48px;margin:0;flex-shrink:0;padding:10px;font-size:14px}
.mobile-dialog-content{min-height:0;overflow:auto;overscroll-behavior:contain;padding:16px;-webkit-overflow-scrolling:touch}.mobile-dialog-footer{padding:12px 16px;border-top:1px solid var(--border,#d8e1dc);flex-shrink:0}.mobile-dialog-footer .btn{width:100%;min-height:48px}
.mobile-dialog-calendar{width:min(420px,100%)}.mobile-dialog-calendar .mobile-dialog-content{padding:12px 0 8px}.mobile-dialog-calendar :deep(.calendar-adapter){overflow:visible}.mobile-dialog-calendar :deep(.p-calendar),.mobile-dialog-calendar :deep(.p-datepicker){width:100%;max-width:100%;padding:0;border:0}.mobile-dialog-calendar :deep(.p-datepicker table){width:100%;table-layout:fixed}.mobile-dialog-calendar :deep(.p-datepicker table td){padding:0}.mobile-dialog-calendar :deep(.p-datepicker table td>span){width:44px;height:44px;min-width:44px;min-height:44px}.mobile-dialog-calendar :deep(.p-datepicker table th){padding:8px 0}
@media(max-width:620px){.mobile-dialog-overlay{align-items:flex-end;padding:max(8px,env(safe-area-inset-top)) env(safe-area-inset-right) 0 env(safe-area-inset-left)}.mobile-dialog{width:100%;max-height:100%;border-radius:16px 16px 0 0;padding-bottom:env(safe-area-inset-bottom)}.mobile-dialog-heading{padding:10px 12px}.mobile-dialog-content{padding:16px}.mobile-dialog-calendar .mobile-dialog-content{padding:8px 0}.mobile-dialog :deep(input),.mobile-dialog :deep(select),.mobile-dialog :deep(textarea){font-size:16px}.mobile-dialog :deep(.uni-input-input){font-size:16px}}
</style>
