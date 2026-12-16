// Date helpers on "YYYY-MM-DD" strings (calendar dates, no time zone drift).
const pad = (n) => String(n).padStart(2, '0');
export const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

export function toUTC(iso) {
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}
export const fmt = (dt) => `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
export function addDays(iso, n) { const dt = toUTC(iso); dt.setUTCDate(dt.getUTCDate() + n); return fmt(dt); }
/** Python weekday(): Monday = 0 ... Sunday = 6 */
export const weekday = (iso) => (toUTC(iso).getUTCDay() + 6) % 7;

/** Calendar date of an ISO timestamp in a time zone (default Asia/Taipei), e.g. Jira sprint start/end. */
export function localDate(ts, timeZone = 'Asia/Taipei') {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(ts));
  const g = (t) => parts.find((x) => x.type === t).value;
  return `${g('year')}-${g('month')}-${g('day')}`;
}

/** ISO-8601 timestamp with offset in a time zone, seconds precision (like Python isoformat). */
export function nowIso(timeZone = 'Asia/Taipei', now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(now);
  const g = (t) => parts.find((x) => x.type === t).value;
  const asUTC = Date.UTC(+g('year'), +g('month') - 1, +g('day'), +g('hour'), +g('minute'), +g('second'));
  const off = Math.round((asUTC - Math.floor(now.getTime() / 1000) * 1000) / 60000);
  const sign = off >= 0 ? '+' : '-';
  const a = Math.abs(off);
  return `${g('year')}-${g('month')}-${g('day')}T${g('hour')}:${g('minute')}:${g('second')}${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

/** QA Sprint = RD end + start offset .. RD end + end offset, end rolled forward to qa_end_weekday. */
export function qaWindow(rdEnd, sch) {
  const qaStart = addDays(rdEnd, Number(sch.qa_start_offset_days ?? 1));
  let qaEnd = addDays(rdEnd, Number(sch.qa_end_offset_days ?? 7));
  const wd = String(sch.qa_end_weekday || '').trim().toLowerCase();
  if (wd) {
    const idx = WEEKDAYS.indexOf(wd);
    if (idx < 0) throw new Error(`Unknown qa_end_weekday: ${sch.qa_end_weekday}`);
    qaEnd = addDays(qaEnd, (((idx - weekday(qaEnd)) % 7) + 7) % 7);
  }
  return [qaStart, qaEnd];
}
