export interface LocalPackage {
  name: string;
  directory: string;
  manifest: { name: string; exports?: Record<string, string>; main?: string };
}
export const repositoryRoot: string;
export function localPackages(appDir?: string): LocalPackage[];
export function localAliases(packages?: LocalPackage[]): { find: string; replacement: string }[];
