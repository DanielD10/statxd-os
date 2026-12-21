/**
 * Words the general dictionary doesn't know but these businesses write every
 * day. Each business adds its own on top (Add to dictionary), and the names
 * of its people, services and stock are added automatically.
 */

const list = (s: string) => s.split(/\s+/).filter(Boolean);

/** Clinical words: conditions, findings, anatomy, tests and common medicines. */
export const MEDICAL = list(`
normocephalic nondistended nonlabored nonfocal nonpitting nontoxic nonproductive nonradiating nontender nonsmoker nonverbal tachypneic dyspneic diaphoretic erythematous edematous ecchymosis ecchymoses
abdominal abrasion abscess acetaminophen acetabulum achilles acromioclavicular adenopathy adenoid adenoids adnexa adnexal afebrile albuterol alendronate allergic
allopurinol alprazolam amlodipine amoxicillin amoxicillin-clavulanate amiodarone anaphylaxis anastrozole anemia anicteric anorexia anteroposterior antibiotics anticoagulation
antiemetic antihistamine antipyretic anxiolytic aortic apixaban appendicitis arrhythmia arthralgia arthritis ascites aspirin asthma asymptomatic ataxia atelectasis atenolol
atorvastatin atraumatic atrial atrophic audiogram auscultation axillary azithromycin bacteremia bactrim benzonatate benign bicipital bilateral bilaterally biliary biopsy
bisoprolol bradycardia bronchiolitis bronchitis bronchospasm bruit bruits budesonide bupropion bursitis buspirone calcaneal candidiasis capillary carbamazepine carbuncle
cardiomegaly cardiomyopathy cardiopulmonary carotid carpal carvedilol cataract cefdinir cefuroxime cellulitis cephalexin cerumen cervicalgia cetirizine chlamydia chlorthalidone
cholecystitis cholelithiasis chondromalacia ciprofloxacin citalopram clarithromycin clavicle clindamycin clonazepam clonidine clopidogrel clubbing colonoscopy comorbid comorbidities
conjunctiva conjunctival conjunctivitis costochondritis coumadin crackles creatinine crepitus cyanosis cyclobenzaprine cystitis cytology debridement dementia dermatitis dexamethasone
diaphoresis diaphoretic diastolic diclofenac dicyclomine dyslipidemia diltiazem diphenhydramine diverticulitis diverticulosis dizziness donepezil doxycycline duloxetine dysmenorrhea
dyspareunia dyspepsia dysphagia dysphonia dyspnea dysuria ecchymosis echocardiogram eczema edematous effusion eliquis empagliflozin encephalopathy endometriosis enoxaparin
epicondylitis epigastric epistaxis erythema erythematous escitalopram esomeprazole esophagitis estradiol ezetimibe exudate exudative famotidine febrile femoral fexofenadine
fibromyalgia finasteride fluconazole fluoxetine fluticasone folliculitis furosemide furuncle gabapentin gastritis gastroenteritis gastroesophageal gastroparesis gingivitis
glaucoma glimepiride glipizide glyburide gout guaifenesin hallux hematemesis hematochezia hematocrit hematoma hematuria hemoccult hemoglobin hemoptysis hemorrhoid hemorrhoids
hepatomegaly hepatosplenomegaly hidradenitis hydrochlorothiazide hydrocodone hydrocortisone hydroxyzine hyperglycemia hyperkalemia hyperlipidemia hypertensive hyperthyroidism
hypertriglyceridemia hypoglycemia hypokalemia hyponatremia hypothyroidism hypoxia ibuprofen impetigo influenza inguinal insulin intertrigo intranasal irbesartan ischemia
ketoconazole ketorolac labetalol laceration lamotrigine lansoprazole laryngitis lateral levetiracetam levofloxacin levothyroxine lidocaine linagliptin liraglutide lisinopril
lithium loratadine lorazepam losartan lumbago lumbar lymphadenopathy macular malaise mammogram meclizine medial meloxicam meniscal menorrhagia metformin methocarbamol methotrexate
methylprednisolone metoclopramide metoprolol metronidazole microalbumin migraine mirtazapine molluscum montelukast mupirocin murmur myalgia myalgias myocardial myopathy naproxen
nasopharyngeal nasopharynx nausea nebulizer neoplasm nephrolithiasis neuralgia neuropathy nifedipine nitrofurantoin nitroglycerin nocturia nonproductive nontender norethindrone
nortriptyline nystagmus nystatin obstructive occipital olanzapine olmesartan omeprazole ondansetron onychomycosis ophthalmic oropharynx orthopnea orthostatic osteoarthritis
osteopenia osteoporosis otalgia otitis otorrhea oxybutynin oxycodone palpable palpation palpitations pantoprazole papilledema papule papules paresthesia paresthesias paroxetine
paroxysmal patellar patellofemoral pedal pelvic penicillin perianal periorbital peripheral peritonsillar petechiae pharyngeal pharynx phenazopyridine phenergan pioglitazone
plantar pleural pleuritic pneumonia polydipsia polyuria postnasal potassium pramipexole pravastatin prediabetes prednisolone prednisone pregabalin presyncope promethazine
propranolol prostatitis proteinuria pruritic pruritus pseudoephedrine psoriasis pulmonic purulent pyelonephritis quetiapine radiculopathy ramipril ranitidine rhinitis rhinorrhea
rhonchi rivaroxaban rizatriptan ropinirole rosacea rosuvastatin sacroiliac salmeterol scabies sciatica scoliosis seborrheic semaglutide sertraline shingles simvastatin sinusitis
sitagliptin spirometry spironolactone splenomegaly spondylosis sprain sternal strep streptococcal subconjunctival sucralfate sulfamethoxazole sumatriptan supraclavicular
suprapubic synovitis syncope systolic tachypnea tamsulosin telmisartan tendinitis tendinopathy tendonitis tenesmus terbinafine thrombocytopenia thyroiditis tinea tinnitus
tizanidine tonsillar tonsillitis topiramate torsemide tramadol trazodone tretinoin triamcinolone trimethoprim troponin tympanic tympanostomy ultrasound unremarkable urinalysis
urticaria uvula vaginitis valacyclovir valsartan varicella venlafaxine verapamil vertigo vesicle vesicular vitiligo warfarin wheezes wheezing xerosis zolpidem
`);

/** Shorthand that's standard in notes, written in lowercase. */
export const SHORTHAND = list(`
pt pts hx dx tx rx sx fx px yo yr yrs mo mos wk wks hr hrs min mins mg mcg ml kg lb lbs bpm prn bid tid qid qhs qam qpm po sl im iv sq subq inh ophth
cm mm mmhg spo approx bilat neg pos abd ext extr resp cv gi gu msk neuro psych derm ent heent rrr ctab nad wnl nkda f/u c/o s/p w/o b/l h/o r/o
hpi ros pmh psh fhx shx etoh tob vax
bbl bbls mcf mmcf boe boepd bopd psi psig swd frac fracs workover workovers flowline flowlines wellhead wellheads stuffing paraffin kcl perfs perf tubing
`);

/** Words of each trade. */
export const TRADE: Record<string, string[]> = {
  oil_gas: list(`
    api pumper pumpers swab swabbed swabbing lateral laterals choke chokes sucker downhole uphole sidetrack sidetracked casinghead roustabout roustabouts floorhand
    floorhands toolpusher operator lessee lessor royalty overriding afe afes jsa jsas hydrostatic hydrotest annulus annular packer packers mandrel separator separators
    heater-treater treater dehydrator compressor compressors gauged gauging rig rigs rigged derrick wireline slickline coiled saltwater produced condensate esp esps
    plunger polished`),
  contractor: list(`drywall soffit soffits fascia underlayment shingles flashing decking rafters joists sheathing subfloor backsplash grout caulk caulked punchlist walkthrough
    gutter gutters downspout downspouts tearoff tearout reroof reroofing stucco trim baseboard baseboards`),
  home_services: list(`hvac condenser condensers evaporator thermostat ductwork furnace refrigerant breaker breakers gfci afci plumbing pex shutoff disposal backflow`),
  auto: list(`alternator calipers rotor rotors serpentine tensioner obd diagnostics coolant transmission drivetrain cv axle axles`),
  restaurant: list(`barista baristas espresso cortado macchiato horchata chorizo barbacoa migas cafe latte lattes oat mocha frappe pastries tortillas`),
  wellness: list(`kettlebell kettlebells deadlift deadlifts massage myofascial deep-tissue cardio stretching mobility onboarding`),
  salon: list(`balayage highlights lowlights fade fades lineup keratin blowout updo shampoo pedicure manicure`),
  retail: list(`restock restocked sku skus preorder preorders`),
  clinic: [],
};

/** Everything a business's speller should accept before its own words. */
export function vocabularyFor(industry: string): string[] {
  return [...MEDICAL.filter(() => industry === "clinic"), ...SHORTHAND, ...(TRADE[industry] ?? [])];
}
