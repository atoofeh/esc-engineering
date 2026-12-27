import crypto from 'node:crypto';
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';

const VALID_SERVICES = new Set(['plumbing_mechanical', 'heat_pump', 'pool_jacuzzi', 'underfloor_heating']);
const VALID_PROJECT_TYPES = new Set(['residential_villa', 'private_housing', 'housing_projects', 'commercial_complex']);
const VALID_FLOORS = new Set(['second_basement', 'first_basement', 'ground', 'first', 'second', 'third', 'roof']);
const VALID_WORKS = new Set(['hot_cold_water', 'underfloor_heating', 'radiator_heating', 'room_temp_controls', 'insulation_fixing']);
const VALID_QUOTATIONS = new Set(['heat_pump_heating', 'heat_pump_hot_water', 'gas_boiler_floors', 'gas_boiler_room_cylinder', 'other_drainage_works', 'other']);
const VALID_FILE_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png']);

function getDb() {
  if (!getApps().length) {
    const jsonRaw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (jsonRaw) {
      initializeApp({ credential: cert(JSON.parse(jsonRaw)) });
    } else {
      const projectId = process.env.FIREBASE_PROJECT_ID;
      const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
      const privateKey = (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n');
      if (!projectId || !clientEmail || !privateKey) {
        throw new Error('Missing Firebase Admin environment variables');
      }
      initializeApp({ credential: cert({ projectId, clientEmail, privateKey }) });
    }
  }
  return getFirestore();
}

function cleanText(val, maxLen = 200) {
  return String(val || '').replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, maxLen);
}

function normalizeDigits(str) {
  return String(str || '')
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0));
}

function normalizePhone(raw) {
  const ascii = normalizeDigits(raw).trim();
  const hasPlus = ascii.startsWith('+');
  const digits = ascii.replace(/\D/g, '');
  return hasPlus ? '+' + digits : digits;
}

function isValidPhone(p) {
  if (!p) return false;
  return /^07[789]\d{7}$/.test(p) || /^07\d{8}$/.test(p) || /^\+9627\d{8}$/.test(p) || /^009627\d{8}$/.test(p) || /^\+[1-9]\d{6,14}$/.test(p) || /^00[1-9]\d{6,14}$/.test(p);
}

function isValidEmail(v) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
}

function getAmmanDateParts() {
  const now = new Date();
  const ammanDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Amman', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(now);
  const year = ammanDate.slice(0, 4);
  return { ammanDate, year };
}

async function checkRateLimit(db, req) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
  const hash = crypto.createHash('sha256').update(ip).digest('hex').slice(0, 24);
  const ref = db.collection('rateLimits').doc(hash);
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;
  const maxHits = 5;

  const allowed = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.exists ? snap.data() : { count: 0, resetAt: now + windowMs };
    if (now > data.resetAt) {
      tx.set(ref, { count: 1, resetAt: now + windowMs });
      return true;
    }
    if (data.count >= maxHits) return false;
    tx.set(ref, { count: data.count + 1, resetAt: data.resetAt });
    return true;
  });
  return allowed;
}

async function sendNotificationEmail(docData) {
  const apiKey = process.env.RESEND_API_KEY;
  const to = process.env.QUOTE_NOTIFY_EMAIL;
  if (!apiKey || !to) return;
  const from = process.env.RESEND_FROM_EMAIL || 'ESC Engineering <onboarding@resend.dev>';
  const recipients = to.split(',').map((s) => s.trim()).filter(Boolean);
  if (!recipients.length) return;

  const html = `
    <div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;line-height:1.7">
      <h2>طلب دراسة كميات وأسعار جديد: ${docData.referenceNumber}</h2>
      <p><strong>التاريخ:</strong> ${docData.ammanDate}</p>
      <p><strong>مشروع السادة:</strong> ${docData.project.ownerName}</p>
      <p><strong>رقم التلفون:</strong> <span dir="ltr">${docData.project.phone}</span></p>
      <p><strong>الموقع:</strong> ${docData.project.location}</p>
      <p><strong>نوع المشروع:</strong> ${docData.project.projectType}</p>
      <p><strong>الخدمة المطلوبة:</strong> ${docData.requestedService || '-'}</p>
      <p><strong>عدد الطوابق:</strong> ${docData.floors.length}</p>
      <p><strong>عدد المرفقات:</strong> ${docData.attachments.length}</p>
      <p>يمكنكم مراجعة كامل التفاصيل وطباعة النموذج من لوحة الإدارة.</p>
    </div>
  `;

  await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from,
      to: recipients,
      subject: `طلب دراسة كميات وأسعار جديد (${docData.referenceNumber}) - ${docData.project.ownerName}`,
      html
    })
  });
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    if (body.companyWebsite) {
      return res.status(400).json({ error: 'Invalid submission' });
    }

    const db = getDb();
    const allowed = await checkRateLimit(db, req);
    if (!allowed) {
      return res.status(429).json({ error: 'Too many requests. Please try again later.' });
    }

    const requestedService = VALID_SERVICES.has(body.requestedService) ? body.requestedService : null;
    const language = body.language === 'en' ? 'en' : 'ar';

    const p = body.project || {};
    const ownerName = cleanText(p.ownerName, 160);
    const phone = normalizePhone(p.phone);
    const email = cleanText(p.email, 160);
    const location = cleanText(p.location, 200);
    const projectType = VALID_PROJECT_TYPES.has(p.projectType) ? p.projectType : '';
    const supervisingEngineerName = cleanText(p.supervisingEngineerName, 160);
    const supervisingEngineerPhone = p.supervisingEngineerPhone ? normalizePhone(p.supervisingEngineerPhone) : '';
    const mechanicalTechName = cleanText(p.mechanicalTechName, 160);
    const mechanicalTechPhone = p.mechanicalTechPhone ? normalizePhone(p.mechanicalTechPhone) : '';

    if (!ownerName || !location || !isValidPhone(phone) || !projectType) {
      return res.status(400).json({ error: 'Missing or invalid project/contact fields' });
    }
    if (email && !isValidEmail(email)) {
      return res.status(400).json({ error: 'Invalid email address' });
    }
    if (supervisingEngineerPhone && !isValidPhone(supervisingEngineerPhone)) {
      return res.status(400).json({ error: 'Invalid supervising engineer phone' });
    }
    if (mechanicalTechPhone && !isValidPhone(mechanicalTechPhone)) {
      return res.status(400).json({ error: 'Invalid mechanical technician phone' });
    }

    const floors = Array.isArray(body.floors) ? body.floors.filter((f) => VALID_FLOORS.has(f)) : [];
    if (!floors.length) {
      return res.status(400).json({ error: 'At least one floor is required' });
    }

    const rawFloorWorks = body.floorWorks && typeof body.floorWorks === 'object' ? body.floorWorks : {};
    const floorWorks = {};
    let hasAnyFloorWork = false;
    floors.forEach((fk) => {
      const works = Array.isArray(rawFloorWorks[fk]) ? rawFloorWorks[fk].filter((w) => VALID_WORKS.has(w)) : [];
      floorWorks[fk] = [...new Set(works)];
      if (floorWorks[fk].length) hasAnyFloorWork = true;
    });

    const rawQuot = body.quotationRequests || {};
    const qItems = Array.isArray(rawQuot.items) ? [...new Set(rawQuot.items.filter((q) => VALID_QUOTATIONS.has(q)))] : [];
    const otherText = qItems.includes('other') ? cleanText(rawQuot.otherText, 300) : '';
    if (qItems.includes('other') && !otherText) {
      return res.status(400).json({ error: 'Other quotation detail is required' });
    }

    const notes = cleanText(body.notes, 1000);
    if (!hasAnyFloorWork && !qItems.length && !requestedService && !notes) {
      return res.status(400).json({ error: 'Please select at least one work, quotation item, service, or note' });
    }
    if (body.consentAccepted !== true) {
      return res.status(400).json({ error: 'Consent is required' });
    }

    const rawAttachments = Array.isArray(body.attachments) ? body.attachments : [];
    if (rawAttachments.length > 5) {
      return res.status(400).json({ error: 'Too many attachments' });
    }
    const attachments = [];
    for (const att of rawAttachments) {
      const contentType = String(att?.contentType || '');
      const size = Number(att?.size || 0);
      const storagePath = String(att?.storagePath || '');
      const name = cleanText(att?.name, 180);
      if (!VALID_FILE_TYPES.has(contentType) || size <= 0 || size > 10 * 1024 * 1024 || !storagePath.startsWith('quote-uploads/') || !name) {
        return res.status(400).json({ error: 'Invalid attachment metadata' });
      }
      attachments.push({ name, contentType, size, storagePath });
    }

    const { ammanDate, year } = getAmmanDateParts();
    const counterRef = db.collection('counters').doc(`quoteRequests_${year}`);
    const reqRef = db.collection('quoteRequests').doc();

    const referenceNumber = await db.runTransaction(async (tx) => {
      const snap = await tx.get(counterRef);
      const nextSeq = (snap.exists ? Number(snap.data().seq || 0) : 0) + 1;
      tx.set(counterRef, { seq: nextSeq, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      const refNum = `ESC-${year}-${String(nextSeq).padStart(4, '0')}`;
      const docData = {
        referenceNumber: refNum,
        ammanDate,
        createdAt: FieldValue.serverTimestamp(),
        status: 'new',
        requestedService,
        language,
        project: {
          ownerName, phone, email, location, projectType,
          supervisingEngineerName, supervisingEngineerPhone,
          mechanicalTechName, mechanicalTechPhone
        },
        floors,
        floorWorks,
        quotationRequests: { items: qItems, otherText },
        notes,
        attachments,
        consentAccepted: true,
        internal: {
          followUpEngineer: '',
          internalNotes: '',
          updatedAt: FieldValue.serverTimestamp()
        }
      };
      tx.set(reqRef, docData);
      return refNum;
    });

    // Non-blocking email notification
    try {
      await sendNotificationEmail({
        referenceNumber,
        ammanDate,
        requestedService,
        project: { ownerName, phone, location, projectType },
        floors,
        attachments
      });
    } catch (emailErr) {
      console.error('Quote notification email failed:', emailErr);
    }

    return res.status(201).json({ referenceNumber });
  } catch (err) {
    console.error('Quote request API error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

