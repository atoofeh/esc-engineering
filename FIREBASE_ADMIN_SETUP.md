# Firebase setup for the product admin panel

`admin.html` uses Firebase Authentication for sign-in and requires the signed-in account to carry the Firebase custom claim `admin: true`. It does not create accounts and it never stores a password in this project.

## 1. Add the Firebase web app config

1. In the Firebase console, open the project and add a Web app (or open its existing Web app settings).
2. Copy the Web app config object.
3. Copy `firebase-config.example.js` to `firebase-config.js` and replace the `YOUR_...` values with that config.
4. Add the admin site?s deployed hostname to Firebase Authentication?s Authorized domains.

The Web app config is public client configuration. Do not put a service-account JSON file, private key, or user password in `firebase-config.js`.

## 2. Enable password sign-in

In Firebase Authentication, enable **Email/Password** and create the admin user. This panel uses Firebase?s email-and-password sign-in; Firebase does not provide a username-and-password provider by itself.

## 3. Give the user the admin claim

Use a trusted environment with Firebase Admin SDK credentials, never browser code. After installing `firebase-admin`, run an administrative script similar to:

```js
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

initializeApp({ credential: applicationDefault() });
await getAuth().setCustomUserClaims('FIREBASE_USER_UID', { admin: true });
```

Get the UID from the user?s Authentication record. Do not share or commit the service-account credentials. Have the user sign out and back in after changing claims so Firebase issues a token with the new claim.

## 4. Deploy

Serve `admin.html` and `firebase-config.js` over HTTPS. The page imports Firebase?s modular browser SDK from Google?s CDN, so the host needs internet access. Opening it directly as a `file://` URL will not work reliably.

The existing admin workflow remains local: it edits the embedded product catalog and downloads a ZIP containing the updated `index.html` plus newly added product files. Firebase authenticates the admin; it does not store or publish the product catalog.
