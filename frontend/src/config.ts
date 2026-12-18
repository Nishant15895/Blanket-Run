// Runtime config, read from Vite env vars (VITE_* only; Vite inlines them at build time).
// Locally: copy .env.example to .env. On Amplify Hosting: set them under App settings → Environment variables.
// The app currently runs on the in-browser mock backend, so missing values only produce a warning.

const env = {
  VITE_API_URL: import.meta.env.VITE_API_URL as string | undefined,
  VITE_COGNITO_USER_POOL_ID: import.meta.env.VITE_COGNITO_USER_POOL_ID as string | undefined,
  VITE_COGNITO_CLIENT_ID: import.meta.env.VITE_COGNITO_CLIENT_ID as string | undefined,
  VITE_AWS_REGION: import.meta.env.VITE_AWS_REGION as string | undefined,
}

const missing = Object.entries(env)
  .filter(([, value]) => !value || value.trim() === '')
  .map(([key]) => key)

if (missing.length > 0) {
  console.warn(
    `[config] Missing environment variables: ${missing.join(', ')}. ` +
      'The app will keep running (mock backend), but AWS calls will not work until these are set ' +
      '(.env locally, or Amplify Console → Environment variables).',
  )
}

export const config = {
  apiUrl: env.VITE_API_URL ?? '',
  cognitoUserPoolId: env.VITE_COGNITO_USER_POOL_ID ?? '',
  cognitoClientId: env.VITE_COGNITO_CLIENT_ID ?? '',
  awsRegion: env.VITE_AWS_REGION ?? '',
  isConfigured: missing.length === 0,
} as const
