// The health reply: what the server answers at the health address without a session, and what the health command
// reads. It holds no household data, no path and no count.

export const healthPath = "/health";

export interface HealthReply {
  /** Failing when the household database cannot be read or fails its quick check, and working otherwise. */
  status: "working" | "failing";
  /** The application version. */
  version: string;
  /** The commit the build was made from, when the deployment supplied it. */
  buildIdentity?: string;
  /** The schema version of the household database. Absent when the database could not be read. */
  schemaVersion?: number;
  /** Whether changes to stored data are accepted. */
  writes: "accepted" | "paused";
  backups: "working" | "failing" | "not-set-up";
}

/** The response status a health reply is sent with: a failing one tells a deployment tool without reading the reply. */
export const healthReplyStatus = { working: 200, failing: 503 } as const;
