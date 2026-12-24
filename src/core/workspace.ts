import type { EndpointRoom } from "../engine/endpoint";

/** Empties every endpoint first. The database then removes the rest through its foreign keys. */
export async function deleteWorkspace(env: { DB: D1Database; ENDPOINTS: DurableObjectNamespace<EndpointRoom> }, id: string) {
  const { results } = await env.DB.prepare("SELECT id FROM endpoints WHERE workspace_id = ?").bind(id).all<{ id: string }>();
  await Promise.all(results.map((endpoint) => env.ENDPOINTS.getByName(endpoint.id).destroy()));
  await env.DB.prepare("DELETE FROM workspaces WHERE id = ?").bind(id).run();
}
