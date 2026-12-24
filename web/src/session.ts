import { createContext, useContext } from "react";
import type { Workspace } from "./api";

export interface Session {
  workspace: Workspace;
  update: (workspace: Workspace) => void;
  leave: () => void;
}

export const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error("This page needs a workspace.");
  return session;
}
