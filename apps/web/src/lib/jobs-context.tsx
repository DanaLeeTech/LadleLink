import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createJobStore, type JobStore } from "./jobs";

const JobStoreContext = createContext<JobStore | null>(null);

function serverJobsAvailable(): boolean {
  return typeof __THERMOMIX_UI__ !== "undefined" && __THERMOMIX_UI__;
}

/** App-level job store mounted once at the root; survives in-app navigation. */
export function JobsProvider({ children, store }: { children: ReactNode; store?: JobStore }) {
  const [created] = useState(
    () => store ?? createJobStore({ serverAvailable: serverJobsAvailable() })
  );
  useEffect(() => {
    void created.reattachModelFinder();
  }, [created]);
  return <JobStoreContext.Provider value={created}>{children}</JobStoreContext.Provider>;
}

export function useJobsStore(): JobStore {
  const store = useContext(JobStoreContext);
  if (!store) throw new Error("useJobsStore must be used within JobsProvider");
  return store;
}

export function useJobsState() {
  const store = useJobsStore();
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}
