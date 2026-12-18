# Deploy Blanket Run's DynamoDB tables

This CloudFormation template creates the seven tables and indexes defined in `DATABASE_SCHEMA_PROPOSAL.md`:

- `Users`
- `Centres`
- `Donations`
- `Inventory`
- `ShelterRequests`
- `Tasks`
- `ActivityLogs`

All tables use on-demand billing. Point-in-time recovery is optional and off by default. CloudFormation retains the tables if the stack is deleted or a table replacement is required. The template does not create IAM roles or policies; the project owner manages those separately.

## Deploy from the AWS Console

1. Sign in to the shared AWS project and use its assigned Region (currently `ap-southeast-2`, Sydney).
2. Open **CloudFormation** and choose **Create stack → With new resources (standard)**.
3. Upload `backend/template-dynamodb.yaml` from this repository.
4. Name the stack `blanket-run-dynamodb`.
5. Leave `EnablePointInTimeRecovery` set to `false` for the prototype unless you want its additional backup storage cost.
6. Continue through the review pages and create the stack. This table-only template does not require an IAM resource acknowledgement.
7. Wait until the stack reaches `CREATE_COMPLETE`. In the **Outputs** tab, note the seven table names.

Before creating the stack, check whether these exact table names already exist in the selected account and Region. If they do, stop and decide how to handle them; do not delete or replace existing data to make the stack succeed.

## Connect the API Lambda

The backend already creates its DynamoDB document client in `src/config/aws.js`, resolves the seven table names in `src/database/tableNames.js`, and uses the repositories in `src/database`. Configure the API Lambda as follows:

1. Ask Nishant, the project owner, to create and attach a least-privilege policy to the API Lambda's execution role. The backend needs DynamoDB `GetItem`, `PutItem`, `UpdateItem`, `DeleteItem`, `Query`, and `TransactWriteItems` permissions on these seven tables and their indexes. The role also needs separate permissions for Cognito and S3.
2. Set the Lambda environment variables to the matching table names from the stack outputs:

   | Environment variable | Table |
   |---|---|
   | `USERS_TABLE` | `Users` |
   | `CENTRES_TABLE` | `Centres` |
   | `DONATIONS_TABLE` | `Donations` |
   | `INVENTORY_TABLE` | `Inventory` |
   | `SHELTER_REQUESTS_TABLE` | `ShelterRequests` |
   | `TASKS_TABLE` | `Tasks` |
   | `ACTIVITY_LOGS_TABLE` | `ActivityLogs` |

3. Set `AWS_REGION` to the same Region where the stack was created. Keep the existing Cognito, S3, and CORS environment variables configured for the other backend services.
4. Redeploy or restart the Lambda so it picks up the environment values and owner-managed policy.

For local backend development, copy `backend/.env.example` to `backend/.env`, set the same table names and Region, and configure AWS credentials using your normal AWS profile or IAM Identity Center login. Do not put access keys in the frontend or commit them.

## Deploy with AWS CLI

From the repository root, after configuring an AWS CLI profile with CloudFormation and IAM permissions:

```powershell
aws cloudformation deploy `
  --template-file backend/template-dynamodb.yaml `
  --stack-name blanket-run-dynamodb `
  --parameter-overrides EnablePointInTimeRecovery=false `
  --region ap-southeast-2
```

The deployment creates AWS resources in the selected account and Region. DynamoDB read/write requests, stored data, GSIs, and optional point-in-time recovery can incur charges. On-demand billing removes the need to set capacity units but does not make usage free.

## Scope and next connection step

This stack provisions only DynamoDB tables and indexes. It does not deploy the API Lambda, API Gateway, Cognito user pool, S3 bucket, or IAM policy. The backend code for those services is already present, but deployment configuration for them is a separate step. The frontend dashboards still use demo data except for login/logout, so connecting those screens to the API will also be needed for live data to appear in the UI.
