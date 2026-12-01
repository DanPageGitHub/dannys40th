/**
 * Danny's 40th ticket backend.
 *
 * Consolidated version: booking, attendee, payment audit, and fallback RSVP data
 * are all stored on the single Bookings sheet.
 *
 * Deploy as a Google Apps Script Web App:
 * - Execute as: Me
 * - Who has access: Anyone
 */

const SPREADSHEET_ID = "1gm092BqUFt9eI2Yy9whVMyGyXDzWTkNY4uoGoGl5SCU";
const BOOKINGS_SHEET_NAME = "Bookings";
const TALLY_SHEET_NAME = "Danny's 40th Summer Weekender - 24th - 27th July";
const DASHBOARD_SHEET_NAME = "Dashboard";
const DASHBOARD_TITLE = "Danny's 40th Dashboard (live)";
const DASHBOARD_LAST_ROW = 2000;
const FALLBACK_TALLY_SHEET_NAMES = [
  TALLY_SHEET_NAME,
  "Sheet1"
];
const PROTECTED_SHEET_NAMES = [
  TALLY_SHEET_NAME,
  "Budget",
  DASHBOARD_SHEET_NAME,
  BOOKINGS_SHEET_NAME
];
const GENERATED_SHEETS_TO_REVIEW = [
  "Attendees",
  "Cost Tally",
  "Sheet1"
];
const GENERATED_SHEETS_SAFE_TO_ARCHIVE = [
  "Attendees",
  "Cost Tally"
];

const BREAK_EVEN_TARGET = 1500;
const ADULT_CAMPING_PER_NIGHT = 15;
const CHILD_CAMPING_PER_NIGHT = 7.5;
const PAYMENT_LINK = "https://settleup.starlingbank.com/daniel-page-e74b5b";
const VENUE_CAMPING_URL = "https://thebargeinnhoneystreet.uk/camping/";
const LIFT_POOL_URL = "https://dannys40th.com/liftpool/";
const COSTUMES_URL = "https://dannys40th.com/Costumes.html";
const CAMPING_MAP_URL = "https://dannys40th.com/images/CampingMap.jpg";
const VEHICLE_INSTRUCTIONS_GIF_URL = "https://dannys40th.com/images/TestCamperInstructions.gif";
const EMAIL_FROM_ALIAS = "hello@danpage.uk";
const EMAIL_FROM_NAME = "Danny's 40th";
const EMAIL_PROVIDER_ORDER = "resend,gmail,mailapp,cloudflare-last-resort";
const RESEND_API_KEY_PROPERTY = "RESEND_API_KEY";
const RESEND_EMAIL_FROM_PROPERTY = "RESEND_EMAIL_FROM";
const RESEND_EMAIL_REPLY_TO_PROPERTY = "RESEND_EMAIL_REPLY_TO";
const CLOUDFLARE_EMAIL_ACCOUNT_ID_PROPERTY = "CLOUDFLARE_EMAIL_ACCOUNT_ID";
const CLOUDFLARE_EMAIL_API_TOKEN_PROPERTY = "CLOUDFLARE_EMAIL_API_TOKEN";
const CLOUDFLARE_EMAIL_FROM_PROPERTY = "CLOUDFLARE_EMAIL_FROM";

const HEADERS = [
  "Submitted At",
  "Booking ID",
  "Attendee Numbers",
  "Lead First Name",
  "Lead Last Name",
  "Lead Nickname",
  "Name",
  "Email",
  "Phone",
  "Adult Count",
  "Child Count",
  "Under 5 Count",
  "Total People",
  "Donation Per Adult",
  "Donation Total",
  "Accommodation Type",
  "Friday Night",
  "Saturday Night",
  "Sunday Night",
  "Camping Nights Charged",
  "Adult Camping Total",
  "Child Camping Total",
  "Camping Total",
  "Tent Camping Payment Route",
  "Camping Payable To Danny",
  "Total Payable To Danny",
  "Grand Total",
  "Payment Status",
  "Payment Reference",
  "Donation Paid",
  "Camping Paid",
  "Amount Paid Total",
  "Balance Remaining",
  "Tally Email Found",
  "Tally Lookup Done",
  "Tally Row Number",
  "Previous Tally Name",
  "Offering Lifts",
  "Trust Confirm",
  "Details Confirm",
  "Manual Payment Confirm",
  "Ticket Emailed At",
  "Danny Emailed At",
  "Payment Link",
  "Page URL",
  "User Agent",
  "Attendees JSON",
  "Tally Fallback JSON",
  "Extra Nights Note",
  "Notes"
];

function doGet(e) {
  const action = String((e && e.parameter && e.parameter.action) || "summary");

  if (action === "summary") {
    ensureDashboardSetup();
    return json({
      donationRaised: getDonationRaised(),
      eventFundTarget: BREAK_EVEN_TARGET,
      breakEvenTarget: BREAK_EVEN_TARGET
    });
  }

  if (action === "emailConfig") {
    return json(getEmailConfigDiagnostic_());
  }

  if (action === "checkTally") {
    const email = normalizeEmail((e && e.parameter && e.parameter.email) || "");
    const result = email ? findTallyByEmail(email) : { tallyFound: false };
    return json({
      email,
      tallyFound: Boolean(result.tallyFound),
      rowNumber: result.rowNumber || "",
      sheetName: result.sheetName || "",
      name: result.name || ""
    });
  }

  if (action === "checkBooking") {
    const email = normalizeEmail((e && e.parameter && e.parameter.email) || "");
    const result = email ? findBookingByEmail(email) : { bookingFound: false };
    return json({
      email,
      bookingFound: Boolean(result.bookingFound),
      bookingId: result.bookingId || "",
      submittedAt: result.submittedAt || "",
      name: result.name || ""
    });
  }

  return json({ ok: false, error: "Unknown action." });
}

function doPost(e) {
  let lock = null;
  try {
    const payload = JSON.parse((e && e.postData && e.postData.contents) || "{}");

    if (payload.website) return json({ ok: false, error: "Spam detected." });

    const elapsed = Date.now() - Number(payload.formLoadTime || 0);
    if (elapsed < 3000) return json({ ok: false, error: "Submission too fast." });

    const clean = validateAndCleanPayload(payload);
    const bookingId = createBookingId();
    const tallyResult = findTallyByEmail(clean.email);

    lock = LockService.getScriptLock();
    lock.waitLock(30000);

    const sheet = getBookingsSheet();
    const attendeeNumbers = getNextAttendeeNumbers(sheet, clean.totalPeople);
    const row = buildBookingRow(clean, bookingId, attendeeNumbers, tallyResult);
    appendRowObject(sheet, row);

    const rowNumber = sheet.getLastRow();
    lock.releaseLock();
    lock = null;

    const emailWarnings = [];

    try {
      sendTicketEmail(clean, bookingId, attendeeNumbers);
      setCellByHeader(sheet, rowNumber, "Ticket Emailed At", new Date().toISOString());
    } catch (ticketErr) {
      emailWarnings.push("Ticket email failed: " + ticketErr.message);
    }

    try {
      sendAdminBookingEmail(clean, bookingId, attendeeNumbers, tallyResult);
      setCellByHeader(sheet, rowNumber, "Danny Emailed At", new Date().toISOString());
    } catch (adminErr) {
      emailWarnings.push("Admin email failed: " + adminErr.message);
    }

    if (emailWarnings.length) {
      appendCellByHeader(sheet, rowNumber, "Notes", emailWarnings.join(" | "));
    }

    return json({
      ok: true,
      bookingId,
      attendeeNumbers,
      donationTotal: clean.donationTotal,
      ticketDonationOwed: clean.donationTotal,
      campingTotal: clean.campingTotal,
      tentCampingCost: clean.campingTotal,
      campingPayableToDanny: clean.campingPayableToDanny,
      tentCampingPayableToDanny: clean.campingPayableToDanny,
      totalPayableToDanny: clean.totalPayableToDanny,
      grandTotal: clean.totalPayableToDanny,
      paymentStatus: clean.paymentStatus,
      tallyFound: Boolean(tallyResult.tallyFound),
      tallyCreatedByBookingForm: false,
      warnings: emailWarnings
    });
  } catch (err) {
    return json({ ok: false, error: err.message });
  } finally {
    if (lock) {
      try {
        lock.releaseLock();
      } catch (releaseErr) {
        // Ignore release errors if the lock has already gone away.
      }
    }
  }
}

function onEdit(e) {
  syncDashboardAfterBookingsChange_(e);
}

function onChange(e) {
  syncDashboardAfterBookingsChange_(e);
}

function installDashboardSyncTriggers() {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  ScriptApp.getProjectTriggers().forEach(trigger => {
    const handler = trigger.getHandlerFunction();
    if (handler === "onEdit" || handler === "onChange") {
      ScriptApp.deleteTrigger(trigger);
    }
  });
  ScriptApp.newTrigger("onEdit").forSpreadsheet(ss).onEdit().create();
  ScriptApp.newTrigger("onChange").forSpreadsheet(ss).onChange().create();
}

function validateAndCleanPayload(payload) {
  const adultCount = Math.max(1, parseInt(payload.adultCount, 10) || 1);
  const childCount = Math.max(0, parseInt(payload.childCount, 10) || 0);
  const under5Count = Math.max(0, parseInt(payload.under5Count, 10) || 0);
  const totalPeople = adultCount + childCount + under5Count;

  const donationPerAdult = Math.max(0, Number(payload.donationPerAdult || 0));
  const donationTotal = adultCount * donationPerAdult;

  const fridayNight = normalizeNight(payload.fridayNight, payload.stayFriday);
  const saturdayNight = normalizeNight(payload.saturdayNight, payload.staySaturday);
  const sundayNight = normalizeNight(payload.sundayNight, payload.staySunday);
  const campingNights = [fridayNight, saturdayNight, sundayNight].filter(v => v === "yes").length;

  const accommodationType = String(payload.accommodationType || "").trim();
  const tentCampingPaymentRoute = String(
    payload.tentCampingPaymentRoute ||
    (payload.includeCampingInPayment ? "pay_through_danny" : "not_applicable")
  ).trim();
  const isTentCamping = accommodationType === "tent" || tentCampingPaymentRoute === "pay_through_danny";

  const adultCampingTotal = isTentCamping ? adultCount * campingNights * ADULT_CAMPING_PER_NIGHT : 0;
  const childCampingTotal = isTentCamping ? childCount * campingNights * CHILD_CAMPING_PER_NIGHT : 0;
  const campingTotal = adultCampingTotal + childCampingTotal;
  const campingPayableToDanny = tentCampingPaymentRoute === "pay_through_danny" ? campingTotal : 0;
  const totalPayableToDanny = donationTotal + campingPayableToDanny;

  const leadFirstName = String(payload.leadFirstName || "").trim();
  const leadLastName = String(payload.leadLastName || "").trim();
  const leadNickname = String(payload.leadNickname || "").trim();
  const name = String(payload.name || payload.leadName || [leadFirstName, leadLastName].filter(Boolean).join(" ")).trim();
  const email = normalizeEmail(payload.email || payload.leadEmail || "");
  const phone = String(payload.phone || payload.leadPhone || "").trim();

  if (!name) throw new Error("Name is required.");
  if (!email || !email.includes("@")) throw new Error("Valid email is required.");
  if (!phone) throw new Error("Phone number is required.");
  if (!Boolean(payload.trustConfirm)) throw new Error("Trust/payment confirmation is required.");
  if (!Boolean(payload.detailsConfirm)) throw new Error("Details confirmation is required.");
  if (totalPayableToDanny > 0 && !Boolean(payload.manualPaymentConfirm)) {
    throw new Error("Payment confirmation is required.");
  }

  return {
    submittedAt: String(payload.submittedAt || new Date().toISOString()),
    leadFirstName,
    leadLastName,
    leadNickname,
    name,
    email,
    phone,
    adultCount,
    childCount,
    under5Count,
    totalPeople,
    donationPerAdult,
    donationTotal,
    accommodationType,
    fridayNight,
    saturdayNight,
    sundayNight,
    campingNights,
    adultCampingTotal,
    childCampingTotal,
    campingTotal,
    campingPayableToDanny,
    tentCampingPaymentRoute,
    totalPayableToDanny,
    paymentStatus: totalPayableToDanny > 0 ? "Assumed paid - check Starling" : "Nothing owed",
    paymentReference: "",
    donationPaid: donationTotal,
    campingPaid: campingPayableToDanny,
    amountPaidTotal: totalPayableToDanny,
    balanceRemaining: 0,
    tallyLookupDone: Boolean(payload.tallyLookupDone),
    offerLifts: Boolean(payload.offerLifts),
    trustConfirm: Boolean(payload.trustConfirm),
    detailsConfirm: Boolean(payload.detailsConfirm),
    manualPaymentConfirm: Boolean(payload.manualPaymentConfirm),
    paymentLink: PAYMENT_LINK,
    pageUrl: String(payload.pageUrl || ""),
    userAgent: String(payload.userAgent || ""),
    attendees: Array.isArray(payload.attendees) ? payload.attendees : [],
    tallyFallback: payload.tallyFallback || {},
    extraNightsNote: String(payload.extraNightsNote || "")
  };
}

function normalizeNight(value, legacyBoolean) {
  const str = String(value || "").trim().toLowerCase();
  if (str === "yes" || str === "no" || str === "not_sure") return str;
  if (legacyBoolean === true) return "yes";
  if (legacyBoolean === false) return "no";
  return "";
}

function buildBookingRow(clean, bookingId, attendeeNumbers, tallyResult) {
  return {
    "Submitted At": clean.submittedAt,
    "Booking ID": bookingId,
    "Attendee Numbers": attendeeNumbers.join(", "),
    "Lead First Name": clean.leadFirstName,
    "Lead Last Name": clean.leadLastName,
    "Lead Nickname": clean.leadNickname,
    "Name": clean.name,
    "Email": clean.email,
    "Phone": clean.phone,
    "Adult Count": clean.adultCount,
    "Child Count": clean.childCount,
    "Under 5 Count": clean.under5Count,
    "Total People": clean.totalPeople,
    "Donation Per Adult": clean.donationPerAdult,
    "Donation Total": clean.donationTotal,
    "Accommodation Type": clean.accommodationType,
    "Friday Night": clean.fridayNight,
    "Saturday Night": clean.saturdayNight,
    "Sunday Night": clean.sundayNight,
    "Camping Nights Charged": clean.campingNights,
    "Adult Camping Total": clean.adultCampingTotal,
    "Child Camping Total": clean.childCampingTotal,
    "Camping Total": clean.campingTotal,
    "Tent Camping Payment Route": clean.tentCampingPaymentRoute,
    "Camping Payable To Danny": clean.campingPayableToDanny,
    "Total Payable To Danny": clean.totalPayableToDanny,
    "Grand Total": clean.totalPayableToDanny,
    "Payment Status": clean.paymentStatus,
    "Payment Reference": clean.paymentReference,
    "Donation Paid": clean.donationPaid,
    "Camping Paid": clean.campingPaid,
    "Amount Paid Total": clean.amountPaidTotal,
    "Balance Remaining": clean.balanceRemaining,
    "Tally Email Found": Boolean(tallyResult.tallyFound),
    "Tally Lookup Done": clean.tallyLookupDone,
    "Tally Row Number": tallyResult.rowNumber || "",
    "Previous Tally Name": tallyResult.name || "",
    "Offering Lifts": clean.offerLifts,
    "Trust Confirm": clean.trustConfirm,
    "Details Confirm": clean.detailsConfirm,
    "Manual Payment Confirm": clean.manualPaymentConfirm,
    "Payment Link": clean.paymentLink,
    "Page URL": clean.pageUrl,
    "User Agent": clean.userAgent,
    "Attendees JSON": JSON.stringify(clean.attendees),
    "Tally Fallback JSON": JSON.stringify(clean.tallyFallback),
    "Extra Nights Note": clean.extraNightsNote,
    "Notes": ""
  };
}

function getBookingsSheet() {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  let sheet = ss.getSheetByName(BOOKINGS_SHEET_NAME);

  if (!sheet) {
    sheet = ss.insertSheet(BOOKINGS_SHEET_NAME);
  }

  ensureHeaders(sheet);
  return sheet;
}

function getDashboardSheet() {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  let sheet = ss.getSheetByName(DASHBOARD_SHEET_NAME);

  if (!sheet) {
    sheet = ss.insertSheet(DASHBOARD_SHEET_NAME);
  }

  return sheet;
}

function listGeneratedSheetsForCleanup() {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  const protectedNames = new Set(PROTECTED_SHEET_NAMES);
  return ss.getSheets()
    .map(sheet => sheet.getName())
    .filter(name => !protectedNames.has(name))
    .map(name => ({
      sheetName: name,
      generatedByOldTicketBackend: GENERATED_SHEETS_TO_REVIEW.indexOf(name) !== -1,
      action: GENERATED_SHEETS_TO_REVIEW.indexOf(name) !== -1 ? "review before archiving" : "leave unless you recognise it as generated"
    }));
}

function archiveKnownGeneratedSheetsAfterManualReview(confirmText) {
  if (confirmText !== "archive old generated ticket sheets") {
    throw new Error('Pass confirmText = "archive old generated ticket sheets" to archive Attendees and Cost Tally.');
  }

  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  const protectedNames = new Set(PROTECTED_SHEET_NAMES);
  const archived = [];
  GENERATED_SHEETS_SAFE_TO_ARCHIVE.forEach(name => {
    if (protectedNames.has(name)) return;
    const sheet = ss.getSheetByName(name);
    if (!sheet) return;
    const archiveName = "Archive - " + name;
    let finalName = archiveName;
    let suffix = 2;
    while (ss.getSheetByName(finalName)) {
      finalName = archiveName + " " + suffix;
      suffix++;
    }
    sheet.setName(finalName);
    archived.push({ from: name, to: finalName });
  });
  return archived;
}

function ensureHeaders(sheet) {
  const lastColumn = Math.max(sheet.getLastColumn(), 1);
  const existing = sheet.getRange(1, 1, 1, lastColumn).getValues()[0].map(v => String(v || "").trim());
  const hasAnyHeader = existing.some(Boolean);

  if (!hasAnyHeader) {
    sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
    sheet.setFrozenRows(1);
    return;
  }

  const headersToAdd = HEADERS.filter(header => existing.indexOf(header) === -1);
  if (headersToAdd.length) {
    sheet.getRange(1, existing.length + 1, 1, headersToAdd.length).setValues([headersToAdd]);
  }

  sheet.setFrozenRows(1);
}

function appendRowObject(sheet, rowObj) {
  const headers = getSheetHeaders(sheet);
  const row = headers.map(header => Object.prototype.hasOwnProperty.call(rowObj, header) ? rowObj[header] : "");
  sheet.appendRow(row);
}

function setCellByHeader(sheet, rowNumber, header, value) {
  const headers = getSheetHeaders(sheet);
  const index = headers.indexOf(header);
  if (index === -1) return;
  sheet.getRange(rowNumber, index + 1).setValue(value);
}

function appendCellByHeader(sheet, rowNumber, header, value) {
  const headers = getSheetHeaders(sheet);
  const index = headers.indexOf(header);
  if (index === -1) return;

  const range = sheet.getRange(rowNumber, index + 1);
  const existing = String(range.getValue() || "").trim();
  range.setValue(existing ? existing + " | " + value : value);
}

function getSheetHeaders(sheet) {
  return sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(v => String(v || "").trim());
}

function resendMissingBookingEmails(limit) {
  const maxRows = Math.max(1, parseInt(limit, 10) || 20);
  const sheet = getBookingsSheet();
  const values = sheet.getDataRange().getValues();
  if (values.length < 2) return { checked: 0, sentTickets: 0, sentAdmin: 0, errors: [] };

  const headers = values[0].map(v => String(v || "").trim());
  const ticketEmailedIndex = headers.indexOf("Ticket Emailed At");
  const dannyEmailedIndex = headers.indexOf("Danny Emailed At");
  const results = { checked: 0, sentTickets: 0, sentAdmin: 0, errors: [] };

  for (let i = 1; i < values.length && results.checked < maxRows; i++) {
    const rowNumber = i + 1;
    const row = rowArrayToObject_(headers, values[i]);
    if (!row["Booking ID"] || !row.Email) continue;
    if (row["Ticket Emailed At"] && row["Danny Emailed At"]) continue;

    results.checked++;
    const clean = cleanFromBookingRow_(row);
    const bookingId = String(row["Booking ID"]);
    const attendeeNumbers = parseAttendeeNumbers_(row["Attendee Numbers"]);
    const tallyResult = {
      tallyFound: String(row["Tally Email Found"]).toLowerCase() === "true",
      rowNumber: row["Tally Row Number"] || "",
      name: row["Previous Tally Name"] || ""
    };

    if (!row["Ticket Emailed At"]) {
      try {
        sendTicketEmail(clean, bookingId, attendeeNumbers);
        setCellByHeader(sheet, rowNumber, "Ticket Emailed At", new Date().toISOString());
        results.sentTickets++;
      } catch (err) {
        const message = "Ticket resend failed: " + err.message;
        appendCellByHeader(sheet, rowNumber, "Notes", message);
        results.errors.push(bookingId + " ticket: " + err.message);
      }
    }

    if (!row["Danny Emailed At"]) {
      try {
        sendAdminBookingEmail(clean, bookingId, attendeeNumbers, tallyResult);
        setCellByHeader(sheet, rowNumber, "Danny Emailed At", new Date().toISOString());
        results.sentAdmin++;
      } catch (err) {
        const message = "Admin resend failed: " + err.message;
        appendCellByHeader(sheet, rowNumber, "Notes", message);
        results.errors.push(bookingId + " admin: " + err.message);
      }
    }
  }

  return results;
}

function rowArrayToObject_(headers, row) {
  return headers.reduce((obj, header, index) => {
    obj[header] = row[index];
    return obj;
  }, {});
}

function cleanFromBookingRow_(row) {
  return {
    submittedAt: String(row["Submitted At"] || ""),
    leadFirstName: String(row["Lead First Name"] || ""),
    leadLastName: String(row["Lead Last Name"] || ""),
    leadNickname: String(row["Lead Nickname"] || ""),
    name: String(row.Name || ""),
    email: normalizeEmail(row.Email || ""),
    phone: String(row.Phone || ""),
    adultCount: Number(row["Adult Count"] || 0),
    childCount: Number(row["Child Count"] || 0),
    under5Count: Number(row["Under 5 Count"] || 0),
    totalPeople: Number(row["Total People"] || 0),
    donationPerAdult: Number(row["Donation Per Adult"] || 0),
    donationTotal: Number(row["Donation Total"] || 0),
    accommodationType: String(row["Accommodation Type"] || ""),
    fridayNight: String(row["Friday Night"] || ""),
    saturdayNight: String(row["Saturday Night"] || ""),
    sundayNight: String(row["Sunday Night"] || ""),
    campingNights: Number(row["Camping Nights Charged"] || 0),
    adultCampingTotal: Number(row["Adult Camping Total"] || 0),
    childCampingTotal: Number(row["Child Camping Total"] || 0),
    campingTotal: Number(row["Camping Total"] || 0),
    tentCampingPaymentRoute: String(row["Tent Camping Payment Route"] || ""),
    campingPayableToDanny: Number(row["Camping Payable To Danny"] || 0),
    totalPayableToDanny: Number(row["Total Payable To Danny"] || 0),
    paymentStatus: String(row["Payment Status"] || ""),
    paymentReference: String(row["Payment Reference"] || ""),
    donationPaid: Number(row["Donation Paid"] || 0),
    campingPaid: Number(row["Camping Paid"] || 0),
    amountPaidTotal: Number(row["Amount Paid Total"] || 0),
    balanceRemaining: Number(row["Balance Remaining"] || 0),
    tallyLookupDone: String(row["Tally Lookup Done"]).toLowerCase() === "true",
    offerLifts: String(row["Offering Lifts"]).toLowerCase() === "true",
    trustConfirm: String(row["Trust Confirm"]).toLowerCase() === "true",
    detailsConfirm: String(row["Details Confirm"]).toLowerCase() === "true",
    manualPaymentConfirm: String(row["Manual Payment Confirm"]).toLowerCase() === "true",
    paymentLink: String(row["Payment Link"] || PAYMENT_LINK),
    pageUrl: String(row["Page URL"] || ""),
    userAgent: String(row["User Agent"] || ""),
    attendees: parseJsonCell_(row["Attendees JSON"], []),
    tallyFallback: parseJsonCell_(row["Tally Fallback JSON"], {}),
    extraNightsNote: String(row["Extra Nights Note"] || "")
  };
}

function parseAttendeeNumbers_(value) {
  return String(value || "")
    .split(",")
    .map(v => Number(String(v).trim()))
    .filter(n => Number.isFinite(n) && n > 0);
}

function parseJsonCell_(value, fallback) {
  try {
    return value ? JSON.parse(String(value)) : fallback;
  } catch (err) {
    return fallback;
  }
}

function getDonationRaised() {
  const sheet = getBookingsSheet();
  const values = sheet.getDataRange().getValues();
  if (values.length < 2) return 0;

  const headers = values[0].map(h => String(h || "").trim());
  const donationPaidIndex = headers.indexOf("Donation Paid");
  const donationTotalIndex = headers.indexOf("Donation Total");
  const paymentStatusIndex = headers.indexOf("Payment Status");

  return values.slice(1).reduce((sum, row) => {
    const status = paymentStatusIndex >= 0 ? String(row[paymentStatusIndex] || "").toLowerCase() : "";
    if (status.includes("cancel") || status.includes("refund") || status.includes("void")) return sum;

    const donationPaid = donationPaidIndex >= 0 ? Number(row[donationPaidIndex] || 0) : 0;
    if (donationPaid > 0) return sum + donationPaid;

    const donationTotal = donationTotalIndex >= 0 ? Number(row[donationTotalIndex] || 0) : 0;
    return sum + donationTotal;
  }, 0);
}

// Write the Dashboard once as live formulas that read straight from the Bookings
// sheet. After this runs, Google Sheets keeps every figure up to date itself, so
// the booking flow never writes numbers into the Dashboard again.
function ensureDashboardSetup() {
  const dashboardSheet = getDashboardSheet();
  const a1 = String(dashboardSheet.getRange("A1").getValue() || "").trim();
  const requiredFormulaCells = ["B2", "B3", "B4", "B5", "B6", "B7", "B9"];
  const hasLiveFormulas = requiredFormulaCells.every(cell => {
    const formula = String(dashboardSheet.getRange(cell).getFormula() || "").trim();
    return formula.charAt(0) === "=";
  });
  if (a1 !== DASHBOARD_TITLE || !hasLiveFormulas) setupDashboardSheet();
}

function syncDashboardAfterBookingsChange_(e) {
  if (!isBookingsChange_(e)) return;
  ensureDashboardSetup();
  SpreadsheetApp.flush();
}

function isBookingsChange_(e) {
  if (!e) return true;
  if (e.range && e.range.getSheet) {
    return e.range.getSheet().getName() === BOOKINGS_SHEET_NAME;
  }
  const changeType = String(e.changeType || "");
  return changeType === "EDIT" ||
    changeType === "INSERT_ROW" ||
    changeType === "REMOVE_ROW" ||
    changeType === "INSERT_COLUMN" ||
    changeType === "REMOVE_COLUMN" ||
    changeType === "OTHER";
}

function setupDashboardSheet() {
  const bookingsSheet = getBookingsSheet();
  const dashboardSheet = getDashboardSheet();
  const headers = getSheetHeaders(bookingsSheet);

  const sheetRef = "'" + BOOKINGS_SHEET_NAME + "'!";

  function colRange(header) {
    const index = headers.indexOf(header);
    if (index === -1) return null;
    const letter = columnToLetter(index + 1);
    return sheetRef + letter + 2 + ":" + letter + DASHBOARD_LAST_ROW;
  }

  // Factor that zeroes out rows whose Payment Status mentions cancel/refund/void.
  const statusRange = colRange("Payment Status");
  const exclusion = statusRange
    ? '*(ISNUMBER(SEARCH("cancel",' + statusRange + '))=FALSE)' +
      '*(ISNUMBER(SEARCH("refund",' + statusRange + '))=FALSE)' +
      '*(ISNUMBER(SEARCH("void",' + statusRange + '))=FALSE)'
    : '';

  function sumFormula(header) {
    const range = colRange(header);
    if (!range) return "";
    return '=SUMPRODUCT(N(' + range + ')' + exclusion + ')';
  }

  const bookingIdRange = colRange("Booking ID");
  const bookingsCountFormula = bookingIdRange
    ? '=SUMPRODUCT((' + bookingIdRange + '<>"")' + exclusion + ')'
    : "";

  const labels = [
    [DASHBOARD_TITLE, ""],
    ["Bookings Count", ""],
    ["Total People", ""],
    ["Donation Raised", ""],
    ["Camping Committed", ""],
    ["Total Committed To Danny", ""],
    ["Outstanding Balance", ""],
    ["Event Fund Target", BREAK_EVEN_TARGET],
    ["Remaining To Target", ""]
  ];

  dashboardSheet.clear();
  dashboardSheet.getRange(1, 1, labels.length, 2).setValues(labels);
  setDashboardFormulaOrValue(dashboardSheet, "B2", bookingsCountFormula);
  setDashboardFormulaOrValue(dashboardSheet, "B3", sumFormula("Total People"));
  setDashboardFormulaOrValue(dashboardSheet, "B4", sumFormula("Donation Paid"));
  setDashboardFormulaOrValue(dashboardSheet, "B5", sumFormula("Camping Paid"));
  setDashboardFormulaOrValue(dashboardSheet, "B6", sumFormula("Amount Paid Total"));
  setDashboardFormulaOrValue(dashboardSheet, "B7", sumFormula("Balance Remaining"));
  dashboardSheet.getRange("B9").setFormula("=MAX(0,B8-B4)");
  dashboardSheet.setFrozenRows(1);
  dashboardSheet.getRange("A11").setValue(
    "Live  -  recalculates automatically from the Bookings sheet. Re-run setupDashboardSheet() only if Bookings columns are added or reordered."
  );
  SpreadsheetApp.setActiveSheet(dashboardSheet);
  SpreadsheetApp.getActiveSpreadsheet().moveActiveSheet(1);
}

function setDashboardFormulaOrValue(sheet, cell, formula) {
  const range = sheet.getRange(cell);
  if (formula) range.setFormula(formula);
  else range.setValue(0);
}

function columnToLetter(column) {
  let letter = "";
  while (column > 0) {
    const remainder = (column - 1) % 26;
    letter = String.fromCharCode(remainder + 65) + letter;
    column = Math.floor((column - remainder - 1) / 26);
  }
  return letter;
}

function getNextAttendeeNumbers(sheet, totalPeople) {
  const values = sheet.getDataRange().getValues();
  const headers = values[0] || HEADERS;
  const attendeeIndex = headers.indexOf("Attendee Numbers");
  let maxNumber = 0;

  if (attendeeIndex === -1) return Array.from({ length: totalPeople }, (_, i) => i + 1);

  values.slice(1).forEach(row => {
    String(row[attendeeIndex] || "")
      .split(",")
      .map(s => parseInt(s.trim(), 10))
      .filter(n => Number.isFinite(n))
      .forEach(n => { if (n > maxNumber) maxNumber = n; });
  });

  return Array.from({ length: totalPeople }, (_, i) => maxNumber + i + 1);
}

function findTallyByEmail(email) {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  const candidateSheets = [];

  FALLBACK_TALLY_SHEET_NAMES.forEach(name => {
    const sheet = ss.getSheetByName(name);
    if (sheet && candidateSheets.indexOf(sheet) === -1) {
      candidateSheets.push(sheet);
    }
  });

  const firstSheet = ss.getSheets()[0];
  if (firstSheet && candidateSheets.indexOf(firstSheet) === -1) {
    candidateSheets.push(firstSheet);
  }

  for (let s = 0; s < candidateSheets.length; s++) {
    const tallySheet = candidateSheets[s];
    const values = tallySheet.getDataRange().getValues();
    if (values.length < 2) continue;

    const headers = values[0].map(h => String(h || "").trim().toLowerCase());
    const emailCol = headers.findIndex(h => h === "email" || h.includes("email"));
    const nameCol = headers.findIndex(h => h === "name" || h.includes("name"));
    if (emailCol === -1) continue;

    for (let i = 1; i < values.length; i++) {
      if (normalizeEmail(values[i][emailCol]) === email) {
        return {
          tallyFound: true,
          rowNumber: i + 1,
          sheetName: tallySheet.getName(),
          name: nameCol >= 0 ? String(values[i][nameCol] || "") : ""
        };
      }
    }
  }

  return { tallyFound: false };
}

function findBookingByEmail(email) {
  const sheet = getBookingsSheet();
  const values = sheet.getDataRange().getValues();
  if (values.length < 2) return { bookingFound: false };

  const headers = values[0].map(h => String(h || "").trim());
  const emailIndex = headers.indexOf("Email");
  const bookingIdIndex = headers.indexOf("Booking ID");
  const submittedAtIndex = headers.indexOf("Submitted At");
  const nameIndex = headers.indexOf("Name");
  if (emailIndex === -1) return { bookingFound: false };

  for (let i = values.length - 1; i >= 1; i--) {
    if (normalizeEmail(values[i][emailIndex]) === email) {
      return {
        bookingFound: true,
        bookingId: bookingIdIndex >= 0 ? String(values[i][bookingIdIndex] || "") : "",
        submittedAt: submittedAtIndex >= 0 ? String(values[i][submittedAtIndex] || "") : "",
        name: nameIndex >= 0 ? String(values[i][nameIndex] || "") : ""
      };
    }
  }

  return { bookingFound: false };
}

function sendTicketEmail(clean, bookingId, attendeeNumbers) {
  const subject = "Danny's 40th ticket - " + bookingId;
  const attachments = [
    htmlToPdf(buildTicketPdfHtml(clean, bookingId, attendeeNumbers), "Danny40th-Ticket-" + bookingId),
    htmlToPdf(buildWeekendGuidePdfHtml(), "Danny40th-Weekend-Guide")
  ];

  sendBookingEmail({
    to: clean.email,
    subject,
    body: buildTicketEmailBody(clean, bookingId, attendeeNumbers),
    htmlBody: buildTicketEmailHtml(clean, bookingId, attendeeNumbers),
    attachments,
    name: "Danny's 40th"
  });
}

function sendBookingEmail(message) {
  if (isResendEmailConfigured_()) {
    sendResendEmail_(message);
    return;
  }

  try {
    GmailApp.sendEmail(message.to, message.subject, message.body, {
      htmlBody: message.htmlBody,
      attachments: message.attachments,
      name: message.name,
      from: EMAIL_FROM_ALIAS,
      replyTo: EMAIL_FROM_ALIAS
    });
  } catch (err) {
    if (String(err && err.message || err).toLowerCase().includes("service invoked too many times")) {
      throw err;
    }

    try {
      MailApp.sendEmail(message);
    } catch (mailErr) {
      if (isCloudflareEmailConfigured_()) {
        sendCloudflareEmail_(message);
        return;
      }
      throw mailErr;
    }
  }
}

function isResendEmailConfigured_() {
  const props = PropertiesService.getScriptProperties();
  return Boolean(
    props.getProperty(RESEND_API_KEY_PROPERTY) &&
    props.getProperty(RESEND_EMAIL_FROM_PROPERTY)
  );
}

function getEmailConfigDiagnostic_() {
  const props = PropertiesService.getScriptProperties();
  const resendFrom = props.getProperty(RESEND_EMAIL_FROM_PROPERTY) || "";
  const resendReplyTo = props.getProperty(RESEND_EMAIL_REPLY_TO_PROPERTY) || "";
  const cloudflareFrom = props.getProperty(CLOUDFLARE_EMAIL_FROM_PROPERTY) || "";
  return {
    ok: true,
    diagnostic: "emailConfig",
    providerOrder: EMAIL_PROVIDER_ORDER,
    resendConfigured: isResendEmailConfigured_(),
    resendApiKeyPresent: Boolean(props.getProperty(RESEND_API_KEY_PROPERTY)),
    resendFromConfigured: Boolean(resendFrom),
    resendFrom,
    resendReplyTo: resendReplyTo || EMAIL_FROM_ALIAS,
    gmailAlias: EMAIL_FROM_ALIAS,
    cloudflareConfigured: isCloudflareEmailConfigured_(),
    cloudflareAccountIdPresent: Boolean(props.getProperty(CLOUDFLARE_EMAIL_ACCOUNT_ID_PROPERTY)),
    cloudflareApiTokenPresent: Boolean(props.getProperty(CLOUDFLARE_EMAIL_API_TOKEN_PROPERTY)),
    cloudflareFrom: cloudflareFrom || EMAIL_FROM_ALIAS
  };
}

function sendResendEmail_(message) {
  const props = PropertiesService.getScriptProperties();
  const apiKey = props.getProperty(RESEND_API_KEY_PROPERTY);
  const from = props.getProperty(RESEND_EMAIL_FROM_PROPERTY);
  const replyTo = props.getProperty(RESEND_EMAIL_REPLY_TO_PROPERTY) || EMAIL_FROM_ALIAS;
  const payload = {
    from,
    to: [message.to],
    subject: message.subject,
    text: message.body || "",
    html: message.htmlBody || "",
    reply_to: replyTo
  };

  if (message.attachments && message.attachments.length) {
    payload.attachments = message.attachments.map(blob => ({
      filename: blob.getName(),
      content: Utilities.base64Encode(blob.getBytes())
    }));
  }

  const response = UrlFetchApp.fetch("https://api.resend.com/emails", {
    method: "post",
    contentType: "application/json",
    headers: {
      Authorization: "Bearer " + apiKey
    },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });

  const status = response.getResponseCode();
  const text = response.getContentText();
  if (status < 200 || status >= 300) {
    throw new Error("Resend email failed (" + status + "): " + text);
  }
}

function isCloudflareEmailConfigured_() {
  const props = PropertiesService.getScriptProperties();
  return Boolean(
    props.getProperty(CLOUDFLARE_EMAIL_ACCOUNT_ID_PROPERTY) &&
    props.getProperty(CLOUDFLARE_EMAIL_API_TOKEN_PROPERTY)
  );
}

function sendCloudflareEmail_(message) {
  const props = PropertiesService.getScriptProperties();
  const accountId = props.getProperty(CLOUDFLARE_EMAIL_ACCOUNT_ID_PROPERTY);
  const apiToken = props.getProperty(CLOUDFLARE_EMAIL_API_TOKEN_PROPERTY);
  const fromAddress = props.getProperty(CLOUDFLARE_EMAIL_FROM_PROPERTY) || EMAIL_FROM_ALIAS;
  const payload = {
    to: message.to,
    from: {
      address: fromAddress,
      name: message.name || EMAIL_FROM_NAME
    },
    reply_to: {
      address: fromAddress,
      name: message.name || EMAIL_FROM_NAME
    },
    subject: message.subject,
    text: message.body || "",
    html: message.htmlBody || ""
  };

  if (message.attachments && message.attachments.length) {
    payload.attachments = message.attachments.map(blob => ({
      content: Utilities.base64Encode(blob.getBytes()),
      filename: blob.getName(),
      type: blob.getContentType() || "application/octet-stream",
      disposition: "attachment"
    }));
  }

  if (!payload.html) delete payload.html;

  const response = UrlFetchApp.fetch(
    "https://api.cloudflare.com/client/v4/accounts/" + encodeURIComponent(accountId) + "/email/sending/send",
    {
      method: "post",
      contentType: "application/json",
      headers: {
        Authorization: "Bearer " + apiToken
      },
      payload: JSON.stringify(payload),
      muteHttpExceptions: true
    }
  );
  const status = response.getResponseCode();
  const text = response.getContentText();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch (parseErr) {
    // Keep the raw response below for debugging.
  }

  if (status < 200 || status >= 300 || (data && data.success === false)) {
    throw new Error("Cloudflare email failed (" + status + "): " + text);
  }
}

function sendAdminBookingEmail(clean, bookingId, attendeeNumbers, tallyResult) {
  const adminEmail = Session.getEffectiveUser().getEmail();
  if (!adminEmail) return;

  sendBookingEmail(buildAdminBookingEmailMessage_(adminEmail, clean, bookingId, attendeeNumbers, tallyResult, ""));
}

function buildAdminBookingEmailMessage_(to, clean, bookingId, attendeeNumbers, tallyResult, subjectPrefix) {
  const subject = (subjectPrefix || "") + "Danny's 40th booking received - " + clean.name + " - " + formatCurrency(clean.totalPayableToDanny);
  const body = [
    "New booking received.",
    "",
    "Booking reference: " + bookingId,
    "Name: " + clean.name,
    "Email: " + clean.email,
    "Phone: " + clean.phone,
    "Attendee numbers: " + attendeeNumbers.join(", "),
    "",
    "Adults: " + clean.adultCount,
    "Children aged 5+: " + clean.childCount,
    "Under-5s: " + clean.under5Count,
    "",
    "Donation total: " + formatCurrency(clean.donationTotal),
    "Camping payable to Danny: " + formatCurrency(clean.campingPayableToDanny),
    "Total payable to Danny: " + formatCurrency(clean.totalPayableToDanny),
    "Payment status: " + clean.paymentStatus,
    "",
    "Accommodation type: " + clean.accommodationType,
    "Tent camping payment route: " + clean.tentCampingPaymentRoute,
    "Nights: Friday " + clean.fridayNight + ", Saturday " + clean.saturdayNight + ", Sunday " + clean.sundayNight,
    "",
    "Driving and can offer lifts: " + (clean.offerLifts ? "Yes" : "No"),
    "",
    "Tally email found: " + Boolean(tallyResult.tallyFound),
    "Tally row: " + (tallyResult.rowNumber || ""),
    "Previous tally name: " + (tallyResult.name || ""),
    "",
    "Payment link:",
    clean.paymentLink
  ].join("\n");

  return {
    to,
    subject,
    body,
    name: "Danny's 40th"
  };
}

function getEmailSummaries(clean) {
  const nights = [
    clean.fridayNight === "yes" ? "Friday" : null,
    clean.saturdayNight === "yes" ? "Saturday" : null,
    clean.sundayNight === "yes" ? "Sunday" : null
  ].filter(Boolean);

  const attendeeSummary = [];
  if (clean.adultCount) attendeeSummary.push(clean.adultCount + " adult" + (clean.adultCount === 1 ? "" : "s"));
  if (clean.childCount) attendeeSummary.push(clean.childCount + " child" + (clean.childCount === 1 ? "" : "ren"));
  if (clean.under5Count) attendeeSummary.push(clean.under5Count + " under-5" + (clean.under5Count === 1 ? "" : "s"));

  const accommodationSummary = [];
  if (clean.accommodationType === "tent") accommodationSummary.push("Tent camping");
  else if (clean.accommodationType === "glamping") accommodationSummary.push("Glamping");
  else if (clean.accommodationType === "van") accommodationSummary.push("Van / campervan / motorhome");
  else if (clean.accommodationType === "not_staying") accommodationSummary.push("Not staying overnight");
  else if (clean.accommodationType === "not_sure") accommodationSummary.push("Not sure yet");
  else accommodationSummary.push(clean.accommodationType || "Not specified");
  if (nights.length) accommodationSummary.push(nights.join(" and ") + " night" + (nights.length === 1 ? "" : "s"));

  return { nights, attendeeSummary, accommodationSummary };
}

function getVenueBookingPlainText(clean) {
  if (clean.accommodationType === "glamping") {
    return [
      "As you're planning on glamping, please book that directly with The Barge:",
      VENUE_CAMPING_URL,
      "",
      "Spaces are limited, so book quickly."
    ].join("\n");
  }

  if (clean.accommodationType === "van") {
    return [
      "Please book the vehicle you're staying in directly with The Barge:",
      VENUE_CAMPING_URL,
      "",
      "Spaces are limited, especially hard pitches and hookups, so book quickly.",
      "",
      "If you want an electric hookup, you'll need to stay in the \"main field\" (the smaller one nearest the venue) rather than in the Large Camping Field where most of us will be camped.",
      "",
      "Vehicle instructions:",
      VEHICLE_INSTRUCTIONS_GIF_URL
    ].join("\n");
  }

  return "";
}

function getVenueBookingHtml(clean, esc) {
  if (clean.accommodationType === "glamping") {
    return `As you're planning on glamping, please <a href="${esc(VENUE_CAMPING_URL)}" style="color:#a85a1f;">book that directly with The Barge</a>. Spaces are limited, so book quickly.`;
  }

  if (clean.accommodationType === "van") {
    return `<p style="margin:0 0 12px;">Please <a href="${esc(VENUE_CAMPING_URL)}" style="color:#a85a1f;">book the vehicle you're staying in directly with The Barge</a>. Spaces are limited, especially hard pitches and hookups, so book quickly.</p>`
      + `<p style="margin:0 0 12px;">If you want an electric hookup, you'll need to stay in the "main field" (the smaller one nearest the venue) rather than in the Large Camping Field where most of us will be camped.</p>`
      + `<img src="${esc(CAMPING_MAP_URL)}" alt="Campsite map showing the main field and Large Camping Field" style="display:block;width:100%;max-width:560px;height:auto;border:1px solid #d8c8a6;border-radius:4px;margin:8px 0 12px;">`
      + `<img src="${esc(VEHICLE_INSTRUCTIONS_GIF_URL)}" alt="How to book a vehicle pitch with The Barge" style="display:block;width:100%;max-width:560px;height:auto;border:1px solid #d8c8a6;border-radius:4px;margin:8px 0 0;">`;
  }

  return "";
}

function getVenueBookingPdfHtml(clean, esc) {
  if (clean.accommodationType === "glamping") {
    return `As you're planning on glamping, please book that directly with The Barge: <a href="${esc(VENUE_CAMPING_URL)}" style="color:#a85a1f;">${esc(VENUE_CAMPING_URL)}</a>. Spaces are limited, so book quickly.`;
  }

  if (clean.accommodationType === "van") {
    return `<p style="margin:0 0 10px;">Please book the vehicle you're staying in directly with The Barge: <a href="${esc(VENUE_CAMPING_URL)}" style="color:#a85a1f;">${esc(VENUE_CAMPING_URL)}</a>. Spaces are limited, especially hard pitches and hookups, so book quickly.</p>`
      + `<p style="margin:0;">If you want an electric hookup, you'll need to stay in the "main field" (the smaller one nearest the venue) rather than in the Large Camping Field where most of us will be camped.</p>`;
  }

  return "";
}

function getPaymentFollowUpPlainText(clean) {
  if (clean.totalPayableToDanny <= 0) return "";

  const fallback = "If the button doesn't work: " + clean.paymentLink;
  if (clean.campingPayableToDanny > 0) {
    return "Danny will forward your camping money to the venue. " + fallback;
  }

  return fallback;
}

function getPaymentFollowUpHtml(clean, esc) {
  if (clean.totalPayableToDanny <= 0) return "";

  const fallback = `If the button doesn't work: <a href="${esc(clean.paymentLink)}" style="color:#a85a1f;">click here</a>.`;
  if (clean.campingPayableToDanny > 0) {
    return `Danny will forward your camping money to the venue. ${fallback}`;
  }

  return fallback;
}

function getPaymentFollowUpPdfHtml(clean, esc) {
  if (clean.totalPayableToDanny <= 0) return "";

  if (clean.campingPayableToDanny > 0) {
    return "Danny will forward your camping money to the venue.";
  }

  return "";
}


// Plain-text fallback for mail clients that won't render HTML.
function buildTicketEmailBody(clean, bookingId, attendeeNumbers) {
  const s = getEmailSummaries(clean);
  const pay = clean.totalPayableToDanny;
  const venueBookingNote = getVenueBookingPlainText(clean);
  const paymentFollowUp = getPaymentFollowUpPlainText(clean);
  return [
    "Hi " + clean.name + ",",
    "",
    "You're booked for Danny's 40th. Keep this email for your reference and payment details.",
    "",
    "--- YOUR BOOKING ---",
    "Booking reference: " + bookingId,
    "Who: " + (s.attendeeSummary.join(", ") || "-"),
    "Sleeping in: " + s.accommodationSummary.join(", "),
    "Total to pay Danny now: " + formatCurrency(pay),
    "  - " + formatCurrency(clean.donationTotal) + " ticket / event-fund contribution",
    "  - " + formatCurrency(clean.campingPayableToDanny) + " tent camping",
    "",
    pay > 0 ? ("Pay by Starling: " + clean.paymentLink) : "Nothing to pay right now - you're all set.",
    paymentFollowUp,
    "",
    venueBookingNote,
    "",
    "Two PDFs are attached: your ticket, and the full weekend guide (plan, lineup, costumes and what to bring).",
    "",
    "See you there,",
    "Danny",
    "The Barge Inn, Honey Street, Pewsey SN9 5PS - 24-27 July 2026"
  ].join("\n");
}

// HTML email: important booking info only. The weekend plan rides along as a PDF.
function buildTicketEmailHtml(clean, bookingId, attendeeNumbers) {
  const s = getEmailSummaries(clean);
  const esc = (v) => String(v == null ? "" : v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const pay = clean.totalPayableToDanny;
  const p = (t) => `<p style="margin:0 0 12px;font-family:Georgia,'Times New Roman',serif;font-size:15px;line-height:1.6;color:#2b2118;">${t}</p>`;
  const venueBookingHtml = getVenueBookingHtml(clean, esc);
  const directBookingNote = venueBookingHtml
    ? `<div style="margin:14px 0 16px;font-family:Georgia,'Times New Roman',serif;font-size:15px;line-height:1.6;color:#8a6d3b;">${venueBookingHtml}</div>`
    : "";
  const paymentFollowUpHtml = getPaymentFollowUpHtml(clean, esc);

  const payBlock = pay > 0
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:16px 0 6px;"><tr><td style="border-radius:4px;background:#a85a1f;"><a href="${esc(clean.paymentLink)}" style="display:inline-block;padding:14px 32px;font-family:Georgia,serif;font-size:17px;font-weight:bold;color:#ffffff;text-decoration:none;">Pay ${esc(formatCurrency(pay))} by Starling</a></td></tr></table>`
      + (paymentFollowUpHtml ? `<p style="margin:4px 0 0;font-family:Georgia,serif;font-size:13px;line-height:1.5;color:#6b5d4a;">${paymentFollowUpHtml}</p>` : "")
    : `<p style="margin:12px 0 0;font-family:Georgia,serif;font-size:16px;font-weight:bold;color:#2e7b7a;">Nothing to pay right now  -  you're all set.</p>`;

  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#e7dcc6;padding:24px 12px;">`
    + `<tr><td align="center">`
    + `<table role="presentation" width="640" cellpadding="0" cellspacing="0" border="0" style="max-width:640px;width:100%;background:#fbf7ec;border:1px solid #d8c8a6;border-radius:8px;overflow:hidden;">`
    + `<tr><td style="background:#2b2118;padding:26px 32px;text-align:center;">`
    + `<div style="font-family:Georgia,'Times New Roman',serif;font-size:34px;letter-spacing:1px;color:#e8c98a;">Danny's 40th</div>`
    + `<div style="font-family:Georgia,serif;font-size:17px;color:#b9a98a;margin-top:6px;">The Barge Inn, Honey Street &middot; 24-27 July 2026</div>`
    + `</td></tr>`
    + `<tr><td style="padding:26px 32px 28px;">`
    + p(`Hi ${esc(clean.name)}, you're booked in. Here are the important bits  -  keep this email so you can always find your reference and payment details.`)
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-left:4px solid #a85a1f;background:#f3ead6;border-radius:0 6px 6px 0;">`
    + `<tr><td style="padding:18px 20px;">`
    + `<p style="margin:0 0 4px;font-family:Georgia,serif;font-size:12px;letter-spacing:1px;text-transform:uppercase;color:#8a6d3b;">Booking reference</p>`
    + `<p style="margin:0 0 14px;font-family:Georgia,serif;font-size:26px;font-weight:bold;color:#2b2118;">${esc(bookingId)}</p>`
    + `<p style="margin:0 0 4px;font-family:Georgia,serif;font-size:15px;color:#2b2118;"><strong>Who:</strong> ${esc(s.attendeeSummary.join(", ") || " - ")}</p>`
    + `<p style="margin:0 0 4px;font-family:Georgia,serif;font-size:15px;color:#2b2118;"><strong>Sleeping in:</strong> ${esc(s.accommodationSummary.join(", "))}</p>`
    + `<p style="margin:14px 0 2px;font-family:Georgia,serif;font-size:15px;color:#2b2118;"><strong>Total to pay Danny now: ${esc(formatCurrency(pay))}</strong></p>`
    + `<p style="margin:0;font-family:Georgia,serif;font-size:14px;color:#5c4f3c;">${esc(formatCurrency(clean.donationTotal))} ticket / event-fund &middot; ${esc(formatCurrency(clean.campingPayableToDanny))} tent camping</p>`
    + payBlock
    + `</td></tr></table>`
    + directBookingNote
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:6px;border:1px solid #d8c8a6;background:#ffffff;border-radius:6px;"><tr><td style="padding:14px 18px;">`
    + `<p style="margin:0;font-family:Georgia,serif;font-size:14px;line-height:1.6;color:#2b2118;">&#128206; Two PDFs are attached  -  <strong>your ticket</strong> and <strong>the weekend guide</strong> (plan, lineup, costumes and what to bring).</p>`
    + `</td></tr></table>`
    + `<p style="margin:18px 0 0;font-family:Georgia,serif;font-size:14px;line-height:1.6;color:#5c4f3c;">See you there,<br><br>Danny</p>`
    + `</td></tr>`
    + `</table>`
    + `</td></tr>`
    + `</table>`;
}

// Shared weekend content (mirrors theplan.html) used by the Weekend Guide PDF.
function weekendSectionsHtml() {
  let sectionCount = 0;
  const head = (t) => {
    const topMargin = sectionCount === 0 ? 0 : 12;
    sectionCount += 1;
    return `<h2 style="margin:${topMargin}px 0 4px;font-family:Georgia,'Times New Roman',serif;font-size:17px;color:#a85a1f;">${t}</h2>`;
  };
  const p = (t) => `<p style="margin:0 0 8px;font-family:Georgia,'Times New Roman',serif;font-size:13px;line-height:1.42;color:#2b2118;">${t}</p>`;
  const ul = (items) => `<ul style="margin:2px 0 8px;padding-left:18px;font-family:Georgia,serif;font-size:13px;line-height:1.35;color:#2b2118;">${items}</ul>`;
  const campingMap = getPdfImageHtml_(CAMPING_MAP_URL, "Campsite map showing the main field and Large Camping Field", "8px 0 10px");
  const lineup = ["Open Decks B2B2B", "Algorithmic", "Anorak", "Gizmode &amp; Breakwhore", "Golgot", "Myr", "Salander", "S.Murk", "The Mighty Rick", "The Panger"].map((n) => `<li>${n}</li>`).join("");
  const gazebos = ["Fairy lights / nice lighting", "Rugs / blankets / cushions", "Folding tables", "Camping chairs", "Bunting / fabric / decor", "Battery lights", "Tarps / ground sheets"].map((n) => `<li>${n}</li>`).join("");
  return head("Arrival")
    + p(`When you get there, tell the staff at the check-in hut you've arrived and they'll point you in the right direction. If you don't mind a load of noise, camp in The Naughty Corner (I promise I didn't name it)  -  but don't complain if we keep you up. Everyone else: head for Family Camping, or choose your own adventure.`)
    + campingMap
    + head("Lifts")
    + p(`Need one, or offering one? Sort it in the <a href="${LIFT_POOL_URL}" style="color:#a85a1f;">lift pool</a>. Ask Danny for the password.`)
    + head("Friday night  -  bring a dish")
    + p(`Bring something to add to a big shared meal at the campsite, 8pm in the Naughty Corner. There's a night on at The Barge too if you fancy dipping in, plus the pub and a campsite firepit to hang around.`)
    + head("Saturday daytime  -  games, installations &amp; jams")
    + p(`Get there nice and early if you're arriving Saturday. Duncan runs his Altogether Games, there'll be interactive installations in the barn and campsite, and an audio-electronics jam anyone can join in the late afternoon / early evening.`)
    + head("Saturday night  -  loadsa music!")
    + p(`DJs in the barn. Current lineup:`)
    + ul(lineup)
    + p(`<strong>Get dressed up!</strong> Go shiny, or work from the what3words costume list on the <a href="${COSTUMES_URL}" style="color:#a85a1f;">Costumes page</a>.`)
    + head("Sunday daytime  -  roast &amp; Avebury")
    + p(`A carvery at the pub (lots of dietary allowances  -  ring ahead with questions, we may do a big preorder), then a wander round the stones at nearby Avebury for anyone with the energy.`)
    + head("Sunday evening  -  cinema in the barn")
    + p(`We'll watch some stoopid B-movies and BangFace-TV madness. We'll work out closer to the time whether we need a watershed!`)
    + head("Gazebos please! Help build the Naughty Corner")
    + p(`I want the Naughty Corner to be a really nice place to hang out. Gazebos are the big one  -  if you can bring one, please do. Also handy:`)
    + ul(gazebos)
    + p(`One important thing: If you want an electric hookup for your van you'll need to stay in the "main field" (the smaller one nearest the venue) rather than in the Large Camping Field where most of us will be camped. I'm fairly sure we can have vans in the Large Camping Field with us as their site lets you book them in there.`);
}

function pdfDocShell(title, innerHtml, options) {
  const titleBottomMargin = options && options.compactAfterTitle ? 6 : 14;
  const headerBottomMargin = options && options.compactAfterTitle ? 8 : 18;
  const bodyPadding = options && options.compact ? "24px 32px" : "32px 36px";
  return `<html><head><meta charset="utf-8"></head>`
    + `<body style="margin:0;padding:${bodyPadding};font-family:Georgia,'Times New Roman',serif;color:#2b2118;">`
    + `<div style="border-bottom:2px solid #a85a1f;padding-bottom:8px;margin-bottom:${headerBottomMargin}px;">`
    + `<div style="font-size:23px;color:#2b2118;margin-bottom:5px;">Danny's 40th</div>`
    + `<div style="font-size:11px;color:#8a6d3b;">The Barge Inn, Honey Street, Pewsey SN9 5PS &middot; 24-27 July 2026</div>`
    + `</div>`
    + `<h1 style="font-size:21px;line-height:1.05;color:#a85a1f;margin:0 0 ${titleBottomMargin}px;padding:0;">${title}</h1>`
    + innerHtml
    + `</body></html>`;
}

function buildTicketPdfHtml(clean, bookingId, attendeeNumbers) {
  const s = getEmailSummaries(clean);
  const esc = (v) => String(v == null ? "" : v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const pay = clean.totalPayableToDanny;
  const venueBookingPdfHtml = getVenueBookingPdfHtml(clean, esc);
  const paymentFollowUpPdfHtml = getPaymentFollowUpPdfHtml(clean, esc);
  const row = (label, value) => `<tr><td style="padding:6px 10px;border:1px solid #d8c8a6;font-size:13px;color:#8a6d3b;width:38%;">${label}</td><td style="padding:6px 10px;border:1px solid #d8c8a6;font-size:14px;color:#2b2118;">${value}</td></tr>`;
  const inner = `<div style="font-size:13px;color:#8a6d3b;text-transform:uppercase;letter-spacing:1px;margin-bottom:2px;">Booking reference</div>`
    + `<div style="font-size:30px;font-weight:bold;margin-bottom:24px;">${esc(bookingId)}</div>`
    + `<table cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;width:100%;max-width:520px;">`
    + row("Name", esc(clean.name))
    + row("Who", esc(s.attendeeSummary.join(", ") || " - "))
    + row("Sleeping in", esc(s.accommodationSummary.join(", ")))
    + row("Ticket / event-fund", esc(formatCurrency(clean.donationTotal)))
    + row("Tent camping", esc(formatCurrency(clean.campingPayableToDanny)))
    + row("<strong>Total to pay Danny now</strong>", `<strong>${esc(formatCurrency(pay))}</strong>`)
    + `</table>`
    + (pay > 0
        ? `<p style="font-size:14px;margin:24px 0 8px;">Pay by Starling - <a href="${esc(clean.paymentLink)}" style="color:#a85a1f;">Click here</a></p>`
          + (paymentFollowUpPdfHtml ? `<p style="font-size:12px;color:#6b5d4a;margin:0;">${paymentFollowUpPdfHtml}</p>` : "")
        : `<p style="font-size:14px;color:#2e7b7a;margin:18px 0 0;font-weight:bold;">Nothing to pay right now  -  you're all set.</p>`)
    + (venueBookingPdfHtml
        ? `<div style="font-size:12px;color:#8a6d3b;margin:18px 0 0;">${venueBookingPdfHtml}</div>`
        : "");
  return pdfDocShell("Your ticket", inner);
}

function buildWeekendGuidePdfHtml() {
  return pdfDocShell("Weekend guide", weekendSectionsHtml(), { compactAfterTitle: true, compact: true });
}

function htmlToPdf(html, name) {
  return Utilities.newBlob(html, "text/html", name + ".html").getAs("application/pdf").setName(name + ".pdf");
}

function getPdfImageHtml_(url, alt, margin) {
  const dataUri = getImageDataUri_(url);
  if (!dataUri) return "";
  return `<img src="${dataUri}" alt="${alt}" style="display:block;width:100%;max-width:500px;height:auto;border:1px solid #d8c8a6;margin:${margin};">`;
}

function getImageDataUri_(url) {
  try {
    const response = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    const status = response.getResponseCode();
    if (status < 200 || status >= 300) return "";
    const blob = response.getBlob();
    const contentType = blob.getContentType() || "image/jpeg";
    return "data:" + contentType + ";base64," + Utilities.base64Encode(blob.getBytes());
  } catch (err) {
    return "";
  }
}

function getTicketEmailPreviewCases_() {
  return [
    {
      type: "van",
      bookingId: "D40-PREVIEW-VAN",
      attendeeNumbers: [1, 2],
      name: "Preview Van",
      accommodationType: "van",
      tentCampingPaymentRoute: "not_applicable"
    },
    {
      type: "glamping",
      bookingId: "D40-PREVIEW-GLAMP",
      attendeeNumbers: [3, 4],
      name: "Preview Glamping",
      accommodationType: "glamping",
      tentCampingPaymentRoute: "not_applicable"
    },
    {
      type: "tent-pay-through-danny",
      bookingId: "D40-PREVIEW-TENT-DANNY",
      attendeeNumbers: [5, 6],
      name: "Preview Tent Danny",
      accommodationType: "tent",
      tentCampingPaymentRoute: "pay_through_danny"
    },
    {
      type: "tent-pay-venue",
      bookingId: "D40-PREVIEW-TENT-VENUE",
      attendeeNumbers: [7, 8],
      name: "Preview Tent Venue",
      accommodationType: "tent",
      tentCampingPaymentRoute: "pay_venue_arrival"
    }
  ];
}

function buildPreviewClean_(preview) {
  return validateAndCleanPayload({
    submittedAt: new Date().toISOString(),
    leadFirstName: "Preview",
    leadLastName: preview.type,
    name: preview.name,
    email: Session.getEffectiveUser().getEmail(),
    phone: "00000000000",
    adultCount: 2,
    childCount: 0,
    under5Count: 0,
    donationPerAdult: 25,
    accommodationType: preview.accommodationType,
    fridayNight: "yes",
    saturdayNight: "yes",
    sundayNight: "no",
    tentCampingPaymentRoute: preview.tentCampingPaymentRoute,
    trustConfirm: true,
    detailsConfirm: true,
    manualPaymentConfirm: true,
    paymentLink: PAYMENT_LINK
  });
}

function createTicketPdfPreviewFiles() {
  const previews = getTicketEmailPreviewCases_();

  return previews.map(preview => {
    const clean = buildPreviewClean_(preview);
    const ticketPdf = DriveApp.createFile(htmlToPdf(buildTicketPdfHtml(clean, preview.bookingId, preview.attendeeNumbers), "Preview-" + preview.bookingId + "-Ticket"));
    const guidePdf = DriveApp.createFile(htmlToPdf(buildWeekendGuidePdfHtml(), "Preview-" + preview.bookingId + "-Weekend-Guide"));
    Logger.log(preview.type + " ticket PDF: " + ticketPdf.getUrl());
    Logger.log(preview.type + " weekend guide PDF: " + guidePdf.getUrl());
    return {
      type: preview.type,
      ticketPdfUrl: ticketPdf.getUrl(),
      weekendGuidePdfUrl: guidePdf.getUrl()
    };
  });
}

function createAllEmailPreviewFiles() {
  const stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyyMMdd-HHmmss");
  const folder = DriveApp.createFolder("Danny40th-email-previews-" + stamp);
  const results = [];

  getTicketEmailPreviewCases_().forEach(preview => {
    const clean = buildPreviewClean_(preview);
    const baseName = previewFileName_(preview.type + "-" + preview.bookingId);
    const adminMessage = buildAdminBookingEmailMessage_(
      Session.getEffectiveUser().getEmail(),
      clean,
      preview.bookingId,
      preview.attendeeNumbers,
      { tallyFound: false, rowNumber: "", name: "Preview only" },
      "PREVIEW admin - "
    );

    const ticketText = folder.createFile(baseName + "-customer-email.txt", buildTicketEmailBody(clean, preview.bookingId, preview.attendeeNumbers), MimeType.PLAIN_TEXT);
    const ticketHtml = folder.createFile(Utilities.newBlob(buildTicketEmailHtml(clean, preview.bookingId, preview.attendeeNumbers), "text/html", baseName + "-customer-email.html"));
    const adminText = folder.createFile(baseName + "-admin-email.txt", adminMessage.body, MimeType.PLAIN_TEXT);
    const ticketPdf = folder.createFile(htmlToPdf(buildTicketPdfHtml(clean, preview.bookingId, preview.attendeeNumbers), baseName + "-ticket"));
    const guidePdf = folder.createFile(htmlToPdf(buildWeekendGuidePdfHtml(), baseName + "-weekend-guide"));

    Logger.log(preview.type + " customer email text: " + ticketText.getUrl());
    Logger.log(preview.type + " customer email HTML: " + ticketHtml.getUrl());
    Logger.log(preview.type + " admin email text: " + adminText.getUrl());
    Logger.log(preview.type + " ticket PDF: " + ticketPdf.getUrl());
    Logger.log(preview.type + " weekend guide PDF: " + guidePdf.getUrl());

    results.push({
      type: preview.type,
      customerEmailTextUrl: ticketText.getUrl(),
      customerEmailHtmlUrl: ticketHtml.getUrl(),
      adminEmailTextUrl: adminText.getUrl(),
      ticketPdfUrl: ticketPdf.getUrl(),
      weekendGuidePdfUrl: guidePdf.getUrl()
    });
  });

  Logger.log("Preview folder: " + folder.getUrl());
  return {
    folderUrl: folder.getUrl(),
    previews: results
  };
}

function previewFileName_(value) {
  return String(value || "preview").replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
}

function sendTicketEmailPreviewsToMe() {
  const recipient = Session.getEffectiveUser().getEmail();
  if (!recipient) throw new Error("No effective user email found for preview recipient.");

  getTicketEmailPreviewCases_().forEach(preview => {
    const clean = buildPreviewClean_(preview);
    const attachments = [
      htmlToPdf(buildTicketPdfHtml(clean, preview.bookingId, preview.attendeeNumbers), "Preview-" + preview.bookingId + "-Ticket"),
      htmlToPdf(buildWeekendGuidePdfHtml(), "Preview-" + preview.bookingId + "-Weekend-Guide")
    ];

    sendBookingEmail({
      to: recipient,
      subject: "PREVIEW Danny's 40th ticket - " + preview.bookingId,
      body: buildTicketEmailBody(clean, preview.bookingId, preview.attendeeNumbers),
      htmlBody: buildTicketEmailHtml(clean, preview.bookingId, preview.attendeeNumbers),
      attachments,
      name: "Danny's 40th"
    });

    sendBookingEmail(buildAdminBookingEmailMessage_(
      recipient,
      clean,
      preview.bookingId,
      preview.attendeeNumbers,
      { tallyFound: false, rowNumber: "", name: "Preview only" },
      "PREVIEW admin - "
    ));
  });
}

function sendAllEmailPreviewsToMe() {
  sendTicketEmailPreviewsToMe();
}

function testResendEmailToMe() {
  const recipient = Session.getEffectiveUser().getEmail();
  if (!recipient) throw new Error("No effective user email found for test recipient.");
  if (!isResendEmailConfigured_()) {
    throw new Error(
      "Resend email is not configured. Set script properties " +
      RESEND_API_KEY_PROPERTY + " and " +
      RESEND_EMAIL_FROM_PROPERTY + ". Optional: " +
      RESEND_EMAIL_REPLY_TO_PROPERTY + "."
    );
  }

  sendResendEmail_({
    to: recipient,
    subject: "PREVIEW Resend email test - Danny's 40th",
    body: "Resend is configured for Danny's 40th.",
    htmlBody: "<p>Resend is configured for Danny's 40th.</p>",
    name: "Danny's 40th"
  });
}

function testEmailConfig() {
  const diagnostic = getEmailConfigDiagnostic_();
  Logger.log(JSON.stringify(diagnostic, null, 2));
  return diagnostic;
}

function testCloudflareEmailToMe() {
  const recipient = Session.getEffectiveUser().getEmail();
  if (!recipient) throw new Error("No effective user email found for test recipient.");
  if (!isCloudflareEmailConfigured_()) {
    throw new Error(
      "Cloudflare email is not configured. Set script properties " +
      CLOUDFLARE_EMAIL_ACCOUNT_ID_PROPERTY + " and " +
      CLOUDFLARE_EMAIL_API_TOKEN_PROPERTY + ". Optional: " +
      CLOUDFLARE_EMAIL_FROM_PROPERTY + "."
    );
  }

  sendCloudflareEmail_({
    to: recipient,
    subject: "PREVIEW Cloudflare email test - Danny's 40th",
    body: "Cloudflare Email Sending is configured for Danny's 40th.",
    htmlBody: "<p>Cloudflare Email Sending is configured for Danny's 40th.</p>",
    name: "Danny's 40th"
  });
}

function createBookingId() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let token = "";
  for (let i = 0; i < 6; i++) {
    token += alphabet.charAt(Math.floor(Math.random() * alphabet.length));
  }
  return "D40-" + token;
}

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

function formatCurrency(value) {
  return "£" + Number(value || 0).toFixed(2);
}

function json(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
