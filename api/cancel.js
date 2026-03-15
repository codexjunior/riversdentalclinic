/**
 * /api/cancel.js
 * Handles appointment cancellation via a signed link.
 *
 * GET ?eventId=xxx&sig=yyy
 * Verifies the HMAC signature, checks the appointment hasn't passed,
 * deletes the event from Google Calendar, and returns a confirmation page.
 */

const { google } = require("googleapis");
const crypto = require("crypto");

const TIMEZONE = "Africa/Accra";
const CLINIC_NAME = "Rivers Dental Clinic";
const CLINIC_PHONE = "0302 448742";

// ─── Google auth ──────────────────────────────────────────────────────────────
function getAuthClient() {
  const credentials = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
  return new google.auth.GoogleAuth({
    credentials,
    scopes: ["https://www.googleapis.com/auth/calendar.events"],
  });
}

// ─── HMAC signature verification ─────────────────────────────────────────────
function verifySignature(eventId, sig) {
  const expected = crypto
    .createHmac("sha256", process.env.CANCEL_SECRET)
    .update(eventId)
    .digest("hex");
  try {
    return crypto.timingSafeEqual(Buffer.from(sig, "hex"), Buffer.from(expected, "hex"));
  } catch {
    return false;
  }
}

// ─── HTML pages ───────────────────────────────────────────────────────────────
function renderPage({ success, title, message, submessage }) {
  const iconColor = success ? "#00A9A5" : "#e05252";
  const icon = success
    ? `<svg viewBox="0 0 24 24" fill="none" stroke="${iconColor}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" width="52" height="52"><circle cx="12" cy="12" r="10"/><polyline points="9 12 11 14 15 10"/></svg>`
    : `<svg viewBox="0 0 24 24" fill="none" stroke="${iconColor}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" width="52" height="52"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title} — ${CLINIC_NAME}</title>
  <link href="https://fonts.googleapis.com/css2?family=Libre+Baskerville:wght@400;700&family=Inter:wght@300;400;500;600&display=swap" rel="stylesheet">
  <style>
    *,*::before,*::after{margin:0;padding:0;box-sizing:border-box}
    body{font-family:'Inter',sans-serif;background:#F2F6F9;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:2rem}
    .card{background:white;border-radius:24px;padding:3rem 2.5rem;max-width:480px;width:100%;text-align:center;box-shadow:0 8px 40px rgba(10,58,99,0.1)}
    .icon{margin-bottom:1.5rem}
    .eyebrow{font-size:0.65rem;letter-spacing:0.25em;text-transform:uppercase;color:#00A9A5;font-weight:600;margin-bottom:0.75rem}
    h1{font-family:'Libre Baskerville',serif;font-size:1.6rem;color:#0A3A63;margin-bottom:1rem;line-height:1.25}
    .message{font-size:0.92rem;color:#6B7A8D;line-height:1.75;margin-bottom:1.75rem}
    .sub{font-size:0.82rem;color:#6B7A8D;padding:1rem 1.25rem;background:#F2F6F9;border-radius:12px;border:1px solid #D8E8F0;line-height:1.7}
    .sub a{color:#0A3A63;font-weight:600;text-decoration:none}
    .back{display:inline-flex;align-items:center;gap:0.5rem;margin-top:1.75rem;background:#0A3A63;color:white;padding:0.8rem 1.75rem;border-radius:100px;font-size:0.85rem;font-weight:600;text-decoration:none;transition:background 0.2s}
    .back:hover{background:#00A9A5}
  </style>
</head>
<body>
  <div class="card">
    <div class="icon">${icon}</div>
    <p class="eyebrow">${CLINIC_NAME}</p>
    <h1>${title}</h1>
    <p class="message">${message}</p>
    <div class="sub">${submessage}</div>
    <a href="/" class="back">← Back to Website</a>
  </div>
</body>
</html>`;
}

// ─── Handler ──────────────────────────────────────────────────────────────────
module.exports = async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).end();

  const { eventId, sig } = req.query;

  // Missing params
  if (!eventId || !sig) {
    return res.status(400).send(renderPage({
      success: false,
      title: "Invalid Link",
      message: "This cancellation link is incomplete or has been tampered with.",
      submessage: `To cancel your appointment please call us at <a href="tel:${CLINIC_PHONE.replace(/\s/g,"")}">📞 ${CLINIC_PHONE}</a>`,
    }));
  }

  // Verify signature
  if (!verifySignature(eventId, sig)) {
    return res.status(403).send(renderPage({
      success: false,
      title: "Invalid Link",
      message: "This cancellation link is not valid or may have already been used.",
      submessage: `To cancel your appointment please call us at <a href="tel:${CLINIC_PHONE.replace(/\s/g,"")}">📞 ${CLINIC_PHONE}</a>`,
    }));
  }

  try {
    const auth = getAuthClient();
    const calendar = google.calendar({ version: "v3", auth });

    // Fetch the event first to check it exists and hasn't passed
    let event;
    try {
      const response = await calendar.events.get({
        calendarId: process.env.GOOGLE_CALENDAR_ID,
        eventId,
      });
      event = response.data;
    } catch (err) {
      // Event not found — already cancelled or deleted
      return res.status(200).send(renderPage({
        success: false,
        title: "Already Cancelled",
        message: "This appointment has already been cancelled or could not be found.",
        submessage: `To book a new appointment visit our website or call <a href="tel:${CLINIC_PHONE.replace(/\s/g,"")}">📞 ${CLINIC_PHONE}</a>`,
      }));
    }

    // Check appointment hasn't already passed
    const appointmentStart = new Date(event.start.dateTime || event.start.date);
    if (appointmentStart < new Date()) {
      return res.status(200).send(renderPage({
        success: false,
        title: "Appointment Has Passed",
        message: "This appointment has already taken place and can no longer be cancelled.",
        submessage: `To book a new appointment visit our website or call <a href="tel:${CLINIC_PHONE.replace(/\s/g,"")}">📞 ${CLINIC_PHONE}</a>`,
      }));
    }

    // Delete the event
    await calendar.events.delete({
      calendarId: process.env.GOOGLE_CALENDAR_ID,
      eventId,
    });

    // Format appointment time for the confirmation page
    const apptDate = appointmentStart.toLocaleDateString("en-GH", {
      weekday: "long", year: "numeric", month: "long", day: "numeric",
      timeZone: TIMEZONE,
    });
    const apptTime = appointmentStart.toLocaleTimeString("en-GH", {
      hour: "2-digit", minute: "2-digit", hour12: true,
      timeZone: TIMEZONE,
    });

    return res.status(200).send(renderPage({
      success: true,
      title: "Appointment Cancelled",
      message: `Your appointment on <strong>${apptDate}</strong> at <strong>${apptTime}</strong> has been successfully cancelled.`,
      submessage: `We hope to see you soon. To book a new appointment visit our website or call <a href="tel:${CLINIC_PHONE.replace(/\s/g,"")}">📞 ${CLINIC_PHONE}</a>`,
    }));

  } catch (err) {
    console.error("[cancel] Error:", err.message);
    return res.status(500).send(renderPage({
      success: false,
      title: "Something Went Wrong",
      message: "We were unable to process your cancellation at this time.",
      submessage: `Please call us to cancel your appointment: <a href="tel:${CLINIC_PHONE.replace(/\s/g,"")}">📞 ${CLINIC_PHONE}</a>`,
    }));
  }
};
