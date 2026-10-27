import { getApps, initializeApp } from 'firebase/app';
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, sendPasswordResetEmail,
  sendEmailVerification, reload, getIdToken, signOut } from 'firebase/auth';

export class FirebaseAuthError extends Error {
  constructor(message, code = 'AUTH_UNAVAILABLE', status = 503) {
    super(message); this.name = 'FirebaseAuthError'; this.code = code; this.status = status;
  }
}

const signedOut = () => new FirebaseAuthError('Sign in to open your household.', 'UNAUTHENTICATED', 401);
const publicUser = user => user ? { uid: user.uid, email: user.email, emailVerified: user.emailVerified === true } : null;
const validEmail = value => typeof value === 'string' && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
// Keep normal imports: the pinned uni bundler rewrites bare dynamic package
// imports to chunk names that browsers cannot resolve as module specifiers.
const loadFirebaseSdk = async () => ({ getApps, initializeApp, getAuth, onAuthStateChanged,
  signInWithEmailAndPassword, sendPasswordResetEmail, sendEmailVerification, reload, getIdToken, signOut });

function safeError(error) {
  if (error instanceof FirebaseAuthError) return error;
  if (['auth/invalid-email', 'auth/missing-email'].includes(error?.code)) return new FirebaseAuthError('Enter a valid email address.', 'VALIDATION', 422);
  if (error?.code === 'auth/too-many-requests') return new FirebaseAuthError('Too many attempts. Wait a moment before trying again.', 'RATE_LIMITED', 429);
  if (['auth/invalid-credential', 'auth/invalid-login-credentials', 'auth/user-not-found', 'auth/wrong-password', 'auth/user-disabled', 'auth/user-token-expired', 'auth/invalid-user-token'].includes(error?.code)) {
    return new FirebaseAuthError('The sign-in details could not be verified. Try again or reset your password.', 'UNAUTHENTICATED', 401);
  }
  return new FirebaseAuthError('Sign-in is temporarily unavailable. Your saved household and unfinished entries are kept. Retry shortly.');
}

export function isFirebaseAuthConfigured(config) {
  return typeof config?.projectId === 'string' && /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(config.projectId)
    && typeof config.apiKey === 'string' && /^[A-Za-z0-9_-]{20,128}$/.test(config.apiKey)
    && typeof config.appId === 'string' && /^1:\d+:web:[a-zA-Z0-9]+$/.test(config.appId)
    && (!config.authDomain || config.authDomain === `${config.projectId}.firebaseapp.com`);
}

/** Firebase owns credentials, token refresh and browser session persistence.
 * This wrapper never writes household data or recoverable form drafts. */
export function createFirebaseAuth(config, { loadSdk = loadFirebaseSdk } = {}) {
  let initialized, sdk, auth;
  async function initialize() {
    if (!initialized) {
      initialized = (async () => {
        if (!isFirebaseAuthConfigured(config)) throw new FirebaseAuthError('Household sign-in is not configured.', 'CONFIGURATION');
        sdk = await loadSdk();
        const name = `coliving-${config.projectId}`, existing = sdk.getApps().find(app => app.name === name);
        if (existing && (existing.options.projectId !== config.projectId || existing.options.apiKey !== config.apiKey || existing.options.appId !== config.appId)) {
          throw new FirebaseAuthError('Household sign-in configuration changed. Reload this page.', 'CONFIGURATION');
        }
        const app = existing || sdk.initializeApp({ apiKey: config.apiKey, projectId: config.projectId,
          appId: config.appId, authDomain: config.authDomain || `${config.projectId}.firebaseapp.com` }, name);
        auth = sdk.getAuth(app);
        await auth.authStateReady();
        return publicUser(auth.currentUser);
      })().catch(error => { initialized = undefined; throw safeError(error); });
    }
    await initialized;
    return publicUser(auth.currentUser);
  }
  async function action(run) {
    try { await initialize(); return await run(); }
    catch (error) { throw safeError(error); }
  }
  function requireUser() { if (!auth.currentUser) throw signedOut(); return auth.currentUser; }
  function actionSettings() {
    const origin = config.appOrigin || globalThis.location?.origin;
    if (!origin) return undefined;
    let parsed;
    try { parsed = new URL(origin); } catch { throw new FirebaseAuthError('Invalid sign-in return address.', 'CONFIGURATION'); }
    if (parsed.protocol !== 'https:' || parsed.origin !== origin) throw new FirebaseAuthError('Invalid sign-in return address.', 'CONFIGURATION');
    return { url: `${origin}/`, handleCodeInApp: false };
  }
  function checkedEmail(value) {
    const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
    if (!validEmail(normalized)) throw new FirebaseAuthError('Enter a valid email address.', 'VALIDATION', 422);
    return normalized;
  }
  return {
    ready: initialize,
    currentUser: () => publicUser(auth?.currentUser),
    subscribe(next, failure = () => {}) {
      let disposed = false, unsubscribe;
      initialize().then(() => {
        if (!disposed) unsubscribe = sdk.onAuthStateChanged(auth, user => next(publicUser(user)), error => failure(safeError(error)));
      }, error => { if (!disposed) failure(safeError(error)); });
      return () => { disposed = true; unsubscribe?.(); };
    },
    signIn: (email, password) => action(async () => {
      const normalized = checkedEmail(email);
      if (typeof password !== 'string' || !password || password.length > 4096) throw new FirebaseAuthError('Enter your password.', 'VALIDATION', 422);
      const result = await sdk.signInWithEmailAndPassword(auth, normalized, password);
      return publicUser(result.user);
    }),
    sendPasswordReset: email => action(async () => {
      try { await sdk.sendPasswordResetEmail(auth, checkedEmail(email), actionSettings()); }
      catch (error) { if (error?.code !== 'auth/user-not-found') throw error; }
      return { sent: true, message: 'If this address has an account, a password reset email is on its way.' };
    }),
    sendVerification: () => action(async () => {
      const user = requireUser();
      if (!user.emailVerified) await sdk.sendEmailVerification(user, actionSettings());
      return { sent: !user.emailVerified };
    }),
    refreshVerification: () => action(async () => {
      const user = requireUser(); await sdk.reload(user);
      if (user.emailVerified) await sdk.getIdToken(user, true);
      return publicUser(user);
    }),
    getIdToken: (forceRefresh = false) => action(async () => {
      const user = requireUser();
      if (!user.emailVerified) throw new FirebaseAuthError('Verify your email address before opening the household.', 'EMAIL_UNVERIFIED', 401);
      return sdk.getIdToken(user, forceRefresh === true);
    }),
    signOut: () => action(() => sdk.signOut(auth)),
  };
}

const environment = import.meta.env || {};
const configuration = { projectId: environment.VITE_FIREBASE_PROJECT_ID, apiKey: environment.VITE_FIREBASE_API_KEY,
  appId: environment.VITE_FIREBASE_APP_ID, authDomain: environment.VITE_FIREBASE_AUTH_DOMAIN };
export const firebaseAuthConfigured = isFirebaseAuthConfigured(configuration);
export const firebaseAuth = createFirebaseAuth(configuration);
