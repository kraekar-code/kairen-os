import { githubCredentialsFromEnv } from "@/lib/control-plane/runtime";
import { macAppConfigFromEnv, MacAppReleases } from "./mac-app";

/** The macOS app's releases for this deployment; undefined without a repository or GitHub credentials. */
export function macAppReleasesFromEnv(env: NodeJS.ProcessEnv = process.env): MacAppReleases | undefined {
  const config = macAppConfigFromEnv(env);
  const credentials = githubCredentialsFromEnv(env);
  return config && credentials ? new MacAppReleases(config, credentials) : undefined;
}
