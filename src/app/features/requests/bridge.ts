import type { CollectionView, SourceReference } from "@/core/requests";

export interface Draft {
  mode: "prepare" | "dashboard";
  keepOpen?: boolean;
  savedRequestId?: string;
  /** A reply file given to redact open ID REPLY, restored on arrival in the saved review. */
  reply?: string;
  requestId: string;
  question: string;
  files: { id: string; name: string }[];
  outputName?: string;
  outputDirectory?: string;
  dataDirectory: string;
  collection?: CollectionView;
  predecessorId?: string;
  missingSources?: string[];
  previousSources?: SourceReference[];
}

export interface RequestSummary {
  requestId: string;
  createdAt: string;
  sourceCount: number;
  collectionId?: string;
  collectionName?: string;
}

export class BridgeError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

/** A single invocation's credential exists only in the tab's memory. */
export class LocalBridge {
  constructor(private readonly credential: string) {}

  private async fetch(path: string, method = "GET", value?: unknown) {
    if (!this.credential) throw new Error("Open the review link from the local Redact launcher.");
    const response = await fetch(`/api/${path}`, {
      method,
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      headers: {
        Authorization: `Bearer ${this.credential}`,
        ...(value === undefined ? {} : { "Content-Type": value instanceof Blob ? value.type : "application/json" }),
      },
      ...(value === undefined ? {} : { body: value instanceof Blob ? value : JSON.stringify(value) }),
    });
    if (!response.ok) {
      const problem = await response.json().catch(() => ({}));
      throw new BridgeError(problem.error || `Local launcher returned HTTP ${response.status}.`, problem.code);
    }
    return response;
  }

  async json<T>(path: string, method = "GET", value?: unknown): Promise<T> {
    const response = await this.fetch(path, method, value);
    return response.status === 204 ? (undefined as T) : response.json();
  }

  async source(source: Draft["files"][number]): Promise<File> {
    const response = await this.fetch(`sources/${encodeURIComponent(source.id)}`);
    return new File([await response.blob()], source.name);
  }
}
