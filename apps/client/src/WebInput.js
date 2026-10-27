import { defineComponent, h } from 'vue';

// Billing v3 is a web workflow. A native input updates its model in the input
// event itself, avoiding uni-input's throttled model losing a final keystroke
// when the user immediately presses Save. No timer or DOM-to-draft copying.
export default defineComponent({
  name: 'WebInput', inheritAttrs: false,
  props: { modelValue: { type: [String, Number, Boolean], default: '' }, type: { type: String, default: 'text' } },
  emits: ['update:modelValue', 'input', 'change', 'confirm'],
  setup(props, { attrs, emit }) {
    return () => h('input', {
      ...attrs, type: props.type, class: ['v3-native-input', attrs.class],
      value: props.type === 'checkbox' ? undefined : props.modelValue ?? '',
      checked: props.type === 'checkbox' ? !!props.modelValue : undefined,
      onInput(event) {
        if (props.type !== 'checkbox') emit('update:modelValue', event.target.value);
        emit('input', event);
      },
      onChange(event) {
        if (props.type === 'checkbox') emit('update:modelValue', event.target.checked);
        emit('change', event);
      },
      onKeyup(event) { if (event.key === 'Enter' && !event.isComposing) emit('confirm', event); },
    });
  },
});
