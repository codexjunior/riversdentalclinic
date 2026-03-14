/**
 * /api/slots.js
 * Returns available 30-minute appointment slots for a given date,
 * after checking Google Calendar for existing events.
 *
 * Query param: ?date=YYYY-MM-DD
 */

const { google } = require("googleapis");

// ─── Clinic schedule ──────────────────────────────────────────────────────────
const SCHEDULE = {
  1: { open: "09:00", close: "17:00" }, // Monday
  2: { open: "09:00", close: "17:00" }, // Tuesday
  3: { open: "09:00", close: "17:00" }, // Wednesday
  4: { open: "09:00", close: "17:00" }, // Thursday
  5: { open: "09:00", close: "17:00" }, // Friday
  6: { open: "12:00", close: "16:00" }, // Saturday
  0: null,                               // Sunday – closed
};

const TIMEZONE = "Africa/Accra";
const SLOT_DURATION_MINS = 60;

// ─── Build Google auth client ─────────────────────────────────────────────────
function getAuthClient() {
  const credentials = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
  return new google.auth.GoogleAuth({
    credentials,
    scopes: ["https://www.googleapis.com/auth/calendar.readonly"],
  });
}

// ─── Generate all 30-min slots for a day ─────────────────────────────────────
function generateSlots(dateStr, dayOfWeek) {
  const hours = SCHEDULE[dayOfWeek];
  if (!hours) return [];

  const slots = [];
  const [openH, openM] = hours.open.split(":").map(Number);
  const [closeH, closeM] = hours.close.split(":").map(Number);

  let cursor = openH * 60 + openM;
  const end = closeH * 60 + closeM;

  while (cursor + SLOT_DURATION_MINS <= end) {
    const hh = String(Math.floor(cursor / 60)).padStart(2, "0");
    const mm = String(cursor % 60).padStart(2, "0");
    slots.push(`${dateStr}T${hh}:${mm}:00`);
    cursor += SLOT_DURATION_MINS;
  }
  return slots;
}

// ─── Fetch busy intervals from Google Calendar ────────────────────────────────
async function fetchBusySlots(auth, dateStr) {
  const calendar = google.calendar({ version: "v3", auth });

  const timeMin = new Date(`${dateStr}T00:00:00`).toISOString();
  const timeMax = new Date(`${dateStr}T23:59:59`).toISOString();

  const response = await calendar.freebusy.query({
    requestBody: {
      timeMin,
      timeMax,
      timeZone: TIMEZONE,
      items: [{ id: process.env.GOOGLE_CALENDAR_ID }],
    },
  });

  const busy = response.data.calendars?.[process.env.GOOGLE_CALENDAR_ID]?.busy || [];
  return busy.map((b) => ({ start: b.start, end: b.end }));
}

// ─── Check overlap ────────────────────────────────────────────────────────────
function isSlotBusy(slotStart, busyIntervals) {
  const slotStartMs = new Date(slotStart).getTime();
  const slotEndMs = slotStartMs + SLOT_DURATION_MINS * 60 * 1000;

  return busyIntervals.some((interval) => {
    const busyStart = new Date(interval.start).getTime();
    const busyEnd = new Date(interval.end).getTime();
    return slotStartMs < busyEnd && slotEndMs > busyStart;
  });
}

// ─── Format slot for display ──────────────────────────────────────────────────
function formatSlot(isoStr) {
  return new Intl.DateTimeFormat("en-GH", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
    timeZone: TIMEZONE,
  }).format(new Date(isoStr));
}

// ─── Handler ──────────────────────────────────────────────────────────────────
module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });

  const { date } = req.query;

  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ error: "Invalid or missing date parameter (YYYY-MM-DD)" });
  }

  const today = new Date().toLocaleDateString("en-CA", { timeZone: TIMEZONE });
  if (date < today) {
    return res.status(400).json({ error: "Cannot book appointments in the past" });
  }

  const dow = new Date(`${date}T12:00:00`).getDay();

  if (SCHEDULE[dow] === null) {
    return res.status(200).json({ slots: [], message: "Clinic is closed on Sundays." });
  }

  try {
    const auth = getAuthClient();
    const allSlots = generateSlots(date, dow);
    const busyIntervals = await fetchBusySlots(auth, date);

    const slots = allSlots.map((iso) => ({
      iso,
      label: formatSlot(iso),
      available: !isSlotBusy(iso, busyIntervals),
    }));

    return res.status(200).json({ slots });
  } catch (err) {
    console.error("[slots] Google Calendar error:", err.message || err);
    return res.status(500).json({ error: "Failed to fetch calendar availability. Please try again." });
  }
};
