# Blanket Run frontend

Responsive React + Vite frontend for the Blanket Run winter donation and distribution platform.

## Run locally

```sh
npm install
npm run dev
```

Create a production build with `npm run build`; check code with `npm run lint`.

## Interactive preview

The public home page, registration request, approval status, and Admin, Donor, Volunteer, and Collection Centre dashboards are available in preview mode. Use the role preview buttons on the login page to explore. Actions update sample data saved in this browser; **Reset demo data** in a dashboard restores the original sample records.

Preview approval, role selection, and dashboard state are not authentication or authorization. No passwords are saved by the frontend. The login form calls the API only when `VITE_API_BASE_URL` is configured; until then it explicitly reports that sign-in is unavailable. Admin accounts are not publicly selectable during registration.

## Backend integration

Set `VITE_API_BASE_URL` in a local `.env` file when the API is ready. `src/services/api.js` is the central fetch layer and `src/services/mockStore.js` keeps browser-persisted preview data separate. Wire API endpoints and response contracts to the database/API design before production; authorization, account status, role checks, password activation, and all sensitive operations must be enforced server-side. The database design PDF was not present in this frontend workspace, so the preview records use consistent status values but do not claim to implement that contract.
