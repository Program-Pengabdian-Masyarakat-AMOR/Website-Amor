-- Skor performa TERUKUR sesuai laporan: P = 100 x min(1, minyak aktual / volume acuan),
-- plus rasio mentahnya agar dapat diaudit terhadap acuan yang tersimpan.
ALTER TABLE "Prediction" ADD COLUMN "actualPerformanceScore" REAL;
ALTER TABLE "Prediction" ADD COLUMN "outputRatio" REAL;
