# AWS Infrastructure and Deployment

## 1. Overview

Blanket Run uses a serverless AWS architecture to support winter donation management, secure authentication, donation image storage, volunteer coordination, and email notifications.

The infrastructure is configured in the Asia Pacific (Sydney) region (`ap-southeast-2`).

## 2. AWS Services

| AWS Service | Purpose |
|---|---|
| AWS Amplify | Frontend hosting and deployment |
| AWS Lambda | Serverless backend execution |
| Amazon API Gateway | Backend API access |
| Amazon DynamoDB | Application data storage |
| Amazon Cognito | User authentication |
| Amazon S3 | Donation image storage |
| Amazon SES | Transactional email notifications |
| AWS IAM | Access control and service permissions |
| Amazon CloudWatch | Backend logging and monitoring |

## 3. Database Infrastructure

Amazon DynamoDB stores application data across the following tables:

- Users
- Donations
- Centres
- Inventory
- Tasks
- ShelterRequests
- ActivityLogs

Table names are configured through Lambda environment variables.

## 4. Donation Image Storage

Amazon S3 provides object storage for donation photographs.

The image upload workflow uses presigned URLs, allowing the frontend to upload images directly to S3 without exposing AWS credentials.

Supported image formats include JPEG, PNG, and WebP, with application limits of 10 MB per image and 10 images per donation.

### IAM Configuration

The Lambda execution role is configured with scoped S3 permissions for donation objects.

The initial upload failure was resolved by correcting the IAM resource prefix from `donation-uploads/*` to `donations/*`.

### Validation

- Donation submission successfully tested through the deployed frontend.
- Uploaded image verified in Amazon S3.
- Corresponding image object key verified in DynamoDB.
- Image upload permission issue resolved.

## 5. Email Notification Infrastructure

Amazon SES supports transactional notifications for:

- User registration
- Donation approval and rejection
- Collection centre receipt confirmation

The sender identity is verified in Amazon SES and configured through the `SES_FROM_EMAIL` Lambda environment variable.

The Lambda execution role has scoped `ses:SendEmail` permissions.

The SES account operates in sandbox mode, which requires recipient email identity verification before normal notification delivery.

## 6. Authentication and Security

- Amazon Cognito-based authentication.
- IAM policies scoped to required AWS resources.
- Presigned URLs for authorized image uploads.
- Environment-based application configuration.
- Secure session cookie configuration.
- Restricted frontend origins through CORS configuration.
- AWS credentials excluded from public repository documentation.

## 7. Deployment Configuration

The frontend is hosted through AWS Amplify, while backend application logic runs through AWS Lambda.

Lambda environment variables configure database tables, Cognito integration, S3 storage, SES sender identity, session settings, and permitted frontend origins.

## 8. Infrastructure Troubleshooting

Infrastructure configuration and validation included:

- Resolving S3 AccessDenied errors.
- Correcting IAM object resource permissions.
- Validating uploaded objects in S3.
- Verifying image references in DynamoDB.
- Reviewing Lambda environment variables.
- Verifying SES sender identity and sending permissions.
- Configuring SES recipient identity verification.

## 9. Future Infrastructure Improvements

- Request SES production access.
- Configure CloudWatch alarms.
- Introduce infrastructure as code for reproducible deployments.
- Configure automated infrastructure validation.
- Implement appropriate S3 lifecycle and backup policies.
