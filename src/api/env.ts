import type { EndpointRoom } from "../engine/endpoint";
import type { Engine } from "../engine";

export interface AppEnv {
  DB: D1Database;
  ENDPOINTS: DurableObjectNamespace<EndpointRoom>;
  ENGINE: Service<typeof Engine>;
  APP_HOST: string;
}

export interface WorkspaceRow {
  id: string;
  name: string;
  slug: string | null;
  created_at: number;
  last_seen_at: number;
}

export type HonoEnv = { Bindings: AppEnv; Variables: { workspace: WorkspaceRow } };
