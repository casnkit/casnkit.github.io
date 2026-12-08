/* CASNKit: which SKB group of an agency applies to a given formation.
 *
 * The source page (skb.py) lists an agency's SKB per group of positions with a free-text label, e.g.
 * "Polisi Kehutanan Ahli Pertama" or "Jabatan di luar bidang kehutanan". The rules below recognise each group
 * by its label and say which formations belong to it. Rules marked `rest` catch every formation that no other
 * group of the agency claimed.
 *
 * Safety net: if an agency has several groups and any group label is not recognised (the source reworded it or
 * added a group), the agency is treated as unmapped and the UI lists all its groups instead of guessing.
 */
'use strict';

const SKB_RULES = (() => {
  const job = (re) => (r) => re.test(r.nama_jabatan || '');
  const HIGH_EDU = /S-1|S-2|S-3|Diploma IV|Profesi/i;
  const LOW_EDU = /Diploma III|Diploma II\b|Diploma I\b|SLTA|SMA|SMK/i;
  const SHIP_CREW = /kapal kelas|^masinis|^kelasi|^nakhoda|^mualim|^juru (mudi|minyak|masak)/i;
  // Label regexes: `rest` groups are listed first because their labels often name the other groups too
  // ("Jabatan selain dosen dan guru"); matching uses `rest` groups last.
  return {
    kemdiktisaintek: [
      { label: /selain/i, rest: true },
      { label: /dosen/i, test: job(/^dosen\b/i) },
      { label: /guru/i, test: job(/^guru\b/i) },
    ],
    kemendikdasmen: [
      { label: /selain/i, rest: true },
      { label: /guru/i, test: job(/^guru\b/i) },
    ],
    kemenkes: [
      { label: /selain/i, rest: true },
      { label: /dokter/i, test: job(/^dokter\b/i) }, // dokter, dokter gigi, dokter pendidik klinis, subspesialis
    ],
    kemenhut: [
      { label: /di luar|selain|lainnya/i, rest: true },
      { label: /polisi kehutanan ahli pertama/i, test: job(/^polisi kehutanan ahli pertama/i) },
      { label: /polisi kehutanan (terampil|pemula)/i, test: job(/^polisi kehutanan (terampil|pemula)/i) },
      { label: /manggala agni/i, test: job(/^manggala agni/i) },
      { label: /pengendali ekosistem|penyuluh kehutanan|satwa/i,
        test: job(/^(pengendali ekosistem hutan|penyuluh kehutanan|pelatih dan perawat satwa liar)/i) },
    ],
    ma: [
      { label: /selain/i, rest: true },
      { label: /analis perkara|calon hakim/i, test: job(/^(analis perkara peradilan|calon hakim)/i) },
      { label: /pengadministrasi perkantoran|pengamanan persidangan/i,
        test: job(/^(pengadministrasi perkantoran|petugas pengamanan persidangan)/i) },
    ],
    kkp: [
      // "Selain awak kapal, ..." must be recognised before the plain "Awak kapal" group.
      { label: /selain awak kapal.*(s-?2|s-?1|d-?iv|profesi)/i,
        test: (r) => !SHIP_CREW.test(r.nama_jabatan || '') && HIGH_EDU.test(r.group_pendidikan || '') && !LOW_EDU.test(r.group_pendidikan || '') },
      { label: /selain awak kapal.*(d-?iii|sma|smk|slta)/i,
        test: (r) => !SHIP_CREW.test(r.nama_jabatan || '') && LOW_EDU.test(r.group_pendidikan || '') && !HIGH_EDU.test(r.group_pendidikan || '') },
      { label: /awak kapal/i, test: job(SHIP_CREW) },
    ],
    kemenimipas: [
      { label: /lainnya|selain/i, rest: true },
      { label: /pemeriksa keimigrasian|pengaman pemasyarakatan/i,
        test: job(/^(pemeriksa keimigrasian pemula|pengaman pemasyarakatan pemula)/i) },
      { label: /pranata komputer|widyaiswara/i, test: job(/^(pranata komputer|widyaiswara)/i) },
    ],
    kemlu: [
      { label: /fungsional lain|pelaksana|selain/i, rest: true },
      { label: /diplomat|kanselerai|informasi diplomatik/i,
        test: job(/^(diplomat|penata kanselerai|pranata informasi diplomatik)/i) },
    ],
  };
})();

/** Attach the matching rule to each group of the agency, or return null when the agency cannot be mapped. */
function skbPlan(agency) {
  const groups = agency.groups || [];
  if (groups.length <= 1) return { groups, rules: groups.map(() => ({ rest: true })) };
  const rules = SKB_RULES[agency.slug];
  if (!rules) return null;
  const used = new Set();
  const picked = [];
  for (const g of groups) {
    const i = rules.findIndex((rule, idx) => !used.has(idx) && rule.label.test(g.label || ''));
    if (i < 0) return null; // unknown or reworded group: do not guess
    used.add(i);
    picked.push(rules[i]);
  }
  return { groups, rules: picked };
}

/**
 * The SKB group for one formation: { group, index } when it can be decided, { group: null } when the agency has
 * several groups and the formation fits none (or the agency's groups are not mapped).
 */
function skbGroupFor(agency, row) {
  const plan = skbPlan(agency);
  if (!plan) return { group: null, index: -1 };
  const { groups, rules } = plan;
  for (let i = 0; i < groups.length; i += 1) {
    if (!rules[i].rest && rules[i].test(row)) return { group: groups[i], index: i };
  }
  const rest = rules.findIndex((r) => r.rest);
  return rest >= 0 ? { group: groups[rest], index: rest } : { group: null, index: -1 };
}

/* English names for the most common SKB components and schedule stages. Anything not listed (and all notes)
 * stays in Indonesian, the language of the source documents. Keys are lower-case. */
const SKB_GLOSSARY_EN = {
  'cat bkn': 'CAT BKN (computer-based test)',
  wawancara: 'Interview',
  'wawancara pengguna': 'Interview with the hiring unit',
  'wawancara substansi': 'Subject-matter interview',
  'wawancara moderasi beragama': 'Interview on religious moderation',
  psikotes: 'Psychological test',
  'tes psikologi': 'Psychological test',
  'psikologi lanjutan': 'Advanced psychological test',
  'psikologi polri': 'Police psychological test',
  psikiatri: 'Psychiatric test',
  kesamaptaan: 'Physical fitness',
  'fisik dan kesamaptaan': 'Physical fitness',
  'kesegaran jasmani': 'Physical fitness',
  'tes kesehatan': 'Health test',
  'tes kesehatan fisik dan jiwa': 'Physical and mental health test',
  'praktik kerja': 'Work practical',
  'praktik mengajar': 'Teaching practical',
  'praktik mengajar (microteaching)': 'Teaching practical (microteaching)',
  portofolio: 'Portfolio',
  'sertifikat kompetensi': 'Competency certificate',
  'kemampuan bahasa inggris': 'English proficiency',
  'bahasa asing': 'Foreign language',
  'tes esai': 'Essay test',
  'esai dan wawancara substansi': 'Essay and subject-matter interview',
  'tes iq': 'IQ test',
  'potensi dan kepribadian': 'Aptitude and personality',
  'potensi akademik tertulis': 'Written academic aptitude',
  'seleksi potensi': 'Aptitude test',
  'pengumuman seleksi': 'Selection announcement',
  pendaftaran: 'Registration',
  'hasil administrasi': 'Administrative screening results',
  'pelaksanaan skd': 'SKD (basic competency test)',
  'hasil skd': 'SKD results',
  'pilih lokasi skb cat': 'Choose the SKB CAT location',
  'pelaksanaan skb (cat)': 'SKB (CAT)',
  'skb non-cat': 'SKB non-CAT tests',
  'pengumuman hasil cpns': 'Final CPNS results',
};
