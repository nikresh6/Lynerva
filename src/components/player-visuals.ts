"use client";

import { useEffect, useMemo, useState } from "react";

export interface PlayerVisualData {
  imageUrl: string | null;
  team: string | null;
  position: string | null;
}

const cache = new Map<string, PlayerVisualData | null>();

export function usePlayerVisuals(names: string[]) {
  const namesKey = names.join("|");
  const stableNames = useMemo(
    () =>
      [
        ...new Set(
          namesKey
            .split("|")
            .map((name) => name.trim())
            .filter(Boolean),
        ),
      ].toSorted(),
    [namesKey],
  );
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const missing = stableNames.filter((name) => !cache.has(name));
    if (!missing.length) return;

    const controller = new AbortController();
    // The API accepts at most 60 names per request. Never cache the overflow as missing.
    const load = async () => {
      for(let offset=0;offset<missing.length;offset+=60){
        if(controller.signal.aborted)return;
        const batch=missing.slice(offset,offset+60);
        try {
          const params=new URLSearchParams({names:batch.join("|")});
          const response=await fetch("/api/player-visuals?"+params.toString(),{signal:controller.signal});
          if(!response.ok)continue;
          const payload=await response.json() as {players:Record<string,PlayerVisualData|null>};
          if(controller.signal.aborted)return;
          for(const name of batch)cache.set(name,payload.players[name]??null);
          setVersion(current=>current+1);
        }catch{
          if(controller.signal.aborted)return;
          // Leave failed requests uncached so later navigation can retry.
        }
      }
    };
    void load();

    return () => controller.abort();
  }, [stableNames]);

  return useMemo(() => {
    // The cache is external to React; version invalidates this snapshot after a fetch.
    void version;
    const result: Record<string, PlayerVisualData | null> = {};
    for (const name of stableNames) {
      result[name] = cache.get(name) ?? null;
    }
    return result;
  }, [stableNames, version]);
}
