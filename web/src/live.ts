import { useEffect, useRef, useState } from "react";
import { api, type Captured, type Delivery } from "./api";

export type LiveMessage = { type: "request"; request: Captured } | { type: "delivery"; delivery: Delivery } | { type: "cleared" };
interface Handlers { onOpen: () => void; onMessage: (message: LiveMessage) => void }

/** Keeps a WebSocket open to one endpoint and reconnects with growing waits. */
export function useLive(endpointId: string, handlers: Handlers) {
  const [state, setState] = useState<"connecting" | "live" | "waiting">("connecting");
  const latest = useRef(handlers);
  useEffect(() => { latest.current = handlers; });

  useEffect(() => {
    let stopped = false;
    let socket: WebSocket | undefined;
    let retry: ReturnType<typeof setTimeout>;
    let ping: ReturnType<typeof setInterval>;
    let failures = 0;

    const again = () => {
      clearInterval(ping);
      if (stopped) return;
      setState("waiting");
      retry = setTimeout(connect, Math.min(30_000, 1000 * 2 ** failures++));
    };
    async function connect() {
      try {
        const { ticket } = await api<{ ticket: string }>("POST", `/endpoints/${endpointId}/ticket`);
        if (stopped) return;
        socket = new WebSocket(`${location.origin.replace(/^http/, "ws")}/api/v1/endpoints/${endpointId}/live?ticket=${ticket}`);
        socket.onopen = () => {
          failures = 0;
          setState("live");
          latest.current.onOpen(); // Picks up anything that arrived while the line was down.
          ping = setInterval(() => socket?.send("ping"), 30_000);
        };
        socket.onmessage = (event: MessageEvent<string>) => {
          if (event.data !== "pong") latest.current.onMessage(JSON.parse(event.data) as LiveMessage);
        };
        socket.onclose = again;
      } catch { again(); }
    }
    void connect();
    return () => {
      stopped = true;
      clearTimeout(retry);
      clearInterval(ping);
      if (socket) { socket.onclose = null; socket.close(); }
    };
  }, [endpointId]);
  return state;
}
