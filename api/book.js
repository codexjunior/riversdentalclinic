/**
 * /api/book.js
 * Creates a Google Calendar event and sends a confirmation email via Gmail + nodemailer.
 *
 * POST body (JSON):
 *   { name, phone, email, service, date, timeIso }
 */

const { google } = require("googleapis");
const nodemailer = require("nodemailer");
const crypto = require("crypto");
const { checkSlot } = require("../lib/clinic");

const TIMEZONE = "Africa/Accra";
const SLOT_DURATION_MINS = 60;
const CLINIC_PHONE = "0302 448742";
const CLINIC_NAME = "Rivers Dental Clinic";
const CLINIC_ADDRESS = "Tantra Street, Taifa, Accra (Opposite GOIL Filling Station)";
const CLINIC_EMAIL = "riversdentalghana@gmail.com";

// ─── Service durations (minutes) ─────────────────────────────────────────────
const SERVICE_DURATIONS = {
  "Dental Consultation":    30,
  "Teeth Cleaning":         45,
  "Dental Implant Consultation":       120,
  "Veneers Consultation":     120,
  "Gum Treatment":          90,
  "Full Mouth Restoration": 180,
  "Braces Consultation":    60,
  "Other":                  30,
};

function getServiceDuration(service) {
  return SERVICE_DURATIONS[service] || 60;
}

// ─── Generate signed cancel link ──────────────────────────────────────────────
function generateCancelLink(eventId) {
  const sig = crypto
    .createHmac("sha256", process.env.CANCEL_SECRET)
    .update(eventId)
    .digest("hex");
  const base = process.env.SITE_URL || "https://riversdentalclinic.vercel.app";
  return `${base}/api/cancel?eventId=${eventId}&sig=${sig}`;
}

const SERVICES = [
  "Dental Consultation",
  "Teeth Cleaning",
  "Dental Implant Consultation",
  "Veneers Consultation",
  "Gum Treatment",
  "Full Mouth Restoration",
  "Braces Consultation",
  "Other",
];

// ─── Google Calendar auth ─────────────────────────────────────────────────────
function getAuthClient() {
  const credentials = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
  return new google.auth.GoogleAuth({
    credentials,
    scopes: ["https://www.googleapis.com/auth/calendar"],
  });
}

// ─── Nodemailer Gmail transporter ─────────────────────────────────────────────
function getMailTransporter() {
  return nodemailer.createTransport({
    service: "gmail",
    auth: {
      user: process.env.GMAIL_USER,       // your Gmail address
      pass: process.env.GMAIL_APP_PASSWORD, // your Gmail App Password
    },
  });
}

// ─── Validate input ───────────────────────────────────────────────────────────
function validateBody(body) {
  const { name, phone, email, service, date, timeIso } = body;
  if (typeof name !== "string" || !/^[\p{L}\p{M} .'’-]{2,60}$/u.test(name.trim()) || /\.\p{L}{2,}/u.test(name))
    return "Full name is required.";
  if (typeof phone !== "string" || !/^\+?[\d ()-]{7,20}$/.test(phone.trim()))
    return "A valid phone number is required.";
  if (typeof email !== "string" || email.length > 254 || !/^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/.test(email))
    return "A valid email address is required.";
  if (!service || !SERVICES.includes(service))
    return "Please select a valid service.";
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date))
    return "Invalid date format.";
  if (!timeIso || isNaN(new Date(timeIso).getTime()))
    return "Invalid time slot.";
  const slotError = checkSlot(date, timeIso, getServiceDuration(service));
  if (slotError) return slotError;
  return null;
}

// ─── Slot availability check ──────────────────────────────────────────────────
async function isSlotStillFree(auth, slotStartIso, serviceDuration) {
  const calendar = google.calendar({ version: "v3", auth });
  const isoUtc = slotStartIso.endsWith("Z") ? slotStartIso : slotStartIso + "Z";
  const slotStart = new Date(isoUtc);
  const slotEnd = new Date(slotStart.getTime() + serviceDuration * 60 * 1000);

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
async function createCalendarEvent(auth, { name, phone, email, service, timeIso }) {
  const calendar = google.calendar({ version: "v3", auth });
  // Ensure timeIso is treated as UTC (Accra is UTC+0 so no conversion needed)
  const isoUtc = timeIso.endsWith("Z") ? timeIso : timeIso + "Z";
  const startTime = new Date(isoUtc);
  const serviceDuration = getServiceDuration(service);
  const endTime = new Date(startTime.getTime() + serviceDuration * 60 * 1000);

  const event = {
    summary: `${name} — ${service}`,
    description: `Patient: ${name}\nService: ${service}\nEmail: ${email}\nPhone: ${phone}\nBooked via: Rivers Dental Clinic website`,
    location: CLINIC_ADDRESS,
    start: { dateTime: startTime.toISOString(), timeZone: TIMEZONE },
    end: { dateTime: endTime.toISOString(), timeZone: TIMEZONE },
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

// ─── Format date/time for email ───────────────────────────────────────────────
function formatDateTime(timeIso) {
  const date = new Date(timeIso);
  const dateStr = date.toLocaleDateString("en-GH", {
    weekday: "long", year: "numeric", month: "long", day: "numeric",
    timeZone: TIMEZONE,
  });
  const timeStr = date.toLocaleTimeString("en-GH", {
    hour: "2-digit", minute: "2-digit", hour12: true,
    timeZone: TIMEZONE,
  });
  return { dateStr, timeStr };
}

// ─── Send confirmation email via Gmail ────────────────────────────────────────
async function sendConfirmationEmail({ name, phone, email, service, timeIso, cancelLink }) {
  const transporter = getMailTransporter();
  const { dateStr, timeStr } = formatDateTime(timeIso);

  await transporter.sendMail({
    from: `"${CLINIC_NAME}" <${process.env.GMAIL_USER}>`,
    to: email,
    subject: `Appointment Confirmed — ${service} on ${dateStr}`,
    html: `
<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f2f6f9;font-family:'Helvetica Neue',Arial,sans-serif">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f2f6f9;padding:40px 16px">
    <tr><td align="center">
      <table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:20px;overflow:hidden;box-shadow:0 4px 24px rgba(10,58,99,0.08)">

        <!-- Header -->
        <tr>
          <td style="background:#0A3A63;padding:32px 40px;text-align:center">
            <p style="margin:0 0 4px;font-size:11px;letter-spacing:0.2em;text-transform:uppercase;color:#4DA6FF;font-weight:600">Rivers Dental Clinic</p>
            <h1 style="margin:0;font-size:22px;font-weight:700;color:#ffffff">Appointment Confirmed ✓</h1>
          </td>
        </tr>

        <!-- Greeting -->
        <tr>
          <td style="padding:32px 40px 0">
            <p style="margin:0;font-size:15px;color:#1A2B3C;line-height:1.6">
              Hi <strong>${name}</strong>,<br>
              Your appointment has been successfully booked. Here are your appointment details:
            </p>
          </td>
        </tr>

        <!-- Ticket -->
        <tr>
          <td style="padding:24px 40px">
            <table width="100%" cellpadding="0" cellspacing="0" style="background:#F2F6F9;border-radius:14px;overflow:hidden;border:1px solid #D8E8F0">
              <tr>
                <td style="padding:20px 24px;border-bottom:1px solid #D8E8F0">
                  <p style="margin:0 0 2px;font-size:10px;font-weight:600;letter-spacing:0.15em;text-transform:uppercase;color:#6B7A8D">Service</p>
                  <p style="margin:0;font-size:16px;font-weight:700;color:#0A3A63">${service}</p>
                </td>
              </tr>
              <tr>
                <td style="padding:20px 24px;border-bottom:1px solid #D8E8F0">
                  <p style="margin:0 0 2px;font-size:10px;font-weight:600;letter-spacing:0.15em;text-transform:uppercase;color:#6B7A8D">Date</p>
                  <p style="margin:0;font-size:16px;font-weight:700;color:#0A3A63">${dateStr}</p>
                </td>
              </tr>
              <tr>
                <td style="padding:20px 24px;border-bottom:1px solid #D8E8F0">
                  <p style="margin:0 0 2px;font-size:10px;font-weight:600;letter-spacing:0.15em;text-transform:uppercase;color:#6B7A8D">Time</p>
                  <p style="margin:0;font-size:16px;font-weight:700;color:#0A3A63">${timeStr}</p>
                </td>
              </tr>
              <tr>
                <td style="padding:20px 24px;border-bottom:1px solid #D8E8F0">
                  <p style="margin:0 0 2px;font-size:10px;font-weight:600;letter-spacing:0.15em;text-transform:uppercase;color:#6B7A8D">Patient</p>
                  <p style="margin:0;font-size:15px;color:#1A2B3C">${name}</p>
                </td>
              </tr>
              <tr>
                <td style="padding:20px 24px">
                  <p style="margin:0 0 2px;font-size:10px;font-weight:600;letter-spacing:0.15em;text-transform:uppercase;color:#6B7A8D">Location</p>
                  <p style="margin:0;font-size:15px;color:#1A2B3C">${CLINIC_ADDRESS}</p>
                </td>
              </tr>
            </table>
          </td>
        </tr>

<!-- Cancellation button -->
        <tr>
          <td style="padding:0 40px 24px">
            <table width="100%" cellpadding="0" cellspacing="0" style="background:#FFF8E6;border-radius:12px;border:1px solid #F5C842">
              <tr>
                <td style="padding:16px 20px">
                  <p style="margin:0 0 12px;font-size:13px;color:#7A5C00;line-height:1.6">
                    <strong>Need to cancel or reschedule?</strong><br>
                    Cancel your appointment below, or call us directly.
                  </p>
                  <table cellpadding="0" cellspacing="0">
                    <tr>
                      <td style="border-radius:100px;background:#0A3A63">
                        <a href="${cancelLink}" style="display:inline-block;padding:10px 24px;font-size:13px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:100px">Cancel My Appointment</a>
                      </td>
                      <td style="padding-left:16px">
                        <a href="tel:${CLINIC_PHONE.replace(/\s/g, "")}" style="font-size:13px;color:#0A3A63;font-weight:600;text-decoration:none">📞 ${CLINIC_PHONE}</a>
                      </td>
                    </tr>
                  </table>
                </td>
              </tr>
            </table>
          </td>
        </tr>

        <!-- Footer -->
        <tr>
          <td style="background:#F2F6F9;padding:20px 40px;text-align:center;border-top:1px solid #D8E8F0">
            <p style="margin:0;font-size:12px;color:#6B7A8D;line-height:1.8">
            <a href="https://riversdentalclinic.vercel.app" style ="text-decoration: none"> ${CLINIC_NAME} </a> · Tantra Street, Taifa, Accra<br>
              Mon–Fri: 8:00 AM – 5:00 PM &nbsp;·&nbsp; Sat: 12:00 PM – 2:00 PM
            </p>
          </td>
        </tr>

      </table>
    </td></tr>
  </table>
</body>
</html>`,
  });
}

// ─── Send clinic notification email ──────────────────────────────────────────
async function sendClinicNotification({ name, phone, email, service, timeIso, cancelLink }) {
  const transporter = getMailTransporter();
  const { dateStr, timeStr } = formatDateTime(timeIso);

  await transporter.sendMail({
    from: `"${CLINIC_NAME} Bookings" <${process.env.GMAIL_USER}>`,
    to: CLINIC_EMAIL,
    subject: `New Appointment — ${name} · ${service} · ${dateStr}`,
    html: `
<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f2f6f9;font-family:'Helvetica Neue',Arial,sans-serif">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f2f6f9;padding:40px 16px">
    <tr><td align="center">
      <table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:20px;overflow:hidden;box-shadow:0 4px 24px rgba(10,58,99,0.08)">

        <tr>
          <td style="background:#00A9A5;padding:28px 40px;text-align:center">
            <p style="margin:0 0 4px;font-size:11px;letter-spacing:0.2em;text-transform:uppercase;color:rgba(255,255,255,0.75);font-weight:600">Rivers Dental Clinic</p>
            <h1 style="margin:0;font-size:20px;font-weight:700;color:#ffffff">📅 New Appointment Booked</h1>
          </td>
        </tr>

        <tr>
          <td style="padding:28px 40px 0">
            <p style="margin:0;font-size:14px;color:#1A2B3C;line-height:1.6">A new appointment has been booked through the website. Details below:</p>
          </td>
        </tr>

        <tr>
          <td style="padding:20px 40px">
            <table width="100%" cellpadding="0" cellspacing="0" style="background:#F2F6F9;border-radius:14px;overflow:hidden;border:1px solid #D8E8F0">
              <tr>
                <td style="padding:16px 24px;border-bottom:1px solid #D8E8F0">
                  <p style="margin:0 0 2px;font-size:10px;font-weight:600;letter-spacing:0.15em;text-transform:uppercase;color:#6B7A8D">Patient Name</p>
                  <p style="margin:0;font-size:15px;font-weight:700;color:#0A3A63">${name}</p>
                </td>
              </tr>
              <tr>
                <td style="padding:16px 24px;border-bottom:1px solid #D8E8F0">
                  <p style="margin:0 0 2px;font-size:10px;font-weight:600;letter-spacing:0.15em;text-transform:uppercase;color:#6B7A8D">Phone</p>
                  <p style="margin:0;font-size:15px;color:#1A2B3C"><a href="tel:${phone.replace(/\s/g, '')}" style="color:#00A9A5;font-weight:600;text-decoration:none">${phone}</a></p>
                </td>
              </tr>
              <tr>
                <td style="padding:16px 24px;border-bottom:1px solid #D8E8F0">
                  <p style="margin:0 0 2px;font-size:10px;font-weight:600;letter-spacing:0.15em;text-transform:uppercase;color:#6B7A8D">Email</p>
                  <p style="margin:0;font-size:15px;color:#1A2B3C"><a href="mailto:${email}" style="color:#00A9A5;text-decoration:none">${email}</a></p>
                </td>
              </tr>
              <tr>
                <td style="padding:16px 24px;border-bottom:1px solid #D8E8F0">
                  <p style="margin:0 0 2px;font-size:10px;font-weight:600;letter-spacing:0.15em;text-transform:uppercase;color:#6B7A8D">Service</p>
                  <p style="margin:0;font-size:15px;font-weight:700;color:#0A3A63">${service}</p>
                </td>
              </tr>
              <tr>
                <td style="padding:16px 24px;border-bottom:1px solid #D8E8F0">
                  <p style="margin:0 0 2px;font-size:10px;font-weight:600;letter-spacing:0.15em;text-transform:uppercase;color:#6B7A8D">Date</p>
                  <p style="margin:0;font-size:15px;font-weight:700;color:#0A3A63">${dateStr}</p>
                </td>
              </tr>
              <tr>
                <td style="padding:16px 24px">
                  <p style="margin:0 0 2px;font-size:10px;font-weight:600;letter-spacing:0.15em;text-transform:uppercase;color:#6B7A8D">Time</p>
                  <p style="margin:0;font-size:15px;font-weight:700;color:#0A3A63">${timeStr}</p>
                </td>
              </tr>
            </table>
          </td>
        </tr>

        <tr>
          <td style="background:#F2F6F9;padding:20px 40px;text-align:center;border-top:1px solid #D8E8F0">
            <p style="margin:0;font-size:12px;color:#6B7A8D">Booked via the Rivers Dental Clinic website</p>
          </td>
        </tr>

      </table>
    </td></tr>
  </table>
</body>
</html>`,
  });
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

  const { name, phone, email, service, date, timeIso } = body;

  if (new Date(timeIso) < new Date()) {
    return res.status(400).json({ error: "Cannot book an appointment in the past." });
  }

  try {
    const auth = getAuthClient();

    const free = await isSlotStillFree(auth, timeIso, getServiceDuration(service));
    if (!free) {
      return res.status(409).json({
        error: "This time slot was just booked by someone else. Please choose a different time.",
      });
    }

    // Create calendar event
    const createdEvent = await createCalendarEvent(auth, { name, phone, email, service, timeIso });

    // Generate signed cancellation link
    const cancelLink = generateCancelLink(createdEvent.id);
 
    // Send confirmation email (non-blocking — booking succeeds even if email fails)
    try {
      await sendConfirmationEmail({ name, phone, email, service, timeIso, cancelLink });
    } catch (emailErr) {
      console.error("[book] Patient email failed (booking still created):", emailErr.message);
    }

    // Notify clinic of new booking (non-blocking)
    try {
      await sendClinicNotification({ name, phone, email, service, timeIso, cancelLink });
    } catch (emailErr) {
      console.error("[book] Clinic notification failed (booking still created):", emailErr.message);
    }
    
    return res.status(201).json({
      success: true,
      message: "Appointment booked successfully!",
      eventId: createdEvent.id,
      appointmentDetails: { name, phone, email, service, date, timeIso },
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
