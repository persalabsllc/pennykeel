import {api} from './api.mjs';
import {runScheduled} from './schedule.mjs';
import {pages, protect, serverFailure} from './http.mjs';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith('/api/')) return protect(await api(request, env));
      const page = Object.hasOwn(pages, url.pathname) && pages[url.pathname];
      if (page && ['GET','HEAD'].includes(request.method)) {
        url.pathname = '/' + page.file;
        return protect(await env.ASSETS.fetch(new Request(url,request)));
      }
      return protect(new Response('Page not found.', {status:404}));
    } catch {
      return protect(serverFailure());
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runScheduled(env));
  }
};
