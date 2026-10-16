import { createSSRApp } from 'vue';
import App from './App.vue';
import PrimeVue from 'primevue/config';
import { installWebAccessibility } from './web-accessibility.js';
const disposeAccessibility = installWebAccessibility();
if (import.meta.hot) import.meta.hot.dispose(disposeAccessibility);
export function createApp() {
  const app = createSSRApp(App);
  app.use(PrimeVue);
  return { app };
}
