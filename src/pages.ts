import { app } from "./api/app";

/** Production entry. Cloudflare Pages serves the interface and runs this for the routes in _routes.json. */
export default { fetch: app.fetch };
