<script setup>
import { pendingDraftRecovery, recoveredDraftCount, draftRecoveryError, draftRecoveryNeedsReview, draftRecoveryKept,
  saving, restoreRecoveredDraft, discardRecoveredDraft, acknowledgeRecoveredDraftReview } from './household-preview-store.js';
</script>
<template>
  <section v-if="pendingDraftRecovery || draftRecoveryNeedsReview || draftRecoveryError" id="draft-recovery" class="draft-recovery" aria-labelledby="draft-recovery-title">
    <strong id="draft-recovery-title">Unsubmitted draft</strong>
    <template v-if="pendingDraftRecovery">
      <p>{{ recoveredDraftCount }} unfinished {{ recoveredDraftCount === 1 ? 'form is' : 'forms are' }} available from this tab. Restore to review your inputs. Nothing has been submitted.</p>
      <div class="draft-recovery-actions"><button id="restore-draft" class="btn btn-primary" :disabled="saving" @click="restoreRecoveredDraft">Restore draft</button><button id="discard-draft" class="btn" :disabled="saving" @click="discardRecoveredDraft">Discard recovery copy</button></div>
    </template>
    <template v-if="draftRecoveryNeedsReview">
      <p>Saved household details changed while this draft was interrupted. Check the retained inputs against the current bills. Payment, balance and attendance selections may also need review in their forms.</p>
      <button id="review-recovered-draft" class="btn" :disabled="saving" @click="acknowledgeRecoveredDraftReview">I reviewed the restored inputs</button>
    </template>
    <p v-if="draftRecoveryError" class="draft-recovery-error" role="alert">{{ draftRecoveryError }}</p>
    <button v-if="draftRecoveryError && !pendingDraftRecovery" id="discard-draft" class="btn" :disabled="saving" @click="discardRecoveredDraft">Discard recovery copy</button>
  </section>
  <p v-else-if="draftRecoveryKept" id="draft-recovery-kept" class="draft-recovery-kept" role="status">Unsubmitted draft kept in this tab · use Save to update your household.</p>
</template>
<style scoped>
.draft-recovery{padding:16px;border:1px solid #c5d7c9;border-radius:14px;background:#f2f7f3;margin-bottom:18px;color:#263c2d;overflow-wrap:anywhere}.draft-recovery p{margin:8px 0 12px;line-height:1.5;font-size:14px}.draft-recovery-actions{display:flex;flex-wrap:wrap;gap:8px}.draft-recovery .btn{min-height:48px;white-space:normal}.draft-recovery-error{color:#9f2936}.draft-recovery-kept{font-size:13px;line-height:1.5;color:#506052;margin:0 0 12px}@media(max-width:480px){.draft-recovery{padding:12px}.draft-recovery-actions .btn{flex:1 1 120px}}
</style>
