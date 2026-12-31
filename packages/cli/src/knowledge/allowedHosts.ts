/**
 * Whether a host with no network of its own (FastSim) may reach `url`, by `network.allow` in lynkeus.config.json, read
 * as FastSim reads it: a host's name, or `*.` and a name for every host under it. An answer such a host never gave is
 * a failure like any other; one from anywhere else is the target's limit.
 */
export const allowedHost = (allow: string[] | undefined, host: string): boolean =>
  (allow ?? []).some((name) => {
    const allowed = name.trim().toLowerCase();
    return allowed.startsWith('*.') ? host.toLowerCase().endsWith(allowed.slice(1)) : host.toLowerCase() === allowed;
  });

export const allowedUrl = (allow: string[] | undefined, url: string): boolean => {
  try {
    return allowedHost(allow, new URL(url).hostname);
  } catch {
    return false;
  }
};
