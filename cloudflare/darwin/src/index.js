// trakz-darwin: runs the Darwin service container and exposes it to the Trakz site
// (via a service binding from the Pages project; this worker has no public URL).
import { Container, getContainer } from '@cloudflare/containers';

const SECRETS = ['DARWIN_KAFKA_BROKERS', 'DARWIN_KAFKA_TOPIC', 'DARWIN_KAFKA_USERNAME', 'DARWIN_KAFKA_PASSWORD', 'DARWIN_KAFKA_GROUP', 'DARWIN_KAFKA_SASL'];

export class DarwinFeed extends Container {
  defaultPort = 8080;
  sleepAfter = '15m'; // kept awake by the cron below
  constructor(ctx, env) {
    super(ctx, env);
    this.envVars = Object.fromEntries(SECRETS.filter((k) => env[k]).map((k) => [k, env[k]]));
  }
}

const darwin = (env) => getContainer(env.DARWIN, 'gb');

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/api\/darwin/, '') || '/health';
    if (!['/health', '/svc'].includes(path)) return new Response('Not found', { status: 404 });
    return darwin(env).fetch(new Request(`http://container${path}${url.search}`));
  },
  // Every minute: keeps the container running (it would sleep after 15 min without requests)
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(darwin(env).fetch(new Request('http://container/health')).catch(() => {}));
  },
};
