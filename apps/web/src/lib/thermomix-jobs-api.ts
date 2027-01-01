import type { ThermomixModelFinderJob } from "@ladlelink/types";
import { thermomixRequest } from "./thermomix-settings";

export interface ModelFinderJobsApi {
  startModelFinderJob(): Promise<ThermomixModelFinderJob>;
  fetchLatestModelFinderJob(): Promise<ThermomixModelFinderJob | null>;
  fetchModelFinderJob(id: string): Promise<ThermomixModelFinderJob>;
}

export const modelFinderJobsApi: ModelFinderJobsApi = {
  startModelFinderJob: () =>
    thermomixRequest<ThermomixModelFinderJob>("/api/thermomix/models/find/jobs", {
      method: "POST",
      body: JSON.stringify({ confirm: true }),
    }),
  async fetchLatestModelFinderJob() {
    const data = await thermomixRequest<{ job: ThermomixModelFinderJob | null }>(
      "/api/thermomix/models/find/jobs/latest"
    );
    return data?.job ?? null;
  },
  fetchModelFinderJob: (id) =>
    thermomixRequest<ThermomixModelFinderJob>(
      `/api/thermomix/models/find/jobs/${encodeURIComponent(id)}`
    ),
};
