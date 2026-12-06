const INTERVAL_MS = 60_000;

type Host = {
  now: () => number;
  visible: () => boolean;
  listen: (wake: () => void) => () => void;
};

/** One foreground clock for account and permission checks. Focus and visibility
 * events wake overdue checks; they do not bypass the one-minute interval. */
export function createAccessRefreshScheduler(host: Host) {
  const jobs = new Set<{ task: () => Promise<void>; started: number; running: boolean }>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unlisten: (() => void) | undefined;

  function schedule() {
    clearTimeout(timer);
    timer = undefined;
    if (!host.visible()) return;
    const idle = [...jobs].filter(job => !job.running);
    if (!idle.length) return;
    const due = Math.min(...idle.map(job => job.started + INTERVAL_MS));
    timer = setTimeout(wake, Math.max(0, due - host.now()));
  }

  function wake() {
    if (host.visible()) {
      for (const job of jobs) {
        if (job.running || host.now() - job.started < INTERVAL_MS) continue;
        job.started = host.now();
        job.running = true;
        void Promise.resolve().then(() => jobs.has(job) ? job.task() : undefined)
          .catch(() => { /* Callers own error handling; failures cannot stop other checks. */ })
          .finally(() => { job.running = false; schedule(); });
      }
    }
    schedule();
  }

  return (task: () => Promise<void>) => {
    const job = { task, started: -Infinity, running: false };
    jobs.add(job);
    if (!unlisten) unlisten = host.listen(wake);
    wake();
    return () => {
      jobs.delete(job);
      if (!jobs.size) { unlisten?.(); unlisten = undefined; }
      schedule();
    };
  };
}

const subscribe = createAccessRefreshScheduler({
  now: () => performance.now(),
  visible: () => document.visibilityState !== 'hidden',
  listen: wake => {
    window.addEventListener('focus', wake);
    document.addEventListener('visibilitychange', wake);
    return () => {
      window.removeEventListener('focus', wake);
      document.removeEventListener('visibilitychange', wake);
    };
  },
});

export const subscribeAccessRefresh = subscribe;
