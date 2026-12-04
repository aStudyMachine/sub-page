const releaseVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function isReleaseVersion(value) {
  return typeof value === "string" && value === value.trim() && releaseVersion.test(value);
}
