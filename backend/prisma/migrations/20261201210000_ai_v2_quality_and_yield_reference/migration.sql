-- Kontrak AI v2: model yield kini memberi referensi hasil sehat dalam L/kg (bukan persen),
-- dan model quality baru memberi skor performa 0-100 per sesi.
-- Kolom lama "predictedYield" DIPERTAHANKAN agar baris kontrak v1 (persen) tidak salah tafsir.
ALTER TABLE "Prediction" ADD COLUMN "yieldRefLPerKg" REAL;
ALTER TABLE "Prediction" ADD COLUMN "expectedOilL" REAL;
ALTER TABLE "Prediction" ADD COLUMN "qualityScore" REAL;
ALTER TABLE "Prediction" ADD COLUMN "aiContract" TEXT;
