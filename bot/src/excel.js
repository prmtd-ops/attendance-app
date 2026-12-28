import ExcelJS from 'exceljs';
import { parseRegister } from './register.js';

const PRESENT = new Set(['حاضر', 'ح']);
const ABSENT = new Set(['غائب', 'غ']);
const EXCUSED = new Set(['مجاز', 'م']);

// Arabic-Indic and Persian digits → ASCII, so file numbers compare equal.
export const digits = (s) =>
  s.replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x660).replace(/[۰-۹]/g, (d) => d.charCodeAt(0) - 0x6f0);
export const text = (cell) => digits(String(cell.text ?? '')).replace(/[\u200e\u200f]/g, '').trim();

export const STATUS_WORD = { present: 'حاضر', absent: 'غائب', excused: 'مجاز' };

export function toStatus(word) {
  if (PRESENT.has(word)) return 'present';
  if (ABSENT.has(word)) return 'absent';
  if (EXCUSED.has(word)) return 'excused';
  return null;
}

export function validDate(s) {
  const d = new Date(`${s}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
}

/** "حضور المحاضرة <course> - 2026-12-08.xlsx" → { course, date }, null for whatever is missing. */
export function parseFilename(name) {
  const base = digits(name.normalize('NFC')).replace(/\.xlsx$/i, '').replace(/_/g, ' ');
  const found = base.match(/\d{4}-\d{2}-\d{2}/)?.[0];
  const date = found && validDate(found) ? found : null;
  const pattern = found ? /حضور المحاضرة\s+(.+?)\s*-?\s*\d{4}-\d{2}-\d{2}/ : /(?:حضور المحاضرة|سجل حضور)\s+(.+)$/;
  const course = base.match(pattern)?.[1]?.trim() || null;
  return { course, date };
}

/** Either { register: [sheet…] } for a file with a column per date, or one lecture from the site's template. */
export async function parseFile(buffer, filename = '', now = new Date()) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const register = parseRegister(wb, now);
  if (register.length) return { ...parseFilename(filename), register };
  return parseTemplate(wb, filename);
}

/** Reads the site's attendance template. Rows it can't use are reported, never guessed. */
function parseTemplate(wb, filename) {
  const ws = wb.getWorksheet('الحضور') ?? wb.worksheets[0];
  if (!ws) throw new Error('الملف ما بيه أي ورقة');

  const cols = {};
  let header = 0;
  for (let r = 1; r <= Math.min(10, ws.rowCount) && !header; r++) {
    const found = {};
    ws.getRow(r).eachCell((c, i) => (found[text(c)] = i));
    if (found['رقم الملف'] && found['الحالة']) {
      Object.assign(cols, { fileNo: found['رقم الملف'], name: found['الاسم'], status: found['الحالة'] });
      header = r;
    }
  }
  if (!header) throw new Error('ما لگيت أعمدة «رقم الملف» و«الحالة»');

  const students = [];
  const problems = [];
  const seen = new Set();
  for (let r = header + 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const fileNo = text(row.getCell(cols.fileNo));
    const name = cols.name ? text(row.getCell(cols.name)) : '';
    const word = text(row.getCell(cols.status));
    if (!fileNo && !name) continue;
    const status = toStatus(word);
    if (!fileNo) problems.push(`سطر ${r}: ${name} بدون رقم ملف`);
    else if (seen.has(fileNo)) problems.push(`سطر ${r}: رقم الملف ${fileNo} مكرر`);
    else if (!status) problems.push(`سطر ${r}: ${name || fileNo} حالته «${word || 'فارغة'}»`);
    else {
      seen.add(fileNo);
      students.push({ fileNo, name, status });
    }
  }
  return { ...parseFilename(filename), students, problems };
}

/** The template filled with a course's students, all absent like a new lecture on the site. */
export async function buildTemplate(students) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('الحضور', { views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }] });
  ws.columns = [
    { header: 'ت', width: 6 },
    { header: 'رقم الملف', width: 16, style: { numFmt: '@' } },
    { header: 'الاسم', width: 38 },
    { header: 'الحالة', width: 12 },
  ];
  ws.getRow(1).font = { bold: true };
  students.forEach((s, i) => {
    const row = ws.addRow([i + 1, s.fileNo, s.name, 'غائب']);
    row.getCell(4).dataValidation = { type: 'list', allowBlank: true, formulae: ['"حاضر,غائب,مجاز"'] };
  });
  ws.autoFilter = 'A1:D1';
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** Per student over all lectures: how many were recorded, and the absences among them. */
export function summarize(lectures) {
  const byNo = new Map();
  for (const l of lectures)
    for (const s of l.students) {
      const t = byNo.get(s.fileNo) ?? { fileNo: s.fileNo, name: s.name, total: 0, present: 0, absent: 0, excused: 0 };
      byNo.set(s.fileNo, t);
      if (!s.status) continue;
      t.total++;
      t[s.status]++;
    }
  return [...byNo.values()]
    .map((t) => ({ ...t, rate: t.total ? Math.round((t.absent / t.total) * 100) : 0 }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ar'));
}

/** One row per student, one column per lecture: the layout that parseRegister reads back. */
export async function buildRegister(lectures) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('سجل الحضور', { views: [{ rightToLeft: true, state: 'frozen', xSplit: 3, ySplit: 1 }] });
  ws.columns = [
    { header: 'التسلسل', width: 9 },
    { header: 'اسم الطالب', width: 38 },
    { header: 'الرقم الجامعي', width: 16, style: { numFmt: '@' } },
    ...lectures.map((l) => ({ header: `${l.type === 'practical' ? 'مختبر' : 'محاضرة'} ${l.date}`, width: 19 })),
    { header: 'حضور', width: 9 }, { header: 'غياب', width: 9 }, { header: 'مجاز', width: 9 }, { header: 'نسبة الغياب %', width: 14 },
  ];
  ws.getRow(1).font = { bold: true };
  const status = lectures.map((l) => new Map(l.students.map((s) => [s.fileNo, s.status])));
  summarize(lectures).forEach((s, i) => {
    const row = ws.addRow([
      i + 1, s.name, s.fileNo, ...status.map((m) => STATUS_WORD[m.get(s.fileNo)] ?? null), s.present, s.absent, s.excused, s.rate,
    ]);
    status.forEach((m, k) => {
      const cell = row.getCell(4 + k);
      cell.dataValidation = { type: 'list', allowBlank: true, formulae: ['"حاضر,غائب,مجاز"'] };
      if (m.get(s.fileNo) === 'absent') cell.font = { color: { argb: 'FFB42318' } };
    });
  });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** What writing `students` over a lecture's `record` would change: { present, absent, excused, total }. */
export function countChanges(record, students) {
  const now = new Map(record.map((s) => [s.fileNo, s.status]));
  const n = countStatuses(students.filter((s) => now.has(s.fileNo) && now.get(s.fileNo) !== s.status));
  return { ...n, total: n.present + n.absent + n.excused };
}

export const changesText = (c) =>
  c.total
    ? `تتغير حالة ${c.total} طالب: ${[[c.present, 'إلى حاضر'], [c.absent, 'إلى غائب'], [c.excused, 'إلى مجاز']]
        .filter(([n]) => n).map(([n, to]) => `${n} ${to}`).join('، ')}`
    : 'ما يتغير شي، الموقع مطابق للملف';

export function countStatuses(students) {
  const n = { present: 0, absent: 0, excused: 0 };
  for (const s of students) n[s.status]++;
  return n;
}
