import { AsyncLocalStorage } from "node:async_hooks";

/** Per-request accumulator for time spent waiting on JioSaavn (feeds `server-timing: saavn;dur=`). */
export const saavnTiming = new AsyncLocalStorage<{ ms: number; calls: number }>();
export const addSaavnTime = (ms: number) => {
  const s = saavnTiming.getStore();
  if (s) {
    s.ms += ms;
    s.calls += 1;
  }
};
