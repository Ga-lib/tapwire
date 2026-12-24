import { app } from "./api/app";
import engine from "./engine";

/** The app and the engine as one Worker, for local development and tests. */
export { EndpointRoom, Engine } from "./engine";

export default { fetch: app.fetch, scheduled: engine.scheduled };
