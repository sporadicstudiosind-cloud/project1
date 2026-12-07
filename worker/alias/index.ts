// Short-URL alias: schat.<account>.workers.dev forwards every request (including
// WebSocket upgrades) to the main "sillychat" Worker over a free service binding.
interface Env { APP: Fetcher }
export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return env.APP.fetch(request);
  },
};
