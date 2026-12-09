"use client";

import { useEffect, useMemo, useState } from "react";

export interface PlayerVisualData {
  imageUrl: string | null;
  team: string | null;
  position: string | null;
}

const cache = new Map<string, PlayerVisualData | null>();
const inflight = new Map<string, Promise<void>>();
function loadVisualBatch(names:string[]){
 const key=names.join('|');const active=inflight.get(key);if(active)return active;
 const request=fetch('/api/player-visuals?'+new URLSearchParams({names:key}),{signal:AbortSignal.timeout(10_000)}).then(async reply=>{
  if(!reply.ok)throw Error('Visuals unavailable');const body=await reply.json() as {players:Record<string,PlayerVisualData|null>};
  for(const name of names){cache.delete(name);cache.set(name,body.players[name]??null);}
  while(cache.size>1000){const first=cache.keys().next().value;if(first===undefined)break;cache.delete(first);}
 }).finally(()=>inflight.delete(key));inflight.set(key,request);return request;
}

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

    let disposed=false;
    // Server accepts 60 names; do not mark truncated names as absent. Shared
    // batches are allowed to complete when a consumer unmounts.
    const batches:string[][]=[];
    for(let i=0;i<missing.length;i+=60)batches.push(missing.slice(i,i+60));
    const timer=window.setTimeout(()=>{void(async()=>{for(const batch of batches){if(disposed)break;await loadVisualBatch(batch).catch(()=>undefined);if(!disposed)setVersion(v=>v+1);}})();},700);
    return()=>{disposed=true;window.clearTimeout(timer);};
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
