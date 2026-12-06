-- Incremental additive migration for Safety Findings (CONFIRMED/UNCERTAIN/REJECTED),
-- violation categories, confidence scores, recommended actions, and audit risk scoring.

ALTER TYPE "FindingStatus" ADD VALUE IF NOT EXISTS 'UNCERTAIN';
ALTER TYPE "FindingStatus" ADD VALUE IF NOT EXISTS 'REJECTED';

ALTER TABLE "policy_checks"
  ADD COLUMN IF NOT EXISTS "category" VARCHAR(80);

ALTER TABLE "audit_runs"
  ADD COLUMN IF NOT EXISTS "risk_score" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "risk_level" VARCHAR(20) NOT NULL DEFAULT 'LOW';

ALTER TABLE "audit_runs"
  ADD CONSTRAINT "audit_runs_risk_score_range" CHECK ("risk_score" >= 0 AND "risk_score" <= 100),
  ADD CONSTRAINT "audit_runs_risk_level_valid" CHECK ("risk_level" IN ('LOW', 'MODERATE', 'HIGH', 'CRITICAL'));

ALTER TABLE "findings"
  ADD COLUMN IF NOT EXISTS "category" VARCHAR(80) NOT NULL DEFAULT 'POLICY_VIOLATION',
  ADD COLUMN IF NOT EXISTS "confidence" DOUBLE PRECISION NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "recommended_action" VARCHAR(120) NOT NULL DEFAULT 'REVIEW_REQUIRED',
  ADD COLUMN IF NOT EXISTS "policy_reference" VARCHAR(200);

ALTER TABLE "findings"
  ADD CONSTRAINT "findings_confidence_range" CHECK ("confidence" >= 0 AND "confidence" <= 1);

CREATE INDEX IF NOT EXISTS "audit_runs_completed_at_idx" ON "audit_runs"("completed_at");
CREATE INDEX IF NOT EXISTS "audit_runs_risk_level_idx" ON "audit_runs"("risk_level", "created_at");
CREATE INDEX IF NOT EXISTS "findings_category_status_idx" ON "findings"("category", "status");
