import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { get } from '@vercel/blob';

function getAdminAuth() {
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
  return getAuth();
}

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const authHeader = String(req.headers.authorization || '');
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!idToken) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const decoded = await getAdminAuth().verifyIdToken(idToken);
    if (decoded.admin !== true) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const url = new URL(req.url, 'http://localhost');
    const pathname = String(url.searchParams.get('path') || '');
    if (!pathname.startsWith('quote-uploads/')) {
      return res.status(400).json({ error: 'Invalid path' });
    }

    const result = await get(pathname, { access: 'private' });
    if (!result || result.statusCode !== 200 || !result.stream) {
      return res.status(404).json({ error: 'File not found' });
    }

    const contentType = result.blob?.contentType || 'application/octet-stream';
    const fileName = pathname.split('/').pop() || 'drawing';
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `inline; filename="${fileName.replace(/"/g, '')}"`);
    res.setHeader('Cache-Control', 'private, no-store');

    const reader = result.stream.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(Buffer.from(value));
    }
    return res.end();
  } catch (err) {
    console.error('Download error:', err);
    return res.status(500).json({ error: 'Failed to download file' });
  }
}
