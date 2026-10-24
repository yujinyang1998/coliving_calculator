import { DurableObject } from 'cloudflare:workers';
import { TRACE_HEADER, requestMarker } from './telemetry.js';

// The namespace belongs to this deployment. Clients cannot choose another
// object, and the object does not hold a second copy of household records.
const API_OBJECT_NAME = 'household-api';
let gatewayActivationId;
let gatewayCold = true;

export class HouseholdApi extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.activationId = crypto.randomUUID();
    this.cold = true;
  }

  async fetch(request) {
    console.info(JSON.stringify(requestMarker('object', this.activationId, this.cold, request.headers.get(TRACE_HEADER), new URL(request.url).pathname, request.method)));
    this.cold = false;
    // Lazy initialization keeps the billing engine and its caches out of the
    // HTTP gateway's cold request budget. All authentication and D1 work runs
    // during this Durable Object request, including after object eviction.
    const { default: api } = await import('./index.js');
    return api.fetch(request, this.env);
  }
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === '/api' || path.startsWith('/api/')) {
      gatewayActivationId ??= crypto.randomUUID();
      const traceId = crypto.randomUUID();
      console.info(JSON.stringify(requestMarker('gateway', gatewayActivationId, gatewayCold, traceId, path, request.method)));
      gatewayCold = false;
      try {
        const object = env.HOUSEHOLD_API.get(env.HOUSEHOLD_API.idFromName(API_OBJECT_NAME));
        // Forward both streams unchanged. In particular, never consume a
        // command body here or retry an uncertain write automatically.
        // Overwrite any caller-supplied trace value; it is correlation only,
        // never authentication, routing, a revision or a command retry ID.
        const headers = new Headers(request.headers); headers.set(TRACE_HEADER, traceId);
        return await object.fetch(new Request(request, { headers }));
      } catch {
        return Response.json({ error: 'The shared household is temporarily unavailable. Your browser drafts are unchanged. Retry the same submission.', code: 'UNAVAILABLE' }, {
          status: 503,
          headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'Retry-After': '1' },
        });
      }
    }
    return env.ASSETS ? env.ASSETS.fetch(request) : new Response('Not found', { status: 404 });
  },
};
