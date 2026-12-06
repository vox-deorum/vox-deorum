/** Split the policy names from get-options into normal choices and first tenets. */
export function splitPolicyOptions(options: unknown): { policies: string[]; firstTenets: string[] } {
  const names = Array.isArray(options) ? options.map(String)
    : options && typeof options === "object" ? Object.keys(options) : [];
  const policies: string[] = [];
  const firstTenets: string[] = [];
  for (const name of names) {
    if (/\(First Tenet of Ideology .+\)\s*$/i.test(name)) firstTenets.push(name);
    else policies.push(name);
  }
  return { policies, firstTenets };
}
