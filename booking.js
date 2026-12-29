/**
 * booking.js — Rivers Dental Clinic appointment booking frontend
 *
 * Handles:
 *  - Date selection & Sunday/past-date blocking
 *  - Dynamic slot fetching from /api/slots
 *  - Time dropdown population with disabled states for booked slots
 *  - Form submission via /api/book
 *  - Success / error feedback
 */

(function () {
  "use strict";

  // ─── Config ───────────────────────────────────────────────────────────────
  const API_BASE = ""; // same origin; adjust if API lives elsewhere
  const SERVICES = [
  "Dental Consultation",
  "Teeth Cleaning",
  "Dental Implant Consultation",
  "Veneers Consultation",
  "Gum Treatment",
  "Full Mouth Restoration",
  "Braces Consultation",
  "Other",
  ]

  // ─── Ghana Public Holidays (MM-DD, applies every year) ───────────────────
  const GHANA_HOLIDAYS = {
    "01-01": "New Year's Day",
    "03-06": "Independence Day",
    "05-01": "Workers' Day",
    "07-01": "Republic Day",
    "08-04": "Founders' Day",
    "09-21": "Kwame Nkrumah Memorial Day",
    "12-25": "Christmas Day",
    "12-26": "Boxing Day",
    "12-31": "31st December",
  };

  function easterSunday(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const n = h + l - 7 * Math.floor((a + 11 * h + 22 * l) / 451) + 114;
  return Date.UTC(y, Math.floor(n / 31) - 1, (n % 31) + 1);
}

  function getHolidayName(dateStr) {
    if (!dateStr) return null;
    const days = (Date.parse(dateStr) - easterSunday(+dateStr.slice(0, 4))) / 864e5;
    if ([-2, -1, 0, 1].includes(days)) return "Easter";
    const mmdd = dateStr.slice(5); // "YYYY-MM-DD" → "MM-DD"
    return GHANA_HOLIDAYS[mmdd] || null;
  }

  // ─── DOM refs (populated after DOMContentLoaded) ──────────────────────────
  let form, nameInput, phoneInput, emailInput, serviceSelect, dateInput, timeSelect;
  let timeWrapper, slotsLoader, submitBtn, feedbackEl;

  // ─── Init ─────────────────────────────────────────────────────────────────
  document.addEventListener("DOMContentLoaded", () => {
    form = document.getElementById("bookingForm");
    if (!form) return;

    nameInput    = document.getElementById("b-name");
    phoneInput   = document.getElementById("b-phone");
    emailInput   = document.getElementById("b-email");
    serviceSelect= document.getElementById("b-service");
    dateInput    = document.getElementById("b-date");
    timeSelect   = document.getElementById("b-time");
    timeWrapper  = document.getElementById("b-time-wrapper");
    slotsLoader  = document.getElementById("b-slots-loader");
    submitBtn    = document.getElementById("b-submit");
    feedbackEl   = document.getElementById("b-feedback");

    populateServices();
    setDateConstraints();

    dateInput.addEventListener("change", onDateChange);

    // ── Email hint — update in real time as patient types ──────────────────
    const emailHint = document.getElementById("b-email-hint");
    if (emailHint) {
      emailInput.addEventListener("input", function() {
        emailHint.textContent = this.value.trim()
          ? `Your appointment confirmation will be sent to ${this.value.trim()}`
          : "Your appointment confirmation will be sent here";
      });
    }
    if (serviceSelect) serviceSelect.addEventListener("change", () => { if (dateInput.value) onDateChange(); });
    form.addEventListener("submit", onSubmit);

    // ── Modal open / close ──────────────────────────────────────────────────
    const modal   = document.getElementById("bookingModal");
    const openBtn = document.getElementById("openBookingModal");
    const closeBtn= document.getElementById("closeBookingModal");

    function openModal() {
      modal.classList.add("is-open");
      document.body.style.overflow = "hidden";
      setTimeout(() => nameInput.focus(), 50);
    }

    function closeModal() {
      modal.classList.remove("is-open");
      document.body.style.overflow = "";
    }

    // Expose globally so footer and any other injected HTML can call it
    window.openBookingModal = openModal;

    if (openBtn)  openBtn.addEventListener("click", openModal);
    if (closeBtn) closeBtn.addEventListener("click", closeModal);

    // Close on backdrop click
    modal.addEventListener("click", (e) => {
      if (e.target === modal) closeModal();
    });

    // Close on Escape key
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && modal.classList.contains("is-open")) closeModal();
    });

    // Also wire up any other "Book Appointment" links/buttons on the page
    document.querySelectorAll('a[href="#appointment"], .nav-cta').forEach((el) => {
      el.addEventListener("click", (e) => {
        e.preventDefault();
        openModal();
      });
    });
  });

  // ─── Populate services dropdown ───────────────────────────────────────────
  function populateServices() {
    SERVICES.forEach((s) => {
      const opt = document.createElement("option");
      opt.value = s;
      opt.textContent = s;
      serviceSelect.appendChild(opt);
    });
  }

  // ─── Set min/max on date picker ───────────────────────────────────────────
  function setDateConstraints() {
    const today = getTodayAccra();
    dateInput.min = today;

    // Allow booking up to 3 months ahead
    const maxDate = new Date();
    maxDate.setMonth(maxDate.getMonth() + 3);
    dateInput.max = maxDate.toLocaleDateString("en-CA");
  }

  function getTodayAccra() {
    return new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Accra" });
  }

  // ─── Date change handler ──────────────────────────────────────────────────
async function onDateChange() {
    const date = dateInput.value;
    if (!date) return;

    // Check if public holiday
    const holidayName = getHolidayName(date);
    if (holidayName) {
      showTimeMessage(`Public Holiday — ${holidayName}`);
      return;
    }

    // Check if Sunday
    const dow = new Date(`${date}T12:00:00`).getDay();
    if (dow === 0) {
      showTimeMessage("We are closed on Sundays. Please select another day.");
      return;
    }
    
    showSlotsLoader(true);
    clearTimeSlots();
    hideFeedback();

    try {
      const res = await fetch(`${API_BASE}/api/slots?date=${date}&service=${encodeURIComponent(serviceSelect.value)}`);
      const data = await res.json();

      if (!res.ok) {
        showTimeMessage(data.error || "Failed to load available times.");
        return;
      }

      if (data.message) {
        showTimeMessage(data.message);
        return;
      }

      populateTimeSlots(data.slots);
    } catch (err) {
      console.error(err);
      showTimeMessage("Could not load time slots. Please check your connection.");
    } finally {
      showSlotsLoader(false);
    }
  }

  // ─── Time slot helpers ────────────────────────────────────────────────────
  function clearTimeSlots() {
    timeSelect.innerHTML = '<option value="">— Select a time —</option>';
    timeSelect.disabled = true;
  }
 
  function showTimeMessage(msg) {
    timeSelect.innerHTML = "";
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = msg;
    opt.disabled = true;
    opt.selected = true;
    timeSelect.appendChild(opt);
    timeSelect.disabled = true;
  }
 
  function showSlotsLoader(show) {
    if (slotsLoader) slotsLoader.style.display = show ? "inline-block" : "none";
  }
 
  function populateTimeSlots(slots) {
    clearTimeSlots();
 
    const available = slots.filter((s) => s.available);
 
    if (slots.length === 0) {
      showTimeMessage("Appointment slots unavailable");
      return;
    }
 
    if (available.length === 0) {
      showTimeMessage("This day is fully booked");
      return;
    }
 
    slots.forEach((slot) => {
      const opt = document.createElement("option");
      opt.value = slot.iso;
      opt.textContent = slot.available ? slot.label : `${slot.label} — Booked`;
      opt.disabled = !slot.available;
      if (!slot.available) opt.classList.add("slot-unavailable");
      timeSelect.appendChild(opt);
    });
 
    timeSelect.disabled = false;
  }
  
  // ─── Form submission ──────────────────────────────────────────────────────
  async function onSubmit(e) {
    e.preventDefault();
    hideFeedback();

    if (!validateForm()) return;

    setSubmitting(true);

    const payload = {
      name: nameInput.value.trim(),
      phone: phoneInput.value.trim(),
      email: emailInput.value.trim(),
      service: serviceSelect.value,
      date: dateInput.value,
      timeIso: timeSelect.value,
    };

    try {
      const res = await fetch(`${API_BASE}/api/book`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = await res.json();

      if (res.ok && data.success) {
        form.reset();
        clearTimeSlots();
        // Close modal and show a brief success toast instead
        const modal = document.getElementById("bookingModal");
        if (modal) {
          modal.classList.remove("is-open");
          document.body.style.overflow = "";
        }
        showSuccessToast(payload);
      } else {
        if (res.status === 409) {
          const selectedTime = timeSelect.options[timeSelect.selectedIndex]?.text || "selected time";
          showError(`Time overlap: ${selectedTime}. Please choose a different time.`);
      } else {
        showError(data.error || "Booking failed. Please try again.");
        }
      }
    } catch (err) {
      console.error(err);
      showError("Network error. Please check your connection and try again.");
    } finally {
      setSubmitting(false);
    }
  }

  // ─── Validation ───────────────────────────────────────────────────────────
  function validateForm() {
    const name = nameInput.value.trim();
    const phone = phoneInput.value.trim();

    if (!name || name.length < 2) {
      showError("Please enter your full name.");
      nameInput.focus();
      return false;
    }
    if (!phone || phone.replace(/\s/g, "").length < 10) {
      showError("Please enter a valid phone number.");
      phoneInput.focus();
      return false;
    }
     const email = emailInput.value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      showError("Please enter a valid email address.");
      emailInput.focus();
      return false;
    }
    if (!serviceSelect.value) {
      showError("Please select a service.");
      serviceSelect.focus();
      return false;
    }
    if (getHolidayName(dateInput.value)) {
      showError("Public holiday. Please choose another day.");
      dateInput.focus();
      return false;
    }
    if (!dateInput.value) {
      showError("Date Unavailable.");
      dateInput.focus();
      return false;
    }
    if (!timeSelect.value) {
      showError("Time slot unavailable.");
      timeSelect.focus();
      return false;
    }
    return true;
  }

  // ─── UI state helpers ─────────────────────────────────────────────────────
  function setSubmitting(submitting) {
    submitBtn.disabled = submitting;
    submitBtn.textContent = submitting ? "Booking…" : "Confirm Appointment";
  }

  function showSuccessToast(payload) {
    const timeLabel = payload.timeLabel || "";
    let toast = document.getElementById("b-toast");
    if (!toast) {
      toast = document.createElement("div");
      toast.id = "b-toast";
      toast.style.cssText = [
        "position:fixed","bottom:2rem","left:50%","transform:translateX(-50%) translateY(20px)",
        "background:#0d6b4a","color:white","padding:1rem 1.75rem","border-radius:100px",
        "font-size:0.86rem","font-weight:600","box-shadow:0 8px 32px rgba(0,0,0,0.2)",
        "z-index:600","opacity:0","transition:opacity 0.3s,transform 0.3s",
        "white-space:nowrap","max-width:90vw","text-align:center"
      ].join(";");
      document.body.appendChild(toast);
    }
    toast.textContent = `✅ Booked! ${payload.service} on ${formatDate(payload.date)}${timeLabel ? " at " + timeLabel : ""}.`;
    requestAnimationFrame(() => {
      toast.style.opacity = "1";
      toast.style.transform = "translateX(-50%) translateY(0)";
    });
    setTimeout(() => {
      toast.style.opacity = "0";
      toast.style.transform = "translateX(-50%) translateY(20px)";
    }, 5000);
  }

  function showSuccess(payload) { showSuccessToast(payload); } // kept for compatibility

  function showError(msg) {
    feedbackEl.className = "b-feedback b-feedback--error";
    feedbackEl.textContent = msg;
    feedbackEl.style.display = "block";
    feedbackEl.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  function hideFeedback() {
    feedbackEl.style.display = "none";
  }

  function formatDate(dateStr) {
    return new Date(`${dateStr}T12:00:00`).toLocaleDateString("en-GH", {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
      timeZone: "Africa/Accra",
    });
  }

function bookappointmentspopup () {
  document.addEventListener("DOMContentLoaded", function() {
    // Modal open / close
    const modal = document.getElementById("bookingModal");
    function openModal() { modal.classList.add("is-open"); document.body.style.overflow = "hidden"; }
    function closeModal() { modal.classList.remove("is-open"); document.body.style.overflow = ""; }

    document.querySelectorAll(".open-booking-modal").forEach(btn => btn.addEventListener("click", openModal));
    document.getElementById("closeBookingModal").addEventListener("click", closeModal);
    modal.addEventListener("click", function(e) { if (e.target === modal) closeModal(); });
    document.addEventListener("keydown", function(e) { if (e.key === "Escape" && modal.classList.contains("is-open")) closeModal(); });

    // Service switching
    function showService(id) {
      document.querySelectorAll(".service-panel").forEach(p => p.classList.remove("active"));
      const panel = document.getElementById("panel-" + id);
      if (panel) panel.classList.add("active");
      const dropdown = document.getElementById("serviceDropdown");
      if (dropdown) dropdown.value = id;
    }
    const serviceDropdown = document.getElementById("serviceDropdown");
    if (serviceDropdown) serviceDropdown.addEventListener("change", function() { showService(this.value); });

    // FAQ toggle
    document.querySelectorAll(".faq-q").forEach(btn => {
      btn.addEventListener("click", function() { this.parentElement.classList.toggle("open"); });
    });

    // URL hash on load
    const hash = window.location.hash.replace("#", "");
    if (hash) showService(hash);
  });
}
bookappointmentspopup ()
})();
