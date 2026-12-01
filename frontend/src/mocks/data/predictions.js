// predictions kontrak AI v2: yield_ref_l_per_kg (L/kg), expected_oil_l (liter),
// quality_score (0-100), actual_yield (persen hasil nyata).
// predicted_yield hanya terisi pada baris lama kontrak v1.
// session_id selaras dengan production.js.
// Catatan: prediksi PRELIMINARY (model benchmark sintetis) — UI wajib menampilkan disclaimer.
const V2 = 'AMOR-AI-v2-breaking-quality-target-and-features';

export const predictions = [
  { id: 8, session_id: 'SES-128', yield_ref_l_per_kg: 0.556, expected_oil_l: 8.45, quality_score: 88.4, actual_yield: 63.8, predicted_yield: null, ai_contract: V2 },
  { id: 7, session_id: 'SES-127', yield_ref_l_per_kg: 0.561, expected_oil_l: 8.98, quality_score: 91.2, actual_yield: 67.5, predicted_yield: null, ai_contract: V2 },
  { id: 6, session_id: 'SES-126', yield_ref_l_per_kg: 0.548, expected_oil_l: 7.95, quality_score: 93.0, actual_yield: 69.7, predicted_yield: null, ai_contract: V2 },
  { id: 5, session_id: 'SES-125', yield_ref_l_per_kg: 0.512, expected_oil_l: 8.09, quality_score: 48.6, actual_yield: 39.2, predicted_yield: null, ai_contract: V2 },
  { id: 4, session_id: 'SES-124', yield_ref_l_per_kg: 0.559, expected_oil_l: 7.77, quality_score: 90.1, actual_yield: 69.1, predicted_yield: null, ai_contract: V2 },
];
