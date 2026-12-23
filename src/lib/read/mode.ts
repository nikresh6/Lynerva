/** The one switch for sample data. It cannot be turned on in production. */
export function sampleMode(env: Record<string, string | undefined> = process.env) {
  return env.NODE_ENV !== "production" && env.HUDDLEMARK_FIXTURES === "1";
}

/**
 * The only door to src/fixtures. The NODE_ENV test stays inline so a production
 * build removes the import, and the sample data with it, entirely.
 */
export async function sampleData() {
  if (process.env.NODE_ENV !== "production") {
    if (sampleMode()) return import("@/fixtures");
  }
  return null;
}
