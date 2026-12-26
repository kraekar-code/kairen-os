import type { CouncilLogger } from "@/lib/council/logger";
import type { Project } from "../domain/types";
import { CustomersApiError, normalizeBaseUrl, redactSecrets, type CustomersConnections } from "./client";
import type { ProjectCustomers, ProjectRef } from "./overview";

/**
 * A project's customers connection: which application URL and named token it
 * uses, whether it answers, and its customers. The token comes from
 * KAIREN_CUSTOMERS_TOKENS at the moment of the call and goes nowhere else.
 */

export class CustomersError extends Error {
  constructor(
    message: string,
    readonly field: "customersConnection" | "customersUrl",
  ) {
    super(message);
    this.name = "CustomersError";
  }
}

/** What the project's settings show about its customers connection. */
export interface CustomersSettingsView {
  /** KAIREN_CUSTOMERS_TOKENS is set and usable. */
  configured: boolean;
  /** What is wrong with a configuration that is present. */
  problem?: string;
  /** The connection names the project may choose from. */
  names: string[];
  connection?: string;
  baseUrl?: string;
  /** The project's connection is not (or no longer) in KAIREN_CUSTOMERS_TOKENS. */
  unknownConnection?: boolean;
}

export type CustomersTestResult = { ok: true; app: string; customers: number; commercial: boolean } | { ok: false; message: string };

function errorText(error: unknown): string {
  return error instanceof CustomersApiError || error instanceof Error ? error.message : String(error);
}

export class CustomersDesk {
  constructor(
    private readonly options: {
      connections?: CustomersConnections;
      problem?: string;
      logger?: CouncilLogger;
    },
  ) {}

  get names(): string[] {
    return this.options.connections?.names ?? [];
  }

  settings(project: Pick<Project, "settings">): CustomersSettingsView {
    const { customersConnection: connection, customersUrl: baseUrl } = project.settings;
    const names = this.names;
    return {
      configured: Boolean(this.options.connections),
      ...(this.options.problem ? { problem: this.options.problem } : {}),
      names,
      ...(connection ? { connection } : {}),
      ...(baseUrl ? { baseUrl } : {}),
      ...(connection && !names.includes(connection) ? { unknownConnection: true } : {}),
    };
  }

  /** The connection a project may be set to: one of KAIREN_CUSTOMERS_TOKENS's names, or none (""). */
  checkConnection(name: string): string | undefined {
    const trimmed = name.trim();
    if (!trimmed) return undefined;
    if (!this.options.connections) throw new CustomersError(this.options.problem ?? "Customers are not configured on this deployment: set KAIREN_CUSTOMERS_TOKENS", "customersConnection");
    if (!this.names.includes(trimmed)) throw new CustomersError(`“${trimmed.slice(0, 64)}” is not a connection of KAIREN_CUSTOMERS_TOKENS: choose one of ${this.names.join(", ") || "(none)"}`, "customersConnection");
    return trimmed;
  }

  /** The application's base URL a project may hold, or none (""). */
  checkBaseUrl(value: string): string | undefined {
    if (!value.trim()) return undefined;
    const url = normalizeBaseUrl(value);
    if (!url) throw new CustomersError("The application URL must be an https URL such as https://app.example.com, without a query or credentials", "customersUrl");
    return url;
  }

  /** The project's customers, or why there are none to show. Never throws. */
  async load(project: Pick<Project, "id" | "slug" | "name" | "settings">): Promise<ProjectCustomers> {
    const ref: ProjectRef = { slug: project.slug, name: project.name };
    const { customersConnection: name, customersUrl: baseUrl } = project.settings;
    if (!name || !baseUrl) return this.options.connections || !this.options.problem ? { project: ref, state: "not_connected" } : { project: ref, state: "not_configured", message: this.options.problem };
    const client = this.options.connections?.client(name, baseUrl);
    if (!client) return { project: ref, state: "error", baseUrl, message: this.options.problem ?? `“${name}” is not a connection of KAIREN_CUSTOMERS_TOKENS on this deployment.` };
    try {
      return { project: ref, state: "ok", baseUrl, response: await client.customers() };
    } catch (error) {
      const message = redactSecrets(errorText(error), []);
      this.options.logger?.log("warn", "control.customers_load_failed", { projectId: project.id, connection: name, message });
      return { project: ref, state: "error", baseUrl, message };
    }
  }

  /** Calls the project's customers route: which application answers, with how many customers. */
  async test(project: Pick<Project, "id" | "slug" | "name" | "settings">): Promise<CustomersTestResult> {
    if (!project.settings.customersUrl) return { ok: false, message: "Enter the application's URL first." };
    if (!project.settings.customersConnection) return { ok: false, message: "Choose a connection of KAIREN_CUSTOMERS_TOKENS first." };
    const result = await this.load(project);
    if (result.state === "ok") return { ok: true, app: result.response.app, customers: result.response.customers.length, commercial: result.response.commercial };
    return { ok: false, message: result.state === "error" || result.state === "not_configured" ? result.message : "Not connected." };
  }
}
