// Opening hours in minutes after midnight (Accra is UTC+0)
const HOURS = { 1: [480, 1020], 2: [480, 1020], 3: [480, 1020], 4: [480, 1020], 5: [480, 1020], 6: [720, 840] };
const FIXED = ["01-01", "03-06", "05-01", "07-01", "08-04", "09-21", "12-25", "12-26", "12-31"];

function easterSunday(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const n = h + l - 7 * Math.floor((a + 11 * h + 22 * l) / 451) + 114;
  return Date.UTC(y, Math.floor(n / 31) - 1, (n % 31) + 1);
}

function isHoliday(date) {
  const days = (Date.parse(date) - easterSunday(+date.slice(0, 4))) / 864e5;
  return FIXED.includes(date.slice(5)) || [-2, -1, 0, 1].includes(days);
}

function checkSlot(date, timeIso, duration) {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(00|30):00$/.exec(String(timeIso));
  if (!m || m[1] !== date) return "Invalid time slot.";
  if (isHoliday(date)) return "The clinic is closed on public holidays.";
  const hours = HOURS[new Date(date + "T12:00:00Z").getUTCDay()];
  const start = +m[2] * 60 + +m[3];
  if (!hours || start < hours[0] || start + duration > hours[1]) return "That time is outside opening hours.";
  return null;
}

module.exports = { isHoliday, checkSlot };
