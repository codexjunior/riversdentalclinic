/**
 * /api/book.js
 * Creates a Google Calendar event for the requested appointment,
 * after performing a server-side double-check that the slot is still free.
 *
 * POST body (JSON):
 *   { name, phone, service, date, timeIso }
 */

const { google } = require("googleapis");

const TIMEZONE = "Africa/Accra";
const SLOT_DURATION_MINS = 60;

const SERVICES = [
  "Dental Checkup",
  "Teeth Cleaning",
  "Tooth Extraction",
  "Dental Consultation",
  "Teeth Whitening",
  "Root Canal Treatment",
  "Dental Filling",
  "Orthodontic Consultation",
];

// ─── Build Google auth client (full read+write scope) ─────────────────────────
function getAuthClient() {
  const credentials = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
  return new google.auth.GoogleAuth({
    credentials,
    scopes: ["https://www.googleapis.com/auth/calendar"],
  });
}

// ─── Validate input ───────────────────────────────────────────────────────────
function validateBody(body) {
  const { name, phone, service, date, timeIso } = body;
  if (!name || typeof name !== "string" || name.trim().length < 2)
    return "Full name is required.";
  if (!phone || phone.replace(/\s/g, "").length < 10)
    return "A valid phone number is required.";
  if (!service || !SERVICES.includes(service))
    return "Please select a valid service.";
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date))
    return "Invalid date format.";
  if (!timeIso || isNaN(new Date(timeIso).getTime()))
    return "Invalid time slot.";
  return null;
}

// ─── Server-side availability check ──────────────────────────────────────────
async function isSlotStillFree(auth, slotStartIso) {
  const calendar = google.calendar({ version: "v3", auth });

  const slotStart = new Date(slotStartIso);
  const slotEnd = new Date(slotStart.getTime() + SLOT_DURATION_MINS * 60 * 1000);

  const response = await calendar.freebusy.query({
    requestBody: {
      timeMin: slotStart.toISOString(),
      timeMax: slotEnd.toISOString(),
      timeZone: TIMEZONE,
      items: [{ id: process.env.GOOGLE_CALENDAR_ID }],
    },
  });

  const busy = response.data.calendars?.[process.env.GOOGLE_CALENDAR_ID]?.busy || [];
  return busy.length === 0;
}

// ─── Create calendar event ────────────────────────────────────────────────────
async function createCalendarEvent(auth, { name, phone, service, timeIso }) {
  const calendar = google.calendar({ version: "v3", auth });
 
  const startTime = new Date(timeIso);
  const endTime = new Date(startTime.getTime() + SLOT_DURATION_MINS * 60 * 1000);
 
  const event = {
    summary: `${service} — ${name}`,
    description: `Patient: ${name}\nPhone: ${phone}\nService: ${service}\nBooked via: Rivers Dental Clinic website`,
    location: "Rivers Dental Clinic, Tantra Street, Taifa, Accra",
    start: {
      dateTime: startTime.toISOString(),
      timeZone: TIMEZONE,
    },
    end: {
      dateTime: endTime.toISOString(),
      timeZone: TIMEZONE,
    },
    reminders: {
      useDefault: false,
      overrides: [
        { method: "email", minutes: 60 },
        { method: "popup", minutes: 30 },
      ],
    },
  };
 
  const response = await calendar.events.insert({
    calendarId: process.env.GOOGLE_CALENDAR_ID,
    requestBody: event,
  });
 
  return response.data;
}

// ─── Handler ──────────────────────────────────────────────────────────────────
module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
 
  let body;
  try {
    body = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
  } catch {
    return res.status(400).json({ error: "Invalid JSON body." });
  }
 
  const validationError = validateBody(body);
  if (validationError) return res.status(400).json({ error: validationError });
 
  const { name, phone, service, date, timeIso } = body;
 
  if (new Date(timeIso) < new Date()) {
    return res.status(400).json({ error: "Cannot book an appointment in the past." });
  }
 
  try {
    const auth = getAuthClient();
 
    const free = await isSlotStillFree(auth, timeIso);
    if (!free) {
      return res.status(409).json({
        error: "This time slot was just booked by someone else. Please choose a different time.",
      });
    }
 
    const createdEvent = await createCalendarEvent(auth, { name, phone, service, timeIso });
 
    return res.status(201).json({
      success: true,
      message: "Appointment booked successfully!",
      eventId: createdEvent.id,
      appointmentDetails: { name, phone, service, date, timeIso },
    });
  } catch (err) {
    console.error("[book] Google Calendar error:", {
      message: err.message,
      code: err.code,
      status: err.status,
      errors: err.errors,
      response: err?.response?.data,
    });
    return res.status(500).json({
      error: "Failed to create the appointment. Please call us directly on 0302 448742.",
    });
  }
};
