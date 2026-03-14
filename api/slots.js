/**
 * /api/slots.js
 * Returns available 30-minute appointment slots for a given date,
 * after checking the clinic's Outlook calendar via Microsoft Graph API.
 *
 * Query param: ?date=YYYY-MM-DD
 */

const { ClientSecretCredential } = require("@azure/identity");
const { Client } = require("@microsoft/microsoft-graph-client");
const {
  TokenCredentialAuthenticationProvider,
} = require("@microsoft/microsoft-graph-client/authProviders/azureTokenCredentials");

// ─── Clinic schedule ──────────────────────────────────────────────────────────
const SCHEDULE = {
  1: { open: "08:00", close: "17:00" }, // Monday
  2: { open: "08:00", close: "17:00" }, // Tuesday
  3: { open: "08:00", close: "17:00" }, // Wednesday
  4: { open: "08:00", close: "17:00" }, // Thursday
  5: { open: "08:00", close: "17:00" }, // Friday
  6: { open: "12:00", close: "16:00" }, // Saturday
  0: null, // Sunday – closed
};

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

// ─── Generate all theoretical 30-min slots for a day ─────────────────────────
function generateSlots(dateStr, dayOfWeek) {
  const hours = SCHEDULE[dayOfWeek];
  if (!hours) return []; // clinic is closed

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

// ─── Fetch busy intervals from Outlook ───────────────────────────────────────
async function fetchBusySlots(client, dateStr) {
  const start = `${dateStr}T00:00:00`;
  const end = `${dateStr}T23:59:59`;

  const events = await client
    .api(
      `/users/${process.env.OUTLOOK_USER_ID}/calendarView?startDateTime=${start}&endDateTime=${end}&$select=start,end`
    )
    .header("Prefer", `outlook.timezone="${TIMEZONE}"`)
    .get();

  return (events.value || []).map((e) => ({
    start: e.start.dateTime,
    end: e.end.dateTime,
  }));
}

// ─── Check overlap ────────────────────────────────────────────────────────────
function isSlotBusy(slotStart, busyIntervals) {
  const slotStartMs = new Date(slotStart).getTime();
  const slotEndMs = slotStartMs + SLOT_DURATION_MINS * 60 * 1000;

  return busyIntervals.some((interval) => {
    const busyStart = new Date(interval.start).getTime();
    const busyEnd = new Date(interval.end).getTime();
    // Overlaps if slot starts before busy ends AND slot ends after busy starts
    return slotStartMs < busyEnd && slotEndMs > busyStart;
  });
}

// ─── Helper: format slot for display ─────────────────────────────────────────
function formatSlot(isoStr) {
  const date = new Date(isoStr);
  // Use Accra timezone for display
  return new Intl.DateTimeFormat("en-GH", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
    timeZone: TIMEZONE,
  }).format(date);
}

// ─── Handler ──────────────────────────────────────────────────────────────────
module.exports = async function handler(req, res) {
  // CORS
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  if (req.method === "OPTIONS") return res.status(200).end();

  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const { date } = req.query;

  // Validate date format
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ error: "Invalid or missing date parameter (YYYY-MM-DD)" });
  }

  // Reject past dates
  const today = new Date().toLocaleDateString("en-CA", { timeZone: TIMEZONE });
  if (date < today) {
    return res.status(400).json({ error: "Cannot book appointments in the past" });
  }

  // Get day-of-week in Accra timezone
  const localDate = new Date(`${date}T12:00:00`); // noon avoids DST edge cases
  const dayOfWeek = new Intl.DateTimeFormat("en-GH", {
    weekday: "short",
    timeZone: TIMEZONE,
  })
    .formatToParts(localDate)
    .find((p) => p.type === "weekday")?.value;

  const dayMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const dow = dayMap[dayOfWeek];

  if (SCHEDULE[dow] === null) {
    return res.status(200).json({ slots: [], message: "Clinic is closed on Sundays." });
  }

  try {
    const client = getGraphClient();
    const allSlots = generateSlots(date, dow);
    const busyIntervals = await fetchBusySlots(client, date);

    const slots = allSlots.map((iso) => ({
      iso,
      label: formatSlot(iso),
      available: !isSlotBusy(iso, busyIntervals),
    }));

    return res.status(200).json({ slots });
  } catch (err) {
    // Read the full error body if it's a ReadableStream
    let errBody = err.body;
    if (errBody && typeof errBody.getReader === "function") {
      try {
        const reader = errBody.getReader();
        const chunks = [];
        let done = false;
        while (!done) {
          const { value, done: d } = await reader.read();
          if (value) chunks.push(new TextDecoder().decode(value));
          done = d;
        }
        errBody = chunks.join("");
      } catch (_) {}
    }
    console.error("[slots] Graph API error:", {
      statusCode: err.statusCode,
      code: err.code,
      message: err.message,
      body: errBody,
    });
    return res.status(500).json({ error: "Failed to fetch calendar availability. Please try again." });
  }
};
