// An age-verification provider that decides nothing by itself: checks stay pending until a test (or a
// developer trying the flow) settles them with `decide`, or `autoOutcome` answers every new one at once.
// Never in production (the registry refuses it).
import type { AgeCheckAnswer, AgeCheckRequest, AgeVerificationProvider } from "./types";

export class FakeAgeVerificationProvider implements AgeVerificationProvider {
  readonly name = "fake";
  readonly checks = new Map<string, AgeCheckAnswer & { request: AgeCheckRequest }>();
  private byReference = new Map<string, string>();
  startCalls = 0;
  /** Answer every new check at once with this; null leaves them pending. */
  autoOutcome: "passed" | "failed" | null = null;

  async start(req: AgeCheckRequest): Promise<AgeCheckAnswer> {
    this.startCalls += 1;
    const known = this.byReference.get(req.reference);
    if (known) return this.view(known);
    const checkId = `fage_${this.checks.size + 1}_${req.reference.slice(0, 8)}`;
    const status = this.autoOutcome ?? "pending";
    this.checks.set(checkId, {
      checkId,
      status,
      reason: status === "failed" ? "Fake check: refused" : null,
      customerUrl: null,
      request: req,
    });
    this.byReference.set(req.reference, checkId);
    return this.view(checkId);
  }

  async status(checkId: string): Promise<AgeCheckAnswer> {
    if (!this.checks.has(checkId)) throw new Error(`No such check: ${checkId}`);
    return this.view(checkId);
  }

  /** Settle the check made for an order reference. */
  decide(reference: string, status: "passed" | "failed", reason: string | null = null): void {
    const c = this.checks.get(this.byReference.get(reference) ?? "");
    if (!c) throw new Error(`No check for ${reference}`);
    c.status = status;
    c.reason = reason;
  }

  private view(id: string): AgeCheckAnswer {
    const found = this.checks.get(id);
    if (!found) throw new Error(`No check ${id}`);
    const { request: _, ...c } = found;
    return { ...c };
  }
}
