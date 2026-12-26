import { deploymentEnvironment, separateAccounts } from "@/lib/accounts";
import { githubCredentialsFromEnv } from "@/lib/control-plane/runtime";
import { macAppConfigFromEnv, MacAppReleases } from "./mac-app";

/** The macOS app's releases for this deployment; undefined without a repository or GitHub credentials, and with separate accounts: that repository is the host's. */
export function macAppReleasesFromEnv(env: NodeJS.ProcessEnv = deploymentEnvironment()): MacAppReleases | undefined {
  if (separateAccounts(env)) return undefined;
  const config = macAppConfigFromEnv(env);
  const credentials = githubCredentialsFromEnv(env);
  return config && credentials ? new MacAppReleases(config, credentials) : undefined;
}
