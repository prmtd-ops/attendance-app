import ExcelJS from 'exceljs';
import { parseRegister } from './register.js';

const PRESENT = new Set(['حاضر', 'ح']);
const ABSENT = new Set(['غائب', 'غ']);
const EXCUSED = new Set(['مجاز', 'م']);

// Arabic-Indic and Persian digits → ASCII, so file numbers compare equal.
export const digits = (s) =>
  s.replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x660).replace(/[۰-۹]/g, (d) => d.charCodeAt(0) - 0x6f0);
export const text = (cell) => digits(String(cell.text ?? '')).replace(/[\u200e\u200f]/g, '').trim();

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
  const course = base.match(/حضور المحاضرة\s+(.+?)\s*-?\s*\d{4}-\d{2}-\d{2}/)?.[1]?.trim() || null;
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

export function countStatuses(students) {
  const n = { present: 0, absent: 0, excused: 0 };
  for (const s of students) n[s.status]++;
  return n;
}
