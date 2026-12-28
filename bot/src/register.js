import { digits, text, toStatus } from './excel.js';

const ID = /^(رقم الملف|الرقم الجامعي)$/;
const ESTIMATED = /تقدير/;
const IRAQ_OFFSET = 3 * 3_600_000;

/** "16\12", "03/12", "2026-12-08" or a date cell → ISO date. Without a year, the nearest one to today. */
export function headerDate(value, now) {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const s = digits(String(value ?? ''));
  const iso = (y, m, d) => {
    const t = new Date(Date.UTC(y, m - 1, d));
    return t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null;
  };
  const full = s.match(/(?<!\d)(\d{4})\s*[-/\\]\s*(\d{1,2})\s*[-/\\]\s*(\d{1,2})(?!\d)/);
  if (full) return iso(+full[1], +full[2], +full[3]);
  const m = s.match(/(?<!\d)(\d{1,2})\s*[-/\\]\s*(\d{1,2})(?:\s*[-/\\]\s*(\d{4}))?(?!\d)/);
  if (!m) return null;
  if (m[3]) return iso(+m[3], +m[2], +m[1]);
  const y = now.getUTCFullYear();
  return [y - 1, y, y + 1]
    .map((year) => iso(year, +m[2], +m[1]))
    .filter(Boolean)
    .sort((a, b) => Math.abs(new Date(a) - now) - Math.abs(new Date(b) - now))[0] ?? null;
}

const headerType = (s) => (/مختبر|عملي/.test(s) ? 'practical' : /محاضر|نظري/.test(s) ? 'theory' : null);

/** Rows anywhere in the workbook that call a day estimated: [{ date, numbers }]. */
function estimateNotes(wb, now) {
  const notes = [];
  for (const ws of wb.worksheets)
    ws.eachRow((row) => {
      const cells = [];
      row.eachCell((c) => cells.push(c));
      const days = cells.filter((c) => ESTIMATED.test(text(c))).map((c) => headerDate(text(c), now)).filter(Boolean);
      const numbers = cells.map((c) => c.value).filter((v) => typeof v === 'number');
      for (const date of days) notes.push({ date, numbers });
    });
  return notes;
}

/** Sheets with a student-number column and at least one dated column. */
export function parseRegister(wb, now) {
  const notes = estimateNotes(wb, now);
  return wb.worksheets.map((ws) => readSheet(ws, notes, now)).filter(Boolean);
}

function readSheet(ws, notes, now) {
  let header = 0;
  let idCol = 0;
  let nameCol = 0;
  const columns = [];
  for (let r = 1; r <= Math.min(10, ws.rowCount) && !header; r++) {
    idCol = nameCol = 0;
    columns.length = 0;
    ws.getRow(r).eachCell((c, i) => {
      const label = text(c);
      if (ID.test(label)) idCol = i;
      else if (/^(الاسم|اسم الطالب)$/.test(label)) nameCol = i;
      else {
        const date = headerDate(c.value instanceof Date ? c.value : label, now);
        if (date) columns.push({ col: i, date, type: headerType(label), estimated: ESTIMATED.test(label) });
      }
    });
    if (idCol && columns.length) header = r;
  }
  if (!header) return null;

  const problems = [];
  const seen = new Set();
  const lectures = columns.map((c) => ({ ...c, students: [], blank: 0, unknown: 0 }));
  for (let r = header + 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const fileNo = text(row.getCell(idCol));
    const name = nameCol ? text(row.getCell(nameCol)) : '';
    if (!fileNo && !name) continue;
    if (!fileNo) problems.push(`سطر ${r}: ${name} بدون رقم`);
    else if (seen.has(fileNo)) problems.push(`سطر ${r}: الرقم ${fileNo} مكرر`);
    else {
      seen.add(fileNo);
      for (const l of lectures) {
        const word = text(row.getCell(l.col));
        const status = toStatus(word);
        if (status) l.students.push({ fileNo, name, status });
        else if (word) l.unknown++;
        else l.blank++;
      }
    }
  }
  for (const l of lectures) {
    const present = l.students.filter((s) => s.status === 'present').length;
    // A note with counts is about the column with those counts, not about another sheet's same day.
    l.estimated ||= notes.some((n) => n.date === l.date && (!n.numbers.length || n.numbers.includes(present)));
    l.uniform = l.students.length > 1 && l.students.every((s) => s.status === l.students[0].status);
    l.future = l.date > new Date(now.getTime() + IRAQ_OFFSET).toISOString().slice(0, 10);
  }
  return { name: ws.name, students: seen.size, problems, lectures };
}

/** Days that two sheets of one workbook record differently. */
export function differingDates(sheets) {
  const versions = new Map();
  for (const { lectures } of sheets)
    for (const l of lectures) {
      if (!l.students.length) continue;
      const key = `${l.date} ${l.type}`;
      const value = l.students.map((s) => s.fileNo + s.status).sort().join();
      versions.set(key, (versions.get(key) ?? new Set()).add(value));
    }
  return [...versions].filter(([, v]) => v.size > 1).map(([k]) => k.split(' ')[0]);
}
