"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: { "Content-Type": "application/json", "X-AgentGuard": "1" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError(0, "The gateway cannot be reached. Check that it is running, then try again.");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401 && path !== "/login" && !location.pathname.startsWith("/login")) {
      location.assign("/login/");
    }
    throw new ApiError(response.status, data?.error?.message ?? `The gateway answered with HTTP ${response.status}.`);
  }
  return data as T;
}

type LiveEvent = { type: string };
const listeners = new Set<(event: LiveEvent) => void>();
const watchers = new Set<(live: boolean) => void>();
let source: EventSource | null = null;
let live = false;

function setLive(next: boolean) {
  live = next;
  watchers.forEach((w) => w(next));
}

function connect() {
  if (source) return;
  source = new EventSource("/api/events");
  source.onopen = () => {
    setLive(true);
    listeners.forEach((l) => l({ type: "resync" })); // catch up on what was missed
  };
  source.onmessage = (message) => {
    const event = JSON.parse(message.data) as LiveEvent;
    if (event.type !== "hello") listeners.forEach((l) => l(event));
  };
  source.onerror = () => {
    setLive(false);
    if (source?.readyState === EventSource.CLOSED) {
      source = null;
      setTimeout(connect, 3000);
    }
  };
}

export function useLive(): boolean {
  const [state, set] = useState(live);
  useEffect(() => {
    connect();
    watchers.add(set);
    set(live);
    return () => void watchers.delete(set);
  }, []);
  return state;
}

export interface Loaded<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  reload: () => void;
}

/** Load a path and keep it fresh. `on` lists the live events that refetch it. */
export function useApi<T>(path: string | null, on: string[] = []): Loaded<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(path !== null);
  const latest = useRef(0);
  const events = on.join(",");

  const load = useCallback(() => {
    if (path === null) return;
    const ticket = ++latest.current;
    api<T>(path)
      .then((value) => {
        if (ticket !== latest.current) return; // an older answer arrived late
        setData(value);
        setError(null);
      })
      .catch((e: Error) => ticket === latest.current && setError(e.message))
      .finally(() => ticket === latest.current && setLoading(false));
  }, [path]);

  useEffect(() => {
    setData(null);
    setError(null);
    setLoading(path !== null);
    load();
  }, [load, path]);

  useEffect(() => {
    if (!events) return;
    const wanted = new Set([...events.split(","), "resync"]);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const listen = (event: LiveEvent) => {
      if (wanted.has(event.type) && !timer) {
        timer = setTimeout(() => {
          timer = null;
          load();
        }, 150);
      }
    };
    listeners.add(listen);
    return () => {
      listeners.delete(listen);
      if (timer) clearTimeout(timer);
    };
  }, [events, load]);

  return { data, error, loading, reload: load };
}
