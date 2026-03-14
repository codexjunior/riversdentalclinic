/**
 * /api/book.js
 * Creates an Outlook calendar event for the requested appointment,
 * after performing a server-side double-check that the slot is still free.
 *
 * POST body (JSON):
 *   { name, email, service, date, timeIso }
 */

const { ClientSecretCredential } = require("@azure/identity");
const { Client } = require("@microsoft/microsoft-graph-client");
const {
  TokenCredentialAuthenticationProvider,
} = require("@microsoft/microsoft-graph-client/authProviders/azureTokenCredentials");

const TIMEZONE = "Africa/Accra";
const SLOT_DURATION_MINS = 30;

// ─── Build Graph client ───────────────────────────────────────────────────────
function getGraphClient() {
  const credential = new ClientSecretCredential(
    process.env.AZURE_TENANT_ID,
    process.env.AZURE_CLIENT_ID,
    process.env.AZURE_CLIENT_SECRET
  );
  const authProvider = new TokenCredentialAuthenticationProvider(credential, {
    scopes: ["https://graph.microsoft.com/.default"],
  });
  return Client.initWithMiddleware({ authProvider });
}

// ─── Validate input ───────────────────────────────────────────────────────────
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

function validateBody(body) {
  const { name, email, service, date, timeIso } = body;
  if (!name || typeof name !== "string" || name.trim().length < 2)
    return "Full name is required.";
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    return "A valid email address is required.";
  if (!service || !SERVICES.includes(service))
    return "Please select a valid service.";
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date))
    return "Invalid date format.";
  if (!timeIso || isNaN(new Date(timeIso).getTime()))
    return "Invalid time slot.";
  return null;
}

// ─── Server-side availability check ─────────────────────────────────────────
async function isSlotStillFree(client, slotStartIso) {
  const slotStart = new Date(slotStartIso);
  const slotEnd = new Date(slotStart.getTime() + SLOT_DURATION_MINS * 60 * 1000);

  const startStr = slotStart.toISOString().replace(".000", "");
  const endStr = slotEnd.toISOString().replace(".000", "");

  const existing = await client
    .api(
      `/users/${process.env.OUTLOOK_USER_ID}/calendarView?startDateTime=${startStr}&endDateTime=${endStr}&$select=id`
    )
    .header("Prefer", `outlook.timezone="${TIMEZONE}"`)
    .get();

  return existing.value.length === 0;
}

// ─── Format datetime for Graph API ───────────────────────────────────────────
function toGraphDateTime(isoStr) {
  // Graph expects "YYYY-MM-DDTHH:mm:ss" without Z, paired with a timeZone field
  return isoStr.replace("Z", "").split(".")[0];
}

// ─── Create the calendar event ────────────────────────────────────────────────
async function createCalendarEvent(client, { name, email, service, timeIso }) {
  const startDT = new Date(timeIso);
  const endDT = new Date(startDT.getTime() + SLOT_DURATION_MINS * 60 * 1000);

  const event = {
    subject: `${service} — ${name}`,
    body: {
      contentType: "HTML",
      content: `
        <p><strong>Patient:</strong> ${name}</p>
        <p><strong>Email:</strong> ${email}</p>
        <p><strong>Service:</strong> ${service}</p>
        <p><strong>Booked via:</strong> Rivers Dental Clinic website</p>
      `,
    },
    start: {
      dateTime: toGraphDateTime(startDT.toISOString()),
      timeZone: TIMEZONE,
    },
    end: {
      dateTime: toGraphDateTime(endDT.toISOString()),
      timeZone: TIMEZONE,
    },
    attendees: [
      {
        emailAddress: { address: email, name },
        type: "required",
      },
    ],
    location: {
      displayName: "Rivers Dental Clinic, Tantra Street, Taifa, Accra",
    },
    isReminderOn: true,
    reminderMinutesBeforeStart: 60,
  };

  return client
    .api(`/users/${process.env.OUTLOOK_USER_ID}/calendar/events`)
    .post(event);
}

// ─── Handler ──────────────────────────────────────────────────────────────────
module.exports = async function handler(req, res) {
  // CORS
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.status(200).end();

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  // Parse body
  let body;
  try {
    body = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
  } catch {
    return res.status(400).json({ error: "Invalid JSON body." });
  }

  // Validate
  const validationError = validateBody(body);
  if (validationError) {
    return res.status(400).json({ error: validationError });
  }

  const { name, email, service, date, timeIso } = body;

  // Reject past times
  if (new Date(timeIso) < new Date()) {
    return res.status(400).json({ error: "Cannot book an appointment in the past." });
  }

  try {
    const client = getGraphClient();

    // Double-check slot availability (race condition guard)
    const free = await isSlotStillFree(client, timeIso);
    if (!free) {
      return res.status(409).json({
        error: "This time slot was just booked by someone else. Please choose a different time.",
      });
    }

    // Create the event
    const createdEvent = await createCalendarEvent(client, { name, email, service, timeIso });

    return res.status(201).json({
      success: true,
      message: "Appointment booked successfully!",
      eventId: createdEvent.id,
      appointmentDetails: {
        name,
        email,
        service,
        date,
        timeIso,
      },
    });
  } catch (err) {
    console.error("[book] Graph API error:", err);
    return res.status(500).json({
      error: "Failed to create the appointment. Please call us directly on 0302 448742.",
    });
  }
};
