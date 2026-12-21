/**
 * What the coding engine knows. Descriptions are written in our own plain
 * words, not the official CPT descriptors (those are the AMA's and need a
 * license to show). A practice's fee schedule can carry its own wording.
 */

export const MDM_NAME = ["straightforward", "low", "moderate", "high"] as const;
export const PROBLEMS_NAME = ["minimal", "low", "moderate", "high"] as const;
export const DATA_NAME = ["minimal or none", "limited", "moderate", "extensive"] as const;
export const RISK_NAME = ["minimal", "low", "moderate", "high"] as const;

/** Office visit codes by medical decision making: straightforward, low, moderate, high. */
export const EM_NEW = ["99202", "99203", "99204", "99205"] as const;
export const EM_EST = ["99212", "99213", "99214", "99215"] as const;

/** Minimum total minutes on the day for each level when a visit is coded by time (CPT 2024 onward). */
export const TIME_NEW = [15, 30, 45, 60] as const;
export const TIME_EST = [10, 20, 30, 40] as const;

export const DESCRIPTION: Record<string, string> = {
  "99202": "Office visit, new patient, straightforward",
  "99203": "Office visit, new patient, low complexity",
  "99204": "Office visit, new patient, moderate complexity",
  "99205": "Office visit, new patient, high complexity",
  "99211": "Office visit, established patient, nurse visit",
  "99212": "Office visit, established patient, straightforward",
  "99213": "Office visit, established patient, low complexity",
  "99214": "Office visit, established patient, moderate complexity",
  "99215": "Office visit, established patient, high complexity",
  "99417": "Prolonged visit, each 15 minutes past the top level",
  G2212: "Prolonged visit, each 15 minutes (Medicare)",
  G2211: "Ongoing care of a serious or chronic condition (Medicare add-on)",
  "99381": "Preventive visit, new patient, under 1",
  "99382": "Preventive visit, new patient, 1 to 4",
  "99383": "Preventive visit, new patient, 5 to 11",
  "99384": "Preventive visit, new patient, 12 to 17",
  "99385": "Preventive visit, new patient, 18 to 39",
  "99386": "Preventive visit, new patient, 40 to 64",
  "99387": "Preventive visit, new patient, 65 and over",
  "99391": "Preventive visit, established patient, under 1",
  "99392": "Preventive visit, established patient, 1 to 4",
  "99393": "Preventive visit, established patient, 5 to 11",
  "99394": "Preventive visit, established patient, 12 to 17",
  "99395": "Preventive visit, established patient, 18 to 39",
  "99396": "Preventive visit, established patient, 40 to 64",
  "99397": "Preventive visit, established patient, 65 and over",
  G0438: "Annual wellness visit, first",
  G0439: "Annual wellness visit, later years",
  "87880": "Rapid strep test",
  "87804": "Rapid flu test",
  "87811": "Rapid COVID-19 antigen test",
  "81002": "Urine dipstick, no microscope",
  "83036": "Hemoglobin A1c",
  "36415": "Blood draw",
  "93000": "ECG with reading",
  "94640": "Nebulizer treatment",
  "69209": "Earwax removal by irrigation",
  "69210": "Earwax removal with instruments",
  "96127": "Brief behavioral health screen",
  "96372": "Injection into muscle or under the skin",
  "20610": "Joint injection, large joint",
  J1030: "Methylprednisolone 40 mg",
  "90656": "Flu vaccine, trivalent, preservative-free",
  "90715": "Tdap vaccine",
  "90714": "Td vaccine",
  "90750": "Shingles vaccine",
  "90677": "Pneumococcal vaccine, 20-valent",
  "90746": "Hepatitis B vaccine, adult",
  "90632": "Hepatitis A vaccine, adult",
  "90651": "HPV vaccine",
  "90707": "MMR vaccine",
  "90471": "Vaccine given, first",
  "90472": "Vaccine given, each more",
  G0008: "Flu vaccine given (Medicare)",
  G0009: "Pneumococcal vaccine given (Medicare)",
  G0010: "Hepatitis B vaccine given (Medicare)",
};

/** Preventive codes by age band: [under 1, 1–4, 5–11, 12–17, 18–39, 40–64, 65+]. */
const PREV_NEW = ["99381", "99382", "99383", "99384", "99385", "99386", "99387"];
const PREV_EST = ["99391", "99392", "99393", "99394", "99395", "99396", "99397"];
export function preventiveCode(age: number, isNew: boolean): string {
  const band = age < 1 ? 0 : age < 5 ? 1 : age < 12 ? 2 : age < 18 ? 3 : age < 40 ? 4 : age < 65 ? 5 : 6;
  return (isNew ? PREV_NEW : PREV_EST)[band];
}

/** Long-lasting conditions, by ICD-10 prefix. */
const CHRONIC = [
  "I10", "I11", "I12", "I13", "I20", "I25", "I48", "I50", "I73", "E03", "E05", "E06", "E10", "E11", "E13", "E28.2", "E55", "E66", "E78",
  "J30", "J41", "J43", "J44", "J45", "K21", "K50", "K51", "K58", "M05", "M06", "M15", "M16", "M17", "M19", "M81", "N18", "N40",
  "F17", "F31", "F32", "F33", "F41", "F43.1", "F90", "G20", "G35", "G40", "G43", "G47", "B20", "D63", "R73.0", "L40",
];
export const isChronic = (icd: string) => CHRONIC.some((p) => icd.toUpperCase().startsWith(p));

/** Symptom codes (R00–R99): a problem not yet diagnosed. */
export const isSymptom = (icd: string) => /^R\d/.test(icd.toUpperCase());

export const isPreventiveDx = (icd: string) => /^Z00\.0[01]$/.test(icd.toUpperCase());

/** Drugs that take a prescription. Naming one in the plan is prescription drug management. */
export const PRESCRIPTION = [
  "amoxicillin", "augmentin", "amoxicillin-clavulanate", "azithromycin", "cephalexin", "cefdinir", "ceftriaxone", "doxycycline", "nitrofurantoin",
  "ciprofloxacin", "levofloxacin", "sulfamethoxazole", "bactrim", "clindamycin", "metronidazole", "penicillin", "oseltamivir", "valacyclovir",
  "prednisone", "prednisolone", "methylprednisolone", "dexamethasone", "lisinopril", "losartan", "valsartan", "amlodipine", "hydrochlorothiazide",
  "chlorthalidone", "metoprolol", "carvedilol", "atenolol", "spironolactone", "furosemide", "metformin", "glipizide", "glimepiride", "insulin",
  "semaglutide", "tirzepatide", "empagliflozin", "dapagliflozin", "sitagliptin", "atorvastatin", "rosuvastatin", "simvastatin", "pravastatin",
  "ezetimibe", "levothyroxine", "methimazole", "albuterol", "montelukast", "budesonide", "fluticasone-salmeterol", "tiotropium", "sertraline",
  "escitalopram", "citalopram", "fluoxetine", "paroxetine", "duloxetine", "venlafaxine", "bupropion", "mirtazapine", "trazodone", "buspirone",
  "hydroxyzine", "gabapentin", "pregabalin", "cyclobenzaprine", "methocarbamol", "tizanidine", "meloxicam", "diclofenac", "celecoxib",
  "tramadol", "pantoprazole", "famotidine", "ondansetron", "benzonatate", "tamsulosin", "finasteride", "warfarin", "apixaban", "rivaroxaban",
  "clopidogrel", "allopurinol", "colchicine", "alendronate", "estradiol", "medroxyprogesterone", "norethindrone", "sumatriptan", "topiramate",
];

/** Drugs and care bought over the counter: low risk. */
export const OVER_THE_COUNTER = ["acetaminophen", "tylenol", "naproxen", "loratadine", "cetirizine", "fexofenadine", "guaifenesin", "dextromethorphan",
  "saline", "honey", "fluids", "rest", "ice", "heat", "supportive care", "physical therapy", "stretching", "walking"];

/** Tests ordered, run or reviewed, by what a note calls them. Each counts once. */
export const TESTS: [RegExp, string][] = [
  [/rapid strep/i, "rapid strep test"],
  [/throat culture/i, "throat culture"],
  [/urine (dip|dipstick)|\bUA\b|urinalysis/i, "urinalysis"],
  [/urine culture/i, "urine culture"],
  [/\bA1c\b/i, "A1c"],
  [/basic metabolic panel|\bBMP\b/i, "basic metabolic panel"],
  [/comprehensive metabolic panel|\bCMP\b|metabolic panel/i, "metabolic panel"],
  [/lipid panel/i, "lipid panel"],
  [/\bTSH\b/i, "TSH"],
  [/\bCBC\b|blood count/i, "CBC"],
  [/x-?ray/i, "x-ray"],
  [/\bPSA\b/i, "PSA"],
  [/vitamin D/i, "vitamin D"],
  [/microalbumin/i, "urine microalbumin"],
  [/rapid flu|influenza test|flu swab/i, "flu test"],
  [/covid (test|antigen|swab)/i, "COVID-19 test"],
  [/\bINR\b/i, "INR"],
];

/** Vaccines, by stock SKU or the name on the vial. */
export const VACCINES: { match: RegExp; code: string; medicareAdmin?: string; partD?: boolean }[] = [
  { match: /VAC-FLU|flu|influenza/i, code: "90656", medicareAdmin: "G0008" },
  { match: /VAC-TDAP|tdap/i, code: "90715", partD: true },
  { match: /\btd\b/i, code: "90714", partD: true },
  { match: /shingrix|zoster|shingles/i, code: "90750", partD: true },
  { match: /pneumo|prevnar|pcv/i, code: "90677", medicareAdmin: "G0009" },
  { match: /hep(atitis)?\s*b/i, code: "90746", medicareAdmin: "G0010" },
  { match: /hep(atitis)?\s*a/i, code: "90632" },
  { match: /hpv|gardasil/i, code: "90651" },
  { match: /mmr/i, code: "90707" },
];

/** Services that need modifier 25 on a same-day office visit. Lab tests don't. */
export const NEEDS_25 = new Set(["90460", "90471", "90472", "G0008", "G0009", "G0010", "96372", "20610", "69209", "69210", "94640", "17110", "10060", "11200"]);

/** Lab tests that carry QW when run on a CLIA-waived device. */
export const WAIVED = new Set(["87880", "83036", "87804", "87811", "82962"]);
