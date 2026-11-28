// Event channel live updates: Realtime WebSocket, இல்லையெனில் / தோற்றால் polling.
import { useEffect, useRef, useState } from "react";
import { api } from "./api";

export type LiveMode = "connecting" | "realtime" | "poll";
export interface SeatMessage {
  type: "held" | "booked" | "released";
  seats: string[];
}

export function useLive(eventId: string, onChange: (message: SeatMessage | null) => void): LiveMode {
  const [mode, setMode] = useState<LiveMode>("connecting");
  const callback = useRef(onChange);
  callback.current = onChange;

  useEffect(() => {
    let stopped = false;
    let socket: WebSocket | undefined;
    let poll: ReturnType<typeof setInterval> | undefined;
    let ping: ReturnType<typeof setInterval> | undefined;

    const startPolling = (intervalMs: number) => {
      if (stopped || poll) return;
      setMode("poll");
      poll = setInterval(() => callback.current(null), intervalMs);
    };

    api<{ mode: "realtime"; url: string } | { mode: "poll"; intervalMs: number }>(`/api/events/${eventId}/live`)
      .then((live) => {
        if (stopped) return;
        if (live.mode !== "realtime") return startPolling(live.intervalMs);
        socket = new WebSocket(live.url);
        socket.onopen = () => {
          setMode("realtime");
          ping = setInterval(() => socket?.readyState === WebSocket.OPEN && socket.send("ping"), 25_000);
        };
        socket.onmessage = (event) => {
          if (event.data === "pong") return;
          try {
            const message = JSON.parse(String(event.data)) as { data?: SeatMessage };
            callback.current(message.data ?? null);
          } catch {
            callback.current(null);
          }
        };
        socket.onclose = () => {
          clearInterval(ping);
          if (!stopped) startPolling(4000);
        };
      })
      .catch(() => startPolling(4000));

    return () => {
      stopped = true;
      clearInterval(poll);
      clearInterval(ping);
      socket?.close();
    };
  }, [eventId]);

  return mode;
}
