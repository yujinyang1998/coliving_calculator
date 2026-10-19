import { createSSRApp } from 'vue';
import App from './App.vue';
import PrimeVue from 'primevue/config';
import { installWebAccessibility } from './web-accessibility.js';
import { installPhoneViewport } from './web-mobile.js';
const disposeAccessibility = installWebAccessibility();
const disposePhoneViewport = installPhoneViewport();
if (import.meta.hot) import.meta.hot.dispose(() => { disposeAccessibility(); disposePhoneViewport(); });
export function createApp() {
  const app = createSSRApp(App);
  app.use(PrimeVue);
  return { app };
}
