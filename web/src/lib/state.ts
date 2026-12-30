"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

/** One value kept in the address, so a view can be linked and survives a reload. */
export function useParam(name: string): [string, (value: string | null) => void] {
  const value = useSearchParams().get(name) ?? "";
  const set = useCallback(
    (next: string | null) => {
      const url = new URL(location.href);
      if (next) url.searchParams.set(name, next);
      else url.searchParams.delete(name);
      history.replaceState(null, "", url);
    },
    [name],
  );
  return [value, set];
}

/** One value kept in this browser. */
export function useStored<T>(key: string, initial: T): [T, (value: T) => void] {
  const [value, setValue] = useState(initial);
  useEffect(() => {
    try {
      const saved = localStorage.getItem(key);
      if (saved) setValue(JSON.parse(saved) as T);
    } catch {
      /* unreadable: keep the default */
    }
  }, [key]);
  const set = useCallback(
    (next: T) => {
      setValue(next);
      localStorage.setItem(key, JSON.stringify(next));
    },
    [key],
  );
  return [value, set];
}
