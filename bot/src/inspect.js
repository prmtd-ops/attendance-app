/** Reads every course and a few of its lectures. Errors go in the report instead of stopping it. */
export async function inspectAll(site) {
  const courses = [];
  for (const c of await site.courses()) {
    try {
      courses.push({ course: c.name, detail: c.detail, ...(await site.inspect(c.id)) });
    } catch (e) {
      courses.push({ course: c.name, detail: c.detail, error: e.message, step: e.step, status: e.status });
    }
  }
  return { courses };
}
