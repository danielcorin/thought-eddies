import { handleApi } from './api';
import { handleCollect } from './collect';
import { Env } from './env';
import { handlePage } from './page';
import { prepareNextDay } from './seen';

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const { pathname } = new URL(request.url);
    try {
      if (pathname === '/_/page') return await handleCollect(request, env);
      if (pathname.startsWith('/api/')) return await handleApi(request, env);
      if (pathname === '/') return await handlePage(request, env, ctx);
      return new Response('Not found', { status: 404 });
    } catch (error) {
      // Log the error alone: the request carries the reader's IP address.
      console.error(error);
      return new Response('Something went wrong', { status: 500 });
    }
  },

  async scheduled(controller, env): Promise<void> {
    await prepareNextDay(env, new Date(controller.scheduledTime));
  },
} satisfies ExportedHandler<Env>;
