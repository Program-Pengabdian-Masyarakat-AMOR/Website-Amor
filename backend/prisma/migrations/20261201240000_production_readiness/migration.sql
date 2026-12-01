-- Melengkapi data yang disarankan laporan agar model dapat dilatih & dipakai di produksi.

-- Saran butir 1 (bagian data sesi): komposisi bahan baku + tren suhu per sesi,
-- serta acuan output yang dipakai sesi itu beserta asalnya.
ALTER TABLE "ProductionLog" ADD COLUMN "komposisiBahan" REAL;
ALTER TABLE "ProductionLog" ADD COLUMN "pyroTrendCPerMin" REAL;
ALTER TABLE "ProductionLog" ADD COLUMN "referenceOilL" REAL;
ALTER TABLE "ProductionLog" ADD COLUMN "referenceSource" TEXT;

-- Saran butir 2: acuan output minyak yang ditetapkan dan dapat diaudit.
CREATE TABLE "OutputReference" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "valuePerKg" REAL NOT NULL,
    "basis" TEXT NOT NULL,
    "effectiveFrom" DATETIME NOT NULL,
    "note" TEXT,
    "createdBy" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "OutputReference_effectiveFrom_idx" ON "OutputReference"("effectiveFrom");

-- Saran butir 1: riwayat gangguan/perawatan mesin (label Monthly Health).
CREATE TABLE "MachineFault" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "occurredAt" DATETIME NOT NULL,
    "category" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "downtimeMinutes" INTEGER NOT NULL DEFAULT 0,
    "description" TEXT NOT NULL,
    "sessionId" TEXT,
    "recordedBy" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "MachineFault_occurredAt_idx" ON "MachineFault"("occurredAt");

-- Saran butir 4: validasi lapangan & commissioning keselamatan.
CREATE TABLE "ModelValidation" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "contract" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "approved" BOOLEAN NOT NULL DEFAULT false,
    "validatedBy" TEXT NOT NULL,
    "validatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "notes" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "ModelValidation_contract_idx" ON "ModelValidation"("contract");
