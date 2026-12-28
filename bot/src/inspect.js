import { LoginNeeded } from './site.js';

const details = (e) => ({ error: e.message, step: e.step, status: e.status, fields: e.fields });

/** Reads every course and a few of its lectures. Errors go in the report instead of stopping it. */
export async function inspectAll(site) {
  const report = { courses: [] };
  const { courses } = report;
  try {
    report.screens = await site.screenRoutes();
  } catch (e) {
    if (e instanceof LoginNeeded) throw e;
    report.screens = details(e);
  }
  let found;
  try {
    found = await site.courses();
  } catch (e) {
    if (e instanceof LoginNeeded) throw e;
    return { ...report, ...details(e) };
  }
  for (const c of found) {
    try {
      courses.push({ course: c.name, detail: c.detail, ...(await site.inspect(c.id)) });
    } catch (e) {
      courses.push({ course: c.name, detail: c.detail, ...details(e) });
    }
  }
  return report;
}
