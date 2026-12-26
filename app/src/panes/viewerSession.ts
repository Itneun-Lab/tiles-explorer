/** Separates an externally selected seed from navigation inside its viewer. */
export class ViewerSession {
  private acknowledgedPath: string;
  private reported = new Set<string>();
  private revision = 0;
  seed: string;

  constructor(private paneId: string, path: string) {
    this.seed = this.acknowledgedPath = path;
  }

  get generation(): number { return this.revision; }

  reconcile(paneId: string, path: string): void {
    if (paneId === this.paneId && path === this.acknowledgedPath) return;
    this.acknowledgedPath = path;
    if (paneId === this.paneId && this.reported.has(path)) {
      this.reported.clear();
      return;
    }
    this.paneId = paneId;
    this.seed = path;
    this.reported.clear();
    this.revision++;
  }

  report(generation: number, path: string): boolean {
    if (generation !== this.revision || path === this.acknowledgedPath) return false;
    this.reported.add(path);
    return true;
  }
}
