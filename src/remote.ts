import { readFileSync } from "node:fs";
import type {
  Core,
  ExportAlramlahResult,
  FormatQuoteResult,
  PackageDetailsResult,
  PackageVsTicketResult,
  PackagesCompareResult,
  PackagesSearchResult,
  PushAlRamlahResult,
  StatusResult,
  TicketsSearchResult,
} from "./core.js";
import { DEFAULT_PORT, TOKEN_FILE } from "./server.js";
import { UpskyCooldownError } from "./site/pacing.js";
import type { PosterExportResult } from "./site/poster.js";

export class RemoteCore implements Core {
  constructor(
    private readonly port: number = DEFAULT_PORT,
    private readonly tokenFile: string = TOKEN_FILE,
  ) {}

  private async call<T>(method: string, args: unknown): Promise<T> {
    const token = readFileSync(this.tokenFile, "utf8").trim();
    const res = await fetch(`http://127.0.0.1:${this.port}/api/${method}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-upsky-token": token,
      },
      body: JSON.stringify(args ?? {}),
      signal: AbortSignal.timeout(180_000),
    });
    const data = (await res.json()) as {
      error?: string;
      code?: string;
      httpStatus?: number | "challenge";
      cooldownUntilIso?: string;
      reason?: string;
    };
    if (!res.ok) {
      if (
        res.status === 429 &&
        data.code === "COOLDOWN_ACTIVE" &&
        typeof data.cooldownUntilIso === "string"
      ) {
        const parsedStatus =
          data.httpStatus === "challenge" || typeof data.httpStatus === "number"
            ? data.httpStatus
            : 429;
        throw new UpskyCooldownError({
          status: parsedStatus,
          reason:
            typeof data.reason === "string"
              ? data.reason
              : (data.error ?? "UpSky cooldown active"),
          cooldownUntilIso: data.cooldownUntilIso,
          message: data.error,
        });
      }
      throw new Error(
        data.error ?? `upsky-mcp owner process answered HTTP ${res.status}`,
      );
    }
    return data as T;
  }

  status: Core["status"] = (args) => this.call<StatusResult>("status", args);
  packagesSearch: Core["packagesSearch"] = (args) =>
    this.call<PackagesSearchResult>("packagesSearch", args);
  packagesCompare: Core["packagesCompare"] = (args) =>
    this.call<PackagesCompareResult>("packagesCompare", args);
  packageDetails: Core["packageDetails"] = (args) =>
    this.call<PackageDetailsResult>("packageDetails", args);
  packageVsTicket: Core["packageVsTicket"] = (args) =>
    this.call<PackageVsTicketResult>("packageVsTicket", args);
  packagePoster: Core["packagePoster"] = (args) =>
    this.call<PosterExportResult>("packagePoster", args);
  ticketsSearch: Core["ticketsSearch"] = (args) =>
    this.call<TicketsSearchResult>("ticketsSearch", args);
  formatQuote: Core["formatQuote"] = (args) =>
    this.call<FormatQuoteResult>("formatQuote", args);
  exportAlramlah: Core["exportAlramlah"] = (args) =>
    this.call<ExportAlramlahResult>("exportAlramlah", args);
  pushAlramlah: Core["pushAlramlah"] = (args) =>
    this.call<PushAlRamlahResult>("pushAlramlah", args);
}
