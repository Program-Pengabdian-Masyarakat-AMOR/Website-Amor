-- Snapshot konteks pada log feeder: keputusan operator (source = manual) dipakai sebagai
-- label pelatihan Feeder Policy, sehingga kontrak sembilan fiturnya harus lengkap.
ALTER TABLE "FeederMovement" ADD COLUMN "pirolisisSetpointBawah" REAL;
ALTER TABLE "FeederMovement" ADD COLUMN "pirolisisSetpointAtas" REAL;
ALTER TABLE "FeederMovement" ADD COLUMN "tungkuSetpointBawah" REAL;
ALTER TABLE "FeederMovement" ADD COLUMN "tungkuSetpointAtas" REAL;
ALTER TABLE "FeederMovement" ADD COLUMN "pyroTrendCPerMin" REAL;
ALTER TABLE "FeederMovement" ADD COLUMN "furnaceTrendCPerMin" REAL;
ALTER TABLE "FeederMovement" ADD COLUMN "wasteRatio" REAL;
ALTER TABLE "FeederMovement" ADD COLUMN "statusGas" BOOLEAN;
ALTER TABLE "FeederMovement" ADD COLUMN "statusSistem" TEXT;

-- Riwayat training automation.
CREATE TABLE "TrainingRun" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME,
    "status" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "actor" TEXT,
    "rows" INTEGER NOT NULL DEFAULT 0,
    "datasetDir" TEXT,
    "metrics" TEXT,
    "message" TEXT,
    "promoted" BOOLEAN NOT NULL DEFAULT false,
    "contract" TEXT
);
CREATE INDEX "TrainingRun_startedAt_idx" ON "TrainingRun"("startedAt");
