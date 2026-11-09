/** Keep the sidecar in the same target directory as the Tauri build.
 * Cargo uses a target-specific directory when --target is explicit, even if
 * that target is identical to the host. */
export function proxyBuildPlan(target, host, explicitTarget, profile) {
  const useTarget = target !== "unknown" && (explicitTarget || target !== host);
  const args = ["build", "--bin", "freenut-proxy"];
  // `tauri dev` builds the app with --no-default-features. The debug sidecar
  // matches it, so both share one compiled crate instead of building it twice,
  // and dist/ is never packed in (that is what custom-protocol does).
  if (profile === "debug") args.push("--no-default-features");
  else if (profile === "release") args.push("--release");
  else args.push("--profile", profile);
  if (useTarget) args.push("--target", target);
  return {
    args,
    directoryParts: useTarget
      ? ["target", target, profile]
      : ["target", profile],
  };
}
