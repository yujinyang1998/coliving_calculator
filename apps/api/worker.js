import { DurableObject } from 'cloudflare:workers';
import { TRACE_HEADER, requestMarker, safeTraceId } from './telemetry.js';

// The namespace belongs to this deployment. Clients cannot choose another
// object, and the object does not hold a second copy of household records.
const API_OBJECT_NAME = 'household-api';
const gatewayIds = new WeakMap();
let gatewayActivationId;
let gatewayCold = true;

export class HouseholdApi extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.activationId = crypto.randomUUID();
    this.cold = true;
  }

  async fetch(request) {
    // Generate correlation only inside this private object entrypoint. Caller
    // headers never choose the trace used by authentication/API measurements.
    const traceId = crypto.randomUUID();
    console.info(JSON.stringify(requestMarker('object', this.activationId, this.cold, traceId, new URL(request.url).pathname, request.method)));
    this.cold = false;
    const requestHeaders = new Headers(request.headers); requestHeaders.set(TRACE_HEADER, traceId);
    request = new Request(request, { headers: requestHeaders });
    // Lazy initialization keeps the billing engine and its caches out of the
    // HTTP gateway's cold request budget. All authentication and D1 work runs
    // during this Durable Object request, including after object eviction.
    const { default: api } = await import('./billing-v3.js');
    const response = await api.fetch(request, this.env);
    // Construct response metadata within the object's larger CPU allowance.
    // The gateway can return this response directly, including large backups.
    const headers = new Headers(response.headers);
    headers.set(TRACE_HEADER, traceId);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === '/api' || path.startsWith('/api/')) {
      gatewayActivationId ??= crypto.randomUUID();
      // Snapshot before awaiting: concurrent requests may complete out of order.
      const activationId = gatewayActivationId, cold = gatewayCold, method = request.method;
      gatewayCold = false;
      let namespace, cachedId;
      try {
        namespace = env.HOUSEHOLD_API;
        cachedId = gatewayIds.get(namespace);
        if (!cachedId) {
          cachedId = { id: namespace.idFromName(API_OBJECT_NAME) };
          gatewayIds.set(namespace, cachedId);
        }
        // The ID is reusable; a stub belongs to the current request's I/O context.
        const object = namespace.get(cachedId.id);
        // Preserve the original request and both streams. The object's larger
        // CPU budget owns UUID generation and request-header stamping.
        const response = await object.fetch(request);
        const traceId = safeTraceId(response.headers.get(TRACE_HEADER));
        if (!traceId) throw new Error('The private household response is missing correlation.');
        // Canceled native invocations that terminate before this marker must
        // remain unmarked/blocking evidence in the native collector.
        console.info(JSON.stringify(requestMarker('gateway', activationId, cold, traceId, path, method)));
        return response;
      } catch {
        // A late failure must not evict a newer lookup. Never retry uncertain writes.
        if (cachedId && gatewayIds.get(namespace) === cachedId) gatewayIds.delete(namespace);
        const traceId = crypto.randomUUID();
        console.info(JSON.stringify(requestMarker('gateway', activationId, cold, traceId, path, method)));
        return Response.json({ error: 'The shared household is temporarily unavailable. Your browser drafts are unchanged. Retry the same submission.', code: 'UNAVAILABLE' }, {
          status: 503,
          headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'Retry-After': '1', [TRACE_HEADER]: traceId },
        });
      }
    }
    return env.ASSETS ? env.ASSETS.fetch(request) : new Response('Not found', { status: 404 });
  },
};
